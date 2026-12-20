import { Hono } from 'hono';
import { ApiError } from '../../shared/errors';
import { detectInAppBrowser } from '../../shared/in-app-browser';
import {
  GDRIVE_BUNDLE_MIME,
  type GDriveAdminStatus,
  type GDriveBrowseItem,
  type GDriveBrowseResponse,
  type GDriveRedeemResult,
  type GDriveShareCreateResponse,
  type GDriveShareKind,
  type GDriveShareSummary,
} from '../../shared/gdrive-types';
import { object, passcode, text } from '../../shared/validators';
import { writeAppLog } from '../lib/app-logger';
import {
  clearDownloadAccelCacheForTests,
  getDownloadAccelConfig,
  saveDownloadAccelConfig,
  toPublicDownloadAccelConfig,
} from '../lib/download-accel';
import {
  clearHotQuotaSnapshotForTests,
  enforceGdriveDailyLimit,
  meterHotGdriveRangeChunk,
  recordGdriveActualEgressBytes,
} from '../middleware/cost-limits';
import {
  assertValidDriveId,
  GDRIVE_FOLDER_MIME,
  getWorkspaceExportSpecs,
  isGoogleWorkspaceDoc,
  listGDriveFolderChildren,
  maskServiceAccountEmail,
  openGDriveDownloadStream,
  openGDriveThumbnailStream,
  resolveGDriveCredentials,
  verifyGDriveFileWithinRoot,
  type GDriveCredentials,
  type GDriveFileMeta,
} from '../lib/gdrive';
import {
  countRateLimit,
  hmacHex,
  noteSecurityEvent,
  randomHex,
  readBoundedJson,
  requireCloudAdmin,
  resolveClientAddress,
  timingSafeEqualText,
} from '../middleware/security';
import type { AppBindings, AppVariables } from '../types';

export const gdriveRoutes = new Hono<{ Bindings: AppBindings; Variables: AppVariables }>();

type GDriveShareRow = {
  id: string;
  kind: GDriveShareKind;
  drive_file_id: string;
  name: string;
  mime_type: string;
  size_bytes: number;
  passcode_hash: string;
  passcode_salt: string;
  passcode_lookup: string;
  note: string;
  max_downloads: number;
  downloads: number;
  expires_at: string;
  revoked_at: string | null;
  created_by: string;
  created_at: string;
};

type GDriveTicketRow = {
  id: string;
  share_id: string;
  drive_file_id: string;
  kind: GDriveShareKind;
  expires_at: string;
  visitor_id: string;
  created_at: string;
};

const PASSCODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const TICKET_MAX_TTL_MS = 24 * 3600_000;
const REDEEM_WINDOW_MS = 15 * 60_000;
const REDEEM_VISITOR_FAIL_LIMIT = 10;
const REDEEM_IP_FAIL_LIMIT = 12;
const STREAM_WINDOW_MS = 60_000;
const STREAM_RATE_LIMIT = 240;
const MAX_BUNDLE_ITEMS = 50;

const INLINE_SAFE_MEDIA_MIMES = new Set<string>([
  'video/mp4',
  'video/quicktime',
  'video/webm',
  'video/ogg',
  'audio/mpeg',
  'audio/mp4',
  'audio/aac',
  'audio/ogg',
  'audio/wav',
  'audio/webm',
  'audio/flac',
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
]);

const INLINE_SAFE_EXT_MIME: Readonly<Record<string, string>> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
};

function resolveInlineSafeMediaMime(rawContentType: string, filename: string): string | null {
  const baseMime = rawContentType.split(';')[0]!.trim().toLowerCase();
  if (INLINE_SAFE_MEDIA_MIMES.has(baseMime)) {
    return baseMime;
  }
  if (!baseMime || baseMime === 'application/octet-stream' || baseMime === 'binary/octet-stream') {
    const dot = filename.lastIndexOf('.');
    if (dot > 0 && dot < filename.length - 1) {
      const ext = filename.slice(dot).toLowerCase();
      return INLINE_SAFE_EXT_MIME[ext] ?? null;
    }
  }
  return null;
}

type GDriveBundleEntry = {
  id: string;
  name: string;
  mimeType: string;
  kind: GDriveShareKind;
  sizeBytes: number;
  modifiedTime: string | null;
};

function parseBundleEntries(rawDriveFileId: string): GDriveBundleEntry[] | null {
  if (!rawDriveFileId.startsWith('bundle:')) return null;
  try {
    const parsed = JSON.parse(rawDriveFileId.slice('bundle:'.length)) as unknown;
    if (!Array.isArray(parsed) || parsed.length === 0) return null;
    const valid: GDriveBundleEntry[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      if (typeof obj.id !== 'string' || typeof obj.name !== 'string') continue;
      valid.push({
        id: obj.id,
        name: obj.name,
        mimeType: typeof obj.mimeType === 'string' ? obj.mimeType : '',
        kind: obj.kind === 'folder' ? 'folder' : 'file',
        sizeBytes: Number(obj.sizeBytes) || 0,
        modifiedTime: typeof obj.modifiedTime === 'string' ? obj.modifiedTime : null,
      });
    }
    return valid.length > 0 ? valid : null;
  } catch {
    return null;
  }
}

function bundleEntryToBrowseItem(entry: GDriveBundleEntry): GDriveBrowseItem {
  const exportSpecs = entry.kind === 'file' ? getWorkspaceExportSpecs(entry.mimeType) : [];
  return {
    id: entry.id,
    name: entry.name,
    mimeType: entry.mimeType,
    kind: entry.kind,
    sizeBytes: entry.sizeBytes,
    modifiedTime: entry.modifiedTime,
    isGoogleWorkspaceDoc: exportSpecs.length > 0,
    exportFormats: exportSpecs.map((s) => s.format),
  };
}

function generateSafePasscode(length = 6): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += PASSCODE_ALPHABET[bytes[i]! % PASSCODE_ALPHABET.length];
  }
  return out;
}

async function deriveGDrivePasscodeDigest(
  normalized: string,
  salt: string,
  secret: string,
): Promise<string> {
  return hmacHex(secret, `gdrive-pass:${salt}:${normalized}`);
}

function mapShareSummary(row: GDriveShareRow, nowMs = Date.now()): GDriveShareSummary {
  const downloads = Number(row.downloads);
  const maxDownloads = Number(row.max_downloads);
  const remainingDownloads = Math.max(0, maxDownloads - downloads);
  const expired = Date.parse(row.expires_at) <= nowMs;
  const bundle = parseBundleEntries(row.drive_file_id);
  return {
    id: row.id,
    kind: row.kind,
    driveFileId: bundle ? 'bundle' : row.drive_file_id,
    name: row.name,
    mimeType: row.mime_type,
    sizeBytes: Number(row.size_bytes),
    note: row.note,
    maxDownloads,
    downloads,
    remainingDownloads,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    active: row.revoked_at === null && !expired && remainingDownloads > 0,
    createdAt: row.created_at,
    ...(bundle ? { isBundle: true, itemCount: bundle.length } : {}),
  };
}

async function isGDriveRedeemBlocked(
  db: D1Database,
  visitorId: string,
  address: string,
): Promise<boolean> {
  const cutoffMs = Date.now() - REDEEM_WINDOW_MS;
  const [vRes, iRes] = await db.batch([
    db
      .prepare('SELECT start, count FROM security_limits WHERE key=?')
      .bind(`gdrive:redeem:visitor:${visitorId}`),
    db
      .prepare('SELECT start, count FROM security_limits WHERE key=?')
      .bind(`gdrive:redeem:ip:${address}`),
  ]);
  const vRow = (vRes?.results?.[0] as { start: number; count: number } | undefined) ?? null;
  const iRow = (iRes?.results?.[0] as { start: number; count: number } | undefined) ?? null;
  const vCount = vRow && Number(vRow.start) > cutoffMs ? Number(vRow.count) : 0;
  const iCount = iRow && Number(iRow.start) > cutoffMs ? Number(iRow.count) : 0;
  return vCount >= REDEEM_VISITOR_FAIL_LIMIT || iCount >= REDEEM_IP_FAIL_LIMIT;
}

async function recordGDriveRedeemFailure(
  env: Pick<AppBindings, 'DB'>,
  visitorId: string,
  address: string,
): Promise<boolean> {
  const exceeded = await Promise.all([
    countRateLimit(env, `gdrive:redeem:visitor:${visitorId}`, REDEEM_WINDOW_MS, REDEEM_VISITOR_FAIL_LIMIT),
    countRateLimit(env, `gdrive:redeem:ip:${address}`, REDEEM_WINDOW_MS, REDEEM_IP_FAIL_LIMIT),
  ]);
  return exceeded.some(Boolean);
}

