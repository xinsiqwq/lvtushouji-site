import {
  MAX_ROOM_HUMANS,
  type ArenaLobbySummaryV65,
  type RoomExtendedRules,
  normalizeArenaRegion,
  sanitizeRoomExtendedRules,
  parseRoomExtendedRulesJson,
  syncArenaLobbyRow,
  deleteArenaLobbyRow,
} from './lobby-store';
export {
  type ArenaLobbySummaryV65,
  ensureArenaLobbyExtraColumns,
  syncArenaLobbyRow,
  deleteArenaLobbyRow,
  insertArenaMatchAndPrune,
} from './lobby-store';
import { DurableObject } from 'cloudflare:workers';
import {
  normalizeArenaGameMode,
  sanitizeArenaPlayerName,
  sanitizeRoomName,
} from '../../shared/arena-utils';
import {
  computeRoomActiveRuleTags,
  isSandstormWeatherLocked,
  isValidSandstormCharm,
  isValidSandstormKnife,
  isValidSandstormSkin,
  isValidSandstormWeapon,
  isV9ModeId,
  mapSandstormWireMap,
  mapSandstormWireMode,
  normalizeSandstormMapId,
  sanitizeSandstormMutators,
  sanitizeSniperDuelRules,
  sameLoadoutError,
  SANDSTORM_KIT_VERSION,
  SANDSTORM_KIT_VERSION_MAX,
  SANDSTORM_KIT_VERSION_V9,
  SANDSTORM_MAX_ACTIVE_NADES,
  validateSniperDuelRoom,
  type SandstormMutatorId,
  type SandstormSniperDuelRules,
} from '../../shared/sandstorm-catalog';
import {
  type ArenaBotDifficulty,
  type ArenaGameMode,
  type ArenaMapId,
  type ArenaPhase,
  type ArenaRegionHint,
} from '../../shared/types';
import { writeAppLog } from '../lib/app-logger';
import type { AppBindings } from '../types';

const ROOM_MAX_TTL_MS = 30 * 60 * 1000; // 30-minute rolling active window
const ROOM_HARD_MAX_TTL_MS = 6 * 60 * 60 * 1000; // 6-hour hard lifetime ceiling from createdAt
const EMPTY_ROOM_IDLE_MS = 90 * 1000; // 90s idle reclaim after last human leaves
const MAX_ROOM_SPECTATORS = 4; // Read-only spectator seats even when room is full
const RECONNECT_GRACE_MS = 8_000; // 8s short-disconnect reconnect grace preserving pid
const HOST_RECONNECT_GRACE_MS = 20_000; // 20s abnormal host disconnect grace period
const MAX_SANDSTORM_HOST_MESSAGES_PER_SEC = 800;
const MAX_SANDSTORM_GUEST_MESSAGES_PER_SEC = 220;
const MAX_SANDSTORM_PENDING_MESSAGES_PER_SEC = 20;
const MAX_SANDSTORM_TEXT_BYTES = 65_536;
const ARCHIVE_COOLDOWN_MS = 5_000;
const LOBBY_D1_SYNC_COOLDOWN_MS = 2_000;
const PHASE_SYNC_BURST_WINDOW_MS = 5_000;
const PHASE_SYNC_BURST_MAX = 4;
const MAX_P2P_PIDS = 64;
const MAX_PENDING_SOCKETS = 4;
const MAX_PENDING_PER_IP = 3;
const PENDING_HANDSHAKE_TTL_MS = 10_000;
const SQLITE_HOT_WRITE_MIN_INTERVAL_MS = 500;
const STATE_FLUSH_DELAY_MS = 1_500;
const MAX_BROKEN_DESTRUCTIBLES = 128;
const MAX_COOP_CHECKPOINTS = 16;
const MAX_ROUNDS_TO_WIN = 16;
const CHAT_RATE_WINDOW_MS = 8_000;
const CHAT_RATE_MAX_MSGS = 5;
const CHAT_MAX_TEXT_LEN = 160;
const VRTC_RATE_WINDOW_MS = 5_000;
const VRTC_RATE_MAX_MSGS = 120;
const VRTC_MAX_PAYLOAD_BYTES = 16_384;
const BINARY_INPUT_MIN_BYTES = 4;
const BINARY_INPUT_MAX_BYTES = 256;
const BREAKABLE_ID_RE = /^[A-Za-z0-9_.:-]{1,48}$/;
export type SandstormWeatherPreset =
  | 'default'
  | 'noon'
  | 'sunset'
  | 'rainstorm'
  | 'night'
  | 'morning_fog'
  | 'sandstorm';
const VALID_WEATHER_PRESETS = new Set<SandstormWeatherPreset>([
  'default',
  'noon',
  'sunset',
  'rainstorm',
  'night',
  'morning_fog',
  'sandstorm',
]);

export function normalizeSandstormWeatherPreset(raw: unknown): SandstormWeatherPreset {
  if (typeof raw !== 'string') return 'default';
  const k = raw.trim().toLowerCase() as SandstormWeatherPreset;
  return VALID_WEATHER_PRESETS.has(k) ? k : 'default';
}

type CoopCheckpointEntry = {
  pid: number;
  name: string;
  cpIndex: number;
  total: number;
  elapsedMs: number;
  updatedAt: number;
};

type ZombieSupplyState = {
  id: string;
  x: number;
  y: number;
  z: number;
  active: boolean;
};

type ZombieRoomState = {
  infectedPids: number[];
  heroPids: number[];
  supplyDrop: ZombieSupplyState | null;
};

function createEmptyZombieState(): ZombieRoomState {
  return { infectedPids: [], heroPids: [], supplyDrop: null };
}

function parseZombieStateJson(raw: unknown): ZombieRoomState {
  if (typeof raw !== 'string' || !raw) return createEmptyZombieState();
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return createEmptyZombieState();
    }
    const infectedPids: number[] = [];
    if (Array.isArray(parsed.infectedPids)) {
      for (const p of parsed.infectedPids) {
        const n = Number(p);
        if (Number.isInteger(n) && n > 0 && !infectedPids.includes(n) && infectedPids.length < 32) {
          infectedPids.push(n);
        }
      }
    }
    const heroPids: number[] = [];
    if (Array.isArray(parsed.heroPids)) {
      for (const p of parsed.heroPids) {
        const n = Number(p);
        if (Number.isInteger(n) && n > 0 && !heroPids.includes(n) && heroPids.length < 16) {
          heroPids.push(n);
        }
      }
    }
    let supplyDrop: ZombieSupplyState | null = null;
    if (parsed.supplyDrop && typeof parsed.supplyDrop === 'object' && !Array.isArray(parsed.supplyDrop)) {
      const sd = parsed.supplyDrop as Record<string, unknown>;
      if (sd.active !== false) {
        const sid = isValidBreakableId(sd.id) ? sd.id : 'supply_1';
        const sx = Number(sd.x);
        const sy = Number(sd.y);
        const sz = Number(sd.z);
        supplyDrop = {
          id: sid,
          x: Number.isFinite(sx) ? Math.round(sx * 100) / 100 : 0,
          y: Number.isFinite(sy) ? Math.round(sy * 100) / 100 : 0,
          z: Number.isFinite(sz) ? Math.round(sz * 100) / 100 : 0,
          active: true,
        };
      }
    }
    return { infectedPids, heroPids, supplyDrop };
  } catch {
    return createEmptyZombieState();
  }
}

function isValidBreakableId(raw: unknown): raw is string {
  return typeof raw === 'string' && BREAKABLE_ID_RE.test(raw);
}

function parseMutatorsJson(raw: unknown): SandstormMutatorId[] {
  if (typeof raw !== 'string' || !raw) return [];
  try {
    return sanitizeSandstormMutators(JSON.parse(raw));
  } catch {
    return [];
  }
}

function parseBreakableStageValue(raw: unknown, fallback: number): number {
  const n = Number(raw);
  if (Number.isInteger(n) && n >= 1 && n <= 8) return n;
  return fallback;
}

function parseBrokenDestructiblesJson(raw: unknown): Map<string, number> {
  const out = new Map<string, number>();
  if (typeof raw !== 'string' || !raw) return out;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (isValidBreakableId(item)) {
          out.set(item, Math.max(out.get(item) ?? 0, 2));
        } else if (item && typeof item === 'object' && !Array.isArray(item)) {
          const rec = item as Record<string, unknown>;
          if (isValidBreakableId(rec.id)) {
            const st = parseBreakableStageValue(rec.st ?? rec.stage, 2);
            out.set(rec.id, Math.max(out.get(rec.id) ?? 0, st));
          }
        }
        if (out.size >= MAX_BROKEN_DESTRUCTIBLES) break;
      }
      return out;
    }
    if (parsed && typeof parsed === 'object') {
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (!isValidBreakableId(k)) continue;
        const st = parseBreakableStageValue(v, 2);
        out.set(k, Math.max(out.get(k) ?? 0, st));
        if (out.size >= MAX_BROKEN_DESTRUCTIBLES) break;
      }
    }
    return out;
  } catch {
    return out;
  }
}

function serializeBrokenDestructiblesMap(map: Map<string, number>): string {
  const items: Array<string | { id: string; st: number }> = [];
  for (const [id, st] of map.entries()) {
    if (st === 2) items.push(id);
    else items.push({ id, st });
  }
  return JSON.stringify(items);
}

