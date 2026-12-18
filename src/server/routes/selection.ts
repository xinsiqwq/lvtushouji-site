import { Hono, type Context } from 'hono';
import { ApiError } from '../../shared/errors';
import type { ExifSummary, Media } from '../../shared/types';
import type {
  SelectionAlbumMediaItem,
  SelectionAlbumPublicResponse,
  SelectionAlbumSummary,
  SelectionPickItem,
  SelectionPickStatus,
} from '../../shared/v70-contracts';
import { date, id, object, text } from '../../shared/validators';
import { writeAppLog } from '../lib/app-logger';
import {
  bumpLibraryVersion,
  canEditJourney,
  emitUserNotification,
  isOwnerOrAdmin,
  isSiteAdmin,
  unlockUserAchievement,
} from '../lib/authz';
import { queryInChunks } from '../lib/d1-batch';
import {
  countRateLimit,
  hmacHex,
  readBoundedJson,
  requireCloudUser,
  timingSafeEqualText,
} from '../middleware/security';
import type { AppBindings, AppVariables, CloudContext } from '../types';

export const selectionRoutes = new Hono<{ Bindings: AppBindings; Variables: AppVariables }>();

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

const ALBUM_TOKEN_RE = /^[A-Za-z0-9_-]{16,64}$/;
const SIGNED_GUEST_SESSION_RE = /^gs_([0-9a-f]{16})_([0-9a-f]{20})$/;
const MAX_MEDIA_PER_ALBUM = 300;
const MAX_EXPIRES_SECONDS = 365 * 86_400;
const DEFAULT_EXPIRES_SECONDS = 14 * 86_400;

export type SelectionAlbumRow = {
  id: string;
  owner_user_id: string;
  title: string;
  note: string;
  token_hash: string;
  token_salt: string;
  token_lookup: string;
  media_ids_json: string;
  max_picks: number;
  expires_at: string;
  revoked_at: string | null;
  created_at: string;
  updated_at: string;
};

type SelectionPickRow = {
  album_id: string;
  guest_session_id: string;
  media_id: string;
  guest_name: string;
  status: SelectionPickStatus;
  note: string;
  submitted_at: string | null;
  updated_at: string;
};

type MediaSelectRow = {
  id: string;
  data: string;
  owner_id: string;
};

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function generateAlbumToken(): string {
  const raw = crypto.getRandomValues(new Uint8Array(24));
  let binary = '';
  for (let i = 0; i < raw.length; i += 1) {
    binary += String.fromCharCode(raw[i]!);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function generateTokenSalt(): string {
  return toHex(crypto.getRandomValues(new Uint8Array(16)));
}

export async function computeSelectionTokenLookup(secret: string, token: string): Promise<string> {
  return hmacHex(secret, `selection-album-lookup:${token}`);
}

export async function computeSelectionTokenHash(
  secret: string,
  salt: string,
  token: string,
): Promise<string> {
  return hmacHex(secret, `selection-album-hash:${salt}:${token}`);
}

export function parseAlbumMediaIdsJson(raw: string | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string' && item.length > 0);
  } catch {
    return [];
  }
}

export type VerifiedAlbumTokenResult =
  | { status: 'ok'; row: SelectionAlbumRow; mediaIds: string[] }
  | { status: 'not_found' | 'revoked' | 'expired' };

/**
 * Verifies an album selection token using HMAC lookup + salted HMAC constant-time hash comparison.
 * Exported so `/api/files/:mediaId?album=<token>` shares the exact same verification logic.
 */
export async function verifySelectionAlbumToken(
  db: D1Database,
  sessionSecret: string,
  rawToken: string,
): Promise<VerifiedAlbumTokenResult> {
  const token = typeof rawToken === 'string' ? rawToken.trim() : '';
  if (!ALBUM_TOKEN_RE.test(token)) {
    return { status: 'not_found' };
  }
  const lookup = await computeSelectionTokenLookup(sessionSecret, token);
  const row = await db
    .prepare('SELECT * FROM gallery_selection_albums WHERE token_lookup = ? LIMIT 1')
    .bind(lookup)
    .first<SelectionAlbumRow>();
  if (!row) {
    return { status: 'not_found' };
  }
  const computedHash = await computeSelectionTokenHash(sessionSecret, row.token_salt, token);
  const validHash = await timingSafeEqualText(computedHash, row.token_hash);
  if (!validHash) {
    return { status: 'not_found' };
  }
  if (row.revoked_at !== null) {
    return { status: 'revoked' };
  }
  if (!Number.isFinite(Date.parse(row.expires_at)) || Date.parse(row.expires_at) <= Date.now()) {
    return { status: 'expired' };
  }
  return {
    status: 'ok',
    row,
    mediaIds: parseAlbumMediaIdsJson(row.media_ids_json),
  };
}

function requireSelectionManager(ctx: CloudContext): {
  ownerUserId: string;
  isAdmin: boolean;
  userId: string | null;
} {
  if (isSiteAdmin(ctx)) {
    return {
      ownerUserId: ctx.user ? ctx.user.id : '',
      isAdmin: true,
      userId: ctx.user ? ctx.user.id : null,
    };
  }
  const user = requireCloudUser(ctx);
  return {
    ownerUserId: user.id,
    isAdmin: false,
    userId: user.id,
  };
}

function parseMediaIdList(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new ApiError('请至少选择 1 张照片加入选片相册', 400);
  }
  if (raw.length > MAX_MEDIA_PER_ALBUM) {
    throw new ApiError(`单个选片相册最多包含 ${MAX_MEDIA_PER_ALBUM} 张照片`, 400);
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const mid = id(item);
    if (!seen.has(mid)) {
      seen.add(mid);
      out.push(mid);
    }
  }
  return out;
}

