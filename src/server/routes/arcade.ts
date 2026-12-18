import { Hono, type Context } from 'hono';
import { ApiError } from '../../shared/errors';
import type {
  ArcadeAdminScoresResponse,
  ArcadeGameId,
  ArcadeLeaderboardResponse,
  ArcadeScoreEntry,
  ArcadeSubmitResponse,
  ArcadeUserBestEntry,
  ArcadeUserBestsResponse,
} from '../../shared/types';
import { id, object } from '../../shared/validators';
import { writeAppLog } from '../lib/app-logger';
import {
  countRateLimit,
  readBoundedJson,
  requireCloudAdmin,
  requireCloudUser,
} from '../middleware/security';
import type { AppBindings, AppVariables } from '../types';

export const arcadeRoutes = new Hono<{ Bindings: AppBindings; Variables: AppVariables }>();

function getWaitUntilSafe(c: Context<{ Bindings: AppBindings; Variables: AppVariables }>):
  | ((p: Promise<unknown>) => void)
  | undefined {
  try {
    if (c.executionCtx && typeof c.executionCtx.waitUntil === 'function') {
      return (p) => c.executionCtx.waitUntil(p);
    }
  } catch {
    /* Unit tests without ExecutionContext */
  }
  return undefined;
}

type ArcadeScoreRow = {
  id: string;
  game_id: ArcadeGameId;
  player_name: string;
  score: number;
  duration_ms: number;
  meta_json: string;
  visitor_id: string;
  created_at: string;
  user_id?: string | null;
};

type ArcadeUserBestRow = {
  game_id: string;
  best_score: number;
  duration_ms: number;
  updated_at: string;
};

type GameRule = {
  sortDirection: 'desc' | 'asc';
  minScore: number;
  maxScore: number;
};

const GAME_RULES: Record<ArcadeGameId, GameRule> = {
  dino: { sortDirection: 'desc', minScore: 1, maxScore: 999_999 },
  snake: { sortDirection: 'desc', minScore: 1, maxScore: 50_000 },
  tetris: { sortDirection: 'desc', minScore: 1, maxScore: 2_000_000 },
  '2048': { sortDirection: 'desc', minScore: 4, maxScore: 4_000_000 },
  minesweeper: { sortDirection: 'asc', minScore: 1_000, maxScore: 3_600_000 },
  'minesweeper-beginner': { sortDirection: 'asc', minScore: 1_000, maxScore: 3_600_000 },
  'minesweeper-intermediate': { sortDirection: 'asc', minScore: 3_000, maxScore: 3_600_000 },
  'minesweeper-expert': { sortDirection: 'asc', minScore: 10_000, maxScore: 3_600_000 },
  breakout: { sortDirection: 'desc', minScore: 1, maxScore: 500_000 },
};

const ALL_GAME_IDS: readonly ArcadeGameId[] = [
  'dino',
  'snake',
  'tetris',
  '2048',
  'minesweeper',
  'minesweeper-beginner',
  'minesweeper-intermediate',
  'minesweeper-expert',
  'breakout',
];

const MAX_META_BYTES = 512;
const MAX_DURATION_MS = 86_400_000;
const TOP_PUBLIC_LIMIT = 10;
const MAX_STORED_PER_GAME = 50;

const encoder = new TextEncoder();

function parseGameId(value: unknown): ArcadeGameId {
  if (typeof value === 'string' && Object.prototype.hasOwnProperty.call(GAME_RULES, value)) {
    return value as ArcadeGameId;
  }
  throw new ApiError('无效的游戏标识', 400);
}

function sanitizePlayerName(value: unknown): string {
  if (typeof value !== 'string') {
    throw new ApiError('玩家代号需为 1～16 个字符', 400);
  }
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const charCount = [...cleaned].length;
  if (charCount < 1 || charCount > 16) {
    throw new ApiError('玩家代号需为 1～16 个字符', 400);
  }
  return cleaned;
}

