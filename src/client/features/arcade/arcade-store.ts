import type {
  ArcadeAdminScoresResponse,
  ArcadeGameId,
  ArcadeLeaderboardResponse,
  ArcadeScoreEntry,
  ArcadeSubmitResponse,
  ArcadeUserBestEntry,
  ArcadeUserBestsResponse,
} from '../../../shared/types';
import { apiJson } from '../../lib/api';
import {
  ALL_ARCADE_LEADERBOARD_GAMES,
  isArcadeGameId,
  isBetterArcadeScore,
} from './arcade-catalog';

const ARCADE_BEST_STORAGE_KEY = 'lvtushouji:arcade-best:v1';
const ARCADE_GUEST_BEST_STORAGE_KEY = 'lvtushouji:arcade-best:guest:v1';
const ARCADE_CALLSIGN_STORAGE_KEY = 'lvtushouji:arcade-callsign:v1';

export type ArcadeBestEntry = number;
export type ArcadeLocalBests = Partial<Record<ArcadeGameId, number>>;

type StoredArcadeBestsEnvelope = {
  ownerUserId: string | null;
  bests: ArcadeLocalBests;
};

export type ArcadeSubmitPayload = {
  gameId: ArcadeGameId;
  playerName?: string;
  score: number;
  durationMs: number;
  meta?: Record<string, string | number | boolean>;
};

const SCORE_BOUNDS: Record<ArcadeGameId, { min: number; max: number }> = {
  dino: { min: 1, max: 999_999 },
  snake: { min: 1, max: 50_000 },
  tetris: { min: 1, max: 2_000_000 },
  '2048': { min: 4, max: 4_000_000 },
  minesweeper: { min: 1_000, max: 3_600_000 },
  'minesweeper-beginner': { min: 1_000, max: 3_600_000 },
  'minesweeper-intermediate': { min: 3_000, max: 3_600_000 },
  'minesweeper-expert': { min: 10_000, max: 3_600_000 },
  breakout: { min: 1, max: 500_000 },
};

export function isValidArcadeMergeScore(gameId: ArcadeGameId, score: number): boolean {
  const bounds = SCORE_BOUNDS[gameId];
  return Boolean(bounds && Number.isInteger(score) && score >= bounds.min && score <= bounds.max);
}

export function filterValidLocalBestsForMerge(bests: ArcadeLocalBests): ArcadeLocalBests {
  const out: ArcadeLocalBests = {};
  for (const game of ALL_ARCADE_LEADERBOARD_GAMES) {
    const val = bests[game.id];
    if (typeof val === 'number' && isValidArcadeMergeScore(game.id, Math.round(val))) {
      out[game.id] = Math.round(val);
    }
  }
  return out;
}

export function sanitizeCallsign(raw: string): string {
  return raw
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .trim()
    .slice(0, 16);
}

function extractBestsFromRecord(source: Record<string, unknown>): ArcadeLocalBests {
  const result: ArcadeLocalBests = {};
  for (const game of ALL_ARCADE_LEADERBOARD_GAMES) {
    const value = source[game.id];
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      result[game.id] = Math.round(value);
    }
  }
  return result;
}

function normalizeOwnerUserId(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  return null;
}

function readStoredEnvelope(storageKey: string): StoredArcadeBestsEnvelope {
  if (typeof window === 'undefined') {
    return { ownerUserId: null, bests: {} };
  }
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return { ownerUserId: null, bests: {} };
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ownerUserId: null, bests: {} };
    }
    const obj = parsed as Record<string, unknown>;
    const ownerUserId = normalizeOwnerUserId(obj.ownerUserId ?? obj._ownerUserId);
    const nested =
      obj.bests && typeof obj.bests === 'object' && !Array.isArray(obj.bests)
        ? (obj.bests as Record<string, unknown>)
        : null;
    const bests = nested ? extractBestsFromRecord(nested) : extractBestsFromRecord(obj);
    return { ownerUserId, bests };
  } catch {
    return { ownerUserId: null, bests: {} };
  }
}

function writeStoredEnvelope(
  storageKey: string,
  ownerUserId: string | null,
  bests: ArcadeLocalBests,
): void {
  if (typeof window === 'undefined') return;
  try {
    const serializable: ArcadeLocalBests = {};
    for (const game of ALL_ARCADE_LEADERBOARD_GAMES) {
      const val = bests[game.id];
      if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
        serializable[game.id] = Math.round(val);
      }
    }
    const payload: StoredArcadeBestsEnvelope = {
      ownerUserId: normalizeOwnerUserId(ownerUserId),
      bests: serializable,
    };
    window.localStorage.setItem(storageKey, JSON.stringify(payload));
  } catch {
    /* Storage quota or private mode */
  }
}