function parseMaxPicks(raw: unknown, defaultVal = 30): number {
  if (raw === undefined || raw === null) return defaultVal;
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0 || raw > MAX_MEDIA_PER_ALBUM) {
    throw new ApiError(`最大可选张数需为 0～${MAX_MEDIA_PER_ALBUM} 之间的整数`, 400);
  }
  return raw;
}

function parseExpiresAt(body: Record<string, unknown>, fallbackIso?: string): string {
  const nowMs = Date.now();
  if (body.expiresAt !== undefined && body.expiresAt !== null && String(body.expiresAt).trim() !== '') {
    const parsed = date(body.expiresAt, '过期时间', false)!;
    const ms = Date.parse(parsed);
    if (!Number.isFinite(ms) || ms <= nowMs) {
      throw new ApiError('过期时间必须晚于当前时间', 400);
    }
    if (ms - nowMs > MAX_EXPIRES_SECONDS * 1000) {
      throw new ApiError('选片相册有效期最长为 365 天', 400);
    }
    return new Date(ms).toISOString();
  }
  if (body.expiresIn !== undefined && body.expiresIn !== null) {
    const sec = Number(body.expiresIn);
    if (!Number.isFinite(sec) || sec < 60 || sec > MAX_EXPIRES_SECONDS) {
      throw new ApiError('有效期（秒）需在 60 秒～365 天之间', 400);
    }
    return new Date(nowMs + Math.round(sec) * 1000).toISOString();
  }
  if (body.expiresInDays !== undefined && body.expiresInDays !== null) {
    const days = Number(body.expiresInDays);
    if (!Number.isFinite(days) || days < 1 || days > 365) {
      throw new ApiError('有效期（天）需在 1～365 天之间', 400);
    }
    return new Date(nowMs + Math.round(days * 86_400) * 1000).toISOString();
  }
  return fallbackIso ?? new Date(nowMs + DEFAULT_EXPIRES_SECONDS * 1000).toISOString();
}

async function verifyMediaSelectableByCaller(
  db: D1Database,
  ctx: CloudContext,
  mediaIds: readonly string[],
): Promise<void> {
  const rows = await queryInChunks<{ id: string; owner_id: string }>(
    db,
    mediaIds,
    (chunk, ph) => db.prepare(`SELECT id, owner_id FROM media WHERE id IN (${ph})`).bind(...chunk),
  );

  const byId = new Map<string, string>();
  for (const r of rows) {
    byId.set(r.id, r.owner_id ?? '');
  }

  for (const mid of mediaIds) {
    if (!byId.has(mid)) {
      throw new ApiError(`选片相册引用的影像不存在: ${mid}`, 404);
    }
  }

  if (isSiteAdmin(ctx)) return;

  // Non-admin callers may only include media they own or media inside journeys they can edit
  const nonOwnedIds = mediaIds.filter((mid) => !isOwnerOrAdmin(ctx, byId.get(mid) ?? ''));
  if (nonOwnedIds.length === 0) return;

  const linked = await queryInChunks<{ media_id: string; journey_id: string; owner_id: string }>(
    db,
    nonOwnedIds,
    (chunk, ph) =>
      db
        .prepare(
          `SELECT jm.media_id, j.id AS journey_id, j.owner_id
           FROM journey_media jm
           JOIN journeys j ON j.id = jm.journey_id
           WHERE jm.media_id IN (${ph})`,
        )
        .bind(...chunk),
  );

  const journeyCache = new Map<string, boolean>();
  const editableMedia = new Set<string>();
  for (const link of linked) {
    let allowed = journeyCache.get(link.journey_id);
    if (allowed === undefined) {
      allowed = await canEditJourney(db, ctx, link.owner_id ?? '', link.journey_id);
      journeyCache.set(link.journey_id, allowed);
    }
    if (allowed) {
      editableMedia.add(link.media_id);
    }
  }

  for (const mid of nonOwnedIds) {
    if (!editableMedia.has(mid)) {
      throw new ApiError('无权将他人私有影像加入选片相册', 403);
    }
  }
}

function mapAlbumSummary(
  row: SelectionAlbumRow,
  stats?: { pickCount: number; guestCount: number },
): SelectionAlbumSummary {
  return {
    id: row.id,
    ownerUserId: row.owner_user_id || '',
    title: row.title,
    note: row.note || '',
    mediaIds: parseAlbumMediaIdsJson(row.media_ids_json),
    maxPicks: Number(row.max_picks),
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(stats ? { pickCount: stats.pickCount, guestCount: stats.guestCount } : {}),
  };
}

function mapPickRow(row: SelectionPickRow): SelectionPickItem {
  return {
    mediaId: row.media_id,
    status: row.status === 'maybe' ? 'maybe' : 'pick',
    note: row.note || '',
    guestName: row.guest_name || '',
    submittedAt: row.submitted_at ?? null,
    updatedAt: row.updated_at,
  };
}

function sanitizePublicExif(raw: ExifSummary | undefined): SelectionAlbumMediaItem['exif'] {
  if (!raw || typeof raw !== 'object') return undefined;
  const out: NonNullable<SelectionAlbumMediaItem['exif']> = {};
  if (typeof raw.make === 'string' && raw.make) out.make = raw.make;
  if (typeof raw.model === 'string' && raw.model) out.model = raw.model;
  if (typeof raw.lens === 'string' && raw.lens) out.lens = raw.lens;
  if (typeof raw.focalLength === 'string' && raw.focalLength) out.focalLength = raw.focalLength;
  if (typeof raw.aperture === 'string' && raw.aperture) out.aperture = raw.aperture;
  if (typeof raw.shutter === 'string' && raw.shutter) out.shutter = raw.shutter;
  if (typeof raw.iso === 'number' && Number.isFinite(raw.iso)) out.iso = raw.iso;
  return Object.keys(out).length > 0 ? out : undefined;
}

