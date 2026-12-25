import { Hono } from 'hono';
import { ApiError } from '../../shared/errors';
import { detectInAppBrowser } from '../../shared/in-app-browser';
import { CLOUD_MEDIA_LIMITS } from '../../shared/media-formats';
import type { VaultFileRecord, VaultShareSummary } from '../../shared/types';
import type {
  VaultGrantBackendPreference,
  VaultStorageBackend,
  VaultUploadGrantPresetId,
  VaultUploadGrantRecord,
  VaultUploadGrantStatus,
  VaultUploadRequestRecord,
  VaultUploadRequestStatus,
  VaultUserUploadStatusResponse,
} from '../../shared/vault-upload-types';
import { date, id, object, passcode, text } from '../../shared/validators';
import { writeAppLog } from '../lib/app-logger';
import { emitUserNotification, isOwnerOrAdmin, isSiteAdmin } from '../lib/authz';
import {
  abortGDriveResumableUpload,
  buildUserSubfolderName,
  ensureUserUploadSubfolder,
  initiateGDriveResumableUpload,
  openGDriveVaultDownloadStream,
  readVaultStorageConfig,
  renameGDriveVaultFile,
  resolveEffectiveUploadBackend,
  resolveGDriveWriteCapability,
  resolveGDriveWriteCredentials,
  resolveVaultGDriveEnv,
  setGDriveVaultFileTrashed,
  uploadGDriveResumableChunk,
} from '../lib/gdrive-upload';
import {
  assertMemberR2Prefix,
  COST_LIMITS,
  enforceGdriveDailyLimit,
  getQuotaPoolStatus,
  MAX_PUT_BYTES,
  recordGdriveActualEgressBytes,
  releaseMemberNetStorage,
  reserveMemberUploadQuota,
} from '../middleware/cost-limits';
import {
  countRateLimit,
  hmacHex,
  readBoundedJson,
  requireCloudAdmin,
  requireCloudUser,
  timingSafeEqualText,
} from '../middleware/security';
import type { AppBindings, AppVariables, CloudContext } from '../types';

export const vaultRoutes = new Hono<{ Bindings: AppBindings; Variables: AppVariables }>();

type VaultUploadRow = {
  id: string;
  file_id: string;
  name: string;
  mime: string;
  size: number;
  sha256: string;
  total_chunks: number;
  received_chunks: string;
  state: 'uploading' | 'completing' | 'completed' | 'aborted';
  created_at: string;
  updated_at: string;
  owner_user_id?: string;
  storage_backend?: string;
  gdrive_session_url?: string;
  gdrive_file_id?: string;
  gdrive_folder_id?: string;
  uploaded_offset?: number;
};

type VaultUploadChunkRow = {
  upload_id: string;
  chunk_index: number;
  byte_size: number;
  sha256: string;
  created_at: number;
};

type VaultFileRow = {
  id: string;
  name: string;
  mime: string;
  size: number;
  sha256: string;
  r2_key: string;
  chunk_count: number;
  visibility: 'private' | 'shared';
  created_at: string;
  part_sizes_json?: string;
  owner_user_id?: string;
  storage_backend?: string;
  gdrive_file_id?: string;
  gdrive_folder_id?: string;
  owner_username?: string | null;
  owner_display_name?: string | null;
  active_share_count?: number | null;
};

type VaultShareRow = {
  id: string;
  file_id: string;
  passcode_hash: string;
  passcode_salt: string;
  passcode_lookup: string;
  note: string;
  max_downloads: number;
  downloads: number;
  expires_at: string;
  created_at: string;
  revoked_at: string | null;
  prior_expires_at: string | null;
  owner_user_id?: string;
  notify_on_redeem?: number;
};

type VaultShareJoinedRow = VaultShareRow & {
  file_name?: string | null;
  file_size?: number | null;
  file_mime?: string | null;
  file_storage_backend?: string | null;
  file_owner_user_id?: string | null;
  owner_username?: string | null;
  owner_display_name?: string | null;
};

type VaultTicketRow = {
  id: string;
  share_id: string;
  file_id: string;
  expires_at: string;
  visitor_id?: string;
};

type VaultUploadGrantRow = {
  user_id: string;
  status: VaultUploadGrantStatus;
  preset_id: VaultUploadGrantPresetId;
  storage_backend: VaultGrantBackendPreference;
  max_file_bytes: number;
  max_total_bytes: number;
  max_files: number;
  used_bytes: number;
  used_files: number;
  expires_at: string | null;
  note: string;
  granted_by: string;
  granted_at: string;
  revoked_at: string | null;
  updated_at: string;
  username?: string | null;
  display_name?: string | null;
  avatar_preset?: string | null;
};

type VaultUploadRequestRow = {
  id: string;
  user_id: string;
  reason: string;
  desired_bytes: number;
  desired_days: number;
  preferred_backend: VaultGrantBackendPreference;
  status: VaultUploadRequestStatus;
  admin_note: string;
  reviewed_by: string;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
  username?: string | null;
  display_name?: string | null;
  avatar_preset?: string | null;
};

const encoder = new TextEncoder();
const PASSCODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_DESIRED_REQUEST_BYTES = 50 * 1024 * 1024 * 1024; // 50 GiB reasonable upper bound on request form
const STREAM_METER_FLUSH_STEP_BYTES = 4 * 1024 * 1024;
const SAFE_INLINE_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
  'text/plain',
  'text/markdown',
  'application/json',
  'audio/mpeg',
  'audio/mp4',
  'audio/ogg',
  'audio/wav',
  'audio/webm',
]);

const hex = (value: ArrayBuffer | Uint8Array): string =>
  [...new Uint8Array(value)].map((v) => v.toString(16).padStart(2, '0')).join('');

const randomHex = (bytes = 16): string => hex(crypto.getRandomValues(new Uint8Array(bytes)));

function generatePasscode(): string {
  const random = crypto.getRandomValues(new Uint8Array(6));
  let out = '';
  for (let i = 0; i < 6; i += 1) {
    out += PASSCODE_ALPHABET.charAt((random[i] ?? 0) % PASSCODE_ALPHABET.length);
  }
  return out;
}

async function derivePasscodeDigest(
  normalizedCode: string,
  salt: string,
  secret: string,
): Promise<string> {
  const peppered = await hmacHex(secret, `vault-passcode:${normalizedCode}`);
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(peppered),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  return hex(
    await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt: encoder.encode(salt), iterations: 100_000 },
      key,
      256,
    ),
  );
}

function normalizeStorageBackend(raw: string | null | undefined): VaultStorageBackend {
  return raw === 'gdrive' ? 'gdrive' : 'r2';
}

function normalizeBackendPreferenceFromDb(
  raw: string | null | undefined,
): VaultGrantBackendPreference {
  if (raw === 'gdrive' || raw === 'r2' || raw === 'auto') return raw;
  return 'auto';
}

function parseBackendPreferenceInput(
  raw: unknown,
  fallback: VaultGrantBackendPreference = 'auto',
): VaultGrantBackendPreference {
  if (raw === undefined || raw === null || raw === '') return fallback;
  if (raw === 'auto' || raw === 'gdrive' || raw === 'r2') return raw;
  throw new ApiError('存储后端偏好无效，仅支持 auto、gdrive 或 r2', 400);
}

function isGrantExpired(
  row: Pick<VaultUploadGrantRow, 'expires_at'>,
  nowMs = Date.now(),
): boolean {
  if (!row.expires_at) return false;
  const expMs = Date.parse(row.expires_at);
  return Number.isFinite(expMs) && expMs <= nowMs;
}

async function getUserGrantRow(
  db: D1Database,
  userId: string,
): Promise<VaultUploadGrantRow | null> {
  if (!userId) return null;
  const row = await db
    .prepare(
      `SELECT g.*, u.username AS username, u.display_name AS display_name, u.avatar_preset AS avatar_preset
       FROM vault_upload_grants g
       LEFT JOIN users u ON u.id = g.user_id
       WHERE g.user_id = ?
       LIMIT 1`,
    )
    .bind(userId)
    .first<VaultUploadGrantRow>();
  return row ?? null;
}

async function getActiveUserGrant(
  db: D1Database,
  userId: string,
  nowMs = Date.now(),
): Promise<VaultUploadGrantRow | null> {
  const row = await getUserGrantRow(db, userId);
  if (!row) return null;
  if (row.status !== 'active') return null;
  if (isGrantExpired(row, nowMs)) return null;
  return row;
}

function mapVaultUploadGrantRow(
  row: VaultUploadGrantRow,
  nowMs = Date.now(),
): VaultUploadGrantRecord {
  return {
    userId: row.user_id,
    ...(row.username ? { username: row.username } : {}),
    ...(row.display_name ? { displayName: row.display_name } : {}),
    ...(row.avatar_preset ? { avatarPreset: row.avatar_preset } : {}),
    status: row.status === 'revoked' ? 'revoked' : 'active',
    presetId:
      row.preset_id === 'temp_24h' ||
      row.preset_id === 'standard_30d' ||
      row.preset_id === 'trusted' ||
      row.preset_id === 'custom'
        ? row.preset_id
        : 'custom',
    storageBackend: normalizeBackendPreferenceFromDb(row.storage_backend),
    maxFileBytes: Math.max(0, Number(row.max_file_bytes) || 0),
    maxTotalBytes: Math.max(0, Number(row.max_total_bytes) || 0),
    maxFiles: Math.max(0, Number(row.max_files) || 0),
    usedBytes: Math.max(0, Number(row.used_bytes) || 0),
    usedFiles: Math.max(0, Number(row.used_files) || 0),
    expiresAt: row.expires_at ?? null,
    expired: isGrantExpired(row, nowMs),
    note: row.note ?? '',
    grantedBy: row.granted_by ?? '',
    grantedAt: row.granted_at,
    revokedAt: row.revoked_at ?? null,
    updatedAt: row.updated_at,
  };
}

