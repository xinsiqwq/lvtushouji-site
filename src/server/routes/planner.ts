import { Hono } from 'hono';
import { ApiError } from '../../shared/errors';
import {
  buildShootPlanIcs,
  createEmptyTerrainMask,
  evaluateShootPlan,
  normalizeTerrainMask,
} from '../../shared/shoot-planner';
import type {
  SensorFormatId,
  ShootPlanConfig,
  ShootPlanRecord,
  ShootPlanReport,
  ShootTargetId,
  TerrainSectorMask,
} from '../../shared/v70-contracts';
import type { Journey } from '../../shared/types';
import { coordinates, date, id, object, text } from '../../shared/validators';
import { canReadJourney, unlockUserAchievement } from '../lib/authz';
import { countRateLimit, readBoundedJson, requireCloudUser } from '../middleware/security';
import type { AppBindings, AppVariables, CloudContext } from '../types';
import { canCallerReferenceMedia, loadMediaAccessMap } from './exhibitions';

export const plannerRoutes = new Hono<{ Bindings: AppBindings; Variables: AppVariables }>();

const MAX_PLANS_PER_USER = 200;
const MAX_LINKED_MEDIA_IDS = 50;

const VALID_SENSORS = new Set<SensorFormatId>(['ff', 'apsc', 'm43', 'mf4433', 'phone1']);
const VALID_TARGETS = new Set<ShootTargetId>([
  'milky_way',
  'star_trails',
  'moonrise',
  'blue_hour',
  'custom_az',
]);

type ShootPlanRow = {
  id: string;
  user_id: string;
  journey_id: string;
  stop_id: string;
  title: string;
  place_name: string;
  lat: number;
  lng: number;
  tz_offset_min: number;
  plan_date: string;
  config_json: string;
  terrain_mask_json: string;
  actual_taken_at: string | null;
  deviation_note: string;
  linked_media_ids_json: string;
  visibility: 'private' | 'shared_card';
  created_at: string;
  updated_at: string;
};

function parseFiniteNumber(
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

function parseTzOffsetMin(raw: unknown, defaultVal = 480): number {
  if (raw === undefined || raw === null) return defaultVal;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < -720 || raw > 840) {
    throw new ApiError('时区偏移（分钟）需在 -720～840 之间', 400);
  }
  return Math.round(raw);
}

function parsePlanDateYmd(raw: unknown): string {
  const parsed = date(raw, '拍摄日期', false)!;
  return parsed.slice(0, 10);
}

function parseShootPlanConfig(raw: unknown): ShootPlanConfig {
  const obj = object(raw);
  const sensorRaw = obj.sensor === undefined ? 'ff' : obj.sensor;
  if (typeof sensorRaw !== 'string' || !VALID_SENSORS.has(sensorRaw as SensorFormatId)) {
    throw new ApiError('画幅规格无效', 400);
  }

  const targetRaw = obj.target === undefined ? 'milky_way' : obj.target;
  if (typeof targetRaw !== 'string' || !VALID_TARGETS.has(targetRaw as ShootTargetId)) {
    throw new ApiError('拍摄目标类型无效', 400);
  }

  const focalLengthMm = parseFiniteNumber(obj.focalLengthMm, '焦距 (mm)', 4, 1200, 24);
  const aperture = parseFiniteNumber(obj.aperture, '光圈值', 0.95, 32, 2.8);
  const iso = Math.round(parseFiniteNumber(obj.iso, 'ISO', 25, 409600, 3200));
  const ndStops = parseFiniteNumber(obj.ndStops, 'ND 减光档位', 0, 15, 0);
  const focusDistanceM = parseFiniteNumber(obj.focusDistanceM, '对焦距离 (m)', 0.2, 10000, 5);

  const config: ShootPlanConfig = {
    sensor: sensorRaw as SensorFormatId,
    focalLengthMm,
    aperture,
    iso,
    ndStops,
    focusDistanceM,
    target: targetRaw as ShootTargetId,
  };

  if (obj.customAzimuthDeg !== undefined && obj.customAzimuthDeg !== null) {
    config.customAzimuthDeg = parseFiniteNumber(obj.customAzimuthDeg, '自定义方位角', 0, 360);
  }
  if (obj.customMinAltDeg !== undefined && obj.customMinAltDeg !== null) {
    config.customMinAltDeg = parseFiniteNumber(obj.customMinAltDeg, '目标最低仰角', 0, 89);
  }
  if (obj.pixelPitchUm !== undefined && obj.pixelPitchUm !== null) {
    config.pixelPitchUm = parseFiniteNumber(obj.pixelPitchUm, '像元间距 (μm)', 0.5, 20);
  }
  if (obj.starTrailMinutes !== undefined && obj.starTrailMinutes !== null) {
    config.starTrailMinutes = Math.round(
      parseFiniteNumber(obj.starTrailMinutes, '星轨总时长 (分钟)', 5, 360),
    );
  }
  if (obj.shareHideExactCoords !== undefined && obj.shareHideExactCoords !== null) {
    config.shareHideExactCoords = Boolean(obj.shareHideExactCoords);
  }

  return config;
}