const TICKET_HOT_CACHE_TTL_MS = 5_000;
const HOT_ALLOWED_IP_TTL_MS = 15_000;
const GDRIVE_REVOKE_EPOCH_KEY = 'gdrive_revoke_epoch';
const WORKSPACE_EXPORT_MIN_RESERVE_BYTES = 1024 * 1024;
const STREAM_METER_FLUSH_STEP_BYTES = 4 * 1024 * 1024;

const ticketHotCache = new Map<
  string,
  { ticket: GDriveTicketRow; share: GDriveShareRow; cachedUntilMs: number; verifiedAtMs: number }
>();
const hotGdriveAllowedIps = new Map<string, number>();
const hotGdriveIpRates = new Map<string, { start: number; count: number }>();

function wrapStreamWithActualEgressMetering(
  stream: ReadableStream<Uint8Array> | null,
  env: Pick<AppBindings, 'DB'>,
  alreadyReservedBytes: number,
  scheduleBg?: (p: Promise<unknown>) => void,
): ReadableStream<Uint8Array> | null {
  if (!stream) return null;
  let totalSent = 0;
  let totalAccounted = Math.max(0, Math.trunc(alreadyReservedBytes));

  const transformer = new TransformStream<Uint8Array, Uint8Array>({
    async transform(chunk, controller) {
      totalSent += chunk.byteLength;
      const unbilled = totalSent - totalAccounted;
      if (unbilled >= STREAM_METER_FLUSH_STEP_BYTES) {
        totalAccounted += unbilled;
        await recordGdriveActualEgressBytes(env, unbilled);
      }
      controller.enqueue(chunk);
    },
    flush() {
      const remainder = totalSent - totalAccounted;
      if (remainder > 0) {
        totalAccounted += remainder;
        const p = recordGdriveActualEgressBytes(env, remainder).catch(() => {});
        if (scheduleBg) scheduleBg(p);
        else void p;
      }
    },
  });

  return stream.pipeThrough(transformer);
}

export function clearGDriveRouteCachesForTests(): void {
  ticketHotCache.clear();
  hotGdriveAllowedIps.clear();
  hotGdriveIpRates.clear();
  clearHotQuotaSnapshotForTests();
  clearDownloadAccelCacheForTests();
}

const MAX_EDGE_CACHEABLE_CHUNK_BYTES = 8 * 1024 * 1024; // Only tee() <= 8 MiB into CF edge cache; > 8 MiB streams zero-copy with zero tee() backpressure stutter
const MAX_HOT_FASTPATH_RANGE_BYTES = 64 * 1024 * 1024;
const EDGE_CHUNK_CACHE_TTL_SECONDS = 3600;

function parseBoundedFixedByteRange(
  rangeHeader: string | null,
  maxBytes: number,
): { start: number; end: number; length: number } | null {
  if (!rangeHeader) return null;
  const match = /^bytes=(\d+)-(\d+)$/i.exec(rangeHeader.trim());
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) {
    return null;
  }
  const length = end - start + 1;
  if (length <= 0 || length > maxBytes) return null;
  return { start, end, length };
}

function parseCacheableFixedByteRange(
  rangeHeader: string | null,
): { start: number; end: number; length: number } | null {
  return parseBoundedFixedByteRange(rangeHeader, MAX_EDGE_CACHEABLE_CHUNK_BYTES);
}

function extractHotClientIp(request: Request): string {
  return (
    request.headers.get('cf-connecting-ip') ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'local'
  );
}

function isHotGdriveIpRateLimited(ip: string): boolean {
  const now = Date.now();
  if (hotGdriveIpRates.size > 500) {
    for (const [k, v] of hotGdriveIpRates.entries()) {
      if (now - v.start >= STREAM_WINDOW_MS) hotGdriveIpRates.delete(k);
    }
  }
  const entry = hotGdriveIpRates.get(ip);
  if (!entry || now - entry.start >= STREAM_WINDOW_MS) {
    hotGdriveIpRates.set(ip, { start: now, count: 1 });
    return false;
  }
  entry.count += 1;
  return entry.count > STREAM_RATE_LIMIT;
}

function getWarmValidTicket(
  ticketId: string,
  nowMs = Date.now(),
): { ticket: GDriveTicketRow; share: GDriveShareRow } | null {
  const cleanId = ticketId.trim();
  const cached = ticketHotCache.get(cleanId);
  if (!cached) return null;
  if (
    cached.cachedUntilMs > nowMs &&
    cached.share.revoked_at === null &&
    Date.parse(cached.ticket.expires_at) > nowMs &&
    Date.parse(cached.share.expires_at) > nowMs
  ) {
    return { ticket: cached.ticket, share: cached.share };
  }
  ticketHotCache.delete(cleanId);
  return null;
}

/**
 * Checks whether an incoming Range chunk request (`start > 0`) can bypass 4 serial D1 write locks
 * because the ticket is hot-cached (evicted instantly on revoke) and the caller IP recently passed
 * full synchronous security blocklist verification.
 */
export function canUseHotGdriveRangeFastPath(request: Request, ticketId: string): boolean {
  if (request.method !== 'GET') return false;
  const range = parseBoundedFixedByteRange(
    request.headers.get('range'),
    MAX_HOT_FASTPATH_RANGE_BYTES,
  );
  if (!range || range.start <= 0) return false;
  const url = new URL(request.url);
  if (url.searchParams.get('inline') === '1' || url.searchParams.get('export')) return false;
  const nowMs = Date.now();
  if (!getWarmValidTicket(ticketId, nowMs)) return false;
  const ip = extractHotClientIp(request);
  const ipExp = hotGdriveAllowedIps.get(ip) ?? 0;
  return ipExp > nowMs;
}

function getEdgeDefaultCache(): Cache | null {
  try {
    const cacheStorage = globalThis.caches as (CacheStorage & { default?: Cache }) | undefined;
    return cacheStorage?.default ?? null;
  } catch {
    return null;
  }
}

function scheduleBackground(
  c: { executionCtx: { waitUntil(promise: Promise<unknown>): void } },
  promise: Promise<unknown>,
): void {
  const safe = promise.catch(() => {});
  try {
    if (c.executionCtx && typeof c.executionCtx.waitUntil === 'function') {
      c.executionCtx.waitUntil(safe);
      return;
    }
  } catch {
    /* Unit tests calling app.fetch directly without ExecutionContext */
  }
  void safe;
}

function evictTicketCacheForShare(shareId: string): void {
  for (const [key, entry] of ticketHotCache.entries()) {
    if (entry.share.id === shareId) {
      ticketHotCache.delete(key);
    }
  }
}

async function resolveActiveTicketAndShare(
  db: D1Database,
  ticketId: string,
): Promise<{ ticket: GDriveTicketRow; share: GDriveShareRow }> {
  const cleanId = ticketId.trim();
  if (!cleanId || cleanId.length > 64 || !/^[A-Za-z0-9_-]+$/.test(cleanId)) {
    throw new ApiError('下载票据无效', 400);
  }
  const nowMs = Date.now();
  const cached = ticketHotCache.get(cleanId);
  if (cached) {
    if (
      cached.cachedUntilMs > nowMs &&
      cached.share.revoked_at === null &&
      Date.parse(cached.ticket.expires_at) > nowMs &&
      Date.parse(cached.share.expires_at) > nowMs
    ) {
      // Cross-isolate safety: re-verify share revocation point lookup after 1s
      if (nowMs - cached.verifiedAtMs < 1_000) {
        return { ticket: cached.ticket, share: cached.share };
      }
      const freshShare = await db
        .prepare('SELECT revoked_at, expires_at FROM gdrive_shares WHERE id=? LIMIT 1')
        .bind(cached.share.id)
        .first<{ revoked_at: string | null; expires_at: string }>();
      if (
        freshShare &&
        freshShare.revoked_at === null &&
        Date.parse(freshShare.expires_at) > nowMs
      ) {
        cached.verifiedAtMs = nowMs;
        return { ticket: cached.ticket, share: cached.share };
      }
      evictTicketCacheForShare(cached.share.id);
      if (!freshShare || freshShare.revoked_at !== null) {
        throw new ApiError('该云盘分享已被撤销', 403);
      }
      throw new ApiError('该云盘分享已过期', 410);
    }
    ticketHotCache.delete(cleanId);
  }

  const ticket = await db
    .prepare('SELECT * FROM gdrive_tickets WHERE id=?')
    .bind(cleanId)
    .first<GDriveTicketRow>();
  if (!ticket) {
    throw new ApiError('下载票据无效或已失效，请重新使用口令提取', 404);
  }
  if (Date.parse(ticket.expires_at) <= nowMs) {
    await db.prepare('DELETE FROM gdrive_tickets WHERE id=?').bind(cleanId).run().catch(() => {});
    throw new ApiError('本次下载票据已过期，请重新使用口令提取', 410);
  }
  const share = await db
    .prepare('SELECT * FROM gdrive_shares WHERE id=?')
    .bind(ticket.share_id)
    .first<GDriveShareRow>();
  if (!share || share.revoked_at !== null) {
    throw new ApiError('该云盘分享已被撤销', 403);
  }
  if (Date.parse(share.expires_at) <= nowMs) {
    throw new ApiError('该云盘分享已过期', 410);
  }

  if (ticketHotCache.size >= 300) {
    ticketHotCache.clear();
  }
  ticketHotCache.set(cleanId, {
    ticket,
    share,
    cachedUntilMs: nowMs + TICKET_HOT_CACHE_TTL_MS,
    verifiedAtMs: nowMs,
  });
  return { ticket, share };
}

