import { useEffect, useMemo, useState, type MouseEvent } from 'react';
import {
  Body,
  Equator,
  Horizon,
  Illumination,
  MoonPhase,
  Observer,
  SearchAltitude,
  SearchHourAngle,
  SearchRiseSet,
} from 'astronomy-engine';
import {
  ArrowUpRight,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Compass,
  LocateFixed,
  MapPin,
  Moon,
  Orbit,
  Sun,
  Sunrise,
  Sunset,
} from 'lucide-react';
import { buildShootPlanIcs, createEmptyTerrainMask, evaluateShootPlan, SENSOR_SPECS } from '../../../../shared/shoot-planner';
import type { ShootPlanConfig, ShootTargetId } from '../../../../shared/v70-contracts';
import { downloadBlob } from '../shared/toolkit-utils';
import { useRouter } from '../../../lib/router';

interface LocationPreset {
  id: string;
  name: string;
  region: string;
  lat: number;
  lng: number;
  tzOffsetMin: number; // minutes east of UTC
}

const LOCATION_PRESETS: readonly LocationPreset[] = [
  { id: 'beijing', name: '北京', region: '华北', lat: 39.9042, lng: 116.4074, tzOffsetMin: 480 },
  { id: 'kangding', name: '川西康定', region: '川西', lat: 30.0499, lng: 101.9624, tzOffsetMin: 480 },
  { id: 'namtso', name: '纳木错', region: '西藏', lat: 30.741, lng: 90.9623, tzOffsetMin: 480 },
  { id: 'sayram', name: '赛里木湖', region: '新疆', lat: 44.602, lng: 81.186, tzOffsetMin: 480 },
  { id: 'dali', name: '大理', region: '云南', lat: 25.6065, lng: 100.2676, tzOffsetMin: 480 },
  { id: 'lenghu', name: '冷湖', region: '青海暗夜', lat: 38.744, lng: 93.337, tzOffsetMin: 480 },
  { id: 'shanghai', name: '上海', region: '华东', lat: 31.2304, lng: 121.4737, tzOffsetMin: 480 },
  { id: 'tokyo', name: '东京', region: '日本', lat: 35.6762, lng: 139.6503, tzOffsetMin: 540 },
  { id: 'reykjavik', name: '冰岛雷克雅未克', region: '冰岛', lat: 64.1466, lng: -21.9426, tzOffsetMin: 0 },
] as const;

const GALACTIC_CENTER_RA_HOURS = 17.7611;
const GALACTIC_CENTER_DEC_DEG = -29.0078;

const COMPASS_LABELS = ['正北', '东北', '正东', '东南', '正南', '西南', '正西', '西北'] as const;

type SkyBand =
  | 'night'
  | 'astro'
  | 'nautical'
  | 'blue'
  | 'goldenLow'
  | 'goldenHigh'
  | 'daylight';

const SKY_BAND_COLORS: Record<SkyBand, string> = {
  night: '#141926',
  astro: '#1f2c4a',
  nautical: '#2e4674',
  blue: '#4672b8',
  goldenLow: '#c2744e',
  goldenHigh: '#dea55c',
  daylight: '#d8ceb7',
};

interface DialSegment {
  band: SkyBand;
  startHour: number;
  endHour: number;
}

interface TimeRange {
  start: Date;
  end: Date;
}

interface GalacticCenterReport {
  darkWindows: TimeRange[];
  peakAlt: number;
  peakTime: Date | null;
  peakAzimuth: number | null;
  peakDirection: string;
  theoreticalMaxAlt: number;
  note: string;
  dialArcs: Array<{ startHour: number; endHour: number }>;
}

interface TwilightAlmanacResult {
  dayStartMs: number;
  dayEndMs: number;
  solarNoon: Date | null;
  noonAltitude: number;
  astroDawn: Date | null;
  nauticalDawn: Date | null;
  civilDawn: Date | null;
  morningMinus4: Date | null;
  sunrise: Date | null;
  sunriseAzimuth: number | null;
  morningPlus6: Date | null;
  eveningPlus6: Date | null;
  sunset: Date | null;
  sunsetAzimuth: number | null;
  eveningMinus4: Date | null;
  civilDusk: Date | null;
  nauticalDusk: Date | null;
  astroDusk: Date | null;
  daylightLabel: string;
  morningBlueLabel: string;
  morningGoldenLabel: string;
  eveningGoldenLabel: string;
  eveningBlueLabel: string;
  moon: {
    phaseAngle: number;
    phaseName: string;
    illuminationPercent: number;
    moonrise: Date | null;
    moonriseAzimuth: number | null;
    moonset: Date | null;
    moonsetAzimuth: number | null;
    southernHemisphere: boolean;
  };
  galacticCenter: GalacticCenterReport;
  dialSegments: DialSegment[];
  observatoryIso: string;
  observatoryTimeLabel: string;
}

function getBrowserTzOffsetMin(): number {
  return -new Date().getTimezoneOffset();
}

function formatUtcOffsetLabel(offsetMin: number): string {
  const sign = offsetMin >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMin);
  const hh = Math.floor(abs / 60);
  const mm = abs % 60;
  return mm === 0 ? `UTC${sign}${hh}` : `UTC${sign}${hh}:${String(mm).padStart(2, '0')}`;
}

