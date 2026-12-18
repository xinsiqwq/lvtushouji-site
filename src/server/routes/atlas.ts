import { Hono, type Context } from 'hono';
import { ApiError } from '../../shared/errors';
import { extractJpegExif } from '../../shared/exif-jpeg';
import { CLOUD_MEDIA_LIMITS, SUPPORTED_FORMATS } from '../../shared/media-formats';
import {
  DEFAULT_SITE_SETTINGS,
  type ExifSummary,
  type Journey,
  type Library,
  type Media,
  type SiteSettings,
  type Stop,
} from '../../shared/types';
import type {
  JourneyEditConflictRecord,
  ResourceMemberRecord,
  ResourceMemberRole,
} from '../../shared/v70-contracts';
import { coordinates, date, id, object, text } from '../../shared/validators';
import { buildSyncJourneyMediaStatements, extractJourneyMediaIds } from '../db/schema';
import { writeAppLog } from '../lib/app-logger';
import {
  areUsersFriends,
  canDeleteMedia,
  canEditJourney,
  canPublishOrDeleteJourney,
  canReadJourney,
  getResourceMemberRole,
  getUserAuthzVersion,
  isBlockedBetween,
  isOwnerOrAdmin,
  isSiteAdmin,
  revokeResourceMember,
  unlockUserAchievement,
  userAuthzVersionKey,
} from '../lib/authz';
import { queryInChunks } from '../lib/d1-batch';
import {
  assertMemberR2Prefix,
  releaseMemberNetStorage,
  reserveMemberUploadQuota,
} from '../middleware/cost-limits';
import {
  hmacHex,
  readBoundedJson,
  requireCloudAdmin,
  requireCloudUser,
  timingSafeEqualText,
} from '../middleware/security';
import type { AppBindings, AppVariables, CloudContext } from '../types';
import { verifyShareTokenHash } from './exhibitions';
import { verifySelectionAlbumToken } from './selection';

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

const MAX_ATLAS_MULTIPART_BYTES = CLOUD_MEDIA_LIMITS.maxBatchBytes + 512 * 1024;
const CROSS_MODULE_TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;

async function readBoundedFormData(request: Request, maxBytes: number): Promise<FormData> {
  const rawLength = request.headers.get('content-length');
  if (rawLength !== null && rawLength.trim() !== '') {
    const parsedLength = Number(rawLength);
    if (!Number.isFinite(parsedLength) || parsedLength < 0) {
      throw new ApiError('无效的 Content-Length 请求头', 400);
    }
    if (parsedLength > maxBytes) {
      throw new ApiError('上传请求体超过单次大小上限', 413);
    }
  }
  if (!request.body) {
    return request.formData();
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new ApiError('上传请求体超过单次大小上限', 413);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new Response(merged, {
    headers: { 'content-type': request.headers.get('content-type') || '' },
  }).formData();
}

async function readBoundedJsonAny(request: Request, maxBytes = 262_144): Promise<unknown> {
  const contentType = request.headers.get('content-type') || '';
  if (!contentType.toLowerCase().includes('application/json')) {
    throw new ApiError('请求体必须为 application/json', 415);
  }
  const rawLength = request.headers.get('content-length');
  if (rawLength !== null && rawLength.trim() !== '') {
    const parsedLength = Number(rawLength);
    if (!Number.isFinite(parsedLength) || parsedLength < 0) {
      throw new ApiError('无效的 Content-Length 请求头', 400);
    }
    if (parsedLength > maxBytes) {
      throw new ApiError('请求体超过允许大小上限', 413);
    }
  }
  if (!request.body) {
    throw new ApiError('JSON 请求体为空', 400);
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new ApiError('请求体超过允许大小上限', 413);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder().decode(merged)) as unknown;
  } catch {
    throw new ApiError('JSON 格式无效', 400);
  }
}

function stripPngMetadataServer(bytes: Uint8Array): Uint8Array | null {
  if (
    bytes.byteLength < 8 ||
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x4e ||
    bytes[3] !== 0x47 ||
    bytes[4] !== 0x0d ||
    bytes[5] !== 0x0a ||
    bytes[6] !== 0x1a ||
    bytes[7] !== 0x0a
  ) {
    return null;
  }
  // Valid 8-byte PNG signature stub (no ancillary chunks or metadata possible)
  if (bytes.byteLength === 8) {
    return bytes;
  }
  const STRIP_PNG_CHUNKS = new Set(['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME']);
  const outParts: Uint8Array[] = [bytes.subarray(0, 8)];
  let totalLen = 8;
  let offset = 8;
  let sawIend = false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  while (offset + 12 <= bytes.byteLength) {
    const chunkLen = view.getUint32(offset, false);
    const chunkEnd = offset + 12 + chunkLen;
    if (chunkEnd > bytes.byteLength) {
      return null;
    }
    const type = String.fromCharCode(
      bytes[offset + 4]!,
      bytes[offset + 5]!,
      bytes[offset + 6]!,
      bytes[offset + 7]!,
    );
    if (!STRIP_PNG_CHUNKS.has(type)) {
      const slice = bytes.subarray(offset, chunkEnd);
      outParts.push(slice);
      totalLen += slice.byteLength;
    }
    offset = chunkEnd;
    if (type === 'IEND') {
      sawIend = true;
      break;
    }
  }
  if (!sawIend) {
    return null;
  }
  const result = new Uint8Array(totalLen);
  let pos = 0;
  for (const part of outParts) {
    result.set(part, pos);
    pos += part.byteLength;
  }
  return result;
}

function stripWebpMetadataServer(bytes: Uint8Array): Uint8Array | null {
  if (
    bytes.byteLength < 12 ||
    bytes[0] !== 0x52 ||
    bytes[1] !== 0x49 ||
    bytes[2] !== 0x46 ||
    bytes[3] !== 0x46 ||
    bytes[8] !== 0x57 ||
    bytes[9] !== 0x45 ||
    bytes[10] !== 0x42 ||
    bytes[11] !== 0x50
  ) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const parts: Uint8Array[] = [];
  let payloadLen = 4; // 'WEBP'
  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const fourcc = String.fromCharCode(
      bytes[offset]!,
      bytes[offset + 1]!,
      bytes[offset + 2]!,
      bytes[offset + 3]!,
    );
    const chunkSize = view.getUint32(offset + 4, true);
    const paddedSize = chunkSize + (chunkSize & 1);
    const chunkEnd = offset + 8 + paddedSize;
    if (chunkEnd > bytes.byteLength) {
      return null;
    }
    if (fourcc !== 'EXIF' && fourcc !== 'XMP ') {
      const copy = bytes.slice(offset, chunkEnd);
      if (fourcc === 'VP8X' && copy.byteLength >= 9) {
        // Clear EXIF (bit 3 = 0x08) and XMP (bit 2 = 0x04) feature flags
        copy[8] = copy[8]! & ~0x0c;
      }
      parts.push(copy);
      payloadLen += copy.byteLength;
    }
    offset = chunkEnd;
  }
  const result = new Uint8Array(8 + payloadLen);
  result.set(bytes.subarray(0, 12), 0);
  new DataView(result.buffer).setUint32(4, payloadLen, true);
  let pos = 12;
  for (const part of parts) {
    result.set(part, pos);
    pos += part.byteLength;
  }
  return result;
}

function matchesIfNoneMatch(headerValue: string | undefined, etag: string): boolean {
  if (!headerValue) return false;
  const trimmed = headerValue.trim();
  if (trimmed === '*') return true;
  const normalize = (v: string) => v.trim().replace(/^W\//i, '');
  const target = normalize(etag);
  return trimmed.split(',').some((candidate) => normalize(candidate) === target);
}

function formatStrongEtag(raw: string): string {
  const cleaned = raw.trim().replace(/^W\//i, '').replace(/^"+|"+$/g, '');
  return `"${cleaned}"`;
}

async function checkStandaloneCrossModuleAccess(
  env: Pick<AppBindings, 'DB' | 'SESSION_SECRET'>,
  ctx: CloudContext,
  mediaId: string,
  mediaOwnerId: string,
  exhibitionToken: string,
  yearbookToken: string,
): Promise<{ visible: boolean; publiclyVisible: boolean }> {
  // Check block relationship first when authenticated viewer differs from media owner
  if (ctx.user && mediaOwnerId && ctx.user.id !== mediaOwnerId) {
    if (await isBlockedBetween(env.DB, ctx.user.id, mediaOwnerId)) {
      return { visible: false, publiclyVisible: false };
    }
  }

  let friendChecked: boolean | null = null;
  const isFriend = async (): Promise<boolean> => {
    if (friendChecked !== null) return friendChecked;
    if (!ctx.user || !mediaOwnerId) {
      friendChecked = false;
      return false;
    }
    friendChecked = await areUsersFriends(env.DB, ctx.user.id, mediaOwnerId);
    return friendChecked;
  };

  // 1. Explicit ?exhibition=<token>
  if (exhibitionToken && CROSS_MODULE_TOKEN_RE.test(exhibitionToken)) {
    const lookup = await hmacHex(env.SESSION_SECRET, `exhibition-token-lookup:${exhibitionToken}`);
    const ex = await env.DB.prepare(
      `SELECT id, owner_user_id, items_json, visibility, share_token_hash
       FROM exhibitions
       WHERE share_token_lookup = ? AND revoked_at IS NULL
       LIMIT 1`,
    )
      .bind(lookup)
      .first<{
        id: string;
        owner_user_id: string;
        items_json: string;
        visibility: string;
        share_token_hash: string | null;
      }>();
    if (
      ex &&
      ex.owner_user_id === mediaOwnerId &&
      (await verifyShareTokenHash(
        env.SESSION_SECRET,
        'exhibition',
        ex.id,
        exhibitionToken,
        ex.share_token_hash,
      ))
    ) {
      try {
        const items = JSON.parse(ex.items_json) as Array<{ mediaId?: string }>;
        if (Array.isArray(items) && items.some((it) => it?.mediaId === mediaId)) {
          if (ex.visibility === 'public') {
            return { visible: true, publiclyVisible: true };
          }
          if (ex.visibility === 'friends' && (await isFriend())) {
            return { visible: true, publiclyVisible: false };
          }
        }
      } catch {
        /* ignore malformed items_json */
      }
    }
  }

  // 2. Explicit ?yearbook=<token>
  if (yearbookToken && CROSS_MODULE_TOKEN_RE.test(yearbookToken)) {
    const lookup = await hmacHex(env.SESSION_SECRET, `yearbook-token-lookup:${yearbookToken}`);
    const yb = await env.DB.prepare(
      `SELECT id, user_id, config_json, visibility, share_token_hash
       FROM yearbooks
       WHERE share_token_lookup = ? AND revoked_at IS NULL
       LIMIT 1`,
    )
      .bind(lookup)
      .first<{
        id: string;
        user_id: string;
        config_json: string;
        visibility: string;
        share_token_hash: string | null;
      }>();
    if (
      yb &&
      yb.user_id === mediaOwnerId &&
      (await verifyShareTokenHash(
        env.SESSION_SECRET,
        'yearbook',
        yb.id,
        yearbookToken,
        yb.share_token_hash,
      ))
    ) {
      try {
        const cfg = JSON.parse(yb.config_json) as { mediaIds?: unknown };
        if (Array.isArray(cfg?.mediaIds) && cfg.mediaIds.includes(mediaId)) {
          if (yb.visibility === 'public') {
            return { visible: true, publiclyVisible: true };
          }
          if (yb.visibility === 'friends' && (await isFriend())) {
            return { visible: true, publiclyVisible: false };
          }
        }
      } catch {
        /* ignore malformed config_json */
      }
    }
  }

  // 3. Universe planet exhibit (indexed on (source_kind, target_id))
  const planetMatches = await env.DB.prepare(
    `SELECT pe.visibility AS exhibit_vis, up.visibility AS planet_vis
     FROM planet_exhibits pe
     JOIN user_planets up ON up.user_id = pe.user_id
     WHERE pe.source_kind = 'media'
       AND pe.target_id = ?
       AND pe.user_id = ?
       AND pe.visibility != 'private'
       AND up.visibility != 'private'`,
  )
    .bind(mediaId, mediaOwnerId)
    .all<{ exhibit_vis: string; planet_vis: string }>();

  let friendAllowed = false;
  for (const pm of planetMatches.results) {
    if (pm.exhibit_vis === 'public' && pm.planet_vis === 'public') {
      return { visible: true, publiclyVisible: true };
    }
    if (await isFriend()) {
      friendAllowed = true;
    }
  }

  // 4. Published / friends Exhibitions owned by mediaOwnerId
  const exRows = await env.DB.prepare(
    `SELECT visibility, items_json
     FROM exhibitions
     WHERE owner_user_id = ? AND revoked_at IS NULL AND visibility IN ('public', 'friends')`,
  )
    .bind(mediaOwnerId)
    .all<{ visibility: string; items_json: string }>();

  for (const ex of exRows.results) {
    try {
      const items = JSON.parse(ex.items_json) as Array<{ mediaId?: string }>;
      if (!Array.isArray(items) || !items.some((it) => it?.mediaId === mediaId)) continue;
      if (ex.visibility === 'public') {
        return { visible: true, publiclyVisible: true };
      }
      if (ex.visibility === 'friends' && (await isFriend())) {
        friendAllowed = true;
      }
    } catch {
      /* ignore malformed items_json */
    }
  }

  // 5. Published / friends Yearbooks owned by mediaOwnerId
  const ybRows = await env.DB.prepare(
    `SELECT visibility, config_json
     FROM yearbooks
     WHERE user_id = ? AND revoked_at IS NULL AND visibility IN ('public', 'friends')`,
  )
    .bind(mediaOwnerId)
    .all<{ visibility: string; config_json: string }>();

  for (const yb of ybRows.results) {
    try {
      const cfg = JSON.parse(yb.config_json) as { mediaIds?: unknown };
      if (!Array.isArray(cfg?.mediaIds) || !cfg.mediaIds.includes(mediaId)) continue;
      if (yb.visibility === 'public') {
        return { visible: true, publiclyVisible: true };
      }
      if (yb.visibility === 'friends' && (await isFriend())) {
        friendAllowed = true;
      }
    } catch {
      /* ignore malformed config_json */
    }
  }

  if (friendAllowed) {
    return { visible: true, publiclyVisible: false };
  }
  return { visible: false, publiclyVisible: false };
}

function getEdgeCache(): Cache | null {
  try {
    const maybe = (caches as unknown as { default?: Cache }).default;
    return maybe && typeof maybe.match === 'function' ? maybe : null;
  } catch {
    return null;
  }
}

function scheduleBg(
  c: { executionCtx?: { waitUntil?: (promise: Promise<unknown>) => void } },
  promise: Promise<unknown>,
): void {
  try {
    const ctx = c.executionCtx;
    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(promise.catch(() => {}));
      return;
    }
  } catch {
    /* Direct app.fetch() in tests without ExecutionContext */
  }
  void promise.catch(() => {});
}

export const atlasRoutes = new Hono<{ Bindings: AppBindings; Variables: AppVariables }>();

const SHARE_TOKEN_RE = /^[A-Za-z0-9_-]{12,48}$/;

type MediaRow = {
  id: string;
  data: string;
  original: string;
  thumbnail: string;
  preview: string;
  hash: string | null;
  owner_id?: string;
};

type JourneyDbRow = {
  id: string;
  data: string;
  owner_id?: string;
  version?: number;
};

function requireAtlasWriter(ctx: CloudContext): { isAdmin: boolean; ownerId: string; userId: string | null } {
  if (isSiteAdmin(ctx)) {
    return {
      isAdmin: true,
      ownerId: '',
      userId: ctx.user?.id ?? null,
    };
  }
  const user = requireCloudUser(ctx);
  return {
    isAdmin: false,
    ownerId: user.id,
    userId: user.id,
  };
}

const TIANDITU_LAYERS = new Set(['vec_w', 'cva_w', 'img_w', 'cia_w', 'ter_w', 'cta_w']);

type GeocodePlaceResult = {
  name: string;
  region: string;
  lat: number;
  lng: number;
  source: 'tianditu' | 'offline';
};

function cleanShortText(value: unknown, maxLen = 120): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, maxLen);
}

function parseTiandituNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function parseTiandituLonLat(raw: unknown): { lat: number; lng: number } | null {
  if (typeof raw !== 'string') return null;
  const parts = raw.trim().split(/[,\s]+/).filter(Boolean);
  if (parts.length < 2) return null;
  const lng = parseTiandituNumber(parts[0]);
  const lat = parseTiandituNumber(parts[1]);
  if (lat === null || lng === null || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return null;
  }
  return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
}

function joinUniqueParts(parts: readonly string[], sep = ' · '): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out.join(sep);
}

function parseSiteSettings(data?: string): SiteSettings {
  if (!data) return { ...DEFAULT_SITE_SETTINGS };
  try {
    const parsed = JSON.parse(data) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ...DEFAULT_SITE_SETTINGS };
    }
    return { ...DEFAULT_SITE_SETTINGS, ...(parsed as Partial<SiteSettings>) };
  } catch {
    return { ...DEFAULT_SITE_SETTINGS };
  }
}

async function matchesShareToken(journey: Journey, shareParam: string): Promise<boolean> {
  if (!shareParam || journey.visibility !== 'private') return false;
  if (typeof journey.shareToken !== 'string' || !SHARE_TOKEN_RE.test(journey.shareToken)) {
    return false;
  }
  return timingSafeEqualText(journey.shareToken, shareParam);
}

function isMediaInHomeShowcase(settings: SiteSettings, mediaId: string): boolean {
  if (!Array.isArray(settings.homeShowcase)) return false;
  const prefix = `/api/files/${mediaId}`;
  return settings.homeShowcase.some(
    (frame) =>
      frame &&
      typeof frame === 'object' &&
      (frame.mediaId === mediaId ||
        frame.src === prefix ||
        (typeof frame.src === 'string' && frame.src.startsWith(`${prefix}?`))),
  );
}

function sniffImageKind(bytes: Uint8Array, ext: string): { mime: string; kind: Media['kind']; ext: string } | null {
  if (bytes.length < 4) return null;

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mime: 'image/jpeg', kind: 'image', ext: 'jpg' };
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return { mime: 'image/png', kind: 'image', ext: 'png' };
  }
  // GIF: GIF87a / GIF89a
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return { mime: 'image/gif', kind: 'image', ext: 'gif' };
  }
  // WebP: RIFF....WEBP
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { mime: 'image/webp', kind: 'image', ext: 'webp' };
  }
  // ISO BMFF (AVIF / HEIC / MP4 / MOV)
  if (
    bytes.length >= 12 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
    if (brand === 'avif' || brand === 'avis') return { mime: 'image/avif', kind: 'image', ext: 'avif' };
    if (['heic', 'heix', 'hevc', 'mif1'].includes(brand)) {
      return { mime: 'image/heic', kind: 'image', ext: 'heic' };
    }
    if (['qt  '].includes(brand) || ext === 'mov') {
      return { mime: 'video/quicktime', kind: 'video', ext: 'mov' };
    }
    return { mime: 'video/mp4', kind: 'video', ext: 'mp4' };
  }
  // WebM: 1A 45 DF A3
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return { mime: 'video/webm', kind: 'video', ext: 'webm' };
  }
  // Text formats only when extension explicitly matches
  const matched = SUPPORTED_FORMATS.find((f) => (f.ext as readonly string[]).includes(ext));
  if (matched && (matched.kind === 'document' || matched.kind === 'file')) {
    if (ext === 'pdf' && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) {
      return { mime: matched.mime, kind: 'file', ext };
    }
    if (ext === 'zip' && bytes[0] === 0x50 && bytes[1] === 0x4b) {
      return { mime: matched.mime, kind: 'file', ext };
    }
  }
  return null;
}

function parseImageDimensions(bytes: Uint8Array, mime: string): { width: number; height: number } {
  if (mime === 'image/png' && bytes.length >= 24) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (mime === 'image/gif' && bytes.length >= 10) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { width: view.getUint16(6, true), height: view.getUint16(8, true) };
  }
  if (mime === 'image/jpeg') {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      const marker = bytes[offset + 1];
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset += 2;
        continue;
      }
      const len = (bytes[offset + 2] << 8) | bytes[offset + 3];
      if (len < 2 || offset + 2 + len > bytes.length) break;
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7)) {
        const h = (bytes[offset + 5] << 8) | bytes[offset + 6];
        const w = (bytes[offset + 7] << 8) | bytes[offset + 8];
        if (w > 0 && h > 0) return { width: w, height: h };
      }
      offset += 2 + len;
    }
  }
  if (mime === 'image/webp' && bytes.length >= 30) {
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    if (chunk === 'VP8X') {
      const w = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const h = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      return { width: w, height: h };
    }
    if (chunk === 'VP8 ' && bytes.length >= 30) {
      const w = (bytes[26] | (bytes[27] << 8)) & 0x3fff;
      const h = (bytes[28] | (bytes[29] << 8)) & 0x3fff;
      if (w > 0 && h > 0) return { width: w, height: h };
    }
    if (chunk === 'VP8L' && bytes.length >= 25) {
      const bits = bytes[21] | (bytes[22] << 8) | (bytes[23] << 16) | (bytes[24] << 24);
      const w = (bits & 0x3fff) + 1;
      const h = ((bits >> 14) & 0x3fff) + 1;
      return { width: w, height: h };
    }
  }
  return { width: 1200, height: 800 };
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function parseExifInput(raw: unknown): ExifSummary | undefined {
  if (!raw) return undefined;
  const obj =
    typeof raw === 'string'
      ? (() => {
          try {
            return JSON.parse(raw) as unknown;
          } catch {
            return null;
          }
        })()
      : raw;
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  const src = obj as Record<string, unknown>;
  const out: ExifSummary = {};
  if (typeof src.make === 'string' && src.make.trim()) out.make = src.make.trim().slice(0, 80);
  if (typeof src.model === 'string' && src.model.trim()) out.model = src.model.trim().slice(0, 80);
  if (typeof src.lens === 'string' && src.lens.trim()) out.lens = src.lens.trim().slice(0, 120);
  if (typeof src.focalLength === 'string' && src.focalLength.trim()) {
    out.focalLength = src.focalLength.trim().slice(0, 30);
  }
  if (typeof src.aperture === 'string' && src.aperture.trim()) {
    out.aperture = src.aperture.trim().slice(0, 30);
  }
  if (typeof src.shutter === 'string' && src.shutter.trim()) {
    out.shutter = src.shutter.trim().slice(0, 30);
  }
  if (typeof src.iso === 'number' && Number.isFinite(src.iso) && src.iso > 0) {
    out.iso = Math.round(src.iso);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function parseSingleByteRange(
  header: string | null | undefined,
  total: number,
): { start: number; end: number } | 'none' | 'invalid' {
  if (!header) return 'none';
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match || total <= 0) return 'invalid';
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return 'invalid';
  let start: number;
  let end: number;
  if (!rawStart) {
    const suffix = Number(rawEnd);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return 'invalid';
    start = Math.max(0, total - suffix);
    end = total - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd ? Number(rawEnd) : total - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= total) {
      return 'invalid';
    }
    end = Math.min(end, total - 1);
  }
  return { start, end };
}

function isSafeDerivativeKey(key: string): boolean {
  return /(?:^|\/)(?:thumb|preview|stripped)[^/]*\.(?:webp|jpg|jpeg|png)$/i.test(key);
}

/**
 * Lossless server-side JPEG privacy stripper for fallback derivatives when a JPEG
 * is uploaded without client-rendered WebP derivatives.
 * Removes APP1 (EXIF/GPS/XMP), APP13 (IPTC), COM comments, non-ICC APP2 (MPF),
 * and any trailing payload appended after the primary image EOI (Gain Map / Live Photo).
 */
function stripJpegMetadataServer(bytes: Uint8Array): Uint8Array<ArrayBuffer> | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return null;
  }
  const chunks: Uint8Array[] = [bytes.subarray(0, 2)];
  let offset = 2;
  let foundSosAndEoi = false;

  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) {
      return null;
    }
    while (offset < bytes.length && bytes[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= bytes.length) return null;
    const marker = bytes[offset]!;
    offset += 1;

    // Premature EOI before SOS
    if (marker === 0xd9) {
      return null;
    }
    // Standalone markers (TEM, RST0..RST7)
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      chunks.push(new Uint8Array([0xff, marker]));
      continue;
    }
    // Start of Scan: scan entropy stream cleanly until primary EOI and truncate anything after
    if (marker === 0xda) {
      if (offset + 2 > bytes.length) return null;
      const sosLen = (bytes[offset]! << 8) | bytes[offset + 1]!;
      if (sosLen < 2 || offset + sosLen > bytes.length) return null;

      let scan = offset + sosLen;
      let eoiEnd = -1;
      while (scan < bytes.length - 1) {
        if (bytes[scan] !== 0xff) {
          scan += 1;
          continue;
        }
        let mIdx = scan + 1;
        while (mIdx < bytes.length && bytes[mIdx] === 0xff) {
          mIdx += 1;
        }
        if (mIdx >= bytes.length) break;
        const m = bytes[mIdx]!;
        if (m === 0x00 || (m >= 0xd0 && m <= 0xd7)) {
          scan = mIdx + 1;
          continue;
        }
        if (m === 0xd9) {
          eoiEnd = mIdx + 1;
          break;
        }
        if (m === 0x01) {
          scan = mIdx + 1;
          continue;
        }
        if (mIdx + 2 >= bytes.length) break;
        const nextLen = (bytes[mIdx + 1]! << 8) | bytes[mIdx + 2]!;
        if (nextLen < 2 || mIdx + 1 + nextLen > bytes.length) break;
        scan = mIdx + 1 + nextLen;
      }
      if (eoiEnd < 0) return null;
      chunks.push(new Uint8Array([0xff, 0xda]));
      chunks.push(bytes.subarray(offset, eoiEnd));
      foundSosAndEoi = true;
      break;
    }

    // Variable-length pre-SOS marker segment
    if (offset + 2 > bytes.length) return null;
    const segLen = (bytes[offset]! << 8) | bytes[offset + 1]!;
    if (segLen < 2 || offset + segLen > bytes.length) return null;

    let keep = true;
    if (marker === 0xe1 || marker === 0xfe) {
      // Strip APP1 (EXIF/GPS/XMP) and COM (comments)
      keep = false;
    } else if (marker === 0xe2) {
      // APP2: keep ONLY ICC_PROFILE\0 color profiles; strip MPF and other APP2 segments
      const payloadStart = offset + 2;
      const iccSig = 'ICC_PROFILE\0';
      let isIcc = segLen - 2 >= iccSig.length;
      if (isIcc) {
        for (let i = 0; i < iccSig.length; i += 1) {
          if (bytes[payloadStart + i] !== iccSig.charCodeAt(i)) {
            isIcc = false;
            break;
          }
        }
      }
      keep = isIcc;
    } else if (marker >= 0xe3 && marker <= 0xef && marker !== 0xee) {
      // Strip APP3..APP15 (incl. APP13 IPTC/Photoshop), keeping APP14 (Adobe color transform)
      keep = false;
    }

    if (keep) {
      chunks.push(new Uint8Array([0xff, marker]));
      chunks.push(bytes.subarray(offset, offset + segLen));
    }
    offset += segLen;
  }

  if (!foundSosAndEoi) return null;
  let total = 0;
  for (const chunk of chunks) total += chunk.byteLength;
  if (total < 20) return null;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const chunk of chunks) {
    out.set(chunk, pos);
    pos += chunk.byteLength;
  }
  return out;
}

function buildBumpLibraryVersionStatement(db: D1Database): D1PreparedStatement {
  const nextVer = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
  return db
    .prepare(
      "INSERT INTO admin_settings (key, data) VALUES ('__library_version__', ?) ON CONFLICT(key) DO UPDATE SET data = excluded.data",
    )
    .bind(nextVer);
}

function contentTypeForKey(key: string, fallbackMime: string): string {
  if (key.endsWith('.webp')) return 'image/webp';
  if (key.endsWith('.jpg') || key.endsWith('.jpeg')) return 'image/jpeg';
  if (key.endsWith('.png')) return 'image/png';
  return fallbackMime || 'application/octet-stream';
}

