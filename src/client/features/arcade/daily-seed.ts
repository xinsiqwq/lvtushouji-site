/**
 * Deterministic Daily Challenge PRNG (Mulberry32) for Mars Arcade games.
 * Produces identical daily puzzles/piece bags/obstacles across all players on the same calendar date (YYYY-MM-DD).
 */

export function getTodayDateKey(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function hashStringToUint32(input: string): number {
  // FNV-1a 32-bit hash
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createDailyRng(
  gameKey: string,
  dateKey: string = getTodayDateKey(),
): { dateKey: string; seed: number; next: () => number } {
  const seed = hashStringToUint32(`lvtushouji-daily:${dateKey}:${gameKey}`);
  return {
    dateKey,
    seed,
    next: createMulberry32(seed),
  };
}
