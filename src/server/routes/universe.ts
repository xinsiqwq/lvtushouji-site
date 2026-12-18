import { Hono, type Context } from 'hono';
import { getAchievementDef, isAchievementId } from '../../shared/achievements';
import { ApiError } from '../../shared/errors';
import { isAvatarPreset } from '../../shared/sandstorm-ranks';
import type {
  PlanetExhibitKind,
  PlanetExhibitRecord,
  PlanetGuestbookEntry,
  PlanetGuestbookKind,
  PlanetThemeConfig,
  UniverseViewPayload,
  UniverseVisibility,
  UserPlanetRecord,
} from '../../shared/v70-contracts';
import { id } from '../../shared/validators';
import { writeAppLog } from '../lib/app-logger';
import {
  areUsersFriends,
  canReadJourney,
  emitUserNotification,
  isBlockedBetween,
  isOwnerOrAdmin,
  type AuthzContext,
} from '../lib/authz';
import { queryInChunks, uniqueNonEmptyStrings } from '../lib/d1-batch';
import { enforceMemberApiQuota } from '../middleware/cost-limits';
import { countRateLimit, readBoundedJson, requireCloudUser } from '../middleware/security';
import type { AppBindings, AppVariables } from '../types';
import { loadCapsulesForPlanet } from './capsules';
import {
  canCallerReferenceMedia,
  isJourneyCurrentlyVisible,
  isMediaCurrentlyVisible,
  loadJourneyAccessMap,
  loadMediaAccessMap,
  randomUrlToken,
} from './exhibitions';

export const universeRoutes = new Hono<{ Bindings: AppBindings; Variables: AppVariables }>();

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

const MAX_EXHIBITS_PER_PLANET = 60;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,30}[a-z0-9]$/;
const RESERVED_SLUGS = new Set(['me', 'public', 'admin', 'api', 'system', 'universe', 'null']);
const VALID_VISIBILITIES = new Set<UniverseVisibility>(['private', 'friends', 'public']);
const VALID_BACKDROPS = new Set<PlanetThemeConfig['backdrop']>([
  'deep-space',
  'nebula-warm',
  'aurora-cool',
  'monochrome',
]);
const VALID_EXHIBIT_KINDS = new Set<PlanetExhibitKind>([
  'journey',
  'media',
  'sky_log',
  'arcade_honor',
  'achievement',
]);
const VALID_GUESTBOOK_KINDS = new Set<PlanetGuestbookKind>(['footprint', 'note', 'stardust']);
const YEAR_MS = 365 * 86400_000;

const DEFAULT_PLANET_THEME: PlanetThemeConfig = {
  baseColor: '#5c7fa3',
  oceanColor: '#1b3556',
  atmosphereColor: '#7eb6ff',
  oceanRatio: 0.58,
  hasRings: true,
  ringColor: '#c9b48a',
  ringInner: 1.35,
  ringOuter: 1.85,
  backdrop: 'deep-space',
  roughness: 0.65,
  axialTiltDeg: 18,
};

type UserPlanetJoinedRow = {
  user_id: string;
  slug: string;
  seed: number;
  theme_json: string;
  layout_version: number;
  bio: string;
  bgm_preset: string;
  visibility: UniverseVisibility;
  anniversary_unlocked_year: number;
  created_at: string;
  updated_at: string;
  display_name: string;
  avatar_preset: string;
  user_created_at: number;
};

type PlanetExhibitRow = {
  id: string;
  user_id: string;
  source_kind: PlanetExhibitKind;
  target_id: string;
  label: string;
  note: string;
  planet_lat: number;
  planet_lon: number;
  sort_order: number;
  visibility: UniverseVisibility;
  created_at: string;
};

type PlanetGuestbookJoinedRow = {
  id: string;
  planet_user_id: string;
  author_user_id: string;
  kind: PlanetGuestbookKind;
  content: string;
  planet_lat: number;
  planet_lon: number;
  status: 'visible' | 'hidden' | 'deleted';
  created_at: string;
  author_name: string | null;
  author_avatar: string | null;
};

