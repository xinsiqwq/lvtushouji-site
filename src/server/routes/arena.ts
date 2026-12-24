import { Hono } from 'hono';
import {
  generateRoomCode,
  isValidArenaGameMode,
  normalizeArenaGameMode,
  normalizeRoomCode,
  sanitizeArenaPlayerName,
  sanitizeRoomName,
} from '../../shared/arena-utils';
import { ApiError } from '../../shared/errors';
import {
  computeRoomActiveRuleTags,
  isSandstormWeatherLocked,
  isValidSandstormMap,
  isValidSandstormWeapon,
  isV9ModeId,
  mapSandstormWireMode,
  normalizeSandstormMapId,
  SANDSTORM_MAP_IDS,
  SANDSTORM_MAX_ACTIVE_NADES,
  SANDSTORM_ONLINE_MODE_IDS,
  sanitizeSandstormMutators,
  sanitizeSniperDuelRules,
  sameLoadoutError,
  SANDSTORM_KIT_VERSION,
  SANDSTORM_KIT_VERSION_V9,
  validateSniperDuelRoom,
  type SandstormSniperDuelRules,
} from '../../shared/sandstorm-catalog';
import { computeSandstormRank } from '../../shared/sandstorm-ranks';
import type {
  ArenaAdminSnapshotResponse,
  ArenaBotDifficulty,
  ArenaCreateRoomResponse,
  ArenaFriendActiveRoom,
  ArenaFriendsActiveResponse,
  ArenaGameMode,
  ArenaIceConfigResponse,
  ArenaIceServer,
  ArenaMapId,
  ArenaMatchPlayerStat,
  ArenaMatchRecord,
  ArenaMatchesResponse,
  ArenaPhase,
  ArenaPingResponse,
  ArenaQuickJoinResponse,
  ArenaRegionHint,
  ArenaRoomsListResponse,
  ArenaTeam,
} from '../../shared/types';
import type {
  ArenaRoomPresetConfig,
  ArenaRoomPresetRecord,
} from '../../shared/v70-contracts';
import { id, object } from '../../shared/validators';
import {
  deleteArenaLobbyRow,
  hashRoomPassword,
  insertArenaMatchAndPrune,
  normalizeSandstormWeatherPreset,
  type ArenaLobbySummaryV65,
  type SandstormWeatherPreset,
} from '../arena/ArenaRoomDO';
import { writeAppLog } from '../lib/app-logger';
import { areUsersFriends, emitUserNotification } from '../lib/authz';
import { TRUSTED_MIRROR_ORIGIN_SET } from '../lib/download-accel';
import { resolveWebRtcIceServers } from '../lib/turn-ice';
import {
  countRateLimit,
  digestHex,
  readBoundedJson,
  requireCloudAdmin,
  requireCloudUser,
} from '../middleware/security';
import type { AppBindings, AppVariables } from '../types';
import {
  getUserSandstormRankId,
  recordSandstormMatchResults,
  resolveSandstormCanonicalMvp,
} from './sandstorm';

export const arenaRoutes = new Hono<{ Bindings: AppBindings; Variables: AppVariables }>();

type ArenaLobbyRow = {
  code: string;
  name: string;
  host_name: string;
  mode: string;
  map_id?: string;
  is_public: number;
  phase: string;
  human_count: number;
  max_humans: number;
  bot_count: number;
  bot_difficulty: string;
  rounds_to_win: number;
  target_kills: number;
  score_red: number;
  score_blue: number;
  is_ranked_standard?: number;
  preset_id?: string;
  coop_mode?: number;
  has_password?: number;
  locked?: number;
  region?: string;
  host_user_id?: string;
  extra_json?: string;
  created_at: string;
  updated_at: string;
};

type ArenaLobbyExtraParsed = {
  activeUserIds: string[];
  ctSize?: number;
  tSize?: number;
  sameLoadout?: boolean;
  kitVersion?: number;
  extendedKits?: boolean;
  infiniteNades?: boolean;
  maxActiveNades?: number;
  sniperDuel?: SandstormSniperDuelRules;
  activeRuleTags?: string[];
  allVsAi?: boolean;
  startMoney?: number;
  halftimeSwap?: boolean;
  tacticalTimeout?: boolean;
};

function parseLobbyExtraJson(raw: unknown): ArenaLobbyExtraParsed {
  if (typeof raw !== 'string' || !raw) {
    return { activeUserIds: [] };
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { activeUserIds: [] };
    }
    const activeUserIds: string[] = [];
    if (Array.isArray(parsed.activeUserIds)) {
      for (const uid of parsed.activeUserIds) {
        if (typeof uid === 'string' && uid.trim().length > 0 && !activeUserIds.includes(uid.trim())) {
          activeUserIds.push(uid.trim());
          if (activeUserIds.length >= MAX_ROOM_HUMANS) break;
        }
      }
    }
    const out: ArenaLobbyExtraParsed = { activeUserIds };
    if (typeof parsed.ctSize === 'number' && Number.isInteger(parsed.ctSize) && parsed.ctSize >= 1 && parsed.ctSize <= 5) {
      out.ctSize = parsed.ctSize;
    }
    if (typeof parsed.tSize === 'number' && Number.isInteger(parsed.tSize) && parsed.tSize >= 1 && parsed.tSize <= 5) {
      out.tSize = parsed.tSize;
    }
    if (parsed.sameLoadout === true && typeof parsed.kitVersion === 'number') {
      out.sameLoadout = true;
      out.kitVersion = parsed.kitVersion;
    }
    if (typeof parsed.extendedKits === 'boolean') {
      out.extendedKits = parsed.extendedKits;
    }
    if (typeof parsed.infiniteNades === 'boolean') {
      out.infiniteNades = parsed.infiniteNades;
    }
    if (
      typeof parsed.maxActiveNades === 'number' &&
      Number.isInteger(parsed.maxActiveNades) &&
      parsed.maxActiveNades >= 1 &&
      parsed.maxActiveNades <= SANDSTORM_MAX_ACTIVE_NADES
    ) {
      out.maxActiveNades = parsed.maxActiveNades;
    }
    if (parsed.sniperDuel && typeof parsed.sniperDuel === 'object' && !Array.isArray(parsed.sniperDuel)) {
      out.sniperDuel = sanitizeSniperDuelRules(parsed.sniperDuel);
    }
    if (Array.isArray(parsed.activeRuleTags)) {
      const cleanTags = parsed.activeRuleTags
        .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
        .map((t) => t.trim().slice(0, 32))
        .slice(0, 8);
      if (cleanTags.length > 0) out.activeRuleTags = cleanTags;
    }
    if (typeof parsed.allVsAi === 'boolean') {
      out.allVsAi = parsed.allVsAi;
    }
    if (
      typeof parsed.startMoney === 'number' &&
      Number.isInteger(parsed.startMoney) &&
      parsed.startMoney >= 0 &&
      parsed.startMoney <= 16_000
    ) {
      out.startMoney = parsed.startMoney;
    }
    if (typeof parsed.halftimeSwap === 'boolean') {
      out.halftimeSwap = parsed.halftimeSwap;
    }
    if (typeof parsed.tacticalTimeout === 'boolean') {
      out.tacticalTimeout = parsed.tacticalTimeout;
    }
    return out;
  } catch {
    return { activeUserIds: [] };
  }
}

type ArenaRoomPresetRow = {
  id: string;
  user_id: string;
  name: string;
  config_json: string;
  created_at: string;
  updated_at: string;
};

const MAX_ROOM_PRESETS_PER_USER = 12;

type ArenaMatchRow = {
  id: string;
  room_code: string;
  source: 'online' | 'solo';
  mode: string;
  map_id?: string;
  winner_team: string;
  score_red: number;
  score_blue: number;
  mvp_name: string;
  mvp_kills: number;
  mvp_deaths: number;
  mvp_headshots: number;
  duration_ms: number;
  player_count: number;
  bot_count: number;
  players_json: string;
  visitor_id: string;
  created_at: string;
};

const STALE_LOBBY_MS = 35 * 60 * 1000;
const STALE_EMPTY_LOBBY_MS = 5 * 60 * 1000;
const MAX_ROOM_HUMANS = 10;
const MAX_ROUNDS_TO_WIN = 16;
const VALID_REGION_HINTS = new Set<ArenaRegionHint>([
  'apac',
  'apac-ne',
  'apac-se',
  'wnam',
  'enam',
  'weur',
]);

