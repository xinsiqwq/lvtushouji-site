import { isAvatarPreset } from '../../shared/sandstorm-ranks';
import { batchWithRequestLimit } from './cost-limits';
import type {
  AccountSessionUser,
  AuthStatus,
  DeviceInfo,
  NetworkLookup,
  SecurityEvent,
  SecurityPolicy,
  SecuritySnapshot,
  VisitorSummary,
} from '../../shared/types';
import { extractRequestGeo } from '../lib/request-geo';
import {
  hasVerifiedMirrorProxy,
  TRUSTED_MIRROR_ORIGIN_SET,
} from '../lib/download-accel';
import type { AppBindings, CloudContext } from '../types';

export class CloudSecurityError extends Error {
  constructor(
    message: string,
    public status = 400,
    public code?: string,
    public headers?: Record<string, string>,
  ) {
    super(message);
    this.name = 'CloudSecurityError';
  }
}

import { timingSafeEqualText } from '../lib/constant-time';
import { ipInCidrs } from '../lib/ip-cidr';
import { parseStoredSiteLimits } from '../lib/vps-agent';
import type { SiteSecurityLimits } from '../../shared/vps-types';
export { timingSafeEqualText };

const DEFAULT_POLICY: SecurityPolicy = {
  recordingEnabled: true,
  retentionDays: 30,
  requestsPerMinute: 180,
  allowVisitorMessages: false,
};

const SESSION_MS = 12 * 3600_000;
const IDLE_MS = 30 * 60_000;
const MEDIA_MISS_WINDOW_MS = 5 * 60_000;
const MEDIA_MISS_VISITOR_MAX = 20;
const MEDIA_MISS_IP_MAX = 30;
export const USER_SESSION_MS = 30 * 86400_000;
export const USER_SESSION_IDLE_MS = 30 * 86400_000;
const USER_LAST_SEEN_DEBOUNCE_MS = 60_000;
export const USER_SESSION_COOKIE_NAME = 'travel_user_session';
const encoder = new TextEncoder();
const metadata = new WeakMap<
  CloudContext,
  {
    kind?: SecurityEvent['kind'];
    reasons: string[];
    skipVisit?: boolean;
    finished?: boolean;
    pagePath?: string;
    addressSource?: string;
    isSharedMirrorEgress?: boolean;
  }
>();


const clean = (value: unknown, max = 200): string =>
  typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, max) : '';

const iso = (value: number): string => new Date(value).toISOString();

const hex = (value: ArrayBuffer | Uint8Array): string =>
  [...new Uint8Array(value)].map((v) => v.toString(16).padStart(2, '0')).join('');

export const randomHex = (): string => hex(crypto.getRandomValues(new Uint8Array(32)));

export const digestHex = async (value: string): Promise<string> =>
  hex(await crypto.subtle.digest('SHA-256', encoder.encode(value)));

export async function hmacHex(secret: string, value: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return hex(await crypto.subtle.sign('HMAC', key, encoder.encode(value)));
}

export function cookieValue(request: Request, name: string): string {
  const raw = request.headers.get('cookie') || '';
  if (!raw) return '';
  const prefix = `${name}=`;
  for (const part of raw.split(';')) {
    const trimmed = part.trim();
    if (!trimmed.startsWith(prefix)) continue;
    const val = trimmed.slice(prefix.length).trim();
    if (val) return val;
  }
  return '';
}

export const isHttpsRequest = (request: Request): boolean => {
  try {
    return new URL(request.url).protocol === 'https:';
  } catch {
    return false;
  }
};

export const formatCookie = (
  name: string,
  value: string,
  seconds: number,
  isHttps: boolean,
): string =>
  `${name}=${value}; Path=/;${isHttps ? ' Secure;' : ''} HttpOnly; SameSite=Strict; Max-Age=${seconds}`;

export function parseDevice(request: Request): DeviceInfo {
  const ua = clean(request.headers.get('user-agent'), 512);
  const browser = /MicroMessenger/i.test(ua)
    ? '微信内置'
    : /Quark\//i.test(ua)
      ? '夸克'
      : /UCBrowser/i.test(ua)
        ? 'UC 浏览器'
        : /QQ\/|V1_AND_SQ_|V1_IPH_SQ_/i.test(ua)
          ? 'QQ 内置'
          : /MQQBrowser/i.test(ua)
            ? 'QQ 浏览器'
          : /Edg\//i.test(ua)
            ? 'Edge'
            : /Firefox\//i.test(ua)
              ? 'Firefox'
              : /Chrome\//i.test(ua)
                ? 'Chrome'
                : /Safari\//i.test(ua)
                  ? 'Safari'
                  : /curl|wget|python|bot|spider/i.test(ua)
                    ? '自动化客户端'
                    : '未知';
  const os = /HarmonyOS|OpenHarmony/i.test(ua)
    ? 'HarmonyOS'
    : /Windows/i.test(ua)
      ? 'Windows'
      : /Android/i.test(ua)
        ? 'Android'
        : /iPhone|iPad/i.test(ua)
          ? 'iOS'
          : /Macintosh/i.test(ua)
            ? 'macOS'
            : /Linux/i.test(ua)
              ? 'Linux'
              : '未知';
  const type: DeviceInfo['type'] = /curl|wget|python|bot|spider/i.test(ua)
    ? 'script'
    : /iPad|Tablet/i.test(ua)
      ? 'tablet'
      : /Mobi|Android|iPhone|HarmonyOS|MicroMessenger/i.test(ua)
        ? 'mobile'
        : ua
          ? 'desktop'
          : 'unknown';
  return {
    browser,
    os,
    type,
    userAgent: ua,
    language: clean(request.headers.get('accept-language'), 100),
  };
}

export function normalizeIp(value: string): string {
  const trimmed = value.trim();
  const mappedV4 = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(trimmed);
  const candidate = mappedV4 ? mappedV4[1]! : trimmed;
  if (
    /^(\d{1,3}\.){3}\d{1,3}$/.test(candidate) &&
    candidate.split('.').every((v) => Number(v) <= 255 && String(Number(v)) === v)
  ) {
    return candidate;
  }
  if (/^[a-f\d:]+$/i.test(candidate) && candidate.includes(':')) {
    try {
      return new URL(`http://[${candidate}]/`).hostname.slice(1, -1);
    } catch {
      /* Not an IPv6 literal. */
    }
  }
  throw new CloudSecurityError('无效的 IP 地址');
}

function parseCloudFrontViewerIp(rawHeader: string | null): string | null {
  if (!rawHeader) return null;
  const trimmed = rawHeader.trim();
  if (!trimmed || trimmed.length > 96) return null;
  // Format: "203.0.113.10:54321" or "[2001:db8::1]:54321" or "2001:db8::1:54321"
  let hostPart = trimmed;
  const v4Match = /^(\d{1,3}(?:\.\d{1,3}){3})(?::\d{1,5})?$/.exec(trimmed);
  if (v4Match) {
    hostPart = v4Match[1]!;
  } else {
    const bracketV6 = /^\[([a-f\d:]+)\](?::\d{1,5})?$/i.exec(trimmed);
    if (bracketV6) {
      hostPart = bracketV6[1]!;
    } else if (trimmed.includes(':')) {
      const lastColon = trimmed.lastIndexOf(':');
      const maybePort = trimmed.slice(lastColon + 1);
      if (/^\d{1,5}$/.test(maybePort) && trimmed.slice(0, lastColon).includes(':')) {
        hostPart = trimmed.slice(0, lastColon);
      }
    }
  }
  try {
    return normalizeIp(hostPart);
  } catch {
    return null;
  }
}

export async function resolveClientAddress(
  request: Request,
  env?: Pick<AppBindings, 'CLOUDFRONT_ORIGIN_VERIFY'>,
): Promise<{
  address: string;
  addressSource: 'signed-proxy' | 'cloudfront-viewer' | 'cloudfront-shared-egress';
  isSharedMirrorEgress: boolean;
}> {
  const cfIp = normalizeIp(request.headers.get('CF-Connecting-IP') || '127.0.0.1');
  if (await hasVerifiedMirrorProxy(request, env)) {
    const viewerIp = parseCloudFrontViewerIp(request.headers.get('CloudFront-Viewer-Address') || '');
    if (viewerIp) {
      return { address: viewerIp, addressSource: 'cloudfront-viewer', isSharedMirrorEgress: false };
    }
    return { address: cfIp, addressSource: 'cloudfront-shared-egress', isSharedMirrorEgress: true };
  }
  return {
    address: cfIp,
    addressSource: 'signed-proxy',
    isSharedMirrorEgress: false,
  };
}