function sanitizeText(raw: unknown, label: string, minLen: number, maxLen: number): string {
  if (typeof raw !== 'string') {
    throw new ApiError(`${label}格式无效`, 400);
  }
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const len = [...cleaned].length;
  if (len < minLen || len > maxLen) {
    throw new ApiError(
      minLen === 0 ? `${label}不能超过 ${maxLen} 字` : `${label}需为 ${minLen}～${maxLen} 字`,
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

function parseVisibility(raw: unknown, fallback: UniverseVisibility = 'private'): UniverseVisibility {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw === 'string' && VALID_VISIBILITIES.has(raw as UniverseVisibility)) {
    return raw as UniverseVisibility;
  }
  throw new ApiError('无效的可见性设置', 400);
}

function validateSlug(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new ApiError('星球短链需为 3～32 位小写字母、数字、连字符或下划线', 400);
  }
  const slug = raw.trim().toLowerCase();
  if (!SLUG_RE.test(slug) || RESERVED_SLUGS.has(slug)) {
    throw new ApiError('星球短链格式无效或为系统保留词', 400);
  }
  return slug;
}

function parseThemeConfig(raw: unknown, base: PlanetThemeConfig = DEFAULT_PLANET_THEME): PlanetThemeConfig {
  if (raw === undefined || raw === null) return { ...base };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ApiError('星球外观参数必须是对象', 400);
  }
  const obj = raw as Record<string, unknown>;
  const pickHex = (val: unknown, fallback: string, label: string): string => {
    if (val === undefined || val === null) return fallback;
    if (typeof val !== 'string' || !HEX_COLOR_RE.test(val.trim())) {
      throw new ApiError(`${label}必须为 #RRGGBB 十六进制颜色`, 400);
    }
    return val.trim();
  };

  let backdrop = base.backdrop;
  if (obj.backdrop !== undefined && obj.backdrop !== null) {
    if (typeof obj.backdrop !== 'string' || !VALID_BACKDROPS.has(obj.backdrop as PlanetThemeConfig['backdrop'])) {
      throw new ApiError('无效的星空背景预设', 400);
    }
    backdrop = obj.backdrop as PlanetThemeConfig['backdrop'];
  }

  const ringInner = parseFiniteInRange(obj.ringInner, '星环内径', 1.05, 3.0, base.ringInner);
  const ringOuter = parseFiniteInRange(obj.ringOuter, '星环外径', 1.1, 4.0, base.ringOuter);
  if (ringOuter <= ringInner) {
    throw new ApiError('星环外径必须大于内径', 400);
  }

  return {
    baseColor: pickHex(obj.baseColor, base.baseColor, '地表主色'),
    oceanColor: pickHex(obj.oceanColor, base.oceanColor, '海洋颜色'),
    atmosphereColor: pickHex(obj.atmosphereColor, base.atmosphereColor, '大气颜色'),
    oceanRatio: parseFiniteInRange(obj.oceanRatio, '海洋占比', 0, 1, base.oceanRatio),
    hasRings: typeof obj.hasRings === 'boolean' ? obj.hasRings : base.hasRings,
    ringColor: pickHex(obj.ringColor, base.ringColor, '星环颜色'),
    ringInner,
    ringOuter,
    backdrop,
    roughness: parseFiniteInRange(obj.roughness, '表面粗糙度', 0, 1, base.roughness),
    axialTiltDeg: parseFiniteInRange(obj.axialTiltDeg, '自转倾角', -90, 90, base.axialTiltDeg),
  };
}

function parseStoredTheme(raw: string): PlanetThemeConfig {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parseThemeConfig(parsed, DEFAULT_PLANET_THEME);
  } catch {
    return { ...DEFAULT_PLANET_THEME };
  }
}