function buildPublicMediaItem(media: Media, token: string): SelectionAlbumMediaItem {
  const encodedToken = encodeURIComponent(token);
  const safeExif = sanitizePublicExif(media.exif);
  return {
    id: media.id,
    name: media.name,
    thumbnail: `/api/files/${media.id}?variant=thumbnail&album=${encodedToken}`,
    preview: `/api/files/${media.id}?variant=preview&album=${encodedToken}`,
    width: Number(media.width) || 1200,
    height: Number(media.height) || 800,
    takenAt: media.takenAt ?? null,
    caption: media.caption || '',
    ...(safeExif ? { exif: safeExif } : {}),
  };
}

function guestIdentityBinding(ctx: CloudContext): string {
  return ctx.user ? `u:${ctx.user.id}` : `v:${ctx.visitorId}`;
}

async function computeGuestSessionMac(
  secret: string,
  albumId: string,
  ctx: CloudContext,
  nonce: string,
): Promise<string> {
  const full = await hmacHex(
    secret,
    `selection-guest-session:${albumId}:${guestIdentityBinding(ctx)}:${nonce}`,
  );
  return full.slice(0, 20);
}

async function issueSignedGuestSessionId(
  secret: string,
  albumId: string,
  ctx: CloudContext,
): Promise<string> {
  const nonce = toHex(crypto.getRandomValues(new Uint8Array(8)));
  const mac = await computeGuestSessionMac(secret, albumId, ctx, nonce);
  return `gs_${nonce}_${mac}`;
}

async function verifySignedGuestSessionId(
  secret: string,
  albumId: string,
  ctx: CloudContext,
  candidate: string,
): Promise<boolean> {
  const match = SIGNED_GUEST_SESSION_RE.exec(candidate);
  if (!match) return false;
  const [, nonce, providedMac] = match;
  const expectedMac = await computeGuestSessionMac(secret, albumId, ctx, nonce!);
  return timingSafeEqualText(providedMac!, expectedMac);
}

async function resolveVerifiedGuestSessionId(
  c: Context<{ Bindings: AppBindings; Variables: AppVariables }>,
  costEnv: AppBindings,
  ctx: CloudContext,
  albumId: string,
  headerValue: string | undefined,
  queryOrBodyValue: unknown,
  allowGenerate: boolean,
): Promise<string> {
  const raw =
    (typeof headerValue === 'string' && headerValue.trim()) ||
    (typeof queryOrBodyValue === 'string' && queryOrBodyValue.trim()) ||
    '';
  if (!raw) {
    if (allowGenerate) {
      return issueSignedGuestSessionId(costEnv.SESSION_SECRET, albumId, ctx);
    }
    throw new ApiError('缺少有效的来宾会话标识 (guestSessionId)', 400);
  }
  const valid = await verifySignedGuestSessionId(costEnv.SESSION_SECRET, albumId, ctx, raw);
  if (valid) {
    return raw;
  }
  if (allowGenerate) {
    // Public GET with stale/unsigned/foreign guestSessionId receives a fresh visitor-bound signed session
    return issueSignedGuestSessionId(costEnv.SESSION_SECRET, albumId, ctx);
  }
  await writeAppLog(
    costEnv,
    {
      level: 'warn',
      source: 'server',
      category: 'selection',
      message: 'Rejected forged or mismatched guestSessionId on selection write',
      path: c.req.path,
      method: c.req.method,
      status: 403,
      visitorId: ctx.visitorId,
      address: ctx.address,
      meta: { albumId, actorBound: guestIdentityBinding(ctx) },
    },
    getWaitUntilSafe(c),
  );
  throw new ApiError('来宾会话签名无效或与当前访客身份不匹配，请刷新选片页面重试', 403);
}

function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

async function resolveNotificationTargetUserId(
  db: D1Database,
  ownerUserId: string,
): Promise<string | null> {
  if (ownerUserId) return ownerUserId;
  const adminRow = await db
    .prepare("SELECT id FROM users WHERE role = 'admin' AND status = 'active' ORDER BY created_at ASC LIMIT 1")
    .first<{ id: string }>();
  return adminRow?.id ?? null;
}

function rejectInvalidAlbumStatus(result: Exclude<VerifiedAlbumTokenResult, { status: 'ok' }>): never {
  if (result.status === 'revoked') {
    throw new ApiError('该选片相册链接已被撤销', 410);
  }
  if (result.status === 'expired') {
    throw new ApiError('该选片相册链接已过期', 410);
  }
  throw new ApiError('选片相册不存在或链接无效', 404);
}

// ============================================================================
// Owner / Admin Management Endpoints
// ============================================================================

selectionRoutes.get('/api/selection/albums', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const actor = requireSelectionManager(ctx);

  const albumRes = actor.isAdmin
    ? await costEnv.DB.prepare(
        'SELECT * FROM gallery_selection_albums ORDER BY created_at DESC, rowid DESC',
      ).all<SelectionAlbumRow>()
    : await costEnv.DB.prepare(
        'SELECT * FROM gallery_selection_albums WHERE owner_user_id = ? ORDER BY created_at DESC, rowid DESC',
      )
        .bind(actor.ownerUserId)
        .all<SelectionAlbumRow>();

  const albums = albumRes.results;
  const statsMap = new Map<string, { pickCount: number; guestCount: number }>();

  if (albums.length > 0) {
    const ids = albums.map((a) => a.id);
    const statRows = await queryInChunks<{
      album_id: string;
      pick_count: number;
      guest_count: number;
    }>(costEnv.DB, ids, (chunk, ph) =>
      costEnv.DB
        .prepare(
          `SELECT album_id,
                  COUNT(*) AS pick_count,
                  COUNT(DISTINCT guest_session_id) AS guest_count
           FROM gallery_selection_picks
           WHERE album_id IN (${ph})
           GROUP BY album_id`,
        )
        .bind(...chunk),
    );

    for (const row of statRows) {
      statsMap.set(row.album_id, {
        pickCount: Number(row.pick_count ?? 0),
        guestCount: Number(row.guest_count ?? 0),
      });
    }
  }

  return c.json({
    albums: albums.map((row) =>
      mapAlbumSummary(row, statsMap.get(row.id) ?? { pickCount: 0, guestCount: 0 }),
    ),
  });
});