export function clientAddress(request: Request): string {
  // Cloudflare overwrites CF-Connecting-IP at the edge; never trust X-Forwarded-For.
  return normalizeIp(request.headers.get('CF-Connecting-IP') || '127.0.0.1');
}

function publicIp(address: string): boolean {
  if (address.includes('.')) {
    const [a, b, c] = address.split('.').map(Number);
    return !(
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 &&
        (b === 168 ||
          (b === 0 && (c === 0 || c === 2)) ||
          (b === 31 && c === 196) ||
          (b === 52 && c === 193) ||
          (b === 88 && c === 99) ||
          (b === 175 && c === 48))) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113)
    );
  }
  const [left, right] = address.split('::');
  const head = left ? left.split(':') : [];
  const tail = right ? right.split(':') : [];
  const groups =
    right === undefined
      ? head
      : [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail];
  const value = BigInt('0x' + groups.map((v) => v.padStart(4, '0')).join(''));
  const prefix = (base: string, bits: number) =>
    value >> BigInt(128 - bits) === BigInt(base) >> BigInt(128 - bits);
  return (
    prefix('0x20000000000000000000000000000000', 3) &&
    !prefix('0x20010000000000000000000000000000', 23) &&
    !prefix('0x20010db8000000000000000000000000', 32) &&
    !prefix('0x20020000000000000000000000000000', 16) &&
    !prefix('0x3fff0000000000000000000000000000', 20)
  );
}

function asObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new CloudSecurityError('请求内容必须是对象');
  }
  return value as Record<string, unknown>;
}

export async function readBoundedJson(
  request: Request,
  maxBytes = 16384,
): Promise<Record<string, unknown>> {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    throw new CloudSecurityError('请求必须使用 JSON', 415);
  }
  if (Number(request.headers.get('content-length') || 0) > maxBytes) {
    throw new CloudSecurityError('请求内容过大', 413);
  }
  const reader = request.body?.getReader();
  if (!reader) throw new CloudSecurityError('缺少请求内容');
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxBytes) {
        await reader.cancel();
        throw new CloudSecurityError('请求内容过大', 413);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return asObject(JSON.parse(new TextDecoder().decode(bytes)));
  } catch (error) {
    if (error instanceof CloudSecurityError) throw error;
    throw new CloudSecurityError('无效的 JSON 请求');
  }
}

export function noteSecurityEvent(
  ctx: CloudContext,
  kind: SecurityEvent['kind'],
  reason: string,
): void {
  const entry = metadata.get(ctx) || { reasons: [] };
  entry.kind = kind;
  entry.reasons.push(reason);
  metadata.set(ctx, entry);
}

function deny(ctx: CloudContext, message: string, status = 403): never {
  noteSecurityEvent(ctx, 'blocked', message);
  throw new CloudSecurityError(message, status);
}

const LIMIT_AUTH_ESCAPE_PATHS = new Set([
  '/api/security/auth',
  '/api/account/me',
  '/api/account/login',
  '/api/account/passkeys/login/options',
  '/api/account/passkeys/login/verify',
  '/api/account/bootstrap-admin',
]);
const LIMIT_TELEMETRY_PATHS = new Set(['/api/logs/ingest', '/api/security/visit', '/api/performance/sample']);
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function isAdminApiPath(path: string): boolean {
  if (path === '/api/admin' || path.startsWith('/api/admin/') || path.startsWith('/api/gdrive/admin/')) return true;
  if (path === '/api/security') return true;
  return (
    path.startsWith('/api/security/') && path !== '/api/security/auth' && path !== '/api/security/visit'
  );
}

/**
 * Admin-defined custom limits (stored under security_settings.limits). Admin sessions are always
 * exempt from agent/UA/country/rate rules so the owner can never be locked out by them; the
 * admin CIDR allow-list is the only rule that also constrains admins (guarded at save time).
 */
async function enforceSiteLimits(
  request: Request,
  env: Pick<AppBindings, 'DB'>,
  ctx: CloudContext,
  limits: SiteSecurityLimits,
  info: { path: string; method: string; addressSource: string; isSharedMirrorEgress: boolean },
): Promise<void> {
  const { path, method } = info;
  if (path === '/api/vps/agent/sync') return;
  if (
    limits.adminAllowedCidrs.length > 0 &&
    isAdminApiPath(path) &&
    !ipInCidrs(ctx.address, limits.adminAllowedCidrs)
  ) {
    deny(ctx, '管理接口仅允许白名单 IP 访问', 403);
  }
  if (ctx.isAdmin) return;

  if (!LIMIT_AUTH_ESCAPE_PATHS.has(path)) {
    if (limits.blockedUserAgents.length > 0) {
      const ua = (request.headers.get('user-agent') || '').toLowerCase();
      if (limits.blockedUserAgents.some((token) => ua.includes(token.toLowerCase()))) {
        deny(ctx, '客户端已被限制', 403);
      }
    }
    // Via the VPS mirror Cloudflare only sees the VPS egress, so geo rules apply to direct traffic only.
    if (limits.blockedCountries.length > 0 && info.addressSource === 'signed-proxy') {
      const country = (request as Request & { cf?: { country?: string } }).cf?.country;
      if (typeof country === 'string' && limits.blockedCountries.includes(country.toUpperCase())) {
        deny(ctx, '所在地区的访问已被限制', 403);
      }
    }
  }

  if (limits.mutationsPerMinute > 0 && MUTATING_METHODS.has(method) && !LIMIT_TELEMETRY_PATHS.has(path)) {
    const visitorExceeded = await countRateLimit(
      env,
      `mutation:visitor:${ctx.visitorId}`,
      60_000,
      limits.mutationsPerMinute,
    );
    const ipExceeded = info.isSharedMirrorEgress
      ? false
      : await countRateLimit(env, `mutation:ip:${ctx.address}`, 60_000, limits.mutationsPerMinute * 3);
    if (visitorExceeded || ipExceeded) {
      deny(ctx, '写入请求过于频繁，请稍后再试', 429);
    }
  }
}

const getSetting = (env: Pick<AppBindings, 'DB'>, key: string) =>
  env.DB.prepare('SELECT value FROM security_settings WHERE key=?').bind(key).first<string>('value');

export async function countRateLimit(
  env: Pick<AppBindings, 'DB'>,
  key: string,
  durationMs: number,
  maximum: number,
): Promise<boolean> {
  const now = Date.now();
  const count = await env.DB.prepare(
    `INSERT INTO security_limits(key,start,count) VALUES (?,?,1)
     ON CONFLICT(key) DO UPDATE SET
       start = CASE WHEN start<=? THEN excluded.start ELSE start END,
       count = CASE WHEN start<=? THEN 1 ELSE count+1 END
     RETURNING count`,
  )
    .bind(key, now, now - durationMs, now - durationMs)
    .first<number>('count');
  return Number(count) > maximum;
}

type JoinedUserSessionRow = {
  session_id: string;
  session_last_seen: number;
  id: string;
  username: string;
  display_name: string;
  avatar_preset: string;
  bio: string;
  role: 'user' | 'admin';
  status: 'active' | 'banned';
  last_login_at: number | null;
  created_at: number;
  updated_at: number;
};

const publicMirrorRequests = new WeakSet<CloudContext>();
export const allowsMirrorCache = (ctx: CloudContext) => publicMirrorRequests.has(ctx);

