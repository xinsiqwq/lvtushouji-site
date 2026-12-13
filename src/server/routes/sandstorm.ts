import { Hono } from 'hono';
import { normalizeArenaGameMode } from '../../shared/arena-utils';
import {
  computeEffectiveUnlockedItems,
  isValidParkourTrack,
  isValidSandstormCharm,
  isValidSandstormClientMode,
  isValidSandstormKnife,
  isValidSandstormMap,
  isValidSandstormSkin,
  isValidSandstormWeapon,
  normalizeSandstormMapId,
  normalizeUnlockedItems,
  sanitizeSandstormMutators,
  type SandstormParkourTrack,
} from '../../shared/sandstorm-catalog';
import {
  clampGuestDelta,
  computeMatchXp,
  computeOnlineRatingDelta,
  computeSandstormRank,
  EMPTY_CAREER,
  evaluateSandstormMedals,
  isAvatarPreset,
  mergeCareerStats,
  normalizeCareerStats,
  normalizeRangeBest,
  type SandstormCareerStats,
  type SandstormRangeBest,
} from '../../shared/sandstorm-ranks';
import type {
  ArenaMapId,
  ArenaMatchPlayerStat,
  ArenaMatchRecord,
  SandstormLeaderboardEntry,
  SandstormLeaderboardResponse,
  SandstormMatchHistoryResponse,
  SandstormMatchParticipantRecord,
  SandstormParkourLeaderboardResponse,
  SandstormParkourScoreEntry,
  SandstormParkourSubmitResponse,
  SandstormProfile,
  SandstormProfileResponse,
  SandstormSyncResponse,
} from '../../shared/types';
import {
  CloudSecurityError,
  countRateLimit,
  readBoundedJson,
  requireCloudUser,
} from '../middleware/security';
import type { AppBindings, AppVariables } from '../types';

export const sandstormRoutes = new Hono<{ Bindings: AppBindings; Variables: AppVariables }>();

export type SandstormProfileRow = {
  user_id: string;
  settings_json: string;
  career_total_json: string;
  career_online_json: string;
  online_matches: number;
  online_wins: number;
  online_kills: number;
  online_deaths: number;
  online_headshots: number;
  online_mvps: number;
  online_rating: number;
  total_matches: number;
  total_wins: number;
  total_kills: number;
  total_deaths: number;
  total_headshots: number;
  total_mvps: number;
  total_xp: number;
  medals_json: string;
  unlocked_items_json?: string;
  parkour_best_ms?: number;
  updated_at: string;
};

type ParkourScoreRow = {
  id: string;
  user_id: string;
  username: string;
  display_name?: string | null;
  map_id: string;
  track: string;
  time_ms: number;
  checkpoints_used: number;
  peak_speed: number;
  created_at: string;
};

type LeaderboardRow = {
  user_id: string;
  username: string;
  display_name: string;
  avatar_preset: string;
  online_rating: number;
  online_matches: number;
  online_wins: number;
  online_kills: number;
  online_deaths: number;
  online_headshots: number;
  online_mvps: number;
  total_matches: number;
  total_wins: number;
  total_kills: number;
  total_deaths: number;
  total_headshots: number;
  total_mvps: number;
  total_xp: number;
  medals_json: string;
  parkour_best_ms?: number;
};

type MatchParticipantJoinedRow = {
  match_id: string;
  room_code: string;
  source: 'online' | 'solo';
  mode: string;
  map_id: string;
  winner_team: string;
  score_red: number;
  score_blue: number;
  won: number;
  kills: number;
  deaths: number;
  headshots: number;
  is_mvp: number;
  created_at: string;
};

const VALID_DIFFS = new Set(['easy', 'normal', 'hard', 'cosmic']);
const VALID_COLORBLIND = new Set(['default', 'protanopia', 'deuteranopia', 'tritanopia']);
const VALID_BIND_KEYS = new Set([
  'fwd',
  'back',
  'left',
  'right',
  'jump',
  'duck',
  'duckAlt',
  'walk',
  'reload',
  'use',
  'drop',
  'inspect',
  'ping',
  'radio',
  'buy',
  'quickBuy',
  'rebuy',
  'lastWeapon',
  'score',
  'nadeHe',
  'nadeFlash',
  'nadeSmoke',
  'nadeMoly',
  'nadeDecoy',
  'scopeZoom',
  'skill',
  'parkourSave',
  'parkourLoad',
  'fullscreen',
  'testFire',
]);

const VALID_KEY_RE = /^[a-z0-9_-]{1,24}$/i;
const VALID_BIND_VAL_RE = /^[A-Za-z0-9_]{0,24}$/;
const VALID_CONTRACT_KEY_RE = /^[a-z0-9_.:-]{1,48}$/i;
const PARKOUR_MAP_IDS: ReadonlySet<ArenaMapId> = new Set<ArenaMapId>(['orbital', 'iwanna']);

const SYNC_MAX_MATCHES_PER_CALL = 20;
const SYNC_MAX_KILLS_PER_CALL = 300;
const SYNC_MAX_DEATHS_PER_CALL = 300;
const SYNC_MAX_ASSISTS_PER_CALL = 300;
const SYNC_MAX_DAMAGE_PER_CALL = 60_000;
const SYNC_MAX_WEAPON_KILLS_PER_WEAPON = 150;
const SYNC_MAX_XP_PER_CALL = 2_000;
const SYNC_MAX_MATCHES_PER_DAY = 30;
const SYNC_MAX_KILLS_PER_DAY = 400;
const SYNC_MAX_XP_PER_DAY = 3_000;

function isValidParkourMap(raw: string): raw is ArenaMapId {
  return isValidSandstormMap(raw) && PARKOUR_MAP_IDS.has(raw);
}

type CareerSyncMeta = {
  lastSyncedDeltaAt: string;
  syncBudgetDay: string;
  syncDayMatches: number;
  syncDayKills: number;
  syncDayXp: number;
};

function extractCareerSyncMeta(rawCareerTotalJson: string): CareerSyncMeta {
  const obj = parseJsonObject(rawCareerTotalJson);
  return {
    lastSyncedDeltaAt: typeof obj._lastSyncedDeltaAt === 'string' ? obj._lastSyncedDeltaAt : '',
    syncBudgetDay: typeof obj._syncBudgetDay === 'string' ? obj._syncBudgetDay : '',
    syncDayMatches: Math.max(0, Math.round(Number(obj._syncDayMatches) || 0)),
    syncDayKills: Math.max(0, Math.round(Number(obj._syncDayKills) || 0)),
    syncDayXp: Math.max(0, Math.round(Number(obj._syncDayXp) || 0)),
  };
}

function tightenGuestSyncDelta(
  raw: unknown,
  remainingDayMatches: number,
  remainingDayKills: number,
): SandstormCareerStats {
  const base = clampGuestDelta(raw);
  const matches = Math.max(0, Math.min(base.matches, SYNC_MAX_MATCHES_PER_CALL, remainingDayMatches));
  const wins = Math.min(matches, base.wins);
  const mvps = Math.min(matches, base.mvps);
  const kills = Math.max(0, Math.min(base.kills, SYNC_MAX_KILLS_PER_CALL, remainingDayKills));
  const deaths = Math.max(0, Math.min(base.deaths, SYNC_MAX_DEATHS_PER_CALL));
  const assists = Math.max(0, Math.min(base.assists, SYNC_MAX_ASSISTS_PER_CALL));
  const headshots = Math.min(kills, base.headshots);
  const damage = Math.max(0, Math.min(base.damage, SYNC_MAX_DAMAGE_PER_CALL));

  const weapons: Record<string, number> = {};
  let remainingWeaponKills = kills;
  for (const [k, v] of Object.entries(base.weapons)) {
    if (remainingWeaponKills <= 0) break;
    if (!isValidSandstormWeapon(k)) continue;
    const clamped = Math.min(remainingWeaponKills, SYNC_MAX_WEAPON_KILLS_PER_WEAPON, v);
    if (clamped > 0) {
      weapons[k] = clamped;
      remainingWeaponKills -= clamped;
    }
  }

  const maps: SandstormCareerStats['maps'] = {};
  for (const [k, v] of Object.entries(base.maps)) {
    const played = Math.min(matches, v.played);
    if (played > 0) {
      maps[k] = { played, wins: Math.min(played, v.wins) };
    }
  }

  return {
    matches,
    wins,
    kills,
    deaths,
    assists,
    headshots,
    damage,
    mvps,
    weapons,
    maps,
    ...(base.updatedAt ? { updatedAt: base.updatedAt } : {}),
  };
}

type ArenaMatchPlayerWithWeapons = ArenaMatchPlayerStat & {
  weaponKills?: unknown;
  weapons?: unknown;
};

