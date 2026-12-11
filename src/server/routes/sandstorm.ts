import { Hono } from 'hono';
import { normalizeArenaGameMode } from '../../shared/arena-utils';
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
  ArenaMatchRecord,
  SandstormLeaderboardEntry,
  SandstormLeaderboardResponse,
  SandstormMatchHistoryResponse,
  SandstormMatchParticipantRecord,
  SandstormProfile,
  SandstormSyncResponse,
} from '../../shared/types';
import {
  CloudSecurityError,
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
  updated_at: string;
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

const VALID_KNIVES = new Set(['knife', 'butterfly', 'karambit']);
const VALID_MAPS = new Set(['dust', 'frost', 'harbor', 'mars', 'ship']);
const VALID_MODES = new Set(['comp', 'wingman', 'tdm', 'ffa', 'armsrace', 'retake', 'range']);
const VALID_DIFFS = new Set(['easy', 'normal', 'hard', 'cosmic']);
const VALID_COLORBLIND = new Set(['default', 'protanopia', 'deuteranopia', 'tritanopia']);
const VALID_MUTATORS = new Set(['pistol', 'sniper', 'scout', 'hsonly']);
const VALID_SKINS = new Set([
  'default',
  'asiimov',
  'fade',
  'dragon',
  'doppler',
  'printstream',
  'cyber',
  'arctic',
  'gold',
  'mars_forge',
  'nebula_carbon',
  'orbital_white',
]);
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
]);

const VALID_KEY_RE = /^[a-z0-9_-]{1,24}$/i;
const VALID_BIND_VAL_RE = /^[A-Za-z0-9_]{0,24}$/;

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
};

const BOOLEAN_SETTING_KEYS = new Set([
  'rawInput',
  'invertY',
  'slide',
  'toggleCrouch',
  'kbLock',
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
    if (count >= 48) break;
    const cleanWid = wid.trim().toLowerCase();
    if (!VALID_KEY_RE.test(cleanWid) || typeof skinId !== 'string') continue;
    const cleanSkin = skinId.trim().toLowerCase();
    if (!VALID_SKINS.has(cleanSkin) || cleanSkin === 'default') continue;
    out[cleanWid] = cleanSkin;
    count += 1;
  }
  return out;
}

