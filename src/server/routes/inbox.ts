import { Hono, type Context } from 'hono';
import { ApiError } from '../../shared/errors';
import { CLOUD_MEDIA_LIMITS } from '../../shared/media-formats';
import type { Media } from '../../shared/types';
import type { InboxInviteRecord, InboxSubmissionRecord } from '../../shared/v70-contracts';
import { id } from '../../shared/validators';
import { writeAppLog } from '../lib/app-logger';
import {
  bumpLibraryVersion,
  emitUserNotification,
  isOwnerOrAdmin,
  isSiteAdmin,
} from '../lib/authz';
import {
  assertMemberR2Prefix,
  enforceMemberApiQuota,
  getEffectiveMemberQuota,
  MAX_PUT_BYTES,
  releaseMemberNetStorage,
  reserveMemberUploadQuota,
} from '../middleware/cost-limits';
import {
  countRateLimit,
  hmacHex,
  readBoundedJson,
  requireCloudUser,
  timingSafeEqualText,
} from '../middleware/security';
import type { AppBindings, AppVariables, CloudContext } from '../types';

export const inboxRoutes = new Hono<{ Bindings: AppBindings; Variables: AppVariables }>();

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

const MAX_INBOX_MULTIPART_BYTES = CLOUD_MEDIA_LIMITS.maxBatchBytes + 256 * 1024;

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

const MIB = 1024 * 1024;
const MAX_INBOX_FILES = 20;
const MAX_INBOX_BYTES = 80 * MIB;
const DEFAULT_INBOX_FILES = 10;
const DEFAULT_INBOX_BYTES = 50 * MIB;
const DEFAULT_INBOX_TTL_HOURS = 72;
const MAX_INBOX_TTL_HOURS = 30 * 24;
const TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;
const SAFE_MIME_RE =
  /^[a-zA-Z0-9!#$&^_.+-]+\/[a-zA-Z0-9!#$&^_.+-]+(?:\s*;\s*[a-zA-Z0-9!#$&^_.+-]+=(?:[a-zA-Z0-9!#$&^_.+-]+|"[^"\r\n\\]*"))*$/;

type InboxInviteRow = {
  id: string;
  owner_user_id: string;
  target_user_id: string;
  title: string;
  token_hash: string;
  token_salt: string;
  token_lookup: string;
  max_files: number;
  max_bytes: number;
  used_files: number;
  used_bytes: number;
  expires_at: string;
  revoked_at: string | null;
  created_at: string;
};

type InboxSubmissionRow = {
  id: string;
  invite_id: string;
  submitter_user_id: string;
  submitter_label: string;
  file_name: string;
  mime: string;
  byte_size: number;
  sha256: string;
  r2_key: string;
  state: 'pending' | 'accepted' | 'rejected';
  reviewed_at: string | null;
  reviewed_by: string;
  created_at: string;
};

const toHex = (value: ArrayBuffer | Uint8Array): string =>
  [...new Uint8Array(value)].map((v) => v.toString(16).padStart(2, '0')).join('');

const randomTokenHex = (bytes = 24): string => toHex(crypto.getRandomValues(new Uint8Array(bytes)));

async function sha256BytesHex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return toHex(await crypto.subtle.digest('SHA-256', copy));
}

function sanitizeText(raw: unknown, label: string, minLen: number, maxLen: number): string {
  if (typeof raw !== 'string') {
    throw new ApiError(`${label}格式无效`, 400);
  }
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const len = [...cleaned].length;
  if (len < minLen || len > maxLen) {
    throw new ApiError(
      minLen === 0 ? `${label}不能超过 ${maxLen} 字` : `${label}需为 ${minLen}～${maxLen} 字`,
      400,
    );
  }
  return cleaned;
}

function sanitizeFileName(raw: string): string {
  const base = raw.split(/[/\\]/).pop() || 'upload.bin';
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_')
    .trim()
    .slice(0, 180);
  return cleaned || 'upload.bin';
}

function sanitizeMime(raw: string | null | undefined): string {
  const candidate = (raw || '').trim();
  if (!candidate || candidate.length > 120 || !/^[\x20-\x7e]+$/.test(candidate)) {
    return 'application/octet-stream';
  }
  if (!SAFE_MIME_RE.test(candidate)) {
    return 'application/octet-stream';
  }
  return candidate;
}

function requireInboxActor(ctx: CloudContext): { ownerUserId: string; isAdmin: boolean } {
  if (ctx.user) {
    requireCloudUser(ctx);
    return { ownerUserId: ctx.user.id, isAdmin: isSiteAdmin(ctx) };
  }
  if (isSiteAdmin(ctx)) {
    return { ownerUserId: '', isAdmin: true };
  }
  throw new ApiError('请先登录账号', 401);
}