selectionRoutes.post('/api/selection/albums', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const actor = requireSelectionManager(ctx);

  if (await countRateLimit(costEnv, `selection:create:${actor.ownerUserId || 'admin'}`, 10 * 60_000, 30)) {
    throw new ApiError('创建选片相册过于频繁，请稍后再试', 429);
  }

  const body = await readBoundedJson(c.req.raw, 65536);
  const title = text(body.title, '选片相册标题', 120, true);
  const note =
    body.note !== undefined && body.note !== null ? text(body.note, '选片说明', 1000, false) : '';
  const mediaIds = parseMediaIdList(body.mediaIds);
  const maxPicks = parseMaxPicks(body.maxPicks, 30);
  const expiresAt = parseExpiresAt(body);

  await verifyMediaSelectableByCaller(costEnv.DB, ctx, mediaIds);

  const albumId = `sel_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const rawToken = generateAlbumToken();
  const tokenSalt = generateTokenSalt();
  const [tokenLookup, tokenHash] = await Promise.all([
    computeSelectionTokenLookup(costEnv.SESSION_SECRET, rawToken),
    computeSelectionTokenHash(costEnv.SESSION_SECRET, tokenSalt, rawToken),
  ]);
  const nowIso = new Date().toISOString();

  await costEnv.DB.prepare(
    `INSERT INTO gallery_selection_albums
       (id, owner_user_id, title, note, token_hash, token_salt, token_lookup, media_ids_json,
        max_picks, expires_at, revoked_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
  )
    .bind(
      albumId,
      actor.ownerUserId,
      title,
      note,
      tokenHash,
      tokenSalt,
      tokenLookup,
      JSON.stringify(mediaIds),
      maxPicks,
      expiresAt,
      nowIso,
      nowIso,
    )
    .run();

  const album: SelectionAlbumSummary = {
    id: albumId,
    ownerUserId: actor.ownerUserId,
    title,
    note,
    mediaIds,
    maxPicks,
    expiresAt,
    revokedAt: null,
    createdAt: nowIso,
    updatedAt: nowIso,
    pickCount: 0,
    guestCount: 0,
  };

  return c.json(
    {
      album,
      token: rawToken,
      sharePath: `/selection/${rawToken}`,
    },
    201,
  );
});

selectionRoutes.patch('/api/selection/albums/:id', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  requireSelectionManager(ctx);
  const albumId = id(c.req.param('id'));

  const row = await costEnv.DB.prepare('SELECT * FROM gallery_selection_albums WHERE id = ?')
    .bind(albumId)
    .first<SelectionAlbumRow>();
  if (!row) {
    throw new ApiError('选片相册不存在', 404);
  }
  if (!isOwnerOrAdmin(ctx, row.owner_user_id)) {
    throw new ApiError('无权修改他人的选片相册', 403);
  }

  const body = await readBoundedJson(c.req.raw, 65536);
  const nextTitle =
    body.title !== undefined ? text(body.title, '选片相册标题', 120, true) : row.title;
  const nextNote =
    body.note !== undefined
      ? body.note === null
        ? ''
        : text(body.note, '选片说明', 1000, false)
      : row.note;
  const nextMediaIds =
    body.mediaIds !== undefined
      ? parseMediaIdList(body.mediaIds)
      : parseAlbumMediaIdsJson(row.media_ids_json);
  if (body.mediaIds !== undefined) {
    await verifyMediaSelectableByCaller(costEnv.DB, ctx, nextMediaIds);
  }
  const nextMaxPicks =
    body.maxPicks !== undefined ? parseMaxPicks(body.maxPicks, Number(row.max_picks)) : Number(row.max_picks);
  const nextExpiresAt =
    body.expiresAt !== undefined || body.expiresIn !== undefined || body.expiresInDays !== undefined
      ? parseExpiresAt(body, row.expires_at)
      : row.expires_at;
  const updatedAt = new Date().toISOString();

  await costEnv.DB.prepare(
    `UPDATE gallery_selection_albums
     SET title = ?, note = ?, media_ids_json = ?, max_picks = ?, expires_at = ?, updated_at = ?
     WHERE id = ?`,
  )
    .bind(nextTitle, nextNote, JSON.stringify(nextMediaIds), nextMaxPicks, nextExpiresAt, updatedAt, albumId)
    .run();

  const updatedRow: SelectionAlbumRow = {
    ...row,
    title: nextTitle,
    note: nextNote,
    media_ids_json: JSON.stringify(nextMediaIds),
    max_picks: nextMaxPicks,
    expires_at: nextExpiresAt,
    updated_at: updatedAt,
  };

  return c.json({ album: mapAlbumSummary(updatedRow) });
});

selectionRoutes.post('/api/selection/albums/:id/revoke', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  requireSelectionManager(ctx);
  const albumId = id(c.req.param('id'));

  const row = await costEnv.DB.prepare('SELECT * FROM gallery_selection_albums WHERE id = ?')
    .bind(albumId)
    .first<SelectionAlbumRow>();
  if (!row) {
    throw new ApiError('选片相册不存在', 404);
  }
  if (!isOwnerOrAdmin(ctx, row.owner_user_id)) {
    throw new ApiError('无权撤销他人的选片相册', 403);
  }

  const nowIso = new Date().toISOString();
  const revokedAt = row.revoked_at ?? nowIso;

  await costEnv.DB.prepare(
    `UPDATE gallery_selection_albums
     SET revoked_at = COALESCE(revoked_at, ?), updated_at = ?
     WHERE id = ?`,
  )
    .bind(nowIso, nowIso, albumId)
    .run();

  await bumpLibraryVersion(costEnv.DB);

  return c.json({
    ok: true,
    album: mapAlbumSummary({ ...row, revoked_at: revokedAt, updated_at: nowIso }),
  });
});