const DEFAULT_STUN_SERVERS: ArenaIceServer[] = [
  { urls: 'stun:stun.miwifi.com:3478' },
  { urls: 'stun:stun.chat.bilibili.com:3478' },
  { urls: 'stun:stun.qq.com:3478' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

const ICE_TURN_TTL_SEC = 900;
const ICE_CACHE_TTL_MS = 2 * 60 * 1000;
const MAX_TURN_ICE_CACHE_ENTRIES = 64;
const LOBBY_SWEEP_INTERVAL_MS = 60 * 1000;
const ROOMS_CACHE_TTL_MS = 3_000;
const WS_UPGRADE_WINDOW_MS = 60_000;
const WS_UPGRADE_MAX_PER_IP = 60;
const WS_UPGRADE_MAX_TRACKED_IPS = 2048;

const turnIceCache = new Map<string, { createdAt: number; expiresAt: number; servers: ArenaIceServer[] }>();
let lastLobbySweepAt = 0;
const roomsListCache = new WeakMap<
  D1Database,
  { expiresAt: number; payload: ArenaRoomsListResponse }
>();
const wsUpgradeByIp = new Map<string, number[]>();

export function invalidateArenaRoomsCache(db: D1Database): void {
  roomsListCache.delete(db);
}

function invalidateRoomsCache(db: D1Database): void {
  invalidateArenaRoomsCache(db);
}

function checkWsUpgradeRateLimit(ip: string, now = Date.now()): boolean {
  const cutoff = now - WS_UPGRADE_WINDOW_MS;
  const existing = wsUpgradeByIp.get(ip);
  let timestamps: number[];
  if (existing) {
    let keepFrom = 0;
    while (keepFrom < existing.length && existing[keepFrom]! <= cutoff) {
      keepFrom += 1;
    }
    timestamps = keepFrom > 0 ? existing.slice(keepFrom) : existing;
  } else {
    timestamps = [];
  }

  if (timestamps.length >= WS_UPGRADE_MAX_PER_IP) {
    wsUpgradeByIp.set(ip, timestamps);
    return false;
  }

  timestamps.push(now);
  wsUpgradeByIp.set(ip, timestamps);

  if (wsUpgradeByIp.size > WS_UPGRADE_MAX_TRACKED_IPS) {
    for (const [key, list] of wsUpgradeByIp) {
      if (list.length === 0 || list[list.length - 1]! <= cutoff) {
        wsUpgradeByIp.delete(key);
      }
    }
    while (wsUpgradeByIp.size > WS_UPGRADE_MAX_TRACKED_IPS) {
      const oldestKey = wsUpgradeByIp.keys().next().value;
      if (oldestKey === undefined) break;
      wsUpgradeByIp.delete(oldestKey);
    }
  }
  return true;
}

function parseRegionHint(raw: unknown): ArenaRegionHint {
  if (raw === undefined || raw === null || raw === '') return 'apac';
  if (typeof raw === 'string' && VALID_REGION_HINTS.has(raw as ArenaRegionHint)) {
    return raw as ArenaRegionHint;
  }
  throw new ApiError('联机节点区域无效', 400);
}

function parseMode(raw: unknown, fallback: ArenaGameMode = 'elimination'): ArenaGameMode {
  if (raw === undefined || raw === null) return fallback;
  if (isValidArenaGameMode(raw)) {
    return raw;
  }
  throw new ApiError(
    `对局模式必须为 ${SANDSTORM_ONLINE_MODE_IDS.join('、')}`,
    400,
  );
}

function parseMapId(raw: unknown, fallback: ArenaMapId = 'dust'): ArenaMapId {
  if (raw === undefined || raw === null || raw === '') return fallback;
  if (isValidSandstormMap(raw)) {
    return raw;
  }
  throw new ApiError(`地图标识必须为 ${SANDSTORM_MAP_IDS.join('、')}`, 400);
}

function normalizeModeFromRow(raw: string): ArenaGameMode {
  return normalizeArenaGameMode(raw, 'elimination');
}

function normalizeMapIdFromRow(raw: string | undefined): ArenaMapId {
  return normalizeSandstormMapId(raw, 'dust');
}

function parseDifficulty(
  raw: unknown,
  fallback: ArenaBotDifficulty = 'veteran',
): ArenaBotDifficulty {
  if (raw === undefined || raw === null) return fallback;
  if (raw === 'rookie' || raw === 'veteran' || raw === 'commander') return raw;
  throw new ApiError('AI 难度必须为 rookie、veteran 或 commander', 400);
}

function parseIntInRange(
  raw: unknown,
  label: string,
  min: number,
  max: number,
  fallback?: number,
): number {
  if ((raw === undefined || raw === null) && fallback !== undefined) return fallback;
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < min || raw > max) {
    throw new ApiError(`${label}必须为 ${min}～${max} 的整数`, 400);
  }
  return raw;
}

function mapLobbyRow(row: ArenaLobbyRow): ArenaLobbySummaryV65 {
  const phase: ArenaPhase =
    row.phase === 'freeze' ||
    row.phase === 'live' ||
    row.phase === 'round_over' ||
    row.phase === 'match_over'
      ? row.phase
      : 'lobby';
  const region: ArenaRegionHint =
    typeof row.region === 'string' && VALID_REGION_HINTS.has(row.region as ArenaRegionHint)
      ? (row.region as ArenaRegionHint)
      : 'apac';
  const extra = parseLobbyExtraJson(row.extra_json);

  return {
    code: row.code,
    name: row.name,
    hostName: row.host_name,
    mode: normalizeModeFromRow(row.mode),
    mapId: normalizeMapIdFromRow(row.map_id),
    isPublic: Number(row.is_public) === 1,
    phase,
    humanCount: Number(row.human_count),
    maxHumans: Number(row.max_humans),
    botCount: Number(row.bot_count),
    botDifficulty:
      row.bot_difficulty === 'rookie' || row.bot_difficulty === 'commander'
        ? row.bot_difficulty
        : 'veteran',
    roundsToWin: Number(row.rounds_to_win),
    targetKills: Number(row.target_kills),
    scoreRed: Number(row.score_red),
    scoreBlue: Number(row.score_blue),
    isRankedStandard:
      row.is_ranked_standard === undefined || row.is_ranked_standard === null
        ? true
        : Number(row.is_ranked_standard) === 1,
    presetId: typeof row.preset_id === 'string' ? row.preset_id : '',
    coopMode: Number(row.coop_mode) === 1,
    hasPassword: Number(row.has_password) === 1,
    locked: Number(row.locked) === 1,
    region,
    ...(extra.ctSize !== undefined ? { ctSize: extra.ctSize } : {}),
    ...(extra.tSize !== undefined ? { tSize: extra.tSize } : {}),
    ...(extra.sameLoadout ? { sameLoadout: true, kitVersion: extra.kitVersion } : {}),
    ...(extra.extendedKits !== undefined ? { extendedKits: extra.extendedKits } : {}),
    ...(extra.infiniteNades !== undefined ? { infiniteNades: extra.infiniteNades } : {}),
    ...(extra.maxActiveNades !== undefined ? { maxActiveNades: extra.maxActiveNades } : {}),
    ...(extra.sniperDuel ? { sniperDuel: extra.sniperDuel } : {}),
    ...(extra.activeRuleTags && extra.activeRuleTags.length > 0 ? { activeRuleTags: extra.activeRuleTags } : {}),
    ...(extra.allVsAi !== undefined ? { allVsAi: extra.allVsAi } : {}),
    ...(extra.startMoney !== undefined ? { startMoney: extra.startMoney } : {}),
    ...(extra.halftimeSwap !== undefined ? { halftimeSwap: extra.halftimeSwap } : {}),
    ...(extra.tacticalTimeout !== undefined ? { tacticalTimeout: extra.tacticalTimeout } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function sanitizePresetName(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new ApiError('预设名称必须为字符串', 400);
  }
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .trim()
    .slice(0, 40);
  if (!cleaned) {
    throw new ApiError('预设名称需为 1～40 个字符', 400);
  }
  return cleaned;
}

function parsePresetMode(raw: unknown, fallback: ArenaGameMode = 'elimination'): ArenaGameMode {
  if (raw === undefined || raw === null || raw === '') return fallback;
  if (isValidArenaGameMode(raw)) return raw;
  const mapped = mapSandstormWireMode(raw);
  if (mapped) return mapped;
  throw new ApiError(
    `对局模式必须为 ${SANDSTORM_ONLINE_MODE_IDS.join('、')}`,
    400,
  );
}

function parsePresetConfig(raw: unknown): ArenaRoomPresetConfig {
  const cfg = object(raw);
  const mode = parsePresetMode(cfg.mode, 'elimination');
  const mapId = parseMapId(cfg.mapId, 'dust');
  const maxHumans = parseIntInRange(cfg.maxHumans, '人数上限', 2, MAX_ROOM_HUMANS, 6);
  const botCount = parseIntInRange(cfg.botCount, 'AI 数量', 0, 10, 4);
  const botDifficulty = parseDifficulty(cfg.botDifficulty, 'veteran');
  const roundsToWin = parseIntInRange(cfg.roundsToWin, '获胜回合数', 1, MAX_ROUNDS_TO_WIN, 5);
  const targetKills = parseIntInRange(cfg.targetKills, '目标击杀数', 1, 50, 25);
  let coopMode = false;
  if (cfg.coopMode !== undefined) {
    if (typeof cfg.coopMode !== 'boolean') {
      throw new ApiError('协作模式标识必须为布尔值', 400);
    }
    coopMode = cfg.coopMode;
  }
  if (cfg.mutators !== undefined && !Array.isArray(cfg.mutators)) {
    throw new ApiError('趣味变体列表必须为数组', 400);
  }
  const mutators = sanitizeSandstormMutators(cfg.mutators);
  return {
    mode,
    mapId,
    maxHumans,
    botCount,
    botDifficulty,
    roundsToWin,
    targetKills,
    coopMode,
    ...(mutators.length > 0 ? { mutators } : {}),
  };
}

function parseStoredPresetConfig(rawJson: string): ArenaRoomPresetConfig {
  try {
    const parsed = JSON.parse(rawJson) as unknown;
    return parsePresetConfig(parsed);
  } catch {
    return {
      mode: 'elimination',
      mapId: 'dust',
      maxHumans: 6,
      botCount: 4,
      botDifficulty: 'veteran',
      roundsToWin: 5,
      targetKills: 25,
      coopMode: false,
    };
  }
}

function mapPresetRow(row: ArenaRoomPresetRow): ArenaRoomPresetRecord {
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    config: parseStoredPresetConfig(row.config_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapMatchRow(row: ArenaMatchRow, includeVisitorPrefix: boolean): ArenaMatchRecord {
  let players: ArenaMatchPlayerStat[] = [];
  try {
    const parsed = JSON.parse(row.players_json) as unknown;
    if (Array.isArray(parsed)) {
      players = parsed as ArenaMatchPlayerStat[];
    }
  } catch {
    players = [];
  }

  const winnerTeam: ArenaTeam | 'draw' =
    row.winner_team === 'red' || row.winner_team === 'blue' ? row.winner_team : 'draw';

  const record: ArenaMatchRecord = {
    id: row.id,
    roomCode: row.room_code,
    source: row.source === 'online' ? 'online' : 'solo',
    mode: normalizeModeFromRow(row.mode),
    mapId: normalizeMapIdFromRow(row.map_id),
    winnerTeam,
    scoreRed: Number(row.score_red),
    scoreBlue: Number(row.score_blue),
    mvpName: row.mvp_name,
    mvpKills: Number(row.mvp_kills),
    mvpDeaths: Number(row.mvp_deaths),
    mvpHeadshots: Number(row.mvp_headshots),
    durationMs: Number(row.duration_ms),
    playerCount: Number(row.player_count),
    botCount: Number(row.bot_count),
    players,
    createdAt: row.created_at,
  };

  if (includeVisitorPrefix && row.visitor_id) {
    record.visitorPrefix = row.visitor_id.slice(0, 8);
  }
  return record;
}

async function sweepStaleLobbies(db: D1Database): Promise<void> {
  const now = Date.now();
  const staleCutoff = new Date(now - STALE_LOBBY_MS).toISOString();
  const emptyCutoff = new Date(now - STALE_EMPTY_LOBBY_MS).toISOString();
  await db
    .prepare(
      'DELETE FROM arena_lobbies WHERE updated_at <= ? OR (human_count <= 0 AND updated_at <= ?)',
    )
    .bind(staleCutoff, emptyCutoff)
    .run();
}

arenaRoutes.get('/api/arena/ping', (c) => {
  const cfInfo = (c.req.raw as Request & { cf?: { colo?: string } }).cf;
  const colo = typeof cfInfo?.colo === 'string' && cfInfo.colo ? cfInfo.colo : 'LOCAL';
  c.header('Cache-Control', 'no-store');
  const response: ArenaPingResponse = {
    ok: true,
    ts: Date.now(),
    colo,
  };
  return c.json(response);
});

arenaRoutes.get('/api/arena/friends-active', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);

  c.header('Cache-Control', 'no-store');

  const friendRows = await costEnv.DB.prepare(
    `SELECT u.id AS user_id, u.username, u.display_name, u.avatar_preset
     FROM user_relationships r
     JOIN users u ON u.id = CASE WHEN r.user_a = ? THEN r.user_b ELSE r.user_a END
     WHERE (r.user_a = ? OR r.user_b = ?)
       AND r.status = 'accepted'
       AND u.status = 'active'
     LIMIT 100`,
  )
    .bind(user.id, user.id, user.id)
    .all<{
      user_id: string;
      username: string;
      display_name: string;
      avatar_preset: string;
    }>();

  if (friendRows.results.length === 0) {
    const emptyRes: ArenaFriendsActiveResponse = { friends: [] };
    return c.json(emptyRes);
  }

  const friendMap = new Map(friendRows.results.map((f) => [f.user_id, f]));
  const now = Date.now();
  const staleCutoff = new Date(now - STALE_LOBBY_MS).toISOString();

  const lobbyRows = await costEnv.DB.prepare(
    `SELECT * FROM arena_lobbies
     WHERE updated_at > ?
       AND human_count > 0
     ORDER BY human_count DESC, updated_at DESC
     LIMIT 80`,
  )
    .bind(staleCutoff)
    .all<ArenaLobbyRow>();

  const seen = new Set<string>();
  const friends: ArenaFriendActiveRoom[] = [];
  for (const row of lobbyRows.results) {
    const room = mapLobbyRow(row);
    const extra = parseLobbyExtraJson(row.extra_json);
    const matchedIds: string[] = [];
    const hostUid = typeof row.host_user_id === 'string' ? row.host_user_id.trim() : '';
    if (hostUid && friendMap.has(hostUid)) {
      matchedIds.push(hostUid);
    }
    for (const activeUid of extra.activeUserIds) {
      if (friendMap.has(activeUid) && !matchedIds.includes(activeUid)) {
        matchedIds.push(activeUid);
      }
    }
    for (const friendUid of matchedIds) {
      const dedupeKey = `${friendUid}:${room.code}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      const friend = friendMap.get(friendUid)!;
      friends.push({
        userId: friend.user_id,
        username: friend.username,
        displayName: friend.display_name,
        avatarPreset: friend.avatar_preset || 'orbit',
        roomCode: room.code,
        roomName: room.name,
        hostName: room.hostName,
        isHost: Boolean(hostUid && hostUid === friend.user_id),
        mode: room.mode,
        mapId: room.mapId,
        phase: room.phase,
        humanCount: room.humanCount,
        maxHumans: room.maxHumans,
        hasPassword: Boolean(room.hasPassword),
        locked: Boolean(room.locked),
        region: room.region || 'apac',
        isPublic: room.isPublic,
        updatedAt: room.updatedAt,
      });
    }
  }

  const response: ArenaFriendsActiveResponse = { friends };
  return c.json(response);
});

arenaRoutes.get('/api/arena/ice', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  c.header('Cache-Control', 'no-store');

  const visitorLimited = await countRateLimit(
    costEnv,
    `arena:ice:visitor:${ctx.visitorId}`,
    15 * 60_000,
    30,
  );
  const ipLimited = ctx.isSharedMirrorEgress
    ? false
    : await countRateLimit(costEnv, `arena:ice:ip:${ctx.address}`, 15 * 60_000, 60);
  if (visitorLimited || ipLimited) {
    throw new ApiError('ICE 节点查询过于频繁，请稍后再试', 429);
  }

  const turnKeyId = (costEnv.CF_TURN_KEY_ID || costEnv.CF_TURN_TOKEN_ID || '').trim();
  const turnToken = costEnv.CF_TURN_API_TOKEN?.trim();
  const roomCode = normalizeRoomCode(c.req.query('room'));
  const suppliedTurnToken = (c.req.query('token') || '').trim();

  // Only issue billable TURN relay credentials when verified via the room DO's per-room turnToken
  let roomAuthorizedForTurn = false;
  if (
    turnKeyId &&
    turnToken &&
    roomCode &&
    suppliedTurnToken.length >= 16 &&
    suppliedTurnToken.length <= 128
  ) {
    try {
      const verifyStub = costEnv.ARENA_ROOM.getByName(`room:${roomCode}`);
      const verifyRes = await verifyStub.fetch('https://arena.internal/verify-turn', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: suppliedTurnToken }),
      });
      roomAuthorizedForTurn = verifyRes.ok;
    } catch {
      roomAuthorizedForTurn = false;
    }
  }

  if (turnKeyId && turnToken && roomAuthorizedForTurn && roomCode) {
    const now = Date.now();
    const cacheKey = `${roomCode}:${suppliedTurnToken}`;
    const cached = turnIceCache.get(cacheKey);
    if (cached && now < cached.expiresAt) {
      const elapsedSec = Math.max(0, Math.floor((now - cached.createdAt) / 1000));
      const remainingTtl = Math.max(60, ICE_TURN_TTL_SEC - elapsedSec);
      const response: ArenaIceConfigResponse = {
        iceServers: [...DEFAULT_STUN_SERVERS, ...cached.servers],
        turnEnabled: true,
        ttlSeconds: remainingTtl,
      };
      return c.json(response);
    }
    if (cached) {
      turnIceCache.delete(cacheKey);
    }

    try {
      const resolved = await resolveWebRtcIceServers(costEnv, `arena:${cacheKey}`);
      const turnServers = resolved.iceServers.filter((srv) => {
        const urls = Array.isArray(srv.urls) ? srv.urls : [srv.urls];
        return urls.some((u) => /^turns?:/i.test(u));
      });
      if (resolved.turnEnabled && turnServers.length > 0) {
        turnIceCache.set(cacheKey, {
          createdAt: now,
          expiresAt: now + ICE_CACHE_TTL_MS,
          servers: turnServers,
        });
        if (turnIceCache.size > MAX_TURN_ICE_CACHE_ENTRIES) {
          for (const [k, entry] of turnIceCache) {
            if (now >= entry.expiresAt) turnIceCache.delete(k);
          }
          while (turnIceCache.size > MAX_TURN_ICE_CACHE_ENTRIES) {
            const oldest = turnIceCache.keys().next().value;
            if (oldest === undefined) break;
            turnIceCache.delete(oldest);
          }
        }
        const response: ArenaIceConfigResponse = {
          iceServers: [...DEFAULT_STUN_SERVERS, ...turnServers],
          turnEnabled: true,
          ttlSeconds: ICE_TURN_TTL_SEC,
        };
        return c.json(response);
      }
    } catch {
      /* Fallback gracefully to STUN-only P2P + DO WebSocket relay */
    }
  }

  const response: ArenaIceConfigResponse = {
    iceServers: DEFAULT_STUN_SERVERS,
    turnEnabled: false,
    ttlSeconds: ICE_TURN_TTL_SEC,
  };
  return c.json(response);
});

arenaRoutes.get('/api/arena/rooms', async (c) => {
  const db = c.get('costEnv').DB;
  const now = Date.now();
  const cached = roomsListCache.get(db);
  if (cached && now < cached.expiresAt) {
    return c.json(cached.payload);
  }

  const staleCutoff = new Date(now - STALE_LOBBY_MS).toISOString();
  const emptyCutoff = new Date(now - STALE_EMPTY_LOBBY_MS).toISOString();

  let rows: ArenaLobbyRow[];
  if (now - lastLobbySweepAt >= LOBBY_SWEEP_INTERVAL_MS) {
    lastLobbySweepAt = now;
    const [, selectRes] = await db.batch([
      db
        .prepare(
          'DELETE FROM arena_lobbies WHERE updated_at <= ? OR (human_count <= 0 AND updated_at <= ?)',
        )
        .bind(staleCutoff, emptyCutoff),
      db.prepare(
        'SELECT * FROM arena_lobbies WHERE is_public = 1 AND updated_at > ? AND NOT (human_count <= 0 AND updated_at <= ?) ORDER BY human_count DESC, updated_at DESC LIMIT 30',
      ).bind(staleCutoff, emptyCutoff),
    ]);
    rows = (selectRes?.results ?? []) as ArenaLobbyRow[];
  } else {
    const selectRes = await db
      .prepare(
        'SELECT * FROM arena_lobbies WHERE is_public = 1 AND updated_at > ? AND NOT (human_count <= 0 AND updated_at <= ?) ORDER BY human_count DESC, updated_at DESC LIMIT 30',
      )
      .bind(staleCutoff, emptyCutoff)
      .all<ArenaLobbyRow>();
    rows = selectRes.results;
  }
  const rooms = rows.map(mapLobbyRow);
  const response: ArenaRoomsListResponse = {
    rooms,
    totalPublic: rooms.length,
  };
  roomsListCache.set(db, { expiresAt: now + ROOMS_CACHE_TTL_MS, payload: response });
  return c.json(response);
});

arenaRoutes.get('/api/arena/rooms/quick-join', async (c) => {
  const db = c.get('costEnv').DB;
  c.header('Cache-Control', 'no-store');
  const rawRegion = (c.req.query('region') || '').trim();
  const preferredRegion = VALID_REGION_HINTS.has(rawRegion as ArenaRegionHint)
    ? (rawRegion as ArenaRegionHint)
    : null;

  const now = Date.now();
  const staleCutoff = new Date(now - STALE_LOBBY_MS).toISOString();
  const emptyCutoff = new Date(now - STALE_EMPTY_LOBBY_MS).toISOString();

  const selectRes = await db
    .prepare(
      `SELECT * FROM arena_lobbies
       WHERE is_public = 1
         AND updated_at > ?
         AND NOT (human_count <= 0 AND updated_at <= ?)
       ORDER BY human_count DESC, updated_at DESC
       LIMIT 50`,
    )
    .bind(staleCutoff, emptyCutoff)
    .all<ArenaLobbyRow>();

  const candidates = selectRes.results
    .map(mapLobbyRow)
    .filter(
      (room) =>
        room.isPublic &&
        !room.hasPassword &&
        !room.locked &&
        room.humanCount < room.maxHumans,
    );

  candidates.sort((a, b) => {
    const aHasHumans = a.humanCount > 0 ? 1 : 0;
    const bHasHumans = b.humanCount > 0 ? 1 : 0;
    if (aHasHumans !== bHasHumans) return bHasHumans - aHasHumans;

    const aLobby = a.phase === 'lobby' ? 1 : 0;
    const bLobby = b.phase === 'lobby' ? 1 : 0;
    if (aLobby !== bLobby) return bLobby - aLobby;

    if (preferredRegion) {
      const aReg = a.region === preferredRegion ? 1 : 0;
      const bReg = b.region === preferredRegion ? 1 : 0;
      if (aReg !== bReg) return bReg - aReg;
    }

    if (a.humanCount !== b.humanCount) return b.humanCount - a.humanCount;
    return b.updatedAt.localeCompare(a.updatedAt);
  });

  const response: ArenaQuickJoinResponse = {
    room: candidates[0] ?? null,
  };
  return c.json(response);
});

arenaRoutes.get('/api/arena/presets', async (c) => {
  const costEnv = c.get('costEnv');
  const user = requireCloudUser(c.get('cloudCtx'));

  const rows = await costEnv.DB.prepare(
    `SELECT id, user_id, name, config_json, created_at, updated_at
     FROM arena_room_presets
     WHERE user_id = ?
     ORDER BY updated_at DESC, created_at DESC
     LIMIT ?`,
  )
    .bind(user.id, MAX_ROOM_PRESETS_PER_USER)
    .all<ArenaRoomPresetRow>();

  return c.json({
    presets: rows.results.map(mapPresetRow),
    maxPresets: MAX_ROOM_PRESETS_PER_USER,
  });
});

arenaRoutes.post('/api/arena/presets', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);

  const limits = await Promise.all([
    countRateLimit(costEnv, `arena:preset:user:${user.id}`, 15 * 60_000, 30),
    countRateLimit(costEnv, `arena:preset:ip:${ctx.address}`, 15 * 60_000, 60),
  ]);
  if (limits.some(Boolean)) {
    throw new ApiError('保存房间预设过于频繁，请稍后再试', 429);
  }

  const body = await readBoundedJson(c.req.raw, 8192);
  const name = sanitizePresetName(body.name);
  const config = parsePresetConfig(body.config ?? body);

  const presetId = `preset_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const nowIso = new Date().toISOString();
  // P2-6: Atomic conditional insert enforces per-user preset cap under concurrent requests
  const insertRes = await costEnv.DB.prepare(
    `INSERT INTO arena_room_presets (id, user_id, name, config_json, created_at, updated_at)
     SELECT ?, ?, ?, ?, ?, ?
     WHERE (SELECT COUNT(*) FROM arena_room_presets WHERE user_id = ?) < ?`,
  )
    .bind(
      presetId,
      user.id,
      name,
      JSON.stringify(config),
      nowIso,
      nowIso,
      user.id,
      MAX_ROOM_PRESETS_PER_USER,
    )
    .run();
  if (Number(insertRes.meta.changes ?? 0) === 0) {
    throw new ApiError(`每个账号最多保存 ${MAX_ROOM_PRESETS_PER_USER} 个自定义房间预设`, 409);
  }

  const preset: ArenaRoomPresetRecord = {
    id: presetId,
    userId: user.id,
    name,
    config,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  return c.json({ preset }, 201);
});

arenaRoutes.delete('/api/arena/presets/:id', async (c) => {
  const costEnv = c.get('costEnv');
  const user = requireCloudUser(c.get('cloudCtx'));
  const presetId = id(c.req.param('id'));

  const res = await costEnv.DB.prepare(
    'DELETE FROM arena_room_presets WHERE id = ? AND user_id = ?',
  )
    .bind(presetId, user.id)
    .run();
  if (Number(res.meta.changes ?? 0) === 0) {
    throw new ApiError('房间预设不存在或无权删除', 404);
  }
  return c.json({ ok: true, id: presetId });
});

arenaRoutes.get('/api/arena/rooms/:code/invite-status', async (c) => {
  const code = normalizeRoomCode(c.req.param('code'));
  if (!code) {
    throw new ApiError('无效的 6 位房间码', 400);
  }
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const visitorLimited = await countRateLimit(
    costEnv,
    `arena:invstat:visitor:${ctx.visitorId}`,
    10 * 60_000,
    40,
  );
  const ipLimited = ctx.isSharedMirrorEgress
    ? false
    : await countRateLimit(costEnv, `arena:invstat:ip:${ctx.address}`, 10 * 60_000, 80);
  if (visitorLimited || ipLimited) {
    throw new ApiError('查询房间状态过于频繁，请稍后再试', 429);
  }

  try {
    const stub = costEnv.ARENA_ROOM.getByName(`room:${code}`);
    const statusRes = await stub.fetch('https://arena.internal/status', { method: 'GET' });
    if (!statusRes.ok) {
      if (statusRes.status === 404) {
        await deleteArenaLobbyRow(costEnv.DB, code).catch(() => {});
        invalidateRoomsCache(costEnv.DB);
      }
      return c.json({
        valid: false,
        code,
        reason: 'expired_or_closed',
        room: null,
      });
    }
    const payload = (await statusRes.json().catch(() => null)) as {
      room?: ArenaLobbySummaryV65 | null;
      hostUserId?: string;
      activeUserIds?: string[];
    } | null;
    const rawRoom = payload?.room ?? null;
    if (!rawRoom) {
      return c.json({
        valid: false,
        code,
        reason: 'expired_or_closed',
        room: null,
      });
    }
    // Redact private room title/host display name for unauthenticated callers while keeping join-status contract intact
    const room: ArenaLobbySummaryV65 =
      !rawRoom.isPublic && !ctx.user
        ? {
            ...rawRoom,
            name: '私密好友房间',
            hostName: '',
          }
        : rawRoom;
    const isFull = room.humanCount >= room.maxHumans;
    return c.json({
      valid: true,
      code,
      reason: isFull ? 'room_full_spectate_only' : 'active',
      room,
    });
  } catch {
    return c.json({
      valid: false,
      code,
      reason: 'expired_or_closed',
      room: null,
    });
  }
});

arenaRoutes.post('/api/arena/rooms/:code/invite', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);

  const limits = await Promise.all([
    countRateLimit(costEnv, `arena:invite:user:${user.id}`, 10 * 60_000, 30),
    countRateLimit(costEnv, `arena:invite:ip:${ctx.address}`, 10 * 60_000, 60),
  ]);
  if (limits.some(Boolean)) {
    throw new ApiError('发送房间邀请过于频繁，请稍后再试', 429);
  }

  const code = normalizeRoomCode(c.req.param('code'));
  if (!code) {
    throw new ApiError('无效的 6 位房间码', 400);
  }

  const body = await readBoundedJson(c.req.raw, 4096);
  const rawTarget = body.targetUserId ?? body.friendUserId ?? body.userId;
  const targetUserId = typeof rawTarget === 'string' ? rawTarget.trim() : '';
  if (!targetUserId || targetUserId.length > 100) {
    throw new ApiError('请指定有效的好友用户 ID', 400);
  }
  if (targetUserId === user.id) {
    throw new ApiError('不能向自己发送房间邀请', 400);
  }

  const targetUser = await costEnv.DB.prepare(
    'SELECT id, display_name, status FROM users WHERE id = ? LIMIT 1',
  )
    .bind(targetUserId)
    .first<{ id: string; display_name: string; status: string }>();
  if (!targetUser || targetUser.status !== 'active') {
    throw new ApiError('目标用户不存在或不可用', 404);
  }

  const friends = await areUsersFriends(costEnv.DB, user.id, targetUserId);
  if (!friends) {
    throw new ApiError('仅可向互为好友的用户发送房间邀请', 403);
  }

  const stub = costEnv.ARENA_ROOM.getByName(`room:${code}`);
  const statusRes = await stub.fetch('https://arena.internal/status', { method: 'GET' });
  if (!statusRes.ok) {
    if (statusRes.status === 404) {
      await deleteArenaLobbyRow(costEnv.DB, code).catch(() => {});
      invalidateRoomsCache(costEnv.DB);
    }
    throw new ApiError('房间不存在或已关闭，无法发送邀请', 404);
  }
  const statusPayload = (await statusRes.json().catch(() => null)) as {
    room?: ArenaLobbySummaryV65 | null;
    hostUserId?: string;
    activeUserIds?: string[];
  } | null;
  const room = statusPayload?.room ?? null;
  if (!room) {
    throw new ApiError('房间不存在或已关闭，无法发送邀请', 404);
  }
  // P2-6: Only the room host or an active participant in the room may send invites for this room
  const hostUserId = typeof statusPayload?.hostUserId === 'string' ? statusPayload.hostUserId : '';
  const activeUserIds = Array.isArray(statusPayload?.activeUserIds)
    ? statusPayload.activeUserIds
    : [];
  const isMemberOrHost =
    (hostUserId !== '' && hostUserId === user.id) || activeUserIds.includes(user.id);
  if (!isMemberOrHost) {
    throw new ApiError('仅房主或房间内成员可发送该房间邀请', 403);
  }

  const customNote =
    typeof body.note === 'string'
      ? body.note.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 120)
      : '';
  const minuteBucket = Math.floor(Date.now() / 60_000);
  const notif = await emitUserNotification(costEnv.DB, {
    userId: targetUserId,
    kind: 'game_invite',
    dedupeKey: `game_invite:${code}:${user.id}:${targetUserId}:${minuteBucket}`,
    actorUserId: user.id,
    actorName: user.displayName,
    targetKind: 'arena_room',
    targetId: code,
    title: `${user.displayName} 邀请你加入沙暴行动房间 ${code}`,
    body:
      customNote ||
      `${room.name}（${room.coopMode ? '好友协作' : room.mode} · 地图 ${room.mapId} · 房间码 ${code}）`,
  });

  return c.json(
    {
      ok: true,
      invited: true,
      code,
      targetUserId,
      notificationId: notif.id,
      room,
    },
    201,
  );
});

arenaRoutes.post('/api/arena/rooms', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);

  const limits = await Promise.all([
    countRateLimit(costEnv, `arena:create:visitor:${ctx.visitorId}`, 15 * 60_000, 12),
    countRateLimit(costEnv, `arena:create:ip:${ctx.address}`, 15 * 60_000, 24),
  ]);
  if (limits.some(Boolean)) {
    throw new ApiError('创建房间过于频繁，请稍后再试', 429);
  }

  const body = await readBoundedJson(c.req.raw, 8192);

  let presetId = '';
  let presetConfig: ArenaRoomPresetConfig | null = null;
  if (body.presetId !== undefined && body.presetId !== null && body.presetId !== '') {
    if (typeof body.presetId !== 'string' || body.presetId.trim().length > 64) {
      throw new ApiError('无效的房间预设标识', 400);
    }
    presetId = body.presetId.trim();
    const presetRow = await costEnv.DB.prepare(
      'SELECT id, user_id, name, config_json, created_at, updated_at FROM arena_room_presets WHERE id = ? AND user_id = ? LIMIT 1',
    )
      .bind(presetId, user.id)
      .first<ArenaRoomPresetRow>();
    if (!presetRow) {
      throw new ApiError('指定的房间预设不存在或无权使用', 404);
    }
    presetConfig = parseStoredPresetConfig(presetRow.config_json);
  }

  const name = sanitizeRoomName(body.name, '沙暴行动房间');
  const hostName = sanitizeArenaPlayerName(user.displayName, '火星特勤');
  const hostRankId = await getUserSandstormRankId(costEnv.DB, user.id);
  const mode = parsePresetMode(
    body.mode !== undefined ? body.mode : presetConfig?.mode,
    'elimination',
  );
  const mapId = parseMapId(
    body.mapId !== undefined ? body.mapId : presetConfig?.mapId,
    'dust',
  );
  const mutators = sanitizeSandstormMutators(
    body.mutators !== undefined ? body.mutators : presetConfig?.mutators,
  );
  let coopMode = presetConfig?.coopMode ?? false;
  if (body.coopMode !== undefined) {
    if (typeof body.coopMode !== 'boolean') {
      throw new ApiError('协作模式标识必须为布尔值', 400);
    }
    coopMode = body.coopMode;
  }
  let extendedKits = false;
  if (body.extendedKits !== undefined) {
    if (typeof body.extendedKits !== 'boolean') {
      throw new ApiError('扩展同装套装标识必须为布尔值', 400);
    }
    extendedKits = body.extendedKits;
  }
  let infiniteNades = false;
  if (body.infiniteNades !== undefined) {
    if (typeof body.infiniteNades !== 'boolean') {
      throw new ApiError('无限投掷娱乐规则标识必须为布尔值', 400);
    }
    infiniteNades = body.infiniteNades;
  }
  const maxActiveNades =
    body.maxActiveNades !== undefined && body.maxActiveNades !== null
      ? parseIntInRange(body.maxActiveNades, '同屏投掷物上限', 1, SANDSTORM_MAX_ACTIVE_NADES)
      : infiniteNades
        ? SANDSTORM_MAX_ACTIVE_NADES
        : undefined;
  const sniperErr = validateSniperDuelRoom(mode, body.sniperDuel, body.mutators ?? mutators);
  if (sniperErr) throw new ApiError(sniperErr, 400);
  const sniperDuelRules = mode === 'sniper_duel' ? sanitizeSniperDuelRules(body.sniperDuel) : undefined;
  const kitError = sameLoadoutError(body.sameLoadout, body.kitVersion, mode, body.mutators ?? mutators, {
    extendedKits,
    infiniteNades,
    selectedKitId: typeof body.kitId === 'string' ? body.kitId : undefined,
  });
  if (kitError) throw new ApiError(kitError, 400);
  const effectiveKitVersion =
    extendedKits || infiniteNades ? SANDSTORM_KIT_VERSION_V9 : SANDSTORM_KIT_VERSION;
  const activeRuleTags = computeRoomActiveRuleTags({
    mode,
    sniperDuel: sniperDuelRules,
    sameLoadout: Boolean(body.sameLoadout),
    extendedKits,
    infiniteNades,
    maxActiveNades,
  });
  const isRankedStandard =
    !body.sameLoadout &&
    !extendedKits &&
    !infiniteNades &&
    !isV9ModeId(mode) &&
    !presetId &&
    mutators.length === 0 &&
    !coopMode;
  let weatherPreset: SandstormWeatherPreset = 'default';
  if (body.weatherPreset !== undefined && body.weatherPreset !== null && body.weatherPreset !== '') {
    if (typeof body.weatherPreset !== 'string') {
      throw new ApiError('天气预设必须为字符串', 400);
    }
    const normalizedWeather = normalizeSandstormWeatherPreset(body.weatherPreset);
    if (normalizedWeather === 'default' && body.weatherPreset.trim().toLowerCase() !== 'default') {
      throw new ApiError('天气预设无效，可选 default/noon/sunset/rainstorm/night/morning_fog/sandstorm', 400);
    }
    weatherPreset = isSandstormWeatherLocked(mode, mapId, isRankedStandard) ? 'default' : normalizedWeather;
  }

  const region = parseRegionHint(body.region);
  let isPublic = true;
  if (body.isPublic !== undefined) {
    if (typeof body.isPublic !== 'boolean') {
      throw new ApiError('公开房间标识必须为布尔值', 400);
    }
    isPublic = body.isPublic;
  }
  const maxHumans = parseIntInRange(
    body.maxHumans !== undefined ? body.maxHumans : presetConfig?.maxHumans,
    '人数上限',
    2,
    MAX_ROOM_HUMANS,
    MAX_ROOM_HUMANS,
  );
  const botCount = parseIntInRange(
    body.botCount !== undefined ? body.botCount : presetConfig?.botCount,
    'AI 数量',
    0,
    10,
    4,
  );
  const botDifficulty = parseDifficulty(
    body.botDifficulty !== undefined ? body.botDifficulty : presetConfig?.botDifficulty,
    'veteran',
  );
  const roundsToWin = parseIntInRange(
    body.roundsToWin !== undefined ? body.roundsToWin : presetConfig?.roundsToWin,
    '获胜回合数',
    1,
    MAX_ROUNDS_TO_WIN,
    5,
  );
  const targetKills = parseIntInRange(
    body.targetKills !== undefined ? body.targetKills : presetConfig?.targetKills,
    '目标击杀数',
    1,
    50,
    25,
  );

  let rawPassword = '';
  if (body.password !== undefined && body.password !== null && body.password !== '') {
    if (typeof body.password !== 'string') {
      throw new ApiError('房间密码必须为字符串', 400);
    }
    if (/[\u0000-\u001f\u007f]/.test(body.password) || body.password.length < 4 || body.password.length > 16) {
      throw new ApiError('房间密码长度需为 4～16 位且不能包含控制字符', 400);
    }
    rawPassword = body.password;
  }

  let locked = false;
  if (body.locked !== undefined) {
    if (typeof body.locked !== 'boolean') {
      throw new ApiError('房间锁定标识必须为布尔值', 400);
    }
    locked = body.locked;
  }

  const ctSize =
    body.ctSize !== undefined && body.ctSize !== null
      ? parseIntInRange(body.ctSize, 'CT 队人数上限', 1, 5)
      : undefined;
  const tSize =
    body.tSize !== undefined && body.tSize !== null
      ? parseIntInRange(body.tSize, 'T 队人数上限', 1, 5)
      : undefined;
  let allVsAi: boolean | undefined;
  if (body.allVsAi !== undefined) {
    if (typeof body.allVsAi !== 'boolean') {
      throw new ApiError('全员合作打 AI 标识必须为布尔值', 400);
    }
    allVsAi = body.allVsAi;
  }
  const startMoney =
    body.startMoney !== undefined && body.startMoney !== null
      ? parseIntInRange(body.startMoney, '初始经济', 0, 16_000)
      : undefined;
  let halftimeSwap: boolean | undefined;
  if (body.halftimeSwap !== undefined) {
    if (typeof body.halftimeSwap !== 'boolean') {
      throw new ApiError('半场换边标识必须为布尔值', 400);
    }
    halftimeSwap = body.halftimeSwap;
  }
  let tacticalTimeout: boolean | undefined;
  if (body.tacticalTimeout !== undefined) {
    if (typeof body.tacticalTimeout !== 'boolean') {
      throw new ApiError('战术暂停标识必须为布尔值', 400);
    }
    tacticalTimeout = body.tacticalTimeout;
  }

  await sweepStaleLobbies(costEnv.DB);

  let createdRoom: ArenaLobbySummaryV65 | null = null;
  let roomCode = '';

  for (let attempt = 0; attempt < 6; attempt += 1) {
    const candidate = generateRoomCode();
    // Anchor newly created rooms to APAC (or user-selected region) so CN users routed
    // through US/EU Cloudflare Free edge PoPs don't spawn DOs overseas.
    const doId = costEnv.ARENA_ROOM.idFromName(`room:${candidate}`);
    const stub = costEnv.ARENA_ROOM.get(doId, { locationHint: region });
    const passwordHash = rawPassword ? await hashRoomPassword(candidate, rawPassword) : '';
    const initRes = await stub.fetch('https://arena.internal/init', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        code: candidate,
        name,
        hostName,
        hostUserId: user.id,
        hostRankId,
        hostAvatar: user.avatarPreset,
        mode,
        mapId,
        mutators,
        ...(body.sameLoadout ? { sameLoadout: true, kitVersion: effectiveKitVersion } : {}),
        ...(extendedKits ? { extendedKits: true } : {}),
        ...(infiniteNades ? { infiniteNades: true, maxActiveNades: maxActiveNades ?? SANDSTORM_MAX_ACTIVE_NADES } : {}),
        ...(sniperDuelRules ? { sniperDuel: sniperDuelRules } : {}),
        ...(activeRuleTags.length > 0 ? { activeRuleTags } : {}),
        isPublic,
        maxHumans,
        botCount,
        botDifficulty,
        roundsToWin,
        targetKills,
        isRankedStandard,
        presetId,
        coopMode,
        weatherPreset,
        region,
        locked,
        ...(passwordHash ? { passwordHash } : {}),
        ...(ctSize !== undefined ? { ctSize } : {}),
        ...(tSize !== undefined ? { tSize } : {}),
        ...(allVsAi !== undefined ? { allVsAi } : {}),
        ...(startMoney !== undefined ? { startMoney } : {}),
        ...(halftimeSwap !== undefined ? { halftimeSwap } : {}),
        ...(tacticalTimeout !== undefined ? { tacticalTimeout } : {}),
      }),
    });

    if (initRes.status === 409) {
      continue;
    }
    if (!initRes.ok) {
      const errData = (await initRes.json().catch(() => ({}))) as { error?: string };
      throw new ApiError(errData.error || '创建房间失败', initRes.status);
    }
    const json = (await initRes.json()) as { room: ArenaLobbySummaryV65 };
    createdRoom = json.room;
    roomCode = candidate;
    break;
  }

  if (!createdRoom || !roomCode) {
    throw new ApiError('生成房间码冲突，请稍后重试', 503);
  }

  invalidateRoomsCache(costEnv.DB);
  await writeAppLog(costEnv, {
    level: 'info',
    source: 'server',
    category: 'arena',
    message: `创建联机房间 ${roomCode}（${mode} / ${mapId}）`,
    path: '/api/arena/rooms',
    method: 'POST',
    status: 201,
    address: ctx.address,
    visitorId: ctx.visitorId,
    meta: {
      code: roomCode,
      userId: user.id,
      mode,
      mapId,
      isPublic,
      coopMode,
      region,
      hasPassword: Boolean(rawPassword),
      locked,
    },
  });
  const response: ArenaCreateRoomResponse = {
    code: roomCode,
    room: createdRoom,
    wsPath: `/api/arena/ws?room=${roomCode}`,
  };
  return c.json(response, 201);
});