function sanitizeMeta(value: unknown): Record<string, string | number | boolean> {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new ApiError('成绩附加信息必须为扁平对象', 400);
  }
  const src = value as Record<string, unknown>;
  const out: Record<string, string | number | boolean> = {};
  const entries = Object.entries(src);
  if (entries.length > 16) {
    throw new ApiError('成绩附加信息字段过多', 400);
  }
  for (const [rawKey, rawVal] of entries) {
    const key = rawKey.replace(/[\u0000-\u001f\u007f<>]/g, '').trim();
    if (!key || key.length > 32) {
      throw new ApiError('成绩附加信息键名无效', 400);
    }
    if (typeof rawVal === 'string') {
      out[key] = rawVal.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 120);
    } else if (typeof rawVal === 'number' && Number.isFinite(rawVal)) {
      out[key] = rawVal;
    } else if (typeof rawVal === 'boolean') {
      out[key] = rawVal;
    } else {
      throw new ApiError('成绩附加信息仅支持字符串、有限数字或布尔值', 400);
    }
  }
  if (encoder.encode(JSON.stringify(out)).byteLength > MAX_META_BYTES) {
    throw new ApiError('成绩附加信息超过 512 字节限制', 400);
  }
  return out;
}

function parseStoredMeta(raw: string): Record<string, string | number | boolean> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, string | number | boolean>;
    }
  } catch {
    /* Fall back to empty object */
  }
  return {};
}

function mapScoreRow(row: ArcadeScoreRow, includeVisitorPrefix: boolean): ArcadeScoreEntry {
  const userId = typeof row.user_id === 'string' && row.user_id.length > 0 ? row.user_id : undefined;
  const entry: ArcadeScoreEntry = {
    id: row.id,
    gameId: row.game_id,
    playerName: row.player_name,
    score: Number(row.score),
    durationMs: Number(row.duration_ms),
    meta: parseStoredMeta(row.meta_json),
    createdAt: row.created_at,
    verified: Boolean(userId),
  };
  if (userId) {
    entry.userId = userId;
  }
  if (includeVisitorPrefix) {
    entry.visitorPrefix = (row.visitor_id || '').slice(0, 8);
  }
  return entry;
}

function prepareGameScoresStmt(
  db: D1Database,
  gameId: ArcadeGameId,
  limit: number,
): D1PreparedStatement {
  const dir = GAME_RULES[gameId].sortDirection === 'asc' ? 'ASC' : 'DESC';
  return db
    .prepare(
      `SELECT id, game_id, player_name, score, duration_ms, meta_json, visitor_id, created_at, user_id
       FROM arcade_scores
       WHERE game_id = ?
       ORDER BY score ${dir}, created_at ASC, rowid ASC
       LIMIT ?`,
    )
    .bind(gameId, limit);
}

async function fetchGameScores(
  db: D1Database,
  gameId: ArcadeGameId,
  limit: number,
  includeVisitorPrefix: boolean,
): Promise<ArcadeScoreEntry[]> {
  const rows = await prepareGameScoresStmt(db, gameId, limit).all<ArcadeScoreRow>();
  return rows.results.map((row) => mapScoreRow(row, includeVisitorPrefix));
}

async function fetchUserArcadeBests(
  db: D1Database,
  userId: string,
): Promise<Partial<Record<ArcadeGameId, ArcadeUserBestEntry>>> {
  const rows = await db
    .prepare(
      `SELECT game_id, best_score, duration_ms, updated_at
       FROM arcade_user_bests
       WHERE user_id = ?`,
    )
    .bind(userId)
    .all<ArcadeUserBestRow>();
  const bests: Partial<Record<ArcadeGameId, ArcadeUserBestEntry>> = {};
  for (const row of rows.results) {
    if (!Object.prototype.hasOwnProperty.call(GAME_RULES, row.game_id)) continue;
    const gameId = row.game_id as ArcadeGameId;
    bests[gameId] = {
      gameId,
      bestScore: Number(row.best_score),
      durationMs: Number(row.duration_ms),
      updatedAt: row.updated_at,
    };
  }
  return bests;
}