function mapPlanetRow(row: UserPlanetJoinedRow): UserPlanetRecord {
  return {
    userId: row.user_id,
    slug: row.slug,
    displayName: row.display_name,
    avatarPreset: isAvatarPreset(row.avatar_preset) ? row.avatar_preset : 'orbit',
    seed: Number(row.seed),
    theme: parseStoredTheme(row.theme_json),
    layoutVersion: Number(row.layout_version),
    bio: row.bio || '',
    bgmPreset: row.bgm_preset || 'silent',
    visibility: VALID_VISIBILITIES.has(row.visibility) ? row.visibility : 'private',
    anniversaryUnlockedYear: Number(row.anniversary_unlocked_year),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapGuestbookRow(row: PlanetGuestbookJoinedRow): PlanetGuestbookEntry {
  return {
    id: row.id,
    planetUserId: row.planet_user_id,
    authorUserId: row.author_user_id,
    authorName: row.author_name || row.author_user_id,
    authorAvatar:
      row.author_avatar && isAvatarPreset(row.author_avatar) ? row.author_avatar : 'orbit',
    kind: VALID_GUESTBOOK_KINDS.has(row.kind) ? row.kind : 'note',
    content: row.content || '',
    planetLat: Number(row.planet_lat),
    planetLon: Number(row.planet_lon),
    status: row.status,
    createdAt: row.created_at,
  };
}

function deriveSeedFromUserId(userId: string): number {
  let hash = 2166136261;
  for (let i = 0; i < userId.length; i += 1) {
    hash ^= userId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.max(1, Math.abs(hash % 999_999));
}

function deriveBaseSlug(username: string, userId: string): string {
  const cleaned = username
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 24);
  if (SLUG_RE.test(cleaned) && !RESERVED_SLUGS.has(cleaned)) {
    return cleaned;
  }
  const suffix = userId.toLowerCase().replace(/[^a-z0-9]/g, '').slice(-8) || randomUrlToken(4);
  return `planet-${suffix}`;
}

async function ensureUserPlanet(
  db: D1Database,
  user: { id: string; username: string; displayName: string; avatarPreset: string },
): Promise<UserPlanetJoinedRow> {
  const fetchJoined = () =>
    db
      .prepare(
        `SELECT p.*, u.display_name, u.avatar_preset, u.created_at AS user_created_at
         FROM user_planets p
         JOIN users u ON u.id = p.user_id
         WHERE p.user_id = ?
         LIMIT 1`,
      )
      .bind(user.id)
      .first<UserPlanetJoinedRow>();

  const existing = await fetchJoined();
  if (existing) return existing;

  const baseSlug = deriveBaseSlug(user.username, user.id);
  const seed = deriveSeedFromUserId(user.id);
  const nowIso = new Date().toISOString();
  const themeJson = JSON.stringify(DEFAULT_PLANET_THEME);

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const candidateSlug =
      attempt === 0 ? baseSlug : `${baseSlug.slice(0, 22)}-${randomUrlToken(3)}`;
    try {
      await db
        .prepare(
          `INSERT OR IGNORE INTO user_planets
             (user_id, slug, seed, theme_json, layout_version, bio, bgm_preset,
              visibility, anniversary_unlocked_year, created_at, updated_at)
           VALUES (?, ?, ?, ?, 1, '', 'silent', 'private', 0, ?, ?)`,
        )
        .bind(user.id, candidateSlug, seed, themeJson, nowIso, nowIso)
        .run();
      const loaded = await fetchJoined();
      if (loaded) return loaded;
    } catch (err) {
      if (!String(err).toLowerCase().includes('unique')) {
        throw err;
      }
    }
  }

  throw new ApiError('初始化个人星球失败，请稍后重试', 503);
}

function exhibitVisibilityAllowsRole(
  exhibitVisibility: UniverseVisibility,
  effectiveRole: 'owner' | 'friend' | 'visitor',
): boolean {
  if (effectiveRole === 'owner') return true;
  if (exhibitVisibility === 'private') return false;
  if (exhibitVisibility === 'friends') return effectiveRole === 'friend';
  return exhibitVisibility === 'public';
}

/**
 * Resolves all exhibits for a planet against real-time DB state:
 * - For `effectiveRole !== 'owner'` (including `?as=visitor` and `?as=friend` previews):
 *   - Strictly filters out hidden/private exhibits AND any exhibit whose underlying
 *     journey/media was deleted, trashed, privatized, or revoked (cross-module revocation sync!).
 *   - Strictly strips exact stop coordinates / GPS lat-lng!
 * - For `effectiveRole === 'owner'`:
 *   - Returns all exhibits with accurate `available` flags so owner can manage broken refs.
 */
async function resolvePlanetExhibits(
  db: D1Database,
  planetOwnerId: string,
  rows: PlanetExhibitRow[],
  options: {
    effectiveRole: 'owner' | 'friend' | 'visitor';
    viewerCtx: AuthzContext;
    isPreview: boolean;
  },
): Promise<PlanetExhibitRecord[]> {
  if (rows.length === 0) return [];

  const isOwnerFullView = options.effectiveRole === 'owner' && !options.isPreview;
  const candidateRows = isOwnerFullView
    ? rows
    : rows.filter((r) => exhibitVisibilityAllowsRole(r.visibility, options.effectiveRole));

  if (candidateRows.length === 0) return [];

  const journeyIds = candidateRows.filter((r) => r.source_kind === 'journey').map((r) => r.target_id);
  const mediaIds = candidateRows.filter((r) => r.source_kind === 'media').map((r) => r.target_id);
  const skyLogIds = candidateRows.filter((r) => r.source_kind === 'sky_log').map((r) => r.target_id);
  const achievementIds = candidateRows
    .filter((r) => r.source_kind === 'achievement')
    .map((r) => r.target_id);

  const [journeyMap, mediaMap] = await Promise.all([
    loadJourneyAccessMap(db, journeyIds),
    loadMediaAccessMap(db, mediaIds),
  ]);

  // Also check journey covers in mediaMap so journey previewUrl respects media revocation!
  const coverMediaIds: string[] = [];
  for (const jEntry of journeyMap.values()) {
    if (jEntry.journey?.coverId && !mediaMap.has(jEntry.journey.coverId)) {
      coverMediaIds.push(jEntry.journey.coverId);
    }
  }
  const coverMediaMap =
    coverMediaIds.length > 0 ? await loadMediaAccessMap(db, coverMediaIds) : new Map();

  const skyLogsById = new Map<
    string,
    { id: string; user_id: string; target_name: string; observed_at: string; seeing_rating: number }
  >();
  if (skyLogIds.length > 0) {
    const uniqueSky = uniqueNonEmptyStrings(skyLogIds);
    const skyRows = await queryInChunks<{
      id: string;
      user_id: string;
      target_name: string;
      observed_at: string;
      seeing_rating: number;
    }>(db, uniqueSky, (chunk, ph) =>
      db
        .prepare(
          `SELECT id, user_id, target_name, observed_at, seeing_rating
           FROM sky_observation_logs
           WHERE id IN (${ph})`,
        )
        .bind(...chunk),
    );
    for (const r of skyRows) {
      skyLogsById.set(r.id, r);
    }
  }

  const unlockedAchievements = new Set<string>();
  if (achievementIds.length > 0) {
    const achRes = await db
      .prepare('SELECT achievement_id FROM user_achievements WHERE user_id = ?')
      .bind(planetOwnerId)
      .all<{ achievement_id: string }>();
    for (const r of achRes.results) {
      unlockedAchievements.add(r.achievement_id);
    }
  }

  const allowMemberJourneys = !options.isPreview && options.effectiveRole === 'friend';
  const result: PlanetExhibitRecord[] = [];

  for (const row of candidateRows) {
    let available = false;
    let previewUrl: string | null = null;
    let href: string | null = null;
    let metaSummary = '';

    if (row.source_kind === 'journey') {
      const jEntry = journeyMap.get(row.target_id);
      const visible = await isJourneyCurrentlyVisible(db, jEntry, {
        viewerCtx: options.viewerCtx,
        allowOwnerBypass: isOwnerFullView,
        allowMemberJourneys,
      });
      if (visible && jEntry?.journey) {
        available = true;
        href = `/atlas?journey=${row.target_id}`;
        const stopCount = jEntry.journey.stops?.length ?? 0;
        // Strictly strip exact stop coordinates (lat/lng) from metaSummary!
        const regions = [
          ...new Set(
            (jEntry.journey.stops ?? [])
              .map((s) => (s.region || '').trim())
              .filter(Boolean),
          ),
        ].slice(0, 3);
        const parts = [
          jEntry.journey.title,
          jEntry.journey.startDate || '',
          `${stopCount} 站`,
          regions.join(' · '),
        ].filter(Boolean);
        metaSummary = parts.join(' · ');

        if (jEntry.journey.coverId) {
          const coverEntry =
            mediaMap.get(jEntry.journey.coverId) ?? coverMediaMap.get(jEntry.journey.coverId);
          const coverVisible = await isMediaCurrentlyVisible(db, coverEntry, planetOwnerId, {
            viewerCtx: options.viewerCtx,
            allowOwnerBypass: isOwnerFullView,
            allowMemberJourneys,
          });
          if (coverVisible) {
            previewUrl = `/api/files/${jEntry.journey.coverId}?variant=thumbnail`;
          }
        }
      }
    } else if (row.source_kind === 'media') {
      const mEntry = mediaMap.get(row.target_id);
      const visible = await isMediaCurrentlyVisible(db, mEntry, planetOwnerId, {
        viewerCtx: options.viewerCtx,
        allowOwnerBypass: isOwnerFullView,
        allowMemberJourneys,
      });
      if (visible && mEntry?.media) {
        available = true;
        previewUrl = `/api/files/${row.target_id}?variant=preview`;
        href = `/gallery?media=${row.target_id}`;
        // Never leak exact GPS coordinates
        metaSummary = (mEntry.media.caption || mEntry.media.name || '').slice(0, 120);
      }
    } else if (row.source_kind === 'sky_log') {
      const sky = skyLogsById.get(row.target_id);
      if (sky && sky.user_id === planetOwnerId) {
        available = true;
        href = '/observatory';
        // Strip exact lat/lng from sky log summary
        metaSummary = [
          sky.target_name || '夜空观测',
          sky.observed_at.slice(0, 10),
          `视宁度 ${sky.seeing_rating}/5`,
        ].join(' · ');
      }
    } else if (row.source_kind === 'achievement') {
      if (isAchievementId(row.target_id) && unlockedAchievements.has(row.target_id)) {
        const def = getAchievementDef(row.target_id);
        available = true;
        href = '/account';
        metaSummary = `${def.title} · ${def.description}`;
      }
    } else if (row.source_kind === 'arcade_honor') {
      if (row.target_id) {
        available = true;
        href = '/arcade';
        metaSummary = row.label || row.target_id;
      }
    }

    // Non-owner / preview views STRICTLY drop unavailable/revoked exhibits
    if (!isOwnerFullView && !available) {
      continue;
    }

    result.push({
      id: row.id,
      userId: row.user_id,
      sourceKind: row.source_kind,
      targetId: row.target_id,
      label: row.label,
      note: row.note || '',
      planetLat: Number(row.planet_lat),
      planetLon: Number(row.planet_lon),
      sortOrder: Number(row.sort_order),
      visibility: row.visibility,
      available,
      previewUrl,
      href,
      metaSummary,
      createdAt: row.created_at,
    });
  }

  return result;
}

async function loadPlanetGuestbook(
  db: D1Database,
  planetUserId: string,
  includeHidden: boolean,
): Promise<PlanetGuestbookEntry[]> {
  const sql = includeHidden
    ? `SELECT g.*, u.display_name AS author_name, u.avatar_preset AS author_avatar
       FROM planet_guestbook g
       LEFT JOIN users u ON u.id = g.author_user_id
       WHERE g.planet_user_id = ? AND g.status IN ('visible', 'hidden')
       ORDER BY g.created_at DESC
       LIMIT 100`
    : `SELECT g.*, u.display_name AS author_name, u.avatar_preset AS author_avatar
       FROM planet_guestbook g
       LEFT JOIN users u ON u.id = g.author_user_id
       WHERE g.planet_user_id = ? AND g.status = 'visible'
       ORDER BY g.created_at DESC
       LIMIT 100`;

  const rows = await db.prepare(sql).bind(planetUserId).all<PlanetGuestbookJoinedRow>();
  return rows.results.map(mapGuestbookRow);
}

// ---------- Owner Planet Management ----------

universeRoutes.get('/api/universe/me', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);

  const planetRow = await ensureUserPlanet(costEnv.DB, user);

  // Registration anniversary check (>= 1 year ago & new anniversary year unlocked)
  const registeredMs = Number(planetRow.user_created_at || Date.parse(user.createdAt));
  const elapsedYears = Number.isFinite(registeredMs)
    ? Math.floor((Date.now() - registeredMs) / YEAR_MS)
    : 0;
  let anniversaryBanner: UniverseViewPayload['anniversaryBanner'] = null;
  let unlockedYear = Number(planetRow.anniversary_unlocked_year || 0);
  if (elapsedYears >= 1 && elapsedYears > unlockedYear) {
    unlockedYear = elapsedYears;
    await costEnv.DB.prepare(
      'UPDATE user_planets SET anniversary_unlocked_year = ? WHERE user_id = ?',
    )
      .bind(unlockedYear, user.id)
      .run();
    anniversaryBanner = {
      years: unlockedYear,
      message: `星历周年纪念：欢迎回到你的私人星球，这是你在此记录的第 ${unlockedYear} 年。`,
    };
  }

  const [exhibitRows, guestbook, capsules] = await Promise.all([
    costEnv.DB.prepare(
      'SELECT * FROM planet_exhibits WHERE user_id = ? ORDER BY sort_order ASC, created_at DESC',
    )
      .bind(user.id)
      .all<PlanetExhibitRow>(),
    loadPlanetGuestbook(costEnv.DB, user.id, true),
    loadCapsulesForPlanet(costEnv.DB, ctx, user.id, { viewerRole: 'owner', isPreview: false }),
  ]);

  const exhibits = await resolvePlanetExhibits(costEnv.DB, user.id, exhibitRows.results, {
    effectiveRole: 'owner',
    viewerCtx: ctx,
    isPreview: false,
  });

  const payload: UniverseViewPayload = {
    planet: mapPlanetRow({ ...planetRow, anniversary_unlocked_year: unlockedYear }),
    exhibits,
    guestbook,
    capsules,
    viewerRole: 'owner',
    previewMode: null,
    anniversaryBanner,
  };
  return c.json(payload);
});

