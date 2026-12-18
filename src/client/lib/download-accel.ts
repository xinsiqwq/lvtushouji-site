import type { PublicDownloadAccelConfig } from '../../shared/gdrive-types';
import { createTimeoutSignal } from './api';
import { logClientEvent } from './logger';

export interface AccelProbeResult {
  origin: string;
  ok: boolean;
  latencyMs: number | null;
  colo: string | null;
  speedBytesPerSec?: number | null;
  error?: string;
}

export interface AccelSpeedResult {
  origin: string;
  ok: boolean;
  bytesTransferred: number;
  ttfbMs: number | null;
  transferMs: number | null;
  speedBytesPerSec: number | null;
  colo: string | null;
  error?: string;
}

export const LIGHT_SPEED_PROBE_BYTES = 4 * 1024 * 1024; // 4 MiB per stream (up to 3 streams = <= 12 MiB cap)
export const LIGHT_SPEED_PROBE_STREAMS = 3;
export const LIGHT_SPEED_PROBE_DURATION_MS = 2_800;

export const QUICK_ROUTE_PROBE_BYTES = 1536 * 1024; // 1.5 MiB per stream × 2 streams (<= 3 MiB cap)
export const QUICK_ROUTE_PROBE_STREAMS = 2;
export const QUICK_ROUTE_PROBE_DURATION_MS = 1_500;
const MIN_ACCEL_ACCEPTABLE_BPS = 400 * 1024; // Never prefer an accel node crawling < 400 KB/s when primary works
const MIN_ACCEL_SPEED_GAIN_RATIO = 1.15; // Accel must beat primary by >= 15%
const MIN_ACCEL_SPEED_GAIN_BPS = 128 * 1024; // ...and at least +128 KB/s

export interface StripeOriginCandidate {
  origin: string;
  speedBytesPerSec: number | null;
  latencyMs: number | null;
  colo: string | null;
}

export interface ResolvedAccelRoute {
  activeOrigin: string;
  isAccelerated: boolean;
  latencyMs: number | null;
  colo: string | null;
  speedBytesPerSec?: number | null;
  primaryLatencyMs: number | null;
  primarySpeedBytesPerSec?: number | null;
  edgeChunkCacheEnabled: boolean;
  /** All healthy fast origins eligible for simultaneous multi-TCP/QUIC connection striping (fastest first). */
  stripeOrigins?: StripeOriginCandidate[];
  /** All configured candidate origins including primary, for optional manual switching in UI. */
  allCandidateOrigins?: string[];
}

export const ACCEL_ORIGIN_DEGRADED_EVENT = 'lvtushouji:accel-origin-degraded';
const BAD_ORIGIN_COOLDOWN_MS = 3 * 60_000;
const BAD_ORIGIN_STORAGE_KEY = 'lvtushouji:bad-accel-origins';
const ROUTE_CACHE_TTL_MS = 5 * 60_000;
const RACE_TIMEOUT_MS = 2_500;
const MIN_WIN_SAVING_MS = 20;

let cachedRoute: { value: ResolvedAccelRoute; expiresAt: number } | null = null;
let inflightPingPromise: Promise<ResolvedAccelRoute> | null = null;
let inflightThroughputPromise: Promise<ResolvedAccelRoute> | null = null;
let routeCacheEpoch = 0;
const badOriginCooldowns = new Map<string, number>();

function isSaveDataEnabled(): boolean {
  if (typeof navigator === 'undefined') return false;
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  return Boolean(conn?.saveData);
}

function readPersistedBadOrigins(): Map<string, number> {
  const now = Date.now();
  if (typeof window !== 'undefined') {
    try {
      const raw = window.sessionStorage.getItem(BAD_ORIGIN_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, number>;
        for (const [k, exp] of Object.entries(parsed)) {
          if (typeof exp === 'number' && exp > now) {
            badOriginCooldowns.set(k, Math.max(badOriginCooldowns.get(k) ?? 0, exp));
          }
        }
      }
    } catch {
      /* Ignore storage errors in private mode */
    }
  }
  for (const [k, exp] of badOriginCooldowns.entries()) {
    if (exp <= now) badOriginCooldowns.delete(k);
  }
  return badOriginCooldowns;
}

