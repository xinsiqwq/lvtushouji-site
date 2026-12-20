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
  Bookmark,
  CalendarClock,
  Check,
  ChevronDown,
  ChevronUp,
  CloudOff,
  Columns2,
  Compass,
  Download,
  GitMerge,
  Globe2,
  Images,
  Layers,
  LogIn,
  MapPin,
  MessageSquare,
  Orbit,
  Palette,
  Receipt,
  Route,
  Search,
  Send,
  Sparkles,
  Stamp,
  Sunrise,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { localDay } from '../../../shared/dates';
import { AVATAR_PRESET_META } from '../../../shared/sandstorm-ranks';
import type {
  Journey,
  JourneyCommentItem,
  JourneyCommentsResponse,
  Library,
  Media,
  Stop,
  UserBookmarkItem,
  UserBookmarksResponse,
} from '../../../shared/types';
import type {
  ResourceMemberRecord,
  ResourceMemberRole,
  ShootPlanRecord,
} from '../../../shared/v70-contracts';
import { CelestialFieldBackdrop } from '../../components/CelestialFieldBackdrop';
import { copyTextSafe } from '../../components/clipboard-safe';
import { DarkroomDialog, type DarkroomPhoto } from '../../components/DarkroomDialog';
import { logClientEvent } from '../../lib/logger';
import { ApiClientError, apiJson } from '../../lib/api';
import { useAuth } from '../../lib/auth-context';
import {
  fetchCachedJson,
  getCachedSnapshot,
  invalidateLibraryAndAuthzCaches,
} from '../../lib/data-cache';
import {
  listOfflinePlans,
  removeOfflinePlan,
  saveOfflinePlanWithStatus,
  type OfflineShootPlanRecord,
} from '../../lib/offline-plans-db';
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
import { RevisitCompareDrawer } from './RevisitCompareDrawer';
import { buildJourneyGeoJson, buildJourneyGpx, downloadTextFile } from './route-export';
import { TripConflictResolver } from './TripConflictResolver';
import { TripExpenseLedger } from './TripExpenseLedger';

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
  const { user, isAdmin, openAuthDialog } = useAuth();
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

  // User bookmarks & journey comments
  const [bookmarkedJourneyIds, setBookmarkedJourneyIds] = useState<Set<string>>(() => new Set());
  const [bookmarkedMediaIds, setBookmarkedMediaIds] = useState<Set<string>>(() => new Set());
  const [bookmarkBusy, setBookmarkBusy] = useState(false);
  const [photoBookmarkBusyId, setPhotoBookmarkBusyId] = useState<string | null>(null);
  const [comments, setComments] = useState<JourneyCommentItem[]>([]);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [commentsError, setCommentsError] = useState('');
  const [commentDraft, setCommentDraft] = useState('');
  const [commentSubmitting, setCommentSubmitting] = useState(false);
  const [commentSubmitError, setCommentSubmitError] = useState('');
  const [deletingCommentId, setDeletingCommentId] = useState<string | null>(null);

  // V5.2–V7.0 collaborative trip panels (planner, members, ledger, conflicts, revisit, universe)
  const [activeToolPanel, setActiveToolPanel] = useState<
    null | 'planner' | 'members' | 'ledger' | 'conflicts'
  >(null);
  const [revisitDrawerOpen, setRevisitDrawerOpen] = useState(false);
  const [journeyPlans, setJourneyPlans] = useState<ShootPlanRecord[]>([]);
  const [offlinePlans, setOfflinePlans] = useState<OfflineShootPlanRecord[]>([]);
  const [plansLoading, setPlansLoading] = useState(false);
  const [plansNotice, setPlansNotice] = useState('');
  const [members, setMembers] = useState<ResourceMemberRecord[]>([]);
  const [membersLoading, setMembersLoading] = useState(false);
  const [membersError, setMembersError] = useState('');
  const [inviteUsername, setInviteUsername] = useState('');
  const [inviteRole, setInviteRole] = useState<ResourceMemberRole>('collaborator');
  const [inviteBusy, setInviteBusy] = useState(false);
  const [revokingUserId, setRevokingUserId] = useState<string | null>(null);
  const [planetBusy, setPlanetBusy] = useState(false);
  const [planetStatus, setPlanetStatus] = useState('');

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

  const requestSeqRef = useRef(0);
  const [libraryFresh, setLibraryFresh] = useState(false);
  const authScopeKey = `${user?.id ?? ''}:${isAdmin ? '1' : '0'}`;

  const loadLibrary = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    const cached = getCachedSnapshot<Library>(libraryUrl);
    setLibraryFresh(false);
    if (cached) {
      setLibrary(cached);
      setLoading(false);
    } else {
      setLibrary(null);
      setLoading(true);
    }
    setError('');
    try {
      const data = await fetchCachedJson<Library>(libraryUrl, {
        onRevalidated: (fresh) => {
          if (seq !== requestSeqRef.current) return;
          setLibrary(fresh as Library);
          setLibraryFresh(true);
        },
      });
      if (seq !== requestSeqRef.current) return;
      setLibrary(data);
      if (!cached) {
        setLibraryFresh(true);
      }
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (!cached) {
        setError(err instanceof Error ? err.message : '加载旅图档案失败');
      }
      setLibraryFresh(true);
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [authScopeKey, libraryUrl]);

  useEffect(() => {
    void loadLibrary();
    return () => {
      requestSeqRef.current += 1;
    };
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

  // Synchronize initial journey/stop selection from URL search parameters without overriding manual tab switches.
  // Only lock `syncedQueryRef` once the requested journey/stop is actually found OR fresh revalidated data arrived,
  // so stale SWR snapshots never permanently swallow newly published deep-link targets.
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
      const stopContainer = targetJourney ?? journeys[0];
      const stopIdx =
        stopContainer && stopParam
          ? stopContainer.stops.findIndex((s) => s.id === stopParam)
          : -1;
      if (stopIdx >= 0) {
        setActiveStopIndex(stopIdx);
      }

      const journeyMatched = !journeyParam || Boolean(targetJourney);
      const stopMatched = !stopParam || stopIdx >= 0;
      if ((journeyMatched && stopMatched) || libraryFresh) {
        syncedQueryRef.current = querySig;
        if (journeyParam || stopParam) {
          if (journeyMatched && stopMatched) {
            logClientEvent('info', 'atlas', '旅图深链定位成功', {
              meta: { journeyId: targetJourney?.id ?? stopContainer?.id, stopId: stopParam ?? null },
            });
          } else {
            logClientEvent('warn', 'atlas', '旅图深链目标未命中，已回退默认旅程', {
              meta: { requestedJourney: journeyParam, requestedStop: stopParam, journeyCount: journeys.length },
            });
          }
        }
      }
    }
  }, [journeys, libraryFresh, search]);

  const activeJourney = useMemo(
    () => journeys.find((j) => j.id === activeJourneyId) ?? journeys[0] ?? null,
    [activeJourneyId, journeys],
  );

  const canSocializeJourney = Boolean(
    activeJourney && activeJourney.id !== DEMO_JOURNEY_ID && activeJourney.visibility === 'public',
  );

  const applyBookmarkList = useCallback((items: readonly UserBookmarkItem[]) => {
    const jIds = new Set<string>();
    const mIds = new Set<string>();
    for (const item of items) {
      if (item.kind === 'journey') jIds.add(item.targetId);
      else if (item.kind === 'media') mIds.add(item.targetId);
    }
    setBookmarkedJourneyIds(jIds);
    setBookmarkedMediaIds(mIds);
  }, []);

  useEffect(() => {
    if (!user?.id) {
      setBookmarkedJourneyIds(new Set());
      setBookmarkedMediaIds(new Set());
      return;
    }
    let cancelled = false;
    apiJson<UserBookmarksResponse>('/api/account/bookmarks', { cache: 'no-store' })
      .then((res) => {
        if (!cancelled) {
          applyBookmarkList(Array.isArray(res.bookmarks) ? res.bookmarks : []);
        }
      })
      .catch(() => {
        /* Ignore bookmark load failures so atlas browsing stays resilient */
      });
    return () => {
      cancelled = true;
    };
  }, [applyBookmarkList, user?.id]);

  useEffect(() => {
    if (!activeJourney || activeJourney.id === DEMO_JOURNEY_ID || activeJourney.visibility !== 'public') {
      setComments([]);
      setCommentsLoading(false);
      setCommentsError('');
      setCommentSubmitError('');
      return;
    }
    let cancelled = false;
    setCommentsLoading(true);
    setCommentsError('');
    setCommentSubmitError('');
    apiJson<JourneyCommentsResponse>(
      `/api/journeys/${encodeURIComponent(activeJourney.id)}/comments`,
      { cache: 'no-store' },
    )
      .then((res) => {
        if (!cancelled) {
          setComments(Array.isArray(res.comments) ? res.comments : []);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setComments([]);
          setCommentsError(err instanceof Error ? err.message : '加载旅途足迹留言失败');
        }
      })
      .finally(() => {
        if (!cancelled) setCommentsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeJourney]);

  const handleToggleJourneyBookmark = useCallback(async () => {
    if (!activeJourney || activeJourney.id === DEMO_JOURNEY_ID || activeJourney.visibility !== 'public') {
      return;
    }
    if (!user) {
      openAuthDialog({ reason: '登录后即可收藏喜欢的旅途路线' });
      return;
    }
    if (bookmarkBusy) return;
    setBookmarkBusy(true);
    try {
      const res = await apiJson<{ bookmarked: boolean; bookmarks: UserBookmarkItem[] }>(
        '/api/account/bookmarks/toggle',
        {
          method: 'POST',
          json: { kind: 'journey', targetId: activeJourney.id },
        },
      );
      if (Array.isArray(res.bookmarks)) {
        applyBookmarkList(res.bookmarks);
      }
    } catch {
      /* ignore transient error */
    } finally {
      setBookmarkBusy(false);
    }
  }, [activeJourney, applyBookmarkList, bookmarkBusy, openAuthDialog, user]);

  const handleToggleMediaBookmark = useCallback(
    async (photo: DarkroomPhoto) => {
      if (!canSocializeJourney) return;
      if (!user) {
        openAuthDialog({ reason: '登录后即可收藏喜欢的摄影作品' });
        return;
      }
      if (photoBookmarkBusyId === photo.id) return;
      setPhotoBookmarkBusyId(photo.id);
      try {
        const res = await apiJson<{ bookmarked: boolean; bookmarks: UserBookmarkItem[] }>(
          '/api/account/bookmarks/toggle',
          {
            method: 'POST',
            json: { kind: 'media', targetId: photo.id },
          },
        );
        if (Array.isArray(res.bookmarks)) {
          applyBookmarkList(res.bookmarks);
        }
      } catch {
        /* ignore transient error */
      } finally {
        setPhotoBookmarkBusyId(null);
      }
    },
    [applyBookmarkList, canSocializeJourney, openAuthDialog, photoBookmarkBusyId, user],
  );

  const handlePostComment = useCallback(
    async (event: React.FormEvent) => {
      event.preventDefault();
      if (!activeJourney || !canSocializeJourney || commentSubmitting) return;
      if (!user) {
        openAuthDialog({ reason: '登录后即可在公开旅途下留下足迹留言' });
        return;
      }
      const trimmed = commentDraft.trim();
      const charCount = [...trimmed].length;
      if (charCount < 1 || charCount > 300) {
        setCommentSubmitError('留言内容需为 1～300 个字符。');
        return;
      }
      setCommentSubmitting(true);
      setCommentSubmitError('');
      try {
        const res = await apiJson<{ comment: JourneyCommentItem }>(
          `/api/journeys/${encodeURIComponent(activeJourney.id)}/comments`,
          {
            method: 'POST',
            json: { content: trimmed },
          },
        );
        if (res?.comment) {
          setComments((prev) => [res.comment, ...prev]);
          setCommentDraft('');
        }
      } catch (err) {
        setCommentSubmitError(err instanceof Error ? err.message : '留言发布失败，请稍后重试');
      } finally {
        setCommentSubmitting(false);
      }
    },
    [activeJourney, canSocializeJourney, commentDraft, commentSubmitting, openAuthDialog, user],
  );

  const handleDeleteComment = useCallback(
    async (commentId: string) => {
      if (!activeJourney || !canSocializeJourney || deletingCommentId) return;
      setDeletingCommentId(commentId);
      setCommentsError('');
      try {
        await apiJson<{ ok: boolean }>(
          `/api/journeys/${encodeURIComponent(activeJourney.id)}/comments/${encodeURIComponent(commentId)}`,
          { method: 'DELETE' },
        );
        setComments((prev) => prev.filter((item) => item.id !== commentId));
      } catch (err) {
        setCommentsError(err instanceof Error ? err.message : '删除留言失败');
      } finally {
        setDeletingCommentId(null);
      }
    },
    [activeJourney, canSocializeJourney, deletingCommentId],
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
      const ok = await copyTextSafe(url);
      if (ok) {
        setCopiedStopId(stopId);
        window.setTimeout(() => {
          setCopiedStopId((curr) => (curr === stopId ? null : curr));
        }, 2000);
      } else {
        setGradeError('浏览器未授予剪贴板权限，请手动从地址栏复制当前站点链接。');
        logClientEvent('warn', 'atlas', '旅图站点链接写入剪贴板失败', {
          meta: { journeyId: activeJourney.id, stopId },
        });
      }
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
        logClientEvent('info', 'atlas', '旅图明信片导出完成', {
          meta: { journeyId: activeJourney.id, stopId: stop.id },
        });
      } catch (err) {
        logClientEvent('warn', 'atlas', '旅图明信片导出失败', {
          meta: {
            journeyId: activeJourney.id,
            stopId: stop.id,
            reason: err instanceof Error ? err.message.slice(0, 140) : String(err),
          },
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

  const isRealJourney = Boolean(activeJourney && activeJourney.id !== DEMO_JOURNEY_ID);

  useEffect(() => {
    setActiveToolPanel(null);
    setPlanetStatus('');
    setMembersError('');
    setPlansNotice('');
  }, [activeJourney?.id]);

  // Load shoot plans + user-partitioned opt-in offline plans when planner panel opens
  const loadJourneyPlans = useCallback(async () => {
    if (!activeJourney || !isRealJourney || !user?.id) {
      setJourneyPlans([]);
      setOfflinePlans([]);
      return;
    }
    setPlansLoading(true);
    setPlansNotice('');
    try {
      const [offlineList, cloudRes] = await Promise.all([
        listOfflinePlans(user.id),
        apiJson<{ plans: ShootPlanRecord[] }>(
          `/api/planner/plans?journeyId=${encodeURIComponent(activeJourney.id)}`,
          { cache: 'no-store' },
        ).catch(() => null),
      ]);
      setOfflinePlans(
        offlineList.filter((p) => !p.journeyId || p.journeyId === activeJourney.id),
      );
      if (cloudRes && Array.isArray(cloudRes.plans)) {
        setJourneyPlans(cloudRes.plans);
      } else {
        setJourneyPlans([]);
        if (offlineList.length > 0) {
          setPlansNotice('当前处于离线模式，仅展示你已手动授权缓存到本地的外拍计划。');
        }
      }
    } finally {
      setPlansLoading(false);
    }
  }, [activeJourney, isRealJourney, user?.id]);

  useEffect(() => {
    if (activeToolPanel === 'planner') {
      void loadJourneyPlans();
    }
  }, [activeToolPanel, loadJourneyPlans]);

  const handleToggleOfflinePlan = useCallback(
    async (plan: ShootPlanRecord, isCached: boolean) => {
      if (!user?.id) return;
      if (isCached) {
        await removeOfflinePlan(user.id, plan.id);
        setPlansNotice(`已从本机离线缓存移除「${plan.title}」。`);
      } else {
        const saved = await saveOfflinePlanWithStatus(user.id, { ...plan, optInOffline: true });
        setPlansNotice(
          saved === 'memory'
            ? '仅暂存在此页面，刷新或关闭后将丢失。请保持页面打开并重试保存。'
            : saved === 'stored'
            ? `已将「${plan.title}」手动缓存到本机离线库（登出时将自动清除）。`
            : '未能写入本机离线缓存。',
        );
      }
      const nextOffline = await listOfflinePlans(user.id);
      setOfflinePlans(
        nextOffline.filter((p) => !p.journeyId || p.journeyId === activeJourney?.id),
      );
    },
    [activeJourney?.id, user?.id],
  );

  // Collaborator members drawer
  const loadMembers = useCallback(async () => {
    if (!activeJourney || !isRealJourney || (!user && !isAdmin)) {
      setMembers([]);
      return;
    }
    setMembersLoading(true);
    setMembersError('');
    try {
      const res = await apiJson<{ members: ResourceMemberRecord[] }>(
        `/api/journeys/${encodeURIComponent(activeJourney.id)}/members`,
        { cache: 'no-store' },
      );
      setMembers(Array.isArray(res.members) ? res.members : []);
    } catch (err) {
      setMembers([]);
      if (err instanceof ApiClientError && (err.status === 401 || err.status === 403)) {
        setMembersError('仅旅程所有者或受邀成员可查看与管理协作者列表。');
      } else {
        setMembersError(err instanceof Error ? err.message : '加载协作者列表失败');
      }
    } finally {
      setMembersLoading(false);
    }
  }, [activeJourney, isAdmin, isRealJourney, user]);

  useEffect(() => {
    if (activeToolPanel === 'members') {
      void loadMembers();
    }
  }, [activeToolPanel, loadMembers]);

  const handleInviteCollaborator = useCallback(
    async (event: React.FormEvent) => {
      event.preventDefault();
      if (!activeJourney || !isRealJourney || inviteBusy) return;
      const uname = inviteUsername.trim();
      if (!uname) {
        setMembersError('请输入要邀请的用户名。');
        return;
      }
      setInviteBusy(true);
      setMembersError('');
      try {
        await apiJson<{ member: ResourceMemberRecord }>(
          `/api/journeys/${encodeURIComponent(activeJourney.id)}/members`,
          {
            method: 'POST',
            json: { username: uname, role: inviteRole },
          },
        );
        setInviteUsername('');
        invalidateLibraryAndAuthzCaches();
        await loadMembers();
      } catch (err) {
        setMembersError(err instanceof Error ? err.message : '邀请协作者失败');
      } finally {
        setInviteBusy(false);
      }
    },
    [activeJourney, inviteBusy, inviteRole, inviteUsername, isRealJourney, loadMembers],
  );

  const handleRevokeCollaborator = useCallback(
    async (targetUserId: string) => {
      if (!activeJourney || !isRealJourney || revokingUserId) return;
      setRevokingUserId(targetUserId);
      setMembersError('');
      try {
        await apiJson<{ ok: boolean }>(
          `/api/journeys/${encodeURIComponent(activeJourney.id)}/members/${encodeURIComponent(targetUserId)}`,
          { method: 'DELETE' },
        );
        invalidateLibraryAndAuthzCaches();
        await loadMembers();
      } catch (err) {
        setMembersError(err instanceof Error ? err.message : '移除协作者失败');
      } finally {
        setRevokingUserId(null);
      }
    },
    [activeJourney, isRealJourney, loadMembers, revokingUserId],
  );

  const handleCollectJourneyToPlanet = useCallback(async () => {
    if (!activeJourney || !isRealJourney || planetBusy) return;
    if (!user) {
      openAuthDialog({ reason: '登录后即可将旅途收进你的私人 3D 星球' });
      return;
    }
    setPlanetBusy(true);
    setPlanetStatus('');
    try {
      await apiJson('/api/universe/me/exhibits', {
        method: 'POST',
        json: {
          sourceKind: 'journey',
          targetId: activeJourney.id,
          label: activeJourney.title.slice(0, 80),
          note: (activeJourney.subtitle || '').slice(0, 300),
          visibility: 'private',
        },
      });
      setPlanetStatus('已收进我的星球（默认私密，可在星球编辑面板公开）');
    } catch (err) {
      setPlanetStatus(err instanceof Error ? err.message : '收进我的星球失败');
    } finally {
      setPlanetBusy(false);
    }
  }, [activeJourney, isRealJourney, openAuthDialog, planetBusy, user]);

  const buildActiveStopPlannerHref = useCallback((): string => {
    const params = new URLSearchParams({ tool: 'twilight' });
    if (activeStop && isValidCoord(activeStop.lat, activeStop.lng)) {
      params.set('lat', activeStop.lat.toFixed(4));
      params.set('lng', activeStop.lng.toFixed(4));
      if (activeStop.name) params.set('place', activeStop.name);
      if (activeStop.date && /^\d{4}-\d{2}-\d{2}/.test(activeStop.date)) {
        params.set('date', activeStop.date.slice(0, 10));
      }
    }
    if (activeJourney && isRealJourney) {
      params.set('journeyId', activeJourney.id);
    }
    if (activeStop?.id) {
      params.set('stopId', activeStop.id);
    }
    return `/toolkit?${params.toString()}`;
  }, [activeJourney, activeStop, isRealJourney]);

  const activeJourneyMedia = useMemo(() => {
    if (!activeJourney) return [];
    const seen = new Set<string>();
    const list: Media[] = [];
    for (const s of activeJourney.stops) {
      for (const mid of s.mediaIds) {
        if (seen.has(mid)) continue;
        const m = mediaById.get(mid);
        if (m) {
          seen.add(mid);
          list.push(m);
        }
      }
    }
    return list;
  }, [activeJourney, mediaById]);

  const mobileExpanded = isMobile && drawerOpen;

  return (
    <div className="relative min-h-[calc(100dvh_-_var(--nav-height))] overflow-x-clip">
      <CelestialFieldBackdrop variant="workspace" fixed />
      <div
        className={
          mobileExpanded
            ? 'relative z-10 mx-auto max-w-[1380px] px-3 pt-2 pb-10'
            : 'relative z-10 mx-auto max-w-[1380px] px-4 pt-3.5 pb-16 sm:px-6 sm:pt-6 lg:px-8'
        }
      >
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
                {canSocializeJourney && (
                  <button
                    type="button"
                    disabled={bookmarkBusy}
                    aria-pressed={bookmarkedJourneyIds.has(activeJourney.id)}
                    onClick={() => void handleToggleJourneyBookmark()}
                    className={[
                      'inline-flex min-h-[34px] items-center gap-1.5 rounded-full border px-3 text-[12px] font-medium transition-colors disabled:opacity-50',
                      bookmarkedJourneyIds.has(activeJourney.id)
                        ? 'border-postmark/50 bg-postmark/10 text-postmark'
                        : 'border-hairline bg-paper text-ink-muted hover:border-hairline-strong hover:text-ink',
                    ].join(' ')}
                  >
                    <Bookmark
                      className={`h-3.5 w-3.5 ${bookmarkedJourneyIds.has(activeJourney.id) ? 'fill-current' : ''}`}
                      aria-hidden="true"
                    />
                    <span>{bookmarkedJourneyIds.has(activeJourney.id) ? '已收藏' : '收藏旅途'}</span>
                  </button>
                )}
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
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2.5 rounded-[20px] border border-hairline bg-surface/90 px-3.5 py-2.5 sm:mb-4 sm:px-4 sm:py-3">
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

          {/* V5.2–V7.0 Concise Field Planner, Collaboration, AA Ledger, Conflict, Revisit & Passport Strip */}
          {activeJourney && isRealJourney && !mobileExpanded && (
            <div
              aria-label="行程外拍与协同工具栏"
              className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-[18px] border border-hairline bg-paper/85 px-3.5 py-2 sm:mb-4"
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => onNavigate(buildActiveStopPlannerHref())}
                  className="inline-flex min-h-[30px] items-center gap-1.5 rounded-full border border-hairline bg-surface px-3 text-[12px] font-medium text-ink transition-colors hover:border-accent/50 hover:text-accent"
                >
                  <Sunrise className="h-3.5 w-3.5 text-postmark" aria-hidden="true" />
                  <span>制定外拍计划</span>
                </button>

                {user && (
                  <button
                    type="button"
                    aria-pressed={activeToolPanel === 'planner'}
                    onClick={() =>
                      setActiveToolPanel((prev) => (prev === 'planner' ? null : 'planner'))
                    }
                    className={[
                      'inline-flex min-h-[30px] items-center gap-1.5 rounded-full border px-3 text-[12px] transition-colors',
                      activeToolPanel === 'planner'
                        ? 'border-accent/55 bg-accent/10 font-medium text-accent'
                        : 'border-hairline bg-surface text-ink-muted hover:text-ink',
                    ].join(' ')}
                  >
                    <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>外拍计划卡</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setRevisitDrawerOpen(true)}
                  className="inline-flex min-h-[30px] items-center gap-1.5 rounded-full border border-hairline bg-surface px-3 text-[12px] text-ink-muted transition-colors hover:border-hairline-strong hover:text-ink"
                >
                  <Columns2 className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                  <span>历年复拍</span>
                </button>

                {(user || isAdmin) && (
                  <>
                    <button
                      type="button"
                      aria-pressed={activeToolPanel === 'members'}
                      onClick={() =>
                        setActiveToolPanel((prev) => (prev === 'members' ? null : 'members'))
                      }
                      className={[
                        'inline-flex min-h-[30px] items-center gap-1.5 rounded-full border px-3 text-[12px] transition-colors',
                        activeToolPanel === 'members'
                          ? 'border-accent/55 bg-accent/10 font-medium text-accent'
                          : 'border-hairline bg-surface text-ink-muted hover:text-ink',
                      ].join(' ')}
                    >
                      <Users className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>协作者</span>
                    </button>

                    <button
                      type="button"
                      aria-pressed={activeToolPanel === 'ledger'}
                      onClick={() =>
                        setActiveToolPanel((prev) => (prev === 'ledger' ? null : 'ledger'))
                      }
                      className={[
                        'inline-flex min-h-[30px] items-center gap-1.5 rounded-full border px-3 text-[12px] transition-colors',
                        activeToolPanel === 'ledger'
                          ? 'border-accent/55 bg-accent/10 font-medium text-accent'
                          : 'border-hairline bg-surface text-ink-muted hover:text-ink',
                      ].join(' ')}
                    >
                      <Receipt className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>AA 账本</span>
                    </button>

                    <button
                      type="button"
                      aria-pressed={activeToolPanel === 'conflicts'}
                      onClick={() =>
                        setActiveToolPanel((prev) => (prev === 'conflicts' ? null : 'conflicts'))
                      }
                      className={[
                        'inline-flex min-h-[30px] items-center gap-1.5 rounded-full border px-3 text-[12px] transition-colors',
                        activeToolPanel === 'conflicts'
                          ? 'border-postmark/55 bg-postmark/10 font-medium text-postmark'
                          : 'border-hairline bg-surface text-ink-muted hover:text-ink',
                      ].join(' ')}
                    >
                      <GitMerge className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>冲突合并</span>
                    </button>
                  </>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={planetBusy}
                  onClick={() => void handleCollectJourneyToPlanet()}
                  className="inline-flex min-h-[30px] items-center gap-1.5 rounded-full border border-hairline bg-surface px-3 text-[12px] text-ink-muted transition-colors hover:border-accent/50 hover:text-accent disabled:opacity-50"
                >
                  <Orbit className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                  <span>{planetBusy ? '收藏中…' : '收进我的星球'}</span>
                </button>

                <a
                  href="/passport"
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                    e.preventDefault();
                    onNavigate('/passport');
                  }}
                  className="inline-flex min-h-[30px] items-center gap-1.5 rounded-full border border-hairline bg-surface px-3 text-[12px] text-ink-muted no-underline transition-colors hover:border-hairline-strong hover:text-ink"
                >
                  <Stamp className="h-3.5 w-3.5 text-postmark" aria-hidden="true" />
                  <span>旅行护照</span>
                </a>
              </div>
            </div>
          )}

          {planetStatus && (
            <p
              role="status"
              className="mb-3 rounded-[14px] border border-accent/35 bg-surface px-4 py-2 text-[12.5px] text-accent"
            >
              {planetStatus}
            </p>
          )}

          {/* Field Shoot Plans + Opt-in Offline Cache Drawer */}
          {activeToolPanel === 'planner' && activeJourney && isRealJourney && user && (
            <section
              aria-label="外拍计划卡与离线缓存"
              className="mb-4 rounded-[22px] border border-hairline bg-surface/95 p-4 sm:p-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline pb-3">
                <div className="flex items-center gap-2">
                  <CalendarClock className="h-4 w-4 text-accent" aria-hidden="true" />
                  <h2 className="m-0 text-[15px] font-medium text-ink">
                    外拍计划卡 · {activeJourney.title}
                  </h2>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onNavigate(buildActiveStopPlannerHref())}
                    className="rounded-full bg-cta-bg px-3 py-1 text-[12px] font-medium text-cta-text"
                  >
                    新建外拍计划
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveToolPanel(null)}
                    aria-label="关闭外拍计划卡"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-hairline bg-paper text-ink-muted hover:text-ink"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
              <p className="mt-2.5 mb-0 text-[12px] text-ink-muted">
                私有机位默认绝不自动缓存到本机，仅在你手动勾选「缓存离线」后写入当前账号隔离分区，登出时自动清除。
              </p>
              {plansNotice && (
                <p role="status" className="mt-2 mb-0 text-[12.5px] text-accent">
                  {plansNotice}
                </p>
              )}
              {plansLoading ? (
                <p className="mt-3 mb-0 text-[13px] text-ink-muted">正在加载外拍计划……</p>
              ) : (
                (() => {
                  const offlineMap = new Map(offlinePlans.map((p) => [p.id, p]));
                  const mergedPlans: ShootPlanRecord[] = [
                    ...journeyPlans,
                    ...offlinePlans.filter((op) => !journeyPlans.some((jp) => jp.id === op.id)),
                  ];
                  if (mergedPlans.length === 0) {
                    return (
                      <p className="mt-3 mb-0 rounded-[14px] border border-hairline bg-paper/65 px-4 py-4 text-center text-[13px] text-ink-muted">
                        此旅程尚无关联的外拍计划卡，点击「新建外拍计划」即可携带当前站点经纬度前往罗盘推演。
                      </p>
                    );
                  }
                  return (
                    <ul className="m-0 mt-3 list-none space-y-2 p-0">
                      {mergedPlans.map((plan) => {
                        const isCached = offlineMap.has(plan.id);
                        return (
                          <li
                            key={plan.id}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-hairline bg-paper px-3.5 py-2.5"
                          >
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-[13.5px] font-medium text-ink">
                                  {plan.title}
                                </span>
                                <span className="tabular-nums-mono text-[11.5px] text-postmark">
                                  {plan.planDate}
                                </span>
                                {isCached && (
                                  <span className="inline-flex items-center gap-1 rounded-full border border-accent/40 bg-accent/10 px-2 py-0.5 text-[10.5px] text-accent">
                                    <Check className="h-2.5 w-2.5" aria-hidden="true" />
                                    <span>{offlineMap.get(plan.id)?.memoryOnly ? '仅当前页面，刷新后丢失' : '已缓存离线'}</span>
                                  </span>
                                )}
                              </div>
                              <div className="tabular-nums-mono mt-0.5 text-[11.5px] text-ink-muted">
                                {plan.placeName || '未命名机位'} · {plan.config.focalLengthMm}mm f/
                                {plan.config.aperture} · 目标 {plan.config.target}
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => void handleToggleOfflinePlan(plan, isCached && !offlineMap.get(plan.id)?.memoryOnly)}
                                className="inline-flex min-h-[28px] items-center gap-1 rounded-full border border-hairline bg-surface px-2.5 text-[11.5px] text-ink-muted hover:text-ink"
                              >
                                <CloudOff className="h-3 w-3" aria-hidden="true" />
                                <span>{offlineMap.get(plan.id)?.memoryOnly ? '重试保存' : isCached ? '移除离线缓存' : '缓存到本地离线'}</span>
                              </button>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  );
                })()
              )}
            </section>
          )}

          {/* Collaborator Invite / Revoke Drawer */}
          {activeToolPanel === 'members' && activeJourney && isRealJourney && (user || isAdmin) && (
            <section
              aria-label="旅程协作者管理"
              className="mb-4 rounded-[22px] border border-hairline bg-surface/95 p-4 sm:p-5"
            >
              <div className="flex items-center justify-between gap-2 border-b border-hairline pb-3">
                <div className="flex items-center gap-2">
                  <Users className="h-4 w-4 text-accent" aria-hidden="true" />
                  <h2 className="m-0 text-[15px] font-medium text-ink">
                    旅程协作者 · {activeJourney.title}
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveToolPanel(null)}
                  aria-label="关闭协作者管理"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-hairline bg-paper text-ink-muted hover:text-ink"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>

              <form
                onSubmit={(e) => void handleInviteCollaborator(e)}
                className="mt-3 flex flex-wrap items-end gap-2"
              >
                <label className="min-w-[180px] flex-1 text-[12px] text-ink-muted">
                  邀请用户名（好友关系不会自动授权，需按旅程显式邀请）
                  <input
                    type="text"
                    value={inviteUsername}
                    onChange={(e) => setInviteUsername(e.target.value)}
                    placeholder="输入成员用户名"
                    className="mt-1 block w-full rounded-[10px] border border-hairline bg-paper px-3 py-1.5 text-[13px] text-ink outline-none focus:border-accent"
                  />
                </label>
                <label className="text-[12px] text-ink-muted">
                  角色
                  <select
                    value={inviteRole}
                    onChange={(e) => setInviteRole(e.target.value as ResourceMemberRole)}
                    className="mt-1 block rounded-[10px] border border-hairline bg-paper px-3 py-1.5 text-[13px] text-ink outline-none focus:border-accent"
                  >
                    <option value="collaborator">协作者（可补站点与账本）</option>
                    <option value="viewer">仅查看（私密旅程可读）</option>
                  </select>
                </label>
                <button
                  type="submit"
                  disabled={inviteBusy}
                  className="inline-flex min-h-[34px] items-center gap-1 rounded-full bg-cta-bg px-4 text-[12.5px] font-medium text-cta-text disabled:opacity-50"
                >
                  <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{inviteBusy ? '邀请中…' : '邀请加入'}</span>
                </button>
              </form>

              {membersError && (
                <p role="alert" className="mt-2.5 mb-0 text-[12.5px] text-postmark">
                  {membersError}
                </p>
              )}

              <div className="mt-3">
                {membersLoading ? (
                  <p className="m-0 text-[12.5px] text-ink-muted">正在加载协作者列表……</p>
                ) : members.length === 0 ? (
                  <p className="m-0 text-[12.5px] text-ink-muted">
                    当前暂无受邀协作者。撤权后成员将立即失去该旅程的读写与预览权限。
                  </p>
                ) : (
                  <ul className="m-0 list-none space-y-2 p-0">
                    {members.map((m) => (
                      <li
                        key={m.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-hairline bg-paper px-3.5 py-2"
                      >
                        <div className="min-w-0">
                          <span className="text-[13px] font-medium text-ink">{m.displayName}</span>
                          <span className="tabular-nums-mono ml-2 text-[11.5px] text-ink-muted">
                            @{m.username}
                          </span>
                          <span className="ml-2 rounded-full border border-hairline bg-surface px-2 py-0.5 text-[10.5px] text-ink-muted">
                            {m.role === 'collaborator' ? '协作者' : '只读成员'}
                          </span>
                        </div>
                        <button
                          type="button"
                          disabled={revokingUserId === m.userId}
                          onClick={() => void handleRevokeCollaborator(m.userId)}
                          className="rounded-full border border-hairline bg-surface px-3 py-1 text-[11.5px] text-ink-muted transition-colors hover:border-postmark/45 hover:text-postmark disabled:opacity-50"
                        >
                          {revokingUserId === m.userId ? '撤销中…' : '撤销权限'}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </section>
          )}

          {/* Shared Trip AA & Personal Expense Ledger */}
          {activeToolPanel === 'ledger' && activeJourney && isRealJourney && (user || isAdmin) && (
            <TripExpenseLedger
              key={JSON.stringify([activeJourney.id, user?.id, isAdmin])}
              journeyId={activeJourney.id}
              journeyTitle={activeJourney.title}
              currentUserId={user?.id ?? null}
              isAdmin={isAdmin}
              onConflictCreated={() => setActiveToolPanel('conflicts')}
              onClose={() => setActiveToolPanel(null)}
            />
          )}

          {/* Dual-Version Conflict Resolver */}
          {activeToolPanel === 'conflicts' && activeJourney && isRealJourney && (user || isAdmin) && (
            <TripConflictResolver
              journeyId={activeJourney.id}
              currentUserId={user?.id ?? (isAdmin ? 'admin' : null)}
              onResolved={() => {
                invalidateLibraryAndAuthzCaches();
                void loadLibrary();
              }}
              onClose={() => setActiveToolPanel(null)}
            />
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
                    ? 'h-[calc(100dvh-220px)] min-h-[520px] max-h-[760px] w-full'
                    : 'lg:sticky lg:top-[84px] h-[calc(100dvh-195px)] min-h-[480px] max-h-[720px] w-full'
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

          {/* Public Journey Footprints / Comments */}
          {canSocializeJourney && activeJourney && (
            <section
              aria-label="旅途足迹留言"
              className="mt-6 rounded-[24px] border border-hairline bg-surface/85 p-5 sm:p-6"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline pb-3.5">
                <div className="flex items-center gap-2">
                  <span className="inline-flex h-7 w-7 items-center justify-center rounded-[9px] border border-hairline bg-paper">
                    <MessageSquare className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                  </span>
                  <h2 className="m-0 text-[16px] font-medium text-ink">旅途足迹留言</h2>
                  <span className="tabular-nums-mono rounded-full border border-hairline bg-paper px-2 py-0.5 text-[11px] text-ink-muted">
                    {comments.length}
                  </span>
                </div>
                <span className="text-[12px] text-ink-muted">
                  「{activeJourney.title}」公开手记共鸣板
                </span>
              </div>

              {user ? (
                <form onSubmit={(e) => void handlePostComment(e)} className="mt-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2 text-[12px] text-ink-muted">
                    <span>
                      以 <strong className="font-medium text-ink">{user.displayName}</strong>{' '}
                      的身份留言
                    </span>
                    <span className="tabular-nums-mono">
                      {[...commentDraft.trim()].length} / 300
                    </span>
                  </div>
                  <textarea
                    value={commentDraft}
                    onChange={(e) => {
                      setCommentDraft(e.target.value);
                      if (commentSubmitError) setCommentSubmitError('');
                    }}
                    rows={3}
                    maxLength={320}
                    placeholder="记录你对这段路线、某处山口或当夜光影的感受……"
                    className="block w-full resize-y rounded-[14px] border border-hairline bg-paper px-3.5 py-2.5 text-[13.5px] leading-relaxed text-ink outline-none transition-colors placeholder:text-ink-muted/75 focus:border-accent"
                  />
                  {commentSubmitError && (
                    <p role="alert" className="m-0 text-[12.5px] text-postmark">
                      {commentSubmitError}
                    </p>
                  )}
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={commentSubmitting || !commentDraft.trim()}
                      className="pill-cta-primary min-h-[36px] px-4 text-[13px] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Send className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{commentSubmitting ? '正在发送…' : '留下足迹'}</span>
                    </button>
                  </div>
                </form>
              ) : (
                <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-[16px] border border-hairline bg-paper/80 px-4 py-3">
                  <span className="text-[13px] text-ink-muted">
                    登录后即可在这段旅途下留下你的足迹与同路笔记。
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      openAuthDialog({ reason: '登录后即可发表旅途足迹留言' })
                    }
                    className="pill-cta-primary min-h-[34px] px-4 text-[12.5px]"
                  >
                    <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>登录后留下足迹</span>
                  </button>
                </div>
              )}

              {commentsError && (
                <p role="alert" className="mt-3 mb-0 text-[12.5px] text-postmark">
                  {commentsError}
                </p>
              )}

              <div className="mt-4">
                {commentsLoading ? (
                  <p className="m-0 text-[13px] text-ink-muted">正在读取旅途足迹留言……</p>
                ) : comments.length === 0 ? (
                  <p className="m-0 rounded-[14px] border border-hairline bg-paper/65 px-4 py-5 text-center text-[13px] text-ink-muted">
                    还没有旅人在这里留下足迹，成为第一位写下感言的人。
                  </p>
                ) : (
                  <ul className="m-0 list-none space-y-2.5 p-0">
                    {comments.map((comment) => {
                      const presetMeta = AVATAR_PRESET_META[comment.avatarPreset];
                      const canDelete = Boolean((user && comment.userId === user.id) || isAdmin);
                      const busyDeleting = deletingCommentId === comment.id;
                      return (
                        <li
                          key={comment.id}
                          className="rounded-[16px] border border-hairline bg-paper px-4 py-3"
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="flex min-w-0 items-center gap-2.5">
                              <span
                                aria-hidden="true"
                                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-[11px] font-semibold"
                                style={{
                                  borderColor: `color-mix(in srgb, ${presetMeta.accent} 45%, transparent)`,
                                  backgroundColor: `color-mix(in srgb, ${presetMeta.accent} 14%, transparent)`,
                                  color: presetMeta.accent,
                                }}
                              >
                                {[...comment.displayName][0] ?? '旅'}
                              </span>
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-baseline gap-1.5">
                                  <span className="truncate text-[13.5px] font-medium text-ink">
                                    {comment.displayName}
                                  </span>
                                  <span className="tabular-nums-mono text-[11px] text-ink-muted">
                                    @{comment.username}
                                  </span>
                                </div>
                                <div className="tabular-nums-mono text-[11px] text-ink-muted">
                                  {new Date(comment.createdAt).toLocaleString('zh-CN')}
                                </div>
                              </div>
                            </div>

                            {canDelete && (
                              <button
                                type="button"
                                disabled={busyDeleting}
                                onClick={() => void handleDeleteComment(comment.id)}
                                aria-label="删除留言"
                                className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full border border-hairline bg-surface px-2.5 text-[11.5px] text-ink-muted transition-colors hover:border-postmark/40 hover:text-postmark disabled:opacity-50"
                              >
                                <Trash2 className="h-3 w-3" aria-hidden="true" />
                                <span>{busyDeleting ? '删除中' : '删除'}</span>
                              </button>
                            )}
                          </div>
                          <p className="mt-2 mb-0 text-[13.5px] leading-relaxed whitespace-pre-wrap break-words text-ink">
                            {comment.content}
                          </p>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </section>
          )}
        </>
      )}

      {/* Revisit Before/After Comparison Drawer */}
      {activeJourney && isRealJourney && (
        <RevisitCompareDrawer
          open={revisitDrawerOpen}
          onClose={() => setRevisitDrawerOpen(false)}
          journeyId={activeJourney.id}
          stopId={activeStop?.id}
          stopName={activeStop?.name || activeJourney.title}
          availableMedia={activeJourneyMedia}
          canEdit={Boolean(user || isAdmin)}
          shareToken={shareToken}
        />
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
        isBookmarked={canSocializeJourney ? (photo) => bookmarkedMediaIds.has(photo.id) : undefined}
        onToggleBookmark={
          canSocializeJourney ? (photo) => void handleToggleMediaBookmark(photo) : undefined
        }
        bookmarkBusyId={photoBookmarkBusyId}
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
    </div>
  );
}

export default AtlasPage;