arenaRoutes.get('/api/arena/ws', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const upgrade = (c.req.header('upgrade') || '').toLowerCase();
  if (upgrade !== 'websocket') {
    await writeAppLog(costEnv, {
      level: 'warn',
      source: 'server',
      category: 'arena',
      message: 'WS 入口缺少 Upgrade: websocket 头',
      path: '/api/arena/ws',
      method: 'GET',
      status: 426,
      address: ctx.address,
      visitorId: ctx.visitorId,
    });
    return c.json({ error: '需要 WebSocket 升级连接' }, 426);
  }

  const originHeader = c.req.header('origin') || '';
  const reqOrigin = new URL(c.req.url).origin.toLowerCase();
  let allowedOrigin = false;
  try {
    const parsedOrigin = new URL(originHeader).origin.toLowerCase();
    // Allow both exact request origin AND trusted CloudFront CN mirror origins (e.g. cn.lvtushouji.dpdns.org)
    allowedOrigin = parsedOrigin === reqOrigin || TRUSTED_MIRROR_ORIGIN_SET.has(parsedOrigin);
  } catch {
    allowedOrigin = false;
  }
  if (!allowedOrigin) {
    await writeAppLog(costEnv, {
      level: 'warn',
      source: 'server',
      category: 'arena',
      message: 'WebSocket 请求来源校验失败',
      path: '/api/arena/ws',
      method: 'GET',
      status: 403,
      address: ctx.address,
      visitorId: ctx.visitorId,
      meta: { origin: originHeader.slice(0, 120), reqOrigin },
    });
    return c.json({ error: 'WebSocket 请求来源校验失败' }, 403);
  }

  const code = normalizeRoomCode(c.req.query('room'));
  if (!code) {
    return c.json({ error: '无效的 6 位房间码' }, 400);
  }

  const user = requireCloudUser(ctx);
  // Key WS upgrade rate limit by authenticated user ID (avoids CloudFront shared egress IP collateral 429s)
  if (!checkWsUpgradeRateLimit(`user:${user.id}`)) {
    await writeAppLog(costEnv, {
      level: 'warn',
      source: 'server',
      category: 'arena',
      message: 'WebSocket 连接过于频繁被限流',
      path: '/api/arena/ws',
      method: 'GET',
      status: 429,
      address: ctx.address,
      visitorId: ctx.visitorId,
      meta: { room: code, userId: user.id },
    });
    return c.json({ error: 'WebSocket 连接过于频繁，请稍后再试' }, 429);
  }
  const userState = await costEnv.DB.prepare(
    `SELECT u.status, p.total_xp
     FROM users u
     LEFT JOIN sandstorm_profiles p ON p.user_id = u.id
     WHERE u.id = ?
     LIMIT 1`,
  )
    .bind(user.id)
    .first<{ status?: string; total_xp?: number | null }>();
  if (!userState || userState.status === 'banned') {
    await writeAppLog(costEnv, {
      level: 'warn',
      source: 'server',
      category: 'arena',
      message: '已停用账号尝试连接联机房间被拦截',
      path: '/api/arena/ws',
      method: 'GET',
      status: 403,
      address: ctx.address,
      visitorId: ctx.visitorId,
      meta: { room: code, userId: user.id },
    });
    return c.json({ error: '该账号已被停用，无法加入联机房间' }, 403);
  }
  const rankId = computeSandstormRank(Math.max(0, Number(userState.total_xp) || 0)).rank.id;
  const stub = costEnv.ARENA_ROOM.getByName(`room:${code}`);

  const forwardUrl = new URL('https://arena.internal/ws');
  for (const key of ['name', 'team', 'primaryWeapon', 'proto', 'role'] as const) {
    const val = c.req.query(key);
    if (val) forwardUrl.searchParams.set(key, val);
  }

  // Forward only clean WebSocket handshake headers + trusted server-derived arena metadata
  const headers = new Headers();
  for (const h of [
    'upgrade',
    'connection',
    'sec-websocket-key',
    'sec-websocket-version',
    'sec-websocket-protocol',
    'sec-websocket-extensions',
  ] as const) {
    const val = c.req.header(h);
    if (val) headers.set(h, val);
  }
  headers.set('x-arena-visitor-id', ctx.visitorId);
  headers.set('x-arena-user-id', user.id);
  headers.set('x-arena-display-name', user.displayName);
  headers.set('x-arena-rank-id', rankId);
  headers.set('x-arena-avatar', user.avatarPreset);
  headers.set('x-arena-client-ip', ctx.isSharedMirrorEgress ? `v:${ctx.visitorId}` : ctx.address);

  const doRes = await stub.fetch(
    new Request(forwardUrl.toString(), {
      method: 'GET',
      headers,
    }),
  );

  if (doRes.status !== 101) {
    if (doRes.status === 404) {
      // Immediately prune stale ghost lobby row in D1 so dead rooms disappear from lobby lists
      await deleteArenaLobbyRow(costEnv.DB, code).catch(() => {});
      invalidateRoomsCache(costEnv.DB);
    }
    const errPreview = await doRes
      .clone()
      .json()
      .catch(() => ({})) as { error?: string };
    await writeAppLog(costEnv, {
      level: 'warn',
      source: 'server',
      category: 'arena',
      message: `联机房间 WS 升级被 DO 拒绝 (${doRes.status})：${errPreview.error || '未知原因'}`,
      path: '/api/arena/ws',
      method: 'GET',
      status: doRes.status,
      address: ctx.address,
      visitorId: ctx.visitorId,
      meta: {
        room: code,
        userId: user.id,
        role: c.req.query('role') || 'player',
        doStatus: doRes.status,
      },
    });
  }

  return doRes;
});

