import { Hono, type Context } from 'hono';
import { ApiError } from '../../shared/errors';
import type { ClipboardClaimResponse, ClipboardCreateResponse } from '../../shared/types';
import { object } from '../../shared/validators';
import { writeAppLog } from '../lib/app-logger';
import {
  countRateLimit,
  readBoundedJson,
  requireCloudUser,
  timingSafeEqualText,
} from '../middleware/security';
import type { AppBindings, AppVariables } from '../types';

export const clipboardRoutes = new Hono<{ Bindings: AppBindings; Variables: AppVariables }>();

function getWaitUntilSafe(c: Context<{ Bindings: AppBindings; Variables: AppVariables }>):
  | ((p: Promise<unknown>) => void)
  | undefined {
  try {
    if (c.executionCtx && typeof c.executionCtx.waitUntil === 'function') {
      return (p) => c.executionCtx.waitUntil(p);
    }
  } catch {
    /* Unit tests without ExecutionContext */
  }
  return undefined;
}

let lastSweep = new WeakMap<D1Database, number>();
export function resetClipboardSweepForTests() {
  lastSweep = new WeakMap();
}
async function sweepExpiredDrops(db: D1Database, nowIso: string) {
  const now = Date.parse(nowIso);
  if (now - (lastSweep.get(db) ?? 0) < 60_000) return;
  lastSweep.set(db, now);
  try {
    await db.prepare('DELETE FROM clipboard_drops WHERE expires_at <= ?').bind(nowIso).run();
  } catch {
    lastSweep.delete(db);
  }
}

type ClipboardDropRow = {
  code: string;
  content: string;
  destroy_hash: string;
  burn_after_read: number;
  views: number;
  max_views: number;
  expires_at: string;
  created_at: string;
  user_id?: string | null;
};

type ClipboardMineRow = {
  code: string;
  content: string;
  burn_after_read: number;
  views: number;
  max_views: number;
  expires_at: string;
  created_at: string;
};

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_CONTENT_BYTES = 32 * 1024;
const MIN_TTL_SECONDS = 60;
const MAX_TTL_SECONDS = 86_400;
const DEFAULT_TTL_SECONDS = 3_600;
const MIN_MAX_VIEWS = 1;
const MAX_MAX_VIEWS = 20;
const DEFAULT_MAX_VIEWS = 10;

const encoder = new TextEncoder();

function toHex(bytes: ArrayBuffer | Uint8Array): string {
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
}

function randomHex(byteCount = 24): string {
  return toHex(crypto.getRandomValues(new Uint8Array(byteCount)));
}

async function sha256Hex(value: string): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
}

function generateDropCode(): string {
  const random = crypto.getRandomValues(new Uint8Array(6));
  let code = '';
  for (let i = 0; i < 6; i += 1) {
    code += CODE_ALPHABET.charAt((random[i] ?? 0) & 31);
  }
  return code;
}

function normalizeCodeParam(raw: string | undefined): string {
  const trimmed = (raw || '').trim();
  if (!/^[A-Za-z0-9]{6}$/.test(trimmed)) {
    throw new ApiError('闪传口令必须为 6 位字母或数字', 400);
  }
  return trimmed.toUpperCase();
}