atlasRoutes.get('/api/library', async (c) => {
  const costEnv = c.get('costEnv');
  const db = costEnv.DB;
  const ctx = c.get('cloudCtx');

  const isAdmin = isSiteAdmin(ctx);
  const activeUser = !isAdmin && ctx.user && ctx.user.status === 'active' ? ctx.user : null;
  const rawShare = !isAdmin ? c.req.query('share')?.trim() || '' : '';
  const shareParam = SHARE_TOKEN_RE.test(rawShare) ? rawShare : '';

  const [userAuthzVer, shareHash, batchRes] = await Promise.all([
    activeUser ? getUserAuthzVersion(db, activeUser.id) : Promise.resolve(''),
    shareParam ? hmacHex(costEnv.SESSION_SECRET, `lib-etag-share:${shareParam}`) : Promise.resolve(''),
    db.batch([
      db.prepare("SELECT data FROM admin_settings WHERE key='__library_version__'"),
      db.prepare(
        'SELECT COUNT(*) AS cnt, COALESCE(SUM(LENGTH(data)), 0) AS bytes, COALESCE(MAX(rowid), 0) AS max_id FROM journeys',
      ),
      db.prepare(
        'SELECT COUNT(*) AS cnt, COALESCE(SUM(LENGTH(data)), 0) AS bytes, COALESCE(MAX(rowid), 0) AS max_id FROM media',
      ),
      db.prepare("SELECT data FROM admin_settings WHERE key='site'"),
    ]),
  ]);

  const scopeTag = isAdmin
    ? 'owner'
    : activeUser
      ? `user:${activeUser.id}:${userAuthzVer}${shareHash ? `:share:${shareHash}` : ''}`
      : shareHash
        ? `share:${shareHash}`
        : 'visitor';

  const [verRes, jMetaRes, mMetaRes, settingsRes] = batchRes;

  const verRow = (verRes?.results?.[0] as { data?: string } | undefined) ?? null;
  const jMeta = (jMetaRes?.results?.[0] as
    | { cnt?: number; bytes?: number; max_id?: number }
    | undefined) ?? { cnt: 0, bytes: 0, max_id: 0 };
  const mMeta = (mMetaRes?.results?.[0] as
    | { cnt?: number; bytes?: number; max_id?: number }
    | undefined) ?? { cnt: 0, bytes: 0, max_id: 0 };
  const settingsRow = (settingsRes?.results?.[0] as { data?: string } | undefined) ?? null;

  const fingerprintInput = JSON.stringify([
    'lib-v3',
    scopeTag,
    verRow?.data ?? '',
    userAuthzVer,
    Number(jMeta.cnt ?? 0),
    Number(jMeta.bytes ?? 0),
    Number(jMeta.max_id ?? 0),
    Number(mMeta.cnt ?? 0),
    Number(mMeta.bytes ?? 0),
    Number(mMeta.max_id ?? 0),
    settingsRow?.data ?? '',
  ]);
  const etagDigest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(fingerprintInput));
  const etag = `"${Array.from(new Uint8Array(etagDigest), (b) => b.toString(16).padStart(2, '0')).join('')}"`;

  const ifNoneMatch = c.req.header('if-none-match') || '';
  const unchanged =
    ifNoneMatch.length > 0 &&
    ifNoneMatch
      .split(',')
      .some((value) => value.trim() === '*' || value.trim().replace(/^W\//, '') === etag);

  if (unchanged) {
    return new Response(null, {
      status: 304,
      headers: {
        ETag: etag,
        Vary: 'Cookie',
        'Cache-Control': 'private, no-cache',
      },
    });
  }

  let journeys: Journey[];
  let media: Media[];

  if (isAdmin) {
    const [journeyRows, mediaRows] = await Promise.all([
      db.prepare('SELECT data FROM journeys ORDER BY rowid DESC').all<{ data: string }>(),
      db.prepare('SELECT data FROM media ORDER BY rowid DESC').all<{ data: string }>(),
    ]);
    journeys = journeyRows.results.map((r) => JSON.parse(r.data) as Journey);
    media = mediaRows.results.map((r) => JSON.parse(r.data) as Media);
  } else if (activeUser) {
    const nowIso = new Date().toISOString();
    const [memberRows, journeyRows] = await Promise.all([
      db
        .prepare(
          `SELECT resource_id
           FROM resource_members
           WHERE resource_kind = 'journey'
             AND user_id = ?
             AND revoked_at IS NULL
             AND (expires_at IS NULL OR expires_at > ?)`,
        )
        .bind(activeUser.id, nowIso)
        .all<{ resource_id: string }>(),
      db.prepare('SELECT id, data, owner_id FROM journeys ORDER BY rowid DESC').all<JourneyDbRow>(),
    ]);
    const memberJourneyIds = new Set(memberRows.results.map((r) => r.resource_id));

    const visibleJourneys: Journey[] = [];
    const visibleMediaIds = new Set<string>();

    for (const row of journeyRows.results) {
      const parsed = JSON.parse(row.data) as Journey;
      const ownerId = row.owner_id ?? '';
      const isOwned = ownerId !== '' && ownerId === activeUser.id;
      const isPublic = parsed.visibility === 'public';
      const isMember = memberJourneyIds.has(parsed.id);
      const isShareMatch = !isOwned && !isPublic && !isMember && (await matchesShareToken(parsed, shareParam));

      if (!isOwned && !isPublic && !isMember && !isShareMatch) {
        continue;
      }

      if (parsed.coverId) visibleMediaIds.add(parsed.coverId);
      for (const stop of parsed.stops ?? []) {
        for (const mid of stop.mediaIds ?? []) {
          visibleMediaIds.add(mid);
        }
      }

      if (isOwned) {
        visibleJourneys.push(parsed);
      } else {
        const { shareToken: _hidden, ...safeJourney } = parsed;
        visibleJourneys.push(safeJourney);
      }
    }

    journeys = visibleJourneys;

    const idList = [...visibleMediaIds];
    const [ownedRows, referencedRows] = await Promise.all([
      db
        .prepare('SELECT rowid, id, data FROM media WHERE owner_id = ? ORDER BY rowid DESC')
        .bind(activeUser.id)
        .all<{ rowid: number; id: string; data: string }>(),
      queryInChunks<{ rowid: number; id: string; data: string }>(db, idList, (chunk, ph) =>
        db.prepare(`SELECT rowid, id, data FROM media WHERE id IN (${ph})`).bind(...chunk),
      ),
    ]);
    const mergedMediaById = new Map<string, { rowid: number; data: string }>();
    for (const r of ownedRows.results) {
      mergedMediaById.set(r.id, { rowid: Number(r.rowid), data: r.data });
    }
    for (const r of referencedRows) {
      if (!mergedMediaById.has(r.id)) {
        mergedMediaById.set(r.id, { rowid: Number(r.rowid), data: r.data });
      }
    }
    media = [...mergedMediaById.values()]
      .sort((a, b) => b.rowid - a.rowid)
      .map((r) => JSON.parse(r.data) as Media);
  } else {
    // Only fetch public journeys unless a share token was provided
    const journeyQuery = shareParam
      ? db.prepare('SELECT data FROM journeys ORDER BY rowid DESC')
      : db.prepare(
          "SELECT data FROM journeys WHERE json_extract(data, '$.visibility') = 'public' ORDER BY rowid DESC",
        );
    const journeyRows = await journeyQuery.all<{ data: string }>();
    const candidateJourneys = journeyRows.results.map((r) => JSON.parse(r.data) as Journey);

    const visibleJourneys: Journey[] = [];
    for (const journey of candidateJourneys) {
      if (journey.visibility === 'public' || (await matchesShareToken(journey, shareParam))) {
        visibleJourneys.push(journey);
      }
    }

    const visibleMediaIds = new Set<string>();
    for (const journey of visibleJourneys) {
      if (journey.coverId) visibleMediaIds.add(journey.coverId);
      for (const stop of journey.stops) {
        for (const mediaId of stop.mediaIds) {
          visibleMediaIds.add(mediaId);
        }
      }
    }
    journeys = visibleJourneys.map(({ shareToken: _hidden, ...safeJourney }) => safeJourney);

    if (visibleMediaIds.size === 0) {
      media = [];
    } else {
      const idList = [...visibleMediaIds];
      const mediaRows = await queryInChunks<{ rowid: number; data: string }>(
        db,
        idList,
        (chunk, ph) =>
          db.prepare(`SELECT rowid, data FROM media WHERE id IN (${ph})`).bind(...chunk),
      );
      mediaRows.sort((a, b) => Number(b.rowid) - Number(a.rowid));
      media = mediaRows.map((r) => JSON.parse(r.data) as Media);
    }
  }

  journeys.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));

  const settings = parseSiteSettings(settingsRow?.data);

  const library: Library = {
    journeys,
    media,
    settings,
    access: {
      protected: true,
      role: isAdmin ? 'owner' : 'visitor',
    },
  };

  const body = JSON.stringify(library);

  return new Response(body, {
    status: 200,
    headers: {
      ETag: etag,
      Vary: 'Cookie',
      'Cache-Control': 'private, no-cache',
      'Content-Type': 'application/json; charset=utf-8',
    },
  });
});

atlasRoutes.get('/api/atlas/config', (c) => {
  const hasBrowserKey = Boolean(c.env.TIANDITU_BROWSER_KEY?.trim());
  const hasServerKey = Boolean(c.env.TIANDITU_KEY?.trim());
  return c.json({
    tiandituConfigured: hasBrowserKey || hasServerKey,
    tiandituMode: hasBrowserKey ? 'browser' : hasServerKey ? 'proxy' : 'none',
  });
});

atlasRoutes.get('/api/atlas/browser-token', (c) => {
  const browserKey = c.env.TIANDITU_BROWSER_KEY?.trim();
  if (!browserKey) {
    return c.json({ error: '未配置前端天地图密钥' }, 404);
  }
  return c.json(
    { token: browserKey },
    200,
    { 'Cache-Control': 'private, max-age=300' },
  );
});

atlasRoutes.get('/api/atlas/tiles/:layer/:z/:y/:x', async (c) => {
  const layer = c.req.param('layer');
  const zRaw = c.req.param('z');
  const yRaw = c.req.param('y');
  const xRaw = c.req.param('x');

  if (!TIANDITU_LAYERS.has(layer)) {
    throw new ApiError('不支持的地图图层', 400);
  }
  if (!/^\d+$/.test(zRaw) || !/^\d+$/.test(yRaw) || !/^\d+$/.test(xRaw)) {
    throw new ApiError('无效的瓦片坐标', 400);
  }
  const z = Number(zRaw);
  const y = Number(yRaw);
  const x = Number(xRaw);
  const maxCoord = 2 ** z;
  if (z < 0 || z > 18 || x < 0 || y < 0 || x >= maxCoord || y >= maxCoord) {
    throw new ApiError('瓦片坐标超出范围', 400);
  }

  const key = c.env.TIANDITU_KEY?.trim();
  if (!key) {
    return c.json({ error: '未配置天地图密钥' }, 503);
  }

  const edgeCache = getEdgeCache();
  const origin = new URL(c.req.url).origin;
  const cacheKey = new Request(`${origin}/api/atlas/tiles/${layer}/${z}/${y}/${x}`, {
    method: 'GET',
  });
  if (edgeCache) {
    const cached = await edgeCache.match(cacheKey);
    if (cached) {
      return cached;
    }
  }

  const tileMatrixSet = 'w';
  const hostIdx = (z + x + y) % 8;
  const upstreamUrl = `https://t${hostIdx}.tianditu.gov.cn/${layer}/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=${layer.slice(0, 3)}&STYLE=default&TILEMATRIXSET=${tileMatrixSet}&FORMAT=tiles&TILEMATRIX=${z}&TILEROW=${y}&TILECOL=${x}&tk=${encodeURIComponent(key)}`;

  try {
    const res = await fetch(upstreamUrl, {
      signal: AbortSignal.timeout(6000),
      headers: { Accept: 'image/*' },
    });
    if (!res.ok) {
      return c.json({ error: '地图瓦片服务暂不可用' }, 502);
    }
    const contentType = res.headers.get('content-type') || 'image/png';
    if (!contentType.startsWith('image/')) {
      return c.json({ error: '地图瓦片响应格式无效' }, 502);
    }
    const body = await res.arrayBuffer();
    const response = new Response(body, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Cache-Control': 'public, max-age=86400',
        'X-Content-Type-Options': 'nosniff',
      },
    });
    if (edgeCache) {
      scheduleBg(c, edgeCache.put(cacheKey, response.clone()));
    }
    return response;
  } catch {
    return c.json({ error: '地图瓦片请求超时' }, 504);
  }
});

atlasRoutes.get('/api/atlas/geocode', async (c) => {
  requireCloudAdmin(c.get('cloudCtx'));
  const q = (c.req.query('q') || '').trim();
  if (!q) {
    return c.json({ results: [] as GeocodePlaceResult[], provider: 'offline' as const });
  }
  if (q.length > 80) {
    throw new ApiError('搜索关键词不能超过 80 个字符', 400);
  }

  const key = c.env.TIANDITU_KEY?.trim() || c.env.TIANDITU_BROWSER_KEY?.trim() || '';
  if (!key) {
    return c.json({ results: [] as GeocodePlaceResult[], provider: 'offline' as const });
  }

  const results: GeocodePlaceResult[] = [];
  const seenKeys = new Set<string>();
  const pushResult = (candidate: GeocodePlaceResult) => {
    if (results.length >= 8) return;
    const dedupeKey = `${candidate.name.toLowerCase()}|${candidate.lat.toFixed(3)}|${candidate.lng.toFixed(3)}`;
    if (seenKeys.has(dedupeKey)) return;
    seenKeys.add(dedupeKey);
    results.push(candidate);
  };

  let upstreamSucceeded = false;

  try {
    const postStr = JSON.stringify({
      keyWord: q,
      level: 12,
      mapBound: '-180,-90,180,90',
      queryType: 1,
      start: 0,
      count: 8,
    });
    const searchUrl = `https://api.tianditu.gov.cn/v2/search?postStr=${encodeURIComponent(postStr)}&type=query&tk=${encodeURIComponent(key)}`;
    const res = await fetch(searchUrl, {
      signal: AbortSignal.timeout(4000),
      headers: { Accept: 'application/json' },
    });
    if (res.ok) {
      const payload = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
        upstreamSucceeded = true;

        const area = payload.area as Record<string, unknown> | undefined;
        if (area && typeof area === 'object') {
          const coords = parseTiandituLonLat(area.lonlat);
          const name = cleanShortText(area.name);
          if (coords && name) {
            pushResult({
              name,
              region: cleanShortText(area.adminCode ? '' : area.address),
              lat: coords.lat,
              lng: coords.lng,
              source: 'tianditu',
            });
          }
        }

        const pois = Array.isArray(payload.pois) ? payload.pois : [];
        for (const rawPoi of pois) {
          if (!rawPoi || typeof rawPoi !== 'object') continue;
          const poi = rawPoi as Record<string, unknown>;
          const coords = parseTiandituLonLat(poi.lonlat);
          const name = cleanShortText(poi.name);
          if (!coords || !name) continue;
          const region = joinUniqueParts([
            cleanShortText(poi.province),
            cleanShortText(poi.city),
            cleanShortText(poi.county),
            cleanShortText(poi.address),
          ]);
          pushResult({
            name,
            region,
            lat: coords.lat,
            lng: coords.lng,
            source: 'tianditu',
          });
        }
      }
    }
  } catch {
    /* Fall through to geocoder fallback or offline response. */
  }

  if (results.length === 0) {
    try {
      const ds = JSON.stringify({ keyWord: q });
      const fallbackUrl = `https://api.tianditu.gov.cn/geocoder?ds=${encodeURIComponent(ds)}&tk=${encodeURIComponent(key)}`;
      const res = await fetch(fallbackUrl, {
        signal: AbortSignal.timeout(4000),
        headers: { Accept: 'application/json' },
      });
      if (res.ok) {
        const payload = (await res.json().catch(() => null)) as Record<string, unknown> | null;
        if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
          upstreamSucceeded = true;
          const loc = payload.location as Record<string, unknown> | undefined;
          if (loc && typeof loc === 'object') {
            const lat = parseTiandituNumber(loc.lat);
            const lng = parseTiandituNumber(loc.lon ?? loc.lng);
            if (lat !== null && lng !== null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
              pushResult({
                name: cleanShortText(loc.keyWord) || q,
                region: cleanShortText(loc.level),
                lat: Number(lat.toFixed(6)),
                lng: Number(lng.toFixed(6)),
                source: 'tianditu',
              });
            }
          }
        }
      }
    } catch {
      /* Gracefully degrade to offline fallback below. */
    }
  }

  if (!upstreamSucceeded && results.length === 0) {
    return c.json({ results: [] as GeocodePlaceResult[], provider: 'offline' as const });
  }

  return c.json({ results, provider: 'tianditu' as const });
});

