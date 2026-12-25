import type { DownloadAccelConfig, PublicDownloadAccelConfig } from '../../shared/gdrive-types';
import type { AppBindings } from '../types';

import { timingSafeEqualText } from './constant-time';

export async function hasVerifiedMirrorProxy(
  request: Request,
  env?: Pick<AppBindings, 'CLOUDFRONT_ORIGIN_VERIFY'>,
): Promise<boolean> {
  const secret = env?.CLOUDFRONT_ORIGIN_VERIFY?.trim() || '';
  const supplied = request.headers.get('X-CloudFront-Origin-Verify')?.trim();
  return secret.length >= 16 && !!supplied && timingSafeEqualText(supplied, secret);
}

const ACCEL_SETTINGS_KEY = 'download_accel_config';
const ACCEL_CACHE_TTL_MS = 30_000;
const MAX_ACCEL_ORIGINS = 3;

export const TRUSTED_MIRROR_ORIGINS: readonly string[] = [
  'https://cn.lvtushouji.dpdns.org',
  'https://cn.lvtushouji.xyz',
];
export const TRUSTED_MIRROR_ORIGIN_SET = new Set<string>(TRUSTED_MIRROR_ORIGINS);
export const TRUSTED_MIRROR_HOSTS = new Set<string>(
  TRUSTED_MIRROR_ORIGINS.map((o) => new URL(o).hostname.toLowerCase()),
);

/**
 * Returns the canonical trusted full-site mirror origin (e.g. `https://cn.lvtushouji.dpdns.org`)
 * if the incoming request targets or originates from a trusted mirror domain.
 */
export async function resolveTrustedMirrorOrigin(request: Request, env: AppBindings): Promise<string | null> {
  if (!(await hasVerifiedMirrorProxy(request, env))) return null;
  try {
    const reqUrl = new URL(request.url);
    if (TRUSTED_MIRROR_HOSTS.has(reqUrl.hostname.toLowerCase())) {
      return `https://${reqUrl.hostname.toLowerCase()}`;
    }
  } catch {
    /* ignore malformed request url */
  }
  const xfh = (request.headers.get('x-forwarded-host') || '').split(',')[0]?.trim().toLowerCase() || '';
  const xfhHost = xfh.replace(/:\d+$/, '');
  if (xfhHost && TRUSTED_MIRROR_HOSTS.has(xfhHost)) {
    return `https://${xfhHost}`;
  }
  const originHeader = request.headers.get('origin') || '';
  if (originHeader) {
    try {
      const parsed = new URL(originHeader);
      if (parsed.protocol === 'https:' && TRUSTED_MIRROR_ORIGIN_SET.has(parsed.origin.toLowerCase())) {
        return parsed.origin.toLowerCase();
      }
    } catch {
      /* ignore invalid origin */
    }
  }
  return null;
}

let cachedConfig: { value: DownloadAccelConfig; expiresAt: number } | null = null;

export function clearDownloadAccelCacheForTests(): void {
  cachedConfig = null;
}

export function invalidateDownloadAccelCache(): void {
  cachedConfig = null;
}

function isDisallowedHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase();
  if (!host || !host.includes('.')) return true;
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return true;
  // Disallow raw IPv4 / IPv6 literals — acceleration endpoints must be real HTTPS hostnames
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return true;
  if (host.startsWith('[') || host.includes(':')) return true;
  return false;
}

/**
 * Validates and normalizes a single HTTPS acceleration origin (e.g. `https://dl.example.com`).
 * Rejects non-HTTPS URLs, paths, query strings, credentials, and raw IP literals.
 */
export function normalizeAccelOrigin(raw: string): string | null {
  const trimmed = (raw || '').trim();
  if (!trimmed || trimmed.length > 200) return null;
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.pathname && parsed.pathname !== '/') return null;
  if (parsed.search || parsed.hash) return null;
  if (isDisallowedHostname(parsed.hostname)) return null;
  return parsed.origin.toLowerCase();
}

export function normalizeAccelOriginList(rawList: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of rawList) {
    const normalized = normalizeAccelOrigin(item);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
    if (out.length >= MAX_ACCEL_ORIGINS) break;
  }
  return out;
}

function parseEnvDefaultOrigins(env?: Pick<AppBindings, 'DOWNLOAD_ACCEL_ORIGINS'>): string[] {
  const raw = env?.DOWNLOAD_ACCEL_ORIGINS?.trim();
  if (!raw) return [];
  return normalizeAccelOriginList(raw.split(/[\s,;]+/));
}

export async function getDownloadAccelConfig(
  db?: D1Database,
  env?: Pick<AppBindings, 'DOWNLOAD_ACCEL_ORIGINS'>,
): Promise<DownloadAccelConfig> {
  const now = Date.now();
  if (cachedConfig && cachedConfig.expiresAt > now) {
    return cachedConfig.value;
  }

  const envOrigins = parseEnvDefaultOrigins(env);
  let config: DownloadAccelConfig = {
    enabled: envOrigins.length > 0,
    origins: envOrigins,
    note: '',
    edgeChunkCacheEnabled: true,
    updatedAt: null,
  };

  let dbReadSucceeded = !db;
  if (db) {
    try {
      const row = await db
        .prepare('SELECT data FROM admin_settings WHERE key = ?')
        .bind(ACCEL_SETTINGS_KEY)
        .first<{ data?: string }>();
      dbReadSucceeded = true;
      if (row?.data) {
        const parsed = JSON.parse(row.data) as Partial<DownloadAccelConfig>;
        const origins = Array.isArray(parsed.origins)
          ? normalizeAccelOriginList(parsed.origins.filter((v): v is string => typeof v === 'string'))
          : envOrigins;
        config = {
          enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : origins.length > 0,
          origins,
          note: typeof parsed.note === 'string' ? parsed.note.slice(0, 200) : '',
          edgeChunkCacheEnabled:
            typeof parsed.edgeChunkCacheEnabled === 'boolean' ? parsed.edgeChunkCacheEnabled : true,
          updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
        };
      }
    } catch {
      /* Table might not be initialized yet on first cold asset request — do NOT cache fallback */
      dbReadSucceeded = false;
    }
  }

  if (dbReadSucceeded) {
    cachedConfig = { value: config, expiresAt: now + ACCEL_CACHE_TTL_MS };
  }
  return config;
}

