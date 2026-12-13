import { Hono } from 'hono';
import { ApiError } from '../../shared/errors';
import type {
  UniverseVisibility,
  YearbookConfig,
  YearbookRecord,
} from '../../shared/v70-contracts';
import { id } from '../../shared/validators';
import {
  areUsersFriends,
  bumpLibraryVersion,
  canReadJourney,
  isBlockedBetween,
  isOwnerOrAdmin,
  isSiteAdmin,
} from '../lib/authz';
import { enforceMemberApiQuota } from '../middleware/cost-limits';
import {
  countRateLimit,
  hmacHex,
  readBoundedJson,
  requireCloudUser,
} from '../middleware/security';
import type { AppBindings, AppVariables, CloudContext } from '../types';
import {
  buildShareTokenHashes,
  canCallerReferenceMedia,
  isJourneyCurrentlyVisible,
  isMediaCurrentlyVisible,
  loadJourneyAccessMap,
  loadMediaAccessMap,
  randomUrlToken,
  verifyShareTokenHash,
} from './exhibitions';

export const yearbookRoutes = new Hono<{ Bindings: AppBindings; Variables: AppVariables }>();

const SHARE_TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;
const YEAR_OR_DATE_RE = /^\d{4}(?:-\d{2}-\d{2})?$/;
const VALID_VISIBILITIES = new Set<UniverseVisibility>(['private', 'friends', 'public']);
const VALID_MODES = new Set(['flight', 'train', 'drive', 'hike', 'ferry'] as const);
const VALID_THEMES = new Set<YearbookConfig['themeTone']>([
  'ink-paper',
  'deep-cosmos',
  'warm-ochre',
]);

type YearbookRow = {
  id: string;
  user_id: string;
  title: string;
  year_start: string;
  year_end: string;
  config_json: string;
  soundtrack_preset: string;
  visibility: UniverseVisibility;
  share_token_hash: string | null;
  share_token_lookup: string | null;
  revoked_at: string | null;
  created_at: string;
  updated_at: string;
};

const DEFAULT_YEARBOOK_CONFIG: YearbookConfig = {
  journeyIds: [],
  mediaIds: [],
  transportSegments: [],
  captions: {},
  themeTone: 'ink-paper',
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

function parseYearBound(raw: unknown, label: string): string {
  const val = sanitizeText(raw, label, 4, 10);
  if (!YEAR_OR_DATE_RE.test(val)) {
    throw new ApiError(`${label}需为 YYYY 或 YYYY-MM-DD 格式`, 400);
  }
  return val;
}

function parseVisibility(raw: unknown, fallback: UniverseVisibility = 'private'): UniverseVisibility {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw === 'string' && VALID_VISIBILITIES.has(raw as UniverseVisibility)) {
    return raw as UniverseVisibility;
  }
  throw new ApiError('无效的可见性设置', 400);
}

