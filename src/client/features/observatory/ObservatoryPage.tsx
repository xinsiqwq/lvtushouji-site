import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Bookmark,
  Calendar,
  Check,
  Compass,
  ImageDown,
  Link2,
  MapPin,
  Minus,
  Orbit,
  Plus,
  RotateCcw,
  Search,
  Star,
  Sunset,
  Trash2,
  X,
} from 'lucide-react';
import { formatDay } from '../../../shared/dates';
import type {
  Library,
  Media,
  UserSkySpot,
  UserSkySpotsResponse,
} from '../../../shared/types';
import type { SkyObservationLogRecord } from '../../../shared/v70-contracts';
import { CelestialFieldBackdrop } from '../../components/CelestialFieldBackdrop';
import { isCoarsePointerDevice } from '../../components/canvas-compat';
import { copyTextSafe } from '../../components/clipboard-safe';
import { apiJson } from '../../lib/api';
import { useAuth } from '../../lib/auth-context';
import { fetchCachedJson } from '../../lib/data-cache';
import { logClientEvent } from '../../lib/logger';
import { useRouter } from '../../lib/router';
import {
  findSkyTargets,
  skyPositionLabel,
  skyTargets,
  validSkyPosition,
  type SkySettings,
  type SkyState,
  type SkyTarget,
} from '../../lib/sky';
import type { SkyAlmanac } from './sky-almanac';

const BrightStarChart = lazy(() => import('./BrightStarChart'));

type SkyAlmanacModule = typeof import('./sky-almanac');

interface SkyBookmark {
  id: string;
  journeyTitle: string;
  stopName: string;
  region: string;
  date: string;
  takenAt: string | null;
  lat: number;
  lng: number;
}

interface ParsedNightTime {
  baseNight: Date;
  eveningDate: string;
  sliderMinutes: number;
  exactIso: string | null;
  displayDay: string;
  displayClock: string | null;
}

const INITIAL_SETTINGS: SkySettings = {
  constellations: true,
  labels: true,
  grid: false,
  atmosphere: true,
  ground: true,
};

function isSkyState(value: unknown): value is SkyState {
  if (!value || typeof value !== 'object') return false;
  const s = value as SkyState;
  return (
    validSkyPosition(s.lat, s.lng) &&
    [s.yaw, s.pitch, s.fov].every(Number.isFinite) &&
    typeof s.date === 'string' &&
    Number.isFinite(Date.parse(s.date)) &&
    typeof s.ready === 'boolean'
  );
}

function formatLocalIsoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function addCalendarDays(ymd: string, deltaDays: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return ymd;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + deltaDays);
  return new Date(ms).toISOString().slice(0, 10);
}

function parseNightTimeSpec(rawTime: string): ParsedNightTime {
  const trimmed = rawTime.trim();
  const ymdOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (ymdOnly) {
    const year = Number(ymdOnly[1]);
    const month = Number(ymdOnly[2]);
    const day = Number(ymdOnly[3]);
    const nightStart = new Date(year, month - 1, day, 19, 0, 0, 0);
    if (Number.isFinite(nightStart.getTime())) {
      return {
        baseNight: nightStart,
        eveningDate: trimmed,
        sliderMinutes: 150, // 21:30 local default
        exactIso: null,
        displayDay: formatDay(trimmed),
        displayClock: null,
      };
    }
  }

  const parsedMs = trimmed ? Date.parse(trimmed) : NaN;
  const timeMatch = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(trimmed);
  const now = Number.isFinite(parsedMs) ? new Date(parsedMs) : new Date();

  if (Number.isFinite(parsedMs) && timeMatch) {
    const sourceDate = timeMatch[1]!;
    const [hhStr, mmStr] = timeMatch[2]!.split(':');
    const origH = Number(hhStr);
    const origM = Number(mmStr);
    const eveningDate = origH < 6 ? addCalendarDays(sourceDate, -1) : sourceDate;
    const minutesSince19 = (origH >= 6 ? origH - 19 : origH + 5) * 60 + origM;
    const exactEveningStartMs = parsedMs - minutesSince19 * 60_000;
    const nightStart = new Date(exactEveningStartMs);
    const clampedMin = Math.max(0, Math.min(540, Math.round(minutesSince19 / 5) * 5));
    return {
      baseNight: nightStart,
      eveningDate,
      sliderMinutes: clampedMin,
      exactIso: new Date(parsedMs).toISOString(),
      displayDay: formatDay(sourceDate),
      displayClock: timeMatch[2]!,
    };
  }

  // Anchor diurnal 19:00 -> 04:00 night base on local evening
  const nightStart = new Date(now.getTime());
  if (Number.isFinite(parsedMs)) {
    const h = nightStart.getHours();
    if (h < 6) {
      nightStart.setDate(nightStart.getDate() - 1);
    }
    nightStart.setHours(19, 0, 0, 0);
    const eveningDate = formatLocalIsoDate(nightStart);
    const diffMin = Math.round((now.getTime() - nightStart.getTime()) / 60_000);
    const clampedMin = Math.max(0, Math.min(540, Math.round(diffMin / 5) * 5));
    return {
      baseNight: nightStart,
      eveningDate,
      sliderMinutes: clampedMin,
      exactIso: new Date(parsedMs).toISOString(),
      displayDay: formatDay(formatLocalIsoDate(now)),
      displayClock: null,
    };
  }

  if (nightStart.getHours() < 6) {
    nightStart.setDate(nightStart.getDate() - 1);
  }
  nightStart.setHours(19, 0, 0, 0);
  const fallbackDay = formatLocalIsoDate(nightStart);
  return {
    baseNight: nightStart,
    eveningDate: fallbackDay,
    sliderMinutes: 150, // 21:30 default
    exactIso: null,
    displayDay: formatDay(fallbackDay),
    displayClock: null,
  };
}

function parseInitialParams(search: string): {
  lat: number;
  lng: number;
  place: string;
  planId: string;
  initialView: { yaw: number; pitch: number; fov: number } | null;
} & ParsedNightTime {
  const params = new URLSearchParams(search);
  const rawLat = params.get('lat');
  const rawLng = params.get('lng');
  const parsedLat = rawLat !== null ? Number(rawLat) : NaN;
  const parsedLng = rawLng !== null ? Number(rawLng) : NaN;
  const hasValidCoords =
    rawLat !== null &&
    rawLng !== null &&
    rawLat.trim() !== '' &&
    rawLng.trim() !== '' &&
    validSkyPosition(parsedLat, parsedLng);

  const parsedTime = parseNightTimeSpec(params.get('time') || params.get('date') || '');

  const rawAz = params.get('az');
  const rawAlt = params.get('alt');
  const rawFov = params.get('fov');
  const parsedAz = rawAz !== null && rawAz.trim() !== '' ? Number(rawAz) : NaN;
  const parsedAlt = rawAlt !== null && rawAlt.trim() !== '' ? Number(rawAlt) : NaN;
  const parsedFov = rawFov !== null && rawFov.trim() !== '' ? Number(rawFov) : NaN;
  const hasAzAlt =
    (Number.isFinite(parsedAz) && parsedAz >= -360 && parsedAz <= 360) ||
    (Number.isFinite(parsedAlt) && parsedAlt >= -90 && parsedAlt <= 90);
  const initialView = hasAzAlt
    ? {
        yaw: Number.isFinite(parsedAz) ? parsedAz : 180,
        pitch: Number.isFinite(parsedAlt) ? parsedAlt : 35,
        fov: Number.isFinite(parsedFov) && parsedFov >= 5 && parsedFov <= 150 ? parsedFov : 75,
      }
    : null;

  return {
    lat: hasValidCoords ? parsedLat : 39.9042,
    lng: hasValidCoords ? parsedLng : 116.4074,
    place: hasValidCoords ? params.get('place') || '旅图站点' : '北京参考位置',
    planId: params.get('planId')?.trim() || '',
    initialView,
    ...parsedTime,
  };
}

