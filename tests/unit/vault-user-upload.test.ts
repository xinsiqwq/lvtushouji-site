import { env } from 'cloudflare:test';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ensureSchema } from '../../src/server/db/schema';
import {
  clearGDriveUploadCachesForTests,
  setGDriveUploadFetchForTests,
} from '../../src/server/lib/gdrive-upload';
import {
  clearVaultSecretsCacheForTests,
  setVaultSecretsFetchForTests,
  VAULT_GDRIVE_SECRETS_KEY,
} from '../../src/server/lib/vault-secrets';
import {
  extractFolderId as cliExtractFolderId,
  maskSecret as cliMaskSecret,
  mergeDevVarsContent as cliMergeDevVarsContent,
  parseGoogleOAuthJson as cliParseGoogleOAuthJson,
  // @ts-expect-error ESM CLI script without .d.ts declarations
} from '../../scripts/setup-gdrive-secrets.mjs';
import {
  MEMBER_SHARED_POOL_LIMITS,
  usageKeyMemberPoolUploadBytes,
  usageKeyUserNetBytes,
  withCostLimits,
} from '../../src/server/middleware/cost-limits';
import {
  authorizeCloudMutation,
  beginCloudRequest,
  CloudSecurityError,
  digestHex,
  finishCloudResponse,
  hmacHex,
  USER_SESSION_COOKIE_NAME,
} from '../../src/server/middleware/security';
import { accountRoutes } from '../../src/server/routes/account';
import { adminRoutes } from '../../src/server/routes/admin';
import { authRoutes } from '../../src/server/routes/auth';
import { socialRoutes } from '../../src/server/routes/social';
import { vaultRoutes } from '../../src/server/routes/vault';
import type { AppBindings, AppVariables } from '../../src/server/types';
import { ApiError } from '../../src/shared/errors';
import type { VaultFileRecord, VaultShareSummary } from '../../src/shared/types';
import {
  VAULT_UPLOAD_PRESETS,
  type AdminOverviewSnapshot,
  type AdminVaultGrantsResponse,
  type VaultBatchActionResult,
  type VaultSecretsCloudflareSyncResult,
  type VaultSecretsDeleteResponse,
  type VaultSecretsOAuthExchangeResponse,
  type VaultSecretsSaveResponse,
  type VaultSecretsStatusResponse,
  type VaultStorageConfig,
  type VaultStorageTestResult,
  type VaultUploadGrantRecord,
  type VaultUploadRequestRecord,
  type VaultUserUploadStatusResponse,
} from '../../src/shared/vault-upload-types';
import { resetTestDatabase } from './test-db';

const ORIGIN = 'http://127.0.0.1:5173';
const MIB = 1024 * 1024;
const KIB = 1024;

const GDRIVE_UPLOAD_ROOT_ID = '1VaultUploadRootFolder_999';
const GDRIVE_ALT_ROOT_ID = '1VaultUploadAltFolder__888';

interface TestUserAuth {
  id: string;
  username: string;
  displayName: string;
  cookie: string;
  csrfToken: string;
}

const CLEAN_TEST_SECRET_ENV: Partial<AppBindings> = {
  GDRIVE_SERVICE_ACCOUNT_JSON: '',
  GDRIVE_SERVICE_ACCOUNT_EMAIL: '',
  GDRIVE_PRIVATE_KEY: '',
  GDRIVE_ROOT_FOLDER_ID: '',
  GDRIVE_EXTRA_ROOTS: '',
  GDRIVE_OAUTH_CLIENT_ID: '',
  GDRIVE_OAUTH_CLIENT_SECRET: '',
  GDRIVE_OAUTH_REFRESH_TOKEN: '',
  GDRIVE_UPLOAD_FOLDER_ID: '',
  GDRIVE_WRITE_MODE: '',
  CF_API_TOKEN: '',
  CF_ACCOUNT_ID: '',
  CF_WORKER_NAME: '',
};

function createTestClient(extraEnv: Partial<AppBindings> = {}) {
  const app = new Hono<{ Bindings: AppBindings; Variables: AppVariables }>();

  app.use('*', async (c, next) => {
    const mergedEnv = { ...c.env, ...CLEAN_TEST_SECRET_ENV, ...extraEnv } as AppBindings;
    await ensureSchema(mergedEnv.DB);
    const costEnv = withCostLimits(mergedEnv);
    c.set('costEnv', costEnv);
    const ctx = await beginCloudRequest(c.req.raw, costEnv);
    c.set('cloudCtx', ctx);
    await authorizeCloudMutation(c.req.raw, ctx);
    await next();
    c.res = await finishCloudResponse(c.req.raw, costEnv, ctx, c.res);
  });

  app.route('/', authRoutes);
  app.route('/', accountRoutes);
  app.route('/', socialRoutes);
  app.route('/api/vault', vaultRoutes);
  app.route('/api/admin', adminRoutes);

  app.onError((error, c) => {
    const known = error instanceof ApiError || error instanceof CloudSecurityError;
    const status = known ? error.status : 503;
    const message = known ? error.message : String(error);
    return c.json({ error: message }, status as 400);
  });

  const mergedBindings = { ...(env as unknown as AppBindings), ...CLEAN_TEST_SECRET_ENV, ...extraEnv };
  return {
    fetch: (path: string, init?: RequestInit) =>
      Promise.resolve(app.fetch(new Request(`${ORIGIN}${path}`, init), mergedBindings)),
    bindings: mergedBindings,
  };
}

async function createAuthUser(
  username: string,
  displayName: string,
  opts?: { role?: 'user' | 'admin'; status?: 'active' | 'banned' },
): Promise<TestUserAuth> {
  const bindings = env as unknown as AppBindings;
  const now = Date.now();
  const userId = `usr_${username}_${crypto.randomUUID().replace(/-/g, '').slice(0, 8)}`;
  const sessionId = crypto.randomUUID();
  const rawToken = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
  const tokenHash = await digestHex(rawToken);
  const csrfToken = await hmacHex(bindings.SESSION_SECRET, `csrf:${sessionId}`);
  const role = opts?.role ?? 'user';
  const status = opts?.status ?? 'active';

  await bindings.DB.batch([
    bindings.DB.prepare(
      `INSERT INTO users
         (id, username, username_lower, display_name, avatar_preset, bio, role, status,
          ban_reason, password_hash, recovery_codes_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'orbit', '', ?, ?, '', '{}', '[]', ?, ?)`,
    ).bind(userId, username, username.toLowerCase(), displayName, role, status, now, now),
    bindings.DB.prepare(
      `INSERT INTO user_sessions
         (id, user_id, token_hash, visitor_id, auth_method, address, device, created_at, last_seen, expires_at)
       VALUES (?, ?, ?, ?, 'password', '127.0.0.1', '{}', ?, ?, ?)`,
    ).bind(
      sessionId,
      userId,
      tokenHash,
      `vis_${username}`,
      now,
      now,
      now + 86_400_000,
    ),
  ]);

  return {
    id: userId,
    username,
    displayName,
    cookie: `${USER_SESSION_COOKIE_NAME}=${rawToken}`,
    csrfToken,
  };
}