selectionRoutes.get('/api/selection/albums/:id/export', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const actor = requireSelectionManager(ctx);
  const albumId = id(c.req.param('id'));

  const formatRaw = (c.req.query('format') || 'json').toLowerCase();
  if (formatRaw !== 'json' && formatRaw !== 'csv' && formatRaw !== 'txt') {
    throw new ApiError('导出格式必须为 json、csv 或 txt', 400);
  }

  const row = await costEnv.DB.prepare('SELECT * FROM gallery_selection_albums WHERE id = ?')
    .bind(albumId)
    .first<SelectionAlbumRow>();
  if (!row) {
    throw new ApiError('选片相册不存在', 404);
  }
  if (!isOwnerOrAdmin(ctx, row.owner_user_id)) {
    throw new ApiError('无权导出他人的选片结果', 403);
  }

  const mediaIds = parseAlbumMediaIdsJson(row.media_ids_json);
  const mediaNameMap = new Map<string, string>();
  if (mediaIds.length > 0) {
    const mediaRows = await queryInChunks<{ id: string; data: string }>(
      costEnv.DB,
      mediaIds,
      (chunk, ph) =>
        costEnv.DB.prepare(`SELECT id, data FROM media WHERE id IN (${ph})`).bind(...chunk),
    );
    for (const mr of mediaRows) {
      try {
        const parsed = JSON.parse(mr.data) as Media;
        mediaNameMap.set(mr.id, parsed.name || `${mr.id}.jpg`);
      } catch {
        mediaNameMap.set(mr.id, `${mr.id}.jpg`);
      }
    }
  }

  const pickRes = await costEnv.DB.prepare(
    `SELECT * FROM gallery_selection_picks
     WHERE album_id = ?
     ORDER BY guest_session_id ASC, updated_at ASC`,
  )
    .bind(albumId)
    .all<SelectionPickRow>();
  const picks = pickRes.results;

  // P3-8: Keep GET /export strictly read-only (achievement unlock moved to POST /submit)
  let achievementUnlocked = false;
  const achUserId = actor.userId || row.owner_user_id;
  if (achUserId) {
    const existingAch = await costEnv.DB.prepare(
      "SELECT 1 AS ok FROM user_achievements WHERE user_id = ? AND achievement_id = 'first_selection_completed' LIMIT 1",
    )
      .bind(achUserId)
      .first<{ ok: number }>();
    achievementUnlocked = Boolean(existingAch);
  }

  // Build guest summaries and unique picked filenames
  const guestMap = new Map<
    string,
    {
      guestSessionId: string;
      guestName: string;
      pickCount: number;
      maybeCount: number;
      submittedAt: string | null;
      filenames: string[];
    }
  >();

  const pickedFilenameSet = new Set<string>();
  const enrichedPicks = picks.map((p) => {
    const filename = mediaNameMap.get(p.media_id) ?? `${p.media_id}`;
    if (p.status === 'pick') {
      pickedFilenameSet.add(filename);
    }
    let guest = guestMap.get(p.guest_session_id);
    if (!guest) {
      guest = {
        guestSessionId: p.guest_session_id,
        guestName: p.guest_name || '匿名来宾',
        pickCount: 0,
        maybeCount: 0,
        submittedAt: p.submitted_at,
        filenames: [],
      };
      guestMap.set(p.guest_session_id, guest);
    }
    if (p.guest_name && guest.guestName === '匿名来宾') {
      guest.guestName = p.guest_name;
    }
    if (p.submitted_at && (!guest.submittedAt || p.submitted_at > guest.submittedAt)) {
      guest.submittedAt = p.submitted_at;
    }
    if (p.status === 'pick') {
      guest.pickCount += 1;
      guest.filenames.push(filename);
    } else {
      guest.maybeCount += 1;
    }
    return {
      guestSessionId: p.guest_session_id,
      guestName: p.guest_name || '匿名来宾',
      mediaId: p.media_id,
      filename,
      status: p.status,
      note: p.note || '',
      submittedAt: p.submitted_at ?? null,
      updatedAt: p.updated_at,
    };
  });

  const guests = [...guestMap.values()];
  const pickedFilenames = [...pickedFilenameSet];

  if (formatRaw === 'csv') {
    const header = 'guest_session_id,guest_name,media_id,filename,status,note,submitted_at,updated_at';
    const lines = enrichedPicks.map((item) =>
      [
        item.guestSessionId,
        item.guestName,
        item.mediaId,
        item.filename,
        item.status,
        item.note,
        item.submittedAt ?? '',
        item.updatedAt,
      ]
        .map(csvCell)
        .join(','),
    );
    const csv = `\uFEFF${[header, ...lines].join('\r\n')}\r\n`;
    return new Response(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="selection-${albumId}.csv"`,
        'Cache-Control': 'no-store',
      },
    });
  }

  if (formatRaw === 'txt') {
    const lines: string[] = [
      `# 选片清单：${row.title}`,
      `# 来宾人数：${guests.length} · 确认入选文件：${pickedFilenames.length} 张`,
      ...guests.map(
        (g) =>
          `# 来宾 ${g.guestName} (${g.guestSessionId}): 确认 ${g.pickCount} 张 / 待定 ${g.maybeCount} 张${g.submittedAt ? ` · 已提交 ${g.submittedAt}` : ' · 未提交'}`,
      ),
      '',
      ...pickedFilenames,
    ];
    return new Response(`${lines.join('\n')}\n`, {
      status: 200,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Disposition': `attachment; filename="selection-${albumId}.txt"`,
        'Cache-Control': 'no-store',
      },
    });
  }

  return c.json({
    album: mapAlbumSummary(row, {
      pickCount: picks.length,
      guestCount: guests.length,
    }),
    summary: {
      guestCount: guests.length,
      totalPicks: enrichedPicks.filter((p) => p.status === 'pick').length,
      totalMaybe: enrichedPicks.filter((p) => p.status === 'maybe').length,
      uniquePickedFiles: pickedFilenames.length,
    },
    pickedFilenames,
    guests,
    picks: enrichedPicks,
    achievementUnlocked,
  });
});