export async function beginCloudRequest(request: Request, env: AppBindings, batchQuota = false): Promise<CloudContext> {
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) {
    throw new CloudSecurityError('服务尚未完成安全配置', 503);
  }
  const https = isHttpsRequest(request);
  const resolvedAddr = await resolveClientAddress(request, env);
  const address = resolvedAddr.address;
  const isSharedMirrorEgress = resolvedAddr.isSharedMirrorEgress;

  const [raw, signature] = cookieValue(request, 'travel_visitor').split('.');
  const validVisitor =
    /^[a-f0-9]{64}$/.test(raw || '') &&
    /^[a-f0-9]{64}$/.test(signature || '') &&
    (await timingSafeEqualText(signature, await hmacHex(env.SESSION_SECRET, `visitor:${raw}`)));
  const visitorRaw = validVisitor ? raw : randomHex();
  const visitorId = await digestHex(visitorRaw);

  const token = cookieValue(request, 'travel_session');
  const hasSessionToken = /^[a-f0-9]{64}$/.test(token);
  const userToken = cookieValue(request, USER_SESSION_COOKIE_NAME);
  const hasUserSessionToken = /^[a-f0-9]{64}$/.test(userToken);
  const now = Date.now();
  const limitWindowCutoff = now - 60_000;
  const reqUrlForMode = new URL(request.url);
  const reqMethodUpper = request.method.toUpperCase();
  const isStaticMediaOrTileRead =
    (reqMethodUpper === 'GET' || reqMethodUpper === 'HEAD') &&
    (reqUrlForMode.pathname.startsWith('/api/files/') ||
      reqUrlForMode.pathname.startsWith('/api/atlas/tiles/') ||
      reqUrlForMode.pathname.startsWith('/api/vault/download/') ||
      (reqUrlForMode.pathname.startsWith('/api/gdrive/tickets/') &&
        (reqUrlForMode.pathname.endsWith('/download') ||
          reqUrlForMode.pathname.endsWith('/preview'))));
  const rateKeyPrefix = isStaticMediaOrTileRead ? 'media' : 'request';
  const mediaMissVisitorKey = `media:miss:visitor:${visitorId}`;
  const mediaMissIpKey = `media:miss:ip:${address}`;

  const settingsStmt = env.DB.prepare(
    "SELECT key, value FROM security_settings WHERE key IN ('password', 'policy', 'limits')",
  );
  const blocksStmt = isSharedMirrorEgress
    ? env.DB.prepare("SELECT id FROM security_blocks WHERE type='visitor' AND value=? LIMIT 1").bind(
        visitorId,
      )
    : env.DB.prepare(
        "SELECT id FROM security_blocks WHERE (type='visitor' AND value=?) OR (type='ip' AND value=?) LIMIT 1",
      ).bind(visitorId, address);
  const visitorLimitStmt = env.DB.prepare(
    `INSERT INTO security_limits(key,start,count) VALUES (?,?,1)
     ON CONFLICT(key) DO UPDATE SET
       start = CASE WHEN start<=? THEN excluded.start ELSE start END,
       count = CASE WHEN start<=? THEN 1 ELSE count+1 END
     RETURNING count`,
  ).bind(`${rateKeyPrefix}:visitor:${visitorId}`, now, limitWindowCutoff, limitWindowCutoff);
  const ipLimitStmt = env.DB.prepare(
    `INSERT INTO security_limits(key,start,count) VALUES (?,?,1)
     ON CONFLICT(key) DO UPDATE SET
       start = CASE WHEN start<=? THEN excluded.start ELSE start END,
       count = CASE WHEN start<=? THEN 1 ELSE count+1 END
     RETURNING count`,
  ).bind(`${rateKeyPrefix}:ip:${address}`, now, limitWindowCutoff, limitWindowCutoff);
  const mediaMissCheckStmt = env.DB.prepare(
    'SELECT key, count FROM security_limits WHERE key IN (?, ?) AND start > ?',
  ).bind(mediaMissVisitorKey, mediaMissIpKey, now - MEDIA_MISS_WINDOW_MS);

  let password: string | null = null;
  let storedPolicy: string | null = null;
  let storedLimits: string | null = null;
  let sessionRow: { id: string } | null = null;
  let userSessionRow: JoinedUserSessionRow | null = null;
  let preloadedBlock: { id: string } | null = null;
  let preloadedVisitorCount: number | null = null;
  let preloadedIpCount: number | null = null;
  let preloadedMediaMissVisitorCount = 0;
  let preloadedMediaMissIpCount = 0;

  const [tokenHash, userTokenHash] = await Promise.all([
    hasSessionToken ? digestHex(token) : Promise.resolve(null),
    hasUserSessionToken ? digestHex(userToken) : Promise.resolve(null),
  ]);

  const batchStmts: D1PreparedStatement[] = [settingsStmt];
  let sessionIdx = -1;
  let blocksIdx = -1;
  let visitorLimitIdx = -1;
  let ipLimitIdx = -1;
  let mediaMissIdx = -1;
  let userSessionIdx = -1;

  if (tokenHash) {
    sessionIdx = batchStmts.length;
    batchStmts.push(
      env.DB.prepare(
        'SELECT id FROM security_sessions WHERE token_hash=? AND expires_at>? AND last_seen>?',
      ).bind(tokenHash, now, now - IDLE_MS),
    );
  } else {
    blocksIdx = batchStmts.length;
    batchStmts.push(blocksStmt);
    visitorLimitIdx = batchStmts.length;
    batchStmts.push(visitorLimitStmt);
    ipLimitIdx = batchStmts.length;
    batchStmts.push(ipLimitStmt);
    if (isStaticMediaOrTileRead) {
      mediaMissIdx = batchStmts.length;
      batchStmts.push(mediaMissCheckStmt);
    }
  }

  if (userTokenHash) {
    userSessionIdx = batchStmts.length;
    batchStmts.push(
      env.DB.prepare(
        `SELECT s.id AS session_id, s.last_seen AS session_last_seen,
                u.id, u.username, u.display_name, u.avatar_preset, u.bio,
                u.role, u.status, u.last_login_at, u.created_at, u.updated_at
         FROM user_sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash=? AND s.expires_at>? AND s.last_seen>?
         LIMIT 1`,
      ).bind(userTokenHash, now, now - USER_SESSION_IDLE_MS),
    );
  }

  const mirrorCandidate = resolvedAddr.addressSource === 'cloudfront-viewer' &&
    reqMethodUpper === 'GET' && !reqUrlForMode.search && !hasSessionToken && !userToken &&
    !request.headers.has('authorization') &&
    ['/api/home', '/api/projects'].includes(reqUrlForMode.pathname);
  if (mirrorCandidate) batchStmts.push(env.DB.prepare('SELECT 1 FROM security_blocks LIMIT 1'));
  const batchResults = batchQuota ? await batchWithRequestLimit(env.DB, batchStmts) : await env.DB.batch(batchStmts);
  const settingsRes = batchResults[0];
  for (const row of (settingsRes?.results ?? []) as Array<{ key: string; value: string }>) {
    if (row.key === 'password') password = row.value;
    else if (row.key === 'policy') storedPolicy = row.value;
    else if (row.key === 'limits') storedLimits = row.value;
  }

  if (sessionIdx >= 0) {
    sessionRow = ((batchResults[sessionIdx]?.results ?? [])[0] as { id: string } | undefined) ?? null;
  } else {
    preloadedBlock =
      ((batchResults[blocksIdx]?.results ?? [])[0] as { id: string } | undefined) ?? null;
    preloadedVisitorCount = Number(
      ((batchResults[visitorLimitIdx]?.results ?? [])[0] as { count?: number } | undefined)?.count ?? 0,
    );
    preloadedIpCount = Number(
      ((batchResults[ipLimitIdx]?.results ?? [])[0] as { count?: number } | undefined)?.count ?? 0,
    );
    if (mediaMissIdx >= 0) {
      for (const row of (batchResults[mediaMissIdx]?.results ?? []) as Array<{
        key: string;
        count?: number;
      }>) {
        if (row.key === mediaMissVisitorKey) preloadedMediaMissVisitorCount = Number(row.count ?? 0);
        else if (row.key === mediaMissIpKey) preloadedMediaMissIpCount = Number(row.count ?? 0);
      }
    }
  }

  if (userSessionIdx >= 0) {
    userSessionRow =
      ((batchResults[userSessionIdx]?.results ?? [])[0] as JoinedUserSessionRow | undefined) ?? null;
  }

  const ctx: CloudContext = {
    configured: !!password,
    authenticated: false,
    sessionId: null,
    csrfToken: null,
    visitorId,
    address,
    policy: { ...DEFAULT_POLICY, ...(storedPolicy ? JSON.parse(storedPolicy) : {}) },
    cookies: [],
    user: null,
    userSessionId: null,
    isAdmin: false,
    isSharedMirrorEgress,
  };
  metadata.set(ctx, {
    reasons: [],
    addressSource: resolvedAddr.addressSource,
    isSharedMirrorEgress,
  });
  if (mirrorCandidate && batchResults.at(-1)?.results.length === 0) {
    const limits = parseStoredSiteLimits(storedLimits ?? null);
    if (!limits.blockedUserAgents.length && !limits.blockedCountries.length) publicMirrorRequests.add(ctx);
  }

  if (!validVisitor) {
    ctx.cookies.push(
      formatCookie(
        'travel_visitor',
        `${visitorRaw}.${await hmacHex(env.SESSION_SECRET, `visitor:${visitorRaw}`)}`,
        90 * 86400,
        https,
      ),
    );
  }

  const isPassivePoll =
    reqMethodUpper === 'GET' &&
    (reqUrlForMode.pathname === '/api/security/auth' ||
      reqUrlForMode.pathname === '/api/account/me' ||
      reqUrlForMode.pathname === '/api/gdrive/accel-config' ||
      (reqUrlForMode.pathname === '/api/admin/cloudflare/status' &&
        reqUrlForMode.searchParams.get('poll') === '1'));

  if (userSessionRow) {
    if (userSessionRow.status === 'banned') {
      ctx.cookies.push(formatCookie(USER_SESSION_COOKIE_NAME, '', 0, https));
    } else if (userSessionRow.status === 'active') {
      ctx.user = {
        id: userSessionRow.id,
        username: userSessionRow.username,
        displayName: userSessionRow.display_name,
        avatarPreset: isAvatarPreset(userSessionRow.avatar_preset)
          ? userSessionRow.avatar_preset
          : 'orbit',
        bio: userSessionRow.bio || '',
        role: userSessionRow.role === 'admin' ? 'admin' : 'user',
        status: 'active',
        lastLoginAt: userSessionRow.last_login_at ? iso(Number(userSessionRow.last_login_at)) : null,
        createdAt: iso(Number(userSessionRow.created_at)),
        updatedAt: iso(Number(userSessionRow.updated_at)),
      };
      ctx.userSessionId = userSessionRow.session_id;
      if (ctx.user.role === 'admin') {
        ctx.authenticated = true;
        ctx.isAdmin = true;
      }
    }
  }

  if (ctx.configured && sessionRow) {
    ctx.authenticated = true;
    ctx.isAdmin = true;
    ctx.sessionId = sessionRow.id;
  }

  if (ctx.sessionId || ctx.userSessionId) {
    ctx.csrfToken = await hmacHex(env.SESSION_SECRET, `csrf:${ctx.sessionId || ctx.userSessionId}`);
  }

  const touchUpdates: D1PreparedStatement[] = [];
  if (ctx.configured && sessionRow && !isPassivePoll) {
    touchUpdates.push(
      env.DB.prepare('UPDATE security_sessions SET last_seen=? WHERE id=?').bind(now, sessionRow.id),
    );
  }
  if (
    ctx.userSessionId &&
    userSessionRow &&
    !isPassivePoll &&
    !isStaticMediaOrTileRead &&
    now - Number(userSessionRow.session_last_seen) > USER_LAST_SEEN_DEBOUNCE_MS
  ) {
    touchUpdates.push(
      env.DB.prepare('UPDATE user_sessions SET last_seen=?, expires_at=? WHERE id=?').bind(
        now,
        now + USER_SESSION_MS,
        ctx.userSessionId,
      ),
    );
  }
  if (touchUpdates.length === 1) {
    await touchUpdates[0]!.run();
  } else if (touchUpdates.length > 1) {
    await env.DB.batch(touchUpdates);
  }

  try {
    if (!ctx.authenticated) {
      let blocked: { id: string } | null = preloadedBlock;
      let visitorCount = preloadedVisitorCount;
      let ipCount = preloadedIpCount;
      let mediaMissVisitorCount = preloadedMediaMissVisitorCount;
      let mediaMissIpCount = preloadedMediaMissIpCount;

      if (hasSessionToken) {
        const fallbackStmts = isStaticMediaOrTileRead
          ? [blocksStmt, visitorLimitStmt, ipLimitStmt, mediaMissCheckStmt]
          : [blocksStmt, visitorLimitStmt, ipLimitStmt];
        const fallbackRes = await env.DB.batch(fallbackStmts);
        const [blocksRes, visitorLimitRes, ipLimitRes, mediaMissRes] = fallbackRes;
        blocked = ((blocksRes?.results ?? [])[0] as { id: string } | undefined) ?? null;
        visitorCount = Number(
          ((visitorLimitRes?.results ?? [])[0] as { count?: number } | undefined)?.count ?? 0,
        );
        ipCount = Number(
          ((ipLimitRes?.results ?? [])[0] as { count?: number } | undefined)?.count ?? 0,
        );
        if (mediaMissRes) {
          for (const row of (mediaMissRes.results ?? []) as Array<{ key: string; count?: number }>) {
            if (row.key === mediaMissVisitorKey) mediaMissVisitorCount = Number(row.count ?? 0);
            else if (row.key === mediaMissIpKey) mediaMissIpCount = Number(row.count ?? 0);
          }
        }
      }

      if (blocked) deny(ctx, '此访问已被限制');

      if (
        isStaticMediaOrTileRead &&
        (mediaMissVisitorCount >= MEDIA_MISS_VISITOR_MAX ||
          (!isSharedMirrorEgress && mediaMissIpCount >= MEDIA_MISS_IP_MAX))
      ) {
        deny(ctx, '媒体访问异常频繁，请稍后再试', 429);
      }

      const visitorLimitMax = isStaticMediaOrTileRead
        ? Math.max(600, ctx.policy.requestsPerMinute * 4)
        : ctx.policy.requestsPerMinute;
      const ipLimitMax = isStaticMediaOrTileRead
        ? Math.max(1200, ctx.policy.requestsPerMinute * 8)
        : ctx.policy.requestsPerMinute * 3;
      if (
        Number(visitorCount) > visitorLimitMax ||
        (!isSharedMirrorEgress && Number(ipCount) > ipLimitMax)
      ) {
        deny(ctx, '请求过于频繁，请稍后再试', 429);
      }
    }

    if (storedLimits) {
      await enforceSiteLimits(request, env, ctx, parseStoredSiteLimits(storedLimits), {
        path: reqUrlForMode.pathname,
        method: reqMethodUpper,
        addressSource: resolvedAddr.addressSource,
        isSharedMirrorEgress,
      });
    }
  } catch (error) {
    if (error instanceof CloudSecurityError) {
      await finishCloudResponse(request, env, ctx, new Response(null, { status: error.status }));
    }
    throw error;
  }

  return ctx;
}

