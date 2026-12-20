import { Hono } from 'hono';
import { ApiError } from '../../shared/errors';
import type { AdminLogsResponse, ClientLogIngestItem } from '../../shared/log-types';
import {
  mapAppLogRow,
  normalizeLogCategory,
  normalizeLogLevel,
  sanitizeLogMeta,
  writeAppLogsBatch,
  type AppLogRow,
  type WriteAppLogInput,
} from '../lib/app-logger';
import {
  countRateLimit,
  parseDevice,
  readBoundedJson,
  requireCloudAdmin,
} from '../middleware/security';
import type { AppBindings, AppVariables } from '../types';

export const logsRoutes = new Hono<{ Bindings: AppBindings; Variables: AppVariables }>();

const INGEST_WINDOW_MS = 60_000;
const INGEST_MAX_BATCHES_PER_MIN = 30;
const INGEST_MAX_ITEMS_PER_BATCH_AUTH = 20;
const INGEST_MAX_ITEMS_PER_BATCH_ANON = 8;
const ingestRateMap = new Map<string, { start: number; count: number }>();

export function clearLogIngestRatesForTests(): void {
  ingestRateMap.clear();
}

export function escapeSqlLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, (m) => `\\${m}`);
}

function buildLogFilterWhere(params: {
  level: string;
  source: string;
  category: string;
  q: string;
  before: number | null;
  beforeId?: string;
}): { whereSql: string; binds: unknown[] } {
  const where: string[] = [];
  const binds: unknown[] = [];

  if (
    params.level === 'debug' ||
    params.level === 'info' ||
    params.level === 'warn' ||
    params.level === 'error'
  ) {
    where.push('level = ?');
    binds.push(params.level);
  }
  if (params.source === 'client' || params.source === 'server') {
    where.push('source = ?');
    binds.push(params.source);
  }
  if (params.category && params.category !== 'all') {
    where.push('category = ?');
    binds.push(params.category);
  }
  if (params.before !== null) {
    if (params.beforeId) {
      where.push('(at, id) < (?, ?)');
      binds.push(params.before, params.beforeId);
    } else {
      where.push('at < ?');
      binds.push(params.before);
    }
  }
  if (params.q) {
    const pattern = `%${escapeSqlLikePattern(params.q)}%`;
    where.push(
      "(message LIKE ? ESCAPE '\\' OR path LIKE ? ESCAPE '\\' OR address LIKE ? ESCAPE '\\' OR host LIKE ? ESCAPE '\\' OR colo LIKE ? ESCAPE '\\' OR category LIKE ? ESCAPE '\\' OR meta_json LIKE ? ESCAPE '\\')",
    );
    binds.push(pattern, pattern, pattern, pattern, pattern, pattern, pattern);
  }

  return {
    whereSql: where.length > 0 ? `WHERE ${where.join(' AND ')}` : '',
    binds,
  };
}

function isIngestRateLimited(ip: string): boolean {
  const now = Date.now();
  if (ingestRateMap.size > 500) {
    for (const [k, v] of ingestRateMap.entries()) {
      if (now - v.start >= INGEST_WINDOW_MS) ingestRateMap.delete(k);
    }
  }
  const entry = ingestRateMap.get(ip);
  if (!entry || now - entry.start >= INGEST_WINDOW_MS) {
    ingestRateMap.set(ip, { start: now, count: 1 });
    return false;
  }
  entry.count += 1;
  return entry.count > INGEST_MAX_BATCHES_PER_MIN;
}

function getWaitUntilSafe(c: {
  executionCtx: { waitUntil(promise: Promise<unknown>): void };
}): ((p: Promise<unknown>) => void) | undefined {
  try {
    if (c.executionCtx && typeof c.executionCtx.waitUntil === 'function') {
      return (p) => c.executionCtx.waitUntil(p);
    }
  } catch {
    /* Unit tests without ExecutionContext */
  }
  return undefined;
}

/**
 * Public same-origin client diagnostic log ingestion (errors, download stalls, route probes).
 * Strictly rate-limited, sanitized, and persisted asynchronously via waitUntil.
 */
