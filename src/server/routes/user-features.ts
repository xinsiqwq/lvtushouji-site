import { Hono } from 'hono';
import { ApiError } from '../../shared/errors';
import { isAvatarPreset } from '../../shared/sandstorm-ranks';
import type {
  Journey,
  JourneyCommentItem,
  JourneyCommentsResponse,
  UserBookmarkItem,
  UserBookmarkKind,
  UserBookmarksResponse,
  UserPreferencesPayload,
  UserPreferencesResponse,
  UserSkySpot,
  UserSkySpotsResponse,
} from '../../shared/types';
import { id } from '../../shared/validators';
import { countRateLimit, readBoundedJson, requireCloudUser } from '../middleware/security';
import type { AppBindings, AppVariables } from '../types';

export const userFeaturesRoutes = new Hono<{ Bindings: AppBindings; Variables: AppVariables }>();

const MAX_BOOKMARKS_PER_USER = 200;
const MAX_SKY_SPOTS_PER_USER = 30;
const MAX_PREFS_BYTES = 4096;
const encoder = new TextEncoder();

type BookmarkRow = {
  kind: UserBookmarkKind;
  target_id: string;
  created_at: string;
};

type SkySpotRow = {
  id: string;
  name: string;
  lat: number;
  lng: number;
  yaw: number;
  pitch: number;
  fov: number;
  note: string;
  created_at: string;
};

type PreferencesRow = {
  prefs_json: string;
  updated_at: string;
};

type JourneyCommentJoinedRow = {
  id: string;
  journey_id: string;
  user_id: string;
  content: string;
  status: 'visible' | 'hidden';
  created_at: string;
  username: string;
  display_name: string;
  avatar_preset: string;
};

function sanitizeBoundedText(
  raw: unknown,
  label: string,
  minLen: number,
  maxLen: number,
  collapseWhitespace = true,
): string {
  if (typeof raw !== 'string') {
    throw new ApiError(`${label}格式无效`, 400);
  }
  let cleaned = raw.replace(/[\u0000-\u001f\u007f<>]/g, '');
  if (collapseWhitespace) {
    cleaned = cleaned.replace(/\s+/g, ' ');
  }
  cleaned = cleaned.trim();
  const len = [...cleaned].length;
  if (len < minLen || len > maxLen) {
    throw new ApiError(
      minLen === 0
        ? `${label}不能超过 ${maxLen} 个字符`
        : `${label}需为 ${minLen}～${maxLen} 个字符`,
      400,
    );
  }
  return cleaned;
}

function parseFiniteInRange(
  raw: unknown,
  label: string,
  min: number,
  max: number,
  defaultVal?: number,
): number {
  if (raw === undefined || raw === null) {
    if (defaultVal !== undefined) return defaultVal;
    throw new ApiError(`缺少${label}`, 400);
  }
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < min || raw > max) {
    throw new ApiError(`${label}需在 ${min}～${max} 之间`, 400);
  }
  return raw;
}

async function fetchUserBookmarks(db: D1Database, userId: string): Promise<UserBookmarkItem[]> {
  const rows = await db
    .prepare(
      `SELECT kind, target_id, created_at
       FROM user_bookmarks
       WHERE user_id = ?
       ORDER BY created_at DESC, rowid DESC`,
    )
    .bind(userId)
    .all<BookmarkRow>();
  return rows.results.map((r) => ({
    kind: r.kind,
    targetId: r.target_id,
    createdAt: r.created_at,
  }));
}

async function verifyPublicBookmarkTarget(
  db: D1Database,
  kind: UserBookmarkKind,
  targetId: string,
): Promise<void> {
  if (kind === 'journey') {
    const row = await db
      .prepare('SELECT data FROM journeys WHERE id = ?')
      .bind(targetId)
      .first<{ data: string }>();
    if (!row) {
      throw new ApiError('目标旅途不存在', 404);
    }
    let journey: Journey | null = null;
    try {
      journey = JSON.parse(row.data) as Journey;
    } catch {
      journey = null;
    }
    if (!journey || journey.visibility !== 'public') {
      throw new ApiError('目标旅途不存在或未公开', 404);
    }
    return;
  }

  const mediaRow = await db
    .prepare('SELECT id FROM media WHERE id = ?')
    .bind(targetId)
    .first<{ id: string }>();
  if (!mediaRow) {
    throw new ApiError('目标影像不存在', 404);
  }

  const [indexedJourneysRes, indexPresentRes] = await db.batch([
    db
      .prepare(
        `SELECT j.data
         FROM journey_media jm
         JOIN journeys j ON j.id = jm.journey_id
         WHERE jm.media_id = ?`,
      )
      .bind(targetId),
    db.prepare('SELECT 1 AS has_idx FROM journey_media LIMIT 1'),
  ]);

  let candidateJourneys = ((indexedJourneysRes?.results ?? []) as Array<{ data: string }>).map(
    (r) => JSON.parse(r.data) as Journey,
  );
  const hasIndexRows = (indexPresentRes?.results?.length ?? 0) > 0;
  if (candidateJourneys.length === 0 && !hasIndexRows) {
    const allRes = await db.prepare('SELECT data FROM journeys').all<{ data: string }>();
    candidateJourneys = allRes.results
      .map((r) => JSON.parse(r.data) as Journey)
      .filter((j) => j.coverId === targetId || j.stops.some((s) => s.mediaIds.includes(targetId)));
  }

  if (!candidateJourneys.some((j) => j.visibility === 'public')) {
    throw new ApiError('目标影像不属于公开旅途', 404);
  }
}