// ============================================================================
// Public Guest Endpoints (NO login required; rate-limited; guest_session_id isolated)
// ============================================================================

selectionRoutes.get('/api/selection/public/:token', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');

  const limited = await Promise.all([
    countRateLimit(costEnv, `selection:pub:get:visitor:${ctx.visitorId}`, 60_000, 60),
    countRateLimit(costEnv, `selection:pub:get:ip:${ctx.address}`, 60_000, 120),
  ]);
  if (limited.some(Boolean)) {
    throw new ApiError('访问过于频繁，请稍后再试', 429);
  }

  const rawToken = c.req.param('token');
  const verified = await verifySelectionAlbumToken(costEnv.DB, costEnv.SESSION_SECRET, rawToken);
  if (verified.status !== 'ok') {
    rejectInvalidAlbumStatus(verified);
  }

  const { row, mediaIds } = verified;
  const guestSessionId = await resolveVerifiedGuestSessionId(
    c,
    costEnv,
    ctx,
    row.id,
    c.req.header('x-guest-session-id') ?? c.req.header('x-selection-guest-id'),
    c.req.query('guestSessionId'),
    true,
  );

  const mediaById = new Map<string, Media>();
  if (mediaIds.length > 0) {
    const mediaRows = await queryInChunks<MediaSelectRow>(costEnv.DB, mediaIds, (chunk, ph) =>
      costEnv.DB
        .prepare(`SELECT id, data, owner_id FROM media WHERE id IN (${ph})`)
        .bind(...chunk),
    );
    for (const mr of mediaRows) {
      try {
        mediaById.set(mr.id, JSON.parse(mr.data) as Media);
      } catch {
        /* ignore malformed row */
      }
    }
  }

  const media: SelectionAlbumMediaItem[] = [];
  for (const mid of mediaIds) {
    const item = mediaById.get(mid);
    if (item) {
      media.push(buildPublicMediaItem(item, rawToken));
    }
  }

  const pickRows = await costEnv.DB.prepare(
    `SELECT * FROM gallery_selection_picks
     WHERE album_id = ? AND guest_session_id = ?
     ORDER BY updated_at ASC`,
  )
    .bind(row.id, guestSessionId)
    .all<SelectionPickRow>();

  const payload: SelectionAlbumPublicResponse = {
    album: {
      id: row.id,
      title: row.title,
      note: row.note || '',
      maxPicks: Number(row.max_picks),
      expiresAt: row.expires_at,
    },
    media,
    myPicks: pickRows.results.map(mapPickRow),
    guestSessionId,
  };

  return c.json(payload, 200, {
    'X-Guest-Session-Id': guestSessionId,
    'Cache-Control': 'no-store',
  });
});