arcadeRoutes.get('/api/arcade/scores', async (c) => {
  const db = c.get('costEnv').DB;
  const rawGameId = c.req.query('gameId');

  if (rawGameId !== undefined && rawGameId !== '') {
    const gameId = parseGameId(rawGameId);
    const entries = await fetchGameScores(db, gameId, TOP_PUBLIC_LIMIT, false);
    const response: ArcadeLeaderboardResponse = {
      gameId,
      sortDirection: GAME_RULES[gameId].sortDirection,
      entries,
    };
    return c.json(response);
  }

  const batchResults = await db.batch(
    ALL_GAME_IDS.map((gid) => prepareGameScoresStmt(db, gid, TOP_PUBLIC_LIMIT)),
  );
  const leaderboards = Object.fromEntries(
    ALL_GAME_IDS.map((gid, idx) => [
      gid,
      ((batchResults[idx]?.results ?? []) as ArcadeScoreRow[]).map((row) =>
        mapScoreRow(row, false),
      ),
    ]),
  ) as Record<ArcadeGameId, ArcadeScoreEntry[]>;
  return c.json({ leaderboards });
});

arcadeRoutes.post('/api/arcade/scores', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);

  const limits = await Promise.all([
    countRateLimit(costEnv, `arcade:submit:visitor:${ctx.visitorId}`, 15 * 60_000, 20),
    countRateLimit(costEnv, `arcade:submit:ip:${ctx.address}`, 15 * 60_000, 40),
  ]);
  if (limits.some(Boolean)) {
    throw new ApiError('成绩提交过于频繁，请稍后再试', 429);
  }

  const body = await readBoundedJson(c.req.raw, 4096);

  const gameId = parseGameId(body.gameId);
  const rule = GAME_RULES[gameId];
  // Enforce authenticated account callsign; ignore client-supplied playerName
  const playerName = sanitizePlayerName(user.displayName || user.username.slice(0, 16));

  if (
    typeof body.score !== 'number' ||
    !Number.isInteger(body.score) ||
    body.score < rule.minScore ||
    body.score > rule.maxScore
  ) {
    throw new ApiError(`成绩数值超出允许范围（${rule.minScore}～${rule.maxScore}）`, 400);
  }
  const score = body.score;

  if (
    typeof body.durationMs !== 'number' ||
    !Number.isInteger(body.durationMs) ||
    body.durationMs <= 0 ||
    body.durationMs > MAX_DURATION_MS
  ) {
    throw new ApiError('对局时长必须为有效的正整数毫秒值', 400);
  }
  const durationMs = body.durationMs;
  if (rule.sortDirection === 'asc') {
    if (durationMs < Math.max(500, rule.minScore - 500) || Math.abs(durationMs - score) > 2_000) {
      throw new ApiError('竞速成绩与对局时长不一致', 400);
    }
  } else if (score > 500 && durationMs < 1_000) {
    throw new ApiError('高分成绩必须附带合理的有效对局时长', 400);
  }

  const meta = sanitizeMeta(body.meta);
  const metaJson = JSON.stringify(meta);
  const entryId = `as_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const createdAt = new Date().toISOString();
  const cmp = rule.sortDirection === 'asc' ? '<' : '>';
  const dir = rule.sortDirection === 'asc' ? 'ASC' : 'DESC';

  const [, , , savedRes, orderedRes] = await costEnv.DB.batch([
    costEnv.DB.prepare(
      `INSERT INTO arcade_scores (id, game_id, player_name, score, duration_ms, meta_json, visitor_id, created_at, user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(entryId, gameId, playerName, score, durationMs, metaJson, ctx.visitorId, createdAt, user.id),
    // Keep at most one best entry per (game_id, user_id) so one account cannot flood Top 10
    costEnv.DB.prepare(
      `DELETE FROM arcade_scores
       WHERE game_id = ? AND user_id = ?
         AND id != (
           SELECT id FROM arcade_scores
           WHERE game_id = ? AND user_id = ?
           ORDER BY score ${dir}, created_at ASC, rowid ASC
           LIMIT 1
         )`,
    ).bind(gameId, user.id, gameId, user.id),
    costEnv.DB.prepare(
      `INSERT INTO arcade_user_bests (user_id, game_id, best_score, duration_ms, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id, game_id) DO UPDATE SET
         best_score = CASE WHEN excluded.best_score ${cmp} arcade_user_bests.best_score THEN excluded.best_score ELSE arcade_user_bests.best_score END,
         duration_ms = CASE WHEN excluded.best_score ${cmp} arcade_user_bests.best_score THEN excluded.duration_ms ELSE arcade_user_bests.duration_ms END,
         updated_at = CASE WHEN excluded.best_score ${cmp} arcade_user_bests.best_score THEN excluded.updated_at ELSE arcade_user_bests.updated_at END`,
    ).bind(user.id, gameId, score, durationMs, createdAt),
    costEnv.DB.prepare(
      `SELECT id, game_id, player_name, score, duration_ms, meta_json, visitor_id, created_at, user_id
       FROM arcade_scores
       WHERE game_id = ? AND user_id = ?
       ORDER BY score ${dir}, created_at ASC, rowid ASC
       LIMIT 1`,
    ).bind(gameId, user.id),
    costEnv.DB.prepare(
      `SELECT id FROM arcade_scores WHERE game_id = ? ORDER BY score ${dir}, created_at ASC, rowid ASC`,
    ).bind(gameId),
  ]);

  const savedRow = ((savedRes?.results ?? [])[0] as ArcadeScoreRow | undefined) ?? null;
  const orderedIds = (orderedRes?.results ?? []) as Array<{ id: string }>;
  const targetEntryId = savedRow?.id ?? entryId;

  const rankIndex = orderedIds.findIndex((row) => row.id === targetEntryId);
  const rank = rankIndex >= 0 ? rankIndex + 1 : orderedIds.length + 1;
  const madeTop10 = rank <= TOP_PUBLIC_LIMIT;

  if (orderedIds.length > MAX_STORED_PER_GAME) {
    await costEnv.DB.prepare(
      `DELETE FROM arcade_scores
       WHERE game_id = ?
         AND id NOT IN (
           SELECT id FROM arcade_scores
           WHERE game_id = ?
           ORDER BY score ${dir}, created_at ASC, rowid ASC
           LIMIT ?
         )`,
    )
      .bind(gameId, gameId, MAX_STORED_PER_GAME)
      .run();
  }

  const leaderboard = await fetchGameScores(costEnv.DB, gameId, TOP_PUBLIC_LIMIT, false);
  const entry: ArcadeScoreEntry = savedRow
    ? mapScoreRow(savedRow, false)
    : {
        id: entryId,
        gameId,
        playerName,
        score,
        durationMs,
        meta,
        createdAt,
        userId: user.id,
        verified: true,
      };

  const response: ArcadeSubmitResponse = {
    entry,
    rank,
    madeTop10,
    leaderboard,
  };
  return c.json(response, 201);
});

