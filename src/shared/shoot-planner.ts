import {
  Body,
  Equator,
  Horizon,
  Illumination,
  MoonPhase,
  Observer,
  SearchAltitude,
  SearchRiseSet,
} from 'astronomy-engine';
import type {
  SensorFormatId,
  ShootOpticsSummary,
  ShootPlanConfig,
  ShootPlanRecord,
  ShootPlanReport,
  ShootWindowSlot,
  TerrainSectorMask,
  WindowBlockReason,
} from './v70-contracts';

const GALACTIC_CENTER_RA_HOURS = 17.7611;
const GALACTIC_CENTER_DEC_DEG = -29.0078;

interface SensorSpec {
  label: string;
  widthMm: number;
  heightMm: number;
  cropFactor: number;
  cocMm: number;
  defaultPixelPitchUm: number;
}

export const SENSOR_SPECS: Record<SensorFormatId, SensorSpec> = {
  ff: {
    label: '全画幅 (36×24mm)',
    widthMm: 36,
    heightMm: 24,
    cropFactor: 1.0,
    cocMm: 0.03,
    defaultPixelPitchUm: 5.9,
  },
  apsc: {
    label: 'APS-C (23.5×15.6mm)',
    widthMm: 23.5,
    heightMm: 15.6,
    cropFactor: 1.53,
    cocMm: 0.02,
    defaultPixelPitchUm: 3.76,
  },
  m43: {
    label: 'M4/3 (17.3×13mm)',
    widthMm: 17.3,
    heightMm: 13.0,
    cropFactor: 2.0,
    cocMm: 0.015,
    defaultPixelPitchUm: 3.3,
  },
  mf4433: {
    label: '中画幅 (43.8×32.9mm)',
    widthMm: 43.8,
    heightMm: 32.9,
    cropFactor: 0.79,
    cocMm: 0.038,
    defaultPixelPitchUm: 3.76,
  },
  phone1: {
    label: '1英寸手机主摄',
    widthMm: 13.2,
    heightMm: 8.8,
    cropFactor: 2.72,
    cocMm: 0.011,
    defaultPixelPitchUm: 1.6,
  },
};

export function createEmptyTerrainMask(): TerrainSectorMask {
  return Array.from({ length: 16 }, () => 0);
}

export function normalizeTerrainMask(raw?: readonly number[] | null): TerrainSectorMask {
  const out = createEmptyTerrainMask();
  if (!Array.isArray(raw)) return out;
  for (let i = 0; i < 16; i += 1) {
    const val = Number(raw[i]);
    out[i] = Number.isFinite(val) ? Math.max(0, Math.min(90, Math.round(val * 10) / 10)) : 0;
  }
  return out;
}

