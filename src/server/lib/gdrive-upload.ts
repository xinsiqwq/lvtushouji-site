import { ApiError } from '../../shared/errors';
import {
  DEFAULT_VAULT_STORAGE_CONFIG,
  type GDriveWriteAuthMode,
  type VaultGrantBackendPreference,
  type VaultStorageBackend,
  type VaultStorageCapability,
  type VaultStorageConfig,
  type VaultStorageConfigPatch,
  type VaultStorageTestResult,
} from '../../shared/vault-upload-types';
import type { AppBindings } from '../types';
import {
  assertValidDriveId,
  GDRIVE_FOLDER_MIME,
  GDRIVE_ID_RE,
  maskServiceAccountEmail,
  parseGDriveRootFolders,
} from './gdrive';
import {
  applyOnlineSecretsToEnv,
  clearVaultSecretsCacheForTests,
  readEncryptedVaultSecrets,
} from './vault-secrets';

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const DRIVE_WRITE_SCOPE = 'https://www.googleapis.com/auth/drive';
const DRIVE_READONLY_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
const SAFE_RANGE_RE = /^bytes=(\d+-\d*|\d*-\d+)$/;

export const VAULT_UPLOAD_CONFIG_KEY = 'vault_upload_config';
export const GDRIVE_RESUMABLE_CHUNK_GRANULARITY = 256 * 1024; // 256 KiB required by Google Drive Resumable Upload API

const TOKEN_TIMEOUT_MS = 12_000;
const META_TIMEOUT_MS = 15_000;
const CHUNK_TIMEOUT_MS = 30_000;
const STREAM_TTFB_TIMEOUT_MS = 20_000;
const SUBFOLDER_CACHE_TTL_MS = 5 * 60_000;

export type GDriveUploadEnv = Pick<
  AppBindings,
  | 'GDRIVE_SERVICE_ACCOUNT_JSON'
  | 'GDRIVE_SERVICE_ACCOUNT_EMAIL'
  | 'GDRIVE_PRIVATE_KEY'
  | 'GDRIVE_ROOT_FOLDER_ID'
  | 'GDRIVE_EXTRA_ROOTS'
  | 'GDRIVE_OAUTH_CLIENT_ID'
  | 'GDRIVE_OAUTH_CLIENT_SECRET'
  | 'GDRIVE_OAUTH_REFRESH_TOKEN'
  | 'GDRIVE_UPLOAD_FOLDER_ID'
  | 'GDRIVE_WRITE_MODE'
> & {
  MEDIA?: R2Bucket;
};

export type GDriveWriteCredentials =
  | {
      mode: 'oauth2';
      cacheKey: string;
      clientId: string;
      clientSecret: string;
      refreshToken: string;
      uploadFolderId: string;
      folderSource: 'config' | 'env_upload' | 'env_root';
      accountHint: string;
    }
  | {
      mode: 'service_account';
      cacheKey: string;
      clientEmail: string;
      privateKeyPem: string;
      uploadFolderId: string;
      folderSource: 'config' | 'env_upload' | 'env_root';
      accountHint: string;
    };

export type GDriveChunkUploadResult =
  | {
      completed: false;
      confirmedOffset: number;
    }
  | {
      completed: true;
      confirmedOffset: number;
      gdriveFileId: string;
      size: number;
      md5Checksum: string | null;
    };

export type GDriveUploadOffsetResult = GDriveChunkUploadResult;

export interface GDriveVaultDownloadStreamResult {
  status: number;
  body: ReadableStream<Uint8Array> | null;
  contentType: string;
  contentLength: string | null;
  contentRange: string | null;
  acceptRanges: boolean;
}

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

let customFetchForTests: FetchLike | null = null;
const tokenCache = new Map<string, { token: string; expiresAtMs: number }>();
const inFlightTokenPromises = new Map<string, Promise<string>>();
const subfolderCache = new Map<string, { folderId: string; expiresAtMs: number }>();
const inFlightSubfolderPromises = new Map<string, Promise<string>>();

export function setGDriveUploadFetchForTests(fn: FetchLike | null): void {
  customFetchForTests = fn;
  clearGDriveUploadCachesForTests();
}

export function clearGDriveUploadCachesForTests(): void {
  tokenCache.clear();
  inFlightTokenPromises.clear();
  subfolderCache.clear();
  inFlightSubfolderPromises.clear();
  clearVaultSecretsCacheForTests();
}

export async function resolveVaultGDriveEnv<T extends AppBindings>(env: T): Promise<T> {
  const online = await readEncryptedVaultSecrets(env);
  if (!online) return env;
  return applyOnlineSecretsToEnv(env, online);
}

function getFetch(): FetchLike {
  return customFetchForTests ?? ((input, init) => fetch(input, init));
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  clearAfterHeaders = false,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await getFetch()(url, { ...init, signal: controller.signal });
    if (clearAfterHeaders) {
      clearTimeout(timer);
    }
    return res;
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new ApiError('谷歌云盘写入上游请求超时，请稍后重试', 504);
    }
    throw err;
  } finally {
    if (!clearAfterHeaders) {
      clearTimeout(timer);
    }
  }
}

export function extractDriveFolderId(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const foldersMatch = trimmed.match(/\/folders\/([A-Za-z0-9_-]{8,128})/);
  if (foldersMatch?.[1]) return foldersMatch[1];
  const openIdMatch = trimmed.match(/[?&]id=([A-Za-z0-9_-]{8,128})/);
  if (openIdMatch?.[1]) return openIdMatch[1];
  return trimmed;
}

export function buildUserSubfolderName(username: string): string {
  const cleaned = username
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, '_')
    .replace(/\s+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  return `user_${cleaned || 'member'}`;
}

function sanitizeDriveEntryName(raw: string, fallback: string, maxLen = 180): string {
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f/\\]+/g, '_')
    .trim()
    .slice(0, maxLen);
  return cleaned || fallback;
}

