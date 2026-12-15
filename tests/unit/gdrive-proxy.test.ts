import { env, SELF } from 'cloudflare:test';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ApiError } from '../../src/shared/errors';
import type {
  DownloadAccelConfig,
  GDriveAdminStatus,
  GDriveBrowseResponse,
  GDriveRedeemResult,
  GDriveShareCreateResponse,
  PublicDownloadAccelConfig,
} from '../../src/shared/gdrive-types';
import { ensureSchema } from '../../src/server/db/schema';
import {
  isTrustedDownloadCorsOrigin,
  normalizeAccelOrigin,
} from '../../src/server/lib/download-accel';
import {
  clearGDriveTokenCacheForTests,
  GDRIVE_FOLDER_MIME,
  mintServiceAccountJwt,
  setGDriveFetchForTests,
} from '../../src/server/lib/gdrive';
import {
  authorizeCloudMutation,
  beginCloudRequest,
  CloudSecurityError,
  finishCloudResponse,
} from '../../src/server/middleware/security';
import { authRoutes } from '../../src/server/routes/auth';
import {
  canUseHotGdriveRangeFastPath,
  clearGDriveRouteCachesForTests,
  gdriveRoutes,
  handleHotGdriveRangeDownload,
} from '../../src/server/routes/gdrive';
import type { AppBindings, AppVariables } from '../../src/server/types';
import { resetTestDatabase } from './test-db';

const ORIGIN = 'http://127.0.0.1:5173';
const ROOT_FOLDER_ID = '1RootSharedFolderId_123456';
const SUB_FOLDER_ID = '1SubSharedFolderId_123456';
const FILE_IN_SUB_ID = '1AllowedBinaryFile_123456';
const DOC_IN_ROOT_ID = '1AllowedGoogleDoc__123456';
const VIDEO_IN_SUB_ID = '1AllowedMp4Video___123456';
const SECRET_OUTSIDE_ID = '1PrivateSecretFile_123456';
const TRASHED_FILE_ID = '1TrashedDriveFile__123456';
const SA_EMAIL = 'siteshare-bot@demo-project.iam.gserviceaccount.com';

function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin);
}