arenaRoutes.get('/api/arena/matches', async (c) => {
  const db = c.get('costEnv').DB;
  const rawLimit = Number(c.req.query('limit') ?? 20);
  const limit = Number.isInteger(rawLimit) && rawLimit >= 1 ? Math.min(50, rawLimit) : 20;

  const rows = await db
    .prepare('SELECT * FROM arena_matches ORDER BY created_at DESC, rowid DESC LIMIT ?')
    .bind(limit)
    .all<ArenaMatchRow>();

  const response: ArenaMatchesResponse = {
    matches: rows.results.map((r) => mapMatchRow(r, false)),
  };
  return c.json(response);
});

function sanitizePlayerWeaponKills(
  raw: unknown,
  maxTotalKills: number,
): Record<string, number> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || maxTotalKills <= 0) {
    return undefined;
  }
  const out: Record<string, number> = {};
  let remaining = maxTotalKills;
  let keys = 0;
  for (const [rawWid, rawCount] of Object.entries(raw as Record<string, unknown>)) {
    if (keys >= 32 || remaining <= 0) break;
    const wid = rawWid.trim().toLowerCase();
    if (!isValidSandstormWeapon(wid)) continue;
    const n = typeof rawCount === 'number' ? rawCount : Number(rawCount);
    if (!Number.isFinite(n) || n <= 0) continue;
    const clamped = Math.min(remaining, Math.floor(n));
    if (clamped > 0) {
      out[wid] = (out[wid] ?? 0) + clamped;
      remaining -= clamped;
      keys += 1;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

arenaRoutes.post('/api/arena/matches', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);

  const limits = await Promise.all([
    countRateLimit(costEnv, `arena:match:visitor:${ctx.visitorId}`, 15 * 60_000, 20),
    countRateLimit(costEnv, `arena:match:ip:${ctx.address}`, 15 * 60_000, 40),
  ]);
  if (limits.some(Boolean)) {
    throw new ApiError('战报提交过于频繁，请稍后再试', 429);
  }

  const body = await readBoundedJson(c.req.raw, 65536);
  const rawClientMatchId = body.matchId ?? body.clientMatchId;
  let clientMatchId = '';
  if (rawClientMatchId !== undefined && rawClientMatchId !== null && rawClientMatchId !== '') {
    if (
      typeof rawClientMatchId !== 'string' ||
      !/^[A-Za-z0-9_:-]{6,64}$/.test(rawClientMatchId.trim())
    ) {
      throw new ApiError('对局标识格式无效', 400);
    }
    clientMatchId = rawClientMatchId.trim();
  }
  const mode = parseMode(body.mode);
  const mapId = parseMapId(body.mapId, 'dust');
  const winnerTeam =
    body.winnerTeam === 'red' || body.winnerTeam === 'blue' || body.winnerTeam === 'draw'
      ? body.winnerTeam
      : null;
  if (!winnerTeam) {
    throw new ApiError('胜方阵营必须为 red、blue 或 draw', 400);
  }

  const scoreRed = parseIntInRange(body.scoreRed, '红队比分', 0, 100);
  const scoreBlue = parseIntInRange(body.scoreBlue, '蓝队比分', 0, 100);
  const rawMvpName = typeof body.mvpName === 'string' ? body.mvpName.trim() : '';
  let mvpName = rawMvpName ? sanitizeArenaPlayerName(rawMvpName, '') : '';
  let mvpActorId: string | null =
    typeof body.mvpActorId === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(body.mvpActorId.trim())
      ? body.mvpActorId.trim()
      : null;
  let mvpUserId: string | null =
    typeof body.mvpUserId === 'string' && body.mvpUserId.trim().length > 0
      ? body.mvpUserId.trim().slice(0, 80)
      : null;
  const mvpKills = parseIntInRange(body.mvpKills, 'MVP 击杀数', 0, 200);
  const mvpDeaths = parseIntInRange(body.mvpDeaths, 'MVP 阵亡数', 0, 200);
  const mvpHeadshots = parseIntInRange(body.mvpHeadshots, 'MVP 爆头数', 0, mvpKills);
  const durationMs = parseIntInRange(body.durationMs, '对局时长', 0, 3_600_000);
  const playerCount = parseIntInRange(body.playerCount, '玩家人数', 1, MAX_ROOM_HUMANS);
  const botCount = parseIntInRange(body.botCount, 'AI 数量', 0, 10);

  if (!Array.isArray(body.players) || body.players.length < 1 || body.players.length > 18) {
    throw new ApiError('对局玩家统计必须包含 1～18 条记录', 400);
  }

  const playerUserIdHints: string[] = [];
  const players: ArenaMatchPlayerStat[] = body.players.map((raw, idx) => {
    const p = object(raw);
    const team: ArenaTeam | null = p.team === 'red' || p.team === 'blue' ? p.team : null;
    if (!team) throw new ApiError('玩家阵营无效', 400);
    if (typeof p.isBot !== 'boolean') throw new ApiError('玩家 AI 标识无效', 400);
    const kills = parseIntInRange(p.kills, '击杀数', 0, 200);
    const deaths = parseIntInRange(p.deaths, '阵亡数', 0, 200);
    const assists = parseIntInRange(p.assists, '助攻数', 0, 200);
    const headshots = parseIntInRange(p.headshots, '爆头数', 0, kills);
    const maxPlausibleDamage = Math.min(100_000, Math.max(10_000, kills * 1_500 + assists * 500 + 10_000));
    const damage = parseIntInRange(p.damage, '总伤害', 0, maxPlausibleDamage);
    const score = parseIntInRange(p.score, '个人积分', 0, 2_000);
    const mvps =
      p.mvps !== undefined && p.mvps !== null
        ? parseIntInRange(p.mvps, '回合 MVP 数', 0, 100)
        : undefined;
    const playerId =
      typeof p.id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(p.id) ? p.id : `p_${idx + 1}`;
    const weaponKills = sanitizePlayerWeaponKills(p.weaponKills ?? p.weapons, kills);
    playerUserIdHints.push(typeof p.userId === 'string' ? p.userId.trim() : '');
    const stat: ArenaMatchPlayerStat & { weaponKills?: Record<string, number> } = {
      id: playerId,
      name: sanitizeArenaPlayerName(p.name, `特勤${idx + 1}`),
      team,
      isBot: p.isBot,
      kills,
      deaths,
      assists,
      headshots,
      damage,
      score,
      ...(mvps !== undefined ? { mvps } : {}),
      ...(weaponKills ? { weaponKills } : {}),
    };
    return stat;
  });

  const isOnline = body.source === 'online';
  let roomCode = 'SOLO01';
  let matchId = '';
  let isRankedStandard = true;
  let coopMode = false;

  if (!isOnline) {
    const soloLimit = await countRateLimit(
      costEnv,
      `arena:match:solo:visitor:${ctx.visitorId}`,
      15 * 60_000,
      10,
    );
    if (soloLimit) {
      throw new ApiError('单人练习战报提交过于频繁，请稍后再试', 429);
    }
  }

  if (isOnline) {
    const normalizedOnlineCode = normalizeRoomCode(body.roomCode);
    if (!normalizedOnlineCode) {
      throw new ApiError('线上战报必须提供有效的 6 位房间码', 400);
    }
    if (
      typeof body.archiveToken !== 'string' ||
      body.archiveToken.length < 16 ||
      body.archiveToken.length > 128
    ) {
      throw new ApiError('线上战报校验失败，仅联机房主可提交线上战报', 403);
    }

    matchId = clientMatchId
      ? `am_${(await digestHex(`online:${normalizedOnlineCode}:${clientMatchId}`)).slice(0, 16)}`
      : `am_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;

    const verifyStub = costEnv.ARENA_ROOM.getByName(`room:${normalizedOnlineCode}`);
    const verifyRes = await verifyStub.fetch('https://arena.internal/verify-archive', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: body.archiveToken,
        ...(clientMatchId ? { matchId } : {}),
      }),
    });
    if (!verifyRes.ok) {
      const errData = (await verifyRes.json().catch(() => ({}))) as { error?: string };
      throw new ApiError(
        errData.error || '线上战报校验失败',
        verifyRes.status === 429 ? 429 : 403,
      );
    }
    const verifyJson = (await verifyRes.json().catch(() => ({}))) as {
      ok?: boolean;
      hostUserId?: string;
      isRankedStandard?: boolean;
      presetId?: string;
      coopMode?: boolean;
      participants?: Array<{
        pid?: number;
        userId?: string;
        displayName?: string;
        rankId?: string;
      }>;
    };
    isRankedStandard = verifyJson.isRankedStandard === false ? false : true;
    coopMode = Boolean(verifyJson.coopMode);
    const verifiedHostUserId =
      typeof verifyJson.hostUserId === 'string' ? verifyJson.hostUserId.trim() : '';
    const verifiedParticipants = Array.isArray(verifyJson.participants)
      ? verifyJson.participants.filter(
          (vp): vp is { pid: number; userId: string; displayName: string; rankId: string } =>
            Boolean(
              vp &&
                typeof vp.pid === 'number' &&
                typeof vp.userId === 'string' &&
                vp.userId.trim().length > 0,
            ),
        )
      : [];

    if (
      (verifiedHostUserId || verifiedParticipants.length > 0) &&
      verifiedHostUserId !== user.id &&
      !verifiedParticipants.some((vp) => vp.userId === user.id)
    ) {
      throw new ApiError('仅该局联机参与者可提交线上战报', 403);
    }

    const claimedPids = new Set<number>();
    for (let idx = 0; idx < players.length; idx += 1) {
      const player = players[idx];
      if (!player || player.isBot) continue;
      const pidMatch = /^pid_(\d+)$/.exec(player.id);
      const pidNum = pidMatch ? Number(pidMatch[1]) : null;
      const userHint = playerUserIdHints[idx] ?? '';

      let matched =
        pidNum !== null
          ? verifiedParticipants.find((vp) => vp.pid === pidNum && !claimedPids.has(vp.pid))
          : undefined;
      if (!matched && userHint) {
        matched = verifiedParticipants.find(
          (vp) => vp.userId === userHint && !claimedPids.has(vp.pid),
        );
      }
      if (!matched) {
        matched = verifiedParticipants.find(
          (vp) =>
            sanitizeArenaPlayerName(vp.displayName, '') === player.name &&
            !claimedPids.has(vp.pid),
        );
      }

      if (matched) {
        claimedPids.add(matched.pid);
        const verifiedName = sanitizeArenaPlayerName(matched.displayName, player.name);
        const matchesMvpById =
          (mvpActorId !== null && mvpActorId === player.id) ||
          (mvpUserId !== null && (mvpUserId === matched.userId || (userHint !== '' && mvpUserId === userHint)));
        const matchesMvpByLegacyName =
          mvpActorId === null && mvpUserId === null && mvpName !== '' && mvpName === player.name;
        if (matchesMvpById || matchesMvpByLegacyName) {
          mvpName = verifiedName;
          if (matchesMvpById) {
            mvpUserId = matched.userId;
            mvpActorId = player.id;
          }
        }
        player.name = verifiedName;
        player.userId = matched.userId;
        player.rankId =
          typeof matched.rankId === 'string' && matched.rankId ? matched.rankId : 'private';
        player.verified = true;
      }
    }

    roomCode = normalizedOnlineCode;
  } else {
    roomCode = normalizeRoomCode(body.roomCode) ?? 'SOLO01';
    matchId = clientMatchId
      ? `am_${(await digestHex(`solo:${user.id}:${clientMatchId}`)).slice(0, 16)}`
      : `am_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const callerRankId = await getUserSandstormRankId(costEnv.DB, user.id);
    const firstHuman = players.find((p) => !p.isBot);
    if (firstHuman) {
      const verifiedName = sanitizeArenaPlayerName(user.displayName, firstHuman.name);
      const matchesMvpById =
        (mvpActorId !== null && mvpActorId === firstHuman.id) ||
        (mvpUserId !== null && mvpUserId === user.id);
      const matchesMvpByLegacyName =
        mvpActorId === null && mvpUserId === null && mvpName !== '' && mvpName === firstHuman.name;
      if (matchesMvpById || matchesMvpByLegacyName) {
        mvpName = verifiedName;
        if (matchesMvpById) {
          mvpUserId = user.id;
          mvpActorId = firstHuman.id;
        }
      }
      firstHuman.name = verifiedName;
      firstHuman.userId = user.id;
      firstHuman.rankId = callerRankId;
      firstHuman.verified = true;
    }
  }

  // R06 (#14): Resolve canonical MVP consistently with client UI & settlement:
  // all-0-kill/0-mvp/0-damage draw has NO MVP (mvpName='', mvpActorId=null, mvpUserId=null).
  const canonicalMvp = resolveSandstormCanonicalMvp(players, {
    winnerTeam,
    draw: winnerTeam === 'draw',
    mvpUserId,
    mvpActorId,
    mvpName,
    mvpKills,
    mvpDeaths,
  });
  const finalMvpName = canonicalMvp ? canonicalMvp.name : '';
  const finalMvpActorId = canonicalMvp ? canonicalMvp.id : null;
  const finalMvpUserId = canonicalMvp?.userId ? canonicalMvp.userId : null;
  const finalMvpKills = canonicalMvp ? canonicalMvp.kills : 0;
  const finalMvpDeaths = canonicalMvp ? canonicalMvp.deaths : 0;
  const finalMvpHeadshots = canonicalMvp ? canonicalMvp.headshots : 0;

  const matchSource: 'online' | 'solo' = isOnline ? 'online' : 'solo';
  const createdAt = new Date().toISOString();

  const record: ArenaMatchRecord = {
    id: matchId,
    roomCode,
    source: matchSource,
    mode,
    mapId,
    winnerTeam,
    scoreRed,
    scoreBlue,
    mvpName: finalMvpName,
    mvpActorId: finalMvpActorId,
    mvpUserId: finalMvpUserId,
    mvpKills: finalMvpKills,
    mvpDeaths: finalMvpDeaths,
    mvpHeadshots: finalMvpHeadshots,
    durationMs,
    playerCount,
    botCount,
    players,
    createdAt,
  };

  const { inserted } = await insertArenaMatchAndPrune(costEnv.DB, record, ctx.visitorId, user.id);
  let canonicalRecord = record;
  if (!inserted) {
    const existingRow = await costEnv.DB.prepare('SELECT * FROM arena_matches WHERE id = ?')
      .bind(matchId)
      .first<ArenaMatchRow>();
    if (existingRow) {
      canonicalRecord = mapMatchRow(existingRow, false);
    }
  }
  const { profile, newlyEarnedMedals, settledParticipants } = await recordSandstormMatchResults(
    costEnv.DB,
    canonicalRecord,
    user.id,
    { isRankedStandard, coopMode },
  );
  return c.json(
    {
      match: canonicalRecord,
      profile,
      newlyEarnedMedals,
      isRankedStandard,
      coopMode,
      ...(!inserted && settledParticipants === 0 ? { deduplicated: true } : {}),
    },
    inserted ? 201 : 200,
  );
});