function escapeDriveQueryLiteral(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function maskClientId(clientId: string): string {
  const trimmed = clientId.trim();
  if (trimmed.length <= 10) return 'oauth2:***';
  return `oauth2:${trimmed.slice(0, 6)}***${trimmed.slice(-4)}`;
}

function parseServiceAccountPair(
  env: Pick<
    AppBindings,
    'GDRIVE_SERVICE_ACCOUNT_JSON' | 'GDRIVE_SERVICE_ACCOUNT_EMAIL' | 'GDRIVE_PRIVATE_KEY'
  >,
): { clientEmail: string; privateKeyPem: string } | null {
  let clientEmail = (env.GDRIVE_SERVICE_ACCOUNT_EMAIL ?? '').trim();
  let privateKeyPem = (env.GDRIVE_PRIVATE_KEY ?? '').trim();
  const rawJson = (env.GDRIVE_SERVICE_ACCOUNT_JSON ?? '').trim();
  if (rawJson && (!clientEmail || !privateKeyPem)) {
    try {
      const parsed = JSON.parse(rawJson) as { client_email?: unknown; private_key?: unknown };
      if (!clientEmail && typeof parsed.client_email === 'string') {
        clientEmail = parsed.client_email.trim();
      }
      if (!privateKeyPem && typeof parsed.private_key === 'string') {
        privateKeyPem = parsed.private_key.trim();
      }
    } catch {
      return null;
    }
  }
  if (!clientEmail || !privateKeyPem) return null;
  return {
    clientEmail,
    privateKeyPem: privateKeyPem.replace(/\\n/g, '\n'),
  };
}

function resolveTargetUploadFolder(
  env: GDriveUploadEnv,
  config?: VaultStorageConfig | null,
): { folderId: string | null; source: 'config' | 'env_upload' | 'env_root' | 'none' } {
  const configId = extractDriveFolderId(config?.gdriveUploadFolderId ?? '');
  if (configId && GDRIVE_ID_RE.test(configId)) {
    return { folderId: configId, source: 'config' };
  }
  const envUploadId = extractDriveFolderId(env.GDRIVE_UPLOAD_FOLDER_ID ?? '');
  if (envUploadId && GDRIVE_ID_RE.test(envUploadId)) {
    return { folderId: envUploadId, source: 'env_upload' };
  }
  const roots = parseGDriveRootFolders(env.GDRIVE_ROOT_FOLDER_ID, env.GDRIVE_EXTRA_ROOTS);
  if (roots.length > 0 && GDRIVE_ID_RE.test(roots[0]!.id)) {
    return { folderId: roots[0]!.id, source: 'env_root' };
  }
  return { folderId: null, source: 'none' };
}

function isValidBackendPreference(value: unknown): value is VaultGrantBackendPreference {
  return value === 'auto' || value === 'gdrive' || value === 'r2';
}

export async function readVaultStorageConfig(db: D1Database): Promise<VaultStorageConfig> {
  const row = await db
    .prepare('SELECT data FROM admin_settings WHERE key = ?')
    .bind(VAULT_UPLOAD_CONFIG_KEY)
    .first<{ data: string }>();
  if (!row?.data) {
    return { ...DEFAULT_VAULT_STORAGE_CONFIG };
  }
  try {
    const parsed = JSON.parse(row.data) as Partial<VaultStorageConfig>;
    return {
      defaultBackend: isValidBackendPreference(parsed.defaultBackend)
        ? parsed.defaultBackend
        : DEFAULT_VAULT_STORAGE_CONFIG.defaultBackend,
      gdriveUploadFolderId:
        typeof parsed.gdriveUploadFolderId === 'string'
          ? extractDriveFolderId(parsed.gdriveUploadFolderId)
          : DEFAULT_VAULT_STORAGE_CONFIG.gdriveUploadFolderId,
      perUserSubfolder:
        typeof parsed.perUserSubfolder === 'boolean'
          ? parsed.perUserSubfolder
          : DEFAULT_VAULT_STORAGE_CONFIG.perUserSubfolder,
      allowUserRequests:
        typeof parsed.allowUserRequests === 'boolean'
          ? parsed.allowUserRequests
          : DEFAULT_VAULT_STORAGE_CONFIG.allowUserRequests,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
    };
  } catch {
    return { ...DEFAULT_VAULT_STORAGE_CONFIG };
  }
}

export async function saveVaultStorageConfig(
  db: D1Database,
  patch: VaultStorageConfigPatch,
): Promise<VaultStorageConfig> {
  const current = await readVaultStorageConfig(db);
  const next: VaultStorageConfig = { ...current };

  if (patch.defaultBackend !== undefined) {
    if (!isValidBackendPreference(patch.defaultBackend)) {
      throw new ApiError('无效的默认存储后端策略，仅支持 auto、gdrive 或 r2', 400);
    }
    next.defaultBackend = patch.defaultBackend;
  }

  if (patch.gdriveUploadFolderId !== undefined) {
    if (typeof patch.gdriveUploadFolderId !== 'string') {
      throw new ApiError('谷歌云盘上传目录标识格式无效', 400);
    }
    const extracted = extractDriveFolderId(patch.gdriveUploadFolderId);
    if (extracted && !GDRIVE_ID_RE.test(extracted)) {
      throw new ApiError('谷歌云盘上传目录 ID 或链接格式无效', 400);
    }
    if (extracted !== current.gdriveUploadFolderId) {
      subfolderCache.clear();
    }
    next.gdriveUploadFolderId = extracted;
  }

  if (patch.perUserSubfolder !== undefined) {
    if (typeof patch.perUserSubfolder !== 'boolean') {
      throw new ApiError('perUserSubfolder 必须为布尔值', 400);
    }
    next.perUserSubfolder = patch.perUserSubfolder;
  }

  if (patch.allowUserRequests !== undefined) {
    if (typeof patch.allowUserRequests !== 'boolean') {
      throw new ApiError('allowUserRequests 必须为布尔值', 400);
    }
    next.allowUserRequests = patch.allowUserRequests;
  }

  next.updatedAt = new Date().toISOString();

  await db
    .prepare(
      'INSERT INTO admin_settings (key, data) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET data = excluded.data',
    )
    .bind(VAULT_UPLOAD_CONFIG_KEY, JSON.stringify(next))
    .run();

  return next;
}

export function resolveGDriveWriteCredentials(
  env: GDriveUploadEnv,
  config?: VaultStorageConfig | null,
): GDriveWriteCredentials | null {
  const writeModePref = (env.GDRIVE_WRITE_MODE ?? 'auto').trim().toLowerCase();
  const folder = resolveTargetUploadFolder(env, config);
  if (!folder.folderId || folder.source === 'none') {
    return null;
  }

  const oauthClientId = (env.GDRIVE_OAUTH_CLIENT_ID ?? '').trim();
  const oauthClientSecret = (env.GDRIVE_OAUTH_CLIENT_SECRET ?? '').trim();
  const oauthRefreshToken = (env.GDRIVE_OAUTH_REFRESH_TOKEN ?? '').trim();
  const hasOAuth = Boolean(oauthClientId && oauthClientSecret && oauthRefreshToken);
  const serviceAccount = parseServiceAccountPair(env);

  if (writeModePref === 'service_account') {
    if (!serviceAccount) return null;
    return {
      mode: 'service_account',
      cacheKey: `sa-write:${serviceAccount.clientEmail}`,
      clientEmail: serviceAccount.clientEmail,
      privateKeyPem: serviceAccount.privateKeyPem,
      uploadFolderId: folder.folderId,
      folderSource: folder.source,
      accountHint: maskServiceAccountEmail(serviceAccount.clientEmail),
    };
  }

  if (hasOAuth) {
    return {
      mode: 'oauth2',
      cacheKey: `oauth2:${oauthClientId}:${oauthRefreshToken.slice(0, 12)}`,
      clientId: oauthClientId,
      clientSecret: oauthClientSecret,
      refreshToken: oauthRefreshToken,
      uploadFolderId: folder.folderId,
      folderSource: folder.source,
      accountHint: maskClientId(oauthClientId),
    };
  }

  return null;
}

export function resolveGDriveWriteCapability(
  env: GDriveUploadEnv,
  config?: VaultStorageConfig | null,
): VaultStorageCapability {
  const writeModePref = (env.GDRIVE_WRITE_MODE ?? 'auto').trim().toLowerCase();
  const folder = resolveTargetUploadFolder(env, config);
  const oauthClientId = (env.GDRIVE_OAUTH_CLIENT_ID ?? '').trim();
  const oauthClientSecret = (env.GDRIVE_OAUTH_CLIENT_SECRET ?? '').trim();
  const oauthRefreshToken = (env.GDRIVE_OAUTH_REFRESH_TOKEN ?? '').trim();
  const oauthFilledCount = [oauthClientId, oauthClientSecret, oauthRefreshToken].filter(Boolean).length;
  const hasOAuth = oauthFilledCount === 3;
  const serviceAccount = parseServiceAccountPair(env);

  const warnings: string[] = [];
  let authMode: GDriveWriteAuthMode = 'none';
  let accountHint: string | null = null;

  if (writeModePref === 'service_account') {
    if (serviceAccount) {
      authMode = 'service_account';
      accountHint = maskServiceAccountEmail(serviceAccount.clientEmail);
    } else {
      warnings.push('GDRIVE_WRITE_MODE=service_account 已启用，但缺少有效的服务账号邮箱或私钥。');
    }
  } else if (hasOAuth) {
    authMode = 'oauth2';
    accountHint = maskClientId(oauthClientId);
  } else {
    if (oauthFilledCount > 0 && oauthFilledCount < 3) {
      warnings.push(
        '检测到不完整的谷歌云盘 OAuth2 写入配置，请同时补全 GDRIVE_OAUTH_CLIENT_ID、GDRIVE_OAUTH_CLIENT_SECRET 与 GDRIVE_OAUTH_REFRESH_TOKEN。',
      );
    } else if (serviceAccount) {
      warnings.push(
        '当前仅检测到只读服务账号凭证。个人谷歌云盘需配置 OAuth2 Refresh Token（GDRIVE_OAUTH_*）才可写入；若使用 Workspace 共享云端硬盘，请设置 GDRIVE_WRITE_MODE=service_account。',
      );
    }
  }

  if (authMode !== 'none' && !folder.folderId) {
    warnings.push(
      '谷歌云盘写入凭证已配置，但未设置目标上传目录（请填写整理台上传目录 ID，或配置 GDRIVE_UPLOAD_FOLDER_ID / GDRIVE_ROOT_FOLDER_ID）。',
    );
  }

  const gdriveReady = authMode !== 'none' && folder.folderId !== null;
  const defaultPref = config?.defaultBackend ?? DEFAULT_VAULT_STORAGE_CONFIG.defaultBackend;
  const effectiveDefaultBackend: VaultStorageBackend =
    defaultPref === 'r2' ? 'r2' : gdriveReady ? 'gdrive' : 'r2';

  return {
    gdriveAuthMode: authMode,
    gdriveReady,
    gdriveFolderConfigured: folder.folderId !== null,
    gdriveFolderId: folder.folderId,
    gdriveFolderSource: folder.source,
    gdriveAccountHint: accountHint,
    effectiveDefaultBackend,
    r2Ready: env.MEDIA !== undefined ? Boolean(env.MEDIA) : true,
    warnings,
  };
}

export function resolveEffectiveUploadBackend(
  preferred: VaultGrantBackendPreference | null | undefined,
  config: VaultStorageConfig,
  env: GDriveUploadEnv,
): VaultStorageBackend {
  const effectivePref: VaultGrantBackendPreference =
    preferred && preferred !== 'auto' ? preferred : config.defaultBackend;

  if (effectivePref === 'r2') {
    return 'r2';
  }

  const capability = resolveGDriveWriteCapability(env, config);
  if (effectivePref === 'gdrive') {
    if (!capability.gdriveReady) {
      const detail =
        capability.warnings[0] ??
        '谷歌云盘写入凭证或目标上传目录尚未就绪，请在整理台完成配置或切换为 R2 存储。';
      throw new ApiError(`谷歌云盘写入后端不可用：${detail}`, 503);
    }
    return 'gdrive';
  }

  return capability.gdriveReady ? 'gdrive' : 'r2';
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlEncodeJson(obj: Record<string, unknown>): string {
  return base64UrlEncode(new TextEncoder().encode(JSON.stringify(obj)));
}

function pemToDerBytes(pem: string): Uint8Array<ArrayBuffer> {
  const cleaned = pem
    .replace(/-----BEGIN [A-Z0-9 ]+-----/g, '')
    .replace(/-----END [A-Z0-9 ]+-----/g, '')
    .replace(/\s+/g, '');
  if (!cleaned) {
    throw new ApiError('谷歌云盘服务账号私钥格式无效', 503);
  }
  let binary: string;
  try {
    binary = atob(cleaned);
  } catch {
    throw new ApiError('谷歌云盘服务账号私钥无法解码', 503);
  }
  const out = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

async function mintScopedServiceAccountJwt(
  clientEmail: string,
  privateKeyPem: string,
  scope: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<string> {
  const headerB64 = base64UrlEncodeJson({ alg: 'RS256', typ: 'JWT' });
  const claimB64 = base64UrlEncodeJson({
    iss: clientEmail,
    scope,
    aud: GOOGLE_TOKEN_URL,
    iat: nowSec,
    exp: nowSec + 3600,
  });
  const signingInput = `${headerB64}.${claimB64}`;

  let key: CryptoKey;
  try {
    key = await crypto.subtle.importKey(
      'pkcs8',
      pemToDerBytes(privateKeyPem),
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['sign'],
    );
  } catch {
    throw new ApiError('谷歌云盘服务账号私钥加载失败，请确认使用 PKCS#8 PEM 私钥', 503);
  }

  const sigBuf = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    new TextEncoder().encode(signingInput),
  );
  return `${signingInput}.${base64UrlEncode(new Uint8Array(sigBuf))}`;
}

export function invalidateGDriveWriteAccessToken(cacheKey: string): void {
  tokenCache.delete(cacheKey);
}

async function getCachedToken(
  cacheKey: string,
  forceRefresh: boolean,
  mintFn: () => Promise<{ token: string; expiresInSec: number }>,
): Promise<string> {
  const nowMs = Date.now();
  if (!forceRefresh) {
    const cached = tokenCache.get(cacheKey);
    if (cached && cached.expiresAtMs > nowMs + 60_000) {
      return cached.token;
    }
    const existing = inFlightTokenPromises.get(cacheKey);
    if (existing) {
      return existing;
    }
  } else {
    tokenCache.delete(cacheKey);
  }

  const mintPromise = (async () => {
    const { token, expiresInSec } = await mintFn();
    const safeTtl =
      Number.isFinite(expiresInSec) && expiresInSec > 60 ? expiresInSec : 3500;
    tokenCache.set(cacheKey, {
      token,
      expiresAtMs: Date.now() + safeTtl * 1000,
    });
    return token;
  })();

  if (!forceRefresh) {
    inFlightTokenPromises.set(cacheKey, mintPromise);
  }
  try {
    return await mintPromise;
  } finally {
    if (inFlightTokenPromises.get(cacheKey) === mintPromise) {
      inFlightTokenPromises.delete(cacheKey);
    }
  }
}

async function exchangeOAuthRefreshToken(
  clientId: string,
  clientSecret: string,
  refreshToken: string,
): Promise<{ token: string; expiresInSec: number }> {
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
  });

  const res = await fetchWithTimeout(
    GOOGLE_TOKEN_URL,
    {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    },
    TOKEN_TIMEOUT_MS,
  );

  if (!res.ok) {
    const raw = await res.text().catch(() => '');
    const lower = raw.toLowerCase();
    if (lower.includes('invalid_grant')) {
      throw new ApiError(
        '谷歌云盘 OAuth2 Refresh Token 已失效或被撤销，请重新授权并更新 Secret',
        502,
      );
    }
    if (lower.includes('invalid_client')) {
      throw new ApiError('谷歌云盘 OAuth2 Client ID 或 Client Secret 无效，请核对配置', 502);
    }
    throw new ApiError('无法通过 OAuth2 刷新谷歌云盘访问令牌，请检查凭证配置', 502);
  }

  const json = (await res.json().catch(() => null)) as {
    access_token?: unknown;
    expires_in?: unknown;
  } | null;
  if (!json || typeof json.access_token !== 'string' || !json.access_token) {
    throw new ApiError('Google OAuth2 令牌响应格式异常', 502);
  }
  const expiresInSec = typeof json.expires_in === 'number' ? json.expires_in : 3500;
  return { token: json.access_token, expiresInSec };
}

async function exchangeServiceAccountToken(
  clientEmail: string,
  privateKeyPem: string,
  scope: string,
): Promise<{ token: string; expiresInSec: number }> {
  const assertion = await mintScopedServiceAccountJwt(clientEmail, privateKeyPem, scope);
  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion,
  });

  const res = await fetchWithTimeout(
    GOOGLE_TOKEN_URL,
    {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    },
    TOKEN_TIMEOUT_MS,
  );

  if (!res.ok) {
    throw new ApiError('无法向 Google 获取服务账号云盘访问令牌，请核对凭据', 502);
  }

  const json = (await res.json().catch(() => null)) as {
    access_token?: unknown;
    expires_in?: unknown;
  } | null;
  if (!json || typeof json.access_token !== 'string' || !json.access_token) {
    throw new ApiError('Google 服务账号令牌响应格式异常', 502);
  }
  const expiresInSec = typeof json.expires_in === 'number' ? json.expires_in : 3500;
  return { token: json.access_token, expiresInSec };
}

