import { ApiError } from '../../shared/errors';
import type {
  VaultGDriveWriteModeSetting,
  VaultSecretFieldStatus,
  VaultSecretsCloudflareSyncItem,
  VaultSecretsCloudflareSyncResult,
  VaultSecretsStatusResponse,
} from '../../shared/vault-upload-types';
import type { AppBindings } from '../types';
import { GDRIVE_ID_RE, parseGDriveRootFolders } from './gdrive';
import {
  clearGDriveUploadCachesForTests,
  extractDriveFolderId,
  readVaultStorageConfig,
  resolveGDriveWriteCapability,
} from './gdrive-upload';

export const VAULT_GDRIVE_SECRETS_KEY = 'vault_gdrive_oauth_secrets';
export const GOOGLE_OAUTH_PLAYGROUND_REDIRECT_URI = 'https://developers.google.com/oauthplayground';
export const GOOGLE_OAUTH_LOOPBACK_EXAMPLE_URI = 'http://127.0.0.1:43123/callback';
export const GOOGLE_DRIVE_OAUTH_SCOPE = 'https://www.googleapis.com/auth/drive';

const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const CF_API_BASE = 'https://api.cloudflare.com/client/v4';
const KDF_CONTEXT_PREFIX = 'vault-gdrive-secrets-v1:';
const SECRETS_CACHE_TTL_MS = 60_000;
const UPSTREAM_TIMEOUT_MS = 12_000;
const SAFE_CF_IDENTIFIER_RE = /^[A-Za-z0-9_-]{1,128}$/;

export interface StoredVaultGDriveSecrets {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  writeMode: '' | VaultGDriveWriteModeSetting;
  updatedAt: string;
}

interface EncryptedVaultSecretsEnvelope {
  v: 1;
  iv: string;
  ct: string;
  updatedAt: string;
}

export interface ParsedGoogleOAuthClientJson {
  clientId: string;
  clientSecret: string;
  redirectUris: string[];
}

export interface GoogleOAuthCodeExchangeResult {
  refreshToken: string;
  accessToken: string;
  scope: string;
}

export interface CloudflareVaultSecretBundle {
  clientId?: string;
  clientSecret?: string;
  refreshToken?: string;
  uploadFolderId?: string;
  writeMode?: string;
}

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