export function requireCloudUser(ctx: CloudContext): AccountSessionUser {
  if (!ctx.user) {
    deny(ctx, '请先登录账号', 401);
  }
  if (ctx.user.status === 'banned') {
    deny(ctx, '该账号已被停用', 403);
  }
  return ctx.user;
}

export function requireCloudAdmin(ctx: CloudContext): void {
  const hasAdminUser =
    ctx.isAdmin && Boolean(ctx.user && ctx.user.role === 'admin' && ctx.userSessionId);
  const hasLegacyAdmin = ctx.configured && ctx.authenticated && Boolean(ctx.sessionId);
  if (!hasAdminUser && !hasLegacyAdmin) {
    deny(
      ctx,
      ctx.configured ? '请先登录管理后台' : '请先通过安全初始化入口设置管理口令',
      401,
    );
  }
}

const PUBLIC_MUTATION_PATHS = new Set([
  '/api/account/register',
  '/api/account/login',
  '/api/account/recover',
  '/api/account/passkeys/login/options',
  '/api/account/passkeys/login/verify',
  '/api/clipboard',
  '/api/vault/redeem',
  '/api/vault/shares/redeem',
  '/api/gdrive/redeem',
  '/api/logs/ingest',
  '/api/security/visit',
  '/api/vps/agent/sync',
  '/api/performance/sample',
]);

export async function verifySetupGrant(request: Request, env: AppBindings, ctx: CloudContext) {
  const suppliedToken = request.headers.get('x-travel-setup-token');
  const cookie = cookieValue(request, 'travel_setup');
  const [expiry, signature] = cookie.split('.');
  const ttl = Number(expiry) - Date.now();
  const expected = env.SETUP_TOKEN || '';
  return expected.length >= 32 && (suppliedToken
    ? await timingSafeEqualText(suppliedToken, expected)
    : /^\d{13}\.[a-f0-9]{64}$/.test(cookie) && ttl > 0 && ttl <= 600_000 &&
      await timingSafeEqualText(signature, await hmacHex(expected, `setup-cookie:${ctx.visitorId}:${expiry}`)));
}

export async function authorizeCloudMutation(request: Request, ctx: CloudContext): Promise<void> {
  if (['GET', 'HEAD', 'OPTIONS'].includes(request.method.toUpperCase())) return;
  let sameOrigin = false;
  let pathname = '';
  try {
    const reqUrl = new URL(request.url);
    pathname = reqUrl.pathname;
    const reqOrigin = new URL(request.headers.get('origin') || '').origin.toLowerCase();
    sameOrigin =
      reqOrigin === reqUrl.origin.toLowerCase() || TRUSTED_MIRROR_ORIGIN_SET.has(reqOrigin);
  } catch {
    /* Missing or invalid origin. */
  }
  if (!sameOrigin) deny(ctx, '请求来源校验失败');
  const hasActiveSession = ctx.authenticated || Boolean(ctx.user && ctx.userSessionId);
  const skipCsrf =
    PUBLIC_MUTATION_PATHS.has(pathname) ||
    ((pathname === '/api/security/auth' || pathname === '/api/account/bootstrap-admin') &&
      !ctx.authenticated);
  if (hasActiveSession && !skipCsrf) {
    const suppliedCsrf = request.headers.get('x-travel-csrf') || '';
    if (!ctx.csrfToken || !(await timingSafeEqualText(suppliedCsrf, ctx.csrfToken))) {
      noteSecurityEvent(ctx, 'blocked', '安全校验失败，请刷新后重试');
      throw new CloudSecurityError('安全校验失败，请刷新后重试', 403, 'CSRF_INVALID', {
        'X-Travel-Csrf-Error': '1',
      });
    }
  }
}