// ============================================================================
// Admin Management Routes
// ============================================================================

gdriveRoutes.get('/admin/status', async (c) => {
  requireCloudAdmin(c.get('cloudCtx'));
  const costEnv = c.get('costEnv');
  const creds = resolveGDriveCredentials(costEnv);
  const nowIso = new Date().toISOString();

  const [totalRow, activeRow] = await costEnv.DB.batch([
    costEnv.DB.prepare('SELECT COUNT(*) AS cnt FROM gdrive_shares'),
    costEnv.DB.prepare(
      'SELECT COUNT(*) AS cnt FROM gdrive_shares WHERE revoked_at IS NULL AND expires_at > ? AND downloads < max_downloads',
    ).bind(nowIso),
  ]);

  const status: GDriveAdminStatus = {
    configured: creds !== null,
    rootFolderConfigured: Boolean(
      (costEnv.GDRIVE_ROOT_FOLDER_ID ?? '').trim() || (costEnv.GDRIVE_EXTRA_ROOTS ?? '').trim(),
    ),
    accountEmailMasked: creds ? maskServiceAccountEmail(creds.clientEmail) : null,
    shareCount: Number((totalRow?.results?.[0] as { cnt?: number } | undefined)?.cnt ?? 0),
    activeShareCount: Number((activeRow?.results?.[0] as { cnt?: number } | undefined)?.cnt ?? 0),
    roots: creds ? creds.rootFolders : [],
  };
  return c.json(status);
});

gdriveRoutes.get('/admin/accel', async (c) => {
  requireCloudAdmin(c.get('cloudCtx'));
  const costEnv = c.get('costEnv');
  const config = await getDownloadAccelConfig(costEnv.DB, costEnv);
  return c.json({ config });
});

gdriveRoutes.put('/admin/accel', async (c) => {
  const ctx = c.get('cloudCtx');
  requireCloudAdmin(ctx);
  const costEnv = c.get('costEnv');
  const body = object(await readBoundedJson(c.req.raw, 4096));

  const enabled = typeof body.enabled === 'boolean' ? body.enabled : false;
  const edgeChunkCacheEnabled =
    typeof body.edgeChunkCacheEnabled === 'boolean' ? body.edgeChunkCacheEnabled : true;
  const note = typeof body.note === 'string' ? body.note.slice(0, 200) : '';
  const origins = Array.isArray(body.origins)
    ? body.origins.filter((v): v is string => typeof v === 'string')
    : [];

  try {
    const saved = await saveDownloadAccelConfig(costEnv.DB, {
      enabled,
      origins,
      note,
      edgeChunkCacheEnabled,
    });
    noteSecurityEvent(ctx, 'policy', `download_accel_updated:${saved.enabled ? saved.origins.join(',') : 'off'}`);
    return c.json({ config: saved });
  } catch (err) {
    throw new ApiError(err instanceof Error ? err.message : '加速配置参数无效', 400);
  }
});

gdriveRoutes.get('/accel-config', async (c) => {
  const costEnv = c.get('costEnv');
  const config = await getDownloadAccelConfig(costEnv.DB, costEnv);
  return c.json(toPublicDownloadAccelConfig(config));
});

gdriveRoutes.get('/admin/browse', async (c) => {
  requireCloudAdmin(c.get('cloudCtx'));
  const costEnv = c.get('costEnv');
  const creds = resolveGDriveCredentials(costEnv);
  if (!creds) {
    throw new ApiError('尚未配置谷歌云盘服务账号或专用共享目录 ID', 503);
  }

  const rawFolderId = c.req.query('folderId')?.trim() || creds.rootFolderId;
  const pageToken = c.req.query('pageToken')?.trim() || undefined;
  const result = await listGDriveFolderChildren(creds, rawFolderId, creds.rootFolderIds, pageToken);
  return c.json(result);
});

gdriveRoutes.get('/admin/shares', async (c) => {
  requireCloudAdmin(c.get('cloudCtx'));
  const costEnv = c.get('costEnv');
  const rows = await costEnv.DB.prepare('SELECT * FROM gdrive_shares ORDER BY created_at DESC LIMIT 200').all<GDriveShareRow>();
  const nowMs = Date.now();
  return c.json({
    shares: rows.results.map((row) => mapShareSummary(row, nowMs)),
  });
});