export function terrainBlockingElevationAt(mask: TerrainSectorMask, azimuthDeg: number): number {
  const norm = ((azimuthDeg % 360) + 360) % 360;
  const idx = Math.floor(((norm + 11.25) % 360) / 22.5) % 16;
  return mask[idx] ?? 0;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function computeShootOptics(config: ShootPlanConfig): ShootOpticsSummary {
  const spec = SENSOR_SPECS[config.sensor] ?? SENSOR_SPECS.ff;
  const f = Math.max(4, Math.min(1200, Number(config.focalLengthMm) || 24));
  const N = Math.max(0.95, Math.min(32, Number(config.aperture) || 2.8));
  const distMm = Math.max(0.2, Math.min(10000, Number(config.focusDistanceM) || 5)) * 1000;
  const ndStops = Math.max(0, Math.min(15, Number(config.ndStops) || 0));
  const pitch = Math.max(0.8, Math.min(12, Number(config.pixelPitchUm) || spec.defaultPixelPitchUm));

  const diagMm = Math.hypot(spec.widthMm, spec.heightMm);
  const hfovDeg = round1((2 * Math.atan(spec.widthMm / (2 * f)) * 180) / Math.PI);
  const vfovDeg = round1((2 * Math.atan(spec.heightMm / (2 * f)) * 180) / Math.PI);
  const dfovDeg = round1((2 * Math.atan(diagMm / (2 * f)) * 180) / Math.PI);
  const equivFocalMm = round1(f * spec.cropFactor);

  // Hyperfocal distance H = f^2 / (N * c) + f (in mm -> m)
  const hyperfocalMm = (f * f) / (N * spec.cocMm) + f;
  const hyperfocalM = round2(hyperfocalMm / 1000);
  const nearMm = (hyperfocalMm * distMm) / (hyperfocalMm + (distMm - f));
  const farDenom = hyperfocalMm - (distMm - f);
  const dofNearM = round2(Math.max(0.1, nearMm / 1000));
  const dofFarM = farDenom <= 0 ? null : round2((hyperfocalMm * distMm) / farDenom / 1000);

  // 500 rule and NPF rule (at declination 0°, conservative sky star-point limit)
  const rule500Sec = round1(500 / equivFocalMm);
  const npfSec = round1(Math.max(0.5, (35 * N + 30 * pitch) / f));

  // Base exposure: use NPF shutter when night target, else 1/125s baseline for ND conversion
  const baseShutterSec = config.target === 'blue_hour' ? 1 / 60 : Math.min(30, npfSec);
  const ndFactor = Math.pow(2, ndStops);
  const ndAdjustedSec = round2(baseShutterSec * ndFactor);

  const trailMinutes = Math.max(5, Math.min(360, Number(config.starTrailMinutes) || 60));
  const starTrailFrameSec = Math.min(30, Math.max(10, Math.floor(npfSec * 1.6)));
  const starTrailFrames = Math.max(1, Math.ceil((trailMinutes * 60) / starTrailFrameSec));

  return {
    sensorLabel: spec.label,
    cropFactor: spec.cropFactor,
    equivFocalMm,
    hfovDeg,
    vfovDeg,
    dfovDeg,
    hyperfocalM,
    dofNearM,
    dofFarM,
    rule500Sec,
    npfSec,
    ndFactor,
    ndAdjustedSec,
    starTrailFrames,
    starTrailFrameSec,
  };
}

function getMoonPhaseName(deg: number): string {
  const n = ((deg % 360) + 360) % 360;
  if (n < 22.5 || n >= 337.5) return '新月';
  if (n < 67.5) return '蛾眉月';
  if (n < 112.5) return '上弦月';
  if (n < 157.5) return '盈凸月';
  if (n < 202.5) return '满月';
  if (n < 247.5) return '亏凸月';
  if (n < 292.5) return '下弦月';
  return '残月';
}

function parseDateParts(dateStr: string): { y: number; m: number; d: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) {
    const now = new Date();
    return { y: now.getUTCFullYear(), m: now.getUTCMonth() + 1, d: now.getUTCDate() };
  }
  return { y: Number(match[1]), m: Number(match[2]), d: Number(match[3]) };
}

function pad2(n: number): string {
  return String(Math.floor(Math.abs(n))).padStart(2, '0');
}

function formatLocalDateTime(utcMs: number, tzOffsetMin: number): { dateStr: string; timeStr: string } {
  const shifted = new Date(utcMs + tzOffsetMin * 60_000);
  const y = shifted.getUTCFullYear();
  const m = pad2(shifted.getUTCMonth() + 1);
  const d = pad2(shifted.getUTCDate());
  const hh = pad2(shifted.getUTCHours());
  const mm = pad2(shifted.getUTCMinutes());
  return { dateStr: `${y}-${m}-${d}`, timeStr: `${hh}:${mm}` };
}

export function addDaysYmd(dateStr: string, deltaDays: number): string {
  const { y, m, d } = parseDateParts(dateStr);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays, 12, 0, 0));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

export interface EvaluateShootPlanInput {
  lat: number;
  lng: number;
  planDate: string; // YYYY-MM-DD in local timezone
  tzOffsetMin: number; // minutes east of UTC (e.g. 480 for UTC+8)
  config: ShootPlanConfig;
  terrainMask?: TerrainSectorMask;
}

/**
 * Evaluates a cross-midnight photography window from `planDate 12:00` local time
 * to `planDate+1 12:00` local time, intersecting sun darkness, lunar glare,
 * target elevation/azimuth, and 16-sector horizon terrain occlusion.
 * Never fabricates a window when no valid intersection exists.
 */
