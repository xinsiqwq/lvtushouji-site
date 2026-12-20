import { ApiError } from '../../shared/errors';
import type {
  GDriveBrowseItem,
  GDriveBrowseResponse,
  GDriveExportFormat,
  GDriveRootSpec,
} from '../../shared/gdrive-types';
import type { AppBindings } from '../types';

export const GDRIVE_FOLDER_MIME = 'application/vnd.google-apps.folder';
export const GDRIVE_ID_RE = /^[A-Za-z0-9_-]{8,128}$/;
const SAFE_RANGE_RE = /^bytes=(\d+-\d*|\d*-\d+)$/;
const MAX_ANCESTOR_DEPTH = 12;
const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';

export interface GDriveFileMeta {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  modifiedTime: string | null;
  parents: string[];
  trashed: boolean;
  hasThumbnail?: boolean;
  thumbnailLink?: string | null;
  mediaWidth?: number | null;
  mediaHeight?: number | null;
  durationMs?: number | null;
}

const ALLOWED_THUMBNAIL_HOSTS = new Set([
  'lh3.googleusercontent.com',
  'lh4.googleusercontent.com',
  'lh5.googleusercontent.com',
  'lh6.googleusercontent.com',
  'drive.google.com',
  'docs.google.com',
]);

const WORKSPACE_EXPORT_SPECS: Readonly<
  Record<string, ReadonlyArray<{ format: GDriveExportFormat; mime: string; ext: string }>>
> = {
  'application/vnd.google-apps.document': [
    { format: 'pdf', mime: 'application/pdf', ext: '.pdf' },
    {
      format: 'docx',
      mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      ext: '.docx',
    },
  ],
  'application/vnd.google-apps.spreadsheet': [
    {
      format: 'xlsx',
      mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      ext: '.xlsx',
    },
    { format: 'pdf', mime: 'application/pdf', ext: '.pdf' },
  ],
  'application/vnd.google-apps.presentation': [
    { format: 'pdf', mime: 'application/pdf', ext: '.pdf' },
    {
      format: 'pptx',
      mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      ext: '.pptx',
    },
  ],
  'application/vnd.google-apps.drawing': [
    { format: 'png', mime: 'image/png', ext: '.png' },
    { format: 'pdf', mime: 'application/pdf', ext: '.pdf' },
  ],
};

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

let customFetchForTests: FetchLike | null = null;
const tokenCache = new Map<string, { token: string; expiresAtMs: number }>();
const inFlightTokenPromises = new Map<string, Promise<string>>();
const verifiedMetaCache = new Map<string, { meta: GDriveFileMeta; expiresAtMs: number }>();
const VERIFY_CACHE_TTL_MS = 5_000;
const GDRIVE_TOKEN_TIMEOUT_MS = 12_000;
const GDRIVE_META_TIMEOUT_MS = 12_000;
const GDRIVE_LIST_TIMEOUT_MS = 15_000;
const GDRIVE_STREAM_TTFB_TIMEOUT_MS = 20_000;
const GDRIVE_THUMB_TIMEOUT_MS = 12_000;
const MAX_THUMBNAIL_REDIRECTS = 2;

export function setGDriveFetchForTests(fn: FetchLike | null): void {
  customFetchForTests = fn;
  tokenCache.clear();
  inFlightTokenPromises.clear();
  verifiedMetaCache.clear();
}

export function clearGDriveTokenCacheForTests(): void {
  tokenCache.clear();
  inFlightTokenPromises.clear();
  verifiedMetaCache.clear();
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
      throw new ApiError('谷歌云盘上游请求超时，请稍后重试', 504);
    }
    throw err;
  } finally {
    if (!clearAfterHeaders) {
      clearTimeout(timer);
    }
  }
}

export function invalidateGDriveAccessToken(clientEmail: string): void {
  tokenCache.delete(clientEmail);
}

export interface GDriveCredentials {
  clientEmail: string;
  privateKeyPem: string;
  rootFolderId: string;
  rootFolders: GDriveRootSpec[];
  rootFolderIds: string[];
}

function extractDriveFolderId(raw: string): string {
  const trimmed = raw.trim();
  const urlMatch = trimmed.match(/\/folders\/([A-Za-z0-9_-]{8,128})/);
  if (urlMatch && urlMatch[1]) return urlMatch[1];
  return trimmed;
}