function formatIsoWithOffset(date: Date, offsetMin: number): string {
  const shifted = new Date(date.getTime() + offsetMin * 60_000);
  const yyyy = shifted.getUTCFullYear();
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(shifted.getUTCDate()).padStart(2, '0');
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const mi = String(shifted.getUTCMinutes()).padStart(2, '0');
  const sign = offsetMin >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMin);
  const offH = String(Math.floor(abs / 60)).padStart(2, '0');
  const offM = String(abs % 60).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}T${hh}:${mi}:00${sign}${offH}:${offM}`;
}

function formatTodayYmd(offsetMin: number): string {
  const shifted = new Date(Date.now() + offsetMin * 60_000);
  const yyyy = shifted.getUTCFullYear();
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(shifted.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function shiftYmd(ymd: string, deltaDays: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!match) return ymd;
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + deltaDays);
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

function parseYmdStartMs(ymd: string, offsetMin: number): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!match) {
    const today = formatTodayYmd(offsetMin);
    return parseYmdStartMs(today, offsetMin);
  }
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 0, 0, 0) - offsetMin * 60_000;
}

function formatClockInOffset(
  date: Date | null,
  offsetMin: number,
  dayStartMs?: number,
): string {
  if (!date || !Number.isFinite(date.getTime())) return '—';
  const shifted = new Date(date.getTime() + offsetMin * 60_000);
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const mm = String(shifted.getUTCMinutes()).padStart(2, '0');
  if (dayStartMs !== undefined) {
    const dayDiff = Math.floor((date.getTime() - dayStartMs) / 86_400_000);
    if (dayDiff === 1) return `${hh}:${mm} (+1)`;
    if (dayDiff === -1) return `${hh}:${mm} (-1)`;
  }
  return `${hh}:${mm}`;
}

function formatWindowRange(
  start: Date | null,
  end: Date | null,
  offsetMin: number,
  dayStartMs: number,
  fallback: string,
): string {
  if (!start || !end) return fallback;
  return `${formatClockInOffset(start, offsetMin, dayStartMs)} – ${formatClockInOffset(end, offsetMin, dayStartMs)}`;
}

function azimuthToCompass(azimuth: number): string {
  const norm = ((azimuth % 360) + 360) % 360;
  return COMPASS_LABELS[Math.round(norm / 45) % 8] ?? '正北';
}

function getMoonPhaseName(phaseAngleDeg: number): string {
  const deg = ((phaseAngleDeg % 360) + 360) % 360;
  if (deg < 22.5 || deg >= 337.5) return '新月';
  if (deg < 67.5) return '蛾眉月';
  if (deg < 112.5) return '上弦月';
  if (deg < 157.5) return '盈凸月';
  if (deg < 202.5) return '满月';
  if (deg < 247.5) return '亏凸月';
  if (deg < 292.5) return '下弦月';
  return '残月';
}

function buildMoonLitSvgPath(
  phaseAngleDeg: number,
  cx: number,
  cy: number,
  r: number,
  southernHemisphere = false,
): string | null {
  const normalized = ((phaseAngleDeg % 360) + 360) % 360;
  const displayDeg = southernHemisphere ? (360 - normalized) % 360 : normalized;

  if (displayDeg < 2 || displayDeg > 358) return null;
  if (displayDeg > 178 && displayDeg < 182) {
    return `M ${cx} ${cy - r} A ${r} ${r} 0 1 1 ${cx} ${cy + r} A ${r} ${r} 0 1 1 ${cx} ${cy - r} Z`;
  }

  const rad = (displayDeg * Math.PI) / 180;
  const rx = Math.abs(Math.cos(rad)) * r;

  if (displayDeg < 180) {
    const outerArc = `M ${cx} ${cy - r} A ${r} ${r} 0 0 1 ${cx} ${cy + r}`;
    if (rx < 0.05) return `${outerArc} L ${cx} ${cy - r} Z`;
    const sweep = displayDeg < 90 ? 0 : 1;
    return `${outerArc} A ${rx.toFixed(3)} ${r} 0 0 ${sweep} ${cx} ${cy - r} Z`;
  }

  const outerArc = `M ${cx} ${cy - r} A ${r} ${r} 0 0 0 ${cx} ${cy + r}`;
  if (rx < 0.05) return `${outerArc} L ${cx} ${cy - r} Z`;
  const sweep = displayDeg < 270 ? 0 : 1;
  return `${outerArc} A ${rx.toFixed(3)} ${r} 0 0 ${sweep} ${cx} ${cy - r} Z`;
}

function classifySkyBand(sunAltitude: number): SkyBand {
  if (sunAltitude <= -18) return 'night';
  if (sunAltitude <= -12) return 'astro';
  if (sunAltitude <= -6) return 'nautical';
  if (sunAltitude <= -4) return 'blue';
  if (sunAltitude <= 0) return 'goldenLow';
  if (sunAltitude <= 6) return 'goldenHigh';
  return 'daylight';
}

function safeSearchAltitude(
  observer: Observer,
  direction: number,
  start: Date,
  limitDays: number,
  altitude: number,
): Date | null {
  try {
    const res = SearchAltitude(Body.Sun, observer, direction, start, limitDays, altitude);
    return res ? res.date : null;
  } catch {
    return null;
  }
}

function safeSearchRiseSet(
  body: Body,
  observer: Observer,
  direction: number,
  start: Date,
  limitDays: number,
): Date | null {
  try {
    const res = SearchRiseSet(body, observer, direction, start, limitDays);
    return res ? res.date : null;
  } catch {
    return null;
  }
}

function computeTwilightAlmanac(
  lat: number,
  lng: number,
  dateYmd: string,
  tzOffsetMin: number,
): TwilightAlmanacResult {
  const safeLat = Number.isFinite(lat) ? Math.max(-89.9, Math.min(89.9, lat)) : 39.9042;
  const safeLng = Number.isFinite(lng) ? Math.max(-180, Math.min(180, lng)) : 116.4074;
  const observer = new Observer(safeLat, safeLng, 0);

  const dayStartMs = parseYmdStartMs(dateYmd, tzOffsetMin);
  const dayEndMs = dayStartMs + 86_400_000;
  const dayStart = new Date(dayStartMs);
  const dayEnd = new Date(dayEndMs);

  // 1. Solar Noon inside the chosen local civil day
  let solarNoon: Date | null = null;
  let noonAltitude = 0;
  try {
    let noonEvt = SearchHourAngle(Body.Sun, observer, 0, dayStart, 1);
    if (noonEvt.time.date.getTime() > dayEndMs) {
      noonEvt = SearchHourAngle(Body.Sun, observer, 0, dayEnd, -1);
    }
    solarNoon = noonEvt.time.date;
    noonAltitude = noonEvt.hor.altitude;
  } catch {
    solarNoon = new Date(dayStartMs + 12 * 3600_000);
    const eq = Equator(Body.Sun, solarNoon, observer, true, true);
    noonAltitude = Horizon(solarNoon, observer, eq.ra, eq.dec, 'normal').altitude;
  }

  const noonMs = solarNoon.getTime();
  const morningStart = new Date(noonMs - 12 * 3600_000);

  const keepMorning = (d: Date | null): Date | null =>
    d && d.getTime() < noonMs ? d : null;
  const keepEvening = (d: Date | null): Date | null =>
    d && d.getTime() > noonMs ? d : null;

  // 2. Morning & Evening twilight / golden / blue hour transitions
  const astroDawn = keepMorning(safeSearchAltitude(observer, 1, morningStart, 0.52, -18));
  const nauticalDawn = keepMorning(safeSearchAltitude(observer, 1, morningStart, 0.52, -12));
  const civilDawn = keepMorning(safeSearchAltitude(observer, 1, morningStart, 0.52, -6));
  const morningMinus4 = keepMorning(safeSearchAltitude(observer, 1, morningStart, 0.52, -4));
  const sunrise = keepMorning(safeSearchRiseSet(Body.Sun, observer, 1, morningStart, 0.52));
  const morningPlus6 = keepMorning(safeSearchAltitude(observer, 1, morningStart, 0.52, 6));

  const eveningPlus6 = keepEvening(safeSearchAltitude(observer, -1, solarNoon, 0.52, 6));
  const sunset = keepEvening(safeSearchRiseSet(Body.Sun, observer, -1, solarNoon, 0.52));
  const eveningMinus4 = keepEvening(safeSearchAltitude(observer, -1, solarNoon, 0.52, -4));
  const civilDusk = keepEvening(safeSearchAltitude(observer, -1, solarNoon, 0.52, -6));
  const nauticalDusk = keepEvening(safeSearchAltitude(observer, -1, solarNoon, 0.52, -12));
  const astroDusk = keepEvening(safeSearchAltitude(observer, -1, solarNoon, 0.52, -18));

  // Daylight duration
  let daylightLabel = '—';
  if (sunrise && sunset && sunset.getTime() > sunrise.getTime()) {
    const mins = Math.round((sunset.getTime() - sunrise.getTime()) / 60_000);
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    daylightLabel = `${String(h).padStart(2, '0')}h ${String(m).padStart(2, '0')}m`;
  } else if (noonAltitude > -0.833) {
    daylightLabel = '极昼 24h 00m';
  } else {
    daylightLabel = '极夜 00h 00m';
  }

  const lowSunAllDay =
    morningMinus4 !== null &&
    eveningMinus4 !== null &&
    morningPlus6 === null &&
    eveningPlus6 === null &&
    noonAltitude > -4 &&
    noonAltitude <= 6;

  const morningBlueLabel = formatWindowRange(
    civilDawn,
    morningMinus4,
    tzOffsetMin,
    dayStartMs,
    noonAltitude < -6 ? '未达蓝调高度' : '高纬白夜过渡',
  );
  const eveningBlueLabel = formatWindowRange(
    eveningMinus4,
    civilDusk,
    tzOffsetMin,
    dayStartMs,
    noonAltitude < -6 ? '未达蓝调高度' : '高纬白夜过渡',
  );
  const morningGoldenLabel = lowSunAllDay
    ? `${formatClockInOffset(morningMinus4, tzOffsetMin, dayStartMs)} – ${formatClockInOffset(solarNoon, tzOffsetMin, dayStartMs)}`
    : formatWindowRange(
        morningMinus4,
        morningPlus6,
        tzOffsetMin,
        dayStartMs,
        noonAltitude <= -4 ? '太阳未升至 -4°' : '持续黄金暖光',
      );
  const eveningGoldenLabel = lowSunAllDay
    ? `${formatClockInOffset(solarNoon, tzOffsetMin, dayStartMs)} – ${formatClockInOffset(eveningMinus4, tzOffsetMin, dayStartMs)}`
    : formatWindowRange(
        eveningPlus6,
        eveningMinus4,
        tzOffsetMin,
        dayStartMs,
        noonAltitude <= -4 ? '太阳未升至 -4°' : '持续黄金暖光',
      );

  // 3. Moon phase, illumination, rise & set
  const moonRef = new Date(dayStartMs + 21 * 3600_000);
  const phaseAngle = ((MoonPhase(moonRef) % 360) + 360) % 360;
  const moonIllum = Illumination(Body.Moon, moonRef);
  const illuminationPercent = Math.max(
    0,
    Math.min(100, Math.round(moonIllum.phase_fraction * 100)),
  );
  const rawMoonrise = safeSearchRiseSet(Body.Moon, observer, 1, dayStart, 1);
  const rawMoonset = safeSearchRiseSet(Body.Moon, observer, -1, dayStart, 1);
  const moonrise = rawMoonrise && rawMoonrise.getTime() < dayEndMs ? rawMoonrise : null;
  const moonset = rawMoonset && rawMoonset.getTime() < dayEndMs ? rawMoonset : null;

  // 4. 24-hour Circular Twilight Dial sampling (144 intervals = 10-min steps)
  const dialSegments: DialSegment[] = [];
  const steps = 144;
  const stepHours = 24 / steps;
  for (let i = 0; i < steps; i += 1) {
    const midMs = dayStartMs + (i + 0.5) * stepHours * 3600_000;
    const sampleDate = new Date(midMs);
    const sunEq = Equator(Body.Sun, sampleDate, observer, true, true);
    const sunHor = Horizon(sampleDate, observer, sunEq.ra, sunEq.dec, 'normal');
    const band = classifySkyBand(sunHor.altitude);
    const startHour = i * stepHours;
    const endHour = (i + 1) * stepHours;
    const prevSeg = dialSegments[dialSegments.length - 1];
    if (prevSeg && prevSeg.band === band) {
      prevSeg.endHour = endHour;
    } else {
      dialSegments.push({ band, startHour, endHour });
    }
  }

  // 5. Galactic Center (RA 17.7611h, Dec -29.0078°) dark-sky (>10° & Sun <= -18° & low moonlight) sampling
  // Sample tonight from solarNoon -> solarNoon + 24h in 5-min steps
  const darkWindows: TimeRange[] = [];
  let inWindow = false;
  let winStart: Date | null = null;
  let lastValid: Date | null = null;
  let peakAlt = -90;
  let peakTime: Date | null = null;
  let peakAzimuth: number | null = null;
  let hadAstroDarkness = false;
  let moonBlockedSteps = 0;

  const nightStepMs = 5 * 60_000;
  const nightSteps = 288;
  for (let i = 0; i <= nightSteps; i += 1) {
    const t = new Date(noonMs + i * nightStepMs);
    const sunEq = Equator(Body.Sun, t, observer, true, true);
    const sunHor = Horizon(t, observer, sunEq.ra, sunEq.dec, 'normal');
    const isDark = sunHor.altitude <= -18;
    if (isDark) hadAstroDarkness = true;

    const gcHor = Horizon(t, observer, GALACTIC_CENTER_RA_HOURS, GALACTIC_CENTER_DEC_DEG, 'normal');
    const rawVisible = isDark && gcHor.altitude >= 10;

    let moonBrightBlock = false;
    if (rawVisible) {
      const mEq = Equator(Body.Moon, t, observer, true, true);
      const mHor = Horizon(t, observer, mEq.ra, mEq.dec, 'normal');
      const mIllum = Illumination(Body.Moon, t);
      if (mHor.altitude > 5 && mIllum.phase_fraction >= 0.35) {
        moonBrightBlock = true;
        moonBlockedSteps += 1;
      }
    }

    const visible = rawVisible && !moonBrightBlock;

    if (visible) {
      if (gcHor.altitude > peakAlt) {
        peakAlt = gcHor.altitude;
        peakTime = t;
        peakAzimuth = gcHor.azimuth;
      }
      if (!inWindow) {
        inWindow = true;
        winStart = t;
      }
      lastValid = t;
    } else if (inWindow && winStart && lastValid) {
      darkWindows.push({ start: winStart, end: lastValid });
      inWindow = false;
      winStart = null;
      lastValid = null;
    }
  }
  if (inWindow && winStart && lastValid) {
    darkWindows.push({ start: winStart, end: lastValid });
  }

  // Also map tonight's GC dark windows onto the 24h circular dial without splitting at midnight
  const dialArcs: Array<{ startHour: number; endHour: number }> = [];
  for (const w of darkWindows) {
    const h1 = ((w.start.getTime() - dayStartMs) / 3600_000 + 24) % 24;
    const durationH = Math.min(23.9, (w.end.getTime() - w.start.getTime()) / 3600_000);
    if (durationH <= 0.05) continue;
    dialArcs.push({ startHour: h1, endHour: h1 + durationH });
  }

  const theoreticalMaxAlt = 90 - Math.abs(safeLat - GALACTIC_CENTER_DEC_DEG);
  let gcNote = '';
  if (darkWindows.length > 0 && peakTime && peakAzimuth !== null) {
    const moonHint = moonBlockedSteps > 0 ? '（已扣除强月光干扰时段）' : '（无强月光干扰）';
    gcNote = `天文黑夜无月窗口最高仰角 ${peakAlt.toFixed(1)}°（${azimuthToCompass(peakAzimuth)}方，${formatClockInOffset(peakTime, tzOffsetMin, dayStartMs)}）${moonHint}`;
  } else if (moonBlockedSteps > 0) {
    gcNote = '今夜银心虽越过 10° 仰角，但全程受高亮度月光影响（月面照度 ≥ 35%），建议改选农历廿五至初五无月夜';
  } else if (theoreticalMaxAlt < 0) {
    gcNote = `该纬度银心最高仰角仅 ${theoreticalMaxAlt.toFixed(1)}°，终年位于地平线以下`;
  } else if (theoreticalMaxAlt < 10) {
    gcNote = `该纬度银心最高仅达 ${theoreticalMaxAlt.toFixed(1)}°，难以越过 10° 观测门槛`;
  } else if (!hadAstroDarkness) {
    gcNote = '当夜处于高纬白夜期，太阳未降至 -18° 以下，天空背景偏亮';
  } else {
    gcNote = '今夜银心随太阳在白昼或地平线附近运行，可切换至 4–9 月查看最佳银心夜窗口';
  }

  // 6. Choose ideal timestamp for Observatory jump CTA
  const defaultEvening = new Date(dayStartMs + 21.5 * 3600_000);
  const targetSkyDate = peakTime ?? astroDusk ?? defaultEvening;
  const observatoryIso = formatIsoWithOffset(targetSkyDate, tzOffsetMin);
  const observatoryTimeLabel = formatClockInOffset(targetSkyDate, tzOffsetMin, dayStartMs);

  const bodyAzimuthAt = (body: Body, when: Date | null): number | null => {
    if (!when) return null;
    try {
      const eq = Equator(body, when, observer, true, true);
      const hor = Horizon(when, observer, eq.ra, eq.dec, 'normal');
      return Number.isFinite(hor.azimuth) ? ((hor.azimuth % 360) + 360) % 360 : null;
    } catch {
      return null;
    }
  };

  const sunriseAzimuth = bodyAzimuthAt(Body.Sun, sunrise);
  const sunsetAzimuth = bodyAzimuthAt(Body.Sun, sunset);
  const moonriseAzimuth = bodyAzimuthAt(Body.Moon, moonrise);
  const moonsetAzimuth = bodyAzimuthAt(Body.Moon, moonset);

  return {
    dayStartMs,
    dayEndMs,
    solarNoon,
    noonAltitude,
    astroDawn,
    nauticalDawn,
    civilDawn,
    morningMinus4,
    sunrise,
    sunriseAzimuth,
    morningPlus6,
    eveningPlus6,
    sunset,
    sunsetAzimuth,
    eveningMinus4,
    civilDusk,
    nauticalDusk,
    astroDusk,
    daylightLabel,
    morningBlueLabel,
    morningGoldenLabel,
    eveningGoldenLabel,
    eveningBlueLabel,
    moon: {
      phaseAngle,
      phaseName: getMoonPhaseName(phaseAngle),
      illuminationPercent,
      moonrise,
      moonriseAzimuth,
      moonset,
      moonsetAzimuth,
      southernHemisphere: safeLat < 0,
    },
    galacticCenter: {
      darkWindows,
      peakAlt: peakTime ? peakAlt : theoreticalMaxAlt,
      peakTime,
      peakAzimuth,
      peakDirection: peakAzimuth !== null ? azimuthToCompass(peakAzimuth) : '正南',
      theoreticalMaxAlt,
      note: gcNote,
      dialArcs,
    },
    dialSegments,
    observatoryIso,
    observatoryTimeLabel,
  };
}

/* -------------------------------------------------------------------------- */
/* 24-Hour Circular SVG Geometry Helpers                                      */
/* -------------------------------------------------------------------------- */

const DIAL_SIZE = 340;
const DIAL_CX = DIAL_SIZE / 2;
const DIAL_CY = DIAL_SIZE / 2;
const DIAL_OUTER_R = 128;
const DIAL_GC_R = 107;
const DIAL_LABEL_R = 150;

function hourToRad(hour: number): number {
  return ((hour / 24) * 360 + 90) * (Math.PI / 180);
}

function polarPoint(cx: number, cy: number, radius: number, hour: number): { x: number; y: number } {
  const rad = hourToRad(hour);
  return {
    x: cx + Math.cos(rad) * radius,
    y: cy + Math.sin(rad) * radius,
  };
}

function describeHourArc(
  cx: number,
  cy: number,
  radius: number,
  startHour: number,
  endHour: number,
): string {
  const span = Math.max(0.01, Math.min(23.98, endHour - startHour));
  const p1 = polarPoint(cx, cy, radius, startHour);
  const p2 = polarPoint(cx, cy, radius, startHour + span);
  const largeArc = span > 12 ? 1 : 0;
  return `M ${p1.x.toFixed(2)} ${p1.y.toFixed(2)} A ${radius} ${radius} 0 ${largeArc} 1 ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
}