function extractPlayerWeaponKills(player: ArenaMatchPlayerStat): Record<string, number> {
  const withWeapons = player as ArenaMatchPlayerWithWeapons;
  const raw = withWeapons.weaponKills ?? withWeapons.weapons;
  if (!isPlainObject(raw) || player.kills <= 0) return {};
  const out: Record<string, number> = {};
  let remaining = Math.max(0, Math.floor(player.kills));
  let count = 0;
  for (const [rawWid, rawVal] of Object.entries(raw)) {
    if (count >= 32 || remaining <= 0) break;
    const wid = rawWid.trim().toLowerCase();
    if (!isValidSandstormWeapon(wid)) continue;
    const n = typeof rawVal === 'number' ? rawVal : Number(rawVal);
    if (!Number.isFinite(n) || n <= 0) continue;
    const clamped = Math.min(remaining, Math.floor(n));
    if (clamped > 0) {
      out[wid] = (out[wid] ?? 0) + clamped;
      remaining -= clamped;
      count += 1;
    }
  }
  return out;
}

const NUMERIC_SETTING_BOUNDS: Record<string, [number, number, boolean?]> = {
  sens: [0.1, 8],
  zoomSens: [0.3, 2],
  crossSize: [0, 20],
  crossGap: [-2, 20],
  crossThick: [1, 6],
  vmFov: [54, 68, true],
  vmX: [-2.5, 2.5],
  vmY: [-2, 2],
  vmZ: [-2, 2],
  camBob: [0, 1.5],
  volume: [0, 1],
  volSfx: [0, 1],
  volAmb: [0, 1],
  volUi: [0, 1],
  renderScale: [0.5, 1],
  fov: [80, 106, true],
  sharpness: [0, 1],
  hudScale: [0.75, 1.35],
  radarZoom: [0.65, 1.6],
  lastSize: [1, 5, true],
  wear: [0, 0.75],
};

const BOOLEAN_SETTING_KEYS = new Set([
  'rawInput',
  'invertY',
  'slide',
  'toggleCrouch',
  'kbLock',
  'autoFullscreen',
  'killcamEnabled',
  'autoReload',
  'lowGrav',
  'specFirstPerson',
  'crossDot',
  'crossOutline',
  'crossFollow',
  'hitmarker',
  'vmBob',
  'leftHand',
  'muted',
  'tinnitusOff',
  'showFps',
  'motionFx',
  'fxShake',
  'fxGrain',
  'fxVignette',
  'fxWeather',
  'darkFlash',
  'radarNorthLock',
  'autoOpenBuy',
  'qualityChosen',
  'glbModels',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function clampNumber(raw: unknown, min: number, max: number, integer = false): number | null {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return null;
  const clamped = Math.min(max, Math.max(min, n));
  return integer ? Math.round(clamped) : Math.round(clamped * 1000) / 1000;
}

function parseJsonObject(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return isPlainObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function parseMedalsArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((m): m is string => typeof m === 'string')
      : [];
  } catch {
    return [];
  }
}

function sanitizeSkinsMap(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isPlainObject(raw)) return out;
  let count = 0;
  for (const [wid, skinId] of Object.entries(raw)) {
    if (count >= 64) break;
    const cleanWid = wid.trim().toLowerCase();
    if (!VALID_KEY_RE.test(cleanWid) || typeof skinId !== 'string') continue;
    const cleanSkin = skinId.trim().toLowerCase();
    if (!isValidSandstormSkin(cleanSkin) || cleanSkin === 'default') continue;
    out[cleanWid] = cleanSkin;
    count += 1;
  }
  return out;
}

function sanitizeWeaponCharmsMap(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isPlainObject(raw)) return out;
  let count = 0;
  for (const [wid, charmId] of Object.entries(raw)) {
    if (count >= 64) break;
    const cleanWid = wid.trim().toLowerCase();
    if (!VALID_KEY_RE.test(cleanWid) || typeof charmId !== 'string') continue;
    const cleanCharm = charmId.trim().toLowerCase();
    if (!isValidSandstormCharm(cleanCharm, false)) continue;
    out[cleanWid] = cleanCharm;
    count += 1;
  }
  return out;
}

function sanitizeWeaponWearMap(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!isPlainObject(raw)) return out;
  let count = 0;
  for (const [wid, val] of Object.entries(raw)) {
    if (count >= 64) break;
    const cleanWid = wid.trim().toLowerCase();
    if (!VALID_KEY_RE.test(cleanWid)) continue;
    const n = clampNumber(val, 0, 0.75, false);
    if (n !== null) {
      out[cleanWid] = n;
      count += 1;
    }
  }
  return out;
}

function sanitizeStatTrakMap(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!isPlainObject(raw)) return out;
  let count = 0;
  for (const [wid, val] of Object.entries(raw)) {
    if (count >= 64) break;
    const cleanWid = wid.trim().toLowerCase();
    if (!VALID_KEY_RE.test(cleanWid)) continue;
    const n = clampNumber(val, 0, 2_000_000, true);
    if (n !== null && n > 0) {
      out[cleanWid] = n;
      count += 1;
    }
  }
  return out;
}

function sanitizeLoadoutMap(raw: unknown): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  if (!isPlainObject(raw)) return out;
  for (const team of ['CT', 'T'] as const) {
    const teamRaw = raw[team];
    if (!isPlainObject(teamRaw)) continue;
    const cleanTeam: Record<string, string> = {};
    let count = 0;
    for (const [slotKey, wid] of Object.entries(teamRaw)) {
      if (count >= 16) break;
      const cleanSlot = slotKey.trim().toLowerCase();
      if (!VALID_KEY_RE.test(cleanSlot) || typeof wid !== 'string') continue;
      const cleanWid = wid.trim().toLowerCase();
      if (!isValidSandstormWeapon(cleanWid)) continue;
      cleanTeam[cleanSlot] = cleanWid;
      count += 1;
    }
    if (Object.keys(cleanTeam).length > 0) {
      out[team] = cleanTeam;
    }
  }
  return out;
}

function sanitizeContractsState(raw: unknown): Record<string, unknown> {
  if (!isPlainObject(raw)) return {};
  const out: Record<string, unknown> = {};
  if (typeof raw.daySeed === 'string' && VALID_CONTRACT_KEY_RE.test(raw.daySeed.trim())) {
    out.daySeed = raw.daySeed.trim();
  }
  if (typeof raw.weekSeed === 'string' && VALID_CONTRACT_KEY_RE.test(raw.weekSeed.trim())) {
    out.weekSeed = raw.weekSeed.trim();
  }
  if (isPlainObject(raw.progress)) {
    const progress: Record<string, number> = {};
    let count = 0;
    for (const [k, v] of Object.entries(raw.progress)) {
      if (count >= 48) break;
      const cleanK = k.trim();
      if (!VALID_CONTRACT_KEY_RE.test(cleanK)) continue;
      const n = clampNumber(v, 0, 1_000_000, false);
      if (n !== null && n >= 0) {
        progress[cleanK] = n;
        count += 1;
      }
    }
    if (Object.keys(progress).length > 0) out.progress = progress;
  }
  if (Array.isArray(raw.claimed)) {
    const claimed: string[] = [];
    for (const item of raw.claimed) {
      if (claimed.length >= 48) break;
      if (typeof item !== 'string') continue;
      const clean = item.trim();
      if (VALID_CONTRACT_KEY_RE.test(clean) && !claimed.includes(clean)) {
        claimed.push(clean);
      }
    }
    if (claimed.length > 0) out.claimed = claimed;
  }
  if (typeof raw.updatedAt === 'string' && Number.isFinite(Date.parse(raw.updatedAt))) {
    out.updatedAt = raw.updatedAt;
  }
  return out;
}

function sanitizeBindsMap(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isPlainObject(raw)) return out;
  for (const [action, code] of Object.entries(raw)) {
    if (!VALID_BIND_KEYS.has(action) || typeof code !== 'string') continue;
    const cleanCode = code.trim().slice(0, 24);
    if (!VALID_BIND_VAL_RE.test(cleanCode)) continue;
    out[action] = cleanCode;
  }
  return out;
}

function sanitizeMutators(raw: unknown): string[] {
  return sanitizeSandstormMutators(raw);
}

function mergeRangeBest(a: SandstormRangeBest, b: SandstormRangeBest): SandstormRangeBest {
  const kills = Math.max(a.kills, b.kills);
  const hsRate = Math.max(a.hsRate, b.hsRate);
  let avgMs = 0;
  if (a.avgMs > 0 && b.avgMs > 0) {
    avgMs = Math.min(a.avgMs, b.avgMs);
  } else {
    avgMs = Math.max(a.avgMs, b.avgMs);
  }
  return { kills, hsRate, avgMs };
}