function parseTerrainMaskInput(raw: unknown): TerrainSectorMask {
  if (raw === undefined || raw === null) {
    return createEmptyTerrainMask();
  }
  if (!Array.isArray(raw) || raw.length !== 16) {
    throw new ApiError('地形遮挡掩码必须包含 16 个方位扇区数值（0°～90°）', 400);
  }
  for (let i = 0; i < 16; i += 1) {
    const val = raw[i];
    if (typeof val !== 'number' || !Number.isFinite(val) || val < 0 || val > 90) {
      throw new ApiError(`地形遮挡掩码第 ${i + 1} 扇区仰角需在 0～90 之间`, 400);
    }
  }
  return normalizeTerrainMask(raw as number[]);
}

function parseLinkedMediaIds(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new ApiError('关联影像列表必须为数组', 400);
  }
  if (raw.length > MAX_LINKED_MEDIA_IDS) {
    throw new ApiError(`最多关联 ${MAX_LINKED_MEDIA_IDS} 张影像`, 400);
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const mid = id(item);
    if (!seen.has(mid)) {
      seen.add(mid);
      out.push(mid);
    }
  }
  return out;
}

function parseVisibility(raw: unknown): 'private' | 'shared_card' {
  if (raw === undefined || raw === null) return 'private';
  if (raw === 'private' || raw === 'shared_card') return raw;
  throw new ApiError('计划可见性必须为 private 或 shared_card', 400);
}