clipboardRoutes.post('/', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');

  const contentType = c.req.header('content-type') || '';
  if (!contentType.toLowerCase().includes('application/json')) {
    throw new ApiError('闪传创建请求必须使用 JSON', 400);
  }

  const limits = await Promise.all([
    countRateLimit(costEnv, `clipboard:create:visitor:${ctx.visitorId}`, 15 * 60_000, 20),
    countRateLimit(costEnv, `clipboard:create:ip:${ctx.address}`, 15 * 60_000, 30),
  ]);
  if (limits.some(Boolean)) {
    throw new ApiError('创建闪传过于频繁，请稍后再试', 429);
  }

  const rawBody = await readBoundedJson(c.req.raw, 49152);
  const body = object(rawBody);

  if (typeof body.content !== 'string' || body.content.trim().length === 0) {
    throw new ApiError('闪传文本内容不能为空', 400);
  }
  const content = body.content;
  const sizeBytes = encoder.encode(content).byteLength;
  if (sizeBytes > MAX_CONTENT_BYTES) {
    throw new ApiError('闪传内容超过 32 KiB 上限', 413);
  }

  let burnAfterRead = false;
  if (body.burnAfterRead !== undefined) {
    if (typeof body.burnAfterRead !== 'boolean') {
      throw new ApiError('阅后即焚参数必须为布尔值', 400);
    }
    burnAfterRead = body.burnAfterRead;
  }

  let maxViews = DEFAULT_MAX_VIEWS;
  if (burnAfterRead) {
    maxViews = 1;
  } else if (body.maxViews !== undefined && body.maxViews !== null) {
    if (
      typeof body.maxViews !== 'number' ||
      !Number.isInteger(body.maxViews) ||
      body.maxViews < MIN_MAX_VIEWS ||
      body.maxViews > MAX_MAX_VIEWS
    ) {
      throw new ApiError('最大提取次数需为 1～20 的整数', 400);
    }
    maxViews = body.maxViews;
  }

  let expiresInSeconds = DEFAULT_TTL_SECONDS;
  if (body.expiresInSeconds !== undefined && body.expiresInSeconds !== null) {
    if (
      typeof body.expiresInSeconds !== 'number' ||
      !Number.isInteger(body.expiresInSeconds) ||
      body.expiresInSeconds < MIN_TTL_SECONDS ||
      body.expiresInSeconds > MAX_TTL_SECONDS
    ) {
      throw new ApiError('有效期需为 60～86400 秒的整数', 400);
    }
    expiresInSeconds = body.expiresInSeconds;
  }

  const nowMs = Date.now();
  const createdAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + expiresInSeconds * 1000).toISOString();

  // Opportunistic sweep of expired rows
  await sweepExpiredDrops(costEnv.DB, createdAt);

  const destroyToken = randomHex(24);
  const destroyHash = await sha256Hex(destroyToken);

  let code = '';
  const userId = ctx.user ? ctx.user.id : '';
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate = generateDropCode();
    const res = await costEnv.DB.prepare(
      `INSERT OR IGNORE INTO clipboard_drops
         (code, content, destroy_hash, burn_after_read, views, max_views, expires_at, created_at, user_id)
       VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?)`,
    )
      .bind(
        candidate,
        content,
        destroyHash,
        burnAfterRead ? 1 : 0,
        maxViews,
        expiresAt,
        createdAt,
        userId,
      )
      .run();
    if ((res.meta.changes ?? 0) > 0) {
      code = candidate;
      break;
    }
  }

  if (!code) {
    throw new ApiError('生成闪传口令冲突，请稍后重试', 503);
  }

  const response: ClipboardCreateResponse = {
    code,
    destroyToken,
    expiresAt,
    burnAfterRead,
    maxViews,
    sizeBytes,
  };
  return c.json(response, 201);
});

clipboardRoutes.get('/mine', async (c) => {
  const costEnv = c.get('costEnv');
  const user = requireCloudUser(c.get('cloudCtx'));
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  await sweepExpiredDrops(costEnv.DB, nowIso);

  const rows = await costEnv.DB.prepare(
    `SELECT code, content, burn_after_read, views, max_views, expires_at, created_at
     FROM clipboard_drops
     WHERE user_id = ? AND expires_at > ? AND views < max_views
     ORDER BY created_at DESC, rowid DESC
     LIMIT 50`,
  )
    .bind(user.id, nowIso)
    .all<ClipboardMineRow>();

  const drops = rows.results
    .filter((row) => Date.parse(row.expires_at) > nowMs)
    .map((row) => ({
      code: row.code,
      byteSize: encoder.encode(row.content).byteLength,
      burnAfterRead: Number(row.burn_after_read) === 1,
      views: Number(row.views),
      maxViews: Number(row.max_views),
      expiresAt: row.expires_at,
      createdAt: row.created_at,
    }));

  return c.json({ drops });
});

