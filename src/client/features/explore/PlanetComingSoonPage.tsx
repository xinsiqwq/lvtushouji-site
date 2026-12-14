import { useEffect, useMemo, useState, type MouseEvent } from 'react';
import {
  ApsisKind,
  Body,
  C_AUDAY,
  Ecliptic,
  Elongation,
  Equator,
  GeoVector,
  HelioVector,
  Illumination,
  KM_PER_AU,
  Observer,
  PlanetOrbitalPeriod,
  MakeTime,
  RotateVector,
  Rotation_EQJ_ECL,
  Search,
  SearchGlobalSolarEclipse,
  SearchLunarEclipse,
  SphereFromVector,
  SearchHourAngle,
  SearchMaxElongation,
  SearchPlanetApsis,
  SearchRelativeLongitude,
  SearchRiseSet,
} from 'astronomy-engine';
import { ArrowLeft, ArrowUpRight, Compass, Orbit } from 'lucide-react';
import { RadioTuner } from '../toolkit/AmbienceDock';
import { formatDay } from '../../../shared/dates';
import { CelestialFieldBackdrop } from '../../components/CelestialFieldBackdrop';
import { createCardPointerHandlers, createMagneticHandlers } from '../../lib/pointer-fx';
import { useRouter } from '../../lib/router';
import {
  findPlanetById,
  SOLAR_PLANETS,
  type PlanetId,
  type SolarPlanetSpec,
} from '../home/solar-planets';

type PlanetComingSoonPageProps = {
  slug: string;
};

const PLANET_BODY_MAP: Record<PlanetId, Body> = {
  mercury: Body.Mercury,
  venus: Body.Venus,
  earth: Body.Earth,
  mars: Body.Mars,
  jupiter: Body.Jupiter,
  saturn: Body.Saturn,
  uranus: Body.Uranus,
  neptune: Body.Neptune,
};

const ZODIAC_SIGNS = [
  { zh: '白羊宫', en: 'Aries' },
  { zh: '金牛宫', en: 'Taurus' },
  { zh: '双子宫', en: 'Gemini' },
  { zh: '巨蟹宫', en: 'Cancer' },
  { zh: '狮子宫', en: 'Leo' },
  { zh: '室女宫', en: 'Virgo' },
  { zh: '天秤宫', en: 'Libra' },
  { zh: '天蝎宫', en: 'Scorpio' },
  { zh: '人马宫', en: 'Sagittarius' },
  { zh: '摩羯宫', en: 'Capricorn' },
  { zh: '宝瓶宫', en: 'Aquarius' },
  { zh: '双鱼宫', en: 'Pisces' },
] as const;

type PlanetEditorialMeta = {
  badge: string;
  tagline: string;
  vignette: string;
  roadmap?: {
    phase: string;
    title: string;
    description: string;
  };
};

const PLANET_EDITORIAL: Record<PlanetId, PlanetEditorialMeta> = {
  uranus: {
    badge: '实时星历 · 在线观测活页',
    tagline: '侧卧前行的淡青色冰巨星',
    vignette:
      '天王星以 97.7° 的极端倾角近乎平躺着绕日运行，阳光与讯号穿越十余个天文单位抵达地球，需要两个多小时的静默跋涉。此页实时推算其当前地心距、单程光行时与黄道落座，作为太阳系外缘的一张常驻星历活页。',
  },
  mercury: {
    badge: '实时星历 · 水星已接入实用工具台',
    tagline: '紧贴太阳脉动的内轨信使',
    vignette:
      '水星以 88 天绕日一周的疾速穿行于晨昏地平线附近，是太阳系中轨道离心率最显著的大行星。对应站内「水星 · 实用工具台」已全面开放。',
  },
  mars: {
    badge: '实时星历 · 火星已接入游乐竞技场',
    tagline: '赤铁尘暴与峡谷纵横的外邻行星',
    vignette:
      '火星每两年多与地球迎来一次近距离冲日，其 25.2° 的自转倾角带来与地球相似的四季轮替。对应站内「火星 · 游乐竞技场」与「沙暴行动 v4.0」已全面开放。',
  },
  venus: {
    badge: '实时星历 · 金星已接入暗房影集',
    tagline: '晨昏最亮的云幕行星',
    vignette: '金星在浓密云层之下逆向自转，是夜空中仅次于月亮的明亮天体。',
  },
  earth: {
    badge: '实时星历 · 地球已接入旅图',
    tagline: '脚下所行之山海与坐标原点',
    vignette: '一切旅途轨迹与仰望星空的基准，均以此刻脚下的经纬坐标为原点。',
  },
  jupiter: {
    badge: '实时星历 · 木星已接入作品展柜',
    tagline: '太阳系最宏阔的气态巨行星',
    vignette: '木星拥有厚重条纹云带与四颗伽利略卫星，承载站内独立工程作品的长期展陈。',
  },
  saturn: {
    badge: '实时星历 · 土星已接入观星台',
    tagline: '冰晶星环环绕的夜空地标',
    vignette: '土星的宽阔光环与清晰倾角，让它成为每一次望远镜观测中最难忘的夜空坐标。',
  },
  neptune: {
    badge: '实时星历 · 海王星已接入文件密匣',
    tagline: '远在三十天文单位之外的深蓝边疆',
    vignette: '海王星静守在太阳系最外层轨道，单程光行时超过四小时，如同一座安静的远方密匣。',
  },
};