function parseYearbookConfigInput(raw: unknown): YearbookConfig {
  if (raw === undefined || raw === null) {
    return { ...DEFAULT_YEARBOOK_CONFIG, journeyIds: [], mediaIds: [], transportSegments: [], captions: {} };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ApiError('年度回忆配置必须是对象', 400);
  }
  const obj = raw as Record<string, unknown>;

  const journeyIds: string[] = [];
  if (obj.journeyIds !== undefined) {
    if (!Array.isArray(obj.journeyIds) || obj.journeyIds.length > 50) {
      throw new ApiError('关联旅途列表最多包含 50 段旅程', 400);
    }
    const seen = new Set<string>();
    for (const item of obj.journeyIds) {
      const jid = id(item);
      if (!seen.has(jid)) {
        seen.add(jid);
        journeyIds.push(jid);
      }
    }
  }

  const mediaIds: string[] = [];
  if (obj.mediaIds !== undefined) {
    if (!Array.isArray(obj.mediaIds) || obj.mediaIds.length > 200) {
      throw new ApiError('关联影像列表最多包含 200 张作品', 400);
    }
    const seen = new Set<string>();
    for (const item of obj.mediaIds) {
      const mid = id(item);
      if (!seen.has(mid)) {
        seen.add(mid);
        mediaIds.push(mid);
      }
    }
  }

  const transportSegments: YearbookConfig['transportSegments'] = [];
  if (obj.transportSegments !== undefined) {
    if (!Array.isArray(obj.transportSegments) || obj.transportSegments.length > 100) {
      throw new ApiError('交通轨迹段最多包含 100 条记录', 400);
    }
    for (const seg of obj.transportSegments) {
      if (!seg || typeof seg !== 'object' || Array.isArray(seg)) {
        throw new ApiError('交通轨迹段格式无效', 400);
      }
      const s = seg as Record<string, unknown>;
      const mode = s.mode;
      if (typeof mode !== 'string' || !VALID_MODES.has(mode as YearbookConfig['transportSegments'][number]['mode'])) {
        throw new ApiError('无效的交通方式', 400);
      }
      transportSegments.push({
        fromStop: sanitizeText(s.fromStop, '起点站名', 1, 80),
        toStop: sanitizeText(s.toStop, '终点站名', 1, 80),
        mode: mode as YearbookConfig['transportSegments'][number]['mode'],
      });
    }
  }

  const captions: Record<string, string> = {};
  if (obj.captions !== undefined) {
    if (!obj.captions || typeof obj.captions !== 'object' || Array.isArray(obj.captions)) {
      throw new ApiError('字幕文案映射必须是对象', 400);
    }
    const entries = Object.entries(obj.captions as Record<string, unknown>);
    if (entries.length > 250) {
      throw new ApiError('字幕文案条数超过上限', 400);
    }
    for (const [k, v] of entries) {
      const key = id(k);
      captions[key] = sanitizeText(v ?? '', '字幕文案', 0, 240);
    }
  }

  let themeTone: YearbookConfig['themeTone'] = 'ink-paper';
  if (obj.themeTone !== undefined) {
    if (typeof obj.themeTone !== 'string' || !VALID_THEMES.has(obj.themeTone as YearbookConfig['themeTone'])) {
      throw new ApiError('无效的年度回忆色调主题', 400);
    }
    themeTone = obj.themeTone as YearbookConfig['themeTone'];
  }

  return {
    journeyIds,
    mediaIds,
    transportSegments,
    captions,
    themeTone,
  };
}

function parseStoredConfig(raw: string): YearbookConfig {
  try {
    const parsed = JSON.parse(raw) as Partial<YearbookConfig>;
    return {
      journeyIds: Array.isArray(parsed.journeyIds)
        ? parsed.journeyIds.filter((v): v is string => typeof v === 'string')
        : [],
      mediaIds: Array.isArray(parsed.mediaIds)
        ? parsed.mediaIds.filter((v): v is string => typeof v === 'string')
        : [],
      transportSegments: Array.isArray(parsed.transportSegments) ? parsed.transportSegments : [],
      captions:
        parsed.captions && typeof parsed.captions === 'object' && !Array.isArray(parsed.captions)
          ? (parsed.captions as Record<string, string>)
          : {},
      themeTone:
        parsed.themeTone && VALID_THEMES.has(parsed.themeTone) ? parsed.themeTone : 'ink-paper',
    };
  } catch {
    return { ...DEFAULT_YEARBOOK_CONFIG, journeyIds: [], mediaIds: [], transportSegments: [], captions: {} };
  }
}

function requireYearbookActor(ctx: CloudContext): { userId: string; isAdmin: boolean } {
  if (ctx.user) {
    requireCloudUser(ctx);
    return { userId: ctx.user.id, isAdmin: isSiteAdmin(ctx) };
  }
  if (isSiteAdmin(ctx)) {
    return { userId: '', isAdmin: true };
  }
  throw new ApiError('请先登录账号', 401);
}