function mapVaultUploadRequestRow(row: VaultUploadRequestRow): VaultUploadRequestRecord {
  return {
    id: row.id,
    userId: row.user_id,
    ...(row.username ? { username: row.username } : {}),
    ...(row.display_name ? { displayName: row.display_name } : {}),
    ...(row.avatar_preset ? { avatarPreset: row.avatar_preset } : {}),
    reason: row.reason ?? '',
    desiredBytes: Math.max(0, Number(row.desired_bytes) || 0),
    desiredDays: Math.max(0, Number(row.desired_days) || 0),
    preferredBackend: normalizeBackendPreferenceFromDb(row.preferred_backend),
    status:
      row.status === 'approved' ||
      row.status === 'rejected' ||
      row.status === 'cancelled'
        ? row.status
        : 'pending',
    adminNote: row.admin_note ?? '',
    reviewedBy: row.reviewed_by ?? '',
    reviewedAt: row.reviewed_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapVaultFileRow(row: VaultFileRow): VaultFileRecord {
  const ownerUserId = row.owner_user_id || '';
  const storageBackend = normalizeStorageBackend(row.storage_backend);
  return {
    id: row.id,
    name: row.name,
    mime: row.mime,
    size: Number(row.size),
    sha256: row.sha256,
    r2Key: row.r2_key,
    chunkCount: Number(row.chunk_count),
    visibility: row.visibility,
    createdAt: row.created_at,
    ownerUserId,
    ...(row.owner_username ? { ownerUsername: row.owner_username } : {}),
    ...(row.owner_display_name ? { ownerDisplayName: row.owner_display_name } : {}),
    storageBackend,
    ...(row.gdrive_file_id ? { gdriveFileId: row.gdrive_file_id } : {}),
    ...(row.gdrive_folder_id ? { gdriveFolderId: row.gdrive_folder_id } : {}),
    ...(row.active_share_count !== undefined && row.active_share_count !== null
      ? { activeShareCount: Number(row.active_share_count) }
      : {}),
  };
}

function mapVaultShareRow(row: VaultShareJoinedRow): VaultShareSummary {
  const ownerUserId = row.owner_user_id || row.file_owner_user_id || '';
  return {
    id: row.id,
    fileId: row.file_id,
    fileName: row.file_name ?? '已移入回收站文件',
    fileSize: Number(row.file_size ?? 0),
    fileMime: row.file_mime ?? 'application/octet-stream',
    note: row.note,
    maxDownloads: Number(row.max_downloads),
    downloads: Number(row.downloads),
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    revokedAt: row.revoked_at,
    ownerUserId,
    ...(row.owner_username ? { ownerUsername: row.owner_username } : {}),
    ...(row.owner_display_name ? { ownerDisplayName: row.owner_display_name } : {}),
    ...(row.file_storage_backend
      ? { storageBackend: normalizeStorageBackend(row.file_storage_backend) }
      : {}),
    notifyOnRedeem: Boolean(Number(row.notify_on_redeem ?? 0)),
  };
}

function resolveVaultR2PartKey(fileId: string, ownerUserId: string, idx: number): string {
  const safeFileId = id(fileId);
  if (!Number.isInteger(idx) || idx < 0 || idx > 4096) {
    throw new ApiError('分片索引无效', 400);
  }
  if (ownerUserId) {
    return assertMemberR2Prefix(
      ownerUserId,
      `users/${ownerUserId}/vault/${safeFileId}/part-${idx}`,
      'user_media',
    );
  }
  return `vault/${safeFileId}/part-${idx}`;
}

function resolveVaultFileR2Keys(
  fileRow: Pick<VaultFileRow, 'id' | 'r2_key' | 'chunk_count' | 'owner_user_id'>,
): string[] {
  const chunkCount = Math.max(1, Number(fileRow.chunk_count) || 1);
  if (chunkCount === 1) {
    return [fileRow.r2_key];
  }
  const basePrefix = fileRow.r2_key.endsWith('/part-0')
    ? fileRow.r2_key.slice(0, -'/part-0'.length)
    : fileRow.owner_user_id
      ? `users/${fileRow.owner_user_id}/vault/${fileRow.id}`
      : `vault/${fileRow.id}`;
  return Array.from({ length: chunkCount }, (_, i) => `${basePrefix}/part-${i}`);
}

function buildVaultContentDisposition(kind: 'inline' | 'attachment', rawName: string): string {
  const safeName = (rawName || 'download.bin').replace(/["\r\n]/g, '_');
  const dot = safeName.lastIndexOf('.');
  const ext =
    dot > 0 && dot < safeName.length - 1
      ? safeName
          .slice(dot)
          .replace(/[^A-Za-z0-9.]/g, '')
          .slice(0, 12)
      : '';
  const base = (dot > 0 ? safeName.slice(0, dot) : safeName)
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80);
  const asciiFallback = `${base || 'download'}${ext}`;
  const encodedUtf8 = encodeURIComponent(safeName).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${kind}; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`;
}

function resolveVaultResponseContentType(rawMime: string | undefined, allowInline: boolean): string {
  const baseMime = (rawMime || '').split(';')[0]!.trim().toLowerCase();
  if (!allowInline && (baseMime.startsWith('video/') || baseMime.startsWith('audio/'))) {
    // Force binary stream on media downloads so iOS Safari / WKWebView downloads the file
    // directly instead of hijacking into a spinning inline media player.
    return 'application/octet-stream';
  }
  return rawMime || 'application/octet-stream';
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

async function readBoundedBytes(request: Request, maxBytes: number): Promise<Uint8Array> {
  const contentLengthHeader = request.headers.get('content-length');
  const declared =
    contentLengthHeader !== null ? Number(contentLengthHeader) : Number.NaN;
  const maxDrainBytes = maxBytes + 8 * 1024 * 1024;
  let overLimit = Number.isFinite(declared) && declared > maxBytes;

  const reader = request.body?.getReader();
  if (!reader) {
    if (overLimit) {
      throw new ApiError('单个分片超过 16 MiB 上限', 413);
    }
    return new Uint8Array(0);
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        overLimit = true;
      }
      if (overLimit) {
        if (total > maxDrainBytes) {
          await reader.cancel();
          break;
        }
        continue;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  if (overLimit) {
    throw new ApiError('单个分片超过 16 MiB 上限', 413);
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

const SAFE_MIME_RE =
  /^[a-zA-Z0-9!#$&^_.+-]+\/[a-zA-Z0-9!#$&^_.+-]+(?:\s*;\s*[a-zA-Z0-9!#$&^_.+-]+=(?:[a-zA-Z0-9!#$&^_.+-]+|"[^"\r\n\\]*"))*$/;

function validateSafeMime(raw: unknown): string {
  if (raw === undefined || raw === null || raw === '') {
    return 'application/octet-stream';
  }
  const mimeStr = text(raw, '文件类型', 120, true);
  if (!/^[\x20-\x7e]+$/.test(mimeStr) || !SAFE_MIME_RE.test(mimeStr)) {
    throw new ApiError('文件 MIME 类型格式无效', 400);
  }
  return mimeStr;
}

function validateSafeRename(raw: unknown): string {
  const trimmed = text(raw, '文件名', 200, true);
  const cleaned = trimmed.replace(/[\u0000-\u001f\u007f/\\]+/g, '').trim();
  if (!cleaned || cleaned.length > 200 || cleaned === '.' || cleaned === '..') {
    throw new ApiError('文件名格式无效，不能包含斜杠或控制字符', 400);
  }
  return cleaned;
}

function isUniqueConstraintError(err: unknown): boolean {
  const msg = String(err ?? '').toLowerCase();
  return msg.includes('unique') || msg.includes('constraint failed');
}

function isBatchGuardConflict(err: unknown): boolean {
  return String(err ?? '').toLowerCase().includes('malformed json');
}

async function listReceivedChunkIndices(
  db: D1Database,
  uploadId: string,
  legacyReceivedJson?: string,
): Promise<number[]> {
  const rows = await db
    .prepare(
      'SELECT chunk_index FROM vault_upload_chunks WHERE upload_id=? AND byte_size>0 ORDER BY chunk_index ASC',
    )
    .bind(uploadId)
    .all<{ chunk_index: number }>();
  const set = new Set<number>(rows.results.map((r) => Number(r.chunk_index)));
  if (legacyReceivedJson) {
    try {
      const parsed = JSON.parse(legacyReceivedJson) as unknown;
      if (Array.isArray(parsed)) {
        for (const n of parsed) {
          if (typeof n === 'number' && Number.isInteger(n) && n >= 0) set.add(n);
        }
      }
    } catch {
      /* ignore */
    }
  }
  return [...set].sort((a, b) => a - b);
}

function assertGrantAllowsUploadSize(grant: VaultUploadGrantRow, size: number): void {
  const maxFileBytes = Number(grant.max_file_bytes) || 0;
  const maxTotalBytes = Number(grant.max_total_bytes) || 0;
  const maxFiles = Number(grant.max_files) || 0;
  const usedBytes = Number(grant.used_bytes) || 0;
  const usedFiles = Number(grant.used_files) || 0;

  if (size > maxFileBytes) {
    throw new ApiError('单文件超过放行上限', 413);
  }
  if (usedBytes + size > maxTotalBytes) {
    throw new ApiError('超出放行总容量上限', 413);
  }
  if (usedFiles + 1 > maxFiles) {
    throw new ApiError('超出放行文件数量上限', 403);
  }
}

async function resolveVaultUploadActor(
  ctx: CloudContext,
  db: D1Database,
): Promise<{
  isAdmin: boolean;
  ownerUserId: string;
  actorUserId: string;
  username: string;
  grant: VaultUploadGrantRow | null;
}> {
  if (isSiteAdmin(ctx)) {
    return {
      isAdmin: true,
      ownerUserId: '',
      actorUserId: ctx.user?.id ?? '',
      username: ctx.user?.username ?? '',
      grant: null,
    };
  }
  const user = requireCloudUser(ctx);
  const grant = await getActiveUserGrant(db, user.id);
  if (!grant) {
    throw new ApiError('您尚未获得密匣上传放行权限，请先提交申请等待管理员审批', 403);
  }
  return {
    isAdmin: false,
    ownerUserId: user.id,
    actorUserId: user.id,
    username: user.username,
    grant,
  };
}

const MAX_LEGACY_HEAD_CHUNKS = 40;
const R2_DELETE_BATCH_SIZE = 500;

async function abortAndCleanupUploadSession(
  costEnv: AppBindings,
  upload: VaultUploadRow,
  ctx: CloudContext,
  path: string,
  method: string,
): Promise<boolean> {
  // R01: Atomically claim abort ONLY while state='uploading' so abort NEVER deletes parts of a completed file
  const abortRes = await costEnv.DB.prepare(
    "UPDATE vault_uploads SET state='aborted', updated_at=? WHERE id=? AND state='uploading'",
  )
    .bind(new Date().toISOString(), upload.id)
    .run();

  if ((abortRes.meta.changes ?? 0) === 0) {
    return false;
  }

  const storageBackend = normalizeStorageBackend(upload.storage_backend);
  if (storageBackend === 'gdrive') {
    if (upload.gdrive_session_url) {
      try {
        const [storageConfig, gdriveEnv] = await Promise.all([
          readVaultStorageConfig(costEnv.DB),
          resolveVaultGDriveEnv(costEnv),
        ]);
        const creds = resolveGDriveWriteCredentials(gdriveEnv, storageConfig);
        if (creds) {
          await abortGDriveResumableUpload(creds, upload.gdrive_session_url).catch(() => {});
        }
      } catch {
        /* Best-effort GDrive session cleanup */
      }
    }
    await costEnv.DB.prepare('DELETE FROM vault_upload_chunks WHERE upload_id=?')
      .bind(upload.id)
      .run()
      .catch(() => {});
    return true;
  }

  const chunkRows = await costEnv.DB.prepare(
    'SELECT chunk_index, byte_size FROM vault_upload_chunks WHERE upload_id=? AND byte_size>0',
  )
    .bind(upload.id)
    .all<{ chunk_index: number; byte_size: number }>();

  const releasedBytes = chunkRows.results.reduce(
    (sum, r) => sum + Math.max(0, Number(r.byte_size) || 0),
    0,
  );
  const indexSet = new Set<number>(chunkRows.results.map((r) => Number(r.chunk_index)));
  if (upload.received_chunks) {
    try {
      const parsed = JSON.parse(upload.received_chunks) as unknown;
      if (Array.isArray(parsed)) {
        for (const n of parsed) {
          if (typeof n === 'number' && Number.isInteger(n) && n >= 0) indexSet.add(n);
        }
      }
    } catch {
      /* ignore */
    }
  }

  const ownerUserId = upload.owner_user_id || '';
  const received = [...indexSet].sort((a, b) => a - b);
  if (received.length > 0) {
    const keys = received.map((idx) => resolveVaultR2PartKey(upload.file_id, ownerUserId, idx));
    for (let i = 0; i < keys.length; i += R2_DELETE_BATCH_SIZE) {
      const batch = keys.slice(i, i + R2_DELETE_BATCH_SIZE);
      try {
        await costEnv.MEDIA.delete(batch);
      } catch (err) {
        await writeAppLog(costEnv, {
          level: 'warn',
          source: 'server',
          category: 'vault',
          message: `中止密匣上传时清理 R2 分片失败（批次 ${Math.floor(i / R2_DELETE_BATCH_SIZE) + 1}）`,
          path,
          method,
          status: 200,
          address: ctx.address,
          visitorId: ctx.visitorId,
          meta: {
            uploadId: upload.id,
            fileId: upload.file_id,
            batchSize: batch.length,
            error: err instanceof Error ? err.message : String(err),
          },
        });
      }
    }
  }

  if (ownerUserId && releasedBytes > 0) {
    await releaseMemberNetStorage(costEnv, ownerUserId, releasedBytes).catch(() => {});
  }

  await costEnv.DB.prepare('DELETE FROM vault_upload_chunks WHERE upload_id=?')
    .bind(upload.id)
    .run()
    .catch(() => {});
  return true;
}

// ── User Self-Service & Personal Vault Endpoints ──────────────────────────────

vaultRoutes.get('/my/status', async (c) => {
  const ctx = c.get('cloudCtx');
  const costEnv = c.get('costEnv');
  const isAdmin = isSiteAdmin(ctx);
  const user = isAdmin ? ctx.user : requireCloudUser(ctx);

  const [storageConfig, gdriveEnv] = await Promise.all([
    readVaultStorageConfig(costEnv.DB),
    resolveVaultGDriveEnv(costEnv),
  ]);
  const capability = resolveGDriveWriteCapability(gdriveEnv, storageConfig);
  const storageSummary: VaultUserUploadStatusResponse['storage'] = {
    gdriveReady: capability.gdriveReady,
    gdriveAuthMode: capability.gdriveAuthMode,
    effectiveDefaultBackend: capability.effectiveDefaultBackend,
    r2Ready: capability.r2Ready,
  };

  if (isAdmin) {
    const payload: VaultUserUploadStatusResponse = {
      authenticated: true,
      isAdmin: true,
      canUpload: true,
      canRequest: false,
      allowUserRequests: storageConfig.allowUserRequests,
      grant: null,
      latestRequest: null,
      effectiveBackend: capability.effectiveDefaultBackend,
      effectiveLimits: null,
      storage: storageSummary,
    };
    return c.json(payload);
  }

  const nowMs = Date.now();
  const [grantRow, latestRequestRow] = await Promise.all([
    getUserGrantRow(costEnv.DB, user!.id),
    costEnv.DB.prepare(
      `SELECT r.*, u.username AS username, u.display_name AS display_name, u.avatar_preset AS avatar_preset
       FROM vault_upload_requests r
       LEFT JOIN users u ON u.id = r.user_id
       WHERE r.user_id = ?
       ORDER BY r.created_at DESC, r.rowid DESC
       LIMIT 1`,
    )
      .bind(user!.id)
      .first<VaultUploadRequestRow>(),
  ]);

  const grantRecord = grantRow ? mapVaultUploadGrantRow(grantRow, nowMs) : null;
  const activeGrant =
    grantRow && grantRow.status === 'active' && !isGrantExpired(grantRow, nowMs) ? grantRow : null;
  const latestRequest = latestRequestRow ? mapVaultUploadRequestRow(latestRequestRow) : null;

  let effectiveBackend: VaultStorageBackend = capability.effectiveDefaultBackend;
  let backendAvailable = true;
  if (activeGrant) {
    try {
      effectiveBackend = resolveEffectiveUploadBackend(
        normalizeBackendPreferenceFromDb(activeGrant.storage_backend),
        storageConfig,
        gdriveEnv,
      );
    } catch {
      effectiveBackend = activeGrant.storage_backend === 'gdrive' ? 'gdrive' : 'r2';
      backendAvailable = false;
    }
  }

  const payload: VaultUserUploadStatusResponse = {
    authenticated: true,
    isAdmin: false,
    canUpload: Boolean(activeGrant) && backendAvailable,
    canRequest:
      !activeGrant && storageConfig.allowUserRequests && latestRequest?.status !== 'pending',
    allowUserRequests: storageConfig.allowUserRequests,
    grant: grantRecord,
    latestRequest,
    effectiveBackend,
    effectiveLimits: activeGrant
      ? {
          maxFileBytes: Math.max(0, Number(activeGrant.max_file_bytes) || 0),
          maxTotalBytes: Math.max(0, Number(activeGrant.max_total_bytes) || 0),
          maxFiles: Math.max(0, Number(activeGrant.max_files) || 0),
          usedBytes: Math.max(0, Number(activeGrant.used_bytes) || 0),
          usedFiles: Math.max(0, Number(activeGrant.used_files) || 0),
          remainingBytes: Math.max(
            0,
            (Number(activeGrant.max_total_bytes) || 0) - (Number(activeGrant.used_bytes) || 0),
          ),
          remainingFiles: Math.max(
            0,
            (Number(activeGrant.max_files) || 0) - (Number(activeGrant.used_files) || 0),
          ),
          expiresAt: activeGrant.expires_at ?? null,
        }
      : null,
    storage: storageSummary,
  };

  return c.json(payload);
});

vaultRoutes.post('/my/request', async (c) => {
  const ctx = c.get('cloudCtx');
  const costEnv = c.get('costEnv');
  const user = requireCloudUser(ctx);

  if (isSiteAdmin(ctx)) {
    throw new ApiError('管理员账号已拥有完整的密匣上传权限，无需提交申请', 409);
  }

  const storageConfig = await readVaultStorageConfig(costEnv.DB);
  if (!storageConfig.allowUserRequests) {
    throw new ApiError('站点当前已暂停受理新的密匣上传申请', 403);
  }

  const activeGrant = await getActiveUserGrant(costEnv.DB, user.id);
  if (activeGrant) {
    throw new ApiError('你已拥有有效的密匣上传权限', 409);
  }

  const existingPending = await costEnv.DB.prepare(
    "SELECT id FROM vault_upload_requests WHERE user_id = ? AND status = 'pending' LIMIT 1",
  )
    .bind(user.id)
    .first<{ id: string }>();
  if (existingPending) {
    throw new ApiError('你已有待审核的上传申请，请耐心等待或撤回后重新提交', 409);
  }

  const userLimited = await countRateLimit(costEnv, `vault:req:user:${user.id}`, 3600_000, 3);
  if (userLimited) {
    throw new ApiError('提交申请过于频繁，请 1 小时后再试', 429);
  }
  if (!ctx.isSharedMirrorEgress) {
    const ipLimited = await countRateLimit(costEnv, `vault:req:ip:${ctx.address}`, 3600_000, 10);
    if (ipLimited) {
      throw new ApiError('当前网络提交申请过于频繁，请 1 小时后再试', 429);
    }
  }

  const body = object(await readBoundedJson(c.req.raw, 8192));
  const reason = text(body.reason, '申请理由', 300, true);
  if (reason.length < 2) {
    throw new ApiError('申请理由至少需要 2 个字', 400);
  }

  let desiredBytes = 0;
  if (body.desiredBytes !== undefined && body.desiredBytes !== null) {
    if (
      typeof body.desiredBytes !== 'number' ||
      !Number.isSafeInteger(body.desiredBytes) ||
      body.desiredBytes < 0 ||
      body.desiredBytes > MAX_DESIRED_REQUEST_BYTES
    ) {
      throw new ApiError('期望容量格式无效', 400);
    }
    desiredBytes = body.desiredBytes;
  }

  let desiredDays = 30;
  if (body.desiredDays !== undefined && body.desiredDays !== null) {
    if (
      typeof body.desiredDays !== 'number' ||
      !Number.isInteger(body.desiredDays) ||
      body.desiredDays < 0 ||
      body.desiredDays > 3650
    ) {
      throw new ApiError('期望有效天数需为 0～3650 的整数', 400);
    }
    desiredDays = body.desiredDays;
  }

  const preferredBackend = parseBackendPreferenceInput(body.preferredBackend, 'auto');

  const requestId = `vur_${randomHex(12)}`;
  const nowIso = new Date().toISOString();

  await costEnv.DB.prepare(
    `INSERT INTO vault_upload_requests
       (id, user_id, reason, desired_bytes, desired_days, preferred_backend, status, admin_note, reviewed_by, reviewed_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'pending', '', '', NULL, ?, ?)`,
  )
    .bind(
      requestId,
      user.id,
      reason,
      desiredBytes,
      desiredDays,
      preferredBackend,
      nowIso,
      nowIso,
    )
    .run();

  const requestRecord: VaultUploadRequestRecord = {
    id: requestId,
    userId: user.id,
    username: user.username,
    displayName: user.displayName,
    avatarPreset: user.avatarPreset,
    reason,
    desiredBytes,
    desiredDays,
    preferredBackend,
    status: 'pending',
    adminNote: '',
    reviewedBy: '',
    reviewedAt: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  await writeAppLog(costEnv, {
    level: 'info',
    source: 'server',
    category: 'vault',
    message: `用户 @${user.username} 提交了密匣上传权限申请`,
    path: '/api/vault/my/request',
    method: 'POST',
    status: 201,
    address: ctx.address,
    visitorId: ctx.visitorId,
    meta: {
      requestId,
      userId: user.id,
      username: user.username,
      desiredBytes,
      desiredDays,
      preferredBackend,
    },
  });

  return c.json({ request: requestRecord }, 201);
});

vaultRoutes.delete('/my/request', async (c) => {
  const ctx = c.get('cloudCtx');
  const costEnv = c.get('costEnv');
  const user = requireCloudUser(ctx);

  const pending = await costEnv.DB.prepare(
    `SELECT id FROM vault_upload_requests
     WHERE user_id = ? AND status = 'pending'
     ORDER BY created_at DESC, rowid DESC
     LIMIT 1`,
  )
    .bind(user.id)
    .first<{ id: string }>();

  if (!pending) {
    throw new ApiError('当前没有可撤回的待审核申请', 404);
  }

  const nowIso = new Date().toISOString();
  await costEnv.DB.prepare(
    `UPDATE vault_upload_requests
     SET status = 'cancelled', updated_at = ?
     WHERE user_id = ? AND status = 'pending'`,
  )
    .bind(nowIso, user.id)
    .run();

  await writeAppLog(costEnv, {
    level: 'info',
    source: 'server',
    category: 'vault',
    message: `用户 @${user.username} 撤回了密匣上传权限申请`,
    path: '/api/vault/my/request',
    method: 'DELETE',
    status: 200,
    address: ctx.address,
    visitorId: ctx.visitorId,
    meta: { cancelledId: pending.id, userId: user.id },
  });

  return c.json({ ok: true, cancelledId: pending.id });
});

vaultRoutes.get('/my/files', async (c) => {
  const ctx = c.get('cloudCtx');
  const db = c.get('costEnv').DB;
  const isAdmin = isSiteAdmin(ctx);
  const user = isAdmin ? ctx.user : requireCloudUser(ctx);
  const nowIso = new Date().toISOString();

  if (!isAdmin) {
    const ownerId = user!.id;
    const [fileRows, shareRows] = await Promise.all([
      db
        .prepare(
          `SELECT f.*,
                  u.username AS owner_username,
                  u.display_name AS owner_display_name,
                  (
                    SELECT COUNT(*)
                    FROM vault_shares s
                    WHERE s.file_id = f.id
                      AND s.revoked_at IS NULL
                      AND s.expires_at > ?
                      AND s.downloads < s.max_downloads
                  ) AS active_share_count
           FROM vault_files f
           LEFT JOIN users u ON u.id = f.owner_user_id
           WHERE f.owner_user_id = ?
           ORDER BY f.created_at DESC, f.rowid DESC`,
        )
        .bind(nowIso, ownerId)
        .all<VaultFileRow>(),
      db
        .prepare(
          `SELECT s.*,
                  f.name AS file_name,
                  f.size AS file_size,
                  f.mime AS file_mime,
                  f.storage_backend AS file_storage_backend,
                  f.owner_user_id AS file_owner_user_id,
                  u.username AS owner_username,
                  u.display_name AS owner_display_name
           FROM vault_shares s
           INNER JOIN vault_files f ON f.id = s.file_id
           LEFT JOIN users u ON u.id = COALESCE(NULLIF(s.owner_user_id, ''), f.owner_user_id)
           WHERE f.owner_user_id = ?
           ORDER BY s.rowid DESC`,
        )
        .bind(ownerId)
        .all<VaultShareJoinedRow>(),
    ]);

    return c.json({
      files: fileRows.results.map(mapVaultFileRow),
      shares: shareRows.results.map(mapVaultShareRow),
    });
  }

  const adminUserId = user?.id ?? '';
  const [fileRows, shareRows] = await Promise.all([
    db
      .prepare(
        `SELECT f.*,
                u.username AS owner_username,
                u.display_name AS owner_display_name,
                (
                  SELECT COUNT(*)
                  FROM vault_shares s
                  WHERE s.file_id = f.id
                    AND s.revoked_at IS NULL
                    AND s.expires_at > ?
                    AND s.downloads < s.max_downloads
                ) AS active_share_count
         FROM vault_files f
         LEFT JOIN users u ON u.id = f.owner_user_id
         WHERE f.owner_user_id = '' OR f.owner_user_id = ?
         ORDER BY f.created_at DESC, f.rowid DESC`,
      )
      .bind(nowIso, adminUserId)
      .all<VaultFileRow>(),
    db
      .prepare(
        `SELECT s.*,
                f.name AS file_name,
                f.size AS file_size,
                f.mime AS file_mime,
                f.storage_backend AS file_storage_backend,
                f.owner_user_id AS file_owner_user_id,
                u.username AS owner_username,
                u.display_name AS owner_display_name
         FROM vault_shares s
         INNER JOIN vault_files f ON f.id = s.file_id
         LEFT JOIN users u ON u.id = COALESCE(NULLIF(s.owner_user_id, ''), f.owner_user_id)
         WHERE f.owner_user_id = '' OR f.owner_user_id = ?
         ORDER BY s.rowid DESC`,
      )
      .bind(adminUserId)
      .all<VaultShareJoinedRow>(),
  ]);

  return c.json({
    files: fileRows.results.map(mapVaultFileRow),
    shares: shareRows.results.map(mapVaultShareRow),
  });
});

// ── Public Redeem & Unified Download Streaming ────────────────────────────────

const VAULT_REDEEM_WINDOW_MS = 15 * 60_000;
const VAULT_REDEEM_VISITOR_FAIL_LIMIT = 10;
const VAULT_REDEEM_IP_FAIL_LIMIT = 12;

async function isVaultRedeemBlocked(
  db: D1Database,
  visitorId: string,
  address: string,
): Promise<boolean> {
  const cutoffMs = Date.now() - VAULT_REDEEM_WINDOW_MS;
  const [vRes, iRes] = await db.batch([
    db
      .prepare('SELECT start, count FROM security_limits WHERE key=?')
      .bind(`vault:redeem:visitor:${visitorId}`),
    db
      .prepare('SELECT start, count FROM security_limits WHERE key=?')
      .bind(`vault:redeem:ip:${address}`),
  ]);
  const vRow = (vRes?.results?.[0] as { start: number; count: number } | undefined) ?? null;
  const iRow = (iRes?.results?.[0] as { start: number; count: number } | undefined) ?? null;
  const vCount = vRow && Number(vRow.start) > cutoffMs ? Number(vRow.count) : 0;
  const iCount = iRow && Number(iRow.start) > cutoffMs ? Number(iRow.count) : 0;
  return vCount >= VAULT_REDEEM_VISITOR_FAIL_LIMIT || iCount >= VAULT_REDEEM_IP_FAIL_LIMIT;
}

async function recordVaultRedeemFailure(
  env: Pick<AppBindings, 'DB'>,
  visitorId: string,
  address: string,
): Promise<boolean> {
  const exceeded = await Promise.all([
    countRateLimit(
      env,
      `vault:redeem:visitor:${visitorId}`,
      VAULT_REDEEM_WINDOW_MS,
      VAULT_REDEEM_VISITOR_FAIL_LIMIT,
    ),
    countRateLimit(
      env,
      `vault:redeem:ip:${address}`,
      VAULT_REDEEM_WINDOW_MS,
      VAULT_REDEEM_IP_FAIL_LIMIT,
    ),
  ]);
  return exceeded.some(Boolean);
}

vaultRoutes.post('/redeem', async (c) => {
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

  const body = object(await readBoundedJson(c.req.raw, 8192));

  // S07: Block if prior failed attempts already reached the window cap (never wiped by valid redeems)
  if (await isVaultRedeemBlocked(costEnv.DB, ctx.visitorId, ctx.address)) {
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

  const lookup = await hmacHex(costEnv.SESSION_SECRET, `vault-code:${normalized}`);
  const candidates = await costEnv.DB.prepare(
    'SELECT * FROM vault_shares WHERE passcode_lookup=? ORDER BY rowid DESC',
  )
    .bind(lookup)
    .all<VaultShareRow>();

  let matchedShare: VaultShareRow | null = null;
  for (const row of candidates.results) {
    const computed = await derivePasscodeDigest(normalized, row.passcode_salt, costEnv.SESSION_SECRET);
    if (await timingSafeEqualText(computed, row.passcode_hash)) {
      matchedShare = row;
      break;
    }
  }

  if (!matchedShare) {
    const blocked = await recordVaultRedeemFailure(costEnv, ctx.visitorId, ctx.address);
    if (blocked) {
      throw new ApiError('提取尝试过于频繁，请稍后再试', 429);
    }
    return c.json({ error: '提取口令无效或分享已失效' }, 401);
  }

  if (matchedShare.revoked_at !== null) {
    return c.json({ error: '该分享已被撤销', code: 'share_revoked' }, 403);
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  if (Date.parse(matchedShare.expires_at) <= nowMs) {
    return c.json({ error: '该分享已过期', code: 'share_expired' }, 410);
  }

  const fileRow = await costEnv.DB.prepare('SELECT * FROM vault_files WHERE id=?')
    .bind(matchedShare.file_id)
    .first<VaultFileRow>();
  if (!fileRow) {
    return c.json({ error: '分享关联的文件已不存在', code: 'share_revoked' }, 404);
  }

  const origin = new URL(c.req.url).origin;

  const buildRedeemPayload = (
    ticketId: string,
    ticketExpiresAt: string,
    remainingDownloads: number,
  ) => ({
    ticketId,
    downloadUrl: `/api/vault/download/${ticketId}`,
    fileName: fileRow.name,
    fileSize: Number(fileRow.size),
    size: Number(fileRow.size),
    fileMime: fileRow.mime,
    mime: fileRow.mime,
    note: matchedShare.note,
    remainingDownloads,
    expiresAt: ticketExpiresAt,
    ticketExpiresAt,
    shareExpiresAt: matchedShare.expires_at,
    shareUrl: `${origin}/vault`,
  });

  const ticketId = requestId
    ? (
        await hmacHex(
          costEnv.SESSION_SECRET,
          `vault-ticket:${matchedShare.id}:${ctx.visitorId}:${requestId}`,
        )
      ).slice(0, 32)
    : `vt_${randomHex(16)}`;

  const tryReturnExistingValidTicket = async (): Promise<Response | null> => {
    if (!requestId) return null;
    const [existingTicket, latestShare] = await Promise.all([
      costEnv.DB.prepare('SELECT * FROM vault_tickets WHERE id=? AND share_id=?')
        .bind(ticketId, matchedShare.id)
        .first<VaultTicketRow>(),
      costEnv.DB.prepare('SELECT downloads, max_downloads FROM vault_shares WHERE id=?')
        .bind(matchedShare.id)
        .first<{ downloads: number; max_downloads: number }>(),
    ]);
    if (
      existingTicket &&
      Date.parse(existingTicket.expires_at) > Date.now() &&
      (!existingTicket.visitor_id || existingTicket.visitor_id === ctx.visitorId)
    ) {
      const downloads = Number(latestShare?.downloads ?? matchedShare.downloads);
      const maxDownloads = Number(latestShare?.max_downloads ?? matchedShare.max_downloads);
      const remainingDownloads = Math.max(0, maxDownloads - downloads);
      return c.json(buildRedeemPayload(existingTicket.id, existingTicket.expires_at, remainingDownloads));
    }
    return null;
  };

  const fastExisting = await tryReturnExistingValidTicket();
  if (fastExisting) return fastExisting;

  const ticketExpiresMs = Math.min(
    Date.parse(matchedShare.expires_at),
    nowMs + 24 * 3600_000,
  );
  const ticketExpiresAt = new Date(ticketExpiresMs).toISOString();

  // B02 + S07: Atomically insert ticket + decrement share quota in ONE DB.batch transaction.
  let updated: { downloads: number; max_downloads: number } | undefined;
  try {
    const batchResults = await costEnv.DB.batch([
      costEnv.DB.prepare('DELETE FROM vault_tickets WHERE id=? AND expires_at<=?').bind(
        ticketId,
        nowIso,
      ),
      costEnv.DB.prepare(
        `INSERT INTO vault_tickets (id, share_id, file_id, expires_at, visitor_id)
         SELECT ?, ?, ?, ?, ?
         WHERE EXISTS (
           SELECT 1 FROM vault_shares
           WHERE id=? AND revoked_at IS NULL AND expires_at>? AND downloads<max_downloads
         )`,
      ).bind(
        ticketId,
        matchedShare.id,
        fileRow.id,
        ticketExpiresAt,
        ctx.visitorId,
        matchedShare.id,
        nowIso,
      ),
      costEnv.DB.prepare(
        `UPDATE vault_shares
         SET downloads = downloads + 1
         WHERE id = ?
           AND revoked_at IS NULL
           AND expires_at > ?
           AND downloads < max_downloads
           AND EXISTS (SELECT 1 FROM vault_tickets WHERE id=? AND share_id=? AND expires_at=?)
         RETURNING downloads, max_downloads`,
      ).bind(matchedShare.id, nowIso, ticketId, matchedShare.id, ticketExpiresAt),
    ]);
    updated = batchResults[2]?.results?.[0] as
      | { downloads: number; max_downloads: number }
      | undefined;
  } catch (err) {
    if (requestId && isUniqueConstraintError(err)) {
      const concurrentExisting = await tryReturnExistingValidTicket();
      if (concurrentExisting) return concurrentExisting;
    }
    throw err;
  }

  if (!updated) {
    // Handle concurrent requestId race on the very last available download quota
    const concurrentExisting = await tryReturnExistingValidTicket();
    if (concurrentExisting) return concurrentExisting;
    return c.json({ error: '提取次数已用尽或分享已过期', code: 'ticket_exhausted' }, 403);
  }

  const remainingDownloads = Math.max(
    0,
    Number(updated.max_downloads) - Number(updated.downloads),
  );

  // Redeem receipt notification (only on genuinely new ticket issuance, never on replay)
  if (Number(matchedShare.notify_on_redeem ?? 0) === 1) {
    const notifyUserId = matchedShare.owner_user_id || fileRow.owner_user_id || '';
    if (notifyUserId) {
      try {
        await emitUserNotification(costEnv.DB, {
          userId: notifyUserId,
          kind: 'vault_share_redeemed',
          dedupeKey: `vault-redeem:${ticketId}`,
          actorUserId: ctx.user?.id ?? '',
          actorName: ctx.user?.displayName || ctx.user?.username || '访客',
          targetKind: 'vault_file',
          targetId: fileRow.id,
          title: `密匣文件被提取：${fileRow.name}`,
          body: `剩余可提取 ${remainingDownloads} 次`,
        });
      } catch {
        /* Never fail redeem on notification error */
      }
    }
  }

  return c.json(buildRedeemPayload(ticketId, ticketExpiresAt, remainingDownloads));
});

function wrapStreamWithExtraGDriveEgressMetering(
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

async function streamVaultFileResponse(
  c: {
    req: {
      method: string;
      query: (k: string) => string | undefined;
      header: (k: string) => string | undefined;
    };
    json: (data: unknown, status?: number) => Response;
    executionCtx?: { waitUntil?: (promise: Promise<unknown>) => void };
  },
  costEnv: AppBindings,
  fileRow: Pick<
    VaultFileRow,
    | 'id'
    | 'name'
    | 'mime'
    | 'size'
    | 'r2_key'
    | 'chunk_count'
    | 'part_sizes_json'
    | 'owner_user_id'
    | 'storage_backend'
    | 'gdrive_file_id'
  >,
  cacheControl: string,
): Promise<Response> {
  const totalSize = Math.max(0, Number(fileRow.size) || 0);
  const chunkCount = Math.max(1, Number(fileRow.chunk_count) || 1);
  const inlineRequested = c.req.query('inline') === '1';
  const baseMime = (fileRow.mime || '').split(';')[0]!.trim().toLowerCase();
  const allowInline = inlineRequested && SAFE_INLINE_MIMES.has(baseMime);

  const headers = new Headers({
    'Content-Type': resolveVaultResponseContentType(fileRow.mime, allowInline),
    'Content-Disposition': buildVaultContentDisposition(
      allowInline ? 'inline' : 'attachment',
      fileRow.name,
    ),
    'Accept-Ranges': 'bytes',
    'Cache-Control': cacheControl,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': allowInline
      ? "sandbox; default-src 'none'"
      : "sandbox allow-downloads; default-src 'none'",
  });

  const rawRangeHeader = c.req.header('range');
  const parsedRange = parseSingleByteRange(rawRangeHeader, totalSize);
  if (parsedRange === 'invalid') {
    headers.set('Content-Range', `bytes */${totalSize}`);
    return new Response(null, { status: 416, headers });
  }

  // Google Drive backend streaming bridge
  if (normalizeStorageBackend(fileRow.storage_backend) === 'gdrive' && fileRow.gdrive_file_id) {
    const isHead = c.req.method === 'HEAD';
    const estimatedBytes = isHead
      ? 0
      : parsedRange !== 'none'
        ? parsedRange.end - parsedRange.start + 1
        : totalSize;

    await enforceGdriveDailyLimit(costEnv, estimatedBytes);
    const [storageConfig, gdriveEnv] = await Promise.all([
      readVaultStorageConfig(costEnv.DB),
      resolveVaultGDriveEnv(costEnv),
    ]);
    const upstream = await openGDriveVaultDownloadStream(
      gdriveEnv,
      storageConfig,
      fileRow.gdrive_file_id,
      rawRangeHeader,
      {
        method: isHead ? 'HEAD' : 'GET',
        fallbackMime: fileRow.mime,
        fallbackSize: totalSize,
      },
    );

    headers.set(
      'Content-Type',
      resolveVaultResponseContentType(fileRow.mime || upstream.contentType, allowInline),
    );
    if (upstream.contentLength !== null) {
      headers.set('Content-Length', upstream.contentLength);
    }
    if (upstream.contentRange !== null) {
      headers.set('Content-Range', upstream.contentRange);
    }
    if (isHead) {
      return new Response(null, { status: upstream.status, headers });
    }

    let scheduleBg: ((p: Promise<unknown>) => void) | undefined;
    try {
      const execCtx = c.executionCtx;
      const waitUntilFn = execCtx?.waitUntil;
      if (execCtx && typeof waitUntilFn === 'function') {
        scheduleBg = (p) => waitUntilFn.call(execCtx, p);
      }
    } catch {
      /* executionCtx unavailable in some test harnesses */
    }

    const meteredBody = wrapStreamWithExtraGDriveEgressMetering(
      upstream.body,
      costEnv,
      estimatedBytes,
      scheduleBg,
    );
    return new Response(meteredBody, { status: upstream.status, headers });
  }

  if (c.req.method === 'HEAD') {
    if (parsedRange === 'none') {
      headers.set('Content-Length', String(totalSize));
      return new Response(null, { status: 200, headers });
    }
    const len = parsedRange.end - parsedRange.start + 1;
    headers.set('Content-Length', String(len));
    headers.set('Content-Range', `bytes ${parsedRange.start}-${parsedRange.end}/${totalSize}`);
    return new Response(null, { status: 206, headers });
  }

  if (chunkCount === 1) {
    if (parsedRange !== 'none') {
      const len = parsedRange.end - parsedRange.start + 1;
      const obj = await costEnv.MEDIA.get(fileRow.r2_key, {
        range: { offset: parsedRange.start, length: len },
      });
      if (!obj) return c.json({ error: '文件存储内容缺失' }, 404);
      headers.set('Content-Length', String(len));
      headers.set('Content-Range', `bytes ${parsedRange.start}-${parsedRange.end}/${totalSize}`);
      return new Response(obj.body, { status: 206, headers });
    }

    const obj = await costEnv.MEDIA.get(fileRow.r2_key);
    if (!obj) return c.json({ error: '文件存储内容缺失' }, 404);
    headers.set('Content-Length', String(obj.size));
    return new Response(obj.body, { status: 200, headers });
  }

  // Multi-chunk streaming assembly across legacy vault/{id}/part-* and user users/{uid}/vault/{id}/part-*
  const partKeys = resolveVaultFileR2Keys(fileRow);
  let partSizes: number[] | null = null;
  if (fileRow.part_sizes_json) {
    try {
      const parsed = JSON.parse(fileRow.part_sizes_json) as unknown;
      if (
        Array.isArray(parsed) &&
        parsed.length === chunkCount &&
        parsed.every((n) => typeof n === 'number' && Number.isInteger(n) && n > 0) &&
        parsed.reduce((sum, n) => sum + n, 0) === totalSize
      ) {
        partSizes = parsed;
      }
    } catch {
      partSizes = null;
    }
  }

  // For full downloads without part_sizes_json (or huge legacy >40-chunk files), stream sequentially
  // without issuing N upfront MEDIA.head() calls (avoids subrequest limit exhaustion).
  const canResolveRangeOnLegacy = partSizes !== null || chunkCount <= MAX_LEGACY_HEAD_CHUNKS;
  const effectiveRange = parsedRange !== 'none' && canResolveRangeOnLegacy ? parsedRange : 'none';

  if (effectiveRange === 'none' && !partSizes) {
    let idx = 0;
    let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          while (true) {
            if (activeReader) {
              const { done, value } = await activeReader.read();
              if (!done && value) {
                controller.enqueue(value);
                return;
              }
              activeReader.releaseLock();
              activeReader = null;
            }
            if (idx >= partKeys.length) {
              controller.close();
              return;
            }
            const obj = await costEnv.MEDIA.get(partKeys[idx++]!);
            if (!obj) {
              throw new Error(`Missing vault part ${partKeys[idx - 1]}`);
            }
            activeReader = obj.body.getReader();
          }
        } catch (err) {
          controller.error(err);
        }
      },
      async cancel() {
        if (activeReader) {
          await activeReader.cancel().catch(() => {});
          activeReader = null;
        }
      },
    });
    headers.set('Content-Length', String(totalSize));
    return new Response(stream, { status: 200, headers });
  }

  if (!partSizes) {
    const partHeads = await Promise.all(partKeys.map((key) => costEnv.MEDIA.head(key)));
    for (let i = 0; i < partHeads.length; i += 1) {
      if (!partHeads[i]) {
        return c.json({ error: `文件分片缺失 (${i})` }, 404);
      }
    }
    partSizes = partHeads.map((h) => h!.size);
  }

  const reqStart = effectiveRange === 'none' ? 0 : effectiveRange.start;
  const reqEnd = effectiveRange === 'none' ? totalSize - 1 : effectiveRange.end;
  const responseLength = reqEnd - reqStart + 1;

  const slices: Array<{ key: string; offset: number; length: number }> = [];
  let cursor = 0;
  for (let i = 0; i < partKeys.length; i += 1) {
    const partSize = partSizes[i]!;
    const partStart = cursor;
    const partEnd = cursor + partSize - 1;
    cursor += partSize;
    if (partEnd < reqStart || partStart > reqEnd) continue;
    const sliceStart = Math.max(partStart, reqStart) - partStart;
    const sliceEnd = Math.min(partEnd, reqEnd) - partStart;
    slices.push({
      key: partKeys[i]!,
      offset: sliceStart,
      length: sliceEnd - sliceStart + 1,
    });
  }

  let sliceIdx = 0;
  let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        while (true) {
          if (activeReader) {
            const { done, value } = await activeReader.read();
            if (!done && value) {
              controller.enqueue(value);
              return;
            }
            activeReader.releaseLock();
            activeReader = null;
          }
          if (sliceIdx >= slices.length) {
            controller.close();
            return;
          }
          const slice = slices[sliceIdx++]!;
          const obj = await costEnv.MEDIA.get(slice.key, {
            range: { offset: slice.offset, length: slice.length },
          });
          if (!obj) {
            throw new Error(`Missing vault part ${slice.key}`);
          }
          activeReader = obj.body.getReader();
        }
      } catch (err) {
        controller.error(err);
      }
    },
    async cancel() {
      if (activeReader) {
        await activeReader.cancel().catch(() => {});
        activeReader = null;
      }
    },
  });

  headers.set('Content-Length', String(responseLength));
  if (effectiveRange !== 'none') {
    headers.set('Content-Range', `bytes ${reqStart}-${reqEnd}/${totalSize}`);
    return new Response(stream, { status: 206, headers });
  }
  return new Response(stream, { status: 200, headers });
}

vaultRoutes.on(['GET', 'HEAD'], '/download/:ticketId', async (c) => {
  const ticketId = id(c.req.param('ticketId'));
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');

  const visitorLimited = await countRateLimit(
    costEnv,
    `vault:dl:v:${ctx.visitorId}`,
    60_000,
    80,
  );
  if (visitorLimited) {
    throw new ApiError('下载请求过于频繁，请稍后再试', 429);
  }
  if (!ctx.isSharedMirrorEgress) {
    const ipLimited = await countRateLimit(costEnv, `vault:dl:ip:${ctx.address}`, 60_000, 120);
    if (ipLimited) {
      throw new ApiError('下载请求过于频繁，请稍后再试', 429);
    }
  }

  const ticket = await costEnv.DB.prepare('SELECT * FROM vault_tickets WHERE id=?')
    .bind(ticketId)
    .first<VaultTicketRow>();
  if (!ticket) {
    return c.json({ error: '提取票据无效或不存在' }, 404);
  }

  const share = await costEnv.DB.prepare('SELECT * FROM vault_shares WHERE id=?')
    .bind(ticket.share_id)
    .first<VaultShareRow>();
  if (!share) {
    return c.json({ error: '分享记录不存在', code: 'share_revoked' }, 404);
  }
  if (share.revoked_at !== null) {
    return c.json({ error: '该分享已被撤销', code: 'share_revoked' }, 403);
  }
  if (Date.parse(share.expires_at) <= Date.now() || Date.parse(ticket.expires_at) <= Date.now()) {
    return c.json({ error: '该分享或提取票据已过期', code: 'share_expired' }, 403);
  }

  const fileRow = await costEnv.DB.prepare('SELECT * FROM vault_files WHERE id=?')
    .bind(ticket.file_id)
    .first<VaultFileRow>();
  if (!fileRow) {
    return c.json({ error: '文件不存在' }, 404);
  }

  return streamVaultFileResponse(c, costEnv, fileRow, 'no-store');
});

// ── File Management (Download / Rename / Delete) ──────────────────────────────

vaultRoutes.on(['GET', 'HEAD'], '/files/:id/download', async (c) => {
  const ctx = c.get('cloudCtx');
  if (!isSiteAdmin(ctx)) {
    requireCloudUser(ctx);
  }

  const fileId = id(c.req.param('id').trim());
  const costEnv = c.get('costEnv');

  const fileRow = await costEnv.DB.prepare('SELECT * FROM vault_files WHERE id = ?')
    .bind(fileId)
    .first<VaultFileRow>();

  if (!fileRow) {
    return c.json({ error: '密匣文件不存在' }, 404);
  }

  if (!isOwnerOrAdmin(ctx, fileRow.owner_user_id || '')) {
    return c.json({ error: '无权访问该密匣文件' }, 403);
  }

  return streamVaultFileResponse(c, costEnv, fileRow, 'private, no-store');
});

vaultRoutes.patch('/files/:id', async (c) => {
  const ctx = c.get('cloudCtx');
  if (!isSiteAdmin(ctx)) {
    requireCloudUser(ctx);
  }

  const fileId = id(c.req.param('id').trim());
  const costEnv = c.get('costEnv');

  const fileRow = await costEnv.DB.prepare('SELECT * FROM vault_files WHERE id = ?')
    .bind(fileId)
    .first<VaultFileRow>();
  if (!fileRow) {
    throw new ApiError('密匣文件不存在', 404);
  }

  if (!isOwnerOrAdmin(ctx, fileRow.owner_user_id || '')) {
    throw new ApiError('无权重命名该密匣文件', 403);
  }

  const body = object(await readBoundedJson(c.req.raw, 4096));
  const newName = validateSafeRename(body.name);

  let gdriveSynced = true;
  if (newName !== fileRow.name) {
    if (normalizeStorageBackend(fileRow.storage_backend) === 'gdrive' && fileRow.gdrive_file_id) {
      try {
        const [storageConfig, gdriveEnv] = await Promise.all([
          readVaultStorageConfig(costEnv.DB),
          resolveVaultGDriveEnv(costEnv),
        ]);
        await renameGDriveVaultFile(gdriveEnv, storageConfig, fileRow.gdrive_file_id, newName);
      } catch (err) {
        gdriveSynced = false;
        await writeAppLog(costEnv, {
          level: 'warn',
          source: 'server',
          category: 'vault',
          message: `密匣文件重命名同步至谷歌云盘失败：${newName}`,
          path: `/api/vault/files/${fileId}`,
          method: 'PATCH',
          status: 200,
          address: ctx.address,
          visitorId: ctx.visitorId,
          meta: {
            fileId,
            gdriveFileId: fileRow.gdrive_file_id,
            error: err instanceof Error ? err.message : String(err),
          },
        });
      }
    }

    await costEnv.DB.prepare('UPDATE vault_files SET name = ? WHERE id = ?')
      .bind(newName, fileId)
      .run();
  }

  const nowIso = new Date().toISOString();
  const updatedRow = await costEnv.DB.prepare(
    `SELECT f.*,
            u.username AS owner_username,
            u.display_name AS owner_display_name,
            (
              SELECT COUNT(*)
              FROM vault_shares s
              WHERE s.file_id = f.id
                AND s.revoked_at IS NULL
                AND s.expires_at > ?
                AND s.downloads < s.max_downloads
            ) AS active_share_count
     FROM vault_files f
     LEFT JOIN users u ON u.id = f.owner_user_id
     WHERE f.id = ?
     LIMIT 1`,
  )
    .bind(nowIso, fileId)
    .first<VaultFileRow>();

  const mapped = mapVaultFileRow(updatedRow ?? { ...fileRow, name: newName });

  await writeAppLog(costEnv, {
    level: 'info',
    source: 'server',
    category: 'vault',
    message: `重命名密匣文件：${fileRow.name} -> ${newName}`,
    path: `/api/vault/files/${fileId}`,
    method: 'PATCH',
    status: 200,
    address: ctx.address,
    visitorId: ctx.visitorId,
    meta: { fileId, oldName: fileRow.name, newName, gdriveSynced },
  });

  return c.json({ file: mapped, gdriveSynced });
});

vaultRoutes.delete('/files/:id', async (c) => {
  const ctx = c.get('cloudCtx');
  if (!isSiteAdmin(ctx)) {
    requireCloudUser(ctx);
  }

  const fileId = id(c.req.param('id').trim());
  const costEnv = c.get('costEnv');

  const fileRow = await costEnv.DB.prepare('SELECT * FROM vault_files WHERE id = ?')
    .bind(fileId)
    .first<VaultFileRow>();
  if (!fileRow) {
    throw new ApiError('密匣文件不存在', 404);
  }

  if (!isOwnerOrAdmin(ctx, fileRow.owner_user_id || '')) {
    throw new ApiError('无权删除该密匣文件', 403);
  }

  // Atomic single-statement delete ensures concurrent DELETE calls cannot double-decrement quotas.
  const delRes = await costEnv.DB.prepare('DELETE FROM vault_files WHERE id = ?')
    .bind(fileId)
    .run();
  if ((delRes.meta.changes ?? 0) === 0) {
    throw new ApiError('密匣文件不存在或已被删除', 404);
  }

  const nowIso = new Date().toISOString();
  const ownerUserId = fileRow.owner_user_id || '';
  const fileSize = Math.max(0, Number(fileRow.size) || 0);

  const postDeleteStmts: D1PreparedStatement[] = [
    costEnv.DB.prepare(
      'UPDATE vault_shares SET revoked_at = COALESCE(revoked_at, ?), prior_expires_at = COALESCE(prior_expires_at, expires_at) WHERE file_id = ?',
    ).bind(nowIso, fileId),
    costEnv.DB.prepare('DELETE FROM vault_tickets WHERE file_id = ?').bind(fileId),
  ];
  if (ownerUserId) {
    postDeleteStmts.push(
      costEnv.DB.prepare(
        `UPDATE vault_upload_grants
         SET used_bytes = MAX(0, used_bytes - ?),
             used_files = MAX(0, used_files - 1),
             updated_at = ?
         WHERE user_id = ?`,
      ).bind(fileSize, nowIso, ownerUserId),
    );
  }
  await costEnv.DB.batch(postDeleteStmts);

  const storageBackend = normalizeStorageBackend(fileRow.storage_backend);
  if (storageBackend === 'gdrive') {
    if (fileRow.gdrive_file_id) {
      try {
        const [storageConfig, gdriveEnv] = await Promise.all([
          readVaultStorageConfig(costEnv.DB),
          resolveVaultGDriveEnv(costEnv),
        ]);
        await setGDriveVaultFileTrashed(gdriveEnv, storageConfig, fileRow.gdrive_file_id, true);
      } catch (err) {
        await writeAppLog(costEnv, {
          level: 'warn',
          source: 'server',
          category: 'vault',
          message: `删除密匣文件时将谷歌云盘原文件移入回收站失败：${fileRow.name}`,
          path: `/api/vault/files/${fileId}`,
          method: 'DELETE',
          status: 200,
          address: ctx.address,
          visitorId: ctx.visitorId,
          meta: {
            fileId,
            gdriveFileId: fileRow.gdrive_file_id,
            error: err instanceof Error ? err.message : String(err),
          },
        });
      }
    }
  } else {
    const keys = resolveVaultFileR2Keys(fileRow);
    for (let i = 0; i < keys.length; i += R2_DELETE_BATCH_SIZE) {
      const batch = keys.slice(i, i + R2_DELETE_BATCH_SIZE);
      try {
        await costEnv.MEDIA.delete(batch);
      } catch (err) {
        await writeAppLog(costEnv, {
          level: 'warn',
          source: 'server',
          category: 'vault',
          message: `删除密匣文件时清理 R2 对象失败：${fileRow.name}`,
          path: `/api/vault/files/${fileId}`,
          method: 'DELETE',
          status: 200,
          address: ctx.address,
          visitorId: ctx.visitorId,
          meta: {
            fileId,
            batchSize: batch.length,
            error: err instanceof Error ? err.message : String(err),
          },
        });
      }
    }
    if (ownerUserId && fileSize > 0) {
      await releaseMemberNetStorage(costEnv, ownerUserId, fileSize).catch(() => {});
    }
  }

  await writeAppLog(costEnv, {
    level: 'info',
    source: 'server',
    category: 'vault',
    message: `删除密匣文件：${fileRow.name}`,
    path: `/api/vault/files/${fileId}`,
    method: 'DELETE',
    status: 200,
    address: ctx.address,
    visitorId: ctx.visitorId,
    meta: { fileId, ownerUserId, storageBackend, size: fileSize },
  });

  return c.json({ ok: true, id: fileId });
});

// ── Gated Dual-Backend Chunked Uploads ────────────────────────────────────────

vaultRoutes.post('/uploads/init', async (c) => {
  const ctx = c.get('cloudCtx');
  const costEnv = c.get('costEnv');

  // Pre-approval gate BEFORE touching R2, Google Drive, or vault_uploads
  const actor = await resolveVaultUploadActor(ctx, costEnv.DB);
  const body = object(await readBoundedJson(c.req.raw, 16384));

  const name = text(body.name, '文件名', 200, true);
  const mime = validateSafeMime(body.mime);
  if (typeof body.size !== 'number' || !Number.isSafeInteger(body.size) || body.size < 1) {
    throw new ApiError('文件大小必须为正整数', 400);
  }
  const size = body.size;

  if (typeof body.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(body.sha256.trim())) {
    throw new ApiError('文件 SHA-256 校验值格式无效', 400);
  }
  const sha256 = body.sha256.trim().toLowerCase();

  if (
    typeof body.totalChunks !== 'number' ||
    !Number.isInteger(body.totalChunks) ||
    body.totalChunks < 1 ||
    body.totalChunks > 4096
  ) {
    throw new ApiError('分片总数必须为 1～4096 的整数', 400);
  }
  const totalChunks = body.totalChunks;
  if (size < totalChunks) {
    throw new ApiError('分片总数不能大于文件字节数', 400);
  }
  if (size > totalChunks * MAX_PUT_BYTES) {
    throw new ApiError('文件大小超出分片总容量上限', 400);
  }

  if (!actor.isAdmin && actor.grant) {
    assertGrantAllowsUploadSize(actor.grant, size);
  }

  const [storageConfig, gdriveEnv] = await Promise.all([
    readVaultStorageConfig(costEnv.DB),
    resolveVaultGDriveEnv(costEnv),
  ]);
  const preferredBackend: VaultGrantBackendPreference = actor.isAdmin
    ? parseBackendPreferenceInput(body.storageBackend, 'auto')
    : normalizeBackendPreferenceFromDb(actor.grant!.storage_backend);

  const effectiveBackend = resolveEffectiveUploadBackend(preferredBackend, storageConfig, gdriveEnv);

  if (effectiveBackend === 'r2') {
    // Resumable upload scoped to (owner_user_id, storage_backend, fingerprint)
    const resumeCutoff = new Date(Date.now() - 24 * 3600_000).toISOString();
    const existingUpload = await costEnv.DB.prepare(
      `SELECT * FROM vault_uploads
       WHERE state = 'uploading'
         AND owner_user_id = ?
         AND storage_backend = 'r2'
         AND name = ? AND size = ? AND sha256 = ? AND total_chunks = ?
         AND updated_at > ?
       ORDER BY updated_at DESC LIMIT 1`,
    )
      .bind(actor.ownerUserId, name, size, sha256, totalChunks, resumeCutoff)
      .first<VaultUploadRow>();

    if (existingUpload) {
      const receivedChunks = await listReceivedChunkIndices(
        costEnv.DB,
        existingUpload.id,
        existingUpload.received_chunks,
      );
      return c.json(
        {
          uploadId: existingUpload.id,
          fileId: existingUpload.file_id,
          chunkSize: CLOUD_MEDIA_LIMITS.maxChunkBytes,
          resumed: true,
          receivedChunks,
          storageBackend: 'r2' as VaultStorageBackend,
          uploadedOffset: 0,
        },
        200,
      );
    }

    // Non-poisoning lifetime global upload budget pre-check before touching R2 or counters
    const usageRow = await costEnv.DB.prepare('SELECT value FROM usage_limits WHERE key=?')
      .bind('r2-upload-bytes:lifetime')
      .first<{ value: number }>();
    const currentUploadBytes = Number(usageRow?.value ?? 0);
    if (currentUploadBytes + size > COST_LIMITS.uploadBytes) {
      throw new ApiError('累计上传容量已接近或达到 2 GiB 免费限额，本次初始化已拒绝', 507);
    }

    // Non-poisoning V5.3 dual-pool member quota pre-check for non-admin R2 uploads
    if (!actor.isAdmin && actor.ownerUserId) {
      const poolStatus = await getQuotaPoolStatus(costEnv, actor.ownerUserId);
      if (poolStatus.selfQuota) {
        if (poolStatus.selfQuota.netStorageUsed + size > poolStatus.selfQuota.maxNetBytes) {
          throw new ApiError('个人云端净存储额度已满，请先清理旧文件后再上传', 507);
        }
        if (
          poolStatus.selfQuota.monthlyUploadUsed + size >
          poolStatus.selfQuota.maxMonthlyUploadBytes
        ) {
          throw new ApiError('本月个人上传流量额度已用尽，请下月再试', 507);
        }
      }
      if (
        poolStatus.memberSharedPool.uploadBytesUsed + size >
        poolStatus.memberSharedPool.uploadBytesLimit
      ) {
        throw new ApiError('普通成员共享存储池已达上限，请联系站主调整配额', 507);
      }
      if (
        poolStatus.memberSharedPool.classAUsed + totalChunks >
        poolStatus.memberSharedPool.classALimit
      ) {
        throw new ApiError('普通成员共享写入操作次数已用尽，请下月再试', 429);
      }
    }

    const uploadId = `vu_${randomHex(12)}`;
    const fileId = `vf_${randomHex(12)}`;
    const now = new Date().toISOString();

    await costEnv.DB.prepare(
      `INSERT INTO vault_uploads
         (id, file_id, name, mime, size, sha256, total_chunks, received_chunks, state, created_at, updated_at, owner_user_id, storage_backend, gdrive_session_url, gdrive_file_id, gdrive_folder_id, uploaded_offset)
       VALUES (?, ?, ?, ?, ?, ?, ?, '[]', 'uploading', ?, ?, ?, 'r2', '', '', '', 0)`,
    )
      .bind(uploadId, fileId, name, mime, size, sha256, totalChunks, now, now, actor.ownerUserId)
      .run();

    return c.json(
      {
        uploadId,
        fileId,
        chunkSize: CLOUD_MEDIA_LIMITS.maxChunkBytes,
        resumed: false,
        receivedChunks: [],
        storageBackend: 'r2' as VaultStorageBackend,
        uploadedOffset: 0,
      },
      200,
    );
  }

  // Google Drive Resumable Upload initialization
  const creds = resolveGDriveWriteCredentials(gdriveEnv, storageConfig);
  if (!creds) {
    throw new ApiError('谷歌云盘写入凭证或目标上传目录尚未就绪', 503);
  }

  let parentFolderId = creds.uploadFolderId;
  if (storageConfig.perUserSubfolder && !actor.isAdmin && actor.username) {
    parentFolderId = await ensureUserUploadSubfolder(
      creds,
      buildUserSubfolderName(actor.username),
      creds.uploadFolderId,
    );
  }

  const session = await initiateGDriveResumableUpload(creds, {
    name,
    mime,
    size,
    parentFolderId,
  });

  const uploadId = `vu_${randomHex(12)}`;
  const fileId = `vf_${randomHex(12)}`;
  const now = new Date().toISOString();

  await costEnv.DB.prepare(
    `INSERT INTO vault_uploads
       (id, file_id, name, mime, size, sha256, total_chunks, received_chunks, state, created_at, updated_at, owner_user_id, storage_backend, gdrive_session_url, gdrive_file_id, gdrive_folder_id, uploaded_offset)
     VALUES (?, ?, ?, ?, ?, ?, ?, '[]', 'uploading', ?, ?, ?, 'gdrive', ?, '', ?, 0)`,
  )
    .bind(
      uploadId,
      fileId,
      name,
      mime,
      size,
      sha256,
      totalChunks,
      now,
      now,
      actor.ownerUserId,
      session.sessionUrl,
      session.parentFolderId,
    )
    .run();

  return c.json(
    {
      uploadId,
      fileId,
      chunkSize: CLOUD_MEDIA_LIMITS.maxChunkBytes,
      resumed: false,
      receivedChunks: [],
      storageBackend: 'gdrive' as VaultStorageBackend,
      uploadedOffset: 0,
    },
    200,
  );
});

vaultRoutes.put('/uploads/:uploadId/chunk', async (c) => {
  const ctx = c.get('cloudCtx');
  const isAdmin = isSiteAdmin(ctx);
  if (!isAdmin) {
    requireCloudUser(ctx);
  }

  const costEnv = c.get('costEnv');
  const uploadId = id(c.req.param('uploadId'));

  const rawIdx = c.req.header('x-chunk-index') ?? '';
  if (!/^\d+$/.test(rawIdx.trim())) {
    throw new ApiError('分片索引 X-Chunk-Index 无效', 400);
  }
  const chunkIndex = Number(rawIdx.trim());

  const upload = await costEnv.DB.prepare('SELECT * FROM vault_uploads WHERE id=?')
    .bind(uploadId)
    .first<VaultUploadRow>();
  if (!upload) {
    throw new ApiError('上传会话不存在', 404);
  }

  if (!isAdmin) {
    const ownerId = upload.owner_user_id || '';
    if (!ownerId || ownerId !== ctx.user!.id) {
      throw new ApiError('无权操作他人的上传会话', 403);
    }
    const activeGrant = await getActiveUserGrant(costEnv.DB, ownerId);
    if (!activeGrant) {
      await abortAndCleanupUploadSession(
        costEnv,
        upload,
        ctx,
        `/api/vault/uploads/${uploadId}/chunk`,
        'PUT',
      );
      throw new ApiError('您的密匣上传放行权限已被撤销或已过期，上传已中止', 403);
    }
    assertGrantAllowsUploadSize(activeGrant, Number(upload.size));
  }

  if (upload.state !== 'uploading') {
    throw new ApiError('上传会话已结束或已取消', 409);
  }
  if (chunkIndex < 0 || chunkIndex >= Number(upload.total_chunks)) {
    throw new ApiError('分片索引超出总分片范围', 400);
  }

  const bytes = await readBoundedBytes(c.req.raw, MAX_PUT_BYTES);
  if (bytes.byteLength <= 0) {
    throw new ApiError('分片内容不能为空（0 字节）', 400);
  }

  const chunkSha256 = hex(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes)));
  const declaredChunkSha = (c.req.header('x-chunk-sha256') || '').trim().toLowerCase();
  if (declaredChunkSha) {
    if (!/^[a-f0-9]{64}$/.test(declaredChunkSha) || declaredChunkSha !== chunkSha256) {
      throw new ApiError('分片 SHA-256 校验值不匹配', 400);
    }
  }

  const storageBackend = normalizeStorageBackend(upload.storage_backend);

  if (storageBackend === 'r2') {
    const ownerUserId = upload.owner_user_id || '';
    const partKey = resolveVaultR2PartKey(upload.file_id, ownerUserId, chunkIndex);

    const existingChunk = await costEnv.DB.prepare(
      'SELECT byte_size FROM vault_upload_chunks WHERE upload_id=? AND chunk_index=?',
    )
      .bind(uploadId, chunkIndex)
      .first<{ byte_size: number }>();
    const priorByteSize =
      existingChunk && Number(existingChunk.byte_size) > 0 ? Number(existingChunk.byte_size) : 0;

    // Empty parts are invalid, so size zero reserves this slot until R2 acknowledges
    // the write. The reservation and the completion claim serialize through D1.
    const reservation = crypto.randomUUID();
    const claim = await costEnv.DB.prepare(
      `INSERT INTO vault_upload_chunks (upload_id, chunk_index, byte_size, sha256, created_at)
       SELECT ?, ?, 0, ?, ?
       WHERE EXISTS (SELECT 1 FROM vault_uploads WHERE id=? AND state='uploading')
       ON CONFLICT(upload_id, chunk_index) DO UPDATE SET
         byte_size=0, sha256=excluded.sha256, created_at=excluded.created_at
       WHERE vault_upload_chunks.byte_size>0`,
    )
      .bind(uploadId, chunkIndex, reservation, Date.now(), uploadId)
      .run();
    if (!claim.meta.changes) throw new ApiError('分片正在写入或上传会话已结束', 409);

    let memberQuotaReserved = false;
    let receiptCommitted = false;
    try {
      if (!isAdmin && ownerUserId) {
        await reserveMemberUploadQuota(costEnv, ownerUserId, bytes.byteLength, 1, {
          isAdmin: false,
        });
        memberQuotaReserved = true;
      }

      await costEnv.MEDIA.put(partKey, bytes, {
        httpMetadata: { contentType: 'application/octet-stream' },
      });

      const [receipt] = await costEnv.DB.batch([
        costEnv.DB.prepare(
          `UPDATE vault_upload_chunks SET byte_size=?, sha256=?, created_at=?
           WHERE upload_id=? AND chunk_index=? AND byte_size=0 AND sha256=?
             AND EXISTS (SELECT 1 FROM vault_uploads WHERE id=? AND state='uploading')`,
        ).bind(bytes.byteLength, chunkSha256, Date.now(), uploadId, chunkIndex, reservation, uploadId),
        costEnv.DB.prepare(
          "UPDATE vault_uploads SET updated_at=? WHERE id=? AND state='uploading'",
        ).bind(new Date().toISOString(), uploadId),
      ]);

      if (!receipt.meta.changes) {
        await costEnv.MEDIA.delete(partKey).catch(() => {});
        throw new ApiError('上传会话已结束或已取消', 409);
      }
      receiptCommitted = true;

      if (memberQuotaReserved && ownerUserId && priorByteSize > 0) {
        await releaseMemberNetStorage(costEnv, ownerUserId, priorByteSize).catch(() => {});
      }
    } catch (error) {
      if (memberQuotaReserved && !receiptCommitted && ownerUserId) {
        await releaseMemberNetStorage(costEnv, ownerUserId, bytes.byteLength).catch(() => {});
      }
      await costEnv.DB.prepare(
        'DELETE FROM vault_upload_chunks WHERE upload_id=? AND chunk_index=? AND byte_size=0 AND sha256=?',
      )
        .bind(uploadId, chunkIndex, reservation)
        .run();
      throw error;
    }

    const receivedChunks = await listReceivedChunkIndices(costEnv.DB, uploadId);
    return c.json({
      uploadId,
      chunkIndex,
      byteSize: bytes.byteLength,
      sha256: chunkSha256,
      receivedChunks,
    });
  }

  // Google Drive sequential resumable chunk upload
  const committedRows = await costEnv.DB.prepare(
    'SELECT chunk_index, byte_size, sha256 FROM vault_upload_chunks WHERE upload_id=? AND byte_size>0 ORDER BY chunk_index ASC',
  )
    .bind(uploadId)
    .all<{ chunk_index: number; byte_size: number; sha256: string }>();

  const existingSame = committedRows.results.find((r) => Number(r.chunk_index) === chunkIndex);
  if (existingSame) {
    if (
      Number(existingSame.byte_size) === bytes.byteLength &&
      existingSame.sha256 === chunkSha256
    ) {
      const receivedChunks = committedRows.results.map((r) => Number(r.chunk_index));
      return c.json({
        uploadId,
        chunkIndex,
        byteSize: bytes.byteLength,
        sha256: chunkSha256,
        receivedChunks,
        uploadedOffset: Number(upload.uploaded_offset ?? 0),
      });
    }
    throw new ApiError('谷歌云盘分片已提交，无法覆盖写入', 409);
  }

  const expectedChunkIndex = committedRows.results.length;
  if (chunkIndex !== expectedChunkIndex) {
    throw new ApiError('谷歌云盘分片必须按顺序上传', 409);
  }

  const totalSize = Number(upload.size);
  const totalChunks = Number(upload.total_chunks);
  const offset = committedRows.results.reduce((sum, r) => sum + Number(r.byte_size), 0);
  if (offset !== Number(upload.uploaded_offset ?? 0)) {
    throw new ApiError('谷歌云盘上传偏移量状态不一致，请重新发起上传', 409);
  }
  if (offset + bytes.byteLength > totalSize) {
    throw new ApiError('上传分片超出声明的文件总大小', 400);
  }
  if (chunkIndex < totalChunks - 1 && offset + bytes.byteLength >= totalSize) {
    throw new ApiError('非末片累计大小不能达到或超过文件总大小', 400);
  }
  if (chunkIndex === totalChunks - 1 && offset + bytes.byteLength !== totalSize) {
    throw new ApiError('最后一片大小与文件声明总大小不匹配', 400);
  }

  const reservation = crypto.randomUUID();
  const claim = await costEnv.DB.prepare(
    `INSERT INTO vault_upload_chunks (upload_id, chunk_index, byte_size, sha256, created_at)
     SELECT ?, ?, 0, ?, ?
     WHERE EXISTS (SELECT 1 FROM vault_uploads WHERE id=? AND state='uploading')
       AND NOT EXISTS (SELECT 1 FROM vault_upload_chunks WHERE upload_id=? AND byte_size=0)`,
  )
    .bind(uploadId, chunkIndex, reservation, Date.now(), uploadId, uploadId)
    .run();
  if (!claim.meta.changes) {
    throw new ApiError('分片正在写入或上传会话已结束', 409);
  }

  const [storageConfig, gdriveEnv] = await Promise.all([
    readVaultStorageConfig(costEnv.DB),
    resolveVaultGDriveEnv(costEnv),
  ]);
  const creds = resolveGDriveWriteCredentials(gdriveEnv, storageConfig);
  if (!creds) {
    await costEnv.DB.prepare(
      'DELETE FROM vault_upload_chunks WHERE upload_id=? AND chunk_index=? AND byte_size=0 AND sha256=?',
    )
      .bind(uploadId, chunkIndex, reservation)
      .run();
    throw new ApiError('谷歌云盘写入凭证或目标目录尚未配置', 503);
  }

  let nextOffset = offset + bytes.byteLength;
  try {
    const gdriveRes = await uploadGDriveResumableChunk(creds, {
      sessionUrl: upload.gdrive_session_url || '',
      bytes,
      offset,
      totalSize,
    });

    if (!gdriveRes.completed && gdriveRes.confirmedOffset !== nextOffset) {
      throw new ApiError('谷歌云盘分片确认偏移量与发送长度不一致，请重新上传', 502);
    }

    const completedFileId = gdriveRes.completed ? gdriveRes.gdriveFileId : '';
    nextOffset = gdriveRes.confirmedOffset;

    const [receipt] = await costEnv.DB.batch([
      costEnv.DB.prepare(
        `UPDATE vault_upload_chunks SET byte_size=?, sha256=?, created_at=?
         WHERE upload_id=? AND chunk_index=? AND byte_size=0 AND sha256=?
           AND EXISTS (SELECT 1 FROM vault_uploads WHERE id=? AND state='uploading')`,
      ).bind(bytes.byteLength, chunkSha256, Date.now(), uploadId, chunkIndex, reservation, uploadId),
      costEnv.DB.prepare(
        `UPDATE vault_uploads
         SET uploaded_offset = ?,
             gdrive_file_id = CASE WHEN ? != '' THEN ? ELSE gdrive_file_id END,
             updated_at = ?
         WHERE id = ? AND state = 'uploading'`,
      ).bind(nextOffset, completedFileId, completedFileId, new Date().toISOString(), uploadId),
    ]);

    if (!receipt.meta.changes) {
      if (completedFileId) {
        await setGDriveVaultFileTrashed(gdriveEnv, storageConfig, completedFileId, true).catch(
          () => {},
        );
      }
      throw new ApiError('上传会话已结束或已取消', 409);
    }
  } catch (error) {
    await costEnv.DB.prepare(
      'DELETE FROM vault_upload_chunks WHERE upload_id=? AND chunk_index=? AND byte_size=0 AND sha256=?',
    )
      .bind(uploadId, chunkIndex, reservation)
      .run();
    throw error;
  }

  const receivedChunks = await listReceivedChunkIndices(costEnv.DB, uploadId);
  return c.json({
    uploadId,
    chunkIndex,
    byteSize: bytes.byteLength,
    sha256: chunkSha256,
    receivedChunks,
    uploadedOffset: nextOffset,
  });
});

vaultRoutes.post('/uploads/:uploadId/complete', async (c) => {
  const ctx = c.get('cloudCtx');
  const isAdmin = isSiteAdmin(ctx);
  if (!isAdmin) {
    requireCloudUser(ctx);
  }

  const costEnv = c.get('costEnv');
  const uploadId = id(c.req.param('uploadId'));

  const upload = await costEnv.DB.prepare('SELECT * FROM vault_uploads WHERE id=?')
    .bind(uploadId)
    .first<VaultUploadRow>();
  if (!upload) {
    throw new ApiError('上传会话不存在', 404);
  }

  const ownerUserId = upload.owner_user_id || '';
  if (!isAdmin) {
    if (!ownerUserId || ownerUserId !== ctx.user!.id) {
      throw new ApiError('无权提交他人的上传会话', 403);
    }
    const activeGrant = await getActiveUserGrant(costEnv.DB, ownerUserId);
    if (!activeGrant) {
      await abortAndCleanupUploadSession(
        costEnv,
        upload,
        ctx,
        `/api/vault/uploads/${uploadId}/complete`,
        'POST',
      );
      throw new ApiError('您的密匣上传放行权限已被撤销或已过期，上传已中止', 403);
    }
    assertGrantAllowsUploadSize(activeGrant, Number(upload.size));
  }

  if (upload.state !== 'uploading') {
    throw new ApiError('上传会话已结束或已取消', 409);
  }

  // Atomically claim exclusive transition uploading -> completing BEFORE reading vault_upload_chunks
  const now = new Date().toISOString();
  const claimRes = await costEnv.DB.prepare(
    `UPDATE vault_uploads SET state='completing', updated_at=? WHERE id=? AND state='uploading'
       AND NOT EXISTS (SELECT 1 FROM vault_upload_chunks WHERE upload_id=vault_uploads.id AND byte_size=0)`,
  )
    .bind(now, uploadId)
    .run();
  if ((claimRes.meta.changes ?? 0) === 0) {
    throw new ApiError('上传会话已完成或已取消', 409);
  }

  const totalChunks = Number(upload.total_chunks);
  const storageBackend = normalizeStorageBackend(upload.storage_backend);
  let fileRecord: VaultFileRecord;
  try {
    const chunkRowsRes = await costEnv.DB.prepare(
      'SELECT upload_id, chunk_index, byte_size, sha256, created_at FROM vault_upload_chunks WHERE upload_id=? ORDER BY chunk_index ASC',
    )
      .bind(uploadId)
      .all<VaultUploadChunkRow>();

    const chunkMap = new Map<number, VaultUploadChunkRow>();
    for (const row of chunkRowsRes.results) {
      chunkMap.set(Number(row.chunk_index), row);
    }

    const partSizes: number[] = [];
    let measuredTotalBytes = 0;
    for (let i = 0; i < totalChunks; i += 1) {
      const receipt = chunkMap.get(i);
      if (!receipt) {
        throw new ApiError(`缺少第 ${i + 1} 个分片，请重试上传缺失分片`, 400);
      }
      const byteSize = Number(receipt.byte_size);
      if (!Number.isInteger(byteSize) || byteSize <= 0) {
        throw new ApiError(`第 ${i + 1} 个分片大小无效`, 400);
      }
      partSizes.push(byteSize);
      measuredTotalBytes += byteSize;
    }

    // B06: Server-measured total bytes MUST match declared upload.size
    const declaredSize = Number(upload.size);
    if (measuredTotalBytes !== declaredSize) {
      throw new ApiError(
        `实际上传总字节数 (${measuredTotalBytes}) 与声明文件大小 (${declaredSize}) 不一致`,
        400,
      );
    }

    // B06: For single-chunk uploads, server-measured chunk SHA-256 IS the full-file SHA-256
    const singleChunkSha = totalChunks === 1 ? chunkMap.get(0)?.sha256 || '' : '';
    if (totalChunks === 1 && singleChunkSha && singleChunkSha !== upload.sha256) {
      throw new ApiError('文件 SHA-256 校验值与上传内容不匹配', 400);
    }

    let r2Key = '';
    let gdriveFileId = '';
    let gdriveFolderId = '';
    if (storageBackend === 'gdrive') {
      gdriveFileId = (upload.gdrive_file_id || '').trim();
      if (!gdriveFileId) {
        throw new ApiError('谷歌云盘文件尚未完成提交，请重试上传最后分片', 400);
      }
      gdriveFolderId = (upload.gdrive_folder_id || '').trim();
      r2Key = `gdrive://${gdriveFileId}`;
    } else {
      r2Key = resolveVaultR2PartKey(upload.file_id, ownerUserId, 0);
    }

    fileRecord = {
      id: upload.file_id,
      name: upload.name,
      mime: upload.mime,
      size: measuredTotalBytes,
      sha256: upload.sha256,
      r2Key,
      chunkCount: totalChunks,
      visibility: 'private',
      createdAt: now,
      ownerUserId,
      ...(ctx.user && ownerUserId && ownerUserId === ctx.user.id
        ? { ownerUsername: ctx.user.username, ownerDisplayName: ctx.user.displayName }
        : {}),
      storageBackend,
      ...(gdriveFileId ? { gdriveFileId } : {}),
      ...(gdriveFolderId ? { gdriveFolderId } : {}),
      activeShareCount: 0,
    };

    const batchStmts: D1PreparedStatement[] = [];
    if (!isAdmin && ownerUserId) {
      // Atomically charge vault_upload_grants AND verify grant is still active, unexpired, and within limits.
      // Any conflict rolls back the entire batch including vault_files insert.
      batchStmts.push(
        costEnv.DB.prepare(
          `UPDATE vault_upload_grants
           SET used_bytes = used_bytes + ?,
               used_files = used_files + 1,
               updated_at = ?
           WHERE user_id = ?`,
        ).bind(measuredTotalBytes, now, ownerUserId),
        costEnv.DB.prepare(
          `SELECT CASE
             WHEN EXISTS (
               SELECT 1 FROM vault_upload_grants
               WHERE user_id = ?
                 AND status = 'active'
                 AND (expires_at IS NULL OR expires_at > ?)
                 AND used_bytes <= max_total_bytes
                 AND used_files <= max_files
             ) THEN 1
             ELSE json('conflict')
           END`,
        ).bind(ownerUserId, now),
      );
    }

    batchStmts.push(
      costEnv.DB.prepare(
        `INSERT INTO vault_files
           (id, name, mime, size, sha256, r2_key, chunk_count, visibility, created_at, part_sizes_json, owner_user_id, storage_backend, gdrive_file_id, gdrive_folder_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'private', ?, ?, ?, ?, ?, ?)`,
      ).bind(
        fileRecord.id,
        fileRecord.name,
        fileRecord.mime,
        fileRecord.size,
        fileRecord.sha256,
        fileRecord.r2Key,
        fileRecord.chunkCount,
        fileRecord.createdAt,
        JSON.stringify(partSizes),
        ownerUserId,
        storageBackend,
        gdriveFileId,
        gdriveFolderId,
      ),
      costEnv.DB.prepare(
        "UPDATE vault_uploads SET state='completed', received_chunks=?, updated_at=? WHERE id=? AND state='completing'",
      ).bind(
        JSON.stringify(Array.from({ length: totalChunks }, (_, idx) => idx)),
        now,
        uploadId,
      ),
      costEnv.DB.prepare('DELETE FROM vault_upload_chunks WHERE upload_id=?').bind(uploadId),
    );

    try {
      await costEnv.DB.batch(batchStmts);
    } catch (batchErr) {
      if (!isAdmin && ownerUserId && isBatchGuardConflict(batchErr)) {
        const latestGrant = await getActiveUserGrant(costEnv.DB, ownerUserId);
        if (!latestGrant) {
          throw new ApiError('您的密匣上传放行权限已被撤销或已过期，上传已中止', 403);
        }
        assertGrantAllowsUploadSize(latestGrant, measuredTotalBytes);
        throw new ApiError('放行配额状态已变更，无法完成上传', 403);
      }
      throw batchErr;
    }
  } catch (err) {
    await costEnv.DB.prepare(
      "UPDATE vault_uploads SET state='uploading', updated_at=? WHERE id=? AND state='completing'",
    )
      .bind(new Date().toISOString(), uploadId)
      .run()
      .catch(() => {});
    throw err;
  }

  await writeAppLog(costEnv, {
    level: 'info',
    source: 'server',
    category: 'vault',
    message: `密匣文件上传完成：${fileRecord.name}`,
    path: `/api/vault/uploads/${uploadId}/complete`,
    method: 'POST',
    status: 200,
    address: ctx.address,
    visitorId: ctx.visitorId,
    meta: {
      fileId: fileRecord.id,
      size: fileRecord.size,
      chunks: totalChunks,
      storageBackend,
      ownerUserId,
    },
  });

  return c.json(
    {
      file: fileRecord,
      fileId: fileRecord.id,
      checksumVerified: totalChunks === 1,
      checksumSource: totalChunks === 1 ? 'server' : 'client',
    },
    200,
  );
});