export async function getGDriveWriteAccessToken(
  creds: GDriveWriteCredentials,
  forceRefresh = false,
): Promise<string> {
  return getCachedToken(creds.cacheKey, forceRefresh, () => {
    if (creds.mode === 'oauth2') {
      return exchangeOAuthRefreshToken(creds.clientId, creds.clientSecret, creds.refreshToken);
    }
    return exchangeServiceAccountToken(creds.clientEmail, creds.privateKeyPem, DRIVE_WRITE_SCOPE);
  });
}

async function fetchDriveWithBearerRetry(
  getToken: (forceRefresh?: boolean) => Promise<string>,
  invalidateToken: () => void,
  url: string,
  init: Omit<RequestInit, 'headers'> & { headers?: Record<string, string> },
  timeoutMs: number,
  clearAfterHeaders = false,
): Promise<Response> {
  const token = await getToken(false);
  let res = await fetchWithTimeout(
    url,
    {
      ...init,
      headers: { ...(init.headers ?? {}), authorization: `Bearer ${token}` },
    },
    timeoutMs,
    clearAfterHeaders,
  );
  if (res.status === 401) {
    invalidateToken();
    await res.body?.cancel().catch(() => {});
    const freshToken = await getToken(true);
    res = await fetchWithTimeout(
      url,
      {
        ...init,
        headers: { ...(init.headers ?? {}), authorization: `Bearer ${freshToken}` },
      },
      timeoutMs,
      clearAfterHeaders,
    );
  }
  return res;
}