function fromBase64Url(str: string): Uint8Array<ArrayBuffer> {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (str.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

async function generateTestRsaKeyPair(): Promise<{ privateKeyPem: string; publicKey: CryptoKey }> {
  const pair = (await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  const b64 = toBase64(pkcs8).replace(/(.{64})/g, '$1\n');
  const privateKeyPem = `-----BEGIN PRIVATE KEY-----\n${b64}\n-----END PRIVATE KEY-----`;
  return { privateKeyPem, publicKey: pair.publicKey };
}

function createTestApp(extraEnv: Partial<AppBindings> = {}) {
  const app = new Hono<{ Bindings: AppBindings; Variables: AppVariables }>();
  app.use('*', async (c, next) => {
    const mergedEnv = { ...c.env, ...extraEnv } as AppBindings;
    await ensureSchema(mergedEnv.DB);
    c.set('costEnv', mergedEnv);
    const ctx = await beginCloudRequest(c.req.raw, mergedEnv);
    c.set('cloudCtx', ctx);
    await authorizeCloudMutation(c.req.raw, ctx);
    await next();
    c.res = await finishCloudResponse(c.req.raw, mergedEnv, ctx, c.res);
  });
  app.route('/', authRoutes);
  app.route('/api/gdrive', gdriveRoutes);
  app.onError((error, c) => {
    const known = error instanceof ApiError || error instanceof CloudSecurityError;
    return c.json({ error: known ? error.message : 'unexpected error' }, known ? (error.status as 400) : 503);
  });
  return {
    fetch: (input: string, init?: RequestInit) =>
      app.fetch(new Request(input, init), { ...(env as unknown as AppBindings), ...extraEnv }),
  };
}

function extractCookies(headers: Headers): string {
  return headers
    .getSetCookie()
    .filter((c: string) => !c.includes('Max-Age=0'))
    .map((c: string) => c.split(';')[0])
    .join('; ');
}

async function setupAdmin(client: ReturnType<typeof createTestApp>) {
  const res = await client.fetch(`${ORIGIN}/api/security/auth`, {
    method: 'POST',
    headers: {
      origin: ORIGIN,
      'content-type': 'application/json',
      'x-travel-setup-token': (env as unknown as AppBindings).SETUP_TOKEN!,
    },
    body: JSON.stringify({ action: 'setup', password: 'gdrive-test-password-123' }),
  });
  expect(res.status).toBe(200);
  const cookies = extractCookies(res.headers);
  const json = (await res.json()) as { csrfToken: string };
  return { cookies, csrfToken: json.csrfToken };
}

const BINARY_CONTENT = new TextEncoder().encode('HELLO-GOOGLE-DRIVE-STREAM-0123456789');

function installMockGoogleDrive(options?: { simulateQuotaExceeded?: boolean }) {
  const metaMap: Record<string, Record<string, unknown>> = {
    [ROOT_FOLDER_ID]: {
      id: ROOT_FOLDER_ID,
      name: 'SiteShare',
      mimeType: GDRIVE_FOLDER_MIME,
      parents: ['1MyDriveOuterRoot_999'],
      trashed: false,
    },
    [SUB_FOLDER_ID]: {
      id: SUB_FOLDER_ID,
      name: 'Trip2026',
      mimeType: GDRIVE_FOLDER_MIME,
      parents: [ROOT_FOLDER_ID],
      trashed: false,
    },
    [FILE_IN_SUB_ID]: {
      id: FILE_IN_SUB_ID,
      name: 'chuanxi-raw.zip',
      mimeType: 'application/zip',
      size: String(BINARY_CONTENT.byteLength),
      modifiedTime: '2026-12-10T10:00:00.000Z',
      parents: [SUB_FOLDER_ID],
      trashed: false,
    },
    [VIDEO_IN_SUB_ID]: {
      id: VIDEO_IN_SUB_ID,
      name: '朝朝办公室无雾.mp4',
      mimeType: 'video/mp4',
      size: String(BINARY_CONTENT.byteLength),
      modifiedTime: '2026-12-10T11:00:00.000Z',
      parents: [SUB_FOLDER_ID],
      trashed: false,
      hasThumbnail: true,
      thumbnailLink: 'https://lh3.googleusercontent.com/drive-storage/mock-video-thumb=s220',
      videoMediaMetadata: { width: 1280, height: 720, durationMillis: '183999' },
    },
    [DOC_IN_ROOT_ID]: {
      id: DOC_IN_ROOT_ID,
      name: '外拍行程单',
      mimeType: 'application/vnd.google-apps.document',
      size: '0',
      modifiedTime: '2026-12-11T10:00:00.000Z',
      parents: [ROOT_FOLDER_ID],
      trashed: false,
    },
    [SECRET_OUTSIDE_ID]: {
      id: SECRET_OUTSIDE_ID,
      name: 'private-tax.pdf',
      mimeType: 'application/pdf',
      size: '1024',
      parents: ['1OtherPrivateFolder_888'],
      trashed: false,
    },
    [TRASHED_FILE_ID]: {
      id: TRASHED_FILE_ID,
      name: 'deleted.zip',
      mimeType: 'application/zip',
      size: '512',
      parents: [ROOT_FOLDER_ID],
      trashed: true,
    },
  };

  let tokenCalls = 0;

  setGDriveFetchForTests(async (input, init) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(urlStr);

    if (url.hostname === 'oauth2.googleapis.com' && url.pathname === '/token') {
      tokenCalls += 1;
      return Response.json({ access_token: 'mock-gdrive-access-token', expires_in: 3600 });
    }

    if (url.hostname === 'lh3.googleusercontent.com' && url.pathname.includes('mock-video-thumb')) {
      const thumbBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
      return new Response(thumbBytes, {
        status: 200,
        headers: { 'content-type': 'image/jpeg', 'content-length': String(thumbBytes.byteLength) },
      });
    }

    if (url.hostname === 'www.googleapis.com' && url.pathname.startsWith('/drive/v3/files')) {
      const authHeader = new Headers(init?.headers).get('authorization');
      if (authHeader !== 'Bearer mock-gdrive-access-token') {
        return new Response('Unauthorized', { status: 401 });
      }

      // List folder children
      if (url.pathname === '/drive/v3/files') {
        const q = url.searchParams.get('q') ?? '';
        const match = /'([^']+)' in parents/.exec(q);
        const parentId = match?.[1] ?? '';
        const children = Object.values(metaMap).filter(
          (item) => Array.isArray(item.parents) && item.parents.includes(parentId) && item.trashed !== true,
        );
        return Response.json({ files: children });
      }

      // Export Google Workspace doc
      const exportMatch = /^\/drive\/v3\/files\/([^/]+)\/export$/.exec(url.pathname);
      if (exportMatch) {
        const fileId = decodeURIComponent(exportMatch[1]!);
        const mime = url.searchParams.get('mimeType') || 'application/pdf';
        if (!metaMap[fileId]) return new Response('Not Found', { status: 404 });
        const body = new TextEncoder().encode(`%PDF-1.4 MOCK EXPORT ${fileId} ${mime}`);
        return new Response(body, {
          status: 200,
          headers: { 'content-type': mime, 'content-length': String(body.byteLength) },
        });
      }

      // File metadata or alt=media download
      const fileMatch = /^\/drive\/v3\/files\/([^/]+)$/.exec(url.pathname);
      if (fileMatch) {
        const fileId = decodeURIComponent(fileMatch[1]!);
        const meta = metaMap[fileId];
        if (!meta) return new Response('Not Found', { status: 404 });

        if (url.searchParams.get('alt') === 'media') {
          if (options?.simulateQuotaExceeded) {
            return Response.json(
              { error: { errors: [{ reason: 'downloadQuotaExceeded' }] } },
              { status: 403 },
            );
          }
          const range = new Headers(init?.headers).get('range');
          if (range) {
            const m = /^bytes=(\d+)-(\d*)$/.exec(range);
            if (!m) return new Response(null, { status: 416 });
            const start = Number(m[1]);
            const end = m[2] ? Math.min(BINARY_CONTENT.byteLength - 1, Number(m[2])) : BINARY_CONTENT.byteLength - 1;
            const slice = BINARY_CONTENT.slice(start, end + 1);
            return new Response(slice, {
              status: 206,
              headers: {
                'content-type': String(meta.mimeType),
                'content-length': String(slice.byteLength),
                'content-range': `bytes ${start}-${end}/${BINARY_CONTENT.byteLength}`,
              },
            });
          }
          return new Response(BINARY_CONTENT, {
            status: 200,
            headers: {
              'content-type': String(meta.mimeType),
              'content-length': String(BINARY_CONTENT.byteLength),
            },
          });
        }

        return Response.json(meta);
      }
    }

    return new Response('Unhandled mock URL', { status: 500 });
  });

  return { getTokenCalls: () => tokenCalls };
}