const authStatus = (ctx: CloudContext): AuthStatus => ({
  configured: ctx.configured,
  authenticated: ctx.authenticated,
  sessionId: ctx.sessionId,
  csrfToken: ctx.csrfToken,
  user: ctx.user,
  isAdmin: ctx.isAdmin,
  hasLegacyPassword: ctx.configured,
});

function passwordValue(value: unknown, isNew: boolean): string {
  if (typeof value !== 'string' || value.length > 256 || value.length < (isNew ? 8 : 1)) {
    throw new CloudSecurityError(isNew ? '口令长度需为 8～256 个字符' : '请输入口令');
  }
  return value;
}

async function derivePasswordDigest(
  password: string,
  salt: string,
  secret: string,
): Promise<string> {
  const peppered = await hmacHex(secret, `password:${password}`);
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(peppered),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  return hex(
    await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt: encoder.encode(salt), iterations: 100000 },
      key,
      256,
    ),
  );
}

export async function hashPasswordRecord(password: string, secret: string): Promise<string> {
  const salt = randomHex();
  return JSON.stringify({
    algorithm: 'pbkdf2-sha256-v1',
    iterations: 100000,
    salt,
    digest: await derivePasswordDigest(password, salt, secret),
  });
}

export async function verifyPasswordRecord(
  password: string,
  storedJson: string,
  secret: string,
): Promise<boolean> {
  try {
    const encoded = JSON.parse(storedJson) as {
      algorithm?: string;
      salt?: string;
      digest?: string;
    };
    if (
      !encoded ||
      encoded.algorithm !== 'pbkdf2-sha256-v1' ||
      typeof encoded.salt !== 'string' ||
      typeof encoded.digest !== 'string'
    ) {
      return false;
    }
    const computed = await derivePasswordDigest(password, encoded.salt, secret);
    return timingSafeEqualText(computed, encoded.digest);
  } catch {
    return false;
  }
}

async function handleAuthAction(
  request: Request,
  env: AppBindings,
  ctx: CloudContext,
  value: Record<string, unknown>,
): Promise<AuthStatus> {
  noteSecurityEvent(ctx, 'auth', '管理身份验证');
  const https = isHttpsRequest(request);
  const action = value.action === 'change' ? 'password' : value.action;
  if (!['setup', 'login', 'logout', 'password'].includes(String(action))) {
    throw new CloudSecurityError('无效的登录操作');
  }
  if (action === 'logout' || action === 'password') requireCloudAdmin(ctx);

  if (action === 'logout') {
    if (ctx.sessionId) {
      await env.DB.prepare('DELETE FROM security_sessions WHERE id=?').bind(ctx.sessionId).run();
    }
    ctx.sessionId = null;
    if (!ctx.user || ctx.user.role !== 'admin') {
      ctx.authenticated = false;
      ctx.isAdmin = false;
      ctx.csrfToken = ctx.userSessionId
        ? await hmacHex(env.SESSION_SECRET, `csrf:${ctx.userSessionId}`)
        : null;
    } else {
      ctx.csrfToken = ctx.userSessionId
        ? await hmacHex(env.SESSION_SECRET, `csrf:${ctx.userSessionId}`)
        : null;
    }
    ctx.cookies.push(formatCookie('travel_session', '', 0, https));
    return authStatus(ctx);
  }

  const limits = await Promise.all([
    countRateLimit(env, `login:visitor:${ctx.visitorId}`, 15 * 60_000, 5),
    countRateLimit(env, `login:ip:${ctx.address}`, 15 * 60_000, 5),
  ]);
  if (limits.some(Boolean)) {
    throw new CloudSecurityError('登录尝试过于频繁，请 15 分钟后重试', 429);
  }

  if (action === 'setup') {
    if (ctx.configured) throw new CloudSecurityError('管理口令已经设置', 409);
    const valid = await verifySetupGrant(request, env, ctx);
    if (!valid) {
      throw new CloudSecurityError('初始化入口无效，请使用部署时生成的安全链接', 403);
    }
  } else if (!ctx.configured) {
    throw new CloudSecurityError('请先设置管理口令', 409);
  }

  const suppliedPassword = passwordValue(
    action === 'password' ? value.oldPassword : value.password,
    action === 'setup',
  );
  const newPassword =
    action === 'password' ? passwordValue(value.newPassword, true) : suppliedPassword;

  const stored = await getSetting(env, 'password');
  if (action !== 'setup') {
    const valid = stored ? await verifyPasswordRecord(suppliedPassword, stored, env.SESSION_SECRET) : false;
    if (!valid) throw new CloudSecurityError('口令错误', 401);
  }

  let nextPassword = stored ?? '';
  if (action !== 'login') {
    nextPassword = await hashPasswordRecord(newPassword, env.SESSION_SECRET);
  }

  const sessionId = crypto.randomUUID();
  const token = randomHex();
  const now = Date.now();
  const statements: D1PreparedStatement[] = [];

  if (action === 'setup') {
    statements.push(
      env.DB.prepare("INSERT OR IGNORE INTO security_settings(key,value) VALUES ('password',?)").bind(
        nextPassword,
      ),
    );
  }
  if (action === 'password') {
    statements.push(
      env.DB.prepare("UPDATE security_settings SET value=? WHERE key='password' AND value=?").bind(
        nextPassword,
        stored,
      ),
    );
  }
  if (action !== 'login') {
    statements.push(
      env.DB.prepare(
        "DELETE FROM security_sessions WHERE EXISTS (SELECT 1 FROM security_settings WHERE key='password' AND value=?)",
      ).bind(nextPassword),
    );
  }
  statements.push(
    env.DB.prepare(
      `INSERT INTO security_sessions(id,token_hash,visitor_id,created_at,last_seen,expires_at,address,device)
       SELECT ?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM security_settings WHERE key='password' AND value=?)`,
    ).bind(
      sessionId,
      await digestHex(token),
      ctx.visitorId,
      now,
      now,
      now + SESSION_MS,
      ctx.address,
      JSON.stringify(parseDevice(request)),
      nextPassword,
    ),
  );

  const results = await env.DB.batch(statements);
  if (!results[results.length - 1]?.meta.changes) {
    throw new CloudSecurityError(
      action === 'setup' ? '管理口令已经设置' : '口令已改变，请重新登录',
      409,
    );
  }

  await env.DB.batch([
    env.DB.prepare('DELETE FROM security_limits WHERE key=? OR key=?').bind(
      `login:visitor:${ctx.visitorId}`,
      `login:ip:${ctx.address}`,
    ),
    env.DB.prepare(
      'DELETE FROM security_sessions WHERE id NOT IN (SELECT id FROM security_sessions ORDER BY created_at DESC,rowid DESC LIMIT 20)',
    ),
  ]);

  ctx.configured = true;
  ctx.authenticated = true;
  ctx.isAdmin = true;
  ctx.sessionId = sessionId;
  ctx.csrfToken = await hmacHex(env.SESSION_SECRET, `csrf:${sessionId}`);
  ctx.cookies.push(formatCookie('travel_session', token, SESSION_MS / 1000, https));
  if (action === 'setup') ctx.cookies.push(formatCookie('travel_setup', '', 0, https));
  return authStatus(ctx);
}

type VisitorRow = {
  id: string;
  first_seen: number;
  last_seen: number;
  address: string;
  address_source: 'signed-proxy';
  device: string;
  authenticated: number;
  client_info: string | null;
  requests: number;
  denied: number;
  reasons: string;
};

async function summaries(env: AppBindings, visitorId?: string): Promise<VisitorSummary[]> {
  const query = `SELECT v.*,count(e.id) requests,coalesce(sum(CASE WHEN e.status>=400 THEN 1 ELSE 0 END),0) denied,json_group_array(json_extract(e.data,'$.reasons')) reasons FROM security_visitors v LEFT JOIN security_events e ON e.visitor_id=v.id ${visitorId ? 'WHERE v.id=?' : ''} GROUP BY v.id ORDER BY v.last_seen DESC LIMIT 80`;
  const statement = env.DB.prepare(query);
  const rows = await (visitorId ? statement.bind(visitorId) : statement).all<VisitorRow>();
  const blocks = (
    await env.DB.prepare('SELECT type,value FROM security_blocks').all<{
      type: string;
      value: string;
    }>()
  ).results;

  return rows.results.map((row) => ({
    id: row.id,
    firstSeen: iso(row.first_seen),
    lastSeen: iso(row.last_seen),
    address: row.address,
    addressSource: row.address_source,
    device: JSON.parse(row.device) as DeviceInfo,
    requests: Number(row.requests),
    denied: Number(row.denied),
    reasons: [
      ...new Set(
        (JSON.parse(row.reasons) as unknown[]).flat().filter((v): v is string => typeof v === 'string'),
      ),
    ].slice(0, 12),
    blocked: blocks.some((b) => (b.type === 'visitor' ? b.value === row.id : b.value === row.address)),
    authenticated: !!row.authenticated,
    clientInfo: row.client_info ? (JSON.parse(row.client_info) as VisitorSummary['clientInfo']) : null,
  }));
}

