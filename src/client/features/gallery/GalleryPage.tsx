import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  Bookmark,
  Camera,
  Compass,
  MapPin,
  Orbit,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import { formatDay } from '../../../shared/dates';
import type {
  ExifSummary,
  Library,
  Media,
  UserBookmarkItem,
  UserBookmarksResponse,
} from '../../../shared/types';
import { CelestialFieldBackdrop } from '../../components/CelestialFieldBackdrop';
import { DarkroomDialog, type DarkroomPhoto } from '../../components/DarkroomDialog';
import { apiJson } from '../../lib/api';
import { useAuth } from '../../lib/auth-context';
import { fetchCachedJson, getCachedSnapshot } from '../../lib/data-cache';
import { logClientEvent } from '../../lib/logger';
import { createCardPointerHandlers } from '../../lib/pointer-fx';
import { useRouter } from '../../lib/router';
import { setToolkitHandoff } from '../toolkit/color/media-handoff';
import {
  ExhibitionPublisherDialog,
  type ExhibitionCandidateItem,
} from './ExhibitionPublisherDialog';

type OrientationFilter = 'all' | 'landscape' | 'portrait';

type GalleryFrame = {
  media: Media;
  journeyId: string;
  journeyTitle: string;
  stopId: string;
  stopName: string;
  region: string;
  date: string;
  lat: number | null;
  lng: number | null;
  caption: string;
  orientation: 'landscape' | 'portrait';
};

function formatExifLine(exif?: ExifSummary): string {
  if (!exif) return '';
  return [
    exif.model,
    exif.focalLength,
    exif.aperture,
    exif.shutter,
    exif.iso ? `ISO ${exif.iso}` : undefined,
  ]
    .filter(Boolean)
    .join(' · ');
}

function parseFocalSortValue(focal: string): number {
  const m = /(\d+(?:\.\d+)?)/.exec(focal);
  return m ? Number(m[1]) : Number.POSITIVE_INFINITY;
}