function sanitizeSandstormSettings(raw: unknown): Record<string, unknown> {
  if (!isPlainObject(raw)) return {};
  const out: Record<string, unknown> = {};

  for (const [key, [min, max, isInt]] of Object.entries(NUMERIC_SETTING_BOUNDS)) {
    if (raw[key] === undefined) continue;
    const n = clampNumber(raw[key], min, max, Boolean(isInt));
    if (n !== null) out[key] = n;
  }

  for (const key of BOOLEAN_SETTING_KEYS) {
    if (typeof raw[key] === 'boolean') {
      out[key] = raw[key];
    }
  }

  if (raw.moveMode === 'walk' || raw.moveMode === 'sprint') out.moveMode = raw.moveMode;
  if (typeof raw.knife === 'string' && isValidSandstormKnife(raw.knife)) out.knife = raw.knife;
  if (typeof raw.map === 'string' && isValidSandstormMap(raw.map)) out.map = raw.map;
  if (typeof raw.charm === 'string' && isValidSandstormCharm(raw.charm, true)) {
    out.charm = raw.charm;
  }
  if (typeof raw.parkourTrack === 'string' && isValidParkourTrack(raw.parkourTrack)) {
    out.parkourTrack = raw.parkourTrack;
  }
  if (typeof raw.lastDiff === 'string' && VALID_DIFFS.has(raw.lastDiff)) {
    out.lastDiff = raw.lastDiff;
  }
  if (raw.scopeMode === 'toggle' || raw.scopeMode === 'hold') out.scopeMode = raw.scopeMode;
  if (raw.wheelMode === 'weapon' || raw.wheelMode === 'jump') out.wheelMode = raw.wheelMode;
  if (raw.crossStyle === 'static' || raw.crossStyle === 'dynamic') out.crossStyle = raw.crossStyle;
  if (typeof raw.crossColor === 'string' && /^#[0-9a-f]{6}$/i.test(raw.crossColor.trim())) {
    out.crossColor = raw.crossColor.trim().toLowerCase();
  }
  if (
    raw.quality === 'low' ||
    raw.quality === 'medium' ||
    raw.quality === 'high' ||
    raw.quality === 'ultra'
  ) {
    out.quality = raw.quality;
  }
  if (typeof raw.colorblind === 'string' && VALID_COLORBLIND.has(raw.colorblind)) {
    out.colorblind = raw.colorblind;
  }
  if (typeof raw.lastMode === 'string' && isValidSandstormClientMode(raw.lastMode)) {
    out.lastMode = raw.lastMode;
  }
  if (raw.lastTeam === 'CT' || raw.lastTeam === 'T') {
    out.lastTeam = raw.lastTeam;
  }

  if (Array.isArray(raw.mutators)) {
    out.mutators = sanitizeMutators(raw.mutators);
  }
  if (isPlainObject(raw.binds)) {
    out.binds = sanitizeBindsMap(raw.binds);
  }
  if (isPlainObject(raw.skins)) {
    out.skins = sanitizeSkinsMap(raw.skins);
  }
  if (isPlainObject(raw.weaponCharms)) {
    out.weaponCharms = sanitizeWeaponCharmsMap(raw.weaponCharms);
  }
  if (isPlainObject(raw.weaponWear)) {
    out.weaponWear = sanitizeWeaponWearMap(raw.weaponWear);
  }
  if (isPlainObject(raw.stattrak)) {
    out.stattrak = sanitizeStatTrakMap(raw.stattrak);
  }
  if (isPlainObject(raw.weaponKills)) {
    out.weaponKills = sanitizeStatTrakMap(raw.weaponKills);
  }
  if (isPlainObject(raw.loadout)) {
    const cleanLoadout = sanitizeLoadoutMap(raw.loadout);
    if (Object.keys(cleanLoadout).length > 0) out.loadout = cleanLoadout;
  }
  if (isPlainObject(raw.contracts)) {
    const cleanContracts = sanitizeContractsState(raw.contracts);
    if (Object.keys(cleanContracts).length > 0) out.contracts = cleanContracts;
  }
  if (isPlainObject(raw.rangeBest)) {
    out.rangeBest = normalizeRangeBest(raw.rangeBest);
  }

  return out;
}

function mergeStatTrakMaps(
  existing: Record<string, number>,
  incoming: Record<string, number>,
): Record<string, number> {
  const merged: Record<string, number> = { ...existing };
  for (const [wid, count] of Object.entries(incoming)) {
    if (Object.keys(merged).length >= 64 && merged[wid] === undefined) continue;
    merged[wid] = Math.max(merged[wid] ?? 0, count);
  }
  return merged;
}

function mergeContractsState(
  existingRaw: unknown,
  incomingRaw: unknown,
  preferIncomingSeeds: boolean,
): Record<string, unknown> | undefined {
  const existing = sanitizeContractsState(existingRaw);
  const incoming = sanitizeContractsState(incomingRaw);
  if (Object.keys(existing).length === 0 && Object.keys(incoming).length === 0) return undefined;

  const base = preferIncomingSeeds ? { ...existing, ...incoming } : { ...incoming, ...existing };
  const existingProg = isPlainObject(existing.progress)
    ? (existing.progress as Record<string, number>)
    : {};
  const incomingProg = isPlainObject(incoming.progress)
    ? (incoming.progress as Record<string, number>)
    : {};
  const mergedProg: Record<string, number> = { ...existingProg };
  for (const [k, v] of Object.entries(incomingProg)) {
    if (Object.keys(mergedProg).length >= 48 && mergedProg[k] === undefined) continue;
    mergedProg[k] = Math.max(mergedProg[k] ?? 0, v);
  }
  if (Object.keys(mergedProg).length > 0) base.progress = mergedProg;

  const claimedSet = new Set<string>([
    ...(Array.isArray(existing.claimed) ? (existing.claimed as string[]) : []),
    ...(Array.isArray(incoming.claimed) ? (incoming.claimed as string[]) : []),
  ]);
  if (claimedSet.size > 0) {
    base.claimed = [...claimedSet].slice(0, 48);
  }
  return base;
}

function mergeSettingsForPut(
  existingRaw: Record<string, unknown>,
  incomingRaw: Record<string, unknown>,
  topLevelRangeBest?: SandstormRangeBest | null,
): Record<string, unknown> {
  const existing = sanitizeSandstormSettings(existingRaw);
  const incoming = sanitizeSandstormSettings(incomingRaw);
  const out: Record<string, unknown> = { ...existing, ...incoming };

  if (isPlainObject(existing.binds) || isPlainObject(incoming.binds)) {
    out.binds = {
      ...(isPlainObject(existing.binds) ? existing.binds : {}),
      ...(isPlainObject(incoming.binds) ? incoming.binds : {}),
    };
  }

  const existingSt = sanitizeStatTrakMap(existing.stattrak);
  const incomingSt = sanitizeStatTrakMap(incoming.stattrak);
  const mergedSt = mergeStatTrakMaps(existingSt, incomingSt);
  if (Object.keys(mergedSt).length > 0) {
    out.stattrak = mergedSt;
  } else {
    delete out.stattrak;
  }

  const existingWk = sanitizeStatTrakMap(existing.weaponKills);
  const incomingWk = sanitizeStatTrakMap(incoming.weaponKills);
  const mergedWk = mergeStatTrakMaps(existingWk, incomingWk);
  if (Object.keys(mergedWk).length > 0) {
    out.weaponKills = mergedWk;
  } else {
    delete out.weaponKills;
  }

  const mergedContracts = mergeContractsState(existing.contracts, incoming.contracts, true);
  if (mergedContracts) {
    out.contracts = mergedContracts;
  } else {
    delete out.contracts;
  }

  const existingRb = normalizeRangeBest(existing.rangeBest);
  const incomingRb = normalizeRangeBest(incoming.rangeBest);
  const combinedRb = topLevelRangeBest
    ? mergeRangeBest(mergeRangeBest(existingRb, incomingRb), topLevelRangeBest)
    : mergeRangeBest(existingRb, incomingRb);
  if (combinedRb.kills > 0 || combinedRb.hsRate > 0 || combinedRb.avgMs > 0) {
    out.rangeBest = combinedRb;
  }

  return out;
}

function mergeSettingsForSync(
  existingRaw: Record<string, unknown>,
  incomingRaw: Record<string, unknown>,
  topLevelRangeBest?: SandstormRangeBest | null,
): Record<string, unknown> {
  const existing = sanitizeSandstormSettings(existingRaw);
  const incoming = sanitizeSandstormSettings(incomingRaw);
  const out: Record<string, unknown> = { ...incoming, ...existing };

  if (isPlainObject(existing.binds) || isPlainObject(incoming.binds)) {
    out.binds = {
      ...(isPlainObject(incoming.binds) ? incoming.binds : {}),
      ...(isPlainObject(existing.binds) ? existing.binds : {}),
    };
  }

  const existingSkins = sanitizeSkinsMap(existing.skins);
  const incomingSkins = sanitizeSkinsMap(incoming.skins);
  const mergedSkins = { ...incomingSkins, ...existingSkins };
  if (Object.keys(mergedSkins).length > 0) {
    out.skins = mergedSkins;
  }

  const existingCharms = sanitizeWeaponCharmsMap(existing.weaponCharms);
  const incomingCharms = sanitizeWeaponCharmsMap(incoming.weaponCharms);
  const mergedCharms = { ...incomingCharms, ...existingCharms };
  if (Object.keys(mergedCharms).length > 0) {
    out.weaponCharms = mergedCharms;
  }

  const existingWear = sanitizeWeaponWearMap(existing.weaponWear);
  const incomingWear = sanitizeWeaponWearMap(incoming.weaponWear);
  const mergedWear = { ...incomingWear, ...existingWear };
  if (Object.keys(mergedWear).length > 0) {
    out.weaponWear = mergedWear;
  }

  if (typeof existing.knife === 'string' && isValidSandstormKnife(existing.knife)) {
    out.knife = existing.knife;
  } else if (typeof incoming.knife === 'string' && isValidSandstormKnife(incoming.knife)) {
    out.knife = incoming.knife;
  }

  const existingSt = sanitizeStatTrakMap(existing.stattrak);
  const incomingSt = sanitizeStatTrakMap(incoming.stattrak);
  const mergedSt = mergeStatTrakMaps(existingSt, incomingSt);
  if (Object.keys(mergedSt).length > 0) {
    out.stattrak = mergedSt;
  }

  const existingWk = sanitizeStatTrakMap(existing.weaponKills);
  const incomingWk = sanitizeStatTrakMap(incoming.weaponKills);
  const mergedWk = mergeStatTrakMaps(existingWk, incomingWk);
  if (Object.keys(mergedWk).length > 0) {
    out.weaponKills = mergedWk;
  }

  const mergedContracts = mergeContractsState(existing.contracts, incoming.contracts, false);
  if (mergedContracts) {
    out.contracts = mergedContracts;
  }

  const existingRb = normalizeRangeBest(existing.rangeBest);
  const incomingRb = normalizeRangeBest(incoming.rangeBest);
  const combinedRb = topLevelRangeBest
    ? mergeRangeBest(mergeRangeBest(existingRb, incomingRb), topLevelRangeBest)
    : mergeRangeBest(existingRb, incomingRb);
  if (combinedRb.kills > 0 || combinedRb.hsRate > 0 || combinedRb.avgMs > 0) {
    out.rangeBest = combinedRb;
  }

  return out;
}