async function securitySnapshot(
  env: AppBindings,
  ctx: CloudContext,
  request: Request,
): Promise<SecuritySnapshot> {
  const now = Date.now();
  const url = new URL(request.url);
  const rawType = (url.searchParams.get('type') || '').trim();
  const allowedTypes = new Set(['access', 'auth', 'blocked', 'policy', 'visit']);
  const filterType = allowedTypes.has(rawType) ? rawType : null;
  const rawQuery = (url.searchParams.get('q') || '').trim().slice(0, 120);
  const limitParam = Number(url.searchParams.get('limit'));
  const offsetParam = Number(url.searchParams.get('offset'));
  const eventsLimit = Number.isFinite(limitParam) && limitParam > 0
    ? Math.min(200, Math.max(1, Math.floor(limitParam)))
    : 50;
  const eventsOffset = Number.isFinite(offsetParam) && offsetParam >= 0
    ? Math.min(5000, Math.floor(offsetParam))
    : 0;

  const whereClauses: string[] = [];
  const bindValues: (string | number)[] = [];
  if (filterType) {
    whereClauses.push('kind = ?');
    bindValues.push(filterType);
  }
  if (rawQuery) {
    const escaped = rawQuery.replace(/[\\%_]/g, (m) => `\\${m}`);
    const likePattern = `%${escaped}%`;
    whereClauses.push("(data LIKE ? ESCAPE '\\' OR visitor_id LIKE ? ESCAPE '\\')");
    bindValues.push(likePattern, likePattern);
  }
  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

  const [visitors, events, filteredCountRow, sessions, adminUserSessions, blocks, counts] =
    await Promise.all([
      summaries(env),
      env.DB.prepare(
        `SELECT data FROM security_events ${whereSql} ORDER BY at DESC, rowid DESC LIMIT ? OFFSET ?`,
      )
        .bind(...bindValues, eventsLimit, eventsOffset)
        .all<{ data: string }>(),
      env.DB.prepare(`SELECT count(*) AS total FROM security_events ${whereSql}`)
        .bind(...bindValues)
        .first<{ total: number }>(),
      env.DB.prepare(
        'SELECT * FROM security_sessions WHERE expires_at>? AND last_seen>? ORDER BY created_at DESC',
      )
        .bind(now, now - IDLE_MS)
        .all<{
          id: string;
          created_at: number;
          last_seen: number;
          expires_at: number;
          address: string;
          device: string;
        }>(),
      env.DB.prepare(
        `SELECT s.id, s.created_at, s.last_seen, s.expires_at, s.address, s.device
         FROM user_sessions s
         JOIN users u ON u.id = s.user_id
         WHERE u.role = 'admin' AND u.status = 'active' AND s.expires_at > ? AND s.last_seen > ?
         ORDER BY s.created_at DESC`,
      )
        .bind(now, now - USER_SESSION_IDLE_MS)
        .all<{
          id: string;
          created_at: number;
          last_seen: number;
          expires_at: number;
          address: string;
          device: string;
        }>(),
      env.DB.prepare('SELECT * FROM security_blocks ORDER BY created_at DESC').all<{
        id: string;
        type: 'visitor' | 'ip';
        value: string;
        reason: string;
        created_at: number;
      }>(),
      env.DB.prepare(
        "SELECT count(*) requests,count(DISTINCT visitor_id) visitors,coalesce(sum(CASE WHEN status>=400 THEN 1 ELSE 0 END),0) denied,coalesce(sum(CASE WHEN kind='auth' AND status>=400 THEN 1 ELSE 0 END),0) failedLogins FROM security_events",
      ).first<SecuritySnapshot['totals']>(),
    ]);

  const mergedSessions = [
    ...sessions.results.map((s) => ({
      id: s.id,
      createdAt: iso(s.created_at),
      lastSeen: iso(s.last_seen),
      expiresAt: iso(s.expires_at),
      address: s.address,
      device: JSON.parse(s.device) as DeviceInfo,
      current: s.id === ctx.sessionId,
      _createdMs: Number(s.created_at),
    })),
    ...adminUserSessions.results.map((s) => ({
      id: s.id,
      createdAt: iso(s.created_at),
      lastSeen: iso(s.last_seen),
      expiresAt: iso(s.expires_at),
      address: s.address,
      device: JSON.parse(s.device) as DeviceInfo,
      current: s.id === ctx.userSessionId,
      _createdMs: Number(s.created_at),
    })),
  ]
    .sort((a, b) => b._createdMs - a._createdMs)
    .map(({ _createdMs: _unused, ...item }) => item);

  return {
    auth: authStatus(ctx),
    policy: ctx.policy,
    visitors,
    events: events.results.map((e) => JSON.parse(e.data) as SecurityEvent),
    eventsTotal: Number(filteredCountRow?.total ?? 0),
    eventsLimit,
    eventsOffset,
    sessions: mergedSessions,
    blocks: blocks.results.map((b) => ({
      id: b.id,
      type: b.type,
      value: b.value,
      reason: b.reason,
      createdAt: iso(b.created_at),
    })),
    totals: counts ?? { requests: 0, visitors: 0, denied: 0, failedLogins: 0 },
    sourceMode: 'signed-proxy',
    proxyConfigured: true,
    securityHealth: {
      setupTokenBound: Boolean(env.SETUP_TOKEN && env.SETUP_TOKEN.length >= 32),
      cfZoneConfigured: Boolean(env.CF_ZONE_ID && env.CF_API_TOKEN),
      httpsEnforced: isHttpsRequest(request),
      activeSessions: mergedSessions.length,
    },
  };
}