function mapSkySpotRow(row: SkySpotRow): UserSkySpot {
  return {
    id: row.id,
    name: row.name,
    lat: Number(row.lat),
    lng: Number(row.lng),
    yaw: Number(row.yaw),
    pitch: Number(row.pitch),
    fov: Number(row.fov),
    note: row.note || '',
    createdAt: row.created_at,
  };
}

function parsePreferencesJson(raw: string | undefined): UserPreferencesPayload {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as UserPreferencesPayload;
    }
  } catch {
    /* ignore malformed JSON */
  }
  return {};
}

async function fetchJourneyRecord(db: D1Database, journeyId: string): Promise<Journey | null> {
  const row = await db
    .prepare('SELECT data FROM journeys WHERE id = ?')
    .bind(journeyId)
    .first<{ data: string }>();
  if (!row) return null;
  try {
    return JSON.parse(row.data) as Journey;
  } catch {
    return null;
  }
}

function mapCommentRow(row: JourneyCommentJoinedRow): JourneyCommentItem {
  return {
    id: row.id,
    journeyId: row.journey_id,
    userId: row.user_id,
    username: row.username,
    displayName: row.display_name,
    avatarPreset: isAvatarPreset(row.avatar_preset) ? row.avatar_preset : 'orbit',
    content: row.content,
    status: row.status === 'hidden' ? 'hidden' : 'visible',
    createdAt: row.created_at,
  };
}

// ---------- Bookmarks ----------

userFeaturesRoutes.get('/api/account/bookmarks', async (c) => {
  const user = requireCloudUser(c.get('cloudCtx'));
  const bookmarks = await fetchUserBookmarks(c.get('costEnv').DB, user.id);
  const response: UserBookmarksResponse = { bookmarks };
  return c.json(response);
});

userFeaturesRoutes.post('/api/account/bookmarks/toggle', async (c) => {
  const costEnv = c.get('costEnv');
  const user = requireCloudUser(c.get('cloudCtx'));
  const body = await readBoundedJson(c.req.raw);

  if (body.kind !== 'journey' && body.kind !== 'media') {
    throw new ApiError('无效的收藏类型', 400);
  }
  const kind: UserBookmarkKind = body.kind;
  const targetId = id(body.targetId);

  const existing = await costEnv.DB.prepare(
    'SELECT 1 AS found FROM user_bookmarks WHERE user_id = ? AND kind = ? AND target_id = ?',
  )
    .bind(user.id, kind, targetId)
    .first<{ found: number }>();

  if (existing) {
    await costEnv.DB.prepare(
      'DELETE FROM user_bookmarks WHERE user_id = ? AND kind = ? AND target_id = ?',
    )
      .bind(user.id, kind, targetId)
      .run();
    const bookmarks = await fetchUserBookmarks(costEnv.DB, user.id);
    return c.json({ bookmarked: false, bookmarks });
  }

  const countRow = await costEnv.DB.prepare(
    'SELECT COUNT(*) AS cnt FROM user_bookmarks WHERE user_id = ?',
  )
    .bind(user.id)
    .first<{ cnt: number }>();
  if (Number(countRow?.cnt ?? 0) >= MAX_BOOKMARKS_PER_USER) {
    throw new ApiError(`收藏数量已达 ${MAX_BOOKMARKS_PER_USER} 条上限，请先取消部分收藏后再试`, 400);
  }

  await verifyPublicBookmarkTarget(costEnv.DB, kind, targetId);

  const createdAt = new Date().toISOString();
  await costEnv.DB.prepare(
    `INSERT OR IGNORE INTO user_bookmarks (user_id, kind, target_id, created_at)
     VALUES (?, ?, ?, ?)`,
  )
    .bind(user.id, kind, targetId, createdAt)
    .run();

  const bookmarks = await fetchUserBookmarks(costEnv.DB, user.id);
  return c.json({ bookmarked: true, bookmarks });
});