function computeDeltaXp(delta: SandstormCareerStats): number {
  const matches = Math.max(0, Math.min(200, Math.round(delta.matches || 0)));
  if (matches === 0) return 0;

  const wins = Math.max(0, Math.min(matches, Math.round(delta.wins || 0)));
  const mvps = Math.max(0, Math.min(matches, Math.round(delta.mvps || 0)));
  const kills = Math.max(0, Math.round(delta.kills || 0));
  const headshots = Math.max(0, Math.min(kills, Math.round(delta.headshots || 0)));
  const assists = Math.max(0, Math.round(delta.assists || 0));

  const baseK = Math.floor(kills / matches);
  const remK = kills % matches;
  const baseH = Math.floor(headshots / matches);
  const remH = headshots % matches;
  const baseA = Math.floor(assists / matches);
  const remA = assists % matches;

  let xp = 0;
  for (let i = 0; i < matches; i += 1) {
    const k = baseK + (i < remK ? 1 : 0);
    const h = Math.min(k, baseH + (i < remH ? 1 : 0));
    const a = baseA + (i < remA ? 1 : 0);
    xp += computeMatchXp('solo', i < wins, { kills: k, headshots: h, assists: a }, i < mvps);
  }
  return xp;
}

function enforceCosmeticEntitlements(
  settings: Record<string, unknown>,
  effectiveUnlocked: { skins: readonly string[]; charms: readonly string[] },
): Record<string, unknown> {
  const allowedSkins = new Set(effectiveUnlocked.skins);
  const allowedCharms = new Set(effectiveUnlocked.charms);
  const out: Record<string, unknown> = { ...settings };

  if (typeof out.charm === 'string' && out.charm !== 'none' && !allowedCharms.has(out.charm)) {
    out.charm = 'none';
  }

  if (isPlainObject(out.skins)) {
    const filtered: Record<string, string> = {};
    for (const [wid, skinId] of Object.entries(out.skins)) {
      if (typeof skinId === 'string' && skinId !== 'default' && allowedSkins.has(skinId)) {
        filtered[wid] = skinId;
      }
    }
    if (Object.keys(filtered).length > 0) {
      out.skins = filtered;
    } else {
      delete out.skins;
    }
  }

  if (isPlainObject(out.weaponCharms)) {
    const filtered: Record<string, string> = {};
    for (const [wid, charmId] of Object.entries(out.weaponCharms)) {
      if (typeof charmId === 'string' && charmId !== 'none' && allowedCharms.has(charmId)) {
        filtered[wid] = charmId;
      }
    }
    if (Object.keys(filtered).length > 0) {
      out.weaponCharms = filtered;
    } else {
      delete out.weaponCharms;
    }
  }

  return out;
}

function authoritativeWeaponKillsForUnlock(
  careerWeapons: Record<string, number>,
): Record<string, number> {
  return sanitizeStatTrakMap(careerWeapons);
}

export function mapSandstormProfileRow(
  row: SandstormProfileRow,
  opts?: { isAdmin?: boolean },
): SandstormProfile {
  const settings = sanitizeSandstormSettings(parseJsonObject(row.settings_json));
  let careerTotal: SandstormCareerStats = { ...EMPTY_CAREER, weapons: {}, maps: {} };
  try {
    careerTotal = normalizeCareerStats(JSON.parse(row.career_total_json));
  } catch {
    /* fallback to empty */
  }

  let careerOnline: SandstormCareerStats = { ...EMPTY_CAREER, weapons: {}, maps: {} };
  try {
    careerOnline = normalizeCareerStats(JSON.parse(row.career_online_json));
  } catch {
    /* fallback to empty */
  }

  const existingMedals = parseMedalsArray(row.medals_json);
  const rangeBest = normalizeRangeBest(settings.rangeBest);
  const medals = evaluateSandstormMedals(
    {
      matches: Number(row.total_matches),
      wins: Number(row.total_wins),
      kills: Number(row.total_kills),
      headshots: Number(row.total_headshots),
      mvps: Number(row.total_mvps),
    },
    {
      matches: Number(row.online_matches),
      wins: Number(row.online_wins),
      kills: Number(row.online_kills),
      headshots: Number(row.online_headshots),
      mvps: Number(row.online_mvps),
    },
    rangeBest,
    existingMedals,
  );

  const totalXp = Math.max(0, Number(row.total_xp));
  const parkourBestMs = Math.max(0, Math.round(Number(row.parkour_best_ms) || 0));
  const unlockedItems = normalizeUnlockedItems(row.unlocked_items_json ?? '{}');
  const isAdmin = Boolean(opts?.isAdmin);
  const effectiveUnlocked = computeEffectiveUnlockedItems({
    isAdmin,
    unlockedItems,
    totalXp,
    totalKills: Number(row.total_kills),
    parkourBestMs,
    weaponKills: authoritativeWeaponKillsForUnlock(careerTotal.weapons),
  });
  const entitledSettings = enforceCosmeticEntitlements(settings, effectiveUnlocked);

  return {
    userId: row.user_id,
    settings: entitledSettings,
    careerTotal,
    careerOnline,
    onlineMatches: Number(row.online_matches),
    onlineWins: Number(row.online_wins),
    onlineKills: Number(row.online_kills),
    onlineDeaths: Number(row.online_deaths),
    onlineHeadshots: Number(row.online_headshots),
    onlineMvps: Number(row.online_mvps),
    onlineRating: Number(row.online_rating),
    totalMatches: Number(row.total_matches),
    totalWins: Number(row.total_wins),
    totalKills: Number(row.total_kills),
    totalDeaths: Number(row.total_deaths),
    totalHeadshots: Number(row.total_headshots),
    totalMvps: Number(row.total_mvps),
    totalXp,
    rank: computeSandstormRank(totalXp),
    medals,
    unlockedItems,
    effectiveUnlocked,
    parkourBestMs,
    isAdmin,
    updatedAt: row.updated_at,
  };
}

export async function ensureSandstormProfileRow(
  db: D1Database,
  userId: string,
): Promise<SandstormProfileRow> {
  const existing = await db
    .prepare('SELECT * FROM sandstorm_profiles WHERE user_id = ?')
    .bind(userId)
    .first<SandstormProfileRow>();
  if (existing) return existing;

  const nowIso = new Date().toISOString();
  await db
    .prepare('INSERT OR IGNORE INTO sandstorm_profiles (user_id, updated_at) VALUES (?, ?)')
    .bind(userId, nowIso)
    .run();

  const created = await db
    .prepare('SELECT * FROM sandstorm_profiles WHERE user_id = ?')
    .bind(userId)
    .first<SandstormProfileRow>();
  if (created) return created;

  return {
    user_id: userId,
    settings_json: '{}',
    career_total_json: '{}',
    career_online_json: '{}',
    online_matches: 0,
    online_wins: 0,
    online_kills: 0,
    online_deaths: 0,
    online_headshots: 0,
    online_mvps: 0,
    online_rating: 1000,
    total_matches: 0,
    total_wins: 0,
    total_kills: 0,
    total_deaths: 0,
    total_headshots: 0,
    total_mvps: 0,
    total_xp: 0,
    medals_json: '[]',
    unlocked_items_json: '{}',
    parkour_best_ms: 0,
    updated_at: nowIso,
  };
}

export async function getUserSandstormRankId(db: D1Database, userId: string): Promise<string> {
  const row = await db
    .prepare('SELECT total_xp FROM sandstorm_profiles WHERE user_id = ?')
    .bind(userId)
    .first<{ total_xp: number }>();
  const xp = row ? Math.max(0, Number(row.total_xp) || 0) : 0;
  return computeSandstormRank(xp).rank.id;
}