export function evaluateShootPlan(input: EvaluateShootPlanInput): ShootPlanReport {
  const lat = Math.max(-89.5, Math.min(89.5, Number(input.lat) || 0));
  const lng = Math.max(-180, Math.min(180, Number(input.lng) || 0));
  const tzOffsetMin = Math.max(-720, Math.min(840, Math.round(Number(input.tzOffsetMin) || 0)));
  const mask = normalizeTerrainMask(input.terrainMask);
  const optics = computeShootOptics(input.config);

  const { y, m, d } = parseDateParts(input.planDate);
  const planDate = `${y}-${pad2(m)}-${pad2(d)}`;
  const nextDate = addDaysYmd(planDate, 1);

  // Night span: planDate 12:00 local -> nextDate 12:00 local (24h window centered on midnight)
  const spanStartUtcMs = Date.UTC(y, m - 1, d, 12, 0, 0) - tzOffsetMin * 60_000;
  const spanMidUtcMs = spanStartUtcMs + 12 * 3600_000; // local midnight
  const observer = new Observer(lat, lng, 0);

  const spanStartDate = new Date(spanStartUtcMs);
  const sunset = SearchRiseSet(Body.Sun, observer, -1, spanStartDate, 1)?.date ?? null;
  const sunrise = SearchRiseSet(Body.Sun, observer, +1, new Date(spanMidUtcMs - 4 * 3600_000), 1)?.date ?? null;
  const astroDusk = SearchAltitude(Body.Sun, observer, -1, spanStartDate, 1, -18)?.date ?? null;
  const astroDawn = SearchAltitude(Body.Sun, observer, +1, new Date(spanMidUtcMs - 4 * 3600_000), 1, -18)?.date ?? null;

  const midDate = new Date(spanMidUtcMs);
  const moonIllum = Illumination(Body.Moon, midDate);
  const moonIlluminationPct = round1(moonIllum.phase_fraction * 100);
  const moonPhaseName = getMoonPhaseName(MoonPhase(midDate));

  type Sample = {
    utcMs: number;
    sunAlt: number;
    moonAlt: number;
    moonAz: number;
    targetAlt: number;
    targetAz: number;
    blockedByTerrain: boolean;
    darkOk: boolean;
    moonOk: boolean;
    targetOk: boolean;
    pass: boolean;
    score: number;
  };

  const STEP_MIN = 10;
  const STEPS = (24 * 60) / STEP_MIN; // 144 samples
  const samples: Sample[] = [];

  let anyDarkSlot = false;
  let anyTargetAboveHorizonInDark = false;
  let blockedDarkCount = 0;
  let moonGlareDarkCount = 0;

  for (let i = 0; i <= STEPS; i += 1) {
    const utcMs = spanStartUtcMs + i * STEP_MIN * 60_000;
    const t = new Date(utcMs);

    const sunEq = Equator(Body.Sun, t, observer, true, true);
    const sunHor = Horizon(t, observer, sunEq.ra, sunEq.dec, 'normal');

    const moonEq = Equator(Body.Moon, t, observer, true, true);
    const moonHor = Horizon(t, observer, moonEq.ra, moonEq.dec, 'normal');

    let targetAlt = 0;
    let targetAz = 180;

    if (input.config.target === 'milky_way') {
      const gcHor = Horizon(t, observer, GALACTIC_CENTER_RA_HOURS, GALACTIC_CENTER_DEC_DEG, 'normal');
      targetAlt = gcHor.altitude;
      targetAz = gcHor.azimuth;
    } else if (input.config.target === 'moonrise') {
      targetAlt = moonHor.altitude;
      targetAz = moonHor.azimuth;
    } else if (input.config.target === 'blue_hour') {
      targetAlt = Math.max(0, 10 - Math.abs(sunHor.altitude + 5));
      targetAz = sunHor.azimuth;
    } else if (input.config.target === 'custom_az') {
      targetAz = ((Number(input.config.customAzimuthDeg) || 180) % 360 + 360) % 360;
      targetAlt = Math.max(5, Math.min(85, Number(input.config.customMinAltDeg) || 20));
    } else {
      // star_trails
      targetAz = ((Number(input.config.customAzimuthDeg) || 0) % 360 + 360) % 360;
      targetAlt = Math.max(15, Math.abs(lat));
    }

    const terrainMinAlt = terrainBlockingElevationAt(mask, targetAz);
    const blockedByTerrain = targetAlt <= terrainMinAlt;

    let darkOk = false;
    let moonOk = true;
    let targetOk = false;

    if (input.config.target === 'blue_hour') {
      darkOk = sunHor.altitude >= -8 && sunHor.altitude <= -2;
      moonOk = true;
      targetOk = !blockedByTerrain;
    } else if (input.config.target === 'moonrise') {
      darkOk = sunHor.altitude <= -3;
      moonOk = true;
      targetOk = moonHor.altitude >= 1 && moonHor.altitude <= 25 && !blockedByTerrain;
    } else {
      // Dark-sky astro targets (milky_way, star_trails, custom_az)
      darkOk = sunHor.altitude <= -12;
      const moonInterference = moonHor.altitude > 0 && moonIlluminationPct > 35;
      moonOk = !moonInterference;
      const minTargetAlt = input.config.target === 'milky_way' ? 8 : 10;
      targetOk = targetAlt >= minTargetAlt && !blockedByTerrain;
    }

    if (darkOk) {
      anyDarkSlot = true;
      if (targetAlt >= (input.config.target === 'milky_way' ? 8 : 1)) {
        anyTargetAboveHorizonInDark = true;
        if (blockedByTerrain) blockedDarkCount += 1;
        if (!moonOk) moonGlareDarkCount += 1;
      }
    }

    const pass = darkOk && moonOk && targetOk;
    let score = 0;
    if (pass) {
      const darkBonus = sunHor.altitude <= -18 ? 45 : 30;
      const moonBonus = moonHor.altitude <= 0 ? 30 : Math.max(0, 30 - moonIlluminationPct * 0.6);
      const altBonus = Math.min(25, Math.max(0, targetAlt * 0.7));
      score = Math.round(Math.min(100, darkBonus + moonBonus + altBonus));
    }

    samples.push({
      utcMs,
      sunAlt: sunHor.altitude,
      moonAlt: moonHor.altitude,
      moonAz: moonHor.azimuth,
      targetAlt,
      targetAz,
      blockedByTerrain,
      darkOk,
      moonOk,
      targetOk,
      pass,
      score,
    });
  }

  // Group contiguous passing samples into explainable windows
  const windows: ShootWindowSlot[] = [];
  let runStart = -1;
  const flushRun = (endIdx: number) => {
    if (runStart < 0) return;
    const slice = samples.slice(runStart, endIdx + 1);
    const durationMinutes = Math.max(STEP_MIN, (slice.length - 1) * STEP_MIN);
    if (durationMinutes >= STEP_MIN) {
      let peak = slice[0]!;
      let maxMoonAlt = -90;
      for (const s of slice) {
        if (s.score > peak.score || (s.score === peak.score && s.targetAlt > peak.targetAlt)) {
          peak = s;
        }
        if (s.moonAlt > maxMoonAlt) maxMoonAlt = s.moonAlt;
      }
      const startLoc = formatLocalDateTime(slice[0]!.utcMs, tzOffsetMin);
      const endLoc = formatLocalDateTime(slice[slice.length - 1]!.utcMs, tzOffsetMin);
      const peakLoc = formatLocalDateTime(peak.utcMs, tzOffsetMin);
      const crossesMidnight = startLoc.dateStr !== endLoc.dateStr;
      const rating: ShootWindowSlot['rating'] =
        peak.score >= 82 ? '极佳窗口' : peak.score >= 65 ? '良好窗口' : '勉强可用';
      const explanation =
        maxMoonAlt <= 0
          ? `无月光干扰，峰值仰角 ${round1(peak.targetAlt)}°（方位 ${round1(peak.targetAz)}°）高于地形遮挡。`
          : `弱月光（${moonIlluminationPct}% ${moonPhaseName}），峰值仰角 ${round1(peak.targetAlt)}° 避开遮挡扇区。`;
      windows.push({
        startIso: new Date(slice[0]!.utcMs).toISOString(),
        endIso: new Date(slice[slice.length - 1]!.utcMs).toISOString(),
        startLocalLabel: `${startLoc.dateStr.slice(5)} ${startLoc.timeStr}`,
        endLocalLabel: `${endLoc.dateStr.slice(5)} ${endLoc.timeStr}`,
        crossesMidnight,
        durationMinutes,
        peakIso: new Date(peak.utcMs).toISOString(),
        peakLocalLabel: `${peakLoc.dateStr.slice(5)} ${peakLoc.timeStr}`,
        peakTargetAltDeg: round1(peak.targetAlt),
        peakTargetAzDeg: round1(peak.targetAz),
        moonIlluminationPct,
        moonMaxAltDeg: round1(maxMoonAlt),
        score: peak.score,
        rating,
        explanation,
      });
    }
    runStart = -1;
  };

  for (let i = 0; i < samples.length; i += 1) {
    if (samples[i]!.pass) {
      if (runStart < 0) runStart = i;
    } else {
      flushRun(i - 1);
    }
  }
  flushRun(samples.length - 1);

  const blockReasons: WindowBlockReason[] = [];
  if (windows.length === 0) {
    if (!anyDarkSlot) blockReasons.push('TWILIGHT_NO_DARK');
    if (anyDarkSlot && !anyTargetAboveHorizonInDark) blockReasons.push('TARGET_BELOW_HORIZON');
    if (blockedDarkCount > 0) blockReasons.push('TERRAIN_BLOCKED');
    if (moonGlareDarkCount > 0) blockReasons.push('MOON_GLARE');
    if (blockReasons.length === 0) blockReasons.push('TARGET_BELOW_HORIZON');
  }

  const reasonLabels: Record<WindowBlockReason, string> = {
    TWILIGHT_NO_DARK: '当夜高纬极昼/白夜未进入有效暗夜（太阳未低于 -12°）',
    TARGET_BELOW_HORIZON: '目标在暗夜时段未升至可拍高度',
    TERRAIN_BLOCKED: '目标所在方位被你标记的地形仰角遮挡',
    MOON_GLARE: `月光干扰过强（${moonIlluminationPct}% ${moonPhaseName}位于地平线以上）`,
  };

  const reasonSummary =
    windows.length > 0
      ? `共识别 ${windows.length} 个可拍窗口，首选 ${windows[0]!.startLocalLabel}–${windows[0]!.endLocalLabel}（${windows[0]!.rating}）。`
      : `当夜无满足全部条件的拍摄窗口：${blockReasons.map((r) => reasonLabels[r]).join('；')}。`;

  return {
    planDate,
    nextDate,
    tzOffsetMin,
    lat: round2(lat),
    lng: round2(lng),
    optics,
    sunsetIso: sunset ? sunset.toISOString() : null,
    astroDuskIso: astroDusk ? astroDusk.toISOString() : null,
    astroDawnIso: astroDawn ? astroDawn.toISOString() : null,
    sunriseIso: sunrise ? sunrise.toISOString() : null,
    moonIlluminationPct,
    moonPhaseName,
    windows,
    blockReasons,
    reasonSummary,
  };
}