function mapPlanRow(row: ShootPlanRow): ShootPlanRecord {
  let config: ShootPlanConfig;
  try {
    config = parseShootPlanConfig(JSON.parse(row.config_json));
  } catch {
    config = {
      sensor: 'ff',
      focalLengthMm: 24,
      aperture: 2.8,
      iso: 3200,
      ndStops: 0,
      focusDistanceM: 5,
      target: 'milky_way',
    };
  }

  let terrainMask: TerrainSectorMask = createEmptyTerrainMask();
  try {
    terrainMask = normalizeTerrainMask(JSON.parse(row.terrain_mask_json) as number[]);
  } catch {
    terrainMask = createEmptyTerrainMask();
  }

  let linkedMediaIds: string[] = [];
  try {
    const parsed = JSON.parse(row.linked_media_ids_json) as unknown;
    if (Array.isArray(parsed)) {
      linkedMediaIds = parsed.filter((v): v is string => typeof v === 'string' && v.length > 0);
    }
  } catch {
    linkedMediaIds = [];
  }

  return {
    id: row.id,
    userId: row.user_id,
    journeyId: row.journey_id || '',
    stopId: row.stop_id || '',
    title: row.title,
    placeName: row.place_name || '',
    lat: Number(row.lat),
    lng: Number(row.lng),
    tzOffsetMin: Number(row.tz_offset_min),
    planDate: row.plan_date,
    config,
    terrainMask,
    actualTakenAt: row.actual_taken_at ?? null,
    deviationNote: row.deviation_note || '',
    linkedMediaIds,
    visibility: row.visibility === 'shared_card' ? 'shared_card' : 'private',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function evaluateRecord(plan: ShootPlanRecord): ShootPlanReport {
  return evaluateShootPlan({
    lat: plan.lat,
    lng: plan.lng,
    planDate: plan.planDate,
    tzOffsetMin: plan.tzOffsetMin,
    config: plan.config,
    terrainMask: plan.terrainMask,
  });
}

// P3-7: Verify caller is authorized to reference linked journeyId and linkedMediaIds
async function verifyPlanReferences(
  db: D1Database,
  ctx: CloudContext,
  journeyId: string,
  linkedMediaIds: readonly string[],
): Promise<void> {
  if (journeyId) {
    const jRow = await db
      .prepare('SELECT data, owner_id FROM journeys WHERE id = ? LIMIT 1')
      .bind(journeyId)
      .first<{ data: string; owner_id?: string }>();
    if (!jRow) {
      throw new ApiError('关联的旅途不存在', 404);
    }
    let parsed: Journey | null = null;
    try {
      parsed = JSON.parse(jRow.data) as Journey;
    } catch {
      parsed = null;
    }
    if (!parsed || !(await canReadJourney(db, ctx, parsed, jRow.owner_id ?? ''))) {
      throw new ApiError('无权关联该私密旅途', 403);
    }
  }

  if (linkedMediaIds.length > 0) {
    const mediaMap = await loadMediaAccessMap(db, linkedMediaIds);
    for (const mid of linkedMediaIds) {
      const entry = mediaMap.get(mid);
      if (!entry || !entry.exists || entry.trashed) {
        throw new ApiError(`关联的影像不存在: ${mid}`, 404);
      }
      const allowed = await canCallerReferenceMedia(db, ctx, entry, false);
      if (!allowed) {
        throw new ApiError(`无权关联他人私密影像: ${mid}`, 403);
      }
    }
  }
}

plannerRoutes.post('/api/planner/evaluate', async (c) => {
  const costEnv = c.get('costEnv');
  const user = requireCloudUser(c.get('cloudCtx'));

  if (await countRateLimit(costEnv, `planner:eval:${user.id}`, 60_000, 60)) {
    throw new ApiError('外拍窗口计算过于频繁，请稍后再试', 429);
  }

  const body = await readBoundedJson(c.req.raw, 32768);
  const coords = coordinates(body.lat, body.lng, false);
  const planDate = parsePlanDateYmd(body.planDate);
  const tzOffsetMin = parseTzOffsetMin(body.tzOffsetMin, 480);
  const config = parseShootPlanConfig(body.config);
  const terrainMask = parseTerrainMaskInput(body.terrainMask);

  const report = evaluateShootPlan({
    lat: coords.lat!,
    lng: coords.lng!,
    planDate,
    tzOffsetMin,
    config,
    terrainMask,
  });

  const includeIcs = body.includeIcs === true || c.req.query('ics') === '1';
  if (includeIcs) {
    const title =
      body.title !== undefined && body.title !== null && String(body.title).trim() !== ''
        ? text(body.title, '计划标题', 120, false)
        : '外拍计划卡';
    const placeName =
      body.placeName !== undefined && body.placeName !== null
        ? text(body.placeName, '机位名称', 120, false)
        : '';
    const planId =
      body.id !== undefined && body.id !== null && String(body.id).trim() !== ''
        ? id(body.id)
        : `eval_${Date.now()}`;
    const ics = buildShootPlanIcs(
      {
        id: planId,
        title,
        placeName,
        lat: coords.lat!,
        lng: coords.lng!,
        config,
      },
      report,
    );
    return c.json({ report, ics });
  }

  return c.json({ report });
});

plannerRoutes.get('/api/planner/plans', async (c) => {
  const costEnv = c.get('costEnv');
  const user = requireCloudUser(c.get('cloudCtx'));
  const rawJourneyId = c.req.query('journeyId')?.trim() || '';

  let rows: ShootPlanRow[];
  if (rawJourneyId) {
    const journeyId = id(rawJourneyId);
    const res = await costEnv.DB.prepare(
      `SELECT * FROM shoot_plans
       WHERE user_id = ? AND journey_id = ?
       ORDER BY updated_at DESC, rowid DESC`,
    )
      .bind(user.id, journeyId)
      .all<ShootPlanRow>();
    rows = res.results;
  } else {
    const res = await costEnv.DB.prepare(
      `SELECT * FROM shoot_plans
       WHERE user_id = ?
       ORDER BY updated_at DESC, rowid DESC`,
    )
      .bind(user.id)
      .all<ShootPlanRow>();
    rows = res.results;
  }

  return c.json({ plans: rows.map(mapPlanRow) });
});

plannerRoutes.get('/api/planner/plans/:id', async (c) => {
  const costEnv = c.get('costEnv');
  const user = requireCloudUser(c.get('cloudCtx'));
  const planId = id(c.req.param('id'));

  const row = await costEnv.DB.prepare('SELECT * FROM shoot_plans WHERE id = ?')
    .bind(planId)
    .first<ShootPlanRow>();
  if (!row) {
    throw new ApiError('外拍计划不存在', 404);
  }
  if (row.user_id !== user.id) {
    throw new ApiError('无权访问他人的外拍计划', 403);
  }

  const plan = mapPlanRow(row);
  const report = evaluateRecord(plan);
  const includeIcs = c.req.query('ics') === '1';
  return c.json({
    plan,
    report,
    ...(includeIcs ? { ics: buildShootPlanIcs(plan, report) } : {}),
  });
});

plannerRoutes.post('/api/planner/plans', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);

  if (await countRateLimit(costEnv, `planner:create:${user.id}`, 10 * 60_000, 30)) {
    throw new ApiError('外拍计划创建过于频繁，请稍后再试', 429);
  }

  const countRow = await costEnv.DB.prepare('SELECT COUNT(*) AS cnt FROM shoot_plans WHERE user_id = ?')
    .bind(user.id)
    .first<{ cnt: number }>();
  if (Number(countRow?.cnt ?? 0) >= MAX_PLANS_PER_USER) {
    throw new ApiError(`外拍计划数量已达 ${MAX_PLANS_PER_USER} 条上限，请先清理部分旧计划`, 400);
  }

  const body = await readBoundedJson(c.req.raw, 32768);
  const title = text(body.title, '计划标题', 120, true);
  const placeName =
    body.placeName !== undefined && body.placeName !== null
      ? text(body.placeName, '机位名称', 120, false)
      : '';
  const journeyId =
    body.journeyId !== undefined && body.journeyId !== null && String(body.journeyId).trim() !== ''
      ? id(body.journeyId)
      : '';
  const stopId =
    body.stopId !== undefined && body.stopId !== null && String(body.stopId).trim() !== ''
      ? id(body.stopId)
      : '';
  const coords = coordinates(body.lat, body.lng, false);
  const tzOffsetMin = parseTzOffsetMin(body.tzOffsetMin, 480);
  const planDate = parsePlanDateYmd(body.planDate);
  const config = parseShootPlanConfig(body.config);
  const terrainMask = parseTerrainMaskInput(body.terrainMask);
  const actualTakenAt =
    body.actualTakenAt !== undefined ? date(body.actualTakenAt, '实际拍摄时间', true) : null;
  const deviationNote =
    body.deviationNote !== undefined && body.deviationNote !== null
      ? text(body.deviationNote, '实拍偏差记录', 2000, false)
      : '';
  const linkedMediaIds = parseLinkedMediaIds(body.linkedMediaIds);
  const visibility = parseVisibility(body.visibility);

  await verifyPlanReferences(costEnv.DB, ctx, journeyId, linkedMediaIds);

  const planId = `sp_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const nowIso = new Date().toISOString();

  const plan: ShootPlanRecord = {
    id: planId,
    userId: user.id,
    journeyId,
    stopId,
    title,
    placeName,
    lat: coords.lat!,
    lng: coords.lng!,
    tzOffsetMin,
    planDate,
    config,
    terrainMask,
    actualTakenAt,
    deviationNote,
    linkedMediaIds,
    visibility,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const report = evaluateRecord(plan);

  await costEnv.DB.prepare(
    `INSERT INTO shoot_plans
       (id, user_id, journey_id, stop_id, title, place_name, lat, lng, tz_offset_min, plan_date,
        config_json, terrain_mask_json, actual_taken_at, deviation_note, linked_media_ids_json,
        visibility, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      plan.id,
      plan.userId,
      plan.journeyId,
      plan.stopId,
      plan.title,
      plan.placeName,
      plan.lat,
      plan.lng,
      plan.tzOffsetMin,
      plan.planDate,
      JSON.stringify(plan.config),
      JSON.stringify(plan.terrainMask),
      plan.actualTakenAt,
      plan.deviationNote,
      JSON.stringify(plan.linkedMediaIds),
      plan.visibility,
      plan.createdAt,
      plan.updatedAt,
    )
    .run();

  const ach = await unlockUserAchievement(costEnv.DB, user.id, 'first_field_plan', plan.id, {
    notify: true,
  });

  const includeIcs = body.includeIcs === true;
  return c.json(
    {
      plan,
      report,
      achievementUnlocked: ach.unlocked,
      ...(includeIcs ? { ics: buildShootPlanIcs(plan, report) } : {}),
    },
    201,
  );
});

