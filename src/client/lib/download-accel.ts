import type { PublicDownloadAccelConfig } from '../../shared/gdrive-types';

export interface AccelProbeResult {
  origin: string;
  ok: boolean;
  latencyMs: number | null;
  colo: string | null;
  error?: string;
}

export interface ResolvedAccelRoute {
  activeOrigin: string;
  isAccelerated: boolean;
  latencyMs: number | null;
  colo: string | null;
  primaryLatencyMs: number | null;
  edgeChunkCacheEnabled: boolean;
}

const ROUTE_CACHE_TTL_MS = 5 * 60_000;
const RACE_TIMEOUT_MS = 2_500;
const MIN_WIN_SAVING_MS = 20;

let cachedRoute: { value: ResolvedAccelRoute; expiresAt: number } | null = null;
let inflightRoutePromise: Promise<ResolvedAccelRoute> | null = null;

export function clearDownloadAccelClientCache(): void {
  cachedRoute = null;
  inflightRoutePromise = null;
}

export async function probeSingleAccelOrigin(
  origin: string,
  timeoutMs = 4_500,
  fetchImpl?: typeof fetch,
): Promise<AccelProbeResult> {
  const fetchFn = fetchImpl ?? globalThis.fetch.bind(globalThis);
  const cleanOrigin = origin.replace(/\/+$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  try {
    const isSame =
      typeof window !== 'undefined' &&
      cleanOrigin.toLowerCase() === window.location.origin.toLowerCase();
    const res = await fetchFn(`${cleanOrigin}/api/gdrive/accel-ping?t=${Date.now()}`, {
      method: 'GET',
      mode: isSame ? 'same-origin' : 'cors',
      credentials: 'omit',
      cache: 'no-store',
      signal: controller.signal,
    });
    const elapsed = Math.max(
      1,
      Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt),
    );
    if (!res.ok) {
      return {
        origin: cleanOrigin,
        ok: false,
        latencyMs: elapsed,
        colo: null,
        error: `HTTP ${res.status}`,
      };
    }
    const data = (await res.json().catch(() => null)) as { ok?: boolean; colo?: string } | null;
    if (!data?.ok) {
      return {
        origin: cleanOrigin,
        ok: false,
        latencyMs: elapsed,
        colo: null,
        error: '响应格式不匹配（请确认已指向本站 Worker）',
      };
    }
    return {
      origin: cleanOrigin,
      ok: true,
      latencyMs: elapsed,
      colo: typeof data.colo === 'string' ? data.colo : null,
    };
  } catch (err) {
    const isAbort = err instanceof DOMException && err.name === 'AbortError';
    return {
      origin: cleanOrigin,
      ok: false,
      latencyMs: null,
      colo: null,
      error: isAbort ? '连接超时（检查 DNS / 优选节点或证书）' : 'CORS 或网络不可达',
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Pure selection logic choosing the fastest healthy acceleration origin over primary,
 * automatically falling back to primary whenever accel origins fail or aren't faster.
 */
export function selectBestDownloadRoute(opts: {
  primaryOrigin: string;
  primaryProbe: AccelProbeResult | null;
  accelProbes: readonly AccelProbeResult[];
  edgeChunkCacheEnabled: boolean;
}): ResolvedAccelRoute {
  const healthyAccels = opts.accelProbes
    .filter((p) => p.ok && p.latencyMs !== null)
    .sort((a, b) => (a.latencyMs ?? Infinity) - (b.latencyMs ?? Infinity));
  const bestAccel = healthyAccels[0] ?? null;
  const primaryMs = opts.primaryProbe?.ok ? opts.primaryProbe.latencyMs : null;

  if (bestAccel && bestAccel.latencyMs !== null) {
    const shouldPreferAccel =
      primaryMs === null || bestAccel.latencyMs <= primaryMs - MIN_WIN_SAVING_MS || bestAccel.latencyMs <= primaryMs * 0.85;
    if (shouldPreferAccel) {
      return {
        activeOrigin: bestAccel.origin,
        isAccelerated: true,
        latencyMs: bestAccel.latencyMs,
        colo: bestAccel.colo,
        primaryLatencyMs: primaryMs,
        edgeChunkCacheEnabled: opts.edgeChunkCacheEnabled,
      };
    }
  }

  return {
    activeOrigin: opts.primaryOrigin,
    isAccelerated: false,
    latencyMs: primaryMs,
    colo: opts.primaryProbe?.colo ?? null,
    primaryLatencyMs: primaryMs,
    edgeChunkCacheEnabled: opts.edgeChunkCacheEnabled,
  };
}

/**
 * Fetches public download acceleration config and races all configured origins
 * against primary with a 2.5s timeout. Cached for 5 minutes; automatically fails
 * over to primary origin if no acceleration node is faster or reachable.
 */
export async function resolveBestDownloadRoute(): Promise<ResolvedAccelRoute> {
  if (typeof window === 'undefined') {
    return {
      activeOrigin: '',
      isAccelerated: false,
      latencyMs: null,
      colo: null,
      primaryLatencyMs: null,
      edgeChunkCacheEnabled: true,
    };
  }

  const now = Date.now();
  if (cachedRoute && cachedRoute.expiresAt > now) {
    return cachedRoute.value;
  }
  if (inflightRoutePromise) {
    return inflightRoutePromise;
  }

  const primaryOrigin = window.location.origin;

  inflightRoutePromise = (async (): Promise<ResolvedAccelRoute> => {
    try {
      const cfgRes = await fetch('/api/gdrive/accel-config', {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
      });
      const cfg = (await cfgRes.json().catch(() => null)) as PublicDownloadAccelConfig | null;
      const origins =
        cfg?.enabled && Array.isArray(cfg.origins)
          ? cfg.origins.filter((o) => typeof o === 'string' && o.startsWith('https://'))
          : [];
      const edgeChunkCacheEnabled = cfg?.edgeChunkCacheEnabled ?? true;

      if (origins.length === 0) {
        const direct: ResolvedAccelRoute = {
          activeOrigin: primaryOrigin,
          isAccelerated: false,
          latencyMs: null,
          colo: null,
          primaryLatencyMs: null,
          edgeChunkCacheEnabled,
        };
        cachedRoute = { value: direct, expiresAt: Date.now() + ROUTE_CACHE_TTL_MS };
        return direct;
      }

      const [primaryProbe, ...accelProbes] = await Promise.all([
        probeSingleAccelOrigin(primaryOrigin, RACE_TIMEOUT_MS),
        ...origins.map((origin) => probeSingleAccelOrigin(origin, RACE_TIMEOUT_MS)),
      ]);

      const picked = selectBestDownloadRoute({
        primaryOrigin,
        primaryProbe,
        accelProbes,
        edgeChunkCacheEnabled,
      });
      cachedRoute = { value: picked, expiresAt: Date.now() + ROUTE_CACHE_TTL_MS };
      return picked;
    } catch {
      const fallback: ResolvedAccelRoute = {
        activeOrigin: primaryOrigin,
        isAccelerated: false,
        latencyMs: null,
        colo: null,
        primaryLatencyMs: null,
        edgeChunkCacheEnabled: true,
      };
      cachedRoute = { value: fallback, expiresAt: Date.now() + 60_000 };
      return fallback;
    } finally {
      inflightRoutePromise = null;
    }
  })();

  return inflightRoutePromise;
}

export function buildDownloadUrlForRoute(
  relativePath: string,
  route: ResolvedAccelRoute | null,
): string {
  if (!route || !route.isAccelerated || !route.activeOrigin) {
    return relativePath;
  }
  if (/^https?:\/\//i.test(relativePath)) {
    return relativePath;
  }
  const normalizedPath = relativePath.startsWith('/') ? relativePath : `/${relativePath}`;
  return `${route.activeOrigin.replace(/\/+$/, '')}${normalizedPath}`;
}
