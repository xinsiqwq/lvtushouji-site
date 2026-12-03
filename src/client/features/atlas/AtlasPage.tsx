import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  ChevronDown,
  ChevronUp,
  Compass,
  Download,
  Globe2,
  Images,
  Layers,
  MapPin,
  Palette,
  Route,
  Search,
  Sparkles,
  Sunrise,
  X,
} from 'lucide-react';
import { localDay } from '../../../shared/dates';
import type { Journey, Library, Media, Stop } from '../../../shared/types';
import { DarkroomDialog, type DarkroomPhoto } from '../../components/DarkroomDialog';
import { fetchCachedJson, getCachedSnapshot } from '../../lib/data-cache';
import { useRouter } from '../../lib/router';
import { useTheme } from '../../lib/theme';
import { setToolkitHandoff } from '../toolkit/color/media-handoff';
import {
  computeJourneyDistanceKm,
  haversineKm,
  isValidCoord,
  resolveMediaFullUrl,
} from './atlas-geo';
import { downloadAtlasPostcard } from './atlas-postcard';
import { AtlasFootprintsOverview } from './AtlasFootprintsOverview';
import { AtlasStopCard } from './AtlasStopCard';
import { AtlasTimelineBar, type PlaybackSpeed } from './AtlasTimelineBar';
import { DEMO_JOURNEY_ID, DEMO_SAMPLE_JOURNEY, DEMO_SAMPLE_MEDIA } from './demo-journey';
import { buildJourneyGeoJson, buildJourneyGpx, downloadTextFile } from './route-export';

const LazyAtlasMap = lazy(() => import('./AtlasMap'));

function buildDarkroomObservatoryHref(photo: DarkroomPhoto, fallbackStop?: Stop): string | null {
  const lat = typeof photo.lat === 'number' && Number.isFinite(photo.lat) ? photo.lat : fallbackStop?.lat;
  const lng = typeof photo.lng === 'number' && Number.isFinite(photo.lng) ? photo.lng : fallbackStop?.lng;
  if (!isValidCoord(lat, lng)) return null;
  const place = photo.title || fallbackStop?.name || '旅途坐标';
  const time = photo.takenAt || (fallbackStop?.date ? `${fallbackStop.date}T21:30:00` : '');
  const params = new URLSearchParams({
    lat: String(lat),
    lng: String(lng),
    place,
  });
  if (time) params.set('time', time);
  return `/observatory?${params.toString()}`;
}

function buildDarkroomTwilightHref(photo: DarkroomPhoto, fallbackStop?: Stop): string | null {
  const lat = typeof photo.lat === 'number' && Number.isFinite(photo.lat) ? photo.lat : fallbackStop?.lat;
  const lng = typeof photo.lng === 'number' && Number.isFinite(photo.lng) ? photo.lng : fallbackStop?.lng;
  if (!isValidCoord(lat, lng)) return null;
  const rawDate = (photo.takenAt || fallbackStop?.date || '').slice(0, 10);
  const params = new URLSearchParams({
    tool: 'twilight',
    lat: Number(lat).toFixed(4),
    lng: Number(lng).toFixed(4),
    place: photo.title || fallbackStop?.name || '旅途坐标',
  });
  if (/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) {
    params.set('date', rawDate);
  }
  return `/toolkit?${params.toString()}`;
}