function authHeaders(user: TestUserAuth, json = true): Record<string, string> {
  return {
    origin: ORIGIN,
    cookie: user.cookie,
    'x-travel-csrf': user.csrfToken,
    ...(json ? { 'content-type': 'application/json' } : {}),
  };
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function clearR2(bucket: R2Bucket): Promise<void> {
  const listed = await bucket.list();
  if (listed.objects.length > 0) {
    await bucket.delete(listed.objects.map((o) => o.key));
  }
}

async function uploadViaApi(
  client: ReturnType<typeof createTestClient>,
  actor: TestUserAuth,
  params: {
    name: string;
    mime?: string;
    chunks: Uint8Array[];
    storageBackend?: 'auto' | 'gdrive' | 'r2';
  },
): Promise<{ uploadId: string; file: VaultFileRecord; fullBytes: Uint8Array }> {
  const totalLen = params.chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const fullBytes = new Uint8Array(totalLen);
  let off = 0;
  for (const chunk of params.chunks) {
    fullBytes.set(chunk, off);
    off += chunk.byteLength;
  }
  const sha = await sha256Hex(fullBytes);

  const initRes = await client.fetch('/api/vault/uploads/init', {
    method: 'POST',
    headers: authHeaders(actor),
    body: JSON.stringify({
      name: params.name,
      mime: params.mime ?? 'application/octet-stream',
      size: fullBytes.byteLength,
      sha256: sha,
      totalChunks: params.chunks.length,
      ...(params.storageBackend ? { storageBackend: params.storageBackend } : {}),
    }),
  });
  expect(initRes.status).toBe(200);
  const initJson = (await initRes.json()) as {
    uploadId: string;
    fileId: string;
    storageBackend: 'r2' | 'gdrive';
  };

  for (let i = 0; i < params.chunks.length; i += 1) {
    const chunk = params.chunks[i]!;
    const chunkSha = await sha256Hex(chunk);
    const chunkRes = await client.fetch(`/api/vault/uploads/${initJson.uploadId}/chunk`, {
      method: 'PUT',
      headers: {
        ...authHeaders(actor, false),
        'content-type': 'application/octet-stream',
        'x-chunk-index': String(i),
        'x-chunk-sha256': chunkSha,
      },
      body: new Uint8Array(chunk),
    });
    expect(chunkRes.status).toBe(200);
  }

  const completeRes = await client.fetch(`/api/vault/uploads/${initJson.uploadId}/complete`, {
    method: 'POST',
    headers: authHeaders(actor),
    body: JSON.stringify({
      partSizes: params.chunks.map((c) => c.byteLength),
    }),
  });
  expect(completeRes.status).toBe(200);
  const completeJson = (await completeRes.json()) as { file: VaultFileRecord };
  return { uploadId: initJson.uploadId, file: completeJson.file, fullBytes };
}

interface MockDriveEntry {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  trashed: boolean;
  bytes?: Uint8Array<ArrayBuffer>;
  driveId?: string;
  canAddChildren?: boolean;
}

interface MockResumableSession {
  id: string;
  name: string;
  mimeType: string;
  parentId: string;
  totalSize: number;
  receivedBytes: number;
  chunks: Uint8Array[];
  aborted: boolean;
}

function installMockGDriveUploadServer(options?: {
  rootFolderId?: string;
  rootFolderName?: string;
  driveId?: string;
  canAddChildren?: boolean;
}) {
  const rootId = options?.rootFolderId ?? GDRIVE_UPLOAD_ROOT_ID;
  const entries = new Map<string, MockDriveEntry>();
  entries.set(rootId, {
    id: rootId,
    name: options?.rootFolderName ?? 'VaultUploadsRoot',
    mimeType: 'application/vnd.google-apps.folder',
    parents: ['1MyDriveRoot_000'],
    trashed: false,
    ...(options?.driveId ? { driveId: options.driveId } : {}),
    canAddChildren: options?.canAddChildren ?? true,
  });
  entries.set(GDRIVE_ALT_ROOT_ID, {
    id: GDRIVE_ALT_ROOT_ID,
    name: 'VaultAltRoot',
    mimeType: 'application/vnd.google-apps.folder',
    parents: ['1MyDriveRoot_000'],
    trashed: false,
    canAddChildren: true,
  });

  const sessions = new Map<string, MockResumableSession>();
  const stats = {
    tokenCalls: 0,
    folderCreates: [] as Array<{ id: string; name: string; parentId: string }>,
    renamedIds: [] as Array<{ id: string; name: string }>,
    trashedOps: [] as Array<{ id: string; trashed: boolean }>,
    permanentDeletes: [] as string[],
    abortedSessions: [] as string[],
    downloadCalls: 0,
  };
  let nextSeq = 1;

  setGDriveUploadFetchForTests(async (input, init) => {
    const urlStr =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(urlStr);
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = new Headers(init?.headers);

    // 1. OAuth2 refresh token exchange
    if (url.hostname === 'oauth2.googleapis.com' && url.pathname === '/token') {
      stats.tokenCalls += 1;
      const bodyText = typeof init?.body === 'string' ? init.body : '';
      const params = new URLSearchParams(bodyText);
      if (
        params.get('grant_type') === 'refresh_token' &&
        params.get('refresh_token') === 'mock-refresh-token'
      ) {
        return Response.json({
          access_token: `mock-oauth2-token-${stats.tokenCalls}`,
          expires_in: 3600,
        });
      }
      return Response.json({ error: 'invalid_grant' }, { status: 400 });
    }

    const authHeader = headers.get('authorization') ?? '';
    if (!authHeader.startsWith('Bearer mock-oauth2-token-')) {
      return new Response('Unauthorized', { status: 401 });
    }

    // 2. Resumable upload initiate & chunk PUT & DELETE abort
    if (url.hostname === 'www.googleapis.com' && url.pathname === '/upload/drive/v3/files') {
      if (method === 'POST' && url.searchParams.get('uploadType') === 'resumable') {
        const meta = JSON.parse(String(init?.body ?? '{}')) as {
          name?: string;
          parents?: string[];
        };
        const parentId = meta.parents?.[0] ?? rootId;
        const totalSize = Number(headers.get('x-upload-content-length') ?? '0');
        const mimeType = headers.get('x-upload-content-type') ?? 'application/octet-stream';
        const sessionId = `sess_${nextSeq++}`;
        sessions.set(sessionId, {
          id: sessionId,
          name: meta.name ?? 'upload.bin',
          mimeType,
          parentId,
          totalSize,
          receivedBytes: 0,
          chunks: [],
          aborted: false,
        });
        return new Response(null, {
          status: 200,
          headers: {
            location: `https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=${sessionId}`,
          },
        });
      }

      const sessionId = url.searchParams.get('upload_id') ?? '';
      const session = sessions.get(sessionId);
      if (!session || session.aborted) {
        return new Response('Gone', { status: 410 });
      }

      if (method === 'DELETE') {
        session.aborted = true;
        stats.abortedSessions.push(sessionId);
        return new Response(null, { status: 499 });
      }

      if (method === 'PUT') {
        const contentRange = headers.get('content-range') ?? '';
        // Status query: bytes */total
        if (/^bytes \*\/\d+$/i.test(contentRange)) {
          return new Response(null, {
            status: 308,
            headers:
              session.receivedBytes > 0
                ? { range: `bytes=0-${session.receivedBytes - 1}` }
                : {},
          });
        }

        const m = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(contentRange);
        if (!m) {
          return new Response('Invalid Content-Range', { status: 400 });
        }
        const start = Number(m[1]);
        const end = Number(m[2]);
        const total = Number(m[3]);
        const rawBody = init?.body
          ? new Uint8Array(await new Response(init.body).arrayBuffer())
          : new Uint8Array(0);
        if (start !== session.receivedBytes || end - start + 1 !== rawBody.byteLength) {
          return new Response('Range mismatch', { status: 400 });
        }
        session.chunks.push(rawBody);
        session.receivedBytes += rawBody.byteLength;

        if (session.receivedBytes < total) {
          return new Response(null, {
            status: 308,
            headers: {
              range: `bytes=0-${session.receivedBytes - 1}`,
            },
          });
        }

        // Completed upload -> materialize file in Drive
        const full = new Uint8Array(new ArrayBuffer(session.receivedBytes));
        let pos = 0;
        for (const c of session.chunks) {
          full.set(c, pos);
          pos += c.byteLength;
        }
        const fileId = `1MockDriveFile_${String(nextSeq++).padStart(6, '0')}`;
        entries.set(fileId, {
          id: fileId,
          name: session.name,
          mimeType: session.mimeType,
          parents: [session.parentId],
          trashed: false,
          bytes: full,
        });
        sessions.delete(sessionId);
        return Response.json(
          {
            id: fileId,
            name: session.name,
            size: String(full.byteLength),
            mimeType: session.mimeType,
            md5Checksum: '0123456789abcdef0123456789abcdef',
          },
          { status: 200 },
        );
      }
    }

    // 3. Drive v3 Files API (list/search, create folder, get meta/media, patch rename/trash, delete)
    if (url.hostname === 'www.googleapis.com' && url.pathname === '/drive/v3/files') {
      if (method === 'GET') {
        const q = url.searchParams.get('q') ?? '';
        const parentMatch = /'([^']+)' in parents/.exec(q);
        const nameMatch = /name = '([^']+)'/.exec(q);
        const wantFolder = q.includes('application/vnd.google-apps.folder');
        const parentId = parentMatch?.[1] ?? '';
        const targetName = nameMatch?.[1]?.replace(/\\'/g, "'") ?? '';
        const matched = [...entries.values()].filter((e) => {
          if (e.trashed) return false;
          if (parentId && !e.parents.includes(parentId)) return false;
          if (wantFolder && e.mimeType !== 'application/vnd.google-apps.folder') return false;
          if (targetName && e.name !== targetName) return false;
          return true;
        });
        return Response.json({
          files: matched.map((e) => ({ id: e.id, name: e.name })),
        });
      }

      if (method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          name?: string;
          mimeType?: string;
          parents?: string[];
        };
        const folderId = `1MockSubFolder_${String(nextSeq++).padStart(6, '0')}`;
        const parentId = body.parents?.[0] ?? rootId;
        const name = body.name ?? 'folder';
        entries.set(folderId, {
          id: folderId,
          name,
          mimeType: body.mimeType ?? 'application/vnd.google-apps.folder',
          parents: [parentId],
          trashed: false,
          canAddChildren: true,
        });
        stats.folderCreates.push({ id: folderId, name, parentId });
        return Response.json({ id: folderId, name });
      }
    }

    const fileMatch = /^\/drive\/v3\/files\/([^/]+)$/.exec(url.pathname);
    if (url.hostname === 'www.googleapis.com' && fileMatch) {
      const fileId = decodeURIComponent(fileMatch[1]!);
      const entry = entries.get(fileId);
      if (!entry) {
        return new Response('Not Found', { status: 404 });
      }

      if (method === 'GET' && url.searchParams.get('alt') === 'media') {
        stats.downloadCalls += 1;
        if (entry.trashed || !entry.bytes) {
          return new Response('Not Found', { status: 404 });
        }
        const range = headers.get('range');
        if (range) {
          const rm = /^bytes=(\d+)-(\d*)$/i.exec(range);
          if (!rm) return new Response(null, { status: 416 });
          const start = Number(rm[1]);
          const end = rm[2]
            ? Math.min(entry.bytes.byteLength - 1, Number(rm[2]))
            : entry.bytes.byteLength - 1;
          if (start > end || start >= entry.bytes.byteLength) {
            return new Response(null, { status: 416 });
          }
          const slice = entry.bytes.slice(start, end + 1);
          return new Response(slice, {
            status: 206,
            headers: {
              'content-type': entry.mimeType,
              'content-length': String(slice.byteLength),
              'content-range': `bytes ${start}-${end}/${entry.bytes.byteLength}`,
            },
          });
        }
        return new Response(entry.bytes, {
          status: 200,
          headers: {
            'content-type': entry.mimeType,
            'content-length': String(entry.bytes.byteLength),
          },
        });
      }

      if (method === 'GET') {
        return Response.json({
          id: entry.id,
          name: entry.name,
          mimeType: entry.mimeType,
          size: entry.bytes ? String(entry.bytes.byteLength) : '0',
          trashed: entry.trashed,
          ...(entry.driveId ? { driveId: entry.driveId } : {}),
          capabilities: { canAddChildren: entry.canAddChildren ?? true },
        });
      }

      if (method === 'PATCH') {
        const patch = JSON.parse(String(init?.body ?? '{}')) as {
          name?: string;
          trashed?: boolean;
        };
        if (typeof patch.name === 'string') {
          entry.name = patch.name;
          stats.renamedIds.push({ id: fileId, name: patch.name });
        }
        if (typeof patch.trashed === 'boolean') {
          entry.trashed = patch.trashed;
          stats.trashedOps.push({ id: fileId, trashed: patch.trashed });
        }
        return Response.json({ id: entry.id, name: entry.name, trashed: entry.trashed });
      }

      if (method === 'DELETE') {
        entries.delete(fileId);
        stats.permanentDeletes.push(fileId);
        return new Response(null, { status: 204 });
      }
    }

    return new Response(`Unhandled mock GDrive request: ${method} ${urlStr}`, { status: 500 });
  });

  return { entries, sessions, stats };
}

