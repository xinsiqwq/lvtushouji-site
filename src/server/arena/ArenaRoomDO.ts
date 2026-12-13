import { DurableObject } from 'cloudflare:workers';
import {
  normalizeArenaGameMode,
  sanitizeArenaPlayerName,
  sanitizeRoomName,
} from '../../shared/arena-utils';
import {
  isValidSandstormCharm,
  isValidSandstormKnife,
  isValidSandstormSkin,
  isValidSandstormWeapon,
  mapSandstormWireMap,
  mapSandstormWireMode,
  normalizeSandstormMapId,
  sanitizeSandstormMutators,
  type SandstormMutatorId,
} from '../../shared/sandstorm-catalog';
import type {
  ArenaBotDifficulty,
  ArenaGameMode,
  ArenaLobbySummary,
  ArenaMapId,
  ArenaMatchRecord,
  ArenaPhase,
} from '../../shared/types';
import { ensureSchema } from '../db/schema';
import type { AppBindings } from '../types';

const ROOM_MAX_TTL_MS = 30 * 60 * 1000; // 30-minute hard lifetime ceiling
const EMPTY_ROOM_IDLE_MS = 90 * 1000; // 90s idle reclaim after last human leaves
const MAX_ROOM_HUMANS = 10; // Supports 5v5 Sandstorm
const MAX_ROOM_SPECTATORS = 4; // Read-only spectator seats even when room is full
const RECONNECT_GRACE_MS = 8_000; // 8s short-disconnect reconnect grace preserving pid
const MAX_SANDSTORM_HOST_MESSAGES_PER_SEC = 800;
const MAX_SANDSTORM_GUEST_MESSAGES_PER_SEC = 220;
const MAX_SANDSTORM_PENDING_MESSAGES_PER_SEC = 20;
const MAX_SANDSTORM_TEXT_BYTES = 65_536;
const ARCHIVE_COOLDOWN_MS = 5_000;
const LOBBY_D1_SYNC_COOLDOWN_MS = 2_000;
const PHASE_SYNC_BURST_WINDOW_MS = 5_000;
const PHASE_SYNC_BURST_MAX = 4;
const MAX_P2P_PIDS = 64;
const MAX_ARCHIVED_ONLINE_MATCHES = 100;
const MAX_ARCHIVED_SOLO_MATCHES = 50;
const MAX_PENDING_SOCKETS = 4;
const PENDING_HANDSHAKE_TTL_MS = 10_000;
const MAX_BROKEN_DESTRUCTIBLES = 128;
const MAX_COOP_CHECKPOINTS = 16;
const BREAKABLE_ID_RE = /^[A-Za-z0-9_.:-]{1,48}$/;

export type ArenaLobbySummaryV65 = ArenaLobbySummary & {
  isRankedStandard?: boolean;
  presetId?: string;
  coopMode?: boolean;
};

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

function parseBrokenDestructiblesJson(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: string[] = [];
    for (const item of parsed) {
      if (isValidBreakableId(item) && !out.includes(item)) {
        out.push(item);
        if (out.length >= MAX_BROKEN_DESTRUCTIBLES) break;
      }
    }
    return out;
  } catch {
    return [];
  }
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

export async function syncArenaLobbyRow(
  db: D1Database,
  summary: ArenaLobbySummaryV65,
): Promise<void> {
  await ensureSchema(db);
  const isRankedStandard = summary.isRankedStandard === false ? 0 : 1;
  const presetId = typeof summary.presetId === 'string' ? summary.presetId.trim().slice(0, 64) : '';
  const coopMode = summary.coopMode ? 1 : 0;
  await db
    .prepare(
      `INSERT INTO arena_lobbies (
         code, name, host_name, mode, map_id, is_public, phase, human_count, max_humans,
         bot_count, bot_difficulty, rounds_to_win, target_kills, score_red, score_blue,
         is_ranked_standard, preset_id, coop_mode, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(code) DO UPDATE SET
         name = excluded.name,
         host_name = excluded.host_name,
         mode = excluded.mode,
         map_id = excluded.map_id,
         is_public = excluded.is_public,
         phase = excluded.phase,
         human_count = excluded.human_count,
         max_humans = excluded.max_humans,
         bot_count = excluded.bot_count,
         bot_difficulty = excluded.bot_difficulty,
         rounds_to_win = excluded.rounds_to_win,
         target_kills = excluded.target_kills,
         score_red = excluded.score_red,
         score_blue = excluded.score_blue,
         is_ranked_standard = excluded.is_ranked_standard,
         preset_id = excluded.preset_id,
         coop_mode = excluded.coop_mode,
         updated_at = excluded.updated_at`,
    )
    .bind(
      summary.code,
      summary.name,
      summary.hostName,
      summary.mode,
      summary.mapId,
      summary.isPublic ? 1 : 0,
      summary.phase,
      summary.humanCount,
      summary.maxHumans,
      summary.botCount,
      summary.botDifficulty,
      summary.roundsToWin,
      summary.targetKills,
      summary.scoreRed,
      summary.scoreBlue,
      isRankedStandard,
      presetId,
      coopMode,
      summary.createdAt,
      summary.updatedAt,
    )
    .run();
}