async function fetchDriveWriteWithRetry(
  creds: GDriveWriteCredentials,
  url: string,
  init: Omit<RequestInit, 'headers'> & { headers?: Record<string, string> },
  timeoutMs: number,
  clearAfterHeaders = false,
): Promise<Response> {
  return fetchDriveWithBearerRetry(
    (force) => getGDriveWriteAccessToken(creds, force),
    () => invalidateGDriveWriteAccessToken(creds.cacheKey),
    url,
    init,
    timeoutMs,
    clearAfterHeaders,
  );
}

async function parseUpstreamDriveWriteError(res: Response): Promise<ApiError> {
  const raw = await res.text().catch(() => '');
  const lower = raw.toLowerCase();
  if (lower.includes('storagequotaexceeded')) {
    return new ApiError(
      '谷歌云盘写入失败：存储配额不足（个人盘不支持服务账号写入，请改用 OAuth2 Refresh Token 或清理云盘空间）',
      503,
      'GDRIVE_STORAGE_QUOTA_EXCEEDED',
    );
  }
  if (
    res.status === 429 ||
    lower.includes('ratelimitexceeded') ||
    lower.includes('userratelimitexceeded') ||
    lower.includes('downloadquotaexceeded')
  ) {
    return new ApiError('谷歌云盘接口触发频率或配额限制，请稍后重试', 429);
  }
  if (res.status === 404) {
    return new ApiError('谷歌云盘中未找到目标文件或目录', 404);
  }
  if (res.status === 410) {
    return new ApiError('谷歌云盘上传会话已过期，请重新发起上传', 410);
  }
  if (res.status === 401 || res.status === 403) {
    return new ApiError('谷歌云盘写入凭证无权访问该目录或文件，请检查授权范围与目录权限', 403);
  }
  return new ApiError('谷歌云盘上游接口暂时不可用，请稍后重试', 502);
}

function assertSafeGoogleSessionUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new ApiError('谷歌云盘上传会话地址无效', 502);
  }
  const host = parsed.hostname.toLowerCase();
  if (
    parsed.protocol !== 'https:' ||
    (host !== 'www.googleapis.com' && host !== 'upload.googleapis.com' && !host.endsWith('.googleapis.com'))
  ) {
    throw new ApiError('谷歌云盘上传会话地址域名不受信任', 502);
  }
  return parsed.toString();
}

function parseGoogleRangeConfirmedOffset(rangeHeader: string | null): number {
  if (!rangeHeader) return 0;
  const match = /^bytes=0-(\d+)$/i.exec(rangeHeader.trim());
  if (!match?.[1]) return 0;
  const lastByte = Number(match[1]);
  if (!Number.isSafeInteger(lastByte) || lastByte < 0) return 0;
  return lastByte + 1;
}