arenaRoutes.get('/api/admin/arena/snapshot', async (c) => {
  requireCloudAdmin(c.get('cloudCtx'));
  const db = c.get('costEnv').DB;

  await sweepStaleLobbies(db);
  const [lobbyRows, matchRows] = await Promise.all([
    db
      .prepare('SELECT * FROM arena_lobbies ORDER BY human_count DESC, updated_at DESC LIMIT 50')
      .all<ArenaLobbyRow>(),
    db
      .prepare('SELECT * FROM arena_matches ORDER BY created_at DESC, rowid DESC LIMIT 100')
      .all<ArenaMatchRow>(),
  ]);

  const lobbies = lobbyRows.results.map(mapLobbyRow);
  const matches = matchRows.results.map((r) => mapMatchRow(r, true));

  const response: ArenaAdminSnapshotResponse = {
    lobbies,
    matches,
    counts: {
      activeLobbies: lobbies.length,
      publicLobbies: lobbies.filter((l) => l.isPublic).length,
      activeHumans: lobbies.reduce((sum, l) => sum + l.humanCount, 0),
      archivedMatches: matches.length,
    },
  };
  return c.json(response);
});

arenaRoutes.delete('/api/admin/arena/rooms/:code', async (c) => {
  requireCloudAdmin(c.get('cloudCtx'));
  const code = normalizeRoomCode(c.req.param('code'));
  if (!code) {
    throw new ApiError('无效的 6 位房间码', 400);
  }
  const costEnv = c.get('costEnv');
  const stub = costEnv.ARENA_ROOM.getByName(`room:${code}`);
  await stub.fetch('https://arena.internal/destroy', { method: 'POST' });
  await deleteArenaLobbyRow(costEnv.DB, code);
  invalidateRoomsCache(costEnv.DB);
  return c.json({ ok: true, code });
});

