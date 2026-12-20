import { Hono } from 'hono';
import { ApiError } from '../../shared/errors';
import { detectInAppBrowser } from '../../shared/in-app-browser';
import { CLOUD_MEDIA_LIMITS } from '../../shared/media-formats';
import type { VaultFileRecord, VaultShareSummary } from '../../shared/types';
import { date, id, object, passcode, text } from '../../shared/validators';
import { COST_LIMITS, MAX_PUT_BYTES } from '../middleware/cost-limits';
import { writeAppLog } from '../lib/app-logger';
import {
  countRateLimit,
  hmacHex,
  readBoundedJson,
  requireCloudAdmin,
  timingSafeEqualText,
} from '../middleware/security';
import type { AppBindings, AppVariables } from '../types';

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
};

type VaultTicketRow = {
  id: string;
  share_id: string;
  file_id: string;
  expires_at: string;
  visitor_id?: string;
};

const encoder = new TextEncoder();
const PASSCODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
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

function mapVaultFile(row: VaultFileRow): VaultFileRecord {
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
  };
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

class VaultHttpError extends ApiError {
  constructor(
    message: string,
    status: number,
    public code: string,
  ) {
    super(message, status);
  }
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

function isUniqueConstraintError(err: unknown): boolean {
  const msg = String(err ?? '').toLowerCase();
  return msg.includes('unique') || msg.includes('constraint failed');
}

async function listReceivedChunkIndices(
  db: D1Database,
  uploadId: string,
  legacyReceivedJson?: string,
): Promise<number[]> {
  const rows = await db
    .prepare('SELECT chunk_index FROM vault_upload_chunks WHERE upload_id=? AND byte_size>0 ORDER BY chunk_index ASC')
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
    db.prepare('SELECT start, count FROM security_limits WHERE key=?').bind(`vault:redeem:ip:${address}`),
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
  // - Concurrent duplicate requestId hits PRIMARY KEY conflict on vault_tickets BEFORE vault_shares updates.
  // - Any write failure to vault_tickets rolls back the entire transaction so downloads never leaks.
  // - Never deletes security_limits on success (S07).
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
    updated = (batchResults[2]?.results?.[0] as
      | { downloads: number; max_downloads: number }
      | undefined);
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

  return c.json(buildRedeemPayload(ticketId, ticketExpiresAt, remainingDownloads));
});

const MAX_LEGACY_HEAD_CHUNKS = 40;
const R2_DELETE_BATCH_SIZE = 500;

async function streamVaultFileResponse(
  c: {
    req: { method: string; query: (k: string) => string | undefined; header: (k: string) => string | undefined };
    json: (data: unknown, status?: number) => Response;
  },
  costEnv: AppBindings,
  fileRow: Pick<VaultFileRow, 'id' | 'name' | 'mime' | 'size' | 'r2_key' | 'chunk_count' | 'part_sizes_json'>,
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

  const parsedRange = parseSingleByteRange(c.req.header('range'), totalSize);
  if (parsedRange === 'invalid') {
    headers.set('Content-Range', `bytes */${totalSize}`);
    return new Response(null, { status: 416, headers });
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

  // Multi-chunk streaming assembly across vault/{fileId}/part-0..N-1
  const partKeys = Array.from({ length: chunkCount }, (_, i) => `vault/${fileRow.id}/part-${i}`);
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

  // Rate limit per visitor + IP to deter leaked-ticket R2 egress amplification while allowing
  // normal video seeking / multi-Range downloads.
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

vaultRoutes.on(['GET', 'HEAD'], '/files/:id/download', async (c) => {
  requireCloudAdmin(c.get('cloudCtx'));

  const fileId = c.req.param('id').trim();
  const costEnv = c.get('costEnv');

  const fileRow = await costEnv.DB.prepare(
    'SELECT id, name, mime, size, sha256, r2_key, chunk_count, part_sizes_json FROM vault_files WHERE id = ?',
  )
    .bind(fileId)
    .first<VaultFileRow>();

  if (!fileRow) {
    return c.json({ error: '密匣文件不存在' }, 404);
  }

  return streamVaultFileResponse(c, costEnv, fileRow, 'private, no-store');
});

vaultRoutes.post('/uploads/init', async (c) => {
  requireCloudAdmin(c.get('cloudCtx'));
  const costEnv = c.get('costEnv');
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

  // Resumable upload: reuse recent incomplete session matching exact file fingerprint
  const resumeCutoff = new Date(Date.now() - 24 * 3600_000).toISOString();
  const existingUpload = await costEnv.DB.prepare(
    `SELECT * FROM vault_uploads
     WHERE state = 'uploading' AND name = ? AND size = ? AND sha256 = ? AND total_chunks = ? AND updated_at > ?
     ORDER BY updated_at DESC LIMIT 1`,
  )
    .bind(name, size, sha256, totalChunks, resumeCutoff)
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
      },
      200,
    );
  }

  // Non-poisoning lifetime upload budget pre-check before touching R2 or counters
  const usageRow = await costEnv.DB.prepare('SELECT value FROM usage_limits WHERE key=?')
    .bind('r2-upload-bytes:lifetime')
    .first<{ value: number }>();
  const currentUploadBytes = Number(usageRow?.value ?? 0);
  if (currentUploadBytes + size > COST_LIMITS.uploadBytes) {
    throw new ApiError('累计上传容量已接近或达到 2 GiB 免费限额，本次初始化已拒绝', 507);
  }

  const uploadId = `vu_${randomHex(12)}`;
  const fileId = `vf_${randomHex(12)}`;
  const now = new Date().toISOString();

  await costEnv.DB.prepare(
    `INSERT INTO vault_uploads (id, file_id, name, mime, size, sha256, total_chunks, received_chunks, state, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, '[]', 'uploading', ?, ?)`,
  )
    .bind(uploadId, fileId, name, mime, size, sha256, totalChunks, now, now)
    .run();

  return c.json(
    {
      uploadId,
      fileId,
      chunkSize: CLOUD_MEDIA_LIMITS.maxChunkBytes,
      resumed: false,
      receivedChunks: [],
    },
    200,
  );
});