export async function ensureUserUploadSubfolder(
  creds: GDriveWriteCredentials,
  folderName: string,
  parentFolderId?: string,
): Promise<string> {
  const parent = parentFolderId
    ? assertValidDriveId(parentFolderId, '上传父目录标识')
    : creds.uploadFolderId;
  const safeName = sanitizeDriveEntryName(folderName, 'user_uploads', 64);
  const cacheKey = `${creds.cacheKey}|${parent}|${safeName}`;

  const nowMs = Date.now();
  const cached = subfolderCache.get(cacheKey);
  if (cached && cached.expiresAtMs > nowMs) {
    return cached.folderId;
  }
  const inFlight = inFlightSubfolderPromises.get(cacheKey);
  if (inFlight) {
    return inFlight;
  }

  const task = (async () => {
    const query = `'${parent}' in parents and mimeType = '${GDRIVE_FOLDER_MIME}' and name = '${escapeDriveQueryLiteral(safeName)}' and trashed = false`;
    const listParams = new URLSearchParams({
      q: query,
      fields: 'files(id,name)',
      pageSize: '1',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
    });

    const listRes = await fetchDriveWriteWithRetry(
      creds,
      `${DRIVE_API_BASE}/files?${listParams.toString()}`,
      { method: 'GET' },
      META_TIMEOUT_MS,
    );
    if (!listRes.ok) {
      throw await parseUpstreamDriveWriteError(listRes);
    }

    const listJson = (await listRes.json().catch(() => null)) as {
      files?: Array<{ id?: unknown; name?: unknown }>;
    } | null;
    const existingId = listJson?.files?.[0]?.id;
    if (typeof existingId === 'string' && GDRIVE_ID_RE.test(existingId)) {
      if (subfolderCache.size > 500) subfolderCache.clear();
      subfolderCache.set(cacheKey, {
        folderId: existingId,
        expiresAtMs: Date.now() + SUBFOLDER_CACHE_TTL_MS,
      });
      return existingId;
    }

    const createRes = await fetchDriveWriteWithRetry(
      creds,
      `${DRIVE_API_BASE}/files?fields=id,name&supportsAllDrives=true`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json; charset=UTF-8' },
        body: JSON.stringify({
          name: safeName,
          mimeType: GDRIVE_FOLDER_MIME,
          parents: [parent],
        }),
      },
      META_TIMEOUT_MS,
    );
    if (!createRes.ok) {
      throw await parseUpstreamDriveWriteError(createRes);
    }

    const created = (await createRes.json().catch(() => null)) as { id?: unknown } | null;
    if (!created || typeof created.id !== 'string' || !GDRIVE_ID_RE.test(created.id)) {
      throw new ApiError('谷歌云盘子目录创建响应格式异常', 502);
    }

    if (subfolderCache.size > 500) subfolderCache.clear();
    subfolderCache.set(cacheKey, {
      folderId: created.id,
      expiresAtMs: Date.now() + SUBFOLDER_CACHE_TTL_MS,
    });
    return created.id;
  })();

  inFlightSubfolderPromises.set(cacheKey, task);
  try {
    return await task;
  } finally {
    if (inFlightSubfolderPromises.get(cacheKey) === task) {
      inFlightSubfolderPromises.delete(cacheKey);
    }
  }
}

export async function initiateGDriveResumableUpload(
  creds: GDriveWriteCredentials,
  params: {
    name: string;
    mime: string;
    size: number;
    parentFolderId?: string;
  },
): Promise<{ sessionUrl: string; parentFolderId: string }> {
  const parent = params.parentFolderId
    ? assertValidDriveId(params.parentFolderId, '上传目标目录标识')
    : creds.uploadFolderId;
  const cleanName = sanitizeDriveEntryName(params.name, 'upload.bin', 180);
  const mime = (params.mime || 'application/octet-stream').trim() || 'application/octet-stream';
  const size = Math.floor(Number(params.size));
  if (!Number.isSafeInteger(size) || size < 0) {
    throw new ApiError('上传文件大小无效', 400);
  }

  const url = `${DRIVE_UPLOAD_BASE}/files?uploadType=resumable&supportsAllDrives=true&fields=id,name,size,mimeType,md5Checksum`;
  const res = await fetchDriveWriteWithRetry(
    creds,
    url,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json; charset=UTF-8',
        'x-upload-content-type': mime,
        'x-upload-content-length': String(size),
      },
      body: JSON.stringify({
        name: cleanName,
        parents: [parent],
      }),
    },
    META_TIMEOUT_MS,
  );

  if (!res.ok) {
    throw await parseUpstreamDriveWriteError(res);
  }
  await res.body?.cancel().catch(() => {});

  const location = res.headers.get('location');
  if (!location) {
    throw new ApiError('谷歌云盘未返回分片上传会话地址', 502);
  }

  return {
    sessionUrl: assertSafeGoogleSessionUrl(location),
    parentFolderId: parent,
  };
}

export async function uploadGDriveResumableChunk(
  creds: GDriveWriteCredentials,
  params: {
    sessionUrl: string;
    bytes: Uint8Array;
    offset: number;
    totalSize: number;
  },
): Promise<GDriveChunkUploadResult> {
  const sessionUrl = assertSafeGoogleSessionUrl(params.sessionUrl);
  const offset = Math.floor(Number(params.offset));
  const totalSize = Math.floor(Number(params.totalSize));
  const chunkLen = params.bytes.byteLength;

  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new ApiError('上传分片偏移量无效', 400);
  }
  if (!Number.isSafeInteger(totalSize) || totalSize < 0) {
    throw new ApiError('上传总大小无效', 400);
  }
  if (offset + chunkLen > totalSize) {
    throw new ApiError('上传分片超出声明的文件总大小', 400);
  }

  const isEmptyFileFinal = totalSize === 0 && offset === 0 && chunkLen === 0;
  if (!isEmptyFileFinal && chunkLen === 0) {
    throw new ApiError('上传分片内容不能为空', 400);
  }

  const isFinal = offset + chunkLen === totalSize;
  if (!isFinal && chunkLen % GDRIVE_RESUMABLE_CHUNK_GRANULARITY !== 0) {
    throw new ApiError('谷歌云盘非末片分片大小必须为 256 KiB 的整数倍', 400);
  }

  const headers: Record<string, string> = {
    'content-length': String(chunkLen),
  };
  if (!isEmptyFileFinal) {
    const endByte = offset + chunkLen - 1;
    headers['content-range'] = `bytes ${offset}-${endByte}/${totalSize}`;
  }

  const res = await fetchDriveWriteWithRetry(
    creds,
    sessionUrl,
    {
      method: 'PUT',
      headers,
      body: chunkLen > 0 ? new Uint8Array(params.bytes) : undefined,
    },
    CHUNK_TIMEOUT_MS,
  );

  if (res.status === 308) {
    const rangeHeader = res.headers.get('range');
    await res.body?.cancel().catch(() => {});
    const confirmedOffset = rangeHeader
      ? parseGoogleRangeConfirmedOffset(rangeHeader)
      : offset + chunkLen;
    return {
      completed: false,
      confirmedOffset,
    };
  }

  if (res.status === 200 || res.status === 201) {
    const json = (await res.json().catch(() => null)) as {
      id?: unknown;
      size?: unknown;
      md5Checksum?: unknown;
    } | null;
    if (!json || typeof json.id !== 'string' || !GDRIVE_ID_RE.test(json.id)) {
      throw new ApiError('谷歌云盘上传完成响应缺少有效文件标识', 502);
    }
    const reportedSize = Number(json.size ?? totalSize);
    return {
      completed: true,
      confirmedOffset: totalSize,
      gdriveFileId: json.id,
      size: Number.isFinite(reportedSize) && reportedSize >= 0 ? Math.floor(reportedSize) : totalSize,
      md5Checksum: typeof json.md5Checksum === 'string' ? json.md5Checksum : null,
    };
  }

  throw await parseUpstreamDriveWriteError(res);
}

