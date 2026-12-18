import type {
  AppLogDevice,
  AppLogEntry,
  AppLogLevel,
  AppLogSource,
} from '../../shared/log-types';
import type { AppBindings } from '../types';

const VALID_LEVELS = new Set<AppLogLevel>(['debug', 'info', 'warn', 'error']);
const SENSITIVE_KEY_RE =
  /pass(word|code)|secret|token|cookie|authorization|private[_-]?key|csrf|recovery|sdp|offer_?json|answer_?json|candidate|signature|attestation|credential|raw_?key|api[_-]?key/i;
const MAX_META_JSON_BYTES = 4096;
const MAX_STORED_LOG_ROWS = 6000;
const LOG_RETENTION_MS = 14 * 86_400_000;

export function classifyApiLogCategory(pathname: string): string {
  const p = (pathname || '').toLowerCase();
  if (p.startsWith('/api/account/passkeys')) return 'passkey';
  if (p.startsWith('/api/account/sky-spots') || p.startsWith('/api/user/sky-logs')) return 'observatory';
  if (p.startsWith('/api/account')) return 'account';
  if (p.startsWith('/api/security') || p === '/__setup') return 'security';
  if (p.startsWith('/api/arena')) return 'arena';
  if (p.startsWith('/api/sandstorm')) return 'sandstorm';
  if (p.startsWith('/api/vault')) return 'vault';
  if (p.startsWith('/api/gdrive')) return 'gdrive';
  if (p.startsWith('/api/p2p')) return 'p2p';
  if (p.startsWith('/api/trips') || p.startsWith('/api/passport')) return 'trips';
  if (p.startsWith('/api/selection')) return 'selection';
  if (p.startsWith('/api/exhibitions')) return 'exhibitions';
  if (p.startsWith('/api/universe')) return 'universe';
  if (p.startsWith('/api/capsules')) return 'capsules';
  if (p.startsWith('/api/yearbooks')) return 'yearbook';
  if (p.startsWith('/api/clipboard')) return 'clipboard';
  if (p.startsWith('/api/arcade')) return 'arcade';
  if (
    p.startsWith('/api/social') ||
    p.startsWith('/api/notifications') ||
    p.startsWith('/api/achievements')
  ) {
    return 'social';
  }
  if (p.startsWith('/api/inbox')) return 'inbox';
  if (p.startsWith('/api/planner')) return 'planner';
  if (p.startsWith('/api/projects')) return 'projects';
  if (p.startsWith('/api/admin/cloudflare')) return 'cloudflare';
  if (p.startsWith('/api/admin')) return 'admin';
  if (
    p.startsWith('/api/atlas') ||
    p.startsWith('/api/journeys') ||
    p.startsWith('/api/media') ||
    p.startsWith('/api/files') ||
    p.startsWith('/api/library')
  ) {
    return 'atlas';
  }
  return 'api';
}

let writeCounter = 0;

export function normalizeLogLevel(raw: unknown): AppLogLevel {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return VALID_LEVELS.has(s as AppLogLevel) ? (s as AppLogLevel) : 'info';
}

export function normalizeLogCategory(raw: unknown): string {
  const cleaned =
    typeof raw === 'string'
      ? raw
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9_.:-]+/g, '-')
          .slice(0, 40)
      : '';
  return cleaned || 'general';
}

function clampString(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ').trim().slice(0, maxLen);
}

function sanitizeValue(value: unknown, depth: number): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') return clampString(value, 500);
  if (depth >= 3) return '[truncated]';
  if (Array.isArray(value)) {
    return value.slice(0, 16).map((item) => sanitizeValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    let keys = 0;
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (keys >= 24) break;
      const safeKey = clampString(k, 64);
      if (!safeKey) continue;
      if (SENSITIVE_KEY_RE.test(safeKey)) {
        out[safeKey] = '[redacted]';
      } else {
        out[safeKey] = sanitizeValue(v, depth + 1);
      }
      keys += 1;
    }
    return out;
  }
  return clampString(String(value), 200);
}

export function sanitizeLogMeta(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return sanitizeValue(raw, 0) as Record<string, unknown>;
}

function serializeBoundedJson(obj: Record<string, unknown>): string {
  try {
    const json = JSON.stringify(obj);
    if (json.length <= MAX_META_JSON_BYTES) return json;
    return JSON.stringify({ _truncated: true, preview: json.slice(0, MAX_META_JSON_BYTES - 60) });
  } catch {
    return '{}';
  }
}

export interface WriteAppLogInput {
  at?: number;
  level: AppLogLevel;
  source: AppLogSource;
  category: string;
  message: string;
  path?: string;
  method?: string;
  status?: number | null;
  durationMs?: number | null;
  requestId?: string;
  visitorId?: string;
  address?: string;
  colo?: string;
  host?: string;
  device?: AppLogDevice;
  meta?: Record<string, unknown>;
}