function mapInviteRow(row: InboxInviteRow): InboxInviteRecord {
  return {
    id: row.id,
    ownerUserId: row.owner_user_id,
    targetUserId: row.target_user_id,
    title: row.title,
    maxFiles: Number(row.max_files),
    maxBytes: Number(row.max_bytes),
    usedFiles: Number(row.used_files),
    usedBytes: Number(row.used_bytes),
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at ?? null,
    createdAt: row.created_at,
  };
}

function mapSubmissionRow(row: InboxSubmissionRow): InboxSubmissionRecord {
  return {
    id: row.id,
    inviteId: row.invite_id,
    submitterUserId: row.submitter_user_id,
    submitterLabel: row.submitter_label,
    fileName: row.file_name,
    mime: row.mime,
    byteSize: Number(row.byte_size),
    sha256: row.sha256,
    state: row.state,
    reviewedAt: row.reviewed_at ?? null,
    createdAt: row.created_at,
  };
}

async function resolvePublicInvite(
  env: Pick<AppBindings, 'DB' | 'SESSION_SECRET'>,
  ctx: CloudContext,
  rawToken: string,
): Promise<InboxInviteRow> {
  const token = rawToken.trim();
  if (!TOKEN_RE.test(token)) {
    throw new ApiError('收件邀请链接无效', 404);
  }
  const lookup = await hmacHex(env.SESSION_SECRET, `inbox-token-lookup:${token}`);
  const row = await env.DB.prepare('SELECT * FROM inbox_invites WHERE token_lookup = ? LIMIT 1')
    .bind(lookup)
    .first<InboxInviteRow>();
  if (!row) {
    throw new ApiError('收件邀请链接无效', 404);
  }

  const computedHash = await hmacHex(
    env.SESSION_SECRET,
    `inbox-token-hash:${row.token_salt}:${token}`,
  );
  if (!(await timingSafeEqualText(computedHash, row.token_hash))) {
    throw new ApiError('收件邀请链接无效', 404);
  }

  if (row.revoked_at !== null) {
    throw new ApiError('该收件邀请已被撤销', 410);
  }
  if (Date.parse(row.expires_at) <= Date.now()) {
    throw new ApiError('该收件邀请已过期', 410);
  }
  if (
    row.target_user_id &&
    row.target_user_id !== (ctx.user?.id ?? '') &&
    !isOwnerOrAdmin(ctx, row.owner_user_id)
  ) {
    throw new ApiError('该收件邀请仅限指定成员访问', 403);
  }

  return row;
}

async function resolveInboxQuotaPayer(
  db: D1Database,
  ownerUserId: string,
  submitterUserId: string,
  submitterIsAdmin: boolean,
): Promise<{ userId: string; isAdmin: boolean }> {
  if (ownerUserId) {
    const ownerQuota = await getEffectiveMemberQuota(db, ownerUserId);
    if (!ownerQuota.isAdmin) {
      return { userId: ownerUserId, isAdmin: false };
    }
  }
  if (submitterUserId && !submitterIsAdmin) {
    const submitterQuota = await getEffectiveMemberQuota(db, submitterUserId);
    if (!submitterQuota.isAdmin) {
      return { userId: submitterUserId, isAdmin: false };
    }
  }
  return { userId: '', isAdmin: true };
}

const MIME_EXT_MAP: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
  'application/pdf': 'pdf',
};

function inferSafeExt(fileName: string, mime: string): string {
  const dotIdx = fileName.lastIndexOf('.');
  if (dotIdx > 0 && dotIdx < fileName.length - 1) {
    const rawExt = fileName.slice(dotIdx + 1).toLowerCase();
    if (/^[a-z0-9]{1,8}$/.test(rawExt)) {
      return rawExt;
    }
  }
  const baseMime = mime.split(';')[0]?.trim().toLowerCase() ?? '';
  return MIME_EXT_MAP[baseMime] ?? 'bin';
}

function inferMediaKind(mime: string): Media['kind'] {
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  return 'file';
}

// ---------- Owner / Admin Management ----------