export async function queryGDriveUploadOffset(
  creds: GDriveWriteCredentials,
  sessionUrl: string,
  totalSize: number,
): Promise<GDriveUploadOffsetResult> {
  const safeUrl = assertSafeGoogleSessionUrl(sessionUrl);
  const safeTotal = Math.floor(Number(totalSize));
  if (!Number.isSafeInteger(safeTotal) || safeTotal < 0) {
    throw new ApiError('上传总大小无效', 400);
  }

  const res = await fetchDriveWriteWithRetry(
    creds,
    safeUrl,
    {
      method: 'PUT',
      headers: {
        'content-length': '0',
        'content-range': `bytes */${safeTotal}`,
      },
    },
    META_TIMEOUT_MS,
  );

  if (res.status === 308) {
    const rangeHeader = res.headers.get('range');
    await res.body?.cancel().catch(() => {});
    return {
      completed: false,
      confirmedOffset: parseGoogleRangeConfirmedOffset(rangeHeader),
    };
  }

  if (res.status === 200 || res.status === 201) {
    const json = (await res.json().catch(() => null)) as {
      id?: unknown;
      size?: unknown;
      md5Checksum?: unknown;
    } | null;
    if (!json || typeof json.id !== 'string' || !GDRIVE_ID_RE.test(json.id)) {
      throw new ApiError('谷歌云盘上传状态响应缺少有效文件标识', 502);
    }
    const reportedSize = Number(json.size ?? safeTotal);
    return {
      completed: true,
      confirmedOffset: safeTotal,
      gdriveFileId: json.id,
      size: Number.isFinite(reportedSize) && reportedSize >= 0 ? Math.floor(reportedSize) : safeTotal,
      md5Checksum: typeof json.md5Checksum === 'string' ? json.md5Checksum : null,
    };
  }

  throw await parseUpstreamDriveWriteError(res);
}

export async function abortGDriveResumableUpload(
  creds: GDriveWriteCredentials,
  sessionUrl: string,
): Promise<boolean> {
  if (!sessionUrl || !sessionUrl.trim()) return false;
  let safeUrl: string;
  try {
    safeUrl = assertSafeGoogleSessionUrl(sessionUrl);
  } catch {
    return false;
  }

  try {
    const res = await fetchDriveWriteWithRetry(
      creds,
      safeUrl,
      { method: 'DELETE' },
      META_TIMEOUT_MS,
    );
    await res.body?.cancel().catch(() => {});
    return (
      res.ok ||
      res.status === 499 ||
      res.status === 404 ||
      res.status === 410
    );
  } catch {
    return false;
  }
}

function resolveDownloadTokenAccessor(
  env: GDriveUploadEnv,
  config?: VaultStorageConfig | null,
): {
  getToken: (forceRefresh?: boolean) => Promise<string>;
  invalidate: () => void;
} {
  const writeCreds = resolveGDriveWriteCredentials(env, config);
  if (writeCreds) {
    return {
      getToken: (force) => getGDriveWriteAccessToken(writeCreds, force),
      invalidate: () => invalidateGDriveWriteAccessToken(writeCreds.cacheKey),
    };
  }

  const readonlySa = parseServiceAccountPair(env);
  if (readonlySa) {
    const cacheKey = `sa-ro:${readonlySa.clientEmail}`;
    return {
      getToken: (force) =>
        getCachedToken(cacheKey, Boolean(force), () =>
          exchangeServiceAccountToken(
            readonlySa.clientEmail,
            readonlySa.privateKeyPem,
            DRIVE_READONLY_SCOPE,
          ),
        ),
      invalidate: () => invalidateGDriveWriteAccessToken(cacheKey),
    };
  }

  throw new ApiError('谷歌云盘凭证未配置，无法读取云盘密匣文件', 503);
}