arenaRoutes.delete('/api/admin/arena/matches/:id', async (c) => {
  requireCloudAdmin(c.get('cloudCtx'));
  const db = c.get('costEnv').DB;
  const matchId = id(c.req.param('id'));

  const existing = await db
    .prepare('SELECT id FROM arena_matches WHERE id = ?')
    .bind(matchId)
    .first<{ id: string }>();
  if (!existing) {
    throw new ApiError('战报记录不存在', 404);
  }

  await db.batch([
    db.prepare('DELETE FROM arena_match_participants WHERE match_id = ?').bind(matchId),
    db.prepare('DELETE FROM arena_matches WHERE id = ?').bind(matchId),
  ]);
  return c.json({ ok: true, id: matchId });
});

arenaRoutes.post('/api/admin/arena/matches/reset', async (c) => {
  requireCloudAdmin(c.get('cloudCtx'));
  const db = c.get('costEnv').DB;
  const body = await readBoundedJson(c.req.raw, 4096);

  if (body.all === true) {
    const [, res] = await db.batch([
      db.prepare('DELETE FROM arena_match_participants'),
      db.prepare('DELETE FROM arena_matches'),
    ]);
    return c.json({ ok: true, deleted: Number(res.meta.changes ?? 0) });
  }
  if (body.source === 'online' || body.source === 'solo') {
    const [, res] = await db.batch([
      db.prepare('DELETE FROM arena_match_participants WHERE source = ?').bind(body.source),
      db.prepare('DELETE FROM arena_matches WHERE source = ?').bind(body.source),
    ]);
    return c.json({ ok: true, deleted: Number(res.meta.changes ?? 0) });
  }
  throw new ApiError('请指定要清理的战报来源（online/solo）或设置 all: true', 400);
});
