import { AUTH_CHANGE_EVENT, DATA_MUTATED_EVENT } from './api';

type CacheEntry<T> = {
  data: T;
  fetchedAt: number;
};

const store = new Map<string, CacheEntry<unknown>>();
const inflight = new Map<string, Promise<unknown>>();
const inflightControllers = new Map<string, AbortController>();

const DEFAULT_TTL_MS = 45_000;

let authListenerBound = false;
let cacheEpoch = 0;

function ensureAuthListener(): void {
  if (authListenerBound || typeof window === 'undefined') return;
  authListenerBound = true;
  const bust = () => invalidateCache();
  window.addEventListener(AUTH_CHANGE_EVENT, bust);
  window.addEventListener(DATA_MUTATED_EVENT, bust);
}

export function getCachedSnapshot<T>(key: string, maxAgeMs = DEFAULT_TTL_MS * 4): T | null {
  const entry = store.get(key);
  if (!entry) return null;
  if (Date.now() - entry.fetchedAt > maxAgeMs) return null;
  return entry.data as T;
}

export function setCachedSnapshot<T>(key: string, data: T): void {
  store.set(key, { data, fetchedAt: Date.now() });
}

export function invalidateCache(prefix?: string): void {
  if (!prefix) {
    cacheEpoch += 1;
    store.clear();
    inflight.clear();
    for (const controller of inflightControllers.values()) {
      controller.abort();
    }
    inflightControllers.clear();
    return;
  }
  for (const key of store.keys()) {
    if (key === prefix || key.startsWith(prefix)) {
      store.delete(key);
    }
  }
  for (const key of inflight.keys()) {
    if (key === prefix || key.startsWith(prefix)) {
      inflight.delete(key);
    }
  }
  for (const [key, controller] of inflightControllers.entries()) {
    if (key === prefix || key.startsWith(prefix)) {
      controller.abort();
      inflightControllers.delete(key);
    }
  }
}

/**
 * Atomically bumps `cacheEpoch`, aborts all in-flight SWR requests, and drops
 * library / collaborator / social / universe / exhibition caches so auth or
 * authorization changes (revocation, logout, user switch) take effect immediately.
 */
export function invalidateLibraryAndAuthzCaches(): void {
  invalidateCache();
}

export interface FetchCachedOptions {
  ttlMs?: number;
  forceRefresh?: boolean;
  onRevalidated?: (freshData: unknown) => void;
}

/**
 * Lightweight stale-while-revalidate JSON fetcher with in-flight deduplication.
 * - Fresh (< ttlMs): returns cached payload immediately with zero network requests.
 * - Stale (>= ttlMs, cached): returns cached payload immediately and revalidates in background
 *   if `onRevalidated` is provided; otherwise awaits a single deduplicated refresh.
 * - Miss: awaits a single deduplicated fetch.
 */
export async function fetchCachedJson<T>(
  url: string,
  options: FetchCachedOptions = {},
): Promise<T> {
  ensureAuthListener();
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const now = Date.now();
  const existing = store.get(url);

  if (!options.forceRefresh && existing && now - existing.fetchedAt < ttlMs) {
    return existing.data as T;
  }

  const runFetch = (): { promise: Promise<T>; fetchEpoch: number; controller: AbortController } => {
    const active = inflight.get(url);
    const activeController = inflightControllers.get(url);
    if (active && activeController && !activeController.signal.aborted) {
      return {
        promise: active as Promise<T>,
        fetchEpoch: cacheEpoch,
        controller: activeController,
      };
    }

    const fetchEpoch = cacheEpoch;
    const controller = new AbortController();
    const promise = fetch(url, {
      credentials: 'same-origin',
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const data = (await res.json()) as T;
        if (fetchEpoch === cacheEpoch && !controller.signal.aborted) {
          store.set(url, { data, fetchedAt: Date.now() });
        }
        return data;
      })
      .finally(() => {
        if (inflight.get(url) === promise) {
          inflight.delete(url);
        }
        if (inflightControllers.get(url) === controller) {
          inflightControllers.delete(url);
        }
      });
    inflight.set(url, promise);
    inflightControllers.set(url, controller);
    return { promise, fetchEpoch, controller };
  };

  if (!options.forceRefresh && existing && options.onRevalidated) {
    const { promise, fetchEpoch, controller } = runFetch();
    void promise
      .then((fresh) => {
        if (fetchEpoch === cacheEpoch && !controller.signal.aborted) {
          options.onRevalidated?.(fresh);
        }
      })
      .catch(() => {
        // Keep serving stale cache silently on background revalidation error
      });
    return existing.data as T;
  }

  return runFetch().promise;
}