function buildInsertStatement(db: D1Database, item: WriteAppLogInput): D1PreparedStatement {
  const id = crypto.randomUUID();
  const now = Date.now();
  const at =
    typeof item.at === 'number' &&
    Number.isFinite(item.at) &&
    item.at > now - 30 * 86_400_000 &&
    item.at < now + 60_000
      ? Math.round(item.at)
      : now;
  const level = normalizeLogLevel(item.level);
  const source: AppLogSource = item.source === 'client' ? 'client' : 'server';
  const category = normalizeLogCategory(item.category);
  const message = clampString(item.message, 400) || '(empty log)';
  const path = clampString(item.path, 240);
  const method = clampString(item.method, 16).toUpperCase();
  const status =
    typeof item.status === 'number' && Number.isFinite(item.status) && item.status >= 0
      ? Math.trunc(item.status)
      : null;
  const durationMs =
    typeof item.durationMs === 'number' && Number.isFinite(item.durationMs) && item.durationMs >= 0
      ? Math.min(3_600_000, Math.round(item.durationMs))
      : null;
  const requestId = clampString(item.requestId, 64);
  const visitorId = clampString(item.visitorId, 80);
  const address = clampString(item.address, 80);
  const colo = clampString(item.colo, 16);
  const host = clampString(item.host, 120);
  const deviceJson = serializeBoundedJson(
    sanitizeLogMeta(
      item.device
        ? {
            browser: item.device.browser,
            os: item.device.os,
            type: item.device.type,
            userAgent: item.device.userAgent,
          }
        : {},
    ),
  );
  const metaJson = serializeBoundedJson(sanitizeLogMeta(item.meta));

  return db
    .prepare(
      `INSERT INTO app_logs (
         id, at, level, source, category, message, path, method, status, duration_ms,
         request_id, visitor_id, address, colo, host, device_json, meta_json
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      at,
      level,
      source,
      category,
      message,
      path,
      method,
      status,
      durationMs,
      requestId,
      visitorId,
      address,
      colo,
      host,
      deviceJson,
      metaJson,
    );
}

async function persistLogsWithPrune(
  db: D1Database,
  items: readonly WriteAppLogInput[],
): Promise<void> {
  if (items.length === 0) return;
  const stmts = items.map((item) => buildInsertStatement(db, item));
  writeCounter += items.length;
  // Rolling retention & row-count cap (runs roughly every 25 inserts to keep D1 lean & free)
  if (writeCounter >= 25) {
    writeCounter = 0;
    const cutoff = Date.now() - LOG_RETENTION_MS;
    stmts.push(
      db.prepare('DELETE FROM app_logs WHERE at < ?').bind(cutoff),
      db
        .prepare(
          'DELETE FROM app_logs WHERE id NOT IN (SELECT id FROM app_logs ORDER BY at DESC LIMIT ?)',
        )
        .bind(MAX_STORED_LOG_ROWS),
    );
  }
  await db.batch(stmts);
}

export function writeAppLogsBatch(
  env: Pick<AppBindings, 'DB'>,
  items: readonly WriteAppLogInput[],
  waitUntil?: (promise: Promise<unknown>) => void,
): Promise<void> {
  if (!env.DB || items.length === 0) return Promise.resolve();
  const task = persistLogsWithPrune(env.DB, items).catch(() => {
    /* Never allow diagnostic logging failures to affect user requests */
  });
  if (waitUntil) {
    waitUntil(task);
    return Promise.resolve();
  }
  return task;
}

export function writeAppLog(
  env: Pick<AppBindings, 'DB'>,
  item: WriteAppLogInput,
  waitUntil?: (promise: Promise<unknown>) => void,
): Promise<void> {
  return writeAppLogsBatch(env, [item], waitUntil);
}

export type AppLogRow = {
  id: string;
  at: number;
  level: AppLogLevel;
  source: AppLogSource;
  category: string;
  message: string;
  path: string;
  method: string;
  status: number | null;
  duration_ms: number | null;
  request_id: string;
  visitor_id: string;
  address: string;
  colo: string;
  host: string;
  device_json: string;
  meta_json: string;
};

export function mapAppLogRow(row: AppLogRow): AppLogEntry {
  let device: AppLogDevice = {};
  let meta: Record<string, unknown> = {};
  try {
    device = JSON.parse(row.device_json || '{}') as AppLogDevice;
  } catch {
    device = {};
  }
  try {
    meta = JSON.parse(row.meta_json || '{}') as Record<string, unknown>;
  } catch {
    meta = {};
  }
  return {
    id: row.id,
    at: Number(row.at),
    level: normalizeLogLevel(row.level),
    source: row.source === 'client' ? 'client' : 'server',
    category: row.category,
    message: row.message,
    path: row.path,
    method: row.method,
    status: row.status !== null && row.status !== undefined ? Number(row.status) : null,
    durationMs:
      row.duration_ms !== null && row.duration_ms !== undefined ? Number(row.duration_ms) : null,
    requestId: row.request_id,
    visitorId: row.visitor_id,
    address: row.address,
    colo: row.colo,
    host: row.host,
    device,
    meta,
  };
}