function sanitizeStatTrakMap(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!isPlainObject(raw)) return out;
  let count = 0;
  for (const [wid, val] of Object.entries(raw)) {
    if (count >= 48) break;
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
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  let hasWeaponMut = false;
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const clean = item.trim().toLowerCase();
    if (!VALID_MUTATORS.has(clean) || out.includes(clean)) continue;
    if (clean === 'pistol' || clean === 'sniper' || clean === 'scout') {
      if (hasWeaponMut) continue;
      hasWeaponMut = true;
    }
    out.push(clean);
  }
  return out;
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
  if (typeof raw.knife === 'string' && VALID_KNIVES.has(raw.knife)) out.knife = raw.knife;
  if (typeof raw.map === 'string' && VALID_MAPS.has(raw.map)) out.map = raw.map;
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
  if (typeof raw.lastMode === 'string' && VALID_MODES.has(raw.lastMode)) {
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
  if (isPlainObject(raw.stattrak)) {
    out.stattrak = sanitizeStatTrakMap(raw.stattrak);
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
    if (Object.keys(merged).length >= 48 && merged[wid] === undefined) continue;
    merged[wid] = Math.max(merged[wid] ?? 0, count);
  }
  return merged;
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

  if (typeof existing.knife === 'string' && VALID_KNIVES.has(existing.knife)) {
    out.knife = existing.knife;
  } else if (typeof incoming.knife === 'string' && VALID_KNIVES.has(incoming.knife)) {
    out.knife = incoming.knife;
  }

  const existingSt = sanitizeStatTrakMap(existing.stattrak);
  const incomingSt = sanitizeStatTrakMap(incoming.stattrak);
  const mergedSt = mergeStatTrakMaps(existingSt, incomingSt);
  if (Object.keys(mergedSt).length > 0) {
    out.stattrak = mergedSt;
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

export function mapSandstormProfileRow(row: SandstormProfileRow): SandstormProfile {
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
  return {
    userId: row.user_id,
    settings,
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

async function persistSandstormProfile(
  db: D1Database,
  profile: SandstormProfile,
  lastSyncedDeltaAt?: string,
): Promise<void> {
  const careerTotalJson =
    lastSyncedDeltaAt && lastSyncedDeltaAt.length > 0
      ? JSON.stringify({ ...profile.careerTotal, _lastSyncedDeltaAt: lastSyncedDeltaAt })
      : JSON.stringify(profile.careerTotal);
  await db
    .prepare(
      `INSERT INTO sandstorm_profiles (
         user_id, settings_json, career_total_json, career_online_json,
         online_matches, online_wins, online_kills, online_deaths, online_headshots, online_mvps, online_rating,
         total_matches, total_wins, total_kills, total_deaths, total_headshots, total_mvps, total_xp,
         medals_json, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
      profile.updatedAt,
    )
    .run();
}

export async function recordSandstormMatchResults(
  db: D1Database,
  record: ArenaMatchRecord,
  callerUserId?: string,
): Promise<{ profile: SandstormProfile | null; newlyEarnedMedals: string[] }> {
  const seenUsers = new Set<string>();
  const rankedPlayers = [...record.players].sort(
    (a, b) => b.kills - a.kills || b.damage - a.damage || b.score - a.score || a.deaths - b.deaths,
  );
  const topPlayerId = rankedPlayers[0]?.id ?? null;

  let mvpClaimed = false;
  let callerProfile: SandstormProfile | null = null;
  let callerNewMedals: string[] = [];

  for (const player of rankedPlayers) {
    const uid = typeof player.userId === 'string' ? player.userId.trim() : '';
    if (!uid || player.isBot || seenUsers.has(uid)) continue;
    seenUsers.add(uid);

    const existingParticipant = await db
      .prepare('SELECT 1 AS ok FROM arena_match_participants WHERE match_id = ? AND user_id = ?')
      .bind(record.id, uid)
      .first<{ ok: number }>();
    if (existingParticipant) continue;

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

    await db
      .prepare(
        `INSERT OR IGNORE INTO arena_match_participants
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
      )
      .run();

    const row = await ensureSandstormProfileRow(db, uid);
    const existingSyncTag = parseJsonObject(row.career_total_json)._lastSyncedDeltaAt;
    const prevLastSyncedDeltaAt = typeof existingSyncTag === 'string' ? existingSyncTag : '';
    const current = mapSandstormProfileRow(row);
    const nowIso = new Date().toISOString();

    const matchDelta: SandstormCareerStats = {
      matches: 1,
      wins: won ? 1 : 0,
      kills: player.kills,
      deaths: player.deaths,
      assists: player.assists,
      headshots: player.headshots,
      damage: player.damage,
      mvps: isMvp ? 1 : 0,
      weapons: {},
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
      updatedAt: nowIso,
    };

    await persistSandstormProfile(db, updatedProfile, prevLastSyncedDeltaAt);

    if (callerUserId && uid === callerUserId) {
      callerProfile = updatedProfile;
      callerNewMedals = newlyEarned;
    }
  }

  return { profile: callerProfile, newlyEarnedMedals: callerNewMedals };
}

sandstormRoutes.get('/api/sandstorm/profile', async (c) => {
  const costEnv = c.get('costEnv');
  const user = requireCloudUser(c.get('cloudCtx'));
  const row = await ensureSandstormProfileRow(costEnv.DB, user.id);
  return c.json({ profile: mapSandstormProfileRow(row) });
});

sandstormRoutes.put('/api/sandstorm/profile', async (c) => {
  const costEnv = c.get('costEnv');
  const user = requireCloudUser(c.get('cloudCtx'));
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
  const existingSyncTag = parseJsonObject(row.career_total_json)._lastSyncedDeltaAt;
  const prevLastSyncedDeltaAt = typeof existingSyncTag === 'string' ? existingSyncTag : '';
  const current = mapSandstormProfileRow(row);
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

  const updatedProfile: SandstormProfile = {
    ...current,
    settings: nextSettings,
    medals: nextMedals,
    updatedAt: nowIso,
  };
  await persistSandstormProfile(costEnv.DB, updatedProfile, prevLastSyncedDeltaAt);
  return c.json({ profile: updatedProfile });
});

sandstormRoutes.post('/api/sandstorm/sync', async (c) => {
  const costEnv = c.get('costEnv');
  const user = requireCloudUser(c.get('cloudCtx'));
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
  const existingSyncTag = parseJsonObject(row.career_total_json)._lastSyncedDeltaAt;
  const prevLastSyncedDeltaAt = typeof existingSyncTag === 'string' ? existingSyncTag : '';
  const current = mapSandstormProfileRow(row);
  const nowIso = new Date().toISOString();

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
  let nextLastSyncedDeltaAt = prevLastSyncedDeltaAt;

  if (isPlainObject(body.careerDelta)) {
    const ownedByCloudCache =
      typeof body.careerDelta._ownerUserId === 'string' &&
      body.careerDelta._ownerUserId.trim().length > 0;
    const safeDelta = clampGuestDelta(body.careerDelta);
    const isDuplicateSnapshot =
      (Boolean(safeDelta.updatedAt && prevLastSyncedDeltaAt) &&
        safeDelta.updatedAt === prevLastSyncedDeltaAt) ||
      (Boolean(safeDelta.updatedAt && current.careerTotal.updatedAt) &&
        safeDelta.updatedAt === current.careerTotal.updatedAt &&
        safeDelta.matches === current.careerTotal.matches &&
        safeDelta.wins === current.careerTotal.wins &&
        safeDelta.kills === current.careerTotal.kills &&
        safeDelta.deaths === current.careerTotal.deaths);

    if (
      !ownedByCloudCache &&
      !isDuplicateSnapshot &&
      (safeDelta.matches > 0 || safeDelta.kills > 0 || safeDelta.deaths > 0 || safeDelta.damage > 0)
    ) {
      nextCareerTotal = mergeCareerStats(current.careerTotal, safeDelta);
      nextCareerTotal.updatedAt = nowIso;
      nextTotalXp = Math.max(0, current.totalXp + computeDeltaXp(safeDelta));
      nextLastSyncedDeltaAt = safeDelta.updatedAt || nowIso;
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

  const updatedProfile: SandstormProfile = {
    userId: user.id,
    settings: nextSettings,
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
    updatedAt: nowIso,
  };

  await persistSandstormProfile(costEnv.DB, updatedProfile, nextLastSyncedDeltaAt);

  const response: SandstormSyncResponse = {
    profile: updatedProfile,
    newlyEarnedMedals,
  };
  return c.json(response);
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
              p.total_headshots, p.total_mvps, p.total_xp, p.medals_json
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
    mapId:
      r.map_id === 'frost' ||
      r.map_id === 'harbor' ||
      r.map_id === 'mars' ||
      r.map_id === 'ship'
        ? r.map_id
        : 'dust',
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