atlasRoutes.get('/api/atlas/regeo', async (c) => {
  requireCloudAdmin(c.get('cloudCtx'));
  const rawLat = c.req.query('lat');
  const rawLng = c.req.query('lng');
  if (
    rawLat === undefined ||
    rawLng === undefined ||
    rawLat.trim() === '' ||
    rawLng.trim() === ''
  ) {
    throw new ApiError('请提供有效的经纬度坐标', 400);
  }
  const lat = Number(rawLat);
  const lng = Number(rawLng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    throw new ApiError('经纬度超出有效范围', 400);
  }

  const key = c.env.TIANDITU_KEY?.trim() || c.env.TIANDITU_BROWSER_KEY?.trim() || '';
  if (!key) {
    return c.json({
      name: null,
      region: null,
      address: null,
      provider: 'offline' as const,
    });
  }

  try {
    const postStr = JSON.stringify({ lon: lng, lat, ver: 1 });
    const regeoUrl = `https://api.tianditu.gov.cn/geocoder?postStr=${encodeURIComponent(postStr)}&type=geocode&tk=${encodeURIComponent(key)}`;
    const res = await fetch(regeoUrl, {
      signal: AbortSignal.timeout(4000),
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      return c.json({ name: null, region: null, address: null, provider: 'offline' as const });
    }
    const payload = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return c.json({ name: null, region: null, address: null, provider: 'offline' as const });
    }

    const resultObj =
      payload.result && typeof payload.result === 'object' && !Array.isArray(payload.result)
        ? (payload.result as Record<string, unknown>)
        : null;
    const comp =
      resultObj?.addressComponent &&
      typeof resultObj.addressComponent === 'object' &&
      !Array.isArray(resultObj.addressComponent)
        ? (resultObj.addressComponent as Record<string, unknown>)
        : null;

    if (!comp) {
      return c.json({ name: null, region: null, address: null, provider: 'tianditu' as const });
    }

    const poi = cleanShortText(comp.poi);
    const compAddress = cleanShortText(comp.address, 200);
    const city = cleanShortText(comp.city);
    const province = cleanShortText(comp.province);
    const county = cleanShortText(comp.county);
    const nation = cleanShortText(comp.nation);
    const town = cleanShortText(comp.town);
    const road = cleanShortText(comp.road);
    const formattedAddress = cleanShortText(resultObj?.formatted_address, 200);

    const name = poi || county || city || town || province || null;
    const regionStr = joinUniqueParts(
      nation && nation !== '中国' ? [nation, province, city, county] : [province, city, county],
    );
    const region = regionStr || null;
    const address = formattedAddress || compAddress || road || null;

    return c.json({
      name,
      region,
      address,
      provider: 'tianditu' as const,
    });
  } catch {
    return c.json({ name: null, region: null, address: null, provider: 'offline' as const });
  }
});