export function AtlasPage() {
  const { search, navigate: onNavigate } = useRouter();
  const shareToken = useMemo(() => new URLSearchParams(search).get('share') ?? '', [search]);
  const { resolved: theme } = useTheme();
  const libraryUrl = shareToken
    ? `/api/library?share=${encodeURIComponent(shareToken)}`
    : '/api/library';
  const cachedInitial = useMemo(() => getCachedSnapshot<Library>(libraryUrl), [libraryUrl]);

  const [library, setLibrary] = useState<Library | null>(() => cachedInitial ?? null);
  const [loading, setLoading] = useState(() => !cachedInitial);
  const [error, setError] = useState('');

  const [previewDemo, setPreviewDemo] = useState(false);
  const [activeJourneyId, setActiveJourneyId] = useState<string>('');
  const [activeStopIndex, setActiveStopIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState<PlaybackSpeed>(1);

  const [overviewOpen, setOverviewOpen] = useState(false);
  const [overviewMapMode, setOverviewMapMode] = useState(false);
  const [mapMode, setMapMode] = useState<'split' | 'theater'>('split');

  const [selectedRegion, setSelectedRegion] = useState<string | null>(null);
  const [filterQuery, setFilterQuery] = useState('');

  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 1024 : false,
  );
  const [drawerOpen, setDrawerOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true,
  );

  const [copiedStopId, setCopiedStopId] = useState<string | null>(null);
  const [exportingPostcardStopId, setExportingPostcardStopId] = useState<string | null>(null);
  const [darkroomIndex, setDarkroomIndex] = useState<number | null>(null);
  const [gradeBusyId, setGradeBusyId] = useState<string | null>(null);
  const [gradeError, setGradeError] = useState('');
  const darkroomReturnFocusRef = useRef<HTMLElement | null>(null);
  const stopCardRefs = useRef<Map<string, HTMLElement>>(new Map());

  // Tablist scroll-edge detection & roving keyboard refs
  const tabScrollerRef = useRef<HTMLDivElement>(null);
  const tabStartSentinelRef = useRef<HTMLSpanElement>(null);
  const tabEndSentinelRef = useRef<HTMLSpanElement>(null);
  const tabButtonRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const [tabScrollState, setTabScrollState] = useState({
    scrollable: false,
    fadeStart: false,
    fadeEnd: false,
  });

  useEffect(() => {
    const syncViewport = () => {
      const mobile = window.innerWidth < 1024;
      setIsMobile(mobile);
      setDrawerOpen(!mobile);
      if (mobile) {
        setMapMode('split');
      }
    };
    window.addEventListener('resize', syncViewport);
    return () => window.removeEventListener('resize', syncViewport);
  }, []);

  const loadLibrary = useCallback(async () => {
    const cached = getCachedSnapshot<Library>(libraryUrl);
    if (cached) {
      setLibrary(cached);
      setLoading(false);
    } else {
      setLoading(true);
    }
    setError('');
    try {
      const data = await fetchCachedJson<Library>(libraryUrl, {
        onRevalidated: (fresh) => {
          setLibrary(fresh as Library);
        },
      });
      setLibrary(data);
    } catch (err) {
      if (!cached) {
        setError(err instanceof Error ? err.message : '加载旅图档案失败');
      }
    } finally {
      setLoading(false);
    }
  }, [libraryUrl]);

  useEffect(() => {
    void loadLibrary();
  }, [loadLibrary]);

  const realJourneys = library?.journeys ?? [];
  const demoActive = previewDemo && realJourneys.length === 0;
  const journeys: Journey[] = useMemo(() => {
    if (realJourneys.length > 0) return realJourneys;
    if (demoActive) return [DEMO_SAMPLE_JOURNEY];
    return [];
  }, [demoActive, realJourneys]);

  const mediaList: readonly Media[] = useMemo(() => {
    if (realJourneys.length > 0) return library?.media ?? [];
    if (demoActive) return DEMO_SAMPLE_MEDIA;
    return library?.media ?? [];
  }, [demoActive, library?.media, realJourneys.length]);

  const mediaById = useMemo(() => {
    const map = new Map<string, Media>();
    for (const item of mediaList) {
      map.set(item.id, item);
    }
    return map;
  }, [mediaList]);

  const mediaByIdRecord = useMemo(() => {
    const rec: Record<string, Media> = {};
    for (const item of mediaList) {
      rec[item.id] = item;
    }
    return rec;
  }, [mediaList]);

  // Synchronize initial journey/stop selection from URL search parameters without overriding manual tab switches
  const syncedQueryRef = useRef<string | null>(null);
  useEffect(() => {
    if (journeys.length === 0) {
      setActiveJourneyId('');
      setActiveStopIndex(0);
      return;
    }
    const params = new URLSearchParams(search);
    const journeyParam = params.get('journey');
    const stopParam = params.get('stop');
    const querySig = `${journeyParam ?? ''}::${stopParam ?? ''}`;
    const hasNewQuery = querySig !== syncedQueryRef.current;

    const targetJourney =
      (hasNewQuery && journeyParam && journeys.find((j) => j.id === journeyParam)) || null;

    if (targetJourney) {
      setActiveJourneyId(targetJourney.id);
    } else {
      setActiveJourneyId((prev) =>
        prev && journeys.some((j) => j.id === prev) ? prev : journeys[0]!.id,
      );
    }

    if (hasNewQuery) {
      syncedQueryRef.current = querySig;
      const stopContainer = targetJourney ?? journeys[0];
      if (stopContainer && stopParam) {
        const idx = stopContainer.stops.findIndex((s) => s.id === stopParam);
        if (idx >= 0) {
          setActiveStopIndex(idx);
        }
      }
    }
  }, [journeys, search]);

  const activeJourney = useMemo(
    () => journeys.find((j) => j.id === activeJourneyId) ?? journeys[0] ?? null,
    [activeJourneyId, journeys],
  );

  const stops = activeJourney?.stops ?? [];
  const clampedStopIndex =
    stops.length > 0 ? Math.max(0, Math.min(stops.length - 1, activeStopIndex)) : 0;

  // Compute global footprints statistics for AtlasFootprintsOverview
  const footprintsStats = useMemo(() => {
    let stopCount = 0;
    let photoCount = 0;
    let distanceKm = 0;
    let minLat = Infinity;
    let maxLat = -Infinity;
    const regionCounts = new Map<string, number>();
    const cameraCounts = new Map<string, number>();
    const seenMedia = new Set<string>();

    for (const j of journeys) {
      stopCount += j.stops.length;
      distanceKm += computeJourneyDistanceKm(j.stops);
      for (const s of j.stops) {
        if (isValidCoord(s.lat, s.lng)) {
          if (s.lat < minLat) minLat = s.lat;
          if (s.lat > maxLat) maxLat = s.lat;
        }
        if (s.region) {
          regionCounts.set(s.region, (regionCounts.get(s.region) ?? 0) + 1);
        }
        for (const mid of s.mediaIds) {
          if (!seenMedia.has(mid)) {
            seenMedia.add(mid);
            photoCount += 1;
            const cam = mediaById.get(mid)?.exif?.model;
            if (cam) {
              cameraCounts.set(cam, (cameraCounts.get(cam) ?? 0) + 1);
            }
          }
        }
      }
    }

    const latSpan =
      Number.isFinite(minLat) && Number.isFinite(maxLat)
        ? `${minLat.toFixed(1)}°N ~ ${maxLat.toFixed(1)}°N`
        : '--';

    const regions = Array.from(regionCounts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count);

    const cameras = Array.from(cameraCounts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count);

    return {
      journeyCount: journeys.length,
      stopCount,
      photoCount,
      distanceKm,
      latSpan,
      regions,
      cameras,
    };
  }, [journeys, mediaById]);

  // Tablist IntersectionObserver + ResizeObserver for scroll edge fades (Safari/Firefox fallback alongside Chromium scroll())
  useEffect(() => {
    const scroller = tabScrollerRef.current;
    const startEl = tabStartSentinelRef.current;
    const endEl = tabEndSentinelRef.current;
    if (!scroller || !startEl || !endEl) return;

    const updateScrollability = () => {
      const scrollable = scroller.scrollWidth > scroller.clientWidth + 4;
      setTabScrollState((prev) =>
        prev.scrollable === scrollable
          ? prev
          : {
              scrollable,
              fadeStart: scrollable ? scroller.scrollLeft > 4 : false,
              fadeEnd: scrollable ? scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - 4 : false,
            },
      );
    };

    updateScrollability();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateScrollability) : null;
    ro?.observe(scroller);

    let io: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver(
        (entries) => {
          setTabScrollState((prev) => {
            let nextStart = prev.fadeStart;
            let nextEnd = prev.fadeEnd;
            for (const entry of entries) {
              if (entry.target === startEl) nextStart = !entry.isIntersecting;
              if (entry.target === endEl) nextEnd = !entry.isIntersecting;
            }
            if (nextStart === prev.fadeStart && nextEnd === prev.fadeEnd) return prev;
            return { ...prev, fadeStart: nextStart, fadeEnd: nextEnd };
          });
        },
        { root: scroller, threshold: 0.99 },
      );
      io.observe(startEl);
      io.observe(endEl);
    }

    return () => {
      ro?.disconnect();
      io?.disconnect();
    };
  }, [journeys.length]);

  // Playback timer
  useEffect(() => {
    if (!playing || stops.length <= 1) return;
    const delayMs = Math.round(2800 / playbackSpeed);
    const id = window.setInterval(() => {
      setActiveStopIndex((prev) => {
        if (prev >= stops.length - 1) {
          setPlaying(false);
          return prev;
        }
        return prev + 1;
      });
    }, delayMs);
    return () => window.clearInterval(id);
  }, [playbackSpeed, playing, stops.length]);

  // Smoothly scroll the selected stop card into view only when switching stops after initial paint
  const lastScrolledStopKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const stop = stops[clampedStopIndex];
    if (!stop) return;
    const stopKey = `${activeJourney?.id ?? ''}:${stop.id}`;
    if (lastScrolledStopKeyRef.current === null) {
      lastScrolledStopKeyRef.current = stopKey;
      if (clampedStopIndex === 0) return;
    }
    if (lastScrolledStopKeyRef.current === stopKey) return;
    lastScrolledStopKeyRef.current = stopKey;
    if (isMobile && !drawerOpen) return;
    const el = stopCardRefs.current.get(stop.id);
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
    // Intentionally exclude drawerOpen/isMobile so expanding/collapsing mobile drawer never scrolls the toggle offscreen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeJourney?.id, clampedStopIndex, stops]);

  // Collect all photos across active journey stops for Lightbox / Darkroom Dialog
  const { darkroomPhotos, photoIndexByMediaId, stopByMediaId } = useMemo(() => {
    const photos: DarkroomPhoto[] = [];
    const idxMap = new Map<string, number>();
    const stopMap = new Map<string, Stop>();
    for (const stop of stops) {
      for (const mediaId of stop.mediaIds) {
        if (idxMap.has(mediaId)) continue;
        const m = mediaById.get(mediaId);
        if (!m) continue;
        idxMap.set(mediaId, photos.length);
        stopMap.set(mediaId, stop);
        photos.push({
          id: m.id,
          title: stop.name,
          caption: m.caption || stop.note,
          previewUrl: resolveMediaFullUrl(m, shareToken),
          takenAt: m.takenAt || stop.date,
          lat: m.lat ?? stop.lat,
          lng: m.lng ?? stop.lng,
          exif: m.exif,
          journeyId: activeJourney?.id,
          stopId: stop.id,
        });
      }
    }
    return { darkroomPhotos: photos, photoIndexByMediaId: idxMap, stopByMediaId: stopMap };
  }, [activeJourney?.id, mediaById, shareToken, stops]);

  // Distinct regions & filtered stops within active journey
  const journeyRegions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of stops) {
      if (s.region) {
        counts.set(s.region, (counts.get(s.region) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries()).map(([name, count]) => ({ name, count }));
  }, [stops]);

  const filteredStopEntries = useMemo(() => {
    const query = filterQuery.trim().toLowerCase();
    return stops
      .map((stop, index) => ({ stop, index }))
      .filter(({ stop }) => {
        if (selectedRegion && stop.region !== selectedRegion) return false;
        if (!query) return true;
        return (
          stop.name.toLowerCase().includes(query) ||
          (stop.region && stop.region.toLowerCase().includes(query)) ||
          (stop.note && stop.note.toLowerCase().includes(query))
        );
      });
  }, [filterQuery, selectedRegion, stops]);

  const activeJourneyDistanceKm = useMemo(() => computeJourneyDistanceKm(stops), [stops]);
  const activeJourneyDateRange = useMemo(() => {
    if (!activeJourney) return '';
    const formatZh = (raw?: string | null) => {
      const day = localDay(raw);
      if (!day) return '';
      const [y, m, d] = day.split('-');
      return y && m && d ? `${y}年${Number(m)}月${Number(d)}日` : day;
    };
    const a = formatZh(activeJourney.startDate);
    const b = formatZh(activeJourney.endDate);
    if (!a) return b;
    if (!b || a === b) return a;
    return `${a} — ${b}`;
  }, [activeJourney]);

  const handleSelectJourney = useCallback((journeyId: string) => {
    setPlaying(false);
    setOverviewMapMode(false);
    setSelectedRegion(null);
    setFilterQuery('');
    setActiveJourneyId(journeyId);
    setActiveStopIndex(0);
    const btn = tabButtonRefs.current.get(journeyId);
    btn?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
  }, []);

  const handleTabKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (journeys.length <= 1) return;
      const currentIdx = Math.max(
        0,
        journeys.findIndex((j) => j.id === activeJourney?.id),
      );
      let nextIdx = -1;
      if (event.key === 'ArrowRight') nextIdx = (currentIdx + 1) % journeys.length;
      else if (event.key === 'ArrowLeft') nextIdx = (currentIdx - 1 + journeys.length) % journeys.length;
      else if (event.key === 'Home') nextIdx = 0;
      else if (event.key === 'End') nextIdx = journeys.length - 1;
      else return;

      event.preventDefault();
      const target = journeys[nextIdx];
      if (!target) return;
      handleSelectJourney(target.id);
      tabButtonRefs.current.get(target.id)?.focus();
    },
    [activeJourney?.id, handleSelectJourney, journeys],
  );

  const handleSelectStop = useCallback((index: number) => {
    setPlaying(false);
    setOverviewMapMode(false);
    setActiveStopIndex(index);
  }, []);

  const handleManualInteract = useCallback(() => {
    setPlaying(false);
  }, []);

  const handleStartPlayback = useCallback(() => {
    if (stops.length <= 1) return;
    setOverviewMapMode(false);
    if (activeStopIndex >= stops.length - 1) {
      setActiveStopIndex(0);
    }
    setPlaying(true);
  }, [activeStopIndex, stops.length]);

  const handleStopPlayback = useCallback(() => {
    setPlaying(false);
  }, []);

  const handleCycleSpeed = useCallback(() => {
    setPlaybackSpeed((prev) => (prev === 1 ? 1.5 : prev === 1.5 ? 2 : 1));
  }, []);

  const handleToggleTheater = useCallback(() => {
    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const apply = () => setMapMode((prev) => (prev === 'split' ? 'theater' : 'split'));
    const docWithVt = document as Document & {
      startViewTransition?: (cb: () => void) => { finished: Promise<void> };
    };
    if (!reducedMotion && typeof docWithVt.startViewTransition === 'function') {
      docWithVt.startViewTransition(apply);
    } else {
      apply();
    }
  }, []);

  const handleCopyLink = useCallback(
    async (stopId: string) => {
      if (!activeJourney || typeof window === 'undefined') return;
      const params = new URLSearchParams(window.location.search);
      params.set('journey', activeJourney.id);
      params.set('stop', stopId);
      const url = `${window.location.origin}/atlas?${params.toString()}`;
      try {
        await navigator.clipboard.writeText(url);
      } catch {
        /* Fallback ignore */
      }
      setCopiedStopId(stopId);
      window.setTimeout(() => {
        setCopiedStopId((curr) => (curr === stopId ? null : curr));
      }, 2000);
    },
    [activeJourney],
  );

  const handleExportPostcard = useCallback(
    async (stop: Stop, index: number, media?: Media) => {
      if (!activeJourney) return;
      setExportingPostcardStopId(stop.id);
      try {
        const previewSrc = media ? resolveMediaFullUrl(media, shareToken) : null;
        await downloadAtlasPostcard({
          journey: activeJourney,
          stop,
          stopIndex: index,
          media,
          previewSrc,
        });
      } finally {
        setExportingPostcardStopId((curr) => (curr === stop.id ? null : curr));
      }
    },
    [activeJourney, shareToken],
  );

  const handleSendToPhotoGrade = useCallback(
    async (photo: DarkroomPhoto) => {
      setGradeBusyId(photo.id);
      setGradeError('');
      try {
        const res = await fetch(photo.previewUrl, { credentials: 'include' });
        if (!res.ok) {
          throw new Error('影像加载失败，请稍后再试');
        }
        const blob = await res.blob();
        const exif = photo.exif;
        const exifSummary = [
          exif?.model,
          exif?.focalLength,
          exif?.aperture,
          exif?.shutter,
          exif?.iso ? `ISO ${exif.iso}` : undefined,
        ]
          .filter(Boolean)
          .join(' · ');

        setToolkitHandoff({
          target: 'grade',
          blob,
          fileName: `${photo.title || 'atlas-frame'}.webp`,
          sourceLabel: '旅图暗房',
          place: photo.title,
          caption: photo.caption,
          takenAt: photo.takenAt,
          exifSummary: exifSummary || undefined,
          createdAt: Date.now(),
        });
        setDarkroomIndex(null);
        onNavigate('/toolkit?tool=grade');
      } catch (err) {
        setGradeError(err instanceof Error ? err.message : '无法传入调色工坊');
      } finally {
        setGradeBusyId(null);
      }
    },
    [onNavigate],
  );

  const activeStop = stops[clampedStopIndex] ?? null;

  const mobileExpanded = isMobile && drawerOpen;

  return (
    <div className={mobileExpanded ? 'mx-auto max-w-[1380px] px-3 pt-2 pb-10' : 'mx-auto max-w-[1380px] px-4 pt-3.5 pb-16 sm:px-6 sm:pt-6 lg:px-8'}>
      {/* Masthead · Earth Orbit */}
      <header
        className={
          mobileExpanded
            ? 'mb-2 flex items-center justify-between gap-2 border-b border-hairline pb-2'
            : 'mb-3 flex flex-wrap items-end justify-between gap-2.5 border-b border-hairline pb-3 sm:mb-5 sm:gap-4 sm:pb-4'
        }
      >
        <div className="min-w-0">
          {!mobileExpanded && (
            <p className="m-0 text-[12px] tracking-[0.06em] text-ink-muted">
              地球轨道 · Earth · 1.00 AU
            </p>
          )}
          <div className="mt-0.5 flex flex-wrap items-baseline gap-2.5">
            <h1 className={mobileExpanded ? 'display-h1 m-0 text-[20px] text-ink' : 'display-h1 m-0 text-ink'}>
              旅图志
            </h1>
            {demoActive && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-postmark/35 bg-surface px-2.5 py-0.5 text-[11.5px] font-medium text-postmark">
                <Sparkles className="h-3 w-3" aria-hidden="true" />
                <span>漫游示例（只读）</span>
              </span>
            )}
          </div>
          {!mobileExpanded && (
            <p className="mt-1.5 mb-0 hidden max-w-[60ch] text-[14px] text-ink-muted sm:block">
              以经纬为经、光影为注，串联沿途停驻、山地起伏与每一帧拍摄当刻。
            </p>
          )}
        </div>

        {/* Action Cluster */}
        {journeys.length > 0 && !mobileExpanded && (
          <div className="flex flex-wrap items-center gap-2">
            {demoActive && (
              <button
                type="button"
                onClick={() => {
                  setPreviewDemo(false);
                  setOverviewOpen(false);
                  setOverviewMapMode(false);
                }}
                className="pill-cta-secondary min-h-[34px] px-3 text-[12px]"
              >
                退出示例
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                setOverviewOpen((prev) => {
                  const next = !prev;
                  if (!next) setOverviewMapMode(false);
                  return next;
                });
              }}
              aria-expanded={overviewOpen}
              aria-controls="atlas-footprints-overview"
              className={[
                'inline-flex min-h-[34px] items-center gap-1.5 rounded-full border px-3 text-[12px] font-medium transition-colors',
                overviewOpen
                  ? 'border-accent/55 bg-surface text-ink'
                  : 'border-hairline bg-paper text-ink-muted hover:border-hairline-strong hover:text-ink',
              ].join(' ')}
            >
              <Globe2 className="h-3.5 w-3.5 text-postmark" aria-hidden="true" />
              <span>全局足迹</span>
            </button>

            {darkroomPhotos.length > 0 && (
              <button
                type="button"
                onClick={(event) => {
                  darkroomReturnFocusRef.current = event.currentTarget;
                  const activePhotoIdx =
                    activeStop?.mediaIds[0] !== undefined
                      ? (photoIndexByMediaId.get(activeStop.mediaIds[0]) ?? 0)
                      : 0;
                  setGradeError('');
                  setDarkroomIndex(activePhotoIdx);
                }}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-3 text-[12px] text-ink-muted transition-colors hover:border-hairline-strong hover:text-ink"
              >
                <Images className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                <span>暗房影集</span>
                <span className="tabular-nums-mono text-[11px]">{darkroomPhotos.length}</span>
              </button>
            )}

            {activeJourney && (
              <>
                <button
                  type="button"
                  onClick={() =>
                    downloadTextFile(
                      `${activeJourney.title || 'journey'}.gpx`,
                      buildJourneyGpx(activeJourney),
                      'application/gpx+xml;charset=utf-8',
                    )
                  }
                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-3 text-[12px] text-ink-muted transition-colors hover:border-hairline-strong hover:text-ink"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>GPX</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    downloadTextFile(
                      `${activeJourney.title || 'journey'}.geojson`,
                      buildJourneyGeoJson(activeJourney),
                      'application/geo+json;charset=utf-8',
                    )
                  }
                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-3 text-[12px] text-ink-muted transition-colors hover:border-hairline-strong hover:text-ink"
                >
                  <Route className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>GeoJSON</span>
                </button>
              </>
            )}
          </div>
        )}
      </header>

      {error && (
        <div
          role="alert"
          className="mb-4 rounded-[18px] border border-postmark/40 bg-surface px-4 py-3 text-[13.5px] text-postmark"
        >
          {error}
        </div>
      )}

      {/* Loading skeleton */}
      {loading && journeys.length === 0 ? (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1.58fr)_minmax(0,1fr)]">
          <div className="h-[440px] rounded-[24px] bg-surface" />
          <div className="space-y-4">
            <div className="h-44 rounded-[24px] bg-surface" />
            <div className="h-44 rounded-[24px] bg-surface" />
          </div>
        </div>
      ) : journeys.length === 0 ? (
        /* Compliant calm empty state WITH persistent AtlasMap canvas AND non-persistent read-only demo toggle */
        <div className="space-y-5">
          <section className="rounded-[24px] border border-hairline bg-surface/90 p-6 sm:p-8">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="max-w-[54ch]">
                <p className="m-0 text-[12px] tracking-[0.04em] text-postmark">行迹尚待落笔</p>
                <h2 className="mt-1 mb-0 text-[20px] font-medium tracking-[-0.02em] text-ink">
                  暂无公开旅图
                </h2>
                <p className="mt-2 mb-0 text-[13.5px] leading-relaxed text-ink-muted">
                  当前展馆尚未发布公开的旅途坐标，你可以随时在后台开启新旅程并上传沿途影像，也可以先漫游一组内置高山秋色样例。
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setPreviewDemo(true);
                    setActiveJourneyId(DEMO_JOURNEY_ID);
                    setActiveStopIndex(0);
                  }}
                  className="pill-cta-primary"
                >
                  <Sparkles className="h-4 w-4" aria-hidden="true" />
                  <span>漫游山海样例</span>
                </button>
                <a
                  href="/gallery"
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigate('/gallery');
                  }}
                  className="pill-cta-secondary no-underline"
                >
                  前往暗房影集
                </a>
              </div>
            </div>
          </section>

          <div className="h-[340px] w-full sm:h-[440px]">
            <Suspense fallback={<div className="h-full w-full rounded-[24px] bg-surface" />}>
              <LazyAtlasMap
                stops={[]}
                activeStopIndex={0}
                theme={theme}
                onSelectStop={() => {}}
                onManualInteract={() => {}}
              />
            </Suspense>
          </div>
        </div>
      ) : (
        <>
          {/* Optional Global Footprints Overview */}
          {overviewOpen && (
            <AtlasFootprintsOverview
              journeys={journeys}
              mediaById={mediaById}
              activeJourneyId={activeJourney?.id ?? ''}
              overviewMapMode={overviewMapMode}
              stats={footprintsStats}
              onSelectJourney={(id) => {
                handleSelectJourney(id);
              }}
              onToggleOverviewMapMode={() => {
                setPlaying(false);
                setOverviewMapMode((prev) => !prev);
              }}
            />
          )}

          {/* Single-Row Accessible Journey Switcher with Scroll-Edge Fade + Roving Arrow Nav */}
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div
              ref={tabScrollerRef}
              role="tablist"
              aria-label="切换旅程路线"
              data-scrollable={tabScrollState.scrollable ? 'true' : 'false'}
              data-fade-start={tabScrollState.fadeStart ? 'true' : 'false'}
              data-fade-end={tabScrollState.fadeEnd ? 'true' : 'false'}
              onKeyDown={handleTabKeyDown}
              className="atlas-tablist-scroller flex min-w-0 flex-1 flex-nowrap items-center gap-1.5 overflow-x-auto border-b border-hairline pb-0.5"
            >
              <span ref={tabStartSentinelRef} className="inline-block h-1 w-px shrink-0" aria-hidden="true" />
              {journeys.map((journey) => {
                const selected = journey.id === activeJourney?.id;
                return (
                  <button
                    key={journey.id}
                    ref={(el) => {
                      if (el) tabButtonRefs.current.set(journey.id, el);
                      else tabButtonRefs.current.delete(journey.id);
                    }}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => handleSelectJourney(journey.id)}
                    className={[
                      'inline-flex shrink-0 items-center gap-2 border-b-2 px-3.5 py-2.5 text-[13.5px] whitespace-nowrap transition-colors',
                      selected
                        ? 'border-accent font-medium text-ink'
                        : 'border-transparent text-ink-muted hover:text-ink',
                    ].join(' ')}
                  >
                    <span>{journey.title}</span>
                    <span className="tabular-nums-mono rounded-full bg-surface px-1.5 py-0.5 text-[10.5px] text-ink-muted">
                      {journey.stops.length}
                    </span>
                  </button>
                );
              })}
              <span ref={tabEndSentinelRef} className="inline-block h-1 w-px shrink-0" aria-hidden="true" />
            </div>

            {!isMobile && (
              <button
                type="button"
                onClick={handleToggleTheater}
                className="inline-flex min-h-[32px] shrink-0 items-center gap-1.5 rounded-full border border-hairline bg-paper px-3 text-[12px] text-ink-muted transition-colors hover:border-hairline-strong hover:text-ink"
              >
                <Layers className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                <span>{mapMode === 'theater' ? '返回分栏手记' : '全幅地图剧场'}</span>
              </button>
            )}
          </div>

          {/* Active Journey Summary Strip & Filter Bar */}
          {activeJourney && !mobileExpanded && (
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2.5 rounded-[20px] border border-hairline bg-surface/75 px-3.5 py-2.5 sm:mb-4 sm:px-4 sm:py-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  {activeJourney.subtitle && (
                    <span className="font-editorial-serif text-[14px] text-ink">
                      {activeJourney.subtitle}
                    </span>
                  )}
                  <span className="tabular-nums-mono text-[12px] text-ink-muted">
                    {activeJourneyDateRange || '未标注日期'} · {stops.length} 站
                    {activeJourneyDistanceKm > 0
                      ? ` · ${activeJourneyDistanceKm.toLocaleString('en-US')} km`
                      : ''}
                  </span>
                </div>
              </div>

              {(journeyRegions.length >= 2 || stops.length >= 4) && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {journeyRegions.length >= 2 && (
                    <div className="flex flex-wrap items-center gap-1" role="group" aria-label="按地域筛选站点">
                      <button
                        type="button"
                        onClick={() => setSelectedRegion(null)}
                        className={[
                          'rounded-full border px-2.5 py-1 text-[11.5px] transition-colors',
                          selectedRegion === null
                            ? 'border-accent/55 bg-paper font-medium text-ink'
                            : 'border-hairline bg-transparent text-ink-muted hover:text-ink',
                        ].join(' ')}
                      >
                        全部地域
                      </button>
                      {journeyRegions.slice(0, 5).map((r) => (
                        <button
                          key={r.name}
                          type="button"
                          onClick={() => setSelectedRegion((prev) => (prev === r.name ? null : r.name))}
                          className={[
                            'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11.5px] transition-colors',
                            selectedRegion === r.name
                              ? 'border-accent/55 bg-paper font-medium text-ink'
                              : 'border-hairline bg-transparent text-ink-muted hover:text-ink',
                          ].join(' ')}
                        >
                          <MapPin className="h-3 w-3 text-postmark" aria-hidden="true" />
                          <span>{r.name}</span>
                        </button>
                      ))}
                    </div>
                  )}

                  {stops.length >= 4 && (
                    <label className="relative inline-flex items-center">
                      <Search
                        className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-ink-muted"
                        aria-hidden="true"
                      />
                      <input
                        type="search"
                        value={filterQuery}
                        onChange={(e) => setFilterQuery(e.target.value)}
                        placeholder="搜索站点或手记…"
                        aria-label="筛选本站旅程卡片"
                        className="h-8 w-[158px] rounded-full border border-hairline bg-paper pr-7 pl-7 text-[12px] text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none sm:w-[186px]"
                      />
                      {filterQuery && (
                        <button
                          type="button"
                          onClick={() => setFilterQuery('')}
                          aria-label="清除搜索"
                          className="absolute right-2 inline-flex h-5 w-5 items-center justify-center rounded-full text-ink-muted hover:text-ink"
                        >
                          <X className="h-3 w-3" aria-hidden="true" />
                        </button>
                      )}
                    </label>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Desktop Timeline Playback Scrubber (Top / Main Workspace Control) */}
          {!isMobile && (
            <AtlasTimelineBar
              stops={stops}
              activeStopIndex={clampedStopIndex}
              playing={playing}
              speed={playbackSpeed}
              showStationPills
              onSelectStop={handleSelectStop}
              onStartPlayback={handleStartPlayback}
              onStopPlayback={handleStopPlayback}
              onCycleSpeed={handleCycleSpeed}
            />
          )}

          {/* Main Interactive Split Workspace (61% Map + 39% Journal Rail on Desktop; Map + Collapsible Drawer on Mobile) */}
          <div
            className={
              isMobile
                ? 'flex flex-col gap-3'
                : mapMode === 'theater'
                  ? 'grid grid-cols-1 gap-5'
                  : 'grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1.58fr)_minmax(0,1fr)]'
            }
          >
            {/* Map Pane */}
            <div
              className={
                isMobile
                  ? drawerOpen
                    ? 'h-[164px] w-full'
                    : 'h-[280px] w-full'
                  : mapMode === 'theater'
                    ? 'h-[calc(100vh-220px)] min-h-[520px] max-h-[760px] w-full'
                    : 'lg:sticky lg:top-[84px] h-[calc(100vh-195px)] min-h-[480px] max-h-[720px] w-full'
              }
            >
              <Suspense fallback={<div className="h-full w-full rounded-[24px] bg-surface" />}>
                <LazyAtlasMap
                  stops={stops}
                  activeStopIndex={clampedStopIndex}
                  theme={theme}
                  onSelectStop={handleSelectStop}
                  onManualInteract={handleManualInteract}
                  allJourneys={journeys}
                  activeJourneyId={activeJourney?.id}
                  overviewMode={overviewMapMode}
                  playing={playing}
                  mediaById={mediaByIdRecord}
                  shareToken={shareToken}
                  onSelectJourney={handleSelectJourney}
                  mapMode={mapMode}
                  onToggleTheater={!isMobile ? handleToggleTheater : undefined}
                />
              </Suspense>
            </div>

            {/* Mobile compact Drawer toggle + Timeline playback strip */}
            {isMobile && (
              <div>
                {stops.length > 1 && (
                  <button
                    type="button"
                    aria-expanded={drawerOpen}
                    onClick={() => setDrawerOpen((prev) => !prev)}
                    className="mb-2 flex w-full items-center justify-between rounded-[16px] border border-hairline bg-surface px-4 py-2 text-[13px] font-medium text-ink"
                  >
                    <span>
                      {drawerOpen
                        ? `收起手记（共 ${stops.length} 站）`
                        : `展开手记（第 ${clampedStopIndex + 1} / ${stops.length} 站）`}
                    </span>
                    {drawerOpen ? (
                      <ChevronDown className="h-4 w-4 text-ink-muted" aria-hidden="true" />
                    ) : (
                      <ChevronUp className="h-4 w-4 text-ink-muted" aria-hidden="true" />
                    )}
                  </button>
                )}

                <AtlasTimelineBar
                  stops={stops}
                  activeStopIndex={clampedStopIndex}
                  playing={playing}
                  speed={playbackSpeed}
                  compact
                  showStationPills={!mobileExpanded}
                  onSelectStop={handleSelectStop}
                  onStartPlayback={handleStartPlayback}
                  onStopPlayback={handleStopPlayback}
                  onCycleSpeed={handleCycleSpeed}
                />
              </div>
            )}

            {/* Journal Story Rail */}
            <div
              role="region"
              aria-label="沿途手记卡片"
              className={
                mobileExpanded
                  ? 'space-y-1.5'
                  : mapMode === 'theater' && !isMobile
                    ? 'grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3'
                    : 'space-y-4'
              }
            >
              {filteredStopEntries.length === 0 ? (
                <div className="rounded-[24px] border border-hairline bg-surface p-6 text-center">
                  <p className="m-0 text-[14px] text-ink-muted">没有找到符合当前筛选条件的停驻站点。</p>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedRegion(null);
                      setFilterQuery('');
                    }}
                    className="pill-cta-secondary mt-3"
                  >
                    清除筛选条件
                  </button>
                </div>
              ) : (
                filteredStopEntries.map(({ stop, index }) => {
                  const isActive = index === clampedStopIndex;
                  const hideOnCollapsedMobile = isMobile && !drawerOpen && !isActive;
                  const compactMobile = isMobile;
                  const prevStop = index > 0 ? stops[index - 1] : undefined;
                  const segmentKm =
                    prevStop &&
                    isValidCoord(prevStop.lat, prevStop.lng) &&
                    isValidCoord(stop.lat, stop.lng)
                      ? Math.round(haversineKm(prevStop, stop))
                      : 0;

                  return (
                    <AtlasStopCard
                      key={stop.id}
                      stop={stop}
                      index={index}
                      isActive={isActive}
                      hideOnCollapsedMobile={hideOnCollapsedMobile}
                      compactMobile={compactMobile}
                      segmentKm={segmentKm}
                      shareToken={shareToken}
                      journeyId={activeJourney?.id ?? ''}
                      mediaById={mediaById}
                      photoIndexByMediaId={photoIndexByMediaId}
                      copiedStopId={copiedStopId}
                      exportingPostcardStopId={exportingPostcardStopId}
                      cardRef={(el) => {
                        if (el) stopCardRefs.current.set(stop.id, el);
                        else stopCardRefs.current.delete(stop.id);
                      }}
                      onSelectStop={() => handleSelectStop(index)}
                      onOpenDarkroom={(photoIdx, triggerEl) => {
                        darkroomReturnFocusRef.current = triggerEl;
                        setGradeError('');
                        setDarkroomIndex(photoIdx);
                      }}
                      onNavigate={onNavigate}
                      onCopyLink={(stopId) => void handleCopyLink(stopId)}
                      onExportPostcard={(s, i, media) => void handleExportPostcard(s, i, media)}
                    />
                  );
                })
              )}
            </div>
          </div>
        </>
      )}

      {/* Darkroom Full-Frame Photo Viewer with Observatory + PhotoGrade + Gallery Handoff */}
      <DarkroomDialog
        photos={darkroomPhotos}
        activeIndex={darkroomIndex}
        onChangeIndex={setDarkroomIndex}
        onClose={() => {
          setDarkroomIndex(null);
          setGradeError('');
        }}
        returnFocusEl={darkroomReturnFocusRef.current}
        renderActions={(photo) => {
          const stop = stopByMediaId.get(photo.id);
          const obsHref = buildDarkroomObservatoryHref(photo, stop);
          const twilightHref = buildDarkroomTwilightHref(photo, stop);
          const busy = gradeBusyId === photo.id;
          return (
            <div className="flex flex-col gap-2.5">
              <div className="flex flex-wrap items-center gap-2">
                {obsHref && (
                  <button
                    type="button"
                    onClick={() => {
                      setDarkroomIndex(null);
                      onNavigate(obsHref);
                    }}
                    className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-white/20 bg-white/10 px-3.5 text-[12px] font-medium text-white transition-colors hover:bg-white/18"
                  >
                    <Compass className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>回望当夜星空</span>
                  </button>
                )}

                {twilightHref && (
                  <button
                    type="button"
                    onClick={() => {
                      setDarkroomIndex(null);
                      onNavigate(twilightHref);
                    }}
                    className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-white/20 bg-white/10 px-3.5 text-[12px] font-medium text-white transition-colors hover:bg-white/18"
                  >
                    <Sunrise className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>晨昏光影</span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSendToPhotoGrade(photo)}
                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full bg-white px-3.5 text-[12px] font-medium text-[#131314] transition-opacity hover:opacity-90 disabled:opacity-50"
                >
                  <Palette className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{busy ? '正在送入调色工坊…' : '在调色工坊打开'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setDarkroomIndex(null);
                    onNavigate('/gallery');
                  }}
                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-white/15 bg-transparent px-3 text-[12px] text-white/80 transition-colors hover:border-white/30 hover:text-white"
                >
                  <Images className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>暗房影集</span>
                </button>
              </div>
              {gradeError && (
                <p role="alert" className="m-0 text-[12px] text-[#f2b8b5]">
                  {gradeError}
                </p>
              )}
            </div>
          );
        }}
      />
    </div>
  );
}

export default AtlasPage;