function formatIcsUtc(iso: string): string {
  return iso.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function escapeIcsText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

/**
 * Generates an RFC 5545 `.ics` calendar reminder for the primary window (or sunset fallback).
 * Respects `shareHideExactCoords` by omitting raw coordinates when requested.
 */
export function buildShootPlanIcs(
  plan: Pick<ShootPlanRecord, 'id' | 'title' | 'placeName' | 'lat' | 'lng' | 'config'>,
  report: ShootPlanReport,
): string {
  const win = report.windows[0];
  const startIso = win?.startIso ?? report.astroDuskIso ?? report.sunsetIso ?? new Date().toISOString();
  const endIso =
    win?.endIso ??
    new Date(new Date(startIso).getTime() + 90 * 60_000).toISOString();
  const hideCoords = Boolean(plan.config.shareHideExactCoords);
  const location = hideCoords
    ? plan.placeName || '外拍机位'
    : `${plan.placeName || '外拍机位'} (${report.lat.toFixed(2)}, ${report.lng.toFixed(2)})`;
  const desc = [
    report.reasonSummary,
    `镜头：${report.optics.sensorLabel} ${plan.config.focalLengthMm}mm f/${plan.config.aperture} (NPF ${report.optics.npfSec}s / 超焦距 ${report.optics.hyperfocalM}m)`,
  ].join('\n');

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Lvtushouji//ShootPlanner V5.2//CN',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    `UID:shoot-plan-${plan.id}@lvtushouji.local`,
    `DTSTAMP:${formatIcsUtc(new Date().toISOString())}`,
    `DTSTART:${formatIcsUtc(startIso)}`,
    `DTEND:${formatIcsUtc(endIso)}`,
    `SUMMARY:${escapeIcsText(plan.title || '外拍计划卡')}`,
    `LOCATION:${escapeIcsText(location)}`,
    `DESCRIPTION:${escapeIcsText(desc)}`,
    'BEGIN:VALARM',
    'TRIGGER:-PT60M',
    'ACTION:DISPLAY',
    `DESCRIPTION:${escapeIcsText(`外拍提醒：${plan.title || '外拍计划卡'}`)}`,
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return `${lines.join('\r\n')}\r\n`;
}