function formatDiurnalClock(minutesFrom19: number): string {
  const totalMinutes = (19 * 60 + minutesFrom19) % (24 * 60);
  const hh = Math.floor(totalMinutes / 60);
  const mm = totalMinutes % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export default function ObservatoryPage() {
  const { search } = useRouter();
  const { user, openAuthDialog } = useAuth();
  const initial = useMemo(() => parseInitialParams(search), [search]);

  const [position, setPosition] = useState({
    lat: initial.lat,
    lng: initial.lng,
    name: initial.place,
  });
  const [draftLat, setDraftLat] = useState(String(initial.lat));
  const [draftLng, setDraftLng] = useState(String(initial.lng));
  const [coordOpen, setCoordOpen] = useState(false);
  const [coordError, setCoordError] = useState('');

  const [baseNight, setBaseNight] = useState<Date>(initial.baseNight);
  const [eveningDate, setEveningDate] = useState<string>(initial.eveningDate);
  const [sliderMinutes, setSliderMinutes] = useState(initial.sliderMinutes);
  const [exactIsoOverride, setExactIsoOverride] = useState<string | null>(initial.exactIso);
  const [clockOverride, setClockOverride] = useState<string | null>(initial.displayClock);
  const [displayDayOverride, setDisplayDayOverride] = useState<string | null>(
    initial.displayClock ? initial.displayDay : null,
  );

  const [bookmarks, setBookmarks] = useState<SkyBookmark[]>([]);
  const [bookmarksOpen, setBookmarksOpen] = useState(false);
  const [skySpots, setSkySpots] = useState<UserSkySpot[]>([]);
  const [skySpotsOpen, setSkySpotsOpen] = useState(false);
  const [skySpotsLoading, setSkySpotsLoading] = useState(false);
  const [spotFormOpen, setSpotFormOpen] = useState(false);
  const [spotNameDraft, setSpotNameDraft] = useState('');
  const [spotNoteDraft, setSpotNoteDraft] = useState('');
  const [spotSaving, setSpotSaving] = useState(false);
  const [spotError, setSpotError] = useState('');
  const [deletingSpotId, setDeletingSpotId] = useState<string | null>(null);
  const [skyLogs, setSkyLogs] = useState<SkyObservationLogRecord[]>([]);
  const [skyLogsOpen, setSkyLogsOpen] = useState(false);
  const [skyLogsLoading, setSkyLogsLoading] = useState(false);
  const [logTargetDraft, setLogTargetDraft] = useState('');
  const [logSeeingDraft, setLogSeeingDraft] = useState(4);
  const [logNoteDraft, setLogNoteDraft] = useState('');
  const [logLinkedMediaIds, setLogLinkedMediaIds] = useState<string[]>([]);
  const [logSaving, setLogSaving] = useState(false);
  const [logError, setLogError] = useState('');
  const [deletingLogId, setDeletingLogId] = useState<string | null>(null);
  const [libraryPhotos, setLibraryPhotos] = useState<Media[]>([]);
  const [copiedSkyLink, setCopiedSkyLink] = useState(false);
  const [exportingPostcard, setExportingPostcard] = useState(false);
  const pendingSpotViewRef = useRef<{ yaw: number; pitch: number; fov: number } | null>(
    initial.initialView,
  );
  const queryTargetId = useMemo(
    () => new URLSearchParams(search).get('target')?.trim() || '',
    [search],
  );
  const appliedQueryTargetRef = useRef('');
  const [almanacMod, setAlmanacMod] = useState<SkyAlmanacModule | null>(null);

  useEffect(() => {
    let cancelled = false;
    void import('./sky-almanac')
      .then((mod) => {
        if (!cancelled) setAlmanacMod(mod);
      })
      .catch(() => {
        // Keep Observatory usable even if almanac module fails to load
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const activeDate = useMemo(
    () =>
      exactIsoOverride
        ? new Date(exactIsoOverride)
        : new Date(baseNight.getTime() + sliderMinutes * 60_000),
    [baseNight, exactIsoOverride, sliderMinutes],
  );

  const [useObserverTz, setUseObserverTz] = useState(true);
  const observerUtcOffset = useMemo(() => Math.round(position.lng / 15), [position.lng]);
  const activeUtcOffset = useObserverTz ? observerUtcOffset : undefined;

  const almanac = useMemo<SkyAlmanac | null>(
    () =>
      almanacMod
        ? almanacMod.computeSkyAlmanac(position.lat, position.lng, activeDate, activeUtcOffset)
        : null,
    [activeDate, activeUtcOffset, almanacMod, position.lat, position.lng],
  );

  const moonLitPath = useMemo(
    () =>
      almanac && almanacMod
        ? almanacMod.buildMoonLitSvgPath(
            almanac.moon.phaseAngle,
            18,
            18,
            14.5,
            almanac.moon.southernHemisphere,
          )
        : null,
    [almanac, almanacMod],
  );

  const [settings, setSettings] = useState<SkySettings>(INITIAL_SETTINGS);
  const [skyState, setSkyState] = useState<SkyState | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [fatalError, setFatalError] = useState('');
  const [notice, setNotice] = useState('');
  const [fallback, setFallback] = useState(false);
  const [skyLogsLoadError, setSkyLogsLoadError] = useState('');
  const [skyLogsRetryTick, setSkyLogsRetryTick] = useState(0);
  const [skySpotsLoadError, setSkySpotsLoadError] = useState('');
  const [skySpotsRetryTick, setSkySpotsRetryTick] = useState(0);
  const [generation, setGeneration] = useState(0);
  const [session, setSession] = useState(() =>
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}`,
  );

  const [query, setQuery] = useState('');
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [selectedTarget, setSelectedTarget] = useState<SkyTarget | null>(null);

  const iframeRef = useRef<HTMLIFrameElement>(null);
  const bootedRef = useRef(false);
  const readyRef = useRef(false);
  const configRef = useRef({
    lat: position.lat,
    lng: position.lng,
    date: activeDate.toISOString(),
    ...settings,
  });

  configRef.current = {
    lat: position.lat,
    lng: position.lng,
    date: activeDate.toISOString(),
    ...settings,
  };

  // Sync URL query params when arriving from Atlas, Shoot Planner, or Uranus Ephemeris
  useEffect(() => {
    setPosition({ lat: initial.lat, lng: initial.lng, name: initial.place });
    setDraftLat(String(initial.lat));
    setDraftLng(String(initial.lng));
    setBaseNight(initial.baseNight);
    setEveningDate(initial.eveningDate);
    setSliderMinutes(initial.sliderMinutes);
    setExactIsoOverride(initial.exactIso);
    setClockOverride(initial.displayClock);
    setDisplayDayOverride(initial.displayClock ? initial.displayDay : null);
    if (initial.initialView) {
      pendingSpotViewRef.current = initial.initialView;
    }
  }, [initial]);

  useEffect(() => {
    if (!user?.id) {
      setSkyLogs([]);
      setLogError('');
      setSkyLogsLoadError('');
      return;
    }
    let cancelled = false;
    setSkyLogsLoading(true);
    setSkyLogsLoadError('');
    const qs = initial.planId ? `?planId=${encodeURIComponent(initial.planId)}` : '';
    apiJson<{ logs: SkyObservationLogRecord[] }>(`/api/user/sky-logs${qs}`, { cache: 'no-store' })
      .then((res) => {
        if (!cancelled) {
          setSkyLogs(Array.isArray(res.logs) ? res.logs : []);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : '加载星空观测日志失败，请稍后重试。';
          setSkyLogsLoadError(msg);
          logClientEvent('warn', 'observatory', `观星日志加载失败：${msg.slice(0, 140)}`);
        }
      })
      .finally(() => {
        if (!cancelled) setSkyLogsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [initial.planId, skyLogsRetryTick, user?.id]);

  useEffect(() => {
    if (!user?.id) {
      setSkySpots([]);
      setSpotFormOpen(false);
      setSpotError('');
      setSkySpotsLoadError('');
      return;
    }
    let cancelled = false;
    setSkySpotsLoading(true);
    setSkySpotsLoadError('');
    apiJson<UserSkySpotsResponse>('/api/account/sky-spots', { cache: 'no-store' })
      .then((res) => {
        if (!cancelled) {
          setSkySpots(Array.isArray(res.spots) ? res.spots : []);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : '读取已保存观星点失败，请稍后重试。';
          setSkySpotsLoadError(msg);
          logClientEvent('warn', 'observatory', `观星点加载失败：${msg.slice(0, 140)}`);
        }
      })
      .finally(() => {
        if (!cancelled) setSkySpotsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [skySpotsRetryTick, user?.id]);

  // Quietly load public Atlas stops for bidirectional "快门下的星空" bookmarks
  useEffect(() => {
    let cancelled = false;
    const applyLibrary = (data: Library | null) => {
      if (cancelled || !data) return;
      const mediaMap = new Map<string, Media>();
      for (const m of data.media ?? []) {
        mediaMap.set(m.id, m);
      }
      setLibraryPhotos((data.media ?? []).filter((m) => m.kind === 'image').slice(0, 24));
      const items: SkyBookmark[] = [];
      for (const journey of data.journeys ?? []) {
        if (journey.visibility !== 'public') continue;
        for (const stop of journey.stops ?? []) {
          if (!validSkyPosition(stop.lat, stop.lng)) continue;
          const primaryMedia = stop.mediaIds.map((mid) => mediaMap.get(mid)).find(Boolean);
          items.push({
            id: `${journey.id}:${stop.id}`,
            journeyTitle: journey.title,
            stopName: stop.name,
            region: stop.region,
            date: stop.date,
            takenAt: primaryMedia?.takenAt ?? null,
            lat: stop.lat,
            lng: stop.lng,
          });
        }
      }
      setBookmarks(items);
    };
    fetchCachedJson<Library>('/api/library', {
      onRevalidated: (fresh) => applyLibrary(fresh as Library),
    })
      .then((data) => applyLibrary(data))
      .catch(() => {
        // Silently ignore so Observatory stays resilient when offline
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const post = useCallback(
    (command: string, payload: unknown = {}) => {
      if (!session) return;
      iframeRef.current?.contentWindow?.postMessage(
        { source: 'travel-sky-host', session, command, payload },
        window.location.origin,
      );
    },
    [session],
  );

  useEffect(() => {
    if (generation === 0) return;
    bootedRef.current = false;
    readyRef.current = false;
    setSkyState(null);
    setStatus('loading');
    setFatalError('');
    setNotice('');
    const nextSession =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random()}`;
    setSession(nextSession);
  }, [generation]);

  useEffect(() => {
    if (!session || fallback) return;
    const timeoutMs = isCoarsePointerDevice() ? 12_000 : 24_000;
    const timer = window.setTimeout(() => {
      if (!readyRef.current) {
        setStatus('error');
        setFatalError('这片星空暂时没有展开，可以重试或切换简版方位图。');
        logClientEvent('warn', 'observatory', 'Stellarium 星图引擎加载超时', {
          durationMs: timeoutMs,
          meta: { mobile: isCoarsePointerDevice() },
        });
      }
    }, timeoutMs);

    const onMessage = (event: MessageEvent) => {
      if (
        event.origin !== window.location.origin ||
        event.source !== iframeRef.current?.contentWindow
      ) {
        return;
      }
      const msg = event.data;
      if (!msg || msg.source !== 'travel-sky-engine' || msg.session !== session) return;

      if (msg.type === 'ready') {
        bootedRef.current = true;
        post('configure', configRef.current);
        if (pendingSpotViewRef.current) {
          post('view', pendingSpotViewRef.current);
          pendingSpotViewRef.current = null;
        }
        post(document.hidden ? 'pause' : 'resume');
      } else if (msg.type === 'bfcache_restored') {
        post('configure', configRef.current);
        post(document.hidden ? 'pause' : 'resume');
        logClientEvent('info', 'observatory', 'Stellarium 引擎从 bfcache 恢复渲染');
      } else if (msg.type === 'state' && isSkyState(msg.state)) {
        setSkyState(msg.state);
        if (msg.state.ready) {
          bootedRef.current = true;
          readyRef.current = true;
          window.clearTimeout(timer);
          setStatus('ready');
        }
      } else if (msg.type === 'error') {
        const errText =
          typeof msg.error === 'string'
            ? msg.error
            : typeof msg.error?.message === 'string'
              ? msg.error.message
              : '';
        if (msg.fatal) {
          window.clearTimeout(timer);
          setStatus('error');
          setFatalError(errText || '星图引擎加载失败。');
          logClientEvent('error', 'observatory', `Stellarium 致命异常：${(errText || 'engine_failed').slice(0, 140)}`, {
            meta: { code: typeof msg.error === 'object' ? msg.error?.code : undefined },
          });
        } else {
          setNotice(errText || '暂时没有找到该天体。');
        }
      }
    };

    window.addEventListener('message', onMessage);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('message', onMessage);
    };
  }, [fallback, post, session]);

  useEffect(() => {
    if (bootedRef.current && !fallback) {
      post('configure', configRef.current);
      if (pendingSpotViewRef.current) {
        post('view', pendingSpotViewRef.current);
        pendingSpotViewRef.current = null;
      }
    }
  }, [activeDate, fallback, position, post, session, settings]);

  // Honor ?target=... query param (e.g. from Uranus Ephemeris or CommandPalette) once Stellarium is ready
  useEffect(() => {
    if (!queryTargetId || status !== 'ready' || fallback) return;
    if (appliedQueryTargetRef.current === queryTargetId) return;
    appliedQueryTargetRef.current = queryTargetId;
    const known =
      skyTargets.find(
        (t) =>
          t.id.toLowerCase() === queryTargetId.toLowerCase() ||
          t.english.toLowerCase() === queryTargetId.toLowerCase() ||
          t.name === queryTargetId,
      ) ?? null;
    if (known) {
      setSelectedTarget(known);
      post('target', { id: known.id, name: known.name });
    } else {
      post('target', { id: queryTargetId, name: queryTargetId });
    }
  }, [fallback, post, queryTargetId, status]);

  useEffect(() => {
    const onVis = () => {
      if (!fallback) post(document.hidden ? 'pause' : 'resume');
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      if (!fallback) post('pause');
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [fallback, post]);

  const searchResults = useMemo(() => findSkyTargets(query), [query]);

  const handleSelectTarget = (target: SkyTarget) => {
    setSelectedTarget(target);
    setNotice('');
    if (!fallback) {
      post('target', { id: target.id, name: target.name });
    }
  };

  const handleClearSelection = () => {
    setSelectedTarget(null);
    setNotice('');
    if (!fallback) {
      post('target', { id: '' });
    }
  };

  const applyCoordinates = () => {
    const lat = Number(draftLat);
    const lng = Number(draftLng);
    if (!draftLat.trim() || !draftLng.trim() || !validSkyPosition(lat, lng)) {
      setCoordError('请输入有效经纬度（纬度 -90～90，经度 -180～180）。');
      return;
    }
    setCoordError('');
    setPosition({ lat, lng, name: '自定观测点' });
  };

  const handleDateChange = (nextYmd: string) => {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(nextYmd);
    if (!match) return;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const nextNight = new Date(year, month - 1, day, 19, 0, 0, 0);
    if (!Number.isFinite(nextNight.getTime())) return;
    setEveningDate(nextYmd);
    setBaseNight(nextNight);
    setExactIsoOverride(null);
    setClockOverride(null);
    setDisplayDayOverride(null);
  };

  const handleResetToTonight = () => {
    const now = new Date();
    const nightStart = new Date(now.getTime());
    if (nightStart.getHours() < 6) {
      nightStart.setDate(nightStart.getDate() - 1);
    }
    nightStart.setHours(19, 0, 0, 0);
    setEveningDate(formatLocalIsoDate(nightStart));
    setBaseNight(nightStart);
    setSliderMinutes(150);
    setExactIsoOverride(null);
    setClockOverride(null);
    setDisplayDayOverride(null);
  };

  const applyBookmark = (bm: SkyBookmark) => {
    const parsedTime = parseNightTimeSpec(bm.takenAt || `${bm.date}T21:30:00`);
    setPosition({ lat: bm.lat, lng: bm.lng, name: bm.stopName });
    setDraftLat(String(bm.lat));
    setDraftLng(String(bm.lng));
    setBaseNight(parsedTime.baseNight);
    setEveningDate(parsedTime.eveningDate);
    setSliderMinutes(parsedTime.sliderMinutes);
    setExactIsoOverride(parsedTime.exactIso);
    setClockOverride(parsedTime.displayClock);
    setDisplayDayOverride(parsedTime.displayClock ? parsedTime.displayDay : null);
    setBookmarksOpen(false);
    setNotice(`已切换至「${bm.stopName}」当夜星空。`);
  };

  const openSaveCurrentSkySpot = () => {
    if (!user) {
      openAuthDialog({ reason: '登录账号后即可保存你的专属观星坐标与视角' });
      return;
    }
    setCoordOpen(false);
    setBookmarksOpen(false);
    setSkySpotsOpen(true);
    setSpotFormOpen(true);
    setSpotError('');
    setSpotNameDraft(position.name.slice(0, 60));
    const targetName = skyState?.selected?.name || selectedTarget?.name || '';
    setSpotNoteDraft(targetName ? `观测目标：${targetName}`.slice(0, 200) : '');
  };

  const handleSaveSkySpot = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!user || spotSaving) return;
    const trimmedName = spotNameDraft.trim();
    if (!trimmedName || [...trimmedName].length > 60) {
      setSpotError('观星点名称需为 1～60 个字符。');
      return;
    }
    const trimmedNote = spotNoteDraft.trim();
    if ([...trimmedNote].length > 200) {
      setSpotError('观测备注不能超过 200 个字符。');
      return;
    }
    setSpotSaving(true);
    setSpotError('');
    try {
      const res = await apiJson<{ spot: UserSkySpot }>('/api/account/sky-spots', {
        method: 'POST',
        json: {
          name: trimmedName,
          lat: Number(position.lat.toFixed(6)),
          lng: Number(position.lng.toFixed(6)),
          yaw: Number((skyState?.yaw ?? 180).toFixed(2)),
          pitch: Number((skyState?.pitch ?? 42).toFixed(2)),
          fov: Number((skyState?.fov ?? 85).toFixed(2)),
          note: trimmedNote,
        },
      });
      if (res?.spot) {
        setSkySpots((prev) => [res.spot, ...prev]);
        setSpotFormOpen(false);
        setNotice(`已收藏观星点「${res.spot.name}」。`);
      }
    } catch (err) {
      setSpotError(err instanceof Error ? err.message : '保存观星点失败，请稍后重试');
    } finally {
      setSpotSaving(false);
    }
  };

  const handleJumpToSkySpot = (spot: UserSkySpot) => {
    pendingSpotViewRef.current = { yaw: spot.yaw, pitch: spot.pitch, fov: spot.fov };
    setSelectedTarget(null);
    setPosition({ lat: spot.lat, lng: spot.lng, name: spot.name });
    setDraftLat(String(spot.lat));
    setDraftLng(String(spot.lng));
    setSkySpotsOpen(false);
    setNotice(`已前往观星点「${spot.name}」并恢复保存视角。`);
  };

  const handleDeleteSkySpot = async (spotId: string) => {
    if (!user || deletingSpotId) return;
    setDeletingSpotId(spotId);
    setSpotError('');
    try {
      await apiJson<{ ok: boolean }>(`/api/account/sky-spots/${encodeURIComponent(spotId)}`, {
        method: 'DELETE',
      });
      setSkySpots((prev) => prev.filter((item) => item.id !== spotId));
    } catch (err) {
      setSpotError(err instanceof Error ? err.message : '移除观星点失败');
    } finally {
      setDeletingSpotId(null);
    }
  };

  const handleCreateSkyLog = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!user || logSaving) return;
    setLogSaving(true);
    setLogError('');
    try {
      const targetName =
        logTargetDraft.trim() || skyState?.selected?.name || selectedTarget?.name || position.name;
      const res = await apiJson<{ log: SkyObservationLogRecord; achievementUnlocked?: boolean }>(
        '/api/user/sky-logs',
        {
          method: 'POST',
          json: {
            planId: initial.planId || undefined,
            observedAt: activeDate.toISOString(),
            lat: Number(position.lat.toFixed(6)),
            lng: Number(position.lng.toFixed(6)),
            yaw: Number((skyState?.yaw ?? 180).toFixed(2)),
            pitch: Number((skyState?.pitch ?? 42).toFixed(2)),
            fov: Number((skyState?.fov ?? 85).toFixed(2)),
            targetName: targetName.slice(0, 80),
            seeingRating: logSeeingDraft,
            note: logNoteDraft.trim().slice(0, 1000),
            linkedMediaIds: logLinkedMediaIds,
          },
        },
      );
      if (res?.log) {
        setSkyLogs((prev) => [res.log, ...prev]);
        setLogNoteDraft('');
        setLogTargetDraft('');
        setLogLinkedMediaIds([]);
        setNotice(
          res.achievementUnlocked
            ? `已保存观测日志「${res.log.targetName || '当夜观测'}」，并解锁成就！`
            : `已保存观测日志「${res.log.targetName || '当夜观测'}」。`,
        );
      }
    } catch (err) {
      setLogError(err instanceof Error ? err.message : '保存观测日志失败');
    } finally {
      setLogSaving(false);
    }
  };

  const handleDeleteSkyLog = async (logId: string) => {
    if (!user || deletingLogId) return;
    setDeletingLogId(logId);
    setLogError('');
    try {
      await apiJson<{ ok: boolean }>(`/api/user/sky-logs/${encodeURIComponent(logId)}`, {
        method: 'DELETE',
      });
      setSkyLogs((prev) => prev.filter((item) => item.id !== logId));
    } catch (err) {
      setLogError(err instanceof Error ? err.message : '删除观测日志失败');
    } finally {
      setDeletingLogId(null);
    }
  };

  const handleJumpToSkyLog = (log: SkyObservationLogRecord) => {
    const parsedTime = parseNightTimeSpec(log.observedAt);
    pendingSpotViewRef.current = { yaw: log.yaw, pitch: log.pitch, fov: log.fov };
    setSelectedTarget(null);
    setPosition({ lat: log.lat, lng: log.lng, name: log.targetName || '观测日志坐标' });
    setDraftLat(String(log.lat));
    setDraftLng(String(log.lng));
    setBaseNight(parsedTime.baseNight);
    setEveningDate(parsedTime.eveningDate);
    setSliderMinutes(parsedTime.sliderMinutes);
    setExactIsoOverride(parsedTime.exactIso);
    setClockOverride(parsedTime.displayClock);
    setDisplayDayOverride(parsedTime.displayClock ? parsedTime.displayDay : null);
    setSkyLogsOpen(false);
    setNotice(`已恢复观测日志「${log.targetName || log.observedAt.slice(0, 10)}」当夜视角。`);
  };

  const handleCollectSkyLogToPlanet = async (log: SkyObservationLogRecord) => {
    if (!user) return;
    try {
      await apiJson('/api/universe/me/exhibits', {
        method: 'POST',
        json: {
          sourceKind: 'sky_log',
          targetId: log.id,
          label: (log.targetName || '星空观测日志').slice(0, 80),
          note: (log.note || `视宁度 ${log.seeingRating}/5`).slice(0, 300),
          visibility: 'private',
        },
      });
      setNotice(`已将观测日志「${log.targetName || '夜空记录'}」收进我的星球。`);
    } catch (err) {
      setLogError(err instanceof Error ? err.message : '收进我的星球失败');
    }
  };

  const activeInfo = skyState?.selected ?? null;
  const activeDisplayDay = displayDayOverride
    ? displayDayOverride
    : formatDay(addCalendarDays(eveningDate, sliderMinutes >= 300 ? 1 : 0));
  const activeDisplayClock = clockOverride || formatDiurnalClock(sliderMinutes);

  const handleExportPostcard = async () => {
    if (exportingPostcard) return;
    setExportingPostcard(true);
    setNotice('');
    try {
      const { downloadSkyPostcard } = await import('./sky-postcard');
      await downloadSkyPostcard({
        lat: position.lat,
        lng: position.lng,
        date: activeDate,
        place: position.name,
        displayDate: activeDisplayDay,
        displayClock: activeDisplayClock,
      });
      setNotice('星空明信片（1200×1600 PNG）已保存到本地。');
    } catch {
      setNotice('导出星空明信片失败，请稍后再试。');
    } finally {
      setExportingPostcard(false);
    }
  };

  return (
    <div className="relative min-h-[calc(100dvh_-_var(--nav-height))] overflow-x-clip">
      <CelestialFieldBackdrop variant="workspace" fixed />
      <div className="relative z-10 mx-auto max-w-[1440px] px-3 py-4 sm:px-6 sm:py-6">
      {/* Observatory Header */}
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 tabIndex={-1} className="display-h1 text-[26px] text-ink sm:text-[32px]">
            实时星图
          </h1>
          <p className="tabular-nums-mono mt-1 mb-0 text-[13.5px] text-ink-muted">
            {skyPositionLabel(position)} · {activeDisplayDay} · 观测时刻 {activeDisplayClock}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Arbitrary Date Picker + Reset to Tonight */}
          <div className="inline-flex min-h-[36px] max-w-full items-center gap-1.5 rounded-full border border-hairline bg-surface px-3 py-1 text-[12.5px] text-ink">
            <Calendar className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
            <input
              type="date"
              value={eveningDate}
              aria-label="观测日期"
              onChange={(e) => handleDateChange(e.target.value)}
              className="tabular-nums-mono min-w-0 bg-transparent text-[12.5px] text-ink outline-none"
            />
            <button
              type="button"
              onClick={handleResetToTonight}
              className="shrink-0 rounded-full bg-page/70 px-2.5 py-0.5 text-[11.5px] text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink"
            >
              回到今晚
            </button>
          </div>

          <button
            type="button"
            onClick={() => setUseObserverTz((prev) => !prev)}
            className="tabular-nums-mono inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-hairline bg-surface px-3.5 text-[12.5px] text-ink hover:bg-surface-hover"
            title="切换观测地太阳时区或本机时区显示"
          >
            <span>
              {useObserverTz
                ? `观测地 UTC${observerUtcOffset >= 0 ? `+${observerUtcOffset}` : observerUtcOffset}`
                : '本机时区'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setBookmarksOpen(false);
              setSkySpotsOpen(false);
              setCoordOpen((v) => !v);
            }}
            aria-expanded={coordOpen}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full bg-surface px-3.5 text-[13px] text-ink hover:bg-surface-hover"
          >
            <Compass className="h-3.5 w-3.5" aria-hidden="true" />
            <span>设置位置</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setCoordOpen(false);
              setBookmarksOpen(false);
              setSkySpotsOpen((v) => !v);
              setSpotFormOpen(false);
            }}
            aria-expanded={skySpotsOpen}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-hairline bg-surface px-3.5 text-[13px] text-ink hover:bg-surface-hover"
          >
            <MapPin className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            <span>我的观星点</span>
            {user && skySpots.length > 0 && (
              <span className="tabular-nums-mono text-[11.5px] text-ink-muted">
                {skySpots.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              setCoordOpen(false);
              setBookmarksOpen(false);
              setSkySpotsOpen(false);
              setSkyLogsOpen((v) => !v);
            }}
            aria-expanded={skyLogsOpen}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-hairline bg-surface px-3.5 text-[13px] text-ink hover:bg-surface-hover"
          >
            <BookOpen className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            <span>观测日志</span>
            {user && skyLogs.length > 0 && (
              <span className="tabular-nums-mono text-[11.5px] text-ink-muted">
                {skyLogs.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={openSaveCurrentSkySpot}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-hairline bg-surface px-3.5 text-[13px] text-ink hover:bg-surface-hover"
          >
            <Star className="h-3.5 w-3.5 text-postmark" aria-hidden="true" />
            <span>收藏当前视角</span>
          </button>

          {bookmarks.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setCoordOpen(false);
                setSkySpotsOpen(false);
                setBookmarksOpen((v) => !v);
              }}
              aria-expanded={bookmarksOpen}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-hairline bg-surface px-3.5 text-[13px] text-ink hover:bg-surface-hover"
            >
              <Bookmark className="h-3.5 w-3.5 text-postmark" aria-hidden="true" />
              <span>旅图星空书签</span>
              <span className="tabular-nums-mono text-[11.5px] text-ink-muted">
                {bookmarks.length}
              </span>
            </button>
          )}

          <button
            type="button"
            onClick={async () => {
              const params = new URLSearchParams({
                lat: position.lat.toFixed(4),
                lng: position.lng.toFixed(4),
                time: activeDate.toISOString(),
                place: position.name,
              });
              if (selectedTarget?.id) {
                params.set('target', selectedTarget.id);
              }
              const url = `${window.location.origin}/observatory?${params.toString()}`;
              const copied = await copyTextSafe(url);
              if (copied) {
                setCopiedSkyLink(true);
                window.setTimeout(() => setCopiedSkyLink(false), 2000);
              } else {
                setNotice('浏览器未授予剪贴板权限，请手动从地址栏复制链接。');
              }
            }}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-hairline bg-surface px-3.5 text-[13px] text-ink transition-colors hover:bg-surface-hover"
          >
            {copiedSkyLink ? (
              <Check className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            ) : (
              <Link2 className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
            )}
            <span>{copiedSkyLink ? '已复制星图链接' : '复制此夜链接'}</span>
          </button>

          <button
            type="button"
            disabled={exportingPostcard}
            onClick={() => {
              void handleExportPostcard();
            }}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-hairline bg-surface px-3.5 text-[13px] text-ink transition-colors hover:bg-surface-hover disabled:opacity-50"
          >
            <ImageDown className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{exportingPostcard ? '正在绘制…' : '导出星空明信片'}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              if (fallback) {
                setFallback(false);
                setGeneration((g) => g + 1);
              } else {
                setFallback(true);
              }
            }}
            className="inline-flex min-h-[36px] items-center rounded-full bg-cta-bg px-4 text-[13px] font-medium text-cta-text"
          >
            {fallback ? '回到沉浸星图' : '简版方位图'}
          </button>
        </div>
      </div>

      {/* Coordinate editor drawer */}
      {coordOpen && (
        <div className="mb-4 flex flex-wrap items-end gap-3 rounded-[20px] bg-surface p-4">
          <label className="text-[12.5px] text-ink-muted">
            观测纬度
            <input
              type="text"
              value={draftLat}
              onChange={(e) => setDraftLat(e.target.value)}
              className="tabular-nums-mono mt-1 block w-36 rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[13px] text-ink"
            />
          </label>
          <label className="text-[12.5px] text-ink-muted">
            观测经度
            <input
              type="text"
              value={draftLng}
              onChange={(e) => setDraftLng(e.target.value)}
              className="tabular-nums-mono mt-1 block w-36 rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[13px] text-ink"
            />
          </label>
          <button
            type="button"
            onClick={applyCoordinates}
            className="min-h-[36px] rounded-full bg-cta-bg px-4 text-[13px] font-medium text-cta-text"
          >
            应用坐标
          </button>
          {coordError && (
            <span role="alert" className="text-[12.5px] text-postmark">
              {coordError}
            </span>
          )}
        </div>
      )}

      {/* My Saved Sky Spots Drawer */}
      {skySpotsOpen && (
        <div
          aria-label="我的观星点"
          className="mb-4 rounded-[20px] border border-hairline bg-surface p-4"
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <MapPin className="h-4 w-4 text-accent" aria-hidden="true" />
              <span className="text-[13.5px] font-medium text-ink">
                我的观星点（跨设备云端同步 · 最多 30 处）
              </span>
            </div>
            <div className="flex items-center gap-2">
              {user && !spotFormOpen && (
                <button
                  type="button"
                  onClick={openSaveCurrentSkySpot}
                  className="inline-flex min-h-[30px] items-center gap-1 rounded-full bg-cta-bg px-3 text-[12px] font-medium text-cta-text"
                >
                  <Star className="h-3 w-3" aria-hidden="true" />
                  <span>收藏当前视角</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setSkySpotsOpen(false)}
                aria-label="关闭我的观星点"
                className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-page/70 text-ink-muted hover:bg-surface-hover hover:text-ink"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>

          {!user ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-hairline bg-paper px-4 py-3">
              <span className="text-[13px] text-ink-muted">
                登录后即可保存当前观测地坐标与相机仰角视野，并在任意设备一键跳转回望。
              </span>
              <button
                type="button"
                onClick={() =>
                  openAuthDialog({ reason: '登录账号后即可保存和管理你的观星点' })
                }
                className="pill-cta-primary min-h-[34px] px-4 text-[12.5px]"
              >
                登录同步观星点
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              {spotFormOpen && (
                <form
                  onSubmit={(e) => void handleSaveSkySpot(e)}
                  className="rounded-[16px] border border-hairline bg-paper p-3.5"
                >
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <label className="text-[12px] text-ink-muted">
                      观星点名称（1–60 字）
                      <input
                        type="text"
                        value={spotNameDraft}
                        onChange={(e) => setSpotNameDraft(e.target.value.slice(0, 60))}
                        maxLength={60}
                        placeholder="例如：冷湖赛什腾山 3 号台"
                        className="mt-1 block w-full rounded-[10px] border border-hairline bg-surface px-3 py-1.5 text-[13px] text-ink outline-none focus:border-accent"
                      />
                    </label>
                    <label className="text-[12px] text-ink-muted">
                      观测备注（可选）
                      <input
                        type="text"
                        value={spotNoteDraft}
                        onChange={(e) => setSpotNoteDraft(e.target.value.slice(0, 200))}
                        maxLength={200}
                        placeholder="例如：冬季银河核心、猎户座大星云方向"
                        className="mt-1 block w-full rounded-[10px] border border-hairline bg-surface px-3 py-1.5 text-[13px] text-ink outline-none focus:border-accent"
                      />
                    </label>
                  </div>
                  <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                    <span className="tabular-nums-mono text-[11.5px] text-ink-muted">
                      坐标 {position.lat.toFixed(4)}°, {position.lng.toFixed(4)}° · 方位{' '}
                      {(skyState?.yaw ?? 180).toFixed(1)}° · 仰角 {(skyState?.pitch ?? 42).toFixed(1)}° · FOV{' '}
                      {(skyState?.fov ?? 85).toFixed(0)}°
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setSpotFormOpen(false)}
                        className="rounded-full border border-hairline bg-surface px-3 py-1 text-[12px] text-ink-muted hover:text-ink"
                      >
                        取消
                      </button>
                      <button
                        type="submit"
                        disabled={spotSaving}
                        className="rounded-full bg-cta-bg px-3.5 py-1 text-[12px] font-medium text-cta-text disabled:opacity-50"
                      >
                        {spotSaving ? '保存中…' : '保存观星点'}
                      </button>
                    </div>
                  </div>
                  {spotError && (
                    <p role="alert" className="mt-2 mb-0 text-[12px] text-postmark">
                      {spotError}
                    </p>
                  )}
                </form>
              )}

              {spotError && !spotFormOpen && (
                <p role="alert" className="m-0 text-[12px] text-postmark">
                  {spotError}
                </p>
              )}

              {skySpotsLoading ? (
                <p className="m-0 text-[12.5px] text-ink-muted">正在读取已保存的观星点……</p>
              ) : skySpotsLoadError ? (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-postmark/35 bg-paper px-3.5 py-2.5 text-[12.5px] text-postmark"
                >
                  <span>观星点加载失败：{skySpotsLoadError}</span>
                  <button
                    type="button"
                    onClick={() => setSkySpotsRetryTick((n) => n + 1)}
                    className="rounded-full border border-hairline bg-surface px-3 py-1 text-[12px] text-ink hover:bg-surface-hover"
                  >
                    重试加载
                  </button>
                </div>
              ) : skySpots.length === 0 ? (
                <p className="m-0 text-[12.5px] text-ink-muted">
                  暂无保存的观星点，调整好星空角度后点击「收藏当前视角」即可记录。
                </p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {skySpots.map((spot) => (
                    <div
                      key={spot.id}
                      className="inline-flex max-w-full items-center gap-2 rounded-[14px] border border-hairline bg-paper px-3 py-2"
                    >
                      <button
                        type="button"
                        onClick={() => handleJumpToSkySpot(spot)}
                        className="min-w-0 text-left transition-colors hover:text-accent"
                      >
                        <div className="truncate text-[13px] font-medium text-ink">
                          {spot.name}
                        </div>
                        <div className="tabular-nums-mono truncate text-[11px] text-ink-muted">
                          {spot.lat.toFixed(2)}°, {spot.lng.toFixed(2)}° · 视角 {spot.yaw.toFixed(0)}°/
                          {spot.pitch.toFixed(0)}°
                          {spot.note ? ` · ${spot.note}` : ''}
                        </div>
                      </button>
                      <button
                        type="button"
                        disabled={deletingSpotId === spot.id}
                        onClick={() => void handleDeleteSkySpot(spot.id)}
                        aria-label={`删除观星点 ${spot.name}`}
                        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-hairline bg-surface text-ink-muted transition-colors hover:border-postmark/40 hover:text-postmark disabled:opacity-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Sky Observation Logs Drawer (V5.2) */}
      {skyLogsOpen && (
        <div
          aria-label="星空观测日志"
          className="mb-4 rounded-[20px] border border-hairline bg-surface p-4"
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <BookOpen className="h-4 w-4 text-accent" aria-hidden="true" />
              <span className="text-[13.5px] font-medium text-ink">
                星空观测日志
                {initial.planId ? ` · 计划 ${initial.planId}` : ''}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setSkyLogsOpen(false)}
              aria-label="关闭观测日志"
              className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-page/70 text-ink-muted hover:bg-surface-hover hover:text-ink"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          {!user ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-hairline bg-paper px-4 py-3">
              <span className="text-[13px] text-ink-muted">
                登录后即可记录每次实拍观测的视角、视宁度评分与关联成片。
              </span>
              <button
                type="button"
                onClick={() => openAuthDialog({ reason: '登录后即可记录与同步星空观测日志' })}
                className="pill-cta-primary min-h-[34px] px-4 text-[12.5px]"
              >
                登录记录观测日志
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              <form
                onSubmit={(e) => void handleCreateSkyLog(e)}
                className="space-y-2.5 rounded-[16px] border border-hairline bg-paper p-3.5"
              >
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                  <label className="text-[12px] text-ink-muted">
                    观测目标
                    <input
                      type="text"
                      maxLength={80}
                      value={logTargetDraft}
                      onChange={(e) => setLogTargetDraft(e.target.value)}
                      placeholder={
                        skyState?.selected?.name || selectedTarget?.name || '例如：银河核心 / 仙女座星系'
                      }
                      className="mt-1 block w-full rounded-[10px] border border-hairline bg-surface px-3 py-1.5 text-[13px] text-ink outline-none focus:border-accent"
                    />
                  </label>
                  <label className="text-[12px] text-ink-muted">
                    视宁度评分（1–5）
                    <select
                      value={logSeeingDraft}
                      onChange={(e) => setLogSeeingDraft(Number(e.target.value))}
                      className="mt-1 block w-full rounded-[10px] border border-hairline bg-surface px-3 py-1.5 text-[13px] text-ink outline-none focus:border-accent"
                    >
                      <option value={5}>5 · 极佳通透（Bortle 1–2）</option>
                      <option value={4}>4 · 晴朗少云</option>
                      <option value={3}>3 · 一般可用</option>
                      <option value={2}>2 · 薄雾/光害偏重</option>
                      <option value={1}>1 · 视宁度差</option>
                    </select>
                  </label>
                  <label className="text-[12px] text-ink-muted">
                    观测笔记（可选）
                    <input
                      type="text"
                      maxLength={1000}
                      value={logNoteDraft}
                      onChange={(e) => setLogNoteDraft(e.target.value)}
                      placeholder="云量、风速、实拍参数与偏差记录"
                      className="mt-1 block w-full rounded-[10px] border border-hairline bg-surface px-3 py-1.5 text-[13px] text-ink outline-none focus:border-accent"
                    />
                  </label>
                </div>

                {libraryPhotos.length > 0 && (
                  <div>
                    <div className="mb-1.5 text-[11.5px] text-ink-muted">
                      关联本次实拍成片（已选 {logLinkedMediaIds.length} 张）
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {libraryPhotos.slice(0, 12).map((photo) => {
                        const checked = logLinkedMediaIds.includes(photo.id);
                        return (
                          <button
                            key={photo.id}
                            type="button"
                            aria-pressed={checked}
                            onClick={() =>
                              setLogLinkedMediaIds((prev) =>
                                prev.includes(photo.id)
                                  ? prev.filter((idVal) => idVal !== photo.id)
                                  : [...prev, photo.id].slice(0, 30),
                              )
                            }
                            className={[
                              'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11.5px] transition-colors',
                              checked
                                ? 'border-accent/55 bg-accent/10 font-medium text-accent'
                                : 'border-hairline bg-surface text-ink-muted hover:text-ink',
                            ].join(' ')}
                          >
                            <span className="max-w-[120px] truncate">
                              {photo.caption || photo.name}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <span className="tabular-nums-mono text-[11.5px] text-ink-muted">
                    将记录当前坐标 {position.lat.toFixed(3)}°, {position.lng.toFixed(3)}° · 方位{' '}
                    {(skyState?.yaw ?? 180).toFixed(1)}° / 仰角 {(skyState?.pitch ?? 42).toFixed(1)}°
                  </span>
                  <button
                    type="submit"
                    disabled={logSaving}
                    className="rounded-full bg-cta-bg px-4 py-1.5 text-[12px] font-medium text-cta-text disabled:opacity-50"
                  >
                    {logSaving ? '记录中…' : '保存当前观测日志'}
                  </button>
                </div>
                {logError && (
                  <p role="alert" className="m-0 text-[12px] text-postmark">
                    {logError}
                  </p>
                )}
              </form>

              {skyLogsLoading ? (
                <p className="m-0 text-[12.5px] text-ink-muted">正在加载观测日志……</p>
              ) : skyLogsLoadError ? (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-postmark/35 bg-paper px-3.5 py-2.5 text-[12.5px] text-postmark"
                >
                  <span>星空观测日志加载失败：{skyLogsLoadError}</span>
                  <button
                    type="button"
                    onClick={() => setSkyLogsRetryTick((n) => n + 1)}
                    className="rounded-full border border-hairline bg-surface px-3 py-1 text-[12px] text-ink hover:bg-surface-hover"
                  >
                    重试加载
                  </button>
                </div>
              ) : skyLogs.length === 0 ? (
                <p className="m-0 text-[12.5px] text-ink-muted">
                  暂无星空观测日志，调整好星图视角后即可记录并关联你的实拍作品。
                </p>
              ) : (
                <ul className="m-0 list-none space-y-2 p-0">
                  {skyLogs.map((log) => (
                    <li
                      key={log.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-hairline bg-paper px-3.5 py-2.5"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleJumpToSkyLog(log)}
                            className="bg-transparent p-0 text-left text-[13px] font-medium text-ink hover:text-accent"
                          >
                            {log.targetName || '星空观测记录'}
                          </button>
                          <span className="tabular-nums-mono text-[11px] text-postmark">
                            视宁度 {'★'.repeat(Math.max(1, Math.min(5, log.seeingRating)))}
                          </span>
                          <span className="tabular-nums-mono text-[11px] text-ink-muted">
                            {log.observedAt.slice(0, 16).replace('T', ' ')}
                          </span>
                          {log.linkedMediaIds.length > 0 && (
                            <span className="rounded-full border border-hairline bg-surface px-2 py-0.5 text-[10.5px] text-ink-muted">
                              关联 {log.linkedMediaIds.length} 张成片
                            </span>
                          )}
                        </div>
                        {log.note && (
                          <p className="mt-1 mb-0 text-[12px] text-ink-muted">{log.note}</p>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleCollectSkyLogToPlanet(log)}
                          aria-label={`将观测日志 ${log.targetName} 收进我的星球`}
                          title="收进我的星球"
                          className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-hairline bg-surface text-ink-muted hover:text-accent"
                        >
                          <Orbit className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          disabled={deletingLogId === log.id}
                          onClick={() => void handleDeleteSkyLog(log.id)}
                          aria-label={`删除观测日志 ${log.targetName}`}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-hairline bg-surface text-ink-muted hover:border-postmark/40 hover:text-postmark disabled:opacity-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}

      {/* Bidirectional "快门下的星空" Travel Stop Bookmarks Drawer */}
      {bookmarksOpen && bookmarks.length > 0 && (
        <div
          aria-label="旅图星空书签"
          className="mb-4 rounded-[20px] border border-hairline bg-surface p-4"
        >
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <span className="text-[13px] font-medium text-ink">
              快门下的星空 · 从公开旅图直达当夜天穹
            </span>
            <button
              type="button"
              onClick={() => setBookmarksOpen(false)}
              aria-label="关闭旅图星空书签"
              className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-page/70 text-ink-muted hover:bg-surface-hover hover:text-ink"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
          <div className="flex flex-wrap gap-2">
            {bookmarks.map((bm) => (
              <button
                key={bm.id}
                type="button"
                onClick={() => applyBookmark(bm)}
                className="inline-flex flex-col items-start rounded-[14px] border border-hairline bg-paper px-3.5 py-2 text-left transition-colors hover:border-hairline-strong hover:bg-surface-hover"
              >
                <span className="text-[13px] font-medium text-ink">{bm.stopName}</span>
                <span className="tabular-nums-mono mt-0.5 text-[11.5px] text-ink-muted">
                  {bm.journeyTitle} · {formatDay(bm.takenAt || bm.date)}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Constant Deep-Space #0B0C0E 32px Viewport */}
      <section
        data-only-dark="true"
        aria-label="深空星图视窗"
        className="deep-space observatory-viewport relative overflow-hidden rounded-[32px] border border-hairline"
        style={{ borderRadius: '32px' }}
      >
        {fallback ? (
          <Suspense
            fallback={
              <div className="flex min-h-[520px] items-center justify-center text-[14px] text-ink-muted">
                正在计算简版亮星方位图……
              </div>
            }
          >
            <BrightStarChart
              lat={position.lat}
              lng={position.lng}
              date={activeDate}
              place={position.name}
            />
          </Suspense>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_320px]">
            {/* Left: Same-Origin Stellarium WASM Canvas */}
            <div className="relative h-[58dvh] min-h-[420px] w-full bg-page lg:h-[640px]">
              <iframe
                key={session}
                ref={iframeRef}
                title="同源实时星图"
                src={`/stellarium/index.html?session=${encodeURIComponent(session)}`}
                onError={() => {
                  logClientEvent('warn', 'observatory', 'Stellarium iframe 加载异常，降级轻量星图');
                  setFallback(true);
                }}
                onLoad={(event) => {
                  try {
                    const href = event.currentTarget.contentDocument?.location?.href ?? '';
                    if (!href.includes('/stellarium/')) {
                      logClientEvent('warn', 'observatory', 'Stellarium iframe 路径异常，降级轻量星图', {
                        meta: { href: href.slice(0, 120) },
                      });
                      setFallback(true);
                    }
                  } catch {
                    logClientEvent('warn', 'observatory', 'Stellarium iframe 访问受限，降级轻量星图');
                    setFallback(true);
                  }
                }}
                className="block h-full w-full border-0"
              />

              {status === 'loading' && (
                <div
                  role="status"
                  className="absolute top-3 left-3 flex flex-wrap items-center gap-2 rounded-full border border-hairline bg-page/85 px-3.5 py-1.5 text-[12.5px] text-ink-muted backdrop-blur-sm"
                >
                  <span>正在展开星表与银河视窗……</span>
                  <button
                    type="button"
                    onClick={() => {
                      logClientEvent('info', 'observatory', '用户手动切换轻量方位星图');
                      setFallback(true);
                    }}
                    className="rounded-full border border-hairline bg-surface px-2.5 py-0.5 text-[11.5px] text-ink transition-colors hover:bg-surface-hover"
                  >
                    切换轻量星图
                  </button>
                </div>
              )}

              {status === 'error' && (
                <div
                  role="alert"
                  className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-page/90 p-6 text-center"
                >
                  <p className="m-0 text-[14px] text-ink">{fatalError}</p>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => setGeneration((g) => g + 1)}
                      className="rounded-full bg-surface px-4 py-2 text-[13px] text-ink hover:bg-surface-hover"
                    >
                      重新加载星图
                    </button>
                    <button
                      type="button"
                      onClick={() => setFallback(true)}
                      className="rounded-full bg-cta-bg px-4 py-2 text-[13px] font-medium text-cta-text"
                    >
                      查看简版方位图
                    </button>
                  </div>
                </div>
              )}

              {/* Bottom minimal time slider & view controls */}
              <div className="absolute right-3 bottom-3 left-3 flex flex-wrap items-center justify-between gap-3 rounded-[20px] border border-hairline bg-page/80 px-4 py-3 backdrop-blur-md">
                <div className="flex min-w-[210px] flex-1 items-center gap-3">
                  <label
                    htmlFor="obs-diurnal-slider"
                    className="shrink-0 text-[12.5px] text-ink-muted"
                  >
                    夜空时刻
                  </label>
                  <input
                    id="obs-diurnal-slider"
                    type="range"
                    min={0}
                    max={540}
                    step={5}
                    value={sliderMinutes}
                    aria-label="观测时刻（19:00 至 04:00）"
                    onChange={(e) => {
                      setExactIsoOverride(null);
                      setClockOverride(null);
                      setDisplayDayOverride(null);
                      setSliderMinutes(Number(e.target.value));
                    }}
                    className="flex-1 accent-accent"
                  />
                  <span className="tabular-nums-mono w-12 text-right text-[13px] font-medium text-ink">
                    {clockOverride || formatDiurnalClock(sliderMinutes)}
                  </span>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-label="放大星图"
                    onClick={() =>
                      post('view', {
                        fov: Math.max(10, (skyState?.fov ?? 85) / 1.35),
                      })
                    }
                    className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-hairline bg-surface text-ink hover:bg-surface-hover"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    aria-label="缩小星图"
                    onClick={() =>
                      post('view', {
                        fov: Math.min(130, (skyState?.fov ?? 85) * 1.35),
                      })
                    }
                    className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-hairline bg-surface text-ink hover:bg-surface-hover"
                  >
                    <Minus className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedTarget(null);
                      setDropdownOpen(false);
                      post('reset');
                    }}
                    className="inline-flex h-8 items-center gap-1 rounded-full border border-hairline bg-surface px-3 text-[12px] text-ink hover:bg-surface-hover"
                  >
                    <RotateCcw className="h-3 w-3" aria-hidden="true" />
                    <span>回到南方天空</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Right: Minimal Astronomical HUD */}
            <aside className="flex flex-col gap-4 border-t border-hairline bg-surface p-5 lg:border-t-0 lg:border-l">
              <div>
                <div className="relative">
                  <Search
                    className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted"
                    aria-hidden="true"
                  />
                  <input
                    type="text"
                    value={query}
                    onFocus={() => setDropdownOpen(true)}
                    onClick={() => setDropdownOpen(true)}
                    onChange={(e) => {
                      setQuery(e.target.value);
                      setDropdownOpen(true);
                      setNotice('');
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        if (dropdownOpen) {
                          e.preventDefault();
                          e.stopPropagation();
                          setDropdownOpen(false);
                        } else if (coordOpen) {
                          e.preventDefault();
                          e.stopPropagation();
                          setCoordOpen(false);
                        } else if (selectedTarget || skyState?.selected) {
                          e.preventDefault();
                          e.stopPropagation();
                          handleClearSelection();
                        }
                        return;
                      }
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        if (searchResults.length > 0) {
                          handleSelectTarget(searchResults[0]!);
                          return;
                        }
                        const trimmed = query.trim();
                        if (trimmed) {
                          if (!fallback) {
                            post('target', { id: trimmed, name: trimmed });
                          } else {
                            setNotice('在本地星表中没有找到该天体。');
                          }
                        }
                      }
                    }}
                    aria-label="搜索天体"
                    placeholder="找一颗星或星座（天狼星 / Orion）"
                    className="w-full rounded-full border border-hairline bg-page py-2 pr-3 pl-9 text-[13px] text-ink placeholder:text-ink-muted"
                  />
                </div>

                {dropdownOpen && (
                  <div
                    role="listbox"
                    aria-label="候选天体列表"
                    className="mt-2.5 flex max-h-[196px] flex-col gap-1 overflow-y-auto"
                  >
                    {searchResults.length > 0 ? (
                      searchResults.map((item) => {
                        const isSelected = selectedTarget?.id === item.id;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            role="option"
                            aria-selected={isSelected}
                            onClick={() => handleSelectTarget(item)}
                            className={[
                              'flex items-center justify-between rounded-[10px] px-3 py-1.5 text-left text-[12.5px] transition-colors',
                              isSelected
                                ? 'bg-surface-hover font-medium text-accent'
                                : 'text-ink hover:bg-surface-hover',
                            ].join(' ')}
                          >
                            <span>
                              {item.name}{' '}
                              <span className="text-ink-muted">{item.english}</span>
                            </span>
                            <span className="text-[11px] text-ink-muted">{item.kind}</span>
                          </button>
                        );
                      })
                    ) : (
                      <p className="m-0 px-3 py-2 text-[12px] text-ink-muted">
                        没有找到匹配天体，按 Enter 可尝试在星表中查询。
                      </p>
                    )}
                  </div>
                )}
              </div>

              {/* Layer switches */}
              <div>
                <p className="mb-2 text-[12px] text-ink-muted">星图图层</p>
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      { key: 'constellations', label: '星座线' },
                      { key: 'labels', label: '天体名称' },
                      { key: 'grid', label: '方位网格' },
                      { key: 'ground', label: '地景' },
                      { key: 'atmosphere', label: '大气' },
                    ] as const
                  ).map((layer) => {
                    const active = settings[layer.key];
                    return (
                      <button
                        key={layer.key}
                        type="button"
                        aria-pressed={active}
                        onClick={() =>
                          setSettings((prev) => ({ ...prev, [layer.key]: !prev[layer.key] }))
                        }
                        className={[
                          'min-h-[32px] rounded-full border px-3 text-[12px] transition-colors',
                          active
                            ? 'border-accent/50 bg-accent/15 text-accent'
                            : 'border-hairline bg-page/60 text-ink-muted hover:text-ink',
                        ].join(' ')}
                      >
                        {layer.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Live celestial target readout */}
              <div
                aria-live="polite"
                className="rounded-[16px] border border-hairline bg-page/70 p-4 text-[13px]"
              >
                {activeInfo || selectedTarget ? (
                  <>
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-medium text-ink">
                          {activeInfo?.name || selectedTarget?.name}
                        </div>
                        <div className="text-[11.5px] text-ink-muted">
                          {activeInfo?.kind || selectedTarget?.kind}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={handleClearSelection}
                        aria-label="取消天体选择"
                        className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-surface text-ink-muted hover:bg-surface-hover hover:text-ink"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                    <div className="tabular-nums-mono mt-2.5 grid grid-cols-2 gap-1.5 text-[12px] text-ink-muted">
                      <span>
                        高度{' '}
                        {typeof activeInfo?.altitude === 'number'
                          ? `${activeInfo.altitude.toFixed(1)}°${activeInfo.altitude < 0 ? '（地平线下）' : ''}`
                          : '—'}
                      </span>
                      <span>
                        方位{' '}
                        {typeof activeInfo?.azimuth === 'number'
                          ? `${activeInfo.azimuth.toFixed(1)}°`
                          : '—'}
                      </span>
                      {typeof activeInfo?.magnitude === 'number' && (
                        <span>星等 {activeInfo.magnitude.toFixed(2)}</span>
                      )}
                    </div>
                  </>
                ) : (
                  <span className="text-ink-muted">
                    搜索或点击星体查看坐标
                  </span>
                )}
              </div>

              {notice && (
                <p role="status" className="m-0 text-[12px] text-postmark">
                  {notice}
                </p>
              )}

              {/* Compact sidebar action for saving or browsing sky spots */}
              <div className="mt-auto flex flex-col gap-2 border-t border-hairline pt-3">
                <button
                  type="button"
                  onClick={openSaveCurrentSkySpot}
                  className="inline-flex min-h-[34px] w-full items-center justify-center gap-1.5 rounded-full border border-hairline bg-page/80 px-3 text-[12.5px] font-medium text-ink transition-colors hover:border-hairline-strong hover:bg-surface-hover"
                >
                  <Star className="h-3.5 w-3.5 text-postmark" aria-hidden="true" />
                  <span>收藏当前视角</span>
                </button>
                {user && skySpots.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setCoordOpen(false);
                      setBookmarksOpen(false);
                      setSpotFormOpen(false);
                      setSkySpotsOpen(true);
                    }}
                    className="tabular-nums-mono text-center text-[11.5px] text-ink-muted transition-colors hover:text-accent"
                  >
                    查看已收藏的 {skySpots.length} 处观星点 →
                  </button>
                )}
              </div>
            </aside>
          </div>
        )}

        {/* Tonight's Sky Almanac Deck (Moon Phase, Twilight -18°, Visible Planets) */}
        {fallback && notice && (
          <p role="status" className="m-0 border-t border-hairline bg-surface/90 px-5 pt-3 text-[12px] text-postmark">
            {notice}
          </p>
        )}
        {almanac ? (
          <div
            aria-label="今夜天象年鉴"
            className="grid grid-cols-1 gap-4 border-t border-hairline bg-surface/90 px-5 py-4 md:grid-cols-[auto_auto_minmax(0,1fr)] md:items-center md:gap-6"
          >
            {/* Moon phase disk + illumination */}
            <button
              type="button"
              onClick={() =>
                handleSelectTarget({
                  id: 'NAME Moon',
                  name: '月亮',
                  english: 'Moon',
                  kind: '行星',
                })
              }
              className="flex items-center gap-3 rounded-[14px] border border-hairline bg-page/70 px-3.5 py-2.5 text-left transition-colors hover:border-hairline-strong hover:bg-surface-hover"
            >
              <svg
                viewBox="0 0 36 36"
                width={36}
                height={36}
                role="img"
                aria-label={`月相 ${almanac.moon.phaseName}，照度 ${almanac.moon.illuminationPercent}%`}
                className="h-9 w-9 shrink-0"
              >
                <circle
                  cx="18"
                  cy="18"
                  r="14.5"
                  fill="#1a1d24"
                  stroke="rgba(227,227,227,0.22)"
                  strokeWidth="1"
                />
                {moonLitPath && <path d={moonLitPath} fill="#efe5c8" />}
              </svg>
              <div className="min-w-0">
                <div className="flex items-baseline gap-2">
                  <span className="text-[13.5px] font-medium text-ink">
                    {almanac.moon.phaseName}
                  </span>
                  <span className="tabular-nums-mono text-[12px] text-postmark">
                    照度 {almanac.moon.illuminationPercent}%
                  </span>
                </div>
                <div className="tabular-nums-mono mt-0.5 text-[11.5px] text-ink-muted">
                  {almanac.moon.aboveHorizon
                    ? `月高 ${almanac.moon.altitude.toFixed(0)}° · 方位 ${almanac.moon.azimuth.toFixed(0)}°`
                    : '此刻位于地平线下'}
                </div>
              </div>
            </button>

            {/* Sunset, Astronomical Twilight (-18°) & Moonless Dark Window */}
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 rounded-[14px] border border-hairline bg-page/60 px-4 py-2.5 text-[12.5px]">
              <div className="flex items-center gap-1.5 text-ink-muted">
                <Sunset className="h-3.5 w-3.5 text-postmark" aria-hidden="true" />
                <span>日落</span>
                <strong className="tabular-nums-mono font-medium text-ink">
                  {almanac.twilight.sunsetLabel}
                </strong>
              </div>
              <div className="flex items-center gap-1.5 text-ink-muted">
                <span>天文入夜 (-18°)</span>
                <strong className="tabular-nums-mono font-medium text-ink">
                  {almanac.twilight.astronomicalDuskLabel}
                </strong>
              </div>
              <div className="flex items-center gap-1.5 text-ink-muted">
                <span>无月暗夜</span>
                <strong
                  className={[
                    'tabular-nums-mono font-medium',
                    almanac.darkWindow.rating === '极佳暗夜'
                      ? 'text-accent'
                      : almanac.darkWindow.rating === '强月光干扰'
                        ? 'text-postmark'
                        : 'text-ink',
                  ].join(' ')}
                >
                  {almanac.darkWindow.rating} · {almanac.darkWindow.windowLabel}
                </strong>
              </div>
            </div>

            {/* Visible naked-eye planets above horizon */}
            <div className="min-w-0">
              <div className="mb-1.5 text-[11.5px] text-ink-muted">
                此刻地平线上可见行星（点击直达星图目标）
              </div>
              {almanac.visiblePlanets.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {almanac.visiblePlanets.map((planet) => {
                    const isTargeted =
                      selectedTarget?.id === planet.id || activeInfo?.id === planet.id;
                    return (
                      <button
                        key={planet.id}
                        type="button"
                        onClick={() => handleSelectTarget(planet.target)}
                        className={[
                          'inline-flex min-h-[30px] items-center gap-1.5 rounded-full border px-3 text-[12px] transition-colors',
                          isTargeted
                            ? 'border-accent/60 bg-accent/15 text-accent'
                            : 'border-hairline bg-page/70 text-ink hover:border-hairline-strong hover:bg-surface-hover',
                        ].join(' ')}
                      >
                        <span
                          className="inline-block h-2 w-2 rounded-full"
                          style={{ backgroundColor: planet.color }}
                          aria-hidden="true"
                        />
                        <span className="font-medium">{planet.name}</span>
                        <span className="tabular-nums-mono text-[11px] text-ink-muted">
                          {planet.altitude.toFixed(0)}° {planet.direction}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <p className="m-0 text-[12px] text-ink-muted">
                  当前时刻五大肉眼行星均位于地平线下，可拖动夜空时刻探索。
                </p>
              )}
            </div>
          </div>
        ) : (
          <div
            aria-label="今夜天象年鉴"
            className="border-t border-hairline bg-surface/90 px-5 py-4 text-[12.5px] text-ink-muted"
          >
            正在推演当夜月相与行星高度……
          </div>
        )}
      </section>
      </div>
    </div>
  );
}
