import {
  type ArenaLobbySummary,
  type ArenaMatchRecord,
  type ArenaRegionHint,
} from '../../shared/types';
import {
  SANDSTORM_MAX_ACTIVE_NADES,
  sanitizeSniperDuelRules,
  type SandstormSniperDuelRules,
} from '../../shared/sandstorm-catalog';
import {
  ensureSchema,
} from '../db/schema';

export const MAX_ROOM_HUMANS = 10; // Supports 5v5 Sandstorm
const MAX_ARCHIVED_ONLINE_MATCHES = 100;
const MAX_ARCHIVED_SOLO_MATCHES = 50;
const VALID_ARENA_REGIONS = new Set<ArenaRegionHint>([
  'apac',
  'apac-ne',
  'apac-se',
  'wnam',
  'enam',
  'weur',
]);
export type ArenaLobbySummaryV65 = ArenaLobbySummary & {
  isRankedStandard?: boolean;
  presetId?: string;
  coopMode?: boolean;
  hasPassword?: boolean;
  locked?: boolean;
  region?: ArenaRegionHint;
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

export type RoomExtendedRules = {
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

export function normalizeArenaRegion(raw: unknown): ArenaRegionHint {
  if (typeof raw === 'string' && VALID_ARENA_REGIONS.has(raw as ArenaRegionHint)) {
    return raw as ArenaRegionHint;
  }
  return 'apac';
}

export function sanitizeRoomExtendedRules(raw: unknown): RoomExtendedRules {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  const out: RoomExtendedRules = {};
  if (typeof obj.sameLoadout === 'boolean') {
    out.sameLoadout = obj.sameLoadout;
    if (obj.sameLoadout && typeof obj.kitVersion === 'number') out.kitVersion = obj.kitVersion;
  }
  if (typeof obj.extendedKits === 'boolean') {
    out.extendedKits = obj.extendedKits;
  }
  if (typeof obj.infiniteNades === 'boolean') {
    out.infiniteNades = obj.infiniteNades;
    if (obj.infiniteNades) {
      const rawCap = Number(obj.maxActiveNades);
      out.maxActiveNades =
        Number.isInteger(rawCap) && rawCap >= 1 && rawCap <= SANDSTORM_MAX_ACTIVE_NADES
          ? rawCap
          : SANDSTORM_MAX_ACTIVE_NADES;
    }
  } else if (
    typeof obj.maxActiveNades === 'number' &&
    Number.isInteger(obj.maxActiveNades) &&
    obj.maxActiveNades >= 1 &&
    obj.maxActiveNades <= SANDSTORM_MAX_ACTIVE_NADES
  ) {
    out.maxActiveNades = obj.maxActiveNades;
  }
  if (obj.sniperDuel && typeof obj.sniperDuel === 'object' && !Array.isArray(obj.sniperDuel)) {
    out.sniperDuel = sanitizeSniperDuelRules(obj.sniperDuel);
  }
  if (Array.isArray(obj.activeRuleTags)) {
    const cleanTags = obj.activeRuleTags
      .filter((t): t is string => typeof t === 'string')
      .map((t) => t.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 32))
      .filter(Boolean)
      .slice(0, 8);
    if (cleanTags.length > 0) {
      out.activeRuleTags = cleanTags;
    }
  }
  if (typeof obj.ctSize === 'number' && Number.isInteger(obj.ctSize) && obj.ctSize >= 1 && obj.ctSize <= 5) {
    out.ctSize = obj.ctSize;
  }
  if (typeof obj.tSize === 'number' && Number.isInteger(obj.tSize) && obj.tSize >= 1 && obj.tSize <= 5) {
    out.tSize = obj.tSize;
  }
  if (typeof obj.allVsAi === 'boolean') {
    out.allVsAi = obj.allVsAi;
  }
  if (
    typeof obj.startMoney === 'number' &&
    Number.isInteger(obj.startMoney) &&
    obj.startMoney >= 0 &&
    obj.startMoney <= 16_000
  ) {
    out.startMoney = obj.startMoney;
  }
  if (typeof obj.halftimeSwap === 'boolean') {
    out.halftimeSwap = obj.halftimeSwap;
  }
  if (typeof obj.tacticalTimeout === 'boolean') {
    out.tacticalTimeout = obj.tacticalTimeout;
  }
  return out;
}

export function parseRoomExtendedRulesJson(raw: unknown): RoomExtendedRules {
  if (typeof raw !== 'string' || !raw) return {};
  try {
    return sanitizeRoomExtendedRules(JSON.parse(raw));
  } catch {
    return {};
  }
}

const ARENA_LOBBY_EXTRA_COLUMNS: ReadonlyArray<{ column: string; alterSql: string }> = [
  {
    column: 'has_password',
    alterSql: 'ALTER TABLE arena_lobbies ADD COLUMN has_password INTEGER NOT NULL DEFAULT 0',
  },
  {
    column: 'locked',
    alterSql: 'ALTER TABLE arena_lobbies ADD COLUMN locked INTEGER NOT NULL DEFAULT 0',
  },
  {
    column: 'region',
    alterSql: "ALTER TABLE arena_lobbies ADD COLUMN region TEXT NOT NULL DEFAULT 'apac'",
  },
  {
    column: 'host_user_id',
    alterSql: "ALTER TABLE arena_lobbies ADD COLUMN host_user_id TEXT NOT NULL DEFAULT ''",
  },
  {
    column: 'extra_json',
    alterSql: "ALTER TABLE arena_lobbies ADD COLUMN extra_json TEXT NOT NULL DEFAULT '{}'",
  },
];
const arenaLobbyExtraReady = new WeakSet<D1Database>();
const arenaLobbyExtraPromises = new WeakMap<D1Database, Promise<void>>();
export async function ensureArenaLobbyExtraColumns(db: D1Database, force = false): Promise<void> {
  if (!force && arenaLobbyExtraReady.has(db)) return;
  if (!force) {
    const existingPromise = arenaLobbyExtraPromises.get(db);
    if (existingPromise) return existingPromise;
  }
  const run = (async () => {
    const info = await db.prepare('PRAGMA table_info(arena_lobbies)').all<{ name?: string }>();
    const existingCols = new Set((info.results ?? []).map((c) => c.name || ''));
    for (const col of ARENA_LOBBY_EXTRA_COLUMNS) {
      if (!existingCols.has(col.column)) {
        try {
          await db.prepare(col.alterSql).run();
        } catch (err) {
          if (!String(err).toLowerCase().includes('duplicate column')) {
            throw err;
          }
        }
      }
    }
    arenaLobbyExtraReady.add(db);
  })();
  arenaLobbyExtraPromises.set(db, run);
  try {
    await run;
  } finally {
    if (arenaLobbyExtraPromises.get(db) === run) {
      arenaLobbyExtraPromises.delete(db);
    }
  }
}

export async function syncArenaLobbyRow(
  db: D1Database,
  summary: ArenaLobbySummaryV65,
  internalMeta?: { hostUserId?: string; activeUserIds?: string[] },
): Promise<void> {
  await ensureSchema(db);
  await ensureArenaLobbyExtraColumns(db);
  const isRankedStandard = summary.isRankedStandard === false ? 0 : 1;
  const presetId = typeof summary.presetId === 'string' ? summary.presetId.trim().slice(0, 64) : '';
  const coopMode = summary.coopMode ? 1 : 0;
  const hasPassword = summary.hasPassword ? 1 : 0;
  const locked = summary.locked ? 1 : 0;
  const region = normalizeArenaRegion(summary.region);
  const hostUserId =
    typeof internalMeta?.hostUserId === 'string' ? internalMeta.hostUserId.trim().slice(0, 64) : '';
  const extraPayload: Record<string, unknown> = {};
  if (Array.isArray(internalMeta?.activeUserIds) && internalMeta.activeUserIds.length > 0) {
    extraPayload.activeUserIds = [...new Set(internalMeta.activeUserIds.filter((id) => typeof id === 'string' && id.length > 0))].slice(0, MAX_ROOM_HUMANS);
  }
  const rules = sanitizeRoomExtendedRules(summary);
  Object.assign(extraPayload, rules);
  const extraJson = JSON.stringify(extraPayload);

  const runUpsert = async (): Promise<void> => {
    await db
      .prepare(
        `INSERT INTO arena_lobbies (
           code, name, host_name, mode, map_id, is_public, phase, human_count, max_humans,
           bot_count, bot_difficulty, rounds_to_win, target_kills, score_red, score_blue,
           is_ranked_standard, preset_id, coop_mode, has_password, locked, region, host_user_id, extra_json,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
           has_password = excluded.has_password,
           locked = excluded.locked,
           region = excluded.region,
           host_user_id = excluded.host_user_id,
           extra_json = excluded.extra_json,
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
        hasPassword,
        locked,
        region,
        hostUserId,
        extraJson,
        summary.createdAt,
        summary.updatedAt,
      )
      .run();
  };

  try {
    await runUpsert();
  } catch (err) {
    if (String(err).toLowerCase().includes('no column named')) {
      arenaLobbyExtraReady.delete(db);
      await ensureArenaLobbyExtraColumns(db, true);
      await runUpsert();
      return;
    }
    throw err;
  }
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
