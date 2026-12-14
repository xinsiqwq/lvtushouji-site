const CHUNK_RELOAD_STORAGE_KEY = 'lvtushouji:chunk-reload-at';
const CHUNK_RELOAD_COOLDOWN_MS = 15_000;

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
  const combined = `${name} ${message}`.trim();
  return CHUNK_ERROR_PATTERNS.some((pattern) => pattern.test(combined));
}

/**
 * Triggers a single guarded reload when a stale deployment chunk or transient
 * dynamic-import preload fails. A 15-second cooldown in sessionStorage prevents
 * reload loops if the user is offline.
 */
export function tryRecoverChunkLoadError(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const now = Date.now();
    const rawLast = window.sessionStorage.getItem(CHUNK_RELOAD_STORAGE_KEY);
    const lastMs = rawLast ? Number(rawLast) : 0;
    if (Number.isFinite(lastMs) && lastMs > 0 && now - lastMs < CHUNK_RELOAD_COOLDOWN_MS) {
      return false;
    }
    window.sessionStorage.setItem(CHUNK_RELOAD_STORAGE_KEY, String(now));
  } catch {
    // If sessionStorage is unavailable, avoid looping blindly on reload.
    return false;
  }

  window.location.reload();
  return true;
}

export function installChunkLoadRecoveryListener(): void {
  if (typeof window === 'undefined') return;
  window.addEventListener('vite:preloadError', (event) => {
    event.preventDefault();
    tryRecoverChunkLoadError();
  });
}