interface SecretsCacheEntry {
  secretFingerprint: string;
  epoch: number;
  value: StoredVaultGDriveSecrets | null;
  expiresAtMs: number;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

let customFetchForTests: FetchLike | null = null;
let cacheEpoch = 0;
let secretsCache = new WeakMap<D1Database, SecretsCacheEntry>();

export function setVaultSecretsFetchForTests(fn: FetchLike | null): void {
  customFetchForTests = fn;
  clearVaultSecretsCacheForTests();
}

export function clearVaultSecretsCacheForTests(): void {
  cacheEpoch += 1;
  secretsCache = new WeakMap<D1Database, SecretsCacheEntry>();
}

function getFetch(): FetchLike {
  return customFetchForTests ?? ((input, init) => fetch(input, init));
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = UPSTREAM_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await getFetch()(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new ApiError('上游接口请求超时，请稍后重试', 504);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

function base64ToBytes(raw: string): Uint8Array<ArrayBuffer> {
  const binary = atob(raw);
  const out = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function toArrayBufferBytes(str: string): Uint8Array<ArrayBuffer> {
  const encoded = encoder.encode(str);
  const out = new Uint8Array(new ArrayBuffer(encoded.byteLength));
  out.set(encoded);
  return out;
}

async function deriveSecretsAesKey(sessionSecret: string): Promise<CryptoKey> {
  const keyMaterial = await crypto.subtle.digest(
    'SHA-256',
    toArrayBufferBytes(`${KDF_CONTEXT_PREFIX}${sessionSecret}`),
  );
  return crypto.subtle.importKey(
    'raw',
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export function isValidVaultWriteMode(raw: unknown): raw is VaultGDriveWriteModeSetting {
  return raw === 'auto' || raw === 'oauth2' || raw === 'service_account';
}

function normalizeWriteMode(raw: unknown): '' | VaultGDriveWriteModeSetting {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().toLowerCase();
  return isValidVaultWriteMode(trimmed) ? trimmed : '';
}

export function maskSecretValue(val: string | null | undefined): string {
  const trimmed = (val ?? '').trim();
  if (!trimmed) return '';
  if (trimmed.length >= 12) {
    return `${trimmed.slice(0, 4)}***${trimmed.slice(-4)}`;
  }
  if (trimmed.length >= 4) {
    return `***${trimmed.slice(-2)}`;
  }
  return '***';
}

export function applyOnlineSecretsToEnv<T extends AppBindings>(
  env: T,
  online: StoredVaultGDriveSecrets | null,
): T {
  if (!online) return env;
  const hasOverride = Boolean(
    online.clientId || online.clientSecret || online.refreshToken || online.writeMode,
  );
  if (!hasOverride) return env;
  return {
    ...env,
    ...(online.clientId ? { GDRIVE_OAUTH_CLIENT_ID: online.clientId } : {}),
    ...(online.clientSecret ? { GDRIVE_OAUTH_CLIENT_SECRET: online.clientSecret } : {}),
    ...(online.refreshToken ? { GDRIVE_OAUTH_REFRESH_TOKEN: online.refreshToken } : {}),
    ...(online.writeMode ? { GDRIVE_WRITE_MODE: online.writeMode } : {}),
  };
}

export async function readEncryptedVaultSecrets(
  env: Pick<AppBindings, 'DB' | 'SESSION_SECRET'>,
): Promise<StoredVaultGDriveSecrets | null> {
  const db = env?.DB;
  const sessionSecret = (env?.SESSION_SECRET ?? '').trim();
  if (!db || !sessionSecret) {
    return null;
  }

  const secretFingerprint = await sha256Hex(toArrayBufferBytes(`fp:${sessionSecret}`));
  const nowMs = Date.now();
  const cached = secretsCache.get(db);
  if (
    cached &&
    cached.epoch === cacheEpoch &&
    cached.secretFingerprint === secretFingerprint &&
    cached.expiresAtMs > nowMs
  ) {
    return cached.value ? { ...cached.value } : null;
  }

  let decrypted: StoredVaultGDriveSecrets | null = null;
  try {
    const row = await db
      .prepare('SELECT data FROM admin_settings WHERE key = ?')
      .bind(VAULT_GDRIVE_SECRETS_KEY)
      .first<{ data: string }>();

    if (row?.data) {
      const envelope = JSON.parse(row.data) as Partial<EncryptedVaultSecretsEnvelope>;
      if (
        envelope &&
        envelope.v === 1 &&
        typeof envelope.iv === 'string' &&
        typeof envelope.ct === 'string' &&
        envelope.iv.length > 0 &&
        envelope.ct.length > 0
      ) {
        const iv = base64ToBytes(envelope.iv);
        const ct = base64ToBytes(envelope.ct);
        if (iv.byteLength === 12 && ct.byteLength >= 16) {
          const aesKey = await deriveSecretsAesKey(sessionSecret);
          const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, aesKey, ct);
          const parsed = JSON.parse(decoder.decode(plainBuf)) as Record<string, unknown>;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            const clientId = typeof parsed.clientId === 'string' ? parsed.clientId.trim() : '';
            const clientSecret =
              typeof parsed.clientSecret === 'string' ? parsed.clientSecret.trim() : '';
            const refreshToken =
              typeof parsed.refreshToken === 'string' ? parsed.refreshToken.trim() : '';
            const writeMode = normalizeWriteMode(parsed.writeMode);
            const updatedAt =
              typeof parsed.updatedAt === 'string' && parsed.updatedAt.trim()
                ? parsed.updatedAt.trim()
                : typeof envelope.updatedAt === 'string'
                  ? envelope.updatedAt
                  : new Date().toISOString();

            if (clientId || clientSecret || refreshToken || writeMode) {
              decrypted = {
                clientId,
                clientSecret,
                refreshToken,
                writeMode,
                updatedAt,
              };
            }
          }
        }
      }
    }
  } catch {
    // Gracefully fall back to null if SESSION_SECRET rotated, row is corrupted, or decrypt fails.
    decrypted = null;
  }

  secretsCache.set(db, {
    secretFingerprint,
    epoch: cacheEpoch,
    value: decrypted ? { ...decrypted } : null,
    expiresAtMs: Date.now() + SECRETS_CACHE_TTL_MS,
  });

  return decrypted ? { ...decrypted } : null;
}

export async function saveEncryptedVaultSecrets(
  env: Pick<AppBindings, 'DB' | 'SESSION_SECRET'>,
  secrets: Omit<StoredVaultGDriveSecrets, 'updatedAt'> & { updatedAt?: string },
): Promise<StoredVaultGDriveSecrets> {
  const sessionSecret = (env?.SESSION_SECRET ?? '').trim();
  if (!sessionSecret) {
    throw new ApiError('服务端未配置 SESSION_SECRET，无法加密保存凭据', 503);
  }

  const normalized: StoredVaultGDriveSecrets = {
    clientId: (secrets.clientId ?? '').trim(),
    clientSecret: (secrets.clientSecret ?? '').trim(),
    refreshToken: (secrets.refreshToken ?? '').trim(),
    writeMode: normalizeWriteMode(secrets.writeMode),
    updatedAt: secrets.updatedAt?.trim() || new Date().toISOString(),
  };

  const aesKey = await deriveSecretsAesKey(sessionSecret);
  const iv = new Uint8Array(new ArrayBuffer(12));
  crypto.getRandomValues(iv);

  const plaintext = toArrayBufferBytes(JSON.stringify(normalized));
  const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, plaintext);

  const envelope: EncryptedVaultSecretsEnvelope = {
    v: 1,
    iv: bytesToBase64(iv),
    ct: bytesToBase64(new Uint8Array(cipherBuf)),
    updatedAt: normalized.updatedAt,
  };

  await env.DB.prepare(
    'INSERT INTO admin_settings (key, data) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET data = excluded.data',
  )
    .bind(VAULT_GDRIVE_SECRETS_KEY, JSON.stringify(envelope))
    .run();

  clearVaultSecretsCacheForTests();
  clearGDriveUploadCachesForTests();

  return normalized;
}

export async function clearEncryptedVaultSecrets(db: D1Database): Promise<void> {
  await db
    .prepare('DELETE FROM admin_settings WHERE key = ?')
    .bind(VAULT_GDRIVE_SECRETS_KEY)
    .run();
  clearVaultSecretsCacheForTests();
  clearGDriveUploadCachesForTests();
}

export function parseGoogleOAuthClientJson(rawJson: string): ParsedGoogleOAuthClientJson {
  if (typeof rawJson !== 'string' || !rawJson.trim()) {
    throw new ApiError('OAuth 客户端凭据 JSON 不能为空', 400);
  }
  if (rawJson.length > 65_536) {
    throw new ApiError('OAuth 客户端凭据 JSON 内容过大（上限 64 KiB）', 400);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new ApiError(
      'OAuth 客户端凭据 JSON 解析失败，请粘贴从 Google Cloud 下载的完整 client_secret_*.json 内容',
      400,
    );
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ApiError('OAuth 客户端凭据 JSON 格式无效，顶层必须为 JSON 对象', 400);
  }

  const root = parsed as Record<string, unknown>;
  if (
    root.type === 'service_account' ||
    (typeof root.private_key === 'string' &&
      typeof root.client_email === 'string' &&
      !root.installed &&
      !root.web &&
      !root.client_secret)
  ) {
    throw new ApiError(
      '检测到您粘贴的是 Google 服务账号（Service Account）密钥 JSON，而非 OAuth 2.0 客户端凭据 JSON。个人谷歌云盘写入需要创建「OAuth 2.0 客户端 ID」并下载包含 installed 或 web 字段的 JSON。',
      400,
    );
  }

  const candidate =
    root.installed && typeof root.installed === 'object' && !Array.isArray(root.installed)
      ? (root.installed as Record<string, unknown>)
      : root.web && typeof root.web === 'object' && !Array.isArray(root.web)
        ? (root.web as Record<string, unknown>)
        : root;

  const rawClientId =
    typeof candidate.client_id === 'string'
      ? candidate.client_id
      : typeof candidate.clientId === 'string'
        ? candidate.clientId
        : '';
  const rawClientSecret =
    typeof candidate.client_secret === 'string'
      ? candidate.client_secret
      : typeof candidate.clientSecret === 'string'
        ? candidate.clientSecret
        : '';

  const clientId = rawClientId.trim();
  const clientSecret = rawClientSecret.trim();

  if (!clientId || !clientSecret) {
    throw new ApiError(
      'OAuth 客户端 JSON 缺少有效的 client_id 或 client_secret 字段，请确认文件来自 Google Cloud「OAuth 2.0 客户端 ID」',
      400,
    );
  }
  if (clientId.length > 512 || clientSecret.length > 512) {
    throw new ApiError('OAuth client_id 或 client_secret 长度超出合理范围', 400);
  }

  const rawRedirectUris = Array.isArray(candidate.redirect_uris)
    ? candidate.redirect_uris
    : Array.isArray(candidate.redirectUris)
      ? candidate.redirectUris
      : [];
  const redirectUris = rawRedirectUris
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim());

  return {
    clientId,
    clientSecret,
    redirectUris,
  };
}

function normalizeAuthorizationCodeInput(rawCode: string): string {
  const trimmed = rawCode.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      const fromQuery = parsed.searchParams.get('code');
      if (fromQuery && fromQuery.trim()) {
        return fromQuery.trim();
      }
    } catch {
      /* Fall back to raw value */
    }
  }
  return trimmed;
}