logsRoutes.post('/api/logs/ingest', async (c) => {
  const ctx = c.get('cloudCtx');
  const costEnv = c.get('costEnv');

  const rateKey = ctx.user
    ? `logs:ingest:user:${ctx.user.id}`
    : `logs:ingest:ip:${ctx.address}`;
  const d1Limited = await countRateLimit(
    costEnv,
    rateKey,
    INGEST_WINDOW_MS,
    ctx.user || ctx.isAdmin ? INGEST_MAX_BATCHES_PER_MIN : 10,
  );
  if (d1Limited || isIngestRateLimited(ctx.user ? `u:${ctx.user.id}` : ctx.address)) {
    return c.json({ ok: false, accepted: 0, rateLimited: true }, 429);
  }

  let body: unknown;
  try {
    body = await readBoundedJson(c.req.raw, 16 * 1024);
  } catch {
    throw new ApiError('日志上报格式无效或体积超限', 400);
  }

  const rawItems =
    body && typeof body === 'object' && Array.isArray((body as { items?: unknown }).items)
      ? ((body as { items: unknown[] }).items as ClientLogIngestItem[])
      : [];
  if (rawItems.length === 0) {
    return c.json({ ok: true, accepted: 0 });
  }

  const cfInfo = (c.req.raw as Request & { cf?: { colo?: string } }).cf;
  const colo = typeof cfInfo?.colo === 'string' ? cfInfo.colo : 'LOCAL';
  const reqHost = new URL(c.req.url).host;
  const device = parseDevice(c.req.raw);
  const maxItems = ctx.user || ctx.isAdmin ? INGEST_MAX_ITEMS_PER_BATCH_AUTH : INGEST_MAX_ITEMS_PER_BATCH_ANON;

  const items: WriteAppLogInput[] = [];
  for (const raw of rawItems.slice(0, maxItems)) {
    if (!raw || typeof raw !== 'object') continue;
    const msg = typeof raw.message === 'string' ? raw.message.trim() : '';
    if (!msg) continue;
    items.push({
      at: typeof raw.at === 'number' ? raw.at : Date.now(),
      level: normalizeLogLevel(raw.level),
      source: 'client',
      category: normalizeLogCategory(raw.category),
      message: msg,
      path: typeof raw.path === 'string' ? raw.path : '',
      method: typeof raw.method === 'string' ? raw.method : '',
      status: typeof raw.status === 'number' ? raw.status : null,
      durationMs: typeof raw.durationMs === 'number' ? raw.durationMs : null,
      visitorId: ctx.visitorId,
      address: ctx.address,
      colo,
      host: reqHost,
      device: {
        browser: device.browser,
        os: device.os,
        type: device.type,
        userAgent: device.userAgent,
      },
      meta: sanitizeLogMeta({
        ...sanitizeLogMeta(raw.meta),
        ...(typeof raw.host === 'string' && raw.host !== reqHost ? { reportedHost: raw.host.slice(0, 200) } : {}),
      }),
    });
  }

  if (items.length > 0) {
    await writeAppLogsBatch(costEnv, items, getWaitUntilSafe(c));
  }
  return c.json({ ok: true, accepted: items.length });
});