atlasRoutes.on(['GET', 'HEAD'], '/api/files/:mediaId', async (c) => {
  const mediaId = id(c.req.param('mediaId'));
  const variantRaw = c.req.query('variant') || 'preview';
  if (!['thumbnail', 'preview', 'original'].includes(variantRaw)) {
    throw new ApiError('无效的媒体规格参数', 400);
  }
  const variant = variantRaw as 'thumbnail' | 'preview' | 'original';
  const download = c.req.query('download') === '1';

  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');

  // F2.7 privacy boundary: raw original media (containing unstripped EXIF/GPS/serials) is strictly owner/admin-only
  if (variant === 'original' && !isSiteAdmin(ctx) && !ctx.user) {
    throw new ApiError('影像不存在', 404);
  }

  const row = await costEnv.DB.prepare('SELECT * FROM media WHERE id=?').bind(mediaId).first<MediaRow>();
  if (!row) {
    throw new ApiError('影像不存在', 404);
  }

  const mediaOwnerId = row.owner_id ?? '';
  const isMediaOwner = isOwnerOrAdmin(ctx, mediaOwnerId);

  if (variant === 'original' && !isMediaOwner) {
    throw new ApiError('影像不存在', 404);
  }

  const mediaRecord = JSON.parse(row.data) as Media & { visibility?: string };
  let publiclyVisible = false;
  let authorizedViaScopedGrant = false;
  if (!isMediaOwner) {
    const rawShare = c.req.query('share')?.trim() || '';
    const shareParam = SHARE_TOKEN_RE.test(rawShare) ? rawShare : '';
    const rawAlbum = c.req.query('album')?.trim() || '';
    const rawExhibition = c.req.query('exhibition')?.trim() || '';
    const rawYearbook = c.req.query('yearbook')?.trim() || '';
    const filePrefix = `/api/files/${mediaId}`;

    const [indexedJourneysRes, indexPresentRes, settingsRes, projectCoverRes, trashRes] =
      await costEnv.DB.batch([
        costEnv.DB.prepare(
          `SELECT j.data, j.owner_id FROM journey_media jm
           JOIN journeys j ON j.id = jm.journey_id
           WHERE jm.media_id = ?`,
        ).bind(mediaId),
        costEnv.DB.prepare('SELECT 1 AS has_idx FROM journey_media LIMIT 1'),
        costEnv.DB.prepare("SELECT data FROM admin_settings WHERE key='site'"),
        costEnv.DB.prepare(
          `SELECT 1 AS matched FROM projects
           WHERE json_extract(data, '$.status') = 'published'
             AND (json_extract(data, '$.coverUrl') = ? OR json_extract(data, '$.coverUrl') LIKE ?)
           LIMIT 1`,
        ).bind(filePrefix, `${filePrefix}?%`),
        costEnv.DB.prepare(
          "SELECT 1 AS trashed FROM admin_trash WHERE kind = 'media' AND record_id = ? LIMIT 1",
        ).bind(mediaId),
      ]);

    const isTrashed = (trashRes?.results?.length ?? 0) > 0;
    if (isTrashed) {
      throw new ApiError('影像不存在', 404);
    }

    const settingsRow = (settingsRes?.results?.[0] as { data?: string } | undefined) ?? null;
    const settings = parseSiteSettings(settingsRow?.data);

    let visible = isMediaInHomeShowcase(settings, mediaId);
    if (visible) {
      publiclyVisible = true;
    }

    if (!visible && (projectCoverRes?.results?.length ?? 0) > 0) {
      visible = true;
      publiclyVisible = true;
    }

    let attachedJourneyCount = 0;
    if (!visible) {
      let candidateRows = (indexedJourneysRes?.results ?? []) as Array<{
        data: string;
        owner_id?: string;
      }>;
      const hasIndexRows = (indexPresentRes?.results?.length ?? 0) > 0;
      if (candidateRows.length === 0 && !hasIndexRows) {
        // Fallback only when journey_media has not yet been populated (e.g. direct SQL test seeding)
        const allRes = await costEnv.DB.prepare('SELECT data, owner_id FROM journeys').all<{
          data: string;
          owner_id?: string;
        }>();
        candidateRows = allRes.results.filter((r) => {
          const j = JSON.parse(r.data) as Journey;
          return j.coverId === mediaId || j.stops.some((s) => s.mediaIds.includes(mediaId));
        });
      }
      attachedJourneyCount = candidateRows.length;

      for (const candidateRow of candidateRows) {
        const journey = JSON.parse(candidateRow.data) as Journey;
        const jOwnerId = candidateRow.owner_id ?? '';
        if (journey.visibility === 'public') {
          visible = true;
          publiclyVisible = true;
          break;
        }
        if (await canReadJourney(costEnv.DB, ctx, journey, jOwnerId, shareParam)) {
          visible = true;
          break;
        }
      }
    }

    // V5.2 curated selection album token: strictly thumbnail/preview ONLY (never original!)
    if (!visible && rawAlbum && (variant === 'thumbnail' || variant === 'preview')) {
      const verifiedAlbum = await verifySelectionAlbumToken(
        costEnv.DB,
        costEnv.SESSION_SECRET,
        rawAlbum,
      );
      if (verifiedAlbum.status === 'ok' && verifiedAlbum.mediaIds.includes(mediaId)) {
        visible = true;
        authorizedViaScopedGrant = true;
      }
    }

    // P1-27: Standalone media (not attached to any journey, not explicitly private, not trashed)
    // referenced by authorized Exhibitions, Yearbooks, or Universe planets (never original!)
    if (
      !visible &&
      attachedJourneyCount === 0 &&
      mediaRecord.visibility !== 'private' &&
      (variant === 'thumbnail' || variant === 'preview')
    ) {
      const crossAccess = await checkStandaloneCrossModuleAccess(
        costEnv,
        ctx,
        mediaId,
        mediaOwnerId,
        rawExhibition,
        rawYearbook,
      );
      if (crossAccess.visible) {
        visible = true;
        if (crossAccess.publiclyVisible) {
          publiclyVisible = true;
        } else {
          authorizedViaScopedGrant = true;
        }
      }
    }

    if (!visible) {
      throw new ApiError('影像不存在', 404);
    }
  }

  const key =
    variant === 'thumbnail' ? row.thumbnail : variant === 'original' ? row.original : row.preview;
  const contentType = contentTypeForKey(key, mediaRecord.mime);

  // S08 / F2.7 / P1-27 privacy boundary: NEVER serve raw unstripped original image bytes to non-owners,
  // even when thumbnail/preview falls back to row.original.
  // - Legacy/fallback JPEGs: strip EXIF/GPS/XMP/IPTC/MPF/trailing payload on the fly.
  // - Verified accepted inbox non-JPEG media (`med_*` with inviteId + submissionId R2 customMetadata):
  //   strip ancillary metadata chunks on the fly (PNG/WebP) instead of permanently 404ing.
  // - Legacy non-inbox non-JPEG raw originals: still fail closed with 404.
  const isImageMedia = mediaRecord.kind === 'image' || contentType.startsWith('image/');
  const needsOnTheFlyStrip =
    !isMediaOwner && isImageMedia && key === row.original && !isSafeDerivativeKey(key);
  const isAcceptedInboxNonJpeg =
    needsOnTheFlyStrip && contentType !== 'image/jpeg' && mediaId.startsWith('med_');
  if (needsOnTheFlyStrip && contentType !== 'image/jpeg' && !isAcceptedInboxNonJpeg) {
    throw new ApiError('影像不存在', 404);
  }

  const isPdf = contentType === 'application/pdf';
  const isPubliclyCacheable =
    publiclyVisible && !isMediaOwner && !download && !isPdf && variant !== 'original';
  // P1-27: Short revalidate window + ETag so turning media private or deleting invalidates rapidly
  const cacheControl = isPdf
    ? 'no-store'
    : isPubliclyCacheable
      ? 'public, max-age=300, must-revalidate'
      : authorizedViaScopedGrant
        ? 'private, no-store'
        : 'private, max-age=300, must-revalidate';

  const rangeHeader = c.req.header('range');
  const ifNoneMatch = c.req.header('if-none-match');
  const cacheVariantTag = needsOnTheFlyStrip
    ? contentType === 'image/jpeg'
      ? 'stripped-jpeg'
      : 'stripped-inbox'
    : 'raw';
  const hashBasedEtag = row.hash
    ? formatStrongEtag(`${row.hash}:${variant}:${cacheVariantTag}`)
    : null;

  // Fast conditional revalidation (304 Not Modified) when hash-based ETag matches — saves R2 read
  if (hashBasedEtag && !rangeHeader && !download && matchesIfNoneMatch(ifNoneMatch, hashBasedEtag)) {
    return new Response(null, {
      status: 304,
      headers: {
        ETag: hashBasedEtag,
        'Cache-Control': cacheControl,
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  const edgeCache = isPubliclyCacheable && !rangeHeader && c.req.method === 'GET' ? getEdgeCache() : null;
  const cacheKey = edgeCache
    ? new Request(
        `${new URL(c.req.url).origin}/__media_cache/v2/${cacheVariantTag}/${encodeURIComponent(key)}/${encodeURIComponent(row.hash || mediaId)}`,
        { method: 'GET' },
      )
    : null;

  if (edgeCache && cacheKey) {
    const cached = await edgeCache.match(cacheKey);
    if (cached) {
      const cachedEtag = cached.headers.get('etag');
      if (cachedEtag && !download && matchesIfNoneMatch(ifNoneMatch, cachedEtag)) {
        return new Response(null, {
          status: 304,
          headers: {
            ETag: cachedEtag,
            'Cache-Control': cacheControl,
            'X-Content-Type-Options': 'nosniff',
          },
        });
      }
      return cached;
    }
  }

  const headers = new Headers({
    'Content-Type': contentType,
    'Accept-Ranges': 'bytes',
    'Cache-Control': cacheControl,
    'X-Content-Type-Options': 'nosniff',
  });
  if (hashBasedEtag) {
    headers.set('ETag', hashBasedEtag);
  }
  if (isPdf) {
    const safePdfName = `${mediaRecord.name.replace(/["\r\n]/g, '_')}`;
    headers.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(safePdfName)}`);
    headers.set('Content-Security-Policy', "sandbox; default-src 'none'");
  } else if (download) {
    const ext = key.endsWith('.webp') ? '.webp' : '';
    const safeName = `${mediaRecord.name.replace(/["\r\n]/g, '_')}${ext && !mediaRecord.name.endsWith(ext) ? ext : ''}`;
    headers.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(safeName)}`);
  }

  if (needsOnTheFlyStrip) {
    const obj = await costEnv.MEDIA.get(key);
    if (!obj) {
      throw new ApiError('媒体文件不存在', 404);
    }
    const rawBytes = new Uint8Array(await obj.arrayBuffer());
    let safeBytes: Uint8Array | null = null;
    if (contentType === 'image/jpeg') {
      safeBytes = stripJpegMetadataServer(rawBytes);
    } else if (
      isAcceptedInboxNonJpeg &&
      Boolean(obj.customMetadata?.submissionId && obj.customMetadata?.inviteId)
    ) {
      if (contentType === 'image/png') {
        safeBytes = stripPngMetadataServer(rawBytes);
      } else if (contentType === 'image/webp') {
        safeBytes = stripWebpMetadataServer(rawBytes);
      } else if (contentType === 'image/gif' || contentType === 'image/avif') {
        safeBytes = rawBytes;
      }
    }
    if (!safeBytes) {
      throw new ApiError('影像不存在', 404);
    }

    const etag =
      hashBasedEtag ??
      formatStrongEtag(
        obj.httpEtag || obj.etag || `${mediaId}:${variant}:${cacheVariantTag}:${safeBytes.byteLength}`,
      );
    headers.set('ETag', etag);
    if (!rangeHeader && !download && matchesIfNoneMatch(ifNoneMatch, etag)) {
      return new Response(null, {
        status: 304,
        headers: {
          ETag: etag,
          'Cache-Control': cacheControl,
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }

    const parsedRange = parseSingleByteRange(rangeHeader, safeBytes.byteLength);
    if (parsedRange === 'invalid') {
      headers.set('Content-Range', `bytes */${safeBytes.byteLength}`);
      return new Response(null, { status: 416, headers });
    }

    if (c.req.method === 'HEAD') {
      if (parsedRange === 'none') {
        headers.set('Content-Length', String(safeBytes.byteLength));
        return new Response(null, { status: 200, headers });
      }
      const len = parsedRange.end - parsedRange.start + 1;
      headers.set('Content-Length', String(len));
      headers.set('Content-Range', `bytes ${parsedRange.start}-${parsedRange.end}/${safeBytes.byteLength}`);
      return new Response(null, { status: 206, headers });
    }

    if (parsedRange !== 'none') {
      const slice = safeBytes.slice(parsedRange.start, parsedRange.end + 1);
      headers.set('Content-Length', String(slice.byteLength));
      headers.set('Content-Range', `bytes ${parsedRange.start}-${parsedRange.end}/${safeBytes.byteLength}`);
      return new Response(slice, { status: 206, headers });
    }

    headers.set('Content-Length', String(safeBytes.byteLength));
    const response = new Response(new Uint8Array(safeBytes), { status: 200, headers });
    if (edgeCache && cacheKey) {
      scheduleBg(c, edgeCache.put(cacheKey, response.clone()));
    }
    return response;
  }

  // Fast path: non-HEAD & non-Range GET executes a single R2 GET (saves 50% R2 Class B operations)
  if (c.req.method === 'GET' && !rangeHeader) {
    const obj = await costEnv.MEDIA.get(key);
    if (!obj) throw new ApiError('媒体文件不存在', 404);
    const etag =
      hashBasedEtag ??
      formatStrongEtag(obj.httpEtag || obj.etag || `${mediaId}:${variant}:${obj.size}`);
    headers.set('ETag', etag);
    if (!download && matchesIfNoneMatch(ifNoneMatch, etag)) {
      await obj.body.cancel().catch(() => {});
      return new Response(null, {
        status: 304,
        headers: {
          ETag: etag,
          'Cache-Control': cacheControl,
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }
    headers.set('Content-Length', String(obj.size));
    const response = new Response(obj.body, { status: 200, headers });
    if (edgeCache && cacheKey) {
      scheduleBg(c, edgeCache.put(cacheKey, response.clone()));
    }
    return response;
  }

  const head = await costEnv.MEDIA.head(key);
  if (!head) {
    throw new ApiError('媒体文件不存在', 404);
  }
  const headEtag =
    hashBasedEtag ??
    formatStrongEtag(head.httpEtag || head.etag || `${mediaId}:${variant}:${head.size}`);
  headers.set('ETag', headEtag);
  if (!rangeHeader && !download && matchesIfNoneMatch(ifNoneMatch, headEtag)) {
    return new Response(null, {
      status: 304,
      headers: {
        ETag: headEtag,
        'Cache-Control': cacheControl,
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  const parsedRange = parseSingleByteRange(rangeHeader, head.size);
  if (parsedRange === 'invalid') {
    headers.set('Content-Range', `bytes */${head.size}`);
    return new Response(null, { status: 416, headers });
  }

  if (c.req.method === 'HEAD') {
    if (parsedRange === 'none') {
      headers.set('Content-Length', String(head.size));
      return new Response(null, { status: 200, headers });
    }
    const len = parsedRange.end - parsedRange.start + 1;
    headers.set('Content-Length', String(len));
    headers.set('Content-Range', `bytes ${parsedRange.start}-${parsedRange.end}/${head.size}`);
    return new Response(null, { status: 206, headers });
  }

  if (parsedRange !== 'none') {
    const len = parsedRange.end - parsedRange.start + 1;
    const obj = await costEnv.MEDIA.get(key, {
      range: { offset: parsedRange.start, length: len },
    });
    if (!obj) throw new ApiError('媒体文件不存在', 404);
    headers.set('Content-Length', String(len));
    headers.set('Content-Range', `bytes ${parsedRange.start}-${parsedRange.end}/${head.size}`);
    return new Response(obj.body, { status: 206, headers });
  }

  const obj = await costEnv.MEDIA.get(key);
  if (!obj) throw new ApiError('媒体文件不存在', 404);
  headers.set('Content-Length', String(obj.size));
  return new Response(obj.body, { status: 200, headers });
});

atlasRoutes.post('/api/media', async (c) => {
  const ctx = c.get('cloudCtx');
  const actor = requireAtlasWriter(ctx);
  const costEnv = c.get('costEnv');

  const contentType = c.req.header('content-type') || '';
  if (!contentType.toLowerCase().includes('multipart/form-data')) {
    throw new ApiError('媒体上传必须使用 multipart/form-data', 415);
  }

  // P1-21: Pre-check Content-Length & enforce bounded streaming read BEFORE formData() parsing
  let form: FormData;
  try {
    form = await readBoundedFormData(c.req.raw, MAX_ATLAS_MULTIPART_BYTES);
  } catch (err) {
    if (err instanceof ApiError && err.status === 413) {
      await writeAppLog(
        costEnv,
        {
          level: 'warn',
          source: 'server',
          category: 'atlas',
          message: 'Rejected oversized media multipart upload (413)',
          path: c.req.path,
          method: c.req.method,
          status: 413,
          visitorId: ctx.visitorId,
          address: ctx.address,
          meta: {
            ownerId: actor.ownerId || 'admin',
            contentLength: c.req.header('content-length') || null,
            maxBytes: MAX_ATLAS_MULTIPART_BYTES,
          },
        },
        getWaitUntilSafe(c),
      );
    }
    throw err;
  }

  // P1-21: Accumulate cumulative uploaded File bytes across all multipart fields against maxBatchBytes
  let cumulativeUploadBytes = 0;
  for (const [, val] of form.entries()) {
    if (val instanceof File) {
      cumulativeUploadBytes += val.size;
      if (cumulativeUploadBytes > CLOUD_MEDIA_LIMITS.maxBatchBytes) {
        await writeAppLog(
          costEnv,
          {
            level: 'warn',
            source: 'server',
            category: 'atlas',
            message: 'Rejected media upload batch exceeding CLOUD_MEDIA_LIMITS.maxBatchBytes (413)',
            path: c.req.path,
            method: c.req.method,
            status: 413,
            visitorId: ctx.visitorId,
            address: ctx.address,
            meta: {
              ownerId: actor.ownerId || 'admin',
              cumulativeUploadBytes,
              maxBatchBytes: CLOUD_MEDIA_LIMITS.maxBatchBytes,
            },
          },
          getWaitUntilSafe(c),
        );
        throw new ApiError('单次上传总大小超过 16 MiB 批量限制', 413);
      }
    }
  }

  const entries = form.getAll('files').filter((item): item is File => item instanceof File);
  if (entries.length === 0) {
    throw new ApiError('请选择至少一个要上传的文件', 400);
  }
  if (entries.length > 20) {
    throw new ApiError('单次最多上传 20 个文件', 400);
  }

  // Support per-file derivatives on both single-file and multi-file uploads:
  // - Single file: `thumbnail`/`preview`, `thumbnails`/`previews`, or `thumbnail_0`/`preview_0`
  // - Multi-file: `thumbnails`/`previews` (same count as `files`), `thumbnail`/`preview` (same count),
  //   or indexed `thumbnail_0..N` / `preview_0..N`
  const resolveDerivativeFiles = (singularKey: 'thumbnail' | 'preview', pluralKey: 'thumbnails' | 'previews'): Array<File | null> => {
    const label = singularKey === 'thumbnail' ? '缩略图' : '预览图';
    const indexed = entries.map((_, idx) => {
      const item = form.get(`${singularKey}_${idx}`);
      return item instanceof File && item.size > 0 ? item : null;
    });
    const hasIndexed = indexed.some(Boolean);
    const pluralList = form.getAll(pluralKey).filter((item): item is File => item instanceof File);
    const singularList = form.getAll(singularKey).filter((item): item is File => item instanceof File);

    if (hasIndexed) {
      return indexed;
    }
    if (pluralList.length > 0) {
      if (pluralList.length !== entries.length) {
        throw new ApiError(`批量上传时 ${pluralKey}（${label}）数量必须与主文件数量一致`, 400);
      }
      return pluralList.map((f) => (f.size > 0 ? f : null));
    }
    if (singularList.length > 0) {
      if (entries.length > 1 && singularList.length !== entries.length) {
        throw new ApiError(`批量上传时 ${singularKey}（${label}）数量必须与主文件数量一致`, 400);
      }
      return entries.map((_, idx) => {
        const f = singularList[idx];
        return f && f.size > 0 ? f : null;
      });
    }
    return entries.map(() => null);
  };

  const thumbFiles = resolveDerivativeFiles('thumbnail', 'thumbnails');
  const previewFiles = resolveDerivativeFiles('preview', 'previews');

  const rawLat = form.get('lat');
  const rawLng = form.get('lng');
  let coords: { lat: number | null; lng: number | null } = { lat: null, lng: null };
  if (
    typeof rawLat === 'string' &&
    rawLat.trim() !== '' &&
    typeof rawLng === 'string' &&
    rawLng.trim() !== ''
  ) {
    coords = coordinates(Number(rawLat), Number(rawLng), false);
  } else if (
    (typeof rawLat === 'string' && rawLat.trim() !== '') ||
    (typeof rawLng === 'string' && rawLng.trim() !== '')
  ) {
    throw new ApiError('经纬度必须成对填写', 400);
  }

  const rawTakenAt = form.get('takenAt');
  const takenAt =
    typeof rawTakenAt === 'string' && rawTakenAt.trim() !== ''
      ? date(rawTakenAt.trim(), '拍摄时间', false)
      : null;

  const rawCaption = form.get('caption');
  const caption =
    typeof rawCaption === 'string' ? text(rawCaption, '影像说明', 2000, false) : '';

  const confirmedParam = form.get('confirmed');
  const explicitConfirmed = confirmedParam === 'true' || confirmedParam === '1';

  const parsedExif = parseExifInput(form.get('exif'));
  const rawWidth = Number(form.get('width'));
  const rawHeight = Number(form.get('height'));

  // S08: Phase 1 — Validate ALL files, filenames, and derivatives BEFORE calling any MEDIA.put()
  // so invalid requests (400/413/415) never leak orphan objects into R2.
  type PreparedMediaUpload = {
    bytes: Uint8Array;
    detected: { mime: string; kind: Media['kind']; ext: string };
    safeName: string;
    hash: string;
    thumbBytes: Uint8Array | null;
    prevBytes: Uint8Array | null;
    strippedJpegBytes: Uint8Array | null;
    width: number;
    height: number;
    effectiveTakenAt: string | null;
    effectiveLat: number | null;
    effectiveLng: number | null;
    effectiveConfirmed: boolean;
    effectiveExif: ExifSummary | undefined;
  };

  const prepared: PreparedMediaUpload[] = [];

  for (let idx = 0; idx < entries.length; idx += 1) {
    const file = entries[idx]!;
    const thumbFile = thumbFiles[idx] ?? null;
    const previewFile = previewFiles[idx] ?? null;

    if (file.size <= 0) {
      throw new ApiError('上传文件不能为空', 400);
    }
    if (file.size > CLOUD_MEDIA_LIMITS.maxFileBytes) {
      throw new ApiError('文件大小超过 16 MiB 单文件限制', 413);
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.byteLength <= 0) {
      throw new ApiError('上传文件不能为空', 400);
    }
    if (bytes.byteLength > CLOUD_MEDIA_LIMITS.maxFileBytes) {
      throw new ApiError('文件大小超过 16 MiB 单文件限制', 413);
    }

    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    const detected = sniffImageKind(bytes, ext);
    if (!detected) {
      throw new ApiError('文件格式或内容签名不受支持', 415);
    }

    const safeName = text(file.name || `upload.${detected.ext}`, '文件名', 160, true);

    let thumbBytes: Uint8Array | null = null;
    if (thumbFile && thumbFile.size > 0) {
      if (thumbFile.size > CLOUD_MEDIA_LIMITS.maxFileBytes) {
        throw new ApiError('缩略图大小超过 16 MiB 限制', 413);
      }
      const candidateBytes = new Uint8Array(await thumbFile.arrayBuffer());
      if (candidateBytes.byteLength > CLOUD_MEDIA_LIMITS.maxFileBytes) {
        throw new ApiError('缩略图大小超过 16 MiB 限制', 413);
      }
      const thumbKind = sniffImageKind(candidateBytes, 'webp');
      if (!thumbKind || thumbKind.mime !== 'image/webp') {
        throw new ApiError('缩略图必须为有效的 WebP 格式', 415);
      }
      thumbBytes = candidateBytes;
    }

    let prevBytes: Uint8Array | null = null;
    if (previewFile && previewFile.size > 0) {
      if (previewFile.size > CLOUD_MEDIA_LIMITS.maxFileBytes) {
        throw new ApiError('预览图大小超过 16 MiB 限制', 413);
      }
      const candidateBytes = new Uint8Array(await previewFile.arrayBuffer());
      if (candidateBytes.byteLength > CLOUD_MEDIA_LIMITS.maxFileBytes) {
        throw new ApiError('预览图大小超过 16 MiB 限制', 413);
      }
      const prevKind = sniffImageKind(candidateBytes, 'webp');
      if (!prevKind || prevKind.mime !== 'image/webp') {
        throw new ApiError('预览图必须为有效的 WebP 格式', 415);
      }
      prevBytes = candidateBytes;
    }

    const embedded = detected.mime === 'image/jpeg' ? extractJpegExif(bytes) : {};
    const effectiveTakenAt = takenAt ?? embedded.takenAt ?? null;
    const effectiveLat = coords.lat ?? embedded.lat ?? null;
    const effectiveLng = coords.lng ?? embedded.lng ?? null;
    const effectiveConfirmed =
      effectiveLat !== null &&
      effectiveLng !== null &&
      (confirmedParam === null ? true : explicitConfirmed);
    const effectiveExif = parsedExif ?? embedded.exif;

    const hash = await sha256Hex(bytes);
    const parsedDims = parseImageDimensions(bytes, detected.mime);
    const width =
      entries.length === 1 && Number.isInteger(rawWidth) && rawWidth > 0 && rawWidth <= 20_000
        ? rawWidth
        : parsedDims.width;
    const height =
      entries.length === 1 && Number.isInteger(rawHeight) && rawHeight > 0 && rawHeight <= 20_000
        ? rawHeight
        : parsedDims.height;

    const strippedJpegBytes =
      detected.mime === 'image/jpeg' && (!thumbBytes || !prevBytes)
        ? stripJpegMetadataServer(bytes)
        : null;

    prepared.push({
      bytes,
      detected,
      safeName,
      hash,
      thumbBytes,
      prevBytes,
      strippedJpegBytes,
      width,
      height,
      effectiveTakenAt,
      effectiveLat,
      effectiveLng,
      effectiveConfirmed,
      effectiveExif,
    });
  }

  // Phase 2 — All inputs validated; check owner-scoped deduplication and reserve member quotas BEFORE any R2 PUT
  const deduped = new Map<number, Media>();
  let totalMemberBytes = 0;
  let totalMemberPuts = 0;

  for (let i = 0; i < prepared.length; i += 1) {
    const item = prepared[i]!;
    const existing = await costEnv.DB.prepare('SELECT data FROM media WHERE hash=? AND owner_id=?')
      .bind(item.hash, actor.ownerId)
      .first<{ data: string }>();
    if (existing) {
      deduped.set(i, JSON.parse(existing.data) as Media);
      continue;
    }
    if (!actor.isAdmin) {
      totalMemberBytes += item.bytes.byteLength;
      totalMemberPuts += 1;
      if (item.strippedJpegBytes) {
        totalMemberBytes += item.strippedJpegBytes.byteLength;
        totalMemberPuts += 1;
      }
      if (item.thumbBytes) {
        totalMemberBytes += item.thumbBytes.byteLength;
        totalMemberPuts += 1;
      }
      if (item.prevBytes) {
        totalMemberBytes += item.prevBytes.byteLength;
        totalMemberPuts += 1;
      }
    }
  }

  if (!actor.isAdmin && (totalMemberBytes > 0 || totalMemberPuts > 0)) {
    await reserveMemberUploadQuota(costEnv, actor.ownerId, totalMemberBytes, totalMemberPuts, {
      isAdmin: false,
    });
  }

  const created: Media[] = [];
  let committedMemberBytes = 0;
  let mutatedAny = false;

  const buildMediaKey = (mediaId: string, filename: string): string => {
    if (actor.isAdmin) {
      return `atlas/${mediaId}/${filename}`;
    }
    return assertMemberR2Prefix(
      actor.ownerId,
      `users/${actor.ownerId}/media/${mediaId}/${filename}`,
      'user_media',
    );
  };

  try {
    for (let i = 0; i < prepared.length; i += 1) {
      const existingMedia = deduped.get(i);
      if (existingMedia) {
        created.push(existingMedia);
        continue;
      }

      const item = prepared[i]!;
      const mediaId = `m_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
      const originalKey = buildMediaKey(mediaId, `original.${item.detected.ext}`);
      let thumbnailKey = originalKey;
      let previewKey = originalKey;
      const uploadedKeys: string[] = [];
      let itemBytes = item.bytes.byteLength;

      try {
        await costEnv.MEDIA.put(originalKey, item.bytes, {
          httpMetadata: { contentType: item.detected.mime },
        });
        uploadedKeys.push(originalKey);

        let strippedKey: string | null = null;
        if (item.strippedJpegBytes) {
          strippedKey = buildMediaKey(mediaId, 'preview-safe.jpg');
          await costEnv.MEDIA.put(strippedKey, item.strippedJpegBytes, {
            httpMetadata: { contentType: 'image/jpeg' },
          });
          uploadedKeys.push(strippedKey);
          itemBytes += item.strippedJpegBytes.byteLength;
        }

        if (item.thumbBytes) {
          thumbnailKey = buildMediaKey(mediaId, 'thumb-600.webp');
          await costEnv.MEDIA.put(thumbnailKey, item.thumbBytes, {
            httpMetadata: { contentType: 'image/webp' },
          });
          uploadedKeys.push(thumbnailKey);
          itemBytes += item.thumbBytes.byteLength;
        } else if (strippedKey) {
          thumbnailKey = strippedKey;
        }

        if (item.prevBytes) {
          previewKey = buildMediaKey(mediaId, 'preview-1600.webp');
          await costEnv.MEDIA.put(previewKey, item.prevBytes, {
            httpMetadata: { contentType: 'image/webp' },
          });
          uploadedKeys.push(previewKey);
          itemBytes += item.prevBytes.byteLength;
        } else if (strippedKey) {
          previewKey = strippedKey;
        }

        const record: Media = {
          hash: item.hash,
          id: mediaId,
          name: item.safeName,
          url: `/api/files/${mediaId}?variant=preview`,
          thumbnail: `/api/files/${mediaId}?variant=thumbnail`,
          preview: `/api/files/${mediaId}?variant=preview`,
          width: item.width,
          height: item.height,
          kind: item.detected.kind,
          mime: item.detected.mime,
          size: item.bytes.byteLength,
          takenAt: item.effectiveTakenAt,
          lat: item.effectiveLat,
          lng: item.effectiveLng,
          confirmed: item.effectiveConfirmed,
          caption,
          ...(item.effectiveExif ? { exif: item.effectiveExif } : {}),
        };

        await costEnv.DB.batch([
          costEnv.DB.prepare(
            'INSERT INTO media (id, data, original, thumbnail, preview, hash, owner_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
          ).bind(
            mediaId,
            JSON.stringify(record),
            originalKey,
            thumbnailKey,
            previewKey,
            item.hash,
            actor.ownerId,
          ),
          buildBumpLibraryVersionStatement(costEnv.DB),
        ]);

        if (!actor.isAdmin) {
          committedMemberBytes += itemBytes;
        }
        mutatedAny = true;
        created.push(record);
      } catch (err) {
        if (uploadedKeys.length > 0) {
          await costEnv.MEDIA.delete(uploadedKeys).catch(() => {});
        }
        throw err;
      }
    }
  } catch (err) {
    if (!actor.isAdmin && totalMemberBytes > committedMemberBytes) {
      const refundBytes = totalMemberBytes - committedMemberBytes;
      await releaseMemberNetStorage(costEnv, actor.ownerId, refundBytes).catch(async (refundErr) => {
        await writeAppLog(
          costEnv,
          {
            level: 'error',
            source: 'server',
            category: 'atlas',
            message: 'Failed to refund member net storage bytes after media upload failure',
            path: c.req.path,
            method: c.req.method,
            status: 500,
            visitorId: ctx.visitorId,
            address: ctx.address,
            meta: {
              ownerId: actor.ownerId,
              refundBytes,
              error: refundErr instanceof Error ? refundErr.message : String(refundErr),
            },
          },
          getWaitUntilSafe(c),
        );
      });
    }
    throw err;
  }

  void mutatedAny;
  return c.json({ media: created }, 201);
});

atlasRoutes.patch('/api/media', async (c) => {
  const ctx = c.get('cloudCtx');
  requireAtlasWriter(ctx);
  const costEnv = c.get('costEnv');
  // P2-12: Bounded JSON reader supporting both object and array batch payloads (AtlasAdminPanel)
  const rawBody = await readBoundedJsonAny(c.req.raw, 262_144);

  const items = Array.isArray(rawBody)
    ? rawBody
    : rawBody && typeof rawBody === 'object' && Array.isArray((rawBody as { updates?: unknown }).updates)
      ? ((rawBody as { updates: unknown[] }).updates)
      : [rawBody];

  if (items.length === 0 || items.length > 100) {
    throw new ApiError('请提供 1～100 条有效媒体更新', 400);
  }

  const updated: Media[] = [];
  for (const rawItem of items) {
    const patch = object(rawItem);
    const mediaId = id(patch.id);
    const row = await costEnv.DB.prepare('SELECT data, owner_id FROM media WHERE id=?')
      .bind(mediaId)
      .first<{ data: string; owner_id?: string }>();
    if (!row) {
      throw new ApiError('影像不存在', 404);
    }
    if (!isOwnerOrAdmin(ctx, row.owner_id ?? '')) {
      throw new ApiError('无权修改他人影像', 403);
    }

    const current = JSON.parse(row.data) as Media;
    const nextLat = patch.lat !== undefined ? patch.lat : current.lat;
    const nextLng = patch.lng !== undefined ? patch.lng : current.lng;
    const coords = coordinates(nextLat, nextLng, true);

    const nextTakenAt =
      patch.takenAt !== undefined ? date(patch.takenAt, '拍摄时间', true) : current.takenAt;
    const nextCaption =
      patch.caption !== undefined ? text(patch.caption, '影像说明', 2000, false) : current.caption;
    const nextConfirmed =
      patch.confirmed !== undefined
        ? Boolean(patch.confirmed) && coords.lat !== null && coords.lng !== null
        : current.confirmed && coords.lat !== null && coords.lng !== null;
    const nextExif = patch.exif !== undefined ? parseExifInput(patch.exif) : current.exif;

    const merged: Media = {
      ...current,
      lat: coords.lat,
      lng: coords.lng,
      takenAt: nextTakenAt,
      caption: nextCaption,
      confirmed: nextConfirmed,
      ...(nextExif ? { exif: nextExif } : {}),
    };

    await costEnv.DB.batch([
      costEnv.DB.prepare('UPDATE media SET data=? WHERE id=?').bind(
        JSON.stringify(merged),
        mediaId,
      ),
      buildBumpLibraryVersionStatement(costEnv.DB),
    ]);
    updated.push(merged);
  }

  if (Array.isArray(rawBody)) {
    return c.json({ media: updated });
  }
  return c.json({ media: updated[0] });
});

atlasRoutes.delete('/api/media/:id', async (c) => {
  const ctx = c.get('cloudCtx');
  requireAtlasWriter(ctx);
  const costEnv = c.get('costEnv');
  const mediaId = id(c.req.param('id'));

  const row = await costEnv.DB.prepare(
    'SELECT id, data, original, thumbnail, preview, owner_id FROM media WHERE id = ?',
  )
    .bind(mediaId)
    .first<MediaRow>();
  if (!row) {
    throw new ApiError('影像不存在', 404);
  }
  const ownerId = row.owner_id ?? '';
  if (!canDeleteMedia(ctx, ownerId)) {
    throw new ApiError('仅影像所有者或管理员可删除该影像', 403);
  }

  // Prevent breaking site showcase, project covers, or another user's journey references
  const filePrefix = `/api/files/${mediaId}`;
  const [settingsRow, projectRef, journeyRefs] = await Promise.all([
    costEnv.DB.prepare("SELECT data FROM admin_settings WHERE key='site'").first<{ data: string }>(),
    costEnv.DB.prepare(
      `SELECT 1 AS matched FROM projects
       WHERE json_extract(data, '$.coverUrl') = ? OR json_extract(data, '$.coverUrl') LIKE ?
       LIMIT 1`,
    )
      .bind(filePrefix, `${filePrefix}?%`)
      .first<{ matched: number }>(),
    costEnv.DB.prepare(
      `SELECT j.id, j.owner_id FROM journey_media jm
       JOIN journeys j ON j.id = jm.journey_id
       WHERE jm.media_id = ?`,
    )
      .bind(mediaId)
      .all<{ id: string; owner_id?: string }>(),
  ]);

  if (isMediaInHomeShowcase(parseSiteSettings(settingsRow?.data), mediaId) || projectRef) {
    throw new ApiError('该影像正在首页精选或作品展柜中使用，请先解除引用后再删除', 409);
  }
  if (!isSiteAdmin(ctx) && journeyRefs.results.some((j) => !isOwnerOrAdmin(ctx, j.owner_id ?? ''))) {
    throw new ApiError('该影像正被他人旅程引用，请先移出旅程后再删除', 409);
  }

  let fallbackParsedBytes = 0;
  try {
    const parsed = JSON.parse(row.data) as Media;
    if (typeof parsed.size === 'number' && Number.isSafeInteger(parsed.size) && parsed.size > 0) {
      fallbackParsedBytes = parsed.size;
    }
  } catch {
    fallbackParsedBytes = 0;
  }

  const keysToDelete = [...new Set([row.original, row.thumbnail, row.preview].filter(Boolean))];
  // P1-27: Measure actual R2 bytes across original + all unique derivative keys BEFORE deleting
  let releaseBytes = fallbackParsedBytes;
  if (ownerId !== '' && keysToDelete.length > 0) {
    const heads = await Promise.all(
      keysToDelete.map((k) => costEnv.MEDIA.head(k).catch(() => null)),
    );
    let measuredBytes = 0;
    for (const head of heads) {
      if (head && typeof head.size === 'number' && head.size > 0) {
        measuredBytes += head.size;
      }
    }
    if (measuredBytes > 0) {
      releaseBytes = measuredBytes;
    }
  }

  await costEnv.DB.batch([
    costEnv.DB.prepare('DELETE FROM media WHERE id = ?').bind(mediaId),
    costEnv.DB.prepare('DELETE FROM journey_media WHERE media_id = ?').bind(mediaId),
    costEnv.DB.prepare('DELETE FROM media_revisit_links WHERE media_a_id = ? OR media_b_id = ?').bind(
      mediaId,
      mediaId,
    ),
    buildBumpLibraryVersionStatement(costEnv.DB),
  ]);

  if (keysToDelete.length > 0) {
    await costEnv.MEDIA.delete(keysToDelete).catch(async (delErr) => {
      await writeAppLog(
        costEnv,
        {
          level: 'error',
          source: 'server',
          category: 'atlas',
          message: 'Failed to delete R2 objects after media record deletion',
          path: c.req.path,
          method: c.req.method,
          status: 200,
          visitorId: ctx.visitorId,
          address: ctx.address,
          meta: {
            mediaId,
            ownerId,
            keyCount: keysToDelete.length,
            error: delErr instanceof Error ? delErr.message : String(delErr),
          },
        },
        getWaitUntilSafe(c),
      );
    });
  }
  if (ownerId !== '' && releaseBytes > 0) {
    await releaseMemberNetStorage(costEnv, ownerId, releaseBytes).catch(async (releaseErr) => {
      await writeAppLog(
        costEnv,
        {
          level: 'error',
          source: 'server',
          category: 'atlas',
          message: 'Failed to release member net storage bytes on media deletion',
          path: c.req.path,
          method: c.req.method,
          status: 200,
          visitorId: ctx.visitorId,
          address: ctx.address,
          meta: {
            mediaId,
            ownerId,
            releaseBytes,
            error: releaseErr instanceof Error ? releaseErr.message : String(releaseErr),
          },
        },
        getWaitUntilSafe(c),
      );
    });
  }

  return c.json({ ok: true, id: mediaId });
});

async function verifyJourneyMediaReferences(
  db: D1Database,
  ctx: CloudContext,
  referencedMediaIds: ReadonlySet<string>,
  alreadyReferenced: ReadonlySet<string>,
): Promise<void> {
  if (referencedMediaIds.size === 0) return;

  const ids = [...referencedMediaIds];
  const existingRows = await queryInChunks<{ id: string; owner_id?: string }>(
    db,
    ids,
    (chunk, ph) => db.prepare(`SELECT id, owner_id FROM media WHERE id IN (${ph})`).bind(...chunk),
  );
  const ownerMap = new Map<string, string>();
  for (const r of existingRows) {
    ownerMap.set(r.id, r.owner_id ?? '');
  }

  for (const ref of ids) {
    if (!ownerMap.has(ref)) {
      throw new ApiError(`引用的影像不存在: ${ref}`, 404);
    }
  }

  if (isSiteAdmin(ctx)) return;

  const newlyAdded = ids.filter((mid) => !alreadyReferenced.has(mid));
  for (const mid of newlyAdded) {
    if (isOwnerOrAdmin(ctx, ownerMap.get(mid) ?? '')) continue;
    const pubRef = await db
      .prepare(
        `SELECT j.data, j.owner_id FROM journey_media jm
         JOIN journeys j ON j.id = jm.journey_id
         WHERE jm.media_id = ?`,
      )
      .bind(mid)
      .all<{ data: string; owner_id?: string }>();
    let readable = false;
    for (const r of pubRef.results) {
      const parsed = JSON.parse(r.data) as Journey;
      if (await canReadJourney(db, ctx, parsed, r.owner_id ?? '')) {
        readable = true;
        break;
      }
    }
    if (!readable) {
      throw new ApiError(`无权引用他人私有影像: ${mid}`, 403);
    }
  }
}

function parseStopsList(
  rawStops: unknown,
  referencedMediaIds: Set<string>,
): Stop[] {
  if (!Array.isArray(rawStops)) {
    throw new ApiError('站点列表必须为数组', 400);
  }
  if (rawStops.length > 200) {
    throw new ApiError('单段旅程最多包含 200 个站点', 400);
  }
  const seenStopIds = new Set<string>();
  return rawStops.map((rawStop) => {
    const s = object(rawStop);
    const stopId = id(s.id);
    if (seenStopIds.has(stopId)) {
      throw new ApiError(`存在重复站点标识: ${stopId}`, 400);
    }
    seenStopIds.add(stopId);

    const stopName = text(s.name, '站点名称', 120, true);
    const region = s.region !== undefined ? text(s.region, '地区', 120, false) : '';
    const stopDate = date(s.date, '站点日期', false)!;
    const stopCoords = coordinates(s.lat, s.lng, false);
    const note = s.note !== undefined ? text(s.note, '站点手记', 10000, false) : '';

    if (!Array.isArray(s.mediaIds)) {
      throw new ApiError('站点关联影像列表必须为数组', 400);
    }
    const mediaIds = s.mediaIds.map((m) => {
      const mid = id(m);
      referencedMediaIds.add(mid);
      return mid;
    });

    const out: Stop & { elevationM?: number } = {
      id: stopId,
      name: stopName,
      region,
      lat: stopCoords.lat!,
      lng: stopCoords.lng!,
      date: stopDate,
      note,
      mediaIds,
    };
    if (
      typeof s.elevationM === 'number' &&
      Number.isFinite(s.elevationM) &&
      s.elevationM > -500 &&
      s.elevationM < 9000
    ) {
      out.elevationM = Math.round(s.elevationM);
    }
    return out;
  });
}

async function recordJourneyConflict(
  db: D1Database,
  journeyId: string,
  entityId: string,
  baseVersion: number,
  localUserId: string,
  localJourney: Journey,
  remoteJourney: Journey,
): Promise<JourneyEditConflictRecord> {
  const conflictId = `conf_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const createdAt = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO journey_edit_conflicts
         (id, journey_id, entity_kind, entity_id, base_version, local_user_id,
          local_payload_json, remote_payload_json, resolved_at, created_at)
       VALUES (?, ?, 'stop', ?, ?, ?, ?, ?, NULL, ?)`,
    )
    .bind(
      conflictId,
      journeyId,
      entityId,
      baseVersion,
      localUserId,
      JSON.stringify(localJourney),
      JSON.stringify(remoteJourney),
      createdAt,
    )
    .run();

  return {
    id: conflictId,
    journeyId,
    entityKind: 'stop',
    entityId,
    baseVersion,
    localUserId,
    localPayload: localJourney as unknown as Record<string, unknown>,
    remotePayload: remoteJourney as unknown as Record<string, unknown>,
    resolvedAt: null,
    createdAt,
  };
}

async function handleJourneyUpsertOrPatch(
  costEnv: AppBindings,
  ctx: CloudContext,
  body: Record<string, unknown>,
  explicitId?: string,
  requireExisting = false,
): Promise<{ status: 200 | 409; payload: Record<string, unknown> }> {
  const actor = requireAtlasWriter(ctx);
  const journeyId = explicitId
    ? explicitId
    : body.id !== undefined
      ? id(body.id)
      : `journey_${crypto.randomUUID().slice(0, 8)}`;

  const existingRow = await costEnv.DB.prepare(
    'SELECT id, data, owner_id, version FROM journeys WHERE id=?',
  )
    .bind(journeyId)
    .first<JourneyDbRow>();

  if (requireExisting && !existingRow) {
    throw new ApiError('旅程不存在', 404);
  }

  const existingJourney = existingRow ? (JSON.parse(existingRow.data) as Journey) : null;
  const existingOwnerId = existingRow?.owner_id ?? '';
  const currentVersion = Number(existingRow?.version ?? 1);

  if (existingRow) {
    const editable = await canEditJourney(costEnv.DB, ctx, existingOwnerId, journeyId);
    if (!editable) {
      throw new ApiError('无权编辑此旅程', 403);
    }
  }

  const title =
    body.title !== undefined
      ? text(body.title, '旅程标题', 120, true)
      : existingJourney
        ? existingJourney.title
        : text(body.title, '旅程标题', 120, true);

  const subtitle =
    body.subtitle !== undefined
      ? body.subtitle === null
        ? ''
        : text(body.subtitle, '旅程副标题', 500, false)
      : existingJourney
        ? existingJourney.subtitle
        : '';

  const startDate =
    body.startDate !== undefined
      ? date(body.startDate, '开始日期', false)!
      : existingJourney
        ? existingJourney.startDate
        : date(body.startDate, '开始日期', false)!;

  const endDate =
    body.endDate !== undefined
      ? date(body.endDate, '结束日期', false)!
      : existingJourney
        ? existingJourney.endDate
        : date(body.endDate, '结束日期', false)!;

  if (startDate.slice(0, 10) > endDate.slice(0, 10)) {
    throw new ApiError('结束日期不能早于开始日期', 400);
  }

  let visibility: 'public' | 'private';
  if (body.visibility !== undefined) {
    if (body.visibility !== 'public' && body.visibility !== 'private') {
      throw new ApiError('旅程可见性必须为 public 或 private', 400);
    }
    visibility = body.visibility;
  } else if (existingJourney) {
    visibility = existingJourney.visibility;
  } else {
    throw new ApiError('旅程可见性必须为 public 或 private', 400);
  }

  let coverId: string | null;
  if (body.coverId !== undefined) {
    coverId = body.coverId === null || body.coverId === '' ? null : id(body.coverId);
  } else {
    coverId = existingJourney ? existingJourney.coverId : null;
  }

  let sortOrder = existingJourney?.sortOrder ?? 0;
  if (body.sortOrder !== undefined) {
    if (typeof body.sortOrder !== 'number' || !Number.isFinite(body.sortOrder)) {
      throw new ApiError('排序权重必须为有效数字', 400);
    }
    sortOrder = Math.round(body.sortOrder);
  }

  let requestedShareToken: string | null | undefined;
  if (body.shareToken !== undefined) {
    if (body.shareToken === null || body.shareToken === '') {
      requestedShareToken = null;
    } else if (typeof body.shareToken === 'string' && SHARE_TOKEN_RE.test(body.shareToken)) {
      requestedShareToken = body.shareToken;
    } else {
      throw new ApiError('同行私密分享令牌需为 12～48 位字母、数字、下划线或连字符', 400);
    }
  }

  // Collaborator guardrails: CANNOT publish/change visibility or shareToken on another user's journey!
  if (existingRow && existingJourney && !canPublishOrDeleteJourney(ctx, existingOwnerId)) {
    if (visibility !== existingJourney.visibility) {
      throw new ApiError('协作者无权发布或修改旅程可见性', 403);
    }
    if (
      requestedShareToken !== undefined &&
      requestedShareToken !== (existingJourney.shareToken ?? null)
    ) {
      throw new ApiError('协作者无权修改旅程分享令牌', 403);
    }
  }

  const referencedMediaIds = new Set<string>();
  if (coverId) referencedMediaIds.add(coverId);

  let stops: Stop[];
  if (body.stops !== undefined) {
    stops = parseStopsList(body.stops, referencedMediaIds);
  } else if (existingJourney) {
    stops = existingJourney.stops;
    for (const s of stops) {
      for (const mid of s.mediaIds ?? []) {
        referencedMediaIds.add(mid);
      }
    }
  } else {
    throw new ApiError('站点列表必须为数组', 400);
  }

  const alreadyReferenced = new Set<string>(
    existingJourney ? extractJourneyMediaIds(existingJourney) : [],
  );
  await verifyJourneyMediaReferences(costEnv.DB, ctx, referencedMediaIds, alreadyReferenced);

  let baseVersion: number | null = null;
  if (body.baseVersion !== undefined && body.baseVersion !== null) {
    if (
      typeof body.baseVersion !== 'number' ||
      !Number.isInteger(body.baseVersion) ||
      body.baseVersion < 0
    ) {
      throw new ApiError('版本号 baseVersion 必须为非负整数', 400);
    }
    baseVersion = body.baseVersion;
  }

  const conflictEntityId =
    typeof body.conflictEntityId === 'string' && body.conflictEntityId.trim()
      ? id(body.conflictEntityId.trim())
      : journeyId;

  const existingCreatedAt = existingJourney ? existingJourney.createdAt : new Date().toISOString();
  const effectiveShareToken =
    requestedShareToken !== undefined ? requestedShareToken : (existingJourney?.shareToken ?? null);

  const journey: Journey = {
    id: journeyId,
    title,
    subtitle,
    startDate,
    endDate,
    visibility,
    coverId,
    stops,
    createdAt: existingCreatedAt,
    sortOrder,
    ...(effectiveShareToken ? { shareToken: effectiveShareToken } : { shareToken: null }),
  };

  if (!existingRow) {
    await costEnv.DB.batch([
      costEnv.DB.prepare(
        'INSERT INTO journeys (id, data, owner_id, version) VALUES (?, ?, ?, 1)',
      ).bind(journeyId, JSON.stringify(journey), actor.ownerId),
      ...buildSyncJourneyMediaStatements(costEnv.DB, journeyId, [...referencedMediaIds]),
      buildBumpLibraryVersionStatement(costEnv.DB),
    ]);

    if (actor.userId) {
      await unlockUserAchievement(costEnv.DB, actor.userId, 'first_journey_archived', journeyId, {
        notify: true,
      });
    }

    return {
      status: 200,
      payload: { journey, version: 1, ownerId: actor.ownerId },
    };
  }

  // V7.0 Optimistic locking check
  if (baseVersion !== null && baseVersion < currentVersion) {
    const conflict = await recordJourneyConflict(
      costEnv.DB,
      journeyId,
      conflictEntityId,
      baseVersion,
      actor.ownerId,
      journey,
      existingJourney!,
    );
    return {
      status: 409,
      payload: {
        error: '旅程已被他人更新，已保留本地与云端双版本待合并',
        currentVersion,
        conflict,
      },
    };
  }

  if (baseVersion !== null) {
    // P2-11: Atomically verify optimistic-lock version, update journeys, sync journey_media, and bump library version
    try {
      await costEnv.DB.batch([
        costEnv.DB.prepare(
          `SELECT CASE
             WHEN EXISTS(SELECT 1 FROM journeys WHERE id = ? AND version = ?)
             THEN 1
             ELSE json('version_conflict')
           END`,
        ).bind(journeyId, currentVersion),
        costEnv.DB.prepare(
          'UPDATE journeys SET data = ?, version = version + 1 WHERE id = ? AND version = ?',
        ).bind(JSON.stringify(journey), journeyId, currentVersion),
        ...buildSyncJourneyMediaStatements(costEnv.DB, journeyId, [...referencedMediaIds]),
        buildBumpLibraryVersionStatement(costEnv.DB),
      ]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/malformed json|version_conflict/i.test(msg)) {
        throw err;
      }
      const latestRow = await costEnv.DB.prepare('SELECT data, version FROM journeys WHERE id = ?')
        .bind(journeyId)
        .first<{ data: string; version?: number }>();
      const latestJourney = latestRow ? (JSON.parse(latestRow.data) as Journey) : existingJourney!;
      const latestVersion = Number(latestRow?.version ?? currentVersion + 1);
      const conflict = await recordJourneyConflict(
        costEnv.DB,
        journeyId,
        conflictEntityId,
        baseVersion,
        actor.ownerId,
        journey,
        latestJourney,
      );
      return {
        status: 409,
        payload: {
          error: '旅程发生并发更新，已保留双版本冲突待合并',
          currentVersion: latestVersion,
          conflict,
        },
      };
    }
  } else {
    await costEnv.DB.batch([
      costEnv.DB.prepare('UPDATE journeys SET data = ?, version = version + 1 WHERE id = ?').bind(
        JSON.stringify(journey),
        journeyId,
      ),
      ...buildSyncJourneyMediaStatements(costEnv.DB, journeyId, [...referencedMediaIds]),
      buildBumpLibraryVersionStatement(costEnv.DB),
    ]);
  }

  return {
    status: 200,
    payload: {
      journey: canPublishOrDeleteJourney(ctx, existingOwnerId)
        ? journey
        : (({ shareToken: _hidden, ...safe }) => safe)(journey),
      version: currentVersion + 1,
      ownerId: existingOwnerId,
    },
  };
}

atlasRoutes.get('/api/journeys/:id', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const journeyId = id(c.req.param('id'));
  const rawShare = c.req.query('share')?.trim() || '';
  const shareParam = SHARE_TOKEN_RE.test(rawShare) ? rawShare : '';

  const row = await costEnv.DB.prepare(
    'SELECT id, data, owner_id, version FROM journeys WHERE id = ?',
  )
    .bind(journeyId)
    .first<JourneyDbRow>();
  if (!row) {
    throw new ApiError('旅程不存在', 404);
  }

  const journey = JSON.parse(row.data) as Journey;
  const ownerId = row.owner_id ?? '';
  const readable = await canReadJourney(costEnv.DB, ctx, journey, ownerId, shareParam);
  if (!readable) {
    throw new ApiError('旅程不存在', 404);
  }

  const isOwner = isOwnerOrAdmin(ctx, ownerId);
  let role: 'owner' | ResourceMemberRole | 'visitor' = 'visitor';
  if (isOwner) {
    role = 'owner';
  } else if (ctx.user && ctx.user.status === 'active') {
    role = (await getResourceMemberRole(costEnv.DB, 'journey', journeyId, ctx.user.id)) ?? 'visitor';
  }

  const safeJourney = isOwner
    ? journey
    : (({ shareToken: _hidden, ...rest }) => rest)(journey);

  return c.json({
    journey: safeJourney,
    version: Number(row.version ?? 1),
    ownerId,
    role,
  });
});

atlasRoutes.post('/api/journeys', async (c) => {
  const ctx = c.get('cloudCtx');
  const costEnv = c.get('costEnv');
  const body = await readBoundedJson(c.req.raw, 524288);
  const result = await handleJourneyUpsertOrPatch(costEnv, ctx, body, undefined, false);
  return c.json(result.payload, result.status);
});

atlasRoutes.patch('/api/journeys/:id', async (c) => {
  const ctx = c.get('cloudCtx');
  const costEnv = c.get('costEnv');
  const journeyId = id(c.req.param('id'));
  const body = await readBoundedJson(c.req.raw, 524288);
  const result = await handleJourneyUpsertOrPatch(costEnv, ctx, body, journeyId, true);
  return c.json(result.payload, result.status);
});

atlasRoutes.delete('/api/journeys/:id', async (c) => {
  const ctx = c.get('cloudCtx');
  requireAtlasWriter(ctx);
  const costEnv = c.get('costEnv');
  const journeyId = id(c.req.param('id'));

  const row = await costEnv.DB.prepare('SELECT id, owner_id FROM journeys WHERE id = ?')
    .bind(journeyId)
    .first<{ id: string; owner_id?: string }>();
  if (!row) {
    throw new ApiError('旅程不存在', 404);
  }
  if (!canPublishOrDeleteJourney(ctx, row.owner_id ?? '')) {
    throw new ApiError('仅旅程所有者或管理员可删除旅程', 403);
  }

  await costEnv.DB.batch([
    costEnv.DB.prepare('DELETE FROM journeys WHERE id = ?').bind(journeyId),
    costEnv.DB.prepare('DELETE FROM journey_media WHERE journey_id = ?').bind(journeyId),
    costEnv.DB.prepare(
      "DELETE FROM resource_members WHERE resource_kind = 'journey' AND resource_id = ?",
    ).bind(journeyId),
    costEnv.DB.prepare('DELETE FROM journey_expenses WHERE journey_id = ?').bind(journeyId),
    costEnv.DB.prepare('DELETE FROM journey_edit_conflicts WHERE journey_id = ?').bind(journeyId),
    costEnv.DB.prepare('DELETE FROM media_revisit_links WHERE journey_id = ?').bind(journeyId),
    buildBumpLibraryVersionStatement(costEnv.DB),
  ]);

  return c.json({ ok: true, id: journeyId });
});

// ============================================================================
// V5.3 Journey Collaborator Management
// ============================================================================

type JoinedResourceMemberRow = {
  id: string;
  resource_kind: 'journey' | 'selection_album';
  resource_id: string;
  user_id: string;
  username: string;
  display_name: string;
  avatar_preset: string;
  role: ResourceMemberRole;
  invited_by: string;
  expires_at: string | null;
  revoked_at: string | null;
  created_at: string;
};

function mapResourceMemberRow(row: JoinedResourceMemberRow): ResourceMemberRecord {
  return {
    id: row.id,
    resourceKind: row.resource_kind,
    resourceId: row.resource_id,
    userId: row.user_id,
    username: row.username,
    displayName: row.display_name,
    avatarPreset: row.avatar_preset || 'orbit',
    role: row.role === 'collaborator' ? 'collaborator' : 'viewer',
    invitedBy: row.invited_by || '',
    expiresAt: row.expires_at ?? null,
    revokedAt: row.revoked_at ?? null,
    createdAt: row.created_at,
  };
}

atlasRoutes.get('/api/journeys/:id/members', async (c) => {
  const ctx = c.get('cloudCtx');
  requireAtlasWriter(ctx);
  const costEnv = c.get('costEnv');
  const journeyId = id(c.req.param('id'));

  const row = await costEnv.DB.prepare('SELECT id, owner_id FROM journeys WHERE id = ?')
    .bind(journeyId)
    .first<{ id: string; owner_id?: string }>();
  if (!row) {
    throw new ApiError('旅程不存在', 404);
  }

  const ownerId = row.owner_id ?? '';
  const isOwner = isOwnerOrAdmin(ctx, ownerId);
  const selfRole =
    !isOwner && ctx.user
      ? await getResourceMemberRole(costEnv.DB, 'journey', journeyId, ctx.user.id)
      : null;

  if (!isOwner && selfRole === null) {
    throw new ApiError('无权查看该旅程的成员列表', 403);
  }

  const nowIso = new Date().toISOString();
  const memberRes = await costEnv.DB.prepare(
    `SELECT rm.id, rm.resource_kind, rm.resource_id, rm.user_id, rm.role,
            rm.invited_by, rm.expires_at, rm.revoked_at, rm.created_at,
            u.username, u.display_name, u.avatar_preset
     FROM resource_members rm
     JOIN users u ON u.id = rm.user_id
     WHERE rm.resource_kind = 'journey'
       AND rm.resource_id = ?
       AND rm.revoked_at IS NULL
       AND (rm.expires_at IS NULL OR rm.expires_at > ?)
     ORDER BY rm.created_at ASC`,
  )
    .bind(journeyId, nowIso)
    .all<JoinedResourceMemberRow>();

  return c.json({
    ownerId,
    members: memberRes.results.map(mapResourceMemberRow),
  });
});

atlasRoutes.post('/api/journeys/:id/members', async (c) => {
  const ctx = c.get('cloudCtx');
  const actor = requireAtlasWriter(ctx);
  const costEnv = c.get('costEnv');
  const journeyId = id(c.req.param('id'));

  const journeyRow = await costEnv.DB.prepare('SELECT id, data, owner_id FROM journeys WHERE id = ?')
    .bind(journeyId)
    .first<{ id: string; data: string; owner_id?: string }>();
  if (!journeyRow) {
    throw new ApiError('旅程不存在', 404);
  }

  const ownerId = journeyRow.owner_id ?? '';
  if (!canPublishOrDeleteJourney(ctx, ownerId)) {
    throw new ApiError('仅旅程所有者或管理员可邀请协作者', 403);
  }

  const body = await readBoundedJson(c.req.raw, 8192);
  const roleRaw = body.role === undefined ? 'collaborator' : body.role;
  if (roleRaw !== 'collaborator' && roleRaw !== 'viewer') {
    throw new ApiError('成员角色必须为 collaborator 或 viewer', 400);
  }
  const role: ResourceMemberRole = roleRaw;

  let expiresAt: string | null = null;
  if (body.expiresAt !== undefined && body.expiresAt !== null && String(body.expiresAt).trim() !== '') {
    const parsed = date(body.expiresAt, '权限过期时间', false)!;
    const ms = Date.parse(parsed);
    if (!Number.isFinite(ms) || ms <= Date.now()) {
      throw new ApiError('权限过期时间必须晚于当前时间', 400);
    }
    expiresAt = new Date(ms).toISOString();
  }

  let targetUser: {
    id: string;
    username: string;
    display_name: string;
    avatar_preset: string;
    status: string;
  } | null = null;

  if (typeof body.userId === 'string' && body.userId.trim()) {
    const uid = id(body.userId.trim());
    targetUser = await costEnv.DB.prepare(
      'SELECT id, username, display_name, avatar_preset, status FROM users WHERE id = ? LIMIT 1',
    )
      .bind(uid)
      .first();
  } else if (typeof body.username === 'string' && body.username.trim()) {
    const uname = body.username.trim().toLowerCase();
    targetUser = await costEnv.DB.prepare(
      'SELECT id, username, display_name, avatar_preset, status FROM users WHERE username_lower = ? LIMIT 1',
    )
      .bind(uname)
      .first();
  } else {
    throw new ApiError('请提供要邀请的用户 userId 或 username', 400);
  }

  if (!targetUser || targetUser.status !== 'active') {
    throw new ApiError('目标用户不存在或已被停用', 404);
  }
  if ((ownerId && targetUser.id === ownerId) || (actor.userId && targetUser.id === actor.userId)) {
    throw new ApiError('不能将旅程所有者重复添加为协作者', 400);
  }
  if (actor.userId && (await isBlockedBetween(costEnv.DB, actor.userId, targetUser.id))) {
    throw new ApiError('当前用户关系存在屏蔽限制，无法发出协作邀请', 403);
  }

  const nowIso = new Date().toISOString();
  const memberId = `rm_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const authzStamp = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;

  await costEnv.DB.batch([
    costEnv.DB.prepare(
      `INSERT INTO resource_members
         (id, resource_kind, resource_id, user_id, role, invited_by, expires_at, revoked_at, created_at)
       VALUES (?, 'journey', ?, ?, ?, ?, ?, NULL, ?)
       ON CONFLICT(resource_kind, resource_id, user_id) DO UPDATE SET
         role = excluded.role,
         invited_by = excluded.invited_by,
         expires_at = excluded.expires_at,
         revoked_at = NULL`,
    ).bind(memberId, journeyId, targetUser.id, role, actor.ownerId, expiresAt, nowIso),
    buildBumpLibraryVersionStatement(costEnv.DB),
    costEnv.DB.prepare(
      'INSERT INTO admin_settings (key, data) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET data = excluded.data',
    ).bind(userAuthzVersionKey(targetUser.id), authzStamp),
  ]);

  const savedRow = await costEnv.DB.prepare(
    `SELECT rm.id, rm.resource_kind, rm.resource_id, rm.user_id, rm.role,
            rm.invited_by, rm.expires_at, rm.revoked_at, rm.created_at,
            u.username, u.display_name, u.avatar_preset
     FROM resource_members rm
     JOIN users u ON u.id = rm.user_id
     WHERE rm.resource_kind = 'journey' AND rm.resource_id = ? AND rm.user_id = ?
     LIMIT 1`,
  )
    .bind(journeyId, targetUser.id)
    .first<JoinedResourceMemberRow>();

  const journey = JSON.parse(journeyRow.data) as Journey;
  // P2-9: Refresh notification unread state & timestamp on journey re-invite via ON CONFLICT DO UPDATE
  const inviteNotifId = `ntf_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const inviteDedupeKey = `journey_invite:${journeyId}:${targetUser.id}:${role}`;
  const inviteActorName = (ctx.user?.displayName || ctx.user?.username || '站主').slice(0, 80);
  const inviteTitle = `受邀加入旅程「${journey.title}」`.slice(0, 160);
  const inviteBody =
    role === 'collaborator'
      ? '你已被设为该旅程的协作者，可补充站点、手记与自己的影像草稿。'
      : '你已获得该私密旅程的查看权限。';
  await costEnv.DB.prepare(
    `INSERT INTO user_notifications
       (id, user_id, kind, dedupe_key, actor_user_id, actor_name, target_kind, target_id,
        title, body, read_at, muted, created_at)
     VALUES (?, ?, 'journey_invite', ?, ?, ?, 'journey', ?, ?, ?, NULL, 0, ?)
     ON CONFLICT(user_id, dedupe_key) DO UPDATE SET
       actor_user_id = excluded.actor_user_id,
       actor_name = excluded.actor_name,
       target_kind = excluded.target_kind,
       target_id = excluded.target_id,
       title = excluded.title,
       body = excluded.body,
       read_at = NULL,
       created_at = excluded.created_at`,
  )
    .bind(
      inviteNotifId,
      targetUser.id,
      inviteDedupeKey,
      actor.userId ?? '',
      inviteActorName,
      journeyId,
      inviteTitle,
      inviteBody,
      nowIso,
    )
    .run();

  if (role === 'collaborator') {
    await unlockUserAchievement(costEnv.DB, targetUser.id, 'first_collab_trip', journeyId, {
      notify: true,
    });
    const inviterAchUserId = actor.userId || ownerId;
    if (inviterAchUserId) {
      await unlockUserAchievement(costEnv.DB, inviterAchUserId, 'first_collab_trip', journeyId, {
        notify: true,
      });
    }
  }

  return c.json({ member: mapResourceMemberRow(savedRow!) }, 201);
});

atlasRoutes.delete('/api/journeys/:id/members/:userId', async (c) => {
  const ctx = c.get('cloudCtx');
  requireAtlasWriter(ctx);
  const costEnv = c.get('costEnv');
  const journeyId = id(c.req.param('id'));
  const targetUserId = id(c.req.param('userId'));

  const journeyRow = await costEnv.DB.prepare('SELECT id, owner_id FROM journeys WHERE id = ?')
    .bind(journeyId)
    .first<{ id: string; owner_id?: string }>();
  if (!journeyRow) {
    throw new ApiError('旅程不存在', 404);
  }

  const ownerId = journeyRow.owner_id ?? '';
  const isOwner = canPublishOrDeleteJourney(ctx, ownerId);
  const isSelfLeave = Boolean(ctx.user && ctx.user.id === targetUserId);
  if (!isOwner && !isSelfLeave) {
    throw new ApiError('仅旅程所有者或管理员可移除协作者', 403);
  }

  const revoked = await revokeResourceMember(costEnv.DB, 'journey', journeyId, targetUserId);
  return c.json({ ok: true, ...revoked });
});