gdriveRoutes.post('/admin/shares', async (c) => {
  const ctx = c.get('cloudCtx');
  requireCloudAdmin(ctx);
  const costEnv = c.get('costEnv');
  const creds = resolveGDriveCredentials(costEnv);
  if (!creds) {
    throw new ApiError('尚未配置谷歌云盘服务账号或专用共享目录 ID', 503);
  }

  const body = object(await readBoundedJson(c.req.raw, 16384));
  const note = typeof body.note === 'string' ? text(body.note, '分享备注', 200, false) : '';
  const customTitle =
    typeof body.title === 'string' && body.title.trim()
      ? text(body.title, '分享标题', 120, false)
      : '';

  const rawIds: string[] = [];
  if (Array.isArray(body.driveFileIds) && body.driveFileIds.length > 0) {
    if (body.driveFileIds.length > MAX_BUNDLE_ITEMS) {
      throw new ApiError(`单次多选打包最多支持 ${MAX_BUNDLE_ITEMS} 个文件或目录`, 400);
    }
    const seen = new Set<string>();
    for (const rawItem of body.driveFileIds) {
      const id = assertValidDriveId(rawItem, '云盘文件或目录 ID');
      if (!seen.has(id)) {
        seen.add(id);
        rawIds.push(id);
      }
    }
  } else {
    rawIds.push(assertValidDriveId(body.driveFileId, '云盘文件或目录 ID'));
  }

  const maxDownloadsRaw = body.maxDownloads === undefined ? 20 : Number(body.maxDownloads);
  if (!Number.isInteger(maxDownloadsRaw) || maxDownloadsRaw < 1 || maxDownloadsRaw > 500) {
    throw new ApiError('最大提取次数需为 1～500 之间的整数', 400);
  }

  const expiresHoursRaw = body.expiresInHours === undefined ? 72 : Number(body.expiresInHours);
  if (!Number.isFinite(expiresHoursRaw) || expiresHoursRaw < 1 || expiresHoursRaw > 720) {
    throw new ApiError('有效期需为 1～720 小时', 400);
  }

  // Strictly prove every target resides within GDRIVE_ROOT_FOLDER_ID before creating share.
  // Share a request-scoped ancestor cache & subrequest budget so bundles stay under CF 50-subrequest limit.
  const ancestorCache = new Map<string, boolean>();
  const budget = { remaining: 38 };
  const verifiedEntries: GDriveBundleEntry[] = [];
  for (let i = 0; i < rawIds.length; i += 6) {
    const chunk = rawIds.slice(i, i + 6);
    const metas = await Promise.all(
      chunk.map((id) =>
        verifyGDriveFileWithinRoot(creds, id, creds.rootFolderIds, { ancestorCache, budget }),
      ),
    );
    for (const m of metas) {
      const entryKind: GDriveShareKind = m.mimeType === GDRIVE_FOLDER_MIME ? 'folder' : 'file';
      if (
        entryKind === 'file' &&
        m.mimeType.startsWith('application/vnd.google-apps.') &&
        !isGoogleWorkspaceDoc(m.mimeType)
      ) {
        throw new ApiError(`「${m.name}」为暂不支持导出的谷歌云端原生类型`, 415);
      }
      verifiedEntries.push({
        id: m.id,
        name: m.name,
        mimeType: m.mimeType,
        kind: entryKind,
        sizeBytes: m.sizeBytes,
        modifiedTime: m.modifiedTime,
      });
    }
  }

  const isBundle = verifiedEntries.length > 1;
  const singleEntry = verifiedEntries[0]!;
  const kind: GDriveShareKind = isBundle ? 'folder' : singleEntry.kind;
  const targetDriveFileId = isBundle
    ? `bundle:${JSON.stringify(verifiedEntries)}`
    : singleEntry.id;
  const targetName = isBundle
    ? customTitle || `${singleEntry.name} 等 ${verifiedEntries.length} 项`
    : customTitle || singleEntry.name;
  const targetMimeType = isBundle ? GDRIVE_BUNDLE_MIME : singleEntry.mimeType;
  const targetSizeBytes = isBundle
    ? verifiedEntries.reduce((sum, e) => sum + e.sizeBytes, 0)
    : singleEntry.sizeBytes;

  const customRaw = typeof body.passcode === 'string' && body.passcode.trim() ? body.passcode.trim() : '';
  const hasCustom = customRaw.length > 0;
  const maxAttempts = hasCustom ? 1 : 6;
  const nowIso = new Date().toISOString();
  const expiresAt = new Date(Date.now() + Math.round(expiresHoursRaw * 3600_000)).toISOString();
  const createdBy = ctx.user?.id ?? '';

  let shareId = '';
  let plainPasscode = '';
  let insertedRow: GDriveShareRow | null = null;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    plainPasscode = hasCustom ? passcode(customRaw) : generateSafePasscode(6);
    const normalized = plainPasscode.toLowerCase();
    const lookup = await hmacHex(costEnv.SESSION_SECRET, `gdrive-code:${normalized}`);
    const salt = randomHex().slice(0, 24);
    const digest = await deriveGDrivePasscodeDigest(normalized, salt, costEnv.SESSION_SECRET);
    shareId = `gds_${randomHex().slice(0, 20)}`;

    try {
      await costEnv.DB.prepare(
        `INSERT INTO gdrive_shares
         (id, kind, drive_file_id, name, mime_type, size_bytes, passcode_hash, passcode_salt, passcode_lookup, note, max_downloads, downloads, expires_at, revoked_at, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, NULL, ?, ?)`,
      )
        .bind(
          shareId,
          kind,
          targetDriveFileId,
          targetName,
          targetMimeType,
          targetSizeBytes,
          digest,
          salt,
          lookup,
          note,
          maxDownloadsRaw,
          expiresAt,
          createdBy,
          nowIso,
        )
        .run();

      insertedRow = {
        id: shareId,
        kind,
        drive_file_id: targetDriveFileId,
        name: targetName,
        mime_type: targetMimeType,
        size_bytes: targetSizeBytes,
        passcode_hash: digest,
        passcode_salt: salt,
        passcode_lookup: lookup,
        note,
        max_downloads: maxDownloadsRaw,
        downloads: 0,
        expires_at: expiresAt,
        revoked_at: null,
        created_by: createdBy,
        created_at: nowIso,
      };
      break;
    } catch (err) {
      const msg = String(err).toLowerCase();
      if (msg.includes('unique') || msg.includes('constraint')) {
        if (hasCustom) {
          throw new ApiError('该提取口令已被使用，请更换一个新的 6 位口令', 409);
        }
        continue;
      }
      throw err;
    }
  }

  if (!insertedRow) {
    throw new ApiError('生成唯一提取口令失败，请重试', 503);
  }

  noteSecurityEvent(ctx, 'policy', `gdrive_share_created:${shareId}:${kind}`);

  const origin = new URL(c.req.url).origin;
  const response: GDriveShareCreateResponse = {
    share: mapShareSummary(insertedRow),
    passcode: plainPasscode,
    shareUrl: `${origin}/vault?tab=gdrive&g=${encodeURIComponent(plainPasscode)}`,
  };
  return c.json(response, 201);
});

gdriveRoutes.post('/admin/shares/:shareId/revoke', async (c) => {
  const ctx = c.get('cloudCtx');
  requireCloudAdmin(ctx);
  const costEnv = c.get('costEnv');
  const shareId = c.req.param('shareId').trim();
  if (!shareId || !/^[A-Za-z0-9_-]{4,64}$/.test(shareId)) {
    throw new ApiError('分享标识无效', 400);
  }

  const existing = await costEnv.DB.prepare('SELECT id FROM gdrive_shares WHERE id=?')
    .bind(shareId)
    .first<{ id: string }>();
  if (!existing) {
    throw new ApiError('未找到对应的云盘分享', 404);
  }

  const nowIso = new Date().toISOString();
  const revokeEpoch = `${Date.now()}:${shareId}`;
  await costEnv.DB.batch([
    costEnv.DB.prepare('UPDATE gdrive_shares SET revoked_at = COALESCE(revoked_at, ?) WHERE id=?').bind(
      nowIso,
      shareId,
    ),
    costEnv.DB.prepare('DELETE FROM gdrive_tickets WHERE share_id=?').bind(shareId),
    costEnv.DB.prepare(
      `INSERT INTO admin_settings (key, data) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET data = excluded.data`,
    ).bind(GDRIVE_REVOKE_EPOCH_KEY, revokeEpoch),
  ]);
  evictTicketCacheForShare(shareId);

  noteSecurityEvent(ctx, 'policy', `gdrive_share_revoked:${shareId}`);
  void writeAppLog(
    costEnv,
    {
      level: 'info',
      source: 'server',
      category: 'gdrive',
      message: `管理员撤销云盘分享 (${shareId})`,
      path: new URL(c.req.url).pathname,
      method: 'POST',
      status: 200,
      visitorId: ctx.visitorId,
      address: ctx.address,
      meta: { shareId, revokeEpoch },
    },
    (p) => scheduleBackground(c, p),
  );
  return c.json({ ok: true, id: shareId, revokedAt: nowIso });
});

// ============================================================================
// Visitor Redeem, Folder Browse & Resumable Streaming Download
// ============================================================================