// ---------- Observatory Sky Spots ----------

userFeaturesRoutes.get('/api/account/sky-spots', async (c) => {
  const user = requireCloudUser(c.get('cloudCtx'));
  const rows = await c.get('costEnv')
    .DB.prepare(
      `SELECT id, name, lat, lng, yaw, pitch, fov, note, created_at
       FROM user_sky_spots
       WHERE user_id = ?
       ORDER BY created_at DESC, rowid DESC`,
    )
    .bind(user.id)
    .all<SkySpotRow>();
  const response: UserSkySpotsResponse = {
    spots: rows.results.map(mapSkySpotRow),
  };
  return c.json(response);
});

userFeaturesRoutes.post('/api/account/sky-spots', async (c) => {
  const costEnv = c.get('costEnv');
  const user = requireCloudUser(c.get('cloudCtx'));
  const body = await readBoundedJson(c.req.raw);

  const name = sanitizeBoundedText(body.name, '观星点名称', 1, 60);
  const lat = parseFiniteInRange(body.lat, '纬度', -90, 90);
  const lng = parseFiniteInRange(body.lng, '经度', -180, 180);
  const yaw = parseFiniteInRange(body.yaw, '方位角', -360, 360, 0);
  const pitch = parseFiniteInRange(body.pitch, '仰角', -90, 90, 0.35);
  const fov = parseFiniteInRange(body.fov, '视野角', 1, 180, 60);
  const note =
    body.note === undefined || body.note === null
      ? ''
      : sanitizeBoundedText(body.note, '观测备注', 0, 200);

  const countRow = await costEnv.DB.prepare(
    'SELECT COUNT(*) AS cnt FROM user_sky_spots WHERE user_id = ?',
  )
    .bind(user.id)
    .first<{ cnt: number }>();
  if (Number(countRow?.cnt ?? 0) >= MAX_SKY_SPOTS_PER_USER) {
    throw new ApiError(`观星点收藏已达 ${MAX_SKY_SPOTS_PER_USER} 个上限，请先删除部分后再试`, 400);
  }

  const spotId = `sky_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const createdAt = new Date().toISOString();

  await costEnv.DB.prepare(
    `INSERT INTO user_sky_spots (id, user_id, name, lat, lng, yaw, pitch, fov, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(spotId, user.id, name, lat, lng, yaw, pitch, fov, note, createdAt)
    .run();

  const spot: UserSkySpot = {
    id: spotId,
    name,
    lat,
    lng,
    yaw,
    pitch,
    fov,
    note,
    createdAt,
  };
  return c.json({ spot }, 201);
});

userFeaturesRoutes.delete('/api/account/sky-spots/:id', async (c) => {
  const costEnv = c.get('costEnv');
  const user = requireCloudUser(c.get('cloudCtx'));
  const spotId = id(c.req.param('id'));

  const res = await costEnv.DB.prepare('DELETE FROM user_sky_spots WHERE id = ? AND user_id = ?')
    .bind(spotId, user.id)
    .run();
  if ((res.meta.changes ?? 0) === 0) {
    throw new ApiError('观星点不存在或无权删除', 404);
  }
  return c.json({ ok: true, id: spotId });
});

// ---------- User Preferences ----------

userFeaturesRoutes.get('/api/account/preferences', async (c) => {
  const user = requireCloudUser(c.get('cloudCtx'));
  const row = await c.get('costEnv')
    .DB.prepare('SELECT prefs_json, updated_at FROM user_preferences WHERE user_id = ?')
    .bind(user.id)
    .first<PreferencesRow>();
  const response: UserPreferencesResponse = {
    prefs: parsePreferencesJson(row?.prefs_json),
    updatedAt: row?.updated_at ?? '',
  };
  return c.json(response);
});

userFeaturesRoutes.patch('/api/account/preferences', async (c) => {
  const costEnv = c.get('costEnv');
  const user = requireCloudUser(c.get('cloudCtx'));
  const body = await readBoundedJson(c.req.raw, 8192);

  const existingRow = await costEnv.DB.prepare(
    'SELECT prefs_json FROM user_preferences WHERE user_id = ?',
  )
    .bind(user.id)
    .first<{ prefs_json: string }>();

  const nextPrefs: UserPreferencesPayload = { ...parsePreferencesJson(existingRow?.prefs_json) };

  if (body.theme !== undefined) {
    if (body.theme !== 'system' && body.theme !== 'light' && body.theme !== 'dark') {
      throw new ApiError('无效的主题偏好值', 400);
    }
    nextPrefs.theme = body.theme;
  }

  if (body.ambience !== undefined) {
    if (!body.ambience || typeof body.ambience !== 'object' || Array.isArray(body.ambience)) {
      throw new ApiError('环境音偏好必须是对象', 400);
    }
    const cleanAmbience = JSON.parse(JSON.stringify(body.ambience)) as Record<string, unknown>;
    if (!cleanAmbience || typeof cleanAmbience !== 'object' || Array.isArray(cleanAmbience)) {
      throw new ApiError('环境音偏好必须是对象', 400);
    }
    nextPrefs.ambience = cleanAmbience;
  }

  const serialized = JSON.stringify(nextPrefs);
  if (encoder.encode(serialized).byteLength > MAX_PREFS_BYTES) {
    throw new ApiError('偏好设置超过 4 KiB 上限', 400);
  }

  const updatedAt = new Date().toISOString();
  await costEnv.DB.prepare(
    `INSERT INTO user_preferences (user_id, prefs_json, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       prefs_json = excluded.prefs_json,
       updated_at = excluded.updated_at`,
  )
    .bind(user.id, serialized, updatedAt)
    .run();

  const response: UserPreferencesResponse = {
    prefs: nextPrefs,
    updatedAt,
  };
  return c.json(response);
});

// ---------- Public Journey Comments ----------

userFeaturesRoutes.get('/api/journeys/:id/comments', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const journeyId = id(c.req.param('id'));

  const journey = await fetchJourneyRecord(costEnv.DB, journeyId);
  if (!journey || (journey.visibility !== 'public' && !ctx.isAdmin)) {
    throw new ApiError('旅途档案不存在或未公开', 404);
  }

  const rows = await costEnv.DB.prepare(
    `SELECT c.id, c.journey_id, c.user_id, c.content, c.status, c.created_at,
            u.username, u.display_name, u.avatar_preset
     FROM journey_comments c
     JOIN users u ON u.id = c.user_id
     WHERE c.journey_id = ? AND c.status = 'visible'
     ORDER BY c.created_at DESC, c.rowid DESC
     LIMIT 50`,
  )
    .bind(journeyId)
    .all<JourneyCommentJoinedRow>();

  const response: JourneyCommentsResponse = {
    comments: rows.results.map(mapCommentRow),
  };
  return c.json(response);
});

