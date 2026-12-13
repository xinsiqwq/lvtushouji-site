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
  isValidSandstormMap,
  isValidSandstormWeapon,
  normalizeSandstormMapId,
  SANDSTORM_MAP_IDS,
  SANDSTORM_ONLINE_MODE_IDS,
  sanitizeSandstormMutators,
} from '../../shared/sandstorm-catalog';
import { computeSandstormRank } from '../../shared/sandstorm-ranks';
import type {
  ArenaAdminSnapshotResponse,
  ArenaBotDifficulty,
  ArenaCreateRoomResponse,
  ArenaGameMode,
  ArenaIceConfigResponse,
  ArenaIceServer,
  ArenaLobbySummary,
  ArenaMapId,
  ArenaMatchPlayerStat,
  ArenaMatchRecord,
  ArenaMatchesResponse,
  ArenaPhase,
  ArenaRegionHint,
  ArenaRoomsListResponse,
  ArenaTeam,
} from '../../shared/types';
import { id, object } from '../../shared/validators';
import { deleteArenaLobbyRow, insertArenaMatchAndPrune } from '../arena/ArenaRoomDO';
import {
  countRateLimit,
  digestHex,
  readBoundedJson,
  requireCloudAdmin,
  requireCloudUser,
} from '../middleware/security';
import type { AppBindings, AppVariables } from '../types';
import { getUserSandstormRankId, recordSandstormMatchResults } from './sandstorm';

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
  created_at: string;
  updated_at: string;
};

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
const VALID_REGION_HINTS = new Set<ArenaRegionHint>([
  'apac',
  'apac-ne',
  'apac-se',
  'wnam',
  'enam',
  'weur',
]);

const DEFAULT_STUN_SERVERS: ArenaIceServer[] = [
  {
    urls: [
      'stun:stun.cloudflare.com:3478',
      'stun:stun.miwifi.com:3478',
      'stun:stun.chat.bilibili.com:3478',
      'stun:stun.qq.com:3478',
    ],
  },
];

const ICE_TURN_TTL_SEC = 900;
const ICE_CACHE_TTL_MS = 2 * 60 * 1000;
const MAX_TURN_ICE_CACHE_ENTRIES = 64;
const LOBBY_SWEEP_INTERVAL_MS = 60 * 1000;
const ROOMS_CACHE_TTL_MS = 3_000;
const WS_UPGRADE_WINDOW_MS = 60_000;
const WS_UPGRADE_MAX_PER_IP = 60;
const WS_UPGRADE_MAX_TRACKED_IPS = 2048;

const turnIceCache = new Map<string, { expiresAt: number; servers: ArenaIceServer[] }>();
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

function mapLobbyRow(row: ArenaLobbyRow): ArenaLobbySummary {
  const phase: ArenaPhase =
    row.phase === 'freeze' ||
    row.phase === 'live' ||
    row.phase === 'round_over' ||
    row.phase === 'match_over'
      ? row.phase
      : 'lobby';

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

arenaRoutes.get('/api/arena/ice', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');

  const limits = await Promise.all([
    countRateLimit(costEnv, `arena:ice:visitor:${ctx.visitorId}`, 15 * 60_000, 30),
    countRateLimit(costEnv, `arena:ice:ip:${ctx.address}`, 15 * 60_000, 60),
  ]);
  if (limits.some(Boolean)) {
    throw new ApiError('ICE 节点查询过于频繁，请稍后再试', 429);
  }

  const turnKeyId = costEnv.CF_TURN_KEY_ID?.trim();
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
      const response: ArenaIceConfigResponse = {
        iceServers: [...DEFAULT_STUN_SERVERS, ...cached.servers],
        turnEnabled: true,
        ttlSeconds: ICE_TURN_TTL_SEC,
      };
      return c.json(response);
    }
    if (cached) {
      turnIceCache.delete(cacheKey);
    }

    try {
      const res = await fetch(
        `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(turnKeyId)}/credentials/generate-ice-servers`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${turnToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ ttl: ICE_TURN_TTL_SEC }),
          signal: AbortSignal.timeout(4_000),
        },
      );
      if (res.ok) {
        const json = (await res.json().catch(() => null)) as {
          iceServers?: ArenaIceServer | ArenaIceServer[];
        } | null;
        const turnServers = Array.isArray(json?.iceServers)
          ? json.iceServers
          : json?.iceServers
            ? [json.iceServers]
            : [];
        if (turnServers.length > 0) {
          turnIceCache.set(cacheKey, {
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

  const name = sanitizeRoomName(body.name, '沙暴行动房间');
  const hostName = sanitizeArenaPlayerName(user.displayName, '火星特勤');
  const hostRankId = await getUserSandstormRankId(costEnv.DB, user.id);
  const mode = parseMode(body.mode, 'elimination');
  const mapId = parseMapId(body.mapId, 'dust');
  const mutators = sanitizeSandstormMutators(body.mutators);
  const region = parseRegionHint(body.region);
  let isPublic = true;
  if (body.isPublic !== undefined) {
    if (typeof body.isPublic !== 'boolean') {
      throw new ApiError('公开房间标识必须为布尔值', 400);
    }
    isPublic = body.isPublic;
  }
  const maxHumans = parseIntInRange(body.maxHumans, '人数上限', 2, MAX_ROOM_HUMANS, MAX_ROOM_HUMANS);
  const botCount = parseIntInRange(body.botCount, 'AI 数量', 0, 10, 4);
  const botDifficulty = parseDifficulty(body.botDifficulty, 'veteran');
  const roundsToWin = parseIntInRange(body.roundsToWin, '获胜回合数', 1, 9, 5);
  const targetKills = parseIntInRange(body.targetKills, '目标击杀数', 1, 50, 25);

  await sweepStaleLobbies(costEnv.DB);

  let createdRoom: ArenaLobbySummary | null = null;
  let roomCode = '';

  for (let attempt = 0; attempt < 6; attempt += 1) {
    const candidate = generateRoomCode();
    // Anchor newly created rooms to APAC (or user-selected region) so CN users routed
    // through US/EU Cloudflare Free edge PoPs don't spawn DOs overseas.
    const doId = costEnv.ARENA_ROOM.idFromName(`room:${candidate}`);
    const stub = costEnv.ARENA_ROOM.get(doId, { locationHint: region });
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
        isPublic,
        maxHumans,
        botCount,
        botDifficulty,
        roundsToWin,
        targetKills,
      }),
    });

    if (initRes.status === 409) {
      continue;
    }
    if (!initRes.ok) {
      const errData = (await initRes.json().catch(() => ({}))) as { error?: string };
      throw new ApiError(errData.error || '创建房间失败', initRes.status);
    }
    const json = (await initRes.json()) as { room: ArenaLobbySummary };
    createdRoom = json.room;
    roomCode = candidate;
    break;
  }

  if (!createdRoom || !roomCode) {
    throw new ApiError('生成房间码冲突，请稍后重试', 503);
  }

  invalidateRoomsCache(costEnv.DB);
  const response: ArenaCreateRoomResponse = {
    code: roomCode,
    room: createdRoom,
    wsPath: `/api/arena/ws?room=${roomCode}`,
  };
  return c.json(response, 201);
});