function mergeBestMaps(base: ArcadeLocalBests, incoming: ArcadeLocalBests): ArcadeLocalBests {
  const merged: ArcadeLocalBests = { ...base };
  for (const game of ALL_ARCADE_LEADERBOARD_GAMES) {
    const candidate = incoming[game.id];
    if (typeof candidate !== 'number' || !Number.isFinite(candidate) || candidate <= 0) {
      continue;
    }
    const current = merged[game.id] ?? null;
    if (isBetterArcadeScore(game.id, candidate, current)) {
      merged[game.id] = Math.round(candidate);
    }
  }
  return merged;
}

function stashUnownedPrimaryToGuestIfNeeded(): void {
  if (typeof window === 'undefined') return;
  const primary = readStoredEnvelope(ARCADE_BEST_STORAGE_KEY);
  if (primary.ownerUserId === null && Object.keys(primary.bests).length > 0) {
    const existingGuest = readStoredEnvelope(ARCADE_GUEST_BEST_STORAGE_KEY);
    const mergedGuest = mergeBestMaps(existingGuest.bests, primary.bests);
    writeStoredEnvelope(ARCADE_GUEST_BEST_STORAGE_KEY, null, mergedGuest);
  }
}

function readUnownedGuestBestsRaw(): ArcadeLocalBests {
  const guestStash = readStoredEnvelope(ARCADE_GUEST_BEST_STORAGE_KEY);
  const primary = readStoredEnvelope(ARCADE_BEST_STORAGE_KEY);
  const primaryGuest = primary.ownerUserId === null ? primary.bests : {};
  return mergeBestMaps(guestStash.bests, primaryGuest);
}

export function readLocalBests(ownerUserId?: string | null): ArcadeLocalBests {
  const normalizedTarget = normalizeOwnerUserId(ownerUserId);
  if (normalizedTarget) {
    const primary = readStoredEnvelope(ARCADE_BEST_STORAGE_KEY);
    return primary.ownerUserId === normalizedTarget ? primary.bests : {};
  }
  if (ownerUserId === null) {
    return readUnownedGuestBestsRaw();
  }
  const primary = readStoredEnvelope(ARCADE_BEST_STORAGE_KEY);
  return primary.ownerUserId === null ? readUnownedGuestBestsRaw() : primary.bests;
}

export function writeOwnedLocalBests(userId: string, bests: ArcadeLocalBests): void {
  const normalized = normalizeOwnerUserId(userId);
  if (!normalized) return;
  stashUnownedPrimaryToGuestIfNeeded();
  writeStoredEnvelope(ARCADE_BEST_STORAGE_KEY, normalized, bests);
}

export function readMergeableLocalArcadeBests(targetUserId: string): ArcadeLocalBests {
  const normalized = normalizeOwnerUserId(targetUserId);
  if (!normalized) return {};
  const primary = readStoredEnvelope(ARCADE_BEST_STORAGE_KEY);
  if (primary.ownerUserId !== normalized) {
    return {};
  }
  return filterValidLocalBestsForMerge(primary.bests);
}

export function clearOwnedArcadeBestCacheOnLogout(userId?: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    const primary = readStoredEnvelope(ARCADE_BEST_STORAGE_KEY);
    if (!primary.ownerUserId) return;
    const normalized = normalizeOwnerUserId(userId);
    if (!normalized || primary.ownerUserId === normalized) {
      window.localStorage.removeItem(ARCADE_BEST_STORAGE_KEY);
    }
  } catch {
    /* Ignore storage errors */
  }
}

export function tagLocalArcadeBestsOwner(userId: string): void {
  const normalized = normalizeOwnerUserId(userId);
  if (!normalized) return;
  const primary = readStoredEnvelope(ARCADE_BEST_STORAGE_KEY);
  if (primary.ownerUserId && primary.ownerUserId !== normalized) {
    return;
  }
  if (Object.keys(primary.bests).length > 0) {
    writeStoredEnvelope(ARCADE_BEST_STORAGE_KEY, normalized, primary.bests);
  }
}