function buildPersistSandstormProfileStatement(
  db: D1Database,
  profile: SandstormProfile,
  syncMeta?: CareerSyncMeta,
): D1PreparedStatement {
  const careerPayload: Record<string, unknown> = { ...profile.careerTotal };
  if (syncMeta?.lastSyncedDeltaAt) {
    careerPayload._lastSyncedDeltaAt = syncMeta.lastSyncedDeltaAt;
  }
  if (syncMeta?.syncBudgetDay) {
    careerPayload._syncBudgetDay = syncMeta.syncBudgetDay;
    careerPayload._syncDayMatches = syncMeta.syncDayMatches;
    careerPayload._syncDayKills = syncMeta.syncDayKills;
    careerPayload._syncDayXp = syncMeta.syncDayXp;
  }
  const careerTotalJson = JSON.stringify(careerPayload);
  const unlockedItemsJson = JSON.stringify(normalizeUnlockedItems(profile.unlockedItems));
  const parkourBestMs = Math.max(0, Math.round(Number(profile.parkourBestMs) || 0));
  return db
    .prepare(
      `INSERT INTO sandstorm_profiles (
         user_id, settings_json, career_total_json, career_online_json,
         online_matches, online_wins, online_kills, online_deaths, online_headshots, online_mvps, online_rating,
         total_matches, total_wins, total_kills, total_deaths, total_headshots, total_mvps, total_xp,
         medals_json, unlocked_items_json, parkour_best_ms, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         settings_json = excluded.settings_json,
         career_total_json = excluded.career_total_json,
         career_online_json = excluded.career_online_json,
         online_matches = excluded.online_matches,
         online_wins = excluded.online_wins,
         online_kills = excluded.online_kills,
         online_deaths = excluded.online_deaths,
         online_headshots = excluded.online_headshots,
         online_mvps = excluded.online_mvps,
         online_rating = excluded.online_rating,
         total_matches = excluded.total_matches,
         total_wins = excluded.total_wins,
         total_kills = excluded.total_kills,
         total_deaths = excluded.total_deaths,
         total_headshots = excluded.total_headshots,
         total_mvps = excluded.total_mvps,
         total_xp = excluded.total_xp,
         medals_json = excluded.medals_json,
         unlocked_items_json = excluded.unlocked_items_json,
         parkour_best_ms = excluded.parkour_best_ms,
         updated_at = excluded.updated_at`,
    )
    .bind(
      profile.userId,
      JSON.stringify(profile.settings),
      careerTotalJson,
      JSON.stringify(profile.careerOnline),
      profile.onlineMatches,
      profile.onlineWins,
      profile.onlineKills,
      profile.onlineDeaths,
      profile.onlineHeadshots,
      profile.onlineMvps,
      profile.onlineRating,
      profile.totalMatches,
      profile.totalWins,
      profile.totalKills,
      profile.totalDeaths,
      profile.totalHeadshots,
      profile.totalMvps,
      profile.totalXp,
      JSON.stringify(profile.medals),
      unlockedItemsJson,
      parkourBestMs,
      profile.updatedAt,
    );
}

async function persistSandstormProfile(
  db: D1Database,
  profile: SandstormProfile,
  syncMeta?: CareerSyncMeta,
): Promise<void> {
  await buildPersistSandstormProfileStatement(db, profile, syncMeta).run();
}