function mapYearbookRow(
  row: YearbookRow,
  configOverride?: YearbookConfig,
  shareToken?: string | null,
): YearbookRecord {
  return {
    id: row.id,
    userId: row.user_id,
    title: row.title,
    yearStart: row.year_start,
    yearEnd: row.year_end,
    config: configOverride ?? parseStoredConfig(row.config_json),
    soundtrackPreset: row.soundtrack_preset || 'silent',
    visibility: VALID_VISIBILITIES.has(row.visibility) ? row.visibility : 'private',
    ...(shareToken !== undefined ? { shareToken } : {}),
    revokedAt: row.revoked_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function verifyYearbookReferences(
  db: D1Database,
  ctx: CloudContext,
  config: YearbookConfig,
  visibility: UniverseVisibility,
): Promise<void> {
  const isPublicPublish = visibility !== 'private';
  const [journeyMap, mediaMap] = await Promise.all([
    loadJourneyAccessMap(db, config.journeyIds),
    loadMediaAccessMap(db, config.mediaIds),
  ]);

  for (const jid of config.journeyIds) {
    const entry = journeyMap.get(jid);
    if (!entry || !entry.exists || entry.trashed || !entry.journey) {
      throw new ApiError(`引用的旅途 ${jid} 不存在或已移入回收站`, 400);
    }
    const readable = isPublicPublish
      ? isOwnerOrAdmin(ctx, entry.ownerId) || entry.journey.visibility === 'public'
      : await canReadJourney(db, ctx, entry.journey, entry.ownerId);
    if (!readable) {
      throw new ApiError(`无权引用旅途 ${jid}`, 400);
    }
  }

  for (const mid of config.mediaIds) {
    const entry = mediaMap.get(mid);
    const allowed = await canCallerReferenceMedia(db, ctx, entry, isPublicPublish);
    if (!allowed) {
      throw new ApiError(`引用的影像 ${mid} 不存在或未获授权`, 400);
    }
  }
}

// ---------- Routes ----------

yearbookRoutes.get('/api/yearbooks', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const actor = requireYearbookActor(ctx);

  const rows = actor.isAdmin
    ? await costEnv.DB.prepare(
        "SELECT * FROM yearbooks WHERE user_id = ? OR user_id = '' ORDER BY updated_at DESC LIMIT 100",
      )
        .bind(actor.userId)
        .all<YearbookRow>()
    : await costEnv.DB.prepare(
        'SELECT * FROM yearbooks WHERE user_id = ? ORDER BY updated_at DESC LIMIT 100',
      )
        .bind(actor.userId)
        .all<YearbookRow>();

  return c.json({
    yearbooks: rows.results.map((r) => mapYearbookRow(r)),
  });
});

yearbookRoutes.post('/api/yearbooks', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const actor = requireYearbookActor(ctx);

  const limited = await Promise.all([
    countRateLimit(costEnv, `yb:create:u:${actor.userId || 'admin'}`, 15 * 60_000, 20),
    countRateLimit(costEnv, `yb:create:ip:${ctx.address}`, 15 * 60_000, 40),
  ]);
  if (limited.some(Boolean)) {
    throw new ApiError('创建年度回忆过于频繁，请稍后再试', 429);
  }
  await enforceMemberApiQuota(costEnv, actor.userId, { isAdmin: actor.isAdmin });

  const body = await readBoundedJson(c.req.raw, 65_536);
  const title = sanitizeText(body.title, '年度回忆标题', 1, 100);
  const yearStart = parseYearBound(body.yearStart, '开始年份');
  const yearEnd = parseYearBound(body.yearEnd, '结束年份');
  const config = parseYearbookConfigInput(body.config);
  const soundtrackPreset =
    body.soundtrackPreset === undefined || body.soundtrackPreset === null
      ? 'silent'
      : sanitizeText(body.soundtrackPreset, '配乐预设', 1, 40);
  const visibility = parseVisibility(body.visibility, 'private');

  await verifyYearbookReferences(costEnv.DB, ctx, config, visibility);

  const yearbookId = `yb_${randomUrlToken(10)}`;
  const nowIso = new Date().toISOString();
  const { token, lookup, hash } = await buildShareTokenHashes(
    costEnv.SESSION_SECRET,
    'yearbook',
    yearbookId,
  );

  await costEnv.DB.prepare(
    `INSERT INTO yearbooks
       (id, user_id, title, year_start, year_end, config_json, soundtrack_preset, visibility,
        share_token_hash, share_token_lookup, revoked_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
  )
    .bind(
      yearbookId,
      actor.userId,
      title,
      yearStart,
      yearEnd,
      JSON.stringify(config),
      soundtrackPreset,
      visibility,
      hash,
      lookup,
      nowIso,
      nowIso,
    )
    .run();

  const yearbook: YearbookRecord = {
    id: yearbookId,
    userId: actor.userId,
    title,
    yearStart,
    yearEnd,
    config,
    soundtrackPreset,
    visibility,
    shareToken: token,
    revokedAt: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  return c.json({ yearbook, shareToken: token }, 201);
});

yearbookRoutes.patch('/api/yearbooks/:id', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const actor = requireYearbookActor(ctx);
  await enforceMemberApiQuota(costEnv, actor.userId, { isAdmin: actor.isAdmin });

  const yearbookId = id(c.req.param('id'));
  const existing = await costEnv.DB.prepare('SELECT * FROM yearbooks WHERE id = ? LIMIT 1')
    .bind(yearbookId)
    .first<YearbookRow>();

  if (!existing || !isOwnerOrAdmin(ctx, existing.user_id)) {
    throw new ApiError('年度回忆不存在或无权编辑', 404);
  }

  const body = await readBoundedJson(c.req.raw, 65_536);
  const nextTitle =
    body.title !== undefined ? sanitizeText(body.title, '年度回忆标题', 1, 100) : existing.title;
  const nextYearStart =
    body.yearStart !== undefined ? parseYearBound(body.yearStart, '开始年份') : existing.year_start;
  const nextYearEnd =
    body.yearEnd !== undefined ? parseYearBound(body.yearEnd, '结束年份') : existing.year_end;
  const nextConfig =
    body.config !== undefined
      ? parseYearbookConfigInput(body.config)
      : parseStoredConfig(existing.config_json);
  const nextSoundtrack =
    body.soundtrackPreset !== undefined
      ? sanitizeText(body.soundtrackPreset, '配乐预设', 1, 40)
      : existing.soundtrack_preset;
  const nextVisibility =
    body.visibility !== undefined
      ? parseVisibility(body.visibility, existing.visibility)
      : existing.visibility;

  if (body.config !== undefined || nextVisibility !== 'private') {
    await verifyYearbookReferences(costEnv.DB, ctx, nextConfig, nextVisibility);
  }

  const nowIso = new Date().toISOString();
  let nextHash = existing.share_token_hash;
  let nextLookup = existing.share_token_lookup;
  let nextRevokedAt = existing.revoked_at;
  let newPlainToken: string | undefined;

  if (body.regenerateToken === true || (!existing.share_token_lookup && nextVisibility !== 'private')) {
    const generated = await buildShareTokenHashes(
      costEnv.SESSION_SECRET,
      'yearbook',
      yearbookId,
    );
    newPlainToken = generated.token;
    nextHash = generated.hash;
    nextLookup = generated.lookup;
    nextRevokedAt = null;
  }

  await costEnv.DB.prepare(
    `UPDATE yearbooks
     SET title = ?, year_start = ?, year_end = ?, config_json = ?, soundtrack_preset = ?,
         visibility = ?, share_token_hash = ?, share_token_lookup = ?, revoked_at = ?, updated_at = ?
     WHERE id = ?`,
  )
    .bind(
      nextTitle,
      nextYearStart,
      nextYearEnd,
      JSON.stringify(nextConfig),
      nextSoundtrack,
      nextVisibility,
      nextHash,
      nextLookup,
      nextRevokedAt,
      nowIso,
      yearbookId,
    )
    .run();

  const updatedRow: YearbookRow = {
    ...existing,
    title: nextTitle,
    year_start: nextYearStart,
    year_end: nextYearEnd,
    config_json: JSON.stringify(nextConfig),
    soundtrack_preset: nextSoundtrack,
    visibility: nextVisibility,
    share_token_hash: nextHash,
    share_token_lookup: nextLookup,
    revoked_at: nextRevokedAt,
    updated_at: nowIso,
  };

  return c.json({
    yearbook: mapYearbookRow(updatedRow, nextConfig, newPlainToken),
    ...(newPlainToken ? { shareToken: newPlainToken } : {}),
  });
});

yearbookRoutes.delete('/api/yearbooks/:id', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const actor = requireYearbookActor(ctx);
  await enforceMemberApiQuota(costEnv, actor.userId, { isAdmin: actor.isAdmin });

  const yearbookId = id(c.req.param('id'));
  const existing = await costEnv.DB.prepare(
    'SELECT id, user_id FROM yearbooks WHERE id = ? LIMIT 1',
  )
    .bind(yearbookId)
    .first<{ id: string; user_id: string }>();
  if (!existing || !isOwnerOrAdmin(ctx, existing.user_id)) {
    throw new ApiError('年度回忆不存在或无权删除', 404);
  }

  await costEnv.DB.prepare('DELETE FROM yearbooks WHERE id = ?').bind(yearbookId).run();
  return c.json({ ok: true, id: yearbookId });
});

yearbookRoutes.post('/api/yearbooks/:id/revoke', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const actor = requireYearbookActor(ctx);
  await enforceMemberApiQuota(costEnv, actor.userId, { isAdmin: actor.isAdmin });

  const yearbookId = id(c.req.param('id'));
  const existing = await costEnv.DB.prepare(
    'SELECT id, user_id, revoked_at FROM yearbooks WHERE id = ? LIMIT 1',
  )
    .bind(yearbookId)
    .first<{ id: string; user_id: string; revoked_at: string | null }>();
  if (!existing || !isOwnerOrAdmin(ctx, existing.user_id)) {
    throw new ApiError('年度回忆不存在或无权撤回', 404);
  }

  const nowIso = new Date().toISOString();
  const revokedAt = existing.revoked_at ?? nowIso;
  await costEnv.DB.prepare(
    `UPDATE yearbooks
     SET revoked_at = COALESCE(revoked_at, ?), visibility = 'private', updated_at = ?
     WHERE id = ?`,
  )
    .bind(revokedAt, nowIso, yearbookId)
    .run();
  await bumpLibraryVersion(costEnv.DB);

  return c.json({ ok: true, id: yearbookId, revokedAt });
});

yearbookRoutes.get('/api/yearbooks/public/:token', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');

  const limited = await Promise.all([
    countRateLimit(costEnv, `yb:pub:v:${ctx.visitorId}`, 10 * 60_000, 90),
    countRateLimit(costEnv, `yb:pub:ip:${ctx.address}`, 10 * 60_000, 180),
  ]);
  if (limited.some(Boolean)) {
    throw new ApiError('访问过于频繁，请稍后再试', 429);
  }

  const token = c.req.param('token').trim();
  if (!SHARE_TOKEN_RE.test(token)) {
    throw new ApiError('年度回忆分享链接无效', 404);
  }

  const lookup = await hmacHex(costEnv.SESSION_SECRET, `yearbook-token-lookup:${token}`);
  const row = await costEnv.DB.prepare(
    'SELECT * FROM yearbooks WHERE share_token_lookup = ? LIMIT 1',
  )
    .bind(lookup)
    .first<YearbookRow>();

  if (
    !row ||
    !(await verifyShareTokenHash(
      costEnv.SESSION_SECRET,
      'yearbook',
      row.id,
      token,
      row.share_token_hash,
    ))
  ) {
    throw new ApiError('年度回忆分享链接无效', 404);
  }

  if (row.revoked_at !== null) {
    throw new ApiError('该年度回忆分享已被撤回', 410);
  }

  const isOwner = isOwnerOrAdmin(ctx, row.user_id);
  if (!isOwner) {
    if (ctx.user && row.user_id && (await isBlockedBetween(costEnv.DB, ctx.user.id, row.user_id))) {
      throw new ApiError('年度回忆不存在或不可访问', 404);
    }
    if (row.visibility === 'private') {
      throw new ApiError('该年度回忆尚未公开', 404);
    }
    if (row.visibility === 'friends') {
      if (
        !ctx.user ||
        !row.user_id ||
        !(await areUsersFriends(costEnv.DB, ctx.user.id, row.user_id))
      ) {
        throw new ApiError('该年度回忆仅对好友开放', 403);
      }
    }
  }

  const storedConfig = parseStoredConfig(row.config_json);
  const [journeyMap, mediaMap] = await Promise.all([
    loadJourneyAccessMap(costEnv.DB, storedConfig.journeyIds),
    loadMediaAccessMap(costEnv.DB, storedConfig.mediaIds),
  ]);

  const allowMemberJourneys = row.visibility === 'friends';

  // Real-time permission check: dynamically drop revoked/deleted/private journeys & media
  const visibleJourneyIds: string[] = [];
  const resolvedJourneys: Array<{
    id: string;
    title: string;
    subtitle: string;
    startDate: string;
    endDate: string;
    stopCount: number;
    regions: string[];
  }> = [];

  for (const jid of storedConfig.journeyIds) {
    const entry = journeyMap.get(jid);
    const visible = await isJourneyCurrentlyVisible(costEnv.DB, entry, {
      viewerCtx: ctx,
      allowOwnerBypass: false,
      allowMemberJourneys,
    });
    if (!visible || !entry || !entry.journey) continue;
    visibleJourneyIds.push(jid);
    const regions = [
      ...new Set(
        (entry.journey.stops ?? [])
          .map((s) => (s.region || s.name || '').trim())
          .filter(Boolean),
      ),
    ];
    resolvedJourneys.push({
      id: entry.journey.id,
      title: entry.journey.title,
      subtitle: entry.journey.subtitle,
      startDate: entry.journey.startDate,
      endDate: entry.journey.endDate,
      stopCount: entry.journey.stops?.length ?? 0,
      regions,
    });
  }

  const visibleMediaIds: string[] = [];
  const resolvedMedia: Array<{
    id: string;
    name: string;
    caption: string;
    takenAt: string | null;
    width: number;
    height: number;
    thumbnailUrl: string;
    previewUrl: string;
  }> = [];

  for (const mid of storedConfig.mediaIds) {
    const entry = mediaMap.get(mid);
    const visible = await isMediaCurrentlyVisible(costEnv.DB, entry, row.user_id, {
      viewerCtx: ctx,
      allowOwnerBypass: false,
      allowMemberJourneys,
    });
    if (!visible || !entry || !entry.media) continue;
    visibleMediaIds.push(mid);
    resolvedMedia.push({
      id: mid,
      name: entry.media.name,
      caption: entry.media.caption || '',
      takenAt: entry.media.takenAt ?? null,
      width: entry.media.width,
      height: entry.media.height,
      thumbnailUrl: `/api/files/${mid}?variant=thumbnail`,
      previewUrl: `/api/files/${mid}?variant=preview`,
    });
  }

  const allowedCaptionKeys = new Set<string>([...visibleJourneyIds, ...visibleMediaIds]);
  const filteredCaptions: Record<string, string> = {};
  for (const [k, v] of Object.entries(storedConfig.captions)) {
    if (allowedCaptionKeys.has(k)) {
      filteredCaptions[k] = v;
    }
  }

  const filteredConfig: YearbookConfig = {
    journeyIds: visibleJourneyIds,
    mediaIds: visibleMediaIds,
    transportSegments: storedConfig.transportSegments,
    captions: filteredCaptions,
    themeTone: storedConfig.themeTone,
  };

  return c.json({
    yearbook: mapYearbookRow(row, filteredConfig),
    journeys: resolvedJourneys,
    media: resolvedMedia,
  });
});