function dateToDialHour(date: Date | null, dayStartMs: number): number | null {
  if (!date) return null;
  const h = (date.getTime() - dayStartMs) / 3600_000;
  return ((h % 24) + 24) % 24;
}

const DIAL_HOUR_MARKS = [0, 3, 6, 9, 12, 15, 18, 21] as const;

const TARGETS: Record<ShootTargetId, string> = {
  milky_way: '银河中心', star_trails: '星轨', moonrise: '低空月亮', blue_hour: '蓝调时刻', custom_az: '指定方位',
};
const DIRECTIONS = ['北', '北东北', '东北', '东东北', '东', '东东南', '东南', '南东南', '南', '南西南', '西南', '西西南', '西', '西西北', '西北', '北西北'];
const PLANNER_INPUT = 'mt-1 block min-h-10 w-full min-w-0 rounded-xl border border-hairline bg-paper px-2 text-[13px] text-ink';

type FieldSite = { lat: number; lng: number; date: string; tz: number; event: string; eventTime: string };

function LensField({ label, value, min, max, step = 1, onChange, testId }: {
  label: string; value: number; min: number; max: number; step?: number;
  onChange: (value: number) => void; testId?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <label className="min-w-0 text-xs text-ink-muted">
      {label}
      <input
        data-testid={testId}
        className={PLANNER_INPUT}
        type="number"
        min={min}
        max={max}
        step={step}
        value={draft ?? value}
        onChange={(e) => {
          setDraft(e.target.value);
          if (e.target.validity.valid && e.target.value !== '') onChange(e.target.valueAsNumber);
        }}
        onBlur={() => setDraft(null)}
      />
    </label>
  );
}

function FramingDial({ fov, bearing, terrain }: { fov: number; bearing: number; terrain: number[] }) {
  const point = (az: number, radius: number) => {
    const a = az * Math.PI / 180;
    return [120 + Math.sin(a) * radius, 120 - Math.cos(a) * radius].join(' ');
  };
  function wedge(az: number, angle: number, radius: number) {
    return `M120 120 L${point(az - angle / 2, radius)} A${radius} ${radius} 0 0 1 ${point(az + angle / 2, radius)} Z`;
  }
  return (
    <svg className="mx-auto w-full max-w-[235px]" viewBox="0 0 240 240" role="img"
      aria-label={`水平取景角 ${fov}°，镜头朝向 ${bearing}°，赭色表示地形遮挡`}>
      {[30, 60, 90].map((r) => <circle key={r} cx="120" cy="120" r={r} fill="none" stroke="currentColor" opacity=".2" />)}
      {terrain.map((alt, i) => (
        <g key={i}>
          <path d={`M120 120 L${point(i * 22.5 - 11.25, 90)}`} stroke="currentColor" opacity=".14" />
          {alt > 0 && <path d={wedge(i * 22.5, 22.5, alt)} className="fill-postmark" opacity=".55" />}
        </g>
      ))}
      <path d={wedge(bearing, fov, 90)} className="fill-accent/20 stroke-accent" strokeWidth="1.5" />
      <path d={`M120 120 L${point(bearing, 97)}`} className="stroke-accent" strokeDasharray="3 3" />
      <circle cx="120" cy="120" r="4" className="fill-accent" />
      <g fontSize="12" fill="currentColor" textAnchor="middle">
        <text x="120" y="16">北</text><text x="228" y="124">东</text>
        <text x="120" y="232">南</text><text x="12" y="124">西</text>
      </g>
    </svg>
  );
}

async function downloadPlanCard(title: string, rows: string[], filename: string) {
  const canvas = document.createElement('canvas');
  canvas.width = 1080;
  canvas.height = 280 + rows.length * 75;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('当前浏览器无法生成 PNG。');
  ctx.fillStyle = '#101e2d';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#a5c8e9';
  ctx.font = '26px monospace';
  ctx.fillText('MERCURY    /    FIELD NOTES', 62, 76);
  ctx.fillStyle = '#f3f6fb';
  ctx.font = 'bold 52px sans-serif';
  ctx.fillText(title, 60, 163, 960);
  rows.forEach((row, i) => {
    ctx.fillStyle = i < 2 ? '#cde7ff' : '#e6edf5';
    ctx.font = '30px sans-serif';
    ctx.fillText(row, 62, 250 + 75 * i, 956);
  });
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('计划卡导出失败。');
  downloadBlob(blob, filename + '.png');
}