userFeaturesRoutes.post('/api/journeys/:id/comments', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);
  const journeyId = id(c.req.param('id'));

  const journey = await fetchJourneyRecord(costEnv.DB, journeyId);
  if (!journey || journey.visibility !== 'public') {
    throw new ApiError('旅途档案不存在或未公开', 404);
  }

  const limits = await Promise.all([
    countRateLimit(costEnv, `comment:user:${user.id}`, 15 * 60_000, 5),
    countRateLimit(costEnv, `comment:ip:${ctx.address}`, 15 * 60_000, 15),
  ]);
  if (limits.some(Boolean)) {
    throw new ApiError('留言发布过于频繁，请稍后再试', 429);
  }

  const body = await readBoundedJson(c.req.raw);
  const content = sanitizeBoundedText(body.content, '留言内容', 1, 300);

  const commentId = `cmt_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const createdAt = new Date().toISOString();

  await costEnv.DB.prepare(
    `INSERT INTO journey_comments (id, journey_id, user_id, content, status, created_at)
     VALUES (?, ?, ?, ?, 'visible', ?)`,
  )
    .bind(commentId, journeyId, user.id, content, createdAt)
    .run();

  const comment: JourneyCommentItem = {
    id: commentId,
    journeyId,
    userId: user.id,
    username: user.username,
    displayName: user.displayName,
    avatarPreset: user.avatarPreset,
    content,
    status: 'visible',
    createdAt,
  };
  return c.json({ comment }, 201);
});

userFeaturesRoutes.delete('/api/journeys/:id/comments/:commentId', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);
  const journeyId = id(c.req.param('id'));
  const commentId = id(c.req.param('commentId'));

  const row = await costEnv.DB.prepare(
    'SELECT id, user_id FROM journey_comments WHERE id = ? AND journey_id = ?',
  )
    .bind(commentId, journeyId)
    .first<{ id: string; user_id: string }>();

  if (!row) {
    throw new ApiError('留言不存在', 404);
  }
  if (row.user_id !== user.id && !ctx.isAdmin) {
    throw new ApiError('无权删除他人留言', 403);
  }

  await costEnv.DB.prepare('DELETE FROM journey_comments WHERE id = ?').bind(commentId).run();
  return c.json({ ok: true });
});