arcadeRoutes.get('/api/arcade/bests', async (c) => {
  const user = requireCloudUser(c.get('cloudCtx'));
  const db = c.get('costEnv').DB;
  const bests = await fetchUserArcadeBests(db, user.id);
  const response: ArcadeUserBestsResponse = { bests };
  return c.json(response);
});

arcadeRoutes.post('/api/arcade/bests/merge', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);

  // P3-8: Enforce user-level and IP-level rate limits on arcade bests merge
  const limits = await Promise.all([
    countRateLimit(costEnv, `arcade:bests:merge:u:${user.id}`, 15 * 60_000, 30),
    countRateLimit(costEnv, `arcade:bests:merge:ip:${ctx.address}`, 15 * 60_000, 60),
  ]);
  if (limits.some(Boolean)) {
    await writeAppLog(
      costEnv,
      {
        level: 'warn',
        source: 'server',
        category: 'arcade',
        message: 'Arcade bests merge rate limit triggered',
        path: c.req.path,
        method: c.req.method,
        status: 429,
        visitorId: ctx.visitorId,
        address: ctx.address,
        meta: { userId: user.id },
      },
      getWaitUntilSafe(c),
    );
    throw new ApiError('街机最佳纪录同步过于频繁，请稍后再试', 429);
  }

  const body = await readBoundedJson(c.req.raw, 8192);
  const rawBests = object(body.bests);

  const entries = Object.entries(rawBests);
  if (entries.length > 32) {
    throw new ApiError('街机最佳纪录字段过多', 400);
  }

  const nowIso = new Date().toISOString();
  const stmts: D1PreparedStatement[] = [];

  for (const [rawGameId, rawScore] of entries) {
    const gameId = parseGameId(rawGameId);
    const rule = GAME_RULES[gameId];
    if (
      typeof rawScore !== 'number' ||
      !Number.isInteger(rawScore) ||
      rawScore < rule.minScore ||
      rawScore > rule.maxScore
    ) {
      throw new ApiError(`游戏「${gameId}」成绩数值超出允许范围（${rule.minScore}～${rule.maxScore}）`, 400);
    }
    const cmp = rule.sortDirection === 'asc' ? '<' : '>';
    const durationMs = rule.sortDirection === 'asc' ? rawScore : 0;
    stmts.push(
      costEnv.DB.prepare(
        `INSERT INTO arcade_user_bests (user_id, game_id, best_score, duration_ms, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id, game_id) DO UPDATE SET
           best_score = CASE WHEN excluded.best_score ${cmp} arcade_user_bests.best_score THEN excluded.best_score ELSE arcade_user_bests.best_score END,
           duration_ms = CASE WHEN excluded.best_score ${cmp} arcade_user_bests.best_score THEN excluded.duration_ms ELSE arcade_user_bests.duration_ms END,
           updated_at = CASE WHEN excluded.best_score ${cmp} arcade_user_bests.best_score THEN excluded.updated_at ELSE arcade_user_bests.updated_at END`,
      ).bind(user.id, gameId, rawScore, durationMs, nowIso),
    );
  }

  if (stmts.length > 0) {
    await costEnv.DB.batch(stmts);
  }

  const bests = await fetchUserArcadeBests(costEnv.DB, user.id);
  const response: ArcadeUserBestsResponse = { bests };
  return c.json(response);
});