function ShootPlanner({ lat, lng, date, tz, event, eventTime }: FieldSite) {
  const [config, setConfig] = useState<ShootPlanConfig>(() => ({
    sensor: 'ff', focalLengthMm: 24, aperture: 2.8, iso: 1600, ndStops: 0, focusDistanceM: 5,
    target: event ? 'star_trails' : 'milky_way', starTrailMinutes: 60,
    customAzimuthDeg: 180, customMinAltDeg: 25, shareHideExactCoords: true,
  }));
  const [terrain, setTerrain] = useState(createEmptyTerrainMask);
  const [error, setError] = useState('');
  const update = (patch: Partial<ShootPlanConfig>) => setConfig((prev) => ({ ...prev, ...patch }));
  const report = useMemo(() => evaluateShootPlan({
    lat, lng, planDate: date, tzOffsetMin: tz, terrainMask: terrain,
    // The shared evaluator falls back to south for 0. Pass the equivalent 360° for north.
    config: config.customAzimuthDeg === 0 ? { ...config, customAzimuthDeg: 360 } : config,
  }), [lat, lng, date, tz, config, terrain]);
  const { optics, windows } = report;
  const bearing = config.target === 'custom_az' || config.target === 'star_trails'
    ? config.customAzimuthDeg! : windows[0]?.peakTargetAzDeg ?? config.customAzimuthDeg!;
  const settings = [
    ['水平 / 垂直视角', `${optics.hfovDeg}° / ${optics.vfovDeg}°`],
    ['景深范围', `${optics.dofNearM} m – ${optics.dofFarM === null ? '∞' : optics.dofFarM + ' m'}`],
    ['超焦距', `${optics.hyperfocalM} m`],
    ['NPF / 500 法则', `${optics.npfSec} s / ${optics.rule500Sec} s`],
    ['ND 减光', `${optics.ndFactor}× · ${optics.ndAdjustedSec} s`],
    ['星轨堆栈', `${optics.starTrailFrames} 张 × ${optics.starTrailFrameSec} s`],
  ];
  const title = TARGETS[config.target] + ' · 外拍计划';
  const filename = 'shoot-' + date + '-' + config.target;
  const hidden = config.shareHideExactCoords;
  const exportPlan = async (kind: 'png' | 'ics') => {
    setError('');
    try {
      if (kind === 'ics') {
        const ics = buildShootPlanIcs({ id: filename, title, placeName: '', lat, lng, config }, report);
        downloadBlob(new Blob([ics], { type: 'text/calendar;charset=utf-8' }), filename + '.ics');
        return;
      }
      await downloadPlanCard(title, [
        `${date} · ${formatUtcOffsetLabel(tz)} · ${hidden ? '机位已隐藏' : lat.toFixed(4) + ', ' + lng.toFixed(4)}`,
        `${report.moonPhaseName} ${report.moonIlluminationPct}% · 镜头朝向 ${bearing}°`,
        ...windows.map((w) => `${w.startLocalLabel} — ${w.endLocalLabel} · ${w.rating} · 峰值 ${w.peakTargetAzDeg}°`),
        ...(windows.length ? [] : [report.reasonSummary]),
        `${optics.sensorLabel} · ${config.focalLengthMm} mm · f/${config.aperture} · ISO ${config.iso}`,
        ...settings.map(([name, value]) => name + '    ' + value),
      ], filename);
    } catch (err) {
      setError(err instanceof Error ? err.message : '导出失败，请重试。');
    }
  };
  return (
    <section data-testid="shoot-planner" aria-label="外拍计划" className="space-y-4 rounded-[22px] border border-hairline bg-surface p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="m-0 text-lg font-medium">外拍计划</h3>
          <p className="m-0 mt-1 text-xs text-ink-muted">{date} 正午至次日正午 · {formatUtcOffsetLabel(tz)} · 每十分钟推算</p>
        </div>
        <select aria-label="拍摄目标" className="min-h-10 rounded-xl border border-hairline bg-paper px-3 text-sm"
          value={config.target} onChange={(e) => update({ target: e.target.value as ShootTargetId })}>
          {Object.entries(TARGETS).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
      </div>
      {event && (
        <p className="m-0 rounded-xl border border-hairline bg-paper p-3 text-[13px]">
          天象参考 · {event} {eventTime}。请按拍摄地核对可见性，以下窗口按所选拍摄目标计算。
        </p>
      )}
      <div className="grid min-w-0 gap-4 md:grid-cols-[minmax(160px,0.8fr)_minmax(0,2fr)]">
        <div className="min-w-0 rounded-2xl border border-hairline bg-paper px-3 py-2">
          <FramingDial fov={optics.hfovDeg} bearing={bearing} terrain={terrain} />
          <p className="m-0 text-center text-xs text-ink-muted">朝向 {bearing}° · 等效 {optics.equivFocalMm} mm</p>
        </div>
        <div className="space-y-3">
          <div className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-4">
            <label className="col-span-2 min-w-0 text-xs text-ink-muted">画幅
              <select data-testid="shoot-sensor" className={PLANNER_INPUT} value={config.sensor}
                onChange={(e) => update({ sensor: e.target.value as ShootPlanConfig['sensor'] })}>
                {Object.entries(SENSOR_SPECS).map(([id, spec]) => <option key={id} value={id}>{spec.label}</option>)}
              </select>
            </label>
            <LensField label="焦距 mm" testId="shoot-focal" min={4} max={1200} value={config.focalLengthMm} onChange={(focalLengthMm) => update({ focalLengthMm })} />
            <LensField label="光圈 f/" min={0.95} max={32} step={0.05} value={config.aperture} onChange={(aperture) => update({ aperture })} />
            <LensField label="对焦距离 m" min={0.2} max={10000} step={0.1} value={config.focusDistanceM} onChange={(focusDistanceM) => update({ focusDistanceM })} />
            <LensField label="感光度 ISO" min={25} max={204800} value={config.iso} onChange={(iso) => update({ iso })} />
            <LensField label="ND 档数" min={0} max={15} value={config.ndStops} onChange={(ndStops) => update({ ndStops })} />
            <LensField label="星轨时长 min" min={5} max={360} value={config.starTrailMinutes!} onChange={(starTrailMinutes) => update({ starTrailMinutes })} />
            {(config.target === 'custom_az' || config.target === 'star_trails') && (
              <LensField label="方位角 °" min={0} max={359} value={config.customAzimuthDeg!} onChange={(customAzimuthDeg) => update({ customAzimuthDeg })} />
            )}
            {config.target === 'custom_az' && (
              <LensField label="目标仰角 °" min={5} max={85} value={config.customMinAltDeg!} onChange={(customMinAltDeg) => update({ customMinAltDeg })} />
            )}
          </div>
          <dl className="m-0 grid grid-cols-2 gap-2 sm:grid-cols-3">
            {settings.map(([name, value]) => (
              <div key={name} className="rounded-xl border border-hairline bg-paper p-2.5">
                <dt className="text-xs text-ink-muted">{name}</dt>
                <dd className="tabular-nums-mono m-0 mt-1 text-[13px]">{value}</dd>
              </div>
            ))}
          </dl>
          <p className="m-0 text-xs text-ink-muted">ND 基准快门为{config.target === 'blue_hour' ? ' 1/60 秒' : ' NPF 上限（最长 30 秒）'}。ISO 仅作拍摄记录。</p>
        </div>
      </div>
      <details className="rounded-2xl border border-hairline bg-paper p-3 text-[13px]">
        <summary className="cursor-pointer font-medium">16 方位地形遮挡 · 已标记 {terrain.filter(Boolean).length} 处</summary>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
          <span>输入山脊或建筑的仰角（0–90°）。赭色扇形越长，遮挡越高。</span>
          <button type="button" className="pill-cta-secondary px-3" onClick={() => setTerrain(createEmptyTerrainMask())}>全部清零</button>
        </div>
        <div className="mt-3 grid grid-cols-4 gap-2 lg:grid-cols-8">
          {DIRECTIONS.map((name, i) => (
            <LensField key={name} label={name} min={0} max={90} step={0.1} value={terrain[i]} testId={'terrain-sector-' + i}
              onChange={(value) => setTerrain((prev) => prev.map((v, j) => i === j ? value : v))} />
          ))}
        </div>
      </details>
      <div className="space-y-2 text-[13px]" role="status">
        {windows.map((win) => (
          <div key={win.startIso} className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <strong className="tabular-nums-mono">{win.startLocalLabel} – {win.endLocalLabel}</strong>
            <span className="text-postmark">{win.rating}{win.crossesMidnight ? ' · 跨午夜' : ''}</span>
            <span className="text-ink-muted">{win.explanation}</span>
          </div>
        ))}
        {!windows.length && <p className="m-0 text-postmark">{report.reasonSummary}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-hairline pt-3 text-[13px]">
        <label className="mr-auto inline-flex items-center gap-2">
          <input type="checkbox" checked={hidden} data-testid="shoot-hide-coords" onChange={(e) => update({ shareHideExactCoords: e.target.checked })} />
          分享时隐藏精确坐标
        </label>
        <button type="button" data-testid="shoot-png" className="pill-cta-primary" onClick={() => void exportPlan('png')}>导出 PNG 计划卡</button>
        <button type="button" data-testid="shoot-ics" className="pill-cta-secondary disabled:opacity-50"
          disabled={!windows.length && !report.astroDuskIso && !report.sunsetIso}
          onClick={() => void exportPlan('ics')}>{windows.length ? '首个窗口' : '暮光提醒'} .ics</button>
      </div>
      {error && <p role="alert" className="text-postmark">{error}</p>}
    </section>
  );
}

export default function TwilightCompassTool() {
  const { navigate, search } = useRouter();
  const initialPreset = LOCATION_PRESETS[0]!;
  const queryInit = useMemo(() => {
    const params = new URLSearchParams(search);
    const latRaw = params.get('lat');
    const lngRaw = params.get('lng');
    const qLat = latRaw !== null ? Number(latRaw) : NaN;
    const qLng = lngRaw !== null ? Number(lngRaw) : NaN;
    const hasCoords =
      latRaw !== null &&
      lngRaw !== null &&
      Number.isFinite(qLat) &&
      Number.isFinite(qLng) &&
      Math.abs(qLat) <= 89.9 &&
      Math.abs(qLng) <= 180;
    const qPlace = params.get('place')?.trim() || '';
    const qDate = params.get('date')?.trim() || '';
    return {
      hasCoords,
      event: params.get('event')?.trim().slice(0, 40) || '',
      eventTime: params.get('eventTime')?.trim().slice(0, 30) || '',
      lat: hasCoords ? qLat : initialPreset.lat,
      lng: hasCoords ? qLng : initialPreset.lng,
      place: hasCoords ? qPlace || '旅图站点' : initialPreset.name,
      tzOffsetMin: hasCoords ? Math.round(qLng / 15) * 60 : initialPreset.tzOffsetMin,
      dateYmd: /^\d{4}-\d{2}-\d{2}$/.test(qDate)
        ? qDate
        : formatTodayYmd(hasCoords ? Math.round(qLng / 15) * 60 : initialPreset.tzOffsetMin),
    };
  }, [initialPreset.lat, initialPreset.lng, initialPreset.name, initialPreset.tzOffsetMin, search]);

  const [selectedPresetId, setSelectedPresetId] = useState<string | null>(
    queryInit.hasCoords ? null : initialPreset.id,
  );
  const [placeName, setPlaceName] = useState<string>(queryInit.place);
  const [lat, setLat] = useState<number>(queryInit.lat);
  const [lng, setLng] = useState<number>(queryInit.lng);
  const [latInput, setLatInput] = useState<string>(queryInit.lat.toFixed(4));
  const [lngInput, setLngInput] = useState<string>(queryInit.lng.toFixed(4));
  const [tzOffsetMin, setTzOffsetMin] = useState<number>(queryInit.tzOffsetMin);
  const [manualTzLocked, setManualTzLocked] = useState<boolean>(false);
  const [dateYmd, setDateYmd] = useState<string>(queryInit.dateYmd);

  const [geoStatus, setGeoStatus] = useState<'idle' | 'locating' | 'error'>('idle');
  const [geoMessage, setGeoMessage] = useState<string>('');
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 30_000);
    return () => window.clearInterval(id);
  }, []);

  const selectPreset = (preset: LocationPreset) => {
    setSelectedPresetId(preset.id);
    setPlaceName(preset.name);
    setLat(preset.lat);
    setLng(preset.lng);
    setLatInput(preset.lat.toFixed(4));
    setLngInput(preset.lng.toFixed(4));
    setTzOffsetMin(preset.tzOffsetMin);
    setManualTzLocked(false);
    setGeoStatus('idle');
    setGeoMessage('');
  };

  const handleLatChange = (raw: string) => {
    setLatInput(raw);
    const parsed = Number(raw);
    if (raw.trim() !== '' && Number.isFinite(parsed) && parsed >= -89.9 && parsed <= 89.9) {
      setLat(parsed);
      setSelectedPresetId(null);
      setPlaceName('自定义坐标');
    }
  };

  const handleLngChange = (raw: string) => {
    setLngInput(raw);
    const parsed = Number(raw);
    if (raw.trim() !== '' && Number.isFinite(parsed) && parsed >= -180 && parsed <= 180) {
      setLng(parsed);
      setSelectedPresetId(null);
      setPlaceName('自定义坐标');
      if (!manualTzLocked) {
        setTzOffsetMin(Math.round(parsed / 15) * 60);
      }
    }
  };

  const handleLocateCurrent = () => {
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      setGeoStatus('error');
      setGeoMessage('当前浏览器不支持地理定位，请直接选择城市或输入经纬度。');
      return;
    }
    setGeoStatus('locating');
    setGeoMessage('');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const nextLat = Math.max(-89.9, Math.min(89.9, pos.coords.latitude));
        const nextLng = Math.max(-180, Math.min(180, pos.coords.longitude));
        const localTz = getBrowserTzOffsetMin();
        setLat(nextLat);
        setLng(nextLng);
        setLatInput(nextLat.toFixed(4));
        setLngInput(nextLng.toFixed(4));
        setSelectedPresetId(null);
        setPlaceName('当前定位坐标');
        setTzOffsetMin(localTz);
        setDateYmd(formatTodayYmd(localTz));
        setGeoStatus('idle');
        setGeoMessage('已使用设备当前位置（坐标仅用于本地计算，不上传服务器）。');
      },
      (err) => {
        setGeoStatus('error');
        if (err.code === err.PERMISSION_DENIED) {
          setGeoMessage('定位权限未开启，可改选上方摄影地预设或手动输入经纬度。');
        } else {
          setGeoMessage('暂时无法获取设备位置，请稍后重试或手动输入经纬度。');
        }
      },
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 300_000 },
    );
  };

  const almanac = useMemo(
    () => computeTwilightAlmanac(lat, lng, dateYmd, tzOffsetMin),
    [dateYmd, lat, lng, tzOffsetMin],
  );

  const moonLitPath = useMemo(
    () =>
      buildMoonLitSvgPath(
        almanac.moon.phaseAngle,
        20,
        20,
        15,
        almanac.moon.southernHemisphere,
      ),
    [almanac.moon.phaseAngle, almanac.moon.southernHemisphere],
  );

  // Current time at target location for the dial needle
  const nowShifted = new Date(nowMs + tzOffsetMin * 60_000);
  const nowLocalHour =
    nowShifted.getUTCHours() + nowShifted.getUTCMinutes() / 60 + nowShifted.getUTCSeconds() / 3600;
  const nowClockStr = `${String(nowShifted.getUTCHours()).padStart(2, '0')}:${String(nowShifted.getUTCMinutes()).padStart(2, '0')}`;
  const isTodaySelected = dateYmd === formatTodayYmd(tzOffsetMin);

  const sunriseHour = dateToDialHour(almanac.sunrise, almanac.dayStartMs);
  const sunsetHour = dateToDialHour(almanac.sunset, almanac.dayStartMs);
  const noonHour = dateToDialHour(almanac.solarNoon, almanac.dayStartMs);

  const needleTip = polarPoint(DIAL_CX, DIAL_CY, DIAL_OUTER_R + 12, nowLocalHour);
  const needleTail = polarPoint(DIAL_CX, DIAL_CY, 16, (nowLocalHour + 12) % 24);

  const observatoryHref = `/observatory?lat=${lat.toFixed(4)}&lng=${lng.toFixed(4)}&time=${encodeURIComponent(almanac.observatoryIso)}&place=${encodeURIComponent(placeName)}`;

  const handleOpenObservatory = (event: MouseEvent<HTMLAnchorElement>) => {
    if (
      event.defaultPrevented ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      event.button !== 0
    ) {
      return;
    }
    event.preventDefault();
    navigate(observatoryHref);
  };

  const formatTime = (d: Date | null) =>
    formatClockInOffset(d, tzOffsetMin, almanac.dayStartMs);

  const scheduleRows: ReadonlyArray<{
    label: string;
    angle: string;
    value: string;
    accent?: 'blue' | 'golden' | 'sun' | 'night';
  }> = [
    { label: '天文晨光始', angle: '-18°', value: formatTime(almanac.astroDawn), accent: 'night' },
    { label: '航海晨光始', angle: '-12°', value: formatTime(almanac.nauticalDawn), accent: 'night' },
    { label: '民用晨光始', angle: '-6°', value: formatTime(almanac.civilDawn), accent: 'blue' },
    { label: '晨间蓝调时刻', angle: '-6° ~ -4°', value: almanac.morningBlueLabel, accent: 'blue' },
    { label: '日出时刻', angle: '0°', value: formatTime(almanac.sunrise), accent: 'sun' },
    { label: '晨间黄金时刻', angle: '-4° ~ +6°', value: almanac.morningGoldenLabel, accent: 'golden' },
    {
      label: '太阳中天（正午）',
      angle: `${almanac.noonAltitude.toFixed(1)}°`,
      value: formatTime(almanac.solarNoon),
      accent: 'sun',
    },
    { label: '傍晚黄金时刻', angle: '+6° ~ -4°', value: almanac.eveningGoldenLabel, accent: 'golden' },
    { label: '日落时刻', angle: '0°', value: formatTime(almanac.sunset), accent: 'sun' },
    { label: '傍晚蓝调时刻', angle: '-4° ~ -6°', value: almanac.eveningBlueLabel, accent: 'blue' },
    { label: '民用昏影终', angle: '-6°', value: formatTime(almanac.civilDusk), accent: 'blue' },
    { label: '航海昏影终', angle: '-12°', value: formatTime(almanac.nauticalDusk), accent: 'night' },
    { label: '天文昏影终', angle: '-18°', value: formatTime(almanac.astroDusk), accent: 'night' },
  ];

  const gcWindowText =
    almanac.galacticCenter.darkWindows.length > 0
      ? almanac.galacticCenter.darkWindows
          .map(
            (w) =>
              `${formatTime(w.start)} – ${formatTime(w.end)}`,
          )
          .join(' · ')
      : '今夜无暗夜高仰角窗口';

  return (
    <div className="space-y-5">
      {/* Header Row */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-[22px] font-medium tracking-[-0.02em] text-ink sm:text-[24px]">
            晨昏与蓝调时刻罗盘
          </h2>
          <p className="mt-1 text-[14px] text-ink-muted">
            本地星历引擎离线推算黄金时刻、蓝调时刻、月相与银河银心观测窗口，为风光与星空出行提前校准时间。
          </p>
        </div>

        <a
          href={observatoryHref}
          onClick={handleOpenObservatory}
          className="pill-cta-primary min-h-[40px] px-5 text-[13.5px]"
        >
          <Compass className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>在观星台打开今夜星空</span>
          <ArrowUpRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        </a>
      </div>

      {/* Location Presets + Manual Coords + Date Bar */}
      <section
        aria-label="地点与日期设置"
        className="rounded-[20px] border border-hairline bg-surface p-4 sm:p-5"
      >
        <div className="flex flex-wrap items-center gap-2">
          {LOCATION_PRESETS.map((preset) => {
            const active = selectedPresetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                aria-pressed={active}
                onClick={() => selectPreset(preset)}
                className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-full border px-3 py-1 text-[13px] transition-colors ${
                  active
                    ? 'border-accent/55 bg-paper font-medium text-ink'
                    : 'border-hairline bg-paper/55 text-ink-muted hover:border-hairline-strong hover:text-ink'
                }`}
              >
                <span>{preset.name}</span>
              </button>
            );
          })}
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 border-t border-hairline pt-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
          {/* Manual Lat / Lng */}
          <div className="grid min-w-0 grid-cols-2 gap-2.5">
            <label className="block min-w-0">
              <span className="mb-1 block text-[12px] text-ink-muted">纬度 (°N / -°S)</span>
              <input
                type="number"
                step="0.0001"
                min={-89.9}
                max={89.9}
                value={latInput}
                onChange={(e) => handleLatChange(e.target.value)}
                className="tabular-nums-mono w-full min-w-0 rounded-[12px] border border-hairline bg-paper px-3 py-2 text-[13.5px] text-ink focus:border-accent focus:outline-none"
              />
            </label>
            <label className="block min-w-0">
              <span className="mb-1 block text-[12px] text-ink-muted">经度 (°E / -°W)</span>
              <input
                type="number"
                step="0.0001"
                min={-180}
                max={180}
                value={lngInput}
                onChange={(e) => handleLngChange(e.target.value)}
                className="tabular-nums-mono w-full min-w-0 rounded-[12px] border border-hairline bg-paper px-3 py-2 text-[13.5px] text-ink focus:border-accent focus:outline-none"
              />
            </label>
          </div>

          {/* Date Picker + Day Stepping + Manual Timezone Selector */}
          <div className="min-w-0">
            <div className="mb-1 flex items-center justify-between gap-2 text-[12px] text-ink-muted">
              <span>推算日期与时区</span>
              <select
                aria-label="选择当地时间时区"
                value={tzOffsetMin}
                onChange={(e) => {
                  setTzOffsetMin(Number(e.target.value));
                  setManualTzLocked(true);
                }}
                className="tabular-nums-mono rounded-[8px] border border-hairline bg-paper px-2 py-0.5 text-[11.5px] text-ink"
              >
                {Array.from({ length: 27 }, (_, idx) => (idx - 12) * 60).map((offset) => (
                  <option key={offset} value={offset}>
                    {formatUtcOffsetLabel(offset)}
                    {offset === 480 ? ' (北京)' : offset === 0 ? ' (UTC)' : ''}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                aria-label="前一天"
                onClick={() => setDateYmd((d) => shiftYmd(d, -1))}
                className="inline-flex h-[38px] w-[36px] shrink-0 items-center justify-center rounded-[12px] border border-hairline bg-paper text-ink-muted transition-colors hover:border-hairline-strong hover:text-ink"
              >
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              </button>
              <div className="relative min-w-0 flex-1">
                <Calendar
                  className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted"
                  aria-hidden="true"
                />
                <input
                  type="date"
                  aria-label="选择推算日期"
                  value={dateYmd}
                  onChange={(e) => {
                    if (e.target.value) setDateYmd(e.target.value);
                  }}
                  className="tabular-nums-mono h-[38px] w-full rounded-[12px] border border-hairline bg-paper py-1.5 pr-2.5 pl-8 text-[13.5px] text-ink focus:border-accent focus:outline-none"
                />
              </div>
              <button
                type="button"
                aria-label="后一天"
                onClick={() => setDateYmd((d) => shiftYmd(d, 1))}
                className="inline-flex h-[38px] w-[36px] shrink-0 items-center justify-center rounded-[12px] border border-hairline bg-paper text-ink-muted transition-colors hover:border-hairline-strong hover:text-ink"
              >
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => setDateYmd(formatTodayYmd(tzOffsetMin))}
                className="h-[38px] shrink-0 rounded-[12px] border border-hairline bg-paper px-3 text-[12.5px] text-ink transition-colors hover:border-hairline-strong hover:bg-surface-hover"
              >
                今天
              </button>
            </div>
          </div>

          {/* Geolocation CTA */}
          <div className="flex items-end">
            <button
              type="button"
              onClick={handleLocateCurrent}
              disabled={geoStatus === 'locating'}
              className="inline-flex h-[38px] w-full items-center justify-center gap-1.5 rounded-[12px] border border-hairline-strong bg-paper px-4 text-[13px] font-medium text-ink transition-colors hover:bg-surface-hover disabled:opacity-60 md:w-auto"
            >
              <LocateFixed className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
              <span>{geoStatus === 'locating' ? '定位中…' : '定位当前城市'}</span>
            </button>
          </div>
        </div>

        {geoMessage && (
          <p
            className={`mt-2.5 mb-0 text-[12.5px] ${
              geoStatus === 'error' ? 'text-postmark' : 'text-ink-muted'
            }`}
          >
            {geoMessage}
          </p>
        )}
      </section>

      <ShootPlanner lat={lat} lng={lng} tz={tzOffsetMin} date={dateYmd} event={queryInit.event} eventTime={queryInit.eventTime} />

      {/* Main Split: 24-Hour Circular SVG Twilight Dial + Tabular Schedule */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,410px)_minmax(0,1fr)]">
        {/* Left Column: Editorial 24h Circular SVG Twilight Dial + Lunar & Galactic Cards */}
        <div className="space-y-5">
          <section
            aria-label="二十四小时晨昏光影罗盘"
            className="rounded-[20px] border border-hairline bg-paper p-5"
          >
            <div className="flex items-center justify-between gap-2 text-[12.5px] text-ink-muted">
              <span className="inline-flex items-center gap-1.5 text-ink">
                <MapPin className="h-3.5 w-3.5 text-postmark" aria-hidden="true" />
                <strong className="font-medium">{placeName}</strong>
              </span>
              <span className="tabular-nums-mono">
                {lat >= 0 ? `${lat.toFixed(2)}°N` : `${Math.abs(lat).toFixed(2)}°S`},{' '}
                {lng >= 0 ? `${lng.toFixed(2)}°E` : `${Math.abs(lng).toFixed(2)}°W`}
              </span>
            </div>

            {/* 24-Hour Circular SVG Twilight Dial */}
            <div className="mx-auto mt-3 w-full max-w-[336px]">
              <svg
                viewBox={`0 0 ${DIAL_SIZE} ${DIAL_SIZE}`}
                className="h-auto w-full"
                role="img"
                aria-label={`${placeName} ${dateYmd} 二十四小时晨昏时刻罗盘`}
              >
                {/* Subtle outer compass ring */}
                <circle
                  cx={DIAL_CX}
                  cy={DIAL_CY}
                  r={DIAL_OUTER_R + 14}
                  fill="none"
                  stroke="var(--color-hairline)"
                  strokeWidth={1}
                />

                {/* Inner hairline reticle */}
                <circle
                  cx={DIAL_CX}
                  cy={DIAL_CY}
                  r={DIAL_GC_R - 12}
                  fill="none"
                  stroke="var(--color-hairline)"
                  strokeWidth={1}
                  strokeDasharray="2 4"
                />
                <line
                  x1={DIAL_CX - (DIAL_GC_R - 12)}
                  y1={DIAL_CY}
                  x2={DIAL_CX + (DIAL_GC_R - 12)}
                  y2={DIAL_CY}
                  stroke="var(--color-hairline)"
                  strokeWidth={0.75}
                />
                <line
                  x1={DIAL_CX}
                  y1={DIAL_CY - (DIAL_GC_R - 12)}
                  x2={DIAL_CX}
                  y2={DIAL_CY + (DIAL_GC_R - 12)}
                  stroke="var(--color-hairline)"
                  strokeWidth={0.75}
                />

                {/* 24h Sky Phase Band Ring */}
                <g aria-hidden="true">
                  {almanac.dialSegments.length === 1 ? (
                    <circle
                      cx={DIAL_CX}
                      cy={DIAL_CY}
                      r={DIAL_OUTER_R}
                      fill="none"
                      stroke={SKY_BAND_COLORS[almanac.dialSegments[0]!.band]}
                      strokeWidth={18}
                    />
                  ) : (
                    almanac.dialSegments.map((seg, idx) => (
                      <path
                        key={`${seg.band}-${idx}`}
                        d={describeHourArc(
                          DIAL_CX,
                          DIAL_CY,
                          DIAL_OUTER_R,
                          seg.startHour,
                          Math.min(24, seg.endHour + 0.04),
                        )}
                        fill="none"
                        stroke={SKY_BAND_COLORS[seg.band]}
                        strokeWidth={18}
                        strokeLinecap="butt"
                      />
                    ))
                  )}
                </g>

                {/* Galactic Center Dark-Sky Visibility Inner Arc */}
                <g aria-hidden="true">
                  <circle
                    cx={DIAL_CX}
                    cy={DIAL_CY}
                    r={DIAL_GC_R}
                    fill="none"
                    stroke="var(--color-hairline)"
                    strokeWidth={4}
                    opacity={0.45}
                  />
                  {almanac.galacticCenter.dialArcs.map((arc, idx) => (
                    <path
                      key={`gc-${idx}`}
                      d={describeHourArc(DIAL_CX, DIAL_CY, DIAL_GC_R, arc.startHour, arc.endHour)}
                      fill="none"
                      stroke="var(--color-accent)"
                      strokeWidth={5}
                      strokeLinecap="round"
                    />
                  ))}
                </g>

                {/* 24h Clock Ticks & Labels (12 at top, 00 at bottom) */}
                <g aria-hidden="true">
                  {Array.from({ length: 24 }, (_, hour) => {
                    const isMajor = hour % 3 === 0;
                    const p1 = polarPoint(DIAL_CX, DIAL_CY, DIAL_OUTER_R + 10, hour);
                    const p2 = polarPoint(
                      DIAL_CX,
                      DIAL_CY,
                      DIAL_OUTER_R + (isMajor ? 16 : 13.5),
                      hour,
                    );
                    return (
                      <line
                        key={hour}
                        x1={p1.x.toFixed(2)}
                        y1={p1.y.toFixed(2)}
                        x2={p2.x.toFixed(2)}
                        y2={p2.y.toFixed(2)}
                        stroke={isMajor ? 'var(--color-ink-muted)' : 'var(--color-hairline-strong)'}
                        strokeWidth={isMajor ? 1.2 : 0.85}
                      />
                    );
                  })}

                  {DIAL_HOUR_MARKS.map((hour) => {
                    const pt = polarPoint(DIAL_CX, DIAL_CY, DIAL_LABEL_R + 6, hour);
                    return (
                      <text
                        key={`lbl-${hour}`}
                        x={pt.x.toFixed(1)}
                        y={pt.y.toFixed(1)}
                        textAnchor="middle"
                        dominantBaseline="central"
                        fill="var(--color-ink-muted)"
                        fontSize="10.5"
                        fontFamily="var(--font-mono)"
                      >
                        {String(hour).padStart(2, '0')}
                      </text>
                    );
                  })}
                </g>

                {/* Sunrise / Sunset / Solar Noon Pins */}
                {noonHour !== null && (() => {
                  const pt = polarPoint(DIAL_CX, DIAL_CY, DIAL_OUTER_R, noonHour);
                  return (
                    <circle
                      cx={pt.x.toFixed(2)}
                      cy={pt.y.toFixed(2)}
                      r={3.5}
                      fill="#faf8f4"
                      stroke="#9a5b42"
                      strokeWidth={1.6}
                    />
                  );
                })()}

                {sunriseHour !== null && (() => {
                  const pt = polarPoint(DIAL_CX, DIAL_CY, DIAL_OUTER_R, sunriseHour);
                  return (
                    <circle
                      cx={pt.x.toFixed(2)}
                      cy={pt.y.toFixed(2)}
                      r={4.2}
                      fill="#f4c27a"
                      stroke="#1f1f1f"
                      strokeWidth={1.4}
                    />
                  );
                })()}

                {sunsetHour !== null && (() => {
                  const pt = polarPoint(DIAL_CX, DIAL_CY, DIAL_OUTER_R, sunsetHour);
                  return (
                    <circle
                      cx={pt.x.toFixed(2)}
                      cy={pt.y.toFixed(2)}
                      r={4.2}
                      fill="#c2744e"
                      stroke="#1f1f1f"
                      strokeWidth={1.4}
                    />
                  );
                })()}

                {/* Current Local Time Needle */}
                <g aria-hidden="true">
                  <line
                    x1={needleTail.x.toFixed(2)}
                    y1={needleTail.y.toFixed(2)}
                    x2={needleTip.x.toFixed(2)}
                    y2={needleTip.y.toFixed(2)}
                    stroke="var(--color-postmark)"
                    strokeWidth={1.6}
                    strokeLinecap="round"
                    opacity={isTodaySelected ? 0.95 : 0.45}
                  />
                  <circle
                    cx={needleTip.x.toFixed(2)}
                    cy={needleTip.y.toFixed(2)}
                    r={3.2}
                    fill="var(--color-postmark)"
                    opacity={isTodaySelected ? 1 : 0.55}
                  />
                  <circle
                    cx={DIAL_CX}
                    cy={DIAL_CY}
                    r={3}
                    fill="var(--color-paper)"
                    stroke="var(--color-postmark)"
                    strokeWidth={1.5}
                  />
                </g>

                {/* Center Editorial Readout */}
                <g textAnchor="middle">
                  <text
                    x={DIAL_CX}
                    y={DIAL_CY - 30}
                    fill="var(--color-ink-muted)"
                    fontSize="11"
                    fontFamily="var(--font-sans)"
                  >
                    昼长
                  </text>
                  <text
                    x={DIAL_CX}
                    y={DIAL_CY - 10}
                    fill="var(--color-ink)"
                    fontSize="18"
                    fontWeight="500"
                    fontFamily="var(--font-mono)"
                  >
                    {almanac.daylightLabel}
                  </text>
                  <text
                    x={DIAL_CX}
                    y={DIAL_CY + 24}
                    fill="var(--color-ink-muted)"
                    fontSize="11"
                    fontFamily="var(--font-sans)"
                  >
                    正午仰角{' '}
                    <tspan fontFamily="var(--font-mono)" fill="var(--color-ink)">
                      {almanac.noonAltitude.toFixed(1)}°
                    </tspan>
                  </text>
                  <text
                    x={DIAL_CX}
                    y={DIAL_CY + 44}
                    fill="var(--color-postmark)"
                    fontSize="10.5"
                    fontFamily="var(--font-mono)"
                  >
                    此刻 {nowClockStr}
                  </text>
                </g>
              </svg>
            </div>

            {/* Compact Dial Legend */}
            <div className="mt-2 flex flex-wrap items-center justify-center gap-x-3.5 gap-y-1.5 border-t border-hairline pt-3 text-[11.5px] text-ink-muted">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: SKY_BAND_COLORS.night }} />
                <span>深暗夜空</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: SKY_BAND_COLORS.nautical }} />
                <span>天文/航海昏影</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: SKY_BAND_COLORS.blue }} />
                <span>蓝调时刻</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: SKY_BAND_COLORS.goldenHigh }} />
                <span>黄金时刻</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: SKY_BAND_COLORS.daylight }} />
                <span>日间</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-4 rounded-full bg-accent" />
                <span>银心窗口</span>
              </span>
            </div>
          </section>

          {/* Lunar Phase & Galactic Center Cards */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-1">
            {/* Moon Card */}
            <section
              aria-label="月相与月出月落"
              className="rounded-[18px] border border-hairline bg-surface p-4"
            >
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <svg
                    viewBox="0 0 40 40"
                    className="h-10 w-10 shrink-0"
                    role="img"
                    aria-label={`${almanac.moon.phaseName}，照度 ${almanac.moon.illuminationPercent}%`}
                  >
                    <circle
                      cx={20}
                      cy={20}
                      r={15}
                      fill="#181c24"
                      stroke="var(--color-hairline-strong)"
                      strokeWidth={1.2}
                    />
                    {moonLitPath && <path d={moonLitPath} fill="#ede6d2" />}
                  </svg>
                  <div>
                    <div className="flex items-center gap-2">
                      <Moon className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                      <h3 className="m-0 text-[15px] font-medium text-ink">
                        {almanac.moon.phaseName}
                      </h3>
                    </div>
                    <p className="mt-0.5 mb-0 text-[12.5px] text-ink-muted">
                      月面照度{' '}
                      <span className="tabular-nums-mono font-medium text-ink">
                        {almanac.moon.illuminationPercent}%
                      </span>
                    </p>
                  </div>
                </div>

                <div className="space-y-1 text-right text-[12.5px]">
                  <div className="text-ink-muted">
                    月出{' '}
                    <span className="tabular-nums-mono font-medium text-ink">
                      {almanac.moon.moonrise
                        ? formatClockInOffset(almanac.moon.moonrise, tzOffsetMin)
                        : '当日无'}
                    </span>
                  </div>
                  <div className="text-ink-muted">
                    月落{' '}
                    <span className="tabular-nums-mono font-medium text-ink">
                      {almanac.moon.moonset
                        ? formatClockInOffset(almanac.moon.moonset, tzOffsetMin)
                        : '当日无'}
                    </span>
                  </div>
                </div>
              </div>
            </section>

            {/* Galactic Center Card */}
            <section
              aria-label="银河银心可见窗口"
              className="rounded-[18px] border border-hairline bg-surface p-4"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Orbit className="h-4 w-4 text-accent" aria-hidden="true" />
                  <h3 className="m-0 text-[15px] font-medium text-ink">银河银心窗口</h3>
                </div>
                <span className="tabular-nums-mono text-[11.5px] text-ink-muted">
                  仰角 &gt; 10° · 深暗夜空
                </span>
              </div>
              <p className="tabular-nums-mono mt-2 mb-0 text-[15px] font-medium text-ink">
                {gcWindowText}
              </p>
              <p className="mt-1.5 mb-0 text-[12.5px] leading-[1.55] text-ink-muted">
                {almanac.galacticCenter.note}
              </p>
            </section>
          </div>
        </div>

        {/* Right Column: Photography Windows + Full Tabular Schedule Table */}
        <div className="space-y-5">
          {/* Morning & Evening Photography Highlight Strip */}
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div className="rounded-[18px] border border-hairline bg-paper p-4">
              <div className="flex items-center gap-2 text-[13px] font-medium text-ink">
                <Sunrise className="h-4 w-4 text-postmark" aria-hidden="true" />
                <span>晨间摄影光窗</span>
              </div>
              <dl className="mt-3 space-y-2 text-[13px]">
                <div className="flex items-baseline justify-between gap-2">
                  <dt className="text-ink-muted">蓝调时刻 (-6° ~ -4°)</dt>
                  <dd className="tabular-nums-mono m-0 font-medium text-accent">
                    {almanac.morningBlueLabel}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-2">
                  <dt className="text-ink-muted">黄金时刻 (-4° ~ +6°)</dt>
                  <dd className="tabular-nums-mono m-0 font-medium text-postmark">
                    {almanac.morningGoldenLabel}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-2 border-t border-hairline pt-2">
                  <dt className="text-ink-muted">日出</dt>
                  <dd className="tabular-nums-mono m-0 font-medium text-ink">
                    {formatTime(almanac.sunrise)}
                  </dd>
                </div>
              </dl>
            </div>

            <div className="rounded-[18px] border border-hairline bg-paper p-4">
              <div className="flex items-center gap-2 text-[13px] font-medium text-ink">
                <Sunset className="h-4 w-4 text-postmark" aria-hidden="true" />
                <span>傍晚摄影光窗</span>
              </div>
              <dl className="mt-3 space-y-2 text-[13px]">
                <div className="flex items-baseline justify-between gap-2">
                  <dt className="text-ink-muted">黄金时刻 (+6° ~ -4°)</dt>
                  <dd className="tabular-nums-mono m-0 font-medium text-postmark">
                    {almanac.eveningGoldenLabel}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-2">
                  <dt className="text-ink-muted">蓝调时刻 (-4° ~ -6°)</dt>
                  <dd className="tabular-nums-mono m-0 font-medium text-accent">
                    {almanac.eveningBlueLabel}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-2 border-t border-hairline pt-2">
                  <dt className="text-ink-muted">日落</dt>
                  <dd className="tabular-nums-mono m-0 font-medium text-ink">
                    {formatTime(almanac.sunset)}
                  </dd>
                </div>
              </dl>
            </div>
          </div>

          {/* Complete Tabular-Nums Schedule Table */}
          <section
            aria-label="完整晨昏时刻表"
            className="overflow-hidden rounded-[20px] border border-hairline bg-surface"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline bg-paper px-5 py-3.5">
              <div className="flex items-center gap-2">
                <Sun className="h-4 w-4 text-ink-muted" aria-hidden="true" />
                <h3 className="m-0 text-[15px] font-medium text-ink">全天晨昏时刻表</h3>
              </div>
              <span className="tabular-nums-mono text-[12px] text-ink-muted">
                {dateYmd} · {formatUtcOffsetLabel(tzOffsetMin)}
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-[13.5px]">
                <thead>
                  <tr className="border-b border-hairline text-[12px] text-ink-muted">
                    <th scope="col" className="px-3.5 py-2.5 font-normal sm:px-5">
                      阶段
                    </th>
                    <th scope="col" className="px-2 py-2.5 font-normal sm:px-3">
                      太阳高度角
                    </th>
                    <th scope="col" className="px-3.5 py-2.5 text-right font-normal sm:px-5">
                      当地时间
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {scheduleRows.map((row) => {
                    const dotColor =
                      row.accent === 'blue'
                        ? SKY_BAND_COLORS.blue
                        : row.accent === 'golden'
                          ? SKY_BAND_COLORS.goldenHigh
                          : row.accent === 'sun'
                            ? SKY_BAND_COLORS.goldenLow
                            : SKY_BAND_COLORS.nautical;
                    return (
                      <tr
                        key={row.label}
                        className="border-b border-hairline last:border-b-0 hover:bg-paper/60"
                      >
                        <td className="px-3.5 py-2.5 text-ink sm:px-5">
                          <span className="inline-flex items-center gap-2">
                            <span
                              aria-hidden="true"
                              className="h-2 w-2 shrink-0 rounded-full"
                              style={{ backgroundColor: dotColor }}
                            />
                            <span>{row.label}</span>
                          </span>
                        </td>
                        <td className="tabular-nums-mono px-2 py-2.5 text-[12.5px] text-ink-muted sm:px-3">
                          {row.angle}
                        </td>
                        <td className="tabular-nums-mono px-3.5 py-2.5 text-right font-medium text-ink sm:px-5">
                          {row.value}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Bottom Observatory Handoff Strip */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-hairline bg-paper px-5 py-3.5 text-[13px]">
              <span className="text-ink-muted">
                推荐观星入场时刻：
                <strong className="tabular-nums-mono ml-1 font-medium text-ink">
                  {almanac.observatoryTimeLabel}
                </strong>
              </span>
              <a
                href={observatoryHref}
                onClick={handleOpenObservatory}
                className="inline-flex items-center gap-1.5 font-medium text-accent no-underline hover:underline"
              >
                <span>带此坐标与时刻前往观星台</span>
                <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            </div>
          </section>

          {/* Polar Azimuth Ray Compass Rose (Sunrise / Sunset / Moonrise / Moonset / Galactic Core) */}
          <section
            aria-label="地平方位角射线罗盘"
            className="rounded-[20px] border border-hairline bg-paper p-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Compass className="h-4 w-4 text-accent" aria-hidden="true" />
                <h3 className="m-0 text-[15px] font-medium text-ink">
                  日出 / 日落 / 月出方位角射线图
                </h3>
              </div>
              <span className="tabular-nums-mono text-[11.5px] text-ink-muted">
                0° 正北 · 90° 正东 · 180° 正南 · 270° 正西
              </span>
            </div>

            <div className="mt-4 grid grid-cols-1 items-center gap-4 sm:grid-cols-[200px_1fr]">
              <svg
                viewBox="0 0 220 220"
                className="mx-auto h-auto w-full max-w-[200px]"
                role="img"
                aria-label="日出日落月出银心方位角罗盘"
              >
                <circle cx={110} cy={110} r={84} fill="none" stroke="var(--color-hairline-strong)" strokeWidth={1} />
                <circle cx={110} cy={110} r={54} fill="none" stroke="var(--color-hairline)" strokeDasharray="2 4" strokeWidth={1} />
                <line x1={110} y1={22} x2={110} y2={198} stroke="var(--color-hairline)" strokeWidth={0.8} />
                <line x1={22} y1={110} x2={198} y2={110} stroke="var(--color-hairline)" strokeWidth={0.8} />
                <text x={110} y={14} textAnchor="middle" fill="var(--color-ink-muted)" fontSize={11}>N 0°</text>
                <text x={206} y={114} textAnchor="middle" fill="var(--color-ink-muted)" fontSize={11}>E</text>
                <text x={110} y={214} textAnchor="middle" fill="var(--color-ink-muted)" fontSize={11}>S</text>
                <text x={14} y={114} textAnchor="middle" fill="var(--color-ink-muted)" fontSize={11}>W</text>
                {(
                  [
                    { label: '日出', az: almanac.sunriseAzimuth, color: '#dea55c', len: 82, dashed: false },
                    { label: '日落', az: almanac.sunsetAzimuth, color: '#c2744e', len: 82, dashed: false },
                    { label: '月出', az: almanac.moon.moonriseAzimuth, color: '#7fa8e8', len: 70, dashed: true },
                    { label: '月落', az: almanac.moon.moonsetAzimuth, color: '#8e96a8', len: 70, dashed: true },
                    { label: '银心', az: almanac.galacticCenter.peakAzimuth, color: '#6b9be0', len: 76, dashed: false },
                  ] satisfies Array<{ label: string; az: number | null; color: string; len: number; dashed: boolean }>
                )
                  .filter((ray): ray is { label: string; az: number; color: string; len: number; dashed: boolean } => ray.az !== null)
                  .map((ray) => {
                    const rad = ((ray.az - 90) * Math.PI) / 180;
                    const x2 = 110 + Math.cos(rad) * ray.len;
                    const y2 = 110 + Math.sin(rad) * ray.len;
                    return (
                      <g key={ray.label}>
                        <line
                          x1={110}
                          y1={110}
                          x2={x2.toFixed(1)}
                          y2={y2.toFixed(1)}
                          stroke={ray.color}
                          strokeWidth={2.2}
                          strokeDasharray={ray.dashed ? '4 3' : undefined}
                          strokeLinecap="round"
                        />
                        <circle cx={x2.toFixed(1)} cy={y2.toFixed(1)} r={4} fill={ray.color} />
                      </g>
                    );
                  })}
                <circle cx={110} cy={110} r={3.5} fill="var(--color-ink)" />
              </svg>

              <dl className="tabular-nums-mono m-0 space-y-2 text-[12.5px]">
                <div className="flex items-center justify-between gap-2 rounded-[10px] border border-hairline bg-surface px-3 py-1.5">
                  <dt className="flex items-center gap-1.5 text-ink-muted">
                    <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: '#dea55c' }} />
                    日出方位
                  </dt>
                  <dd className="m-0 font-medium text-ink">
                    {almanac.sunriseAzimuth !== null
                      ? `${almanac.sunriseAzimuth.toFixed(1)}° (${azimuthToCompass(almanac.sunriseAzimuth)})`
                      : '—'}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2 rounded-[10px] border border-hairline bg-surface px-3 py-1.5">
                  <dt className="flex items-center gap-1.5 text-ink-muted">
                    <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: '#c2744e' }} />
                    日落方位
                  </dt>
                  <dd className="m-0 font-medium text-ink">
                    {almanac.sunsetAzimuth !== null
                      ? `${almanac.sunsetAzimuth.toFixed(1)}° (${azimuthToCompass(almanac.sunsetAzimuth)})`
                      : '—'}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2 rounded-[10px] border border-hairline bg-surface px-3 py-1.5">
                  <dt className="flex items-center gap-1.5 text-ink-muted">
                    <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: '#7fa8e8' }} />
                    月出 / 月落
                  </dt>
                  <dd className="m-0 font-medium text-ink">
                    {almanac.moon.moonriseAzimuth !== null
                      ? `${Math.round(almanac.moon.moonriseAzimuth)}°`
                      : '—'}{' '}
                    /{' '}
                    {almanac.moon.moonsetAzimuth !== null
                      ? `${Math.round(almanac.moon.moonsetAzimuth)}°`
                      : '—'}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2 rounded-[10px] border border-hairline bg-surface px-3 py-1.5">
                  <dt className="flex items-center gap-1.5 text-ink-muted">
                    <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: '#6b9be0' }} />
                    银心最高方位
                  </dt>
                  <dd className="m-0 font-medium text-ink">
                    {almanac.galacticCenter.peakAzimuth !== null
                      ? `${almanac.galacticCenter.peakAzimuth.toFixed(1)}° (${almanac.galacticCenter.peakDirection})`
                      : '—'}
                  </dd>
                </div>
              </dl>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