type LiveTelemetry = {
  isEarth: boolean;
  geoDistAu: number;
  geoDistMillionKm: number;
  lightSeconds: number;
  helioDistAu: number;
  helioDistMillionKm: number;
  raHours: number | null;
  decDeg: number | null;
  eclipticLon: number;
  eclipticLat: number;
  zodiac: { zh: string; en: string };
  magnitude: number | null;
  phasePct: number | null;
  orbitalPeriodDays: number;
};

type AlmanacEvents = {
  synodicLabel: string;
  synodicDate: string | null;
  synodicCountdownDays: number | null;
  apsisLabel: string;
  apsisDate: string | null;
  apsisDistAu: number | null;
  riseLabel: string;
  transitLabel: string;
  setLabel: string;
  elongationDeg: number | null;
};

type OrbitalNode = {
  id: PlanetId;
  nameZh: string;
  color: string;
  orbitPx: number;
  x: number;
  y: number;
  angleRad: number;
};

const LOG_ORBIT_PX: Record<PlanetId, number> = {
  mercury: 32,
  venus: 48,
  earth: 66,
  mars: 84,
  jupiter: 112,
  saturn: 136,
  uranus: 158,
  neptune: 178,
};

function formatLocalHHMM(date: Date | null): string {
  if (!date || !Number.isFinite(date.getTime())) return '—';
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function formatRa(hours: number): string {
  const normalized = ((hours % 24) + 24) % 24;
  const h = Math.floor(normalized);
  const remMin = (normalized - h) * 60;
  const m = Math.floor(remMin);
  const s = (remMin - m) * 60;
  return `${String(h).padStart(2, '0')}h ${String(m).padStart(2, '0')}m ${s.toFixed(1).padStart(4, '0')}s`;
}

function formatDec(deg: number): string {
  const sign = deg < 0 ? '−' : '+';
  const abs = Math.abs(deg);
  const d = Math.floor(abs);
  const remMin = (abs - d) * 60;
  const m = Math.floor(remMin);
  const s = Math.round((remMin - m) * 60);
  return `${sign}${String(d).padStart(2, '0')}° ${String(m).padStart(2, '0')}′ ${String(Math.min(59, s)).padStart(2, '0')}″`;
}

function formatLightTravelTime(totalSeconds: number): { primary: string; secondary: string } {
  if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) {
    return { primary: '0 分 00 秒', secondary: '观测基准点' };
  }
  const rounded = Math.round(totalSeconds);
  const totalMinutes = Math.floor(rounded / 60);
  const seconds = rounded % 60;
  const primary = `${totalMinutes} 分 ${String(seconds).padStart(2, '0')} 秒`;
  if (totalMinutes >= 60) {
    const hours = totalSeconds / 3600;
    return { primary, secondary: `约 ${hours.toFixed(2)} 光时` };
  }
  return { primary, secondary: `约 ${rounded} 光秒` };
}

function formatUtcTimestamp(date: Date): string {
  const y = date.getUTCFullYear();
  const mo = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  const h = String(date.getUTCHours()).padStart(2, '0');
  const mi = String(date.getUTCMinutes()).padStart(2, '0');
  const s = String(date.getUTCSeconds()).padStart(2, '0');
  return `${y}.${mo}.${d} ${h}:${mi}:${s} UTC`;
}

function computeLiveTelemetry(planet: SolarPlanetSpec, now: Date): LiveTelemetry {
  const body = PLANET_BODY_MAP[planet.id];
  const helioVec = HelioVector(body, now);
  const helioDistAu = helioVec.Length();
  const helioDistMillionKm = (helioDistAu * KM_PER_AU) / 1e6;
  const orbitalPeriodDays = PlanetOrbitalPeriod(body);

  if (body === Body.Earth) {
    const ecl = Ecliptic(helioVec);
    const elon = ((ecl.elon % 360) + 360) % 360;
    const zodiac = ZODIAC_SIGNS[Math.floor(elon / 30) % 12]!;
    return {
      isEarth: true,
      geoDistAu: 0,
      geoDistMillionKm: 0,
      lightSeconds: 0,
      helioDistAu,
      helioDistMillionKm,
      raHours: null,
      decDeg: null,
      eclipticLon: elon,
      eclipticLat: ecl.elat,
      zodiac,
      magnitude: null,
      phasePct: null,
      orbitalPeriodDays,
    };
  }

  const geoVec = GeoVector(body, now, true);
  const geoDistAu = geoVec.Length();
  const geoDistMillionKm = (geoDistAu * KM_PER_AU) / 1e6;
  const lightSeconds = (geoDistAu / C_AUDAY) * 86_400;

  const observer = new Observer(0, 0, 0);
  const eq = Equator(body, now, observer, false, true);
  const ecl = Ecliptic(geoVec);
  const elon = ((ecl.elon % 360) + 360) % 360;
  const zodiac = ZODIAC_SIGNS[Math.floor(elon / 30) % 12]!;
  const illum = Illumination(body, now);

  return {
    isEarth: false,
    geoDistAu,
    geoDistMillionKm,
    lightSeconds,
    helioDistAu,
    helioDistMillionKm,
    raHours: eq.ra,
    decDeg: eq.dec,
    eclipticLon: elon,
    eclipticLat: ecl.elat,
    zodiac,
    magnitude: illum.mag,
    phasePct: illum.phase_fraction * 100,
    orbitalPeriodDays,
  };
}