inboxRoutes.get('/api/inbox/invites', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const actor = requireInboxActor(ctx);

  const rows = actor.isAdmin
    ? await costEnv.DB.prepare('SELECT * FROM inbox_invites ORDER BY created_at DESC LIMIT 100').all<InboxInviteRow>()
    : await costEnv.DB.prepare(
        'SELECT * FROM inbox_invites WHERE owner_user_id = ? ORDER BY created_at DESC LIMIT 100',
      )
        .bind(actor.ownerUserId)
        .all<InboxInviteRow>();

  return c.json({ invites: rows.results.map(mapInviteRow) });
});

inboxRoutes.post('/api/inbox/invites', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const actor = requireInboxActor(ctx);

  const limited = await Promise.all([
    countRateLimit(costEnv, `inbox:create:u:${actor.ownerUserId || 'admin'}`, 15 * 60_000, 20),
    countRateLimit(costEnv, `inbox:create:ip:${ctx.address}`, 15 * 60_000, 40),
  ]);
  if (limited.some(Boolean)) {
    throw new ApiError('创建收件邀请过于频繁，请稍后再试', 429);
  }
  await enforceMemberApiQuota(costEnv, actor.ownerUserId, { isAdmin: actor.isAdmin });

  const body = await readBoundedJson(c.req.raw);
  const title = sanitizeText(body.title, '收件箱标题', 1, 80);

  let targetUserId = '';
  if (body.targetUserId !== undefined && body.targetUserId !== null && body.targetUserId !== '') {
    targetUserId = id(body.targetUserId);
    const targetExists = await costEnv.DB.prepare(
      "SELECT id FROM users WHERE id = ? AND status = 'active' LIMIT 1",
    )
      .bind(targetUserId)
      .first<{ id: string }>();
    if (!targetExists) {
      throw new ApiError('指定的收件对象用户不存在', 404);
    }
  }

  const rawMaxFiles = body.maxFiles === undefined ? DEFAULT_INBOX_FILES : Number(body.maxFiles);
  if (!Number.isSafeInteger(rawMaxFiles) || rawMaxFiles < 1 || rawMaxFiles > MAX_INBOX_FILES) {
    throw new ApiError(`文件数量上限需在 1～${MAX_INBOX_FILES} 之间`, 400);
  }

  const rawMaxBytes = body.maxBytes === undefined ? DEFAULT_INBOX_BYTES : Number(body.maxBytes);
  if (!Number.isSafeInteger(rawMaxBytes) || rawMaxBytes < 1 || rawMaxBytes > MAX_INBOX_BYTES) {
    throw new ApiError('收件箱容量上限不能超过 80 MiB', 400);
  }

  const nowMs = Date.now();
  let expiresAtMs = nowMs + DEFAULT_INBOX_TTL_HOURS * 3600_000;
  if (body.expiresInHours !== undefined) {
    const hrs = Number(body.expiresInHours);
    if (!Number.isFinite(hrs) || hrs < 1 || hrs > MAX_INBOX_TTL_HOURS) {
      throw new ApiError(`有效期需在 1～${MAX_INBOX_TTL_HOURS} 小时之间`, 400);
    }
    expiresAtMs = nowMs + Math.round(hrs * 3600_000);
  } else if (typeof body.expiresAt === 'string' && body.expiresAt.trim()) {
    const parsed = Date.parse(body.expiresAt);
    if (!Number.isFinite(parsed) || parsed <= nowMs + 60_000 || parsed > nowMs + MAX_INBOX_TTL_HOURS * 3600_000) {
      throw new ApiError('无效的过期时间', 400);
    }
    expiresAtMs = parsed;
  }

  const inviteId = `inb_${randomTokenHex(10)}`;
  const token = randomTokenHex(24);
  const tokenSalt = randomTokenHex(16);
  const [tokenLookup, tokenHash] = await Promise.all([
    hmacHex(costEnv.SESSION_SECRET, `inbox-token-lookup:${token}`),
    hmacHex(costEnv.SESSION_SECRET, `inbox-token-hash:${tokenSalt}:${token}`),
  ]);
  const createdAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(expiresAtMs).toISOString();

  await costEnv.DB.prepare(
    `INSERT INTO inbox_invites
       (id, owner_user_id, target_user_id, title, token_hash, token_salt, token_lookup,
        max_files, max_bytes, used_files, used_bytes, expires_at, revoked_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, NULL, ?)`,
  )
    .bind(
      inviteId,
      actor.ownerUserId,
      targetUserId,
      title,
      tokenHash,
      tokenSalt,
      tokenLookup,
      rawMaxFiles,
      rawMaxBytes,
      expiresAt,
      createdAt,
    )
    .run();

  const invite: InboxInviteRecord = {
    id: inviteId,
    ownerUserId: actor.ownerUserId,
    targetUserId,
    title,
    maxFiles: rawMaxFiles,
    maxBytes: rawMaxBytes,
    usedFiles: 0,
    usedBytes: 0,
    expiresAt,
    revokedAt: null,
    createdAt,
  };

  return c.json(
    {
      invite,
      token,
      submitUrl: `/inbox/${token}`,
    },
    201,
  );
});