export async function handleCloudSecurity(
  request: Request,
  env: AppBindings,
  ctx: CloudContext,
): Promise<Response | null> {
  const path = new URL(request.url).pathname;
  if (path !== '/api/security' && !path.startsWith('/api/security/')) return null;
  await authorizeCloudMutation(request, ctx);

  const method = request.method.toUpperCase();
  if (path === '/api/security/auth') {
    if (method === 'GET') return Response.json(authStatus(ctx));
    if (method === 'POST') {
      return Response.json(await handleAuthAction(request, env, ctx, await readBoundedJson(request)));
    }
  } else if (path === '/api/security/visit' && method === 'POST') {
    if (
      request.headers.get('dnt') === '1' ||
      request.headers.get('sec-gpc') === '1' ||
      !ctx.policy.recordingEnabled
    ) {
      metadata.set(ctx, { reasons: [], skipVisit: true });
      return Response.json({ ok: true, skipped: true });
    }
    const value = await readBoundedJson(request);
    const size = (input: unknown) => {
      const v = asObject(input);
      return {
        width: Math.max(0, Math.min(16384, Math.round(Number(v.width) || 0))),
        height: Math.max(0, Math.min(16384, Math.round(Number(v.height) || 0))),
      };
    };
    const rawTtfb = Number(value.ttfbMs);
    const ttfbMs =
      Number.isFinite(rawTtfb) && rawTtfb >= 0 && rawTtfb <= 60_000 ? Math.round(rawTtfb) : null;
    const info = {
      timezone: clean(value.timezone, 80),
      language: clean(value.language, 80),
      viewport: size(value.viewport),
      screen: size(value.screen),
      chapter: clean(value.chapter, 120),
      ...(ttfbMs !== null ? { ttfbMs } : {}),
    };
    const now = Date.now();
    await env.DB.prepare(
      `INSERT INTO security_visitors(id,first_seen,last_seen,address,address_source,device,authenticated,client_info)
       VALUES (?,?,?,?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET client_info=excluded.client_info,last_seen=excluded.last_seen`,
    )
      .bind(
        ctx.visitorId,
        now,
        now,
        ctx.address,
        'signed-proxy',
        JSON.stringify(parseDevice(request)),
        Number(ctx.authenticated),
        JSON.stringify(info),
      )
      .run();
    const visitEntry = metadata.get(ctx) || { reasons: [] };
    visitEntry.kind = 'visit';
    visitEntry.reasons.push('访问页面');
    if (info.chapter) visitEntry.pagePath = info.chapter;
    metadata.set(ctx, visitEntry);
    return Response.json({ ok: true });
  } else {
    requireCloudAdmin(ctx);
    if (path === '/api/security' && method === 'GET') {
      return Response.json(await securitySnapshot(env, ctx, request));
    }
    if (path === '/api/security' && method === 'PATCH') {
      const value = await readBoundedJson(request);
      const next = { ...ctx.policy };
      for (const key of ['recordingEnabled', 'allowVisitorMessages'] as const) {
        if (value[key] !== undefined) {
          if (typeof value[key] !== 'boolean') {
            throw new CloudSecurityError('策略开关必须为布尔值');
          }
          next[key] = value[key];
        }
      }
      if (value.retentionDays !== undefined) {
        if (![7, 30, 90].includes(value.retentionDays as number)) {
          throw new CloudSecurityError('保留期限仅支持 7、30 或 90 天');
        }
        next.retentionDays = value.retentionDays as SecurityPolicy['retentionDays'];
      }
      if (value.requestsPerMinute !== undefined) {
        if (
          !Number.isInteger(value.requestsPerMinute) ||
          Number(value.requestsPerMinute) < 10 ||
          Number(value.requestsPerMinute) > 600
        ) {
          throw new CloudSecurityError('每分钟请求上限需为 10～600 的整数');
        }
        next.requestsPerMinute = Number(value.requestsPerMinute);
      }
      await env.DB.prepare(
        "INSERT INTO security_settings(key,value) VALUES ('policy',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      )
        .bind(JSON.stringify(next))
        .run();
      ctx.policy = next;
      noteSecurityEvent(ctx, 'policy', '更新安全策略');
      return Response.json(next);
    }
    if (path === '/api/security/visitor' && method === 'GET') {
      const id = new URL(request.url).searchParams.get('id') || '';
      if (!/^[a-f0-9]{64}$/.test(id)) throw new CloudSecurityError('无效的访客标识');
      const visitor = (await summaries(env, id))[0];
      if (!visitor) throw new CloudSecurityError('访客记录不存在', 404);
      const all = (
        await env.DB.prepare('SELECT data FROM security_events WHERE visitor_id=? ORDER BY at ASC,rowid ASC')
          .bind(id)
          .all<{ data: string }>()
      ).results.map((e) => JSON.parse(e.data) as SecurityEvent);
      visitor.reasons = [...new Set(all.flatMap((e) => e.reasons))].slice(0, 12);
      return Response.json({
        visitor,
        events: all.slice(-200).reverse(),
        addresses: [...new Set(all.map((e) => e.address))],
        browserChanges: all
          .slice(1)
          .filter(
            (e, i) => e.device.browser !== all[i].device.browser || e.device.os !== all[i].device.os,
          ).length,
      });
    }
    if (path === '/api/security/block' && ['POST', 'DELETE'].includes(method)) {
      const value = await readBoundedJson(request);
      const action = method === 'DELETE' ? 'unblock' : value.action;
      if (
        !['block', 'unblock'].includes(String(action)) ||
        !['visitor', 'ip'].includes(String(value.type)) ||
        typeof value.value !== 'string'
      ) {
        throw new CloudSecurityError('无效的封禁操作');
      }
      let target = value.value;
      if (value.type === 'visitor') {
        if (!/^[a-f0-9]{64}$/.test(target)) throw new CloudSecurityError('无效的访客标识');
        if (target === ctx.visitorId) throw new CloudSecurityError('不能限制当前管理会话的访客');
      } else {
        target = normalizeIp(target);
        if (!publicIp(target)) throw new CloudSecurityError('不能封禁回环、私网或保留地址');
        if (target === ctx.address) throw new CloudSecurityError('不能限制当前管理会话的 IP 地址');
      }
      if (action === 'unblock') {
        await env.DB.prepare('DELETE FROM security_blocks WHERE type=? AND value=?')
          .bind(value.type, target)
          .run();
      } else {
        await env.DB.prepare(
          'INSERT INTO security_blocks(id,type,value,reason,created_at) VALUES (?,?,?,?,?) ON CONFLICT(type,value) DO UPDATE SET reason=excluded.reason',
        )
          .bind(crypto.randomUUID(), value.type, target, clean(value.reason, 240), Date.now())
          .run();
      }
      noteSecurityEvent(ctx, 'policy', action === 'block' ? '添加封禁规则' : '解除封禁规则');
      return Response.json({ ok: true });
    }
    if (path === '/api/security/sessions' && ['POST', 'DELETE'].includes(method)) {
      const queryScope = new URL(request.url).searchParams.get('scope');
      const value =
        queryScope === 'others'
          ? { scope: 'others' }
          : await readBoundedJson(request).catch(() => ({}) as Record<string, unknown>);
      if (queryScope === 'others' || value.scope === 'others') {
        const hasUnifiedAdmin =
          ctx.isAdmin && Boolean(ctx.user && ctx.user.role === 'admin' && ctx.userSessionId);
        if (!ctx.sessionId && !hasUnifiedAdmin) {
          throw new CloudSecurityError('当前会话状态无效', 401);
        }
        const [legacyRes, adminUserRes] = await env.DB.batch([
          ctx.sessionId
            ? env.DB.prepare('DELETE FROM security_sessions WHERE id!=?').bind(ctx.sessionId)
            : env.DB.prepare('DELETE FROM security_sessions'),
          env.DB.prepare(
            "DELETE FROM user_sessions WHERE user_id IN (SELECT id FROM users WHERE role = 'admin') AND id != ?",
          ).bind(ctx.userSessionId || ''),
        ]);
        const revoked =
          Number(legacyRes?.meta.changes ?? 0) + Number(adminUserRes?.meta.changes ?? 0);
        noteSecurityEvent(ctx, 'policy', '下线全部其他管理会话');
        return Response.json({ ok: true, revoked });
      }
      if (typeof value.id !== 'string' || !/^[a-f0-9-]{36}$/.test(value.id)) {
        throw new CloudSecurityError('无效的会话标识');
      }
      await env.DB.batch([
        env.DB.prepare('DELETE FROM security_sessions WHERE id=?').bind(value.id),
        env.DB.prepare(
          "DELETE FROM user_sessions WHERE id=? AND user_id IN (SELECT id FROM users WHERE role = 'admin')",
        ).bind(value.id),
      ]);
      if (value.id === ctx.sessionId) {
        ctx.sessionId = null;
        if (!ctx.user || ctx.user.role !== 'admin') {
          ctx.authenticated = false;
          ctx.isAdmin = false;
        }
        ctx.csrfToken = ctx.userSessionId
          ? await hmacHex(env.SESSION_SECRET, `csrf:${ctx.userSessionId}`)
          : null;
        ctx.cookies.push(formatCookie('travel_session', '', 0, isHttpsRequest(request)));
      }
      if (value.id === ctx.userSessionId) {
        ctx.user = null;
        ctx.userSessionId = null;
        if (!ctx.sessionId) {
          ctx.authenticated = false;
          ctx.isAdmin = false;
          ctx.csrfToken = null;
        } else {
          ctx.csrfToken = await hmacHex(env.SESSION_SECRET, `csrf:${ctx.sessionId}`);
        }
        ctx.cookies.push(formatCookie(USER_SESSION_COOKIE_NAME, '', 0, isHttpsRequest(request)));
      }
      noteSecurityEvent(ctx, 'policy', '撤销管理会话');
      return Response.json({ ok: true });
    }
    if (path === '/api/security/lookup' && method === 'POST') {
      const value = await readBoundedJson(request);
      if (typeof value.address !== 'string' || value.address.length > 45) {
        throw new CloudSecurityError('请输入有效的 IPv4 或 IPv6 地址');
      }
      const address = normalizeIp(value.address);
      const isPublic = publicIp(address);
      const result: NetworkLookup = {
        address,
        checkedAt: iso(Date.now()),
        addressClass: isPublic ? '公网单播地址' : '私网、保留或特殊用途地址',
        publicAddress: isPublic,
        network: null,
        route: null,
        reverseDns: [],
        sources: [
          {
            name: 'Cloudflare Workers',
            url: 'https://developers.cloudflare.com/workers/',
            status: 'unavailable',
            detail: '当前云端不执行网络归属和反向 DNS 查询。',
          },
        ],
        limitations: [
          '仅按特殊用途地址范围进行本地分类；未查询网络归属，不能据此判断访客位置或个人身份。',
        ],
      };
      return Response.json(result);
    }
  }

  throw new CloudSecurityError('不支持此请求方法或接口', 405);
}

export async function finishCloudResponse(
  request: Request,
  env: AppBindings,
  ctx: CloudContext,
  response: Response,
  waitUntil?: (promise: Promise<unknown>) => void,
): Promise<Response> {
  const existingInfo = metadata.get(ctx);
  if (existingInfo?.finished) {
    return response;
  }
  const info = { ...(existingInfo ?? { reasons: [] }), finished: true };
  metadata.set(ctx, info);

  const isWebSocketUpgrade = response.status === 101;
  const result = isWebSocketUpgrade
    ? response
    : new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
  if (!isWebSocketUpgrade) {
    for (const value of ctx.cookies) {
      result.headers.append('set-cookie', value);
    }
    result.headers.set('x-content-type-options', 'nosniff');
    if (!result.headers.has('referrer-policy')) {
      result.headers.set('referrer-policy', 'strict-origin-when-cross-origin');
    }
    if (!result.headers.has('cache-control')) {
      result.headers.set('cache-control', 'no-store');
    }
  }

  const now = Date.now();
  const path = new URL(request.url).pathname;
  const kind = info?.kind || (result.status >= 400 ? 'blocked' : 'access');
  const methodUpper = request.method.toUpperCase();
  const isGDriveDownload =
    path.startsWith('/api/gdrive/tickets/') && path.endsWith('/download');
  const isGDrivePreview =
    path.startsWith('/api/gdrive/tickets/') && path.endsWith('/preview');
  const isMidStreamRangeChunk =
    isGDriveDownload &&
    result.status === 206 &&
    !(request.headers.get('range') || '').trim().startsWith('bytes=0-');
  const polling =
    (methodUpper === 'GET' || methodUpper === 'HEAD') &&
    (path.startsWith('/api/security') ||
      path === '/api/account/me' ||
      path === '/api/admin/cloudflare/status' ||
      path === '/api/admin/vps' ||
      path.startsWith('/api/admin/cloudflare/access-logs') ||
      path === '/api/arena/rooms' ||
      path.startsWith('/api/files/') ||
      path.startsWith('/api/atlas/tiles/') ||
      isGDrivePreview ||
      isMidStreamRangeChunk) &&
    result.status < 400 &&
    !info?.kind;

  // Successful syncs are machine traffic. Keep rejected authentication attempts auditable.
  const isAgentSync = path === '/api/vps/agent/sync' || path === '/api/performance/sample';
  const auditStatements: D1PreparedStatement[] = [];
  const isStaticMediaOrTileRead =
    (methodUpper === 'GET' || methodUpper === 'HEAD') &&
    (path.startsWith('/api/files/') ||
      path.startsWith('/api/atlas/tiles/') ||
      path.startsWith('/api/vault/download/') ||
      isGDriveDownload ||
      isGDrivePreview);
  if (
    isStaticMediaOrTileRead &&
    !ctx.authenticated &&
    (result.status === 404 ||
      (result.status === 403 && !info?.reasons?.includes('此访问已被限制')))
  ) {
    const missCutoff = now - MEDIA_MISS_WINDOW_MS;
    auditStatements.push(
      env.DB.prepare(
        `INSERT INTO security_limits(key,start,count) VALUES (?,?,1)
         ON CONFLICT(key) DO UPDATE SET
           start = CASE WHEN start<=? THEN excluded.start ELSE start END,
           count = CASE WHEN start<=? THEN 1 ELSE count+1 END`,
      ).bind(`media:miss:visitor:${ctx.visitorId}`, now, missCutoff, missCutoff),
      env.DB.prepare(
        `INSERT INTO security_limits(key,start,count) VALUES (?,?,1)
         ON CONFLICT(key) DO UPDATE SET
           start = CASE WHEN start<=? THEN excluded.start ELSE start END,
           count = CASE WHEN start<=? THEN 1 ELSE count+1 END`,
      ).bind(`media:miss:ip:${ctx.address}`, now, missCutoff, missCutoff),
    );
  }
  if (
    !polling &&
    (!isAgentSync || result.status >= 400) &&
    !info?.skipVisit &&
    (ctx.policy.recordingEnabled || ['auth', 'policy', 'blocked'].includes(kind))
  ) {
    let referrer = '';
    try {
      const ref = new URL(request.headers.get('referer') || '');
      if (['http:', 'https:'].includes(ref.protocol)) {
        referrer = clean(`${ref.origin}${ref.pathname}`, 512);
      }
    } catch {
      /* Omit invalid referrer. */
    }
    const geo = extractRequestGeo(request);
    const visitorAddressSource = info?.addressSource || 'signed-proxy';
    const eventAddressSource: SecurityEvent['addressSource'] =
      ctx.address === '127.0.0.1' || ctx.address === '::1' ? 'loopback' : 'signed-proxy';
    const event: SecurityEvent = {
      id: crypto.randomUUID(),
      at: iso(now),
      visitorId: ctx.visitorId,
      sessionId: ctx.sessionId,
      address: ctx.address,
      addressSource: eventAddressSource,
      forwardedClaim: '',
      method: request.method,
      path: clean(path, 512),
      status: result.status,
      kind,
      reasons: info?.reasons || [],
      referrer,
      device: parseDevice(request),
      geo,
      ...(info?.pagePath ? { pagePath: info.pagePath } : {}),
    };
    auditStatements.push(
      env.DB.prepare(
        `INSERT INTO security_visitors(id,first_seen,last_seen,address,address_source,device,authenticated)
         VALUES (?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET
           last_seen=excluded.last_seen,
           address=excluded.address,
           address_source=excluded.address_source,
           device=excluded.device,
           authenticated=excluded.authenticated`,
      ).bind(
        ctx.visitorId,
        now,
        now,
        ctx.address,
        visitorAddressSource,
        JSON.stringify(event.device),
        Number(ctx.authenticated),
      ),
      env.DB.prepare(
        'INSERT INTO security_events(id,at,visitor_id,status,kind,data) VALUES (?,?,?,?,?,?)',
      ).bind(event.id, now, ctx.visitorId, result.status, kind, JSON.stringify(event)),
    );
  }

  if (waitUntil && kind === 'access') {
    if (auditStatements.length) {
      waitUntil(env.DB.batch(auditStatements).catch(() => { /* Best-effort audit */ }));
    }
    return result;
  }

  if (auditStatements.length) {
    try {
      await env.DB.batch(auditStatements);
    } catch {
      if (!isWebSocketUpgrade) {
        result.headers.set('x-travel-audit', 'unavailable');
      }
    }
  }

  return result;
}

export async function sweepSecurity(env: Pick<AppBindings, 'DB'>, now: number) {
  const raw = await getSetting(env, 'policy');
  const days = raw ? JSON.parse(raw).retentionDays ?? DEFAULT_POLICY.retentionDays : DEFAULT_POLICY.retentionDays;
  if (![7, 30, 90].includes(days)) throw new Error('Invalid retention period');
  await env.DB.batch([
      env.DB.prepare('DELETE FROM security_sessions WHERE expires_at<=? OR last_seen<=?').bind(
        now,
        now - IDLE_MS,
      ),
      env.DB.prepare('DELETE FROM user_sessions WHERE expires_at<=? OR last_seen<=?').bind(
        now,
        now - USER_SESSION_IDLE_MS,
      ),
      env.DB.prepare('DELETE FROM auth_challenges WHERE expires_at<=?').bind(now),
      env.DB.prepare('DELETE FROM security_events WHERE at<?').bind(
        now - days * 86400_000,
      ),
      env.DB.prepare(
        'DELETE FROM security_events WHERE rowid NOT IN (SELECT rowid FROM security_events ORDER BY at DESC,rowid DESC LIMIT 5000)',
      ),
      env.DB.prepare(
        'DELETE FROM security_visitors WHERE last_seen<? AND id NOT IN (SELECT visitor_id FROM security_events) AND id NOT IN (SELECT visitor_id FROM security_sessions)',
      ).bind(now - days * 86400_000),
      env.DB.prepare(
        'DELETE FROM security_visitors WHERE id NOT IN (SELECT visitor_id FROM security_events) AND id NOT IN (SELECT visitor_id FROM security_sessions) AND rowid NOT IN (SELECT rowid FROM security_visitors ORDER BY last_seen DESC LIMIT 5000)',
      ),
      env.DB.prepare('DELETE FROM security_limits WHERE start<?').bind(now - 86400_000),
      env.DB.prepare(
        "DELETE FROM security_limits WHERE (key LIKE 'request:%' OR key LIKE 'media:%') AND rowid NOT IN (SELECT rowid FROM security_limits WHERE key LIKE 'request:%' OR key LIKE 'media:%' ORDER BY start DESC,rowid DESC LIMIT 20000)",
      ),
    ]);
}