vaultRoutes.delete('/uploads/:uploadId', async (c) => {
  const ctx = c.get('cloudCtx');
  const isAdmin = isSiteAdmin(ctx);
  if (!isAdmin) {
    requireCloudUser(ctx);
  }

  const costEnv = c.get('costEnv');
  const uploadId = id(c.req.param('uploadId'));

  const upload = await costEnv.DB.prepare('SELECT * FROM vault_uploads WHERE id=?')
    .bind(uploadId)
    .first<VaultUploadRow>();
  if (!upload) {
    throw new ApiError('上传会话不存在', 404);
  }

  if (!isAdmin && (!upload.owner_user_id || upload.owner_user_id !== ctx.user!.id)) {
    throw new ApiError('无权取消他人的上传会话', 403);
  }

  const aborted = await abortAndCleanupUploadSession(
    costEnv,
    upload,
    ctx,
    `/api/vault/uploads/${uploadId}`,
    'DELETE',
  );
  if (aborted) {
    return c.json({ ok: true, uploadId, aborted: true });
  }

  const latest = await costEnv.DB.prepare('SELECT state FROM vault_uploads WHERE id=?')
    .bind(uploadId)
    .first<{ state: string }>();
  if (latest?.state === 'completed' || latest?.state === 'completing') {
    throw new ApiError('上传会话已完成，无法取消', 409);
  }

  return c.json({ ok: true, uploadId, aborted: false });
});