inboxRoutes.post('/api/inbox/invites/:id/revoke', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const actor = requireInboxActor(ctx);
  await enforceMemberApiQuota(costEnv, actor.ownerUserId, { isAdmin: actor.isAdmin });

  const inviteId = id(c.req.param('id'));
  const invite = await costEnv.DB.prepare('SELECT * FROM inbox_invites WHERE id = ? LIMIT 1')
    .bind(inviteId)
    .first<InboxInviteRow>();

  if (!invite || !isOwnerOrAdmin(ctx, invite.owner_user_id)) {
    throw new ApiError('收件邀请不存在或无权操作', 404);
  }

  const revokedAt = invite.revoked_at ?? new Date().toISOString();
  if (!invite.revoked_at) {
    await costEnv.DB.prepare(
      'UPDATE inbox_invites SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?',
    )
      .bind(revokedAt, inviteId)
      .run();
  }

  return c.json({ ok: true, id: inviteId, revokedAt });
});

inboxRoutes.get('/api/inbox/invites/:id/submissions', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  requireInboxActor(ctx);

  const inviteId = id(c.req.param('id'));
  const invite = await costEnv.DB.prepare('SELECT * FROM inbox_invites WHERE id = ? LIMIT 1')
    .bind(inviteId)
    .first<InboxInviteRow>();

  if (!invite || !isOwnerOrAdmin(ctx, invite.owner_user_id)) {
    throw new ApiError('收件邀请不存在或无权查看投稿列表', 403);
  }

  const rows = await costEnv.DB.prepare(
    'SELECT * FROM inbox_submissions WHERE invite_id = ? ORDER BY created_at DESC LIMIT 200',
  )
    .bind(inviteId)
    .all<InboxSubmissionRow>();

  return c.json({
    invite: mapInviteRow(invite),
    submissions: rows.results.map(mapSubmissionRow),
  });
});