gdriveRoutes.post('/redeem', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');

  const inApp = detectInAppBrowser(c.req.header('user-agent') || '');
  if (inApp.blocked) {
    throw new ApiError(
      `当前为${inApp.appName}，不支持文件提取与下载。请点击右上角「···」选择在${inApp.recommendedBrowser}中打开后再提取（本次未消耗提取次数）`,
      403,
    );
  }

  const contentType = c.req.header('content-type') || '';
  if (!contentType.toLowerCase().includes('application/json')) {
    throw new ApiError('提取请求必须使用 JSON', 400);
  }

  const body = object(await readBoundedJson(c.req.raw, 4096));

  if (await isGDriveRedeemBlocked(costEnv.DB, ctx.visitorId, ctx.address)) {
    throw new ApiError('提取尝试过于频繁，请稍后再试', 429);
  }

  const rawCode = passcode(body.code);
  const normalized = rawCode.toLowerCase();

  let requestId = '';
  if (body.requestId !== undefined && body.requestId !== null && body.requestId !== '') {
    if (typeof body.requestId !== 'string' || body.requestId.trim().length > 128) {
      throw new ApiError('请求标识无效', 400);
    }
    requestId = body.requestId.trim();
  }

  const lookup = await hmacHex(costEnv.SESSION_SECRET, `gdrive-code:${normalized}`);
  const row = await costEnv.DB.prepare('SELECT * FROM gdrive_shares WHERE passcode_lookup=?')
    .bind(lookup)
    .first<GDriveShareRow>();

  let matchedShare: GDriveShareRow | null = null;
  if (row) {
    const computed = await deriveGDrivePasscodeDigest(normalized, row.passcode_salt, costEnv.SESSION_SECRET);
    if (await timingSafeEqualText(computed, row.passcode_hash)) {
      matchedShare = row;
    }
  }

  if (!matchedShare) {
    const blocked = await recordGDriveRedeemFailure(costEnv, ctx.visitorId, ctx.address);
    if (blocked) {
      throw new ApiError('提取尝试过于频繁，请稍后再试', 429);
    }
    return c.json({ error: '云盘提取口令无效或分享已失效' }, 401);
  }

  if (matchedShare.revoked_at !== null) {
    return c.json({ error: '该云盘分享已被撤销', code: 'share_revoked' }, 403);
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  if (Date.parse(matchedShare.expires_at) <= nowMs) {
    return c.json({ error: '该云盘分享已过期', code: 'share_expired' }, 410);
  }

  let singleFileMeta: GDriveFileMeta | null = null;
  if (matchedShare.kind === 'file') {
    const creds = resolveGDriveCredentials(costEnv);
    if (creds) {
      try {
        singleFileMeta = await verifyGDriveFileWithinRoot(
          creds,
          matchedShare.drive_file_id,
          creds.rootFolderIds,
        );
      } catch {
        singleFileMeta = null;
      }
    }
  }

  const buildPayload = (
    ticketId: string,
    ticketExpiresAt: string,
    remainingDownloads: number,
  ): GDriveRedeemResult => {
    const exportSpecs = getWorkspaceExportSpecs(matchedShare!.mime_type);
    const bundle = parseBundleEntries(matchedShare!.drive_file_id);
    return {
      ticketId,
      kind: matchedShare!.kind,
      name: matchedShare!.name,
      mimeType: matchedShare!.mime_type,
      sizeBytes: Number(matchedShare!.size_bytes),
      note: matchedShare!.note,
      isGoogleWorkspaceDoc: exportSpecs.length > 0,
      exportFormats: exportSpecs.map((s) => s.format),
      downloadUrl: matchedShare!.kind === 'file' ? `/api/gdrive/tickets/${ticketId}/download` : null,
      listUrl: matchedShare!.kind === 'folder' ? `/api/gdrive/tickets/${ticketId}/list` : null,
      remainingDownloads,
      expiresAt: ticketExpiresAt,
      ticketExpiresAt,
      shareExpiresAt: matchedShare!.expires_at,
      ...(bundle ? { isBundle: true, itemCount: bundle.length } : {}),
      ...(singleFileMeta
        ? {
            hasThumbnail: Boolean(singleFileMeta.hasThumbnail),
            mediaWidth: singleFileMeta.mediaWidth ?? null,
            mediaHeight: singleFileMeta.mediaHeight ?? null,
            durationMs: singleFileMeta.durationMs ?? null,
          }
        : {}),
    };
  };

  const ticketId = requestId
    ? `gdt_${(await hmacHex(costEnv.SESSION_SECRET, `gdrive-ticket:${matchedShare.id}:${ctx.visitorId}:${requestId}`)).slice(0, 28)}`
    : `gdt_${randomHex().slice(0, 28)}`;

  // Idempotent reuse of an already-issued valid ticket for the same visitor/request
  const existingTicket = requestId
    ? await costEnv.DB.prepare(
        'SELECT * FROM gdrive_tickets WHERE id=? AND share_id=? AND expires_at > ?',
      )
        .bind(ticketId, matchedShare.id, nowIso)
        .first<GDriveTicketRow>()
    : await costEnv.DB.prepare(
        'SELECT * FROM gdrive_tickets WHERE share_id=? AND visitor_id=? AND expires_at > ? ORDER BY expires_at DESC LIMIT 1',
      )
        .bind(matchedShare.id, ctx.visitorId, nowIso)
        .first<GDriveTicketRow>();

  if (existingTicket) {
    const remaining = Math.max(0, Number(matchedShare.max_downloads) - Number(matchedShare.downloads));
    return c.json(buildPayload(existingTicket.id, existingTicket.expires_at, remaining));
  }

  const ticketExpiresAt = new Date(
    Math.min(Date.parse(matchedShare.expires_at), nowMs + TICKET_MAX_TTL_MS),
  ).toISOString();

  // Atomic single-batch ticket issuance + conditional download count increment (B02 guarantee).
  // Statement 0 clears any already-expired ticket carrying the same idempotent requestId so reuse
  // after expiry cleanly issues a fresh ticket instead of returning the expired row as 200 OK.
  const batchRes = await costEnv.DB.batch([
    costEnv.DB.prepare('DELETE FROM gdrive_tickets WHERE id=? AND expires_at <= ?').bind(
      ticketId,
      nowIso,
    ),
    costEnv.DB.prepare(
      `INSERT OR IGNORE INTO gdrive_tickets (id, share_id, drive_file_id, kind, expires_at, visitor_id, created_at)
       SELECT ?, ?, ?, ?, ?, ?, ?
       FROM gdrive_shares
       WHERE id=? AND revoked_at IS NULL AND expires_at > ? AND downloads < max_downloads`,
    ).bind(
      ticketId,
      matchedShare.id,
      matchedShare.drive_file_id,
      matchedShare.kind,
      ticketExpiresAt,
      ctx.visitorId,
      nowIso,
      matchedShare.id,
      nowIso,
    ),
    costEnv.DB.prepare(
      `UPDATE gdrive_shares
       SET downloads = downloads + 1
       WHERE id=? AND revoked_at IS NULL AND expires_at > ? AND downloads < max_downloads
         AND (SELECT changes()) = 1`,
    ).bind(matchedShare.id, nowIso),
    costEnv.DB.prepare('SELECT downloads, max_downloads FROM gdrive_shares WHERE id=?').bind(matchedShare.id),
    costEnv.DB.prepare('SELECT * FROM gdrive_tickets WHERE id=? AND expires_at > ?').bind(
      ticketId,
      nowIso,
    ),
  ]);

  const issuedTicket = (batchRes[4]?.results?.[0] as GDriveTicketRow | undefined) ?? null;
  const freshCounts = (batchRes[3]?.results?.[0] as { downloads?: number; max_downloads?: number } | undefined) ?? null;

  if (!issuedTicket) {
    void writeAppLog(
      costEnv,
      {
        level: 'warn',
        source: 'server',
        category: 'gdrive',
        message: `云盘分享提取次数已用尽 (${matchedShare.id})`,
        path: new URL(c.req.url).pathname,
        method: 'POST',
        status: 410,
        visitorId: ctx.visitorId,
        address: ctx.address,
        meta: { shareId: matchedShare.id },
      },
      (p) => scheduleBackground(c, p),
    );
    return c.json({ error: '该云盘分享的提取次数已用尽', code: 'downloads_exhausted' }, 410);
  }

  const remaining = Math.max(
    0,
    Number(freshCounts?.max_downloads ?? matchedShare.max_downloads) -
      Number(freshCounts?.downloads ?? matchedShare.downloads),
  );
  void writeAppLog(
    costEnv,
    {
      level: 'info',
      source: 'server',
      category: 'gdrive',
      message: `云盘分享兑票成功 (${matchedShare.kind})`,
      path: new URL(c.req.url).pathname,
      method: 'POST',
      status: 200,
      visitorId: ctx.visitorId,
      address: ctx.address,
      meta: { shareId: matchedShare.id, kind: matchedShare.kind, remainingDownloads: remaining },
    },
    (p) => scheduleBackground(c, p),
  );
  return c.json(buildPayload(issuedTicket.id, issuedTicket.expires_at, remaining));
});