export function isOriginOnCooldown(origin: string): boolean {
  const clean = origin.replace(/\/+$/, '').toLowerCase();
  const map = readPersistedBadOrigins();
  return (map.get(clean) ?? 0) > Date.now();
}

/**
 * Places a failing or crawling acceleration origin into a 15-minute cooldown so neither
 * Turbo Download nor browser-native Direct Download (`<a>`) gets trapped on it again.
 */
export function markOriginUnhealthy(origin: string, reason = '下载掉速或异常'): void {
  const clean = origin.replace(/\/+$/, '').toLowerCase();
  if (!clean) return;
  if (
    typeof window !== 'undefined' &&
    clean === window.location.origin.replace(/\/+$/, '').toLowerCase()
  ) {
    return;
  }
  const exp = Date.now() + BAD_ORIGIN_COOLDOWN_MS;
  badOriginCooldowns.set(clean, exp);
  if (typeof window !== 'undefined') {
    try {
      const obj: Record<string, number> = {};
      for (const [k, v] of badOriginCooldowns.entries()) {
        if (v > Date.now()) obj[k] = v;
      }
      window.sessionStorage.setItem(BAD_ORIGIN_STORAGE_KEY, JSON.stringify(obj));
    } catch {
      /* Ignore storage errors */
    }
  }
  cachedRoute = null;
  routeCacheEpoch += 1;
  logClientEvent('warn', 'route', `加速节点已拉入 3 分钟冷却：${clean}（${reason}）`, {
    host: clean.replace(/^https?:\/\//, ''),
    meta: { origin: clean, reason, cooldownMin: 3 },
  });
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent(ACCEL_ORIGIN_DEGRADED_EVENT, { detail: { origin: clean, reason } }),
    );
  }
}

export function clearOriginCooldown(origin?: string): void {
  if (origin) {
    const clean = origin.replace(/\/+$/, '').toLowerCase();
    badOriginCooldowns.delete(clean);
  } else {
    badOriginCooldowns.clear();
  }
  cachedRoute = null;
  routeCacheEpoch += 1;
  if (typeof window !== 'undefined') {
    try {
      if (!origin || badOriginCooldowns.size === 0) {
        window.sessionStorage.removeItem(BAD_ORIGIN_STORAGE_KEY);
      } else {
        const obj: Record<string, number> = {};
        for (const [k, v] of badOriginCooldowns.entries()) {
          if (v > Date.now()) obj[k] = v;
        }
        window.sessionStorage.setItem(BAD_ORIGIN_STORAGE_KEY, JSON.stringify(obj));
      }
    } catch {
      /* Ignore */
    }
  }
}

export function clearDownloadAccelClientCache(): void {
  routeCacheEpoch += 1;
  cachedRoute = null;
  inflightPingPromise = null;
  inflightThroughputPromise = null;
  badOriginCooldowns.clear();
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage.removeItem(BAD_ORIGIN_STORAGE_KEY);
    } catch {
      /* Ignore */
    }
  }
}