vaultRoutes.put('/uploads/:uploadId/chunk', async (c) => {
  requireCloudAdmin(c.get('cloudCtx'));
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

  const partKey = `vault/${upload.file_id}/part-${chunkIndex}`;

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
  ).bind(uploadId, chunkIndex, reservation, Date.now(), uploadId).run();
  if (!claim.meta.changes) throw new ApiError('分片正在写入或上传会话已结束', 409);

  try {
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
  } catch (error) {
    await costEnv.DB.prepare(
      'DELETE FROM vault_upload_chunks WHERE upload_id=? AND chunk_index=? AND byte_size=0 AND sha256=?',
    ).bind(uploadId, chunkIndex, reservation).run();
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
});

vaultRoutes.post('/uploads/:uploadId/complete', async (c) => {
  const ctx = c.get('cloudCtx');
  requireCloudAdmin(ctx);
  const costEnv = c.get('costEnv');
  const uploadId = id(c.req.param('uploadId'));

  const upload = await costEnv.DB.prepare('SELECT * FROM vault_uploads WHERE id=?')
    .bind(uploadId)
    .first<VaultUploadRow>();
  if (!upload) {
    throw new ApiError('上传会话不存在', 404);
  }
  if (upload.state !== 'uploading') {
    throw new ApiError('上传会话已结束或已取消', 409);
  }

  // Atomically claim exclusive transition uploading -> completing BEFORE reading vault_upload_chunks
  // so concurrent chunk uploads or aborts cannot mutate receipts during verification (eliminates TOCTOU).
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

    const r2Key = `vault/${upload.file_id}/part-0`;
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
    };

    await costEnv.DB.batch([
      costEnv.DB.prepare(
        `INSERT INTO vault_files (id, name, mime, size, sha256, r2_key, chunk_count, visibility, created_at, part_sizes_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'private', ?, ?)`,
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
      ),
      costEnv.DB.prepare(
        "UPDATE vault_uploads SET state='completed', received_chunks=?, updated_at=? WHERE id=? AND state='completing'",
      ).bind(
        JSON.stringify(Array.from({ length: totalChunks }, (_, idx) => idx)),
        now,
        uploadId,
      ),
      costEnv.DB.prepare('DELETE FROM vault_upload_chunks WHERE upload_id=?').bind(uploadId),
    ]);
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
    meta: { fileId: fileRecord.id, size: fileRecord.size, chunks: totalChunks },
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
  requireCloudAdmin(ctx);
  const costEnv = c.get('costEnv');
  const uploadId = id(c.req.param('uploadId'));

  const upload = await costEnv.DB.prepare('SELECT * FROM vault_uploads WHERE id=?')
    .bind(uploadId)
    .first<VaultUploadRow>();
  if (!upload) {
    throw new ApiError('上传会话不存在', 404);
  }

  // R01: Atomically claim abort ONLY while state='uploading' so abort NEVER deletes parts of a completed file
  const abortRes = await costEnv.DB.prepare(
    "UPDATE vault_uploads SET state='aborted', updated_at=? WHERE id=? AND state='uploading'",
  )
    .bind(new Date().toISOString(), uploadId)
    .run();

  if ((abortRes.meta.changes ?? 0) > 0) {
    const received = await listReceivedChunkIndices(
      costEnv.DB,
      uploadId,
      upload.received_chunks,
    );
    if (received.length > 0) {
      const keys = received.map((idx) => `vault/${upload.file_id}/part-${idx}`);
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
            path: `/api/vault/uploads/${uploadId}`,
            method: 'DELETE',
            status: 200,
            address: ctx.address,
            visitorId: ctx.visitorId,
            meta: {
              uploadId,
              fileId: upload.file_id,
              batchSize: batch.length,
              error: err instanceof Error ? err.message : String(err),
            },
          });
        }
      }
    }
    await costEnv.DB.prepare('DELETE FROM vault_upload_chunks WHERE upload_id=?')
      .bind(uploadId)
      .run()
      .catch(() => {});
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