export async function recordSandstormMatchResults(
  db: D1Database,
  record: ArenaMatchRecord,
  callerUserId?: string,
): Promise<{
  profile: SandstormProfile | null;
  newlyEarnedMedals: string[];
  settledParticipants: number;
}> {
  const seenUsers = new Set<string>();
  const rankedPlayers = [...record.players].sort(
    (a, b) => b.kills - a.kills || b.damage - a.damage || b.score - a.score || a.deaths - b.deaths,
  );
  const topPlayerId = rankedPlayers[0]?.id ?? null;

  const participantUids: string[] = [];
  for (const player of rankedPlayers) {
    const uid = typeof player.userId === 'string' ? player.userId.trim() : '';
    if (uid && !player.isBot && !participantUids.includes(uid)) {
      participantUids.push(uid);
    }
  }
  const adminRoleMap = new Map<string, boolean>();
  if (participantUids.length > 0) {
    const placeholders = participantUids.map(() => '?').join(', ');
    const roleRows = await db
      .prepare(`SELECT id, role FROM users WHERE id IN (${placeholders})`)
      .bind(...participantUids)
      .all<{ id: string; role: string }>();
    for (const r of roleRows.results) {
      adminRoleMap.set(r.id, r.role === 'admin');
    }
  }

  let mvpClaimed = false;
  let callerProfile: SandstormProfile | null = null;
  let callerNewMedals: string[] = [];
  let settledParticipants = 0;

  for (const player of rankedPlayers) {
    const uid = typeof player.userId === 'string' ? player.userId.trim() : '';
    if (!uid || player.isBot || seenUsers.has(uid)) continue;
    seenUsers.add(uid);

    const isAdmin = adminRoleMap.get(uid) === true;

    const existingParticipant = await db
      .prepare('SELECT 1 AS ok FROM arena_match_participants WHERE match_id = ? AND user_id = ?')
      .bind(record.id, uid)
      .first<{ ok: number }>();
    if (existingParticipant) {
      if (callerUserId && uid === callerUserId) {
        const existingRow = await ensureSandstormProfileRow(db, uid);
        callerProfile = mapSandstormProfileRow(existingRow, { isAdmin });
        callerNewMedals = [];
      }
      continue;
    }

    const isDraw = record.winnerTeam === 'draw';
    const won =
      record.mode === 'ffa'
        ? player.id === topPlayerId && (player.kills > 0 || rankedPlayers.length === 1)
        : !isDraw && player.team === record.winnerTeam;

    let isMvp = false;
    if (!mvpClaimed && player.name === record.mvpName && player.kills === record.mvpKills) {
      isMvp = true;
      mvpClaimed = true;
    } else if (!mvpClaimed && player.id === topPlayerId && player.name === record.mvpName) {
      isMvp = true;
      mvpClaimed = true;
    }

    const row = await ensureSandstormProfileRow(db, uid);
    const syncMeta = extractCareerSyncMeta(row.career_total_json);
    const current = mapSandstormProfileRow(row, { isAdmin });
    const nowIso = new Date().toISOString();
    const weaponKills = extractPlayerWeaponKills(player);

    const matchDelta: SandstormCareerStats = {
      matches: 1,
      wins: won ? 1 : 0,
      kills: player.kills,
      deaths: player.deaths,
      assists: player.assists,
      headshots: player.headshots,
      damage: player.damage,
      mvps: isMvp ? 1 : 0,
      weapons: weaponKills,
      maps: {
        [record.mapId]: {
          played: 1,
          wins: won ? 1 : 0,
        },
      },
      updatedAt: nowIso,
    };

    const nextCareerTotal = mergeCareerStats(current.careerTotal, matchDelta);
    nextCareerTotal.updatedAt = nowIso;

    let nextCareerOnline = current.careerOnline;
    let nextOnlineRating = current.onlineRating;
    if (record.source === 'online') {
      nextCareerOnline = mergeCareerStats(current.careerOnline, matchDelta);
      nextCareerOnline.updatedAt = nowIso;
      const ratingDelta = computeOnlineRatingDelta(won, isDraw, {
        kills: player.kills,
        deaths: player.deaths,
        headshots: player.headshots,
        isMvp,
      });
      nextOnlineRating = Math.max(100, Math.min(9999, current.onlineRating + ratingDelta));
    }

    const xpGain = computeMatchXp(
      record.source,
      won,
      {
        kills: player.kills,
        assists: player.assists,
        headshots: player.headshots,
        deaths: player.deaths,
        damage: player.damage,
      },
      isMvp,
    );
    const nextTotalXp = Math.max(0, current.totalXp + xpGain);
    const rangeBest = normalizeRangeBest(current.settings.rangeBest);
    const prevMedals = new Set(current.medals);
    const nextMedals = evaluateSandstormMedals(
      nextCareerTotal,
      nextCareerOnline,
      rangeBest,
      current.medals,
    );
    const newlyEarned = nextMedals.filter((m) => !prevMedals.has(m));
    const effectiveUnlocked = computeEffectiveUnlockedItems({
      isAdmin,
      unlockedItems: current.unlockedItems,
      totalXp: nextTotalXp,
      totalKills: nextCareerTotal.kills,
      parkourBestMs: current.parkourBestMs ?? 0,
      weaponKills: authoritativeWeaponKillsForUnlock(nextCareerTotal.weapons),
    });

    const updatedProfile: SandstormProfile = {
      userId: uid,
      settings: current.settings,
      careerTotal: nextCareerTotal,
      careerOnline: nextCareerOnline,
      onlineMatches: nextCareerOnline.matches,
      onlineWins: nextCareerOnline.wins,
      onlineKills: nextCareerOnline.kills,
      onlineDeaths: nextCareerOnline.deaths,
      onlineHeadshots: nextCareerOnline.headshots,
      onlineMvps: nextCareerOnline.mvps,
      onlineRating: nextOnlineRating,
      totalMatches: nextCareerTotal.matches,
      totalWins: nextCareerTotal.wins,
      totalKills: nextCareerTotal.kills,
      totalDeaths: nextCareerTotal.deaths,
      totalHeadshots: nextCareerTotal.headshots,
      totalMvps: nextCareerTotal.mvps,
      totalXp: nextTotalXp,
      rank: computeSandstormRank(nextTotalXp),
      medals: nextMedals,
      unlockedItems: current.unlockedItems,
      effectiveUnlocked,
      parkourBestMs: current.parkourBestMs ?? 0,
      isAdmin,
      updatedAt: nowIso,
    };

    const insertParticipantStmt = db
      .prepare(
        `INSERT INTO arena_match_participants
           (match_id, user_id, source, won, kills, deaths, headshots, is_mvp, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        record.id,
        uid,
        record.source,
        won ? 1 : 0,
        player.kills,
        player.deaths,
        player.headshots,
        isMvp ? 1 : 0,
        record.createdAt,
      );
    const persistProfileStmt = buildPersistSandstormProfileStatement(db, updatedProfile, syncMeta);

    let participantInserted = false;
    try {
      const [insertRes] = await db.batch([insertParticipantStmt, persistProfileStmt]);
      participantInserted = Number(insertRes?.meta.changes ?? 0) > 0;
    } catch (err) {
      const errMsg = String(err).toLowerCase();
      if (
        errMsg.includes('unique constraint') ||
        errMsg.includes('primary key') ||
        errMsg.includes('sqlite_constraint')
      ) {
        if (callerUserId && uid === callerUserId) {
          const latestRow = await ensureSandstormProfileRow(db, uid);
          callerProfile = mapSandstormProfileRow(latestRow, { isAdmin });
          callerNewMedals = [];
        }
        continue;
      }
      throw err;
    }

    if (participantInserted) {
      settledParticipants += 1;
      if (callerUserId && uid === callerUserId) {
        callerProfile = updatedProfile;
        callerNewMedals = newlyEarned;
      }
    } else if (callerUserId && uid === callerUserId) {
      const latestRow = await ensureSandstormProfileRow(db, uid);
      callerProfile = mapSandstormProfileRow(latestRow, { isAdmin });
      callerNewMedals = [];
    }
  }

  return { profile: callerProfile, newlyEarnedMedals: callerNewMedals, settledParticipants };
}

sandstormRoutes.get('/api/sandstorm/profile', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);
  const isAdmin = user.role === 'admin' || ctx.isAdmin;
  const row = await ensureSandstormProfileRow(costEnv.DB, user.id);
  const profile = mapSandstormProfileRow(row, { isAdmin });
  const response: SandstormProfileResponse = {
    profile,
    isAdmin,
    effectiveUnlocked: profile.effectiveUnlocked!,
  };
  return c.json(response);
});

sandstormRoutes.put('/api/sandstorm/profile', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);
  const isAdmin = user.role === 'admin' || ctx.isAdmin;
  const body = await readBoundedJson(c.req.raw, 32768);

  if (body.settings !== undefined && !isPlainObject(body.settings)) {
    throw new CloudSecurityError('settings 必须为对象', 400);
  }
  if (body.rangeBest !== undefined && !isPlainObject(body.rangeBest)) {
    throw new CloudSecurityError('rangeBest 必须为对象', 400);
  }
  if (body.settings === undefined && body.rangeBest === undefined) {
    throw new CloudSecurityError('缺少要保存的配置数据', 400);
  }

  const row = await ensureSandstormProfileRow(costEnv.DB, user.id);
  const prevSyncMeta = extractCareerSyncMeta(row.career_total_json);
  const current = mapSandstormProfileRow(row, { isAdmin });
  const topRangeBest = body.rangeBest ? normalizeRangeBest(body.rangeBest) : null;
  const nextSettings = mergeSettingsForPut(
    current.settings,
    isPlainObject(body.settings) ? body.settings : {},
    topRangeBest,
  );
  if (JSON.stringify(nextSettings).length > 24_576) {
    throw new CloudSecurityError('配置数据过大', 413);
  }

  const nextRangeBest = normalizeRangeBest(nextSettings.rangeBest);
  const nextMedals = evaluateSandstormMedals(
    current.careerTotal,
    current.careerOnline,
    nextRangeBest,
    current.medals,
  );
  const nowIso = new Date().toISOString();
  const effectiveUnlocked = computeEffectiveUnlockedItems({
    isAdmin,
    unlockedItems: current.unlockedItems,
    totalXp: current.totalXp,
    totalKills: current.totalKills,
    parkourBestMs: current.parkourBestMs ?? 0,
    weaponKills: authoritativeWeaponKillsForUnlock(current.careerTotal.weapons),
  });
  const entitledSettings = enforceCosmeticEntitlements(nextSettings, effectiveUnlocked);

  const updatedProfile: SandstormProfile = {
    ...current,
    settings: entitledSettings,
    medals: nextMedals,
    effectiveUnlocked,
    isAdmin,
    updatedAt: nowIso,
  };
  await persistSandstormProfile(costEnv.DB, updatedProfile, prevSyncMeta);
  const response: SandstormProfileResponse = {
    profile: updatedProfile,
    isAdmin,
    effectiveUnlocked,
  };
  return c.json(response);
});

sandstormRoutes.post('/api/sandstorm/sync', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);
  const isAdmin = user.role === 'admin' || ctx.isAdmin;

  const limits = await Promise.all([
    countRateLimit(costEnv, `sandstorm:sync:user:${user.id}`, 15 * 60_000, 10),
    countRateLimit(costEnv, `sandstorm:sync:visitor:${ctx.visitorId}`, 15 * 60_000, 15),
    countRateLimit(costEnv, `sandstorm:sync:ip:${ctx.address}`, 15 * 60_000, 30),
  ]);
  if (limits.some(Boolean)) {
    throw new CloudSecurityError('战绩同步过于频繁，请稍后再试', 429);
  }

  const body = await readBoundedJson(c.req.raw, 32768);

  if (body.settings !== undefined && !isPlainObject(body.settings)) {
    throw new CloudSecurityError('settings 必须为对象', 400);
  }
  if (body.careerDelta !== undefined && !isPlainObject(body.careerDelta)) {
    throw new CloudSecurityError('careerDelta 必须为对象', 400);
  }
  if (body.rangeBest !== undefined && !isPlainObject(body.rangeBest)) {
    throw new CloudSecurityError('rangeBest 必须为对象', 400);
  }

  const row = await ensureSandstormProfileRow(costEnv.DB, user.id);
  const prevSyncMeta = extractCareerSyncMeta(row.career_total_json);
  const current = mapSandstormProfileRow(row, { isAdmin });
  const nowIso = new Date().toISOString();
  const todayUtc = nowIso.slice(0, 10);

  const topRangeBest = body.rangeBest ? normalizeRangeBest(body.rangeBest) : null;
  const nextSettings = mergeSettingsForSync(
    current.settings,
    isPlainObject(body.settings) ? body.settings : {},
    topRangeBest,
  );
  if (JSON.stringify(nextSettings).length > 24_576) {
    throw new CloudSecurityError('配置数据过大', 413);
  }

  let nextCareerTotal = current.careerTotal;
  let nextTotalXp = current.totalXp;
  const nextSyncMeta: CareerSyncMeta =
    prevSyncMeta.syncBudgetDay === todayUtc
      ? { ...prevSyncMeta }
      : {
          lastSyncedDeltaAt: prevSyncMeta.lastSyncedDeltaAt,
          syncBudgetDay: todayUtc,
          syncDayMatches: 0,
          syncDayKills: 0,
          syncDayXp: 0,
        };

  if (isPlainObject(body.careerDelta)) {
    const ownedByCloudCache =
      typeof body.careerDelta._ownerUserId === 'string' &&
      body.careerDelta._ownerUserId.trim().length > 0;
    const remainingDayMatches = Math.max(0, SYNC_MAX_MATCHES_PER_DAY - nextSyncMeta.syncDayMatches);
    const remainingDayKills = Math.max(0, SYNC_MAX_KILLS_PER_DAY - nextSyncMeta.syncDayKills);
    const remainingDayXp = Math.max(0, SYNC_MAX_XP_PER_DAY - nextSyncMeta.syncDayXp);
    const safeDelta = tightenGuestSyncDelta(
      body.careerDelta,
      remainingDayMatches,
      remainingDayKills,
    );
    const isDuplicateSnapshot =
      (Boolean(safeDelta.updatedAt && prevSyncMeta.lastSyncedDeltaAt) &&
        safeDelta.updatedAt === prevSyncMeta.lastSyncedDeltaAt) ||
      (Boolean(safeDelta.updatedAt && current.careerTotal.updatedAt) &&
        safeDelta.updatedAt === current.careerTotal.updatedAt &&
        safeDelta.matches === current.careerTotal.matches &&
        safeDelta.wins === current.careerTotal.wins &&
        safeDelta.kills === current.careerTotal.kills &&
        safeDelta.deaths === current.careerTotal.deaths);

    if (
      !ownedByCloudCache &&
      !isDuplicateSnapshot &&
      (safeDelta.matches > 0 || safeDelta.kills > 0)
    ) {
      const xpGain = Math.min(computeDeltaXp(safeDelta), SYNC_MAX_XP_PER_CALL, remainingDayXp);
      nextCareerTotal = mergeCareerStats(current.careerTotal, safeDelta);
      nextCareerTotal.updatedAt = nowIso;
      nextTotalXp = Math.max(0, current.totalXp + xpGain);
      nextSyncMeta.lastSyncedDeltaAt = safeDelta.updatedAt || nowIso;
      nextSyncMeta.syncBudgetDay = todayUtc;
      nextSyncMeta.syncDayMatches += safeDelta.matches;
      nextSyncMeta.syncDayKills += safeDelta.kills;
      nextSyncMeta.syncDayXp += xpGain;
    }
  }

  const nextRangeBest = normalizeRangeBest(nextSettings.rangeBest);
  const prevMedals = new Set(current.medals);
  const nextMedals = evaluateSandstormMedals(
    nextCareerTotal,
    current.careerOnline,
    nextRangeBest,
    current.medals,
  );
  const newlyEarnedMedals = nextMedals.filter((m) => !prevMedals.has(m));
  const effectiveUnlocked = computeEffectiveUnlockedItems({
    isAdmin,
    unlockedItems: current.unlockedItems,
    totalXp: nextTotalXp,
    totalKills: nextCareerTotal.kills,
    parkourBestMs: current.parkourBestMs ?? 0,
    weaponKills: authoritativeWeaponKillsForUnlock(nextCareerTotal.weapons),
  });
  const entitledSettings = enforceCosmeticEntitlements(nextSettings, effectiveUnlocked);

  const updatedProfile: SandstormProfile = {
    userId: user.id,
    settings: entitledSettings,
    careerTotal: nextCareerTotal,
    careerOnline: current.careerOnline,
    onlineMatches: current.careerOnline.matches,
    onlineWins: current.careerOnline.wins,
    onlineKills: current.careerOnline.kills,
    onlineDeaths: current.careerOnline.deaths,
    onlineHeadshots: current.careerOnline.headshots,
    onlineMvps: current.careerOnline.mvps,
    onlineRating: current.onlineRating,
    totalMatches: nextCareerTotal.matches,
    totalWins: nextCareerTotal.wins,
    totalKills: nextCareerTotal.kills,
    totalDeaths: nextCareerTotal.deaths,
    totalHeadshots: nextCareerTotal.headshots,
    totalMvps: nextCareerTotal.mvps,
    totalXp: nextTotalXp,
    rank: computeSandstormRank(nextTotalXp),
    medals: nextMedals,
    unlockedItems: current.unlockedItems,
    effectiveUnlocked,
    parkourBestMs: current.parkourBestMs ?? 0,
    isAdmin,
    updatedAt: nowIso,
  };

  await persistSandstormProfile(costEnv.DB, updatedProfile, nextSyncMeta);

  const response: SandstormSyncResponse = {
    profile: updatedProfile,
    newlyEarnedMedals,
    isAdmin,
    effectiveUnlocked,
  };
  return c.json(response);
});

function mapParkourScoreRow(row: ParkourScoreRow): SandstormParkourScoreEntry {
  const track: SandstormParkourTrack = row.track === 'autobhop' ? 'autobhop' : 'hardcore';
  return {
    id: row.id,
    userId: row.user_id,
    username: row.username,
    ...(row.display_name ? { displayName: row.display_name } : {}),
    mapId: normalizeSandstormMapId(row.map_id, 'orbital'),
    track,
    timeMs: Math.max(1, Math.round(Number(row.time_ms) || 1)),
    checkpointsUsed: Math.max(0, Math.round(Number(row.checkpoints_used) || 0)),
    peakSpeed: Math.max(0, Math.round((Number(row.peak_speed) || 0) * 10) / 10),
    createdAt: row.created_at,
  };
}

sandstormRoutes.get('/api/sandstorm/parkour', async (c) => {
  const db = c.get('costEnv').DB;
  const rawMap = (c.req.query('map') ?? 'orbital').trim().toLowerCase();
  if (!isValidParkourMap(rawMap)) {
    throw new CloudSecurityError('无效的跑酷地图标识（仅支持 orbital、iwanna）', 400);
  }
  const rawTrack = (c.req.query('track') ?? 'hardcore').trim().toLowerCase();
  if (!isValidParkourTrack(rawTrack)) {
    throw new CloudSecurityError('跑酷赛道必须为 hardcore 或 autobhop', 400);
  }
  const rawLimit = Number(c.req.query('limit') ?? 20);
  const limit = Number.isInteger(rawLimit) && rawLimit >= 1 ? Math.min(50, rawLimit) : 20;

  const rows = await db
    .prepare(
      `SELECT s.id, s.user_id, s.username, u.display_name, s.map_id, s.track,
              s.time_ms, s.checkpoints_used, s.peak_speed, s.created_at
       FROM sandstorm_parkour_scores s
       LEFT JOIN users u ON u.id = s.user_id
       WHERE s.map_id = ? AND s.track = ? AND (u.id IS NULL OR u.status = 'active')
       ORDER BY s.time_ms ASC, s.created_at ASC
       LIMIT ?`,
    )
    .bind(rawMap, rawTrack, limit)
    .all<ParkourScoreRow>();

  const response: SandstormParkourLeaderboardResponse = {
    mapId: rawMap,
    track: rawTrack,
    entries: rows.results.map(mapParkourScoreRow),
  };
  return c.json(response);
});

sandstormRoutes.post('/api/sandstorm/parkour', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);

  const limits = await Promise.all([
    countRateLimit(costEnv, `sandstorm:parkour:user:${user.id}`, 15 * 60_000, 40),
    countRateLimit(costEnv, `sandstorm:parkour:ip:${ctx.address}`, 15 * 60_000, 60),
  ]);
  if (limits.some(Boolean)) {
    throw new CloudSecurityError('跑酷成绩提交过于频繁，请稍后再试', 429);
  }

  const body = await readBoundedJson(c.req.raw, 4096);
  const rawMap =
    body.mapId !== undefined && body.mapId !== null && body.mapId !== ''
      ? String(body.mapId).trim().toLowerCase()
      : 'orbital';
  if (!isValidParkourMap(rawMap)) {
    throw new CloudSecurityError('无效的跑酷地图标识（仅支持 orbital、iwanna）', 400);
  }
  const mapId: ArenaMapId = rawMap;

  const rawTrack =
    body.track !== undefined && body.track !== null && body.track !== ''
      ? String(body.track).trim().toLowerCase()
      : 'hardcore';
  if (!isValidParkourTrack(rawTrack)) {
    throw new CloudSecurityError('跑酷赛道必须为 hardcore 或 autobhop', 400);
  }
  const track: SandstormParkourTrack = rawTrack;

  const timeMs = Number(body.timeMs);
  if (!Number.isFinite(timeMs) || !Number.isInteger(Math.round(timeMs))) {
    throw new CloudSecurityError('通关耗时 timeMs 必须为有效毫秒数', 400);
  }
  const safeTimeMs = Math.round(timeMs);
  if (safeTimeMs < 1_000 || safeTimeMs > 3_600_000) {
    throw new CloudSecurityError('通关耗时需在 1,000～3,600,000 毫秒之间', 400);
  }

  const rawCp = body.checkpointsUsed ?? 0;
  const cpNum = Number(rawCp);
  if (!Number.isFinite(cpNum) || cpNum < 0 || cpNum > 500) {
    throw new CloudSecurityError('检查点使用次数无效', 400);
  }
  const checkpointsUsed = Math.round(cpNum);

  const rawSpeed = body.peakSpeed ?? 0;
  const speedNum = Number(rawSpeed);
  if (!Number.isFinite(speedNum) || speedNum < 0 || speedNum > 5000) {
    throw new CloudSecurityError('峰值速度数值无效', 400);
  }
  const peakSpeed = Math.round(speedNum * 10) / 10;

  const db = costEnv.DB;
  const nowIso = new Date().toISOString();
  const scoreId = `pk_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;

  const [upsertRes, , savedRes, profRes] = await db.batch([
    db
      .prepare(
        `INSERT INTO sandstorm_parkour_scores
           (id, user_id, username, map_id, track, time_ms, checkpoints_used, peak_speed, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, map_id, track) DO UPDATE SET
           username = excluded.username,
           time_ms = excluded.time_ms,
           checkpoints_used = excluded.checkpoints_used,
           peak_speed = excluded.peak_speed,
           created_at = excluded.created_at
         WHERE excluded.time_ms < sandstorm_parkour_scores.time_ms`,
      )
      .bind(
        scoreId,
        user.id,
        user.username,
        mapId,
        track,
        safeTimeMs,
        checkpointsUsed,
        peakSpeed,
        nowIso,
      ),
    db
      .prepare(
        `INSERT INTO sandstorm_profiles (user_id, parkour_best_ms, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           parkour_best_ms = CASE
             WHEN sandstorm_profiles.parkour_best_ms <= 0 OR excluded.parkour_best_ms < sandstorm_profiles.parkour_best_ms
             THEN excluded.parkour_best_ms
             ELSE sandstorm_profiles.parkour_best_ms
           END,
           updated_at = CASE
             WHEN sandstorm_profiles.parkour_best_ms <= 0 OR excluded.parkour_best_ms < sandstorm_profiles.parkour_best_ms
             THEN excluded.updated_at
             ELSE sandstorm_profiles.updated_at
           END`,
      )
      .bind(user.id, safeTimeMs, nowIso),
    db
      .prepare(
        `SELECT id, user_id, username, map_id, track, time_ms, checkpoints_used, peak_speed, created_at
         FROM sandstorm_parkour_scores
         WHERE user_id = ? AND map_id = ? AND track = ?
         LIMIT 1`,
      )
      .bind(user.id, mapId, track),
    db
      .prepare('SELECT parkour_best_ms FROM sandstorm_profiles WHERE user_id = ? LIMIT 1')
      .bind(user.id),
  ]);

  const improved = Number(upsertRes?.meta.changes ?? 0) > 0;
  const savedDbRow = (savedRes?.results ?? [])[0] as ParkourScoreRow | undefined;
  const savedRow: ParkourScoreRow = savedDbRow
    ? { ...savedDbRow, display_name: user.displayName }
    : {
        id: scoreId,
        user_id: user.id,
        username: user.username,
        display_name: user.displayName,
        map_id: mapId,
        track,
        time_ms: safeTimeMs,
        checkpoints_used: checkpointsUsed,
        peak_speed: peakSpeed,
        created_at: nowIso,
      };
  const profBestRaw = (profRes?.results ?? [])[0] as { parkour_best_ms?: number } | undefined;
  const nextProfileBest = Math.max(
    0,
    Math.round(Number(profBestRaw?.parkour_best_ms ?? savedRow.time_ms) || Number(savedRow.time_ms)),
  );

  const rankRow = await db
    .prepare(
      `SELECT COUNT(*) + 1 AS rank
       FROM sandstorm_parkour_scores s
       LEFT JOIN users u ON u.id = s.user_id
       WHERE s.map_id = ? AND s.track = ? AND s.time_ms < ? AND (u.id IS NULL OR u.status = 'active')`,
    )
    .bind(mapId, track, Number(savedRow.time_ms))
    .first<{ rank: number }>();

  const response: SandstormParkourSubmitResponse = {
    entry: mapParkourScoreRow(savedRow),
    improved,
    personalBestMs: nextProfileBest,
    rank: Math.max(1, Number(rankRow?.rank ?? 1)),
  };
  return c.json(response, 201);
});

sandstormRoutes.get('/api/sandstorm/leaderboard', async (c) => {
  const db = c.get('costEnv').DB;
  const rawBoard = (c.req.query('board') ?? c.req.query('track') ?? 'online').trim().toLowerCase();
  const board: 'online' | 'total' = rawBoard === 'total' ? 'total' : 'online';

  const rawSort = (
    c.req.query('sort') ?? (board === 'online' ? 'rating' : 'xp')
  )
    .trim()
    .toLowerCase();

  const prefix = board === 'online' ? 'p.online' : 'p.total';
  let orderBy: string;
  switch (rawSort) {
    case 'kills':
      orderBy = `${prefix}_kills DESC, ${prefix}_headshots DESC, p.total_xp DESC`;
      break;
    case 'kd':
      orderBy = `(CAST(${prefix}_kills AS REAL) / CASE WHEN ${prefix}_deaths > 0 THEN ${prefix}_deaths ELSE 1 END) DESC, ${prefix}_kills DESC`;
      break;
    case 'winrate':
      orderBy = `(CAST(${prefix}_wins AS REAL) / CASE WHEN ${prefix}_matches > 0 THEN ${prefix}_matches ELSE 1 END) DESC, ${prefix}_wins DESC, ${prefix}_kills DESC`;
      break;
    case 'mvps':
      orderBy = `${prefix}_mvps DESC, ${prefix}_kills DESC`;
      break;
    case 'xp':
      orderBy = 'p.total_xp DESC, p.total_kills DESC';
      break;
    case 'rating':
    default:
      orderBy =
        board === 'online'
          ? 'p.online_rating DESC, p.online_kills DESC, p.total_xp DESC'
          : 'p.total_xp DESC, p.total_kills DESC';
      break;
  }

  const filterClause =
    board === 'online' ? 'AND p.online_matches > 0' : 'AND (p.total_matches > 0 OR p.total_xp > 0)';

  const rows = await db
    .prepare(
      `SELECT p.user_id, u.username, u.display_name, u.avatar_preset,
              p.online_rating, p.online_matches, p.online_wins, p.online_kills,
              p.online_deaths, p.online_headshots, p.online_mvps,
              p.total_matches, p.total_wins, p.total_kills, p.total_deaths,
              p.total_headshots, p.total_mvps, p.total_xp, p.medals_json,
              p.parkour_best_ms
       FROM sandstorm_profiles p
       JOIN users u ON u.id = p.user_id
       WHERE u.status = 'active' ${filterClause}
       ORDER BY ${orderBy}
       LIMIT 30`,
    )
    .all<LeaderboardRow>();

  const entries: SandstormLeaderboardEntry[] = rows.results.map((r) => {
    const totalXp = Math.max(0, Number(r.total_xp) || 0);
    const medals = parseMedalsArray(r.medals_json);
    return {
      userId: r.user_id,
      username: r.username,
      displayName: r.display_name,
      avatarPreset: isAvatarPreset(r.avatar_preset) ? r.avatar_preset : 'orbit',
      onlineRating: Number(r.online_rating),
      onlineMatches: Number(r.online_matches),
      onlineWins: Number(r.online_wins),
      onlineKills: Number(r.online_kills),
      onlineDeaths: Number(r.online_deaths),
      onlineHeadshots: Number(r.online_headshots),
      onlineMvps: Number(r.online_mvps),
      totalMatches: Number(r.total_matches),
      totalWins: Number(r.total_wins),
      totalKills: Number(r.total_kills),
      totalDeaths: Number(r.total_deaths),
      totalHeadshots: Number(r.total_headshots),
      totalMvps: Number(r.total_mvps),
      totalXp,
      rank: computeSandstormRank(totalXp).rank,
      medalsCount: medals.length,
      parkourBestMs: Math.max(0, Math.round(Number(r.parkour_best_ms) || 0)),
    };
  });

  const response: SandstormLeaderboardResponse = {
    board,
    entries,
  };
  return c.json(response);
});

sandstormRoutes.get('/api/sandstorm/matches/mine', async (c) => {
  const db = c.get('costEnv').DB;
  const user = requireCloudUser(c.get('cloudCtx'));

  const rawSource = (c.req.query('source') ?? 'all').trim().toLowerCase();
  const sourceFilter =
    rawSource === 'online' || rawSource === 'solo' ? rawSource : null;

  const rawLimit = Number(c.req.query('limit') ?? 20);
  const limit = Number.isInteger(rawLimit) && rawLimit >= 1 ? Math.min(50, rawLimit) : 20;

  const sql = sourceFilter
    ? `SELECT p.match_id, m.room_code, p.source, m.mode, m.map_id,
              m.winner_team, m.score_red, m.score_blue,
              p.won, p.kills, p.deaths, p.headshots, p.is_mvp, p.created_at
       FROM arena_match_participants p
       JOIN arena_matches m ON m.id = p.match_id
       WHERE p.user_id = ? AND p.source = ?
       ORDER BY m.created_at DESC, m.rowid DESC
       LIMIT ?`
    : `SELECT p.match_id, m.room_code, p.source, m.mode, m.map_id,
              m.winner_team, m.score_red, m.score_blue,
              p.won, p.kills, p.deaths, p.headshots, p.is_mvp, p.created_at
       FROM arena_match_participants p
       JOIN arena_matches m ON m.id = p.match_id
       WHERE p.user_id = ?
       ORDER BY m.created_at DESC, m.rowid DESC
       LIMIT ?`;

  const stmt = sourceFilter
    ? db.prepare(sql).bind(user.id, sourceFilter, limit)
    : db.prepare(sql).bind(user.id, limit);

  const rows = await stmt.all<MatchParticipantJoinedRow>();

  const matches: SandstormMatchParticipantRecord[] = rows.results.map((r) => ({
    matchId: r.match_id,
    roomCode: r.room_code,
    source: r.source === 'online' ? 'online' : 'solo',
    mode: normalizeArenaGameMode(r.mode, 'elimination'),
    mapId: normalizeSandstormMapId(r.map_id, 'dust'),
    winnerTeam:
      r.winner_team === 'red' || r.winner_team === 'blue' ? r.winner_team : 'draw',
    scoreRed: Number(r.score_red),
    scoreBlue: Number(r.score_blue),
    won: Number(r.won) === 1,
    kills: Number(r.kills),
    deaths: Number(r.deaths),
    headshots: Number(r.headshots),
    isMvp: Number(r.is_mvp) === 1,
    createdAt: r.created_at,
  }));

  const response: SandstormMatchHistoryResponse = { matches };
  return c.json(response);
});
