import type { PublicDownloadAccelConfig } from '../../shared/gdrive-types';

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

export const QUICK_ROUTE_PROBE_BYTES = 384 * 1024; // 384 KiB quick single-stream check to reject throttled nodes
export const QUICK_ROUTE_PROBE_DURATION_MS = 700;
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
  edgeChunkCacheEnabled: boolean;
  /** All healthy fast origins eligible for simultaneous multi-TCP/QUIC connection striping (fastest first). */
  stripeOrigins?: StripeOriginCandidate[];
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
 * Ultra-light single-stream throughput sample (<= 384 KiB or <= 700ms, whichever finishes first).
 * Used during automatic route selection so low-ping but bandwidth-throttled Anycast nodes
 * (e.g. 200ms ping / 200 KB/s) never beat a faster primary origin.
 */
export async function probeQuickOriginThroughput(
  origin: string,
  maxBytes = QUICK_ROUTE_PROBE_BYTES,
  durationMs = QUICK_ROUTE_PROBE_DURATION_MS,
  fetchImpl?: typeof fetch,
): Promise<number | null> {
  const fetchFn = fetchImpl ?? globalThis.fetch.bind(globalThis);
  const cleanOrigin = origin.replace(/\/+$/, '');
  const bytes = Math.max(64 * 1024, Math.min(1024 * 1024, Math.trunc(maxBytes)));
  const controller = new AbortController();
  const nowFn = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const hardTimer = setTimeout(() => controller.abort(), Math.max(durationMs + 2_000, 2_500));
  let stopTimer: ReturnType<typeof setTimeout> | null = null;
  let headerAt: number | null = null;
  let received = 0;

  try {
    const isSame =
      typeof window !== 'undefined' &&
      cleanOrigin.toLowerCase() === window.location.origin.toLowerCase();
    const res = await fetchFn(
      `${cleanOrigin}/api/gdrive/accel-speed?bytes=${bytes}&q=1&t=${Date.now()}`,
      {
        method: 'GET',
        mode: isSame ? 'same-origin' : 'cors',
        credentials: 'omit',
        cache: 'no-store',
        signal: controller.signal,
      },
    );
    headerAt = nowFn();
    stopTimer = setTimeout(() => controller.abort(), durationMs);
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            received += value.byteLength;
          }
        }
      } finally {
        reader.releaseLock();
      }
    } else {
      const ab = await res.arrayBuffer();
      received += ab.byteLength;
    }
  } catch {
    /* Expected AbortError on time-box stop, or network error */
  } finally {
    clearTimeout(hardTimer);
    if (stopTimer !== null) clearTimeout(stopTimer);
  }

  if (received <= 0 || headerAt === null) {
    return null;
  }
  const elapsedSec = Math.max(0.02, (nowFn() - headerAt) / 1000);
  return Math.round(received / elapsedSec);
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
      const shouldPreferAccel =
        !primaryOk
          ? accelSpeed === null || accelSpeed > 0
          : accelSpeed !== null &&
            accelSpeed >= MIN_ACCEL_ACCEPTABLE_BPS &&
            (primarySpeed === null ||
              primarySpeed <= 0 ||
              (accelSpeed >= primarySpeed * MIN_ACCEL_SPEED_GAIN_RATIO &&
                accelSpeed >= primarySpeed + MIN_ACCEL_SPEED_GAIN_BPS));

      if (shouldPreferAccel) {
        return {
          activeOrigin: bestAccel.origin,
          isAccelerated: true,
          latencyMs: bestAccel.latencyMs,
          colo: bestAccel.colo,
          speedBytesPerSec: accelSpeed,
          primaryLatencyMs: primaryMs,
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

      // Phase 2: Quick single-stream throughput check (<= 384 KiB or <= 700ms per healthy node)
      // Run sequentially so primary and accel nodes don't contend on the user's cellular link.
      const healthyAccels = accelProbes.filter((p) => p.ok && p.latencyMs !== null);
      if (healthyAccels.length > 0) {
        if (primaryProbe.ok) {
          primaryProbe.speedBytesPerSec = await probeQuickOriginThroughput(primaryOrigin);
        }
        const primaryMs = primaryProbe.ok ? (primaryProbe.latencyMs ?? Infinity) : Infinity;
        for (const probe of healthyAccels) {
          // Skip obviously stalled high-latency accel nodes when primary already pinged healthy
          if (primaryMs <= 1_200 && (probe.latencyMs ?? Infinity) > 2_000) {
            probe.speedBytesPerSec = 0;
            continue;
          }
          probe.speedBytesPerSec = await probeQuickOriginThroughput(probe.origin);
        }
      }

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
): Promise<AccelSpeedResult> {
  const fetchFn = fetchImpl ?? globalThis.fetch.bind(globalThis);
  const cleanOrigin = origin.replace(/\/+$/, '');
  const streamBytes = Math.max(256 * 1024, Math.min(8 * 1024 * 1024, Math.trunc(perStreamBytes)));
  const streams = LIGHT_SPEED_PROBE_STREAMS;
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
        colo = res.headers.get('x-edge-colo');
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

  // Discard initial 350ms TCP/QUIC slow-start warmup when enough steady-state window remains
  const warmupCutoff = transferStart + 350;
  let speedBytesPerSec = Math.round(totalReceived / Math.max(0.05, totalTransferMs / 1000));
  if (finishedAt - warmupCutoff >= 400 && samples.length >= 2) {
    const baseSample = samples.find((s) => s.t >= warmupCutoff);
    const lastSample = samples[samples.length - 1]!;
    if (baseSample && lastSample.t - baseSample.t >= 350 && lastSample.bytes > baseSample.bytes) {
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