plannerRoutes.patch('/api/planner/plans/:id', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const user = requireCloudUser(ctx);
  const planId = id(c.req.param('id'));

  const row = await costEnv.DB.prepare('SELECT * FROM shoot_plans WHERE id = ?')
    .bind(planId)
    .first<ShootPlanRow>();
  if (!row) {
    throw new ApiError('外拍计划不存在', 404);
  }
  if (row.user_id !== user.id) {
    throw new ApiError('无权修改他人的外拍计划', 403);
  }

  const current = mapPlanRow(row);
  const body = await readBoundedJson(c.req.raw, 32768);

  const nextTitle =
    body.title !== undefined ? text(body.title, '计划标题', 120, true) : current.title;
  const nextPlaceName =
    body.placeName !== undefined
      ? body.placeName === null
        ? ''
        : text(body.placeName, '机位名称', 120, false)
      : current.placeName;
  const nextJourneyId =
    body.journeyId !== undefined
      ? body.journeyId === null || String(body.journeyId).trim() === ''
        ? ''
        : id(body.journeyId)
      : current.journeyId;
  const nextStopId =
    body.stopId !== undefined
      ? body.stopId === null || String(body.stopId).trim() === ''
        ? ''
        : id(body.stopId)
      : current.stopId;

  let nextLat = current.lat;
  let nextLng = current.lng;
  if (body.lat !== undefined || body.lng !== undefined) {
    const coords = coordinates(
      body.lat !== undefined ? body.lat : current.lat,
      body.lng !== undefined ? body.lng : current.lng,
      false,
    );
    nextLat = coords.lat!;
    nextLng = coords.lng!;
  }

  const nextTzOffsetMin =
    body.tzOffsetMin !== undefined
      ? parseTzOffsetMin(body.tzOffsetMin, current.tzOffsetMin)
      : current.tzOffsetMin;
  const nextPlanDate =
    body.planDate !== undefined ? parsePlanDateYmd(body.planDate) : current.planDate;
  const nextConfig =
    body.config !== undefined ? parseShootPlanConfig(body.config) : current.config;
  const nextTerrainMask =
    body.terrainMask !== undefined ? parseTerrainMaskInput(body.terrainMask) : current.terrainMask;
  const nextActualTakenAt =
    body.actualTakenAt !== undefined
      ? date(body.actualTakenAt, '实际拍摄时间', true)
      : current.actualTakenAt;
  const nextDeviationNote =
    body.deviationNote !== undefined
      ? body.deviationNote === null
        ? ''
        : text(body.deviationNote, '实拍偏差记录', 2000, false)
      : current.deviationNote;
  const nextLinkedMediaIds =
    body.linkedMediaIds !== undefined
      ? parseLinkedMediaIds(body.linkedMediaIds)
      : current.linkedMediaIds;
  const nextVisibility =
    body.visibility !== undefined ? parseVisibility(body.visibility) : current.visibility;

  await verifyPlanReferences(
    costEnv.DB,
    ctx,
    body.journeyId !== undefined ? nextJourneyId : '',
    body.linkedMediaIds !== undefined ? nextLinkedMediaIds : [],
  );

  const updatedAt = new Date().toISOString();

  const updated: ShootPlanRecord = {
    ...current,
    journeyId: nextJourneyId,
    stopId: nextStopId,
    title: nextTitle,
    placeName: nextPlaceName,
    lat: nextLat,
    lng: nextLng,
    tzOffsetMin: nextTzOffsetMin,
    planDate: nextPlanDate,
    config: nextConfig,
    terrainMask: nextTerrainMask,
    actualTakenAt: nextActualTakenAt,
    deviationNote: nextDeviationNote,
    linkedMediaIds: nextLinkedMediaIds,
    visibility: nextVisibility,
    updatedAt,
  };

  await costEnv.DB.prepare(
    `UPDATE shoot_plans
     SET journey_id = ?, stop_id = ?, title = ?, place_name = ?, lat = ?, lng = ?,
         tz_offset_min = ?, plan_date = ?, config_json = ?, terrain_mask_json = ?,
         actual_taken_at = ?, deviation_note = ?, linked_media_ids_json = ?,
         visibility = ?, updated_at = ?
     WHERE id = ? AND user_id = ?`,
  )
    .bind(
      updated.journeyId,
      updated.stopId,
      updated.title,
      updated.placeName,
      updated.lat,
      updated.lng,
      updated.tzOffsetMin,
      updated.planDate,
      JSON.stringify(updated.config),
      JSON.stringify(updated.terrainMask),
      updated.actualTakenAt,
      updated.deviationNote,
      JSON.stringify(updated.linkedMediaIds),
      updated.visibility,
      updated.updatedAt,
      updated.id,
      user.id,
    )
    .run();

  const report = evaluateRecord(updated);
  return c.json({ plan: updated, report });
});

plannerRoutes.delete('/api/planner/plans/:id', async (c) => {
  const costEnv = c.get('costEnv');
  const user = requireCloudUser(c.get('cloudCtx'));
  const planId = id(c.req.param('id'));

  const row = await costEnv.DB.prepare('SELECT id, user_id FROM shoot_plans WHERE id = ?')
    .bind(planId)
    .first<{ id: string; user_id: string }>();
  if (!row) {
    throw new ApiError('外拍计划不存在', 404);
  }
  if (row.user_id !== user.id) {
    throw new ApiError('无权删除他人的外拍计划', 403);
  }

  await costEnv.DB.prepare('DELETE FROM shoot_plans WHERE id = ? AND user_id = ?')
    .bind(planId, user.id)
    .run();

  return c.json({ ok: true, id: planId });
});