universeRoutes.put('/api/universe/me', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);

  const limited = await Promise.all([
    countRateLimit(costEnv, `uni:put:u:${user.id}`, 15 * 60_000, 30),
    countRateLimit(costEnv, `uni:put:ip:${ctx.address}`, 15 * 60_000, 60),
  ]);
  if (limited.some(Boolean)) {
    throw new ApiError('更新星球设置过于频繁，请稍后再试', 429);
  }
  await enforceMemberApiQuota(costEnv, user.id, { isAdmin: ctx.isAdmin });

  const existing = await ensureUserPlanet(costEnv.DB, user);
  const body = await readBoundedJson(c.req.raw);

  const nextSlug = body.slug !== undefined ? validateSlug(body.slug) : existing.slug;
  if (nextSlug !== existing.slug) {
    const conflict = await costEnv.DB.prepare(
      'SELECT user_id FROM user_planets WHERE slug = ? AND user_id != ? LIMIT 1',
    )
      .bind(nextSlug, user.id)
      .first<{ user_id: string }>();
    if (conflict) {
      throw new ApiError('该星球短链已被其他旅人占用，请换一个', 409);
    }
  }

  let nextSeed = Number(existing.seed);
  if (body.seed !== undefined) {
    const parsedSeed = Number(body.seed);
    if (!Number.isSafeInteger(parsedSeed) || parsedSeed < 1 || parsedSeed > 2_147_483_647) {
      throw new ApiError('星球随机种子需为正整数', 400);
    }
    nextSeed = parsedSeed;
  }

  const currentTheme = parseStoredTheme(existing.theme_json);
  const nextTheme =
    body.theme !== undefined ? parseThemeConfig(body.theme, currentTheme) : currentTheme;
  const nextBio =
    body.bio !== undefined ? sanitizeText(body.bio, '星球简介', 0, 240) : existing.bio;
  const nextBgm =
    body.bgmPreset !== undefined
      ? sanitizeText(body.bgmPreset, '背景音预设', 1, 40)
      : existing.bgm_preset;
  const nextVisibility =
    body.visibility !== undefined
      ? parseVisibility(body.visibility, existing.visibility)
      : existing.visibility;

  const nowIso = new Date().toISOString();
  const nextLayoutVersion = Number(existing.layout_version) + 1;

  try {
    await costEnv.DB.prepare(
      `UPDATE user_planets
       SET slug = ?, seed = ?, theme_json = ?, layout_version = ?, bio = ?,
           bgm_preset = ?, visibility = ?, updated_at = ?
       WHERE user_id = ?`,
    )
      .bind(
        nextSlug,
        nextSeed,
        JSON.stringify(nextTheme),
        nextLayoutVersion,
        nextBio,
        nextBgm,
        nextVisibility,
        nowIso,
        user.id,
      )
      .run();
  } catch (err) {
    if (String(err).toLowerCase().includes('unique')) {
      throw new ApiError('该星球短链已被其他旅人占用，请换一个', 409);
    }
    throw err;
  }

  return c.json({
    planet: mapPlanetRow({
      ...existing,
      slug: nextSlug,
      seed: nextSeed,
      theme_json: JSON.stringify(nextTheme),
      layout_version: nextLayoutVersion,
      bio: nextBio,
      bgm_preset: nextBgm,
      visibility: nextVisibility,
      updated_at: nowIso,
    }),
  });
});