export async function saveDownloadAccelConfig(
  db: D1Database,
  input: {
    enabled: boolean;
    origins: string[];
    note?: string;
    edgeChunkCacheEnabled?: boolean;
  },
): Promise<DownloadAccelConfig> {
  const validatedOrigins: string[] = [];
  const seen = new Set<string>();
  for (const raw of input.origins) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const normalized = normalizeAccelOrigin(trimmed);
    if (!normalized) {
      throw new Error(`加速域名格式无效（需为公网 HTTPS 域名，不含路径或 IP）：${trimmed}`);
    }
    if (!seen.has(normalized)) {
      seen.add(normalized);
      validatedOrigins.push(normalized);
    }
    if (validatedOrigins.length > MAX_ACCEL_ORIGINS) {
      throw new Error(`最多支持配置 ${MAX_ACCEL_ORIGINS} 个下载加速域名`);
    }
  }

  const next: DownloadAccelConfig = {
    enabled: Boolean(input.enabled) && validatedOrigins.length > 0,
    origins: validatedOrigins,
    note: (input.note ?? '').trim().slice(0, 200),
    edgeChunkCacheEnabled: input.edgeChunkCacheEnabled ?? true,
    updatedAt: new Date().toISOString(),
  };

  await db
    .prepare(
      `INSERT INTO admin_settings (key, data) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET data = excluded.data`,
    )
    .bind(ACCEL_SETTINGS_KEY, JSON.stringify(next))
    .run();

  cachedConfig = { value: next, expiresAt: Date.now() + ACCEL_CACHE_TTL_MS };
  return next;
}

export function toPublicDownloadAccelConfig(cfg: DownloadAccelConfig): PublicDownloadAccelConfig {
  return {
    enabled: cfg.enabled && cfg.origins.length > 0,
    origins: cfg.enabled ? cfg.origins : [],
    edgeChunkCacheEnabled: cfg.edgeChunkCacheEnabled,
  };
}

/**
 * Checks whether a CORS `Origin` header is a trusted first-party frontend allowed
 * to fetch download/range/ping endpoints from an acceleration hostname.
 */
export function isTrustedDownloadCorsOrigin(
  originHeader: string | null | undefined,
  requestUrl: string,
  env?: Pick<AppBindings, 'CF_ZONE_NAME' | 'WEBAUTHN_ORIGIN'>,
  accelOrigins: readonly string[] = [],
): string | null {
  if (!originHeader) return null;
  let parsed: URL;
  let reqParsed: URL;
  try {
    parsed = new URL(originHeader);
    reqParsed = new URL(requestUrl);
  } catch {
    return null;
  }

  const normalizedOrigin = parsed.origin.toLowerCase();
  if (normalizedOrigin === reqParsed.origin.toLowerCase()) {
    return parsed.origin;
  }

  // Local dev / unit tests
  if (
    (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') &&
    (reqParsed.hostname === '127.0.0.1' || reqParsed.hostname === 'localhost')
  ) {
    return parsed.origin;
  }

  if (parsed.protocol !== 'https:') return null;

  const zone = env?.CF_ZONE_NAME?.trim().toLowerCase();
  if (zone) {
    const h = parsed.hostname.toLowerCase();
    if (h === zone || h.endsWith(`.${zone}`)) {
      return parsed.origin;
    }
  }

  const webauthnOrigin = env?.WEBAUTHN_ORIGIN?.trim().toLowerCase();
  if (webauthnOrigin) {
    try {
      if (new URL(webauthnOrigin).origin.toLowerCase() === normalizedOrigin) {
        return parsed.origin;
      }
    } catch {
      /* ignore malformed env */
    }
  }

  if (TRUSTED_MIRROR_ORIGIN_SET.has(normalizedOrigin)) {
    return parsed.origin;
  }

  if (accelOrigins.includes(normalizedOrigin)) {
    return parsed.origin;
  }

  return null;
}

export function applyDownloadCorsHeaders(headers: Headers, allowedOrigin: string | null): void {
  if (!allowedOrigin) return;
  headers.set('Access-Control-Allow-Origin', allowedOrigin);
  headers.set('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  headers.set('Access-Control-Allow-Headers', 'Range');
  headers.set(
    'Access-Control-Expose-Headers',
    'Content-Range, Content-Length, Content-Disposition, Accept-Ranges, X-Edge-Chunk-Cache, X-Edge-Colo, X-Amz-Cf-Pop',
  );
  headers.set('Access-Control-Max-Age', '86400');
  const existingVary = headers.get('Vary');
  if (!existingVary) {
    headers.set('Vary', 'Origin');
  } else if (!existingVary.toLowerCase().includes('origin')) {
    headers.set('Vary', `${existingVary}, Origin`);
  }
}

export function isDownloadAccelCorsPath(pathname: string): boolean {
  return (
    pathname === '/api/gdrive/accel-ping' ||
    pathname === '/api/gdrive/accel-speed' ||
    pathname.startsWith('/api/vault/download/') ||
    (pathname.startsWith('/api/gdrive/tickets/') &&
      (pathname.endsWith('/download') || pathname.endsWith('/preview')))
  );
}