export function parseGDriveRootFolders(rawPrimary?: string, rawExtra?: string): GDriveRootSpec[] {
  const combined = [rawPrimary ?? '', rawExtra ?? '']
    .map((s) => s.trim())
    .filter(Boolean)
    .join(',');
  if (!combined) return [];

  const tokens = combined
    .split(/[,\n;]+/)
    .map((t) => t.trim())
    .filter(Boolean);

  const seen = new Set<string>();
  const out: GDriveRootSpec[] = [];

  for (const token of tokens) {
    let label = '';
    let idCandidate = token;
    // Support "Label:FolderId" or "Label=FolderId" (taking care not to split "https://...")
    const sepIdx = token.search(/[:=]/);
    if (sepIdx > 0 && !/^https?:\/\//i.test(token)) {
      label = token.slice(0, sepIdx).trim().slice(0, 48);
      idCandidate = token.slice(sepIdx + 1).trim();
    }
    const id = extractDriveFolderId(idCandidate);
    if (!GDRIVE_ID_RE.test(id) || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      label: label || (out.length === 0 ? '主云盘' : `云盘 ${out.length + 1}`),
    });
  }
  return out;
}

export function resolveGDriveCredentials(
  env: Pick<
    AppBindings,
    | 'GDRIVE_SERVICE_ACCOUNT_JSON'
    | 'GDRIVE_SERVICE_ACCOUNT_EMAIL'
    | 'GDRIVE_PRIVATE_KEY'
    | 'GDRIVE_ROOT_FOLDER_ID'
    | 'GDRIVE_EXTRA_ROOTS'
  >,
): GDriveCredentials | null {
  const rootFolders = parseGDriveRootFolders(env.GDRIVE_ROOT_FOLDER_ID, env.GDRIVE_EXTRA_ROOTS);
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

  if (!clientEmail || !privateKeyPem || rootFolders.length === 0) {
    return null;
  }

  return {
    clientEmail,
    privateKeyPem: privateKeyPem.replace(/\\n/g, '\n'),
    rootFolderId: rootFolders[0]!.id,
    rootFolders,
    rootFolderIds: rootFolders.map((r) => r.id),
  };
}

export function maskServiceAccountEmail(email: string): string {
  const at = email.indexOf('@');
  if (at <= 2) return '***@***';
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  return `${local.slice(0, 2)}***@${domain}`;
}

export function isGDriveConfigured(
  env: Pick<
    AppBindings,
    | 'GDRIVE_SERVICE_ACCOUNT_JSON'
    | 'GDRIVE_SERVICE_ACCOUNT_EMAIL'
    | 'GDRIVE_PRIVATE_KEY'
    | 'GDRIVE_ROOT_FOLDER_ID'
    | 'GDRIVE_EXTRA_ROOTS'
  >,
): boolean {
  return resolveGDriveCredentials(env) !== null;
}

export function getWorkspaceExportSpecs(mimeType: string) {
  return WORKSPACE_EXPORT_SPECS[mimeType] ?? [];
}

export function isGoogleWorkspaceDoc(mimeType: string): boolean {
  return mimeType in WORKSPACE_EXPORT_SPECS;
}