gdriveRoutes.get('/tickets/:ticketId/list', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');

  const exceeded = await countRateLimit(
    costEnv,
    `gdrive:stream:${ctx.address}`,
    STREAM_WINDOW_MS,
    STREAM_RATE_LIMIT,
  );
  if (exceeded) {
    throw new ApiError('请求过于频繁，请稍后再试', 429);
  }

  const creds = resolveGDriveCredentials(costEnv);
  if (!creds) {
    throw new ApiError('谷歌云盘代理尚未启用', 503);
  }

  const { ticket, share } = await resolveActiveTicketAndShare(costEnv.DB, c.req.param('ticketId'));
  if (ticket.kind !== 'folder') {
    throw new ApiError('该提取票据仅限单文件下载，不支持浏览目录', 403);
  }

  const pageToken = c.req.query('pageToken')?.trim() || undefined;
  const bundleEntries = parseBundleEntries(ticket.drive_file_id);
  if (bundleEntries) {
    const requestedFolderId = c.req.query('folderId')?.trim() || '';
    if (!requestedFolderId || requestedFolderId === 'bundle-root') {
      const baseItems = bundleEntries.map(bundleEntryToBrowseItem);
      // Best-effort lightweight enrichment for curated bundle files with shared ancestor cache & subrequest budget.
      const ancestorCache = new Map<string, boolean>();
      const budget = { remaining: 24 };
      const enrichedItems = await Promise.all(
        baseItems.map(async (item, idx) => {
          if (item.kind !== 'file' || idx >= 12) return item;
          try {
            const meta = await verifyGDriveFileWithinRoot(creds, item.id, creds.rootFolderIds, {
              ancestorCache,
              budget,
            });
            return {
              ...item,
              hasThumbnail: Boolean(meta.hasThumbnail),
              mediaWidth: meta.mediaWidth ?? null,
              mediaHeight: meta.mediaHeight ?? null,
              durationMs: meta.durationMs ?? null,
            };
          } catch {
            return item;
          }
        }),
      );
      const response: GDriveBrowseResponse = {
        folderId: 'bundle-root',
        folderName: share.name,
        isRoot: true,
        items: enrichedItems,
        nextPageToken: null,
      };
      return c.json(response);
    }

    const validSubId = assertValidDriveId(requestedFolderId, '子目录 ID');
    const scope = { budget: { remaining: 32 }, metadata: new Map<string, GDriveFileMeta>() };
    const allowedFolders = bundleEntries.filter((e) => e.kind === 'folder');
    let matchedAnchorId: string | null = null;
    for (const folderEntry of allowedFolders) {
      if (folderEntry.id === validSubId) {
        matchedAnchorId = folderEntry.id;
        break;
      }
      try {
        await verifyGDriveFileWithinRoot(creds, validSubId, folderEntry.id, scope);
        matchedAnchorId = folderEntry.id;
        break;
      } catch {
        if (scope.budget.remaining <= 0) throw new ApiError('目录校验预算已耗尽，请缩小分享范围', 429);
      }
    }
    if (!matchedAnchorId) {
      throw new ApiError('该目录不在本次授权分享的精选范围内', 403);
    }
    await verifyGDriveFileWithinRoot(creds, matchedAnchorId, creds.rootFolderIds, scope);
    const listing = await listGDriveFolderChildren(creds, validSubId, matchedAnchorId, pageToken);
    return c.json({ ...listing, isRoot: false });
  }

  const targetFolderId = c.req.query('folderId')?.trim() || ticket.drive_file_id;

  // Double boundary proof: first ensure shared folder is still inside any allowed root, then ensure requested folder is inside shared folder
  await verifyGDriveFileWithinRoot(creds, ticket.drive_file_id, creds.rootFolderIds);
  const listing = await listGDriveFolderChildren(creds, targetFolderId, ticket.drive_file_id, pageToken);
  return c.json(listing);
});

async function resolveAuthorizedTicketFile(
  creds: GDriveCredentials,
  ticket: GDriveTicketRow,
  requestedFileIdRaw: string | undefined,
): Promise<GDriveFileMeta> {
  let targetFileId: string;
  if (ticket.kind === 'file') {
    targetFileId = ticket.drive_file_id;
  } else {
    const requestedFileId = requestedFileIdRaw?.trim();
    if (!requestedFileId) {
      throw new ApiError('请指定要访问的文件 ID', 400);
    }
    targetFileId = assertValidDriveId(requestedFileId);
  }

  // Re-verify root boundary on every request so moving/unsharing a file takes effect immediately
  const bundleEntries = parseBundleEntries(ticket.drive_file_id);
  if (ticket.kind === 'file') {
    return verifyGDriveFileWithinRoot(creds, targetFileId, creds.rootFolderIds);
  }
  if (bundleEntries) {
    const directFile = bundleEntries.find((e) => e.kind === 'file' && e.id === targetFileId);
    if (directFile) {
      return verifyGDriveFileWithinRoot(creds, targetFileId, creds.rootFolderIds);
    }
    const scope = { budget: { remaining: 32 }, metadata: new Map<string, GDriveFileMeta>() };
    const allowedFolders = bundleEntries.filter((e) => e.kind === 'folder');
    for (const folderEntry of allowedFolders) {
      try {
        const file = await verifyGDriveFileWithinRoot(creds, targetFileId, folderEntry.id, scope);
        await verifyGDriveFileWithinRoot(creds, folderEntry.id, creds.rootFolderIds, scope);
        return file;
      } catch {
        if (scope.budget.remaining <= 0) throw new ApiError('目录校验预算已耗尽，请缩小分享范围', 429);
      }
    }
    throw new ApiError('该文件不在本次授权分享的精选列表中', 403);
  }
  await verifyGDriveFileWithinRoot(creds, ticket.drive_file_id, creds.rootFolderIds);
  return verifyGDriveFileWithinRoot(creds, targetFileId, ticket.drive_file_id);
}

const PREVIEW_FALLBACK_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
]);

gdriveRoutes.get('/tickets/:ticketId/preview', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');

  const exceeded = await countRateLimit(
    costEnv,
    `gdrive:stream:${ctx.address}`,
    STREAM_WINDOW_MS,
    STREAM_RATE_LIMIT,
  );
  if (exceeded) {
    throw new ApiError('预览请求过于频繁，请稍后再试', 429);
  }

  const creds = resolveGDriveCredentials(costEnv);
  if (!creds) {
    throw new ApiError('谷歌云盘代理尚未启用', 503);
  }

  const { ticket } = await resolveActiveTicketAndShare(costEnv.DB, c.req.param('ticketId'));
  const fileMeta = await resolveAuthorizedTicketFile(creds, ticket, c.req.query('fileId'));

  // Mark this caller IP as recently blocklist-verified for 15s so subsequent multi-range chunks
  // (`start > 0`) on the same warm ticket can run through the fast path (still checking D1 revocation & blocks).
  if (hotGdriveAllowedIps.size > 500) {
    hotGdriveAllowedIps.clear();
  }
  hotGdriveAllowedIps.set(extractHotClientIp(c.req.raw), Date.now() + HOT_ALLOWED_IP_TTL_MS);
  await enforceGdriveDailyLimit(costEnv, 128 * 1024);

  const rawSize = Number(c.req.query('size') ?? 960);
  const sizePx = Number.isFinite(rawSize) ? Math.max(240, Math.min(1280, Math.round(rawSize))) : 960;

  const thumb = await openGDriveThumbnailStream(creds, fileMeta, sizePx);
  if (thumb) {
    const headers = new Headers({
      'Content-Type': thumb.contentType,
      'Content-Disposition': 'inline',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "sandbox; default-src 'none'",
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'private, max-age=1800',
    });
    if (thumb.contentLength) headers.set('Content-Length', thumb.contentLength);
    return new Response(
      wrapStreamWithActualEgressMetering(thumb.body, costEnv, 128 * 1024, (p) => scheduleBackground(c, p)),
      { status: 200, headers },
    );
  }

  // Fallback for small raster images when Google Drive hasn't generated a thumbnailLink yet
  const baseMime = (fileMeta.mimeType || '').split(';')[0]!.trim().toLowerCase();
  if (PREVIEW_FALLBACK_IMAGE_MIMES.has(baseMime) && fileMeta.sizeBytes > 0 && fileMeta.sizeBytes <= 4 * 1024 * 1024) {
    const streamed = await openGDriveDownloadStream(creds, fileMeta, { method: 'GET' });
    const headers = new Headers({
      'Content-Type': baseMime,
      'Content-Disposition': 'inline',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "sandbox; default-src 'none'",
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'private, max-age=1800',
    });
    if (streamed.contentLength) headers.set('Content-Length', streamed.contentLength);
    return new Response(
      wrapStreamWithActualEgressMetering(streamed.body, costEnv, 128 * 1024, (p) => scheduleBackground(c, p)),
      { status: 200, headers },
    );
  }

  throw new ApiError('该文件暂无可用预览封面', 404);
});

