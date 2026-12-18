import { logClientEvent } from './logger';

const CHUNK_RELOAD_STORAGE_KEY = 'lvtushouji:chunk-reload-at';
const CHUNK_RELOAD_COOLDOWN_MS = 15_000;
const PRELOAD_ERROR_WINDOW_MS = 5_000;

let reloadTriggeredInThisPage = false;
let lastVitePreloadErrorAt = 0;

const CHUNK_ERROR_PATTERNS = [
  /Failed to fetch dynamically imported module/i,
  /Importing a module script failed/i,
  /error loading dynamically imported module/i,
  /ChunkLoadError/i,
  /Loading chunk [\w-]+ failed/i,
  /Loading CSS chunk [\w-]+ failed/i,
  /Unable to preload CSS/i,
  /Expected a JavaScript(?:-or-Wasm)? module script/i,
];

const LAZY_DEFAULT_ERROR_PATTERNS = [
  /Cannot read properties of undefined \(reading ['"]default['"]\)/i,
  /undefined is not an object \(evaluating ['"][^'"]*\.default['"]\)/i,
];

const LAZY_STACK_HINTS = /__vitePreload|react\.lazy|mountLazyComponent|lazyInitializer|readChunk/i;

export function isChunkLoadError(error: unknown): boolean {
  if (!error) return false;
  const name =
    typeof error === 'object' && error !== null && 'name' in error
      ? String((error as { name?: unknown }).name ?? '')
      : '';
  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'object' && error !== null && 'message' in error
        ? String((error as { message?: unknown }).message ?? '')
        : String(error);
  const stack =
    error instanceof Error
      ? error.stack ?? ''
      : typeof error === 'object' && error !== null && 'stack' in error
        ? String((error as { stack?: unknown }).stack ?? '')
        : '';
  const combined = `${name} ${message}`.trim();
  if (CHUNK_ERROR_PATTERNS.some((pattern) => pattern.test(combined))) {
    return true;
  }
  // Only classify `.default` TypeErrors as chunk failures when backed by Vite preload / React.lazy context,
  // avoiding false-positive full-page reloads on ordinary application null-dereference bugs.
  if (LAZY_DEFAULT_ERROR_PATTERNS.some((pattern) => pattern.test(combined))) {
    const recentPreloadError =
      lastVitePreloadErrorAt > 0 && Date.now() - lastVitePreloadErrorAt <= PRELOAD_ERROR_WINDOW_MS;
    if (recentPreloadError || LAZY_STACK_HINTS.test(stack)) {
      return true;
    }
  }
  return false;
}

export function isChunkReloadInFlight(): boolean {
  return reloadTriggeredInThisPage;
}

/**
 * Triggers a single guarded reload when a stale deployment chunk or transient
 * dynamic-import preload fails. A 15-second cooldown in sessionStorage prevents
 * reload loops if the user is offline.
 */
export function tryRecoverChunkLoadError(): boolean {
  if (typeof window === 'undefined') return false;
  if (reloadTriggeredInThisPage) return true;
  try {
    const now = Date.now();
    const rawLast = window.sessionStorage.getItem(CHUNK_RELOAD_STORAGE_KEY);
    const lastMs = rawLast ? Number(rawLast) : 0;
    if (Number.isFinite(lastMs) && lastMs > 0 && now - lastMs < CHUNK_RELOAD_COOLDOWN_MS) {
      logClientEvent('warn', 'runtime', '静态分片加载失败处于刷新冷却期，已阻止循环重载', {
        meta: { cooldownMs: CHUNK_RELOAD_COOLDOWN_MS },
      });
      return false;
    }
    window.sessionStorage.setItem(CHUNK_RELOAD_STORAGE_KEY, String(now));
  } catch {
    // If sessionStorage is unavailable, avoid looping blindly on reload.
    return false;
  }

  logClientEvent('warn', 'runtime', '检测到静态分片版本失配，触发单次安全重载恢复', {
    immediate: true,
  });
  reloadTriggeredInThisPage = true;
  window.location.reload();
  return true;
}

export function installChunkLoadRecoveryListener(): void {
  if (typeof window === 'undefined') return;
  window.addEventListener('vite:preloadError', () => {
    lastVitePreloadErrorAt = Date.now();
    // IMPORTANT: Do NOT call event.preventDefault() here — preventing default makes
    // Vite's __vitePreload resolve to `undefined`, causing React.lazy() to throw
    // "Cannot read properties of undefined (reading 'default')" instead of a clean
    // chunk error while the reload is in flight.
    tryRecoverChunkLoadError();
  });
}