function validateOAuthRedirectUri(rawUri: string): string {
  const trimmed = rawUri.trim();
  if (!trimmed || trimmed.length > 512) {
    throw new ApiError('回调地址（redirectUri）不能为空且长度不得超过 512 字符', 400);
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ApiError('回调地址（redirectUri）不是有效的 URL', 400);
  }
  const isHttps = parsed.protocol === 'https:';
  const isLoopbackHttp =
    parsed.protocol === 'http:' &&
    (parsed.hostname === '127.0.0.1' ||
      parsed.hostname === 'localhost' ||
      parsed.hostname === '[::1]');
  if (!isHttps && !isLoopbackHttp) {
    throw new ApiError('回调地址必须使用 https:// 或本机回环 http://127.0.0.1 / http://localhost', 400);
  }
  return parsed.toString();
}

export async function exchangeGoogleOAuthCode(params: {
  clientId: string;
  clientSecret: string;
  code: string;
  redirectUri: string;
}): Promise<GoogleOAuthCodeExchangeResult> {
  const clientId = (params.clientId ?? '').trim();
  const clientSecret = (params.clientSecret ?? '').trim();
  const code = normalizeAuthorizationCodeInput(params.code ?? '');

  if (!clientId || !clientSecret) {
    throw new ApiError('缺少有效的 OAuth Client ID 或 Client Secret', 400);
  }
  if (!code || code.length > 2048) {
    throw new ApiError('Google 授权码（code）不能为空或格式无效', 400);
  }
  const redirectUri = validateOAuthRedirectUri(params.redirectUri ?? '');

  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: clientId,
    client_secret: clientSecret,
    code,
    redirect_uri: redirectUri,
  });

  const res = await fetchWithTimeout(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });

  const payload = (await res.json().catch(() => null)) as {
    access_token?: unknown;
    refresh_token?: unknown;
    scope?: unknown;
    error?: unknown;
    error_description?: unknown;
  } | null;

  if (!res.ok) {
    const errCode = typeof payload?.error === 'string' ? payload.error.toLowerCase() : '';
    const errDesc =
      typeof payload?.error_description === 'string' ? payload.error_description.toLowerCase() : '';
    if (errCode === 'invalid_grant') {
      throw new ApiError(
        'Google 授权码无效或已过期（授权码仅可使用一次），请重新在浏览器完成 Google 授权并复制最新授权码',
        400,
      );
    }
    if (errCode === 'redirect_uri_mismatch' || errDesc.includes('redirect_uri')) {
      throw new ApiError(
        '回调地址（redirectUri）与 Google Cloud OAuth 客户端配置不匹配，请确认两端填写完全一致',
        400,
      );
    }
    if (errCode === 'invalid_client') {
      throw new ApiError('Google OAuth Client ID 或 Client Secret 无效，请核对客户端凭据', 400);
    }
    if (errCode === 'unauthorized_client') {
      throw new ApiError(
        '该 OAuth 客户端未获授权，请检查 Google Cloud OAuth 同意屏幕状态及测试用户白名单',
        400,
      );
    }
    throw new ApiError('向 Google 兑换 OAuth 令牌失败，请稍后重试并核对凭据配置', 502);
  }

  const refreshToken =
    typeof payload?.refresh_token === 'string' ? payload.refresh_token.trim() : '';
  const accessToken =
    typeof payload?.access_token === 'string' ? payload.access_token.trim() : '';
  const scope = typeof payload?.scope === 'string' ? payload.scope.trim() : '';

  if (!refreshToken) {
    throw new ApiError(
      'Google 令牌响应未包含 refresh_token。请使用带 prompt=consent&access_type=offline 参数的授权链接重新同意授权（若曾授权过该应用，请先在 Google 账号第三方权限页移除后再试）。',
      400,
    );
  }

  return {
    refreshToken,
    accessToken,
    scope,
  };
}