async function verifyExhibitReferenceAuthorization(
  c: Context<{ Bindings: AppBindings; Variables: AppVariables }>,
  costEnv: AppBindings,
  ctx: AuthzContext & { visitorId: string; address: string },
  userId: string,
  sourceKind: PlanetExhibitKind,
  targetId: string,
  visibility: UniverseVisibility,
  isUpdate: boolean,
): Promise<void> {
  const isPublicPublish = visibility !== 'private';

  if (sourceKind === 'journey') {
    const jMap = await loadJourneyAccessMap(costEnv.DB, [targetId]);
    const entry = jMap.get(targetId);
    if (!entry || !entry.exists || entry.trashed || !entry.journey) {
      throw new ApiError('目标旅途不存在', isUpdate ? 403 : 404);
    }
    const readable = await canReadJourney(costEnv.DB, ctx, entry.journey, entry.ownerId);
    const canExpose =
      readable &&
      (!isPublicPublish || isOwnerOrAdmin(ctx, entry.ownerId) || entry.journey.visibility === 'public');
    if (!canExpose) {
      await writeAppLog(
        costEnv,
        {
          level: 'warn',
          source: 'server',
          category: 'universe',
          message: isUpdate
            ? 'Blocked universe exhibit visibility escalation for unauthorized journey'
            : 'Blocked unauthorized journey exhibit creation',
          path: c.req.path,
          method: c.req.method,
          status: 403,
          visitorId: ctx.visitorId,
          address: ctx.address,
          meta: { userId, sourceKind, targetId, visibility },
        },
        getWaitUntilSafe(c),
      );
      throw new ApiError('无权将该旅途公开或对好友展示为星球展品', 403);
    }
    return;
  }

  if (sourceKind === 'media') {
    const mMap = await loadMediaAccessMap(costEnv.DB, [targetId]);
    const entry = mMap.get(targetId);
    const allowed = await canCallerReferenceMedia(costEnv.DB, ctx, entry, isPublicPublish);
    if (!allowed) {
      await writeAppLog(
        costEnv,
        {
          level: 'warn',
          source: 'server',
          category: 'universe',
          message: isUpdate
            ? 'Blocked universe exhibit visibility escalation for unauthorized media'
            : 'Blocked unauthorized media exhibit creation',
          path: c.req.path,
          method: c.req.method,
          status: isUpdate ? 403 : 400,
          visitorId: ctx.visitorId,
          address: ctx.address,
          meta: { userId, sourceKind, targetId, visibility },
        },
        getWaitUntilSafe(c),
      );
      throw new ApiError('目标影像不存在或无权以当前可见性展示', isUpdate ? 403 : 400);
    }
    return;
  }

  if (sourceKind === 'sky_log') {
    const sky = await costEnv.DB.prepare(
      'SELECT id FROM sky_observation_logs WHERE id = ? AND user_id = ? LIMIT 1',
    )
      .bind(targetId, userId)
      .first<{ id: string }>();
    if (!sky) {
      throw new ApiError('目标观测日志不存在或无权引用', isUpdate ? 403 : 404);
    }
    return;
  }

  if (sourceKind === 'achievement') {
    if (!isAchievementId(targetId)) {
      throw new ApiError('无效的成就标识', 400);
    }
    const unlocked = await costEnv.DB.prepare(
      'SELECT 1 AS ok FROM user_achievements WHERE user_id = ? AND achievement_id = ? LIMIT 1',
    )
      .bind(userId, targetId)
      .first<{ ok: number }>();
    if (!unlocked) {
      throw new ApiError('尚未解锁该成就，无法展示', isUpdate ? 403 : 400);
    }
  }
}