function extractEdgeColoLabel(res: Response, fallbackColo?: string | null): string | null {
  const cfPop = res.headers.get('x-amz-cf-pop');
  if (cfPop) {
    const match = /^([A-Za-z]{3})/.exec(cfPop.trim());
    if (match) return `AWS-${match[1]!.toUpperCase()}`;
  }
  const edgeColo = res.headers.get('x-edge-colo');
  if (edgeColo && edgeColo.trim()) return edgeColo.trim();
  return typeof fallbackColo === 'string' && fallbackColo.trim() ? fallbackColo.trim() : null;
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
      colo: extractEdgeColoLabel(res, data.colo),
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
 * Warmup-trimmed 2-stream steady-state throughput probe (<= 3 MiB OR <= 1.5s, whichever hits first;
 * trims initial 280ms TCP/QUIC slow-start so high-RTT fast links aren't falsely under-reported).
 * Slow congested nodes (~200 KB/s) abort at 1.5s using only ~300 KB.
 */
export async function probeQuickOriginThroughput(
  origin: string,
  perStreamBytes = QUICK_ROUTE_PROBE_BYTES,
  durationMs = QUICK_ROUTE_PROBE_DURATION_MS,
  fetchImpl?: typeof fetch,
): Promise<number | null> {
  const res = await probeOriginDownloadSpeed(
    origin,
    perStreamBytes,
    durationMs,
    fetchImpl,
    QUICK_ROUTE_PROBE_STREAMS,
    280,
  );
  return res.ok && res.speedBytesPerSec && res.speedBytesPerSec > 0 ? res.speedBytesPerSec : null;
}

/**
 * Pure selection logic choosing the fastest healthy acceleration origin over primary.
 * Prefers measured throughput whenever available (preventing low-ping throttled nodes
 * from beating a faster primary), and falls back to ping latency when throughput is absent.
 */
export function selectBestDownloadRoute(opts: {
  primaryOrigin: string;
  primaryProbe: AccelProbeResult | null;
  accelProbes: readonly AccelProbeResult[];
  edgeChunkCacheEnabled: boolean;
}): ResolvedAccelRoute {
  const primaryOk = Boolean(opts.primaryProbe?.ok && opts.primaryProbe.latencyMs !== null);
  const primaryMs = primaryOk ? opts.primaryProbe!.latencyMs : null;
  const primarySpeed =
    primaryOk && typeof opts.primaryProbe?.speedBytesPerSec === 'number'
      ? opts.primaryProbe.speedBytesPerSec
      : null;

  const healthyAccels = opts.accelProbes.filter((p) => p.ok && p.latencyMs !== null);
  const hasThroughputData =
    primarySpeed !== null ||
    healthyAccels.some((p) => typeof p.speedBytesPerSec === 'number');

  if (hasThroughputData) {
    const rankedAccels = [...healthyAccels].sort((a, b) => {
      const speedDiff = (b.speedBytesPerSec ?? -1) - (a.speedBytesPerSec ?? -1);
      if (speedDiff !== 0) return speedDiff;
      return (a.latencyMs ?? Infinity) - (b.latencyMs ?? Infinity);
    });
    const bestAccel = rankedAccels[0] ?? null;

    // Build multi-origin stripe candidates (all distinct healthy origins reaching >= max(400 KB/s, 30% of top speed))
    const allMeasured: StripeOriginCandidate[] = [];
    if (primaryOk) {
      allMeasured.push({
        origin: opts.primaryOrigin,
        speedBytesPerSec: primarySpeed,
        latencyMs: primaryMs,
        colo: opts.primaryProbe?.colo ?? null,
      });
    }
    for (const p of rankedAccels) {
      if (p.origin.toLowerCase() !== opts.primaryOrigin.toLowerCase()) {
        allMeasured.push({
          origin: p.origin,
          speedBytesPerSec: typeof p.speedBytesPerSec === 'number' ? p.speedBytesPerSec : null,
          latencyMs: p.latencyMs,
          colo: p.colo,
        });
      }
    }
    allMeasured.sort((a, b) => (b.speedBytesPerSec ?? -1) - (a.speedBytesPerSec ?? -1));
    const topSpeed = allMeasured[0]?.speedBytesPerSec ?? 0;
    const minStripeSpeed = Math.max(MIN_ACCEL_ACCEPTABLE_BPS, topSpeed * 0.3);

    const buildStripeList = (winnerOrigin: string): StripeOriginCandidate[] => {
      const winner = allMeasured.find((c) => c.origin === winnerOrigin);
      const extras = allMeasured.filter(
        (c) =>
          c.origin !== winnerOrigin &&
          typeof c.speedBytesPerSec === 'number' &&
          c.speedBytesPerSec >= minStripeSpeed,
      );
      return winner ? [winner, ...extras] : extras;
    };

    if (bestAccel && bestAccel.latencyMs !== null) {
      const accelSpeed =
        typeof bestAccel.speedBytesPerSec === 'number' ? bestAccel.speedBytesPerSec : null;
      // Penalize congested high-ping accel nodes (> 600ms and noticeably worse than primary) so brief bursts don't hijack stable primary
      const isCongestedHighPing =
        primaryMs !== null &&
        bestAccel.latencyMs > 600 &&
        primaryMs < bestAccel.latencyMs * 0.75;
      const requiredRatio = isCongestedHighPing ? 1.5 : MIN_ACCEL_SPEED_GAIN_RATIO;
      const shouldPreferAccel =
        !primaryOk
          ? accelSpeed === null || accelSpeed > 0
          : accelSpeed !== null &&
            accelSpeed >= MIN_ACCEL_ACCEPTABLE_BPS &&
            (primarySpeed === null ||
              primarySpeed <= 0 ||
              (accelSpeed >= primarySpeed * requiredRatio &&
                accelSpeed >= primarySpeed + MIN_ACCEL_SPEED_GAIN_BPS));

      if (shouldPreferAccel) {
        return {
          activeOrigin: bestAccel.origin,
          isAccelerated: true,
          latencyMs: bestAccel.latencyMs,
          colo: bestAccel.colo,
          speedBytesPerSec: accelSpeed,
          primaryLatencyMs: primaryMs,
          primarySpeedBytesPerSec: primarySpeed,
          edgeChunkCacheEnabled: opts.edgeChunkCacheEnabled,
          stripeOrigins: buildStripeList(bestAccel.origin),
        };
      }
    }

    return {
      activeOrigin: opts.primaryOrigin,
      isAccelerated: false,
      latencyMs: primaryMs,
      colo: opts.primaryProbe?.colo ?? null,
      speedBytesPerSec: primarySpeed,
      primaryLatencyMs: primaryMs,
      primarySpeedBytesPerSec: primarySpeed,
      edgeChunkCacheEnabled: opts.edgeChunkCacheEnabled,
      stripeOrigins: buildStripeList(opts.primaryOrigin),
    };
  }

  const rankedByLatency = [...healthyAccels].sort(
    (a, b) => (a.latencyMs ?? Infinity) - (b.latencyMs ?? Infinity),
  );
  const bestAccel = rankedByLatency[0] ?? null;

  if (bestAccel && bestAccel.latencyMs !== null) {
    const shouldPreferAccel =
      primaryMs === null ||
      bestAccel.latencyMs <= primaryMs - MIN_WIN_SAVING_MS ||
      bestAccel.latencyMs <= primaryMs * 0.85;
    if (shouldPreferAccel) {
      return {
        activeOrigin: bestAccel.origin,
        isAccelerated: true,
        latencyMs: bestAccel.latencyMs,
        colo: bestAccel.colo,
        speedBytesPerSec: null,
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
    speedBytesPerSec: null,
    primaryLatencyMs: primaryMs,
    edgeChunkCacheEnabled: opts.edgeChunkCacheEnabled,
  };
}

/**
 * Fetches public download acceleration config and races all configured origins
 * against primary with a 2.5s timeout. Cached for 5 minutes; automatically fails
 * over to primary origin if no acceleration node is faster or reachable.
 */
export async function resolveBestDownloadRoute(options?: {
  measureThroughput?: boolean;
}): Promise<ResolvedAccelRoute> {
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

  const requestedThroughput = options?.measureThroughput ?? true;
  const wantThroughput = requestedThroughput && !isSaveDataEnabled();
  const now = Date.now();
  if (
    cachedRoute &&
    cachedRoute.expiresAt > now &&
    (!wantThroughput || typeof cachedRoute.value.speedBytesPerSec === 'number')
  ) {
    return cachedRoute.value;
  }
  if (wantThroughput) {
    if (inflightThroughputPromise) return inflightThroughputPromise;
  } else {
    if (inflightThroughputPromise) return inflightThroughputPromise;
    if (inflightPingPromise) return inflightPingPromise;
  }

  const primaryOrigin = window.location.origin;
  const taskEpoch = routeCacheEpoch;

  let taskPromise!: Promise<ResolvedAccelRoute>;
  taskPromise = (async (): Promise<ResolvedAccelRoute> => {
    try {
      const cfgTimeout = createTimeoutSignal(4_000);
      let cfgRes: Response;
      try {
        cfgRes = await fetch('/api/gdrive/accel-config', {
          method: 'GET',
          credentials: 'same-origin',
          cache: 'no-store',
          signal: cfgTimeout.signal,
        });
      } finally {
        cfgTimeout.cleanup();
      }
      const cfg = (await cfgRes.json().catch(() => null)) as PublicDownloadAccelConfig | null;
      const configuredOrigins =
        cfg?.enabled && Array.isArray(cfg.origins)
          ? cfg.origins.filter((o) => typeof o === 'string' && o.startsWith('https://'))
          : [];
      const origins = configuredOrigins.filter((o) => !isOriginOnCooldown(o));
      const allCandidateOrigins = Array.from(
        new Set([primaryOrigin, ...configuredOrigins].map((o) => o.replace(/\/+$/, ''))),
      );
      const edgeChunkCacheEnabled = cfg?.edgeChunkCacheEnabled ?? true;

      if (origins.length === 0 && !wantThroughput) {
        const direct: ResolvedAccelRoute = {
          activeOrigin: primaryOrigin,
          isAccelerated: false,
          latencyMs: null,
          colo: null,
          speedBytesPerSec: null,
          primaryLatencyMs: null,
          edgeChunkCacheEnabled,
          allCandidateOrigins,
        };
        if (taskEpoch === routeCacheEpoch) {
          cachedRoute = { value: direct, expiresAt: Date.now() + ROUTE_CACHE_TTL_MS };
        }
        return direct;
      }

      const [primaryProbe, ...initialAccelProbes] = await Promise.all([
        probeSingleAccelOrigin(primaryOrigin, RACE_TIMEOUT_MS),
        ...origins.map((origin) => probeSingleAccelOrigin(origin, RACE_TIMEOUT_MS)),
      ]);
      const accelProbes = [...initialAccelProbes];

      // Phase 2: Warmup-trimmed 2-stream steady-state check (<= 3 MiB or <= 1.5s per healthy node).
      // Run sequentially so origins don't contend on the user's cellular link.
      if (wantThroughput) {
        if (primaryProbe.ok) {
          primaryProbe.speedBytesPerSec = await probeQuickOriginThroughput(primaryOrigin);
        }
        // Rescue guard: if primary is dead or crawling (< 250 KB/s) and all accel origins were on
        // cooldown, automatically unban configured accel origins instead of trapping the user on dead primary!
        const primaryDeadOrCrawling =
          !primaryProbe.ok ||
          typeof primaryProbe.speedBytesPerSec !== 'number' ||
          primaryProbe.speedBytesPerSec < 250 * 1024;
        if (primaryDeadOrCrawling && accelProbes.length === 0 && configuredOrigins.length > 0) {
          clearOriginCooldown();
          const rescuedProbes = await Promise.all(
            configuredOrigins.map((origin) => probeSingleAccelOrigin(origin, RACE_TIMEOUT_MS)),
          );
          accelProbes.push(...rescuedProbes);
        }
        const primaryMs = primaryProbe.ok ? (primaryProbe.latencyMs ?? Infinity) : Infinity;
        const healthyAccels = accelProbes.filter((p) => p.ok && p.latencyMs !== null);
        for (const probe of healthyAccels) {
          // Skip obviously stalled high-latency accel nodes when primary already pinged healthy
          if (primaryMs <= 1_200 && (probe.latencyMs ?? Infinity) > 2_000) {
            probe.speedBytesPerSec = 0;
            continue;
          }
          probe.speedBytesPerSec = await probeQuickOriginThroughput(probe.origin);
        }
      }

      const picked: ResolvedAccelRoute = {
        ...selectBestDownloadRoute({
          primaryOrigin,
          primaryProbe,
          accelProbes,
          edgeChunkCacheEnabled,
        }),
        allCandidateOrigins,
      };
      if (wantThroughput) {
        logClientEvent(
          'info',
          'route',
          `自动选路完成：采用 ${picked.activeOrigin.replace(/^https?:\/\//, '')}${picked.colo ? ` (${picked.colo})` : ''}`,
          {
            host: picked.activeOrigin.replace(/^https?:\/\//, ''),
            meta: {
              isAccelerated: picked.isAccelerated,
              speedKbps: picked.speedBytesPerSec ? Math.round(picked.speedBytesPerSec / 1024) : null,
              latencyMs: picked.latencyMs,
              stripeCount: picked.stripeOrigins?.length ?? 1,
              probes: [primaryProbe, ...accelProbes].map((p) => ({
                origin: p.origin.replace(/^https?:\/\//, ''),
                ok: p.ok,
                ms: p.latencyMs,
                colo: p.colo,
                kbps: typeof p.speedBytesPerSec === 'number' ? Math.round(p.speedBytesPerSec / 1024) : null,
              })),
            },
          },
        );
      }
      if (taskEpoch === routeCacheEpoch) {
        cachedRoute = { value: picked, expiresAt: Date.now() + ROUTE_CACHE_TTL_MS };
      }
      return picked;
    } catch {
      const fallback: ResolvedAccelRoute = {
        activeOrigin: primaryOrigin,
        isAccelerated: false,
        latencyMs: null,
        colo: null,
        speedBytesPerSec: null,
        primaryLatencyMs: null,
        edgeChunkCacheEnabled: true,
      };
      if (taskEpoch === routeCacheEpoch) {
        cachedRoute = { value: fallback, expiresAt: Date.now() + 60_000 };
      }
      return fallback;
    } finally {
      if (wantThroughput && inflightThroughputPromise === taskPromise) {
        inflightThroughputPromise = null;
      } else if (!wantThroughput && inflightPingPromise === taskPromise) {
        inflightPingPromise = null;
      }
    }
  })();

  if (wantThroughput) {
    inflightThroughputPromise = taskPromise;
  } else {
    inflightPingPromise = taskPromise;
  }

  return taskPromise;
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

/**
 * Builds deduplicated download URLs across all fast stripe origins (fastest first)
 * so Turbo Download opens independent TCP/QUIC connections across multiple Cloudflare edges
 * instead of coalescing all browser fetch streams onto a single HTTP/2 socket.
 */
export function buildStripeUrlsForRoute(
  relativePath: string,
  route: ResolvedAccelRoute | null,
): string[] {
  if (/^https?:\/\//i.test(relativePath)) {
    return [relativePath];
  }
  const normalizedPath = relativePath.startsWith('/') ? relativePath : `/${relativePath}`;
  const currentOrigin =
    typeof window !== 'undefined' ? window.location.origin.replace(/\/+$/, '').toLowerCase() : '';
  const candidates = route?.stripeOrigins ?? [];
  if (candidates.length === 0) {
    return [buildDownloadUrlForRoute(relativePath, route)];
  }
  const urls: string[] = [];
  const seen = new Set<string>();
  for (const item of candidates) {
    const clean = item.origin.replace(/\/+$/, '');
    const key = clean.toLowerCase();
    if (!clean || seen.has(key)) continue;
    seen.add(key);
    urls.push(key === currentOrigin ? normalizedPath : `${clean}${normalizedPath}`);
  }
  return urls.length > 0 ? urls : [buildDownloadUrlForRoute(relativePath, route)];
}

/**
 * Time-boxed 3-stream concurrent throughput probe (max 2.8s OR 12 MiB, whichever comes first;
 * 0 D1 / R2 / Google Drive cost). Trims initial TCP/QUIC slow-start warmup so reported MB/s
 * matches real steady-state Turbo Download speed while still minimizing traffic on slow links.
 */
export async function probeOriginDownloadSpeed(
  origin: string,
  perStreamBytes = LIGHT_SPEED_PROBE_BYTES,
  durationMs = LIGHT_SPEED_PROBE_DURATION_MS,
  fetchImpl?: typeof fetch,
  streamCount = LIGHT_SPEED_PROBE_STREAMS,
  warmupTrimMs = 350,
): Promise<AccelSpeedResult> {
  const fetchFn = fetchImpl ?? globalThis.fetch.bind(globalThis);
  const cleanOrigin = origin.replace(/\/+$/, '');
  const streamBytes = Math.max(256 * 1024, Math.min(8 * 1024 * 1024, Math.trunc(perStreamBytes)));
  const streams = Math.max(1, Math.min(4, Math.trunc(streamCount)));
  const controller = new AbortController();
  const nowFn = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const startedAt = nowFn();

  let firstHeaderAt: number | null = null;
  let colo: string | null = null;
  let totalReceived = 0;
  let lastError: string | undefined;
  const samples: Array<{ t: number; bytes: number }> = [];

  // Stop the probe cleanly once durationMs elapses after the first byte/header arrives (or hard timeout)
  let stopTimer: ReturnType<typeof setTimeout> | null = null;
  const hardTimeout = setTimeout(() => controller.abort(), Math.max(durationMs + 5_000, 8_000));

  const armDurationStop = () => {
    if (stopTimer !== null) return;
    stopTimer = setTimeout(() => controller.abort(), durationMs);
  };

  const isSame =
    typeof window !== 'undefined' &&
    cleanOrigin.toLowerCase() === window.location.origin.toLowerCase();

  const runStream = async (idx: number) => {
    try {
      const res = await fetchFn(
        `${cleanOrigin}/api/gdrive/accel-speed?bytes=${streamBytes}&s=${idx}&t=${Date.now()}`,
        {
          method: 'GET',
          mode: isSame ? 'same-origin' : 'cors',
          credentials: 'omit',
          cache: 'no-store',
          signal: controller.signal,
        },
      );
      const now = nowFn();
      if (firstHeaderAt === null) {
        firstHeaderAt = now;
        samples.push({ t: now, bytes: 0 });
        armDurationStop();
      }
      if (!colo) {
        colo = extractEdgeColoLabel(res, null);
      }
      if (!res.ok) {
        lastError = res.status === 429 ? '测速过于频繁，请稍后再试' : `HTTP ${res.status}`;
        await res.body?.cancel().catch(() => {});
        return;
      }

      if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value || value.byteLength === 0) continue;
            totalReceived += value.byteLength;
            samples.push({ t: nowFn(), bytes: totalReceived });
          }
        } finally {
          reader.releaseLock();
        }
      } else {
        const buf = await res.arrayBuffer();
        totalReceived += buf.byteLength;
        samples.push({ t: nowFn(), bytes: totalReceived });
      }
    } catch (err) {
      const isAbort =
        controller.signal.aborted ||
        (err instanceof DOMException && err.name === 'AbortError') ||
        (err instanceof Error && err.name === 'AbortError');
      if (!isAbort) {
        lastError = 'CORS 或网络不可达';
      }
    }
  };

  try {
    await Promise.all(Array.from({ length: streams }, (_, i) => runStream(i)));
  } finally {
    clearTimeout(hardTimeout);
    if (stopTimer !== null) clearTimeout(stopTimer);
  }

  const finishedAt = nowFn();
  const ttfbMs = firstHeaderAt !== null ? Math.max(1, Math.round(firstHeaderAt - startedAt)) : null;

  if (totalReceived <= 0) {
    return {
      origin: cleanOrigin,
      ok: false,
      bytesTransferred: 0,
      ttfbMs,
      transferMs: null,
      speedBytesPerSec: null,
      colo,
      error: lastError || '测速超时或节点不可达',
    };
  }

  const transferStart = firstHeaderAt ?? startedAt;
  const totalTransferMs = Math.max(1, Math.round(finishedAt - transferStart));

  // Discard initial TCP/QUIC slow-start warmup when enough steady-state window remains
  const warmupCutoff = transferStart + warmupTrimMs;
  let speedBytesPerSec = Math.round(totalReceived / Math.max(0.05, totalTransferMs / 1000));
  if (finishedAt - warmupCutoff >= 300 && samples.length >= 2) {
    const baseSample = samples.find((s) => s.t >= warmupCutoff);
    const lastSample = samples[samples.length - 1]!;
    if (baseSample && lastSample.t - baseSample.t >= 250 && lastSample.bytes > baseSample.bytes) {
      const steadySec = (lastSample.t - baseSample.t) / 1000;
      speedBytesPerSec = Math.round((lastSample.bytes - baseSample.bytes) / steadySec);
    }
  }

  return {
    origin: cleanOrigin,
    ok: true,
    bytesTransferred: totalReceived,
    ttfbMs,
    transferMs: totalTransferMs,
    speedBytesPerSec,
    colo,
  };
}