// ── Share Governance (List / Create / Update / Revoke) ────────────────────────

vaultRoutes.get('/shares', async (c) => {
  requireCloudAdmin(c.get('cloudCtx'));
  const db = c.get('costEnv').DB;
  const nowIso = new Date().toISOString();

  const [shareRows, fileRows] = await Promise.all([
    db
      .prepare(
        `SELECT s.*,
                f.name AS file_name,
                f.size AS file_size,
                f.mime AS file_mime,
                f.storage_backend AS file_storage_backend,
                f.owner_user_id AS file_owner_user_id,
                u.username AS owner_username,
                u.display_name AS owner_display_name
         FROM vault_shares s
         LEFT JOIN vault_files f ON f.id = s.file_id
         LEFT JOIN users u ON u.id = COALESCE(NULLIF(s.owner_user_id, ''), f.owner_user_id)
         ORDER BY s.rowid DESC`,
      )
      .all<VaultShareJoinedRow>(),
    db
      .prepare(
        `SELECT f.*,
                u.username AS owner_username,
                u.display_name AS owner_display_name,
                (
                  SELECT COUNT(*)
                  FROM vault_shares s
                  WHERE s.file_id = f.id
                    AND s.revoked_at IS NULL
                    AND s.expires_at > ?
                    AND s.downloads < s.max_downloads
                ) AS active_share_count
         FROM vault_files f
         LEFT JOIN users u ON u.id = f.owner_user_id
         ORDER BY f.created_at DESC, f.rowid DESC`,
      )
      .bind(nowIso)
      .all<VaultFileRow>(),
  ]);

  return c.json({
    shares: shareRows.results.map(mapVaultShareRow),
    files: fileRows.results.map(mapVaultFileRow),
  });
});