selectionRoutes.put('/api/selection/public/:token/picks', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');

  const limited = await Promise.all([
    countRateLimit(costEnv, `selection:pub:picks:visitor:${ctx.visitorId}`, 60_000, 120),
    countRateLimit(costEnv, `selection:pub:picks:ip:${ctx.address}`, 60_000, 240),
  ]);
  if (limited.some(Boolean)) {
    throw new ApiError('选片操作过于频繁，请稍后再试', 429);
  }

  const rawToken = c.req.param('token');
  const verified = await verifySelectionAlbumToken(costEnv.DB, costEnv.SESSION_SECRET, rawToken);
  if (verified.status !== 'ok') {
    rejectInvalidAlbumStatus(verified);
  }

  const body = await readBoundedJson(c.req.raw, 32768);
  const guestSessionId = await resolveVerifiedGuestSessionId(
    c,
    costEnv,
    ctx,
    verified.row.id,
    c.req.header('x-guest-session-id') ?? c.req.header('x-selection-guest-id'),
    body.guestSessionId ?? body.guest_session_id,
    false,
  );

  const defaultGuestName =
    body.guestName !== undefined && body.guestName !== null
      ? text(body.guestName, '来宾称呼', 60, false)
      : '';

  const albumMediaSet = new Set(verified.mediaIds);
  const replaceAll = body.replace === true;

  type PickOp = {
    mediaId: string;
    status: SelectionPickStatus | null;
    note: string;
    guestName: string;
  };

  const ops: PickOp[] = [];
  if (Array.isArray(body.picks)) {
    if (body.picks.length > MAX_MEDIA_PER_ALBUM) {
      throw new ApiError(`单次选片提交不能超过 ${MAX_MEDIA_PER_ALBUM} 条`, 400);
    }
    for (const rawItem of body.picks) {
      const entry = object(rawItem);
      const mid = id(entry.mediaId);
      if (!albumMediaSet.has(mid)) {
        throw new ApiError(`影像 ${mid} 不属于当前选片相册`, 400);
      }
      let status: SelectionPickStatus | null;
      if (entry.status === null || entry.status === 'remove' || entry.status === '') {
        status = null;
      } else if (entry.status === 'pick' || entry.status === 'maybe') {
        status = entry.status;
      } else {
        throw new ApiError('选片状态必须为 pick、maybe 或 remove', 400);
      }
      const note =
        entry.note !== undefined && entry.note !== null
          ? text(entry.note, '照片批注', 300, false)
          : '';
      const guestName =
        entry.guestName !== undefined && entry.guestName !== null
          ? text(entry.guestName, '来宾称呼', 60, false)
          : defaultGuestName;
      ops.push({ mediaId: mid, status, note, guestName });
    }
  } else {
    const mid = id(body.mediaId);
    if (!albumMediaSet.has(mid)) {
      throw new ApiError(`影像 ${mid} 不属于当前选片相册`, 400);
    }
    let status: SelectionPickStatus | null;
    if (body.status === null || body.status === 'remove' || body.status === '') {
      status = null;
    } else if (body.status === 'pick' || body.status === 'maybe') {
      status = body.status;
    } else {
      throw new ApiError('选片状态必须为 pick、maybe 或 remove', 400);
    }
    const note =
      body.note !== undefined && body.note !== null
        ? text(body.note, '照片批注', 300, false)
        : '';
    ops.push({ mediaId: mid, status, note, guestName: defaultGuestName });
  }

  const existingRows = await costEnv.DB.prepare(
    'SELECT * FROM gallery_selection_picks WHERE album_id = ? AND guest_session_id = ?',
  )
    .bind(verified.row.id, guestSessionId)
    .all<SelectionPickRow>();

  const simulated = new Map<string, SelectionPickStatus>();
  if (!replaceAll) {
    for (const r of existingRows.results) {
      simulated.set(r.media_id, r.status);
    }
  }
  for (const op of ops) {
    if (op.status === null) {
      simulated.delete(op.mediaId);
    } else {
      simulated.set(op.mediaId, op.status);
    }
  }

  const maxPicks = Number(verified.row.max_picks);
  if (maxPicks > 0) {
    let pickCount = 0;
    for (const st of simulated.values()) {
      if (st === 'pick') pickCount += 1;
    }
    if (pickCount > maxPicks) {
      throw new ApiError(`最多只能确认选择 ${maxPicks} 张照片`, 400);
    }
  }

  const nowIso = new Date().toISOString();
  const stmts: D1PreparedStatement[] = [];
  if (replaceAll) {
    stmts.push(
      costEnv.DB.prepare(
        'DELETE FROM gallery_selection_picks WHERE album_id = ? AND guest_session_id = ?',
      ).bind(verified.row.id, guestSessionId),
    );
  }

  for (const op of ops) {
    if (op.status === null) {
      if (!replaceAll) {
        stmts.push(
          costEnv.DB.prepare(
            'DELETE FROM gallery_selection_picks WHERE album_id = ? AND guest_session_id = ? AND media_id = ?',
          ).bind(verified.row.id, guestSessionId, op.mediaId),
        );
      }
    } else {
      stmts.push(
        costEnv.DB.prepare(
          `INSERT INTO gallery_selection_picks
             (album_id, guest_session_id, media_id, guest_name, status, note, submitted_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, NULL, ?)
           ON CONFLICT(album_id, guest_session_id, media_id) DO UPDATE SET
             guest_name = CASE WHEN excluded.guest_name != '' THEN excluded.guest_name ELSE guest_name END,
             status = excluded.status,
             note = excluded.note,
             updated_at = excluded.updated_at`,
        ).bind(verified.row.id, guestSessionId, op.mediaId, op.guestName, op.status, op.note, nowIso),
      );
    }
  }

  if (stmts.length > 0) {
    // P2-10: Atomic D1 batch guard aborts the transaction if concurrent picks push count over max_picks
    if (maxPicks > 0) {
      stmts.push(
        costEnv.DB.prepare(
          `SELECT CASE
             WHEN (SELECT COUNT(*) FROM gallery_selection_picks
                   WHERE album_id = ? AND guest_session_id = ? AND status = 'pick') <= ?
             THEN 1
             ELSE json('max_picks_exceeded')
           END`,
        ).bind(verified.row.id, guestSessionId, maxPicks),
      );
    }
    try {
      await costEnv.DB.batch(stmts);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (maxPicks > 0 && /malformed json|max_picks_exceeded/i.test(msg)) {
        await writeAppLog(
          costEnv,
          {
            level: 'warn',
            source: 'server',
            category: 'selection',
            message: 'Selection max_picks exceeded under concurrency; batch rolled back',
            path: c.req.path,
            method: c.req.method,
            status: 400,
            visitorId: ctx.visitorId,
            address: ctx.address,
            meta: { albumId: verified.row.id, maxPicks, opCount: ops.length },
          },
          getWaitUntilSafe(c),
        );
        throw new ApiError(`最多只能确认选择 ${maxPicks} 张照片`, 400);
      }
      throw err;
    }
  }

  const updatedRows = await costEnv.DB.prepare(
    `SELECT * FROM gallery_selection_picks
     WHERE album_id = ? AND guest_session_id = ?
     ORDER BY updated_at ASC`,
  )
    .bind(verified.row.id, guestSessionId)
    .all<SelectionPickRow>();

  // P2-10: Post-write defensive verification & rollback if max_picks is still exceeded
  if (maxPicks > 0) {
    const persistedPicks = updatedRows.results.filter((r) => r.status === 'pick').length;
    if (persistedPicks > maxPicks) {
      const prevByMedia = new Map<string, SelectionPickRow>(
        existingRows.results.map((r) => [r.media_id, r]),
      );
      const rollbackStmts: D1PreparedStatement[] = [];
      if (replaceAll) {
        rollbackStmts.push(
          costEnv.DB.prepare(
            'DELETE FROM gallery_selection_picks WHERE album_id = ? AND guest_session_id = ?',
          ).bind(verified.row.id, guestSessionId),
        );
        for (const prev of existingRows.results) {
          rollbackStmts.push(
            costEnv.DB.prepare(
              `INSERT INTO gallery_selection_picks
                 (album_id, guest_session_id, media_id, guest_name, status, note, submitted_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            ).bind(
              prev.album_id,
              prev.guest_session_id,
              prev.media_id,
              prev.guest_name,
              prev.status,
              prev.note,
              prev.submitted_at,
              prev.updated_at,
            ),
          );
        }
      } else {
        for (const op of ops) {
          const prev = prevByMedia.get(op.mediaId);
          if (prev) {
            rollbackStmts.push(
              costEnv.DB.prepare(
                `INSERT INTO gallery_selection_picks
                   (album_id, guest_session_id, media_id, guest_name, status, note, submitted_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(album_id, guest_session_id, media_id) DO UPDATE SET
                   guest_name = excluded.guest_name,
                   status = excluded.status,
                   note = excluded.note,
                   submitted_at = excluded.submitted_at,
                   updated_at = excluded.updated_at`,
              ).bind(
                prev.album_id,
                prev.guest_session_id,
                prev.media_id,
                prev.guest_name,
                prev.status,
                prev.note,
                prev.submitted_at,
                prev.updated_at,
              ),
            );
          } else {
            rollbackStmts.push(
              costEnv.DB.prepare(
                'DELETE FROM gallery_selection_picks WHERE album_id = ? AND guest_session_id = ? AND media_id = ?',
              ).bind(verified.row.id, guestSessionId, op.mediaId),
            );
          }
        }
      }
      if (rollbackStmts.length > 0) {
        await costEnv.DB.batch(rollbackStmts);
      }
      await writeAppLog(
        costEnv,
        {
          level: 'warn',
          source: 'server',
          category: 'selection',
          message: 'Selection max_picks exceeded after write; rolled back to previous snapshot',
          path: c.req.path,
          method: c.req.method,
          status: 400,
          visitorId: ctx.visitorId,
          address: ctx.address,
          meta: { albumId: verified.row.id, maxPicks, persistedPicks },
        },
        getWaitUntilSafe(c),
      );
      throw new ApiError(`最多只能确认选择 ${maxPicks} 张照片`, 400);
    }
  }

  return c.json({
    guestSessionId,
    myPicks: updatedRows.results.map(mapPickRow),
  });
});

selectionRoutes.post('/api/selection/public/:token/submit', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');

  const limited = await Promise.all([
    countRateLimit(costEnv, `selection:pub:submit:visitor:${ctx.visitorId}`, 15 * 60_000, 10),
    countRateLimit(costEnv, `selection:pub:submit:ip:${ctx.address}`, 15 * 60_000, 20),
  ]);
  if (limited.some(Boolean)) {
    throw new ApiError('提交过于频繁，请稍后再试', 429);
  }

  const rawToken = c.req.param('token');
  const verified = await verifySelectionAlbumToken(costEnv.DB, costEnv.SESSION_SECRET, rawToken);
  if (verified.status !== 'ok') {
    rejectInvalidAlbumStatus(verified);
  }

  const body = await readBoundedJson(c.req.raw, 8192);
  const guestSessionId = await resolveVerifiedGuestSessionId(
    c,
    costEnv,
    ctx,
    verified.row.id,
    c.req.header('x-guest-session-id') ?? c.req.header('x-selection-guest-id'),
    body.guestSessionId ?? body.guest_session_id,
    false,
  );
  const guestName =
    body.guestName !== undefined && body.guestName !== null
      ? text(body.guestName, '来宾称呼', 60, false)
      : '';

  const currentRows = await costEnv.DB.prepare(
    'SELECT * FROM gallery_selection_picks WHERE album_id = ? AND guest_session_id = ?',
  )
    .bind(verified.row.id, guestSessionId)
    .all<SelectionPickRow>();

  if (currentRows.results.length === 0) {
    throw new ApiError('请至少先选择一张照片后再提交选片', 400);
  }

  const submittedAt = new Date().toISOString();
  await costEnv.DB.prepare(
    `UPDATE gallery_selection_picks
     SET submitted_at = ?,
         guest_name = CASE WHEN ? != '' THEN ? ELSE guest_name END,
         updated_at = ?
     WHERE album_id = ? AND guest_session_id = ?`,
  )
    .bind(submittedAt, guestName, guestName, submittedAt, verified.row.id, guestSessionId)
    .run();

  const updatedRows = await costEnv.DB.prepare(
    `SELECT * FROM gallery_selection_picks
     WHERE album_id = ? AND guest_session_id = ?
     ORDER BY updated_at ASC`,
  )
    .bind(verified.row.id, guestSessionId)
    .all<SelectionPickRow>();

  const effectiveName =
    guestName || updatedRows.results.find((r) => r.guest_name)?.guest_name || '匿名来宾';
  const pickCount = updatedRows.results.filter((r) => r.status === 'pick').length;
  const maybeCount = updatedRows.results.filter((r) => r.status === 'maybe').length;

  const notifyUserId = await resolveNotificationTargetUserId(costEnv.DB, verified.row.owner_user_id);
  let notificationInserted = false;
  let achievementUnlocked = false;
  if (notifyUserId) {
    const notified = await emitUserNotification(costEnv.DB, {
      userId: notifyUserId,
      kind: 'selection_submitted',
      dedupeKey: `selection_submitted:${verified.row.id}:${guestSessionId}`,
      actorUserId: ctx.user?.id ?? '',
      actorName: effectiveName,
      targetKind: 'selection_album',
      targetId: verified.row.id,
      title: `选片相册「${verified.row.title}」收到新选片`,
      body: `${effectiveName} 提交了 ${pickCount} 张入选、${maybeCount} 张待定照片。`,
    });
    notificationInserted = notified.inserted;

    // P3-8: Unlock owner achievement on explicit POST /submit write (removed from read-only GET /export)
    const ach = await unlockUserAchievement(
      costEnv.DB,
      notifyUserId,
      'first_selection_completed',
      verified.row.id,
      { notify: true },
    );
    achievementUnlocked = ach.unlocked;
  }

  return c.json({
    ok: true,
    guestSessionId,
    submittedAt,
    pickCount,
    maybeCount,
    notificationInserted,
    achievementUnlocked,
    myPicks: updatedRows.results.map(mapPickRow),
  });
});