describe('V7.1 Least-Privilege Google Drive Controlled Share Proxy', () => {
  beforeEach(async () => {
    await resetTestDatabase(env.DB);
    setGDriveFetchForTests(null);
    clearGDriveTokenCacheForTests();
    clearGDriveRouteCachesForTests();
  });

  afterEach(() => {
    setGDriveFetchForTests(null);
    clearGDriveTokenCacheForTests();
    clearGDriveRouteCachesForTests();
  });

  it('mints verifiable RS256 Service Account JWT using WebCrypto with zero third-party deps', async () => {
    const { privateKeyPem, publicKey } = await generateTestRsaKeyPair();
    const jwt = await mintServiceAccountJwt(SA_EMAIL, privateKeyPem, 1_700_000_000);
    const parts = jwt.split('.');
    expect(parts).toHaveLength(3);

    const header = JSON.parse(new TextDecoder().decode(fromBase64Url(parts[0]!))) as Record<string, unknown>;
    const payload = JSON.parse(new TextDecoder().decode(fromBase64Url(parts[1]!))) as Record<string, unknown>;
    expect(header).toEqual({ alg: 'RS256', typ: 'JWT' });
    expect(payload.iss).toBe(SA_EMAIL);
    expect(payload.scope).toBe('https://www.googleapis.com/auth/drive.readonly');
    expect(payload.exp).toBe(1_700_003_600);

    const valid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      publicKey,
      fromBase64Url(parts[2]!),
      new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
    );
    expect(valid).toBe(true);
  });

  it('enforces root-folder boundary, passcode uniqueness, atomic redeem, Range 206 streaming, Docs export, and instant revoke', async () => {
    const { privateKeyPem } = await generateTestRsaKeyPair();
    const mock = installMockGoogleDrive();

    // 1. Unconfigured environment reports configured=false and blocks browse with 503
    const unconfClient = createTestApp({
      GDRIVE_SERVICE_ACCOUNT_JSON: '',
      GDRIVE_SERVICE_ACCOUNT_EMAIL: '',
      GDRIVE_PRIVATE_KEY: '',
      GDRIVE_ROOT_FOLDER_ID: '',
    });
    const adminUnconf = await setupAdmin(unconfClient);
    const unconfStatus = (await (
      await unconfClient.fetch(`${ORIGIN}/api/gdrive/admin/status`, {
        headers: { cookie: adminUnconf.cookies },
      })
    ).json()) as GDriveAdminStatus;
    expect(unconfStatus.configured).toBe(false);
    expect(
      (
        await unconfClient.fetch(`${ORIGIN}/api/gdrive/admin/browse`, {
          headers: { cookie: adminUnconf.cookies },
        })
      ).status,
    ).toBe(503);

    // 2. Configured environment using single JSON secret + dedicated root folder ID
    const gdriveEnv = {
      GDRIVE_SERVICE_ACCOUNT_JSON: JSON.stringify({
        client_email: SA_EMAIL,
        private_key: privateKeyPem,
      }),
      GDRIVE_ROOT_FOLDER_ID: ROOT_FOLDER_ID,
    };
    const client = createTestApp(gdriveEnv);

    const statusRes = await client.fetch(`${ORIGIN}/api/gdrive/admin/status`, {
      headers: { cookie: adminUnconf.cookies },
    });
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as GDriveAdminStatus;
    expect(statusJson.configured).toBe(true);
    expect(statusJson.accountEmailMasked).toBe('si***@demo-project.iam.gserviceaccount.com');

    // Admin browse lists SiteShare children (excludes trashed file)
    const browseRes = await client.fetch(`${ORIGIN}/api/gdrive/admin/browse`, {
      headers: { cookie: adminUnconf.cookies },
    });
    expect(browseRes.status).toBe(200);
    const browseJson = (await browseRes.json()) as GDriveBrowseResponse;
    expect(browseJson.isRoot).toBe(true);
    expect(browseJson.items.map((i) => i.id).sort()).toEqual([DOC_IN_ROOT_ID, SUB_FOLDER_ID].sort());

    // Admin CANNOT share a file outside GDRIVE_ROOT_FOLDER_ID or a trashed file
    const outsideAttempt = await client.fetch(`${ORIGIN}/api/gdrive/admin/shares`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        cookie: adminUnconf.cookies,
        'x-travel-csrf': adminUnconf.csrfToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ driveFileId: SECRET_OUTSIDE_ID, passcode: 'OUT123' }),
    });
    expect(outsideAttempt.status).toBe(403);

    const trashedAttempt = await client.fetch(`${ORIGIN}/api/gdrive/admin/shares`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        cookie: adminUnconf.cookies,
        'x-travel-csrf': adminUnconf.csrfToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ driveFileId: TRASHED_FILE_ID, passcode: 'TRS123' }),
    });
    expect(trashedAttempt.status).toBe(404);

    // 3. Create single-file share + verify case-insensitive passcode collision returns 409
    const createFileShareRes = await client.fetch(`${ORIGIN}/api/gdrive/admin/shares`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        cookie: adminUnconf.cookies,
        'x-travel-csrf': adminUnconf.csrfToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        driveFileId: FILE_IN_SUB_ID,
        passcode: 'Ab12Cd',
        maxDownloads: 2,
        expiresInHours: 48,
        note: '川西原片',
      }),
    });
    expect(createFileShareRes.status).toBe(201);
    const createdFileShare = (await createFileShareRes.json()) as GDriveShareCreateResponse;
    expect(createdFileShare.passcode).toBe('Ab12Cd');
    expect(createdFileShare.share.kind).toBe('file');

    const dupCodeRes = await client.fetch(`${ORIGIN}/api/gdrive/admin/shares`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        cookie: adminUnconf.cookies,
        'x-travel-csrf': adminUnconf.csrfToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ driveFileId: DOC_IN_ROOT_ID, passcode: 'ab12cd' }),
    });
    expect(dupCodeRes.status).toBe(409);

    // 4. In-app browsers (QQ / WeChat) MUST be blocked with 403 BEFORE consuming any download count
    const qqAndroidAttempt = await client.fetch(`${ORIGIN}/api/gdrive/redeem`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'content-type': 'application/json',
        'user-agent':
          'Mozilla/5.0 (Linux; Android 17; V2454A; wv) AppleWebKit/537.36 Chrome/158.0 Mobile Safari/537.36 V1_AND_SQ_9.3.90 QQ/9.3.90.43625',
      },
      body: JSON.stringify({ code: 'AB12CD', requestId: 'req-qq-blocked' }),
    });
    expect(qqAndroidAttempt.status).toBe(403);
    const wechatAttempt = await client.fetch(`${ORIGIN}/api/gdrive/redeem`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'content-type': 'application/json',
        'user-agent':
          'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6_2 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 MicroMessenger/8.0.50',
      },
      body: JSON.stringify({ code: 'AB12CD', requestId: 'req-wx-blocked' }),
    });
    expect(wechatAttempt.status).toBe(403);

    // 4b. Visitor in a supported browser redeems with idempotent requestId (still has full remainingDownloads=1)
    const redeem1 = await client.fetch(`${ORIGIN}/api/gdrive/redeem`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ code: 'AB12CD', requestId: 'req-same-1' }),
    });
    expect(redeem1.status).toBe(200);
    const visitorCookie = extractCookies(redeem1.headers);
    const slip1 = (await redeem1.json()) as GDriveRedeemResult;
    expect(slip1.remainingDownloads).toBe(1);
    expect(slip1.ticketExpiresAt).toBeTruthy();
    expect(slip1.shareExpiresAt).toBeTruthy();
    expect(Date.parse(slip1.ticketExpiresAt)).toBeLessThan(Date.parse(slip1.shareExpiresAt));

    const redeem1Repeat = await client.fetch(`${ORIGIN}/api/gdrive/redeem`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        cookie: visitorCookie,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ code: 'AB12CD', requestId: 'req-same-1' }),
    });
    expect(redeem1Repeat.status).toBe(200);
    const slip1Repeat = (await redeem1Repeat.json()) as GDriveRedeemResult;
    expect(slip1Repeat.ticketId).toBe(slip1.ticketId);
    expect(slip1Repeat.remainingDownloads).toBe(1);

    // 5. Resumable Range 206 download + hardened attachment/sandbox headers + ignores tampered fileId
    const rangeRes = await client.fetch(
      `${ORIGIN}/api/gdrive/tickets/${slip1.ticketId}/download?fileId=${SECRET_OUTSIDE_ID}`,
      { headers: { range: 'bytes=0-4' } },
    );
    expect(rangeRes.status).toBe(206);
    expect(await rangeRes.text()).toBe('HELLO');
    expect(rangeRes.headers.get('content-disposition')).toContain('attachment');
    expect(rangeRes.headers.get('content-disposition')).toMatch(/filename="[^"]+\.zip"/);
    expect(rangeRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(rangeRes.headers.get('content-security-policy')).toContain('sandbox allow-downloads');
    expect(rangeRes.headers.get('referrer-policy')).toBe('no-referrer');
    expect(rangeRes.headers.get('content-range')).toBe(`bytes 0-4/${BINARY_CONTENT.byteLength}`);
    expect(mock.getTokenCalls()).toBe(1); // OAuth token cached across API calls

    // Single-file ticket cannot browse folder list
    expect(
      (await client.fetch(`${ORIGIN}/api/gdrive/tickets/${slip1.ticketId}/list`)).status,
    ).toBe(403);

    // 6. Google Workspace Doc export share
    const createDocShare = await client.fetch(`${ORIGIN}/api/gdrive/admin/shares`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        cookie: adminUnconf.cookies,
        'x-travel-csrf': adminUnconf.csrfToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ driveFileId: DOC_IN_ROOT_ID, passcode: 'DOC777' }),
    });
    expect(createDocShare.status).toBe(201);
    const docSlip = (await (
      await client.fetch(`${ORIGIN}/api/gdrive/redeem`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ code: 'DOC777' }),
      })
    ).json()) as GDriveRedeemResult;
    expect(docSlip.isGoogleWorkspaceDoc).toBe(true);
    expect(docSlip.exportFormats).toEqual(['pdf', 'docx']);

    const docDownload = await client.fetch(
      `${ORIGIN}/api/gdrive/tickets/${docSlip.ticketId}/download?export=pdf`,
    );
    expect(docDownload.status).toBe(200);
    expect(docDownload.headers.get('content-type')).toContain('application/pdf');
    expect(decodeURIComponent(docDownload.headers.get('content-disposition') ?? '')).toContain('.pdf');
    expect(await docDownload.text()).toContain('%PDF-1.4 MOCK EXPORT');

    // 7. Folder share: allows browsing & downloading inside SUB_FOLDER_ID, BLOCKS escaping to ROOT or SECRET
    const createFolderShare = await client.fetch(`${ORIGIN}/api/gdrive/admin/shares`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        cookie: adminUnconf.cookies,
        'x-travel-csrf': adminUnconf.csrfToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ driveFileId: SUB_FOLDER_ID, passcode: 'DIR888' }),
    });
    expect(createFolderShare.status).toBe(201);
    const folderSlip = (await (
      await client.fetch(`${ORIGIN}/api/gdrive/redeem`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ code: 'DIR888' }),
      })
    ).json()) as GDriveRedeemResult;
    expect(folderSlip.kind).toBe('folder');

    const subList = (await (
      await client.fetch(`${ORIGIN}/api/gdrive/tickets/${folderSlip.ticketId}/list`)
    ).json()) as GDriveBrowseResponse;
    expect(subList.items.map((i) => i.id).sort()).toEqual([FILE_IN_SUB_ID, VIDEO_IN_SUB_ID].sort());
    const videoListItem = subList.items.find((i) => i.id === VIDEO_IN_SUB_ID);
    expect(videoListItem?.hasThumbnail).toBe(true);
    expect(videoListItem?.mediaWidth).toBe(1280);
    expect(videoListItem?.mediaHeight).toBe(720);
    expect(videoListItem?.durationMs).toBe(183999);

    // Lightweight proxied thumbnail preview returns JPEG with private cache & strict sandbox CSP
    const previewRes = await client.fetch(
      `${ORIGIN}/api/gdrive/tickets/${folderSlip.ticketId}/preview?fileId=${VIDEO_IN_SUB_ID}&size=960`,
    );
    expect(previewRes.status).toBe(200);
    expect(previewRes.headers.get('content-type')).toBe('image/jpeg');
    expect(previewRes.headers.get('cache-control')).toBe('private, max-age=1800');
    expect(previewRes.headers.get('content-security-policy')).toBe("sandbox; default-src 'none'");
    expect((await previewRes.arrayBuffer()).byteLength).toBe(6);

    // Video downloads must return application/octet-stream with ASCII fallback + RFC 5987 UTF-8 filename
    // so iOS Safari / WKWebView downloads the file cleanly instead of hijacking into a black inline player.
    const videoRes = await client.fetch(
      `${ORIGIN}/api/gdrive/tickets/${folderSlip.ticketId}/download?fileId=${VIDEO_IN_SUB_ID}`,
      { headers: { range: 'bytes=0-4' } },
    );
    expect(videoRes.status).toBe(206);
    expect(videoRes.headers.get('content-type')).toBe('application/octet-stream');
    expect(videoRes.headers.get('content-disposition')).toBe(
      `attachment; filename="download.mp4"; filename*=UTF-8''${encodeURIComponent('朝朝办公室无雾.mp4')}`,
    );
    expect(videoRes.headers.get('content-security-policy')).toContain('sandbox allow-downloads');
    expect(videoRes.headers.get('accept-ranges')).toBe('bytes');
    expect(await videoRes.text()).toBe('HELLO');

    // Explicit ?inline=1 on allowlisted video/mp4 streams inline with strict sandbox CSP + private cache
    // so HTML5 <video> players inside WeChat / iOS QQ WKWebView can Range-seek moov and play smoothly.
    const videoInlineRes = await client.fetch(
      `${ORIGIN}/api/gdrive/tickets/${folderSlip.ticketId}/download?fileId=${VIDEO_IN_SUB_ID}&inline=1`,
      { headers: { range: 'bytes=0-4' } },
    );
    expect(videoInlineRes.status).toBe(206);
    expect(videoInlineRes.headers.get('content-type')).toBe('video/mp4');
    expect(videoInlineRes.headers.get('content-disposition')).toBe(
      `inline; filename="download.mp4"; filename*=UTF-8''${encodeURIComponent('朝朝办公室无雾.mp4')}`,
    );
    expect(videoInlineRes.headers.get('content-security-policy')).toBe("sandbox; default-src 'none'");
    expect(videoInlineRes.headers.get('cache-control')).toBe('private, max-age=300');
    expect(videoInlineRes.headers.get('accept-ranges')).toBe('bytes');
    expect(await videoInlineRes.text()).toBe('HELLO');

    // ?inline=1 on non-media types (e.g. application/zip) MUST ignore inline and stay attachment + no-store.
    const zipInlineAttempt = await client.fetch(
      `${ORIGIN}/api/gdrive/tickets/${folderSlip.ticketId}/download?fileId=${FILE_IN_SUB_ID}&inline=1`,
    );
    expect(zipInlineAttempt.status).toBe(200);
    expect(zipInlineAttempt.headers.get('content-disposition')).toContain('attachment');
    expect(zipInlineAttempt.headers.get('cache-control')).toBe('private, no-store');

    // Escape attempt upward to ROOT_FOLDER_ID or DOC_IN_ROOT_ID (parent is root, not sub) -> 403!
    expect(
      (
        await client.fetch(
          `${ORIGIN}/api/gdrive/tickets/${folderSlip.ticketId}/list?folderId=${ROOT_FOLDER_ID}`,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await client.fetch(
          `${ORIGIN}/api/gdrive/tickets/${folderSlip.ticketId}/download?fileId=${DOC_IN_ROOT_ID}`,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await client.fetch(
          `${ORIGIN}/api/gdrive/tickets/${folderSlip.ticketId}/download?fileId=${SECRET_OUTSIDE_ID}`,
        )
      ).status,
    ).toBe(403);

    // Valid file download inside shared subfolder succeeds
    const subFileRes = await client.fetch(
      `${ORIGIN}/api/gdrive/tickets/${folderSlip.ticketId}/download?fileId=${FILE_IN_SUB_ID}`,
    );
    expect(subFileRes.status).toBe(200);
    expect(await subFileRes.text()).toBe('HELLO-GOOGLE-DRIVE-STREAM-0123456789');

    // 8. Instant revocation invalidates active ticket immediately
    const revokeRes = await client.fetch(
      `${ORIGIN}/api/gdrive/admin/shares/${createdFileShare.share.id}/revoke`,
      {
        method: 'POST',
        headers: {
          origin: ORIGIN,
          cookie: adminUnconf.cookies,
          'x-travel-csrf': adminUnconf.csrfToken,
        },
      },
    );
    expect(revokeRes.status).toBe(200);
    expect(
      (await client.fetch(`${ORIGIN}/api/gdrive/tickets/${slip1.ticketId}/download`)).status,
    ).toBe(404);

    // 9. Multi-file curated bundle share (selected items only, rejects unselected items with 403)
    const createBundleRes = await client.fetch(`${ORIGIN}/api/gdrive/admin/shares`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        cookie: adminUnconf.cookies,
        'x-travel-csrf': adminUnconf.csrfToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        driveFileIds: [FILE_IN_SUB_ID, DOC_IN_ROOT_ID],
        title: '精选两件套',
        passcode: 'BND789',
      }),
    });
    expect(createBundleRes.status).toBe(201);
    const createdBundle = (await createBundleRes.json()) as GDriveShareCreateResponse;
    expect(createdBundle.share.isBundle).toBe(true);
    expect(createdBundle.share.itemCount).toBe(2);
    expect(createdBundle.share.name).toBe('精选两件套');
    expect(createdBundle.share.driveFileId).toBe('bundle');

    const bundleRedeem = (await (
      await client.fetch(`${ORIGIN}/api/gdrive/redeem`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ code: 'BND789' }),
      })
    ).json()) as GDriveRedeemResult;
    expect(bundleRedeem.isBundle).toBe(true);
    expect(bundleRedeem.itemCount).toBe(2);
    expect(bundleRedeem.kind).toBe('folder');

    const bundleList = (await (
      await client.fetch(`${ORIGIN}/api/gdrive/tickets/${bundleRedeem.ticketId}/list`)
    ).json()) as GDriveBrowseResponse;
    expect(bundleList.folderId).toBe('bundle-root');
    expect(bundleList.items.map((i) => i.id)).toEqual([FILE_IN_SUB_ID, DOC_IN_ROOT_ID]);

    // Picked file inside bundle downloads 200
    const bundleFileRes = await client.fetch(
      `${ORIGIN}/api/gdrive/tickets/${bundleRedeem.ticketId}/download?fileId=${FILE_IN_SUB_ID}`,
    );
    expect(bundleFileRes.status).toBe(200);
    expect(await bundleFileRes.text()).toBe('HELLO-GOOGLE-DRIVE-STREAM-0123456789');

    // Unselected folder or outside file MUST be rejected 403
    expect(
      (
        await client.fetch(
          `${ORIGIN}/api/gdrive/tickets/${bundleRedeem.ticketId}/list?folderId=${SUB_FOLDER_ID}`,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await client.fetch(
          `${ORIGIN}/api/gdrive/tickets/${bundleRedeem.ticketId}/download?fileId=${SECRET_OUTSIDE_ID}`,
        )
      ).status,
    ).toBe(403);

    // 10. Upstream Google downloadQuotaExceeded maps cleanly to 429
    installMockGoogleDrive({ simulateQuotaExceeded: true });
    const quotaRes = await client.fetch(
      `${ORIGIN}/api/gdrive/tickets/${folderSlip.ticketId}/download?fileId=${FILE_IN_SUB_ID}`,
    );
    expect(quotaRes.status).toBe(429);
  });

  it('supports multiple Google Drive root folders across accounts, browsing each and creating cross-drive bundles', async () => {
    const { privateKeyPem } = await generateTestRsaKeyPair();
    const ROOT_TWO_ID = '1SecondDriveRootId_123456';
    const FILE_IN_ROOT_TWO_ID = '1FileInSecondDrive_123456';
    const OUTSIDE_BOTH_ID = '1OutsideBothDrives_123456';
    const SECOND_BYTES = new TextEncoder().encode('SECOND-DRIVE-CONTENT-OK');

    const filesMap: Record<
      string,
      { id: string; name: string; mimeType: string; size?: string; parents: string[]; trashed: boolean }
    > = {
      [ROOT_FOLDER_ID]: {
        id: ROOT_FOLDER_ID,
        name: 'fl',
        mimeType: GDRIVE_FOLDER_MIME,
        parents: [],
        trashed: false,
      },
      [FILE_IN_SUB_ID]: {
        id: FILE_IN_SUB_ID,
        name: 'from-drive-1.bin',
        mimeType: 'application/octet-stream',
        size: String(BINARY_CONTENT.byteLength),
        parents: [ROOT_FOLDER_ID],
        trashed: false,
      },
      [ROOT_TWO_ID]: {
        id: ROOT_TWO_ID,
        name: 'bbq-share',
        mimeType: GDRIVE_FOLDER_MIME,
        parents: [],
        trashed: false,
      },
      [FILE_IN_ROOT_TWO_ID]: {
        id: FILE_IN_ROOT_TWO_ID,
        name: 'from-drive-2.bin',
        mimeType: 'application/octet-stream',
        size: String(SECOND_BYTES.byteLength),
        parents: [ROOT_TWO_ID],
        trashed: false,
      },
      [OUTSIDE_BOTH_ID]: {
        id: OUTSIDE_BOTH_ID,
        name: 'unshared.bin',
        mimeType: 'application/octet-stream',
        size: '10',
        parents: [],
        trashed: false,
      },
    };

    setGDriveFetchForTests(async (input) => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      if (url.hostname === 'oauth2.googleapis.com') {
        return Response.json({ access_token: 'mock-multi-token', expires_in: 3600 });
      }
      if (url.pathname === '/drive/v3/files') {
        const q = url.searchParams.get('q') || '';
        const m = q.match(/'([^']+)' in parents/);
        const pid = m ? m[1] : '';
        return Response.json({
          files: Object.values(filesMap).filter((f) => f.parents.includes(pid!)),
        });
      }
      const idMatch = url.pathname.match(/^\/drive\/v3\/files\/([^/]+)$/);
      if (idMatch) {
        const f = filesMap[decodeURIComponent(idMatch[1]!)];
        if (!f) return new Response('Not Found', { status: 404 });
        if (url.searchParams.get('alt') === 'media') {
          const bytes = f.id === FILE_IN_ROOT_TWO_ID ? SECOND_BYTES : BINARY_CONTENT;
          return new Response(bytes, { status: 200 });
        }
        return Response.json(f);
      }
      return new Response('Not Found', { status: 404 });
    });

    const client = createTestApp({
      GDRIVE_SERVICE_ACCOUNT_JSON: JSON.stringify({
        client_email: SA_EMAIL,
        private_key: privateKeyPem,
      }),
      GDRIVE_ROOT_FOLDER_ID: `主盘:${ROOT_FOLDER_ID},bbq060919:${ROOT_TWO_ID}`,
    });
    const admin = await setupAdmin(client);

    const status = (await (
      await client.fetch(`${ORIGIN}/api/gdrive/admin/status`, {
        headers: { cookie: admin.cookies },
      })
    ).json()) as GDriveAdminStatus;
    expect(status.configured).toBe(true);
    expect(status.roots).toEqual([
      { id: ROOT_FOLDER_ID, label: '主盘' },
      { id: ROOT_TWO_ID, label: 'bbq060919' },
    ]);

    // Browse second drive root
    const browse2 = (await (
      await client.fetch(`${ORIGIN}/api/gdrive/admin/browse?folderId=${ROOT_TWO_ID}`, {
        headers: { cookie: admin.cookies },
      })
    ).json()) as GDriveBrowseResponse;
    expect(browse2.isRoot).toBe(true);
    expect(browse2.items.map((i) => i.id)).toEqual([FILE_IN_ROOT_TWO_ID]);

    // Cross-drive curated bundle combining file from Drive 1 + file from Drive 2
    const bundleRes = await client.fetch(`${ORIGIN}/api/gdrive/admin/shares`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        cookie: admin.cookies,
        'x-travel-csrf': admin.csrfToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        driveFileIds: [FILE_IN_SUB_ID, FILE_IN_ROOT_TWO_ID],
        title: '双盘合集',
        passcode: 'MLT123',
      }),
    });
    expect(bundleRes.status).toBe(201);

    const slip = (await (
      await client.fetch(`${ORIGIN}/api/gdrive/redeem`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ code: 'MLT123' }),
      })
    ).json()) as GDriveRedeemResult;

    const dl1 = await client.fetch(
      `${ORIGIN}/api/gdrive/tickets/${slip.ticketId}/download?fileId=${FILE_IN_SUB_ID}`,
    );
    expect(dl1.status).toBe(200);
    const dl2 = await client.fetch(
      `${ORIGIN}/api/gdrive/tickets/${slip.ticketId}/download?fileId=${FILE_IN_ROOT_TWO_ID}`,
    );
    expect(dl2.status).toBe(200);
    expect(await dl2.text()).toBe('SECOND-DRIVE-CONTENT-OK');

    // File outside both roots still blocked 403
    const outsideShare = await client.fetch(`${ORIGIN}/api/gdrive/admin/shares`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        cookie: admin.cookies,
        'x-travel-csrf': admin.csrfToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ driveFileId: OUTSIDE_BOTH_ID, passcode: 'BAD999' }),
    });
    expect(outsideShare.status).toBe(403);
  });

  it('caches bounded Range chunks in Cloudflare edge cache (0 upstream hits on repeat), respects instant revoke, and manages accel config + strict CORS', async () => {
    const { privateKeyPem } = await generateTestRsaKeyPair();
    let mediaUpstreamHits = 0;

    setGDriveFetchForTests(async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      if (url.hostname === 'oauth2.googleapis.com') {
        return Response.json({ access_token: 'mock-cache-token', expires_in: 3600 });
      }
      const idMatch = url.pathname.match(/^\/drive\/v3\/files\/([^/]+)$/);
      if (idMatch) {
        const id = decodeURIComponent(idMatch[1]!);
        if (id === ROOT_FOLDER_ID) {
          return Response.json({
            id: ROOT_FOLDER_ID,
            name: 'Root',
            mimeType: GDRIVE_FOLDER_MIME,
            parents: [],
            trashed: false,
          });
        }
        if (id === VIDEO_IN_SUB_ID) {
          if (url.searchParams.get('alt') === 'media') {
            mediaUpstreamHits += 1;
            const range = new Headers(init?.headers).get('range') || '';
            const m = /^bytes=(\d+)-(\d+)$/.exec(range);
            if (m) {
              const start = Number(m[1]);
              const end = Number(m[2]);
              const slice = BINARY_CONTENT.slice(start, end + 1);
              return new Response(slice, {
                status: 206,
                headers: {
                  'content-type': 'video/mp4',
                  'content-length': String(slice.byteLength),
                  'content-range': `bytes ${start}-${end}/${BINARY_CONTENT.byteLength}`,
                },
              });
            }
            return new Response(BINARY_CONTENT, { status: 200 });
          }
          return Response.json({
            id: VIDEO_IN_SUB_ID,
            name: '缓存测试视频.mp4',
            mimeType: 'video/mp4',
            size: String(BINARY_CONTENT.byteLength),
            modifiedTime: '2026-12-14T18:00:00.000Z',
            parents: [ROOT_FOLDER_ID],
            trashed: false,
          });
        }
      }
      return new Response('Not Found', { status: 404 });
    });

    const gdriveEnv = {
      GDRIVE_SERVICE_ACCOUNT_JSON: JSON.stringify({
        client_email: SA_EMAIL,
        private_key: privateKeyPem,
      }),
      GDRIVE_ROOT_FOLDER_ID: ROOT_FOLDER_ID,
    };
    const client = createTestApp(gdriveEnv);
    const admin = await setupAdmin(client);

    // 1. Validate origin sanitizer & strict CORS origin helper
    expect(normalizeAccelOrigin('dl.example.xyz')).toBe('https://dl.example.xyz');
    expect(normalizeAccelOrigin('https://DL.Example.XYZ/')).toBe('https://dl.example.xyz');
    expect(normalizeAccelOrigin('http://dl.example.xyz')).toBeNull();
    expect(normalizeAccelOrigin('https://1.2.3.4')).toBeNull();
    expect(normalizeAccelOrigin('https://dl.example.xyz/path')).toBeNull();

    expect(
      isTrustedDownloadCorsOrigin('https://lvtushouji.xyz', 'https://dl.other.xyz/api/gdrive/accel-ping', {
        CF_ZONE_NAME: 'lvtushouji.xyz',
      }),
    ).toBe('https://lvtushouji.xyz');
    expect(
      isTrustedDownloadCorsOrigin('https://cn.lvtushouji.dpdns.org', 'https://dl1.lvtushouji.dpdns.org/api/gdrive/accel-ping', {
        CF_ZONE_NAME: 'lvtushouji.xyz',
      }),
    ).toBe('https://cn.lvtushouji.dpdns.org');
    expect(
      isTrustedDownloadCorsOrigin('http://cn.lvtushouji.dpdns.org', 'https://dl1.lvtushouji.dpdns.org/api/gdrive/accel-ping', {
        CF_ZONE_NAME: 'lvtushouji.xyz',
      }),
    ).toBeNull();
    expect(
      isTrustedDownloadCorsOrigin('https://evil.example', 'https://dl.other.xyz/api/gdrive/accel-ping', {
        CF_ZONE_NAME: 'lvtushouji.xyz',
      }),
    ).toBeNull();

    // 2. Admin accel config CRUD + validation + public read
    const badSave = await client.fetch(`${ORIGIN}/api/gdrive/admin/accel`, {
      method: 'PUT',
      headers: {
        origin: ORIGIN,
        cookie: admin.cookies,
        'x-travel-csrf': admin.csrfToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ enabled: true, origins: ['http://192.168.1.1'] }),
    });
    expect(badSave.status).toBe(400);

    const goodSave = await client.fetch(`${ORIGIN}/api/gdrive/admin/accel`, {
      method: 'PUT',
      headers: {
        origin: ORIGIN,
        cookie: admin.cookies,
        'x-travel-csrf': admin.csrfToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        enabled: true,
        origins: ['https://dl1.fast-cf.xyz', 'dl2.fast-cf.xyz'],
        note: 'CF SaaS 三网优选',
        edgeChunkCacheEnabled: true,
      }),
    });
    expect(goodSave.status).toBe(200);
    const savedJson = (await goodSave.json()) as { config: DownloadAccelConfig };
    expect(savedJson.config.enabled).toBe(true);
    expect(savedJson.config.origins).toEqual(['https://dl1.fast-cf.xyz', 'https://dl2.fast-cf.xyz']);

    const pubCfg = (await (
      await client.fetch(`${ORIGIN}/api/gdrive/accel-config`)
    ).json()) as PublicDownloadAccelConfig;
    expect(pubCfg).toEqual({
      enabled: true,
      origins: ['https://dl1.fast-cf.xyz', 'https://dl2.fast-cf.xyz'],
      edgeChunkCacheEnabled: true,
    });

    // 3. Edge ping & CORS preflight on main Worker (SELF)
    const pingRes = await SELF.fetch(`${ORIGIN}/api/gdrive/accel-ping`, {
      headers: { origin: ORIGIN },
    });
    expect(pingRes.status).toBe(200);
    expect(pingRes.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    expect(((await pingRes.json()) as { ok: boolean }).ok).toBe(true);

    const evilPing = await SELF.fetch(`${ORIGIN}/api/gdrive/accel-ping`, {
      headers: { origin: 'https://evil.example' },
    });
    expect(evilPing.status).toBe(200);
    expect(evilPing.headers.get('access-control-allow-origin')).toBeNull();

    // Minimal-traffic speed probe clamps size to [64 KiB, 2 MiB], returns incompressible bytes + strict CORS
    const speedRes = await SELF.fetch(`${ORIGIN}/api/gdrive/accel-speed?bytes=65536`, {
      headers: { origin: ORIGIN },
    });
    expect(speedRes.status).toBe(200);
    expect(speedRes.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    expect(speedRes.headers.get('cache-control')).toContain('no-transform');
    expect((await speedRes.arrayBuffer()).byteLength).toBe(65_536);

    const clampedHead = await SELF.fetch(`${ORIGIN}/api/gdrive/accel-speed?bytes=999999999`, {
      method: 'HEAD',
      headers: { origin: ORIGIN },
    });
    expect(clampedHead.status).toBe(200);
    expect(clampedHead.headers.get('content-length')).toBe(String(8 * 1024 * 1024));

    // 4. Edge Range chunk cache: 1st request MISSes & populates cache; 2nd request HITs without upstream fetch!
    const shareRes = await client.fetch(`${ORIGIN}/api/gdrive/admin/shares`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        cookie: admin.cookies,
        'x-travel-csrf': admin.csrfToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ driveFileId: VIDEO_IN_SUB_ID, passcode: 'CCH123' }),
    });
    expect(shareRes.status).toBe(201);
    const createdShare = (await shareRes.json()) as GDriveShareCreateResponse;
    const slip = (await (
      await client.fetch(`${ORIGIN}/api/gdrive/redeem`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ code: 'CCH123' }),
      })
    ).json()) as GDriveRedeemResult;

    const firstChunk = await client.fetch(
      `${ORIGIN}/api/gdrive/tickets/${slip.ticketId}/download`,
      { headers: { range: 'bytes=0-9' } },
    );
    expect(firstChunk.status).toBe(206);
    expect(await firstChunk.text()).toBe('HELLO-GOOG');
    expect(firstChunk.headers.get('content-type')).toBe('application/octet-stream');
    expect(firstChunk.headers.get('x-edge-chunk-cache')).toBe('MISS');
    expect(mediaUpstreamHits).toBe(1);

    // Allow background cache.put to flush in test environment
    await new Promise((r) => setTimeout(r, 25));

    const secondChunk = await client.fetch(
      `${ORIGIN}/api/gdrive/tickets/${slip.ticketId}/download`,
      { headers: { range: 'bytes=0-9' } },
    );
    expect(secondChunk.status).toBe(206);
    expect(await secondChunk.text()).toBe('HELLO-GOOG');
    expect(secondChunk.headers.get('content-type')).toBe('application/octet-stream');
    expect(secondChunk.headers.get('content-range')).toBe(`bytes 0-9/${BINARY_CONTENT.byteLength}`);
    expect(secondChunk.headers.get('x-edge-chunk-cache')).toBe('HIT');
    expect(mediaUpstreamHits).toBe(1); // Zero second upstream fetch!

    // Subsequent chunk (`start > 0`) on warm ticket runs directly through zero-D1-blocking fast path
    const tailReq = new Request(
      `${ORIGIN}/api/gdrive/tickets/${slip.ticketId}/download`,
      { headers: { range: 'bytes=10-19' } },
    );
    expect(canUseHotGdriveRangeFastPath(tailReq, slip.ticketId)).toBe(true);
    const tailChunk = await handleHotGdriveRangeDownload(
      tailReq,
      { ...(env as unknown as AppBindings), ...gdriveEnv },
      slip.ticketId,
    );
    expect(tailChunk).not.toBeNull();
    expect(tailChunk!.status).toBe(206);
    expect(await tailChunk!.text()).toBe('LE-DRIVE-S');
    expect(tailChunk!.headers.get('content-range')).toBe(`bytes 10-19/${BINARY_CONTENT.byteLength}`);

    // Revoking the share MUST block both fast path and normal path immediately!
    const revokeRes = await client.fetch(
      `${ORIGIN}/api/gdrive/admin/shares/${createdShare.share.id}/revoke`,
      {
        method: 'POST',
        headers: {
          origin: ORIGIN,
          cookie: admin.cookies,
          'x-travel-csrf': admin.csrfToken,
        },
      },
    );
    expect(revokeRes.status).toBe(200);
    expect(canUseHotGdriveRangeFastPath(tailReq, slip.ticketId)).toBe(false);
    const afterRevoke = await client.fetch(
      `${ORIGIN}/api/gdrive/tickets/${slip.ticketId}/download`,
      { headers: { range: 'bytes=0-9' } },
    );
    expect(afterRevoke.status).toBe(404);

    // Real main Worker (SELF) error responses on download CORS paths must still carry CORS headers
    const corsErrRes = await SELF.fetch(
      `${ORIGIN}/api/gdrive/tickets/${slip.ticketId}/download`,
      { headers: { origin: ORIGIN, range: 'bytes=0-9' } },
    );
    expect([404, 503]).toContain(corsErrRes.status);
    expect(corsErrRes.headers.get('access-control-allow-origin')).toBe(ORIGIN);
  });
});