export async function openGDriveVaultDownloadStream(
  env: GDriveUploadEnv,
  config: VaultStorageConfig | null | undefined,
  fileId: string,
  rangeHeader?: string | null,
  options?: {
    method?: 'GET' | 'HEAD';
    fallbackMime?: string;
    fallbackSize?: number;
  },
): Promise<GDriveVaultDownloadStreamResult> {
  const safeId = assertValidDriveId(fileId, '谷歌云盘文件标识');
  const accessor = resolveDownloadTokenAccessor(env, config);

  const rawRange = (rangeHeader ?? '').trim();
  if (rawRange && !SAFE_RANGE_RE.test(rawRange)) {
    throw new ApiError('Range 请求头格式无效', 416);
  }

  if (options?.method === 'HEAD') {
    const metaUrl = `${DRIVE_API_BASE}/files/${encodeURIComponent(safeId)}?fields=id,mimeType,size,trashed&supportsAllDrives=true`;
    const metaRes = await fetchDriveWithBearerRetry(
      accessor.getToken,
      accessor.invalidate,
      metaUrl,
      { method: 'GET' },
      META_TIMEOUT_MS,
    );
    if (!metaRes.ok) {
      throw await parseUpstreamDriveWriteError(metaRes);
    }
    const meta = (await metaRes.json().catch(() => null)) as {
      mimeType?: unknown;
      size?: unknown;
      trashed?: unknown;
    } | null;
    if (!meta || meta.trashed === true) {
      throw new ApiError('谷歌云盘文件不存在或已移入回收站', 404);
    }
    const parsedSize = Number(meta.size ?? options.fallbackSize ?? NaN);
    const totalSize = Number.isFinite(parsedSize) && parsedSize >= 0 ? Math.floor(parsedSize) : null;
    const contentType =
      typeof meta.mimeType === 'string' && meta.mimeType.trim()
        ? meta.mimeType.trim()
        : options.fallbackMime || 'application/octet-stream';

    if (rawRange && totalSize !== null) {
      const rangeMatch = /^bytes=(\d*)-(\d*)$/i.exec(rawRange);
      if (!rangeMatch || totalSize <= 0) {
        throw new ApiError('请求的分片范围超出文件大小', 416);
      }
      const [, rawStart, rawEnd] = rangeMatch;
      let start: number;
      let end: number;
      if (!rawStart) {
        const suffix = Number(rawEnd);
        if (!Number.isSafeInteger(suffix) || suffix <= 0) {
          throw new ApiError('请求的分片范围超出文件大小', 416);
        }
        start = Math.max(0, totalSize - suffix);
        end = totalSize - 1;
      } else {
        start = Number(rawStart);
        end = rawEnd ? Number(rawEnd) : totalSize - 1;
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= totalSize) {
          throw new ApiError('请求的分片范围超出文件大小', 416);
        }
        end = Math.min(end, totalSize - 1);
      }
      return {
        status: 206,
        body: null,
        contentType,
        contentLength: String(end - start + 1),
        contentRange: `bytes ${start}-${end}/${totalSize}`,
        acceptRanges: true,
      };
    }

    return {
      status: 200,
      body: null,
      contentType,
      contentLength: totalSize !== null ? String(totalSize) : null,
      contentRange: null,
      acceptRanges: true,
    };
  }

  const upstreamHeaders: Record<string, string> = {};
  if (rawRange) {
    upstreamHeaders.range = rawRange;
  }

  const url = `${DRIVE_API_BASE}/files/${encodeURIComponent(safeId)}?alt=media&supportsAllDrives=true`;
  const upstreamRes = await fetchDriveWithBearerRetry(
    accessor.getToken,
    accessor.invalidate,
    url,
    {
      method: 'GET',
      headers: upstreamHeaders,
    },
    STREAM_TTFB_TIMEOUT_MS,
    true,
  );

  if (upstreamRes.status === 416) {
    throw new ApiError('请求的分片范围超出文件大小', 416);
  }
  if (!upstreamRes.ok && upstreamRes.status !== 206) {
    throw await parseUpstreamDriveWriteError(upstreamRes);
  }

  const contentType =
    upstreamRes.headers.get('content-type') ||
    options?.fallbackMime ||
    'application/octet-stream';
  const contentLength =
    upstreamRes.headers.get('content-length') ||
    (upstreamRes.status === 200 &&
    typeof options?.fallbackSize === 'number' &&
    options.fallbackSize >= 0
      ? String(options.fallbackSize)
      : null);

  return {
    status: upstreamRes.status === 206 ? 206 : 200,
    body: upstreamRes.body,
    contentType,
    contentLength,
    contentRange: upstreamRes.headers.get('content-range'),
    acceptRanges: true,
  };
}

function requireGDriveWriteCreds(
  env: GDriveUploadEnv,
  config?: VaultStorageConfig | null,
): GDriveWriteCredentials {
  const creds = resolveGDriveWriteCredentials(env, config);
  if (!creds) {
    throw new ApiError('谷歌云盘写入凭证或目标目录尚未配置', 503);
  }
  return creds;
}