universeRoutes.post('/api/universe/me/exhibits', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);

  const limited = await Promise.all([
    countRateLimit(costEnv, `uni:exh:u:${user.id}`, 15 * 60_000, 40),
    countRateLimit(costEnv, `uni:exh:ip:${ctx.address}`, 15 * 60_000, 80),
  ]);
  if (limited.some(Boolean)) {
    throw new ApiError('添加星球展品过于频繁，请稍后再试', 429);
  }
  await enforceMemberApiQuota(costEnv, user.id, { isAdmin: ctx.isAdmin });

  await ensureUserPlanet(costEnv.DB, user);

  const countRow = await costEnv.DB.prepare(
    'SELECT COUNT(*) AS cnt FROM planet_exhibits WHERE user_id = ?',
  )
    .bind(user.id)
    .first<{ cnt: number }>();
  if (Number(countRow?.cnt ?? 0) >= MAX_EXHIBITS_PER_PLANET) {
    throw new ApiError(`星球最多放置 ${MAX_EXHIBITS_PER_PLANET} 个地标展品`, 400);
  }

  const body = await readBoundedJson(c.req.raw);
  if (
    typeof body.sourceKind !== 'string' ||
    !VALID_EXHIBIT_KINDS.has(body.sourceKind as PlanetExhibitKind)
  ) {
    throw new ApiError('无效的展品来源类型', 400);
  }
  const sourceKind = body.sourceKind as PlanetExhibitKind;
  const targetId = id(body.targetId);
  const label = sanitizeText(body.label ?? targetId, '展品标题', 1, 80);
  const note =
    body.note === undefined || body.note === null
      ? ''
      : sanitizeText(body.note, '展品附注', 0, 300);
  const planetLat = parseFiniteInRange(body.planetLat, '星球纬度', -90, 90, 0);
  const planetLon = parseFiniteInRange(body.planetLon, '星球经度', -180, 180, 0);
  const rawSort = body.sortOrder === undefined ? Number(countRow?.cnt ?? 0) : Number(body.sortOrder);
  if (!Number.isSafeInteger(rawSort) || rawSort < -1000 || rawSort > 10_000) {
    throw new ApiError('排序权重超出有效范围', 400);
  }
  const visibility = parseVisibility(body.visibility, 'private');

  // Verify target exists and caller is authorized to reference it at requested visibility
  await verifyExhibitReferenceAuthorization(
    c,
    costEnv,
    ctx,
    user.id,
    sourceKind,
    targetId,
    visibility,
    false,
  );

  const exhibitId = `exb_${randomUrlToken(10)}`;
  const createdAt = new Date().toISOString();

  await costEnv.DB.prepare(
    `INSERT INTO planet_exhibits
       (id, user_id, source_kind, target_id, label, note, planet_lat, planet_lon, sort_order, visibility, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      exhibitId,
      user.id,
      sourceKind,
      targetId,
      label,
      note,
      planetLat,
      planetLon,
      rawSort,
      visibility,
      createdAt,
    )
    .run();

  const row: PlanetExhibitRow = {
    id: exhibitId,
    user_id: user.id,
    source_kind: sourceKind,
    target_id: targetId,
    label,
    note,
    planet_lat: planetLat,
    planet_lon: planetLon,
    sort_order: rawSort,
    visibility,
    created_at: createdAt,
  };
  const [resolved] = await resolvePlanetExhibits(costEnv.DB, user.id, [row], {
    effectiveRole: 'owner',
    viewerCtx: ctx,
    isPreview: false,
  });

  return c.json({ exhibit: resolved }, 201);
});

universeRoutes.patch('/api/universe/me/exhibits/:id', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);

  await enforceMemberApiQuota(costEnv, user.id, { isAdmin: ctx.isAdmin });

  const exhibitId = id(c.req.param('id'));
  const existing = await costEnv.DB.prepare(
    'SELECT * FROM planet_exhibits WHERE id = ? AND user_id = ? LIMIT 1',
  )
    .bind(exhibitId, user.id)
    .first<PlanetExhibitRow>();
  if (!existing) {
    throw new ApiError('星球展品不存在或无权修改', 404);
  }

  const body = await readBoundedJson(c.req.raw);
  const nextLabel =
    body.label !== undefined ? sanitizeText(body.label, '展品标题', 1, 80) : existing.label;
  const nextNote =
    body.note !== undefined ? sanitizeText(body.note, '展品附注', 0, 300) : existing.note;
  const nextLat =
    body.planetLat !== undefined
      ? parseFiniteInRange(body.planetLat, '星球纬度', -90, 90)
      : Number(existing.planet_lat);
  const nextLon =
    body.planetLon !== undefined
      ? parseFiniteInRange(body.planetLon, '星球经度', -180, 180)
      : Number(existing.planet_lon);
  const nextSort =
    body.sortOrder !== undefined ? Number(body.sortOrder) : Number(existing.sort_order);
  if (!Number.isSafeInteger(nextSort) || nextSort < -1000 || nextSort > 10_000) {
    throw new ApiError('排序权重超出有效范围', 400);
  }
  const nextVisibility =
    body.visibility !== undefined
      ? parseVisibility(body.visibility, existing.visibility)
      : existing.visibility;

  // P1-27: Re-verify underlying resource authorization whenever visibility is elevated or kept non-private
  if (nextVisibility !== 'private') {
    await verifyExhibitReferenceAuthorization(
      c,
      costEnv,
      ctx,
      user.id,
      existing.source_kind,
      existing.target_id,
      nextVisibility,
      true,
    );
  }

  await costEnv.DB.prepare(
    `UPDATE planet_exhibits
     SET label = ?, note = ?, planet_lat = ?, planet_lon = ?, sort_order = ?, visibility = ?
     WHERE id = ? AND user_id = ?`,
  )
    .bind(nextLabel, nextNote, nextLat, nextLon, nextSort, nextVisibility, exhibitId, user.id)
    .run();

  const updatedRow: PlanetExhibitRow = {
    ...existing,
    label: nextLabel,
    note: nextNote,
    planet_lat: nextLat,
    planet_lon: nextLon,
    sort_order: nextSort,
    visibility: nextVisibility,
  };
  const [resolved] = await resolvePlanetExhibits(costEnv.DB, user.id, [updatedRow], {
    effectiveRole: 'owner',
    viewerCtx: ctx,
    isPreview: false,
  });

  return c.json({ exhibit: resolved });
});

universeRoutes.delete('/api/universe/me/exhibits/:id', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);

  await enforceMemberApiQuota(costEnv, user.id, { isAdmin: ctx.isAdmin });

  const exhibitId = id(c.req.param('id'));
  const res = await costEnv.DB.prepare(
    'DELETE FROM planet_exhibits WHERE id = ? AND user_id = ?',
  )
    .bind(exhibitId, user.id)
    .run();
  if (Number(res.meta.changes ?? 0) === 0) {
    throw new ApiError('星球展品不存在或无权删除', 404);
  }

  return c.json({ ok: true, id: exhibitId });
});

// ---------- Public Planet View & Guestbook ----------

universeRoutes.get('/api/universe/public/:slug', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');

  const slug = validateSlug(c.req.param('slug'));
  const planetRow = await costEnv.DB.prepare(
    `SELECT p.*, u.display_name, u.avatar_preset, u.created_at AS user_created_at
     FROM user_planets p
     JOIN users u ON u.id = p.user_id
     WHERE p.slug = ? AND u.status = 'active'
     LIMIT 1`,
  )
    .bind(slug)
    .first<UserPlanetJoinedRow>();

  if (!planetRow) {
    throw new ApiError('星球不存在', 404);
  }

  const isOwner = Boolean(ctx.user && ctx.user.id === planetRow.user_id);
  const rawAs = (c.req.query('as') || '').trim().toLowerCase();

  let effectiveRole: 'owner' | 'friend' | 'visitor' = 'visitor';
  let previewMode: 'visitor' | 'friend' | null = null;

  if (isOwner) {
    if (rawAs === 'visitor' || rawAs === 'friend') {
      effectiveRole = rawAs;
      previewMode = rawAs;
    } else {
      effectiveRole = 'owner';
      previewMode = null;
    }
  } else {
    // Non-owners NEVER get ?as= preview override; strictly enforce block + visibility + friendship
    if (ctx.user && (await isBlockedBetween(costEnv.DB, ctx.user.id, planetRow.user_id))) {
      throw new ApiError('星球不存在或不可访问', 404);
    }

    const isFriend = Boolean(
      ctx.user && (await areUsersFriends(costEnv.DB, ctx.user.id, planetRow.user_id)),
    );

    if (planetRow.visibility === 'private') {
      throw new ApiError('该星球尚未公开', 404);
    }
    if (planetRow.visibility === 'friends' && !isFriend) {
      throw new ApiError('该星球仅对好友开放', 403);
    }

    effectiveRole = isFriend ? 'friend' : 'visitor';
    previewMode = null;
  }

  const isPreview = previewMode !== null;
  const includeHiddenGuestbook = effectiveRole === 'owner' && !isPreview;

  const [exhibitRows, guestbook, capsules] = await Promise.all([
    costEnv.DB.prepare(
      'SELECT * FROM planet_exhibits WHERE user_id = ? ORDER BY sort_order ASC, created_at DESC',
    )
      .bind(planetRow.user_id)
      .all<PlanetExhibitRow>(),
    loadPlanetGuestbook(costEnv.DB, planetRow.user_id, includeHiddenGuestbook),
    loadCapsulesForPlanet(costEnv.DB, ctx, planetRow.user_id, {
      viewerRole: effectiveRole,
      isPreview,
    }),
  ]);

  const exhibits = await resolvePlanetExhibits(
    costEnv.DB,
    planetRow.user_id,
    exhibitRows.results,
    {
      effectiveRole,
      viewerCtx: ctx,
      isPreview,
    },
  );

  const payload: UniverseViewPayload = {
    planet: mapPlanetRow(planetRow),
    exhibits,
    guestbook,
    capsules,
    viewerRole: effectiveRole,
    previewMode,
    anniversaryBanner: null,
  };
  return c.json(payload);
});

universeRoutes.post('/api/universe/public/:slug/guestbook', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);

  const limited = await Promise.all([
    countRateLimit(costEnv, `uni:gb:u:${user.id}`, 15 * 60_000, 15),
    countRateLimit(costEnv, `uni:gb:ip:${ctx.address}`, 15 * 60_000, 30),
  ]);
  if (limited.some(Boolean)) {
    throw new ApiError('星球留言过于频繁，请稍后再试', 429);
  }
  await enforceMemberApiQuota(costEnv, user.id, { isAdmin: ctx.isAdmin });

  const slug = validateSlug(c.req.param('slug'));
  const planet = await costEnv.DB.prepare(
    `SELECT p.user_id, p.visibility
     FROM user_planets p
     JOIN users u ON u.id = p.user_id
     WHERE p.slug = ? AND u.status = 'active'
     LIMIT 1`,
  )
    .bind(slug)
    .first<{ user_id: string; visibility: UniverseVisibility }>();

  if (!planet) {
    throw new ApiError('星球不存在', 404);
  }

  if (user.id !== planet.user_id) {
    if (await isBlockedBetween(costEnv.DB, user.id, planet.user_id)) {
      throw new ApiError('无法在此星球留言', 403);
    }
    if (planet.visibility === 'private') {
      throw new ApiError('该星球尚未公开，无法留言', 404);
    }
    if (planet.visibility === 'friends') {
      const friend = await areUsersFriends(costEnv.DB, user.id, planet.user_id);
      if (!friend) {
        throw new ApiError('该星球仅限好友留言', 403);
      }
    }
  }

  const body = await readBoundedJson(c.req.raw);
  const rawKind = body.kind === undefined ? 'note' : body.kind;
  if (typeof rawKind !== 'string' || !VALID_GUESTBOOK_KINDS.has(rawKind as PlanetGuestbookKind)) {
    throw new ApiError('无效的留言类型', 400);
  }
  const kind = rawKind as PlanetGuestbookKind;
  const content = sanitizeText(
    body.content ?? '',
    '留言内容',
    kind === 'note' ? 1 : 0,
    300,
  );
  const planetLat = parseFiniteInRange(body.planetLat, '星球纬度', -90, 90, 0);
  const planetLon = parseFiniteInRange(body.planetLon, '星球经度', -180, 180, 0);

  const entryId = `gbk_${randomUrlToken(10)}`;
  const createdAt = new Date().toISOString();

  await costEnv.DB.prepare(
    `INSERT INTO planet_guestbook
       (id, planet_user_id, author_user_id, kind, content, planet_lat, planet_lon, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'visible', ?)`,
  )
    .bind(entryId, planet.user_id, user.id, kind, content, planetLat, planetLon, createdAt)
    .run();

  if (user.id !== planet.user_id) {
    await emitUserNotification(costEnv.DB, {
      userId: planet.user_id,
      kind: 'planet_note',
      dedupeKey: `planet_note:${entryId}`,
      actorUserId: user.id,
      actorName: user.displayName,
      targetKind: 'planet',
      targetId: slug,
      title: `${user.displayName} 在你的星球留下了足迹`,
      body: content || '留下一枚星尘印记',
    });
  }

  const entry: PlanetGuestbookEntry = {
    id: entryId,
    planetUserId: planet.user_id,
    authorUserId: user.id,
    authorName: user.displayName,
    authorAvatar: user.avatarPreset,
    kind,
    content,
    planetLat,
    planetLon,
    status: 'visible',
    createdAt,
  };
  return c.json({ entry }, 201);
});

universeRoutes.patch('/api/universe/me/guestbook/:id', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);

  await enforceMemberApiQuota(costEnv, user.id, { isAdmin: ctx.isAdmin });

  const entryId = id(c.req.param('id'));
  const body = await readBoundedJson(c.req.raw);
  if (body.status !== 'visible' && body.status !== 'hidden' && body.status !== 'deleted') {
    throw new ApiError('无效的留言状态，请传入 visible、hidden 或 deleted', 400);
  }
  const nextStatus = body.status;

  const existing = await costEnv.DB.prepare(
    'SELECT id, planet_user_id, author_user_id FROM planet_guestbook WHERE id = ? LIMIT 1',
  )
    .bind(entryId)
    .first<{ id: string; planet_user_id: string; author_user_id: string }>();
  if (!existing) {
    throw new ApiError('留言记录不存在', 404);
  }

  const isPlanetOwner = existing.planet_user_id === user.id;
  const isAuthor = existing.author_user_id === user.id;
  if (!isPlanetOwner && !(isAuthor && nextStatus === 'deleted')) {
    throw new ApiError('无权修改该条星球留言', 403);
  }

  await costEnv.DB.prepare('UPDATE planet_guestbook SET status = ? WHERE id = ?')
    .bind(nextStatus, entryId)
    .run();

  return c.json({ ok: true, id: entryId, status: nextStatus });
});