export async function syncVaultSecretsToCloudflare(
  env: Pick<AppBindings, 'CF_API_TOKEN' | 'CF_ACCOUNT_ID' | 'CF_WORKER_NAME'>,
  secrets: CloudflareVaultSecretBundle,
): Promise<VaultSecretsCloudflareSyncResult> {
  const apiToken = (env.CF_API_TOKEN ?? '').trim();
  const accountId = (env.CF_ACCOUNT_ID ?? '').trim();
  const workerName = (env.CF_WORKER_NAME ?? '').trim();

  const missing: string[] = [];
  if (!apiToken) missing.push('CF_API_TOKEN');
  if (!accountId) missing.push('CF_ACCOUNT_ID');
  if (!workerName) missing.push('CF_WORKER_NAME');
  if (missing.length > 0) {
    throw new ApiError(
      `尚未配置 Cloudflare 直推所需环境变量（缺少 ${missing.join('、')}），请改用本地 CLI 向导或先补齐 Worker 环境变量`,
      400,
    );
  }

  if (!SAFE_CF_IDENTIFIER_RE.test(accountId) || !SAFE_CF_IDENTIFIER_RE.test(workerName)) {
    throw new ApiError('CF_ACCOUNT_ID 或 CF_WORKER_NAME 格式无效', 400);
  }

  const entries: Array<[string, string]> = [];
  const pushIfNonEmpty = (name: string, value: string | undefined) => {
    const trimmed = (value ?? '').trim();
    if (trimmed) {
      entries.push([name, trimmed]);
    }
  };

  pushIfNonEmpty('GDRIVE_OAUTH_CLIENT_ID', secrets.clientId);
  pushIfNonEmpty('GDRIVE_OAUTH_CLIENT_SECRET', secrets.clientSecret);
  pushIfNonEmpty('GDRIVE_OAUTH_REFRESH_TOKEN', secrets.refreshToken);
  const normalizedFolder = extractDriveFolderId(secrets.uploadFolderId ?? '');
  if (normalizedFolder && GDRIVE_ID_RE.test(normalizedFolder)) {
    entries.push(['GDRIVE_UPLOAD_FOLDER_ID', normalizedFolder]);
  }
  const normalizedMode = normalizeWriteMode(secrets.writeMode);
  if (normalizedMode) {
    entries.push(['GDRIVE_WRITE_MODE', normalizedMode]);
  }

  if (entries.length === 0) {
    return {
      ok: false,
      workerName,
      results: [],
      summary: '没有可同步到 Cloudflare Worker 的非空凭据字段，请先保存或配置 OAuth 凭据。',
    };
  }

  const endpoint = `${CF_API_BASE}/accounts/${encodeURIComponent(accountId)}/workers/scripts/${encodeURIComponent(workerName)}/secrets`;
  const results: VaultSecretsCloudflareSyncItem[] = [];
  let hasPermissionError = false;

  for (const [name, text] of entries) {
    try {
      const res = await fetchWithTimeout(endpoint, {
        method: 'PUT',
        headers: {
          authorization: `Bearer ${apiToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          name,
          text,
          type: 'secret_text',
        }),
      });

      const json = (await res.json().catch(() => null)) as {
        success?: unknown;
        errors?: Array<{ code?: unknown; message?: unknown }>;
      } | null;

      if (res.ok && json?.success !== false) {
        results.push({ name, ok: true });
        continue;
      }

      if (res.status === 401 || res.status === 403) {
        hasPermissionError = true;
        results.push({
          name,
          ok: false,
          error: `权限不足（HTTP ${res.status}）：请确认 CF_API_TOKEN 已授予 Account → Workers Scripts → Edit 权限`,
        });
        continue;
      }

      if (res.status === 404) {
        results.push({
          name,
          ok: false,
          error: `未找到目标 Worker 脚本「${workerName}」或账户 ID 不匹配（HTTP 404）`,
        });
        continue;
      }

      const upstreamMsg =
        typeof json?.errors?.[0]?.message === 'string'
          ? json.errors[0].message.slice(0, 160)
          : `Cloudflare API 返回 HTTP ${res.status}`;
      results.push({
        name,
        ok: false,
        error: upstreamMsg,
      });
    } catch (err) {
      results.push({
        name,
        ok: false,
        error: err instanceof ApiError ? err.message : '请求 Cloudflare Secrets API 失败或超时',
      });
    }
  }

  const okCount = results.filter((item) => item.ok).length;
  const allOk = okCount === results.length;
  const summary = allOk
    ? `已将 ${okCount} 项 Secret 同步至 Cloudflare Worker「${workerName}」`
    : hasPermissionError
      ? `同步至 Cloudflare Worker「${workerName}」失败（成功 ${okCount}/${results.length}）：CF_API_TOKEN 缺少 Workers Scripts Edit 权限，请在 Cloudflare 控制台补充授权后重试。`
      : `同步至 Cloudflare Worker「${workerName}」未全部成功（成功 ${okCount}/${results.length}），请检查各项错误原因。`;

  return {
    ok: allOk,
    workerName,
    results,
    summary,
  };
}

function buildMaskedFieldStatus(
  onlineValue: string,
  workerValue: string,
  mask: boolean,
): VaultSecretFieldStatus {
  const cleanOnline = onlineValue.trim();
  if (cleanOnline) {
    return {
      configured: true,
      source: 'online_encrypted',
      masked: mask ? maskSecretValue(cleanOnline) : cleanOnline,
    };
  }
  const cleanWorker = workerValue.trim();
  if (cleanWorker) {
    return {
      configured: true,
      source: 'worker_secret',
      masked: mask ? maskSecretValue(cleanWorker) : cleanWorker,
    };
  }
  return {
    configured: false,
    source: 'none',
    masked: '',
  };
}

export async function buildVaultSecretsStatus(
  env: AppBindings,
  db: D1Database = env.DB,
): Promise<VaultSecretsStatusResponse> {
  const [online, config] = await Promise.all([
    readEncryptedVaultSecrets({ DB: db, SESSION_SECRET: env.SESSION_SECRET }),
    readVaultStorageConfig(db),
  ]);

  const effectiveEnv = applyOnlineSecretsToEnv(env, online);
  const capability = resolveGDriveWriteCapability(effectiveEnv, config);

  const configFolderId = extractDriveFolderId(config.gdriveUploadFolderId ?? '');
  const validConfigFolderId =
    configFolderId && GDRIVE_ID_RE.test(configFolderId) ? configFolderId : '';

  const envUploadFolderId = extractDriveFolderId(env.GDRIVE_UPLOAD_FOLDER_ID ?? '');
  const envRootFolderId =
    parseGDriveRootFolders(env.GDRIVE_ROOT_FOLDER_ID, env.GDRIVE_EXTRA_ROOTS)[0]?.id ?? '';
  const validWorkerFolderId =
    envUploadFolderId && GDRIVE_ID_RE.test(envUploadFolderId)
      ? envUploadFolderId
      : envRootFolderId && GDRIVE_ID_RE.test(envRootFolderId)
        ? envRootFolderId
        : '';

  const hasOnlineSecrets = Boolean(
    online && (online.clientId || online.clientSecret || online.refreshToken || online.writeMode),
  );
  const cfWorkerName = (env.CF_WORKER_NAME ?? '').trim() || null;
  const cfDirectSyncAvailable = Boolean(
    (env.CF_API_TOKEN ?? '').trim() &&
      (env.CF_ACCOUNT_ID ?? '').trim() &&
      cfWorkerName,
  );

  return {
    fields: {
      clientId: buildMaskedFieldStatus(
        online?.clientId ?? '',
        env.GDRIVE_OAUTH_CLIENT_ID ?? '',
        true,
      ),
      clientSecret: buildMaskedFieldStatus(
        online?.clientSecret ?? '',
        env.GDRIVE_OAUTH_CLIENT_SECRET ?? '',
        true,
      ),
      refreshToken: buildMaskedFieldStatus(
        online?.refreshToken ?? '',
        env.GDRIVE_OAUTH_REFRESH_TOKEN ?? '',
        true,
      ),
      uploadFolderId: buildMaskedFieldStatus(validConfigFolderId, validWorkerFolderId, false),
      writeMode: buildMaskedFieldStatus(
        online?.writeMode ?? '',
        normalizeWriteMode(env.GDRIVE_WRITE_MODE),
        false,
      ),
    },
    hasOnlineSecrets,
    updatedAt: hasOnlineSecrets ? (online?.updatedAt ?? null) : null,
    effectiveAuthMode: capability.gdriveAuthMode,
    gdriveReady: capability.gdriveReady,
    cfDirectSyncAvailable,
    cfWorkerName,
    oauthRedirectUris: {
      playground: GOOGLE_OAUTH_PLAYGROUND_REDIRECT_URI,
      loopbackExample: GOOGLE_OAUTH_LOOPBACK_EXAMPLE_URI,
    },
  };
}

export function buildGoogleOAuthAuthorizeUrl(params: {
  clientId: string;
  redirectUri: string;
  state?: string;
}): string {
  const clientId = (params.clientId ?? '').trim();
  if (!clientId) {
    throw new ApiError('缺少有效的 OAuth Client ID', 400);
  }
  const redirectUri = validateOAuthRedirectUri(params.redirectUri ?? '');
  const query = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: GOOGLE_DRIVE_OAUTH_SCOPE,
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
  });
  if (params.state && params.state.trim()) {
    query.set('state', params.state.trim());
  }
  return `${GOOGLE_AUTH_URL}?${query.toString()}`;
}

export function buildVaultSecretsCliCommands(options?: {
  configPath?: string;
  folderId?: string;
}): {
  interactiveWizard: string;
  prodSyncWizard: string;
  devVarsWizard: string;
  wranglerSecretBulkHint: string;
} {
  const configArg = options?.configPath?.trim()
    ? ` --config ${options.configPath.trim()}`
    : '';
  const folderArg =
    options?.folderId && GDRIVE_ID_RE.test(options.folderId.trim())
      ? ` --folder ${options.folderId.trim()}`
      : '';
  return {
    interactiveWizard: `node scripts/setup-gdrive-secrets.mjs${folderArg}`,
    devVarsWizard: `node scripts/setup-gdrive-secrets.mjs --dev-vars${folderArg}`,
    prodSyncWizard: `node scripts/setup-gdrive-secrets.mjs --prod${configArg}${folderArg}`,
    wranglerSecretBulkHint: `npx wrangler secret bulk${configArg || ' -c wrangler.production.jsonc'}`,
  };
}