gdriveRoutes.on(['GET', 'HEAD'], '/tickets/:ticketId/download', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');

  const exceeded = await countRateLimit(
    costEnv,
    `gdrive:stream:${ctx.address}`,
    STREAM_WINDOW_MS,
    STREAM_RATE_LIMIT,
  );
  if (exceeded) {
    throw new ApiError('下载请求过于频繁，请稍后再试', 429);
  }

  const creds = resolveGDriveCredentials(costEnv);
  if (!creds) {
    throw new ApiError('谷歌云盘代理尚未启用', 503);
  }

  const { ticket } = await resolveActiveTicketAndShare(costEnv.DB, c.req.param('ticketId'));
  const fileMeta = await resolveAuthorizedTicketFile(creds, ticket, c.req.query('fileId'));

  // Mark this caller IP as recently blocklist-verified for 15s so subsequent multi-range chunks
  // (`start > 0`) on the same warm ticket can run through the fast path (still checking D1 revocation & blocks).
  if (hotGdriveAllowedIps.size > 500) {
    hotGdriveAllowedIps.clear();
  }
  hotGdriveAllowedIps.set(extractHotClientIp(c.req.raw), Date.now() + HOT_ALLOWED_IP_TTL_MS);

  const exportFormat = c.req.query('export')?.trim() || null;
  const rangeHeader = c.req.header('range') ?? null;
  const isWorkspaceExport = isGoogleWorkspaceDoc(fileMeta.mimeType);
  const fixedRangeForQuota = parseBoundedFixedByteRange(rangeHeader, 2 * 1024 * 1024 * 1024);
  const estimatedTransferBytes =
    c.req.method === 'HEAD'
      ? 0
      : fixedRangeForQuota
        ? fixedRangeForQuota.length
        : isWorkspaceExport || fileMeta.sizeBytes <= 0
          ? WORKSPACE_EXPORT_MIN_RESERVE_BYTES
          : Math.max(0, Math.min(fileMeta.sizeBytes || 0, 2 * 1024 * 1024 * 1024));
  await enforceGdriveDailyLimit(costEnv, estimatedTransferBytes);

  const buildAsciiFallbackName = (name: string): string => {
    const dot = name.lastIndexOf('.');
    const ext = dot > 0 && dot < name.length - 1 ? name.slice(dot).replace(/[^A-Za-z0-9.]/g, '').slice(0, 12) : '';
    const base = (dot > 0 ? name.slice(0, dot) : name)
      .replace(/[^A-Za-z0-9._-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 80);
    return `${base || 'download'}${ext}`;
  };

  const buildDownloadHeaders = (params: {
    filename: string;
    upstreamContentType: string;
    isWorkspaceExport: boolean;
    wantsInline: boolean;
    acceptRanges: boolean;
    contentLength: string | null;
    contentRange: string | null;
    edgeCacheStatus?: 'HIT' | 'MISS' | 'BYPASS';
  }): Headers => {
    const asciiFallback = buildAsciiFallbackName(params.filename);
    const encodedUtf8 = encodeURIComponent(params.filename).replace(
      /[!'()*]/g,
      (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
    );
    const inlineSafeMime =
      params.wantsInline && !params.isWorkspaceExport
        ? resolveInlineSafeMediaMime(params.upstreamContentType, params.filename)
        : null;
    const lowerContentType = params.upstreamContentType.toLowerCase();
    const responseContentType = inlineSafeMime
      ? inlineSafeMime
      : !params.isWorkspaceExport &&
          (lowerContentType.startsWith('video/') || lowerContentType.startsWith('audio/'))
        ? 'application/octet-stream'
        : params.upstreamContentType;
    const dispositionKind = inlineSafeMime ? 'inline' : 'attachment';
    const headers = new Headers({
      'Content-Type': responseContentType,
      'Content-Disposition': `${dispositionKind}; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': inlineSafeMime
        ? "sandbox; default-src 'none'"
        : "sandbox allow-downloads; default-src 'none'",
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': inlineSafeMime ? 'private, max-age=300' : 'private, no-store',
    });
    if (params.acceptRanges) {
      headers.set('Accept-Ranges', 'bytes');
    }
    if (params.contentLength) {
      headers.set('Content-Length', params.contentLength);
    }
    if (params.contentRange) {
      headers.set('Content-Range', params.contentRange);
    }
    if (params.edgeCacheStatus) {
      headers.set('X-Edge-Chunk-Cache', params.edgeCacheStatus);
    }
    return headers;
  };

  const wantsInline = c.req.query('inline') === '1';
  const cacheableRange =
    c.req.method === 'GET' && !wantsInline && !isWorkspaceExport
      ? parseCacheableFixedByteRange(rangeHeader)
      : null;
  const accelCfg = cacheableRange ? await getDownloadAccelConfig(costEnv.DB, costEnv) : null;
  const edgeCache =
    cacheableRange && accelCfg?.edgeChunkCacheEnabled ? getEdgeDefaultCache() : null;
  const cacheVersionToken = fileMeta.modifiedTime || String(fileMeta.sizeBytes || 0);
  const edgeCacheReq =
    edgeCache && cacheableRange
      ? new Request(
          `https://gdrive-chunk-cache.internal/v1/${encodeURIComponent(fileMeta.id)}/${encodeURIComponent(cacheVersionToken)}/${cacheableRange.start}-${cacheableRange.end}`,
          { method: 'GET' },
        )
      : null;

  // Serve verified Range chunks directly from Cloudflare edge cache on HIT (0 Google Drive API calls)
  if (edgeCache && edgeCacheReq) {
    try {
      const hit = await edgeCache.match(edgeCacheReq);
      if (hit) {
        const origRange = hit.headers.get('x-orig-content-range');
        const origType = hit.headers.get('x-orig-content-type') || fileMeta.mimeType || 'application/octet-stream';
        const origLen = hit.headers.get('content-length');
        if (origRange) {
          const hitHeaders = buildDownloadHeaders({
            filename: fileMeta.name,
            upstreamContentType: origType,
            isWorkspaceExport: false,
            wantsInline: false,
            acceptRanges: true,
            contentLength: origLen,
            contentRange: origRange,
            edgeCacheStatus: 'HIT',
          });
          return new Response(hit.body, { status: 206, headers: hitHeaders });
        }
      }
    } catch {
      /* Edge cache lookup error falls back transparently to Google Drive upstream */
    }
  }

  const upstreamStartedAt = Date.now();
  const streamed = await openGDriveDownloadStream(creds, fileMeta, {
    rangeHeader,
    exportFormat,
    method: c.req.method === 'HEAD' ? 'HEAD' : 'GET',
  });
  const upstreamTtfbMs = Date.now() - upstreamStartedAt;

  // Log direct full-file downloads (1 entry per download) and any slow upstream Range seeks (>= 1.5s)
  if (c.req.method === 'GET' && (!rangeHeader || upstreamTtfbMs >= 1_500)) {
    const cfInfo = (c.req.raw as Request & { cf?: { colo?: string } }).cf;
    const reqUrl = new URL(c.req.url);
    void writeAppLog(
      costEnv,
      {
        level: upstreamTtfbMs >= 2_500 ? 'warn' : 'info',
        source: 'server',
        category: 'gdrive',
        message: !rangeHeader
          ? `云盘直传开始：${fileMeta.name}（上游首包 ${upstreamTtfbMs} ms）`
          : `云盘分片上游较慢：${fileMeta.name}（${upstreamTtfbMs} ms）`,
        path: reqUrl.pathname,
        method: 'GET',
        status: streamed.status,
        durationMs: upstreamTtfbMs,
        visitorId: ctx.visitorId,
        address: ctx.address,
        colo: typeof cfInfo?.colo === 'string' ? cfInfo.colo : 'LOCAL',
        host: reqUrl.host,
        meta: {
          fileName: fileMeta.name,
          sizeBytes: fileMeta.sizeBytes,
          range: rangeHeader,
          cacheable: Boolean(cacheableRange),
          edgeCache: edgeCache ? 'MISS' : 'BYPASS',
        },
      },
      (p) => scheduleBackground(c, p),
    );
  }

  let responseBody: ReadableStream<Uint8Array> | null = c.req.method === 'HEAD' ? null : streamed.body;
  let edgeCacheStatus: 'HIT' | 'MISS' | 'BYPASS' | undefined = edgeCache ? 'MISS' : undefined;

  // Store bounded 206 Range chunks as status 200 in Cloudflare Cache API (CF rejects status 206 in cache.put)
  if (
    edgeCache &&
    edgeCacheReq &&
    cacheableRange &&
    streamed.status === 206 &&
    streamed.body &&
    streamed.contentRange &&
    c.req.method === 'GET'
  ) {
    const [clientStream, cacheStream] = streamed.body.tee();
    responseBody = clientStream;
    const cacheHeaders = new Headers({
      'Content-Type': 'application/octet-stream',
      'Cache-Control': `public, max-age=${EDGE_CHUNK_CACHE_TTL_SECONDS}`,
      'X-Orig-Content-Range': streamed.contentRange,
      'X-Orig-Content-Type': streamed.contentType || fileMeta.mimeType || 'application/octet-stream',
    });
    if (streamed.contentLength) {
      cacheHeaders.set('Content-Length', streamed.contentLength);
    }
    const cacheResp = new Response(cacheStream, { status: 200, headers: cacheHeaders });
    scheduleBackground(c, edgeCache.put(edgeCacheReq, cacheResp));
  } else if (!edgeCache && rangeHeader) {
    edgeCacheStatus = 'BYPASS';
  }

  const headers = buildDownloadHeaders({
    filename: streamed.downloadFilename,
    upstreamContentType: streamed.contentType,
    isWorkspaceExport,
    wantsInline,
    acceptRanges: streamed.acceptRanges,
    contentLength: streamed.contentLength,
    contentRange: streamed.contentRange,
    edgeCacheStatus,
  });

  const needsRealByteMetering =
    c.req.method === 'GET' &&
    (isWorkspaceExport ||
      fileMeta.sizeBytes <= 0 ||
      (!fixedRangeForQuota && fileMeta.sizeBytes > estimatedTransferBytes));
  if (needsRealByteMetering && responseBody) {
    responseBody = wrapStreamWithActualEgressMetering(
      responseBody,
      costEnv,
      estimatedTransferBytes,
      (p) => scheduleBackground(c, p),
    );
  }

  return new Response(responseBody, {
    status: streamed.status,
    headers,
  });
});

/**
 * Zero-D1-blocking fast path for multi-range chunks (`start > 0`) of an already-verified warm
 * Google Drive ticket. Returns `null` to fall back seamlessly to the full middleware pipeline
 * whenever caches expire, a share is revoked, or parameters aren't fast-path eligible.
 */
export async function handleHotGdriveRangeDownload(
  request: Request,
  env: AppBindings,
  ticketId: string,
  waitUntil?: (promise: Promise<unknown>) => void,
): Promise<Response | null> {
  if (!canUseHotGdriveRangeFastPath(request, ticketId)) {
    return null;
  }
  const ip = extractHotClientIp(request);
  if (isHotGdriveIpRateLimited(ip)) {
    return Response.json({ error: '下载请求过于频繁，请稍后再试' }, { status: 429 });
  }
  const creds = resolveGDriveCredentials(env);
  if (!creds) return null;

  const warm = getWarmValidTicket(ticketId);
  if (!warm) return null;

  // Cross-isolate security & revocation verification (single read-only point lookup, 0 write locks)
  // Must run BEFORE serving Edge Cache HIT or upstream Drive stream!
  const resolvedAddr = await resolveClientAddress(request, env).catch(() => ({
    address: ip,
    addressSource: 'signed-proxy' as const,
    isSharedMirrorEgress: false,
  }));
  const guardRow = await env.DB.prepare(
    `SELECT
       (SELECT revoked_at FROM gdrive_shares WHERE id = ? LIMIT 1) AS share_revoked_at,
       (SELECT expires_at FROM gdrive_shares WHERE id = ? LIMIT 1) AS share_expires_at,
       (SELECT id FROM security_blocks WHERE (type = 'visitor' AND value = ?) OR (? = 0 AND type = 'ip' AND value = ?) LIMIT 1) AS block_id`,
  )
    .bind(
      warm.share.id,
      warm.share.id,
      warm.ticket.visitor_id || '',
      resolvedAddr.isSharedMirrorEgress ? 1 : 0,
      resolvedAddr.address,
    )
    .first<{
      share_revoked_at: string | null;
      share_expires_at: string | null;
      block_id: string | null;
    }>()
    .catch(() => null);

  if (!guardRow) return null;
  if (guardRow.block_id) {
    hotGdriveAllowedIps.delete(ip);
    return Response.json({ error: '此访问已被限制' }, { status: 403 });
  }
  if (
    guardRow.share_revoked_at !== null ||
    !guardRow.share_expires_at ||
    Date.parse(guardRow.share_expires_at) <= Date.now()
  ) {
    evictTicketCacheForShare(warm.share.id);
    return null;
  }

  const url = new URL(request.url);
  const rangeHeader = request.headers.get('range');
  const fastRange = parseBoundedFixedByteRange(rangeHeader, MAX_HOT_FASTPATH_RANGE_BYTES);
  if (!fastRange || fastRange.start <= 0) return null;
  const cacheableRange = parseCacheableFixedByteRange(rangeHeader);

  const fileMeta = await resolveAuthorizedTicketFile(
    creds,
    warm.ticket,
    url.searchParams.get('fileId') ?? undefined,
  );
  if (isGoogleWorkspaceDoc(fileMeta.mimeType)) return null;

  await meterHotGdriveRangeChunk(env, fastRange.length, waitUntil);

  const buildFastHeaders = (params: {
    upstreamContentType: string;
    contentLength: string | null;
    contentRange: string | null;
    edgeCacheStatus?: 'HIT' | 'MISS' | 'BYPASS';
  }): Headers => {
    const dot = fileMeta.name.lastIndexOf('.');
    const ext =
      dot > 0 && dot < fileMeta.name.length - 1
        ? fileMeta.name
            .slice(dot)
            .replace(/[^A-Za-z0-9.]/g, '')
            .slice(0, 12)
        : '';
    const base = (dot > 0 ? fileMeta.name.slice(0, dot) : fileMeta.name)
      .replace(/[^A-Za-z0-9._-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 80);
    const asciiFallback = `${base || 'download'}${ext}`;
    const encodedUtf8 = encodeURIComponent(fileMeta.name).replace(
      /[!'()*]/g,
      (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
    );
    const lowerType = params.upstreamContentType.toLowerCase();
    const contentType =
      lowerType.startsWith('video/') || lowerType.startsWith('audio/')
        ? 'application/octet-stream'
        : params.upstreamContentType;
    const headers = new Headers({
      'Content-Type': contentType,
      'Content-Disposition': `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "sandbox allow-downloads; default-src 'none'",
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'private, no-store',
      'Accept-Ranges': 'bytes',
    });
    if (params.contentLength) headers.set('Content-Length', params.contentLength);
    if (params.contentRange) headers.set('Content-Range', params.contentRange);
    if (params.edgeCacheStatus) headers.set('X-Edge-Chunk-Cache', params.edgeCacheStatus);
    return headers;
  };

  const accelCfg = cacheableRange ? await getDownloadAccelConfig(env.DB, env) : null;
  const edgeCache = cacheableRange && accelCfg?.edgeChunkCacheEnabled ? getEdgeDefaultCache() : null;
  const cacheVersionToken = fileMeta.modifiedTime || String(fileMeta.sizeBytes || 0);
  const edgeCacheReq =
    edgeCache && cacheableRange
      ? new Request(
          `https://gdrive-chunk-cache.internal/v1/${encodeURIComponent(fileMeta.id)}/${encodeURIComponent(cacheVersionToken)}/${cacheableRange.start}-${cacheableRange.end}`,
          { method: 'GET' },
        )
      : null;

  if (edgeCache && edgeCacheReq) {
    try {
      const hit = await edgeCache.match(edgeCacheReq);
      if (hit) {
        const origRange = hit.headers.get('x-orig-content-range');
        const origType =
          hit.headers.get('x-orig-content-type') || fileMeta.mimeType || 'application/octet-stream';
        const origLen = hit.headers.get('content-length');
        if (origRange) {
          return new Response(hit.body, {
            status: 206,
            headers: buildFastHeaders({
              upstreamContentType: origType,
              contentLength: origLen,
              contentRange: origRange,
              edgeCacheStatus: 'HIT',
            }),
          });
        }
      }
    } catch {
      /* Fall back transparently to Google Drive upstream */
    }
  }

  const streamed = await openGDriveDownloadStream(creds, fileMeta, {
    rangeHeader,
    method: 'GET',
  });

  let responseBody = streamed.body;
  let edgeCacheStatus: 'HIT' | 'MISS' | 'BYPASS' | undefined = edgeCache ? 'MISS' : 'BYPASS';

  if (edgeCache && edgeCacheReq && streamed.status === 206 && streamed.body && streamed.contentRange) {
    const [clientStream, cacheStream] = streamed.body.tee();
    responseBody = clientStream;
    const cacheHeaders = new Headers({
      'Content-Type': 'application/octet-stream',
      'Cache-Control': `public, max-age=${EDGE_CHUNK_CACHE_TTL_SECONDS}`,
      'X-Orig-Content-Range': streamed.contentRange,
      'X-Orig-Content-Type':
        streamed.contentType || fileMeta.mimeType || 'application/octet-stream',
    });
    if (streamed.contentLength) {
      cacheHeaders.set('Content-Length', streamed.contentLength);
    }
    const cacheResp = new Response(cacheStream, { status: 200, headers: cacheHeaders });
    const putPromise = edgeCache.put(edgeCacheReq, cacheResp).catch(() => {});
    if (waitUntil) waitUntil(putPromise);
    else void putPromise;
  }

  return new Response(responseBody, {
    status: streamed.status,
    headers: buildFastHeaders({
      upstreamContentType: streamed.contentType,
      contentLength: streamed.contentLength,
      contentRange: streamed.contentRange,
      edgeCacheStatus,
    }),
  });
}