export function hasUnownedGuestArcadeBests(): boolean {
  const guest = filterValidLocalBestsForMerge(readUnownedGuestBestsRaw());
  return Object.keys(guest).length > 0;
}

export function claimGuestArcadeBestsForUser(userId: string): ArcadeLocalBests {
  const normalized = normalizeOwnerUserId(userId);
  if (!normalized) return {};
  const guest = filterValidLocalBestsForMerge(readUnownedGuestBestsRaw());
  if (Object.keys(guest).length === 0) return {};

  const primary = readStoredEnvelope(ARCADE_BEST_STORAGE_KEY);
  const ownedExisting = primary.ownerUserId === normalized ? primary.bests : {};
  const combined = mergeBestMaps(ownedExisting, guest);
  writeStoredEnvelope(ARCADE_BEST_STORAGE_KEY, normalized, combined);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(ARCADE_GUEST_BEST_STORAGE_KEY);
    } catch {
      /* Ignore storage errors */
    }
  }
  return guest;
}

export function dismissUnownedGuestArcadeBests(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(ARCADE_GUEST_BEST_STORAGE_KEY);
    const primary = readStoredEnvelope(ARCADE_BEST_STORAGE_KEY);
    if (primary.ownerUserId === null) {
      window.localStorage.removeItem(ARCADE_BEST_STORAGE_KEY);
    }
  } catch {
    /* Ignore storage errors */
  }
}

export function recordLocalBest(
  gameId: ArcadeGameId,
  score: number,
  ownerUserId?: string | null,
): { best: number; isNewBest: boolean } {
  const normalizedOwner = normalizeOwnerUserId(ownerUserId);
  const candidate = Number.isFinite(score) ? Math.round(score) : 0;

  if (normalizedOwner) {
    stashUnownedPrimaryToGuestIfNeeded();
    const bests = readLocalBests(normalizedOwner);
    const current = typeof bests[gameId] === 'number' ? bests[gameId] : null;
    if (isBetterArcadeScore(gameId, candidate, current)) {
      bests[gameId] = candidate;
      writeStoredEnvelope(ARCADE_BEST_STORAGE_KEY, normalizedOwner, bests);
      return { best: candidate, isNewBest: true };
    }
    return {
      best: current ?? Math.max(0, candidate),
      isNewBest: false,
    };
  }

  const bests = readUnownedGuestBestsRaw();
  const current = typeof bests[gameId] === 'number' ? bests[gameId] : null;
  if (isBetterArcadeScore(gameId, candidate, current)) {
    bests[gameId] = candidate;
    const primary = readStoredEnvelope(ARCADE_BEST_STORAGE_KEY);
    if (primary.ownerUserId === null) {
      writeStoredEnvelope(ARCADE_BEST_STORAGE_KEY, null, bests);
    } else {
      writeStoredEnvelope(ARCADE_GUEST_BEST_STORAGE_KEY, null, bests);
    }
    return { best: candidate, isNewBest: true };
  }

  return {
    best: current ?? Math.max(0, candidate),
    isNewBest: false,
  };
}

export function readSavedCallsign(): string {
  if (typeof window === 'undefined') return '';
  try {
    const raw = window.localStorage.getItem(ARCADE_CALLSIGN_STORAGE_KEY);
    if (!raw) return '';
    return sanitizeCallsign(raw);
  } catch {
    return '';
  }
}

export function saveCallsign(name: string): void {
  if (typeof window === 'undefined') return;
  const cleaned = sanitizeCallsign(name);
  try {
    if (!cleaned) {
      window.localStorage.removeItem(ARCADE_CALLSIGN_STORAGE_KEY);
    } else {
      window.localStorage.setItem(ARCADE_CALLSIGN_STORAGE_KEY, cleaned);
    }
  } catch {
    /* Ignore storage write failure */
  }
}

export async function fetchArcadeLeaderboard(gameId: ArcadeGameId): Promise<ArcadeScoreEntry[]> {
  if (!isArcadeGameId(gameId)) return [];
  const res = await apiJson<ArcadeLeaderboardResponse>(
    `/api/arcade/scores?gameId=${encodeURIComponent(gameId)}`,
    { cache: 'no-store' },
  );
  return Array.isArray(res.entries) ? res.entries : [];
}