export default function GalleryPage() {
  const { navigate, search } = useRouter();
  const { user, openAuthDialog } = useAuth();
  const initialQuery = useMemo(() => {
    const params = new URLSearchParams(search);
    return {
      photo: params.get('photo')?.trim() || '',
      camera: params.get('camera')?.trim() || '',
    };
  }, [search]);
  const openedPhotoRef = useRef<string>('');
  const [library, setLibrary] = useState<Library | null>(() =>
    getCachedSnapshot<Library>('/api/library'),
  );
  const [loading, setLoading] = useState(() => !getCachedSnapshot<Library>('/api/library'));
  const [error, setError] = useState('');

  const [journeyFilter, setJourneyFilter] = useState<string>('all');
  const [regionFilter, setRegionFilter] = useState<string>('all');
  const [cameraFilter, setCameraFilter] = useState<string>(initialQuery.camera || 'all');
  const [focalFilter, setFocalFilter] = useState<string>('all');
  const [orientationFilter, setOrientationFilter] = useState<OrientationFilter>('all');
  const [bookmarkedOnly, setBookmarkedOnly] = useState(false);
  const [sendingToGrade, setSendingToGrade] = useState(false);

  const [bookmarkedMediaIds, setBookmarkedMediaIds] = useState<Set<string>>(() => new Set());
  const [bookmarkBusyId, setBookmarkBusyId] = useState<string | null>(null);
  const [exhibitionDialogOpen, setExhibitionDialogOpen] = useState(false);
  const [planetBusyId, setPlanetBusyId] = useState<string | null>(null);
  const [planetNotice, setPlanetNotice] = useState('');

  const [darkroomIndex, setDarkroomIndex] = useState<number | null>(null);
  const [returnFocusEl, setReturnFocusEl] = useState<HTMLElement | null>(null);
  const [columnCount, setColumnCount] = useState<number>(() => {
    if (typeof window === 'undefined') return 3;
    if (window.innerWidth >= 1024) return 3;
    if (window.innerWidth >= 640) return 2;
    return 1;
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const syncCols = () => {
      if (window.innerWidth >= 1024) setColumnCount(3);
      else if (window.innerWidth >= 640) setColumnCount(2);
      else setColumnCount(1);
    };
    syncCols();
    window.addEventListener('resize', syncCols, { passive: true });
    return () => window.removeEventListener('resize', syncCols);
  }, []);

  const cardHandlers = createCardPointerHandlers();

  const loadLibrary = useCallback(async (forceRefresh = false) => {
    const cached = !forceRefresh ? getCachedSnapshot<Library>('/api/library') : null;
    if (cached) {
      setLibrary(cached);
      setLoading(false);
    } else {
      setLoading(true);
    }
    setError('');
    try {
      const data = await fetchCachedJson<Library>('/api/library', {
        forceRefresh,
        onRevalidated: (fresh) => setLibrary(fresh as Library),
      });
      setLibrary(data);
    } catch (err) {
      if (!cached) {
        setError(err instanceof Error ? err.message : '暗房影集暂时无法加载，请稍后重试。');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadLibrary();
  }, [loadLibrary]);

  useEffect(() => {
    if (!user?.id) {
      setBookmarkedMediaIds(new Set());
      setBookmarkedOnly(false);
      return;
    }
    let cancelled = false;
    apiJson<UserBookmarksResponse>('/api/account/bookmarks', { cache: 'no-store' })
      .then((res) => {
        if (cancelled) return;
        const next = new Set<string>();
        for (const item of res.bookmarks ?? []) {
          if (item.kind === 'media') next.add(item.targetId);
        }
        setBookmarkedMediaIds(next);
      })
      .catch(() => {
        /* Ignore bookmark load failures */
      });
    return () => {
      cancelled = true;
    };
  }, [user?.id]);

  const handleTogglePhotoBookmark = useCallback(
    async (mediaId: string) => {
      if (!user) {
        openAuthDialog({ reason: '登录后即可收藏喜欢的摄影作品' });
        return;
      }
      if (bookmarkBusyId === mediaId) return;
      setBookmarkBusyId(mediaId);
      try {
        const res = await apiJson<{ bookmarked: boolean; bookmarks: UserBookmarkItem[] }>(
          '/api/account/bookmarks/toggle',
          {
            method: 'POST',
            json: { kind: 'media', targetId: mediaId },
          },
        );
        if (Array.isArray(res.bookmarks)) {
          const next = new Set<string>();
          for (const item of res.bookmarks) {
            if (item.kind === 'media') next.add(item.targetId);
          }
          setBookmarkedMediaIds(next);
        }
      } catch {
        /* Ignore transient error */
      } finally {
        setBookmarkBusyId(null);
      }
    },
    [bookmarkBusyId, openAuthDialog, user],
  );

  // Flatten all public image media joined with their journey/stop context (zero duplicate storage)
  const allFrames = useMemo<GalleryFrame[]>(() => {
    if (!library) return [];
    const mediaById = new Map<string, Media>();
    for (const m of library.media) {
      if (m.kind === 'image') {
        mediaById.set(m.id, m);
      }
    }

    const publicJourneys = library.journeys.filter((j) => j.visibility === 'public');
    const seen = new Set<string>();
    const frames: GalleryFrame[] = [];

    for (const journey of publicJourneys) {
      for (const stop of journey.stops) {
        for (const mediaId of stop.mediaIds) {
          if (seen.has(mediaId)) continue;
          const media = mediaById.get(mediaId);
          if (!media) continue;
          seen.add(mediaId);
          const orientation =
            media.height > 0 && media.width > 0 && media.height > media.width
              ? 'portrait'
              : 'landscape';
          frames.push({
            media,
            journeyId: journey.id,
            journeyTitle: journey.title,
            stopId: stop.id,
            stopName: stop.name || journey.title,
            region: stop.region?.trim() || '',
            date: media.takenAt || stop.date || journey.startDate,
            lat: media.lat ?? stop.lat ?? null,
            lng: media.lng ?? stop.lng ?? null,
            caption: media.caption?.trim() || stop.note?.trim() || '',
            orientation,
          });
        }
      }

      if (journey.coverId && !seen.has(journey.coverId)) {
        const cover = mediaById.get(journey.coverId);
        if (cover) {
          seen.add(journey.coverId);
          const orientation =
            cover.height > 0 && cover.width > 0 && cover.height > cover.width
              ? 'portrait'
              : 'landscape';
          frames.push({
            media: cover,
            journeyId: journey.id,
            journeyTitle: journey.title,
            stopId: journey.stops[0]?.id || '',
            stopName: journey.title,
            region: journey.stops[0]?.region?.trim() || '',
            date: cover.takenAt || journey.startDate,
            lat: cover.lat ?? null,
            lng: cover.lng ?? null,
            caption: cover.caption?.trim() || journey.subtitle?.trim() || '',
            orientation,
          });
        }
      }
    }

    return frames;
  }, [library]);

  // Derived filter options from live public frames & EXIF
  const journeyOptions = useMemo(() => {
    const map = new Map<string, { id: string; title: string; count: number }>();
    for (const frame of allFrames) {
      const existing = map.get(frame.journeyId);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(frame.journeyId, {
          id: frame.journeyId,
          title: frame.journeyTitle,
          count: 1,
        });
      }
    }
    return Array.from(map.values());
  }, [allFrames]);

  const regionOptions = useMemo(() => {
    const set = new Set<string>();
    for (const frame of allFrames) {
      if (frame.region) set.add(frame.region);
    }
    return Array.from(set);
  }, [allFrames]);

  const cameraOptions = useMemo(() => {
    const set = new Set<string>();
    for (const frame of allFrames) {
      const model = frame.media.exif?.model?.trim();
      if (model) set.add(model);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [allFrames]);

  const focalOptions = useMemo(() => {
    const set = new Set<string>();
    for (const frame of allFrames) {
      const focal = frame.media.exif?.focalLength?.trim();
      if (focal) set.add(focal);
    }
    return Array.from(set).sort((a, b) => {
      const diff = parseFocalSortValue(a) - parseFocalSortValue(b);
      return Number.isFinite(diff) && diff !== 0 ? diff : a.localeCompare(b);
    });
  }, [allFrames]);

  const orientationCounts = useMemo(() => {
    let landscape = 0;
    let portrait = 0;
    for (const frame of allFrames) {
      if (frame.orientation === 'portrait') portrait += 1;
      else landscape += 1;
    }
    return { all: allFrames.length, landscape, portrait };
  }, [allFrames]);

  const filteredFrames = useMemo(() => {
    return allFrames.filter((frame) => {
      if (bookmarkedOnly && !bookmarkedMediaIds.has(frame.media.id)) return false;
      if (journeyFilter !== 'all' && frame.journeyId !== journeyFilter) return false;
      if (regionFilter !== 'all' && frame.region !== regionFilter) return false;
      if (cameraFilter !== 'all' && frame.media.exif?.model?.trim() !== cameraFilter) {
        return false;
      }
      if (focalFilter !== 'all' && frame.media.exif?.focalLength?.trim() !== focalFilter) {
        return false;
      }
      if (orientationFilter !== 'all' && frame.orientation !== orientationFilter) {
        return false;
      }
      return true;
    });
  }, [
    allFrames,
    bookmarkedMediaIds,
    bookmarkedOnly,
    cameraFilter,
    focalFilter,
    journeyFilter,
    orientationFilter,
    regionFilter,
  ]);

  const hasActiveFilter =
    bookmarkedOnly ||
    journeyFilter !== 'all' ||
    regionFilter !== 'all' ||
    cameraFilter !== 'all' ||
    focalFilter !== 'all' ||
    orientationFilter !== 'all';

  const resetFilters = () => {
    setBookmarkedOnly(false);
    setJourneyFilter('all');
    setRegionFilter('all');
    setCameraFilter('all');
    setFocalFilter('all');
    setOrientationFilter('all');
  };

  const darkroomPhotos = useMemo<DarkroomPhoto[]>(() => {
    return filteredFrames.map((frame) => ({
      id: frame.media.id,
      title: frame.stopName,
      caption: frame.caption || frame.journeyTitle,
      previewUrl: frame.media.preview || `/api/files/${frame.media.id}?variant=preview`,
      takenAt: frame.date,
      lat: frame.lat,
      lng: frame.lng,
      exif: frame.media.exif,
      journeyId: frame.journeyId,
      stopId: frame.stopId,
    }));
  }, [filteredFrames]);

  // Honor ?photo=<mediaId> deep link once frames are loaded
  useEffect(() => {
    if (!initialQuery.photo || openedPhotoRef.current === initialQuery.photo) return;
    const idx = darkroomPhotos.findIndex((p) => p.id === initialQuery.photo);
    if (idx >= 0) {
      openedPhotoRef.current = initialQuery.photo;
      setDarkroomIndex(idx);
    }
  }, [darkroomPhotos, initialQuery.photo]);

  const sendPhotoToGrade = useCallback(
    async (photo: DarkroomPhoto) => {
      if (sendingToGrade) return;
      setSendingToGrade(true);
      setPlanetNotice('');
      try {
        const res = await fetch(photo.previewUrl, { credentials: 'same-origin' });
        if (!res.ok) {
          const msg = `送入调色工坊失败（图片读取返回 HTTP ${res.status}），请稍后重试。`;
          setPlanetNotice(msg);
          logClientEvent('warn', 'gallery', msg, { status: res.status, meta: { mediaId: photo.id } });
          return;
        }
        const blob = await res.blob();
        setToolkitHandoff({
          target: 'grade',
          blob,
          fileName: `${photo.title || photo.id}.webp`,
          sourceLabel: '暗房影集',
          place: photo.title,
          caption: photo.caption,
          takenAt: photo.takenAt ?? null,
          exifSummary: formatExifLine(photo.exif),
          createdAt: Date.now(),
        });
        setDarkroomIndex(null);
        navigate('/toolkit?tool=grade');
      } catch (err) {
        const detail = err instanceof Error ? err.message : '网络异常';
        const msg = `送入调色工坊失败：${detail}，请检查网络或权限后重试。`;
        setPlanetNotice(msg);
        logClientEvent('warn', 'gallery', msg, { meta: { mediaId: photo.id } });
      } finally {
        setSendingToGrade(false);
      }
    },
    [navigate, sendingToGrade],
  );

  // Keep dialog index in sync if filters change while closed
  useEffect(() => {
    if (darkroomIndex !== null && darkroomIndex >= darkroomPhotos.length) {
      setDarkroomIndex(null);
    }
  }, [darkroomIndex, darkroomPhotos.length]);

  const handleCollectMediaToPlanet = useCallback(
    async (mediaId: string, label: string, note: string) => {
      if (!user) {
        openAuthDialog({ reason: '登录后即可将摄影作品收进你的私人 3D 星球' });
        return;
      }
      if (planetBusyId === mediaId) return;
      setPlanetBusyId(mediaId);
      setPlanetNotice('');
      try {
        await apiJson('/api/universe/me/exhibits', {
          method: 'POST',
          json: {
            sourceKind: 'media',
            targetId: mediaId,
            label: (label || '影集作品').slice(0, 80),
            note: (note || '').slice(0, 300),
            visibility: 'private',
          },
        });
        setPlanetNotice(`已将「${label || '作品'}」收进我的星球（默认私密）。`);
      } catch (err) {
        setPlanetNotice(err instanceof Error ? err.message : '收进我的星球失败');
      } finally {
        setPlanetBusyId(null);
      }
    },
    [openAuthDialog, planetBusyId, user],
  );

  const exhibitionCandidates = useMemo<ExhibitionCandidateItem[]>(() => {
    const source = filteredFrames.length > 0 ? filteredFrames : allFrames;
    return source.slice(0, 40).map((frame) => ({
      mediaId: frame.media.id,
      title: frame.stopName,
      caption: frame.caption,
      thumbnailUrl:
        frame.media.thumbnail ||
        frame.media.preview ||
        `/api/files/${frame.media.id}?variant=thumbnail`,
      locationLabel: frame.region || frame.journeyTitle,
      authorLabel: '旅图公开归档',
      visibilityLabel: '公开旅程作品',
      dominantHex: '#334155',
    }));
  }, [allFrames, filteredFrames]);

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

  return (
    <div className="relative min-h-[calc(100dvh_-_var(--nav-height))] overflow-x-clip">
      <CelestialFieldBackdrop variant="workspace" fixed />

      <div className="relative z-10 mx-auto max-w-[1320px] px-4 py-8 sm:px-6 sm:py-12">
        {/* Editorial Header */}
        <header className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
          <div className="min-w-0">
            <div className="tabular-nums-mono text-[12px] tracking-[0.08em] text-ink-muted">
              金星轨道 · Venus · 0.72 AU
            </div>
            <h1 tabIndex={-1} className="display-h1 mt-2 text-[30px] text-ink sm:text-[40px]">
              暗房影集
            </h1>
            <p className="font-editorial-serif mt-3 mb-0 max-w-[660px] text-[15px] leading-relaxed text-ink-muted sm:text-[15.5px]">
              所有公开旅程的摄影作品直接在此以接触印相与装裱画幅展开，无需重复上传，点击任意一帧即可进入暗房细看原片。
            </p>
          </div>

          <div className="flex flex-wrap shrink-0 items-center gap-2.5">
            {!loading && allFrames.length > 0 && (
              <span className="tabular-nums-mono text-[12.5px] text-ink-muted">
                {hasActiveFilter
                  ? `已筛出 ${filteredFrames.length} / ${allFrames.length} 帧`
                  : `共收录 ${allFrames.length} 帧公开原片`}
              </span>
            )}
            {allFrames.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  if (!user) {
                    openAuthDialog({ reason: '登录后即可策展并发布 3D 摄影展馆' });
                    return;
                  }
                  setExhibitionDialogOpen(true);
                }}
                className="pill-cta-primary min-h-[38px] px-4 text-[13px]"
              >
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                <span>发布 3D 展馆</span>
              </button>
            )}
            <a
              href="/atlas"
              onClick={handleSpaLink('/atlas')}
              className="pill-cta-secondary min-h-[38px] px-4 text-[13px]"
            >
              <span>在旅图查看足迹</span>
              <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          </div>
        </header>

        {planetNotice && (
          <p
            role="status"
            className="mt-4 mb-0 rounded-[14px] border border-accent/35 bg-surface px-4 py-2 text-[12.5px] text-accent"
          >
            {planetNotice}
          </p>
        )}

        {/* Contact-Sheet Filter Bar */}
        {!loading && !error && allFrames.length > 0 && (
          <section
            aria-label="影集筛选条件"
            className="mt-7 rounded-[22px] border border-hairline bg-surface/90 p-4 sm:p-5"
          >
            {/* Journey pills */}
            {journeyOptions.length > 1 && (
              <div className="flex flex-wrap items-center gap-2 border-b border-hairline pb-3.5">
                <span className="mr-1 text-[12px] text-ink-muted">旅程</span>
                <button
                  type="button"
                  aria-pressed={journeyFilter === 'all'}
                  onClick={() => setJourneyFilter('all')}
                  className={[
                    'min-h-[32px] rounded-full px-3.5 text-[12.5px] transition-colors',
                    journeyFilter === 'all'
                      ? 'bg-cta-bg font-medium text-cta-text'
                      : 'bg-page/75 text-ink-muted hover:bg-surface-hover hover:text-ink',
                  ].join(' ')}
                >
                  全部旅程
                </button>
                {journeyOptions.map((item) => {
                  const active = journeyFilter === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setJourneyFilter(item.id)}
                      className={[
                        'min-h-[32px] rounded-full px-3.5 text-[12.5px] transition-colors',
                        active
                          ? 'bg-cta-bg font-medium text-cta-text'
                          : 'bg-page/75 text-ink-muted hover:bg-surface-hover hover:text-ink',
                      ].join(' ')}
                    >
                      {item.title}
                      <span className="tabular-nums-mono ml-1.5 opacity-70">{item.count}</span>
                    </button>
                  );
                })}
              </div>
            )}

            {/* Orientation + EXIF + Region controls */}
            <div
              className={`flex flex-wrap items-center gap-3 ${journeyOptions.length > 1 ? 'pt-3.5' : ''}`}
            >
              {/* Orientation segmented toggle */}
              <div
                role="group"
                aria-label="按画幅方向筛选"
                className="inline-flex items-center rounded-full border border-hairline bg-page/75 p-0.5"
              >
                {(
                  [
                    { key: 'all', label: '全部', count: orientationCounts.all },
                    { key: 'landscape', label: '横幅', count: orientationCounts.landscape },
                    { key: 'portrait', label: '竖幅', count: orientationCounts.portrait },
                  ] as const
                ).map((opt) => {
                  const active = orientationFilter === opt.key;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setOrientationFilter(opt.key)}
                      className={[
                        'min-h-[30px] rounded-full px-3 text-[12.5px] transition-colors',
                        active
                          ? 'bg-cta-bg font-medium text-cta-text'
                          : 'text-ink-muted hover:text-ink',
                      ].join(' ')}
                    >
                      {opt.label}
                      <span className="tabular-nums-mono ml-1 text-[11px] opacity-70">
                        {opt.count}
                      </span>
                    </button>
                  );
                })}
              </div>

              {regionOptions.length > 0 && (
                <label className="inline-flex items-center gap-1.5 text-[12px] text-ink-muted">
                  <span>地区</span>
                  <select
                    aria-label="按地区筛选"
                    value={regionFilter}
                    onChange={(e) => setRegionFilter(e.target.value)}
                    className="min-h-[34px] rounded-full border border-hairline bg-page px-3 text-[12.5px] text-ink outline-none focus:border-accent"
                  >
                    <option value="all">全部地区</option>
                    {regionOptions.map((region) => (
                      <option key={region} value={region}>
                        {region}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {cameraOptions.length > 0 && (
                <label className="inline-flex items-center gap-1.5 text-[12px] text-ink-muted">
                  <span>机身</span>
                  <select
                    aria-label="按相机型号筛选"
                    value={cameraFilter}
                    onChange={(e) => setCameraFilter(e.target.value)}
                    className="tabular-nums-mono min-h-[34px] max-w-[200px] rounded-full border border-hairline bg-page px-3 text-[12.5px] text-ink outline-none focus:border-accent"
                  >
                    <option value="all">全部机身</option>
                    {cameraOptions.map((model) => (
                      <option key={model} value={model}>
                        {model}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {focalOptions.length > 0 && (
                <label className="inline-flex items-center gap-1.5 text-[12px] text-ink-muted">
                  <span>焦段</span>
                  <select
                    aria-label="按焦段筛选"
                    value={focalFilter}
                    onChange={(e) => setFocalFilter(e.target.value)}
                    className="tabular-nums-mono min-h-[34px] rounded-full border border-hairline bg-page px-3 text-[12.5px] text-ink outline-none focus:border-accent"
                  >
                    <option value="all">全部焦段</option>
                    {focalOptions.map((focal) => (
                      <option key={focal} value={focal}>
                        {focal}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {user && bookmarkedMediaIds.size > 0 && (
                <button
                  type="button"
                  aria-pressed={bookmarkedOnly}
                  onClick={() => setBookmarkedOnly((prev) => !prev)}
                  className={[
                    'inline-flex min-h-[32px] items-center gap-1.5 rounded-full border px-3 text-[12px] transition-colors',
                    bookmarkedOnly
                      ? 'border-postmark/50 bg-postmark/10 font-medium text-postmark'
                      : 'border-hairline bg-page text-ink-muted hover:border-hairline-strong hover:text-ink',
                  ].join(' ')}
                >
                  <Bookmark
                    className={`h-3 w-3 ${bookmarkedOnly ? 'fill-current' : ''}`}
                    aria-hidden="true"
                  />
                  <span>仅看收藏</span>
                </button>
              )}

              {hasActiveFilter && (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="ml-auto inline-flex min-h-[32px] items-center gap-1 rounded-full border border-hairline bg-page px-3 text-[12px] text-ink-muted transition-colors hover:border-hairline-strong hover:text-ink"
                >
                  <RotateCcw className="h-3 w-3" aria-hidden="true" />
                  <span>重置筛选</span>
                </button>
              )}
            </div>
          </section>
        )}

        {/* Contact Sheet Mounted Grid */}
        <div className="mt-8">
          {loading ? (
            <div
              aria-busy="true"
              aria-label="正在展开暗房影集"
              className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3"
            >
              {[0, 1, 2].map((idx) => (
                <div
                  key={idx}
                  className="rounded-[20px] border border-hairline bg-paper p-4"
                >
                  <div className="flex justify-between">
                    <div className="h-3.5 w-14 rounded bg-surface" />
                    <div className="h-3.5 w-20 rounded bg-surface" />
                  </div>
                  <div className="mt-3 aspect-[3/2] w-full rounded-[8px] bg-surface" />
                  <div className="mt-3.5 h-4 w-32 rounded bg-surface" />
                  <div className="mt-2 h-3.5 w-48 rounded bg-surface" />
                </div>
              ))}
            </div>
          ) : error ? (
            <section
              role="alert"
              className="rounded-[24px] border border-hairline bg-surface p-8 text-center"
            >
              <p className="m-0 text-[15px] text-ink">{error}</p>
              <div className="mt-5">
                <button
                  type="button"
                  onClick={() => void loadLibrary()}
                  className="pill-cta-primary min-h-[40px] px-5 text-[13.5px]"
                >
                  重新读取
                </button>
              </div>
            </section>
          ) : allFrames.length === 0 ? (
            <section className="mx-auto max-w-[600px] rounded-[28px] border border-hairline bg-paper px-6 py-12 text-center shadow-xs sm:px-10">
              <div className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-full border border-hairline bg-surface text-postmark">
                <Camera className="h-5 w-5" aria-hidden="true" />
              </div>
              <h2 className="mt-4 mb-0 text-[20px] font-medium text-ink">
                暗房中暂时还没有公开印相
              </h2>
              <p className="font-editorial-serif mx-auto mt-3 mb-0 max-w-[440px] text-[14.5px] leading-relaxed text-ink-muted">
                在整理台上传旅途照片并将旅程设为公开后，所有作品会自动汇聚到这里，保持原画幅比例并自动归档镜头信息。
              </p>
              <div className="mt-7 flex flex-wrap justify-center gap-3">
                <a
                  href="/atlas"
                  onClick={handleSpaLink('/atlas')}
                  className="pill-cta-secondary min-h-[40px] px-5 text-[13.5px]"
                >
                  <span>去旅图看看</span>
                </a>
                <a
                  href="/admin"
                  onClick={handleSpaLink('/admin')}
                  className="pill-cta-primary min-h-[40px] px-5 text-[13.5px]"
                >
                  <span>前往整理台上传</span>
                </a>
              </div>
            </section>
          ) : filteredFrames.length === 0 ? (
            <section className="rounded-[24px] border border-hairline bg-surface p-8 text-center">
              <p className="m-0 text-[15px] text-ink">当前筛选条件下没有找到对应的摄影作品。</p>
              <div className="mt-5">
                <button
                  type="button"
                  onClick={resetFilters}
                  className="pill-cta-secondary min-h-[38px] px-5 text-[13px]"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>清空全部筛选</span>
                </button>
              </div>
            </section>
          ) : (
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {Array.from({ length: columnCount }, (_, colIdx) => (
                <div key={colIdx} className="flex flex-col gap-5">
                  {filteredFrames.map((frame, index) => {
                    if (index % columnCount !== colIdx) return null;
                    const frameNo = `No. ${String(index + 1).padStart(2, '0')}`;
                    const postmarkDay = formatDay(frame.date);
                    const exifLine = formatExifLine(frame.media.exif);
                    const thumbSrc =
                      frame.media.thumbnail ||
                      frame.media.preview ||
                      `/api/files/${frame.media.id}?variant=thumbnail`;

                    return (
                      <figure
                        key={frame.media.id}
                        {...cardHandlers}
                        className="interactive-card m-0 rounded-[20px] border border-hairline bg-paper p-3.5 shadow-xs transition-colors hover:border-hairline-strong sm:p-4"
                      >
                        {/* Film Contact-Sheet Header Margin */}
                        <div className="tabular-nums-mono mb-2.5 flex items-center justify-between gap-2 text-[11.5px]">
                          <span className="text-ink-muted">{frameNo}</span>
                          <div className="flex items-center gap-2">
                            {postmarkDay ? (
                              <span className="text-postmark">{postmarkDay}</span>
                            ) : (
                              <span className="text-ink-muted">
                                {frame.orientation === 'portrait' ? '竖幅' : '横幅'}
                              </span>
                            )}
                            <button
                              type="button"
                              disabled={planetBusyId === frame.media.id}
                              onClick={() =>
                                void handleCollectMediaToPlanet(
                                  frame.media.id,
                                  frame.stopName,
                                  frame.caption,
                                )
                              }
                              aria-label={`将 ${frame.stopName} 收进我的星球`}
                              title="收进我的星球"
                              className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border border-hairline bg-surface/70 text-ink-muted transition-colors hover:border-accent/50 hover:text-accent disabled:opacity-50"
                            >
                              <Orbit className="h-3 w-3" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              disabled={bookmarkBusyId === frame.media.id}
                              onClick={() => void handleTogglePhotoBookmark(frame.media.id)}
                              aria-pressed={bookmarkedMediaIds.has(frame.media.id)}
                              aria-label={
                                bookmarkedMediaIds.has(frame.media.id)
                                  ? `取消收藏 ${frame.stopName}`
                                  : `收藏 ${frame.stopName}`
                              }
                              title={bookmarkedMediaIds.has(frame.media.id) ? '取消收藏' : '收藏此片'}
                              className={[
                                'inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border transition-colors disabled:opacity-50',
                                bookmarkedMediaIds.has(frame.media.id)
                                  ? 'border-postmark/45 bg-postmark/10 text-postmark'
                                  : 'border-hairline bg-surface/70 text-ink-muted hover:border-hairline-strong hover:text-ink',
                              ].join(' ')}
                            >
                              <Bookmark
                                className={`h-3 w-3 ${bookmarkedMediaIds.has(frame.media.id) ? 'fill-current' : ''}`}
                                aria-hidden="true"
                              />
                            </button>
                          </div>
                        </div>

                        {/* Natural Aspect-Ratio Mounted Print Button */}
                        <button
                          type="button"
                          onClick={(event) => {
                            setReturnFocusEl(event.currentTarget);
                            setDarkroomIndex(index);
                          }}
                          aria-label={`在暗房查看 ${frame.stopName} 摄影原片`}
                          className="block w-full cursor-pointer overflow-hidden rounded-[8px] border-0 bg-surface/50 p-0 text-left transition-opacity hover:opacity-95"
                        >
                          <img
                            src={thumbSrc}
                            alt={frame.caption || frame.stopName}
                            width={frame.media.width || undefined}
                            height={frame.media.height || undefined}
                            loading="lazy"
                            decoding="async"
                            className="block h-auto w-full rounded-[6px]"
                          />
                        </button>

                        {/* Bone-White Print Caption & EXIF Metadata */}
                        <figcaption className="mt-3">
                          <div className="flex flex-wrap items-baseline justify-between gap-1.5">
                            <span className="text-[14.5px] font-medium text-ink">
                              {frame.stopName}
                            </span>
                            <span className="text-[12px] text-ink-muted">
                              {frame.region ? `${frame.journeyTitle} · ${frame.region}` : frame.journeyTitle}
                            </span>
                          </div>

                          {frame.caption && (
                            <p className="font-editorial-serif mt-1.5 mb-0 line-clamp-2 text-[13.5px] leading-relaxed text-ink-muted">
                              {frame.caption}
                            </p>
                          )}

                          {exifLine && (
                            <div
                              aria-label="相机参数卡"
                              className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-hairline pt-2"
                            >
                              {frame.media.exif?.model && (
                                <span className="tabular-nums-mono rounded-full border border-hairline bg-surface px-2 py-0.5 text-[11px] font-medium text-ink">
                                  {frame.media.exif.model}
                                </span>
                              )}
                              {frame.media.exif?.lens && (
                                <span className="tabular-nums-mono rounded-full border border-hairline bg-surface px-2 py-0.5 text-[11px] text-ink-muted">
                                  {frame.media.exif.lens}
                                </span>
                              )}
                              {frame.media.exif?.focalLength && (
                                <span className="tabular-nums-mono rounded-full border border-hairline bg-surface px-2 py-0.5 text-[11px] text-ink-muted">
                                  {frame.media.exif.focalLength}
                                </span>
                              )}
                              {frame.media.exif?.aperture && (
                                <span className="tabular-nums-mono rounded-full border border-hairline bg-surface px-2 py-0.5 text-[11px] text-ink-muted">
                                  {frame.media.exif.aperture}
                                </span>
                              )}
                              {frame.media.exif?.shutter && (
                                <span className="tabular-nums-mono rounded-full border border-hairline bg-surface px-2 py-0.5 text-[11px] text-ink-muted">
                                  {frame.media.exif.shutter}
                                </span>
                              )}
                              {frame.media.exif?.iso && (
                                <span className="tabular-nums-mono rounded-full border border-hairline bg-surface px-2 py-0.5 text-[11px] text-ink-muted">
                                  ISO {frame.media.exif.iso}
                                </span>
                              )}
                            </div>
                          )}
                        </figcaption>
                      </figure>
                    );
                  })}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Calm Bottom Navigation */}
        <div className="mt-10 flex flex-wrap items-center justify-between gap-3 border-t border-hairline pt-6 text-[13px] text-ink-muted">
          <a
            href="/"
            onClick={handleSpaLink('/')}
            className="inline-flex items-center gap-1.5 text-ink-muted no-underline transition-colors hover:text-ink"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>返回太阳系首页</span>
          </a>
          <a
            href="/projects"
            onClick={handleSpaLink('/projects')}
            className="inline-flex items-center gap-1 text-accent no-underline hover:underline"
          >
            <span>前往木星作品展柜</span>
            <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
          </a>
        </div>
      </div>

      <DarkroomDialog
        photos={darkroomPhotos}
        activeIndex={darkroomIndex}
        onChangeIndex={(idx) => setDarkroomIndex(idx)}
        onClose={() => setDarkroomIndex(null)}
        returnFocusEl={returnFocusEl}
        isBookmarked={(photo) => bookmarkedMediaIds.has(photo.id)}
        onToggleBookmark={(photo) => void handleTogglePhotoBookmark(photo.id)}
        bookmarkBusyId={bookmarkBusyId}
        renderActions={(photo) => {
          const atlasHref = photo.journeyId
            ? `/atlas?journey=${encodeURIComponent(photo.journeyId)}${photo.stopId ? `&stop=${encodeURIComponent(photo.stopId)}` : ''}`
            : null;
          const hasCoords =
            typeof photo.lat === 'number' &&
            typeof photo.lng === 'number' &&
            Number.isFinite(photo.lat) &&
            Number.isFinite(photo.lng);
          const obsParams = hasCoords
            ? new URLSearchParams({
                lat: String(photo.lat),
                lng: String(photo.lng),
                place: photo.title,
                ...(photo.takenAt ? { time: photo.takenAt } : {}),
              })
            : null;
          const obsHref = obsParams ? `/observatory?${obsParams.toString()}` : null;
          return (
            <>
              {atlasHref && (
                <button
                  type="button"
                  onClick={() => {
                    setDarkroomIndex(null);
                    navigate(atlasHref);
                  }}
                  className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-hairline bg-paper px-2.5 text-[11.5px] text-ink transition-colors hover:bg-surface-hover"
                >
                  <MapPin className="h-3 w-3 text-accent" aria-hidden="true" />
                  <span>定位此地旅图</span>
                </button>
              )}
              {obsHref && (
                <button
                  type="button"
                  onClick={() => {
                    setDarkroomIndex(null);
                    navigate(obsHref);
                  }}
                  className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-hairline bg-paper px-2.5 text-[11.5px] text-ink transition-colors hover:bg-surface-hover"
                >
                  <Compass className="h-3 w-3 text-postmark" aria-hidden="true" />
                  <span>回望当夜星空</span>
                </button>
              )}
              <button
                type="button"
                disabled={planetBusyId === photo.id}
                onClick={() =>
                  void handleCollectMediaToPlanet(photo.id, photo.title, photo.caption || '')
                }
                className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-hairline bg-paper px-2.5 text-[11.5px] text-ink transition-colors hover:bg-surface-hover disabled:opacity-50"
              >
                <Orbit className="h-3 w-3 text-accent" aria-hidden="true" />
                <span>{planetBusyId === photo.id ? '收藏中…' : '收进我的星球'}</span>
              </button>
              <button
                type="button"
                disabled={sendingToGrade}
                onClick={() => void sendPhotoToGrade(photo)}
                className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-hairline bg-paper px-2.5 text-[11.5px] text-accent transition-colors hover:bg-surface-hover disabled:opacity-50"
              >
                <SlidersHorizontal className="h-3 w-3" aria-hidden="true" />
                <span>{sendingToGrade ? '正在送入…' : '送入调色工坊'}</span>
              </button>
              {planetNotice && (
                <span role="alert" className="w-full text-[11.5px] text-postmark">
                  {planetNotice}
                </span>
              )}
            </>
          );
        }}
      />

      <ExhibitionPublisherDialog
        open={exhibitionDialogOpen}
        onClose={() => setExhibitionDialogOpen(false)}
        candidates={exhibitionCandidates}
        onOpenExhibition={(href) => navigate(href)}
      />
    </div>
  );
}