vaultRoutes.get('/shares', async (c) => {
  requireCloudAdmin(c.get('cloudCtx'));
  const db = c.get('costEnv').DB;

  const [shareRows, fileRows] = await Promise.all([
    db
      .prepare(
        `SELECT s.*, f.name AS file_name, f.size AS file_size, f.mime AS file_mime
         FROM vault_shares s
         LEFT JOIN vault_files f ON f.id = s.file_id
         ORDER BY s.rowid DESC`,
      )
      .all<VaultShareRow & { file_name: string | null; file_size: number | null; file_mime: string | null }>(),
    db.prepare('SELECT * FROM vault_files ORDER BY created_at DESC, rowid DESC').all<VaultFileRow>(),
  ]);

  const shares: VaultShareSummary[] = shareRows.results.map((r) => ({
    id: r.id,
    fileId: r.file_id,
    fileName: r.file_name ?? '已移入回收站文件',
    fileSize: Number(r.file_size ?? 0),
    fileMime: r.file_mime ?? 'application/octet-stream',
    note: r.note,
    maxDownloads: Number(r.max_downloads),
    downloads: Number(r.downloads),
    expiresAt: r.expires_at,
    createdAt: r.created_at,
    revokedAt: r.revoked_at,
  }));

  return c.json({
    shares,
    files: fileRows.results.map(mapVaultFile),
  });
});

vaultRoutes.post('/shares', async (c) => {
  const ctx = c.get('cloudCtx');
  requireCloudAdmin(ctx);
  const costEnv = c.get('costEnv');
  const body = object(await readBoundedJson(c.req.raw, 8192));

  const fileId = id(body.fileId);
  const fileRow = await costEnv.DB.prepare('SELECT * FROM vault_files WHERE id=?')
    .bind(fileId)
    .first<VaultFileRow>();
  if (!fileRow) {
    throw new ApiError('要分享的密匣文件不存在', 404);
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
  } else {
    const expiresIn = body.expiresIn !== undefined ? body.expiresIn : 86_400;
    if (typeof expiresIn !== 'number' || !Number.isFinite(expiresIn) || expiresIn <= 0 || expiresIn > 365 * 86_400) {
      throw new ApiError('分享有效期必须为正数秒（最长 365 天）', 400);
    }
    expiresAt = new Date(Date.now() + Math.round(expiresIn * 1000)).toISOString();
  }

  const hasCustomPasscode =
    body.passcode !== undefined && body.passcode !== null && String(body.passcode).trim() !== '';
  const note = body.note !== undefined ? text(body.note, '附言', 200, false) : '';

  const shareId = `vs_${randomHex(12)}`;
  const createdAt = new Date().toISOString();
  const maxAttempts = hasCustomPasscode ? 1 : 12;
  let issuedPasscode = '';

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const rawCode = hasCustomPasscode ? passcode(body.passcode) : generatePasscode();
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
          `INSERT INTO vault_shares (id, file_id, passcode_hash, passcode_salt, passcode_lookup, note, max_downloads, downloads, expires_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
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
    meta: { shareId, fileId, maxDownloads, expiresAt },
  });

  return c.json({ share: summary, passcode: issuedPasscode }, 201);
});

vaultRoutes.post('/shares/:id/revoke', async (c) => {
  const ctx = c.get('cloudCtx');
  requireCloudAdmin(ctx);
  const costEnv = c.get('costEnv');
  const shareId = id(c.req.param('id'));

  const share = await costEnv.DB.prepare('SELECT * FROM vault_shares WHERE id=?')
    .bind(shareId)
    .first<VaultShareRow>();
  if (!share) {
    throw new ApiError('分享记录不存在', 404);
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