inboxRoutes.post('/api/inbox/submissions/:id/review', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const actor = requireInboxActor(ctx);
  await enforceMemberApiQuota(costEnv, actor.ownerUserId, { isAdmin: actor.isAdmin });

  const submissionId = id(c.req.param('id'));
  const body = await readBoundedJson(c.req.raw);
  if (body.decision !== 'accept' && body.decision !== 'reject') {
    throw new ApiError('无效的审核操作，请传入 accept 或 reject', 400);
  }
  const decision = body.decision;

  const submission = await costEnv.DB.prepare(
    'SELECT * FROM inbox_submissions WHERE id = ? LIMIT 1',
  )
    .bind(submissionId)
    .first<InboxSubmissionRow>();
  if (!submission) {
    throw new ApiError('投稿记录不存在', 404);
  }

  const invite = await costEnv.DB.prepare('SELECT * FROM inbox_invites WHERE id = ? LIMIT 1')
    .bind(submission.invite_id)
    .first<InboxInviteRow>();
  if (!invite || !isOwnerOrAdmin(ctx, invite.owner_user_id)) {
    throw new ApiError('无权审核该投稿', 403);
  }
  if (submission.state !== 'pending') {
    throw new ApiError('该投稿已完成审核，无法重复操作', 409);
  }

  const reviewedAt = new Date().toISOString();
  const reviewedBy = actor.ownerUserId || 'admin';
  const nextState: 'accepted' | 'rejected' = decision === 'accept' ? 'accepted' : 'rejected';

  if (decision === 'reject') {
    const transition = await costEnv.DB.prepare(
      `UPDATE inbox_submissions
       SET state = ?, reviewed_at = ?, reviewed_by = ?
       WHERE id = ? AND state = 'pending'`,
    )
      .bind(nextState, reviewedAt, reviewedBy, submissionId)
      .run();

    if (Number(transition.meta.changes ?? 0) === 0) {
      throw new ApiError('该投稿状态已变更，请刷新后重试', 409);
    }

    const updatedSubmission: InboxSubmissionRecord = {
      ...mapSubmissionRow(submission),
      state: nextState,
      reviewedAt,
    };

    await costEnv.MEDIA.delete(submission.r2_key);
    const payer = await resolveInboxQuotaPayer(
      costEnv.DB,
      invite.owner_user_id,
      submission.submitter_user_id,
      false,
    );
    if (!payer.isAdmin && payer.userId) {
      try {
        await releaseMemberNetStorage(costEnv, payer.userId, Number(submission.byte_size));
      } catch (releaseErr) {
        await writeAppLog(
          costEnv,
          {
            level: 'error',
            source: 'server',
            category: 'inbox',
            message: 'Failed to release member storage quota on inbox rejection',
            path: c.req.path,
            method: c.req.method,
            status: 200,
            visitorId: ctx.visitorId,
            address: ctx.address,
            meta: {
              submissionId,
              payerUserId: payer.userId,
              byteSize: Number(submission.byte_size),
              error: releaseErr instanceof Error ? releaseErr.message : String(releaseErr),
            },
          },
          getWaitUntilSafe(c),
        );
      }
    }
    return c.json({ ok: true, decision, submission: updatedSubmission });
  }

  // Accepted: verify the staging object still exists in R2 BEFORE transitioning state
  const stagedObject = await costEnv.MEDIA.get(submission.r2_key);
  if (!stagedObject) {
    throw new ApiError('投稿原文件不存在或已失效，无法入库', 404);
  }
  const stagedBytes = new Uint8Array(await stagedObject.arrayBuffer());

  const ownerIsAdmin =
    invite.owner_user_id === ''
      ? true
      : (await getEffectiveMemberQuota(costEnv.DB, invite.owner_user_id)).isAdmin;

  const mediaId = `med_${randomTokenHex(10)}`;
  const ext = inferSafeExt(submission.file_name, submission.mime);
  const promotedKey = ownerIsAdmin
    ? `atlas/${mediaId}/original.${ext}`
    : assertMemberR2Prefix(
        invite.owner_user_id,
        `users/${invite.owner_user_id}/media/${mediaId}/original.${ext}`,
        'user_media',
      );

  const transition = await costEnv.DB.prepare(
    `UPDATE inbox_submissions
     SET state = ?, reviewed_at = ?, reviewed_by = ?
     WHERE id = ? AND state = 'pending'`,
  )
    .bind(nextState, reviewedAt, reviewedBy, submissionId)
    .run();

  if (Number(transition.meta.changes ?? 0) === 0) {
    throw new ApiError('该投稿状态已变更，请刷新后重试', 409);
  }

  const updatedSubmission: InboxSubmissionRecord = {
    ...mapSubmissionRow(submission),
    state: nextState,
    reviewedAt,
  };

  // Accepted: promote object into owner's library R2 namespace and register into `media`
  const mediaRecord: Media = {
    id: mediaId,
    hash: submission.sha256 || undefined,
    name: submission.file_name,
    url: `/api/files/${mediaId}?variant=original`,
    thumbnail: `/api/files/${mediaId}?variant=thumbnail`,
    preview: `/api/files/${mediaId}?variant=preview`,
    width: 1200,
    height: 800,
    kind: inferMediaKind(submission.mime),
    mime: submission.mime,
    size: Number(submission.byte_size),
    takenAt: null,
    lat: null,
    lng: null,
    confirmed: true,
    caption: submission.submitter_label
      ? `收件箱投稿 · ${submission.submitter_label}`
      : '收件箱投稿',
  };

  let promotedWritten = false;
  try {
    await costEnv.MEDIA.put(promotedKey, stagedBytes, {
      httpMetadata: {
        contentType: stagedObject.httpMetadata?.contentType || submission.mime,
      },
      customMetadata: {
        inviteId: invite.id,
        submissionId: submission.id,
        sha256: submission.sha256,
      },
    });
    promotedWritten = true;

    await costEnv.DB.prepare(
      `INSERT INTO media (id, data, original, thumbnail, preview, hash, owner_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        mediaId,
        JSON.stringify(mediaRecord),
        promotedKey,
        promotedKey,
        promotedKey,
        submission.sha256 || null,
        invite.owner_user_id,
      )
      .run();
  } catch (err) {
    if (promotedWritten) {
      await costEnv.MEDIA.delete(promotedKey).catch(() => {});
    }
    await costEnv.DB.prepare(
      `UPDATE inbox_submissions
       SET state = 'pending', reviewed_at = NULL, reviewed_by = ''
       WHERE id = ? AND state = 'accepted'`,
    )
      .bind(submissionId)
      .run()
      .catch(() => {});
    throw err;
  }

  // Delete staging `inbox/` object once promoted object + media row are durably stored
  await costEnv.MEDIA.delete(submission.r2_key).catch(async (delErr) => {
    await writeAppLog(
      costEnv,
      {
        level: 'error',
        source: 'server',
        category: 'inbox',
        message: 'Failed to delete staging R2 object after inbox acceptance',
        path: c.req.path,
        method: c.req.method,
        status: 200,
        visitorId: ctx.visitorId,
        address: ctx.address,
        meta: {
          submissionId,
          r2Key: submission.r2_key,
          error: delErr instanceof Error ? delErr.message : String(delErr),
        },
      },
      getWaitUntilSafe(c),
    );
  });

  // P1-27: When a non-admin member's submission is accepted into an admin library,
  // storage ownership transfers to the admin library — release the submitter's reserved net-bytes!
  if (ownerIsAdmin && submission.submitter_user_id) {
    try {
      const submitterQuota = await getEffectiveMemberQuota(
        costEnv.DB,
        submission.submitter_user_id,
      );
      if (!submitterQuota.isAdmin) {
        await releaseMemberNetStorage(
          costEnv,
          submission.submitter_user_id,
          Number(submission.byte_size),
        );
      }
    } catch (releaseErr) {
      await writeAppLog(
        costEnv,
        {
          level: 'error',
          source: 'server',
          category: 'inbox',
          message: 'Failed to release submitter net-bytes after admin accepted inbox submission',
          path: c.req.path,
          method: c.req.method,
          status: 200,
          visitorId: ctx.visitorId,
          address: ctx.address,
          meta: {
            submissionId,
            submitterUserId: submission.submitter_user_id,
            byteSize: Number(submission.byte_size),
            error: releaseErr instanceof Error ? releaseErr.message : String(releaseErr),
          },
        },
        getWaitUntilSafe(c),
      );
    }
  }

  await bumpLibraryVersion(costEnv.DB);

  return c.json({
    ok: true,
    decision,
    submission: updatedSubmission,
    mediaId,
  });
});

// ---------- Public / Invited Submitter Endpoints ----------

inboxRoutes.get('/api/inbox/public/:token', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');

  const limited = await Promise.all([
    countRateLimit(costEnv, `inbox:pub:v:${ctx.visitorId}`, 10 * 60_000, 60),
    countRateLimit(costEnv, `inbox:pub:ip:${ctx.address}`, 10 * 60_000, 120),
  ]);
  if (limited.some(Boolean)) {
    throw new ApiError('访问过于频繁，请稍后再试', 429);
  }

  const invite = await resolvePublicInvite(costEnv, ctx, c.req.param('token'));

  // Strictly return safe invite metadata ONLY — zero submissions!
  return c.json({
    invite: {
      id: invite.id,
      title: invite.title,
      maxFiles: Number(invite.max_files),
      maxBytes: Number(invite.max_bytes),
      usedFiles: Number(invite.used_files),
      usedBytes: Number(invite.used_bytes),
      remainingFiles: Math.max(0, Number(invite.max_files) - Number(invite.used_files)),
      remainingBytes: Math.max(0, Number(invite.max_bytes) - Number(invite.used_bytes)),
      expiresAt: invite.expires_at,
    },
  });
});

inboxRoutes.post('/api/inbox/public/:token/upload', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');

  const limited = await Promise.all([
    countRateLimit(costEnv, `inbox:up:v:${ctx.visitorId}`, 15 * 60_000, 30),
    countRateLimit(costEnv, `inbox:up:ip:${ctx.address}`, 15 * 60_000, 60),
  ]);
  if (limited.some(Boolean)) {
    throw new ApiError('上传过于频繁，请稍后再试', 429);
  }

  const invite = await resolvePublicInvite(costEnv, ctx, c.req.param('token'));

  const contentType = c.req.header('content-type') || '';
  if (!contentType.toLowerCase().includes('multipart/form-data')) {
    throw new ApiError('投稿上传必须使用 multipart/form-data', 415);
  }

  // P1-21: Pre-check Content-Length & enforce bounded streaming read BEFORE formData() parsing
  let form: FormData;
  try {
    form = await readBoundedFormData(c.req.raw, MAX_INBOX_MULTIPART_BYTES);
  } catch (err) {
    if (err instanceof ApiError && err.status === 413) {
      await writeAppLog(
        costEnv,
        {
          level: 'warn',
          source: 'server',
          category: 'inbox',
          message: 'Rejected oversized inbox multipart upload (413)',
          path: c.req.path,
          method: c.req.method,
          status: 413,
          visitorId: ctx.visitorId,
          address: ctx.address,
          meta: {
            inviteId: invite.id,
            contentLength: c.req.header('content-length') || null,
            maxBytes: MAX_INBOX_MULTIPART_BYTES,
          },
        },
        getWaitUntilSafe(c),
      );
    }
    throw err;
  }

  // P1-21: Accumulate total uploaded File bytes across all multipart fields against maxBatchBytes
  let cumulativeUploadBytes = 0;
  for (const [, value] of form.entries()) {
    if (value instanceof File) {
      cumulativeUploadBytes += value.size;
      if (cumulativeUploadBytes > CLOUD_MEDIA_LIMITS.maxBatchBytes) {
        await writeAppLog(
          costEnv,
          {
            level: 'warn',
            source: 'server',
            category: 'inbox',
            message: 'Rejected inbox upload exceeding CLOUD_MEDIA_LIMITS.maxBatchBytes (413)',
            path: c.req.path,
            method: c.req.method,
            status: 413,
            visitorId: ctx.visitorId,
            address: ctx.address,
            meta: {
              inviteId: invite.id,
              cumulativeUploadBytes,
              maxBatchBytes: CLOUD_MEDIA_LIMITS.maxBatchBytes,
            },
          },
          getWaitUntilSafe(c),
        );
        throw new ApiError('单次投稿总大小不能超过 16 MiB', 413);
      }
    }
  }

  const primary = form.get('file');
  const file =
    primary instanceof File
      ? primary
      : form.getAll('files').find((item): item is File => item instanceof File) ?? null;

  if (!file || file.size <= 0) {
    throw new ApiError('请选择要上传的非空文件', 400);
  }
  if (file.size > MAX_PUT_BYTES) {
    throw new ApiError('单个文件大小不能超过 16 MiB', 413);
  }

  const rawLabel = form.get('submitterLabel');
  const submitterLabel =
    typeof rawLabel === 'string' && rawLabel.trim()
      ? sanitizeText(rawLabel, '投稿人署名', 0, 60)
      : ctx.user?.displayName || '';

  const bytes = new Uint8Array(await file.arrayBuffer());
  const byteSize = bytes.byteLength;
  if (byteSize <= 0 || byteSize > MAX_PUT_BYTES) {
    throw new ApiError('文件大小超出允许范围', 413);
  }

  if (Number(invite.used_files) + 1 > Number(invite.max_files)) {
    throw new ApiError('该收件邀请的文件数量已达上限', 409);
  }
  if (Number(invite.used_bytes) + byteSize > Number(invite.max_bytes)) {
    throw new ApiError('该收件邀请的剩余容量不足', 413);
  }

  const submissionId = `sub_${randomTokenHex(12)}`;
  const r2Key = assertMemberR2Prefix(
    ctx.user?.id || invite.owner_user_id || 'guest',
    `inbox/${invite.id}/${submissionId}`,
    'inbox',
    invite.id,
  );
  const fileName = sanitizeFileName(file.name);
  const mime = sanitizeMime(file.type);
  const sha256 = await sha256BytesHex(bytes);
  const nowIso = new Date().toISOString();

  // Atomically reserve slot on inbox_invites first
  const reserveInviteRes = await costEnv.DB.prepare(
    `UPDATE inbox_invites
     SET used_files = used_files + 1, used_bytes = used_bytes + ?
     WHERE id = ?
       AND revoked_at IS NULL
       AND expires_at > ?
       AND used_files < max_files
       AND used_bytes <= max_bytes - ?`,
  )
    .bind(byteSize, invite.id, nowIso, byteSize)
    .run();

  if (Number(reserveInviteRes.meta.changes ?? 0) === 0) {
    throw new ApiError('该收件邀请已满额或已失效', 409);
  }

  const payer = await resolveInboxQuotaPayer(
    costEnv.DB,
    invite.owner_user_id,
    ctx.user?.id ?? '',
    isSiteAdmin(ctx),
  );

  const submitterUserId = ctx.user?.id ?? '';
  let memberQuotaReserved = false;
  let r2Written = false;
  try {
    if (!payer.isAdmin && payer.userId) {
      await reserveMemberUploadQuota(costEnv, payer.userId, byteSize, 1, { isAdmin: false });
      memberQuotaReserved = true;
    }
    await costEnv.MEDIA.put(r2Key, bytes, {
      httpMetadata: { contentType: mime },
      customMetadata: {
        inviteId: invite.id,
        submissionId,
        sha256,
      },
    });
    r2Written = true;

    // P1-27: Keep D1 submission insert inside rollback boundary so R2 object, invite counters & quota roll back on failure
    await costEnv.DB.prepare(
      `INSERT INTO inbox_submissions
         (id, invite_id, submitter_user_id, submitter_label, file_name, mime, byte_size,
          sha256, r2_key, state, reviewed_at, reviewed_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, '', ?)`,
    )
      .bind(
        submissionId,
        invite.id,
        submitterUserId,
        submitterLabel,
        fileName,
        mime,
        byteSize,
        sha256,
        r2Key,
        nowIso,
      )
      .run();
  } catch (error) {
    if (r2Written) {
      try {
        await costEnv.MEDIA.delete(r2Key);
      } catch (r2RollbackErr) {
        await writeAppLog(
          costEnv,
          {
            level: 'error',
            source: 'server',
            category: 'inbox',
            message: 'Failed to rollback R2 object after inbox upload/DB failure',
            path: c.req.path,
            method: c.req.method,
            status: 500,
            visitorId: ctx.visitorId,
            address: ctx.address,
            meta: {
              inviteId: invite.id,
              submissionId,
              r2Key,
              error: r2RollbackErr instanceof Error ? r2RollbackErr.message : String(r2RollbackErr),
            },
          },
          getWaitUntilSafe(c),
        );
      }
    }
    try {
      await costEnv.DB.prepare(
        `UPDATE inbox_invites
         SET used_files = MAX(0, used_files - 1), used_bytes = MAX(0, used_bytes - ?)
         WHERE id = ?`,
      )
        .bind(byteSize, invite.id)
        .run();
    } catch (invRollbackErr) {
      await writeAppLog(
        costEnv,
        {
          level: 'error',
          source: 'server',
          category: 'inbox',
          message: 'Failed to rollback inbox_invites counters after upload failure',
          path: c.req.path,
          method: c.req.method,
          status: 500,
          visitorId: ctx.visitorId,
          address: ctx.address,
          meta: {
            inviteId: invite.id,
            submissionId,
            byteSize,
            error: invRollbackErr instanceof Error ? invRollbackErr.message : String(invRollbackErr),
          },
        },
        getWaitUntilSafe(c),
      );
    }
    if (memberQuotaReserved && payer.userId) {
      try {
        await releaseMemberNetStorage(costEnv, payer.userId, byteSize);
      } catch (quotaRollbackErr) {
        await writeAppLog(
          costEnv,
          {
            level: 'error',
            source: 'server',
            category: 'inbox',
            message: 'Failed to rollback member storage quota after inbox upload failure',
            path: c.req.path,
            method: c.req.method,
            status: 500,
            visitorId: ctx.visitorId,
            address: ctx.address,
            meta: {
              inviteId: invite.id,
              submissionId,
              payerUserId: payer.userId,
              byteSize,
              error:
                quotaRollbackErr instanceof Error
                  ? quotaRollbackErr.message
                  : String(quotaRollbackErr),
            },
          },
          getWaitUntilSafe(c),
        );
      }
    }
    throw error;
  }

  if (invite.owner_user_id) {
    await emitUserNotification(costEnv.DB, {
      userId: invite.owner_user_id,
      kind: 'inbox_submission',
      dedupeKey: `inbox_submission:${invite.id}:${submissionId}`,
      actorUserId: submitterUserId,
      actorName: submitterLabel || ctx.user?.displayName || '访客投稿',
      targetKind: 'inbox_invite',
      targetId: invite.id,
      title: `收件箱「${invite.title}」收到新文件`,
      body: `${fileName}（${byteSize} 字节）待审核`,
    });
  }

  const latestInvite = await costEnv.DB.prepare(
    'SELECT max_files, max_bytes, used_files, used_bytes FROM inbox_invites WHERE id = ? LIMIT 1',
  )
    .bind(invite.id)
    .first<{ max_files: number; max_bytes: number; used_files: number; used_bytes: number }>();

  const submission: InboxSubmissionRecord = {
    id: submissionId,
    inviteId: invite.id,
    submitterUserId,
    submitterLabel,
    fileName,
    mime,
    byteSize,
    sha256,
    state: 'pending',
    reviewedAt: null,
    createdAt: nowIso,
  };

  return c.json(
    {
      submission,
      remainingFiles: Math.max(
        0,
        Number(latestInvite?.max_files ?? invite.max_files) -
          Number(latestInvite?.used_files ?? invite.used_files + 1),
      ),
      remainingBytes: Math.max(
        0,
        Number(latestInvite?.max_bytes ?? invite.max_bytes) -
          Number(latestInvite?.used_bytes ?? invite.used_bytes + byteSize),
      ),
    },
    201,
  );
});