function computeAlmanacEvents(planet: SolarPlanetSpec, dayIso: string): AlmanacEvents {
  const body = PLANET_BODY_MAP[planet.id];
  const anchor = new Date(`${dayIso}T00:00:00Z`);
  const localDayStart = new Date();
  localDayStart.setHours(0, 0, 0, 0);
  const observer = new Observer(39.9042, 116.4074, 0);
  const isInferior = body === Body.Mercury || body === Body.Venus;
  let synodicDate: string | null = null;
  let synodicCountdownDays: number | null = null;
  let synodicLabel = body === Body.Earth ? '回归周期' : isInferior ? '下次最大距角' : '下次冲日';
  let apsisLabel = '下次拱点';
  let apsisDate: string | null = null;
  let apsisDistAu: number | null = null;
  let riseLabel = '—';
  let transitLabel = '—';
  let setLabel = '—';
  let elongationDeg: number | null = null;

  if (body !== Body.Earth) {
    try {
      const elong = Elongation(body, new Date());
      elongationDeg = elong.elongation;
    } catch {
      elongationDeg = null;
    }

    try {
      if (isInferior) {
        const maxElong = SearchMaxElongation(body, anchor);
        synodicDate = formatDay(maxElong.time.date.toISOString());
        synodicCountdownDays = Math.max(
          0,
          Math.ceil((maxElong.time.date.getTime() - Date.now()) / 86_400_000),
        );
        synodicLabel = maxElong.visibility === 'evening' ? '下次东大距' : '下次西大距';
      } else {
        const eventTime = SearchRelativeLongitude(body, 0, anchor);
        synodicDate = formatDay(eventTime.date.toISOString());
        synodicCountdownDays = Math.max(
          0,
          Math.ceil((eventTime.date.getTime() - Date.now()) / 86_400_000),
        );
      }
    } catch {
      synodicDate = null;
    }

    try {
      const rise = SearchRiseSet(body, observer, +1, localDayStart, 1);
      const set = SearchRiseSet(body, observer, -1, localDayStart, 1);
      const transit = SearchHourAngle(body, observer, 0, localDayStart, +1);
      riseLabel = formatLocalHHMM(rise?.date ?? null);
      transitLabel = formatLocalHHMM(transit?.time.date ?? null);
      setLabel = formatLocalHHMM(set?.date ?? null);
    } catch {
      // Polar or edge case fallback
    }
  }

  try {
    const apsis = SearchPlanetApsis(body, anchor);
    apsisLabel = apsis.kind === ApsisKind.Pericenter ? '下次近日点' : '下次远日点';
    apsisDate = formatDay(apsis.time.date.toISOString());
    apsisDistAu = apsis.dist_au;
  } catch {
    apsisDate = null;
  }

  return {
    synodicLabel,
    synodicDate,
    synodicCountdownDays,
    apsisLabel,
    apsisDate,
    apsisDistAu,
    riseLabel,
    transitLabel,
    setLabel,
    elongationDeg,
  };
}

function computeSolarOrbitalNodes(date: Date): OrbitalNode[] {
  const cx = 200;
  const cy = 200;
  return SOLAR_PLANETS.map((p) => {
    const body = PLANET_BODY_MAP[p.id];
    const v = HelioVector(body, date);
    const angleRad = Math.atan2(v.y, v.x);
    const r = LOG_ORBIT_PX[p.id];
    return {
      id: p.id,
      nameZh: p.nameZh,
      color: p.warpTint,
      orbitPx: r,
      x: cx + Math.cos(angleRad) * r,
      y: cy - Math.sin(angleRad) * r,
      angleRad,
    };
  });
}

type EventKind = '冲日' | '大距' | '日食' | '月食' | '流星雨';
type SkyEvent = { date: Date; title: string; kind: EventKind; target?: Body };

// Peak solar longitudes (J2000) from IMO, Meteor Shower Calendar, table 5.
// https://www.imo.net/files/meteor-shower/cal2026.pdf#page=25
const SHOWERS = [
  { name: '象限仪座', longitude: 283.15, month: 1 },
  { name: '英仙座', longitude: 140, month: 8 },
  { name: '双子座', longitude: 262.2, month: 12 },
];

