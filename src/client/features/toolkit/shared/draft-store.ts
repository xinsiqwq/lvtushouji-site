const SESSION_PREFIX = 'travel:toolkit-draft:';

export function readSessionDraft<T>(key: string, fallback: T): T {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.sessionStorage.getItem(`${SESSION_PREFIX}${key}`);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function writeSessionDraft<T>(key: string, value: T | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (value === null || value === undefined) {
      window.sessionStorage.removeItem(`${SESSION_PREFIX}${key}`);
    } else {
      window.sessionStorage.setItem(`${SESSION_PREFIX}${key}`, JSON.stringify(value));
    }
  } catch {
    // Ignore storage quota or private browsing restrictions
  }
}
