import {
  isPlainObject,
  parseJsonObject,
  parseMedalsArray,
  sanitizeStatTrakMap,
  sanitizeSandstormSettings,
  mergeSettingsForPut,
  mergeSettingsForSync,
} from './sandstorm-settings';
import { background } from '../lib/background';
import { Hono } from 'hono';
import { normalizeArenaGameMode } from '../../shared/arena-utils';
import {
  computeEffectiveUnlockedItems,
  isValidParkourTrack,
  isValidSandstormMap,
  isValidSandstormWeapon,
  normalizeSandstormMapId,
  normalizeUnlockedItems,
  SANDSTORM_WEEKLY_REWARDS,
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
import type {
  WeeklyEventRecord,
  WeeklyEventRules,
  WeeklyRunStartResponse,
  WeeklyRunSubmitResponse,
  WeeklyScoreRow,
} from '../../shared/v70-contracts';
import { writeAppLog } from '../lib/app-logger';
import { unlockUserAchievement } from '../lib/authz';
import {
  CloudSecurityError,
  countRateLimit,
  digestHex,
  hmacHex,
  readBoundedJson,
  requireCloudUser,
  timingSafeEqualText,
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
const GUEST_MIGRATION_ID_RE = /^[A-Za-z0-9_.:-]{4,80}$/;
const MAX_APPLIED_MIGRATION_IDS = 32;

function isValidParkourMap(raw: string): raw is ArenaMapId {
  return isValidSandstormMap(raw) && PARKOUR_MAP_IDS.has(raw);
}

type CareerSyncMeta = {
  lastSyncedDeltaAt: string;
  syncBudgetDay: string;
  syncDayMatches: number;
  syncDayKills: number;
  syncDayXp: number;
  appliedMigrationIds: string[];
};

function sanitizeAppliedMigrationIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const clean = item.trim();
    if (!GUEST_MIGRATION_ID_RE.test(clean) || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out.length > MAX_APPLIED_MIGRATION_IDS
    ? out.slice(-MAX_APPLIED_MIGRATION_IDS)
    : out;
}

function extractCareerSyncMeta(rawCareerTotalJson: string): CareerSyncMeta {
  const obj = parseJsonObject(rawCareerTotalJson);
  return {
    lastSyncedDeltaAt: typeof obj._lastSyncedDeltaAt === 'string' ? obj._lastSyncedDeltaAt : '',
    syncBudgetDay: typeof obj._syncBudgetDay === 'string' ? obj._syncBudgetDay : '',
    syncDayMatches: Math.max(0, Math.round(Number(obj._syncDayMatches) || 0)),
    syncDayKills: Math.max(0, Math.round(Number(obj._syncDayKills) || 0)),
    syncDayXp: Math.max(0, Math.round(Number(obj._syncDayXp) || 0)),
    appliedMigrationIds: sanitizeAppliedMigrationIds(obj._appliedMigrationIds),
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

const VALID_V9_ACHIEVEMENTS = new Set([
  'one_vs_three',
  'clutch_win',
  'deadeye_triple',
  'lightning_first_blood',
  'afterlife_util',
  'art_of_death',
  'last_bullet',
  'clutch_defuse',
  'pentakill_5k',
  'team_wipe',
]);

const VALID_V9_DOGTAGS = new Set([
  'headshot',
  'noscope',
  'wallbang',
  'jumpShot',
  'throughSmoke',
  'flashedKill',
  'knifeKill',
  'grenadeKill',
  'last_bullet',
]);

const VALID_V9_DOGTAG_STYLES = new Set([
  'tactical_steel',
  'obsidian_gold',
  'crimson_carbon',
  'arctic_titanium',
  'neon_pulse',
]);

const VALID_V9_MVP_KITS = new Set([
  'default_sandstorm',
  'synth_overdrive',
  'desert_brass',
  'cyber_pulse',
  'orchestral_valor',
  'silent_kit',
]);

const VALID_V9_REACTIVE_SKINS = new Set([
  'reactive_ember',
  'reactive_plasma',
  'reactive_prism',
]);

const VALID_V9_GLOVES = new Set([
  'tactical_black',
  'desert_nomad',
  'arctic_grip',
  'crimson_weave',
  'cyber_carbon',
  'obsidian_leather',
]);

const VALID_V9_STICKERS = new Set([
  'dragon_crest',
  'sandstorm_star',
  'neon_bolt',
  'tactical_skull',
  'phoenix_wing',
  'apex_crown',
  'mars_emblem',
  'cyber_lotus',
]);

const VALID_V9_TEAMS = ['CT', 'T'] as const;
const VALID_V9_MODE_GROUPS = ['default', 'comp', 'tdm', 'fun'] as const;
const COSMETIC_WEAPON_KEY_RE = /^[a-z0-9_-]{1,24}$/;
const COSMETIC_ID_RE = /^[a-z0-9_-]{1,32}$/;

type SandstormV9StickerEntry = {
  slot: number;
  stickerId: string;
  x: number;
  y: number;
  scale: number;
  rotDeg: number;
  scrape: number;
};

type SandstormV9GloveSpec = {
  id: string;
  wear: number;
};

type SandstormV9LoadoutPreset = {
  skins: Record<string, string>;
  charms: Record<string, string>;
  stickers: Record<string, SandstormV9StickerEntry[]>;
  nameTags: Record<string, string>;
  gloves: SandstormV9GloveSpec;
  dogtagStyle: string;
  mvpMusicKit: string;
};

const COSMETIC_LOADOUT_SLOT_KEY_RE = /^(CT|T):(default|comp|tdm|fun)$/;
const COSMETIC_MAX_TRACKED_KEYS = 64;

type SandstormV9CosmeticsMeta = {
  stickers: Record<string, number>;
  nameTags: Record<string, number>;
  gloves: { CT: number; T: number };
  loadouts: Record<string, number>;
};

type SandstormV9CosmeticsDeleted = {
  stickers: Record<string, number>;
  nameTags: Record<string, number>;
  loadouts: Record<string, number>;
};

type SandstormV9CosmeticsExt = {
  schemaVersion: 1;
  stickers: Record<string, SandstormV9StickerEntry[]>;
  nameTags: Record<string, string>;
  gloves: Record<'CT' | 'T', SandstormV9GloveSpec>;
  loadouts: Record<'CT' | 'T', Record<'default' | 'comp' | 'tdm' | 'fun', SandstormV9LoadoutPreset>>;
  _meta?: SandstormV9CosmeticsMeta;
  _deleted?: SandstormV9CosmeticsDeleted;
  updatedAt?: string;
};

function sanitizeCosmeticTs(raw: unknown): number {
  const n = Math.floor(typeof raw === 'number' ? raw : Number(raw) || 0);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(9_999_999_999_999, n);
}

function sanitizeCosmeticTsMap(
  raw: unknown,
  keyRe: RegExp,
  lowercaseKey: boolean,
): Record<string, number> {
  const out: Record<string, number> = {};
  if (!isPlainObject(raw)) return out;
  const entries: Array<[string, number]> = [];
  for (const [k, v] of Object.entries(raw)) {
    const cleanK = lowercaseKey ? k.trim().toLowerCase() : k.trim();
    if (!keyRe.test(cleanK)) continue;
    const ts = sanitizeCosmeticTs(v);
    if (ts > 0) entries.push([cleanK, ts]);
  }
  if (entries.length > COSMETIC_MAX_TRACKED_KEYS) {
    entries.sort((a, b) => b[1] - a[1]);
    entries.length = COSMETIC_MAX_TRACKED_KEYS;
  }
  for (const [k, ts] of entries) {
    out[k] = ts;
  }
  return out;
}

function emptyV9CosmeticsMeta(): SandstormV9CosmeticsMeta {
  return {
    stickers: {},
    nameTags: {},
    gloves: { CT: 0, T: 0 },
    loadouts: {},
  };
}

function emptyV9CosmeticsDeleted(): SandstormV9CosmeticsDeleted {
  return {
    stickers: {},
    nameTags: {},
    loadouts: {},
  };
}

function isV9LoadoutPresetEmpty(preset: SandstormV9LoadoutPreset, defaultGlove: string): boolean {
  if (Object.keys(preset.skins).length > 0) return false;
  if (Object.keys(preset.charms).length > 0) return false;
  if (Object.keys(preset.stickers).length > 0) return false;
  if (Object.keys(preset.nameTags).length > 0) return false;
  if (preset.dogtagStyle) return false;
  if (preset.mvpMusicKit) return false;
  if (preset.gloves.id !== defaultGlove || Math.abs(preset.gloves.wear - 0.08) > 0.001) return false;
  return true;
}

function clampCosmeticNum(raw: unknown, lo: number, hi: number): number {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return lo;
  return n < lo ? lo : n > hi ? hi : n;
}

function sanitizeV9NameTag(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const chars = Array.from(cleaned);
  if (chars.length < 1 || chars.length > 20) return null;
  return cleaned;
}

function sanitizeV9StickerArray(raw: unknown, srcVersion: number): SandstormV9StickerEntry[] {
  if (!Array.isArray(raw)) return [];
  const bySlot = new Map<number, SandstormV9StickerEntry>();
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (!isPlainObject(item)) continue;
    const rawId =
      typeof item.stickerId === 'string'
        ? item.stickerId
        : srcVersion < 1 && typeof item.id === 'string'
          ? item.id
          : '';
    const stickerId = rawId.trim().toLowerCase();
    if (!VALID_V9_STICKERS.has(stickerId)) continue;
    const slot = Math.max(0, Math.min(3, Math.floor(Number(item.slot ?? i) || 0)));
    const scale = Math.round(clampCosmeticNum(item.scale ?? 1, 0.45, 1.6) * 1000) / 1000;
    const rotRaw = item.rotDeg ?? (srcVersion < 1 ? item.rot : 0);
    const rotDeg = Math.round(clampCosmeticNum(rotRaw ?? 0, -180, 180));
    const scrapeRaw =
      item.scrape !== undefined
        ? item.scrape
        : srcVersion < 1 && item.wear !== undefined
          ? Math.round(Number(item.wear) * 4)
          : 0;
    const scrape = Math.max(0, Math.min(4, Math.round(clampCosmeticNum(scrapeRaw, 0, 4))));
    const rawX = item.x ?? (srcVersion < 1 ? item.posX : [-0.46, -0.15, 0.16, 0.46][slot]);
    const rawY = item.y ?? (srcVersion < 1 ? item.posY : -0.04);
    const x = Math.round(clampCosmeticNum(rawX ?? 0, -0.82, 0.82) * 1000) / 1000;
    let y = Math.round(clampCosmeticNum(rawY ?? -0.04, -0.55, 0.58) * 1000) / 1000;
    const r = scale * 0.14;
    if (x >= -0.34 - r && x <= 0.34 + r && y >= 0.34 - r) {
      y = Math.round(Math.max(-0.55, 0.34 - r - 0.02) * 1000) / 1000;
    }
    bySlot.set(slot, { slot, stickerId, x, y, scale, rotDeg, scrape });
    if (bySlot.size >= 4) break;
  }
  return [...bySlot.values()].sort((a, b) => a.slot - b.slot);
}

function sanitizeV9GloveSpec(raw: unknown, fallbackId: string): SandstormV9GloveSpec {
  const safeFallback = VALID_V9_GLOVES.has(fallbackId) ? fallbackId : 'tactical_black';
  if (typeof raw === 'string') {
    const id = raw.trim().toLowerCase();
    return { id: VALID_V9_GLOVES.has(id) ? id : safeFallback, wear: 0.08 };
  }
  if (!isPlainObject(raw)) return { id: safeFallback, wear: 0.08 };
  const idRaw = typeof raw.id === 'string' ? raw.id.trim().toLowerCase() : '';
  const wear = Math.round(clampCosmeticNum(raw.wear ?? 0.08, 0, 0.75) * 1000) / 1000;
  return { id: VALID_V9_GLOVES.has(idRaw) ? idRaw : safeFallback, wear };
}

function emptyV9LoadoutPreset(defaultGlove: string): SandstormV9LoadoutPreset {
  return {
    skins: {},
    charms: {},
    stickers: {},
    nameTags: {},
    gloves: { id: defaultGlove, wear: 0.08 },
    dogtagStyle: '',
    mvpMusicKit: '',
  };
}

function sanitizeV9LoadoutPreset(
  raw: unknown,
  defaultGlove: string,
  srcVersion: number,
): SandstormV9LoadoutPreset {
  const out = emptyV9LoadoutPreset(defaultGlove);
  if (!isPlainObject(raw)) return out;
  if (isPlainObject(raw.skins)) {
    let count = 0;
    for (const [k, v] of Object.entries(raw.skins)) {
      if (count >= 48) break;
      const wid = k.trim().toLowerCase();
      if (!COSMETIC_WEAPON_KEY_RE.test(wid) || typeof v !== 'string') continue;
      const sid = v.trim().toLowerCase();
      if (COSMETIC_ID_RE.test(sid)) {
        out.skins[wid] = sid;
        count += 1;
      }
    }
  }
  if (isPlainObject(raw.charms)) {
    let count = 0;
    for (const [k, v] of Object.entries(raw.charms)) {
      if (count >= 48) break;
      const wid = k.trim().toLowerCase();
      if (!COSMETIC_WEAPON_KEY_RE.test(wid) || typeof v !== 'string') continue;
      const cid = v.trim().toLowerCase();
      if (COSMETIC_ID_RE.test(cid)) {
        out.charms[wid] = cid;
        count += 1;
      }
    }
  }
  if (isPlainObject(raw.stickers)) {
    let count = 0;
    for (const [k, v] of Object.entries(raw.stickers)) {
      if (count >= 48) break;
      const wid = k.trim().toLowerCase();
      if (!COSMETIC_WEAPON_KEY_RE.test(wid)) continue;
      const clean = sanitizeV9StickerArray(v, srcVersion);
      if (clean.length > 0) {
        out.stickers[wid] = clean;
        count += 1;
      }
    }
  }
  if (isPlainObject(raw.nameTags)) {
    let count = 0;
    for (const [k, v] of Object.entries(raw.nameTags)) {
      if (count >= 48) break;
      const wid = k.trim().toLowerCase();
      if (!COSMETIC_WEAPON_KEY_RE.test(wid)) continue;
      const clean = sanitizeV9NameTag(v);
      if (clean) {
        out.nameTags[wid] = clean;
        count += 1;
      }
    }
  }
  if (raw.gloves !== undefined) {
    out.gloves = sanitizeV9GloveSpec(raw.gloves, defaultGlove);
  }
  if (typeof raw.dogtagStyle === 'string') {
    const ds = raw.dogtagStyle.trim().toLowerCase();
    out.dogtagStyle = VALID_V9_DOGTAG_STYLES.has(ds) ? ds : (ds ? 'tactical_steel' : '');
  }
  if (typeof raw.mvpMusicKit === 'string') {
    const mk = raw.mvpMusicKit.trim().toLowerCase();
    out.mvpMusicKit = VALID_V9_MVP_KITS.has(mk) ? mk : (mk ? 'default_sandstorm' : '');
  }
  return out;
}

function sanitizeV9CosmeticsObject(raw: unknown): SandstormV9CosmeticsExt | null {
  if (!isPlainObject(raw)) return null;
  const srcVersion = Number(raw.schemaVersion ?? raw.v ?? 0);

  const stickers: Record<string, SandstormV9StickerEntry[]> = {};
  const rawStickers = isPlainObject(raw.stickers)
    ? raw.stickers
    : isPlainObject(raw.weaponStickers)
      ? raw.weaponStickers
      : null;
  if (rawStickers) {
    let count = 0;
    for (const [k, v] of Object.entries(rawStickers)) {
      if (count >= 48) break;
      const wid = k.trim().toLowerCase();
      if (!COSMETIC_WEAPON_KEY_RE.test(wid)) continue;
      const clean = sanitizeV9StickerArray(v, srcVersion);
      if (clean.length > 0) {
        stickers[wid] = clean;
        count += 1;
      }
    }
  }

  const nameTags: Record<string, string> = {};
  const rawTags = isPlainObject(raw.nameTags)
    ? raw.nameTags
    : isPlainObject(raw.weaponNameTags)
      ? raw.weaponNameTags
      : isPlainObject(raw.tags)
        ? raw.tags
        : null;
  if (rawTags) {
    let count = 0;
    for (const [k, v] of Object.entries(rawTags)) {
      if (count >= 48) break;
      const wid = k.trim().toLowerCase();
      if (!COSMETIC_WEAPON_KEY_RE.test(wid)) continue;
      const clean = sanitizeV9NameTag(v);
      if (clean) {
        nameTags[wid] = clean;
        count += 1;
      }
    }
  }

  const gloves: Record<'CT' | 'T', SandstormV9GloveSpec> = {
    CT: isPlainObject(raw.gloves)
      ? sanitizeV9GloveSpec(raw.gloves.CT, 'tactical_black')
      : sanitizeV9GloveSpec(raw.gloveCT, 'tactical_black'),
    T: isPlainObject(raw.gloves)
      ? sanitizeV9GloveSpec(raw.gloves.T, 'desert_nomad')
      : sanitizeV9GloveSpec(raw.gloveT, 'desert_nomad'),
  };

  const loadouts = {
    CT: {
      default: emptyV9LoadoutPreset(gloves.CT.id),
      comp: emptyV9LoadoutPreset(gloves.CT.id),
      tdm: emptyV9LoadoutPreset(gloves.CT.id),
      fun: emptyV9LoadoutPreset(gloves.CT.id),
    },
    T: {
      default: emptyV9LoadoutPreset(gloves.T.id),
      comp: emptyV9LoadoutPreset(gloves.T.id),
      tdm: emptyV9LoadoutPreset(gloves.T.id),
      fun: emptyV9LoadoutPreset(gloves.T.id),
    },
  };
  if (isPlainObject(raw.loadouts)) {
    for (const tm of VALID_V9_TEAMS) {
      const tmObj = raw.loadouts[tm];
      if (!isPlainObject(tmObj)) continue;
      for (const mg of VALID_V9_MODE_GROUPS) {
        if (isPlainObject(tmObj[mg])) {
          loadouts[tm][mg] = sanitizeV9LoadoutPreset(tmObj[mg], gloves[tm].id, srcVersion);
        }
      }
    }
  } else {
    loadouts.CT.default.gloves = { ...gloves.CT };
    loadouts.T.default.gloves = { ...gloves.T };
  }

  const updatedAt =
    typeof raw.updatedAt === 'string' && Number.isFinite(Date.parse(raw.updatedAt))
      ? raw.updatedAt.slice(0, 40)
      : undefined;

  const meta = emptyV9CosmeticsMeta();
  if (isPlainObject(raw._meta)) {
    meta.stickers = sanitizeCosmeticTsMap(raw._meta.stickers, COSMETIC_WEAPON_KEY_RE, true);
    meta.nameTags = sanitizeCosmeticTsMap(raw._meta.nameTags, COSMETIC_WEAPON_KEY_RE, true);
    meta.loadouts = sanitizeCosmeticTsMap(raw._meta.loadouts, COSMETIC_LOADOUT_SLOT_KEY_RE, false);
    if (isPlainObject(raw._meta.gloves)) {
      meta.gloves.CT = sanitizeCosmeticTs(raw._meta.gloves.CT);
      meta.gloves.T = sanitizeCosmeticTs(raw._meta.gloves.T);
    }
  }
  const deleted = emptyV9CosmeticsDeleted();
  if (isPlainObject(raw._deleted)) {
    deleted.stickers = sanitizeCosmeticTsMap(raw._deleted.stickers, COSMETIC_WEAPON_KEY_RE, true);
    deleted.nameTags = sanitizeCosmeticTsMap(raw._deleted.nameTags, COSMETIC_WEAPON_KEY_RE, true);
    deleted.loadouts = sanitizeCosmeticTsMap(raw._deleted.loadouts, COSMETIC_LOADOUT_SLOT_KEY_RE, false);
  }

  for (const [wid, delTs] of Object.entries(deleted.stickers)) {
    const wTs = meta.stickers[wid] ?? 0;
    if (delTs > wTs) {
      delete stickers[wid];
      delete meta.stickers[wid];
    } else if (stickers[wid]) {
      delete deleted.stickers[wid];
    }
  }
  for (const [wid, delTs] of Object.entries(deleted.nameTags)) {
    const wTs = meta.nameTags[wid] ?? 0;
    if (delTs > wTs) {
      delete nameTags[wid];
      delete meta.nameTags[wid];
    } else if (nameTags[wid]) {
      delete deleted.nameTags[wid];
    }
  }
  for (const [lkey, delTs] of Object.entries(deleted.loadouts)) {
    const wTs = meta.loadouts[lkey] ?? 0;
    const [tm, mg] = lkey.split(':') as ['CT' | 'T', 'default' | 'comp' | 'tdm' | 'fun'];
    if (delTs > wTs) {
      if (loadouts[tm]?.[mg]) {
        loadouts[tm][mg] = emptyV9LoadoutPreset(tm === 'T' ? 'desert_nomad' : 'tactical_black');
      }
      delete meta.loadouts[lkey];
    } else if (wTs > 0) {
      delete deleted.loadouts[lkey];
    }
  }

  return {
    schemaVersion: 1,
    stickers,
    nameTags,
    gloves,
    loadouts,
    _meta: meta,
    _deleted: deleted,
    ...(updatedAt ? { updatedAt } : {}),
  };
}

function extractReactiveSkinsFromMap(rawSkins: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isPlainObject(rawSkins)) return out;
  for (const [wid, sid] of Object.entries(rawSkins)) {
    const cleanWid = wid.trim().toLowerCase();
    if (!COSMETIC_WEAPON_KEY_RE.test(cleanWid) || typeof sid !== 'string') continue;
    const cleanSid = sid.trim().toLowerCase();
    if (VALID_V9_REACTIVE_SKINS.has(cleanSid)) {
      out[cleanWid] = cleanSid;
    }
  }
  return out;
}

function extractV9CosmeticsFields(
  rawSettings: Record<string, unknown>,
  topLevelCosmetics?: unknown,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const srcCos = isPlainObject(topLevelCosmetics)
    ? topLevelCosmetics
    : isPlainObject(rawSettings.cosmeticsV9)
      ? rawSettings.cosmeticsV9
      : null;
  const cleanCos = srcCos ? sanitizeV9CosmeticsObject(srcCos) : null;
  if (cleanCos) {
    out.cosmeticsV9 = cleanCos;
  }
  return out;
}

function mergeV9KeyedMapWithTombstones<T>(
  exMap: Record<string, T>,
  exMeta: Record<string, number>,
  exDel: Record<string, number>,
  incMap: Record<string, T>,
  incMeta: Record<string, number>,
  incDel: Record<string, number>,
  preferIncoming: boolean,
  authoritativeIncomingMap: boolean,
  nowMs: number,
): { map: Record<string, T>; meta: Record<string, number>; deleted: Record<string, number> } {
  const outMap: Record<string, T> = {};
  const outMeta: Record<string, number> = {};
  const outDel: Record<string, number> = {};

  const effectiveIncDel: Record<string, number> = { ...incDel };
  // 在 PUT 权威保存中，若前端显式提交了完整 stickers/nameTags 对象且移除了旧键，自动补齐删除墓碑防止复活！
  if (preferIncoming && authoritativeIncomingMap) {
    for (const k of Object.keys(exMap)) {
      if (!Object.prototype.hasOwnProperty.call(incMap, k) && !effectiveIncDel[k]) {
        const exWTs = exMeta[k] ?? 0;
        effectiveIncDel[k] = Math.max(nowMs, exWTs + 1);
      }
    }
  }

  const keys = new Set<string>([
    ...Object.keys(exMap),
    ...Object.keys(exDel),
    ...Object.keys(incMap),
    ...Object.keys(effectiveIncDel),
  ]);

  for (const k of keys) {
    const hasEx = Object.prototype.hasOwnProperty.call(exMap, k);
    const hasInc = Object.prototype.hasOwnProperty.call(incMap, k);
    const exDelTs = exDel[k] ?? 0;
    const incDelTs = effectiveIncDel[k] ?? 0;
    const exWriteTs = hasEx ? (exMeta[k] || 1) : 0;
    const incWriteTs = hasInc
      ? (incMeta[k] || (preferIncoming ? Math.max(nowMs, exWriteTs + 1, exDelTs + 1) : 1))
      : 0;

    const exIsDel = exDelTs > exWriteTs;
    const incIsDel = incDelTs > incWriteTs;
    const exTs = exIsDel ? exDelTs : exWriteTs;
    const incTs = incIsDel ? incDelTs : incWriteTs;

    if (exTs === 0 && incTs === 0) continue;

    let chooseInc: boolean;
    if (exTs === 0) {
      chooseInc = true;
    } else if (incTs === 0) {
      chooseInc = false;
    } else if (incTs !== exTs) {
      chooseInc = incTs > exTs;
    } else if (incIsDel && !exIsDel && preferIncoming) {
      chooseInc = true;
    } else if (exIsDel && !incIsDel && !preferIncoming) {
      chooseInc = false;
    } else {
      chooseInc = preferIncoming;
    }

    if (chooseInc) {
      if (incIsDel) {
        outDel[k] = incDelTs;
      } else if (hasInc) {
        outMap[k] = incMap[k]!;
        outMeta[k] = incMeta[k] || incWriteTs;
      }
    } else if (exIsDel) {
      outDel[k] = exDelTs;
    } else if (hasEx) {
      outMap[k] = exMap[k]!;
      outMeta[k] = exMeta[k] || nowMs;
    }
  }

  return { map: outMap, meta: outMeta, deleted: outDel };
}

function mergeV9CosmeticsFields(
  existingSettings: Record<string, unknown>,
  incomingSettings: Record<string, unknown>,
  incomingTopLevelCos: unknown,
  preferIncoming: boolean,
): Record<string, unknown> {
  const rawIncomingCos = isPlainObject(incomingTopLevelCos)
    ? incomingTopLevelCos
    : isPlainObject(incomingSettings.cosmeticsV9)
      ? incomingSettings.cosmeticsV9
      : null;
  const ex = extractV9CosmeticsFields(existingSettings);
  const inc = extractV9CosmeticsFields(incomingSettings, incomingTopLevelCos);
  const exCos = isPlainObject(ex.cosmeticsV9) ? sanitizeV9CosmeticsObject(ex.cosmeticsV9) : null;
  const incCos = isPlainObject(inc.cosmeticsV9) ? sanitizeV9CosmeticsObject(inc.cosmeticsV9) : null;
  const out: Record<string, unknown> = {};
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  if (exCos && incCos) {
    const exMeta = exCos._meta ?? emptyV9CosmeticsMeta();
    const exDel = exCos._deleted ?? emptyV9CosmeticsDeleted();
    const incMeta = incCos._meta ?? emptyV9CosmeticsMeta();
    const incDel = incCos._deleted ?? emptyV9CosmeticsDeleted();

    const incHasStickersObj = Boolean(rawIncomingCos && isPlainObject(rawIncomingCos.stickers));
    const incHasNameTagsObj = Boolean(rawIncomingCos && isPlainObject(rawIncomingCos.nameTags));

    const mStickers = mergeV9KeyedMapWithTombstones(
      exCos.stickers,
      exMeta.stickers,
      exDel.stickers,
      incCos.stickers,
      incMeta.stickers,
      incDel.stickers,
      preferIncoming,
      incHasStickersObj,
      nowMs,
    );
    const mTags = mergeV9KeyedMapWithTombstones(
      exCos.nameTags,
      exMeta.nameTags,
      exDel.nameTags,
      incCos.nameTags,
      incMeta.nameTags,
      incDel.nameTags,
      preferIncoming,
      incHasNameTagsObj,
      nowMs,
    );

    const gloves: Record<'CT' | 'T', SandstormV9GloveSpec> = {
      CT: { id: 'tactical_black', wear: 0.08 },
      T: { id: 'desert_nomad', wear: 0.08 },
    };
    const nextMeta = emptyV9CosmeticsMeta();
    const nextDel = emptyV9CosmeticsDeleted();
    nextMeta.stickers = mStickers.meta;
    nextDel.stickers = mStickers.deleted;
    nextMeta.nameTags = mTags.meta;
    nextDel.nameTags = mTags.deleted;

    for (const tm of VALID_V9_TEAMS) {
      const exGTs = exMeta.gloves[tm] ?? 0;
      const rawGlovesObj = rawIncomingCos && isPlainObject(rawIncomingCos.gloves) ? rawIncomingCos.gloves : null;
      const rawHasGlove = Boolean(rawGlovesObj && rawGlovesObj[tm] !== undefined);
      const incGTs = incMeta.gloves[tm] || (preferIncoming && rawHasGlove ? Math.max(nowMs, exGTs + 1) : 0);
      const takeInc = incGTs !== exGTs ? incGTs > exGTs : preferIncoming;
      gloves[tm] = takeInc ? incCos.gloves[tm] : exCos.gloves[tm];
      nextMeta.gloves[tm] = Math.max(exGTs, incGTs);
    }

    const loadouts = {
      CT: {
        default: emptyV9LoadoutPreset(gloves.CT.id),
        comp: emptyV9LoadoutPreset(gloves.CT.id),
        tdm: emptyV9LoadoutPreset(gloves.CT.id),
        fun: emptyV9LoadoutPreset(gloves.CT.id),
      },
      T: {
        default: emptyV9LoadoutPreset(gloves.T.id),
        comp: emptyV9LoadoutPreset(gloves.T.id),
        tdm: emptyV9LoadoutPreset(gloves.T.id),
        fun: emptyV9LoadoutPreset(gloves.T.id),
      },
    };

    const rawIncLoadouts = rawIncomingCos && isPlainObject(rawIncomingCos.loadouts) ? rawIncomingCos.loadouts : null;

    for (const tm of VALID_V9_TEAMS) {
      const defG = tm === 'T' ? 'desert_nomad' : 'tactical_black';
      const rawIncTeam = rawIncLoadouts && isPlainObject(rawIncLoadouts[tm]) ? rawIncLoadouts[tm] : null;
      for (const mg of VALID_V9_MODE_GROUPS) {
        const lkey = `${tm}:${mg}`;
        const eP = exCos.loadouts[tm][mg];
        const iP = incCos.loadouts[tm][mg];
        const exDelTs = exDel.loadouts[lkey] ?? 0;
        const incDelTs = incDel.loadouts[lkey] ?? 0;
        const exWTs = exMeta.loadouts[lkey] ?? 0;
        const rawSentPreset = Boolean(rawIncTeam && isPlainObject(rawIncTeam[mg]));
        const incWTs =
          incMeta.loadouts[lkey] ||
          (preferIncoming && rawSentPreset && !incDelTs && !isV9LoadoutPresetEmpty(iP, defG)
            ? Math.max(nowMs, exWTs + 1, exDelTs + 1)
            : 0);
        const exIsDel = exDelTs > exWTs;
        const incIsDel = incDelTs > incWTs;
        const exEffTs = exIsDel ? exDelTs : exWTs;
        const incEffTs = incIsDel ? incDelTs : incWTs;

        if (exIsDel || incIsDel) {
          const chooseInc = incEffTs !== exEffTs ? incEffTs > exEffTs : preferIncoming;
          if (chooseInc) {
            if (incIsDel) {
              loadouts[tm][mg] = emptyV9LoadoutPreset(defG);
              nextDel.loadouts[lkey] = incDelTs;
            } else {
              loadouts[tm][mg] = iP;
              if (incWTs > 0) nextMeta.loadouts[lkey] = incWTs;
            }
          } else if (exIsDel) {
            loadouts[tm][mg] = emptyV9LoadoutPreset(defG);
            nextDel.loadouts[lkey] = exDelTs;
          } else {
            loadouts[tm][mg] = eP;
            if (exWTs > 0) nextMeta.loadouts[lkey] = exWTs;
          }
          continue;
        }

        if (exWTs > 0 || incWTs > 0) {
          const exEmpty = isV9LoadoutPresetEmpty(eP, exCos.gloves[tm].id);
          const incEmpty = isV9LoadoutPresetEmpty(iP, incCos.gloves[tm].id);
          if (incWTs > exWTs || (incWTs === exWTs && preferIncoming)) {
            loadouts[tm][mg] = iP;
            nextMeta.loadouts[lkey] = incWTs;
          } else if (exWTs > incWTs) {
            loadouts[tm][mg] = eP;
            nextMeta.loadouts[lkey] = exWTs;
          } else if (exEmpty && !incEmpty) {
            loadouts[tm][mg] = iP;
            nextMeta.loadouts[lkey] = nowMs;
          } else {
            loadouts[tm][mg] = eP;
            nextMeta.loadouts[lkey] = exWTs;
          }
          continue;
        }

        // 无显式 _meta 时间戳的兼容合并（保持历史 PUT/SYNC 语义，同时对非空写入补时间戳）
        loadouts[tm][mg] = preferIncoming
          ? {
              skins: { ...eP.skins, ...iP.skins },
              charms: { ...eP.charms, ...iP.charms },
              stickers: { ...eP.stickers, ...iP.stickers },
              nameTags: { ...eP.nameTags, ...iP.nameTags },
              gloves: iP.gloves,
              dogtagStyle: iP.dogtagStyle || eP.dogtagStyle,
              mvpMusicKit: iP.mvpMusicKit || eP.mvpMusicKit,
            }
          : {
              skins: { ...iP.skins, ...eP.skins },
              charms: { ...iP.charms, ...eP.charms },
              stickers: { ...iP.stickers, ...eP.stickers },
              nameTags: { ...iP.nameTags, ...eP.nameTags },
              gloves: eP.gloves,
              dogtagStyle: eP.dogtagStyle || iP.dogtagStyle,
              mvpMusicKit: eP.mvpMusicKit || iP.mvpMusicKit,
            };
        if (!isV9LoadoutPresetEmpty(loadouts[tm][mg], gloves[tm].id)) {
          nextMeta.loadouts[lkey] = nowMs;
        }
      }
    }

    out.cosmeticsV9 = {
      schemaVersion: 1,
      stickers: mStickers.map,
      nameTags: mTags.map,
      gloves,
      loadouts,
      _meta: nextMeta,
      _deleted: nextDel,
      updatedAt: nowIso,
    };
  } else if (incCos || exCos) {
    const chosen = preferIncoming ? (incCos ?? exCos) : (exCos ?? incCos);
    if (chosen) {
      const meta = chosen._meta ? { ...chosen._meta } : emptyV9CosmeticsMeta();
      const rawChosenLoadouts =
        chosen === incCos && rawIncomingCos && isPlainObject(rawIncomingCos.loadouts)
          ? rawIncomingCos.loadouts
          : null;
      for (const k of Object.keys(chosen.stickers)) {
        if (!meta.stickers[k]) meta.stickers[k] = nowMs;
      }
      for (const k of Object.keys(chosen.nameTags)) {
        if (!meta.nameTags[k]) meta.nameTags[k] = nowMs;
      }
      for (const tm of VALID_V9_TEAMS) {
        const rawTeam = rawChosenLoadouts && isPlainObject(rawChosenLoadouts[tm]) ? rawChosenLoadouts[tm] : null;
        for (const mg of VALID_V9_MODE_GROUPS) {
          const lkey = `${tm}:${mg}`;
          const explicitlySent = Boolean(rawTeam && isPlainObject(rawTeam[mg]));
          if (!meta.loadouts[lkey] && (explicitlySent || !isV9LoadoutPresetEmpty(chosen.loadouts[tm][mg], chosen.gloves[tm].id))) {
            meta.loadouts[lkey] = nowMs;
          }
        }
      }
      out.cosmeticsV9 = {
        ...chosen,
        _meta: meta,
        _deleted: chosen._deleted ?? emptyV9CosmeticsDeleted(),
        updatedAt: nowIso,
      };
    }
  }

  return out;
}

type SandstormV9CareerExt = {
  v: 1;
  counts: Record<string, number>;
  unlockedAt: Record<string, string>;
  dogtagCounts: Record<string, number>;
  dogtagStyle: string;
  mvpMusicKit: string;
  mvpMusicMute: boolean;
  updatedAt?: string;
};

function sanitizeV9CareerObject(raw: unknown): SandstormV9CareerExt | null {
  if (!isPlainObject(raw)) return null;
  const counts: Record<string, number> = {};
  if (isPlainObject(raw.counts)) {
    for (const [k, v] of Object.entries(raw.counts)) {
      if (!VALID_V9_ACHIEVEMENTS.has(k)) continue;
      const n = Math.floor(Number(v) || 0);
      if (n > 0) counts[k] = Math.min(999_999, n);
    }
  }
  const unlockedAt: Record<string, string> = {};
  if (isPlainObject(raw.unlockedAt)) {
    for (const [k, v] of Object.entries(raw.unlockedAt)) {
      if (!VALID_V9_ACHIEVEMENTS.has(k) || typeof v !== 'string') continue;
      const trimmed = v.trim();
      if (trimmed.length >= 8 && trimmed.length <= 40 && Number.isFinite(Date.parse(trimmed))) {
        unlockedAt[k] = trimmed;
      }
    }
  }
  const dogtagCounts: Record<string, number> = {};
  if (isPlainObject(raw.dogtagCounts)) {
    for (const [k, v] of Object.entries(raw.dogtagCounts)) {
      if (!VALID_V9_DOGTAGS.has(k)) continue;
      const n = Math.floor(Number(v) || 0);
      if (n > 0) dogtagCounts[k] = Math.min(999_999, n);
    }
  }
  const dogtagStyle =
    typeof raw.dogtagStyle === 'string' && VALID_V9_DOGTAG_STYLES.has(raw.dogtagStyle)
      ? raw.dogtagStyle
      : 'tactical_steel';
  const mvpMusicKit =
    typeof raw.mvpMusicKit === 'string' && VALID_V9_MVP_KITS.has(raw.mvpMusicKit)
      ? raw.mvpMusicKit
      : 'default_sandstorm';
  const mvpMusicMute = Boolean(raw.mvpMusicMute);
  const updatedAt =
    typeof raw.updatedAt === 'string' && Number.isFinite(Date.parse(raw.updatedAt))
      ? raw.updatedAt.slice(0, 40)
      : undefined;

  return {
    v: 1,
    counts,
    unlockedAt,
    dogtagCounts,
    dogtagStyle,
    mvpMusicKit,
    mvpMusicMute,
    ...(updatedAt ? { updatedAt } : {}),
  };
}

function extractV9CareerFields(
  rawSettings: Record<string, unknown>,
  topLevelAchievements?: unknown,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const srcAch = isPlainObject(topLevelAchievements)
    ? topLevelAchievements
    : isPlainObject(rawSettings.achievementsV9)
      ? rawSettings.achievementsV9
      : null;
  const cleanAch = srcAch ? sanitizeV9CareerObject(srcAch) : null;
  if (cleanAch) {
    out.achievementsV9 = cleanAch;
  }

  const rawStyle =
    typeof rawSettings.dogtagStyle === 'string'
      ? rawSettings.dogtagStyle
      : cleanAch?.dogtagStyle;
  if (typeof rawStyle === 'string' && VALID_V9_DOGTAG_STYLES.has(rawStyle)) {
    out.dogtagStyle = rawStyle;
  }

  const rawKit =
    typeof rawSettings.mvpMusicKit === 'string'
      ? rawSettings.mvpMusicKit
      : cleanAch?.mvpMusicKit;
  if (typeof rawKit === 'string' && VALID_V9_MVP_KITS.has(rawKit)) {
    out.mvpMusicKit = rawKit;
  }

  if (typeof rawSettings.mvpMusicMute === 'boolean') {
    out.mvpMusicMute = rawSettings.mvpMusicMute;
  } else if (cleanAch && rawSettings.achievementsV9) {
    out.mvpMusicMute = cleanAch.mvpMusicMute;
  }

  return out;
}

function mergeV9CareerFields(
  existingSettings: Record<string, unknown>,
  incomingSettings: Record<string, unknown>,
  incomingTopLevelAch: unknown,
  preferIncomingCosmetics: boolean,
): Record<string, unknown> {
  const ex = extractV9CareerFields(existingSettings);
  const inc = extractV9CareerFields(incomingSettings, incomingTopLevelAch);
  const exAch = isPlainObject(ex.achievementsV9) ? sanitizeV9CareerObject(ex.achievementsV9) : null;
  const incAch = isPlainObject(inc.achievementsV9) ? sanitizeV9CareerObject(inc.achievementsV9) : null;

  const out: Record<string, unknown> = {};

  const pickStyle = preferIncomingCosmetics
    ? (inc.dogtagStyle ?? ex.dogtagStyle)
    : (ex.dogtagStyle ?? inc.dogtagStyle);
  if (typeof pickStyle === 'string' && VALID_V9_DOGTAG_STYLES.has(pickStyle)) {
    out.dogtagStyle = pickStyle;
  }

  const pickKit = preferIncomingCosmetics
    ? (inc.mvpMusicKit ?? ex.mvpMusicKit)
    : (ex.mvpMusicKit ?? inc.mvpMusicKit);
  if (typeof pickKit === 'string' && VALID_V9_MVP_KITS.has(pickKit)) {
    out.mvpMusicKit = pickKit;
  }

  const pickMute = preferIncomingCosmetics
    ? (inc.mvpMusicMute !== undefined ? inc.mvpMusicMute : ex.mvpMusicMute)
    : (ex.mvpMusicMute !== undefined ? ex.mvpMusicMute : inc.mvpMusicMute);
  if (typeof pickMute === 'boolean') {
    out.mvpMusicMute = pickMute;
  }

  if (exAch || incAch) {
    const counts: Record<string, number> = { ...(exAch?.counts ?? {}) };
    for (const [k, v] of Object.entries(incAch?.counts ?? {})) {
      counts[k] = Math.max(counts[k] ?? 0, v);
    }
    const unlockedAt: Record<string, string> = { ...(exAch?.unlockedAt ?? {}) };
    for (const [k, ts] of Object.entries(incAch?.unlockedAt ?? {})) {
      if (!unlockedAt[k] || ts < unlockedAt[k]) unlockedAt[k] = ts;
    }
    const dogtagCounts: Record<string, number> = { ...(exAch?.dogtagCounts ?? {}) };
    for (const [k, v] of Object.entries(incAch?.dogtagCounts ?? {})) {
      dogtagCounts[k] = Math.max(dogtagCounts[k] ?? 0, v);
    }
    out.achievementsV9 = {
      v: 1,
      counts,
      unlockedAt,
      dogtagCounts,
      dogtagStyle: typeof out.dogtagStyle === 'string' ? out.dogtagStyle : 'tactical_steel',
      mvpMusicKit: typeof out.mvpMusicKit === 'string' ? out.mvpMusicKit : 'default_sandstorm',
      mvpMusicMute: Boolean(out.mvpMusicMute),
      updatedAt: new Date().toISOString(),
    };
  }

  return out;
}

function isV9CosmeticEntitled(
  kind: 'dogtag' | 'music',
  id: string,
  ctx: {
    isAdmin: boolean;
    totalKills: number;
    totalMvps: number;
    counts: Record<string, number>;
  },
): boolean {
  if (ctx.isAdmin) return true;
  const unlockedCount = Object.values(ctx.counts).filter((n) => n > 0).length;
  if (kind === 'dogtag') {
    if (id === 'tactical_steel') return true;
    if (id === 'obsidian_gold') return unlockedCount >= 3 || ctx.totalKills >= 100;
    if (id === 'crimson_carbon') return (ctx.counts.art_of_death ?? 0) > 0 || unlockedCount >= 5;
    if (id === 'arctic_titanium') return (ctx.counts.clutch_win ?? 0) > 0 || (ctx.counts.clutch_defuse ?? 0) > 0;
    if (id === 'neon_pulse') return (ctx.counts.pentakill_5k ?? 0) > 0 || (ctx.counts.team_wipe ?? 0) > 0 || unlockedCount >= 7;
    return false;
  }
  if (id === 'default_sandstorm' || id === 'synth_overdrive' || id === 'silent_kit') return true;
  if (id === 'desert_brass') return ctx.totalMvps >= 1 || unlockedCount >= 2;
  if (id === 'cyber_pulse') return unlockedCount >= 3 || ctx.totalKills >= 100;
  if (id === 'orchestral_valor') return ctx.totalMvps >= 5 || unlockedCount >= 5;
  return false;
}

function enforceCosmeticEntitlements(
  settings: Record<string, unknown>,
  effectiveUnlocked: { skins: readonly string[]; charms: readonly string[] },
  v9Ctx?: { isAdmin: boolean; totalKills: number; totalMvps: number },
): Record<string, unknown> {
  const allowedSkins = new Set<string>([
    ...effectiveUnlocked.skins,
    ...VALID_V9_REACTIVE_SKINS,
  ]);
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

  if (v9Ctx) {
    const cleanAch = isPlainObject(out.achievementsV9) ? sanitizeV9CareerObject(out.achievementsV9) : null;
    const counts = cleanAch?.counts ?? {};
    const entCtx = {
      isAdmin: v9Ctx.isAdmin,
      totalKills: v9Ctx.totalKills,
      totalMvps: v9Ctx.totalMvps,
      counts,
    };
    if (
      typeof out.dogtagStyle === 'string' &&
      (!VALID_V9_DOGTAG_STYLES.has(out.dogtagStyle) || !isV9CosmeticEntitled('dogtag', out.dogtagStyle, entCtx))
    ) {
      out.dogtagStyle = 'tactical_steel';
    }
    if (
      typeof out.mvpMusicKit === 'string' &&
      (!VALID_V9_MVP_KITS.has(out.mvpMusicKit) || !isV9CosmeticEntitled('music', out.mvpMusicKit, entCtx))
    ) {
      out.mvpMusicKit = 'default_sandstorm';
    }
    if (cleanAch) {
      out.achievementsV9 = {
        ...cleanAch,
        dogtagStyle: typeof out.dogtagStyle === 'string' ? out.dogtagStyle : 'tactical_steel',
        mvpMusicKit: typeof out.mvpMusicKit === 'string' ? out.mvpMusicKit : 'default_sandstorm',
        mvpMusicMute: typeof out.mvpMusicMute === 'boolean' ? out.mvpMusicMute : cleanAch.mvpMusicMute,
      };
    }
  }

  // Batch 6 C06: 对 cosmeticsV9 按 CT/T 与模式组装备预设执行权限校验与安全回退（未解锁/已移除物品安全回退）
  if (isPlainObject(out.cosmeticsV9)) {
    const cleanCos = sanitizeV9CosmeticsObject(out.cosmeticsV9);
    if (cleanCos) {
      const cleanAch = isPlainObject(out.achievementsV9) ? sanitizeV9CareerObject(out.achievementsV9) : null;
      const entCtx = v9Ctx
        ? {
            isAdmin: v9Ctx.isAdmin,
            totalKills: v9Ctx.totalKills,
            totalMvps: v9Ctx.totalMvps,
            counts: cleanAch?.counts ?? {},
          }
        : null;
      for (const tm of VALID_V9_TEAMS) {
        if (!VALID_V9_GLOVES.has(cleanCos.gloves[tm].id)) {
          cleanCos.gloves[tm] = { id: 'tactical_black', wear: 0.08 };
        }
        for (const mg of VALID_V9_MODE_GROUPS) {
          const preset = cleanCos.loadouts[tm][mg];
          const safeSkins: Record<string, string> = {};
          for (const [wid, sid] of Object.entries(preset.skins)) {
            safeSkins[wid] = sid === 'default' || allowedSkins.has(sid) ? sid : 'default';
          }
          preset.skins = safeSkins;

          const safeCharms: Record<string, string> = {};
          for (const [wid, cid] of Object.entries(preset.charms)) {
            safeCharms[wid] = cid === 'none' || allowedCharms.has(cid) ? cid : 'none';
          }
          preset.charms = safeCharms;

          if (!VALID_V9_GLOVES.has(preset.gloves.id)) {
            preset.gloves = { id: 'tactical_black', wear: 0.08 };
          }
          if (preset.dogtagStyle) {
            const okDt =
              VALID_V9_DOGTAG_STYLES.has(preset.dogtagStyle) &&
              (!entCtx || isV9CosmeticEntitled('dogtag', preset.dogtagStyle, entCtx));
            if (!okDt) preset.dogtagStyle = 'tactical_steel';
          }
          if (preset.mvpMusicKit) {
            const okMk =
              VALID_V9_MVP_KITS.has(preset.mvpMusicKit) &&
              (!entCtx || isV9CosmeticEntitled('music', preset.mvpMusicKit, entCtx));
            if (!okMk) preset.mvpMusicKit = 'default_sandstorm';
          }
        }
      }
      out.cosmeticsV9 = cleanCos;
    } else {
      delete out.cosmeticsV9;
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
  const rawSettingsObj = parseJsonObject(row.settings_json);
  const sanitizedBase = sanitizeSandstormSettings(rawSettingsObj);
  const reactiveSkins = extractReactiveSkinsFromMap(rawSettingsObj.skins);
  if (Object.keys(reactiveSkins).length > 0) {
    sanitizedBase.skins = {
      ...(isPlainObject(sanitizedBase.skins) ? sanitizedBase.skins : {}),
      ...reactiveSkins,
    };
  }
  const settings: Record<string, unknown> = {
    ...sanitizedBase,
    ...extractV9CareerFields(rawSettingsObj),
    ...extractV9CosmeticsFields(rawSettingsObj),
  };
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
  const entitledSettings = enforceCosmeticEntitlements(settings, effectiveUnlocked, {
    isAdmin,
    totalKills: Number(row.total_kills),
    totalMvps: Number(row.total_mvps),
  });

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
  if (syncMeta?.appliedMigrationIds?.length) {
    careerPayload._appliedMigrationIds = syncMeta.appliedMigrationIds.slice(-MAX_APPLIED_MIGRATION_IDS);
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

const PROFILE_CAS_MAX_RETRIES = 4;
const MIN_PARKOUR_CLEAR_MS = 8_000;
const WEEKLY_MAX_IDLE_OVERHEAD_MS = 120_000;

function nextMonotonicIso(prevIso: string | undefined): string {
  const nowMs = Date.now();
  const prevMs = prevIso ? Date.parse(prevIso) : NaN;
  if (Number.isFinite(prevMs) && prevMs >= nowMs) {
    return new Date(prevMs + 1).toISOString();
  }
  return new Date(nowMs).toISOString();
}

function buildCasUpdateSandstormProfileStatement(
  db: D1Database,
  profile: SandstormProfile,
  expectedUpdatedAt: string,
  syncMeta?: CareerSyncMeta,
  requireParticipantMatchId?: string,
): D1PreparedStatement {
  const careerPayload: Record<string, unknown> = { ...profile.careerTotal };
  if (syncMeta) {
    if (syncMeta.lastSyncedDeltaAt) careerPayload._lastSyncedDeltaAt = syncMeta.lastSyncedDeltaAt;
    if (syncMeta.syncBudgetDay) careerPayload._syncBudgetDay = syncMeta.syncBudgetDay;
    if (syncMeta.syncDayMatches > 0) careerPayload._syncDayMatches = syncMeta.syncDayMatches;
    if (syncMeta.syncDayKills > 0) careerPayload._syncDayKills = syncMeta.syncDayKills;
    if (syncMeta.syncDayXp > 0) careerPayload._syncDayXp = syncMeta.syncDayXp;
    if (syncMeta.appliedMigrationIds.length > 0) {
      careerPayload._appliedMigrationIds = syncMeta.appliedMigrationIds.slice(-MAX_APPLIED_MIGRATION_IDS);
    }
  }
  const careerTotalJson = JSON.stringify(careerPayload);
  const unlockedItemsJson = JSON.stringify(normalizeUnlockedItems(profile.unlockedItems));
  const parkourBestMs = Math.max(0, Math.round(Number(profile.parkourBestMs) || 0));

  const participantGuard = requireParticipantMatchId
    ? ' AND EXISTS (SELECT 1 FROM arena_match_participants WHERE match_id = ? AND user_id = ?)'
    : '';
  const sql = `UPDATE sandstorm_profiles SET
       settings_json = ?,
       career_total_json = ?,
       career_online_json = ?,
       online_matches = ?,
       online_wins = ?,
       online_kills = ?,
       online_deaths = ?,
       online_headshots = ?,
       online_mvps = ?,
       online_rating = ?,
       total_matches = ?,
       total_wins = ?,
       total_kills = ?,
       total_deaths = ?,
       total_headshots = ?,
       total_mvps = ?,
       total_xp = ?,
       medals_json = ?,
       unlocked_items_json = ?,
       parkour_best_ms = ?,
       updated_at = ?
     WHERE user_id = ? AND updated_at = ?${participantGuard}`;

  const binds: unknown[] = [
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
    profile.userId,
    expectedUpdatedAt,
  ];
  if (requireParticipantMatchId) {
    binds.push(requireParticipantMatchId, profile.userId);
  }
  return db.prepare(sql).bind(...binds);
}

async function persistSandstormProfile(
  db: D1Database,
  profile: SandstormProfile,
  syncMeta?: CareerSyncMeta,
): Promise<void> {
  await buildPersistSandstormProfileStatement(db, profile, syncMeta).run();
}

export type CanonicalMvpCandidate = {
  id?: string | number | null;
  actorId?: string | number | null;
  userId?: string | null;
  name?: string | null;
  kills?: number;
  deaths?: number;
  damage?: number;
  mvps?: number;
  mvp?: number;
};

/**
 * R06 (#14): Canonical MVP comparator shared identically with client game.js:
 * descending by mvps -> kills -> damage -> -deaths -> stable userId/actorId tie-break.
 */
export function compareSandstormMvpCandidates(
  a: CanonicalMvpCandidate,
  b: CanonicalMvpCandidate,
): number {
  const mvpsA = Math.max(0, Math.round(Number(a.mvps ?? a.mvp ?? 0) || 0));
  const mvpsB = Math.max(0, Math.round(Number(b.mvps ?? b.mvp ?? 0) || 0));
  if (mvpsB !== mvpsA) return mvpsB - mvpsA;

  const killsA = Math.max(0, Math.round(Number(a.kills ?? 0) || 0));
  const killsB = Math.max(0, Math.round(Number(b.kills ?? 0) || 0));
  if (killsB !== killsA) return killsB - killsA;

  const dmgA = Math.max(0, Math.round(Number(a.damage ?? 0) || 0));
  const dmgB = Math.max(0, Math.round(Number(b.damage ?? 0) || 0));
  if (dmgB !== dmgA) return dmgB - dmgA;

  const deathsA = Math.max(0, Math.round(Number(a.deaths ?? 0) || 0));
  const deathsB = Math.max(0, Math.round(Number(b.deaths ?? 0) || 0));
  if (deathsA !== deathsB) return deathsA - deathsB;

  const idA = `${String(a.userId ?? '').trim()}\0${String(a.actorId ?? a.id ?? '').trim()}\0${String(a.name ?? '')}`;
  const idB = `${String(b.userId ?? '').trim()}\0${String(b.actorId ?? b.id ?? '').trim()}\0${String(b.name ?? '')}`;
  return idA < idB ? -1 : idA > idB ? 1 : 0;
}

export function resolveSandstormCanonicalMvp<T extends CanonicalMvpCandidate>(
  players: readonly T[],
  opts: {
    winnerTeam?: string | null;
    draw?: boolean;
    mvpUserId?: string | null;
    mvpActorId?: string | null;
    mvpName?: string | null;
    mvpKills?: number;
    mvpDeaths?: number;
  } = {},
): T | null {
  if (!players.length) return null;
  const ranked = [...players].sort(compareSandstormMvpCandidates);
  const top = ranked[0];
  if (!top) return null;

  const isDraw = Boolean(opts.draw || opts.winnerTeam === 'draw');
  const topKills = Math.max(0, Math.round(Number(top.kills ?? 0) || 0));
  const topMvps = Math.max(0, Math.round(Number(top.mvps ?? top.mvp ?? 0) || 0));
  const topDamage = Math.max(0, Math.round(Number(top.damage ?? 0) || 0));
  if (isDraw && topKills <= 0 && topMvps <= 0 && topDamage <= 0) {
    return null;
  }

  // If caller explicitly signaled no MVP (null ids and empty name), honor null.
  const hasExplicitUserId = typeof opts.mvpUserId === 'string' && opts.mvpUserId.trim().length > 0;
  const hasExplicitActorId =
    typeof opts.mvpActorId === 'string' && opts.mvpActorId.trim().length > 0;
  const explicitName = typeof opts.mvpName === 'string' ? opts.mvpName.trim() : '';

  if (opts.mvpUserId === null && opts.mvpActorId === null && explicitName === '') {
    return null;
  }

  // 1. Authoritative userId match (unambiguous even with duplicate display names)
  if (hasExplicitUserId) {
    const targetUid = opts.mvpUserId!.trim();
    const byUid = ranked.find((p) => typeof p.userId === 'string' && p.userId.trim() === targetUid);
    if (byUid) {
      const k = Math.max(0, Math.round(Number(byUid.kills ?? 0) || 0));
      const m = Math.max(0, Math.round(Number(byUid.mvps ?? byUid.mvp ?? 0) || 0));
      const d = Math.max(0, Math.round(Number(byUid.damage ?? 0) || 0));
      if (!(isDraw && k <= 0 && m <= 0 && d <= 0)) return byUid;
    }
  }

  // 2. Explicit actorId match
  if (hasExplicitActorId) {
    const targetAid = opts.mvpActorId!.trim();
    const byAid = ranked.find(
      (p) => String(p.actorId ?? p.id ?? '').trim() === targetAid,
    );
    if (byAid) {
      const k = Math.max(0, Math.round(Number(byAid.kills ?? 0) || 0));
      const m = Math.max(0, Math.round(Number(byAid.mvps ?? byAid.mvp ?? 0) || 0));
      const d = Math.max(0, Math.round(Number(byAid.damage ?? 0) || 0));
      if (!(isDraw && k <= 0 && m <= 0 && d <= 0)) return byAid;
    }
  }

  // 3. Canonical ranked winner takes priority whenever players carry differentiating stats,
  //    falling back to legacy (name + kills + deaths) match ONLY when tied or legacy payload lacks IDs.
  if (explicitName) {
    const exactLegacy = ranked.find((p) => {
      if (p.name !== explicitName) return false;
      if (opts.mvpKills !== undefined && Number(p.kills ?? 0) !== Number(opts.mvpKills)) {
        return false;
      }
      if (opts.mvpDeaths !== undefined && Number(p.deaths ?? 0) !== Number(opts.mvpDeaths)) {
        return false;
      }
      return true;
    });
    if (exactLegacy) {
      // Only prefer legacy match if it ties the canonical top on mvps/kills/damage/deaths
      // OR no player has explicit mvps differentiating them from legacy payload.
      const anyHasMvps = ranked.some((p) => Number(p.mvps ?? p.mvp ?? 0) > 0);
      if (!anyHasMvps || compareSandstormMvpCandidates(exactLegacy, top) === 0) {
        return exactLegacy;
      }
    }
  }

  // 4. Canonical top candidate
  return top;
}

export async function recordSandstormMatchResults(
  db: D1Database,
  record: ArenaMatchRecord,
  callerUserId?: string,
  opts?: { isRankedStandard?: boolean; coopMode?: boolean },
): Promise<{
  profile: SandstormProfile | null;
  newlyEarnedMedals: string[];
  settledParticipants: number;
}> {
  const isRankedStandard = opts?.isRankedStandard !== false && opts?.coopMode !== true;
  const seenUsers = new Set<string>();
  const rankedPlayers = [...record.players].sort(compareSandstormMvpCandidates);
  const isDraw = record.winnerTeam === 'draw';
  const canonicalMvp = resolveSandstormCanonicalMvp(rankedPlayers, {
    winnerTeam: record.winnerTeam,
    draw: isDraw,
    mvpUserId: record.mvpUserId,
    mvpActorId: record.mvpActorId,
    mvpName: record.mvpName,
    mvpKills: record.mvpKills,
    mvpDeaths: record.mvpDeaths,
  });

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

    let isMvp = false;
    if (!mvpClaimed && canonicalMvp) {
      const mvpUid = typeof canonicalMvp.userId === 'string' ? canonicalMvp.userId.trim() : '';
      if (mvpUid) {
        isMvp = uid === mvpUid;
      } else {
        isMvp = player === canonicalMvp || player.id === canonicalMvp.id;
      }
      if (isMvp) {
        mvpClaimed = true;
      }
    }

    // R06 (#14): Align FFA win determination strictly with client game.js (computePersonalSummary / recordCareerLocal):
    // in FFA, canonical MVP (including 0-kill damage > 0 tie-break winner) wins, while 0-contrib draw has no winner.
    const won =
      record.mode === 'ffa'
        ? isMvp
        : !isDraw && player.team === record.winnerTeam;

    let settledForUser = false;
    let finalUpdatedProfile: SandstormProfile | null = null;
    let finalNewlyEarned: string[] = [];

    for (let attempt = 0; attempt < PROFILE_CAS_MAX_RETRIES; attempt += 1) {
      const row = await ensureSandstormProfileRow(db, uid);
      const expectedUpdatedAt = row.updated_at;
      const syncMeta = extractCareerSyncMeta(row.career_total_json);
      const current = mapSandstormProfileRow(row, { isAdmin });
      const nowIso = nextMonotonicIso(expectedUpdatedAt);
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
      if (record.source === 'online' && isRankedStandard) {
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

      // Atomic CAS batch: both statements are gated on sandstorm_profiles.updated_at = expectedUpdatedAt
      // so concurrent profile writes never get overwritten and match settlement never double-credits.
      const insertParticipantStmt = db
        .prepare(
          `INSERT INTO arena_match_participants
             (match_id, user_id, source, won, kills, deaths, headshots, is_mvp, created_at)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
           WHERE EXISTS (SELECT 1 FROM sandstorm_profiles WHERE user_id = ? AND updated_at = ?)`,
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
          uid,
          expectedUpdatedAt,
        );
      const persistProfileStmt = buildCasUpdateSandstormProfileStatement(
        db,
        updatedProfile,
        expectedUpdatedAt,
        syncMeta,
        record.id,
      );

      let participantInserted = false;
      try {
        const [insertRes, updateRes] = await db.batch([insertParticipantStmt, persistProfileStmt]);
        participantInserted =
          Number(insertRes?.meta.changes ?? 0) > 0 && Number(updateRes?.meta.changes ?? 0) > 0;
      } catch (err) {
        const errMsg = String(err).toLowerCase();
        if (
          errMsg.includes('unique constraint') ||
          errMsg.includes('primary key') ||
          errMsg.includes('sqlite_constraint')
        ) {
          break;
        }
        throw err;
      }

      if (participantInserted) {
        settledForUser = true;
        finalUpdatedProfile = updatedProfile;
        finalNewlyEarned = newlyEarned;
        break;
      }

      const dupCheck = await db
        .prepare('SELECT 1 AS ok FROM arena_match_participants WHERE match_id = ? AND user_id = ?')
        .bind(record.id, uid)
        .first<{ ok: number }>();
      if (dupCheck) {
        break;
      }
    }

    if (settledForUser && finalUpdatedProfile) {
      settledParticipants += 1;
      if (callerUserId && uid === callerUserId) {
        callerProfile = finalUpdatedProfile;
        callerNewMedals = finalNewlyEarned;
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
  if (body.cosmeticsV9 !== undefined && !isPlainObject(body.cosmeticsV9)) {
    throw new CloudSecurityError('cosmeticsV9 必须为对象', 400);
  }
  if (body.achievementsV9 !== undefined && !isPlainObject(body.achievementsV9)) {
    throw new CloudSecurityError('achievementsV9 必须为对象', 400);
  }
  if (
    body.settings === undefined &&
    body.rangeBest === undefined &&
    body.achievementsV9 === undefined &&
    body.cosmeticsV9 === undefined
  ) {
    throw new CloudSecurityError('缺少要保存的配置数据', 400);
  }

  let savedProfile: SandstormProfile | null = null;
  let savedUnlocked: SandstormProfileResponse['effectiveUnlocked'] | null = null;

  for (let attempt = 0; attempt < PROFILE_CAS_MAX_RETRIES; attempt += 1) {
    const row = await ensureSandstormProfileRow(costEnv.DB, user.id);
    const expectedUpdatedAt = row.updated_at;
    const prevSyncMeta = extractCareerSyncMeta(row.career_total_json);
    const current = mapSandstormProfileRow(row, { isAdmin });
    const topRangeBest = body.rangeBest ? normalizeRangeBest(body.rangeBest) : null;
    const incomingSettingsObj = isPlainObject(body.settings) ? body.settings : {};
    const mergedPutBase = mergeSettingsForPut(
      current.settings,
      incomingSettingsObj,
      topRangeBest,
    );
    const putReactive = {
      ...extractReactiveSkinsFromMap(current.settings.skins),
      ...extractReactiveSkinsFromMap(incomingSettingsObj.skins),
    };
    if (Object.keys(putReactive).length > 0) {
      mergedPutBase.skins = {
        ...(isPlainObject(mergedPutBase.skins) ? mergedPutBase.skins : {}),
        ...putReactive,
      };
    }
    const nextSettings: Record<string, unknown> = {
      ...mergedPutBase,
      ...mergeV9CareerFields(current.settings, incomingSettingsObj, body.achievementsV9, true),
      ...mergeV9CosmeticsFields(current.settings, incomingSettingsObj, body.cosmeticsV9, true),
    };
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
    const nowIso = nextMonotonicIso(expectedUpdatedAt);
    const effectiveUnlocked = computeEffectiveUnlockedItems({
      isAdmin,
      unlockedItems: current.unlockedItems,
      totalXp: current.totalXp,
      totalKills: current.totalKills,
      parkourBestMs: current.parkourBestMs ?? 0,
      weaponKills: authoritativeWeaponKillsForUnlock(current.careerTotal.weapons),
    });
    const entitledSettings = enforceCosmeticEntitlements(nextSettings, effectiveUnlocked, {
      isAdmin,
      totalKills: current.totalKills,
      totalMvps: current.totalMvps,
    });

    const updatedProfile: SandstormProfile = {
      ...current,
      settings: entitledSettings,
      medals: nextMedals,
      effectiveUnlocked,
      isAdmin,
      updatedAt: nowIso,
    };
    const casRes = await buildCasUpdateSandstormProfileStatement(
      costEnv.DB,
      updatedProfile,
      expectedUpdatedAt,
      prevSyncMeta,
    ).run();
    if (Number(casRes.meta.changes ?? 0) > 0) {
      savedProfile = updatedProfile;
      savedUnlocked = effectiveUnlocked;
      break;
    }
  }

  if (!savedProfile || !savedUnlocked) {
    throw new CloudSecurityError('配置并发更新冲突，请稍后重试', 409);
  }
  const response: SandstormProfileResponse = {
    profile: savedProfile,
    isAdmin,
    effectiveUnlocked: savedUnlocked,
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
  if (body.cosmeticsV9 !== undefined && !isPlainObject(body.cosmeticsV9)) {
    throw new CloudSecurityError('cosmeticsV9 必须为对象', 400);
  }
  let guestMigrationId = '';
  if (body.guestMigrationId !== undefined && body.guestMigrationId !== null && body.guestMigrationId !== '') {
    if (typeof body.guestMigrationId !== 'string') {
      throw new CloudSecurityError('guestMigrationId 必须为字符串', 400);
    }
    const cleanMig = body.guestMigrationId.trim();
    if (!GUEST_MIGRATION_ID_RE.test(cleanMig)) {
      throw new CloudSecurityError('guestMigrationId 格式无效', 400);
    }
    guestMigrationId = cleanMig;
  } else if (isPlainObject(body.careerDelta) && typeof body.careerDelta.claimId === 'string') {
    const cleanClaim = body.careerDelta.claimId.trim();
    if (GUEST_MIGRATION_ID_RE.test(cleanClaim)) {
      guestMigrationId = cleanClaim;
    }
  }

  let savedSyncResponse: SandstormSyncResponse | null = null;
  for (let attempt = 0; attempt < PROFILE_CAS_MAX_RETRIES; attempt += 1) {
    const row = await ensureSandstormProfileRow(costEnv.DB, user.id);
    const expectedUpdatedAt = row.updated_at;
    const prevSyncMeta = extractCareerSyncMeta(row.career_total_json);
    const current = mapSandstormProfileRow(row, { isAdmin });
    const nowIso = nextMonotonicIso(expectedUpdatedAt);
    const todayUtc = nowIso.slice(0, 10);

    const topRangeBest = body.rangeBest ? normalizeRangeBest(body.rangeBest) : null;
    const incomingSettingsObj = isPlainObject(body.settings) ? body.settings : {};
    const mergedSyncBase = mergeSettingsForSync(
      current.settings,
      incomingSettingsObj,
      topRangeBest,
    );
    const syncReactive = {
      ...extractReactiveSkinsFromMap(incomingSettingsObj.skins),
      ...extractReactiveSkinsFromMap(current.settings.skins),
    };
    if (Object.keys(syncReactive).length > 0) {
      mergedSyncBase.skins = {
        ...(isPlainObject(mergedSyncBase.skins) ? mergedSyncBase.skins : {}),
        ...syncReactive,
      };
    }
    const nextSettings: Record<string, unknown> = {
      ...mergedSyncBase,
      ...mergeV9CareerFields(current.settings, incomingSettingsObj, body.achievementsV9, false),
      ...mergeV9CosmeticsFields(current.settings, incomingSettingsObj, body.cosmeticsV9, false),
    };
    if (JSON.stringify(nextSettings).length > 24_576) {
      throw new CloudSecurityError('配置数据过大', 413);
    }

    let nextCareerTotal = current.careerTotal;
    let nextTotalXp = current.totalXp;
    const nextSyncMeta: CareerSyncMeta =
      prevSyncMeta.syncBudgetDay === todayUtc
        ? { ...prevSyncMeta, appliedMigrationIds: [...prevSyncMeta.appliedMigrationIds] }
        : {
            lastSyncedDeltaAt: prevSyncMeta.lastSyncedDeltaAt,
            syncBudgetDay: todayUtc,
            syncDayMatches: 0,
            syncDayKills: 0,
            syncDayXp: 0,
            appliedMigrationIds: [...prevSyncMeta.appliedMigrationIds],
          };

    if (isPlainObject(body.careerDelta)) {
      const ownedByCloudCache =
        typeof body.careerDelta._ownerUserId === 'string' &&
        body.careerDelta._ownerUserId.trim().length > 0;
      const alreadyAppliedMigration = Boolean(
        guestMigrationId && nextSyncMeta.appliedMigrationIds.includes(guestMigrationId),
      );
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
        !alreadyAppliedMigration &&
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
        if (guestMigrationId) {
          nextSyncMeta.appliedMigrationIds.push(guestMigrationId);
          if (nextSyncMeta.appliedMigrationIds.length > MAX_APPLIED_MIGRATION_IDS) {
            nextSyncMeta.appliedMigrationIds = nextSyncMeta.appliedMigrationIds.slice(
              -MAX_APPLIED_MIGRATION_IDS,
            );
          }
        }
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
    const entitledSettings = enforceCosmeticEntitlements(nextSettings, effectiveUnlocked, {
      isAdmin,
      totalKills: nextCareerTotal.kills,
      totalMvps: nextCareerTotal.mvps,
    });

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

    const casRes = await buildCasUpdateSandstormProfileStatement(
      costEnv.DB,
      updatedProfile,
      expectedUpdatedAt,
      nextSyncMeta,
    ).run();
    if (Number(casRes.meta.changes ?? 0) > 0) {
      savedSyncResponse = {
        profile: updatedProfile,
        newlyEarnedMedals,
        isAdmin,
        effectiveUnlocked,
      };
      break;
    }
  }

  if (!savedSyncResponse) {
    throw new CloudSecurityError('战绩同步并发冲突，请稍后重试', 409);
  }
  return c.json(savedSyncResponse);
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

// Reuse the run store with an isolated namespace. Only the digest of the opaque
// ticket is kept server-side. Weekly tokens have a different format and signature.
const REGULAR_RUN_SCOPE = 'regular-v1';
sandstormRoutes.post('/api/sandstorm/parkour/start', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);
  const body = await readBoundedJson(c.req.raw, 1024);
  const mapId = String(body.mapId ?? '');
  const track = String(body.track ?? '');
  if (!isValidParkourMap(mapId) || !isValidParkourTrack(track)) {
    throw new CloudSecurityError('无效的跑酷地图或赛道', 400);
  }
  const limited = await Promise.all([
    countRateLimit(costEnv, `sandstorm:regular:start:user:${user.id}`, 600_000, 90),
    countRateLimit(costEnv, `sandstorm:regular:start:ip:${ctx.address}`, 600_000, 180),
  ]);
  if (limited.some(Boolean)) throw new CloudSecurityError('发起跑酷过于频繁，请稍后再试', 429);

  const now = Date.now();
  const runToken = `regular_${crypto.randomUUID()}`;
  const hash = await digestHex(runToken);
  await costEnv.DB.batch([
    costEnv.DB.prepare(
      "DELETE FROM sandstorm_weekly_runs WHERE id IN (SELECT id FROM sandstorm_weekly_runs WHERE expires_at_ms <= ? AND week_id = ? LIMIT 32)",
    ).bind(now, REGULAR_RUN_SCOPE),
    costEnv.DB.prepare(
      `INSERT INTO sandstorm_weekly_runs
        (id, week_id, user_id, map_id, map_version, track, rule_hash, token_hash, started_at_ms, expires_at_ms, created_at)
       VALUES (?, ?, ?, ?, 'v1', ?, ?, ?, ?, ?, ?)`,
    ).bind(`prun_${crypto.randomUUID()}`, REGULAR_RUN_SCOPE, user.id, mapId, track,
      REGULAR_RUN_SCOPE, hash, now, now + 3_600_000 + WEEKLY_MAX_IDLE_OVERHEAD_MS, new Date(now).toISOString()),
  ]);
  c.header('Cache-Control', 'no-store');
  return c.json({ runToken }, 201);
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

  const timeMs = body.timeMs;
  if (typeof timeMs !== 'number' || !Number.isSafeInteger(timeMs)) {
    throw new CloudSecurityError('通关耗时 timeMs 必须为有效毫秒数', 400);
  }
  const safeTimeMs = Math.round(timeMs);
  if (safeTimeMs < MIN_PARKOUR_CLEAR_MS || safeTimeMs > 3_600_000) {
    await writeAppLog(costEnv, {
      level: 'warn',
      source: 'server',
      category: 'sandstorm',
      message: `跑酷异常通关耗时被拦截 (${safeTimeMs}ms)`,
      path: '/api/sandstorm/parkour',
      method: 'POST',
      status: 400,
      address: ctx.address,
      visitorId: ctx.visitorId,
      meta: { userId: user.id, mapId, track, timeMs: safeTimeMs },
    }, background(c));
    throw new CloudSecurityError(
      `通关耗时需在 ${MIN_PARKOUR_CLEAR_MS.toLocaleString()}～3,600,000 毫秒之间`,
      400,
    );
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
  const token = body.runToken;
  if (typeof token !== 'string' || !/^regular_[a-f0-9-]{36}$/.test(token)) {
    throw new CloudSecurityError('缺少本次跑酷凭据，请刷新游戏并重新起跑', 403);
  }
  // Both courses have 16 markers including spawn. I Wanna allows bypassing
  // the optional penultimate marker, so use the first 13 and finish there.
  const expected = mapId === 'iwanna' ? 14 : 15;
  const splits = body.splitsMs;
  if (!Array.isArray(splits) || splits.length !== expected ||
      splits.some((v, i) => !Number.isSafeInteger(v) || v <= (i ? splits[i - 1] : 0)) ||
      splits[expected - 1] !== safeTimeMs) {
    throw new CloudSecurityError('跑酷分段计时无效', 400);
  }
  const now = Date.now();
  // Atomically consume once, including in races between two submit requests.
  const claim = await db.prepare(
    `DELETE FROM sandstorm_weekly_runs WHERE token_hash = ? AND week_id = ?
       AND user_id = ? AND map_id = ? AND track = ? AND status = 'active'
       AND expires_at_ms > ? AND started_at_ms BETWEEN ? AND ?`,
  ).bind(await digestHex(token), REGULAR_RUN_SCOPE, user.id, mapId, track, now,
    now - safeTimeMs - WEEKLY_MAX_IDLE_OVERHEAD_MS,
    now - safeTimeMs + WEEKLY_CLOCK_TOLERANCE_MS).run();
  if (!claim.meta.changes) {
    throw new CloudSecurityError('跑酷凭据已失效、已使用或与本局时间不符', 409);
  }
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
  await unlockUserAchievement(db, user.id, 'first_parkour_clear', savedRow.id).catch(() => {});
  return c.json(response, 201);
});

// ============================================================================
// V6.5 — Weekly Parkour Challenge & Anti-Cheat RunToken Pipeline
// ============================================================================

type WeeklyEventDbRow = {
  week_id: string;
  map_id: string;
  map_version: string;
  track: string;
  rule_hash: string;
  title: string;
  rules_json: string;
  starts_at: string;
  ends_at: string;
  created_at: string;
};

type WeeklyRunDbRow = {
  id: string;
  week_id: string;
  user_id: string;
  map_id: string;
  map_version: string;
  track: string;
  rule_hash: string;
  token_hash: string;
  started_at_ms: number;
  expires_at_ms: number;
  consumed_at_ms: number | null;
  reported_time_ms: number | null;
  status: string;
  created_at: string;
};

type WeeklyScoreDbRow = {
  id: string;
  week_id: string;
  map_id: string;
  map_version: string;
  rule_hash: string;
  track: string;
  user_id: string;
  username: string;
  time_ms: number;
  splits_json: string;
  checkpoints_used: number;
  peak_speed: number;
  run_id: string;
  created_at: string;
  updated_at: string;
};

const WEEKLY_RUN_TTL_MS = 30 * 60 * 1000;
const WEEKLY_CLOCK_TOLERANCE_MS = 1500;
const WEEKLY_RUN_TOKEN_RE = /^([A-Za-z0-9_-]{8,48})\.([a-f0-9]{64})$/;

export function getIsoWeekWindow(dateInput: Date | number = Date.now()): {
  weekId: string;
  isoYear: number;
  isoWeek: number;
  startsAt: string;
  endsAt: string;
} {
  const d = new Date(typeof dateInput === 'number' ? dateInput : dateInput.getTime());
  const utcMidnight = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dayNum = utcMidnight.getUTCDay() || 7;
  const mondayMs = utcMidnight.getTime() - (dayNum - 1) * 86_400_000;
  const endMs = mondayMs + 7 * 86_400_000 - 1;
  const thursday = new Date(mondayMs + 3 * 86_400_000);
  const isoYear = thursday.getUTCFullYear();
  const yearStart = Date.UTC(isoYear, 0, 1);
  const isoWeek = Math.ceil(((thursday.getTime() - yearStart) / 86_400_000 + 1) / 7);
  const weekId = `${isoYear}-W${String(isoWeek).padStart(2, '0')}`;
  return {
    weekId,
    isoYear,
    isoWeek,
    startsAt: new Date(mondayMs).toISOString(),
    endsAt: new Date(endMs).toISOString(),
  };
}

function parseWeeklyRules(rawJson: string, mapId: 'orbital' | 'iwanna'): WeeklyEventRules {
  const obj = parseJsonObject(rawJson);
  const fallbackReward = SANDSTORM_WEEKLY_REWARDS[0]!;
  const expectedCheckpoints = Math.max(
    1,
    Math.min(64, Math.round(Number(obj.expectedCheckpoints) || 15)),
  );
  const maxPeakSpeed = Math.max(
    300,
    Math.min(5000, Number(obj.maxPeakSpeed) || (mapId === 'orbital' ? 1800 : 1600)),
  );
  const gravityScale =
    typeof obj.gravityScale === 'number' && Number.isFinite(obj.gravityScale)
      ? Math.max(0.25, Math.min(2, obj.gravityScale))
      : 1;
  const allowBhop = obj.allowBhop !== false;
  const rewardId =
    typeof obj.rewardId === 'string' && obj.rewardId.trim()
      ? obj.rewardId.trim().slice(0, 48)
      : fallbackReward.id;
  const rewardLabel =
    typeof obj.rewardLabel === 'string' && obj.rewardLabel.trim()
      ? obj.rewardLabel.trim().slice(0, 64)
      : fallbackReward.name;
  return {
    expectedCheckpoints,
    maxPeakSpeed,
    gravityScale,
    allowBhop,
    rewardId,
    rewardLabel,
  };
}

function mapWeeklyEventRow(row: WeeklyEventDbRow): WeeklyEventRecord {
  const mapId: 'orbital' | 'iwanna' = row.map_id === 'iwanna' ? 'iwanna' : 'orbital';
  const track: 'hardcore' | 'autobhop' = row.track === 'autobhop' ? 'autobhop' : 'hardcore';
  return {
    weekId: row.week_id,
    mapId,
    mapVersion: row.map_version || 'v1',
    track,
    ruleHash: row.rule_hash,
    title: row.title,
    rules: parseWeeklyRules(row.rules_json, mapId),
    startsAt: row.starts_at,
    endsAt: row.ends_at,
  };
}

function parseSplitsJson(raw: string): number[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((n) => Math.round(Number(n)))
      .filter((n) => Number.isFinite(n) && n > 0);
  } catch {
    return [];
  }
}

function mapWeeklyScoreRow(row: WeeklyScoreDbRow, rank: number): WeeklyScoreRow {
  return {
    rank,
    userId: row.user_id,
    username: row.username,
    timeMs: Math.max(1, Math.round(Number(row.time_ms) || 1)),
    splitsMs: parseSplitsJson(row.splits_json),
    checkpointsUsed: Math.max(0, Math.round(Number(row.checkpoints_used) || 0)),
    peakSpeed: Math.max(0, Math.round((Number(row.peak_speed) || 0) * 10) / 10),
    updatedAt: row.updated_at,
  };
}

async function signWeeklyRunToken(
  secret: string,
  claims: {
    runId: string;
    userId: string;
    weekId: string;
    mapId: string;
    mapVersion: string;
    track: string;
    ruleHash: string;
  },
): Promise<{ runToken: string; sig: string }> {
  const payload = [
    'weekly-run',
    claims.runId,
    claims.userId,
    claims.weekId,
    claims.mapId,
    claims.mapVersion,
    claims.track,
    claims.ruleHash,
  ].join(':');
  const sig = await hmacHex(secret, payload);
  return { runToken: `${claims.runId}.${sig}`, sig };
}

export async function ensureCurrentWeeklyEvent(
  db: D1Database,
  nowMs = Date.now(),
): Promise<WeeklyEventRecord> {
  const win = getIsoWeekWindow(nowMs);
  const existing = await db
    .prepare('SELECT * FROM sandstorm_weekly_events WHERE week_id = ? LIMIT 1')
    .bind(win.weekId)
    .first<WeeklyEventDbRow>();
  if (existing) {
    return mapWeeklyEventRow(existing);
  }

  const mapId: 'orbital' | 'iwanna' = win.isoWeek % 2 === 0 ? 'iwanna' : 'orbital';
  const mapVersion = mapId === 'orbital' ? 'orbital-v5.2' : 'iwanna-v5.2';
  const track: 'hardcore' | 'autobhop' = 'hardcore';
  const reward =
    SANDSTORM_WEEKLY_REWARDS[(win.isoYear * 53 + win.isoWeek) % SANDSTORM_WEEKLY_REWARDS.length]!;
  const rules: WeeklyEventRules = {
    expectedCheckpoints: 15,
    maxPeakSpeed: mapId === 'orbital' ? 1800 : 1600,
    gravityScale: 1,
    allowBhop: true,
    rewardId: reward.id,
    rewardLabel: reward.name,
  };
  const ruleHash = (
    await digestHex(
      JSON.stringify({
        mapId,
        mapVersion,
        track,
        expectedCheckpoints: rules.expectedCheckpoints,
        maxPeakSpeed: rules.maxPeakSpeed,
        gravityScale: rules.gravityScale,
        allowBhop: rules.allowBhop,
      }),
    )
  ).slice(0, 16);
  const title =
    mapId === 'orbital'
      ? `周赛 ${win.weekId} · 星环身法圣殿极速赛`
      : `周赛 ${win.weekId} · 异星坑爹塔极限试炼`;
  const createdAt = new Date(nowMs).toISOString();

  await db
    .prepare(
      `INSERT OR IGNORE INTO sandstorm_weekly_events
         (week_id, map_id, map_version, track, rule_hash, title, rules_json, starts_at, ends_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      win.weekId,
      mapId,
      mapVersion,
      track,
      ruleHash,
      title,
      JSON.stringify(rules),
      win.startsAt,
      win.endsAt,
      createdAt,
    )
    .run();

  const row = await db
    .prepare('SELECT * FROM sandstorm_weekly_events WHERE week_id = ? LIMIT 1')
    .bind(win.weekId)
    .first<WeeklyEventDbRow>();
  if (row) {
    return mapWeeklyEventRow(row);
  }
  return {
    weekId: win.weekId,
    mapId,
    mapVersion,
    track,
    ruleHash,
    title,
    rules,
    startsAt: win.startsAt,
    endsAt: win.endsAt,
  };
}

async function grantWeeklyCosmeticHonorToProfile(
  db: D1Database,
  userId: string,
  rewardId: string,
): Promise<void> {
  if (!rewardId || !/^[a-z0-9_-]{1,32}$/i.test(rewardId)) return;
  const cleanReward = rewardId.trim().toLowerCase();
  for (let attempt = 0; attempt < PROFILE_CAS_MAX_RETRIES; attempt += 1) {
    const row = await ensureSandstormProfileRow(db, userId);
    const unlocked = normalizeUnlockedItems(row.unlocked_items_json ?? '{}');
    if (unlocked.honors.includes(cleanReward)) return;
    unlocked.honors.push(cleanReward);
    const nextIso = nextMonotonicIso(row.updated_at);
    const res = await db
      .prepare(
        'UPDATE sandstorm_profiles SET unlocked_items_json = ?, updated_at = ? WHERE user_id = ? AND updated_at = ?',
      )
      .bind(JSON.stringify(unlocked), nextIso, userId, row.updated_at)
      .run();
    if (Number(res.meta.changes ?? 0) > 0) return;
  }
}

sandstormRoutes.get('/api/sandstorm/weekly/current', async (c) => {
  const db = c.get('costEnv').DB;
  const ctx = c.get('cloudCtx');
  const event = await ensureCurrentWeeklyEvent(db);
  const rawLimit = Number(c.req.query('limit') ?? 30);
  const limit = Number.isInteger(rawLimit) && rawLimit >= 1 ? Math.min(50, rawLimit) : 30;

  const boardRows = await db
    .prepare(
      `SELECT s.*
       FROM sandstorm_weekly_scores s
       LEFT JOIN users u ON u.id = s.user_id
       WHERE s.week_id = ? AND s.map_version = ? AND s.rule_hash = ? AND s.track = ?
         AND (u.id IS NULL OR u.status = 'active')
       ORDER BY s.time_ms ASC, s.updated_at ASC
       LIMIT ?`,
    )
    .bind(event.weekId, event.mapVersion, event.ruleHash, event.track, limit)
    .all<WeeklyScoreDbRow>();

  const leaderboard: WeeklyScoreRow[] = boardRows.results.map((r, idx) =>
    mapWeeklyScoreRow(r, idx + 1),
  );

  let myBest: WeeklyScoreRow | null = null;
  let rewardUnlocked = false;
  if (ctx.user && ctx.user.status === 'active') {
    const [myRow, rewardRow] = await Promise.all([
      db
        .prepare(
          `SELECT * FROM sandstorm_weekly_scores
           WHERE week_id = ? AND map_version = ? AND rule_hash = ? AND track = ? AND user_id = ?
           LIMIT 1`,
        )
        .bind(event.weekId, event.mapVersion, event.ruleHash, event.track, ctx.user.id)
        .first<WeeklyScoreDbRow>(),
      db
        .prepare(
          `SELECT 1 AS ok FROM sandstorm_weekly_rewards
           WHERE user_id = ? AND week_id = ? AND reward_id = ?
           LIMIT 1`,
        )
        .bind(ctx.user.id, event.weekId, event.rules.rewardId)
        .first<{ ok: number }>(),
    ]);
    rewardUnlocked = Boolean(rewardRow?.ok === 1);
    if (myRow) {
      const rankRow = await db
        .prepare(
          `SELECT COUNT(*) + 1 AS rank
           FROM sandstorm_weekly_scores s
           LEFT JOIN users u ON u.id = s.user_id
           WHERE s.week_id = ? AND s.map_version = ? AND s.rule_hash = ? AND s.track = ?
             AND (s.time_ms < ? OR (s.time_ms = ? AND s.updated_at < ?))
             AND (u.id IS NULL OR u.status = 'active')`,
        )
        .bind(
          event.weekId,
          event.mapVersion,
          event.ruleHash,
          event.track,
          Number(myRow.time_ms),
          Number(myRow.time_ms),
          myRow.updated_at,
        )
        .first<{ rank: number }>();
      myBest = mapWeeklyScoreRow(myRow, Math.max(1, Number(rankRow?.rank ?? 1)));
    }
  }

  return c.json({
    event,
    leaderboard,
    myBest,
    rewardUnlocked,
  });
});

sandstormRoutes.post('/api/sandstorm/weekly/start', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);

  const limits = await Promise.all([
    countRateLimit(costEnv, `sandstorm:weekly:start:user:${user.id}`, 10 * 60_000, 20),
    countRateLimit(costEnv, `sandstorm:weekly:start:ip:${ctx.address}`, 10 * 60_000, 40),
  ]);
  if (limits.some(Boolean)) {
    throw new CloudSecurityError('周赛开局请求过于频繁，请稍后再试', 429);
  }

  const nowMs = Date.now();
  const expiresAtMs = nowMs + WEEKLY_RUN_TTL_MS;
  const event = await ensureCurrentWeeklyEvent(costEnv.DB, nowMs);
  const runId = `wrun_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  const { runToken } = await signWeeklyRunToken(costEnv.SESSION_SECRET, {
    runId,
    userId: user.id,
    weekId: event.weekId,
    mapId: event.mapId,
    mapVersion: event.mapVersion,
    track: event.track,
    ruleHash: event.ruleHash,
  });
  const tokenHash = await digestHex(runToken);
  const createdAt = new Date(nowMs).toISOString();

  await costEnv.DB.prepare(
    `INSERT INTO sandstorm_weekly_runs
       (id, week_id, user_id, map_id, map_version, track, rule_hash, token_hash, started_at_ms, expires_at_ms, consumed_at_ms, reported_time_ms, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 'active', ?)`,
  )
    .bind(
      runId,
      event.weekId,
      user.id,
      event.mapId,
      event.mapVersion,
      event.track,
      event.ruleHash,
      tokenHash,
      nowMs,
      expiresAtMs,
      createdAt,
    )
    .run();

  const response: WeeklyRunStartResponse = {
    runId,
    runToken,
    weekId: event.weekId,
    mapId: event.mapId,
    mapVersion: event.mapVersion,
    track: event.track,
    ruleHash: event.ruleHash,
    startedAtMs: nowMs,
    expiresAtMs,
  };
  return c.json(response, 201);
});

sandstormRoutes.post('/api/sandstorm/weekly/submit', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);

  const limits = await Promise.all([
    countRateLimit(costEnv, `sandstorm:weekly:submit:user:${user.id}`, 10 * 60_000, 30),
    countRateLimit(costEnv, `sandstorm:weekly:submit:ip:${ctx.address}`, 10 * 60_000, 60),
  ]);
  if (limits.some(Boolean)) {
    throw new CloudSecurityError('周赛成绩提交过于频繁，请稍后再试', 429);
  }

  const body = await readBoundedJson(c.req.raw, 16384);
  const rawToken = typeof body.runToken === 'string' ? body.runToken.trim() : '';
  const tokenMatch = WEEKLY_RUN_TOKEN_RE.exec(rawToken);
  if (!tokenMatch) {
    throw new CloudSecurityError('周赛令牌格式无效或签名校验失败', 403);
  }
  const runId = tokenMatch[1]!;
  const providedSig = tokenMatch[2]!;

  const db = costEnv.DB;
  const run = await db
    .prepare('SELECT * FROM sandstorm_weekly_runs WHERE id = ? LIMIT 1')
    .bind(runId)
    .first<WeeklyRunDbRow>();
  if (!run || run.user_id !== user.id || run.week_id === REGULAR_RUN_SCOPE) {
    throw new CloudSecurityError('周赛令牌无效或不属于当前账号', 403);
  }

  const { sig: expectedSig } = await signWeeklyRunToken(costEnv.SESSION_SECRET, {
    runId: run.id,
    userId: run.user_id,
    weekId: run.week_id,
    mapId: run.map_id,
    mapVersion: run.map_version,
    track: run.track,
    ruleHash: run.rule_hash,
  });
  const [sigValid, hashValid] = await Promise.all([
    timingSafeEqualText(providedSig, expectedSig),
    timingSafeEqualText(await digestHex(rawToken), run.token_hash),
  ]);
  if (!sigValid || !hashValid) {
    throw new CloudSecurityError('周赛令牌签名校验失败', 403);
  }

  const nowMs = Date.now();
  const consumeRes = await db
    .prepare(
      `UPDATE sandstorm_weekly_runs
       SET consumed_at_ms = ?
       WHERE id = ? AND user_id = ? AND consumed_at_ms IS NULL AND expires_at_ms >= ?`,
    )
    .bind(nowMs, run.id, user.id, nowMs)
    .run();
  if (Number(consumeRes.meta.changes ?? 0) === 0) {
    throw new CloudSecurityError('周赛令牌已使用、已过期或不可重复提交', 403);
  }

  const rejectRun = async (message: string, rawReported?: number | null): Promise<never> => {
    const safeRep =
      typeof rawReported === 'number' && Number.isFinite(rawReported)
        ? Math.max(0, Math.round(rawReported))
        : null;
    await db
      .prepare("UPDATE sandstorm_weekly_runs SET status = 'rejected', reported_time_ms = ? WHERE id = ?")
      .bind(safeRep, run.id)
      .run();
    await writeAppLog(costEnv, {
      level: 'warn',
      source: 'server',
      category: 'sandstorm',
      message: `周赛反作弊拦截：${message}`,
      path: '/api/sandstorm/weekly/submit',
      method: 'POST',
      status: 400,
      address: ctx.address,
      visitorId: ctx.visitorId,
      meta: {
        runId: run.id,
        userId: user.id,
        reportedTimeMs: safeRep,
        serverElapsedMs: nowMs - Number(run.started_at_ms),
      },
    }, background(c));
    throw new CloudSecurityError(message, 400);
  };

  const eventRow = await db
    .prepare('SELECT * FROM sandstorm_weekly_events WHERE week_id = ? LIMIT 1')
    .bind(run.week_id)
    .first<WeeklyEventDbRow>();
  if (!eventRow) {
    await rejectRun('周赛活动记录不存在');
  }
  const event = mapWeeklyEventRow(eventRow!);
  const rules = event.rules;

  const reportedTimeMs = body.reportedTimeMs;
  if (
    typeof reportedTimeMs !== 'number' ||
    !Number.isInteger(reportedTimeMs) ||
    reportedTimeMs < MIN_PARKOUR_CLEAR_MS ||
    reportedTimeMs > 3_600_000
  ) {
    await rejectRun(
      `周赛完赛耗时必须为 ${MIN_PARKOUR_CLEAR_MS.toLocaleString()}～3,600,000 的整数毫秒`,
      Number(reportedTimeMs),
    );
  }

  const serverElapsedMs = nowMs - Number(run.started_at_ms);
  if (
    serverElapsedMs < (reportedTimeMs as number) - WEEKLY_CLOCK_TOLERANCE_MS ||
    serverElapsedMs > (reportedTimeMs as number) + WEEKLY_MAX_IDLE_OVERHEAD_MS
  ) {
    await rejectRun('完赛耗时与服务端实测经过时间不符，已拦截异常提交', reportedTimeMs as number);
  }

  const rawSplits = body.splitsMs;
  if (!Array.isArray(rawSplits) || rawSplits.length !== rules.expectedCheckpoints) {
    await rejectRun(
      `分段计时数组长度必须严格等于 ${rules.expectedCheckpoints}`,
      reportedTimeMs as number,
    );
  }
  const splitsMs: number[] = [];
  let prevSplit = 0;
  for (const item of rawSplits as unknown[]) {
    if (typeof item !== 'number' || !Number.isInteger(item) || item <= prevSplit) {
      await rejectRun('分段计时必须为严格递增的正整数毫秒', reportedTimeMs as number);
    }
    splitsMs.push(item as number);
    prevSplit = item as number;
  }
  if (splitsMs[splitsMs.length - 1] !== reportedTimeMs) {
    await rejectRun('最终分段计时必须严格等于完赛总耗时', reportedTimeMs as number);
  }

  const checkpointsUsed = body.checkpointsUsed;
  if (
    typeof checkpointsUsed !== 'number' ||
    !Number.isInteger(checkpointsUsed) ||
    checkpointsUsed !== rules.expectedCheckpoints
  ) {
    await rejectRun(
      `检查点计数必须严格等于 ${rules.expectedCheckpoints}`,
      reportedTimeMs as number,
    );
  }

  const rawPeakSpeed = body.peakSpeed;
  if (
    typeof rawPeakSpeed !== 'number' ||
    !Number.isFinite(rawPeakSpeed) ||
    rawPeakSpeed < 0 ||
    rawPeakSpeed > rules.maxPeakSpeed
  ) {
    await rejectRun(
      `峰值速度超出周赛规则上限 (${rules.maxPeakSpeed} u/s)`,
      reportedTimeMs as number,
    );
  }
  const peakSpeed = Math.round((rawPeakSpeed as number) * 10) / 10;
  const safeTimeMs = reportedTimeMs as number;
  const nowIso = new Date(nowMs).toISOString();

  const prevBestRow = await db
    .prepare(
      `SELECT time_ms FROM sandstorm_weekly_scores
       WHERE week_id = ? AND map_version = ? AND rule_hash = ? AND track = ? AND user_id = ?
       LIMIT 1`,
    )
    .bind(run.week_id, run.map_version, run.rule_hash, run.track, user.id)
    .first<{ time_ms: number }>();
  const deltaFromPreviousPbMs = prevBestRow ? safeTimeMs - Number(prevBestRow.time_ms) : null;

  const scoreId = `wksc_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const [, upsertRes, savedRes, rewardRes] = await db.batch([
    db
      .prepare("UPDATE sandstorm_weekly_runs SET status = 'completed', reported_time_ms = ? WHERE id = ?")
      .bind(safeTimeMs, run.id),
    db
      .prepare(
        `INSERT INTO sandstorm_weekly_scores
           (id, week_id, map_id, map_version, rule_hash, track, user_id, username, time_ms, splits_json, checkpoints_used, peak_speed, run_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(week_id, map_version, rule_hash, track, user_id) DO UPDATE SET
           username = excluded.username,
           time_ms = excluded.time_ms,
           splits_json = excluded.splits_json,
           checkpoints_used = excluded.checkpoints_used,
           peak_speed = excluded.peak_speed,
           run_id = excluded.run_id,
           updated_at = excluded.updated_at
         WHERE excluded.time_ms < sandstorm_weekly_scores.time_ms`,
      )
      .bind(
        scoreId,
        run.week_id,
        run.map_id,
        run.map_version,
        run.rule_hash,
        run.track,
        user.id,
        user.username,
        safeTimeMs,
        JSON.stringify(splitsMs),
        checkpointsUsed as number,
        peakSpeed,
        run.id,
        nowIso,
        nowIso,
      ),
    db
      .prepare(
        `SELECT * FROM sandstorm_weekly_scores
         WHERE week_id = ? AND map_version = ? AND rule_hash = ? AND track = ? AND user_id = ?
         LIMIT 1`,
      )
      .bind(run.week_id, run.map_version, run.rule_hash, run.track, user.id),
    db
      .prepare(
        `INSERT OR IGNORE INTO sandstorm_weekly_rewards
           (user_id, week_id, reward_id, run_id, granted_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .bind(user.id, run.week_id, rules.rewardId, run.id, nowIso),
  ]);

  const improved = Number(upsertRes?.meta.changes ?? 0) > 0;
  const savedDbRow = (savedRes?.results ?? [])[0] as WeeklyScoreDbRow | undefined;
  const bestTimeMs = savedDbRow ? Number(savedDbRow.time_ms) : safeTimeMs;
  const bestUpdatedAt = savedDbRow?.updated_at ?? nowIso;
  const rewardGranted = Number(rewardRes?.meta.changes ?? 0) > 0;

  if (rewardGranted && rules.rewardId) {
    await grantWeeklyCosmeticHonorToProfile(db, user.id, rules.rewardId).catch(() => {});
  }

  const [rankRow] = await Promise.all([
    db
      .prepare(
        `SELECT COUNT(*) + 1 AS rank
         FROM sandstorm_weekly_scores s
         LEFT JOIN users u ON u.id = s.user_id
         WHERE s.week_id = ? AND s.map_version = ? AND s.rule_hash = ? AND s.track = ?
           AND (s.time_ms < ? OR (s.time_ms = ? AND s.updated_at < ?))
           AND (u.id IS NULL OR u.status = 'active')`,
      )
      .bind(
        run.week_id,
        run.map_version,
        run.rule_hash,
        run.track,
        bestTimeMs,
        bestTimeMs,
        bestUpdatedAt,
      )
      .first<{ rank: number }>(),
    unlockUserAchievement(db, user.id, 'first_weekly_run', run.id, { notify: true }).catch(() => {}),
    unlockUserAchievement(db, user.id, 'first_parkour_clear', run.id, { notify: true }).catch(() => {}),
  ]);

  const response: WeeklyRunSubmitResponse = {
    accepted: true,
    improved,
    bestTimeMs,
    deltaFromPreviousPbMs,
    rank: Math.max(1, Number(rankRow?.rank ?? 1)),
    rewardGranted,
    rewardId: rewardGranted ? (rules.rewardId || null) : null,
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