function parseCoopCheckpointsJson(raw: unknown): Map<number, CoopCheckpointEntry> {
  const out = new Map<number, CoopCheckpointEntry>();
  if (typeof raw !== 'string' || !raw) return out;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return out;
    for (const value of Object.values(parsed as Record<string, unknown>)) {
      if (out.size >= MAX_COOP_CHECKPOINTS) break;
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
      const item = value as Record<string, unknown>;
      const pid = Number(item.pid);
      const cpIndex = Number(item.cpIndex);
      const total = Number(item.total);
      const elapsedMs = Number(item.elapsedMs);
      const updatedAt = Number(item.updatedAt);
      if (
        !Number.isInteger(pid) ||
        pid <= 0 ||
        !Number.isInteger(cpIndex) ||
        cpIndex < 0 ||
        cpIndex > 64 ||
        !Number.isInteger(total) ||
        total < 1 ||
        total > 64 ||
        !Number.isFinite(elapsedMs) ||
        elapsedMs < 0 ||
        elapsedMs > 3_600_000
      ) {
        continue;
      }
      out.set(pid, {
        pid,
        name: sanitizeArenaPlayerName(item.name, `特勤${pid}`),
        cpIndex,
        total,
        elapsedMs: Math.trunc(elapsedMs),
        updatedAt: Number.isFinite(updatedAt) && updatedAt > 0 ? Math.trunc(updatedAt) : Date.now(),
      });
    }
  } catch {
    return out;
  }
  return out;
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function sanitizeLoadoutPreview(raw: Record<string, unknown>): Record<string, string> | undefined {
  const preview: Record<string, string> = {};
  if (typeof raw.weapon === 'string' && isValidSandstormWeapon(raw.weapon)) {
    preview.weapon = raw.weapon;
  }
  if (typeof raw.knife === 'string' && isValidSandstormKnife(raw.knife)) {
    preview.knife = raw.knife;
  }
  if (typeof raw.skin === 'string' && isValidSandstormSkin(raw.skin)) {
    preview.skin = raw.skin;
  }
  if (typeof raw.charm === 'string' && isValidSandstormCharm(raw.charm, true)) {
    preview.charm = raw.charm;
  }
  return Object.keys(preview).length > 0 ? preview : undefined;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export async function hashRoomPassword(roomCode: string, password: string): Promise<string> {
  const normalizedCode = roomCode.trim().toUpperCase();
  const data = textEncoder.encode(`sandstorm-room-pw:v1:${normalizedCode}:${password}`);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

type RoomMeta = {
  code: string;
  name: string;
  hostName: string;
  hostUserId: string;
  hostRankId: string;
  hostAvatar: string;
  mode: ArenaGameMode;
  mapId: ArenaMapId;
  mutators: SandstormMutatorId[];
  isPublic: boolean;
  maxHumans: number;
  botCount: number;
  botDifficulty: ArenaBotDifficulty;
  roundsToWin: number;
  targetKills: number;
  isRankedStandard: boolean;
  presetId: string;
  coopMode: boolean;
  weatherPreset: SandstormWeatherPreset;
  passwordHash: string;
  locked: boolean;
  region: ArenaRegionHint;
  rules: RoomExtendedRules;
  createdAt: string;
  expiresAt: number;
};

type SandstormSocketAttachment = {
  kind: 'sandstorm';
  pid: number;
  role: 'pending' | 'host' | 'guest' | 'spec';
  name: string;
  visitorId: string;
  userId: string;
  rankId: string;
  avatarPreset: string;
  connectedAt: number;
  reconnectToken?: string;
  clientIp?: string;
  p2p?: boolean;
};

type InitRoomPayload = {
  code: string;
  name: string;
  hostName: string;
  hostUserId?: string;
  hostRankId?: string;
  hostAvatar?: string;
  mode: ArenaGameMode;
  mapId?: ArenaMapId;
  sameLoadout?: boolean;
  kitVersion?: number;
  extendedKits?: boolean;
  infiniteNades?: boolean;
  maxActiveNades?: number;
  sniperDuel?: SandstormSniperDuelRules;
  activeRuleTags?: string[];
  mutators?: SandstormMutatorId[];
  isPublic: boolean;
  maxHumans: number;
  botCount: number;
  botDifficulty: ArenaBotDifficulty;
  roundsToWin: number;
  targetKills: number;
  isRankedStandard?: boolean;
  presetId?: string;
  coopMode?: boolean;
  weatherPreset?: string;
  passwordHash?: string;
  password?: string;
  locked?: boolean;
  region?: ArenaRegionHint;
  ctSize?: number;
  tSize?: number;
  allVsAi?: boolean;
  startMoney?: number;
  halftimeSwap?: boolean;
  tacticalTimeout?: boolean;
};

type RateBucket = {
  windowStart: number;
  count: number;
  warned: boolean;
};

function isSandstormAttachment(att: unknown): att is SandstormSocketAttachment {
  return Boolean(
    att &&
      typeof att === 'object' &&
      (att as SandstormSocketAttachment).kind === 'sandstorm' &&
      typeof (att as SandstormSocketAttachment).pid === 'number',
  );
}

function normalizeSandstormPhase(raw: unknown): ArenaPhase {
  return raw === 'freeze' ||
    raw === 'live' ||
    raw === 'round_over' ||
    raw === 'match_over'
    ? raw
    : 'lobby';
}

function normalizeArenaMode(raw: unknown): ArenaGameMode {
  return normalizeArenaGameMode(raw, 'elimination');
}

function normalizeArenaMapId(raw: unknown): ArenaMapId {
  return normalizeSandstormMapId(raw, 'dust');
}

function clampSandstormScore(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  return Math.max(0, Math.min(999, Math.trunc(raw)));
}

function timingSafeEqualText(a: string, b: string): boolean {
  const aBytes = textEncoder.encode(a);
  const bBytes = textEncoder.encode(b);
  const maxLen = Math.max(aBytes.length, bBytes.length);
  let diff = aBytes.length ^ bBytes.length;
  for (let i = 0; i < maxLen; i += 1) {
    diff |= (aBytes[i] ?? 0) ^ (bBytes[i] ?? 0);
  }
  return diff === 0;
}

function isOpenSocket(ws: WebSocket): boolean {
  return ws.readyState === 1;
}

export class ArenaRoomDO extends DurableObject<AppBindings> {
  private meta: RoomMeta | null = null;
  private rateLimits = new Map<string, RateBucket>();
  private sandstormPhase: ArenaPhase = 'lobby';
  private archiveToken = '';
  private turnToken = '';
  private lastArchiveAt = 0;
  private lastArchiveMatchId = '';
  private scoreRed = 0;
  private scoreBlue = 0;
  private brokenDestructibles = new Map<string, number>();
  private coopCheckpoints = new Map<number, CoopCheckpointEntry>();
  private zombieState: ZombieRoomState = createEmptyZombieState();
  private hostGraceUntil = 0;
  private hostGraceWasLive = false;
  private deferredLobbySyncAt = 0;
  private idleReclaimAt = 0;
  private stateFlushDueAt = 0;
  private lastHotStateWriteAt = 0;
  private socketAttachments = new Map<WebSocket, SandstormSocketAttachment>();
  private hostWs: WebSocket | null = null;
  private guestsByPid = new Map<number, WebSocket>();
  private p2pPids = new Set<number>();
  private lastLobbyOptsSyncAt = 0;
  private lastScoreSyncAt = 0;
  private phaseSyncTimestamps: number[] = [];
  private pendingLobbyD1Sync = false;
  private socketCacheHydrated = false;
  private sqliteInitialized = false;
  private disconnectedSockets = new WeakSet<WebSocket>();
  private bannedKeys = new Set<string>();
  private chatRateLimits = new Map<number, { timestamps: number[]; warnedAt: number }>();
  private vrtcRateLimits = new Map<number, number[]>();

  constructor(ctx: DurableObjectState, env: AppBindings) {
    super(ctx, env);
    try {
      this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('__ping__', '__pong__'));
    } catch {
      /* Fallback if test runtime lacks WebSocketRequestResponsePair */
    }
  }

  private ensureSqliteInitialized(): void {
    if (this.sqliteInitialized) return;
    this.sqliteInitialized = true;
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS room_meta (
        id INTEGER PRIMARY KEY CHECK(id = 1),
        code TEXT NOT NULL,
        name TEXT NOT NULL,
        host_name TEXT NOT NULL,
        host_user_id TEXT NOT NULL DEFAULT '',
        host_rank_id TEXT NOT NULL DEFAULT 'private',
        host_avatar TEXT NOT NULL DEFAULT 'orbit',
        mode TEXT NOT NULL,
        map_id TEXT NOT NULL DEFAULT 'dust',
        mutators_json TEXT NOT NULL DEFAULT '[]',
        is_public INTEGER NOT NULL,
        max_humans INTEGER NOT NULL,
        bot_count INTEGER NOT NULL,
        bot_difficulty TEXT NOT NULL,
        rounds_to_win INTEGER NOT NULL,
        target_kills INTEGER NOT NULL,
        is_ranked_standard INTEGER NOT NULL DEFAULT 1,
        preset_id TEXT NOT NULL DEFAULT '',
        coop_mode INTEGER NOT NULL DEFAULT 0,
        weather_preset TEXT NOT NULL DEFAULT 'default',
        password_hash TEXT NOT NULL DEFAULT '',
        locked INTEGER NOT NULL DEFAULT 0,
        region TEXT NOT NULL DEFAULT 'apac',
        rules_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      )
    `);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS sandstorm_state (
        id INTEGER PRIMARY KEY CHECK(id = 1),
        next_pid INTEGER NOT NULL DEFAULT 1,
        phase TEXT NOT NULL DEFAULT 'lobby',
        archive_token TEXT NOT NULL DEFAULT '',
        turn_token TEXT NOT NULL DEFAULT '',
        last_archive_at INTEGER NOT NULL DEFAULT 0,
        last_archive_match_id TEXT NOT NULL DEFAULT '',
        score_red INTEGER NOT NULL DEFAULT 0,
        score_blue INTEGER NOT NULL DEFAULT 0,
        broken_destructibles_json TEXT NOT NULL DEFAULT '[]',
        coop_cp_json TEXT NOT NULL DEFAULT '{}'
      )
    `);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS sandstorm_reconnect (
        token TEXT PRIMARY KEY,
        pid INTEGER NOT NULL,
        name TEXT NOT NULL,
        user_id TEXT NOT NULL DEFAULT '',
        rank_id TEXT NOT NULL DEFAULT 'private',
        avatar_preset TEXT NOT NULL DEFAULT 'orbit',
        expires_at INTEGER NOT NULL
      )
    `);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS sandstorm_participants (
        pid INTEGER PRIMARY KEY,
        user_id TEXT NOT NULL,
        display_name TEXT NOT NULL,
        rank_id TEXT NOT NULL
      )
    `);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS sandstorm_bans (
        ban_key TEXT PRIMARY KEY,
        reason TEXT NOT NULL DEFAULT '',
        banned_at INTEGER NOT NULL
      )
    `);

    const metaCols = new Set(
      this.ctx.storage.sql
        .exec<{ name: string }>('PRAGMA table_info(room_meta)')
        .toArray()
        .map((col) => col.name),
    );
    if (!metaCols.has('map_id')) {
      this.ctx.storage.sql.exec(
        "ALTER TABLE room_meta ADD COLUMN map_id TEXT NOT NULL DEFAULT 'dust'",
      );
    }
    if (!metaCols.has('host_user_id')) {
      this.ctx.storage.sql.exec(
        "ALTER TABLE room_meta ADD COLUMN host_user_id TEXT NOT NULL DEFAULT ''",
      );
    }
    if (!metaCols.has('host_rank_id')) {
      this.ctx.storage.sql.exec(
        "ALTER TABLE room_meta ADD COLUMN host_rank_id TEXT NOT NULL DEFAULT 'private'",
      );
    }
    if (!metaCols.has('host_avatar')) {
      this.ctx.storage.sql.exec(
        "ALTER TABLE room_meta ADD COLUMN host_avatar TEXT NOT NULL DEFAULT 'orbit'",
      );
    }
    if (!metaCols.has('mutators_json')) {
      this.ctx.storage.sql.exec(
        "ALTER TABLE room_meta ADD COLUMN mutators_json TEXT NOT NULL DEFAULT '[]'",
      );
    }
    if (!metaCols.has('is_ranked_standard')) {
      this.ctx.storage.sql.exec(
        'ALTER TABLE room_meta ADD COLUMN is_ranked_standard INTEGER NOT NULL DEFAULT 1',
      );
    }
    if (!metaCols.has('preset_id')) {
      this.ctx.storage.sql.exec(
        "ALTER TABLE room_meta ADD COLUMN preset_id TEXT NOT NULL DEFAULT ''",
      );
    }
    if (!metaCols.has('coop_mode')) {
      this.ctx.storage.sql.exec(
        'ALTER TABLE room_meta ADD COLUMN coop_mode INTEGER NOT NULL DEFAULT 0',
      );
    }
    if (!metaCols.has('weather_preset')) {
      this.ctx.storage.sql.exec(
        "ALTER TABLE room_meta ADD COLUMN weather_preset TEXT NOT NULL DEFAULT 'default'",
      );
    }
    if (!metaCols.has('password_hash')) {
      this.ctx.storage.sql.exec(
        "ALTER TABLE room_meta ADD COLUMN password_hash TEXT NOT NULL DEFAULT ''",
      );
    }
    if (!metaCols.has('locked')) {
      this.ctx.storage.sql.exec(
        'ALTER TABLE room_meta ADD COLUMN locked INTEGER NOT NULL DEFAULT 0',
      );
    }
    if (!metaCols.has('region')) {
      this.ctx.storage.sql.exec(
        "ALTER TABLE room_meta ADD COLUMN region TEXT NOT NULL DEFAULT 'apac'",
      );
    }
    if (!metaCols.has('rules_json')) {
      this.ctx.storage.sql.exec(
        "ALTER TABLE room_meta ADD COLUMN rules_json TEXT NOT NULL DEFAULT '{}'",
      );
    }

    const reconnectCols = new Set(
      this.ctx.storage.sql
        .exec<{ name: string }>('PRAGMA table_info(sandstorm_reconnect)')
        .toArray()
        .map((col) => col.name),
    );
    if (!reconnectCols.has('user_id')) {
      this.ctx.storage.sql.exec(
        "ALTER TABLE sandstorm_reconnect ADD COLUMN user_id TEXT NOT NULL DEFAULT ''",
      );
    }
    if (!reconnectCols.has('rank_id')) {
      this.ctx.storage.sql.exec(
        "ALTER TABLE sandstorm_reconnect ADD COLUMN rank_id TEXT NOT NULL DEFAULT 'private'",
      );
    }
    if (!reconnectCols.has('avatar_preset')) {
      this.ctx.storage.sql.exec(
        "ALTER TABLE sandstorm_reconnect ADD COLUMN avatar_preset TEXT NOT NULL DEFAULT 'orbit'",
      );
    }

    const cols = new Set(
      this.ctx.storage.sql
        .exec<{ name: string }>('PRAGMA table_info(sandstorm_state)')
        .toArray()
        .map((col) => col.name),
    );
    if (!cols.has('phase')) {
      this.ctx.storage.sql.exec(
        "ALTER TABLE sandstorm_state ADD COLUMN phase TEXT NOT NULL DEFAULT 'lobby'",
      );
    }
    if (!cols.has('archive_token')) {
      this.ctx.storage.sql.exec(
        "ALTER TABLE sandstorm_state ADD COLUMN archive_token TEXT NOT NULL DEFAULT ''",
      );
    }
    if (!cols.has('turn_token')) {
      this.ctx.storage.sql.exec(
        "ALTER TABLE sandstorm_state ADD COLUMN turn_token TEXT NOT NULL DEFAULT ''",
      );
    }
    if (!cols.has('last_archive_at')) {
      this.ctx.storage.sql.exec(
        'ALTER TABLE sandstorm_state ADD COLUMN last_archive_at INTEGER NOT NULL DEFAULT 0',
      );
    }
    if (!cols.has('last_archive_match_id')) {
      this.ctx.storage.sql.exec(
        "ALTER TABLE sandstorm_state ADD COLUMN last_archive_match_id TEXT NOT NULL DEFAULT ''",
      );
    }
    if (!cols.has('score_red')) {
      this.ctx.storage.sql.exec(
        'ALTER TABLE sandstorm_state ADD COLUMN score_red INTEGER NOT NULL DEFAULT 0',
      );
    }
    if (!cols.has('score_blue')) {
      this.ctx.storage.sql.exec(
        'ALTER TABLE sandstorm_state ADD COLUMN score_blue INTEGER NOT NULL DEFAULT 0',
      );
    }
    if (!cols.has('broken_destructibles_json')) {
      this.ctx.storage.sql.exec(
        "ALTER TABLE sandstorm_state ADD COLUMN broken_destructibles_json TEXT NOT NULL DEFAULT '[]'",
      );
    }
    if (!cols.has('coop_cp_json')) {
      this.ctx.storage.sql.exec(
        "ALTER TABLE sandstorm_state ADD COLUMN coop_cp_json TEXT NOT NULL DEFAULT '{}'",
      );
    }
    if (!cols.has('zombie_state_json')) {
      this.ctx.storage.sql.exec(
        "ALTER TABLE sandstorm_state ADD COLUMN zombie_state_json TEXT NOT NULL DEFAULT '{}'",
      );
    }
    if (!cols.has('host_grace_until')) {
      this.ctx.storage.sql.exec(
        'ALTER TABLE sandstorm_state ADD COLUMN host_grace_until INTEGER NOT NULL DEFAULT 0',
      );
    }
    if (!cols.has('host_grace_was_live')) {
      this.ctx.storage.sql.exec(
        'ALTER TABLE sandstorm_state ADD COLUMN host_grace_was_live INTEGER NOT NULL DEFAULT 0',
      );
    }
    if (!cols.has('deferred_lobby_sync_at')) {
      this.ctx.storage.sql.exec(
        'ALTER TABLE sandstorm_state ADD COLUMN deferred_lobby_sync_at INTEGER NOT NULL DEFAULT 0',
      );
    }
    if (!cols.has('idle_reclaim_at')) {
      try {
        this.ctx.storage.sql.exec(
          'ALTER TABLE sandstorm_state ADD COLUMN idle_reclaim_at INTEGER NOT NULL DEFAULT 0',
        );
      } catch {
        /* Column already exists on upgraded DB */
      }
    }

    this.loadStateFromSqlite();
  }

  private logArenaEvent(
    level: 'info' | 'warn' | 'error',
    message: string,
    meta?: Record<string, unknown>,
  ): void {
    try {
      const p = writeAppLog(this.env, {
        level,
        source: 'server',
        category: 'arena',
        message,
        path: '/api/arena/ws',
        method: 'WS',
        meta: {
          room: this.meta?.code || '',
          ...(meta || {}),
        },
      });
      if (this.ctx && typeof this.ctx.waitUntil === 'function') {
        this.ctx.waitUntil(p);
      }
    } catch {
      /* Never interrupt live room execution on diagnostic log failure */
    }
  }

  private saveHotSandstormState(): void {
    const now = Date.now();
    if (now - this.lastHotStateWriteAt >= SQLITE_HOT_WRITE_MIN_INTERVAL_MS) {
      this.lastHotStateWriteAt = now;
      this.stateFlushDueAt = 0;
      this.saveSandstormStateToSqlite();
      return;
    }
    if (this.stateFlushDueAt === 0) {
      this.stateFlushDueAt = now + STATE_FLUSH_DELAY_MS;
      this.ctx.waitUntil(this.scheduleNextAlarm().catch(() => {}));
    }
  }

  private serializeCoopCheckpoints(): string {
    const obj: Record<string, CoopCheckpointEntry> = {};
    for (const [pid, entry] of this.coopCheckpoints) {
      obj[String(pid)] = entry;
    }
    return JSON.stringify(obj);
  }

  private recordCoopCheckpoint(
    pid: number,
    name: string,
    rawCpIndex: unknown,
    rawTotal: unknown,
    rawElapsedMs: unknown,
  ): CoopCheckpointEntry | null {
    const cpIndex = Number(rawCpIndex);
    const total = Number(rawTotal);
    const elapsedMs = Number(rawElapsedMs);
    if (!Number.isInteger(cpIndex) || cpIndex < 0 || cpIndex > 64) {
      return null;
    }
    const safeTotal =
      Number.isInteger(total) && total >= 1 && total <= 64
        ? total
        : Math.max(1, Math.min(64, Math.max(cpIndex + 1, 15)));
    if (!Number.isFinite(elapsedMs) || elapsedMs < 0 || elapsedMs > 3_600_000) {
      return null;
    }
    if (!this.coopCheckpoints.has(pid) && this.coopCheckpoints.size >= MAX_COOP_CHECKPOINTS) {
      let oldestPid: number | null = null;
      let oldestTime = Infinity;
      for (const [existingPid, entry] of this.coopCheckpoints) {
        if (entry.updatedAt < oldestTime) {
          oldestTime = entry.updatedAt;
          oldestPid = existingPid;
        }
      }
      if (oldestPid !== null) {
        this.coopCheckpoints.delete(oldestPid);
      }
    }
    const entry: CoopCheckpointEntry = {
      pid,
      name: sanitizeArenaPlayerName(name, `特勤${pid}`),
      cpIndex,
      total: safeTotal,
      elapsedMs: Math.trunc(elapsedMs),
      updatedAt: Date.now(),
    };
    this.coopCheckpoints.set(pid, entry);
    this.saveHotSandstormState();
    return entry;
  }

  private getFullyBrokenDestructibleIds(): string[] {
    const out: string[] = [];
    for (const [id, stage] of this.brokenDestructibles.entries()) {
      if (stage >= 2) out.push(id);
    }
    return out;
  }

  private getBreakableStagesPayload(): Array<{ id: string; stage: number; st: number }> {
    const out: Array<{ id: string; stage: number; st: number }> = [];
    for (const [id, stage] of this.brokenDestructibles.entries()) {
      if (stage >= 1) out.push({ id, stage, st: stage });
    }
    return out;
  }

  private recordBreakableStage(id: unknown, rawStage: unknown, defaultStage = 2): boolean {
    if (!isValidBreakableId(id)) return false;
    const nextStage = parseBreakableStageValue(rawStage, defaultStage);
    const prevStage = this.brokenDestructibles.get(id) ?? 0;
    if (nextStage <= prevStage) return false;
    if (prevStage === 0 && this.brokenDestructibles.size >= MAX_BROKEN_DESTRUCTIBLES) return false;
    this.brokenDestructibles.set(id, nextStage);
    return true;
  }

  private allocateSandstormPid(): number {
    const rows = this.ctx.storage.sql
      .exec<{ next_pid: number }>('SELECT next_pid FROM sandstorm_state WHERE id = 1')
      .toArray();
    const current = rows[0] ? Math.max(1, Number(rows[0].next_pid)) : 1;
    this.ctx.storage.sql.exec(
      `INSERT INTO sandstorm_state (
         id, next_pid, phase, archive_token, turn_token, last_archive_at, last_archive_match_id, score_red, score_blue, broken_destructibles_json, coop_cp_json, zombie_state_json, host_grace_until, host_grace_was_live, deferred_lobby_sync_at, idle_reclaim_at
       ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET next_pid = excluded.next_pid`,
      current + 1,
      this.sandstormPhase,
      this.archiveToken,
      this.turnToken,
      this.lastArchiveAt,
      this.lastArchiveMatchId,
      this.scoreRed,
      this.scoreBlue,
      serializeBrokenDestructiblesMap(this.brokenDestructibles),
      this.serializeCoopCheckpoints(),
      JSON.stringify(this.zombieState),
      this.hostGraceUntil,
      this.hostGraceWasLive ? 1 : 0,
      this.deferredLobbySyncAt,
      this.idleReclaimAt,
    );
    return current;
  }

  private pruneExpiredReconnectSlots(nowMs = Date.now()): void {
    this.ctx.storage.sql.exec('DELETE FROM sandstorm_reconnect WHERE expires_at <= ?', nowMs);
  }

  private saveReconnectSlot(
    token: string,
    pid: number,
    name: string,
    expiresAt: number,
    userId = '',
    rankId = 'private',
    avatarPreset = 'orbit',
  ): void {
    this.pruneExpiredReconnectSlots(Date.now());
    this.ctx.storage.sql.exec(
      'INSERT OR REPLACE INTO sandstorm_reconnect (token, pid, name, user_id, rank_id, avatar_preset, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      token,
      pid,
      name,
      userId,
      rankId,
      avatarPreset,
      expiresAt,
    );
  }

  private consumeReconnectSlot(
    token: string,
    nowMs = Date.now(),
    expectedUserId = '',
  ): { pid: number; name: string; userId: string; rankId: string; avatarPreset: string; expiresAt: number } | null {
    this.pruneExpiredReconnectSlots(nowMs);
    const rows = this.ctx.storage.sql
      .exec<{
        pid: number;
        name: string;
        user_id?: string;
        rank_id?: string;
        avatar_preset?: string;
        expires_at: number;
      }>(
        'SELECT pid, name, user_id, rank_id, avatar_preset, expires_at FROM sandstorm_reconnect WHERE token = ? AND expires_at > ?',
        token,
        nowMs,
      )
      .toArray();
    const row = rows[0];
    if (!row) return null;
    const slotUserId = typeof row.user_id === 'string' ? row.user_id : '';
    if ((slotUserId || expectedUserId) && slotUserId !== expectedUserId) {
      return null;
    }
    this.ctx.storage.sql.exec('DELETE FROM sandstorm_reconnect WHERE token = ?', token);
    return {
      pid: Number(row.pid),
      name: row.name,
      userId: slotUserId,
      rankId: typeof row.rank_id === 'string' && row.rank_id ? row.rank_id : 'private',
      avatarPreset:
        typeof row.avatar_preset === 'string' && row.avatar_preset ? row.avatar_preset : 'orbit',
      expiresAt: Number(row.expires_at),
    };
  }

  private peekReconnectSlot(
    token: string,
    nowMs = Date.now(),
    expectedUserId = '',
  ): boolean {
    if (!token) return false;
    this.pruneExpiredReconnectSlots(nowMs);
    const rows = this.ctx.storage.sql
      .exec<{ user_id?: string }>(
        'SELECT user_id FROM sandstorm_reconnect WHERE token = ? AND expires_at > ?',
        token,
        nowMs,
      )
      .toArray();
    const row = rows[0];
    if (!row) return false;
    const slotUserId = typeof row.user_id === 'string' ? row.user_id : '';
    if ((slotUserId || expectedUserId) && slotUserId !== expectedUserId) {
      return false;
    }
    return true;
  }

  private isSocketBannedFromRoom(
    att: Pick<SandstormSocketAttachment, 'userId' | 'visitorId'>,
  ): boolean {
    if (att.userId && this.bannedKeys.has(`u:${att.userId}`)) return true;
    if (att.visitorId && this.bannedKeys.has(`v:${att.visitorId}`)) return true;
    return false;
  }

  private addRoomBan(
    targetAtt: Pick<SandstormSocketAttachment, 'userId' | 'visitorId'>,
    hostVisitorId: string,
    reason: string,
  ): void {
    const now = Date.now();
    const keys: string[] = [];
    if (targetAtt.userId) keys.push(`u:${targetAtt.userId}`);
    if (targetAtt.visitorId && targetAtt.visitorId !== hostVisitorId) {
      keys.push(`v:${targetAtt.visitorId}`);
    }
    for (const key of keys) {
      this.bannedKeys.add(key);
      this.ctx.storage.sql.exec(
        'INSERT OR REPLACE INTO sandstorm_bans (ban_key, reason, banned_at) VALUES (?, ?, ?)',
        key,
        reason,
        now,
      );
    }
  }

  private checkChatRateLimit(
    pid: number,
    now = Date.now(),
  ): { allowed: boolean; shouldWarn: boolean } {
    const cutoff = now - CHAT_RATE_WINDOW_MS;
    const entry = this.chatRateLimits.get(pid);
    if (!entry) {
      this.chatRateLimits.set(pid, { timestamps: [now], warnedAt: 0 });
      return { allowed: true, shouldWarn: false };
    }
    const kept = entry.timestamps.filter((t) => t > cutoff);
    if (kept.length >= CHAT_RATE_MAX_MSGS) {
      entry.timestamps = kept;
      const shouldWarn = now - entry.warnedAt >= CHAT_RATE_WINDOW_MS;
      if (shouldWarn) entry.warnedAt = now;
      return { allowed: false, shouldWarn };
    }
    kept.push(now);
    entry.timestamps = kept;
    return { allowed: true, shouldWarn: false };
  }

  private checkVrtcRateLimit(pid: number, now = Date.now()): boolean {
    const cutoff = now - VRTC_RATE_WINDOW_MS;
    const existing = this.vrtcRateLimits.get(pid);
    if (!existing) {
      this.vrtcRateLimits.set(pid, [now]);
      return true;
    }
    let keepFrom = 0;
    while (keepFrom < existing.length && existing[keepFrom]! <= cutoff) {
      keepFrom += 1;
    }
    const kept = keepFrom > 0 ? existing.slice(keepFrom) : existing;
    if (kept.length >= VRTC_RATE_MAX_MSGS) {
      this.vrtcRateLimits.set(pid, kept);
      return false;
    }
    kept.push(now);
    this.vrtcRateLimits.set(pid, kept);
    return true;
  }

  private recordSandstormParticipant(
    pid: number,
    userId: string,
    displayName: string,
    rankId: string,
  ): void {
    if (!userId) return;
    this.ctx.storage.sql.exec(
      'INSERT OR REPLACE INTO sandstorm_participants (pid, user_id, display_name, rank_id) VALUES (?, ?, ?, ?)',
      pid,
      userId,
      displayName,
      rankId || 'private',
    );
  }

  private listSandstormParticipants(): Array<{
    pid: number;
    userId: string;
    displayName: string;
    rankId: string;
  }> {
    return this.ctx.storage.sql
      .exec<{ pid: number; user_id: string; display_name: string; rank_id: string }>(
        "SELECT pid, user_id, display_name, rank_id FROM sandstorm_participants WHERE user_id != '' ORDER BY pid ASC",
      )
      .toArray()
      .map((r) => ({
        pid: Number(r.pid),
        userId: r.user_id,
        displayName: r.display_name,
        rankId: r.rank_id || 'private',
      }));
  }

  private ensureTurnToken(): string {
    if (!this.turnToken) {
      this.turnToken = crypto.randomUUID().replace(/-/g, '');
      this.saveSandstormStateToSqlite();
    }
    return this.turnToken;
  }

  private loadStateFromSqlite(): void {
    const rows = this.ctx.storage.sql
      .exec<{
        code: string;
        name: string;
        host_name: string;
        host_user_id?: string;
        host_rank_id?: string;
        host_avatar?: string;
        mode: string;
        map_id?: string;
        mutators_json?: string;
        is_public: number;
        max_humans: number;
        bot_count: number;
        bot_difficulty: string;
        rounds_to_win: number;
        target_kills: number;
        is_ranked_standard?: number;
        preset_id?: string;
        coop_mode?: number;
        weather_preset?: string;
        password_hash?: string;
        locked?: number;
        region?: string;
        rules_json?: string;
        created_at: string;
        expires_at: number;
      }>('SELECT * FROM room_meta WHERE id = 1')
      .toArray();

    const row = rows[0];
    if (!row) {
      this.meta = null;
      this.sandstormPhase = 'lobby';
      this.archiveToken = '';
      this.turnToken = '';
      this.lastArchiveAt = 0;
      this.lastArchiveMatchId = '';
      this.scoreRed = 0;
      this.scoreBlue = 0;
      this.brokenDestructibles.clear();
      this.coopCheckpoints.clear();
      this.zombieState = createEmptyZombieState();
      this.bannedKeys.clear();
      this.hostGraceUntil = 0;
      this.hostGraceWasLive = false;
      this.deferredLobbySyncAt = 0;
      this.pendingLobbyD1Sync = false;
      return;
    }

    const parsedMutators = parseMutatorsJson(row.mutators_json);
    const parsedPresetId = typeof row.preset_id === 'string' ? row.preset_id.trim().slice(0, 64) : '';
    const parsedCoopMode = Number(row.coop_mode) === 1;
    const parsedMode = normalizeArenaMode(row.mode);
    const parsedRules = parseRoomExtendedRulesJson(row.rules_json);
    const defaultStandard =
      !parsedPresetId &&
      !parsedCoopMode &&
      parsedMutators.length === 0 &&
      !parsedRules.sameLoadout &&
      !parsedRules.extendedKits &&
      !parsedRules.infiniteNades &&
      !isV9ModeId(parsedMode);
    const parsedRankedStandard =
      row.is_ranked_standard === undefined || row.is_ranked_standard === null
        ? defaultStandard
        : Number(row.is_ranked_standard) === 1 && defaultStandard;

    const parsedMapId = normalizeArenaMapId(row.map_id);
    this.meta = {
      code: row.code,
      name: row.name,
      hostName: row.host_name,
      hostUserId: typeof row.host_user_id === 'string' ? row.host_user_id : '',
      hostRankId: typeof row.host_rank_id === 'string' && row.host_rank_id ? row.host_rank_id : 'private',
      hostAvatar: typeof row.host_avatar === 'string' && row.host_avatar ? row.host_avatar : 'orbit',
      mode: parsedMode,
      mapId: parsedMapId,
      mutators: parsedMutators,
      isPublic: Number(row.is_public) === 1,
      maxHumans: Math.max(2, Math.min(MAX_ROOM_HUMANS, Number(row.max_humans) || MAX_ROOM_HUMANS)),
      botCount: Math.max(0, Math.min(10, Number(row.bot_count) || 0)),
      botDifficulty:
        row.bot_difficulty === 'rookie' || row.bot_difficulty === 'commander'
          ? row.bot_difficulty
          : 'veteran',
      roundsToWin: Math.max(1, Math.min(MAX_ROUNDS_TO_WIN, Number(row.rounds_to_win) || 5)),
      targetKills: Math.max(1, Math.min(50, Number(row.target_kills) || 25)),
      isRankedStandard: parsedRankedStandard,
      presetId: parsedPresetId,
      coopMode: parsedCoopMode,
      weatherPreset: isSandstormWeatherLocked(parsedMode, parsedMapId, parsedRankedStandard)
        ? 'default'
        : normalizeSandstormWeatherPreset(row.weather_preset),
      passwordHash: typeof row.password_hash === 'string' ? row.password_hash : '',
      locked: Number(row.locked) === 1,
      region: normalizeArenaRegion(row.region),
      rules: parsedRules,
      createdAt: row.created_at,
      expiresAt: Number(row.expires_at),
    };

    this.bannedKeys.clear();
    try {
      const banRows = this.ctx.storage.sql
        .exec<{ ban_key: string }>('SELECT ban_key FROM sandstorm_bans')
        .toArray();
      for (const b of banRows) {
        if (typeof b.ban_key === 'string' && b.ban_key) {
          this.bannedKeys.add(b.ban_key);
        }
      }
    } catch {
      /* ignore */
    }

    const stateRows = this.ctx.storage.sql
      .exec<{
        phase: string;
        archive_token: string;
        turn_token?: string;
        last_archive_at: number;
        last_archive_match_id?: string;
        score_red?: number;
        score_blue?: number;
        broken_destructibles_json?: string;
        coop_cp_json?: string;
        zombie_state_json?: string;
        host_grace_until?: number;
        host_grace_was_live?: number;
        deferred_lobby_sync_at?: number;
        idle_reclaim_at?: number;
      }>(
        'SELECT phase, archive_token, turn_token, last_archive_at, last_archive_match_id, score_red, score_blue, broken_destructibles_json, coop_cp_json, zombie_state_json, host_grace_until, host_grace_was_live, deferred_lobby_sync_at, idle_reclaim_at FROM sandstorm_state WHERE id = 1',
      )
      .toArray();
    const state = stateRows[0];
    if (state) {
      this.sandstormPhase = normalizeSandstormPhase(state.phase);
      this.archiveToken = typeof state.archive_token === 'string' ? state.archive_token : '';
      this.turnToken = typeof state.turn_token === 'string' ? state.turn_token : '';
      this.lastArchiveAt = Math.max(0, Number(state.last_archive_at) || 0);
      this.lastArchiveMatchId =
        typeof state.last_archive_match_id === 'string' ? state.last_archive_match_id : '';
      this.scoreRed = Math.max(0, Math.trunc(Number(state.score_red) || 0));
      this.scoreBlue = Math.max(0, Math.trunc(Number(state.score_blue) || 0));
      this.brokenDestructibles = parseBrokenDestructiblesJson(state.broken_destructibles_json);
      this.coopCheckpoints = parseCoopCheckpointsJson(state.coop_cp_json);
      this.zombieState = parseZombieStateJson(state.zombie_state_json);
      this.hostGraceUntil = Math.max(0, Math.trunc(Number(state.host_grace_until) || 0));
      this.hostGraceWasLive = Number(state.host_grace_was_live) === 1;
      this.deferredLobbySyncAt = Math.max(0, Math.trunc(Number(state.deferred_lobby_sync_at) || 0));
      this.idleReclaimAt = Math.max(0, Math.trunc(Number(state.idle_reclaim_at) || 0));
      this.pendingLobbyD1Sync = this.deferredLobbySyncAt > 0;
    } else {
      this.sandstormPhase = 'lobby';
      this.archiveToken = '';
      this.turnToken = '';
      this.lastArchiveAt = 0;
      this.lastArchiveMatchId = '';
      this.scoreRed = 0;
      this.scoreBlue = 0;
      this.brokenDestructibles.clear();
      this.coopCheckpoints.clear();
      this.zombieState = createEmptyZombieState();
      this.hostGraceUntil = 0;
      this.hostGraceWasLive = false;
      this.deferredLobbySyncAt = 0;
      this.idleReclaimAt = 0;
      this.pendingLobbyD1Sync = false;
    }
  }

  private saveMetaToSqlite(): void {
    if (!this.meta) return;
    this.ctx.storage.sql.exec(
      `INSERT OR REPLACE INTO room_meta (
         id, code, name, host_name, host_user_id, host_rank_id, host_avatar, mode, map_id, mutators_json, is_public, max_humans, bot_count,
         bot_difficulty, rounds_to_win, target_kills, is_ranked_standard, preset_id, coop_mode, weather_preset, password_hash, locked, region, rules_json, created_at, expires_at
       ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      this.meta.code,
      this.meta.name,
      this.meta.hostName,
      this.meta.hostUserId || '',
      this.meta.hostRankId || 'private',
      this.meta.hostAvatar || 'orbit',
      this.meta.mode,
      this.meta.mapId,
      JSON.stringify(this.meta.mutators ?? []),
      this.meta.isPublic ? 1 : 0,
      this.meta.maxHumans,
      this.meta.botCount,
      this.meta.botDifficulty,
      this.meta.roundsToWin,
      this.meta.targetKills,
      this.meta.isRankedStandard ? 1 : 0,
      this.meta.presetId || '',
      this.meta.coopMode ? 1 : 0,
      this.meta.weatherPreset || 'default',
      this.meta.passwordHash || '',
      this.meta.locked ? 1 : 0,
      this.meta.region || 'apac',
      JSON.stringify(this.meta.rules ?? {}),
      this.meta.createdAt,
      this.meta.expiresAt,
    );
  }

  private saveSandstormStateToSqlite(): void {
    this.stateFlushDueAt = 0;
    this.lastHotStateWriteAt = Date.now();
    this.ctx.storage.sql.exec(
      `INSERT INTO sandstorm_state (
         id, next_pid, phase, archive_token, turn_token, last_archive_at, last_archive_match_id, score_red, score_blue, broken_destructibles_json, coop_cp_json, zombie_state_json, host_grace_until, host_grace_was_live, deferred_lobby_sync_at, idle_reclaim_at
       ) VALUES (1, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         phase = excluded.phase,
         archive_token = excluded.archive_token,
         turn_token = excluded.turn_token,
         last_archive_at = excluded.last_archive_at,
         last_archive_match_id = excluded.last_archive_match_id,
         score_red = excluded.score_red,
         score_blue = excluded.score_blue,
         broken_destructibles_json = excluded.broken_destructibles_json,
         coop_cp_json = excluded.coop_cp_json,
         zombie_state_json = excluded.zombie_state_json,
         host_grace_until = excluded.host_grace_until,
         host_grace_was_live = excluded.host_grace_was_live,
         deferred_lobby_sync_at = excluded.deferred_lobby_sync_at,
         idle_reclaim_at = excluded.idle_reclaim_at`,
      this.sandstormPhase,
      this.archiveToken,
      this.turnToken,
      this.lastArchiveAt,
      this.lastArchiveMatchId,
      this.scoreRed,
      this.scoreBlue,
      serializeBrokenDestructiblesMap(this.brokenDestructibles),
      this.serializeCoopCheckpoints(),
      JSON.stringify(this.zombieState),
      this.hostGraceUntil,
      this.hostGraceWasLive ? 1 : 0,
      this.deferredLobbySyncAt,
      this.idleReclaimAt,
    );
  }

  private deserializeSocketAttachment(ws: WebSocket): SandstormSocketAttachment | null {
    try {
      const att = ws.deserializeAttachment();
      return isSandstormAttachment(att) ? att : null;
    } catch {
      return null;
    }
  }

  private ensureSocketCache(): void {
    if (this.socketCacheHydrated) return;
    this.socketAttachments.clear();
    this.guestsByPid.clear();
    this.p2pPids.clear();
    this.hostWs = null;
    const tagged = this.ctx.getWebSockets('sandstorm');
    const rawList = tagged.length > 0 ? tagged : this.ctx.getWebSockets();
    for (const ws of rawList) {
      if (!isOpenSocket(ws)) continue;
      const att = this.deserializeSocketAttachment(ws);
      if (!att) continue;
      this.socketAttachments.set(ws, att);
      if (att.role === 'host') {
        this.hostWs = ws;
      } else if (att.role === 'guest' || att.role === 'spec') {
        this.guestsByPid.set(att.pid, ws);
        if (att.role === 'guest' && att.p2p === true) {
          this.p2pPids.add(att.pid);
        }
      }
    }
    this.socketCacheHydrated = true;
  }

  private setSocketAttachment(ws: WebSocket, att: SandstormSocketAttachment): void {
    this.ensureSocketCache();
    const prev = this.socketAttachments.get(ws);
    if (prev) {
      if (this.hostWs === ws) this.hostWs = null;
      if (this.guestsByPid.get(prev.pid) === ws) this.guestsByPid.delete(prev.pid);
    }
    ws.serializeAttachment(att);
    this.socketAttachments.set(ws, att);
    if (att.role === 'host') {
      this.hostWs = ws;
    } else if (att.role === 'guest' || att.role === 'spec') {
      this.guestsByPid.set(att.pid, ws);
    }
  }

  private evictSocket(ws: WebSocket): void {
    const prev = this.socketAttachments.get(ws);
    this.socketAttachments.delete(ws);
    if (this.hostWs === ws) this.hostWs = null;
    if (prev && this.guestsByPid.get(prev.pid) === ws) {
      this.guestsByPid.delete(prev.pid);
    }
  }

  private clearSocketCache(): void {
    this.socketAttachments.clear();
    this.guestsByPid.clear();
    this.hostWs = null;
    this.socketCacheHydrated = true;
  }

  private readAttachment(ws: WebSocket): SandstormSocketAttachment | null {
    this.ensureSocketCache();
    const cached = this.socketAttachments.get(ws);
    if (cached) return cached;
    const att = this.deserializeSocketAttachment(ws);
    if (att && isOpenSocket(ws)) {
      this.socketAttachments.set(ws, att);
      if (att.role === 'host') this.hostWs = ws;
      else if (att.role === 'guest' || att.role === 'spec') this.guestsByPid.set(att.pid, ws);
    }
    return att;
  }

  private getOpenSandstormSockets(): WebSocket[] {
    this.ensureSocketCache();
    const open: WebSocket[] = [];
    for (const [ws] of this.socketAttachments) {
      if (isOpenSocket(ws)) {
        open.push(ws);
      } else {
        this.evictSocket(ws);
      }
    }
    return open;
  }

  private buildSandstormLobbySummary(excludeWs?: WebSocket): ArenaLobbySummaryV65 | null {
    if (!this.meta) return null;
    let humanCount = 0;
    let hostName = this.meta.hostName;
    for (const ws of this.getOpenSandstormSockets()) {
      if (excludeWs && ws === excludeWs) continue;
      const att = this.readAttachment(ws);
      if (!att) continue;
      if (att.role === 'host' || att.role === 'guest') {
        humanCount += 1;
        if (att.role === 'host') hostName = att.name;
      }
    }

    return {
      code: this.meta.code,
      name: this.meta.name,
      hostName,
      mode: this.meta.mode,
      mapId: this.meta.mapId,
      isPublic: this.meta.isPublic,
      phase: humanCount === 0 ? 'lobby' : this.sandstormPhase,
      humanCount,
      maxHumans: this.meta.maxHumans,
      botCount: this.meta.botCount,
      botDifficulty: this.meta.botDifficulty,
      roundsToWin: this.meta.roundsToWin,
      targetKills: this.meta.targetKills,
      scoreRed: humanCount === 0 ? 0 : this.scoreRed,
      scoreBlue: humanCount === 0 ? 0 : this.scoreBlue,
      ...(this.meta.mutators.length > 0 ? { mutators: [...this.meta.mutators] } : {}),
      isRankedStandard: this.meta.isRankedStandard,
      presetId: this.meta.presetId,
      coopMode: this.meta.coopMode,
      hasPassword: Boolean(this.meta.passwordHash),
      locked: this.meta.locked,
      region: this.meta.region,
      ...this.meta.rules,
      ...(this.meta.weatherPreset ? { weatherPreset: this.meta.weatherPreset } : {}),
      createdAt: this.meta.createdAt,
      updatedAt: new Date().toISOString(),
    } as ArenaLobbySummaryV65 & { weatherPreset?: SandstormWeatherPreset };
  }

  private clearDeferredLobbySync(): void {
    this.deferredLobbySyncAt = 0;
    this.pendingLobbyD1Sync = false;
  }

  private extendActiveRoomTtl(now = Date.now()): boolean {
    if (!this.meta) return false;
    const parsedCreated = Date.parse(this.meta.createdAt);
    const createdAtMs = Number.isFinite(parsedCreated) ? parsedCreated : now;
    const hardCeiling = createdAtMs + ROOM_HARD_MAX_TTL_MS;
    if (now >= hardCeiling) return false;
    const nextExpires = Math.min(hardCeiling, now + ROOM_MAX_TTL_MS);
    if (nextExpires <= this.meta.expiresAt) return false;
    this.meta.expiresAt = nextExpires;
    this.saveMetaToSqlite();
    return true;
  }

  private clearIdleReclaim(): boolean {
    if (this.idleReclaimAt === 0) return false;
    this.idleReclaimAt = 0;
    return true;
  }

  private armIdleReclaim(now = Date.now()): number {
    const target = this.meta
      ? Math.min(this.meta.expiresAt, now + EMPTY_ROOM_IDLE_MS)
      : now + EMPTY_ROOM_IDLE_MS;
    this.idleReclaimAt = target;
    return target;
  }

  private getActiveHumanSockets(): WebSocket[] {
    return this.getOpenSandstormSockets().filter((ws) => {
      const att = this.readAttachment(ws);
      return Boolean(att && (att.role === 'host' || att.role === 'guest'));
    });
  }

  private async scheduleNextAlarm(overrideMinMs?: number): Promise<void> {
    if (!this.meta) return;
    const now = Date.now();
    let nextAlarm = this.meta.expiresAt;
    if (this.hostGraceUntil > 0 && this.hostGraceUntil < nextAlarm) {
      nextAlarm = this.hostGraceUntil;
    }
    if (this.deferredLobbySyncAt > 0 && this.deferredLobbySyncAt < nextAlarm) {
      nextAlarm = this.deferredLobbySyncAt;
    }
    if (this.idleReclaimAt > 0 && this.idleReclaimAt < nextAlarm) {
      nextAlarm = this.idleReclaimAt;
    }
    if (this.stateFlushDueAt > 0 && this.stateFlushDueAt < nextAlarm) {
      nextAlarm = this.stateFlushDueAt;
    }
    if (overrideMinMs !== undefined && overrideMinMs > 0 && overrideMinMs < nextAlarm) {
      nextAlarm = overrideMinMs;
    }
    await this.ctx.storage.setAlarm(Math.max(now + 20, nextAlarm));
  }

  private scheduleDeferredLobbySync(delayMs: number): void {
    this.pendingLobbyD1Sync = true;
    const waitMs = Math.max(50, Math.min(LOBBY_D1_SYNC_COOLDOWN_MS, Math.ceil(delayMs)));
    const dueAt = Date.now() + waitMs;
    if (this.deferredLobbySyncAt > 0 && this.deferredLobbySyncAt <= dueAt) return;
    this.deferredLobbySyncAt = dueAt;
    this.saveSandstormStateToSqlite();
    this.ctx.waitUntil(this.scheduleNextAlarm().catch(() => {}));
  }

  private async syncSandstormLobbyToD1(excludeWs?: WebSocket): Promise<void> {
    const hadDeferred = this.deferredLobbySyncAt > 0;
    this.clearDeferredLobbySync();
    if (hadDeferred && this.meta) {
      this.saveSandstormStateToSqlite();
    }
    const summary = this.buildSandstormLobbySummary(excludeWs);
    if (!summary) return;
    const activeUserIds: string[] = [];
    for (const ws of this.getOpenSandstormSockets()) {
      if (excludeWs && ws === excludeWs) continue;
      const att = this.readAttachment(ws);
      if (att && (att.role === 'host' || att.role === 'guest') && att.userId) {
        if (!activeUserIds.includes(att.userId)) activeUserIds.push(att.userId);
      }
    }
    try {
      await syncArenaLobbyRow(this.env.DB, summary, {
        hostUserId: this.meta?.hostUserId || '',
        activeUserIds,
      });
    } catch {
      /* Avoid interrupting live relay on transient D1 error */
    }
  }

  private sendRawText(ws: WebSocket, payload: string): void {
    if (!isOpenSocket(ws)) {
      this.evictSocket(ws);
      return;
    }
    try {
      ws.send(payload);
    } catch {
      this.evictSocket(ws);
    }
  }

  private sendRawBinary(ws: WebSocket, payload: Uint8Array): void {
    if (!isOpenSocket(ws)) {
      this.evictSocket(ws);
      return;
    }
    try {
      const ab =
        payload.byteOffset === 0 && payload.byteLength === payload.buffer.byteLength
          ? payload.buffer
          : payload.slice().buffer;
      ws.send(ab);
    } catch {
      this.evictSocket(ws);
    }
  }

  private sendSandstormSys(ws: WebSocket, obj: Record<string, unknown>): void {
    this.sendRawText(ws, '0|' + JSON.stringify(obj));
  }

  private async destroyRoom(reason = '房间已关闭', codeOverride?: number): Promise<void> {
    this.ensureSqliteInitialized();
    this.clearDeferredLobbySync();
    const code = this.meta?.code ?? null;
    const closeCode = codeOverride ?? 4001;
    for (const ws of this.ctx.getWebSockets()) {
      if (isOpenSocket(ws)) {
        this.sendSandstormSys(ws, { t: 'error', code: 'room_closed', msg: reason });
      }
      try {
        ws.close(closeCode, reason);
      } catch {
        /* Already closed */
      }
    }
    this.clearSocketCache();
    this.p2pPids.clear();
    this.rateLimits.clear();
    this.chatRateLimits.clear();
    this.vrtcRateLimits.clear();
    this.bannedKeys.clear();
    this.meta = null;
    this.sandstormPhase = 'lobby';
    this.archiveToken = '';
    this.turnToken = '';
    this.lastArchiveAt = 0;
    this.lastArchiveMatchId = '';
    this.lastLobbyOptsSyncAt = 0;
    this.lastScoreSyncAt = 0;
    this.phaseSyncTimestamps = [];
    this.scoreRed = 0;
    this.scoreBlue = 0;
    this.brokenDestructibles.clear();
    this.coopCheckpoints.clear();
    this.zombieState = createEmptyZombieState();
    this.hostGraceUntil = 0;
    this.hostGraceWasLive = false;
    this.deferredLobbySyncAt = 0;
    this.idleReclaimAt = 0;
    this.stateFlushDueAt = 0;
    if (code) {
      this.logArenaEvent('info', `房间关闭并回收：${reason}`, { code, reason });
    }
    try {
      this.ctx.storage.sql.exec('DELETE FROM room_meta');
      this.ctx.storage.sql.exec('DELETE FROM sandstorm_state');
      this.ctx.storage.sql.exec('DELETE FROM sandstorm_reconnect');
      this.ctx.storage.sql.exec('DELETE FROM sandstorm_participants');
      this.ctx.storage.sql.exec('DELETE FROM sandstorm_bans');
      await this.ctx.storage.deleteAlarm();
    } catch {
      /* Ignore cleanup error */
    }
    if (code) {
      try {
        await deleteArenaLobbyRow(this.env.DB, code);
      } catch {
        /* Ignore D1 cleanup error */
      }
    }
  }

  private checkRateLimit(
    key: string,
    maxPerSec: number,
  ): { allowed: boolean; shouldWarn: boolean } {
    const now = Date.now();
    const bucket = this.rateLimits.get(key);
    if (!bucket || now - bucket.windowStart >= 1000) {
      this.rateLimits.set(key, { windowStart: now, count: 1, warned: false });
      return { allowed: true, shouldWarn: false };
    }
    bucket.count += 1;
    if (bucket.count > maxPerSec) {
      const shouldWarn = !bucket.warned;
      bucket.warned = true;
      return { allowed: false, shouldWarn };
    }
    return { allowed: true, shouldWarn: false };
  }

  async alarm(): Promise<void> {
    this.ensureSqliteInitialized();
    if (!this.meta) {
      this.loadStateFromSqlite();
    }
    const now = Date.now();
    if (this.stateFlushDueAt > 0) {
      this.saveSandstormStateToSqlite();
    }
    if (!this.meta) {
      await this.destroyRoom('房间超时自动回收', 1000);
      return;
    }

    let activeHumans = this.getActiveHumanSockets();
    if (now >= this.meta.expiresAt) {
      // Rolling TTL: active rooms renew up to the 6-hour hard ceiling instead of hard-kicking players at 30m
      if (activeHumans.length > 0 && this.extendActiveRoomTtl(now)) {
        if (this.clearIdleReclaim()) {
          this.saveSandstormStateToSqlite();
        }
        await this.syncSandstormLobbyToD1();
      } else {
        await this.destroyRoom('房间超时自动回收', 1000);
        return;
      }
    }

    let justExpiredHostGrace = false;
    if (this.hostGraceUntil > 0 && now >= this.hostGraceUntil) {
      justExpiredHostGrace = true;
      await this.finalizeHostDeparture(this.getOpenSandstormSockets(), undefined, true);
    }

    if (this.deferredLobbySyncAt > 0 && now >= this.deferredLobbySyncAt) {
      this.deferredLobbySyncAt = 0;
      this.pendingLobbyD1Sync = false;
      this.lastLobbyOptsSyncAt = now;
      this.lastScoreSyncAt = now;
      this.saveSandstormStateToSqlite();
      await this.syncSandstormLobbyToD1();
    }

    activeHumans = this.getActiveHumanSockets();
    const hostGraceActive = this.hostGraceUntil > now;
    if (activeHumans.length > 0) {
      if (this.clearIdleReclaim()) {
        this.saveSandstormStateToSqlite();
      }
      await this.scheduleNextAlarm();
      return;
    }
    if (!hostGraceActive) {
      if (justExpiredHostGrace || this.idleReclaimAt === 0) {
        this.armIdleReclaim(now);
        this.saveSandstormStateToSqlite();
        await this.scheduleNextAlarm();
        return;
      }
      if (now < this.idleReclaimAt) {
        await this.scheduleNextAlarm();
        return;
      }
      await this.destroyRoom('房间超时自动回收', 1000);
      return;
    }
    await this.scheduleNextAlarm();
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    // Lightweight zero-SQLite health probe for admin status checks
    if (request.method === 'GET' && url.pathname === '/ping') {
      return Response.json({ ok: true });
    }

    this.ensureSqliteInitialized();

    if (request.method === 'POST' && url.pathname === '/init') {
      const now = Date.now();
      if (!this.meta) {
        this.loadStateFromSqlite();
      }
      if (this.meta && now < this.meta.expiresAt) {
        return Response.json({ error: '房间码已存在' }, { status: 409 });
      }

      const payload = (await request.json().catch(() => null)) as InitRoomPayload | null;
      if (!payload || typeof payload.code !== 'string') {
        return Response.json({ error: '无效的房间初始化参数' }, { status: 400 });
      }

      const createdAt = new Date(now).toISOString();
      const expiresAt = now + ROOM_MAX_TTL_MS;
      const mutators = sanitizeSandstormMutators(payload.mutators);
      const presetId = typeof payload.presetId === 'string' ? payload.presetId.trim().slice(0, 64) : '';
      const coopMode = Boolean(payload.coopMode);
      const normalizedMode = normalizeArenaMode(payload.mode);
      const extendedKits = Boolean(payload.extendedKits);
      const infiniteNades = Boolean(payload.infiniteNades);
      const sniperErr = validateSniperDuelRoom(normalizedMode, payload.sniperDuel, payload.mutators);
      if (sniperErr) return Response.json({ error: sniperErr }, { status: 400 });
      const kitError = sameLoadoutError(payload.sameLoadout, payload.kitVersion, payload.mode, payload.mutators, {
        extendedKits,
        infiniteNades,
      });
      if (kitError) return Response.json({ error: kitError }, { status: 400 });
      const computedStandard =
        !payload.sameLoadout &&
        !extendedKits &&
        !infiniteNades &&
        !isV9ModeId(normalizedMode) &&
        !presetId &&
        !coopMode &&
        mutators.length === 0;
      const isRankedStandard = payload.isRankedStandard === false ? false : computedStandard;
      const normalizedMapId = normalizeArenaMapId(payload.mapId);
      const requestedWeather = normalizeSandstormWeatherPreset(payload.weatherPreset);
      // F08 + AGENTS.md: 标准排位竞技房及深空轨道图严格锁定为地图默认气候（default），非竞技与自定义房允许同步 6 套预设
      const weatherPreset: SandstormWeatherPreset = isSandstormWeatherLocked(
        normalizedMode,
        normalizedMapId,
        isRankedStandard,
      )
        ? 'default'
        : requestedWeather;
      const normalizedCode = payload.code.toUpperCase();
      let passwordHash =
        typeof payload.passwordHash === 'string' && /^[a-f0-9]{64}$/i.test(payload.passwordHash.trim())
          ? payload.passwordHash.trim().toLowerCase()
          : '';
      if (!passwordHash && typeof payload.password === 'string' && payload.password.length >= 4 && payload.password.length <= 16) {
        passwordHash = await hashRoomPassword(normalizedCode, payload.password);
      }
      const locked = Boolean(payload.locked);
      const region = normalizeArenaRegion(payload.region);
      const rules = sanitizeRoomExtendedRules(payload);
      if (normalizedMode === 'sniper_duel') {
        rules.sniperDuel = sanitizeSniperDuelRules(payload.sniperDuel);
      } else {
        delete rules.sniperDuel;
      }
      if (rules.infiniteNades) {
        rules.maxActiveNades = rules.maxActiveNades ?? SANDSTORM_MAX_ACTIVE_NADES;
      }
      const computedRuleTags = computeRoomActiveRuleTags({
        mode: normalizedMode,
        sniperDuel: rules.sniperDuel,
        sameLoadout: Boolean(rules.sameLoadout),
        extendedKits: Boolean(rules.extendedKits),
        infiniteNades: Boolean(rules.infiniteNades),
        maxActiveNades: rules.maxActiveNades,
      });
      if (computedRuleTags.length > 0) {
        rules.activeRuleTags = computedRuleTags;
      }

      this.meta = {
        code: normalizedCode,
        name: sanitizeRoomName(payload.name),
        hostName: sanitizeArenaPlayerName(payload.hostName),
        hostUserId: typeof payload.hostUserId === 'string' ? payload.hostUserId.trim().slice(0, 64) : '',
        hostRankId: typeof payload.hostRankId === 'string' && payload.hostRankId ? payload.hostRankId.trim().slice(0, 32) : 'private',
        hostAvatar: typeof payload.hostAvatar === 'string' && payload.hostAvatar ? payload.hostAvatar.trim().slice(0, 24) : 'orbit',
        mode: normalizedMode,
        mapId: normalizedMapId,
        mutators,
        isPublic: Boolean(payload.isPublic),
        maxHumans: Math.max(
          2,
          Math.min(MAX_ROOM_HUMANS, Math.round(payload.maxHumans || MAX_ROOM_HUMANS)),
        ),
        botCount: Math.max(0, Math.min(10, Math.round(payload.botCount ?? 4))),
        botDifficulty:
          payload.botDifficulty === 'rookie' || payload.botDifficulty === 'commander'
            ? payload.botDifficulty
            : 'veteran',
        roundsToWin: Math.max(1, Math.min(MAX_ROUNDS_TO_WIN, Math.round(payload.roundsToWin ?? 5))),
        targetKills: Math.max(1, Math.min(50, Math.round(payload.targetKills ?? 25))),
        isRankedStandard,
        presetId,
        coopMode,
        weatherPreset,
        passwordHash,
        locked,
        region,
        rules,
        createdAt,
        expiresAt,
      };
      this.clearDeferredLobbySync();
      this.p2pPids.clear();
      this.bannedKeys.clear();
      this.chatRateLimits.clear();
      this.vrtcRateLimits.clear();
      this.sandstormPhase = 'lobby';
      this.archiveToken = '';
      this.turnToken = crypto.randomUUID().replace(/-/g, '');
      this.lastArchiveAt = 0;
      this.lastArchiveMatchId = '';
      this.lastLobbyOptsSyncAt = 0;
      this.lastScoreSyncAt = 0;
      this.phaseSyncTimestamps = [];
      this.scoreRed = 0;
      this.scoreBlue = 0;
      this.brokenDestructibles.clear();
      this.coopCheckpoints.clear();
      this.zombieState = createEmptyZombieState();
      this.hostGraceUntil = 0;
      this.hostGraceWasLive = false;
      this.deferredLobbySyncAt = 0;
      this.idleReclaimAt = Math.min(expiresAt, now + EMPTY_ROOM_IDLE_MS);
      this.stateFlushDueAt = 0;

      this.saveMetaToSqlite();
      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO sandstorm_state (id, next_pid, phase, archive_token, turn_token, last_archive_at, last_archive_match_id, score_red, score_blue, broken_destructibles_json, coop_cp_json, zombie_state_json, host_grace_until, host_grace_was_live, deferred_lobby_sync_at, idle_reclaim_at) VALUES (1, 1, 'lobby', '', ?, 0, '', 0, 0, '[]', '{}', '{}', 0, 0, 0, ?)",
        this.turnToken,
        this.idleReclaimAt,
      );
      this.ctx.storage.sql.exec('DELETE FROM sandstorm_reconnect');
      this.ctx.storage.sql.exec('DELETE FROM sandstorm_participants');
      this.ctx.storage.sql.exec('DELETE FROM sandstorm_bans');
      // Idle reclaim if creator never joins within 90s; cleared on WS connect
      await this.scheduleNextAlarm();
      await this.syncSandstormLobbyToD1();

      const summary = this.buildSandstormLobbySummary()!;
      return Response.json({ room: summary }, { status: 201 });
    }

    if (request.method === 'GET' && url.pathname === '/status') {
      if (!this.meta) {
        this.loadStateFromSqlite();
      }
      const statusNow = Date.now();
      if (this.meta && statusNow >= this.meta.expiresAt && this.getActiveHumanSockets().length > 0) {
        this.extendActiveRoomTtl(statusNow);
      }
      if (!this.meta || statusNow >= this.meta.expiresAt) {
        return Response.json({ error: '房间不存在或已过期' }, { status: 404 });
      }
      const activeUserIds: string[] = [];
      for (const ws of this.getOpenSandstormSockets()) {
        const a = this.readAttachment(ws);
        if (a && (a.role === 'host' || a.role === 'guest') && a.userId && !activeUserIds.includes(a.userId)) {
          activeUserIds.push(a.userId);
        }
      }
      return Response.json({
        room: this.buildSandstormLobbySummary(),
        hostUserId: this.meta.hostUserId || '',
        activeUserIds,
        hostReconnecting: this.hostGraceUntil > Date.now(),
        brokenDestructibles: this.getFullyBrokenDestructibleIds(),
        breakableStages: this.getBreakableStagesPayload(),
        zombieState: this.zombieState,
        coopCheckpoints: this.meta.coopMode ? [...this.coopCheckpoints.values()] : [],
      });
    }

    if (request.method === 'POST' && url.pathname === '/verify-turn') {
      if (!this.meta || !this.turnToken) {
        this.loadStateFromSqlite();
      }
      if (!this.meta || Date.now() >= this.meta.expiresAt || !this.turnToken) {
        return Response.json({ ok: false, error: '房间不存在或已过期' }, { status: 403 });
      }
      const body = (await request.json().catch(() => null)) as { token?: unknown } | null;
      const providedToken = typeof body?.token === 'string' ? body.token.trim() : '';
      if (!providedToken || !timingSafeEqualText(providedToken, this.turnToken)) {
        return Response.json({ ok: false, error: 'TURN 房间票据无效' }, { status: 403 });
      }
      return Response.json({ ok: true });
    }

    if (request.method === 'POST' && url.pathname === '/verify-archive') {
      if (!this.meta || !this.archiveToken) {
        this.loadStateFromSqlite();
      }
      if (!this.meta || Date.now() >= this.meta.expiresAt || !this.archiveToken) {
        return Response.json({ error: '线上战报校验失败，房间不存在或已过期' }, { status: 403 });
      }

      const body = (await request.json().catch(() => null)) as {
        token?: unknown;
        matchId?: unknown;
      } | null;
      const providedToken = typeof body?.token === 'string' ? body.token : '';
      const providedMatchId =
        typeof body?.matchId === 'string' ? body.matchId.trim().slice(0, 64) : '';
      if (!providedToken || !timingSafeEqualText(providedToken, this.archiveToken)) {
        return Response.json(
          { error: '线上战报校验失败，仅联机房主可提交线上战报' },
          { status: 403 },
        );
      }

      const now = Date.now();
      const isIdempotentRetry =
        Boolean(providedMatchId) && providedMatchId === this.lastArchiveMatchId;
      if (!isIdempotentRetry && this.lastArchiveAt > 0 && now - this.lastArchiveAt < ARCHIVE_COOLDOWN_MS) {
        return Response.json(
          { error: '同一房间战报提交过于频繁，请稍后再试' },
          { status: 429 },
        );
      }

      this.lastArchiveAt = now;
      if (providedMatchId) {
        this.lastArchiveMatchId = providedMatchId;
      }
      this.saveSandstormStateToSqlite();
      const participants = this.listSandstormParticipants();
      return Response.json({
        ok: true,
        hostUserId: this.meta.hostUserId || '',
        participants,
        isRankedStandard: this.meta.isRankedStandard,
        presetId: this.meta.presetId,
        coopMode: this.meta.coopMode,
        mode: this.meta.mode,
        mapId: this.meta.mapId,
        phase: this.sandstormPhase,
        scoreRed: this.scoreRed,
        scoreBlue: this.scoreBlue,
        createdAt: this.meta.createdAt,
      });
    }

    if (request.method === 'POST' && (url.pathname === '/destroy' || url.pathname === '/close')) {
      let reason = '管理员已关闭房间';
      try {
        const body = (await request.json().catch(() => null)) as { reason?: unknown } | null;
        if (typeof body?.reason === 'string' && body.reason.trim()) {
          const cleaned = body.reason.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 80);
          if (cleaned) reason = cleaned;
        }
      } catch {
        /* Use default reason */
      }
      await this.destroyRoom(reason);
      return Response.json({ ok: true });
    }

    if (request.method === 'GET' && url.pathname === '/ws') {
      if ((request.headers.get('upgrade') || '').toLowerCase() !== 'websocket') {
        return Response.json({ error: '需要 WebSocket 升级连接' }, { status: 426 });
      }

      if (!this.meta) {
        this.loadStateFromSqlite();
      }
      if (!this.meta || Date.now() >= this.meta.expiresAt) {
        return Response.json({ error: '房间不存在或已过期' }, { status: 404 });
      }

      // Evict stale unauthenticated pending sockets (>10s) and any previous pending socket from
      // the same user (prevents retry self-lockout), while enforcing global + per-IP pending caps.
      const now = Date.now();
      const wantsSpec = url.searchParams.get('role') === 'spec';
      const userId = (request.headers.get('x-arena-user-id') || '').trim().slice(0, 64);
      const clientIp = (request.headers.get('x-arena-client-ip') || '').trim().slice(0, 64);
      let activeHumanCount = 0;
      let activeSpecCount = 0;
      let pendingCount = 0;
      let pendingForIpCount = 0;
      let userAlreadyActiveInRoom = false;
      const isHostInGrace = Boolean(
        userId && this.hostGraceUntil > now && this.meta.hostUserId === userId,
      );
      for (const existingWs of this.getOpenSandstormSockets()) {
        const existingAtt = this.readAttachment(existingWs);
        if (!existingAtt) continue;
        if (existingAtt.role === 'pending') {
          const isStale = now - existingAtt.connectedAt >= PENDING_HANDSHAKE_TTL_MS;
          const isSameUserRetry = Boolean(userId && existingAtt.userId === userId);
          if (isStale || isSameUserRetry) {
            this.evictSocket(existingWs);
            this.rateLimits.delete(`ss:${existingAtt.pid}`);
            try {
              existingWs.close(1008, isSameUserRetry ? 'superseded_pending' : 'handshake_timeout');
            } catch {
              /* ignore */
            }
          } else {
            pendingCount += 1;
            if (clientIp && existingAtt.clientIp === clientIp) {
              pendingForIpCount += 1;
            }
          }
        } else if (existingAtt.role === 'host' || existingAtt.role === 'guest') {
          activeHumanCount += 1;
          if (userId && existingAtt.userId === userId) {
            userAlreadyActiveInRoom = true;
          }
        } else if (existingAtt.role === 'spec') {
          activeSpecCount += 1;
        }
      }

      if (wantsSpec) {
        if (activeSpecCount >= MAX_ROOM_SPECTATORS) {
          this.logArenaEvent('warn', '观战席位已满，拒绝 WS 升级', { userId, activeSpecCount });
          return Response.json({ error: '观战席位已满' }, { status: 409 });
        }
      } else if (
        activeHumanCount >= this.meta.maxHumans &&
        !userAlreadyActiveInRoom &&
        !isHostInGrace
      ) {
        this.logArenaEvent('warn', '房间人数已满，拒绝 WS 升级', {
          userId,
          activeHumanCount,
          maxHumans: this.meta.maxHumans,
        });
        return Response.json({ error: '房间人数已满（可尝试以观战模式进入）' }, { status: 409 });
      }
      if (pendingCount >= MAX_PENDING_SOCKETS || (clientIp && pendingForIpCount >= MAX_PENDING_PER_IP)) {
        this.logArenaEvent('warn', '待握手连接数超限，拒绝 WS 升级', {
          userId,
          pendingCount,
          pendingForIpCount,
        });
        return Response.json({ error: '正在加入房间的连接过多，请稍后重试' }, { status: 429 });
      }

      const pid = this.allocateSandstormPid();
      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];
      this.ctx.acceptWebSocket(server, ['sandstorm']);

      const trustedDisplayName = request.headers.get('x-arena-display-name') || '';
      const rankId = (request.headers.get('x-arena-rank-id') || 'private').trim().slice(0, 32) || 'private';
      const avatarPreset = (request.headers.get('x-arena-avatar') || 'orbit').trim().slice(0, 24) || 'orbit';
      const resolvedName = trustedDisplayName
        ? sanitizeArenaPlayerName(trustedDisplayName, '火星特勤')
        : sanitizeArenaPlayerName(url.searchParams.get('name'), '玩家');

      const attachment: SandstormSocketAttachment = {
        kind: 'sandstorm',
        pid,
        role: 'pending',
        name: resolvedName,
        visitorId: request.headers.get('x-arena-visitor-id') || '',
        userId,
        rankId,
        avatarPreset,
        connectedAt: now,
        ...(clientIp ? { clientIp } : {}),
      };
      this.setSocketAttachment(server, attachment);

      return new Response(null, { status: 101, webSocket: client });
    }

    return Response.json({ error: 'Not Found' }, { status: 404 });
  }

  private async isUserBannedInD1(userId: string): Promise<boolean> {
    if (!userId) return false;
    try {
      const row = await this.env.DB.prepare('SELECT status FROM users WHERE id = ?')
        .bind(userId)
        .first<{ status?: string }>();
      return row?.status === 'banned';
    } catch {
      return false;
    }
  }

  private rejectBannedSocket(ws: WebSocket, userId: string): void {
    if (userId) {
      try {
        this.ctx.storage.sql.exec('DELETE FROM sandstorm_reconnect WHERE user_id = ?', userId);
      } catch {
        /* ignore */
      }
    }
    this.sendSandstormSys(ws, {
      t: 'error',
      code: 'user_banned',
      msg: '该账号已被停用，无法继续联机',
    });
    try {
      ws.close(1008, 'user_banned');
    } catch {
      /* ignore */
    }
  }

  private handleChatMessage(
    ws: WebSocket,
    att: SandstormSocketAttachment,
    msg: Record<string, unknown>,
  ): void {
    if (att.role !== 'host' && att.role !== 'guest' && att.role !== 'spec') return;
    if (typeof msg.text !== 'string') return;
    const clean = msg.text.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, CHAT_MAX_TEXT_LEN);
    if (!clean) return;
    const rl = this.checkChatRateLimit(att.pid);
    if (!rl.allowed) {
      if (rl.shouldWarn) {
        this.sendSandstormSys(ws, {
          t: 'error',
          code: 'chat_rate_limited',
          msg: '发言过于频繁，请稍后再试',
        });
      }
      return;
    }
    const scope: 'all' | 'team' = msg.scope === 'team' ? 'team' : 'all';
    const team =
      att.role === 'spec'
        ? 'SPEC'
        : msg.team === 'CT' || msg.team === 'T'
          ? msg.team
          : '';
    const payload =
      '0|' +
      JSON.stringify({
        t: 'chat',
        from: att.pid,
        name: att.name,
        role: att.role,
        scope,
        team,
        text: clean,
        ts: Date.now(),
      });
    for (const peerWs of this.getOpenSandstormSockets()) {
      const peerAtt = this.readAttachment(peerWs);
      if (!peerAtt || peerAtt.role === 'pending') continue;
      this.sendRawText(peerWs, payload);
    }
  }

  private handleVrtcSignal(
    ws: WebSocket,
    att: SandstormSocketAttachment,
    msg: Record<string, unknown>,
    rawLen: number,
  ): void {
    if (att.role !== 'host' && att.role !== 'guest') return;
    if (rawLen > VRTC_MAX_PAYLOAD_BYTES) return;
    const kind = msg.k;
    if (kind !== 'off' && kind !== 'ans' && kind !== 'ice' && kind !== 'state') return;
    const targetPid = msg.to;
    if (
      typeof targetPid !== 'number' ||
      !Number.isInteger(targetPid) ||
      targetPid <= 0 ||
      targetPid === att.pid
    ) {
      return;
    }
    if (!this.checkVrtcRateLimit(att.pid)) return;
    this.ensureSocketCache();
    let targetWs: WebSocket | null = null;
    if (this.hostWs && isOpenSocket(this.hostWs)) {
      const hostAtt = this.readAttachment(this.hostWs);
      if (hostAtt && hostAtt.pid === targetPid && hostAtt.role === 'host') {
        targetWs = this.hostWs;
      }
    }
    if (!targetWs) {
      const candidateWs = this.guestsByPid.get(targetPid);
      if (candidateWs && isOpenSocket(candidateWs)) {
        const candidateAtt = this.readAttachment(candidateWs);
        if (candidateAtt && candidateAtt.role === 'guest') {
          targetWs = candidateWs;
        }
      }
    }
    if (!targetWs || targetWs === ws) return;
    const relayed: Record<string, unknown> = {
      ...msg,
      t: 'vrtc',
      to: targetPid,
      from: att.pid,
    };
    this.sendRawText(targetWs, `${att.pid}|${JSON.stringify(relayed)}`);
  }

  private async handleHostKick(
    hostWs: WebSocket,
    hostAtt: SandstormSocketAttachment,
    rawTargetPid: unknown,
  ): Promise<void> {
    if (hostAtt.role !== 'host' || !this.meta) return;
    const targetPid = Number(rawTargetPid);
    if (!Number.isInteger(targetPid) || targetPid <= 0 || targetPid === hostAtt.pid) return;
    this.ensureSocketCache();
    const targetWs = this.guestsByPid.get(targetPid);
    if (!targetWs || targetWs === hostWs) return;
    const targetAtt = this.readAttachment(targetWs);
    if (!targetAtt || targetAtt.role === 'host' || targetAtt.role === 'pending') return;

    const reason = '你已被房主移出房间';
    this.addRoomBan(targetAtt, hostAtt.visitorId, reason);
    try {
      if (targetAtt.userId) {
        this.ctx.storage.sql.exec('DELETE FROM sandstorm_reconnect WHERE user_id = ?', targetAtt.userId);
      }
      if (targetAtt.reconnectToken) {
        this.ctx.storage.sql.exec(
          'DELETE FROM sandstorm_reconnect WHERE token = ?',
          targetAtt.reconnectToken,
        );
      }
    } catch {
      /* ignore */
    }
    this.p2pPids.delete(targetPid);
    this.rateLimits.delete(`ss:${targetPid}`);
    this.chatRateLimits.delete(targetPid);
    this.vrtcRateLimits.delete(targetPid);

    this.sendSandstormSys(targetWs, {
      t: 'kicked',
      code: 'kicked',
      reason,
      msg: reason,
    });
    this.disconnectedSockets.add(targetWs);
    this.evictSocket(targetWs);
    try {
      targetWs.close(4002, 'kicked');
    } catch {
      /* ignore */
    }

    if (targetAtt.role === 'spec') {
      this.sendSandstormSys(hostWs, { t: 'spec_leave', id: targetPid, kicked: true });
    } else {
      this.sendSandstormSys(hostWs, { t: 'leave', id: targetPid, kicked: true });
    }
    this.logArenaEvent('info', '房主移出房间成员', {
      hostPid: hostAtt.pid,
      targetPid,
      targetRole: targetAtt.role,
      targetUserId: targetAtt.userId,
    });
    await this.syncSandstormLobbyToD1(targetWs);
  }

  private async handleHostTransfer(
    hostWs: WebSocket,
    hostAtt: SandstormSocketAttachment,
    rawTargetPid: unknown,
  ): Promise<void> {
    if (hostAtt.role !== 'host' || !this.meta) return;
    const targetPid = Number(rawTargetPid);
    if (!Number.isInteger(targetPid) || targetPid <= 0 || targetPid === hostAtt.pid) return;
    this.ensureSocketCache();
    const targetWs = this.guestsByPid.get(targetPid);
    if (!targetWs || targetWs === hostWs || !isOpenSocket(targetWs)) return;
    const targetAtt = this.readAttachment(targetWs);
    if (!targetAtt || targetAtt.role !== 'guest') return;

    this.p2pPids.clear();
    for (const peerWs of this.getOpenSandstormSockets()) {
      if (peerWs === hostWs || peerWs === targetWs) continue;
      const peerAtt = this.readAttachment(peerWs);
      if (peerAtt && peerAtt.role === 'guest' && peerAtt.p2p) {
        this.setSocketAttachment(peerWs, { ...peerAtt, p2p: false });
      }
    }

    const wasLive = this.sandstormPhase !== 'lobby';
    if (wasLive || this.scoreRed !== 0 || this.scoreBlue !== 0) {
      this.sandstormPhase = 'lobby';
      this.scoreRed = 0;
      this.scoreBlue = 0;
    }
    const oldHostReconnectToken = crypto.randomUUID().replace(/-/g, '').slice(0, 24);
    this.archiveToken = crypto.randomUUID().replace(/-/g, '');
    if (!this.turnToken) {
      this.turnToken = crypto.randomUUID().replace(/-/g, '');
    }
    this.lastArchiveAt = 0;
    this.lastArchiveMatchId = '';
    this.hostGraceUntil = 0;
    this.hostGraceWasLive = false;

    const demotedAtt: SandstormSocketAttachment = {
      ...hostAtt,
      role: 'guest',
      reconnectToken: oldHostReconnectToken,
      p2p: false,
    };
    this.setSocketAttachment(hostWs, demotedAtt);

    const promotedAtt: SandstormSocketAttachment = {
      ...targetAtt,
      role: 'host',
      p2p: false,
    };
    this.setSocketAttachment(targetWs, promotedAtt);

    this.meta.hostName = targetAtt.name;
    this.meta.hostUserId = targetAtt.userId;
    this.meta.hostRankId = targetAtt.rankId;
    this.meta.hostAvatar = targetAtt.avatarPreset;
    this.saveMetaToSqlite();
    this.saveSandstormStateToSqlite();

    const allGuests: Array<{ ws: WebSocket; att: SandstormSocketAttachment }> = [];
    const allSpecs: Array<{ ws: WebSocket; att: SandstormSocketAttachment }> = [];
    for (const peerWs of this.getOpenSandstormSockets()) {
      if (peerWs === targetWs) continue;
      const peerAtt = this.readAttachment(peerWs);
      if (!peerAtt) continue;
      if (peerAtt.role === 'guest') {
        allGuests.push({ ws: peerWs, att: peerAtt });
      } else if (peerAtt.role === 'spec') {
        allSpecs.push({ ws: peerWs, att: peerAtt });
      }
    }

    this.sendSandstormSys(hostWs, {
      t: 'demoted',
      hostId: targetAtt.pid,
      hostName: targetAtt.name,
      hostUserId: targetAtt.userId,
      hostRankId: targetAtt.rankId,
      hostAvatar: targetAtt.avatarPreset,
      verified: Boolean(targetAtt.userId),
      wasLive,
      reconnectToken: oldHostReconnectToken,
      turnToken: this.turnToken,
    });

    this.sendSandstormSys(targetWs, {
      t: 'promoted',
      id: targetAtt.pid,
      code: this.meta.code,
      archiveToken: this.archiveToken,
      turnToken: this.turnToken,
      wasLive,
      manual: true,
      userId: targetAtt.userId,
      rankId: targetAtt.rankId,
      avatarPreset: targetAtt.avatarPreset,
      verified: Boolean(targetAtt.userId),
      mutators: [...this.meta.mutators],
      mode: this.meta.mode,
      mapId: this.meta.mapId,
      isRankedStandard: this.meta.isRankedStandard,
      presetId: this.meta.presetId,
      coopMode: this.meta.coopMode,
      weatherPreset: this.meta.weatherPreset,
      hasPassword: Boolean(this.meta.passwordHash),
      locked: this.meta.locked,
      region: this.meta.region,
      ...this.meta.rules,
      ...(this.meta.coopMode ? { coopCheckpoints: [...this.coopCheckpoints.values()] } : {}),
      brokenDestructibles: this.getFullyBrokenDestructibleIds(),
      breakableStages: this.getBreakableStagesPayload(),
      zombieState: this.zombieState,
      peers: allGuests.map((g) => ({
        id: g.att.pid,
        name: g.att.name,
        userId: g.att.userId,
        rankId: g.att.rankId,
        avatarPreset: g.att.avatarPreset,
        verified: Boolean(g.att.userId),
      })),
    });

    for (const s of allSpecs) {
      this.sendSandstormSys(targetWs, {
        t: 'spec_join',
        id: s.att.pid,
        name: s.att.name,
        userId: s.att.userId,
        rankId: s.att.rankId,
        avatarPreset: s.att.avatarPreset,
        verified: Boolean(s.att.userId),
      });
    }

    for (const g of allGuests) {
      if (g.ws === hostWs) continue;
      this.sendSandstormSys(g.ws, {
        t: 'hostup',
        name: targetAtt.name,
        hostId: targetAtt.pid,
        hostUserId: targetAtt.userId,
        hostRankId: targetAtt.rankId,
        hostAvatar: targetAtt.avatarPreset,
        verified: Boolean(targetAtt.userId),
        wasLive,
        manual: true,
      });
    }
    for (const s of allSpecs) {
      this.sendSandstormSys(s.ws, {
        t: 'hostup',
        name: targetAtt.name,
        hostId: targetAtt.pid,
        hostUserId: targetAtt.userId,
        hostRankId: targetAtt.rankId,
        hostAvatar: targetAtt.avatarPreset,
        verified: Boolean(targetAtt.userId),
        wasLive,
        manual: true,
      });
    }

    this.logArenaEvent('info', '房主手动移交权限', {
      oldHostPid: hostAtt.pid,
      newHostPid: targetAtt.pid,
      newHostUserId: targetAtt.userId,
      wasLive,
    });
    await this.syncSandstormLobbyToD1();
  }

  private async handleHostRoomLock(
    _hostWs: WebSocket,
    hostAtt: SandstormSocketAttachment,
    rawLocked: unknown,
  ): Promise<void> {
    if (hostAtt.role !== 'host' || !this.meta) return;
    const locked = Boolean(rawLocked);
    this.meta.locked = locked;
    this.saveMetaToSqlite();
    const payload = '0|' + JSON.stringify({ t: 'room_lock', locked });
    for (const peerWs of this.getOpenSandstormSockets()) {
      const peerAtt = this.readAttachment(peerWs);
      if (!peerAtt || peerAtt.role === 'pending') continue;
      this.sendRawText(peerWs, payload);
    }
    this.logArenaEvent('info', locked ? '房主已锁定房间' : '房主已解锁房间', {
      hostPid: hostAtt.pid,
      locked,
    });
    await this.syncSandstormLobbyToD1();
  }

  private async handleSwitchRole(
    ws: WebSocket,
    att: SandstormSocketAttachment,
    rawRole: unknown,
  ): Promise<void> {
    if (!this.meta) return;
    if (att.role !== 'guest' && att.role !== 'spec') return;
    const targetRole = rawRole === 'guest' || rawRole === 'spec' ? rawRole : null;
    if (!targetRole) return;
    if (att.role === targetRole) {
      this.sendSandstormSys(ws, { t: 'role_switched', role: targetRole, id: att.pid });
      return;
    }

    const peers = this.getOpenSandstormSockets();
    let currentHumans = 0;
    let currentSpecs = 0;
    let duplicateInTarget = false;
    let hostWs: WebSocket | null = null;
    for (const peerWs of peers) {
      if (peerWs === ws) continue;
      const peerAtt = this.readAttachment(peerWs);
      if (!peerAtt) continue;
      if (peerAtt.role === 'host' || peerAtt.role === 'guest') {
        currentHumans += 1;
        if (peerAtt.role === 'host') hostWs = peerWs;
        if (targetRole === 'guest' && att.userId && peerAtt.userId === att.userId) {
          duplicateInTarget = true;
        }
      } else if (peerAtt.role === 'spec') {
        currentSpecs += 1;
        if (targetRole === 'spec' && att.userId && peerAtt.userId === att.userId) {
          duplicateInTarget = true;
        }
      }
    }

    if (targetRole === 'spec') {
      if (duplicateInTarget) {
        this.sendSandstormSys(ws, {
          t: 'error',
          code: 'switch_role_duplicate',
          msg: '该账号已在观战席位中',
        });
        return;
      }
      if (currentSpecs >= MAX_ROOM_SPECTATORS) {
        this.sendSandstormSys(ws, {
          t: 'error',
          code: 'switch_role_spec_full',
          msg: '观战席位已满，暂无法切换为观战',
        });
        return;
      }
      this.p2pPids.delete(att.pid);
      if (att.reconnectToken) {
        try {
          this.ctx.storage.sql.exec(
            'DELETE FROM sandstorm_reconnect WHERE token = ?',
            att.reconnectToken,
          );
        } catch {
          /* ignore */
        }
      }
      const nextAtt: SandstormSocketAttachment = {
        ...att,
        role: 'spec',
        p2p: false,
      };
      delete nextAtt.reconnectToken;
      this.setSocketAttachment(ws, nextAtt);
      this.sendSandstormSys(ws, { t: 'role_switched', role: 'spec', id: att.pid });
      if (hostWs) {
        this.sendSandstormSys(hostWs, { t: 'leave', id: att.pid });
        this.sendSandstormSys(hostWs, {
          t: 'spec_join',
          id: att.pid,
          name: att.name,
          userId: att.userId,
          rankId: att.rankId,
          avatarPreset: att.avatarPreset,
          verified: Boolean(att.userId),
        });
      }
      if (currentHumans === 0 && !(this.hostGraceUntil > Date.now())) {
        this.armIdleReclaim(Date.now());
        this.saveSandstormStateToSqlite();
        await this.scheduleNextAlarm();
      }
      await this.syncSandstormLobbyToD1();
      return;
    }

    // Switching spec -> guest
    if (this.meta.locked) {
      this.sendSandstormSys(ws, {
        t: 'error',
        code: 'switch_role_locked',
        msg: '房主已锁定房间，暂不允许切换为参战',
      });
      return;
    }
    if (duplicateInTarget) {
      this.sendSandstormSys(ws, {
        t: 'error',
        code: 'switch_role_duplicate',
        msg: '该账号已在玩家席位中',
      });
      return;
    }
    if (currentHumans >= this.meta.maxHumans) {
      this.sendSandstormSys(ws, {
        t: 'error',
        code: 'switch_role_full',
        msg: '房间玩家席位已满，暂无法切换为参战',
      });
      return;
    }

    const reconnectToken = crypto.randomUUID().replace(/-/g, '').slice(0, 24);
    const turnToken = this.ensureTurnToken();
    const nextAtt: SandstormSocketAttachment = {
      ...att,
      role: 'guest',
      reconnectToken,
      p2p: false,
    };
    this.setSocketAttachment(ws, nextAtt);
    this.recordSandstormParticipant(att.pid, att.userId, att.name, att.rankId);
    this.sendSandstormSys(ws, {
      t: 'role_switched',
      role: 'guest',
      id: att.pid,
      reconnectToken,
      turnToken,
    });
    if (hostWs) {
      this.sendSandstormSys(hostWs, { t: 'spec_leave', id: att.pid });
      this.sendSandstormSys(hostWs, {
        t: 'join',
        id: att.pid,
        name: att.name,
        userId: att.userId,
        rankId: att.rankId,
        avatarPreset: att.avatarPreset,
        verified: Boolean(att.userId),
      });
    }
    this.extendActiveRoomTtl(Date.now());
    if (this.clearIdleReclaim()) {
      this.saveSandstormStateToSqlite();
    }
    await this.scheduleNextAlarm();
    await this.syncSandstormLobbyToD1();
  }

  private async handleSandstormMessage(
    ws: WebSocket,
    att: SandstormSocketAttachment,
    message: string | ArrayBuffer,
  ): Promise<void> {
    this.ensureSqliteInitialized();
    if (!this.meta) {
      this.loadStateFromSqlite();
    }
    const msgNow = Date.now();
    if (this.meta && msgNow >= this.meta.expiresAt && this.getActiveHumanSockets().length > 0) {
      this.extendActiveRoomTtl(msgNow);
    }
    if (!this.meta || msgNow >= this.meta.expiresAt) {
      this.sendSandstormSys(ws, { t: 'error', msg: '房间已关闭或过期' });
      try {
        ws.close(1000, 'room_closed');
      } catch {
        /* ignore */
      }
      return;
    }

    const limit =
      att.role === 'host'
        ? MAX_SANDSTORM_HOST_MESSAGES_PER_SEC
        : att.role === 'guest'
          ? MAX_SANDSTORM_GUEST_MESSAGES_PER_SEC
          : MAX_SANDSTORM_PENDING_MESSAGES_PER_SEC;
    const rate = this.checkRateLimit(`ss:${att.pid}`, limit);
    if (!rate.allowed) {
      if (rate.shouldWarn) {
        this.sendSandstormSys(ws, { t: 'error', msg: '消息频率过高' });
      }
      return;
    }

    if (typeof message !== 'string') {
      const rawByteLength =
        message instanceof ArrayBuffer
          ? message.byteLength
          : (message as ArrayBufferView).byteLength ?? 0;
      if (rawByteLength > MAX_SANDSTORM_TEXT_BYTES) return;
    }

    // Binary fast-path for authenticated Sandstorm peers (0x01/0x02 pose snapshots + 0x03 guest input frames)
    if (att.role !== 'pending' && typeof message !== 'string') {
      if (att.role === 'spec') return;
      const bytes =
        message instanceof ArrayBuffer
          ? new Uint8Array(message)
          : new Uint8Array(
              (message as ArrayBufferView).buffer,
              (message as ArrayBufferView).byteOffset,
              (message as ArrayBufferView).byteLength,
            );
      if (bytes.byteLength > MAX_SANDSTORM_TEXT_BYTES) return;
      if (bytes.byteLength >= 1 && bytes[0] === 0x03) {
        if (
          att.role !== 'guest' ||
          bytes.byteLength < BINARY_INPUT_MIN_BYTES ||
          bytes.byteLength > BINARY_INPUT_MAX_BYTES
        ) {
          return;
        }
        this.ensureSocketCache();
        const host = this.hostWs;
        if (host && host !== ws) {
          const out = new Uint8Array(bytes.byteLength);
          out.set(bytes);
          out[1] = (att.pid >> 8) & 0xff;
          out[2] = att.pid & 0xff;
          this.sendRawBinary(host, out);
        }
        return;
      }
      if (bytes.byteLength >= 4 && (bytes[0] === 0x01 || bytes[0] === 0x02)) {
        this.ensureSocketCache();
        if (att.role === 'host') {
          const excludeP2p = bytes[0] === 0x02;
          const targetPid = (bytes[1]! << 8) | bytes[2]!;
          const out = new Uint8Array(bytes.byteLength);
          out.set(bytes);
          out[0] = 0x01; // Normalize outbound magic to 0x01 so all clients decode uniformly
          out[1] = (att.pid >> 8) & 0xff;
          out[2] = att.pid & 0xff;
          if (targetPid === 0xffff) {
            for (const [peerPid, peerWs] of this.guestsByPid) {
              if (peerWs === ws) continue;
              if (excludeP2p) {
                const peerAtt = this.socketAttachments.get(peerWs);
                if (peerAtt?.role !== 'spec' && this.p2pPids.has(peerPid)) continue;
              }
              this.sendRawBinary(peerWs, out);
            }
          } else {
            const peerWs = this.guestsByPid.get(targetPid);
            if (peerWs && peerWs !== ws) this.sendRawBinary(peerWs, out);
          }
          return;
        }
        if (bytes[0] !== 0x01) return;
        const host = this.hostWs;
        if (host && host !== ws) {
          const out = new Uint8Array(bytes.byteLength);
          out.set(bytes);
          out[1] = (att.pid >> 8) & 0xff;
          out[2] = att.pid & 0xff;
          this.sendRawBinary(host, out);
        }
        return;
      }
    }

    const textPayload =
      typeof message === 'string' ? message : textDecoder.decode(message);
    if (textPayload.length > MAX_SANDSTORM_TEXT_BYTES) return;
    if (
      textPayload.length > 21_845 &&
      textEncoder.encode(textPayload).byteLength > MAX_SANDSTORM_TEXT_BYTES
    ) {
      return;
    }

    // 1. Handshake phase (pending -> host | guest | spec)
    if (att.role === 'pending') {
      let parsed: Record<string, unknown> | null = null;
      try {
        const raw = JSON.parse(textPayload) as unknown;
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          parsed = raw as Record<string, unknown>;
        }
      } catch {
        parsed = null;
      }

      if (
        !parsed ||
        parsed.t !== 'hello' ||
        (parsed.role !== 'host' && parsed.role !== 'guest' && parsed.role !== 'spec')
      ) {
        this.logArenaEvent('warn', '联机握手消息无效', { userId: att.userId, pid: att.pid });
        this.sendSandstormSys(ws, { t: 'error', code: 'invalid_hello', msg: '握手消息无效' });
        try {
          ws.close(1008, 'invalid_hello');
        } catch {
          /* ignore */
        }
        return;
      }

      // ALWAYS check D1 ban status BEFORE snapshotting open peers so the check+promote section
      // executes synchronously with zero interleaving await (eliminates P0-2 dual-host/capacity race).
      if (att.userId && (await this.isUserBannedInD1(att.userId))) {
        this.logArenaEvent('warn', '已封禁账号尝试握手被拒绝', { userId: att.userId });
        this.rejectBannedSocket(ws, att.userId);
        return;
      }

      // Re-verify room & socket state after async D1 ban lookup
      if (!this.meta || Date.now() >= this.meta.expiresAt) {
        this.sendSandstormSys(ws, { t: 'error', code: 'room_closed', msg: '房间已关闭或过期' });
        try {
          ws.close(1000, 'room_closed');
        } catch {
          /* ignore */
        }
        return;
      }
      const latestSelfAtt = this.readAttachment(ws);
      if (!latestSelfAtt || latestSelfAtt.role !== 'pending' || !isOpenSocket(ws)) {
        return;
      }

      // Check room-level kick ban (persisted in DO SQLite)
      if (this.isSocketBannedFromRoom(att)) {
        this.logArenaEvent('warn', '已被踢出房间的玩家尝试重连被拒绝', {
          userId: att.userId,
          pid: att.pid,
        });
        this.sendSandstormSys(ws, {
          t: 'kicked',
          code: 'kicked',
          reason: '你已被房主移出房间',
          msg: '你已被房主移出房间',
        });
        try {
          ws.close(4002, 'kicked');
        } catch {
          /* ignore */
        }
        return;
      }

      // Compute room password SHA-256 BEFORE snapshotting open peers so the check+promote section
      // stays strictly synchronous with zero interleaving await.
      const suppliedPassword = typeof parsed.password === 'string' ? parsed.password : '';
      let passwordMatches = !this.meta.passwordHash || parsed.role === 'host';
      if (this.meta.passwordHash && parsed.role !== 'host' && suppliedPassword) {
        const candidateHash = await hashRoomPassword(this.meta.code, suppliedPassword);
        if (!this.meta || Date.now() >= this.meta.expiresAt) {
          this.sendSandstormSys(ws, { t: 'error', code: 'room_closed', msg: '房间已关闭或过期' });
          try {
            ws.close(1000, 'room_closed');
          } catch {
            /* ignore */
          }
          return;
        }
        const postHashSelfAtt = this.readAttachment(ws);
        if (!postHashSelfAtt || postHashSelfAtt.role !== 'pending' || !isOpenSocket(ws)) {
          return;
        }
        passwordMatches =
          Boolean(this.meta.passwordHash) &&
          timingSafeEqualText(candidateHash, this.meta.passwordHash);
      }

      // ALWAYS use server-verified displayName when authenticated; never let client parsed.name override it
      const name = att.userId
        ? sanitizeArenaPlayerName(att.name, '火星特勤')
        : att.name && att.name !== '玩家'
          ? att.name
          : sanitizeArenaPlayerName(parsed.name, '玩家');
      const verified = Boolean(att.userId);
      const nowMs = Date.now();
      this.pruneExpiredReconnectSlots(nowMs);
      let peers = this.getOpenSandstormSockets();

      if (this.meta.rules.sameLoadout) {
        const expectedKitVer =
          this.meta.rules.extendedKits || this.meta.rules.infiniteNades
            ? SANDSTORM_KIT_VERSION_V9
            : SANDSTORM_KIT_VERSION;
        const roomKitVer = this.meta.rules.kitVersion;
        const rawVer = parsed.kitVersion;
        const exactMatch =
          typeof rawVer === 'number' &&
          Number.isInteger(rawVer) &&
          rawVer === expectedKitVer &&
          rawVer === roomKitVer;
        const supportedList = Array.isArray(parsed.kitVersions)
          ? parsed.kitVersions
              .slice(0, 8)
              .filter(
                (v): v is number =>
                  typeof v === 'number' &&
                  Number.isInteger(v) &&
                  v >= SANDSTORM_KIT_VERSION &&
                  v <= SANDSTORM_KIT_VERSION_MAX,
              )
          : [];
        const validAdvertisedVer =
          rawVer === undefined ||
          (typeof rawVer === 'number' &&
            Number.isInteger(rawVer) &&
            rawVer >= SANDSTORM_KIT_VERSION &&
            rawVer <= SANDSTORM_KIT_VERSION_MAX);
        const negotiatedMatch =
          validAdvertisedVer &&
          roomKitVer === expectedKitVer &&
          supportedList.includes(expectedKitVer);
        if (!exactMatch && !negotiatedMatch) {
          this.sendSandstormSys(ws, { t: 'error', code: 'kit_version', msg: '同装对决套装版本不兼容，请更新客户端' });
          ws.close(1008, 'kit_version');
          return;
        }
      }
      if (parsed.role === 'spec') {
        if (!passwordMatches) {
          this.logArenaEvent('warn', '观战握手房间密码错误', { userId: att.userId });
          this.sendSandstormSys(ws, {
            t: 'error',
            code: 'wrong_password',
            msg: '房间密码错误',
          });
          try {
            ws.close(1008, 'wrong_password');
          } catch {
            /* ignore */
          }
          return;
        }
        let currentSpecs = 0;
        let activeHumans = 0;
        let hostWs: WebSocket | null = null;
        let hostAtt: SandstormSocketAttachment | null = null;
        for (const peerWs of peers) {
          if (peerWs === ws) continue;
          const peerAtt = this.readAttachment(peerWs);
          if (!peerAtt) continue;
          if (peerAtt.role === 'spec') {
            if (att.userId && peerAtt.userId === att.userId) {
              this.logArenaEvent('warn', '重复观战连接被拒绝', { userId: att.userId });
              this.sendSandstormSys(ws, {
                t: 'error',
                code: 'duplicate_user',
                msg: '该账号已在当前房间观战，请勿重复连接',
              });
              try {
                ws.close(1008, 'duplicate_user');
              } catch {
                /* ignore */
              }
              return;
            }
            currentSpecs += 1;
          } else if (peerAtt.role === 'host' || peerAtt.role === 'guest') {
            activeHumans += 1;
            if (peerAtt.role === 'host') {
              hostWs = peerWs;
              hostAtt = peerAtt;
            }
          }
        }
        if (currentSpecs >= MAX_ROOM_SPECTATORS) {
          this.logArenaEvent('warn', '观战席位已满', { userId: att.userId, currentSpecs });
          this.sendSandstormSys(ws, { t: 'error', code: 'spec_full', msg: '观战席位已满' });
          try {
            ws.close(1008, 'spec_full');
          } catch {
            /* ignore */
          }
          return;
        }
        const nextAtt: SandstormSocketAttachment = {
          ...att,
          role: 'spec',
          name,
        };
        this.setSocketAttachment(ws, nextAtt);
        // Spectators NEVER receive archiveToken, turnToken, or reconnect slots
        this.sendSandstormSys(ws, {
          t: 'welcome',
          id: att.pid,
          role: 'spec',
          host: hostAtt ? hostAtt.name : null,
          code: this.meta.code,
          userId: att.userId,
          rankId: att.rankId,
          avatarPreset: att.avatarPreset,
          verified,
          mode: this.meta.mode,
          mapId: this.meta.mapId,
          mutators: [...this.meta.mutators],
          isRankedStandard: this.meta.isRankedStandard,
          presetId: this.meta.presetId,
          coopMode: this.meta.coopMode,
          weatherPreset: this.meta.weatherPreset,
          hasPassword: Boolean(this.meta.passwordHash),
          locked: this.meta.locked,
          region: this.meta.region,
          ...this.meta.rules,
          ...(this.meta.coopMode ? { coopCheckpoints: [...this.coopCheckpoints.values()] } : {}),
          brokenDestructibles: this.getFullyBrokenDestructibleIds(),
          breakableStages: this.getBreakableStagesPayload(),
          zombieState: this.zombieState,
        });
        if (hostWs) {
          this.sendSandstormSys(hostWs, {
            t: 'spec_join',
            id: att.pid,
            name,
            userId: att.userId,
            rankId: att.rankId,
            avatarPreset: att.avatarPreset,
            verified,
          });
        }
        // Only extend room alarm to full TTL if at least one active player is present;
        // spectators joining an empty room MUST NOT override the short idle-cleanup alarm.
        if (activeHumans > 0 || this.hostGraceUntil > nowMs) {
          await this.scheduleNextAlarm();
        }
        return;
      }

      const suppliedToken =
        typeof parsed.reconnectToken === 'string' ? parsed.reconnectToken.trim() : '';

      // Enforce room password & lock for new guests BEFORE touching any existing sockets.
      // Returning guests with a valid reconnectToken (matching half-open socket or SQLite grace slot) bypass password/lock.
      if (parsed.role === 'guest') {
        let hasHalfOpenReconnectMatch = false;
        if (att.userId && suppliedToken) {
          for (const peerWs of peers) {
            if (peerWs === ws) continue;
            const peerAtt = this.readAttachment(peerWs);
            if (
              peerAtt &&
              peerAtt.role === 'guest' &&
              peerAtt.userId === att.userId &&
              Boolean(peerAtt.reconnectToken) &&
              timingSafeEqualText(suppliedToken, peerAtt.reconnectToken!)
            ) {
              hasHalfOpenReconnectMatch = true;
              break;
            }
          }
        }
        const isValidReconnect =
          hasHalfOpenReconnectMatch ||
          (Boolean(suppliedToken) && this.peekReconnectSlot(suppliedToken, nowMs, att.userId));

        if (!passwordMatches && !isValidReconnect) {
          this.logArenaEvent('warn', '成员握手房间密码错误', { userId: att.userId });
          this.sendSandstormSys(ws, {
            t: 'error',
            code: 'wrong_password',
            msg: '房间密码错误',
          });
          try {
            ws.close(1008, 'wrong_password');
          } catch {
            /* ignore */
          }
          return;
        }
        if (this.meta.locked && !isValidReconnect) {
          this.logArenaEvent('warn', '房间已锁定，拒绝新成员加入', { userId: att.userId });
          this.sendSandstormSys(ws, {
            t: 'error',
            code: 'room_locked',
            msg: '房主已锁定房间，暂不允许新玩家加入',
          });
          try {
            ws.close(1008, 'room_locked');
          } catch {
            /* ignore */
          }
          return;
        }
      }

      let replacedGuestPid: number | null = null;
      if (att.userId) {
        for (const peerWs of peers) {
          if (peerWs === ws) continue;
          const peerAtt = this.readAttachment(peerWs);
          if (!peerAtt) continue;
          if (
            (peerAtt.role === 'host' || peerAtt.role === 'guest') &&
            peerAtt.userId === att.userId
          ) {
            // Allow seamless eviction of a stale half-open socket ONLY when the returning client
            // proves continuity (guest with matching reconnectToken, or original host with reconnect=true).
            const canReplaceHalfOpenGuest =
              parsed.role === 'guest' &&
              peerAtt.role === 'guest' &&
              Boolean(suppliedToken) &&
              Boolean(peerAtt.reconnectToken) &&
              timingSafeEqualText(suppliedToken, peerAtt.reconnectToken!);
            const canReplaceHalfOpenHost =
              parsed.role === 'host' &&
              peerAtt.role === 'host' &&
              (!this.meta.hostUserId || this.meta.hostUserId === att.userId);
            if (canReplaceHalfOpenGuest || canReplaceHalfOpenHost) {
              if (canReplaceHalfOpenGuest) {
                replacedGuestPid = peerAtt.pid;
              }
              this.disconnectedSockets.add(peerWs);
              this.evictSocket(peerWs);
              this.rateLimits.delete(`ss:${peerAtt.pid}`);
              try {
                peerWs.close(1000, 'replaced_by_reconnect');
              } catch {
                /* ignore */
              }
              peers = this.getOpenSandstormSockets();
              break;
            }
            this.logArenaEvent('warn', '同账号重复进入房间被拒绝', {
              userId: att.userId,
              role: parsed.role,
              existingRole: peerAtt.role,
            });
            this.sendSandstormSys(ws, {
              t: 'error',
              code: 'duplicate_user',
              msg: '该账号已在当前房间中，请勿重复连接',
            });
            try {
              ws.close(1008, 'duplicate_user');
            } catch {
              /* ignore */
            }
            return;
          }
        }
      }

      if (parsed.role === 'host') {
        let existingHost = false;
        const guests: Array<{ ws: WebSocket; att: SandstormSocketAttachment }> = [];
        const specs: Array<{ ws: WebSocket; att: SandstormSocketAttachment }> = [];
        for (const peerWs of peers) {
          if (peerWs === ws) continue;
          const peerAtt = this.readAttachment(peerWs);
          if (!peerAtt) continue;
          if (peerAtt.role === 'host') {
            existingHost = true;
            break;
          }
          if (peerAtt.role === 'guest') {
            guests.push({ ws: peerWs, att: peerAtt });
          } else if (peerAtt.role === 'spec') {
            specs.push({ ws: peerWs, att: peerAtt });
          }
        }

        if (existingHost) {
          this.logArenaEvent('warn', '房间已有房主，拒绝第二个房主握手', { userId: att.userId });
          this.sendSandstormSys(ws, {
            t: 'error',
            code: 'host_exists',
            msg: '房间已有房主，请选择加入房间',
          });
          try {
            ws.close(1008, 'host_exists');
          } catch {
            /* ignore */
          }
          return;
        }

        if (this.meta.hostUserId && att.userId !== this.meta.hostUserId) {
          this.logArenaEvent('warn', '非房主账号尝试以 host 角色进入被拒绝', {
            userId: att.userId,
            expectedHostUserId: this.meta.hostUserId,
          });
          this.sendSandstormSys(ws, {
            t: 'error',
            code: 'not_room_host',
            msg: '仅房主可主持该房间，请以成员身份加入',
          });
          try {
            ws.close(1008, 'not_room_host');
          } catch {
            /* ignore */
          }
          return;
        }

        const wasReconnectingGrace = this.hostGraceUntil > 0;
        if (wasReconnectingGrace) {
          this.hostGraceUntil = 0;
          this.hostGraceWasLive = false;
        }

        this.p2pPids.clear();
        const nextAtt: SandstormSocketAttachment = { ...att, role: 'host', name };
        this.setSocketAttachment(ws, nextAtt);
        this.meta.hostName = name;
        this.meta.hostUserId = att.userId;
        this.meta.hostRankId = att.rankId;
        this.meta.hostAvatar = att.avatarPreset;
        this.extendActiveRoomTtl(nowMs);
        this.saveMetaToSqlite();
        this.recordSandstormParticipant(att.pid, att.userId, name, att.rankId);

        let tokensDirty = wasReconnectingGrace || this.clearIdleReclaim();
        if (!this.archiveToken) {
          this.archiveToken = crypto.randomUUID().replace(/-/g, '');
          tokensDirty = true;
        }
        if (!this.turnToken) {
          this.turnToken = crypto.randomUUID().replace(/-/g, '');
          tokensDirty = true;
        }
        if (tokensDirty) {
          this.saveSandstormStateToSqlite();
        }

        if (wasReconnectingGrace) {
          this.logArenaEvent('info', '房主在 20s 宽限期内重连恢复主持', {
            userId: att.userId,
            pid: att.pid,
            guests: guests.length,
          });
        }

        this.sendSandstormSys(ws, {
          t: 'welcome',
          id: att.pid,
          role: 'host',
          code: this.meta.code,
          archiveToken: this.archiveToken,
          turnToken: this.turnToken,
          ...(wasReconnectingGrace ? { reconnected: true } : {}),
          userId: att.userId,
          rankId: att.rankId,
          avatarPreset: att.avatarPreset,
          verified,
          mode: this.meta.mode,
          mapId: this.meta.mapId,
          mutators: [...this.meta.mutators],
          isRankedStandard: this.meta.isRankedStandard,
          presetId: this.meta.presetId,
          coopMode: this.meta.coopMode,
          weatherPreset: this.meta.weatherPreset,
          hasPassword: Boolean(this.meta.passwordHash),
          locked: this.meta.locked,
          region: this.meta.region,
          ...this.meta.rules,
          ...(this.meta.coopMode ? { coopCheckpoints: [...this.coopCheckpoints.values()] } : {}),
          brokenDestructibles: this.getFullyBrokenDestructibleIds(),
          breakableStages: this.getBreakableStagesPayload(),
          zombieState: this.zombieState,
        });
        for (const g of guests) {
          this.sendSandstormSys(ws, {
            t: 'join',
            id: g.att.pid,
            name: g.att.name,
            userId: g.att.userId,
            rankId: g.att.rankId,
            avatarPreset: g.att.avatarPreset,
            verified: Boolean(g.att.userId),
          });
          if (wasReconnectingGrace) {
            this.sendSandstormSys(g.ws, {
              t: 'host_reconnected',
              name,
              hostId: att.pid,
              hostUserId: att.userId,
              hostRankId: att.rankId,
              hostAvatar: att.avatarPreset,
              verified,
            });
          }
          this.sendSandstormSys(g.ws, {
            t: 'hostup',
            name,
            hostId: att.pid,
            hostUserId: att.userId,
            hostRankId: att.rankId,
            hostAvatar: att.avatarPreset,
            verified,
          });
        }
        for (const s of specs) {
          this.sendSandstormSys(ws, {
            t: 'spec_join',
            id: s.att.pid,
            name: s.att.name,
            userId: s.att.userId,
            rankId: s.att.rankId,
            avatarPreset: s.att.avatarPreset,
            verified: Boolean(s.att.userId),
          });
          if (wasReconnectingGrace) {
            this.sendSandstormSys(s.ws, {
              t: 'host_reconnected',
              name,
              hostId: att.pid,
              hostUserId: att.userId,
              hostRankId: att.rankId,
              hostAvatar: att.avatarPreset,
              verified,
            });
          }
          this.sendSandstormSys(s.ws, {
            t: 'hostup',
            name,
            hostId: att.pid,
            hostUserId: att.userId,
            hostRankId: att.rankId,
            hostAvatar: att.avatarPreset,
            verified,
          });
        }
        await this.scheduleNextAlarm();
        await this.syncSandstormLobbyToD1();
        return;
      }

      // Enforce maxHumans at handshake promotion time (in case concurrent pending sockets raced)
      let currentHumans = 0;
      let hostWs: WebSocket | null = null;
      let hostAtt: SandstormSocketAttachment | null = null;
      for (const peerWs of peers) {
        if (peerWs === ws) continue;
        const peerAtt = this.readAttachment(peerWs);
        if (!peerAtt) continue;
        if (peerAtt.role === 'host' || peerAtt.role === 'guest') {
          currentHumans += 1;
        }
        if (peerAtt.role === 'host') {
          hostWs = peerWs;
          hostAtt = peerAtt;
        }
      }
      if (currentHumans >= this.meta.maxHumans) {
        this.logArenaEvent('warn', '握手阶段房间人数已满', {
          userId: att.userId,
          currentHumans,
          maxHumans: this.meta.maxHumans,
        });
        this.sendSandstormSys(ws, { t: 'error', code: 'room_full', msg: '房间人数已满' });
        try {
          ws.close(1008, 'room_full');
        } catch {
          /* ignore */
        }
        return;
      }

      // Check replaced half-open socket OR 8-second SQLite-persisted reconnect grace slot
      let effectivePid = att.pid;
      let rejoined = false;
      if (replacedGuestPid !== null) {
        effectivePid = replacedGuestPid;
        rejoined = true;
      } else if (suppliedToken) {
        const graceSlot = this.consumeReconnectSlot(suppliedToken, nowMs, att.userId);
        if (graceSlot) {
          const pidInUse =
            this.guestsByPid.has(graceSlot.pid) ||
            (hostAtt !== null && hostAtt.pid === graceSlot.pid);
          if (!pidInUse) {
            effectivePid = graceSlot.pid;
            rejoined = true;
          }
        }
      }

      // Guest handshake (archiveToken is NEVER exposed to guests; turnToken IS provided for WebRTC ICE)
      if (effectivePid !== att.pid) {
        this.rateLimits.delete(`ss:${att.pid}`);
      }
      const reconnectToken = crypto.randomUUID().replace(/-/g, '').slice(0, 24);
      const turnToken = this.ensureTurnToken();
      const nextAtt: SandstormSocketAttachment = {
        ...att,
        pid: effectivePid,
        role: 'guest',
        name,
        reconnectToken,
        p2p: false,
      };
      this.setSocketAttachment(ws, nextAtt);
      this.recordSandstormParticipant(effectivePid, att.userId, name, att.rankId);

      const loadoutPreview = sanitizeLoadoutPreview(parsed);
      this.sendSandstormSys(ws, {
        t: 'welcome',
        id: effectivePid,
        role: 'guest',
        host: hostAtt ? hostAtt.name : null,
        code: this.meta.code,
        reconnectToken,
        turnToken,
        rejoined,
        userId: att.userId,
        rankId: att.rankId,
        avatarPreset: att.avatarPreset,
        verified,
        mode: this.meta.mode,
        mapId: this.meta.mapId,
        mutators: [...this.meta.mutators],
        isRankedStandard: this.meta.isRankedStandard,
        presetId: this.meta.presetId,
        coopMode: this.meta.coopMode,
        weatherPreset: this.meta.weatherPreset,
        hasPassword: Boolean(this.meta.passwordHash),
        locked: this.meta.locked,
        region: this.meta.region,
        ...this.meta.rules,
        ...(this.meta.coopMode ? { coopCheckpoints: [...this.coopCheckpoints.values()] } : {}),
        brokenDestructibles: this.getFullyBrokenDestructibleIds(),
        breakableStages: this.getBreakableStagesPayload(),
        zombieState: this.zombieState,
      });
      if (hostWs) {
        this.sendSandstormSys(hostWs, {
          t: rejoined ? 'rejoin' : 'join',
          id: effectivePid,
          name,
          userId: att.userId,
          rankId: att.rankId,
          avatarPreset: att.avatarPreset,
          verified,
          ...(loadoutPreview ? { loadout: loadoutPreview } : {}),
        });
      }
      this.extendActiveRoomTtl(nowMs);
      if (this.clearIdleReclaim()) {
        this.saveSandstormStateToSqlite();
      }
      await this.scheduleNextAlarm();
      await this.syncSandstormLobbyToD1();
      return;
    }

    // 2. Host -> guest(s) relay (64Hz zero-D1-tick fast path!)
    if (att.role === 'host') {
      const sep = textPayload.indexOf('|');
      if (sep < 1) return;
      const to = textPayload.slice(0, sep);
      const bodyJson = textPayload.slice(sep + 1);

      // Host-to-DO control frames (p2p_set, kick, transfer_host, room_lock, chat, vrtc, switch_role)
      if (to === '0') {
        try {
          const raw = JSON.parse(bodyJson) as unknown;
          if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
            const ctrl = raw as Record<string, unknown>;
            if (ctrl.t === 'p2p_set' && Array.isArray(ctrl.pids)) {
              this.ensureSocketCache();
              this.p2pPids.clear();
              const maxCount = Math.min(ctrl.pids.length, MAX_P2P_PIDS);
              for (let i = 0; i < maxCount; i += 1) {
                const rawPid = ctrl.pids[i];
                if (typeof rawPid === 'number' && Number.isInteger(rawPid) && rawPid > 0) {
                  this.p2pPids.add(rawPid);
                }
              }
              // Persist p2p routing flags into socket attachments so DO hibernation preserves them
              for (const [peerPid, peerWs] of this.guestsByPid) {
                const peerAtt = this.socketAttachments.get(peerWs);
                if (!peerAtt || peerAtt.role !== 'guest') continue;
                const nextP2p = this.p2pPids.has(peerPid);
                if (Boolean(peerAtt.p2p) !== nextP2p) {
                  const updatedPeerAtt: SandstormSocketAttachment = { ...peerAtt, p2p: nextP2p };
                  try {
                    peerWs.serializeAttachment(updatedPeerAtt);
                    this.socketAttachments.set(peerWs, updatedPeerAtt);
                  } catch {
                    /* ignore */
                  }
                }
              }
            } else if (ctrl.t === 'kick') {
              await this.handleHostKick(ws, att, ctrl.targetPid);
            } else if (ctrl.t === 'transfer_host') {
              await this.handleHostTransfer(ws, att, ctrl.targetPid);
            } else if (ctrl.t === 'room_lock') {
              await this.handleHostRoomLock(ws, att, ctrl.locked);
            } else if (ctrl.t === 'chat') {
              this.handleChatMessage(ws, att, ctrl);
            } else if (ctrl.t === 'vrtc') {
              this.handleVrtcSignal(ws, att, ctrl, bodyJson.length);
            } else if (ctrl.t === 'switch_role') {
              this.sendSandstormSys(ws, {
                t: 'error',
                code: 'switch_role_host',
                msg: '房主请先移交房主权限后再切换为观战',
              });
            }
          }
        } catch {
          /* Ignore malformed host control frame */
        }
        return;
      }

      const framed = `${att.pid}|${bodyJson}`;

      // Zero-parse fast path for 64Hz `"t":"s"` snapshots & rosters; only inspect rare control/state broadcasts
      // (including batched `{ "t": "ev", "ev": [...] }` frames carrying breakable / zombie / round_start events)
      if (
        (to === '*' || to === '~') &&
        (bodyJson.includes('"t":"lobby"') ||
          bodyJson.includes('"t":"start"') ||
          bodyJson.includes('"t":"rematch"') ||
          bodyJson.includes('"t":"end"') ||
          bodyJson.includes('"t":"score"') ||
          bodyJson.includes('"t":"round_start"') ||
          bodyJson.includes('"t":"breakable_') ||
          bodyJson.includes('"t":"zombie_') ||
          bodyJson.includes('"t":"coop_cp"') ||
          bodyJson.includes('"t":"brk"') ||
          bodyJson.includes('"t":"clr"') ||
          bodyJson.includes('"k":"round_start"') ||
          bodyJson.includes('"k":"breakable_') ||
          bodyJson.includes('"k":"zombie_'))
      ) {
        try {
          const ctrl = JSON.parse(bodyJson) as {
            t?: string;
            ev?: unknown;
            ing?: boolean;
            opts?: {
              mode?: string;
              map?: string;
              sameLoadout?: unknown;
              kitVersion?: unknown;
              extendedKits?: unknown;
              infiniteNades?: unknown;
              maxActiveNades?: unknown;
              sniperDuel?: unknown;
              mutators?: unknown;
              coopMode?: unknown;
              roundsToWin?: unknown;
              ctSize?: unknown;
              tSize?: unknown;
              allVsAi?: unknown;
              startMoney?: unknown;
              halftimeSwap?: unknown;
              tacticalTimeout?: unknown;
              weatherPreset?: unknown;
            };
            sc?: unknown;
            id?: unknown;
            st?: unknown;
            stage?: unknown;
            broken?: unknown;
            stages?: unknown;
            breakableStages?: unknown;
            pid?: unknown;
            actorId?: unknown;
            pids?: unknown;
            active?: unknown;
            pickedUp?: unknown;
            x?: unknown;
            y?: unknown;
            z?: unknown;
            cpIndex?: unknown;
            total?: unknown;
            elapsedMs?: unknown;
          };

          const applyGameEvent = (ev: Record<string, unknown>): void => {
            const evType = typeof ev.t === 'string' ? ev.t : typeof ev.k === 'string' ? ev.k : '';
            if (evType === 'coop_cp' && this.meta?.coopMode) {
              this.recordCoopCheckpoint(
                att.pid,
                att.name,
                ev.cpIndex,
                ev.total,
                ev.elapsedMs,
              );
            } else if (evType === 'breakable_break' || evType === 'brk') {
              const rawStage = ev.st !== undefined ? ev.st : ev.stage;
              if (this.recordBreakableStage(ev.id, rawStage, 2)) {
                this.saveHotSandstormState();
              }
            } else if (evType === 'breakable_hit') {
              const rawStage = ev.st !== undefined ? ev.st : ev.stage;
              if (ev.broken === true || rawStage !== undefined) {
                const fallbackStage = ev.broken === true ? 2 : 1;
                if (this.recordBreakableStage(ev.id, rawStage, fallbackStage)) {
                  this.saveHotSandstormState();
                }
              }
            } else if (
              evType === 'breakable_sync' &&
              (Array.isArray(ev.broken) || Array.isArray(ev.stages) || Array.isArray(ev.breakableStages))
            ) {
              const nextStages = new Map<string, number>();
              const stageList = Array.isArray(ev.stages)
                ? ev.stages
                : Array.isArray(ev.breakableStages)
                  ? ev.breakableStages
                  : [];
              for (const item of stageList) {
                if (item && typeof item === 'object' && !Array.isArray(item)) {
                  const rec = item as Record<string, unknown>;
                  if (isValidBreakableId(rec.id)) {
                    const st = parseBreakableStageValue(rec.st ?? rec.stage, 1);
                    nextStages.set(rec.id, Math.max(nextStages.get(rec.id) ?? 0, st));
                    if (nextStages.size >= MAX_BROKEN_DESTRUCTIBLES) break;
                  }
                }
              }
              if (Array.isArray(ev.broken)) {
                for (const item of ev.broken) {
                  if (nextStages.size >= MAX_BROKEN_DESTRUCTIBLES) break;
                  if (isValidBreakableId(item)) {
                    nextStages.set(item, Math.max(nextStages.get(item) ?? 0, 2));
                  } else if (item && typeof item === 'object' && !Array.isArray(item)) {
                    const rec = item as Record<string, unknown>;
                    if (isValidBreakableId(rec.id)) {
                      const st = parseBreakableStageValue(rec.st ?? rec.stage, 2);
                      nextStages.set(rec.id, Math.max(nextStages.get(rec.id) ?? 0, st));
                    }
                  }
                }
              }
              this.brokenDestructibles = nextStages;
              this.saveHotSandstormState();
            } else if (evType === 'breakable_reset' || evType === 'round_start' || evType === 'clr') {
              const hadState =
                this.brokenDestructibles.size > 0 ||
                this.zombieState.infectedPids.length > 0 ||
                this.zombieState.heroPids.length > 0 ||
                this.zombieState.supplyDrop !== null;
              this.brokenDestructibles.clear();
              this.zombieState = createEmptyZombieState();
              if (hadState) {
                this.saveSandstormStateToSqlite();
              }
            } else if (evType === 'zombie_infect') {
              const pidList: number[] = [];
              const singlePid = Number(ev.pid ?? ev.actorId);
              if (Number.isInteger(singlePid) && singlePid > 0) pidList.push(singlePid);
              if (Array.isArray(ev.pids)) {
                for (const p of ev.pids) {
                  const n = Number(p);
                  if (Number.isInteger(n) && n > 0) pidList.push(n);
                }
              }
              let changed = false;
              for (const pid of pidList) {
                if (!this.zombieState.infectedPids.includes(pid) && this.zombieState.infectedPids.length < 32) {
                  this.zombieState.infectedPids.push(pid);
                  changed = true;
                }
              }
              if (changed) this.saveHotSandstormState();
            } else if (evType === 'zombie_hero') {
              const heroPid = Number(ev.pid ?? ev.actorId);
              if (
                Number.isInteger(heroPid) &&
                heroPid > 0 &&
                !this.zombieState.heroPids.includes(heroPid) &&
                this.zombieState.heroPids.length < 16
              ) {
                this.zombieState.heroPids.push(heroPid);
                this.saveHotSandstormState();
              }
            } else if (evType === 'zombie_supply') {
              if (ev.active === false || ev.pickedUp === true) {
                if (this.zombieState.supplyDrop !== null) {
                  this.zombieState.supplyDrop = null;
                  this.saveHotSandstormState();
                }
              } else {
                const sid = isValidBreakableId(ev.id) ? ev.id : 'supply_1';
                const sx = Number(ev.x);
                const sy = Number(ev.y);
                const sz = Number(ev.z);
                this.zombieState.supplyDrop = {
                  id: sid,
                  x: Number.isFinite(sx) ? Math.round(sx * 100) / 100 : 0,
                  y: Number.isFinite(sy) ? Math.round(sy * 100) / 100 : 0,
                  z: Number.isFinite(sz) ? Math.round(sz * 100) / 100 : 0,
                  active: true,
                };
                this.saveHotSandstormState();
              }
            }
          };

          if (ctrl.t === 'ev' && Array.isArray(ctrl.ev)) {
            for (const nested of ctrl.ev.slice(0, 64)) {
              if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
                applyGameEvent(nested as Record<string, unknown>);
              }
            }
          } else if (
            ctrl.t === 'coop_cp' ||
            ctrl.t === 'breakable_break' ||
            ctrl.t === 'breakable_hit' ||
            ctrl.t === 'breakable_sync' ||
            ctrl.t === 'breakable_reset' ||
            ctrl.t === 'round_start' ||
            ctrl.t === 'zombie_infect' ||
            ctrl.t === 'zombie_hero' ||
            ctrl.t === 'zombie_supply'
          ) {
            applyGameEvent(ctrl as Record<string, unknown>);
          } else if (ctrl.t === 'rematch') {
            if (this.extendActiveRoomTtl(Date.now())) {
              this.scheduleDeferredLobbySync(250);
            }
          } else if (
            ctrl.t === 'lobby' ||
            ctrl.t === 'start' ||
            ctrl.t === 'end' ||
            ctrl.t === 'score'
          ) {
            if (
              (ctrl.t === 'start' || ctrl.t === 'lobby' || ctrl.t === 'end') &&
              att.userId &&
              (await this.isUserBannedInD1(att.userId))
            ) {
              this.rejectBannedSocket(ws, att.userId);
              await this.handleSocketDisconnect(ws, true);
              return;
            }
            let nextPhase: ArenaPhase | null = null;
            if (ctrl.t === 'start') nextPhase = 'live';
            else if (ctrl.t === 'end') nextPhase = 'lobby';
            else if (ctrl.t === 'lobby') nextPhase = ctrl.ing ? 'live' : 'lobby';

            const nextMode = mapSandstormWireMode(ctrl.opts?.mode);
            const nextMapId = mapSandstormWireMap(ctrl.opts?.map);
            const hasMutatorsUpdate = Array.isArray(ctrl.opts?.mutators);
            const nextMutators = hasMutatorsUpdate
              ? sanitizeSandstormMutators(ctrl.opts?.mutators)
              : null;

            if (ctrl.opts) {
              const targetMode = nextMode ?? this.meta.mode;
              const wasEnabled = !!this.meta.rules.sameLoadout;
              const enabled = ctrl.opts.sameLoadout === undefined ? wasEnabled : ctrl.opts.sameLoadout;
              const nextExtendedKits =
                ctrl.opts.extendedKits === undefined
                  ? Boolean(this.meta.rules.extendedKits)
                  : Boolean(ctrl.opts.extendedKits);
              const nextInfiniteNades =
                ctrl.opts.infiniteNades === undefined
                  ? Boolean(this.meta.rules.infiniteNades)
                  : Boolean(ctrl.opts.infiniteNades);
              const error = sameLoadoutError(
                enabled,
                ctrl.opts.kitVersion ?? this.meta.rules.kitVersion,
                targetMode,
                ctrl.opts.mutators ?? this.meta.mutators,
                { extendedKits: nextExtendedKits, infiniteNades: nextInfiniteNades },
              );
              this.ensureSocketCache();
              if (error || (enabled !== wasEnabled && (ctrl.t !== 'lobby' || ctrl.ing || this.guestsByPid.size))) {
                this.sendSandstormSys(ws, { t: 'error', code: 'kit_rules', msg: error || '仅空房候场时可切换同装对决' });
                return;
              }
              const sniperErr = validateSniperDuelRoom(
                targetMode,
                ctrl.opts.sniperDuel !== undefined ? ctrl.opts.sniperDuel : this.meta.rules.sniperDuel,
                ctrl.opts.mutators ?? this.meta.mutators,
              );
              if (sniperErr) {
                this.sendSandstormSys(ws, { t: 'error', code: 'mode_rules', msg: sniperErr });
                return;
              }
            }
            let nextScoreRed: number | null = null;
            let nextScoreBlue: number | null = null;
            let stateDirty = false;
            if (ctrl.t === 'start' || ctrl.t === 'end' || (ctrl.t === 'lobby' && ctrl.ing === false)) {
              nextScoreRed = 0;
              nextScoreBlue = 0;
              if (ctrl.t === 'start' || ctrl.t === 'end') {
                if (this.brokenDestructibles.size > 0) {
                  this.brokenDestructibles.clear();
                  stateDirty = true;
                }
                if (this.coopCheckpoints.size > 0) {
                  this.coopCheckpoints.clear();
                  stateDirty = true;
                }
                this.zombieState = createEmptyZombieState();
              }
            } else if (ctrl.t === 'score' && Array.isArray(ctrl.sc) && ctrl.sc.length >= 2) {
              const ctScore = clampSandstormScore(ctrl.sc[0]);
              const tScore = clampSandstormScore(ctrl.sc[1]);
              if (ctScore !== null && tScore !== null) {
                nextScoreBlue = ctScore;
                nextScoreRed = tScore;
              }
            }

            let dirty = false;
            let phaseChanged = false;
            let scoreChanged = false;
            let metaDirty = false;

            if (nextPhase && nextPhase !== this.sandstormPhase) {
              this.sandstormPhase = nextPhase;
              phaseChanged = true;
              stateDirty = true;
              dirty = true;
            }
            if (ctrl.t === 'start' || ctrl.t === 'end' || phaseChanged) {
              if (this.extendActiveRoomTtl(Date.now())) {
                dirty = true;
              }
            }
            if (
              nextScoreRed !== null &&
              nextScoreBlue !== null &&
              (nextScoreRed !== this.scoreRed || nextScoreBlue !== this.scoreBlue)
            ) {
              this.scoreRed = nextScoreRed;
              this.scoreBlue = nextScoreBlue;
              scoreChanged = true;
              stateDirty = true;
              dirty = true;
            }
            if (stateDirty) {
              this.saveSandstormStateToSqlite();
            }

            if (nextMode && nextMode !== this.meta.mode) {
              this.meta.mode = nextMode;
              metaDirty = true;
              dirty = true;
            }
            if (nextMapId && nextMapId !== this.meta.mapId) {
              this.meta.mapId = nextMapId;
              metaDirty = true;
              dirty = true;
            }
            if (nextMutators && !sameStringArray(nextMutators, this.meta.mutators)) {
              this.meta.mutators = nextMutators;
              metaDirty = true;
            }
            if (typeof ctrl.opts?.coopMode === 'boolean' && ctrl.opts.coopMode !== this.meta.coopMode) {
              this.meta.coopMode = ctrl.opts.coopMode;
              metaDirty = true;
              dirty = true;
            }
            if (
              typeof ctrl.opts?.roundsToWin === 'number' &&
              Number.isInteger(ctrl.opts.roundsToWin) &&
              ctrl.opts.roundsToWin >= 1 &&
              ctrl.opts.roundsToWin <= MAX_ROUNDS_TO_WIN &&
              ctrl.opts.roundsToWin !== this.meta.roundsToWin
            ) {
              this.meta.roundsToWin = ctrl.opts.roundsToWin;
              metaDirty = true;
              dirty = true;
            }
            if (ctrl.opts && typeof ctrl.opts === 'object') {
              const patchedRules = sanitizeRoomExtendedRules(ctrl.opts);
              const mergedRules: RoomExtendedRules = { ...this.meta.rules, ...patchedRules };
              if (!mergedRules.sameLoadout) delete mergedRules.kitVersion;
              if (this.meta.mode === 'sniper_duel') {
                mergedRules.sniperDuel = sanitizeSniperDuelRules(
                  ctrl.opts.sniperDuel !== undefined ? ctrl.opts.sniperDuel : mergedRules.sniperDuel,
                );
              } else {
                delete mergedRules.sniperDuel;
              }
              const nextRuleTags = computeRoomActiveRuleTags({
                mode: this.meta.mode,
                sniperDuel: mergedRules.sniperDuel,
                sameLoadout: Boolean(mergedRules.sameLoadout),
                extendedKits: Boolean(mergedRules.extendedKits),
                infiniteNades: Boolean(mergedRules.infiniteNades),
                maxActiveNades: mergedRules.maxActiveNades,
              });
              if (nextRuleTags.length > 0) mergedRules.activeRuleTags = nextRuleTags;
              else delete mergedRules.activeRuleTags;
              if (JSON.stringify(mergedRules) !== JSON.stringify(this.meta.rules)) {
                this.meta.rules = mergedRules;
                metaDirty = true;
                dirty = true;
              }
            }
            const nextStandard =
              !this.meta.rules.sameLoadout &&
              !this.meta.rules.extendedKits &&
              !this.meta.rules.infiniteNades &&
              !isV9ModeId(this.meta.mode) &&
              !this.meta.presetId &&
              !this.meta.coopMode &&
              this.meta.mutators.length === 0;
            if (nextStandard !== this.meta.isRankedStandard) {
              this.meta.isRankedStandard = nextStandard;
              metaDirty = true;
              dirty = true;
            }
            // F08 + AGENTS.md: 同步自定义与非竞技房天气预设；标准排位竞技房与深空轨道图始终强制锁定 default
            const requestedWeather =
              ctrl.opts && typeof ctrl.opts.weatherPreset === 'string'
                ? normalizeSandstormWeatherPreset(ctrl.opts.weatherPreset)
                : this.meta.weatherPreset;
            const enforcedWeather: SandstormWeatherPreset = isSandstormWeatherLocked(
              this.meta.mode,
              this.meta.mapId,
              this.meta.isRankedStandard,
            )
              ? 'default'
              : requestedWeather;
            if (enforcedWeather !== this.meta.weatherPreset) {
              this.meta.weatherPreset = enforcedWeather;
              metaDirty = true;
              dirty = true;
            }
            if (metaDirty) {
              this.saveMetaToSqlite();
            }

            if (dirty) {
              const now = Date.now();
              if (phaseChanged) {
                this.phaseSyncTimestamps = this.phaseSyncTimestamps.filter(
                  (ts) => now - ts < PHASE_SYNC_BURST_WINDOW_MS,
                );
                if (this.phaseSyncTimestamps.length < PHASE_SYNC_BURST_MAX) {
                  this.phaseSyncTimestamps.push(now);
                  this.lastScoreSyncAt = 0;
                  this.ctx.waitUntil(this.syncSandstormLobbyToD1());
                } else {
                  this.scheduleDeferredLobbySync(LOBBY_D1_SYNC_COOLDOWN_MS);
                }
              } else {
                const lastSyncAt =
                  scoreChanged && metaDirty
                    ? Math.max(this.lastScoreSyncAt, this.lastLobbyOptsSyncAt)
                    : scoreChanged
                      ? this.lastScoreSyncAt
                      : this.lastLobbyOptsSyncAt;
                const elapsed = now - lastSyncAt;
                if (elapsed >= LOBBY_D1_SYNC_COOLDOWN_MS) {
                  if (scoreChanged) this.lastScoreSyncAt = now;
                  if (metaDirty) this.lastLobbyOptsSyncAt = now;
                  this.ctx.waitUntil(this.syncSandstormLobbyToD1());
                } else {
                  this.scheduleDeferredLobbySync(LOBBY_D1_SYNC_COOLDOWN_MS - elapsed);
                }
              }
            }
          }
        } catch {
          /* Non-JSON body; relay untouched */
        }
      }

      this.ensureSocketCache();
      if (to === '*') {
        for (const peerWs of this.guestsByPid.values()) {
          if (peerWs !== ws) {
            this.sendRawText(peerWs, framed);
          }
        }
      } else if (to === '~') {
        for (const [peerPid, peerWs] of this.guestsByPid) {
          if (peerWs === ws) continue;
          const peerAtt = this.socketAttachments.get(peerWs);
          if (peerAtt?.role !== 'spec' && this.p2pPids.has(peerPid)) continue;
          this.sendRawText(peerWs, framed);
        }
      } else {
        const targetPid = Number(to);
        if (!Number.isInteger(targetPid) || targetPid <= 0) return;
        const peerWs = this.guestsByPid.get(targetPid);
        if (peerWs && peerWs !== ws) {
          this.sendRawText(peerWs, framed);
        }
      }
      return;
    }

    // 3. Spectator read-only guard: strictly parse JSON and allow only pi / sync / chat / switch_role
    if (att.role === 'spec') {
      const specBody = textPayload.startsWith('0|') ? textPayload.slice(2) : textPayload;
      let specMsg: Record<string, unknown> | null = null;
      try {
        const raw = JSON.parse(specBody) as unknown;
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          specMsg = raw as Record<string, unknown>;
        }
      } catch {
        return;
      }
      if (!specMsg) return;
      if (specMsg.t === 'chat') {
        if (typeof specMsg.text === 'string') {
          this.handleChatMessage(ws, att, specMsg);
          return;
        }
        // Preserve legacy spectator chat relay `{ t: 'chat', m: '...' }` while enforcing rate-limit & length cap
        if (!textPayload.startsWith('0|') && typeof specMsg.m === 'string') {
          const cleanLegacy = specMsg.m
            .replace(/[\u0000-\u001f\u007f]/g, '')
            .trim()
            .slice(0, CHAT_MAX_TEXT_LEN);
          if (!cleanLegacy) return;
          const rl = this.checkChatRateLimit(att.pid);
          if (!rl.allowed) return;
        } else {
          return;
        }
      }
      if (specMsg.t === 'switch_role') {
        await this.handleSwitchRole(ws, att, specMsg.role);
        return;
      }
      if (specMsg.t === 'kick' || specMsg.t === 'transfer_host' || specMsg.t === 'room_lock') {
        this.sendSandstormSys(ws, {
          t: 'error',
          code: 'forbidden',
          msg: '仅房主可执行此操作',
        });
        return;
      }
      if (
        textPayload.startsWith('0|') ||
        (specMsg.t !== 'pi' && specMsg.t !== 'sync' && specMsg.t !== 'chat')
      ) {
        return;
      }
    }

    // 4. Guest DO-level control frames (chat, switch_role, vrtc, non-host governance denial, co-op checkpoints)
    if (
      att.role === 'guest' &&
      (textPayload.startsWith('0|') ||
        textPayload.includes('"chat"') ||
        textPayload.includes('"switch_role"') ||
        textPayload.includes('"vrtc"') ||
        textPayload.includes('"kick"') ||
        textPayload.includes('"transfer_host"') ||
        textPayload.includes('"room_lock"') ||
        (this.meta.coopMode && textPayload.includes('"coop_cp"')))
    ) {
      const guestBody = textPayload.startsWith('0|') ? textPayload.slice(2) : textPayload;
      try {
        const raw = JSON.parse(guestBody) as unknown;
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          const msg = raw as Record<string, unknown>;
          if (msg.t === 'kick' || msg.t === 'transfer_host' || msg.t === 'room_lock') {
            this.sendSandstormSys(ws, {
              t: 'error',
              code: 'forbidden',
              msg: '仅房主可执行此操作',
            });
            return;
          }
          if (msg.t === 'chat') {
            this.handleChatMessage(ws, att, msg);
            return;
          }
          if (msg.t === 'switch_role') {
            await this.handleSwitchRole(ws, att, msg.role);
            return;
          }
          if (msg.t === 'vrtc') {
            this.handleVrtcSignal(ws, att, msg, guestBody.length);
            return;
          }
          if (this.meta.coopMode && msg.t === 'coop_cp') {
            const entry = this.recordCoopCheckpoint(
              att.pid,
              att.name,
              msg.cpIndex,
              msg.total,
              msg.elapsedMs,
            );
            if (!entry) return;
            const relayPayload = `${att.pid}|${JSON.stringify({
              t: 'coop_cp',
              pid: entry.pid,
              name: entry.name,
              cpIndex: entry.cpIndex,
              total: entry.total,
              elapsedMs: entry.elapsedMs,
            })}`;
            this.ensureSocketCache();
            if (this.hostWs && this.hostWs !== ws) {
              this.sendRawText(this.hostWs, relayPayload);
            }
            for (const peerWs of this.guestsByPid.values()) {
              if (peerWs !== ws) {
                this.sendRawText(peerWs, relayPayload);
              }
            }
            return;
          }
        }
      } catch {
        /* Fall through only if not 0|-prefixed */
      }
      if (textPayload.startsWith('0|')) {
        return;
      }
    }

    // 5. Guest -> host relay (O(1) cached host lookup, zero D1 ticks!)
    this.ensureSocketCache();
    const hostWs = this.hostWs;
    if (hostWs && hostWs !== ws) {
      this.sendRawText(hostWs, `${att.pid}|${textPayload}`);
    }
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string') {
      const byteLen =
        message instanceof ArrayBuffer
          ? message.byteLength
          : (message as ArrayBufferView).byteLength ?? 0;
      if (byteLen > MAX_SANDSTORM_TEXT_BYTES) {
        return;
      }
    } else {
      if (message === '__ping__') {
        this.sendRawText(ws, '__pong__');
        return;
      }
      if (message.length > MAX_SANDSTORM_TEXT_BYTES) {
        return;
      }
      if (
        message.length > 21_845 &&
        textEncoder.encode(message).byteLength > MAX_SANDSTORM_TEXT_BYTES
      ) {
        return;
      }
    }
    const att = this.readAttachment(ws);
    if (!att) {
      this.sendSandstormSys(ws, { t: 'error', msg: '连接上下文无效' });
      try {
        ws.close(1008, 'invalid_attachment');
      } catch {
        /* ignore */
      }
      return;
    }
    await this.handleSandstormMessage(ws, att, message);
  }

  async webSocketClose(
    ws: WebSocket,
    code = 1000,
    _reason = '',
    wasClean = true,
  ): Promise<void> {
    const isAbnormal =
      !wasClean || code === 1006 || code === 1011 || code === 1012 || code === 1013;
    await this.handleSocketDisconnect(ws, false, isAbnormal);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.handleSocketDisconnect(ws, false, true);
  }

  private async finalizeHostDeparture(
    remaining: WebSocket[],
    excludeWs?: WebSocket,
    fromGraceTimeout = false,
  ): Promise<boolean> {
    let stateDirty = false;
    this.p2pPids.clear();
    const wasLive = this.hostGraceWasLive || this.sandstormPhase !== 'lobby';
    if (this.hostGraceUntil > 0 || this.hostGraceWasLive) {
      this.hostGraceUntil = 0;
      this.hostGraceWasLive = false;
      stateDirty = true;
    }
    if (this.sandstormPhase !== 'lobby' || this.scoreRed !== 0 || this.scoreBlue !== 0) {
      this.sandstormPhase = 'lobby';
      this.scoreRed = 0;
      this.scoreBlue = 0;
      stateDirty = true;
    }

    const remainingGuests: Array<{ ws: WebSocket; att: SandstormSocketAttachment }> = [];
    const remainingSpecs: Array<{ ws: WebSocket; att: SandstormSocketAttachment }> = [];
    for (const peerWs of remaining) {
      const peerAtt = this.readAttachment(peerWs);
      if (!peerAtt) continue;
      if (peerAtt.role === 'guest') {
        remainingGuests.push({ ws: peerWs, att: peerAtt });
      } else if (peerAtt.role === 'spec') {
        remainingSpecs.push({ ws: peerWs, att: peerAtt });
      }
    }
    remainingGuests.sort(
      (a, b) => a.att.connectedAt - b.att.connectedAt || a.att.pid - b.att.pid,
    );

    if (wasLive) {
      for (const g of remainingGuests) {
        this.sendSandstormSys(g.ws, { t: 'hostleft' });
      }
      for (const s of remainingSpecs) {
        this.sendSandstormSys(s.ws, { t: 'hostleft' });
      }
    } else if (remainingGuests.length === 0 && remainingSpecs.length > 0) {
      // P3-6: Notify spectators even when the lobby host leaves with no guests to promote
      for (const s of remainingSpecs) {
        this.sendSandstormSys(s.ws, { t: 'hostleft' });
      }
    }

    if (remainingGuests.length > 0 && this.meta) {
      const nextHost = remainingGuests[0]!;
      const otherGuests = remainingGuests.slice(1);

      this.setSocketAttachment(nextHost.ws, { ...nextHost.att, role: 'host', p2p: false });
      this.meta.hostName = nextHost.att.name;
      this.meta.hostUserId = nextHost.att.userId;
      this.meta.hostRankId = nextHost.att.rankId;
      this.meta.hostAvatar = nextHost.att.avatarPreset;
      this.saveMetaToSqlite();

      this.archiveToken = crypto.randomUUID().replace(/-/g, '');
      if (!this.turnToken) {
        this.turnToken = crypto.randomUUID().replace(/-/g, '');
      }
      this.lastArchiveAt = 0;
      this.lastArchiveMatchId = '';
      stateDirty = true;

      this.logArenaEvent('info', '房主迁移完成', {
        newHostUserId: nextHost.att.userId,
        newHostPid: nextHost.att.pid,
        fromGraceTimeout,
        wasLive,
        remainingPeers: otherGuests.length,
      });

      this.sendSandstormSys(nextHost.ws, {
        t: 'promoted',
        id: nextHost.att.pid,
        code: this.meta.code,
        archiveToken: this.archiveToken,
        turnToken: this.turnToken,
        wasLive,
        userId: nextHost.att.userId,
        rankId: nextHost.att.rankId,
        avatarPreset: nextHost.att.avatarPreset,
        verified: Boolean(nextHost.att.userId),
        mode: this.meta.mode,
        mapId: this.meta.mapId,
        isRankedStandard: this.meta.isRankedStandard,
        presetId: this.meta.presetId,
        coopMode: this.meta.coopMode,
        weatherPreset: this.meta.weatherPreset,
        hasPassword: Boolean(this.meta.passwordHash),
        locked: this.meta.locked,
        region: this.meta.region,
        ...this.meta.rules,
        ...(this.meta.coopMode ? { coopCheckpoints: [...this.coopCheckpoints.values()] } : {}),
        brokenDestructibles: this.getFullyBrokenDestructibleIds(),
        breakableStages: this.getBreakableStagesPayload(),
        zombieState: this.zombieState,
        peers: otherGuests.map((g) => ({
          id: g.att.pid,
          name: g.att.name,
          userId: g.att.userId,
          rankId: g.att.rankId,
          avatarPreset: g.att.avatarPreset,
          verified: Boolean(g.att.userId),
        })),
      });

      for (const s of remainingSpecs) {
        this.sendSandstormSys(nextHost.ws, {
          t: 'spec_join',
          id: s.att.pid,
          name: s.att.name,
          userId: s.att.userId,
          rankId: s.att.rankId,
          avatarPreset: s.att.avatarPreset,
          verified: Boolean(s.att.userId),
        });
      }

      for (const g of otherGuests) {
        this.sendSandstormSys(g.ws, {
          t: 'hostup',
          name: nextHost.att.name,
          hostId: nextHost.att.pid,
          hostUserId: nextHost.att.userId,
          hostRankId: nextHost.att.rankId,
          hostAvatar: nextHost.att.avatarPreset,
          verified: Boolean(nextHost.att.userId),
        });
      }
      for (const s of remainingSpecs) {
        this.sendSandstormSys(s.ws, {
          t: 'hostup',
          name: nextHost.att.name,
          hostId: nextHost.att.pid,
          hostUserId: nextHost.att.userId,
          hostRankId: nextHost.att.rankId,
          hostAvatar: nextHost.att.avatarPreset,
          verified: Boolean(nextHost.att.userId),
        });
      }
    }

    if (fromGraceTimeout) {
      if (remainingGuests.length === 0 && this.meta) {
        this.sandstormPhase = 'lobby';
        this.scoreRed = 0;
        this.scoreBlue = 0;
        this.archiveToken = '';
        this.turnToken = '';
        this.lastArchiveAt = 0;
        this.lastArchiveMatchId = '';
        this.brokenDestructibles.clear();
        this.coopCheckpoints.clear();
        this.zombieState = createEmptyZombieState();
        stateDirty = true;
      }
      if (stateDirty) {
        this.saveSandstormStateToSqlite();
      }
      await this.syncSandstormLobbyToD1(excludeWs);
    }

    return stateDirty;
  }

  private async handleSocketDisconnect(
    ws: WebSocket,
    skipClose = false,
    isAbnormal = false,
  ): Promise<void> {
    if (this.disconnectedSockets.has(ws)) return;
    this.disconnectedSockets.add(ws);
    this.ensureSqliteInitialized();
    const att = this.readAttachment(ws);
    this.evictSocket(ws);
    if (att) {
      this.rateLimits.delete(`ss:${att.pid}`);
      this.chatRateLimits.delete(att.pid);
      this.vrtcRateLimits.delete(att.pid);
    }
    if (!skipClose) {
      try {
        if (ws.readyState !== 3) {
          ws.close(1000, '连接已关闭');
        }
      } catch {
        /* ignore */
      }
    }

    const remaining = this.getOpenSandstormSockets().filter((s) => s !== ws);
    let stateDirty = this.stateFlushDueAt > 0;

    if (att?.role === 'host') {
      const remainingGuests: Array<{ ws: WebSocket; att: SandstormSocketAttachment }> = [];
      const remainingSpecs: Array<{ ws: WebSocket; att: SandstormSocketAttachment }> = [];
      for (const peerWs of remaining) {
        const peerAtt = this.readAttachment(peerWs);
        if (!peerAtt) continue;
        if (peerAtt.role === 'guest') {
          remainingGuests.push({ ws: peerWs, att: peerAtt });
        } else if (peerAtt.role === 'spec') {
          remainingSpecs.push({ ws: peerWs, att: peerAtt });
        }
      }

      // P1-合并B: On abnormal host disconnect (1006/network drop/ws error), grant a 20s grace period
      // before migrating host so transient Wi-Fi/cellular drops do not kill an active match.
      if (
        isAbnormal &&
        !skipClose &&
        this.meta &&
        (remainingGuests.length > 0 || remainingSpecs.length > 0 || this.sandstormPhase !== 'lobby')
      ) {
        this.p2pPids.clear();
        this.hostGraceUntil = Date.now() + HOST_RECONNECT_GRACE_MS;
        this.hostGraceWasLive = this.sandstormPhase !== 'lobby';
        this.saveSandstormStateToSqlite();

        this.logArenaEvent('warn', '房主异常断线，进入 20s 重连宽限期', {
          hostUserId: att.userId,
          phase: this.sandstormPhase,
          guests: remainingGuests.length,
          specs: remainingSpecs.length,
        });

        for (const g of remainingGuests) {
          this.sendSandstormSys(g.ws, {
            t: 'host_reconnecting',
            graceMs: HOST_RECONNECT_GRACE_MS,
            hostName: att.name,
          });
        }
        for (const s of remainingSpecs) {
          this.sendSandstormSys(s.ws, {
            t: 'host_reconnecting',
            graceMs: HOST_RECONNECT_GRACE_MS,
            hostName: att.name,
          });
        }
        await this.scheduleNextAlarm();
        await this.syncSandstormLobbyToD1(ws);
        return;
      }

      if (await this.finalizeHostDeparture(remaining, ws, false)) {
        stateDirty = true;
      }
    } else if (att?.role === 'guest') {
      this.p2pPids.delete(att.pid);
      if (att.reconnectToken) {
        this.saveReconnectSlot(
          att.reconnectToken,
          att.pid,
          att.name,
          Date.now() + RECONNECT_GRACE_MS,
          att.userId,
          att.rankId,
          att.avatarPreset,
        );
      }
      for (const peerWs of remaining) {
        const peerAtt = this.readAttachment(peerWs);
        if (peerAtt && peerAtt.role === 'host') {
          this.sendSandstormSys(peerWs, { t: 'leave', id: att.pid });
          break;
        }
      }
    } else if (att?.role === 'spec') {
      // Do NOT save reconnect slots for spectators on disconnect
      for (const peerWs of remaining) {
        const peerAtt = this.readAttachment(peerWs);
        if (peerAtt && peerAtt.role === 'host') {
          this.sendSandstormSys(peerWs, { t: 'spec_leave', id: att.pid });
          break;
        }
      }
    }

    const remainingHumans = remaining.filter((s) => {
      const a = this.readAttachment(s);
      return a && (a.role === 'host' || a.role === 'guest');
    });

    if (remainingHumans.length === 0 && this.meta && !(this.hostGraceUntil > Date.now())) {
      this.p2pPids.clear();
      this.clearDeferredLobbySync();
      if (
        this.sandstormPhase !== 'lobby' ||
        this.scoreRed !== 0 ||
        this.scoreBlue !== 0 ||
        this.archiveToken !== '' ||
        this.turnToken !== '' ||
        this.brokenDestructibles.size > 0 ||
        this.coopCheckpoints.size > 0 ||
        this.zombieState.infectedPids.length > 0 ||
        this.zombieState.heroPids.length > 0 ||
        this.zombieState.supplyDrop !== null
      ) {
        this.sandstormPhase = 'lobby';
        this.scoreRed = 0;
        this.scoreBlue = 0;
        this.archiveToken = '';
        this.turnToken = '';
        this.lastArchiveAt = 0;
        this.lastArchiveMatchId = '';
        this.brokenDestructibles.clear();
        this.coopCheckpoints.clear();
        this.zombieState = createEmptyZombieState();
        stateDirty = true;
      }
      this.armIdleReclaim(Date.now());
      stateDirty = true;
      await this.scheduleNextAlarm();
    }

    if (stateDirty) {
      this.saveSandstormStateToSqlite();
    }

    await this.syncSandstormLobbyToD1(ws);
  }
}