function annualEvents(year: number): SkyEvent[] {
  const events: SkyEvent[] = [];
  const start = new Date(Date.UTC(year, 0, 1, -8));
  const end = new Date(Date.UTC(year + 1, 0, 1, -8));
  function collect(findNext: (date: Date) => SkyEvent) {
    let cursor = start;
    while (cursor < end) {
      const event = findNext(cursor);
      if (event.date < cursor || event.date >= end) break;
      events.push(event);
      cursor = new Date(event.date.getTime() + 86_400_000);
    }
  }
  for (const planet of SOLAR_PLANETS) {
    const body = PLANET_BODY_MAP[planet.id];
    if (body === Body.Earth) continue;
    if (body === Body.Venus || body === Body.Mercury) {
      collect((from) => {
        const result = SearchMaxElongation(body, from);
        const side = result.visibility === 'evening' ? '东' : '西';
        return { date: result.time.date, kind: '大距', target: body,
          title: `${planet.nameZh}${side}大距 · ${result.elongation.toFixed(1)}°` };
      });
    } else {
      collect((from) => ({
        date: SearchRelativeLongitude(body, 0, from).date,
        kind: '冲日', target: body, title: planet.nameZh + '冲日',
      }));
    }
  }
  collect((from) => {
    const result = SearchGlobalSolarEclipse(from);
    const title = result.kind === 'total' ? '日全食' : result.kind === 'annular' ? '日环食' : '日偏食';
    return { date: result.peak.date, title, kind: '日食', target: Body.Sun };
  });
  collect((from) => {
    const result = SearchLunarEclipse(from);
    const title = result.kind === 'total' ? '月全食' : result.kind === 'partial' ? '月偏食' : '半影月食';
    return { date: result.peak.date, title, kind: '月食', target: Body.Moon };
  });
  const rotation = Rotation_EQJ_ECL();
  for (const shower of SHOWERS) {
    const first = MakeTime(new Date(Date.UTC(year, shower.month - 1, 1)));
    const peak = Search((t) => {
      const sun = RotateVector(rotation, GeoVector(Body.Sun, t, true));
      return SphereFromVector(sun).lon - shower.longitude;
    }, first, first.AddDays(25));
    if (peak) events.push({ date: peak.date, title: shower.name + '流星雨 · 估计极大', kind: '流星雨' });
  }
  return events.sort((a, b) => a.date.getTime() - b.date.getTime());
}

function AstroCalendar({ link }: { link: (href: string) => (event: MouseEvent<HTMLAnchorElement>) => void }) {
  const current = new Date(Date.now() + 8 * 3600_000);
  const [year, setYear] = useState(current.getUTCFullYear());
  const [filter, setFilter] = useState('全部');
  const events = useMemo(() => annualEvents(year), [year]);
  const visible = events.filter((event) => filter === '全部' || event.kind === filter);
  return (
    <section aria-label="天象日历" data-testid="astro-calendar" className="mt-6 rounded-[24px] border border-hairline bg-surface p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="m-0 text-[21px] font-medium">天象日历</h2>
        <div className="flex flex-wrap gap-2 text-sm">
          <select aria-label="天象年份" value={year} onChange={(e) => setYear(Number(e.target.value))}
            className="min-h-10 rounded-xl border border-hairline bg-paper px-3">
            {Array.from({ length: 11 }, (_, i) => current.getUTCFullYear() + i - 5).map((y) => <option key={y} value={y}>{y} 年</option>)}
          </select>
          <select aria-label="天象类别" value={filter} onChange={(e) => setFilter(e.target.value)}
            className="min-h-10 rounded-xl border border-hairline bg-paper px-3">
            {['全部', '冲日', '大距', '日食', '月食', '流星雨'].map((kind) => <option key={kind}>{kind}</option>)}
          </select>
        </div>
      </div>
      <p className="my-3 text-[13px] leading-relaxed text-ink-muted">
        北京时间（UTC+8）· 本地推算全球天象时刻。日月食列出食甚，流星雨按太阳黄经估算，实际极大时间和各地可见性可能不同。
      </p>
      <ul className="m-0 max-h-[390px] list-none divide-y divide-hairline overflow-y-auto rounded-2xl border border-hairline bg-paper px-4">
        {visible.map((event) => {
          const localTime = event.date.getTime() + 8 * 3600_000;
          const stamp = new Date(localTime).toISOString().slice(0, 16);
          const time = stamp + ':00+08:00';
          const date = new Date(localTime - 12 * 3600_000).toISOString().slice(0, 10);
          const obs = new URLSearchParams({ time });
          if (event.target) obs.set('target', 'NAME ' + event.target);
          const obsHref = '/observatory?' + obs;
          const planHref = '/toolkit?' + new URLSearchParams({
            tool: 'twilight', date, event: event.title, eventTime: stamp.replace('T', ' ') + ' UTC+8',
          });
          return (
            <li key={event.title + stamp} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 text-[13px]">
              <time dateTime={time} className="tabular-nums-mono text-ink-muted">{stamp.slice(5).replace('T', ' ')}</time>
              <span className="mr-auto font-medium">{event.title}</span>
              <div className="flex flex-wrap gap-2">
                <a href={obsHref} onClick={link(obsHref)} data-testid="astro-observatory" className="pill-cta-secondary px-3">观星台</a>
                <a href={planHref} onClick={link(planHref)} data-testid="astro-twilight" className="pill-cta-secondary px-3">外拍计划</a>
              </div>
            </li>
          );
        })}
        {!visible.length && <li className="py-4 text-sm text-ink-muted">本年没有此类天象。</li>}
      </ul>
      <RadioTuner />
    </section>
  );
}