export async function deleteArenaLobbyRow(db: D1Database, code: string): Promise<void> {
  await ensureSchema(db);
  await db.prepare('DELETE FROM arena_lobbies WHERE code = ?').bind(code).run();
}

export async function insertArenaMatchAndPrune(
  db: D1Database,
  record: ArenaMatchRecord,
  visitorId: string,
  userId = '',
): Promise<{ inserted: boolean }> {
  await ensureSchema(db);
  const [insertRes] = await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO arena_matches (
           id, room_code, source, mode, map_id, winner_team, score_red, score_blue,
           mvp_name, mvp_kills, mvp_deaths, mvp_headshots, duration_ms,
           player_count, bot_count, players_json, visitor_id, created_at, user_id
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        record.id,
        record.roomCode,
        record.source,
        record.mode,
        record.mapId,
        record.winnerTeam,
        record.scoreRed,
        record.scoreBlue,
        record.mvpName,
        record.mvpKills,
        record.mvpDeaths,
        record.mvpHeadshots,
        record.durationMs,
        record.playerCount,
        record.botCount,
        JSON.stringify(record.players),
        visitorId,
        record.createdAt,
        userId,
      ),
    db
      .prepare(
        `DELETE FROM arena_matches
         WHERE source = ?
           AND id NOT IN (
             SELECT id FROM arena_matches
             WHERE source = ?
             ORDER BY created_at DESC, rowid DESC
             LIMIT ?
           )`,
      )
      .bind(
        record.source,
        record.source,
        record.source === 'online' ? MAX_ARCHIVED_ONLINE_MATCHES : MAX_ARCHIVED_SOLO_MATCHES,
      ),
  ]);
  return { inserted: Number(insertRes?.meta.changes ?? 0) > 0 };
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
  private brokenDestructibles = new Set<string>();
  private coopCheckpoints = new Map<number, CoopCheckpointEntry>();
  private zombieState: ZombieRoomState = createEmptyZombieState();
  private socketAttachments = new Map<WebSocket, SandstormSocketAttachment>();
  private hostWs: WebSocket | null = null;
  private guestsByPid = new Map<number, WebSocket>();
  private p2pPids = new Set<number>();
  private lastLobbyOptsSyncAt = 0;
  private lastScoreSyncAt = 0;
  private phaseSyncTimestamps: number[] = [];
  private deferredLobbySyncTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingLobbyD1Sync = false;
  private socketCacheHydrated = false;
  private sqliteInitialized = false;
  private disconnectedSockets = new WeakSet<WebSocket>();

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

    this.loadStateFromSqlite();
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
    this.saveSandstormStateToSqlite();
    return entry;
  }

  private allocateSandstormPid(): number {
    const rows = this.ctx.storage.sql
      .exec<{ next_pid: number }>('SELECT next_pid FROM sandstorm_state WHERE id = 1')
      .toArray();
    const current = rows[0] ? Math.max(1, Number(rows[0].next_pid)) : 1;
    this.ctx.storage.sql.exec(
      `INSERT INTO sandstorm_state (
         id, next_pid, phase, archive_token, turn_token, last_archive_at, last_archive_match_id, score_red, score_blue, broken_destructibles_json, coop_cp_json
       ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET next_pid = excluded.next_pid`,
      current + 1,
      this.sandstormPhase,
      this.archiveToken,
      this.turnToken,
      this.lastArchiveAt,
      this.lastArchiveMatchId,
      this.scoreRed,
      this.scoreBlue,
      JSON.stringify([...this.brokenDestructibles]),
      this.serializeCoopCheckpoints(),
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
      return;
    }

    const parsedMutators = parseMutatorsJson(row.mutators_json);
    const parsedPresetId = typeof row.preset_id === 'string' ? row.preset_id.trim().slice(0, 64) : '';
    const parsedCoopMode = Number(row.coop_mode) === 1;
    const defaultStandard = !parsedPresetId && !parsedCoopMode && parsedMutators.length === 0;
    const parsedRankedStandard =
      row.is_ranked_standard === undefined || row.is_ranked_standard === null
        ? defaultStandard
        : Number(row.is_ranked_standard) === 1 && defaultStandard;

    this.meta = {
      code: row.code,
      name: row.name,
      hostName: row.host_name,
      hostUserId: typeof row.host_user_id === 'string' ? row.host_user_id : '',
      hostRankId: typeof row.host_rank_id === 'string' && row.host_rank_id ? row.host_rank_id : 'private',
      hostAvatar: typeof row.host_avatar === 'string' && row.host_avatar ? row.host_avatar : 'orbit',
      mode: normalizeArenaMode(row.mode),
      mapId: normalizeArenaMapId(row.map_id),
      mutators: parsedMutators,
      isPublic: Number(row.is_public) === 1,
      maxHumans: Math.max(2, Math.min(MAX_ROOM_HUMANS, Number(row.max_humans) || MAX_ROOM_HUMANS)),
      botCount: Math.max(0, Math.min(10, Number(row.bot_count) || 0)),
      botDifficulty:
        row.bot_difficulty === 'rookie' || row.bot_difficulty === 'commander'
          ? row.bot_difficulty
          : 'veteran',
      roundsToWin: Math.max(1, Math.min(9, Number(row.rounds_to_win) || 5)),
      targetKills: Math.max(1, Math.min(50, Number(row.target_kills) || 25)),
      isRankedStandard: parsedRankedStandard,
      presetId: parsedPresetId,
      coopMode: parsedCoopMode,
      createdAt: row.created_at,
      expiresAt: Number(row.expires_at),
    };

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
      }>(
        'SELECT phase, archive_token, turn_token, last_archive_at, last_archive_match_id, score_red, score_blue, broken_destructibles_json, coop_cp_json FROM sandstorm_state WHERE id = 1',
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
      this.brokenDestructibles = new Set(
        parseBrokenDestructiblesJson(state.broken_destructibles_json),
      );
      this.coopCheckpoints = parseCoopCheckpointsJson(state.coop_cp_json);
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
    }
  }

  private saveMetaToSqlite(): void {
    if (!this.meta) return;
    this.ctx.storage.sql.exec(
      `INSERT OR REPLACE INTO room_meta (
         id, code, name, host_name, host_user_id, host_rank_id, host_avatar, mode, map_id, mutators_json, is_public, max_humans, bot_count,
         bot_difficulty, rounds_to_win, target_kills, is_ranked_standard, preset_id, coop_mode, created_at, expires_at
       ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      this.meta.createdAt,
      this.meta.expiresAt,
    );
  }

  private saveSandstormStateToSqlite(): void {
    this.ctx.storage.sql.exec(
      `INSERT INTO sandstorm_state (
         id, next_pid, phase, archive_token, turn_token, last_archive_at, last_archive_match_id, score_red, score_blue, broken_destructibles_json, coop_cp_json
       ) VALUES (1, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         phase = excluded.phase,
         archive_token = excluded.archive_token,
         turn_token = excluded.turn_token,
         last_archive_at = excluded.last_archive_at,
         last_archive_match_id = excluded.last_archive_match_id,
         score_red = excluded.score_red,
         score_blue = excluded.score_blue,
         broken_destructibles_json = excluded.broken_destructibles_json,
         coop_cp_json = excluded.coop_cp_json`,
      this.sandstormPhase,
      this.archiveToken,
      this.turnToken,
      this.lastArchiveAt,
      this.lastArchiveMatchId,
      this.scoreRed,
      this.scoreBlue,
      JSON.stringify([...this.brokenDestructibles]),
      this.serializeCoopCheckpoints(),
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
      createdAt: this.meta.createdAt,
      updatedAt: new Date().toISOString(),
    };
  }

  private clearDeferredLobbySync(): void {
    if (this.deferredLobbySyncTimer !== null) {
      clearTimeout(this.deferredLobbySyncTimer);
      this.deferredLobbySyncTimer = null;
    }
    this.pendingLobbyD1Sync = false;
  }

  private scheduleDeferredLobbySync(delayMs: number): void {
    this.pendingLobbyD1Sync = true;
    if (this.deferredLobbySyncTimer !== null) return;
    const waitMs = Math.max(50, Math.min(LOBBY_D1_SYNC_COOLDOWN_MS, Math.ceil(delayMs)));
    this.deferredLobbySyncTimer = setTimeout(() => {
      this.deferredLobbySyncTimer = null;
      if (!this.pendingLobbyD1Sync || !this.meta) return;
      this.pendingLobbyD1Sync = false;
      const flushedAt = Date.now();
      this.lastLobbyOptsSyncAt = flushedAt;
      this.lastScoreSyncAt = flushedAt;
      this.ctx.waitUntil(this.syncSandstormLobbyToD1());
    }, waitMs);
  }

  private async syncSandstormLobbyToD1(excludeWs?: WebSocket): Promise<void> {
    this.clearDeferredLobbySync();
    const summary = this.buildSandstormLobbySummary(excludeWs);
    if (!summary) return;
    try {
      await syncArenaLobbyRow(this.env.DB, summary);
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
    try {
      this.ctx.storage.sql.exec('DELETE FROM room_meta');
      this.ctx.storage.sql.exec('DELETE FROM sandstorm_state');
      this.ctx.storage.sql.exec('DELETE FROM sandstorm_reconnect');
      this.ctx.storage.sql.exec('DELETE FROM sandstorm_participants');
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
    const sockets = this.getOpenSandstormSockets();
    const activeHumans = sockets.filter((ws) => {
      const att = this.readAttachment(ws);
      return att && (att.role === 'host' || att.role === 'guest');
    });
    if (!this.meta || Date.now() >= this.meta.expiresAt || activeHumans.length === 0) {
      await this.destroyRoom('房间超时自动回收', 1000);
      return;
    }
    // Still active and within 30-min lifetime: schedule hard expiration alarm
    await this.ctx.storage.setAlarm(this.meta.expiresAt);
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
      const computedStandard = !presetId && !coopMode && mutators.length === 0;
      const isRankedStandard = payload.isRankedStandard === false ? false : computedStandard;

      this.meta = {
        code: payload.code.toUpperCase(),
        name: sanitizeRoomName(payload.name),
        hostName: sanitizeArenaPlayerName(payload.hostName),
        hostUserId: typeof payload.hostUserId === 'string' ? payload.hostUserId.trim().slice(0, 64) : '',
        hostRankId: typeof payload.hostRankId === 'string' && payload.hostRankId ? payload.hostRankId.trim().slice(0, 32) : 'private',
        hostAvatar: typeof payload.hostAvatar === 'string' && payload.hostAvatar ? payload.hostAvatar.trim().slice(0, 24) : 'orbit',
        mode: normalizeArenaMode(payload.mode),
        mapId: normalizeArenaMapId(payload.mapId),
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
        roundsToWin: Math.max(1, Math.min(9, Math.round(payload.roundsToWin ?? 5))),
        targetKills: Math.max(1, Math.min(50, Math.round(payload.targetKills ?? 25))),
        isRankedStandard,
        presetId,
        coopMode,
        createdAt,
        expiresAt,
      };
      this.clearDeferredLobbySync();
      this.p2pPids.clear();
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

      this.saveMetaToSqlite();
      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO sandstorm_state (id, next_pid, phase, archive_token, turn_token, last_archive_at, last_archive_match_id, score_red, score_blue, broken_destructibles_json, coop_cp_json) VALUES (1, 1, 'lobby', '', ?, 0, '', 0, 0, '[]', '{}')",
        this.turnToken,
      );
      this.ctx.storage.sql.exec('DELETE FROM sandstorm_reconnect');
      this.ctx.storage.sql.exec('DELETE FROM sandstorm_participants');
      // Idle reclaim if creator never joins within 90s; refreshed on WS connect
      await this.ctx.storage.setAlarm(Math.min(expiresAt, now + EMPTY_ROOM_IDLE_MS));
      await this.syncSandstormLobbyToD1();

      const summary = this.buildSandstormLobbySummary()!;
      return Response.json({ room: summary }, { status: 201 });
    }

    if (request.method === 'GET' && url.pathname === '/status') {
      if (!this.meta) {
        this.loadStateFromSqlite();
      }
      if (!this.meta || Date.now() >= this.meta.expiresAt) {
        return Response.json({ error: '房间不存在或已过期' }, { status: 404 });
      }
      return Response.json({
        room: this.buildSandstormLobbySummary(),
        brokenDestructibles: [...this.brokenDestructibles],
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

      // Evict stale unauthenticated pending sockets (>10s) and count active humans / spectators separately
      const now = Date.now();
      const wantsSpec = url.searchParams.get('role') === 'spec';
      let activeHumanCount = 0;
      let activeSpecCount = 0;
      let pendingCount = 0;
      for (const existingWs of this.getOpenSandstormSockets()) {
        const existingAtt = this.readAttachment(existingWs);
        if (!existingAtt) continue;
        if (existingAtt.role === 'pending') {
          if (now - existingAtt.connectedAt >= PENDING_HANDSHAKE_TTL_MS) {
            this.evictSocket(existingWs);
            this.rateLimits.delete(`ss:${existingAtt.pid}`);
            try {
              existingWs.close(1008, 'handshake_timeout');
            } catch {
              /* ignore */
            }
          } else {
            pendingCount += 1;
          }
        } else if (existingAtt.role === 'host' || existingAtt.role === 'guest') {
          activeHumanCount += 1;
        } else if (existingAtt.role === 'spec') {
          activeSpecCount += 1;
        }
      }

      if (wantsSpec) {
        if (activeSpecCount >= MAX_ROOM_SPECTATORS) {
          return Response.json({ error: '观战席位已满' }, { status: 409 });
        }
      } else if (activeHumanCount >= this.meta.maxHumans) {
        return Response.json({ error: '房间人数已满（可尝试以观战模式进入）' }, { status: 409 });
      }
      if (pendingCount >= MAX_PENDING_SOCKETS) {
        return Response.json({ error: '正在加入房间的连接过多，请稍后重试' }, { status: 429 });
      }

      const pid = this.allocateSandstormPid();
      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];
      this.ctx.acceptWebSocket(server, ['sandstorm']);

      const userId = (request.headers.get('x-arena-user-id') || '').trim().slice(0, 64);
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

  private async handleSandstormMessage(
    ws: WebSocket,
    att: SandstormSocketAttachment,
    message: string | ArrayBuffer,
  ): Promise<void> {
    this.ensureSqliteInitialized();
    if (!this.meta) {
      this.loadStateFromSqlite();
    }
    if (!this.meta || Date.now() >= this.meta.expiresAt) {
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

    // Binary fast-path for authenticated Sandstorm peers (magic byte 0x01 or host 0x02 + 2-byte target/source pid)
    if (att.role !== 'pending' && typeof message !== 'string') {
      if (att.role === 'spec') return;
      const bytes = message instanceof ArrayBuffer ? new Uint8Array(message) : new Uint8Array(message);
      if (bytes.byteLength > MAX_SANDSTORM_TEXT_BYTES) return;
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
        this.sendSandstormSys(ws, { t: 'error', msg: '握手消息无效' });
        try {
          ws.close(1008, 'invalid_hello');
        } catch {
          /* ignore */
        }
        return;
      }

      // ALWAYS use server-verified displayName when authenticated; never let client parsed.name override it
      const name = att.userId
        ? sanitizeArenaPlayerName(att.name, '火星特勤')
        : att.name && att.name !== '玩家'
          ? att.name
          : sanitizeArenaPlayerName(parsed.name, '玩家');
      const verified = Boolean(att.userId);
      const peers = this.getOpenSandstormSockets();
      const nowMs = Date.now();
      this.pruneExpiredReconnectSlots(nowMs);

      if (att.userId && (await this.isUserBannedInD1(att.userId))) {
        this.rejectBannedSocket(ws, att.userId);
        return;
      }

      if (parsed.role === 'spec') {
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
          this.sendSandstormSys(ws, { t: 'error', msg: '观战席位已满' });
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
          mutators: [...this.meta.mutators],
          isRankedStandard: this.meta.isRankedStandard,
          presetId: this.meta.presetId,
          coopMode: this.meta.coopMode,
          ...(this.meta.coopMode ? { coopCheckpoints: [...this.coopCheckpoints.values()] } : {}),
          brokenDestructibles: [...this.brokenDestructibles],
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
        if (activeHumans > 0) {
          await this.ctx.storage.setAlarm(this.meta.expiresAt);
        }
        return;
      }

      if (att.userId) {
        for (const peerWs of peers) {
          if (peerWs === ws) continue;
          const peerAtt = this.readAttachment(peerWs);
          if (!peerAtt) continue;
          if (
            (peerAtt.role === 'host' || peerAtt.role === 'guest') &&
            peerAtt.userId === att.userId
          ) {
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
          this.sendSandstormSys(ws, { t: 'error', msg: '房间已有房主，请选择加入房间' });
          try {
            ws.close(1008, 'host_exists');
          } catch {
            /* ignore */
          }
          return;
        }

        if (this.meta.hostUserId && att.userId !== this.meta.hostUserId) {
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

        this.p2pPids.clear();
        const nextAtt: SandstormSocketAttachment = { ...att, role: 'host', name };
        this.setSocketAttachment(ws, nextAtt);
        this.meta.hostName = name;
        this.meta.hostUserId = att.userId;
        this.meta.hostRankId = att.rankId;
        this.meta.hostAvatar = att.avatarPreset;
        this.saveMetaToSqlite();
        this.recordSandstormParticipant(att.pid, att.userId, name, att.rankId);

        let tokensDirty = false;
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

        this.sendSandstormSys(ws, {
          t: 'welcome',
          id: att.pid,
          role: 'host',
          code: this.meta.code,
          archiveToken: this.archiveToken,
          turnToken: this.turnToken,
          userId: att.userId,
          rankId: att.rankId,
          avatarPreset: att.avatarPreset,
          verified,
          mutators: [...this.meta.mutators],
          isRankedStandard: this.meta.isRankedStandard,
          presetId: this.meta.presetId,
          coopMode: this.meta.coopMode,
          ...(this.meta.coopMode ? { coopCheckpoints: [...this.coopCheckpoints.values()] } : {}),
          brokenDestructibles: [...this.brokenDestructibles],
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
        await this.ctx.storage.setAlarm(this.meta.expiresAt);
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
        this.sendSandstormSys(ws, { t: 'error', msg: '房间人数已满' });
        try {
          ws.close(1008, 'room_full');
        } catch {
          /* ignore */
        }
        return;
      }

      // Check 8-second SQLite-persisted reconnect grace slot to preserve original pid/stats across hibernation
      const suppliedToken =
        typeof parsed.reconnectToken === 'string' ? parsed.reconnectToken.trim() : '';
      let effectivePid = att.pid;
      let rejoined = false;
      if (suppliedToken) {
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
        mutators: [...this.meta.mutators],
        isRankedStandard: this.meta.isRankedStandard,
        presetId: this.meta.presetId,
        coopMode: this.meta.coopMode,
        ...(this.meta.coopMode ? { coopCheckpoints: [...this.coopCheckpoints.values()] } : {}),
        brokenDestructibles: [...this.brokenDestructibles],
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
      await this.ctx.storage.setAlarm(this.meta.expiresAt);
      await this.syncSandstormLobbyToD1();
      return;
    }

    // 2. Host -> guest(s) relay (64Hz zero-D1-tick fast path!)
    if (att.role === 'host') {
      const sep = textPayload.indexOf('|');
      if (sep < 1) return;
      const to = textPayload.slice(0, sep);
      const bodyJson = textPayload.slice(sep + 1);

      // Host-to-DO control frames (e.g. 0|{"t":"p2p_set","pids":[...]})
      if (to === '0') {
        try {
          const raw = JSON.parse(bodyJson) as unknown;
          if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
            const ctrl = raw as { t?: unknown; pids?: unknown };
            if (ctrl.t === 'p2p_set' && Array.isArray(ctrl.pids)) {
              this.p2pPids.clear();
              const maxCount = Math.min(ctrl.pids.length, MAX_P2P_PIDS);
              for (let i = 0; i < maxCount; i += 1) {
                const rawPid = ctrl.pids[i];
                if (typeof rawPid === 'number' && Number.isInteger(rawPid) && rawPid > 0) {
                  this.p2pPids.add(rawPid);
                }
              }
            }
          }
        } catch {
          /* Ignore malformed host control frame */
        }
        return;
      }

      const framed = `${att.pid}|${bodyJson}`;

      // Zero-parse fast path for 64Hz `"t":"s"` snapshots & rosters; only inspect rare control/state broadcasts
      if (
        (to === '*' || to === '~') &&
        (bodyJson.includes('"t":"lobby"') ||
          bodyJson.includes('"t":"start"') ||
          bodyJson.includes('"t":"end"') ||
          bodyJson.includes('"t":"score"') ||
          bodyJson.includes('"t":"round_start"') ||
          bodyJson.includes('"t":"breakable_') ||
          bodyJson.includes('"t":"zombie_') ||
          bodyJson.includes('"t":"coop_cp"'))
      ) {
        try {
          const ctrl = JSON.parse(bodyJson) as {
            t?: string;
            ing?: boolean;
            opts?: { mode?: string; map?: string; mutators?: unknown; coopMode?: unknown };
            sc?: unknown;
            id?: unknown;
            broken?: unknown;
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

          if (ctrl.t === 'coop_cp' && this.meta.coopMode) {
            this.recordCoopCheckpoint(
              att.pid,
              att.name,
              ctrl.cpIndex,
              ctrl.total,
              ctrl.elapsedMs,
            );
          } else if (ctrl.t === 'breakable_break' || (ctrl.t === 'breakable_hit' && ctrl.broken === true)) {
            if (
              isValidBreakableId(ctrl.id) &&
              !this.brokenDestructibles.has(ctrl.id) &&
              this.brokenDestructibles.size < MAX_BROKEN_DESTRUCTIBLES
            ) {
              this.brokenDestructibles.add(ctrl.id);
              this.saveSandstormStateToSqlite();
            }
          } else if (ctrl.t === 'breakable_sync' && Array.isArray(ctrl.broken)) {
            const nextBroken = new Set<string>();
            for (const item of ctrl.broken) {
              if (isValidBreakableId(item)) {
                nextBroken.add(item);
                if (nextBroken.size >= MAX_BROKEN_DESTRUCTIBLES) break;
              }
            }
            this.brokenDestructibles = nextBroken;
            this.saveSandstormStateToSqlite();
          } else if (ctrl.t === 'breakable_reset' || ctrl.t === 'round_start') {
            const hadBroken = this.brokenDestructibles.size > 0;
            this.brokenDestructibles.clear();
            this.zombieState = createEmptyZombieState();
            if (hadBroken) {
              this.saveSandstormStateToSqlite();
            }
          } else if (ctrl.t === 'zombie_infect') {
            const pidList: number[] = [];
            const singlePid = Number(ctrl.pid ?? ctrl.actorId);
            if (Number.isInteger(singlePid) && singlePid > 0) pidList.push(singlePid);
            if (Array.isArray(ctrl.pids)) {
              for (const p of ctrl.pids) {
                const n = Number(p);
                if (Number.isInteger(n) && n > 0) pidList.push(n);
              }
            }
            for (const pid of pidList) {
              if (!this.zombieState.infectedPids.includes(pid) && this.zombieState.infectedPids.length < 32) {
                this.zombieState.infectedPids.push(pid);
              }
            }
          } else if (ctrl.t === 'zombie_hero') {
            const heroPid = Number(ctrl.pid ?? ctrl.actorId);
            if (
              Number.isInteger(heroPid) &&
              heroPid > 0 &&
              !this.zombieState.heroPids.includes(heroPid) &&
              this.zombieState.heroPids.length < 16
            ) {
              this.zombieState.heroPids.push(heroPid);
            }
          } else if (ctrl.t === 'zombie_supply') {
            if (ctrl.active === false || ctrl.pickedUp === true) {
              this.zombieState.supplyDrop = null;
            } else {
              const sid = isValidBreakableId(ctrl.id) ? ctrl.id : 'supply_1';
              const sx = Number(ctrl.x);
              const sy = Number(ctrl.y);
              const sz = Number(ctrl.z);
              this.zombieState.supplyDrop = {
                id: sid,
                x: Number.isFinite(sx) ? Math.round(sx * 100) / 100 : 0,
                y: Number.isFinite(sy) ? Math.round(sy * 100) / 100 : 0,
                z: Number.isFinite(sz) ? Math.round(sz * 100) / 100 : 0,
                active: true,
              };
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
            const nextStandard =
              !this.meta.presetId && !this.meta.coopMode && this.meta.mutators.length === 0;
            if (nextStandard !== this.meta.isRankedStandard) {
              this.meta.isRankedStandard = nextStandard;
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

    // 3. Spectator read-only guard: strictly parse JSON and allow only pi / sync / chat
    if (att.role === 'spec') {
      let specMsg: Record<string, unknown> | null = null;
      try {
        const raw = JSON.parse(textPayload) as unknown;
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          specMsg = raw as Record<string, unknown>;
        }
      } catch {
        return;
      }
      if (
        !specMsg ||
        (specMsg.t !== 'pi' && specMsg.t !== 'sync' && specMsg.t !== 'chat')
      ) {
        return;
      }
    }

    // 4. Co-op parkour/trial checkpoint relay (guest -> host + all peers in co-op rooms)
    if (att.role === 'guest' && this.meta.coopMode && textPayload.includes('"t":"coop_cp"')) {
      try {
        const raw = JSON.parse(textPayload) as unknown;
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          const msg = raw as {
            t?: unknown;
            cpIndex?: unknown;
            total?: unknown;
            elapsedMs?: unknown;
          };
          if (msg.t === 'coop_cp') {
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
        /* Fall through to normal guest->host relay */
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

  async webSocketClose(ws: WebSocket): Promise<void> {
    await this.handleSocketDisconnect(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.handleSocketDisconnect(ws);
  }

  private async handleSocketDisconnect(ws: WebSocket, skipClose = false): Promise<void> {
    if (this.disconnectedSockets.has(ws)) return;
    this.disconnectedSockets.add(ws);
    this.ensureSqliteInitialized();
    const att = this.readAttachment(ws);
    this.evictSocket(ws);
    if (att) {
      this.rateLimits.delete(`ss:${att.pid}`);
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
    let stateDirty = false;

    if (att?.role === 'host') {
      this.p2pPids.clear();
      const wasLive = this.sandstormPhase !== 'lobby';
      if (wasLive) {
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
      }

      if (remainingGuests.length > 0 && this.meta) {
        const nextHost = remainingGuests[0]!;
        const otherGuests = remainingGuests.slice(1);

        this.setSocketAttachment(nextHost.ws, { ...nextHost.att, role: 'host' });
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
          isRankedStandard: this.meta.isRankedStandard,
          presetId: this.meta.presetId,
          coopMode: this.meta.coopMode,
          ...(this.meta.coopMode ? { coopCheckpoints: [...this.coopCheckpoints.values()] } : {}),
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

    if (remainingHumans.length === 0 && this.meta) {
      this.p2pPids.clear();
      this.clearDeferredLobbySync();
      if (
        this.sandstormPhase !== 'lobby' ||
        this.scoreRed !== 0 ||
        this.scoreBlue !== 0 ||
        this.archiveToken !== '' ||
        this.turnToken !== '' ||
        this.brokenDestructibles.size > 0 ||
        this.coopCheckpoints.size > 0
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
      const nextAlarm = Math.min(this.meta.expiresAt, Date.now() + EMPTY_ROOM_IDLE_MS);
      await this.ctx.storage.setAlarm(nextAlarm);
    }

    if (stateDirty) {
      this.saveSandstormStateToSqlite();
    }

    await this.syncSandstormLobbyToD1(ws);
  }
}