export function assertValidDriveId(raw: unknown, label = '云盘文件标识'): string {
  if (typeof raw !== 'string') {
    throw new ApiError(`${label}无效`, 400);
  }
  const trimmed = raw.trim();
  if (!GDRIVE_ID_RE.test(trimmed)) {
    throw new ApiError(`${label}格式无效`, 400);
  }
  return trimmed;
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

export async function mintServiceAccountJwt(
  clientEmail: string,
  privateKeyPem: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<string> {
  const headerB64 = base64UrlEncodeJson({ alg: 'RS256', typ: 'JWT' });
  const claimB64 = base64UrlEncodeJson({
    iss: clientEmail,
    scope: DRIVE_SCOPE,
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

export async function getGDriveAccessToken(
  creds: GDriveCredentials,
  forceRefresh = false,
): Promise<string> {
  const nowMs = Date.now();
  if (!forceRefresh) {
    const cached = tokenCache.get(creds.clientEmail);
    if (cached && cached.expiresAtMs > nowMs + 60_000) {
      return cached.token;
    }
    const existing = inFlightTokenPromises.get(creds.clientEmail);
    if (existing) {
      return existing;
    }
  } else {
    tokenCache.delete(creds.clientEmail);
  }

  const mintPromise = (async () => {
    const assertion = await mintServiceAccountJwt(creds.clientEmail, creds.privateKeyPem);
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
      GDRIVE_TOKEN_TIMEOUT_MS,
    );

    if (!res.ok) {
      throw new ApiError('无法向 Google 获取云盘访问令牌，请核对服务账号凭据', 502);
    }

    const json = (await res.json().catch(() => null)) as {
      access_token?: unknown;
      expires_in?: unknown;
    } | null;
    if (!json || typeof json.access_token !== 'string' || !json.access_token) {
      throw new ApiError('Google 令牌响应格式异常', 502);
    }

    const expiresInSec =
      typeof json.expires_in === 'number' && Number.isFinite(json.expires_in) && json.expires_in > 60
        ? json.expires_in
        : 3500;
    tokenCache.set(creds.clientEmail, {
      token: json.access_token,
      expiresAtMs: Date.now() + expiresInSec * 1000,
    });
    return json.access_token;
  })();

  if (!forceRefresh) {
    inFlightTokenPromises.set(creds.clientEmail, mintPromise);
  }
  try {
    return await mintPromise;
  } finally {
    if (inFlightTokenPromises.get(creds.clientEmail) === mintPromise) {
      inFlightTokenPromises.delete(creds.clientEmail);
    }
  }
}

async function fetchDriveWithAuthRetry(
  creds: GDriveCredentials,
  url: string,
  init: Omit<RequestInit, 'headers'> & { headers?: Record<string, string> },
  timeoutMs: number,
  clearAfterHeaders = false,
): Promise<Response> {
  const token = await getGDriveAccessToken(creds);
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
    invalidateGDriveAccessToken(creds.clientEmail);
    await res.body?.cancel().catch(() => {});
    const freshToken = await getGDriveAccessToken(creds, true);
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

async function parseUpstreamDriveError(res: Response): Promise<ApiError> {
  const raw = await res.text().catch(() => '');
  const lower = raw.toLowerCase();
  if (
    res.status === 429 ||
    lower.includes('downloadquotaexceeded') ||
    lower.includes('ratelimitexceeded') ||
    lower.includes('userratelimitexceeded')
  ) {
    return new ApiError('谷歌云盘下载配额已达上限，请稍后再试', 429);
  }
  if (res.status === 404) {
    return new ApiError('谷歌云盘中未找到该文件或已取消共享', 404);
  }
  if (res.status === 401 || res.status === 403) {
    return new ApiError('谷歌云盘服务账号无权访问该目标，请确认已共享至专用目录', 403);
  }
  return new ApiError('谷歌云盘上游接口暂时不可用，请稍后重试', 502);
}

function mapRawDriveFile(raw: Record<string, unknown>): GDriveFileMeta {
  const id = typeof raw.id === 'string' ? raw.id : '';
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : '未命名文件';
  const mimeType =
    typeof raw.mimeType === 'string' && raw.mimeType.trim()
      ? raw.mimeType.trim()
      : 'application/octet-stream';
  const parsedSize = Number(raw.size ?? 0);
  const sizeBytes = Number.isFinite(parsedSize) && parsedSize >= 0 ? Math.floor(parsedSize) : 0;
  const modifiedTime = typeof raw.modifiedTime === 'string' ? raw.modifiedTime : null;
  const parents = Array.isArray(raw.parents)
    ? raw.parents.filter((p): p is string => typeof p === 'string' && GDRIVE_ID_RE.test(p))
    : [];
  const trashed = raw.trashed === true;
  const thumbnailLink =
    typeof raw.thumbnailLink === 'string' && raw.thumbnailLink.startsWith('https://')
      ? raw.thumbnailLink.trim()
      : null;
  const hasThumbnail = raw.hasThumbnail === true || Boolean(thumbnailLink);
  const videoMeta =
    raw.videoMediaMetadata && typeof raw.videoMediaMetadata === 'object'
      ? (raw.videoMediaMetadata as Record<string, unknown>)
      : null;
  const imageMeta =
    raw.imageMediaMetadata && typeof raw.imageMediaMetadata === 'object'
      ? (raw.imageMediaMetadata as Record<string, unknown>)
      : null;
  const rawW = Number(videoMeta?.width ?? imageMeta?.width ?? NaN);
  const rawH = Number(videoMeta?.height ?? imageMeta?.height ?? NaN);
  const rawDur = Number(videoMeta?.durationMillis ?? NaN);
  const mediaWidth = Number.isFinite(rawW) && rawW > 0 ? Math.round(rawW) : null;
  const mediaHeight = Number.isFinite(rawH) && rawH > 0 ? Math.round(rawH) : null;
  const durationMs = Number.isFinite(rawDur) && rawDur > 0 ? Math.round(rawDur) : null;
  return {
    id,
    name,
    mimeType,
    sizeBytes,
    modifiedTime,
    parents,
    trashed,
    hasThumbnail,
    thumbnailLink,
    mediaWidth,
    mediaHeight,
    durationMs,
  };
}

export async function getGDriveFileMeta(
  creds: GDriveCredentials,
  fileId: string,
): Promise<GDriveFileMeta> {
  const safeId = assertValidDriveId(fileId);
  const url = `${DRIVE_API_BASE}/files/${encodeURIComponent(safeId)}?fields=id,name,mimeType,size,modifiedTime,parents,trashed,hasThumbnail,thumbnailLink,videoMediaMetadata(width,height,durationMillis),imageMediaMetadata(width,height)&supportsAllDrives=true`;
  const res = await fetchDriveWithAuthRetry(creds, url, { method: 'GET' }, GDRIVE_META_TIMEOUT_MS);
  if (!res.ok) {
    throw await parseUpstreamDriveError(res);
  }
  const raw = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!raw || typeof raw.id !== 'string') {
    throw new ApiError('谷歌云盘文件元数据格式异常', 502);
  }
  return mapRawDriveFile(raw);
}

export interface VerifyGDriveRootOptions {
  // Share metadata only within one request. An ancestry verdict is root-specific.
  metadata?: Map<string, GDriveFileMeta>;
  ancestorCache?: Map<string, boolean>;
  budget?: { remaining: number };
}

/**
 * Security boundary proof: walks parent links upward to guarantee `targetId`
 * is either one of `allowedRootIds` itself or a non-trashed strict descendant of one.
 */
export async function verifyGDriveFileWithinRoot(
  creds: GDriveCredentials,
  targetId: string,
  allowedRootId: string | readonly string[],
  options?: VerifyGDriveRootOptions,
): Promise<GDriveFileMeta> {
  const safeTarget = assertValidDriveId(targetId);
  const rawRoots = Array.isArray(allowedRootId) ? allowedRootId : [allowedRootId];
  const safeRoots = rawRoots.map((r) => assertValidDriveId(r, '允许访问目录标识'));
  const cacheKey = `${creds.clientEmail}|${safeRoots.slice().sort().join(',')}|${safeTarget}`;
  const nowMs = Date.now();
  const cached = verifiedMetaCache.get(cacheKey);
  if (cached && cached.expiresAtMs > nowMs) {
    return cached.meta;
  }

  const consumeBudget = () => {
    if (options?.budget) {
      if (options.budget.remaining <= 0) {
        throw new ApiError('单次目录校验请求数量已达上限，请缩小批量范围后重试', 400);
      }
      options.budget.remaining -= 1;
    }
  };

  const allowedSet = new Set<string>(safeRoots);
  const ancestorCache = options?.ancestorCache;
  async function readMeta(id: string) {
    const hit = options?.metadata?.get(id);
    if (hit) return hit;
    consumeBudget();
    const meta = await getGDriveFileMeta(creds, id);
    options?.metadata?.set(id, meta);
    return meta;
  }
  const targetMeta = await readMeta(safeTarget);
  if (targetMeta.trashed) {
    throw new ApiError('该云盘文件已被移入回收站', 404);
  }
  const cacheAndReturn = (meta: GDriveFileMeta, provenAncestors: readonly string[] = []) => {
    if (verifiedMetaCache.size > 500) verifiedMetaCache.clear();
    verifiedMetaCache.set(cacheKey, { meta, expiresAtMs: Date.now() + VERIFY_CACHE_TTL_MS });
    if (ancestorCache) {
      if (meta.mimeType === GDRIVE_FOLDER_MIME) ancestorCache.set(meta.id, true);
      for (const anc of provenAncestors) ancestorCache.set(anc, true);
    }
    return meta;
  };
  if (allowedSet.has(targetMeta.id)) {
    return cacheAndReturn(targetMeta);
  }

  const visited = new Set<string>([targetMeta.id]);
  let frontier: string[] = [...targetMeta.parents];
  const walkedFolders: string[] = [];

  for (let depth = 0; depth < MAX_ANCESTOR_DEPTH && frontier.length > 0; depth += 1) {
    if (frontier.some((id) => allowedSet.has(id) || ancestorCache?.get(id) === true)) {
      return cacheAndReturn(targetMeta, walkedFolders);
    }
    const nextFrontier: string[] = [];
    for (const parentId of frontier) {
      if (visited.has(parentId)) continue;
      if (ancestorCache?.get(parentId) === false) continue;
      visited.add(parentId);
      let parentMeta: GDriveFileMeta;
      try {
        parentMeta = await readMeta(parentId);
      } catch {
        continue;
      }
      if (parentMeta.trashed) continue;
      walkedFolders.push(parentMeta.id);
      if (
        allowedSet.has(parentMeta.id) ||
        parentMeta.parents.some((p) => allowedSet.has(p) || ancestorCache?.get(p) === true)
      ) {
        return cacheAndReturn(targetMeta, walkedFolders);
      }
      for (const grandParent of parentMeta.parents) {
        if (!visited.has(grandParent)) {
          nextFrontier.push(grandParent);
        }
      }
    }
    frontier = nextFrontier;
  }

  if (ancestorCache) {
    for (const f of walkedFolders) ancestorCache.set(f, false);
  }
  throw new ApiError('目标文件不在允许共享的云盘目录范围内', 403);
}

export async function listGDriveFolderChildren(
  creds: GDriveCredentials,
  folderId: string,
  allowedRootId: string | readonly string[],
  pageToken?: string,
): Promise<GDriveBrowseResponse> {
  const folderMeta = await verifyGDriveFileWithinRoot(creds, folderId, allowedRootId);
  if (folderMeta.mimeType !== GDRIVE_FOLDER_MIME) {
    throw new ApiError('目标不是云盘文件夹', 400);
  }
  const rootSet = new Set(Array.isArray(allowedRootId) ? allowedRootId : [allowedRootId]);

  const params = new URLSearchParams({
    q: `'${folderMeta.id}' in parents and trashed = false`,
    fields:
      'nextPageToken,files(id,name,mimeType,size,modifiedTime,parents,trashed,hasThumbnail,thumbnailLink,videoMediaMetadata(width,height,durationMillis),imageMediaMetadata(width,height))',
    orderBy: 'folder,name_natural',
    pageSize: '60',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
  });
  if (pageToken && pageToken.trim().length > 0 && pageToken.trim().length <= 256) {
    params.set('pageToken', pageToken.trim());
  }

  const res = await fetchDriveWithAuthRetry(
    creds,
    `${DRIVE_API_BASE}/files?${params.toString()}`,
    { method: 'GET' },
    GDRIVE_LIST_TIMEOUT_MS,
  );
  if (!res.ok) {
    throw await parseUpstreamDriveError(res);
  }

  const payload = (await res.json().catch(() => null)) as {
    files?: Array<Record<string, unknown>>;
    nextPageToken?: unknown;
  } | null;

  const items: GDriveBrowseItem[] = [];
  for (const rawFile of payload?.files ?? []) {
    const meta = mapRawDriveFile(rawFile);
    if (!meta.id || meta.trashed) continue;
    // Skip unsupported Google Workspace virtual items (e.g. Forms/Shortcuts) that cannot be exported or downloaded cleanly
    const isFolder = meta.mimeType === GDRIVE_FOLDER_MIME;
    const exportSpecs = getWorkspaceExportSpecs(meta.mimeType);
    if (!isFolder && meta.mimeType.startsWith('application/vnd.google-apps.') && exportSpecs.length === 0) {
      continue;
    }
    items.push({
      id: meta.id,
      name: meta.name,
      mimeType: meta.mimeType,
      kind: isFolder ? 'folder' : 'file',
      sizeBytes: meta.sizeBytes,
      modifiedTime: meta.modifiedTime,
      isGoogleWorkspaceDoc: exportSpecs.length > 0,
      exportFormats: exportSpecs.map((s) => s.format),
      hasThumbnail: Boolean(meta.hasThumbnail),
      mediaWidth: meta.mediaWidth ?? null,
      mediaHeight: meta.mediaHeight ?? null,
      durationMs: meta.durationMs ?? null,
    });
  }

  return {
    folderId: folderMeta.id,
    folderName: folderMeta.name,
    isRoot: rootSet.has(folderMeta.id),
    items,
    nextPageToken: typeof payload?.nextPageToken === 'string' ? payload.nextPageToken : null,
  };
}

export function sanitizeDownloadFilename(name: string, appendExt?: string): string {
  const cleaned = name
    .replace(/[\u0000-\u001f\u007f"\\/\r\n]+/g, '_')
    .trim()
    .slice(0, 180) || 'download';
  if (appendExt && !cleaned.toLowerCase().endsWith(appendExt.toLowerCase())) {
    return `${cleaned}${appendExt}`;
  }
  return cleaned;
}

export async function openGDriveDownloadStream(
  creds: GDriveCredentials,
  fileMeta: GDriveFileMeta,
  options?: {
    rangeHeader?: string | null;
    exportFormat?: string | null;
    method?: 'GET' | 'HEAD';
  },
): Promise<{
  status: number;
  body: ReadableStream<Uint8Array> | null;
  contentType: string;
  contentLength: string | null;
  contentRange: string | null;
  acceptRanges: boolean;
  downloadFilename: string;
}> {
  if (fileMeta.mimeType === GDRIVE_FOLDER_MIME) {
    throw new ApiError('文件夹不能直接下载，请选择其中的具体文件', 400);
  }

  const exportSpecs = getWorkspaceExportSpecs(fileMeta.mimeType);
  const isWorkspaceDoc = exportSpecs.length > 0;

  if (fileMeta.mimeType.startsWith('application/vnd.google-apps.') && !isWorkspaceDoc) {
    throw new ApiError('该谷歌云端文档类型暂不支持直接导出下载', 415);
  }

  if (options?.method === 'HEAD') {
    const selectedExport = isWorkspaceDoc
      ? exportSpecs.find((s) => s.format === options.exportFormat) ?? exportSpecs[0]!
      : null;
    return {
      status: 200,
      body: null,
      contentType: selectedExport ? selectedExport.mime : fileMeta.mimeType,
      contentLength: !isWorkspaceDoc && fileMeta.sizeBytes > 0 ? String(fileMeta.sizeBytes) : null,
      contentRange: null,
      acceptRanges: !isWorkspaceDoc,
      downloadFilename: sanitizeDownloadFilename(fileMeta.name, selectedExport?.ext),
    };
  }

  const upstreamHeaders: Record<string, string> = {};

  let url: string;
  let fallbackContentType = fileMeta.mimeType || 'application/octet-stream';
  let downloadFilename = sanitizeDownloadFilename(fileMeta.name);

  if (isWorkspaceDoc) {
    const requestedFormat = (options?.exportFormat ?? '').trim().toLowerCase();
    const spec =
      exportSpecs.find((s) => s.format === requestedFormat) ?? exportSpecs[0]!;
    url = `${DRIVE_API_BASE}/files/${encodeURIComponent(fileMeta.id)}/export?mimeType=${encodeURIComponent(spec.mime)}&supportsAllDrives=true`;
    fallbackContentType = spec.mime;
    downloadFilename = sanitizeDownloadFilename(fileMeta.name, spec.ext);
  } else {
    url = `${DRIVE_API_BASE}/files/${encodeURIComponent(fileMeta.id)}?alt=media&supportsAllDrives=true`;
    const rawRange = (options?.rangeHeader ?? '').trim();
    if (rawRange) {
      if (!SAFE_RANGE_RE.test(rawRange)) {
        throw new ApiError('Range 请求头格式无效', 416);
      }
      upstreamHeaders.range = rawRange;
    }
  }

  const upstreamRes = await fetchDriveWithAuthRetry(
    creds,
    url,
    {
      method: 'GET',
      headers: upstreamHeaders,
    },
    GDRIVE_STREAM_TTFB_TIMEOUT_MS,
    true,
  );

  if (upstreamRes.status === 416) {
    throw new ApiError('请求的分片范围超出文件大小', 416);
  }
  if (!upstreamRes.ok && upstreamRes.status !== 206) {
    throw await parseUpstreamDriveError(upstreamRes);
  }

  const upstreamType = upstreamRes.headers.get('content-type') || fallbackContentType;
  const contentLength =
    upstreamRes.headers.get('content-length') ||
    (!isWorkspaceDoc && upstreamRes.status === 200 && fileMeta.sizeBytes > 0
      ? String(fileMeta.sizeBytes)
      : null);

  return {
    status: upstreamRes.status === 206 ? 206 : 200,
    body: upstreamRes.body,
    contentType: upstreamType,
    contentLength,
    contentRange: upstreamRes.headers.get('content-range'),
    acceptRanges: !isWorkspaceDoc,
    downloadFilename,
  };
}

/**
 * Proxies Google Drive's lightweight server-generated thumbnail/cover frame (~30–100 KB)
 * so high-latency Mainland China visitors can preview videos, images, and docs instantly
 * without buffering hundreds of megabytes of raw MP4 over the ocean.
 */
export async function openGDriveThumbnailStream(
  creds: GDriveCredentials,
  fileMeta: GDriveFileMeta,
  sizePx = 960,
): Promise<{
  body: ReadableStream<Uint8Array> | null;
  contentType: string;
  contentLength: string | null;
} | null> {
  const rawLink = fileMeta.thumbnailLink?.trim();
  if (!rawLink) return null;

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawLink);
  } catch {
    return null;
  }
  if (parsedUrl.protocol !== 'https:' || !ALLOWED_THUMBNAIL_HOSTS.has(parsedUrl.hostname)) {
    return null;
  }

  const clamped = Math.max(240, Math.min(1280, Math.round(sizePx)));
  const resizedUrl = rawLink.replace(/=s\d+$/, `=s${clamped}`);

  const isAllowedThumbHost = (hostname: string): boolean =>
    ALLOWED_THUMBNAIL_HOSTS.has(hostname) || hostname.endsWith('.googleusercontent.com');

  const fetchThumbSafely = async (startUrl: string, withAuth: boolean): Promise<Response | null> => {
    let currentUrl = startUrl;
    for (let hop = 0; hop <= MAX_THUMBNAIL_REDIRECTS; hop += 1) {
      let curParsed: URL;
      try {
        curParsed = new URL(currentUrl);
      } catch {
        return null;
      }
      if (curParsed.protocol !== 'https:' || !isAllowedThumbHost(curParsed.hostname)) {
        return null;
      }
      const res = withAuth
        ? await fetchDriveWithAuthRetry(
            creds,
            currentUrl,
            { method: 'GET', redirect: 'manual' },
            GDRIVE_THUMB_TIMEOUT_MS,
            true,
          )
        : await fetchWithTimeout(
            currentUrl,
            { method: 'GET', redirect: 'manual' },
            GDRIVE_THUMB_TIMEOUT_MS,
            true,
          );
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        await res.body?.cancel().catch(() => {});
        if (!location) return null;
        try {
          currentUrl = new URL(location, currentUrl).toString();
        } catch {
          return null;
        }
        continue;
      }
      return res;
    }
    return null;
  };

  let upstreamRes = await fetchThumbSafely(resizedUrl, true);
  if (
    upstreamRes &&
    (upstreamRes.status === 401 || upstreamRes.status === 403) &&
    parsedUrl.hostname.endsWith('.googleusercontent.com')
  ) {
    await upstreamRes.body?.cancel().catch(() => {});
    upstreamRes = await fetchThumbSafely(resizedUrl, false);
  }
  if (!upstreamRes || !upstreamRes.ok) {
    return null;
  }
  const contentType = (upstreamRes.headers.get('content-type') || 'image/jpeg').split(';')[0]!.trim().toLowerCase();
  if (!contentType.startsWith('image/') || contentType === 'image/svg+xml') {
    return null;
  }
  return {
    body: upstreamRes.body,
    contentType,
    contentLength: upstreamRes.headers.get('content-length'),
  };
}