export async function renameGDriveVaultFile(
  env: GDriveUploadEnv,
  config: VaultStorageConfig | null | undefined,
  fileId: string,
  newName: string,
): Promise<{ id: string; name: string }> {
  const safeId = assertValidDriveId(fileId, '谷歌云盘文件标识');
  const cleanName = sanitizeDriveEntryName(newName, '', 180);
  if (!cleanName) {
    throw new ApiError('新文件名不能为空', 400);
  }
  const creds = requireGDriveWriteCreds(env, config);

  const res = await fetchDriveWriteWithRetry(
    creds,
    `${DRIVE_API_BASE}/files/${encodeURIComponent(safeId)}?supportsAllDrives=true&fields=id,name`,
    {
      method: 'PATCH',
      headers: { 'content-type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({ name: cleanName }),
    },
    META_TIMEOUT_MS,
  );
  if (!res.ok) {
    throw await parseUpstreamDriveWriteError(res);
  }
  const json = (await res.json().catch(() => null)) as { id?: unknown; name?: unknown } | null;
  return {
    id: typeof json?.id === 'string' ? json.id : safeId,
    name: typeof json?.name === 'string' ? json.name : cleanName,
  };
}

export async function setGDriveVaultFileTrashed(
  env: GDriveUploadEnv,
  config: VaultStorageConfig | null | undefined,
  fileId: string,
  trashed: boolean,
): Promise<{ id: string; trashed: boolean }> {
  const safeId = assertValidDriveId(fileId, '谷歌云盘文件标识');
  const creds = requireGDriveWriteCreds(env, config);

  const res = await fetchDriveWriteWithRetry(
    creds,
    `${DRIVE_API_BASE}/files/${encodeURIComponent(safeId)}?supportsAllDrives=true&fields=id,trashed`,
    {
      method: 'PATCH',
      headers: { 'content-type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({ trashed: Boolean(trashed) }),
    },
    META_TIMEOUT_MS,
  );
  if (!res.ok) {
    throw await parseUpstreamDriveWriteError(res);
  }
  const json = (await res.json().catch(() => null)) as { id?: unknown; trashed?: unknown } | null;
  return {
    id: typeof json?.id === 'string' ? json.id : safeId,
    trashed: typeof json?.trashed === 'boolean' ? json.trashed : Boolean(trashed),
  };
}

export async function deleteGDriveVaultFilePermanently(
  env: GDriveUploadEnv,
  config: VaultStorageConfig | null | undefined,
  fileId: string,
): Promise<{ deleted: boolean; alreadyMissing: boolean }> {
  const safeId = assertValidDriveId(fileId, '谷歌云盘文件标识');
  const creds = requireGDriveWriteCreds(env, config);

  const res = await fetchDriveWriteWithRetry(
    creds,
    `${DRIVE_API_BASE}/files/${encodeURIComponent(safeId)}?supportsAllDrives=true`,
    { method: 'DELETE' },
    META_TIMEOUT_MS,
  );
  if (res.status === 404) {
    await res.body?.cancel().catch(() => {});
    return { deleted: true, alreadyMissing: true };
  }
  if (!res.ok) {
    throw await parseUpstreamDriveWriteError(res);
  }
  await res.body?.cancel().catch(() => {});
  return { deleted: true, alreadyMissing: false };
}

export async function testGDriveWriteCapability(
  env: GDriveUploadEnv,
  config: VaultStorageConfig | null | undefined,
  options?: { runWriteProbe?: boolean },
): Promise<VaultStorageTestResult> {
  const startedAt = Date.now();
  const checkedAt = new Date().toISOString();
  const capability = resolveGDriveWriteCapability(env, config);
  const warnings = [...capability.warnings];
  const runWriteProbe = Boolean(options?.runWriteProbe);

  const makeResult = (
    overrides: Partial<VaultStorageTestResult> & { ok: boolean; summary: string },
  ): VaultStorageTestResult => ({
    checkedAt,
    authMode: capability.gdriveAuthMode,
    tokenOk: false,
    folderOk: false,
    canAddChildren: false,
    writeProbeAttempted: false,
    writeProbeOk: null,
    folderId: capability.gdriveFolderId,
    folderName: null,
    driveKind: 'unknown',
    driveId: null,
    effectiveBackend: capability.effectiveDefaultBackend,
    warnings,
    error: null,
    latencyMs: Date.now() - startedAt,
    ...overrides,
  });

  const creds = resolveGDriveWriteCredentials(env, config);
  if (!creds) {
    const errorMsg =
      capability.gdriveAuthMode === 'none'
        ? '尚未配置谷歌云盘写入凭证（个人盘请配置 GDRIVE_OAUTH_CLIENT_ID / SECRET / REFRESH_TOKEN；Workspace 共享盘请设置 GDRIVE_WRITE_MODE=service_account）'
        : '尚未配置谷歌云盘上传目标目录 ID';
    return makeResult({
      ok: false,
      summary: '未就绪（当前自动回退至 R2 存储）',
      error: errorMsg,
    });
  }

  try {
    await getGDriveWriteAccessToken(creds, true);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '无法换取谷歌云盘访问令牌';
    return makeResult({
      ok: false,
      tokenOk: false,
      summary: '谷歌云盘令牌鉴权失败',
      error: msg,
    });
  }

  let folderName: string | null = null;
  let driveId: string | null = null;
  let driveKind: 'my_drive' | 'shared_drive' | 'unknown' = 'unknown';
  let canAddChildren = false;

  try {
    const metaUrl = `${DRIVE_API_BASE}/files/${encodeURIComponent(creds.uploadFolderId)}?fields=id,name,mimeType,trashed,driveId,capabilities(canAddChildren)&supportsAllDrives=true`;
    const metaRes = await fetchDriveWriteWithRetry(
      creds,
      metaUrl,
      { method: 'GET' },
      META_TIMEOUT_MS,
    );
    if (!metaRes.ok) {
      throw await parseUpstreamDriveWriteError(metaRes);
    }
    const meta = (await metaRes.json().catch(() => null)) as {
      id?: unknown;
      name?: unknown;
      mimeType?: unknown;
      trashed?: unknown;
      driveId?: unknown;
      capabilities?: { canAddChildren?: unknown };
    } | null;

    if (!meta || typeof meta.id !== 'string') {
      return makeResult({
        ok: false,
        tokenOk: true,
        summary: '目标目录元数据响应异常',
        error: '谷歌云盘返回的目录信息格式异常',
      });
    }
    if (meta.trashed === true) {
      return makeResult({
        ok: false,
        tokenOk: true,
        summary: '目标上传目录位于回收站中',
        error: '目标目录已被移入谷歌云盘回收站，请恢复或更换上传目录 ID',
      });
    }
    if (meta.mimeType !== GDRIVE_FOLDER_MIME) {
      return makeResult({
        ok: false,
        tokenOk: true,
        summary: '目标 ID 不是文件夹',
        error: '所填写的目标标识指向的是普通文件而非谷歌云盘文件夹',
      });
    }

    folderName = typeof meta.name === 'string' && meta.name.trim() ? meta.name.trim() : creds.uploadFolderId;
    driveId = typeof meta.driveId === 'string' && meta.driveId.trim() ? meta.driveId.trim() : null;
    driveKind = driveId ? 'shared_drive' : 'my_drive';
    canAddChildren = meta.capabilities?.canAddChildren === true;

    if (creds.mode === 'service_account' && driveKind === 'my_drive') {
      warnings.push(
        '检测到服务账号指向个人「我的云端硬盘」(My Drive)。Google 对个人盘服务账号存储配额为 0，真实上传可能返回 storageQuotaExceeded；建议改用 OAuth2 Refresh Token（GDRIVE_OAUTH_*）或迁移至 Workspace 共享云端硬盘 (Shared Drive)。',
      );
    }

    if (!canAddChildren) {
      return makeResult({
        ok: false,
        tokenOk: true,
        folderOk: true,
        canAddChildren: false,
        folderName,
        driveKind,
        driveId,
        summary: '目标目录缺少写入权限',
        error: '当前凭证对该目录没有添加子文件权限（capabilities.canAddChildren = false）',
      });
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : '读取目标上传目录失败';
    return makeResult({
      ok: false,
      tokenOk: true,
      folderOk: false,
      summary: '目标上传目录校验失败',
      error: msg,
    });
  }

  if (!runWriteProbe) {
    return makeResult({
      ok: true,
      tokenOk: true,
      folderOk: true,
      canAddChildren: true,
      folderName,
      driveKind,
      driveId,
      summary:
        creds.mode === 'oauth2'
          ? `谷歌云盘 OAuth2 写入连通正常（目标目录：${folderName}）`
          : `谷歌云盘服务账号目录校验通过（目标目录：${folderName}）`,
    });
  }

  let probeFileId: string | null = null;
  try {
    const probeBytes = new TextEncoder().encode('secret-probe-ok\n');
    const session = await initiateGDriveResumableUpload(creds, {
      name: `.secret-vault-probe-${Date.now()}.txt`,
      mime: 'text/plain',
      size: probeBytes.byteLength,
      parentFolderId: creds.uploadFolderId,
    });
    const uploaded = await uploadGDriveResumableChunk(creds, {
      sessionUrl: session.sessionUrl,
      bytes: probeBytes,
      offset: 0,
      totalSize: probeBytes.byteLength,
    });
    if (!uploaded.completed) {
      await abortGDriveResumableUpload(creds, session.sessionUrl);
      return makeResult({
        ok: false,
        tokenOk: true,
        folderOk: true,
        canAddChildren: true,
        writeProbeAttempted: true,
        writeProbeOk: false,
        folderName,
        driveKind,
        driveId,
        summary: '写入探针未能完成提交',
        error: '谷歌云盘探针分片未返回完成确认',
      });
    }
    probeFileId = uploaded.gdriveFileId;

    try {
      await deleteGDriveVaultFilePermanently(env, config, probeFileId);
    } catch {
      warnings.push(`探针文件写入成功，但自动清理临时探针文件 (${probeFileId}) 失败，可手动删除。`);
    }

    return makeResult({
      ok: true,
      tokenOk: true,
      folderOk: true,
      canAddChildren: true,
      writeProbeAttempted: true,
      writeProbeOk: true,
      folderName,
      driveKind,
      driveId,
      summary: `谷歌云盘写入探针通过（目录：${folderName}，16 字节探针已创建并清理）`,
    });
  } catch (err) {
    if (probeFileId) {
      await deleteGDriveVaultFilePermanently(env, config, probeFileId).catch(() => {});
    }
    const msg = err instanceof Error ? err.message : '写入探针执行失败';
    return makeResult({
      ok: false,
      tokenOk: true,
      folderOk: true,
      canAddChildren: true,
      writeProbeAttempted: true,
      writeProbeOk: false,
      folderName,
      driveKind,
      driveId,
      summary: '谷歌云盘实际写入探针失败',
      error: msg,
    });
  }
}