export default function PlanetComingSoonPage({ slug }: PlanetComingSoonPageProps) {
  const { navigate } = useRouter();
  const planet = findPlanetById(slug);
  const [now, setNow] = useState<Date>(() => new Date());

  const cardHandlers = createCardPointerHandlers();
  const magneticHandlers = createMagneticHandlers(4);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!document.hidden) {
        setNow(new Date());
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const dayIso = now.toISOString().slice(0, 10);

  const telemetry = useMemo(
    () => (planet ? computeLiveTelemetry(planet, now) : null),
    [planet, now],
  );

  const almanac = useMemo(
    () => (planet ? computeAlmanacEvents(planet, dayIso) : null),
    [planet, dayIso],
  );

  const orbitalNodes = useMemo(
    () => computeSolarOrbitalNodes(now),
    // Recompute SVG positions once per minute (minute bucket)
    [Math.floor(now.getTime() / 60_000)],
  );

  const handleSpaLink = (href: string) => (event: MouseEvent<HTMLAnchorElement>) => {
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
    navigate(href);
  };

  if (!planet || !telemetry) {
    return (
      <div className="relative flex min-h-[calc(100dvh_-_var(--nav-height))] items-center justify-center overflow-hidden px-4 py-12 sm:px-6">
        <CelestialFieldBackdrop variant="vault" />
        <div className="relative z-10 w-full max-w-[460px] rounded-[24px] border border-hairline bg-surface p-8 text-center">
          <h1 tabIndex={-1} className="display-h1 text-[28px] text-ink">
            未收录的轨道坐标
          </h1>
          <p className="mt-3 text-[14.5px] text-ink-muted">
            当前星历表仅收录太阳系八大行星，可以先回到太阳系首页或前往观星台。
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-3">
            <a href="/" onClick={handleSpaLink('/')} className="pill-cta-primary min-h-[40px] px-5 text-[13.5px]">
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              <span>返回太阳系</span>
            </a>
            <a href="/observatory" onClick={handleSpaLink('/observatory')} className="pill-cta-secondary min-h-[40px] px-5 text-[13.5px]">
              <span>前往观星台</span>
            </a>
          </div>
        </div>
      </div>
    );
  }

  const editorial = PLANET_EDITORIAL[planet.id];
  const axialTiltDeg = (planet.axialTilt * 180) / Math.PI;
  const inclinationDeg = (Math.abs(planet.orbitInclination) * 180) / Math.PI;
  const lightTravel = formatLightTravelTime(telemetry.lightSeconds);
  const orbitalYears = telemetry.orbitalPeriodDays / 365.256;
  const hasLivePortal = !planet.portal.placeholder && !planet.portal.href.startsWith('/explore/');

  return (
    <div className="relative min-h-[calc(100dvh_-_var(--nav-height))] overflow-x-clip">
      <CelestialFieldBackdrop variant="vault" />

      <div className="relative z-10 mx-auto max-w-[1040px] px-4 py-8 sm:px-6 sm:py-12">
        {/* Top Ephemeris Masthead */}
        <header className="flex flex-col gap-6 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex items-start gap-4 sm:gap-5">
            <div
              aria-hidden="true"
              className="mt-1 h-14 w-14 shrink-0 rounded-full border border-hairline shadow-md sm:h-16 sm:w-16"
              style={{
                background: `radial-gradient(circle at 34% 30%, ${planet.warpTint} 0%, color-mix(in srgb, ${planet.warpTint} 30%, #0b0c0e) 76%)`,
              }}
            />
            <div className="min-w-0">
              <div className="tabular-nums-mono text-[12px] tracking-[0.08em] text-ink-muted">
                {planet.nameEn} · 平均日距 {planet.auLabel} · J2000 实时星历
              </div>
              <h1 tabIndex={-1} className="display-h1 mt-1.5 text-[32px] text-ink sm:text-[42px]">
                {planet.nameZh}
              </h1>
              <p className="mt-1.5 mb-0 text-[14.5px] text-ink-muted">{editorial.tagline}</p>
            </div>
          </div>

          <div className="flex flex-col items-start gap-2 sm:items-end">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-hairline bg-surface px-3.5 py-1 text-[12.5px] font-medium text-accent">
              <Orbit className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{editorial.badge}</span>
            </span>
            <span className="tabular-nums-mono text-[12px] text-ink-muted">
              推算历元 {formatUtcTimestamp(now)}
            </span>
          </div>
        </header>

        {planet.id === 'uranus' && <AstroCalendar link={handleSpaLink} />}

        {/* Poetic Vignette Sheet */}
        <section
          aria-label="行星观测序言"
          className="mt-7 rounded-[24px] border border-hairline bg-paper px-6 py-5 sm:px-7 sm:py-6"
        >
          <p className="font-editorial-serif m-0 max-w-[780px] text-[15px] leading-[1.85] text-ink sm:text-[15.5px]">
            {editorial.vignette}
          </p>
        </section>

        {/* Interactive Top-Down Real-Time Solar System Orbital Diagram */}
        {(() => {
          const earthNode = orbitalNodes.find((n) => n.id === 'earth');
          const targetNode = orbitalNodes.find((n) => n.id === planet.id);
          const observatoryLockHref =
            planet.id === 'earth'
              ? '/observatory'
              : `/observatory?target=${encodeURIComponent(`NAME ${planet.nameEn}`)}`;
          return (
            <section
              aria-label="太阳系实时日心轨道俯视图"
              className="mt-6 grid grid-cols-1 gap-6 rounded-[28px] border border-hairline bg-surface p-5 sm:p-7 lg:grid-cols-[minmax(0,380px)_minmax(0,1fr)] lg:items-center"
            >
              <div className="deep-space mx-auto w-full max-w-[380px] overflow-hidden rounded-[22px] border border-hairline p-3">
                <svg
                  viewBox="0 0 400 400"
                  role="img"
                  aria-label={`太阳系八大行星实时轨道俯视图，当前高亮${planet.nameZh}`}
                  className="block h-auto w-full"
                >
                  <defs>
                    <radialGradient id="ephem-sun-glow">
                      <stop offset="0%" stopColor="#ffe7a8" stopOpacity="1" />
                      <stop offset="45%" stopColor="#f5b856" stopOpacity="0.65" />
                      <stop offset="100%" stopColor="#f5b856" stopOpacity="0" />
                    </radialGradient>
                  </defs>
                  {/* Concentric log-scaled orbits */}
                  {orbitalNodes.map((node) => {
                    const isFocus = node.id === planet.id;
                    return (
                      <circle
                        key={`orbit-${node.id}`}
                        cx={200}
                        cy={200}
                        r={node.orbitPx}
                        fill="none"
                        stroke={isFocus ? node.color : 'rgba(227,227,227,0.14)'}
                        strokeWidth={isFocus ? 1.5 : 0.85}
                        strokeDasharray={isFocus ? undefined : '2 4'}
                      />
                    );
                  })}

                  {/* Sun-Earth-Target geometry vectors */}
                  {earthNode && targetNode && planet.id !== 'earth' && (
                    <>
                      <line
                        x1={200}
                        y1={200}
                        x2={earthNode.x}
                        y2={earthNode.y}
                        stroke="rgba(79,146,242,0.45)"
                        strokeWidth="1"
                        strokeDasharray="3 3"
                      />
                      <line
                        x1={earthNode.x}
                        y1={earthNode.y}
                        x2={targetNode.x}
                        y2={targetNode.y}
                        stroke={targetNode.color}
                        strokeWidth="1.4"
                        strokeOpacity="0.85"
                      />
                    </>
                  )}

                  {/* Sun */}
                  <circle cx={200} cy={200} r={18} fill="url(#ephem-sun-glow)" />
                  <circle cx={200} cy={200} r={6} fill="#fff3c4" />

                  {/* Clickable planets */}
                  {orbitalNodes.map((node) => {
                    const isFocus = node.id === planet.id;
                    return (
                      <g
                        key={node.id}
                        onClick={() => navigate(`/explore/${node.id}`)}
                        className="cursor-pointer"
                      >
                        {isFocus && (
                          <circle
                            cx={node.x}
                            cy={node.y}
                            r={11}
                            fill="none"
                            stroke={node.color}
                            strokeWidth="1.2"
                            strokeOpacity="0.7"
                          />
                        )}
                        <circle
                          cx={node.x}
                          cy={node.y}
                          r={isFocus ? 5.5 : node.id === 'earth' ? 4.2 : 3.4}
                          fill={node.color}
                        />
                        <circle cx={node.x} cy={node.y} r={12} fill="transparent" />
                        {(isFocus || node.id === 'earth') && (
                          <text
                            x={node.x + (node.x > 200 ? 9 : -9)}
                            y={node.y + 4}
                            textAnchor={node.x > 200 ? 'start' : 'end'}
                            fill={isFocus ? '#f1f3f4' : '#8ab4f8'}
                            fontSize="11"
                          >
                            {node.nameZh}
                          </text>
                        )}
                        <title>{node.nameZh}（点击切换星历）</title>
                      </g>
                    );
                  })}
                </svg>
              </div>

              <div className="space-y-4">
                <div>
                  <h2 className="m-0 text-[18px] font-medium text-ink">
                    日心轨道几何 · 今夜观测窗口
                  </h2>
                  <p className="mt-1.5 mb-0 text-[13.5px] leading-relaxed text-ink-muted">
                    点击左侧俯视图任意行星可实时切换星历。连线示意此刻地球至{planet.nameZh}的光行路径与日地距角（对数比例轨道）。
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  <div className="rounded-[14px] border border-hairline bg-paper px-3.5 py-2.5">
                    <div className="text-[11.5px] text-ink-muted">今日升起</div>
                    <div className="tabular-nums-mono mt-0.5 text-[15px] font-medium text-ink">
                      {almanac?.riseLabel || '—'}
                    </div>
                  </div>
                  <div className="rounded-[14px] border border-hairline bg-paper px-3.5 py-2.5">
                    <div className="text-[11.5px] text-ink-muted">今日中天</div>
                    <div className="tabular-nums-mono mt-0.5 text-[15px] font-medium text-ink">
                      {almanac?.transitLabel || '—'}
                    </div>
                  </div>
                  <div className="rounded-[14px] border border-hairline bg-paper px-3.5 py-2.5">
                    <div className="text-[11.5px] text-ink-muted">今日落下</div>
                    <div className="tabular-nums-mono mt-0.5 text-[15px] font-medium text-ink">
                      {almanac?.setLabel || '—'}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-3 text-[12.5px] text-ink-muted">
                  {almanac?.elongationDeg !== null && almanac?.elongationDeg !== undefined && (
                    <span className="tabular-nums-mono rounded-full border border-hairline bg-paper px-3 py-1 text-ink">
                      当前距角 {almanac.elongationDeg.toFixed(1)}°
                    </span>
                  )}
                  {almanac?.synodicDate && almanac.synodicCountdownDays !== null && (
                    <span className="tabular-nums-mono rounded-full border border-hairline bg-paper px-3 py-1 text-postmark">
                      {almanac.synodicLabel} {almanac.synodicDate}（还有 {almanac.synodicCountdownDays} 天）
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  <a
                    href={observatoryLockHref}
                    onClick={handleSpaLink(observatoryLockHref)}
                    {...magneticHandlers}
                    className="pill-cta-primary min-h-[40px] px-5 text-[13.5px]"
                  >
                    <Compass className="h-4 w-4" aria-hidden="true" />
                    <span>
                      {planet.id === 'earth' ? '前往观星台' : `在观星台锁定${planet.nameZh}`}
                    </span>
                  </a>
                </div>
              </div>
            </section>
          );
        })()}

        {/* Live Telemetry Ephemeris Sheet */}
        <section
          aria-label="实时星历遥测数据"
          {...cardHandlers}
          className="interactive-card mt-6 rounded-[28px] border border-hairline bg-surface p-6 sm:p-8"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-hairline pb-4">
            <h2 className="m-0 text-[18px] font-medium text-ink">此刻星历观测读数</h2>
            <span className="tabular-nums-mono text-[12px] text-postmark">
              黄道落座 · {telemetry.zodiac.zh} ({telemetry.zodiac.en})
            </span>
          </div>

          {/* Primary 3-column Live Metrics */}
          <div className="mt-5 grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
            <div className="rounded-[18px] border border-hairline bg-paper px-4 py-4">
              <div className="text-[12px] text-ink-muted">实时地心距离</div>
              <div className="tabular-nums-mono mt-1.5 text-[21px] font-medium text-ink">
                {telemetry.isEarth ? '0.0000 AU' : `${telemetry.geoDistAu.toFixed(4)} AU`}
              </div>
              <div className="tabular-nums-mono mt-1 text-[12px] text-ink-muted">
                {telemetry.isEarth
                  ? '观测所在行星'
                  : `约 ${telemetry.geoDistMillionKm.toFixed(1)} 百万公里`}
              </div>
            </div>

            <div className="rounded-[18px] border border-hairline bg-paper px-4 py-4">
              <div className="text-[12px] text-ink-muted">单程光行时</div>
              <div className="tabular-nums-mono mt-1.5 text-[21px] font-medium text-ink">
                {lightTravel.primary}
              </div>
              <div className="tabular-nums-mono mt-1 text-[12px] text-ink-muted">
                {lightTravel.secondary}
              </div>
            </div>

            <div className="rounded-[18px] border border-hairline bg-paper px-4 py-4">
              <div className="text-[12px] text-ink-muted">实时日心距离</div>
              <div className="tabular-nums-mono mt-1.5 text-[21px] font-medium text-ink">
                {telemetry.helioDistAu.toFixed(4)} AU
              </div>
              <div className="tabular-nums-mono mt-1 text-[12px] text-ink-muted">
                约 {telemetry.helioDistMillionKm.toFixed(1)} 百万公里
              </div>
            </div>

            <div className="rounded-[18px] border border-hairline bg-paper px-4 py-4">
              <div className="text-[12px] text-ink-muted">赤经 / 赤纬（J2000）</div>
              <div className="tabular-nums-mono mt-1.5 text-[15px] font-medium text-ink">
                {telemetry.raHours !== null ? `RA ${formatRa(telemetry.raHours)}` : '地心基准'}
              </div>
              <div className="tabular-nums-mono mt-1 text-[13px] text-ink-muted">
                {telemetry.decDeg !== null ? `Dec ${formatDec(telemetry.decDeg)}` : '以太阳黄经计位'}
              </div>
            </div>

            <div className="rounded-[18px] border border-hairline bg-paper px-4 py-4">
              <div className="text-[12px] text-ink-muted">黄经 / 黄道带</div>
              <div className="tabular-nums-mono mt-1.5 text-[17px] font-medium text-ink">
                {telemetry.zodiac.zh} · {telemetry.eclipticLon.toFixed(2)}°
              </div>
              <div className="tabular-nums-mono mt-1 text-[12px] text-ink-muted">
                黄纬 {telemetry.eclipticLat >= 0 ? '+' : '−'}
                {Math.abs(telemetry.eclipticLat).toFixed(2)}° · {telemetry.zodiac.en}
              </div>
            </div>

            <div className="rounded-[18px] border border-hairline bg-paper px-4 py-4">
              <div className="text-[12px] text-ink-muted">
                {telemetry.isEarth ? '公转周期' : '视星等与相位'}
              </div>
              <div className="tabular-nums-mono mt-1.5 text-[17px] font-medium text-ink">
                {telemetry.magnitude !== null
                  ? `${telemetry.magnitude >= 0 ? '+' : ''}${telemetry.magnitude.toFixed(2)} mag`
                  : `${telemetry.orbitalPeriodDays.toFixed(1)} 天`}
              </div>
              <div className="tabular-nums-mono mt-1 text-[12px] text-ink-muted">
                {telemetry.phasePct !== null
                  ? `受照比例 ${telemetry.phasePct.toFixed(1)}%`
                  : '1.00 地球年'}
              </div>
            </div>
          </div>

          {/* Orbital Mechanics & Almanac Strip */}
          <div className="mt-5 grid grid-cols-1 gap-3 border-t border-hairline pt-5 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-[14px] border border-hairline bg-page/60 px-3.5 py-3">
              <div className="text-[11.5px] text-ink-muted">自转轴倾角</div>
              <div className="tabular-nums-mono mt-1 text-[14px] font-medium text-ink">
                {axialTiltDeg.toFixed(1)}°
              </div>
            </div>

            <div className="rounded-[14px] border border-hairline bg-page/60 px-3.5 py-3">
              <div className="text-[11.5px] text-ink-muted">轨道倾角（模型）</div>
              <div className="tabular-nums-mono mt-1 text-[14px] font-medium text-ink">
                {inclinationDeg.toFixed(2)}°
              </div>
            </div>

            <div className="rounded-[14px] border border-hairline bg-page/60 px-3.5 py-3">
              <div className="text-[11.5px] text-ink-muted">公转周期</div>
              <div className="tabular-nums-mono mt-1 text-[14px] font-medium text-ink">
                {orbitalYears >= 2
                  ? `${orbitalYears.toFixed(2)} 年`
                  : `${telemetry.orbitalPeriodDays.toFixed(1)} 天`}
              </div>
            </div>

            <div className="rounded-[14px] border border-hairline bg-page/60 px-3.5 py-3">
              <div className="text-[11.5px] text-ink-muted">
                {almanac?.synodicDate ? almanac.synodicLabel : almanac?.apsisLabel || '下次天象'}
              </div>
              <div className="tabular-nums-mono mt-1 text-[14px] font-medium text-ink">
                {almanac?.synodicDate || almanac?.apsisDate || '—'}
              </div>
            </div>
          </div>

          {almanac?.apsisDate && almanac.synodicDate && (
            <div className="tabular-nums-mono mt-3 text-[12px] text-ink-muted">
              {almanac.apsisLabel}：{almanac.apsisDate}
              {almanac.apsisDistAu !== null ? `（日距 ${almanac.apsisDistAu.toFixed(3)} AU）` : ''}
            </div>
          )}
        </section>

        {/* Roadmap Card for Mercury / Mars OR Live Destination Card for Active Planets */}
        {editorial.roadmap && (
          <section
            aria-label="空间建设规划"
            className="mt-6 rounded-[24px] border border-hairline bg-paper px-6 py-6 sm:px-7"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="m-0 text-[18px] font-medium text-ink">{editorial.roadmap.title}</h2>
              <span className="rounded-full border border-hairline bg-surface px-3 py-0.5 text-[12px] text-postmark">
                {editorial.roadmap.phase}
              </span>
            </div>
            <p className="font-editorial-serif mt-2.5 mb-0 max-w-[740px] text-[14.5px] leading-relaxed text-ink-muted">
              {editorial.roadmap.description}
            </p>
          </section>
        )}

        {hasLivePortal && (
          <section
            aria-label="已开放空间入口"
            className="mt-6 flex flex-col gap-4 rounded-[24px] border border-hairline bg-paper px-6 py-5 sm:flex-row sm:items-center sm:justify-between sm:px-7"
          >
            <div>
              <div className="text-[15.5px] font-medium text-ink">
                {planet.nameZh}已接入「{planet.portal.label}」
              </div>
              <p className="mt-1 mb-0 text-[13.5px] text-ink-muted">
                可直接前往对应站内空间继续浏览。
              </p>
            </div>
            <a
              href={planet.portal.href}
              onClick={handleSpaLink(planet.portal.href)}
              {...magneticHandlers}
              className="pill-cta-primary min-h-[40px] shrink-0 px-5 text-[13.5px]"
            >
              <span>前往{planet.portal.label}</span>
              <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
            </a>
          </section>
        )}

        {/* Quick Planet Switcher & Primary Navigation */}
        <div className="mt-8 flex flex-col gap-5 border-t border-hairline pt-6 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-2" role="navigation" aria-label="切换观测行星">
            {SOLAR_PLANETS.filter((p) => p.id !== 'earth').map((item) => {
              const active = item.id === planet.id;
              return (
                <a
                  key={item.id}
                  href={`/explore/${item.id}`}
                  onClick={handleSpaLink(`/explore/${item.id}`)}
                  aria-current={active ? 'page' : undefined}
                  className={[
                    'inline-flex min-h-[32px] items-center rounded-full border px-3 text-[12.5px] no-underline transition-colors',
                    active
                      ? 'border-transparent bg-cta-bg font-medium text-cta-text'
                      : 'border-hairline bg-surface text-ink-muted hover:border-hairline-strong hover:text-ink',
                  ].join(' ')}
                >
                  {item.nameZh}
                </a>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <a
              href="/observatory"
              onClick={handleSpaLink('/observatory')}
              className="pill-cta-secondary min-h-[38px] px-4 text-[13px]"
            >
              <Compass className="h-3.5 w-3.5" aria-hidden="true" />
              <span>前往观星台</span>
            </a>
            <a
              href="/"
              onClick={handleSpaLink('/')}
              {...magneticHandlers}
              className="pill-cta-primary min-h-[38px] px-4 text-[13px]"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>返回太阳系</span>
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}