arcadeRoutes.get('/api/admin/arcade/scores', async (c) => {
  requireCloudAdmin(c.get('cloudCtx'));
  const db = c.get('costEnv').DB;
  const rawGameId = c.req.query('gameId');
  const filterGameId =
    rawGameId !== undefined && rawGameId !== '' ? parseGameId(rawGameId) : null;

  const targetGameIds = filterGameId ? [filterGameId] : ALL_GAME_IDS;
  const batchResults = await db.batch([
    db.prepare('SELECT game_id, COUNT(*) AS cnt FROM arcade_scores GROUP BY game_id'),
    ...targetGameIds.map((gid) => prepareGameScoresStmt(db, gid, MAX_STORED_PER_GAME)),
  ]);
  const countRows = (batchResults[0]?.results ?? []) as Array<{ game_id: string; cnt: number }>;

  const counts: Record<ArcadeGameId, number> = {
    dino: 0,
    snake: 0,
    tetris: 0,
    '2048': 0,
    minesweeper: 0,
    'minesweeper-beginner': 0,
    'minesweeper-intermediate': 0,
    'minesweeper-expert': 0,
    breakout: 0,
  };
  for (const row of countRows) {
    if (Object.prototype.hasOwnProperty.call(counts, row.game_id)) {
      counts[row.game_id as ArcadeGameId] = Number(row.cnt);
    }
  }

  const entries = targetGameIds.flatMap((_, idx) =>
    ((batchResults[idx + 1]?.results ?? []) as ArcadeScoreRow[]).map((row) =>
      mapScoreRow(row, true),
    ),
  );
  const response: ArcadeAdminScoresResponse = { entries, counts };
  return c.json(response);
});