describe('V7.4 Controlled Vault User Uploads, Dual-Backend Storage & Admin Console Governance', () => {
  beforeEach(async () => {
    await resetTestDatabase(env.DB);
    await clearR2(env.MEDIA);
    setGDriveUploadFetchForTests(null);
    clearGDriveUploadCachesForTests();
  });

  afterEach(() => {
    setGDriveUploadFetchForTests(null);
    clearGDriveUploadCachesForTests();
  });

  it('strictly blocks unapproved users (403) on init/chunk/complete with zero R2 objects and zero vault_uploads rows', async () => {
    const client = createTestClient();
    const unapproved = await createAuthUser('unapproved_u', '未放行用户');
    const admin = await createAuthUser('site_admin', '站主', { role: 'admin' });

    const statusRes = await client.fetch('/api/vault/my/status', {
      headers: { cookie: unapproved.cookie },
    });
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as VaultUserUploadStatusResponse;
    expect(statusJson.authenticated).toBe(true);
    expect(statusJson.isAdmin).toBe(false);
    expect(statusJson.canUpload).toBe(false);
    expect(statusJson.canRequest).toBe(true);
    expect(statusJson.grant).toBeNull();
    expect(statusJson.effectiveLimits).toBeNull();

    const payload = new TextEncoder().encode('should-never-touch-storage');
    const sha = await sha256Hex(payload);

    // 1. /uploads/init blocked 403 before creating any session or touching R2
    const initRes = await client.fetch('/api/vault/uploads/init', {
      method: 'POST',
      headers: authHeaders(unapproved),
      body: JSON.stringify({
        name: 'blocked.txt',
        mime: 'text/plain',
        size: payload.byteLength,
        sha256: sha,
        totalChunks: 1,
      }),
    });
    expect(initRes.status).toBe(403);

    // Confirm zero rows in vault_uploads and zero objects in R2
    const uploadsCount = await env.DB.prepare('SELECT COUNT(*) AS c FROM vault_uploads').first<{
      c: number;
    }>();
    expect(uploadsCount?.c).toBe(0);
    expect((await env.MEDIA.list()).objects).toHaveLength(0);

    // 2. Unapproved user also blocked (403) from writing to an existing admin upload session on /chunk and /complete
    const adminInitRes = await client.fetch('/api/vault/uploads/init', {
      method: 'POST',
      headers: authHeaders(admin),
      body: JSON.stringify({
        name: 'admin-probe.txt',
        mime: 'text/plain',
        size: payload.byteLength,
        sha256: sha,
        totalChunks: 1,
      }),
    });
    expect(adminInitRes.status).toBe(200);
    const { uploadId: adminUploadId } = (await adminInitRes.json()) as { uploadId: string };

    const hijackChunk = await client.fetch(`/api/vault/uploads/${adminUploadId}/chunk`, {
      method: 'PUT',
      headers: {
        ...authHeaders(unapproved, false),
        'content-type': 'application/octet-stream',
        'x-chunk-index': '0',
      },
      body: payload,
    });
    expect(hijackChunk.status).toBe(403);

    const hijackComplete = await client.fetch(`/api/vault/uploads/${adminUploadId}/complete`, {
      method: 'POST',
      headers: authHeaders(unapproved),
      body: JSON.stringify({}),
    });
    expect(hijackComplete.status).toBe(403);

    // Still zero R2 objects written!
    expect((await env.MEDIA.list()).objects).toHaveLength(0);
  });

  it('executes full R2 user upload lifecycle: request -> dup 409 -> approve + notif -> upload -> rename -> share + redeem notif -> edit share -> delete & quota release', async () => {
    const client = createTestClient();
    const admin = await createAuthUser('owner_admin', '站长', { role: 'admin' });
    const alice = await createAuthUser('alice_r2', '林浅');

    // 1. User submits request -> 201; duplicate pending -> 409
    const req1Res = await client.fetch('/api/vault/my/request', {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({
        reason: '传输川西航拍 RAW 素材',
        desiredBytes: 500 * MIB,
        desiredDays: 14,
        preferredBackend: 'auto',
      }),
    });
    expect(req1Res.status).toBe(201);
    const { request: firstReq } = (await req1Res.json()) as { request: VaultUploadRequestRecord };
    expect(firstReq.status).toBe('pending');

    const dupReqRes = await client.fetch('/api/vault/my/request', {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({ reason: '重复提交申请' }),
    });
    expect(dupReqRes.status).toBe(409);

    // User can withdraw pending request and re-submit
    const cancelRes = await client.fetch('/api/vault/my/request', {
      method: 'DELETE',
      headers: authHeaders(alice, false),
    });
    expect(cancelRes.status).toBe(200);
    expect(((await cancelRes.json()) as { cancelledId: string }).cancelledId).toBe(firstReq.id);

    const req2Res = await client.fetch('/api/vault/my/request', {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({
        reason: '正式提交川西素材上传申请',
        desiredBytes: 200 * MIB,
        desiredDays: 30,
        preferredBackend: 'r2',
      }),
    });
    expect(req2Res.status).toBe(201);
    const { request: activeReq } = (await req2Res.json()) as { request: VaultUploadRequestRecord };

    // 2. Admin approves with standard_30d preset -> vault_upload notification delivered
    const approveRes = await client.fetch(`/api/admin/vault/requests/${activeReq.id}/review`, {
      method: 'POST',
      headers: authHeaders(admin),
      body: JSON.stringify({
        decision: 'approve',
        presetId: 'standard_30d',
        storageBackend: 'r2',
        adminNote: '已放行 30 天标准档位',
      }),
    });
    expect(approveRes.status).toBe(200);
    const approveJson = (await approveRes.json()) as {
      ok: boolean;
      request: VaultUploadRequestRecord;
      grant: VaultUploadGrantRecord;
    };
    expect(approveJson.ok).toBe(true);
    expect(approveJson.request.status).toBe('approved');
    expect(approveJson.grant.presetId).toBe('standard_30d');
    expect(approveJson.grant.maxFileBytes).toBe(VAULT_UPLOAD_PRESETS.standard_30d.maxFileBytes);
    expect(approveJson.grant.maxTotalBytes).toBe(VAULT_UPLOAD_PRESETS.standard_30d.maxTotalBytes);
    expect(approveJson.grant.maxFiles).toBe(VAULT_UPLOAD_PRESETS.standard_30d.maxFiles);

    const approvalNotif = await env.DB.prepare(
      "SELECT kind, title, body FROM user_notifications WHERE user_id = ? AND kind = 'vault_upload'",
    )
      .bind(alice.id)
      .first<{ kind: string; title: string; body: string }>();
    expect(approvalNotif).not.toBeNull();
    expect(approvalNotif?.title).toContain('放行');
    expect(approvalNotif?.body).toContain('已放行 30 天标准档位');

    // 3. Alice uploads R2 file -> strictly stored under users/{uid}/vault/{fid}/part-0
    const content = new TextEncoder().encode('ALICE-R2-VAULT-PAYLOAD-0123456789ABCDEF');
    const uploaded = await uploadViaApi(client, alice, {
      name: 'chuanxi-preview.txt',
      mime: 'text/plain',
      chunks: [content],
    });
    expect(uploaded.file.storageBackend).toBe('r2');
    expect(uploaded.file.ownerUserId).toBe(alice.id);
    expect(uploaded.file.r2Key).toBe(`users/${alice.id}/vault/${uploaded.file.id}/part-0`);
    expect(await env.MEDIA.head(uploaded.file.r2Key)).not.toBeNull();

    // Verify GET /api/vault/my/files returns the file
    const myFilesRes = await client.fetch('/api/vault/my/files', {
      headers: { cookie: alice.cookie },
    });
    expect(myFilesRes.status).toBe(200);
    const myFilesJson = (await myFilesRes.json()) as {
      files: VaultFileRecord[];
      shares: VaultShareSummary[];
    };
    expect(myFilesJson.files).toHaveLength(1);
    expect(myFilesJson.files[0]!.id).toBe(uploaded.file.id);

    // 4. Rename own file via PATCH /api/vault/files/:id
    const renameRes = await client.fetch(`/api/vault/files/${uploaded.file.id}`, {
      method: 'PATCH',
      headers: authHeaders(alice),
      body: JSON.stringify({ name: 'chuanxi-final.txt' }),
    });
    expect(renameRes.status).toBe(200);
    const renameJson = (await renameRes.json()) as { file: VaultFileRecord };
    expect(renameJson.file.name).toBe('chuanxi-final.txt');

    // 5. Create share with notifyOnRedeem: true
    const shareRes = await client.fetch('/api/vault/shares', {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({
        fileId: uploaded.file.id,
        maxDownloads: 2,
        expiresIn: 3600,
        passcode: 'AL2026',
        note: '给好友的川西样片',
        notifyOnRedeem: true,
      }),
    });
    expect(shareRes.status).toBe(201);
    const { share, passcode } = (await shareRes.json()) as {
      share: VaultShareSummary;
      passcode: string;
    };
    expect(passcode).toBe('AL2026');
    expect(share.notifyOnRedeem).toBe(true);

    // 6. Visitor redeems + downloads (200 full & 206 Range) -> vault_share_redeemed notification delivered once
    const redeemRes = await client.fetch('/api/vault/redeem', {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ code: 'al2026', requestId: 'req-alice-dl-1' }),
    });
    expect(redeemRes.status).toBe(200);
    const visitorCookie =
      redeemRes.headers
        .getSetCookie()
        .find((c) => c.startsWith('travel_visitor='))
        ?.split(';')[0] ?? '';
    const redeemJson = (await redeemRes.json()) as {
      ticketId: string;
      fileName: string;
      remainingDownloads: number;
      shareExpiresAt: string;
    };
    expect(redeemJson.fileName).toBe('chuanxi-final.txt');
    expect(redeemJson.remainingDownloads).toBe(1);

    // Idempotent replay with same requestId MUST NOT emit a duplicate notification
    const replayRes = await client.fetch('/api/vault/redeem', {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json', cookie: visitorCookie },
      body: JSON.stringify({ code: 'AL2026', requestId: 'req-alice-dl-1' }),
    });
    expect(replayRes.status).toBe(200);

    const dlFull = await client.fetch(`/api/vault/download/${redeemJson.ticketId}`);
    expect(dlFull.status).toBe(200);
    expect(new Uint8Array(await dlFull.arrayBuffer())).toEqual(content);

    const dlRange = await client.fetch(`/api/vault/download/${redeemJson.ticketId}`, {
      headers: { range: 'bytes=0-7' },
    });
    expect(dlRange.status).toBe(206);
    expect(await dlRange.text()).toBe('ALICE-R2');

    const redeemNotifs = await env.DB.prepare(
      "SELECT kind, title, body FROM user_notifications WHERE user_id = ? AND kind = 'vault_share_redeemed'",
    )
      .bind(alice.id)
      .all<{ kind: string; title: string; body: string }>();
    expect(redeemNotifs.results).toHaveLength(1);
    expect(redeemNotifs.results[0]!.title).toContain('chuanxi-final.txt');

    // 7. Edit/extend share WITHOUT changing passcode -> original passcode reflects new limits & expiry
    const origShareExpMs = Date.parse(redeemJson.shareExpiresAt);
    const patchShareRes = await client.fetch(`/api/vault/shares/${share.id}`, {
      method: 'PATCH',
      headers: authHeaders(alice),
      body: JSON.stringify({
        extendSeconds: 7200,
        addDownloads: 3,
        note: '已延长 2 小时并追加 3 次',
        notifyOnRedeem: false,
      }),
    });
    expect(patchShareRes.status).toBe(200);
    const patchedShare = ((await patchShareRes.json()) as { share: VaultShareSummary }).share;
    expect(patchedShare.maxDownloads).toBe(5);
    expect(patchedShare.note).toBe('已延长 2 小时并追加 3 次');
    expect(patchedShare.notifyOnRedeem).toBe(false);
    expect(Date.parse(patchedShare.expiresAt)).toBeGreaterThanOrEqual(origShareExpMs + 7100_000);

    // Same passcode still works cleanly and now shows remainingDownloads = 5 - 2 = 3
    const redeem2Res = await client.fetch('/api/vault/redeem', {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ code: 'AL2026', requestId: 'req-alice-dl-2' }),
    });
    expect(redeem2Res.status).toBe(200);
    expect(((await redeem2Res.json()) as { remainingDownloads: number }).remainingDownloads).toBe(3);

    // 8. Delete own file -> releases grant usage, R2 object, and V5.3 member net storage
    const grantBeforeDelete = await env.DB.prepare(
      'SELECT used_bytes, used_files FROM vault_upload_grants WHERE user_id = ?',
    )
      .bind(alice.id)
      .first<{ used_bytes: number; used_files: number }>();
    expect(grantBeforeDelete).toEqual({ used_bytes: content.byteLength, used_files: 1 });

    const netBeforeDelete = await env.DB.prepare('SELECT value FROM usage_limits WHERE key = ?')
      .bind(usageKeyUserNetBytes(alice.id))
      .first<{ value: number }>();
    expect(netBeforeDelete?.value).toBe(content.byteLength);

    const delRes = await client.fetch(`/api/vault/files/${uploaded.file.id}`, {
      method: 'DELETE',
      headers: authHeaders(alice, false),
    });
    expect(delRes.status).toBe(200);

    expect(await env.MEDIA.head(uploaded.file.r2Key)).toBeNull();
    const grantAfterDelete = await env.DB.prepare(
      'SELECT used_bytes, used_files FROM vault_upload_grants WHERE user_id = ?',
    )
      .bind(alice.id)
      .first<{ used_bytes: number; used_files: number }>();
    expect(grantAfterDelete).toEqual({ used_bytes: 0, used_files: 0 });

    const netAfterDelete = await env.DB.prepare('SELECT value FROM usage_limits WHERE key = ?')
      .bind(usageKeyUserNetBytes(alice.id))
      .first<{ value: number }>();
    expect(netAfterDelete?.value ?? 0).toBe(0);

    // Share was auto-revoked on file deletion
    const redeemAfterDel = await client.fetch('/api/vault/redeem', {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ code: 'AL2026' }),
    });
    expect(redeemAfterDel.status).toBe(403);
  });

  it('enforces guardrails: reject request, expired grant, mid-upload revocation, size/total/count caps, cross-user 403 isolation, and R2 shared pool isolation', async () => {
    const client = createTestClient();
    const admin = await createAuthUser('guard_admin', '管理员', { role: 'admin' });
    const alice = await createAuthUser('guard_alice', '爱丽丝');
    const bob = await createAuthUser('guard_bob', '鲍勃');

    // 1. Reject request delivers vault_upload notification and keeps canUpload=false
    const bobReqRes = await client.fetch('/api/vault/my/request', {
      method: 'POST',
      headers: authHeaders(bob),
      body: JSON.stringify({ reason: '临时测试权限' }),
    });
    expect(bobReqRes.status).toBe(201);
    const bobReqId = ((await bobReqRes.json()) as { request: VaultUploadRequestRecord }).request.id;

    const rejectRes = await client.fetch(`/api/admin/vault/requests/${bobReqId}/review`, {
      method: 'POST',
      headers: authHeaders(admin),
      body: JSON.stringify({ decision: 'reject', adminNote: '请补充具体文件用途' }),
    });
    expect(rejectRes.status).toBe(200);
    const bobStatusAfterReject = (await (
      await client.fetch('/api/vault/my/status', { headers: { cookie: bob.cookie } })
    ).json()) as VaultUserUploadStatusResponse;
    expect(bobStatusAfterReject.canUpload).toBe(false);
    expect(bobStatusAfterReject.canRequest).toBe(true);
    expect(bobStatusAfterReject.latestRequest?.status).toBe('rejected');
    expect(bobStatusAfterReject.latestRequest?.adminNote).toBe('请补充具体文件用途');

    // 2. Direct grant with tight limits (1 MiB maxFile, 1.5 MiB maxTotal, 1 maxFiles) -> oversized & quota checks
    const tightGrantRes = await client.fetch(`/api/admin/vault/grants/${alice.id}`, {
      method: 'PUT',
      headers: authHeaders(admin),
      body: JSON.stringify({
        presetId: 'custom',
        storageBackend: 'r2',
        maxFileBytes: 1 * MIB,
        maxTotalBytes: Math.round(1.5 * MIB),
        maxFiles: 2,
        expiresInDays: 7,
      }),
    });
    expect(tightGrantRes.status).toBe(200);

    // Oversized file (> 1 MiB) rejected 413 with zero vault_uploads rows
    const oversizeInit = await client.fetch('/api/vault/uploads/init', {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({
        name: 'too-big.bin',
        mime: 'application/octet-stream',
        size: 1 * MIB + 1,
        sha256: 'a'.repeat(64),
        totalChunks: 1,
      }),
    });
    expect(oversizeInit.status).toBe(413);

    // Upload a 1 MiB file -> succeeds, remaining total = 0.5 MiB
    const oneMibBytes = new Uint8Array(1 * MIB).fill(0x5a);
    const aliceUploaded = await uploadViaApi(client, alice, {
      name: 'one-mib.bin',
      chunks: [oneMibBytes],
    });
    expect(aliceUploaded.file.size).toBe(1 * MIB);

    // Second file of 600 KiB exceeds remaining 512 KiB total quota -> 413
    const overTotalInit = await client.fetch('/api/vault/uploads/init', {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({
        name: 'over-total.bin',
        mime: 'application/octet-stream',
        size: 600 * KIB,
        sha256: 'b'.repeat(64),
        totalChunks: 1,
      }),
    });
    expect(overTotalInit.status).toBe(413);

    // 3. Cross-user 403 isolation: Bob cannot see, download, rename, share, edit share, or delete Alice's file
    const aliceShareRes = await client.fetch('/api/vault/shares', {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({
        fileId: aliceUploaded.file.id,
        maxDownloads: 3,
        expiresIn: 3600,
      }),
    });
    expect(aliceShareRes.status).toBe(201);
    const aliceShareId = ((await aliceShareRes.json()) as { share: VaultShareSummary }).share.id;

    const bobFiles = (await (
      await client.fetch('/api/vault/my/files', { headers: { cookie: bob.cookie } })
    ).json()) as { files: VaultFileRecord[]; shares: VaultShareSummary[] };
    expect(bobFiles.files).toHaveLength(0);
    expect(bobFiles.shares).toHaveLength(0);

    expect(
      (
        await client.fetch(`/api/vault/files/${aliceUploaded.file.id}/download`, {
          headers: { cookie: bob.cookie },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await client.fetch(`/api/vault/files/${aliceUploaded.file.id}`, {
          method: 'PATCH',
          headers: authHeaders(bob),
          body: JSON.stringify({ name: 'hijacked.bin' }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await client.fetch(`/api/vault/files/${aliceUploaded.file.id}`, {
          method: 'DELETE',
          headers: authHeaders(bob, false),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await client.fetch('/api/vault/shares', {
          method: 'POST',
          headers: authHeaders(bob),
          body: JSON.stringify({
            fileId: aliceUploaded.file.id,
            maxDownloads: 2,
            expiresIn: 3600,
          }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await client.fetch(`/api/vault/shares/${aliceShareId}`, {
          method: 'PATCH',
          headers: authHeaders(bob),
          body: JSON.stringify({ note: 'tamper' }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await client.fetch(`/api/vault/shares/${aliceShareId}/revoke`, {
          method: 'POST',
          headers: authHeaders(bob),
          body: JSON.stringify({}),
        })
      ).status,
    ).toBe(403);

    // 4. Revoked grant mid-upload: start 2-chunk upload, upload chunk 0, admin revokes -> chunk 1 blocked 403 & part-0 cleaned!
    const chunk0 = new TextEncoder().encode('MID-UPLOAD-PART-0');
    const chunk1 = new TextEncoder().encode('MID-UPLOAD-PART-1');
    const fullMid = new Uint8Array(chunk0.byteLength + chunk1.byteLength);
    fullMid.set(chunk0, 0);
    fullMid.set(chunk1, chunk0.byteLength);

    const midInitRes = await client.fetch('/api/vault/uploads/init', {
      method: 'POST',
      headers: authHeaders(alice),
      body: JSON.stringify({
        name: 'mid-revoke.txt',
        mime: 'text/plain',
        size: fullMid.byteLength,
        sha256: await sha256Hex(fullMid),
        totalChunks: 2,
      }),
    });
    expect(midInitRes.status).toBe(200);
    const { uploadId: midUploadId, fileId: midFileId } = (await midInitRes.json()) as {
      uploadId: string;
      fileId: string;
    };

    const putChunk0 = await client.fetch(`/api/vault/uploads/${midUploadId}/chunk`, {
      method: 'PUT',
      headers: {
        ...authHeaders(alice, false),
        'content-type': 'application/octet-stream',
        'x-chunk-index': '0',
      },
      body: chunk0,
    });
    expect(putChunk0.status).toBe(200);
    expect(await env.MEDIA.head(`users/${alice.id}/vault/${midFileId}/part-0`)).not.toBeNull();

    // Admin revokes Alice mid-upload
    const revokeAliceRes = await client.fetch(`/api/admin/vault/grants/${alice.id}/revoke`, {
      method: 'POST',
      headers: authHeaders(admin),
      body: JSON.stringify({ reason: '风控暂停' }),
    });
    expect(revokeAliceRes.status).toBe(200);

    const putChunk1AfterRevoke = await client.fetch(`/api/vault/uploads/${midUploadId}/chunk`, {
      method: 'PUT',
      headers: {
        ...authHeaders(alice, false),
        'content-type': 'application/octet-stream',
        'x-chunk-index': '1',
      },
      body: chunk1,
    });
    expect(putChunk1AfterRevoke.status).toBe(403);
    // Mid-upload abort must have cleaned R2 part-0!
    expect(await env.MEDIA.head(`users/${alice.id}/vault/${midFileId}/part-0`)).toBeNull();

    // 5. Expired grant blocks upload & reports expired=true in /my/status
    await client.fetch(`/api/admin/vault/grants/${bob.id}`, {
      method: 'PUT',
      headers: authHeaders(admin),
      body: JSON.stringify({ presetId: 'temp_24h', storageBackend: 'r2' }),
    });
    await env.DB.prepare('UPDATE vault_upload_grants SET expires_at = ? WHERE user_id = ?')
      .bind(new Date(Date.now() - 60_000).toISOString(), bob.id)
      .run();

    const bobExpiredStatus = (await (
      await client.fetch('/api/vault/my/status', { headers: { cookie: bob.cookie } })
    ).json()) as VaultUserUploadStatusResponse;
    expect(bobExpiredStatus.canUpload).toBe(false);
    expect(bobExpiredStatus.grant?.expired).toBe(true);

    const bobExpiredInit = await client.fetch('/api/vault/uploads/init', {
      method: 'POST',
      headers: authHeaders(bob),
      body: JSON.stringify({
        name: 'expired.txt',
        mime: 'text/plain',
        size: 10,
        sha256: 'c'.repeat(64),
        totalChunks: 1,
      }),
    });
    expect(bobExpiredInit.status).toBe(403);

    // 6. R2 Member Shared Pool Isolation: exhausted shared pool blocks approved member (507), Admin still uploads 200!
    await client.fetch(`/api/admin/vault/grants/${bob.id}`, {
      method: 'PUT',
      headers: authHeaders(admin),
      body: JSON.stringify({ presetId: 'standard_30d', storageBackend: 'r2' }),
    });
    await env.DB.prepare(
      'INSERT INTO usage_limits (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    )
      .bind(usageKeyMemberPoolUploadBytes(), MEMBER_SHARED_POOL_LIMITS.uploadBytes)
      .run();

    const bobPoolBlocked = await client.fetch('/api/vault/uploads/init', {
      method: 'POST',
      headers: authHeaders(bob),
      body: JSON.stringify({
        name: 'pool-full.txt',
        mime: 'text/plain',
        size: 128,
        sha256: 'd'.repeat(64),
        totalChunks: 1,
      }),
    });
    expect(bobPoolBlocked.status).toBe(507);

    // Owner/Admin bypasses member shared pool and succeeds 200
    const adminBypass = await uploadViaApi(client, admin, {
      name: 'owner-reserved-ok.txt',
      mime: 'text/plain',
      chunks: [new TextEncoder().encode('owner-pool-protected')],
    });
    expect(adminBypass.file.r2Key).toBe(`vault/${adminBypass.file.id}/part-0`);
  });

  it('supports Dual-Backend GDrive OAuth2 resumable upload, subfolder auto-creation, unified 200/206 download, rename/trash/restore/purge, fallback to R2, and storage self-test/config', async () => {
    const mockDrive = installMockGDriveUploadServer();
    const gdriveClient = createTestClient({
      GDRIVE_OAUTH_CLIENT_ID: '1234567890-client.apps.googleusercontent.com',
      GDRIVE_OAUTH_CLIENT_SECRET: 'mock-oauth-secret',
      GDRIVE_OAUTH_REFRESH_TOKEN: 'mock-refresh-token',
      GDRIVE_UPLOAD_FOLDER_ID: GDRIVE_UPLOAD_ROOT_ID,
    });
    const admin = await createAuthUser('gd_admin', '云盘管理员', { role: 'admin' });
    const carol = await createAuthUser('carol_drive', '卡罗尔');

    // 1. Admin runs POST /api/admin/vault/storage-test (with write probe) -> passes & cleans probe file
    const testRes = await gdriveClient.fetch('/api/admin/vault/storage-test', {
      method: 'POST',
      headers: authHeaders(admin),
      body: JSON.stringify({ runWriteProbe: true }),
    });
    expect(testRes.status).toBe(200);
    const testJson = (await testRes.json()) as VaultStorageTestResult;
    expect(testJson.ok).toBe(true);
    expect(testJson.authMode).toBe('oauth2');
    expect(testJson.tokenOk).toBe(true);
    expect(testJson.folderOk).toBe(true);
    expect(testJson.canAddChildren).toBe(true);
    expect(testJson.writeProbeAttempted).toBe(true);
    expect(testJson.writeProbeOk).toBe(true);
    expect(testJson.folderName).toBe('VaultUploadsRoot');
    expect(mockDrive.stats.permanentDeletes.length).toBe(1); // Probe file cleaned up

    // 2. Admin updates storage config with full Google Drive URL -> folder ID extracted & saved
    const patchCfgRes = await gdriveClient.fetch('/api/admin/vault/storage-config', {
      method: 'PATCH',
      headers: authHeaders(admin),
      body: JSON.stringify({
        defaultBackend: 'auto',
        gdriveUploadFolderId: `https://drive.google.com/drive/folders/${GDRIVE_ALT_ROOT_ID}?usp=sharing`,
        perUserSubfolder: true,
        allowUserRequests: true,
      }),
    });
    expect(patchCfgRes.status).toBe(200);
    const patchCfgJson = (await patchCfgRes.json()) as {
      config: VaultStorageConfig;
      capability: { gdriveReady: boolean; gdriveFolderId: string | null; gdriveFolderSource: string };
    };
    expect(patchCfgJson.config.gdriveUploadFolderId).toBe(GDRIVE_ALT_ROOT_ID);
    expect(patchCfgJson.capability.gdriveReady).toBe(true);
    expect(patchCfgJson.capability.gdriveFolderId).toBe(GDRIVE_ALT_ROOT_ID);
    expect(patchCfgJson.capability.gdriveFolderSource).toBe('config');

    // 3. Direct grant Carol with 'auto' -> resolves to 'gdrive'
    await gdriveClient.fetch(`/api/admin/vault/grants/${carol.id}`, {
      method: 'PUT',
      headers: authHeaders(admin),
      body: JSON.stringify({ presetId: 'standard_30d', storageBackend: 'auto' }),
    });

    const carolStatus = (await (
      await gdriveClient.fetch('/api/vault/my/status', { headers: { cookie: carol.cookie } })
    ).json()) as VaultUserUploadStatusResponse;
    expect(carolStatus.canUpload).toBe(true);
    expect(carolStatus.effectiveBackend).toBe('gdrive');
    expect(carolStatus.storage.gdriveReady).toBe(true);

    // 4. Multi-chunk GDrive resumable upload (256 KiB chunk 0 + 64 bytes chunk 1) + out-of-order 409 check
    const chunk0 = new Uint8Array(256 * KIB);
    for (let i = 0; i < chunk0.byteLength; i += 1) chunk0[i] = i & 0xff;
    const chunk1 = new TextEncoder().encode(
      'TAIL-CHUNK-64-BYTES-GDRIVE-RESUMABLE-VERIFICATION-0123456789ABCD',
    );
    const fullBytes = new Uint8Array(chunk0.byteLength + chunk1.byteLength);
    fullBytes.set(chunk0, 0);
    fullBytes.set(chunk1, chunk0.byteLength);
    const fullSha = await sha256Hex(fullBytes);

    const gdInitRes = await gdriveClient.fetch('/api/vault/uploads/init', {
      method: 'POST',
      headers: authHeaders(carol),
      body: JSON.stringify({
        name: 'aurora-timelapse.bin',
        mime: 'application/octet-stream',
        size: fullBytes.byteLength,
        sha256: fullSha,
        totalChunks: 2,
      }),
    });
    expect(gdInitRes.status).toBe(200);
    const gdInitJson = (await gdInitRes.json()) as {
      uploadId: string;
      fileId: string;
      storageBackend: 'gdrive';
    };
    expect(gdInitJson.storageBackend).toBe('gdrive');

    // Verify per-user subfolder `user_carol_drive` was auto-created under GDRIVE_ALT_ROOT_ID
    expect(mockDrive.stats.folderCreates).toHaveLength(1);
    expect(mockDrive.stats.folderCreates[0]!.name).toBe('user_carol_drive');
    expect(mockDrive.stats.folderCreates[0]!.parentId).toBe(GDRIVE_ALT_ROOT_ID);

    // Out-of-order chunk 1 before chunk 0 MUST be rejected 409 on GDrive backend
    const outOfOrderRes = await gdriveClient.fetch(`/api/vault/uploads/${gdInitJson.uploadId}/chunk`, {
      method: 'PUT',
      headers: {
        ...authHeaders(carol, false),
        'content-type': 'application/octet-stream',
        'x-chunk-index': '1',
      },
      body: chunk1,
    });
    expect(outOfOrderRes.status).toBe(409);

    // Upload chunk 0 -> 308 confirmed, then chunk 1 -> 200 completed, then /complete
    const putGd0 = await gdriveClient.fetch(`/api/vault/uploads/${gdInitJson.uploadId}/chunk`, {
      method: 'PUT',
      headers: {
        ...authHeaders(carol, false),
        'content-type': 'application/octet-stream',
        'x-chunk-index': '0',
        'x-chunk-sha256': await sha256Hex(chunk0),
      },
      body: chunk0,
    });
    expect(putGd0.status).toBe(200);
    expect(((await putGd0.json()) as { uploadedOffset: number }).uploadedOffset).toBe(256 * KIB);

    const putGd1 = await gdriveClient.fetch(`/api/vault/uploads/${gdInitJson.uploadId}/chunk`, {
      method: 'PUT',
      headers: {
        ...authHeaders(carol, false),
        'content-type': 'application/octet-stream',
        'x-chunk-index': '1',
        'x-chunk-sha256': await sha256Hex(chunk1),
      },
      body: chunk1,
    });
    expect(putGd1.status).toBe(200);

    const gdCompleteRes = await gdriveClient.fetch(
      `/api/vault/uploads/${gdInitJson.uploadId}/complete`,
      {
        method: 'POST',
        headers: authHeaders(carol),
        body: JSON.stringify({ partSizes: [chunk0.byteLength, chunk1.byteLength] }),
      },
    );
    expect(gdCompleteRes.status).toBe(200);
    const { file: gdFile } = (await gdCompleteRes.json()) as { file: VaultFileRecord };
    expect(gdFile.storageBackend).toBe('gdrive');
    expect(gdFile.gdriveFileId).toBeTruthy();
    expect(gdFile.r2Key).toBe(`gdrive://${gdFile.gdriveFileId}`);
    // Confirm zero R2 objects written for GDrive upload!
    expect((await env.MEDIA.list()).objects).toHaveLength(0);

    // 5. Unified /api/vault/redeem & /api/vault/download/:ticketId (200 full & 206 Range across chunk boundary)
    const gdShareRes = await gdriveClient.fetch('/api/vault/shares', {
      method: 'POST',
      headers: authHeaders(carol),
      body: JSON.stringify({
        fileId: gdFile.id,
        maxDownloads: 3,
        expiresIn: 3600,
        passcode: 'GD7788',
      }),
    });
    expect(gdShareRes.status).toBe(201);
    const gdShareId = ((await gdShareRes.json()) as { share: VaultShareSummary }).share.id;

    const gdRedeem = (await (
      await gdriveClient.fetch('/api/vault/redeem', {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ code: 'GD7788' }),
      })
    ).json()) as { ticketId: string };

    const gdDlFull = await gdriveClient.fetch(`/api/vault/download/${gdRedeem.ticketId}`);
    expect(gdDlFull.status).toBe(200);
    expect(new Uint8Array(await gdDlFull.arrayBuffer())).toEqual(fullBytes);

    const rangeStart = 256 * KIB;
    const rangeEnd = rangeStart + 15;
    const gdDlRange = await gdriveClient.fetch(`/api/vault/download/${gdRedeem.ticketId}`, {
      headers: { range: `bytes=${rangeStart}-${rangeEnd}` },
    });
    expect(gdDlRange.status).toBe(206);
    expect(gdDlRange.headers.get('content-range')).toBe(
      `bytes ${rangeStart}-${rangeEnd}/${fullBytes.byteLength}`,
    );
    expect(await gdDlRange.text()).toBe('TAIL-CHUNK-64-BY');

    // 6. GDrive Rename syncs to Drive PATCH
    const gdRenameRes = await gdriveClient.fetch(`/api/vault/files/${gdFile.id}`, {
      method: 'PATCH',
      headers: authHeaders(carol),
      body: JSON.stringify({ name: 'aurora-4k.bin' }),
    });
    expect(gdRenameRes.status).toBe(200);
    expect(mockDrive.entries.get(gdFile.gdriveFileId!)?.name).toBe('aurora-4k.bin');

    // 7. GDrive Trash -> Restore -> Permanent Purge lifecycle (and grant usage release!)
    await gdriveClient.fetch(`/api/vault/shares/${gdShareId}/revoke`, {
      method: 'POST',
      headers: authHeaders(admin),
      body: JSON.stringify({}),
    });

    const trashRes = await gdriveClient.fetch('/api/admin/trash', {
      method: 'POST',
      headers: authHeaders(admin),
      body: JSON.stringify({ kind: 'vault_file', id: gdFile.id }),
    });
    expect(trashRes.status).toBe(200);
    const trashItem = (await trashRes.json()) as { key: string };
    expect(mockDrive.entries.get(gdFile.gdriveFileId!)?.trashed).toBe(true);

    const restoreRes = await gdriveClient.fetch('/api/admin/restore', {
      method: 'POST',
      headers: authHeaders(admin),
      body: JSON.stringify({ key: trashItem.key }),
    });
    expect(restoreRes.status).toBe(200);
    const restoredFile = (await restoreRes.json()) as VaultFileRecord;
    expect(restoredFile.storageBackend).toBe('gdrive');
    expect(restoredFile.gdriveFileId).toBe(gdFile.gdriveFileId);
    expect(restoredFile.ownerUserId).toBe(carol.id);
    expect(mockDrive.entries.get(gdFile.gdriveFileId!)?.trashed).toBe(false);

    // Trash again and permanently purge -> deletes Drive file & decrements Carol's grant usage
    const trashRes2 = await gdriveClient.fetch('/api/admin/trash', {
      method: 'POST',
      headers: authHeaders(admin),
      body: JSON.stringify({ kind: 'vault_file', id: gdFile.id }),
    });
    expect(trashRes2.status).toBe(200);
    const trashItem2 = (await trashRes2.json()) as { key: string };

    const purgeRes = await gdriveClient.fetch('/api/admin/trash/purge', {
      method: 'POST',
      headers: authHeaders(admin),
      body: JSON.stringify({ key: trashItem2.key }),
    });
    expect(purgeRes.status).toBe(200);
    expect(mockDrive.entries.has(gdFile.gdriveFileId!)).toBe(false);
    expect(mockDrive.stats.permanentDeletes).toContain(gdFile.gdriveFileId!);

    const carolGrantAfterPurge = await env.DB.prepare(
      'SELECT used_bytes, used_files FROM vault_upload_grants WHERE user_id = ?',
    )
      .bind(carol.id)
      .first<{ used_bytes: number; used_files: number }>();
    expect(carolGrantAfterPurge).toEqual({ used_bytes: 0, used_files: 0 });

    // 8. Fallback to R2 when GDrive write credentials are missing + allowUserRequests=false gate
    const fallbackClient = createTestClient({
      GDRIVE_OAUTH_CLIENT_ID: '',
      GDRIVE_OAUTH_CLIENT_SECRET: '',
      GDRIVE_OAUTH_REFRESH_TOKEN: '',
      GDRIVE_UPLOAD_FOLDER_ID: '',
    });
    const fallbackTestRes = await fallbackClient.fetch('/api/admin/vault/storage-test', {
      method: 'POST',
      headers: authHeaders(admin),
      body: JSON.stringify({ runWriteProbe: false }),
    });
    expect(fallbackTestRes.status).toBe(200);
    const fallbackTestJson = (await fallbackTestRes.json()) as VaultStorageTestResult;
    expect(fallbackTestJson.ok).toBe(false);
    expect(fallbackTestJson.effectiveBackend).toBe('r2');

    // Carol ('auto') smoothly falls back to R2
    const r2FallbackUpload = await uploadViaApi(fallbackClient, carol, {
      name: 'fallback-r2.txt',
      mime: 'text/plain',
      chunks: [new TextEncoder().encode('smooth-r2-fallback')],
    });
    expect(r2FallbackUpload.file.storageBackend).toBe('r2');
    expect(r2FallbackUpload.file.r2Key).toBe(
      `users/${carol.id}/vault/${r2FallbackUpload.file.id}/part-0`,
    );

    // Disabling allowUserRequests blocks new user requests with 403
    await fallbackClient.fetch('/api/admin/vault/storage-config', {
      method: 'PATCH',
      headers: authHeaders(admin),
      body: JSON.stringify({ allowUserRequests: false }),
    });
    const dave = await createAuthUser('dave_paused', '大卫');
    const pausedReq = await fallbackClient.fetch('/api/vault/my/request', {
      method: 'POST',
      headers: authHeaders(dave),
      body: JSON.stringify({ reason: '暂停时申请' }),
    });
    expect(pausedReq.status).toBe(403);
  });

  it('provides Admin Console overview, grants governance, direct grant/revoke, and batch actions (revoke_shares & trash_files)', async () => {
    const client = createTestClient();
    const admin = await createAuthUser('console_admin', '整理台主理人', { role: 'admin' });
    const u1 = await createAuthUser('member_one', '一号成员');
    const u2 = await createAuthUser('member_two', '二号成员');

    // u1 submits a pending request
    const u1ReqRes = await client.fetch('/api/vault/my/request', {
      method: 'POST',
      headers: authHeaders(u1),
      body: JSON.stringify({ reason: '需要上传设计稿', desiredBytes: 300 * MIB, desiredDays: 7 }),
    });
    expect(u1ReqRes.status).toBe(201);

    // Admin directly grants u2 (without prior request) and uploads files
    const directGrantRes = await client.fetch(`/api/admin/vault/grants/${u2.id}`, {
      method: 'PUT',
      headers: authHeaders(admin),
      body: JSON.stringify({ presetId: 'trusted', storageBackend: 'r2', note: '核心协作者' }),
    });
    expect(directGrantRes.status).toBe(200);
    const directGrant = ((await directGrantRes.json()) as { grant: VaultUploadGrantRecord }).grant;
    expect(directGrant.presetId).toBe('trusted');
    expect(directGrant.expiresAt).toBeNull();

    const f1 = await uploadViaApi(client, u2, {
      name: 'batch-1.txt',
      mime: 'text/plain',
      chunks: [new TextEncoder().encode('batch-file-1')],
    });
    const f2 = await uploadViaApi(client, u2, {
      name: 'batch-2.txt',
      mime: 'text/plain',
      chunks: [new TextEncoder().encode('batch-file-2')],
    });

    const s1 = (
      (await (
        await client.fetch('/api/vault/shares', {
          method: 'POST',
          headers: authHeaders(u2),
          body: JSON.stringify({ fileId: f1.file.id, maxDownloads: 3, expiresIn: 3600 }),
        })
      ).json()) as { share: VaultShareSummary }
    ).share;
    const s2 = (
      (await (
        await client.fetch('/api/vault/shares', {
          method: 'POST',
          headers: authHeaders(u2),
          body: JSON.stringify({ fileId: f2.file.id, maxDownloads: 3, expiresIn: 3600 }),
        })
      ).json()) as { share: VaultShareSummary }
    ).share;

    // 1. GET /api/admin/overview aggregates pending requests, vault stats, active shares/grants & recent activity
    const overviewRes = await client.fetch('/api/admin/overview', {
      headers: { cookie: admin.cookie },
    });
    expect(overviewRes.status).toBe(200);
    const overview = (await overviewRes.json()) as AdminOverviewSnapshot;
    expect(overview.pending.vaultRequests).toBe(1);
    expect(overview.recentPendingRequests).toHaveLength(1);
    expect(overview.recentPendingRequests[0]!.username).toBe('member_one');
    expect(overview.vaultStats.totalFiles).toBe(2);
    expect(overview.vaultStats.r2Files).toBe(2);
    expect(overview.vaultStats.gdriveFiles).toBe(0);
    expect(overview.vaultStats.activeShares).toBe(2);
    expect(overview.vaultStats.activeGrants).toBe(1);
    expect(overview.recentActivity.length).toBeGreaterThan(0);

    // 2. GET /api/admin/vault/grants returns pending queue, grants & counts
    const grantsRes = await client.fetch('/api/admin/vault/grants', {
      headers: { cookie: admin.cookie },
    });
    expect(grantsRes.status).toBe(200);
    const grantsJson = (await grantsRes.json()) as AdminVaultGrantsResponse;
    expect(grantsJson.counts.pendingRequests).toBe(1);
    expect(grantsJson.counts.activeGrants).toBe(1);
    expect(grantsJson.pendingRequests[0]!.userId).toBe(u1.id);
    expect(grantsJson.grants[0]!.userId).toBe(u2.id);

    // Direct grant on u1 auto-approves u1's pending request
    const directU1 = await client.fetch(`/api/admin/vault/grants/${u1.id}`, {
      method: 'PUT',
      headers: authHeaders(admin),
      body: JSON.stringify({ presetId: 'temp_24h', storageBackend: 'r2' }),
    });
    expect(directU1.status).toBe(200);

    const grantsAfterDirect = (await (
      await client.fetch('/api/admin/vault/grants', { headers: { cookie: admin.cookie } })
    ).json()) as AdminVaultGrantsResponse;
    expect(grantsAfterDirect.counts.pendingRequests).toBe(0);
    expect(grantsAfterDirect.counts.activeGrants).toBe(2);

    // 3. Batch revoke_shares (including a non-existent ID reported in failed)
    const batchRevokeRes = await client.fetch('/api/admin/vault/batch', {
      method: 'POST',
      headers: authHeaders(admin),
      body: JSON.stringify({
        action: 'revoke_shares',
        ids: [s1.id, 'vs_nonexistent_id'],
      }),
    });
    expect(batchRevokeRes.status).toBe(200);
    const batchRevoke = (await batchRevokeRes.json()) as VaultBatchActionResult;
    expect(batchRevoke.action).toBe('revoke_shares');
    expect(batchRevoke.requested).toBe(2);
    expect(batchRevoke.succeeded).toBe(1);
    expect(batchRevoke.failed).toHaveLength(1);
    expect(batchRevoke.failed[0]!.id).toBe('vs_nonexistent_id');

    // 4. Batch trash_files: f1 succeeds (share s1 revoked), f2 fails gracefully (share s2 still active)
    const batchTrashRes = await client.fetch('/api/admin/vault/batch', {
      method: 'POST',
      headers: authHeaders(admin),
      body: JSON.stringify({
        action: 'trash_files',
        ids: [f1.file.id, f2.file.id],
      }),
    });
    expect(batchTrashRes.status).toBe(200);
    const batchTrash = (await batchTrashRes.json()) as VaultBatchActionResult;
    expect(batchTrash.succeeded).toBe(1);
    expect(batchTrash.failed).toHaveLength(1);
    expect(batchTrash.failed[0]!.id).toBe(f2.file.id);

    // Revoke s2 then trash f2 -> succeeds cleanly
    await client.fetch('/api/admin/vault/batch', {
      method: 'POST',
      headers: authHeaders(admin),
      body: JSON.stringify({ action: 'revoke_shares', ids: [s2.id] }),
    });
    const batchTrash2 = (await (
      await client.fetch('/api/admin/vault/batch', {
        method: 'POST',
        headers: authHeaders(admin),
        body: JSON.stringify({ action: 'trash_files', ids: [f2.file.id] }),
      })
    ).json()) as VaultBatchActionResult;
    expect(batchTrash2.succeeded).toBe(1);
    expect(batchTrash2.failed).toHaveLength(0);

    // 5. Revoke grant updates counts & sends vault_upload notification
    const revokeU1 = await client.fetch(`/api/admin/vault/grants/${u1.id}/revoke`, {
      method: 'POST',
      headers: authHeaders(admin),
      body: JSON.stringify({ reason: '阶段协作已完成' }),
    });
    expect(revokeU1.status).toBe(200);

    const finalGrants = (await (
      await client.fetch('/api/admin/vault/grants', { headers: { cookie: admin.cookie } })
    ).json()) as AdminVaultGrantsResponse;
    expect(finalGrants.counts.activeGrants).toBe(1);
    expect(finalGrants.counts.revokedGrants).toBe(1);
  });
});

describe('V7.5 One-Click Vault GDrive Secrets Configuration, Encrypted D1 Storage & CLI Helpers', () => {
  beforeEach(async () => {
    await resetTestDatabase(env.DB);
    await clearR2(env.MEDIA);
    setGDriveUploadFetchForTests(null);
    clearGDriveUploadCachesForTests();
    setVaultSecretsFetchForTests(null);
    clearVaultSecretsCacheForTests();
  });

  afterEach(() => {
    setGDriveUploadFetchForTests(null);
    clearGDriveUploadCachesForTests();
    setVaultSecretsFetchForTests(null);
    clearVaultSecretsCacheForTests();
  });

  it('enforces admin authz on /api/admin/vault/secrets and reports unconfigured / worker_secret status cleanly', async () => {
    const emptyClient = createTestClient({
      GDRIVE_OAUTH_CLIENT_ID: '',
      GDRIVE_OAUTH_CLIENT_SECRET: '',
      GDRIVE_OAUTH_REFRESH_TOKEN: '',
      GDRIVE_UPLOAD_FOLDER_ID: '',
      GDRIVE_WRITE_MODE: '',
      CF_API_TOKEN: '',
      CF_ACCOUNT_ID: '',
      CF_WORKER_NAME: '',
    });
    const admin = await createAuthUser('sec_admin', '凭据管理员', { role: 'admin' });
    const member = await createAuthUser('sec_member', '普通成员');

    // Unauthenticated & non-admin member -> blocked (401/403)
    const unauthGet = await emptyClient.fetch('/api/admin/vault/secrets');
    expect([401, 403]).toContain(unauthGet.status);

    const memberGet = await emptyClient.fetch('/api/admin/vault/secrets', {
      headers: { cookie: member.cookie },
    });
    expect([401, 403]).toContain(memberGet.status);

    const memberPut = await emptyClient.fetch('/api/admin/vault/secrets', {
      method: 'PUT',
      headers: authHeaders(member),
      body: JSON.stringify({ clientId: 'hack', clientSecret: 'hack' }),
    });
    expect([401, 403]).toContain(memberPut.status);

    const memberDelete = await emptyClient.fetch('/api/admin/vault/secrets', {
      method: 'DELETE',
      headers: authHeaders(member, false),
    });
    expect([401, 403]).toContain(memberDelete.status);

    const memberExchange = await emptyClient.fetch('/api/admin/vault/secrets/oauth-exchange', {
      method: 'POST',
      headers: authHeaders(member),
      body: JSON.stringify({ code: 'abc', redirectUri: 'https://developers.google.com/oauthplayground' }),
    });
    expect([401, 403]).toContain(memberExchange.status);

    const memberSync = await emptyClient.fetch('/api/admin/vault/secrets/sync-cloudflare', {
      method: 'POST',
      headers: authHeaders(member),
      body: JSON.stringify({}),
    });
    expect([401, 403]).toContain(memberSync.status);

    // Admin sees clean unconfigured status
    const adminGet = await emptyClient.fetch('/api/admin/vault/secrets', {
      headers: { cookie: admin.cookie },
    });
    expect(adminGet.status).toBe(200);
    const status = (await adminGet.json()) as VaultSecretsStatusResponse;
    expect(status.hasOnlineSecrets).toBe(false);
    expect(status.updatedAt).toBeNull();
    expect(status.effectiveAuthMode).toBe('none');
    expect(status.gdriveReady).toBe(false);
    expect(status.cfDirectSyncAvailable).toBe(false);
    expect(status.cfWorkerName).toBeNull();
    expect(status.oauthRedirectUris.playground).toBe('https://developers.google.com/oauthplayground');
    expect(status.oauthRedirectUris.loopbackExample).toContain('http://127.0.0.1:');
    for (const field of Object.values(status.fields)) {
      expect(field).toEqual({ configured: false, source: 'none', masked: '' });
    }

    // Worker env secrets are reported as worker_secret with masked values (zero raw leakage)
    const workerClientId = '888877776666-worker.apps.googleusercontent.com';
    const workerClientSecret = 'GOCSPX-WorkerEnvSecretValue9999';
    const workerRefreshToken = '1//0gWorkerEnvRefreshToken8888';
    const workerClient = createTestClient({
      GDRIVE_OAUTH_CLIENT_ID: workerClientId,
      GDRIVE_OAUTH_CLIENT_SECRET: workerClientSecret,
      GDRIVE_OAUTH_REFRESH_TOKEN: workerRefreshToken,
      GDRIVE_UPLOAD_FOLDER_ID: GDRIVE_UPLOAD_ROOT_ID,
      GDRIVE_WRITE_MODE: 'oauth2',
      CF_API_TOKEN: 'cf_tok_sample',
      CF_ACCOUNT_ID: 'acc_123456',
      CF_WORKER_NAME: 'lvtushouji-prod',
    });

    const workerStatusRes = await workerClient.fetch('/api/admin/vault/secrets', {
      headers: { cookie: admin.cookie },
    });
    expect(workerStatusRes.status).toBe(200);
    const workerStatusText = await workerStatusRes.text();
    expect(workerStatusText).not.toContain(workerClientId);
    expect(workerStatusText).not.toContain(workerClientSecret);
    expect(workerStatusText).not.toContain(workerRefreshToken);

    const workerStatus = JSON.parse(workerStatusText) as VaultSecretsStatusResponse;
    expect(workerStatus.hasOnlineSecrets).toBe(false);
    expect(workerStatus.gdriveReady).toBe(true);
    expect(workerStatus.effectiveAuthMode).toBe('oauth2');
    expect(workerStatus.cfDirectSyncAvailable).toBe(true);
    expect(workerStatus.cfWorkerName).toBe('lvtushouji-prod');
    expect(workerStatus.fields.clientId).toEqual({
      configured: true,
      source: 'worker_secret',
      masked: '8888***.com',
    });
    expect(workerStatus.fields.clientSecret.source).toBe('worker_secret');
    expect(workerStatus.fields.refreshToken.source).toBe('worker_secret');
    expect(workerStatus.fields.uploadFolderId).toEqual({
      configured: true,
      source: 'worker_secret',
      masked: GDRIVE_UPLOAD_ROOT_ID,
    });
    expect(workerStatus.fields.writeMode).toEqual({
      configured: true,
      source: 'worker_secret',
      masked: 'oauth2',
    });
  });

  it('imports installed & web client_secret JSON, encrypts with AES-256-GCM in D1 without plaintext leakage, and preserves fields on partial update', async () => {
    const client = createTestClient({
      GDRIVE_OAUTH_CLIENT_ID: '',
      GDRIVE_OAUTH_CLIENT_SECRET: '',
      GDRIVE_OAUTH_REFRESH_TOKEN: '',
      GDRIVE_UPLOAD_FOLDER_ID: '',
    });
    const admin = await createAuthUser('sec_put_admin', '加密管理员', { role: 'admin' });

    // Service Account JSON is rejected with a clear 400 guidance message
    const saRes = await client.fetch('/api/admin/vault/secrets', {
      method: 'PUT',
      headers: authHeaders(admin),
      body: JSON.stringify({
        clientSecretJson: JSON.stringify({
          type: 'service_account',
          client_email: 'bot@demo.iam.gserviceaccount.com',
          private_key: '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----',
        }),
      }),
    });
    expect(saRes.status).toBe(400);
    expect(((await saRes.json()) as { error: string }).error).toContain('Service Account');

    // 1. Save using Google Cloud `installed` JSON + refreshToken + Drive folder URL
    const installedClientId = '112233445566-installed.apps.googleusercontent.com';
    const installedClientSecret = 'GOCSPX-InstalledTopSecretAlpha42';
    const refreshToken = '1//0gInstalledRefreshTokenSecret987654';
    const installedJson = JSON.stringify({
      installed: {
        client_id: installedClientId,
        project_id: 'demo-proj',
        auth_uri: 'https://accounts.google.com/o/oauth2/auth',
        token_uri: 'https://oauth2.googleapis.com/token',
        client_secret: installedClientSecret,
        redirect_uris: ['http://localhost'],
      },
    });

    const saveRes = await client.fetch('/api/admin/vault/secrets', {
      method: 'PUT',
      headers: authHeaders(admin),
      body: JSON.stringify({
        clientSecretJson: installedJson,
        refreshToken,
        uploadFolderId: `https://drive.google.com/drive/folders/${GDRIVE_UPLOAD_ROOT_ID}?usp=sharing`,
        writeMode: 'oauth2',
      }),
    });
    expect(saveRes.status).toBe(200);
    const saveText = await saveRes.text();
    // Zero plaintext secret leakage in API response!
    expect(saveText).not.toContain(installedClientId);
    expect(saveText).not.toContain(installedClientSecret);
    expect(saveText).not.toContain(refreshToken);

    const saveJson = JSON.parse(saveText) as VaultSecretsSaveResponse;
    expect(saveJson.ok).toBe(true);
    expect(saveJson.status.hasOnlineSecrets).toBe(true);
    expect(saveJson.status.updatedAt).toBeTruthy();
    expect(saveJson.status.gdriveReady).toBe(true);
    expect(saveJson.status.effectiveAuthMode).toBe('oauth2');
    expect(saveJson.config.gdriveUploadFolderId).toBe(GDRIVE_UPLOAD_ROOT_ID);
    expect(saveJson.capability.gdriveReady).toBe(true);
    expect(saveJson.status.fields.clientId).toEqual({
      configured: true,
      source: 'online_encrypted',
      masked: '1122***.com',
    });
    expect(saveJson.status.fields.clientSecret).toEqual({
      configured: true,
      source: 'online_encrypted',
      masked: 'GOCS***ha42',
    });
    expect(saveJson.status.fields.refreshToken).toEqual({
      configured: true,
      source: 'online_encrypted',
      masked: '1//0***7654',
    });
    expect(saveJson.status.fields.uploadFolderId).toEqual({
      configured: true,
      source: 'online_encrypted',
      masked: GDRIVE_UPLOAD_ROOT_ID,
    });
    expect(saveJson.status.fields.writeMode).toEqual({
      configured: true,
      source: 'online_encrypted',
      masked: 'oauth2',
    });

    // Inspect raw D1 admin_settings row -> must be AES-256-GCM envelope with ZERO plaintext secrets
    const rawDbRow = await env.DB.prepare('SELECT data FROM admin_settings WHERE key = ?')
      .bind(VAULT_GDRIVE_SECRETS_KEY)
      .first<{ data: string }>();
    expect(rawDbRow).not.toBeNull();
    expect(rawDbRow!.data).not.toContain(installedClientId);
    expect(rawDbRow!.data).not.toContain(installedClientSecret);
    expect(rawDbRow!.data).not.toContain(refreshToken);
    expect(rawDbRow!.data).not.toContain('GOCSPX');

    const envelope = JSON.parse(rawDbRow!.data) as {
      v: number;
      iv: string;
      ct: string;
      updatedAt: string;
    };
    expect(envelope.v).toBe(1);
    expect(atob(envelope.iv).length).toBe(12);
    expect(atob(envelope.ct).length).toBeGreaterThan(32);

    // Verify app_logs also never recorded any plaintext secrets
    const appLogRows = await env.DB.prepare('SELECT message, meta_json FROM app_logs').all<{
      message: string;
      meta_json: string | null;
    }>();
    expect(appLogRows.results.length).toBeGreaterThan(0);
    const allLogsJoined = JSON.stringify(appLogRows.results);
    expect(allLogsJoined).not.toContain(installedClientSecret);
    expect(allLogsJoined).not.toContain(refreshToken);

    // 2. Partial update: update ONLY uploadFolderId (?id= URL form) -> preserves existing clientId/Secret/refreshToken!
    const partialRes = await client.fetch('/api/admin/vault/secrets', {
      method: 'PUT',
      headers: authHeaders(admin),
      body: JSON.stringify({
        uploadFolderId: `https://drive.google.com/open?id=${GDRIVE_ALT_ROOT_ID}`,
      }),
    });
    expect(partialRes.status).toBe(200);
    const partialJson = (await partialRes.json()) as VaultSecretsSaveResponse;
    expect(partialJson.status.fields.uploadFolderId.masked).toBe(GDRIVE_ALT_ROOT_ID);
    expect(partialJson.status.fields.clientId.masked).toBe('1122***.com');
    expect(partialJson.status.fields.clientSecret.masked).toBe('GOCS***ha42');
    expect(partialJson.status.fields.refreshToken.masked).toBe('1//0***7654');
    expect(partialJson.status.gdriveReady).toBe(true);

    // 3. Import Google Cloud `web` JSON shape -> updates clientId/clientSecret while preserving existing refreshToken!
    const webClientId = '998877665544-webapp.apps.googleusercontent.com';
    const webClientSecret = 'GOCSPX-WebClientSecretBeta88';
    const webSaveRes = await client.fetch('/api/admin/vault/secrets', {
      method: 'PUT',
      headers: authHeaders(admin),
      body: JSON.stringify({
        clientSecretJson: JSON.stringify({
          web: {
            client_id: webClientId,
            client_secret: webClientSecret,
            redirect_uris: ['https://developers.google.com/oauthplayground'],
          },
        }),
        writeMode: 'auto',
      }),
    });
    expect(webSaveRes.status).toBe(200);
    const webSaveText = await webSaveRes.text();
    expect(webSaveText).not.toContain(webClientId);
    expect(webSaveText).not.toContain(webClientSecret);
    expect(webSaveText).not.toContain(refreshToken);
    const webSaveJson = JSON.parse(webSaveText) as VaultSecretsSaveResponse;
    expect(webSaveJson.status.fields.clientId.masked).toBe('9988***.com');
    expect(webSaveJson.status.fields.clientSecret.masked).toBe('GOCS***ta88');
    expect(webSaveJson.status.fields.refreshToken.masked).toBe('1//0***7654');
    expect(webSaveJson.status.fields.writeMode.masked).toBe('auto');
    expect(webSaveJson.status.gdriveReady).toBe(true);
  });

  it('activates GDrive storage immediately end-to-end without Worker env secrets (status, storage-test, user upload, unified download)', async () => {
    const mockDrive = installMockGDriveUploadServer();
    // Explicitly ZERO Worker env GDrive secrets!
    const client = createTestClient({
      GDRIVE_OAUTH_CLIENT_ID: '',
      GDRIVE_OAUTH_CLIENT_SECRET: '',
      GDRIVE_OAUTH_REFRESH_TOKEN: '',
      GDRIVE_UPLOAD_FOLDER_ID: '',
      GDRIVE_ROOT_FOLDER_ID: '',
      GDRIVE_WRITE_MODE: '',
    });
    const admin = await createAuthUser('e2e_sec_admin', '免重启站长', { role: 'admin' });
    const erin = await createAuthUser('erin_online', '艾琳');

    // Before saving online secrets: storage-test reports not ready and falls back to R2
    const beforeTest = (await (
      await client.fetch('/api/admin/vault/storage-test', {
        method: 'POST',
        headers: authHeaders(admin),
        body: JSON.stringify({ runWriteProbe: false }),
      })
    ).json()) as VaultStorageTestResult;
    expect(beforeTest.ok).toBe(false);
    expect(beforeTest.effectiveBackend).toBe('r2');

    // Save online encrypted secrets with autoTest: true -> immediate activation!
    const activateRes = await client.fetch('/api/admin/vault/secrets', {
      method: 'PUT',
      headers: authHeaders(admin),
      body: JSON.stringify({
        clientSecretJson: JSON.stringify({
          installed: {
            client_id: '555566667777-live.apps.googleusercontent.com',
            client_secret: 'GOCSPX-LiveOnlineSecret0001',
          },
        }),
        refreshToken: 'mock-refresh-token',
        uploadFolderId: `https://drive.google.com/drive/folders/${GDRIVE_UPLOAD_ROOT_ID}`,
        writeMode: 'oauth2',
        autoTest: true,
      }),
    });
    expect(activateRes.status).toBe(200);
    const activateJson = (await activateRes.json()) as VaultSecretsSaveResponse;
    expect(activateJson.status.gdriveReady).toBe(true);
    expect(activateJson.testResult?.ok).toBe(true);
    expect(activateJson.testResult?.writeProbeOk).toBe(true);

    // Dedicated POST /api/admin/vault/storage-test also succeeds using decrypted online secrets
    const stRes = await client.fetch('/api/admin/vault/storage-test', {
      method: 'POST',
      headers: authHeaders(admin),
      body: JSON.stringify({ runWriteProbe: true }),
    });
    expect(stRes.status).toBe(200);
    const stJson = (await stRes.json()) as VaultStorageTestResult;
    expect(stJson.ok).toBe(true);
    expect(stJson.authMode).toBe('oauth2');
    expect(stJson.folderId).toBe(GDRIVE_UPLOAD_ROOT_ID);
    expect(stJson.writeProbeOk).toBe(true);

    // Grant Erin 'auto' -> GET /api/vault/my/status immediately resolves effectiveBackend='gdrive'
    await client.fetch(`/api/admin/vault/grants/${erin.id}`, {
      method: 'PUT',
      headers: authHeaders(admin),
      body: JSON.stringify({ presetId: 'standard_30d', storageBackend: 'auto' }),
    });
    const erinStatus = (await (
      await client.fetch('/api/vault/my/status', { headers: { cookie: erin.cookie } })
    ).json()) as VaultUserUploadStatusResponse;
    expect(erinStatus.canUpload).toBe(true);
    expect(erinStatus.effectiveBackend).toBe('gdrive');
    expect(erinStatus.storage.gdriveReady).toBe(true);
    expect(erinStatus.storage.gdriveAuthMode).toBe('oauth2');

    // User GDrive upload using decrypted online credentials (zero R2 objects written)
    const payload = new TextEncoder().encode('ONLINE-ENCRYPTED-SECRETS-GDRIVE-E2E-PAYLOAD-2026');
    const uploaded = await uploadViaApi(client, erin, {
      name: 'online-secrets-test.txt',
      mime: 'text/plain',
      chunks: [payload],
    });
    expect(uploaded.file.storageBackend).toBe('gdrive');
    expect(uploaded.file.gdriveFileId).toBeTruthy();
    expect((await env.MEDIA.list()).objects).toHaveLength(0);
    expect(mockDrive.entries.has(uploaded.file.gdriveFileId!)).toBe(true);

    // Unified share redeem + download (200 & 206 Range) AND owner direct download
    const shareRes = await client.fetch('/api/vault/shares', {
      method: 'POST',
      headers: authHeaders(erin),
      body: JSON.stringify({
        fileId: uploaded.file.id,
        maxDownloads: 3,
        expiresIn: 3600,
        passcode: 'ON2026',
      }),
    });
    expect(shareRes.status).toBe(201);

    const redeemJson = (await (
      await client.fetch('/api/vault/redeem', {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ code: 'ON2026' }),
      })
    ).json()) as { ticketId: string };

    const dlRes = await client.fetch(`/api/vault/download/${redeemJson.ticketId}`);
    expect(dlRes.status).toBe(200);
    expect(new Uint8Array(await dlRes.arrayBuffer())).toEqual(payload);

    const dlRangeRes = await client.fetch(`/api/vault/download/${redeemJson.ticketId}`, {
      headers: { range: 'bytes=0-15' },
    });
    expect(dlRangeRes.status).toBe(206);
    expect(await dlRangeRes.text()).toBe('ONLINE-ENCRYPTED');

    const ownerDlRes = await client.fetch(`/api/vault/files/${uploaded.file.id}/download`, {
      headers: { cookie: erin.cookie },
    });
    expect(ownerDlRes.status).toBe(200);
    expect(new Uint8Array(await ownerDlRes.arrayBuffer())).toEqual(payload);
  });

  it('exchanges OAuth code (raw & callback URL form) via POST /api/admin/vault/secrets/oauth-exchange, encrypts token, masks response, and handles missing refresh_token', async () => {
    installMockGDriveUploadServer();
    const client = createTestClient({
      GDRIVE_OAUTH_CLIENT_ID: '',
      GDRIVE_OAUTH_CLIENT_SECRET: '',
      GDRIVE_OAUTH_REFRESH_TOKEN: '',
      GDRIVE_UPLOAD_FOLDER_ID: '',
    });
    const admin = await createAuthUser('oauth_admin', 'OAuth管理员', { role: 'admin' });

    const seenTokenRequests: Array<Record<string, string>> = [];
    let mockMode: 'ok' | 'missing_refresh' | 'invalid_grant' = 'ok';
    const exchangedRefreshToken = 'mock-refresh-token';
    const exchangedAccessToken = 'ya29.MockAccessTokenNeverLeakToClient';

    setVaultSecretsFetchForTests(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      expect(url).toBe('https://oauth2.googleapis.com/token');
      expect((init?.method ?? 'GET').toUpperCase()).toBe('POST');
      const params = new URLSearchParams(String(init?.body ?? ''));
      seenTokenRequests.push(Object.fromEntries(params.entries()));

      if (mockMode === 'invalid_grant') {
        return Response.json({ error: 'invalid_grant', error_description: 'Bad Request' }, { status: 400 });
      }
      if (mockMode === 'missing_refresh') {
        return Response.json({
          access_token: exchangedAccessToken,
          expires_in: 3600,
          scope: 'https://www.googleapis.com/auth/drive',
        });
      }
      return Response.json({
        access_token: exchangedAccessToken,
        refresh_token: exchangedRefreshToken,
        expires_in: 3600,
        scope: 'https://www.googleapis.com/auth/drive',
      });
    });

    const oauthClientId = '334455667788-oauth.apps.googleusercontent.com';
    const oauthClientSecret = 'GOCSPX-OAuthExchangeSecretXYZ1';

    // 1. Exchange using full callback URL form as `code` + `clientSecretJson` + `uploadFolderId` + `autoTest: true`
    const callbackUrl =
      'http://127.0.0.1:43123/callback?state=csrf123&code=4%2F0CallbackExtractedCode999&scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fdrive';
    const exchangeRes = await client.fetch('/api/admin/vault/secrets/oauth-exchange', {
      method: 'POST',
      headers: authHeaders(admin),
      body: JSON.stringify({
        clientSecretJson: JSON.stringify({
          web: {
            client_id: oauthClientId,
            client_secret: oauthClientSecret,
          },
        }),
        code: callbackUrl,
        redirectUri: 'http://127.0.0.1:43123/callback',
        uploadFolderId: `https://drive.google.com/drive/folders/${GDRIVE_UPLOAD_ROOT_ID}`,
        autoTest: true,
      }),
    });
    expect(exchangeRes.status).toBe(200);
    const exchangeText = await exchangeRes.text();
    // NEVER return raw refresh_token, access_token, client_secret, or raw code!
    expect(exchangeText).not.toContain(exchangedRefreshToken);
    expect(exchangeText).not.toContain(exchangedAccessToken);
    expect(exchangeText).not.toContain(oauthClientSecret);
    expect(exchangeText).not.toContain('4/0CallbackExtractedCode999');

    expect(seenTokenRequests).toHaveLength(1);
    expect(seenTokenRequests[0]).toEqual({
      grant_type: 'authorization_code',
      client_id: oauthClientId,
      client_secret: oauthClientSecret,
      code: '4/0CallbackExtractedCode999',
      redirect_uri: 'http://127.0.0.1:43123/callback',
    });

    const exchangeJson = JSON.parse(exchangeText) as VaultSecretsOAuthExchangeResponse;
    expect(exchangeJson.ok).toBe(true);
    expect(exchangeJson.status.hasOnlineSecrets).toBe(true);
    expect(exchangeJson.status.gdriveReady).toBe(true);
    expect(exchangeJson.status.fields.refreshToken).toEqual({
      configured: true,
      source: 'online_encrypted',
      masked: 'mock***oken',
    });
    expect(exchangeJson.testResult?.ok).toBe(true);

    // D1 stores encrypted ciphertext, never raw refresh token
    const storedRow = await env.DB.prepare('SELECT data FROM admin_settings WHERE key = ?')
      .bind(VAULT_GDRIVE_SECRETS_KEY)
      .first<{ data: string }>();
    expect(storedRow!.data).not.toContain(exchangedRefreshToken);
    expect(storedRow!.data).not.toContain(oauthClientSecret);

    // 2. Exchange using already-stored online client credentials + raw code when Google omits refresh_token -> clear 400 error
    mockMode = 'missing_refresh';
    const missingRefreshRes = await client.fetch('/api/admin/vault/secrets/oauth-exchange', {
      method: 'POST',
      headers: authHeaders(admin),
      body: JSON.stringify({
        code: '4/0RawAuthCodeWithoutRefresh',
        redirectUri: 'https://developers.google.com/oauthplayground',
      }),
    });
    expect(missingRefreshRes.status).toBe(400);
    const missingRefreshErr = ((await missingRefreshRes.json()) as { error: string }).error;
    expect(missingRefreshErr).toContain('refresh_token');
    expect(missingRefreshErr).toContain('prompt=consent');
    expect(seenTokenRequests[1]?.client_id).toBe(oauthClientId);
    expect(seenTokenRequests[1]?.code).toBe('4/0RawAuthCodeWithoutRefresh');

    // 3. Expired/invalid authorization code -> friendly Chinese 400 error
    mockMode = 'invalid_grant';
    const invalidGrantRes = await client.fetch('/api/admin/vault/secrets/oauth-exchange', {
      method: 'POST',
      headers: authHeaders(admin),
      body: JSON.stringify({
        code: '4/0ExpiredAuthCode',
        redirectUri: 'https://developers.google.com/oauthplayground',
      }),
    });
    expect(invalidGrantRes.status).toBe(400);
    expect(((await invalidGrantRes.json()) as { error: string }).error).toContain('授权码无效或已过期');
  });

  it('syncs secrets to Cloudflare Workers API via POST /api/admin/vault/secrets/sync-cloudflare and handles 403 permission error cleanly', async () => {
    const client = createTestClient({
      GDRIVE_OAUTH_CLIENT_ID: '',
      GDRIVE_OAUTH_CLIENT_SECRET: '',
      GDRIVE_OAUTH_REFRESH_TOKEN: '',
      GDRIVE_UPLOAD_FOLDER_ID: '',
      CF_API_TOKEN: 'cf_secret_token_for_test',
      CF_ACCOUNT_ID: 'cf_acct_998877',
      CF_WORKER_NAME: 'lvtushouji-site-prod',
    });
    const admin = await createAuthUser('cf_sync_admin', 'CF同步管理员', { role: 'admin' });

    // Save online secrets first
    await client.fetch('/api/admin/vault/secrets', {
      method: 'PUT',
      headers: authHeaders(admin),
      body: JSON.stringify({
        clientId: '777788889999-cf.apps.googleusercontent.com',
        clientSecret: 'GOCSPX-CfSyncSecret5555',
        refreshToken: '1//0gCfSyncRefreshToken4444',
        uploadFolderId: GDRIVE_UPLOAD_ROOT_ID,
        writeMode: 'oauth2',
      }),
    });

    // 1. Mock successful Cloudflare Worker Secrets PUT calls
    const putCalls: Array<{
      url: string;
      auth: string;
      body: { name: string; text: string; type: string };
    }> = [];
    setVaultSecretsFetchForTests(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      expect((init?.method ?? 'GET').toUpperCase()).toBe('PUT');
      const headers = new Headers(init?.headers);
      putCalls.push({
        url,
        auth: headers.get('authorization') ?? '',
        body: JSON.parse(String(init?.body ?? '{}')) as { name: string; text: string; type: string },
      });
      return Response.json({ success: true, result: { name: 'ok', type: 'secret_text' } });
    });

    const syncRes = await client.fetch('/api/admin/vault/secrets/sync-cloudflare', {
      method: 'POST',
      headers: authHeaders(admin),
      body: JSON.stringify({}),
    });
    expect(syncRes.status).toBe(200);
    const syncText = await syncRes.text();
    expect(syncText).not.toContain('GOCSPX-CfSyncSecret5555');
    expect(syncText).not.toContain('1//0gCfSyncRefreshToken4444');

    const syncJson = JSON.parse(syncText) as VaultSecretsCloudflareSyncResult;
    expect(syncJson.ok).toBe(true);
    expect(syncJson.workerName).toBe('lvtushouji-site-prod');
    expect(syncJson.results).toHaveLength(5);
    expect(syncJson.results.every((r) => r.ok)).toBe(true);

    const expectedEndpoint =
      'https://api.cloudflare.com/client/v4/accounts/cf_acct_998877/workers/scripts/lvtushouji-site-prod/secrets';
    expect(putCalls).toHaveLength(5);
    expect(putCalls.every((c) => c.url === expectedEndpoint)).toBe(true);
    expect(putCalls.every((c) => c.auth === 'Bearer cf_secret_token_for_test')).toBe(true);
    expect(putCalls.every((c) => c.body.type === 'secret_text')).toBe(true);
    expect(Object.fromEntries(putCalls.map((c) => [c.body.name, c.body.text]))).toEqual({
      GDRIVE_OAUTH_CLIENT_ID: '777788889999-cf.apps.googleusercontent.com',
      GDRIVE_OAUTH_CLIENT_SECRET: 'GOCSPX-CfSyncSecret5555',
      GDRIVE_OAUTH_REFRESH_TOKEN: '1//0gCfSyncRefreshToken4444',
      GDRIVE_UPLOAD_FOLDER_ID: GDRIVE_UPLOAD_ROOT_ID,
      GDRIVE_WRITE_MODE: 'oauth2',
    });

    // 2. PUT /api/admin/vault/secrets with syncToCloudflare: true also returns cfSync
    const putWithSyncRes = await client.fetch('/api/admin/vault/secrets', {
      method: 'PUT',
      headers: authHeaders(admin),
      body: JSON.stringify({
        writeMode: 'auto',
        syncToCloudflare: true,
      }),
    });
    expect(putWithSyncRes.status).toBe(200);
    const putWithSyncJson = (await putWithSyncRes.json()) as VaultSecretsSaveResponse;
    expect(putWithSyncJson.cfSync?.ok).toBe(true);
    expect(putWithSyncJson.cfSync?.workerName).toBe('lvtushouji-site-prod');

    // 3. Mock Cloudflare 403 Forbidden -> friendly Chinese permission hint
    setVaultSecretsFetchForTests(async () =>
      Response.json(
        { success: false, errors: [{ code: 10000, message: 'Authentication error' }] },
        { status: 403 },
      ),
    );
    const forbiddenSyncRes = await client.fetch('/api/admin/vault/secrets/sync-cloudflare', {
      method: 'POST',
      headers: authHeaders(admin),
      body: JSON.stringify({}),
    });
    expect(forbiddenSyncRes.status).toBe(200);
    const forbiddenSync = (await forbiddenSyncRes.json()) as VaultSecretsCloudflareSyncResult;
    expect(forbiddenSync.ok).toBe(false);
    expect(forbiddenSync.summary).toContain('Workers Scripts');
    expect(forbiddenSync.summary).toContain('Edit');
    expect(forbiddenSync.results.every((r) => !r.ok && r.error?.includes('权限不足'))).toBe(true);

    // 3. Missing CF env vars -> 400 with clear guidance
    const noCfClient = createTestClient({
      CF_API_TOKEN: '',
      CF_ACCOUNT_ID: '',
      CF_WORKER_NAME: '',
    });
    const noCfRes = await noCfClient.fetch('/api/admin/vault/secrets/sync-cloudflare', {
      method: 'POST',
      headers: authHeaders(admin),
      body: JSON.stringify({}),
    });
    expect(noCfRes.status).toBe(400);
    expect(((await noCfRes.json()) as { error: string }).error).toContain('CF_API_TOKEN');
  });

  it('clears online secrets via DELETE /api/admin/vault/secrets and cleanly falls back to R2 or Worker env', async () => {
    const admin = await createAuthUser('del_sec_admin', '清理管理员', { role: 'admin' });
    const member = await createAuthUser('del_sec_member', '回退成员');

    // Case A: No Worker env secrets -> DELETE falls back to R2
    const r2Client = createTestClient({
      GDRIVE_OAUTH_CLIENT_ID: '',
      GDRIVE_OAUTH_CLIENT_SECRET: '',
      GDRIVE_OAUTH_REFRESH_TOKEN: '',
      GDRIVE_UPLOAD_FOLDER_ID: '',
    });

    await r2Client.fetch('/api/admin/vault/secrets', {
      method: 'PUT',
      headers: authHeaders(admin),
      body: JSON.stringify({
        clientId: '444455556666-del.apps.googleusercontent.com',
        clientSecret: 'GOCSPX-DeleteMeSecret7777',
        refreshToken: '1//0gDeleteMeRefreshToken6666',
        uploadFolderId: GDRIVE_UPLOAD_ROOT_ID,
        writeMode: 'oauth2',
      }),
    });

    await r2Client.fetch(`/api/admin/vault/grants/${member.id}`, {
      method: 'PUT',
      headers: authHeaders(admin),
      body: JSON.stringify({ presetId: 'standard_30d', storageBackend: 'auto' }),
    });

    const delRes = await r2Client.fetch('/api/admin/vault/secrets', {
      method: 'DELETE',
      headers: authHeaders(admin, false),
    });
    expect(delRes.status).toBe(200);
    const delJson = (await delRes.json()) as VaultSecretsDeleteResponse;
    expect(delJson.ok).toBe(true);
    expect(delJson.status.hasOnlineSecrets).toBe(false);
    expect(delJson.status.gdriveReady).toBe(false);
    expect(delJson.status.effectiveAuthMode).toBe('none');
    expect(delJson.capability.effectiveDefaultBackend).toBe('r2');

    // D1 row physically deleted
    const rowAfterDel = await env.DB.prepare('SELECT data FROM admin_settings WHERE key = ?')
      .bind(VAULT_GDRIVE_SECRETS_KEY)
      .first();
    expect(rowAfterDel).toBeNull();

    // User status cleanly reflects R2 fallback
    const memberStatusAfterDel = (await (
      await r2Client.fetch('/api/vault/my/status', { headers: { cookie: member.cookie } })
    ).json()) as VaultUserUploadStatusResponse;
    expect(memberStatusAfterDel.effectiveBackend).toBe('r2');
    expect(memberStatusAfterDel.storage.gdriveReady).toBe(false);

    // Case B: Worker env secrets present -> online override takes precedence, DELETE cleanly reverts to worker_secret
    const envFallbackClient = createTestClient({
      GDRIVE_OAUTH_CLIENT_ID: '101010101010-env.apps.googleusercontent.com',
      GDRIVE_OAUTH_CLIENT_SECRET: 'GOCSPX-WorkerFallbackSecret11',
      GDRIVE_OAUTH_REFRESH_TOKEN: '1//0gWorkerFallbackRefresh22',
      GDRIVE_UPLOAD_FOLDER_ID: GDRIVE_UPLOAD_ROOT_ID,
      GDRIVE_WRITE_MODE: 'oauth2',
    });

    await envFallbackClient.fetch('/api/admin/vault/secrets', {
      method: 'PUT',
      headers: authHeaders(admin),
      body: JSON.stringify({
        clientId: '202020202020-ovr.apps.googleusercontent.com',
        clientSecret: 'GOCSPX-OnlineOverrideSecret33',
        refreshToken: '1//0gOnlineOverrideRefresh44',
      }),
    });

    const beforeRevert = (await (
      await envFallbackClient.fetch('/api/admin/vault/secrets', {
        headers: { cookie: admin.cookie },
      })
    ).json()) as VaultSecretsStatusResponse;
    expect(beforeRevert.hasOnlineSecrets).toBe(true);
    expect(beforeRevert.fields.clientId).toEqual({
      configured: true,
      source: 'online_encrypted',
      masked: '2020***.com',
    });

    const revertRes = await envFallbackClient.fetch('/api/admin/vault/secrets', {
      method: 'DELETE',
      headers: authHeaders(admin, false),
    });
    expect(revertRes.status).toBe(200);
    const revertJson = (await revertRes.json()) as VaultSecretsDeleteResponse;
    expect(revertJson.status.hasOnlineSecrets).toBe(false);
    expect(revertJson.status.gdriveReady).toBe(true);
    expect(revertJson.status.effectiveAuthMode).toBe('oauth2');
    expect(revertJson.status.fields.clientId).toEqual({
      configured: true,
      source: 'worker_secret',
      masked: '1010***.com',
    });
    expect(revertJson.status.fields.refreshToken.source).toBe('worker_secret');
  });

  it('validates pure CLI helper functions exported by scripts/setup-gdrive-secrets.mjs', () => {
    // 1. parseGoogleOAuthJson: installed, web, flat, and error cases
    const installedParsed = cliParseGoogleOAuthJson(
      JSON.stringify({
        installed: {
          client_id: '12345-desktop.apps.googleusercontent.com',
          client_secret: 'GOCSPX-desktop-secret',
          redirect_uris: ['http://localhost'],
        },
      }),
    );
    expect(installedParsed).toEqual({
      clientId: '12345-desktop.apps.googleusercontent.com',
      clientSecret: 'GOCSPX-desktop-secret',
      redirectUris: ['http://localhost'],
      clientKind: 'installed',
    });

    const webParsed = cliParseGoogleOAuthJson(
      JSON.stringify({
        web: {
          client_id: '67890-web.apps.googleusercontent.com',
          client_secret: 'GOCSPX-web-secret',
          redirect_uris: ['https://developers.google.com/oauthplayground'],
        },
      }),
    );
    expect(webParsed).toEqual({
      clientId: '67890-web.apps.googleusercontent.com',
      clientSecret: 'GOCSPX-web-secret',
      redirectUris: ['https://developers.google.com/oauthplayground'],
      clientKind: 'web',
    });

    expect(() =>
      cliParseGoogleOAuthJson(
        JSON.stringify({
          type: 'service_account',
          client_email: 'sa@demo.iam.gserviceaccount.com',
          private_key: '-----BEGIN PRIVATE KEY-----\nxxx\n-----END PRIVATE KEY-----',
        }),
      ),
    ).toThrow(/Service Account/);
    expect(() => cliParseGoogleOAuthJson('{bad json')).toThrow(/JSON 解析失败/);
    expect(() => cliParseGoogleOAuthJson(JSON.stringify({ installed: { client_id: 'only-id' } }))).toThrow(
      /client_id|client_secret/,
    );

    // 2. extractFolderId: Drive folders URL, open?id= URL, raw ID, empty
    expect(
      cliExtractFolderId('https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUvWx?usp=sharing'),
    ).toBe('1AbCdEfGhIjKlMnOpQrStUvWx');
    expect(
      cliExtractFolderId('https://drive.google.com/drive/u/0/folders/1User0FolderId_123456'),
    ).toBe('1User0FolderId_123456');
    expect(
      cliExtractFolderId('https://drive.google.com/open?id=1OpenLinkFolder_987654&authuser=0'),
    ).toBe('1OpenLinkFolder_987654');
    expect(cliExtractFolderId('  1RawFolderId_112233  ')).toBe('1RawFolderId_112233');
    expect(cliExtractFolderId('   ')).toBe('');

    // 3. mergeDevVarsContent: preserves unrelated keys, comments, CRLF, replaces existing keys, appends missing
    const existingCrlf = [
      '# Existing local secrets',
      'SESSION_SECRET=keep-this-session-secret',
      'GDRIVE_OAUTH_CLIENT_ID=old-client-id',
      '',
      'TIANDITU_KEY=keep-tianditu',
      '',
    ].join('\r\n');
    const merged = cliMergeDevVarsContent(existingCrlf, {
      GDRIVE_OAUTH_CLIENT_ID: 'new-client-id',
      GDRIVE_OAUTH_CLIENT_SECRET: 'new-secret with space',
      GDRIVE_OAUTH_REFRESH_TOKEN: '1//0gNewRefreshToken',
      GDRIVE_WRITE_MODE: 'oauth2',
      EMPTY_IGNORED: '   ',
    });
    expect(merged).toContain('# Existing local secrets\r\n');
    expect(merged).toContain('SESSION_SECRET=keep-this-session-secret\r\n');
    expect(merged).toContain('TIANDITU_KEY=keep-tianditu\r\n');
    expect(merged).toContain('GDRIVE_OAUTH_CLIENT_ID=new-client-id\r\n');
    expect(merged).not.toContain('old-client-id');
    expect(merged).toContain('GDRIVE_OAUTH_CLIENT_SECRET="new-secret with space"\r\n');
    expect(merged).toContain('GDRIVE_OAUTH_REFRESH_TOKEN=1//0gNewRefreshToken\r\n');
    expect(merged).toContain('GDRIVE_WRITE_MODE=oauth2\r\n');
    expect(merged).not.toContain('EMPTY_IGNORED');

    // Empty initial content produces clean LF output
    const fromEmpty = cliMergeDevVarsContent('', { GDRIVE_WRITE_MODE: 'oauth2' });
    expect(fromEmpty).toContain('GDRIVE_WRITE_MODE=oauth2\n');
    expect(fromEmpty).not.toContain('\r\n');

    // 4. maskSecret: >=12 chars, 4..11 chars, <4 chars, empty
    expect(cliMaskSecret('1234567890abcdef')).toBe('1234***cdef');
    expect(cliMaskSecret('abcdef')).toBe('***ef');
    expect(cliMaskSecret('abc')).toBe('***');
    expect(cliMaskSecret('  ')).toBe('');
  });
});