vaultRoutes.post('/shares', async (c) => {
  const ctx = c.get('cloudCtx');
  const isAdmin = isSiteAdmin(ctx);
  const user = isAdmin ? ctx.user : requireCloudUser(ctx);
  const costEnv = c.get('costEnv');

  if (!isAdmin) {
    const shareLimited = await countRateLimit(
      costEnv,
      `vault:share:create:${user!.id}`,
      15 * 60_000,
      20,
    );
    if (shareLimited) {
      throw new ApiError('创建分享过于频繁，请 15 分钟后再试', 429);
    }
  }

  const body = object(await readBoundedJson(c.req.raw, 8192));

  const fileId = id(body.fileId);
  const fileRow = await costEnv.DB.prepare('SELECT * FROM vault_files WHERE id=?')
    .bind(fileId)
    .first<VaultFileRow>();
  if (!fileRow) {
    throw new ApiError('要分享的密匣文件不存在', 404);
  }

  if (!isOwnerOrAdmin(ctx, fileRow.owner_user_id || '')) {
    throw new ApiError('无权为他人的密匣文件创建分享', 403);
  }

  if (
    typeof body.maxDownloads !== 'number' ||
    !Number.isInteger(body.maxDownloads) ||
    body.maxDownloads < 1 ||
    body.maxDownloads > 999
  ) {
    throw new ApiError('最大下载次数需为 1～999 的整数', 400);
  }
  const maxDownloads = body.maxDownloads;

  let expiresAt: string;
  if (body.expiresAt !== undefined && body.expiresAt !== null && body.expiresAt !== '') {
    const parsedIso = date(body.expiresAt, '过期时间', false)!;
    if (Date.parse(parsedIso) <= Date.now()) {
      throw new ApiError('过期时间必须晚于当前时刻', 400);
    }
    expiresAt = new Date(Date.parse(parsedIso)).toISOString();
  } else if (body.expiresIn !== undefined && body.expiresIn !== null) {
    if (
      typeof body.expiresIn !== 'number' ||
      !Number.isFinite(body.expiresIn) ||
      body.expiresIn <= 0 ||
      body.expiresIn > 365 * 86_400
    ) {
      throw new ApiError('分享有效期必须为正数秒（最长 365 天）', 400);
    }
    expiresAt = new Date(Date.now() + Math.round(body.expiresIn * 1000)).toISOString();
  } else if (body.expiresHours !== undefined && body.expiresHours !== null) {
    if (
      typeof body.expiresHours !== 'number' ||
      !Number.isFinite(body.expiresHours) ||
      body.expiresHours <= 0 ||
      body.expiresHours > 365 * 24
    ) {
      throw new ApiError('分享有效期必须为正数小时（最长 365 天）', 400);
    }
    expiresAt = new Date(Date.now() + Math.round(body.expiresHours * 3600_000)).toISOString();
  } else {
    expiresAt = new Date(Date.now() + 86_400 * 1000).toISOString();
  }

  const rawCustomPasscode =
    body.passcode !== undefined && body.passcode !== null && String(body.passcode).trim() !== ''
      ? body.passcode
      : body.customPasscode !== undefined &&
          body.customPasscode !== null &&
          String(body.customPasscode).trim() !== ''
        ? body.customPasscode
        : undefined;
  const hasCustomPasscode = rawCustomPasscode !== undefined;
  const note = body.note !== undefined ? text(body.note, '附言', 200, false) : '';
  const notifyOnRedeem = Boolean(body.notifyOnRedeem);
  const shareOwnerUserId = fileRow.owner_user_id || user?.id || '';

  const shareId = `vs_${randomHex(12)}`;
  const createdAt = new Date().toISOString();
  const maxAttempts = hasCustomPasscode ? 1 : 12;
  let issuedPasscode = '';

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const rawCode = hasCustomPasscode ? passcode(rawCustomPasscode) : generatePasscode();
    const normalizedCode = rawCode.toLowerCase();
    const passcodeLookup = await hmacHex(costEnv.SESSION_SECRET, `vault-code:${normalizedCode}`);

    // Fast pre-check before PBKDF2 to save CPU on obvious collisions
    const existingLookup = await costEnv.DB.prepare(
      'SELECT id FROM vault_shares WHERE passcode_lookup=? LIMIT 1',
    )
      .bind(passcodeLookup)
      .first<{ id: string }>();
    if (existingLookup) {
      if (hasCustomPasscode) {
        throw new ApiError(
          '该提取口令已被占用（不区分大小写，含已撤销或已过期口令），请更换其他 6 位口令',
          409,
        );
      }
      continue;
    }

    const salt = randomHex(16);
    const passcodeHash = await derivePasscodeDigest(normalizedCode, salt, costEnv.SESSION_SECRET);

    try {
      await costEnv.DB.batch([
        costEnv.DB.prepare(
          `INSERT INTO vault_shares
             (id, file_id, passcode_hash, passcode_salt, passcode_lookup, note, max_downloads, downloads, expires_at, created_at, owner_user_id, notify_on_redeem)
           VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
        ).bind(
          shareId,
          fileId,
          passcodeHash,
          salt,
          passcodeLookup,
          note,
          maxDownloads,
          expiresAt,
          createdAt,
          shareOwnerUserId,
          notifyOnRedeem ? 1 : 0,
        ),
        costEnv.DB.prepare("UPDATE vault_files SET visibility='shared' WHERE id=?").bind(fileId),
      ]);
      issuedPasscode = rawCode;
      break;
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        if (hasCustomPasscode) {
          throw new ApiError(
            '该提取口令已被占用（不区分大小写，含已撤销或已过期口令），请更换其他 6 位口令',
            409,
          );
        }
        continue;
      }
      throw err;
    }
  }

  if (!issuedPasscode) {
    throw new ApiError('自动生成提取口令冲突，请稍后重试', 503);
  }

  const summary: VaultShareSummary = {
    id: shareId,
    fileId,
    fileName: fileRow.name,
    fileSize: Number(fileRow.size),
    fileMime: fileRow.mime,
    note,
    maxDownloads,
    downloads: 0,
    expiresAt,
    createdAt,
    revokedAt: null,
    ownerUserId: shareOwnerUserId,
    ...(user && shareOwnerUserId === user.id
      ? { ownerUsername: user.username, ownerDisplayName: user.displayName }
      : {}),
    storageBackend: normalizeStorageBackend(fileRow.storage_backend),
    notifyOnRedeem,
  };

  await writeAppLog(costEnv, {
    level: 'info',
    source: 'server',
    category: 'vault',
    message: `创建密匣分享：${fileRow.name}`,
    path: '/api/vault/shares',
    method: 'POST',
    status: 201,
    address: ctx.address,
    visitorId: ctx.visitorId,
    meta: { shareId, fileId, maxDownloads, expiresAt, notifyOnRedeem, ownerUserId: shareOwnerUserId },
  });

  return c.json({ share: summary, passcode: issuedPasscode }, 201);
});

vaultRoutes.patch('/shares/:id', async (c) => {
  const ctx = c.get('cloudCtx');
  if (!isSiteAdmin(ctx)) {
    requireCloudUser(ctx);
  }

  const costEnv = c.get('costEnv');
  const shareId = id(c.req.param('id'));

  const share = await costEnv.DB.prepare(
    `SELECT s.*,
            f.name AS file_name,
            f.size AS file_size,
            f.mime AS file_mime,
            f.storage_backend AS file_storage_backend,
            f.owner_user_id AS file_owner_user_id,
            u.username AS owner_username,
            u.display_name AS owner_display_name
     FROM vault_shares s
     LEFT JOIN vault_files f ON f.id = s.file_id
     LEFT JOIN users u ON u.id = COALESCE(NULLIF(s.owner_user_id, ''), f.owner_user_id)
     WHERE s.id = ?
     LIMIT 1`,
  )
    .bind(shareId)
    .first<VaultShareJoinedRow>();

  if (!share) {
    throw new ApiError('分享记录不存在', 404);
  }

  const effectiveOwner = share.owner_user_id || share.file_owner_user_id || '';
  if (!isOwnerOrAdmin(ctx, effectiveOwner)) {
    throw new ApiError('无权修改该分享记录', 403);
  }

  if (share.revoked_at !== null) {
    throw new ApiError('已撤销的分享无法修改', 409);
  }

  const body = object(await readBoundedJson(c.req.raw, 4096));
  const hasAnyUpdate =
    body.maxDownloads !== undefined ||
    body.addDownloads !== undefined ||
    body.expiresAt !== undefined ||
    body.extendSeconds !== undefined ||
    body.extendHours !== undefined ||
    body.note !== undefined ||
    body.notifyOnRedeem !== undefined;
  if (!hasAnyUpdate) {
    throw new ApiError('请至少提供一项需要修改的参数', 400);
  }

  const currentDownloads = Number(share.downloads);
  let nextMaxDownloads = Number(share.max_downloads);
  if (body.maxDownloads !== undefined) {
    if (
      typeof body.maxDownloads !== 'number' ||
      !Number.isInteger(body.maxDownloads) ||
      body.maxDownloads < 1 ||
      body.maxDownloads > 999
    ) {
      throw new ApiError('最大下载次数需为 1～999 的整数', 400);
    }
    if (body.maxDownloads < currentDownloads) {
      throw new ApiError(`最大下载次数不能小于已提取次数（${currentDownloads} 次）`, 400);
    }
    nextMaxDownloads = body.maxDownloads;
  } else if (body.addDownloads !== undefined) {
    if (
      typeof body.addDownloads !== 'number' ||
      !Number.isInteger(body.addDownloads) ||
      body.addDownloads < 1 ||
      body.addDownloads > 999
    ) {
      throw new ApiError('追加下载次数需为正整数', 400);
    }
    nextMaxDownloads = Math.min(999, Math.max(currentDownloads, nextMaxDownloads + body.addDownloads));
  }

  let nextExpiresAt = share.expires_at;
  if (body.expiresAt !== undefined && body.expiresAt !== null && body.expiresAt !== '') {
    const parsedIso = date(body.expiresAt, '过期时间', false)!;
    const parsedMs = Date.parse(parsedIso);
    if (parsedMs <= Date.now()) {
      throw new ApiError('新的过期时间必须晚于当前时刻', 400);
    }
    nextExpiresAt = new Date(parsedMs).toISOString();
  } else if (body.extendSeconds !== undefined && body.extendSeconds !== null) {
    if (
      typeof body.extendSeconds !== 'number' ||
      !Number.isFinite(body.extendSeconds) ||
      body.extendSeconds <= 0 ||
      body.extendSeconds > 365 * 86_400
    ) {
      throw new ApiError('延长有效期需为正数秒（最长 365 天）', 400);
    }
    const existingExpMs = Date.parse(share.expires_at);
    const baseMs = Math.max(Date.now(), Number.isFinite(existingExpMs) ? existingExpMs : Date.now());
    nextExpiresAt = new Date(baseMs + Math.round(body.extendSeconds * 1000)).toISOString();
  } else if (body.extendHours !== undefined && body.extendHours !== null) {
    if (
      typeof body.extendHours !== 'number' ||
      !Number.isFinite(body.extendHours) ||
      body.extendHours <= 0 ||
      body.extendHours > 8760
    ) {
      throw new ApiError('延长小时数需为 1～8760 之间的正数', 400);
    }
    const existingExpMs = Date.parse(share.expires_at);
    const baseMs = Math.max(Date.now(), Number.isFinite(existingExpMs) ? existingExpMs : Date.now());
    nextExpiresAt = new Date(baseMs + Math.round(body.extendHours * 3600_000)).toISOString();
  }

  const nextNote =
    body.note !== undefined ? text(body.note, '附言', 200, false) : share.note;

  let nextNotifyOnRedeem = Number(share.notify_on_redeem ?? 0);
  if (body.notifyOnRedeem !== undefined) {
    if (typeof body.notifyOnRedeem !== 'boolean') {
      throw new ApiError('notifyOnRedeem 必须为布尔值', 400);
    }
    nextNotifyOnRedeem = body.notifyOnRedeem ? 1 : 0;
  }

  const updateRes = await costEnv.DB.prepare(
    `UPDATE vault_shares
     SET max_downloads = ?,
         expires_at = ?,
         note = ?,
         notify_on_redeem = ?
     WHERE id = ?
       AND revoked_at IS NULL
       AND downloads <= ?`,
  )
    .bind(nextMaxDownloads, nextExpiresAt, nextNote, nextNotifyOnRedeem, shareId, nextMaxDownloads)
    .run();

  if ((updateRes.meta.changes ?? 0) === 0) {
    throw new ApiError('分享状态已变更或已被撤销，请刷新后重试', 409);
  }

  const updatedRow = await costEnv.DB.prepare(
    `SELECT s.*,
            f.name AS file_name,
            f.size AS file_size,
            f.mime AS file_mime,
            f.storage_backend AS file_storage_backend,
            f.owner_user_id AS file_owner_user_id,
            u.username AS owner_username,
            u.display_name AS owner_display_name
     FROM vault_shares s
     LEFT JOIN vault_files f ON f.id = s.file_id
     LEFT JOIN users u ON u.id = COALESCE(NULLIF(s.owner_user_id, ''), f.owner_user_id)
     WHERE s.id = ?
     LIMIT 1`,
  )
    .bind(shareId)
    .first<VaultShareJoinedRow>();

  const mapped = mapVaultShareRow(
    updatedRow ?? {
      ...share,
      max_downloads: nextMaxDownloads,
      expires_at: nextExpiresAt,
      note: nextNote,
      notify_on_redeem: nextNotifyOnRedeem,
    },
  );

  await writeAppLog(costEnv, {
    level: 'info',
    source: 'server',
    category: 'vault',
    message: `更新密匣分享设置：${shareId}`,
    path: `/api/vault/shares/${shareId}`,
    method: 'PATCH',
    status: 200,
    address: ctx.address,
    visitorId: ctx.visitorId,
    meta: {
      shareId,
      fileId: share.file_id,
      maxDownloads: nextMaxDownloads,
      expiresAt: nextExpiresAt,
      notifyOnRedeem: Boolean(nextNotifyOnRedeem),
    },
  });

  return c.json({ share: mapped });
});

vaultRoutes.post('/shares/:id/revoke', async (c) => {
  const ctx = c.get('cloudCtx');
  if (!isSiteAdmin(ctx)) {
    requireCloudUser(ctx);
  }

  const costEnv = c.get('costEnv');
  const shareId = id(c.req.param('id'));

  const share = await costEnv.DB.prepare(
    `SELECT s.*, f.owner_user_id AS file_owner_user_id
     FROM vault_shares s
     LEFT JOIN vault_files f ON f.id = s.file_id
     WHERE s.id = ?`,
  )
    .bind(shareId)
    .first<VaultShareRow & { file_owner_user_id?: string | null }>();
  if (!share) {
    throw new ApiError('分享记录不存在', 404);
  }

  const effectiveOwner = share.owner_user_id || share.file_owner_user_id || '';
  if (!isOwnerOrAdmin(ctx, effectiveOwner)) {
    throw new ApiError('无权撤销该分享记录', 403);
  }

  const revokedAt = share.revoked_at ?? new Date().toISOString();
  await costEnv.DB.prepare(
    'UPDATE vault_shares SET revoked_at = COALESCE(revoked_at, ?), prior_expires_at = COALESCE(prior_expires_at, expires_at) WHERE id=?',
  )
    .bind(revokedAt, shareId)
    .run();

  await writeAppLog(costEnv, {
    level: 'info',
    source: 'server',
    category: 'vault',
    message: `撤销密匣分享：${shareId}`,
    path: `/api/vault/shares/${shareId}/revoke`,
    method: 'POST',
    status: 200,
    address: ctx.address,
    visitorId: ctx.visitorId,
    meta: { shareId, fileId: share.file_id, revokedAt },
  });

  return c.json({ ok: true, id: shareId, revokedAt });
});