export async function submitArcadeScore(
  payload: ArcadeSubmitPayload,
): Promise<ArcadeSubmitResponse> {
  const cleanedName = payload.playerName ? sanitizeCallsign(payload.playerName) : '';
  return apiJson<ArcadeSubmitResponse>('/api/arcade/scores', {
    method: 'POST',
    json: {
      gameId: payload.gameId,
      ...(cleanedName ? { playerName: cleanedName } : {}),
      score: Math.round(payload.score),
      durationMs: Math.max(0, Math.round(payload.durationMs)),
      ...(payload.meta ? { meta: payload.meta } : {}),
    },
  });
}

export async function fetchArcadeUserBests(): Promise<
  Partial<Record<ArcadeGameId, ArcadeUserBestEntry>>
> {
  const res = await apiJson<ArcadeUserBestsResponse>('/api/arcade/bests', {
    cache: 'no-store',
  });
  return res.bests ?? {};
}

export async function mergeArcadeUserBests(
  bests: ArcadeLocalBests,
): Promise<Partial<Record<ArcadeGameId, ArcadeUserBestEntry>>> {
  const res = await apiJson<ArcadeUserBestsResponse>('/api/arcade/bests/merge', {
    method: 'POST',
    json: { bests },
  });
  return res.bests ?? {};
}

export async function fetchAdminArcadeScores(): Promise<ArcadeAdminScoresResponse> {
  return apiJson<ArcadeAdminScoresResponse>('/api/admin/arcade/scores', {
    cache: 'no-store',
  });
}

export async function deleteAdminArcadeScore(id: string): Promise<{ ok: boolean; id: string }> {
  return apiJson<{ ok: boolean; id: string }>(
    `/api/admin/arcade/scores/${encodeURIComponent(id)}`,
    { method: 'DELETE' },
  );
}

export async function resetAdminArcadeScores(
  payload: { gameId?: ArcadeGameId; all?: boolean },
): Promise<{ ok: boolean; deleted: number }> {
  return apiJson<{ ok: boolean; deleted: number }>('/api/admin/arcade/scores/reset', {
    method: 'POST',
    json: payload,
  });
}

const DIFFICULTY_LABELS: Record<string, string> = {
  beginner: '初级',
  easy: '初级',
  intermediate: '中级',
  medium: '中级',
  expert: '高级',
  hard: '高级',
};

const SNAKE_MODE_LABELS: Record<string, string> = {
  classic: '经典边界',
  walls: '经典边界',
  wrap: '星轨穿墙',
  portal: '星轨穿墙',
  orbit: '星轨穿墙',
};

export function formatArcadeMetaTags(
  gameId: ArcadeGameId,
  meta?: Record<string, string | number | boolean> | null,
): string[] {
  if (!meta || typeof meta !== 'object') return [];
  const tags: string[] = [];

  for (const [key, value] of Object.entries(meta)) {
    if (value === undefined || value === null || value === '') continue;

    if (key === 'difficulty') {
      const str = String(value);
      tags.push(DIFFICULTY_LABELS[str.toLowerCase()] ?? str);
    } else if (key === 'mines' && typeof value === 'number') {
      tags.push(`${value} 雷`);
    } else if (key === 'level' && typeof value === 'number') {
      tags.push(gameId === 'breakout' ? `第 ${value} 关` : `Lv.${value}`);
    } else if (key === 'lines' && typeof value === 'number') {
      tags.push(`消行 ${value}`);
    } else if (key === 'maxTile' && (typeof value === 'number' || typeof value === 'string')) {
      tags.push(`最高 ${value}`);
    } else if (key === 'mode') {
      const str = String(value);
      tags.push(SNAKE_MODE_LABELS[str.toLowerCase()] ?? str);
    } else if (key === 'length' && typeof value === 'number') {
      tags.push(`体长 ${value}`);
    } else if (key === 'maxSpeed' && (typeof value === 'number' || typeof value === 'string')) {
      const formatted = typeof value === 'number' ? value.toFixed(1) : value;
      tags.push(`极速 ${formatted}`);
    } else if (key === 'bricksCleared' && typeof value === 'number') {
      tags.push(`击碎 ${value} 砖`);
    } else if (typeof value === 'boolean') {
      if (value) tags.push(key);
    } else {
      tags.push(`${key} ${String(value)}`);
    }

    if (tags.length >= 3) break;
  }

  return tags;
}

export function formatArcadeTimestamp(iso: string, compact = false): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso || '—';
  const d = new Date(ts);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  if (compact) {
    return `${mm}-${dd} ${hh}:${min}`;
  }
  return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
}