arenaRoutes.get('/api/arena/ws', async (c) => {
  const upgrade = (c.req.header('upgrade') || '').toLowerCase();
  if (upgrade !== 'websocket') {
    return c.json({ error: '需要 WebSocket 升级连接' }, 426);
  }

  const originHeader = c.req.header('origin') || '';
  let sameOrigin = false;
  try {
    sameOrigin = new URL(originHeader).origin === new URL(c.req.url).origin;
  } catch {
    sameOrigin = false;
  }
  if (!sameOrigin) {
    return c.json({ error: 'WebSocket 请求来源校验失败' }, 403);
  }

  const code = normalizeRoomCode(c.req.query('room'));
  if (!code) {
    return c.json({ error: '无效的 6 位房间码' }, 400);
  }

  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);
  if (!checkWsUpgradeRateLimit(ctx.address)) {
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
    return c.json({ error: '该账号已被停用，无法加入联机房间' }, 403);
  }
  const rankId = computeSandstormRank(Math.max(0, Number(userState.total_xp) || 0)).rank.id;
  const stub = costEnv.ARENA_ROOM.getByName(`room:${code}`);

  const forwardUrl = new URL('https://arena.internal/ws');
  for (const key of ['name', 'team', 'primaryWeapon', 'proto', 'role'] as const) {
    const val = c.req.query(key);
    if (val) forwardUrl.searchParams.set(key, val);
  }

  const headers = new Headers(c.req.raw.headers);
  headers.set('x-arena-visitor-id', ctx.visitorId);
  headers.set('x-arena-user-id', user.id);
  headers.set('x-arena-display-name', user.displayName);
  headers.set('x-arena-rank-id', rankId);
  headers.set('x-arena-avatar', user.avatarPreset);

  return stub.fetch(
    new Request(forwardUrl.toString(), {
      method: 'GET',
      headers,
    }),
  );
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
  let mvpName = sanitizeArenaPlayerName(body.mvpName, '火星特勤');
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
    const damage = parseIntInRange(p.damage, '总伤害', 0, 100_000);
    const score = parseIntInRange(p.score, '个人积分', 0, 2_000);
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
      ...(weaponKills ? { weaponKills } : {}),
    };
    return stat;
  });

  const isOnline = body.source === 'online';
  let roomCode = 'SOLO01';
  let matchId = '';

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
      participants?: Array<{
        pid?: number;
        userId?: string;
        displayName?: string;
        rankId?: string;
      }>;
    };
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
        if (mvpName === player.name) {
          mvpName = verifiedName;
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
      if (mvpName === firstHuman.name) {
        mvpName = verifiedName;
      }
      firstHuman.name = verifiedName;
      firstHuman.userId = user.id;
      firstHuman.rankId = callerRankId;
      firstHuman.verified = true;
    }
  }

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
    mvpName,
    mvpKills,
    mvpDeaths,
    mvpHeadshots,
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
  );
  return c.json(
    {
      match: canonicalRecord,
      profile,
      newlyEarnedMedals,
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