// B05: Explicit read-only HEAD handler so link previews / crawlers
// checking existence never increment views or burn one-time drops.
async function handleClipboardHead(
  c: Context<{ Bindings: AppBindings; Variables: AppVariables }>,
) {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');

  const limits = await Promise.all([
    countRateLimit(costEnv, `clipboard:claim:visitor:${ctx.visitorId}`, 15 * 60_000, 40),
    countRateLimit(costEnv, `clipboard:claim:ip:${ctx.address}`, 15 * 60_000, 60),
  ]);
  if (limits.some(Boolean)) {
    throw new ApiError('提取尝试过于频繁，请稍后再试', 429);
  }

  const code = normalizeCodeParam(c.req.param('code'));
  const row = await costEnv.DB.prepare(
    'SELECT code, burn_after_read, views, max_views, expires_at FROM clipboard_drops WHERE code=?',
  )
    .bind(code)
    .first<{
      code: string;
      burn_after_read: number;
      views: number;
      max_views: number;
      expires_at: string;
    }>();

  if (!row) {
    return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  if (
    Date.parse(row.expires_at) <= nowMs ||
    row.expires_at <= nowIso ||
    Number(row.views) >= Number(row.max_views)
  ) {
    return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }

  const remainingViews = Math.max(0, Number(row.max_views) - Number(row.views));
  return new Response(null, {
    status: 200,
    headers: {
      'Cache-Control': 'no-store',
      'X-Clipboard-Burn-After-Read': Number(row.burn_after_read) === 1 ? '1' : '0',
      'X-Clipboard-Remaining-Views': String(remainingViews),
    },
  });
}

async function consumeClipboardRow(
  c: Context<{ Bindings: AppBindings; Variables: AppVariables }>,
  row: ClipboardDropRow,
  nowIso: string,
  viaPostClaim: boolean,
) {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const code = row.code;

  const updated = await costEnv.DB.prepare(
    `UPDATE clipboard_drops
     SET views = views + 1
     WHERE code = ? AND expires_at > ? AND views < max_views
     RETURNING views`,
  )
    .bind(code, nowIso)
    .first<{ views: number }>();

  if (!updated) {
    c.header('Cache-Control', 'no-store');
    return c.json({ error: '闪传口令不存在或已失效' }, 404);
  }

  const newViews = Number(updated.views);
  const maxViews = Number(row.max_views);
  const burnAfterRead = Number(row.burn_after_read) === 1;
  const burned = burnAfterRead || newViews >= maxViews;
  const remainingViews = burned ? 0 : Math.max(0, maxViews - newViews);
  const sizeBytes = encoder.encode(row.content).byteLength;

  if (burned) {
    await costEnv.DB.prepare('DELETE FROM clipboard_drops WHERE code=?').bind(code).run();
  }

  if (viaPostClaim || burnAfterRead || burned) {
    await writeAppLog(
      costEnv,
      {
        level: 'info',
        source: 'server',
        category: 'clipboard',
        message: burned
          ? 'Clipboard drop claimed and burned'
          : 'Clipboard drop claimed via explicit POST',
        path: c.req.path,
        method: c.req.method,
        status: 200,
        visitorId: ctx.visitorId,
        address: ctx.address,
        meta: {
          codePrefix: code.slice(0, 2),
          kind: burnAfterRead ? 'burn_after_read' : 'standard',
          burned,
          views: newViews,
          maxViews,
          remainingViews,
          sizeBytes,
          viaPostClaim,
        },
      },
      getWaitUntilSafe(c),
    );
  }

  const item: ClipboardClaimResponse & {
    views: number;
    maxViews: number;
    sizeBytes: number;
    requiresClaim: false;
  } = {
    code: row.code,
    content: row.content,
    burnAfterRead,
    views: newViews,
    maxViews,
    remainingViews,
    sizeBytes,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    burned,
    requiresClaim: false,
  };
  c.header('Cache-Control', 'no-store');
  return c.json({ ...item, item, requiresClaim: false }, 200);
}

async function handleClipboardRead(
  c: Context<{ Bindings: AppBindings; Variables: AppVariables }>,
) {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');

  const limits = await Promise.all([
    countRateLimit(costEnv, `clipboard:claim:visitor:${ctx.visitorId}`, 15 * 60_000, 40),
    countRateLimit(costEnv, `clipboard:claim:ip:${ctx.address}`, 15 * 60_000, 60),
  ]);
  if (limits.some(Boolean)) {
    throw new ApiError('提取尝试过于频繁，请稍后再试', 429);
  }

  const code = normalizeCodeParam(c.req.param('code'));
  const row = await costEnv.DB.prepare('SELECT * FROM clipboard_drops WHERE code=?')
    .bind(code)
    .first<ClipboardDropRow>();

  if (!row) {
    c.header('Cache-Control', 'no-store');
    return c.json({ error: '闪传口令不存在或已失效' }, 404);
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const views = Number(row.views);
  const maxViews = Number(row.max_views);
  if (Date.parse(row.expires_at) <= nowMs || row.expires_at <= nowIso) {
    await costEnv.DB.prepare('DELETE FROM clipboard_drops WHERE code=?').bind(code).run();
    c.header('Cache-Control', 'no-store');
    return c.json({ error: '闪传口令不存在或已失效' }, 404);
  }
  if (views >= maxViews) {
    c.header('Cache-Control', 'no-store');
    return c.json({ error: '闪传口令不存在或已失效' }, 404);
  }

  // P1-23: Burn-after-read drops MUST NEVER increment views or self-destruct on GET.
  // Return read-only metadata with requiresClaim: true so only explicit CSRF-protected POST /:code/claim consumes it.
  if (Number(row.burn_after_read) === 1) {
    const remainingViews = Math.max(0, maxViews - views);
    const sizeBytes = encoder.encode(row.content).byteLength;
    const itemMeta = {
      code: row.code,
      content: null,
      burnAfterRead: true,
      views,
      maxViews,
      remainingViews,
      sizeBytes,
      expiresAt: row.expires_at,
      createdAt: row.created_at,
      burned: false,
      requiresClaim: true as const,
    };
    c.header('Cache-Control', 'no-store');
    return c.json({ ...itemMeta, item: itemMeta, requiresClaim: true as const }, 200);
  }

  // Non-burn-after-read drops preserve backwards-compatible GET extraction
  return consumeClipboardRow(c, row, nowIso, false);
}

async function handleClipboardClaim(
  c: Context<{ Bindings: AppBindings; Variables: AppVariables }>,
) {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');

  const limits = await Promise.all([
    countRateLimit(costEnv, `clipboard:claim:visitor:${ctx.visitorId}`, 15 * 60_000, 40),
    countRateLimit(costEnv, `clipboard:claim:ip:${ctx.address}`, 15 * 60_000, 60),
  ]);
  if (limits.some(Boolean)) {
    throw new ApiError('提取尝试过于频繁，请稍后再试', 429);
  }

  const code = normalizeCodeParam(c.req.param('code'));
  const row = await costEnv.DB.prepare('SELECT * FROM clipboard_drops WHERE code=?')
    .bind(code)
    .first<ClipboardDropRow>();

  if (!row) {
    c.header('Cache-Control', 'no-store');
    return c.json({ error: '闪传口令不存在或已失效' }, 404);
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  if (Date.parse(row.expires_at) <= nowMs || row.expires_at <= nowIso) {
    await costEnv.DB.prepare('DELETE FROM clipboard_drops WHERE code=?').bind(code).run();
    c.header('Cache-Control', 'no-store');
    return c.json({ error: '闪传口令不存在或已失效' }, 404);
  }

  return consumeClipboardRow(c, row, nowIso, true);
}

// B05 / P1-23: Confirmed explicit POST claim (protected by global Origin + CSRF middleware)
clipboardRoutes.post('/:code/claim', (c) => handleClipboardClaim(c));

// Hono routes HEAD through GET handlers unless explicitly branched on c.req.method === 'HEAD'
clipboardRoutes.on(['GET', 'HEAD'], '/:code', (c) =>
  c.req.method === 'HEAD' ? handleClipboardHead(c) : handleClipboardRead(c),
);

clipboardRoutes.delete('/:code', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');

  if (!ctx.authenticated && !ctx.user) {
    const limits = await Promise.all([
      countRateLimit(costEnv, `clipboard:claim:visitor:${ctx.visitorId}`, 15 * 60_000, 40),
      countRateLimit(costEnv, `clipboard:claim:ip:${ctx.address}`, 15 * 60_000, 60),
    ]);
    if (limits.some(Boolean)) {
      throw new ApiError('操作尝试过于频繁，请稍后再试', 429);
    }
  }

  const code = normalizeCodeParam(c.req.param('code'));

  const row = await costEnv.DB.prepare(
    'SELECT code, destroy_hash, expires_at, user_id FROM clipboard_drops WHERE code=?',
  )
    .bind(code)
    .first<{ code: string; destroy_hash: string; expires_at: string; user_id?: string | null }>();
  if (!row) {
    return c.json({ error: '闪传口令不存在或已失效' }, 404);
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  if (Date.parse(row.expires_at) <= nowMs || row.expires_at <= nowIso) {
    await costEnv.DB.prepare('DELETE FROM clipboard_drops WHERE code=?').bind(code).run();
    return c.json({ error: '闪传口令不存在或已失效' }, 404);
  }

  const isOwner = Boolean(ctx.user && row.user_id && row.user_id === ctx.user.id);
  const canBypassToken = Boolean(ctx.isAdmin || ctx.authenticated || isOwner);

  if (!canBypassToken) {
    const supplied = (c.req.header('x-destroy-token') || '').trim();
    if (!supplied) {
      return c.json({ error: '闪传口令不存在或已失效' }, 404);
    }
    const suppliedHash = await sha256Hex(supplied);
    if (!(await timingSafeEqualText(suppliedHash, row.destroy_hash))) {
      return c.json({ error: '闪传口令不存在或已失效' }, 404);
    }
  }

  await costEnv.DB.prepare('DELETE FROM clipboard_drops WHERE code=?').bind(code).run();
  return c.json({ ok: true, code }, 200);
});