arcadeRoutes.delete('/api/admin/arcade/scores/:id', async (c) => {
  requireCloudAdmin(c.get('cloudCtx'));
  const db = c.get('costEnv').DB;
  const scoreId = id(c.req.param('id'));

  const existing = await db
    .prepare('SELECT id, game_id, user_id FROM arcade_scores WHERE id=?')
    .bind(scoreId)
    .first<{ id: string; game_id: string; user_id?: string | null }>();
  if (!existing) {
    throw new ApiError('榜单记录不存在', 404);
  }

  await db.prepare('DELETE FROM arcade_scores WHERE id=?').bind(scoreId).run();

  const targetUserId = typeof existing.user_id === 'string' ? existing.user_id.trim() : '';
  if (targetUserId && Object.prototype.hasOwnProperty.call(GAME_RULES, existing.game_id)) {
    const gid = existing.game_id as ArcadeGameId;
    const dir = GAME_RULES[gid].sortDirection === 'asc' ? 'ASC' : 'DESC';
    const remainingBest = await db
      .prepare(
        `SELECT score, duration_ms, created_at
         FROM arcade_scores
         WHERE game_id = ? AND user_id = ?
         ORDER BY score ${dir}, created_at ASC, rowid ASC
         LIMIT 1`,
      )
      .bind(gid, targetUserId)
      .first<{ score: number; duration_ms: number; created_at: string }>();

    if (remainingBest) {
      await db
        .prepare(
          `INSERT INTO arcade_user_bests (user_id, game_id, best_score, duration_ms, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(user_id, game_id) DO UPDATE SET
             best_score = excluded.best_score,
             duration_ms = excluded.duration_ms,
             updated_at = excluded.updated_at`,
        )
        .bind(
          targetUserId,
          gid,
          Number(remainingBest.score),
          Number(remainingBest.duration_ms),
          remainingBest.created_at,
        )
        .run();
    } else {
      await db
        .prepare('DELETE FROM arcade_user_bests WHERE user_id = ? AND game_id = ?')
        .bind(targetUserId, gid)
        .run();
    }
  }

  return c.json({ ok: true, id: scoreId }, 200);
});

arcadeRoutes.post('/api/admin/arcade/scores/reset', async (c) => {
  requireCloudAdmin(c.get('cloudCtx'));
  const db = c.get('costEnv').DB;
  const body = await readBoundedJson(c.req.raw, 2048);

  if (body.all === true) {
    const [res] = await db.batch([
      db.prepare('DELETE FROM arcade_scores'),
      db.prepare('DELETE FROM arcade_user_bests'),
    ]);
    return c.json({ ok: true, deleted: Number(res?.meta.changes ?? 0) }, 200);
  }
  if (body.gameId !== undefined && body.gameId !== null && body.gameId !== '') {
    const gameId = parseGameId(body.gameId);
    const [res] = await db.batch([
      db.prepare('DELETE FROM arcade_scores WHERE game_id=?').bind(gameId),
      db.prepare('DELETE FROM arcade_user_bests WHERE game_id=?').bind(gameId),
    ]);
    return c.json({ ok: true, deleted: Number(res?.meta.changes ?? 0) }, 200);
  }
  throw new ApiError('请指定要清空的游戏标识或设置 all: true', 400);
});