logsRoutes.get('/api/admin/logs', async (c) => {
  requireCloudAdmin(c.get('cloudCtx'));
  const db = c.get('costEnv').DB;

  const level = (c.req.query('level') || '').trim().toLowerCase();
  const source = (c.req.query('source') || '').trim().toLowerCase();
  const category = (c.req.query('category') || '').trim().toLowerCase();
  const q = (c.req.query('q') || '').trim().slice(0, 100);
  const rawLimit = Number(c.req.query('limit') ?? 100);
  const limit = Number.isFinite(rawLimit) ? Math.max(10, Math.min(200, Math.trunc(rawLimit))) : 100;
  const rawBefore = Number(c.req.query('before') ?? 0);
  const before = Number.isFinite(rawBefore) && rawBefore > 0 ? Math.trunc(rawBefore) : null;

  const { whereSql, binds } = buildLogFilterWhere({ level, source, category, q, before, beforeId: c.req.query('beforeId')?.slice(0, 128) });
  const since24h = Date.now() - 86_400_000;

  const [rowsRes, summaryRes, catsRes] = await db.batch([
    db
      .prepare(`SELECT * FROM app_logs ${whereSql} ORDER BY at DESC, id DESC LIMIT ?`)
      .bind(...binds, limit + 1),
    db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN at >= ? AND level = 'error' THEN 1 ELSE 0 END) AS errors24h,
           SUM(CASE WHEN at >= ? AND level = 'warn' THEN 1 ELSE 0 END) AS warns24h,
           SUM(CASE WHEN at >= ? AND source = 'client' THEN 1 ELSE 0 END) AS client24h,
           SUM(CASE WHEN at >= ? AND source = 'server' THEN 1 ELSE 0 END) AS server24h
         FROM app_logs`,
      )
      .bind(since24h, since24h, since24h, since24h),
    db.prepare('SELECT DISTINCT category FROM app_logs ORDER BY category ASC LIMIT 60'),
  ]);

  const rawRows = (rowsRes?.results ?? []) as AppLogRow[];
  const hasMore = rawRows.length > limit;
  const pageRows = hasMore ? rawRows.slice(0, limit) : rawRows;
  const items = pageRows.map(mapAppLogRow);
  const nextBefore = hasMore && items.length > 0 ? items[items.length - 1]!.at : null;

  const sumRow = (summaryRes?.results?.[0] ?? {}) as Record<string, number | null>;
  const categories = ((catsRes?.results ?? []) as Array<{ category?: string }>)
    .map((r) => r.category || '')
    .filter(Boolean);

  const payload: AdminLogsResponse = {
    items,
    summary: {
      total: Number(sumRow.total ?? 0),
      errors24h: Number(sumRow.errors24h ?? 0),
      warns24h: Number(sumRow.warns24h ?? 0),
      client24h: Number(sumRow.client24h ?? 0),
      server24h: Number(sumRow.server24h ?? 0),
      categories,
    },
    hasMore,
    nextBefore,
    nextBeforeId: hasMore ? items.at(-1)?.id ?? null : null,
  };
  return c.json(payload);
});

logsRoutes.get('/api/admin/logs/export', async (c) => {
  requireCloudAdmin(c.get('cloudCtx'));
  const db = c.get('costEnv').DB;
  const level = (c.req.query('level') || '').trim().toLowerCase();
  const source = (c.req.query('source') || '').trim().toLowerCase();
  const category = (c.req.query('category') || '').trim().toLowerCase();
  const q = (c.req.query('q') || '').trim().slice(0, 100);
  const { whereSql, binds } = buildLogFilterWhere({ level, source, category, q, before: null });
  const rows = (
    await db
      .prepare(`SELECT * FROM app_logs ${whereSql} ORDER BY at DESC, id DESC LIMIT 1000`)
      .bind(...binds)
      .all<AppLogRow>()
  ).results;
  const payload = {
    exportedAt: new Date().toISOString(),
    count: rows.length,
    logs: rows.map(mapAppLogRow),
  };
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  return new Response(JSON.stringify(payload, null, 2), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="lvtushouji-logs-${stamp}.json"`,
      'Cache-Control': 'no-store',
    },
  });
});

logsRoutes.delete('/api/admin/logs', async (c) => {
  requireCloudAdmin(c.get('cloudCtx'));
  const db = c.get('costEnv').DB;
  const rawDays = Number(c.req.query('olderThanDays') ?? 0);
  if (Number.isFinite(rawDays) && rawDays > 0) {
    const cutoff = Date.now() - Math.trunc(rawDays) * 86_400_000;
    const res = await db.prepare('DELETE FROM app_logs WHERE at < ?').bind(cutoff).run();
    return c.json({ ok: true, deleted: Number(res.meta?.changes ?? 0) });
  }
  const res = await db.prepare('DELETE FROM app_logs').run();
  return c.json({ ok: true, deleted: Number(res.meta?.changes ?? 0) });
});
