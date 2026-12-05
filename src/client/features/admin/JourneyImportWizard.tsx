import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDown,
  ArrowUp,
  Camera,
  Check,
  CheckCircle2,
  Compass,
  FolderKanban,
  Layers,
  Link2,
  MapPin,
  Plus,
  RefreshCw,
  Route,
  ShieldAlert,
  Sparkles,
  Timer,
  Trash2,
  Upload,
  Waypoints,
  X,
  XCircle,
} from 'lucide-react';
import { localDay } from '../../../shared/dates';
import type { ExifSummary, Journey, Media, Stop } from '../../../shared/types';
import {
  extractBasemapAnchors,
  loadRichBasemapGeoJson,
  type BasemapPlaceAnchor,
} from '../../data/offline-world-geojson';
import { apiJson } from '../../lib/api';
import { inspectAtlasImageMeta, processAtlasImage } from '../../lib/exif-webp';
import { computeJourneyDistanceKm, haversineKm, isValidCoord } from '../atlas/atlas-geo';
import { AdminMapPicker } from './AdminMapPicker';
import {
  CLUSTER_PRESETS,
  clusterGeoItemsIntoStops,
  mergeAdjacentStops,
  movePhotoBetweenStops,
  type ClusterPresetId,
} from './exif-cluster';
import { findNearestPlace } from './place-gazetteer';
import {
  inferMissingCoordsFromNeighbors,
  matchPhotosToTrack,
  parseRouteFile,
  type ImportedRouteDraft,
  type TrackPoint,
} from './route-import';

export type JourneyImportWizardProps = {
  open: boolean;
  initialFiles?: File[];
  nextSortOrder: number;
  onClose: () => void;
  onImported: (
    journey: Journey,
    stats: { uploadedCount: number; pendingSkippedCount: number },
  ) => Promise<void> | void;
};

type PhotoCoordSource = 'exif' | 'neighbor' | 'track' | 'manual' | 'stop' | null;
type PhotoUploadStatus = 'idle' | 'uploading' | 'done' | 'error';

type LocalPhotoItem = {
  id: string;
  fingerprint: string;
  file: File;
  name: string;
  previewUrl: string;
  takenAt: string | null;
  lat: number | null;
  lng: number | null;
  coordSource: PhotoCoordSource;
  exif?: ExifSummary;
  uploadStatus: PhotoUploadStatus;
  uploadedMediaId: string | null;
  uploadError: string | null;
};

type ImportedRouteMeta = {
  id: string;
  fileName: string;
  format: ImportedRouteDraft['format'];
  title: string;
  subtitle: string;
  stopCount: number;
  trackPoints: TrackPoint[];
};

type WizardMapPickerState =
  | {
      kind: 'batch-unlocated';
      photoIds: string[];
      title: string;
      initialLat: number | null;
      initialLng: number | null;
    }
  | {
      kind: 'stop';
      stopIndex: number;
      title: string;
      initialLat: number;
      initialLng: number;
    };

type RegeoResponse = {
  name: string | null;
  region: string | null;
  address: string | null;
  provider: 'tianditu' | 'offline';
};

type UploadProgressState = {
  done: number;
  total: number;
  currentFileName: string;
  phase: 'uploading' | 'creating';
};

const MATCH_WINDOWS: readonly { minutes: number; label: string }[] = [
  { minutes: 30, label: '30分钟' },
  { minutes: 60, label: '60分钟' },
  { minutes: 180, label: '3小时' },
];

const GENERIC_FOLDER_RE =
  /^(dcim|camera|photos?|images?|pictures?|downloads?|desktop|media|files?|100apple|100media|new\s*folder|新建文件夹)$/i;

const GENERIC_STOP_NAME_RE =
  /^(?:归集站点|新站点|站点|轨迹点|轨迹站点|路标站点|地标|未命名站点|第\s*\d+\s*站|waypoint|point|track\s*point)\s*\d*$/i;

const GENERIC_ROUTE_TITLE_RE =
  /^(?:未命名轨迹|导入的\s*(?:gpx|geojson|kml)\s*旅程|imported\s*route|untitled|track|route)$/i;

const DEFAULT_FALLBACK_LAT = 30.2741;
const DEFAULT_FALLBACK_LNG = 120.1551;

function todayDayString(): string {
  return new Date().toISOString().slice(0, 10);
}

function isImageFile(file: File): boolean {
  return (
    file.type.startsWith('image/') ||
    /\.(jpe?g|png|webp|avif|heic|heif|gif)$/i.test(file.name)
  );
}

function isRouteFile(file: File): boolean {
  return /\.(gpx|geojson|kml|json)$/i.test(file.name);
}

function fileFingerprint(file: File): string {
  return `${file.name}::${file.size}::${file.lastModified}`;
}

function extractFolderHint(files: readonly File[]): string {
  for (const file of files) {
    const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath;
    if (!rel) continue;
    const parts = rel.split(/[/\\]+/).filter(Boolean);
    if (parts.length < 2) continue;
    const candidate = parts[0]!.trim();
    if (candidate && !GENERIC_FOLDER_RE.test(candidate)) {
      return candidate.slice(0, 60);
    }
  }
  return '';
}

function isPlaceholderOrAutoStopName(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed) return true;
  if (GENERIC_STOP_NAME_RE.test(trimmed)) return true;
  if (/附近(?:\s*#\d+)?$/.test(trimmed)) return true;
  return false;
}

function cleanPlaceLabel(name: string): string {
  return name
    .trim()
    .replace(/\s*#\d+$/, '')
    .replace(/附近$/, '')
    .trim();
}

function coordSourceBadge(source: PhotoCoordSource): string {
  switch (source) {
    case 'exif':
      return 'EXIF';
    case 'neighbor':
      return '邻近推算';
    case 'track':
      return '轨迹匹配';
    case 'manual':
      return '地图定位';
    case 'stop':
      return '归入站点';
    default:
      return '';
  }
}

function formatTakenShort(takenAt: string | null): string {
  if (!takenAt) return '无拍摄时间';
  const match = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/.exec(takenAt);
  if (match) return `${match[1]} ${match[2]}`;
  const day = localDay(takenAt);
  return day || '无拍摄时间';
}

function inferSmartJourneyTitle(params: {
  routeTitle: string;
  folderHint: string;
  stops: readonly Stop[];
  photos: readonly LocalPhotoItem[];
  anchors: readonly BasemapPlaceAnchor[];
}): string {
  const { routeTitle, folderHint, stops, photos, anchors } = params;

  const cleanRoute = routeTitle.trim();
  if (cleanRoute && !GENERIC_ROUTE_TITLE_RE.test(cleanRoute)) {
    return cleanRoute.slice(0, 120);
  }

  const cleanFolder = folderHint.trim();
  if (cleanFolder && !GENERIC_FOLDER_RE.test(cleanFolder)) {
    return cleanFolder.slice(0, 120);
  }

  const days = [
    ...stops.map((s) => localDay(s.date)),
    ...photos.map((p) => localDay(p.takenAt)),
  ]
    .filter((d) => d.length === 10)
    .sort();
  const earliestMonth = days[0] ? days[0].slice(0, 7).replace('-', '.') : '';

  const placeNames: string[] = [];
  for (const stop of stops) {
    let label = '';
    if (!GENERIC_STOP_NAME_RE.test(stop.name.trim())) {
      label = cleanPlaceLabel(stop.name);
    }
    if (!label && isValidCoord(stop.lat, stop.lng)) {
      const nearest = findNearestPlace(stop.lat, stop.lng, anchors, 80);
      if (nearest) label = nearest.place.name;
    }
    if (label && !placeNames.includes(label)) {
      placeNames.push(label);
    }
    if (placeNames.length >= 2) break;
  }

  if (placeNames.length > 0) {
    const placePart = placeNames.join(' · ');
    return earliestMonth ? `${earliestMonth} ${placePart}行记` : `${placePart}行记`;
  }

  if (earliestMonth) {
    return `${earliestMonth} 旅途记录`;
  }

  if (stops.length > 0 || photos.length > 0) {
    return `${todayDayString().slice(0, 7).replace('-', '.')} 旅途记录`;
  }

  return '';
}

function computeDateRange(
  stops: readonly Stop[],
  photos: readonly LocalPhotoItem[],
  fallbackStart: string,
  fallbackEnd: string,
): { startDate: string; endDate: string } {
  const stopDays = stops
    .map((s) => localDay(s.date))
    .filter((d) => d.length === 10)
    .sort();
  if (stopDays.length > 0) {
    return {
      startDate: stopDays[0]!,
      endDate: stopDays[stopDays.length - 1]!,
    };
  }
  const photoDays = photos
    .map((p) => localDay(p.takenAt))
    .filter((d) => d.length === 10)
    .sort();
  if (photoDays.length > 0) {
    return {
      startDate: photoDays[0]!,
      endDate: photoDays[photoDays.length - 1]!,
    };
  }
  const safeStart = localDay(fallbackStart) || todayDayString();
  const safeEnd = localDay(fallbackEnd) || safeStart;
  return {
    startDate: safeStart,
    endDate: safeEnd < safeStart ? safeStart : safeEnd,
  };
}

function preserveCustomNamesAcrossRecluster(
  prevStops: readonly Stop[],
  nextStops: Stop[],
  manuallyNamedStopIds: Set<string>,
): { stops: Stop[]; preservedNameStopIds: Set<string> } {
  const isCustomNamed = (s: Stop) =>
    (manuallyNamedStopIds.has(s.id) && s.name.trim().length > 0) ||
    (s.id.startsWith('stop_route_') && !isPlaceholderOrAutoStopName(s.name));

  const customPrev = prevStops.filter(
    (s) => isCustomNamed(s) || s.note.trim().length > 0,
  );
  const preservedNameStopIds = new Set<string>();
  if (customPrev.length === 0) return { stops: nextStops, preservedNameStopIds };

  const usedPrevIds = new Set<string>();
  const stops = nextStops.map((nextStop) => {
    let bestMatch: Stop | null = null;
    let bestOverlap = 0;
    for (const prev of customPrev) {
      if (usedPrevIds.has(prev.id)) continue;
      let overlap = 0;
      for (const mid of nextStop.mediaIds) {
        if (prev.mediaIds.includes(mid)) overlap += 1;
      }
      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        bestMatch = prev;
      }
    }
    if (!bestMatch || bestOverlap === 0) return nextStop;
    usedPrevIds.add(bestMatch.id);
    const keepCustomName = isCustomNamed(bestMatch);
    if (keepCustomName) {
      preservedNameStopIds.add(nextStop.id);
      manuallyNamedStopIds.add(nextStop.id);
    }
    return {
      ...nextStop,
      name: keepCustomName ? bestMatch.name : nextStop.name,
      region: keepCustomName && bestMatch.region.trim() ? bestMatch.region : nextStop.region,
      note: bestMatch.note.trim() ? bestMatch.note : nextStop.note,
    };
  });

  return { stops, preservedNameStopIds };
}

async function runWithConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  let cursor = 0;
  const limit = Math.max(1, Math.min(concurrency, items.length));
  const runners = Array.from({ length: limit }, async () => {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      await worker(items[idx]!, idx);
    }
  });
  await Promise.all(runners);
}

export function JourneyImportWizard({
  open,
  initialFiles,
  nextSortOrder,
  onClose,
  onImported,
}: JourneyImportWizardProps) {
  const [photos, setPhotos] = useState<LocalPhotoItem[]>([]);
  const [importedRoutes, setImportedRoutes] = useState<ImportedRouteMeta[]>([]);
  const [draftStops, setDraftStops] = useState<Stop[]>([]);

  const [title, setTitle] = useState('');
  const [subtitle, setSubtitle] = useState('');
  const [startDate, setStartDate] = useState(todayDayString);
  const [endDate, setEndDate] = useState(todayDayString);
  const [visibility, setVisibility] = useState<'private' | 'public'>('private');
  const [coverLocalId, setCoverLocalId] = useState<string | null>(null);

  const [clusterPresetId, setClusterPresetId] = useState<ClusterPresetId>('regional');
  const [matchWindowMinutes, setMatchWindowMinutes] = useState<number>(60);
  const [selectedUnlocatedIds, setSelectedUnlocatedIds] = useState<Set<string>>(() => new Set());
  const [assignTargetStopIdx, setAssignTargetStopIdx] = useState<number>(0);
  const [uploadUnlocatedToPending, setUploadUnlocatedToPending] = useState<boolean>(true);

  const [basemapAnchors, setBasemapAnchors] = useState<BasemapPlaceAnchor[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [inspectingCount, setInspectingCount] = useState(0);
  const [resolvingStopNames, setResolvingStopNames] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<UploadProgressState | null>(null);

  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [mapPicker, setMapPicker] = useState<WizardMapPickerState | null>(null);

  const titleInputRef = useRef<HTMLInputElement>(null);
  const objectUrlsRef = useRef<Set<string>>(new Set());
  const seenFingerprintsRef = useRef<Set<string>>(new Set());
  const sessionTokenRef = useRef<number>(0);
  const idCounterRef = useRef<number>(0);
  const wasOpenRef = useRef<boolean>(false);

  const titleManuallyEditedRef = useRef<boolean>(false);
  const datesManuallyEditedRef = useRef<boolean>(false);
  const stopsManuallyEditedRef = useRef<boolean>(false);
  const manuallyNamedStopIdsRef = useRef<Set<string>>(new Set());
  const folderHintRef = useRef<string>('');
  const routeTitleHintRef = useRef<string>('');
  const basemapAnchorsRef = useRef<BasemapPlaceAnchor[]>([]);
  const photosRef = useRef<LocalPhotoItem[]>([]);
  const draftStopsRef = useRef<Stop[]>([]);
  const clusterPresetRef = useRef<ClusterPresetId>('regional');

  photosRef.current = photos;
  draftStopsRef.current = draftStops;
  clusterPresetRef.current = clusterPresetId;
  basemapAnchorsRef.current = basemapAnchors;

  const nextLocalId = useCallback((prefix: string) => {
    idCounterRef.current += 1;
    return `${prefix}_${Date.now().toString(36)}_${idCounterRef.current}`;
  }, []);

  const createTrackedObjectUrl = useCallback((file: File): string => {
    const url = URL.createObjectURL(file);
    objectUrlsRef.current.add(url);
    return url;
  }, []);

  const revokeTrackedObjectUrl = useCallback((url: string) => {
    if (!url) return;
    if (objectUrlsRef.current.has(url)) {
      URL.revokeObjectURL(url);
      objectUrlsRef.current.delete(url);
    }
  }, []);

  const revokeAllObjectUrls = useCallback(() => {
    for (const url of objectUrlsRef.current) {
      URL.revokeObjectURL(url);
    }
    objectUrlsRef.current.clear();
  }, []);

  // Revoke all created ObjectURLs on unmount
  useEffect(() => {
    return () => {
      sessionTokenRef.current += 1;
      revokeAllObjectUrls();
    };
  }, [revokeAllObjectUrls]);

  // Lazily load rich basemap place anchors when modal opens
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void loadRichBasemapGeoJson()
      .then((geo) => {
        if (cancelled) return;
        const anchors = extractBasemapAnchors(geo);
        setBasemapAnchors(anchors);
        basemapAnchorsRef.current = anchors;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open]);

  const resetWizardState = useCallback(() => {
    sessionTokenRef.current += 1;
    revokeAllObjectUrls();
    seenFingerprintsRef.current.clear();
    titleManuallyEditedRef.current = false;
    datesManuallyEditedRef.current = false;
    stopsManuallyEditedRef.current = false;
    manuallyNamedStopIdsRef.current.clear();
    folderHintRef.current = '';
    routeTitleHintRef.current = '';
    photosRef.current = [];
    draftStopsRef.current = [];
    clusterPresetRef.current = 'regional';

    const today = todayDayString();
    setPhotos([]);
    setImportedRoutes([]);
    setDraftStops([]);
    setTitle('');
    setSubtitle('');
    setStartDate(today);
    setEndDate(today);
    setVisibility('private');
    setCoverLocalId(null);
    setClusterPresetId('regional');
    setMatchWindowMinutes(60);
    setSelectedUnlocatedIds(new Set());
    setAssignTargetStopIdx(0);
    setUploadUnlocatedToPending(true);
    setDragOver(false);
    setInspectingCount(0);
    setResolvingStopNames(false);
    setSubmitting(false);
    setUploadProgress(null);
    setNotice('');
    setError('');
    setMapPicker(null);
  }, [revokeAllObjectUrls]);

  const activePreset = useMemo(
    () => CLUSTER_PRESETS.find((p) => p.id === clusterPresetId) ?? CLUSTER_PRESETS[1] ?? CLUSTER_PRESETS[0]!,
    [clusterPresetId],
  );

  const locatedPhotos = useMemo(
    () => photos.filter((p) => isValidCoord(p.lat, p.lng)),
    [photos],
  );
  const unlocatedPhotos = useMemo(
    () => photos.filter((p) => !isValidCoord(p.lat, p.lng)),
    [photos],
  );
  const unassignedLocatedPhotos = useMemo(() => {
    const assigned = new Set<string>();
    for (const stop of draftStops) {
      for (const mid of stop.mediaIds) assigned.add(mid);
    }
    return locatedPhotos.filter((p) => !assigned.has(p.id));
  }, [draftStops, locatedPhotos]);
  const photoById = useMemo(() => {
    const map = new Map<string, LocalPhotoItem>();
    for (const p of photos) map.set(p.id, p);
    return map;
  }, [photos]);

  const allTrackPoints = useMemo(
    () => importedRoutes.flatMap((r) => r.trackPoints),
    [importedRoutes],
  );
  const timedTrackPointCount = useMemo(
    () => allTrackPoints.filter((tp) => tp.timeMs !== null && Number.isFinite(tp.timeMs)).length,
    [allTrackPoints],
  );
  const unlocatedWithTimeCount = useMemo(
    () => unlocatedPhotos.filter((p) => Boolean(p.takenAt)).length,
    [unlocatedPhotos],
  );

  const routeDistanceKm = useMemo(() => computeJourneyDistanceKm(draftStops), [draftStops]);

  const hasContent = photos.length > 0 || importedRoutes.length > 0 || draftStops.length > 0;

  // Keep assignTargetStopIdx in bounds
  useEffect(() => {
    if (draftStops.length === 0) {
      setAssignTargetStopIdx(0);
    } else if (assignTargetStopIdx >= draftStops.length) {
      setAssignTargetStopIdx(draftStops.length - 1);
    }
  }, [draftStops.length, assignTargetStopIdx]);

  // Keep selectedUnlocatedIds pruned to currently unlocated items
  useEffect(() => {
    const validSet = new Set(unlocatedPhotos.map((p) => p.id));
    setSelectedUnlocatedIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (validSet.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [unlocatedPhotos]);

  // Auto-select cover photo when unset or invalid
  const coverCandidates = useMemo(() => {
    const inStopIds = new Set<string>();
    for (const s of draftStops) {
      for (const mid of s.mediaIds) inStopIds.add(mid);
    }
    const uploadable = uploadUnlocatedToPending ? photos : locatedPhotos;
    const primary = uploadable.filter((p) => inStopIds.has(p.id));
    const secondary = uploadable.filter(
      (p) => !inStopIds.has(p.id) && isValidCoord(p.lat, p.lng),
    );
    const tertiary = uploadable.filter(
      (p) => !inStopIds.has(p.id) && !isValidCoord(p.lat, p.lng),
    );
    return [...primary, ...secondary, ...tertiary];
  }, [draftStops, photos, locatedPhotos, uploadUnlocatedToPending]);

  useEffect(() => {
    if (coverCandidates.length === 0) {
      if (coverLocalId !== null) setCoverLocalId(null);
      return;
    }
    const stillValid = coverLocalId !== null && coverCandidates.some((p) => p.id === coverLocalId);
    if (!stillValid) {
      const firstLocated = coverCandidates.find((p) => isValidCoord(p.lat, p.lng));
      setCoverLocalId(firstLocated?.id ?? coverCandidates[0]!.id);
    }
  }, [coverCandidates, coverLocalId]);

  const syncDatesAndSmartTitle = useCallback(
    (nextStops: Stop[], nextPhotos: LocalPhotoItem[]) => {
      if (!datesManuallyEditedRef.current) {
        const range = computeDateRange(nextStops, nextPhotos, todayDayString(), todayDayString());
        setStartDate(range.startDate);
        setEndDate(range.endDate);
      }
      if (!titleManuallyEditedRef.current) {
        const inferred = inferSmartJourneyTitle({
          routeTitle: routeTitleHintRef.current,
          folderHint: folderHintRef.current,
          stops: nextStops,
          photos: nextPhotos,
          anchors: basemapAnchorsRef.current,
        });
        if (inferred) setTitle(inferred);
      }
    },
    [],
  );

  const buildPhotoClusters = useCallback(
    (
      allPhotos: readonly LocalPhotoItem[],
      presetId: ClusterPresetId,
      fallbackDate: string,
      existingStopCount = 0,
    ): Stop[] => {
      const preset =
        CLUSTER_PRESETS.find((p) => p.id === presetId) ?? CLUSTER_PRESETS[1] ?? CLUSTER_PRESETS[0]!;
      const located = allPhotos.filter((p) => isValidCoord(p.lat, p.lng));
      if (located.length === 0) return [];
      return clusterGeoItemsIntoStops(
        located.map((p) => ({
          id: p.id,
          name: p.name,
          takenAt: p.takenAt,
          lat: p.lat,
          lng: p.lng,
          confirmed: true,
        })),
        {
          maxDistanceKm: preset.maxDistanceKm,
          maxTimeGapHours: preset.maxTimeGapHours,
          defaultDate: fallbackDate,
          idPrefix: `stop_wiz_${Date.now().toString(36)}`,
          existingStopCount,
          placeAnchors: basemapAnchorsRef.current,
          useNearestPlaceName: true,
        },
      );
    },
    [],
  );

  const integrateNewlyLocatedPhotos = useCallback(
    (
      nextPhotos: LocalPhotoItem[],
      newlyLocatedIds: ReadonlySet<string>,
      overridePlace?: { placeName?: string; region?: string },
    ): Stop[] => {
      const prevStops = draftStopsRef.current;
      const presetId = clusterPresetRef.current;
      const preset =
        CLUSTER_PRESETS.find((p) => p.id === presetId) ?? CLUSTER_PRESETS[1] ?? CLUSTER_PRESETS[0]!;
      const hasRouteStops = prevStops.some((s) => s.id.startsWith('stop_route_'));

      if (!stopsManuallyEditedRef.current && !hasRouteStops) {
        const rawClusters = buildPhotoClusters(nextPhotos, presetId, startDate, 0);
        const preserved = preserveCustomNamesAcrossRecluster(
          prevStops,
          rawClusters,
          manuallyNamedStopIdsRef.current,
        );
        let reclustered = preserved.stops;
        const cleanOverrideName = overridePlace?.placeName?.trim() || '';
        const cleanOverrideRegion = overridePlace?.region?.trim() || '';
        if (cleanOverrideName) {
          let overrideIdx = 0;
          reclustered = reclustered.map((stop) => {
            const touchesNew = stop.mediaIds.some((mid) => newlyLocatedIds.has(mid));
            if (!touchesNew || preserved.preservedNameStopIds.has(stop.id)) return stop;
            overrideIdx += 1;
            const nextName =
              overrideIdx === 1 ? cleanOverrideName : `${cleanOverrideName} #${overrideIdx}`;
            manuallyNamedStopIdsRef.current.add(stop.id);
            return {
              ...stop,
              name: nextName,
              region: cleanOverrideRegion || stop.region,
            };
          });
        }
        return reclustered;
      }

      // Preserve manually edited or route-imported stops; merge close photos or append new stops
      const newlyLocated = nextPhotos.filter(
        (p) => newlyLocatedIds.has(p.id) && isValidCoord(p.lat, p.lng),
      );
      if (newlyLocated.length === 0) return prevStops;

      const working = prevStops.map((s) => ({ ...s, mediaIds: [...s.mediaIds] }));
      const unmatched: LocalPhotoItem[] = [];
      const snapRadiusKm = Math.min(preset.maxDistanceKm, 12);

      for (const item of newlyLocated) {
        let bestIdx = -1;
        let bestDist = Infinity;
        for (let i = 0; i < working.length; i += 1) {
          const s = working[i]!;
          if (!isValidCoord(s.lat, s.lng)) continue;
          const dist = haversineKm({ lat: s.lat, lng: s.lng }, { lat: item.lat!, lng: item.lng! });
          if (dist <= snapRadiusKm && dist < bestDist) {
            bestDist = dist;
            bestIdx = i;
          }
        }
        if (bestIdx >= 0) {
          const target = working[bestIdx]!;
          if (!target.mediaIds.includes(item.id)) {
            target.mediaIds.push(item.id);
          }
        } else {
          unmatched.push(item);
        }
      }

      if (unmatched.length > 0) {
        let appended = buildPhotoClusters(unmatched, presetId, startDate, working.length);
        const cleanOverrideName = overridePlace?.placeName?.trim() || '';
        const cleanOverrideRegion = overridePlace?.region?.trim() || '';
        if (cleanOverrideName) {
          appended = appended.map((stop, idx) => {
            const nextName = idx === 0 ? cleanOverrideName : `${cleanOverrideName} #${idx + 1}`;
            manuallyNamedStopIdsRef.current.add(stop.id);
            return {
              ...stop,
              name: nextName,
              region: cleanOverrideRegion || stop.region,
            };
          });
        }
        working.push(...appended);
      }

      return working;
    },
    [buildPhotoClusters, startDate],
  );

  const ingestFiles = useCallback(
    async (rawFiles: File[]) => {
      if (rawFiles.length === 0) return;
      const token = sessionTokenRef.current;

      const folderHint = extractFolderHint(rawFiles);
      if (folderHint && !folderHintRef.current) {
        folderHintRef.current = folderHint;
      }

      const imageFiles: File[] = [];
      const routeFiles: File[] = [];
      let duplicateCount = 0;
      let ignoredCount = 0;

      for (const file of rawFiles) {
        if (isImageFile(file)) {
          const fp = fileFingerprint(file);
          if (seenFingerprintsRef.current.has(fp)) {
            duplicateCount += 1;
            continue;
          }
          seenFingerprintsRef.current.add(fp);
          imageFiles.push(file);
        } else if (isRouteFile(file)) {
          routeFiles.push(file);
        } else {
          ignoredCount += 1;
        }
      }

      if (imageFiles.length === 0 && routeFiles.length === 0) {
        if (duplicateCount > 0) {
          setNotice(`已跳过 ${duplicateCount} 个重复文件。`);
        } else if (ignoredCount > 0) {
          setError(`未识别到支持的图片或 GPX / GeoJSON / KML 轨迹文件（已忽略 ${ignoredCount} 项）。`);
        }
        return;
      }

      setError('');
      const totalToScan = imageFiles.length + routeFiles.length;
      setInspectingCount((prev) => prev + totalToScan);

      try {
        const addedPhotos: LocalPhotoItem[] = [];
        const addedRoutes: ImportedRouteMeta[] = [];
        const addedRouteStops: Stop[] = [];
        const routeErrors: string[] = [];

        // 1. Parse route files (GPX / GeoJSON / KML)
        for (const rFile of routeFiles) {
          if (sessionTokenRef.current !== token) return;
          try {
            const draft = await parseRouteFile(rFile);
            if (sessionTokenRef.current !== token) return;
            const routeId = nextLocalId('route');
            addedRoutes.push({
              id: routeId,
              fileName: rFile.name,
              format: draft.format,
              title: draft.title,
              subtitle: draft.subtitle,
              stopCount: draft.stops.length,
              trackPoints: draft.trackPoints,
            });
            if (draft.title.trim() && !routeTitleHintRef.current) {
              routeTitleHintRef.current = draft.title.trim();
            }
            if (draft.subtitle.trim()) {
              setSubtitle((prev) => (prev.trim() ? prev : draft.subtitle.trim()));
            }
            for (let i = 0; i < draft.stops.length; i += 1) {
              const ds = draft.stops[i]!;
              addedRouteStops.push({
                id: nextLocalId('stop_route'),
                name: ds.name || `轨迹站点 ${i + 1}`,
                region: ds.region || '',
                lat: ds.lat,
                lng: ds.lng,
                date: localDay(ds.date) || todayDayString(),
                note: ds.note || '',
                mediaIds: [],
              });
            }
          } catch (err) {
            routeErrors.push(
              `${rFile.name}：${err instanceof Error ? err.message : '轨迹解析失败'}`,
            );
          }
        }

        // 2. Fast local EXIF inspection for images in batches (concurrency 6)
        const inspectedSlots: Array<LocalPhotoItem | null> = new Array(imageFiles.length).fill(null);
        await runWithConcurrency(imageFiles, 6, async (file, index) => {
          if (sessionTokenRef.current !== token) return;
          let takenAt: string | null = null;
          let lat: number | null = null;
          let lng: number | null = null;
          let exif: ExifSummary | undefined;
          try {
            const meta = await inspectAtlasImageMeta(file);
            takenAt = meta.takenAt;
            lat = meta.lat;
            lng = meta.lng;
            exif = meta.exif;
          } catch {
            /* Corrupted EXIF header — keep photo without fabricating GPS */
          }
          if (sessionTokenRef.current !== token) return;

          const hasGps = isValidCoord(lat, lng);
          const previewUrl = createTrackedObjectUrl(file);
          inspectedSlots[index] = {
            id: nextLocalId('local'),
            fingerprint: fileFingerprint(file),
            file,
            name: file.name,
            previewUrl,
            takenAt,
            lat: hasGps ? lat : null,
            lng: hasGps ? lng : null,
            coordSource: hasGps ? 'exif' : null,
            ...(exif ? { exif } : {}),
            uploadStatus: 'idle',
            uploadedMediaId: null,
            uploadError: null,
          };
        });

        if (sessionTokenRef.current !== token) {
          for (const slot of inspectedSlots) {
            if (slot) revokeTrackedObjectUrl(slot.previewUrl);
          }
          return;
        }

        for (const slot of inspectedSlots) {
          if (slot) addedPhotos.push(slot);
        }

        const nextPhotos = [...photosRef.current, ...addedPhotos];
        photosRef.current = nextPhotos;
        setPhotos(nextPhotos);
        if (addedRoutes.length > 0) {
          setImportedRoutes((prev) => [...prev, ...addedRoutes]);
        }

        // Update draft stops
        let nextStops = [...draftStopsRef.current];
        if (addedRouteStops.length > 0) {
          nextStops = [...nextStops, ...addedRouteStops];
        }

        const newlyLocatedIds = new Set(
          addedPhotos.filter((p) => isValidCoord(p.lat, p.lng)).map((p) => p.id),
        );

        if (newlyLocatedIds.size > 0) {
          if (!stopsManuallyEditedRef.current && addedRouteStops.length === 0 && !nextStops.some((s) => s.id.startsWith('stop_route_'))) {
            const reclustered = buildPhotoClusters(nextPhotos, clusterPresetRef.current, startDate, 0);
            nextStops = preserveCustomNamesAcrossRecluster(
              nextStops,
              reclustered,
              manuallyNamedStopIdsRef.current,
            ).stops;
          } else {
            // Merge/append newly located photos while preserving existing route or edited stops
            draftStopsRef.current = nextStops;
            nextStops = integrateNewlyLocatedPhotos(nextPhotos, newlyLocatedIds);
          }
        }

        draftStopsRef.current = nextStops;
        setDraftStops(nextStops);
        syncDatesAndSmartTitle(nextStops, nextPhotos);

        // Build helpful summary notice
        const parts: string[] = [];
        if (addedPhotos.length > 0) {
          const gpsCount = newlyLocatedIds.size;
          const missingCount = addedPhotos.length - gpsCount;
          parts.push(
            `已载入 ${addedPhotos.length} 张照片（${gpsCount} 张含 GPS${missingCount > 0 ? `，${missingCount} 张缺坐标` : ''}）`,
          );
        }
        if (addedRoutes.length > 0) {
          const totalTrackPts = addedRoutes.reduce((sum, r) => sum + r.trackPoints.length, 0);
          parts.push(
            `已导入 ${addedRoutes.length} 份轨迹（${addedRouteStops.length} 站，${totalTrackPts} 个轨迹点）`,
          );
        }
        if (duplicateCount > 0) parts.push(`跳过 ${duplicateCount} 个重复文件`);
        if (ignoredCount > 0) parts.push(`忽略 ${ignoredCount} 个非支持文件`);
        if (parts.length > 0) setNotice(parts.join('；') + '。');
        if (routeErrors.length > 0) setError(routeErrors.join('；'));
      } finally {
        if (sessionTokenRef.current === token) {
          setInspectingCount((prev) => Math.max(0, prev - totalToScan));
        }
      }
    },
    [
      buildPhotoClusters,
      createTrackedObjectUrl,
      integrateNewlyLocatedPhotos,
      nextLocalId,
      revokeTrackedObjectUrl,
      startDate,
      syncDatesAndSmartTitle,
    ],
  );

  // Handle modal open/close transitions & initialFiles intake
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      wasOpenRef.current = true;
      resetWizardState();
      if (initialFiles && initialFiles.length > 0) {
        void ingestFiles(initialFiles);
      }
    } else if (!open && wasOpenRef.current) {
      wasOpenRef.current = false;
      resetWizardState();
    }
  }, [open, initialFiles, resetWizardState, ingestFiles]);

  // Escape closes ONLY when not uploading and AdminMapPicker is closed
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !submitting && mapPicker === null) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, submitting, mapPicker, onClose]);

  const handleFileInput = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (files.length > 0) void ingestFiles(files);
  };

  const handleDrop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setDragOver(false);
    if (submitting) return;
    const files = Array.from(event.dataTransfer.files ?? []);
    if (files.length > 0) void ingestFiles(files);
  };

  // --- Missing-GPS Quick-Fix Actions ---

  const handleInferFromNeighbors = () => {
    setError('');
    const matched = inferMissingCoordsFromNeighbors(
      photos.map((p) => ({ id: p.id, takenAt: p.takenAt, lat: p.lat, lng: p.lng })),
      matchWindowMinutes,
    );
    if (matched.size === 0) {
      setNotice(`在前后 ${matchWindowMinutes} 分钟窗口内未找到可匹配的邻近照片坐标，可尝试放宽时间窗口或使用地图批量定位。`);
      return;
    }

    const newlyLocatedIds = new Set<string>();
    const nextPhotos = photos.map((p) => {
      const m = matched.get(p.id);
      if (!m) return p;
      newlyLocatedIds.add(p.id);
      return {
        ...p,
        lat: Number(m.lat.toFixed(6)),
        lng: Number(m.lng.toFixed(6)),
        coordSource: 'neighbor' as const,
      };
    });

    const nextStops = integrateNewlyLocatedPhotos(nextPhotos, newlyLocatedIds);
    setPhotos(nextPhotos);
    setDraftStops(nextStops);
    syncDatesAndSmartTitle(nextStops, nextPhotos);
    setNotice(`已按拍摄时间套用邻近照片坐标，成功补全 ${newlyLocatedIds.size} 张照片并更新站点草稿。`);
  };

  const handleMatchToTrack = () => {
    setError('');
    const matched = matchPhotosToTrack(
      photos.map((p) => ({ id: p.id, takenAt: p.takenAt, lat: p.lat, lng: p.lng })),
      allTrackPoints,
      matchWindowMinutes,
    );
    if (matched.size === 0) {
      setNotice(`在 ${matchWindowMinutes} 分钟时间窗口内未找到可与轨迹时间戳匹配的照片，可尝试放宽窗口或手动地图定位。`);
      return;
    }

    const newlyLocatedIds = new Set<string>();
    const nextPhotos = photos.map((p) => {
      const m = matched.get(p.id);
      if (!m) return p;
      newlyLocatedIds.add(p.id);
      return {
        ...p,
        lat: Number(m.lat.toFixed(6)),
        lng: Number(m.lng.toFixed(6)),
        coordSource: 'track' as const,
      };
    });

    const nextStops = integrateNewlyLocatedPhotos(nextPhotos, newlyLocatedIds);
    setPhotos(nextPhotos);
    setDraftStops(nextStops);
    syncDatesAndSmartTitle(nextStops, nextPhotos);
    setNotice(`已按导入轨迹时间戳成功匹配 ${newlyLocatedIds.size} 张照片的坐标。`);
  };

  const toggleSelectUnlocated = (photoId: string) => {
    setSelectedUnlocatedIds((prev) => {
      const next = new Set(prev);
      if (next.has(photoId)) next.delete(photoId);
      else next.add(photoId);
      return next;
    });
  };

  const toggleSelectAllUnlocated = () => {
    if (selectedUnlocatedIds.size === unlocatedPhotos.length) {
      setSelectedUnlocatedIds(new Set());
    } else {
      setSelectedUnlocatedIds(new Set(unlocatedPhotos.map((p) => p.id)));
    }
  };

  const openBatchMapPicker = () => {
    const ids = Array.from(selectedUnlocatedIds);
    if (ids.length === 0) return;
    const anchorStop = draftStops[draftStops.length - 1];
    setMapPicker({
      kind: 'batch-unlocated',
      photoIds: ids,
      title: `批量地图定位（已选 ${ids.length} 张照片）`,
      initialLat: anchorStop && isValidCoord(anchorStop.lat, anchorStop.lng) ? anchorStop.lat : null,
      initialLng: anchorStop && isValidCoord(anchorStop.lat, anchorStop.lng) ? anchorStop.lng : null,
    });
  };

  const handleAssignUnlocatedToStop = () => {
    const targetStop = draftStops[assignTargetStopIdx];
    const ids = Array.from(selectedUnlocatedIds);
    if (!targetStop || ids.length === 0) return;

    const idSet = new Set(ids);
    const nextPhotos = photos.map((p) =>
      idSet.has(p.id)
        ? {
            ...p,
            lat: targetStop.lat,
            lng: targetStop.lng,
            coordSource: 'stop' as const,
          }
        : p,
    );

    const nextStops = draftStops.map((s, i) => {
      if (i !== assignTargetStopIdx) return s;
      const mergedIds = [...s.mediaIds];
      for (const id of ids) {
        if (!mergedIds.includes(id)) mergedIds.push(id);
      }
      return { ...s, mediaIds: mergedIds };
    });

    stopsManuallyEditedRef.current = true;
    setPhotos(nextPhotos);
    setDraftStops(nextStops);
    setSelectedUnlocatedIds(new Set());
    syncDatesAndSmartTitle(nextStops, nextPhotos);
    setNotice(
      `已将 ${ids.length} 张照片归入「第 ${assignTargetStopIdx + 1} 站 · ${targetStop.name || '未命名站点'}」并继承其坐标。`,
    );
  };

  const removeSinglePhoto = (photoId: string) => {
    if (submitting) return;
    const target = photoById.get(photoId);
    if (target) {
      revokeTrackedObjectUrl(target.previewUrl);
      seenFingerprintsRef.current.delete(target.fingerprint);
    }
    const nextPhotos = photos.filter((p) => p.id !== photoId);
    const nextStops = draftStops.map((s) =>
      s.mediaIds.includes(photoId)
        ? { ...s, mediaIds: s.mediaIds.filter((mid) => mid !== photoId) }
        : s,
    );
    setPhotos(nextPhotos);
    setDraftStops(nextStops);
  };

  const removeAllUnlocatedPhotos = () => {
    if (submitting || unlocatedPhotos.length === 0) return;
    const removedCount = unlocatedPhotos.length;
    const removeIds = new Set(unlocatedPhotos.map((p) => p.id));
    for (const p of unlocatedPhotos) {
      revokeTrackedObjectUrl(p.previewUrl);
      seenFingerprintsRef.current.delete(p.fingerprint);
    }
    const nextPhotos = photos.filter((p) => !removeIds.has(p.id));
    setPhotos(nextPhotos);
    setSelectedUnlocatedIds(new Set());
    setNotice(`已从本次导入中移除 ${removedCount} 张未定位照片。`);
  };

  // --- Stops Toolbar & Stop Editing Actions ---

  const handleSelectClusterPreset = (nextPresetId: ClusterPresetId) => {
    if (locatedPhotos.length === 0) {
      setClusterPresetId(nextPresetId);
      return;
    }
    const hasRouteStops = draftStops.some((s) => s.id.startsWith('stop_route_'));
    if (stopsManuallyEditedRef.current || hasRouteStops) {
      const ok = window.confirm(
        '切换归集粒度将按照片坐标与时间重新分组站点（会尽量保留自定义站名与手记），确认重新归集吗？',
      );
      if (!ok) return;
    }
    setClusterPresetId(nextPresetId);
    clusterPresetRef.current = nextPresetId;
    const routeOnlyStops = draftStops.filter(
      (s) => s.id.startsWith('stop_route_') && s.mediaIds.length === 0,
    );
    const reclustered = preserveCustomNamesAcrossRecluster(
      draftStops,
      buildPhotoClusters(photos, nextPresetId, startDate, routeOnlyStops.length),
      manuallyNamedStopIdsRef.current,
    ).stops;
    const nextStops = [...routeOnlyStops, ...reclustered];
    stopsManuallyEditedRef.current = false;
    setDraftStops(nextStops);
    syncDatesAndSmartTitle(nextStops, photos);
    const presetMeta = CLUSTER_PRESETS.find((p) => p.id === nextPresetId);
    setNotice(
      `已按「${presetMeta?.label ?? nextPresetId}」粒度重新归集为 ${nextStops.length} 个站点。`,
    );
  };

  const handleSmartFillStopNames = async () => {
    if (draftStops.length === 0 || resolvingStopNames) return;
    const token = sessionTokenRef.current;
    setResolvingStopNames(true);
    setError('');

    try {
      const targets = draftStops
        .map((stop, idx) => ({ stop, idx }))
        .filter(
          ({ stop }) =>
            isValidCoord(stop.lat, stop.lng) &&
            (isPlaceholderOrAutoStopName(stop.name) || !stop.region.trim()),
        );

      if (targets.length === 0) {
        setNotice('当前所有站点均已有自定义名称与地区。');
        return;
      }

      const resolvedMap = new Map<number, { name: string | null; region: string | null }>();
      let tiandituHits = 0;
      let offlineHits = 0;

      await runWithConcurrency(targets, 3, async ({ stop, idx }) => {
        if (sessionTokenRef.current !== token) return;
        let name: string | null = null;
        let region: string | null = null;

        try {
          const res = await apiJson<RegeoResponse>(
            `/api/atlas/regeo?lat=${encodeURIComponent(String(stop.lat))}&lng=${encodeURIComponent(String(stop.lng))}`,
          );
          if (res?.name?.trim()) {
            name = res.name.trim();
            region = res.region?.trim() || null;
            if (res.provider === 'tianditu') tiandituHits += 1;
          } else if (res?.region?.trim()) {
            region = res.region.trim();
          }
        } catch {
          /* Fall back to offline gazetteer */
        }

        if (!name || !region) {
          const nearest = findNearestPlace(stop.lat, stop.lng, basemapAnchorsRef.current, 80);
          if (nearest) {
            if (!name) {
              name = nearest.distanceKm <= 15 ? nearest.place.name : `${nearest.place.name}附近`;
              offlineHits += 1;
            }
            if (!region && nearest.place.region) {
              region = nearest.place.region;
            }
          }
        }

        if (name || region) {
          resolvedMap.set(idx, { name, region });
        }
      });

      if (sessionTokenRef.current !== token) return;

      if (resolvedMap.size === 0) {
        setNotice('暂未匹配到更精确的地名，可直接点击站点名称手动填写。');
        return;
      }

      let updatedCount = 0;
      const nextStops = draftStopsRef.current.map((stop, idx) => {
        const hit = resolvedMap.get(idx);
        if (!hit) return stop;
        const nextName =
          isPlaceholderOrAutoStopName(stop.name) && hit.name ? hit.name : stop.name;
        const nextRegion = !stop.region.trim() && hit.region ? hit.region : stop.region;
        if (nextName !== stop.name || nextRegion !== stop.region) {
          updatedCount += 1;
        }
        return { ...stop, name: nextName, region: nextRegion };
      });

      draftStopsRef.current = nextStops;
      setDraftStops(nextStops);
      syncDatesAndSmartTitle(nextStops, photosRef.current);

      const sourceNote =
        tiandituHits > 0 && offlineHits > 0
          ? `（天地图 ${tiandituHits} 站，离线地名库 ${offlineHits} 站）`
          : tiandituHits > 0
            ? '（来源：天地图逆地理编码）'
            : '（来源：离线地名库）';
      setNotice(`已智能填充 ${updatedCount} 个站点的名称与地区${sourceNote}。`);
    } finally {
      if (sessionTokenRef.current === token) {
        setResolvingStopNames(false);
      }
    }
  };

  const handleClusterUnassignedLocated = () => {
    if (unassignedLocatedPhotos.length === 0) return;
    const appended = buildPhotoClusters(
      unassignedLocatedPhotos,
      clusterPresetId,
      startDate,
      draftStops.length,
    );
    if (appended.length === 0) return;
    const nextStops = [...draftStops, ...appended];
    draftStopsRef.current = nextStops;
    setDraftStops(nextStops);
    syncDatesAndSmartTitle(nextStops, photos);
    setNotice(
      `已将 ${unassignedLocatedPhotos.length} 张未归站已定位照片聚为 ${appended.length} 个新站点。`,
    );
  };

  const handleAddManualStop = () => {
    const lastStop = draftStops[draftStops.length - 1];
    const lat =
      lastStop && isValidCoord(lastStop.lat, lastStop.lng) ? lastStop.lat : DEFAULT_FALLBACK_LAT;
    const lng =
      lastStop && isValidCoord(lastStop.lat, lastStop.lng) ? lastStop.lng : DEFAULT_FALLBACK_LNG;
    const date = localDay(lastStop?.date) || localDay(startDate) || todayDayString();

    const newStop: Stop = {
      id: nextLocalId('stop_manual'),
      name: `第 ${draftStops.length + 1} 站`,
      region: lastStop?.region ?? '',
      lat,
      lng,
      date,
      note: '',
      mediaIds: [],
    };
    stopsManuallyEditedRef.current = true;
    const nextStops = [...draftStops, newStop];
    setDraftStops(nextStops);
    syncDatesAndSmartTitle(nextStops, photos);
  };

  const updateStopField = <K extends keyof Stop>(idx: number, key: K, value: Stop[K]) => {
    stopsManuallyEditedRef.current = true;
    const currentStop = draftStopsRef.current[idx];
    if (key === 'name' && currentStop) {
      const nextNameStr = String(value).trim();
      if (nextNameStr && !isPlaceholderOrAutoStopName(nextNameStr)) {
        manuallyNamedStopIdsRef.current.add(currentStop.id);
      } else {
        manuallyNamedStopIdsRef.current.delete(currentStop.id);
      }
    }
    setDraftStops((prev) => {
      const next = prev.map((s, i) => (i === idx ? { ...s, [key]: value } : s));
      if (key === 'date' && !datesManuallyEditedRef.current) {
        const range = computeDateRange(next, photosRef.current, startDate, endDate);
        setStartDate(range.startDate);
        setEndDate(range.endDate);
      }
      return next;
    });
  };

  const moveStopOrder = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= draftStops.length) return;
    stopsManuallyEditedRef.current = true;
    setDraftStops((prev) => {
      const next = [...prev];
      const [item] = next.splice(idx, 1);
      next.splice(target, 0, item!);
      return next;
    });
  };

  const handleMergeWithNext = (idx: number) => {
    if (idx < 0 || idx >= draftStops.length - 1) return;
    stopsManuallyEditedRef.current = true;
    const first = draftStops[idx]!;
    const second = draftStops[idx + 1]!;
    if (
      manuallyNamedStopIdsRef.current.has(first.id) ||
      manuallyNamedStopIdsRef.current.has(second.id)
    ) {
      manuallyNamedStopIdsRef.current.add(first.id);
    }
    const merged = mergeAdjacentStops(draftStops, idx, idx + 1);
    draftStopsRef.current = merged;
    setDraftStops(merged);
    syncDatesAndSmartTitle(merged, photos);
    setNotice(`已合并第 ${idx + 1} 站与第 ${idx + 2} 站。`);
  };

  const handleDeleteStop = (idx: number) => {
    stopsManuallyEditedRef.current = true;
    const nextStops = draftStops.filter((_, i) => i !== idx);
    setDraftStops(nextStops);
    syncDatesAndSmartTitle(nextStops, photos);
  };

  const handleMovePhotoStop = (fromIdx: number, toIdx: number, mediaId: string) => {
    if (fromIdx === toIdx) return;
    stopsManuallyEditedRef.current = true;
    const nextStops = movePhotoBetweenStops(draftStops, fromIdx, toIdx, mediaId);
    setDraftStops(nextStops);
  };

  // --- Map Picker Confirm Handler ---

  const handleMapPickerConfirm = ({
    lat,
    lng,
    placeName,
    region,
  }: {
    lat: number;
    lng: number;
    placeName?: string;
    region?: string;
  }) => {
    if (!mapPicker) return;

    if (mapPicker.kind === 'batch-unlocated') {
      const idSet = new Set(mapPicker.photoIds);
      const nextPhotos = photos.map((p) =>
        idSet.has(p.id)
          ? {
              ...p,
              lat,
              lng,
              coordSource: 'manual' as const,
            }
          : p,
      );
      const nextStops = integrateNewlyLocatedPhotos(nextPhotos, idSet, { placeName, region });
      photosRef.current = nextPhotos;
      draftStopsRef.current = nextStops;
      setPhotos(nextPhotos);
      setDraftStops(nextStops);
      setSelectedUnlocatedIds(new Set());
      syncDatesAndSmartTitle(nextStops, nextPhotos);
      setNotice(
        `已为 ${idSet.size} 张照片批量设定坐标（${lat.toFixed(4)}, ${lng.toFixed(4)}${placeName ? ` · ${placeName}` : ''}）并更新站点草稿。`,
      );
      return;
    }

    const idx = mapPicker.stopIndex;
    stopsManuallyEditedRef.current = true;
    const cleanPlaceName = placeName?.trim() || '';
    const cleanRegion = region?.trim() || '';
    setDraftStops((prev) =>
      prev.map((s, i) => {
        if (i !== idx) return s;
        const canReplaceName =
          cleanPlaceName.length > 0 &&
          (!manuallyNamedStopIdsRef.current.has(s.id) || isPlaceholderOrAutoStopName(s.name));
        if (canReplaceName) {
          manuallyNamedStopIdsRef.current.add(s.id);
        }
        return {
          ...s,
          lat,
          lng,
          name: canReplaceName ? cleanPlaceName : s.name,
          region: cleanRegion && (!s.region.trim() || canReplaceName) ? cleanRegion : s.region,
        };
      }),
    );
    setNotice(
      `已更新第 ${idx + 1} 站坐标为 ${lat.toFixed(4)}, ${lng.toFixed(4)}${placeName ? `（${placeName}）` : ''}。`,
    );
  };

  // --- Concurrent Upload & Journey Creation Pipeline ---

  const photosSelectedForUpload = useMemo(
    () => (uploadUnlocatedToPending ? photos : locatedPhotos),
    [uploadUnlocatedToPending, photos, locatedPhotos],
  );

  const failedPhotos = useMemo(
    () => photosSelectedForUpload.filter((p) => p.uploadStatus === 'error'),
    [photosSelectedForUpload],
  );

  const runUploadAndCreate = async (mode: 'normal' | 'retry-failed' | 'skip-failed') => {
    if (submitting) return;
    const token = sessionTokenRef.current;

    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setError('请填写旅程标题后再创建。');
      titleInputRef.current?.focus();
      return;
    }

    const uploadTargets = uploadUnlocatedToPending ? photos : locatedPhotos;
    if (draftStops.length === 0 && uploadTargets.length === 0) {
      setError('请至少添加一个草稿站点或上传一张照片。');
      return;
    }
    if (draftStops.length > 200) {
      setError('单段旅程最多包含 200 个站点，请先合并部分站点。');
      return;
    }
    for (let i = 0; i < draftStops.length; i += 1) {
      const s = draftStops[i]!;
      if (!isValidCoord(s.lat, s.lng)) {
        setError(`第 ${i + 1} 站坐标无效，请通过地图选点修正。`);
        return;
      }
    }

    setError('');
    setNotice('');
    setSubmitting(true);

    // Map of local photo ID -> real server Media.id (pre-seeded with already-uploaded items)
    const idMap = new Map<string, string>();
    for (const p of uploadTargets) {
      if (p.uploadStatus === 'done' && p.uploadedMediaId) {
        idMap.set(p.id, p.uploadedMediaId);
      }
    }

    const queue =
      mode === 'skip-failed'
        ? []
        : uploadTargets.filter((p) =>
            mode === 'retry-failed'
              ? p.uploadStatus === 'error'
              : p.uploadStatus !== 'done' || !p.uploadedMediaId,
          );

    const failedIdsThisRun = new Set<string>();
    const totalCount = uploadTargets.length;
    let finishedCount = idMap.size;

    try {
      if (queue.length > 0) {
        setUploadProgress({
          done: finishedCount,
          total: totalCount,
          currentFileName: queue[0]!.name,
          phase: 'uploading',
        });

        await runWithConcurrency(queue, 3, async (item) => {
          if (sessionTokenRef.current !== token) return;

          setPhotos((prev) =>
            prev.map((p) =>
              p.id === item.id ? { ...p, uploadStatus: 'uploading', uploadError: null } : p,
            ),
          );
          setUploadProgress({
            done: finishedCount,
            total: totalCount,
            currentFileName: item.name,
            phase: 'uploading',
          });

          try {
            const processed = await processAtlasImage(item.file);
            if (sessionTokenRef.current !== token) return;

            const form = new FormData();
            form.append('files', processed.file, processed.file.name);
            form.append('thumbnail', processed.thumbnail, 'thumb-600.webp');
            form.append('preview', processed.preview, 'preview-1600.webp');
            form.append('width', String(processed.width));
            form.append('height', String(processed.height));

            const effectiveTakenAt = item.takenAt ?? processed.takenAt;
            if (effectiveTakenAt) form.append('takenAt', effectiveTakenAt);

            const hasItemCoords = isValidCoord(item.lat, item.lng);
            if (hasItemCoords) {
              form.append('lat', String(item.lat));
              form.append('lng', String(item.lng));
              form.append('confirmed', 'true');
            }
            // When unlocated, omit lat/lng/confirmed so the server never fabricates GPS.

            const effectiveExif = item.exif ?? processed.exif;
            if (effectiveExif) form.append('exif', JSON.stringify(effectiveExif));

            const res = await apiJson<{ media: Media[] }>('/api/media', {
              method: 'POST',
              body: form,
            });
            const uploaded = res.media?.[0];
            if (!uploaded?.id) {
              throw new Error('服务器未返回影像标识');
            }

            // If hash-deduplicated against an older unlocated record, sync newly confirmed coords
            if (hasItemCoords && (!uploaded.confirmed || uploaded.lat === null || uploaded.lng === null)) {
              try {
                await apiJson('/api/media', {
                  method: 'PATCH',
                  json: {
                    id: uploaded.id,
                    lat: item.lat,
                    lng: item.lng,
                    confirmed: true,
                  },
                });
              } catch {
                /* Best-effort sync for hash-deduplicated media */
              }
            }

            idMap.set(item.id, uploaded.id);
            finishedCount += 1;

            if (sessionTokenRef.current === token) {
              setPhotos((prev) =>
                prev.map((p) =>
                  p.id === item.id
                    ? {
                        ...p,
                        uploadStatus: 'done',
                        uploadedMediaId: uploaded.id,
                        uploadError: null,
                      }
                    : p,
                ),
              );
              setUploadProgress({
                done: finishedCount,
                total: totalCount,
                currentFileName: item.name,
                phase: 'uploading',
              });
            }
          } catch (err) {
            failedIdsThisRun.add(item.id);
            const message = err instanceof Error ? err.message : '影像上传失败';
            if (sessionTokenRef.current === token) {
              setPhotos((prev) =>
                prev.map((p) =>
                  p.id === item.id
                    ? { ...p, uploadStatus: 'error', uploadError: message }
                    : p,
                ),
              );
            }
          }
        });
      }

      if (sessionTokenRef.current !== token) return;

      // Count any remaining failed items in uploadTargets
      const stillFailedCount =
        mode === 'skip-failed'
          ? 0
          : uploadTargets.filter(
              (p) => failedIdsThisRun.has(p.id) || (!idMap.has(p.id) && p.uploadStatus === 'error'),
            ).length;

      if (stillFailedCount > 0) {
        setUploadProgress(null);
        setError(
          `有 ${stillFailedCount} 张影像上传失败，已保留当前草稿与 ${idMap.size} 张已成功影像。可点击「重试失败项」或「跳过失败项并创建旅程」。`,
        );
        return;
      }

      // Create Journey
      setUploadProgress({
        done: idMap.size,
        total: totalCount,
        currentFileName: cleanTitle,
        phase: 'creating',
      });

      const fallbackToday = todayDayString();
      const normalizedStart = localDay(startDate) || fallbackToday;
      const rawEnd = localDay(endDate) || normalizedStart;
      const normalizedEnd = rawEnd < normalizedStart ? normalizedStart : rawEnd;

      const normalizedStops: Stop[] = draftStops.map((stop, idx) => {
        const mappedMediaIds: string[] = [];
        for (const localMid of stop.mediaIds) {
          const realId = idMap.get(localMid);
          if (realId && !mappedMediaIds.includes(realId)) {
            mappedMediaIds.push(realId);
          }
        }
        const safeStopId = `stop_${Date.now().toString(36)}_${idx}`;
        return {
          id: safeStopId,
          name: (stop.name.trim() || `第 ${idx + 1} 站`).slice(0, 120),
          region: stop.region.trim().slice(0, 120),
          lat: Number(stop.lat.toFixed(5)),
          lng: Number(stop.lng.toFixed(5)),
          date: localDay(stop.date) || normalizedStart,
          note: stop.note.trim().slice(0, 10000),
          mediaIds: mappedMediaIds,
        };
      });

      let resolvedCoverId = coverLocalId ? (idMap.get(coverLocalId) ?? null) : null;
      if (!resolvedCoverId) {
        resolvedCoverId =
          normalizedStops.find((s) => s.mediaIds.length > 0)?.mediaIds[0] ?? null;
      }

      const journeyPayload: Journey = {
        id: `journey_${Date.now().toString(36)}`,
        title: cleanTitle.slice(0, 120),
        subtitle: subtitle.trim().slice(0, 500),
        startDate: normalizedStart,
        endDate: normalizedEnd,
        visibility,
        coverId: resolvedCoverId,
        stops: normalizedStops,
        createdAt: new Date().toISOString(),
        sortOrder: nextSortOrder,
        shareToken: null,
      };

      const res = await apiJson<{ journey: Journey }>('/api/journeys', {
        method: 'POST',
        json: journeyPayload,
      });

      if (sessionTokenRef.current !== token) return;

      const pendingQueuedCount = uploadUnlocatedToPending
        ? unlocatedPhotos.filter((p) => idMap.has(p.id)).length
        : 0;

      await onImported(res.journey, {
        uploadedCount: idMap.size,
        pendingSkippedCount: pendingQueuedCount,
      });
      onClose();
    } catch (err) {
      if (sessionTokenRef.current === token) {
        setError(err instanceof Error ? err.message : '创建旅程失败，请稍后重试。');
      }
    } finally {
      if (sessionTokenRef.current === token) {
        setSubmitting(false);
        setUploadProgress(null);
      }
    }
  };

  if (!open) return null;

  const isPureRouteMode = photosSelectedForUpload.length === 0 && draftStops.length > 0;
  const canSubmit =
    !submitting &&
    inspectingCount === 0 &&
    title.trim().length > 0 &&
    (draftStops.length > 0 || photosSelectedForUpload.length > 0);
  const progressPercent =
    uploadProgress && uploadProgress.total > 0
      ? Math.min(100, Math.round((uploadProgress.done / uploadProgress.total) * 100))
      : uploadProgress?.phase === 'creating'
        ? 100
        : 0;

  const wizardDialog = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="一键导入旅程"
      className="fixed inset-0 z-50 flex items-center justify-center overscroll-contain bg-black/55 p-3 backdrop-blur-xs sm:p-5"
      onClick={(event) => {
        if (event.target === event.currentTarget && !submitting && mapPicker === null) {
          onClose();
        }
      }}
    >
      <div className="flex max-h-[92vh] w-full max-w-[1040px] flex-col overflow-hidden rounded-[24px] border border-hairline bg-surface shadow-2xl">
        {/* Header */}
        <header className="flex items-center justify-between gap-3 border-b border-hairline bg-paper px-5 py-4">
          <div className="flex min-w-0 items-center gap-3">
            <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-surface text-accent">
              <Route className="h-4 w-4" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h2 className="m-0 truncate text-[17px] font-medium text-ink">一键导入旅程</h2>
              <p className="mt-0.5 mb-0 truncate text-[12.5px] text-ink-muted">
                批量拖入照片或 GPX / GeoJSON / KML 轨迹，补齐坐标并编排站点，一步生成完整旅程。
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {inspectingCount > 0 && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-hairline bg-surface px-3 py-1 text-[12px] text-accent">
                <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                <span>解析中…</span>
              </span>
            )}
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              aria-label="关闭导入向导"
              className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-surface text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink disabled:opacity-40"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </header>

        {/* Scrollable Body */}
        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {/* Intake Zone (prominent when empty, compact toolbar once items exist) */}
          <section
            onDragOver={(e) => {
              e.preventDefault();
              if (!dragOver) setDragOver(true);
            }}
            onDragLeave={(e) => {
              if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
              setDragOver(false);
            }}
            onDrop={handleDrop}
            className={[
              'rounded-[18px] border transition-colors',
              !hasContent ? 'border-2 border-dashed p-7 text-center sm:p-9' : 'border-dashed px-4 py-3',
              dragOver
                ? 'border-accent bg-page'
                : 'border-hairline-strong bg-paper/75',
            ].join(' ')}
          >
            {!hasContent ? (
              <div className="mx-auto flex max-w-[600px] flex-col items-center">
                <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-hairline bg-surface px-3.5 py-1.5 text-[12px] text-ink-muted">
                  <Camera className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                  <span>JPG / PNG / WebP / HEIC</span>
                  <span aria-hidden="true">·</span>
                  <Waypoints className="h-3.5 w-3.5 text-postmark" aria-hidden="true" />
                  <span>GPX / GeoJSON / KML</span>
                </div>
                <h3 className="m-0 text-[16px] font-medium text-ink">
                  拖拽旅途照片、整个文件夹或轨迹文件到这里
                </h3>
                <p className="mt-1.5 mb-5 text-[13px] text-ink-muted">
                  本地极速读取 EXIF 时间与坐标并自动聚类成站；缺少 GPS 的照片支持按邻近时间、轨迹匹配或一次地图打点批量补全。
                </p>

                <div className="flex flex-wrap items-center justify-center gap-2.5">
                  <label className="inline-flex min-h-[38px] cursor-pointer items-center gap-2 rounded-full bg-cta-bg px-4.5 text-[13px] font-medium text-cta-text transition-opacity hover:opacity-92">
                    <Upload className="h-4 w-4" aria-hidden="true" />
                    <span>选择照片（多选）</span>
                    <input
                      type="file"
                      accept="image/*"
                      multiple
                      disabled={submitting}
                      onChange={handleFileInput}
                      className="hidden"
                    />
                  </label>

                  <label className="inline-flex min-h-[38px] cursor-pointer items-center gap-2 rounded-full border border-hairline bg-page px-4 text-[13px] text-ink transition-colors hover:bg-surface-hover">
                    <FolderKanban className="h-4 w-4 text-accent" aria-hidden="true" />
                    <span>选择文件夹</span>
                    <input
                      type="file"
                      multiple
                      disabled={submitting}
                      {...({ webkitdirectory: '' } as Record<string, string>)}
                      onChange={handleFileInput}
                      className="hidden"
                    />
                  </label>

                  <label className="inline-flex min-h-[38px] cursor-pointer items-center gap-2 rounded-full border border-hairline bg-page px-4 text-[13px] text-ink transition-colors hover:bg-surface-hover">
                    <Route className="h-4 w-4 text-postmark" aria-hidden="true" />
                    <span>导入 GPX / GeoJSON / KML 轨迹</span>
                    <input
                      type="file"
                      accept=".gpx,.geojson,.json,.kml"
                      multiple
                      disabled={submitting}
                      onChange={handleFileInput}
                      className="hidden"
                    />
                  </label>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex items-center gap-2 text-[13px] text-ink-muted">
                  <Plus className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
                  <span>继续添加照片或 GPX / GeoJSON / KML 轨迹（可直接拖拽到此处）</span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="inline-flex min-h-[32px] cursor-pointer items-center gap-1.5 rounded-full bg-cta-bg px-3.5 text-[12px] font-medium text-cta-text">
                    <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>选择照片</span>
                    <input
                      type="file"
                      accept="image/*"
                      multiple
                      disabled={submitting}
                      onChange={handleFileInput}
                      className="hidden"
                    />
                  </label>
                  <label className="inline-flex min-h-[32px] cursor-pointer items-center gap-1.5 rounded-full border border-hairline bg-page px-3 text-[12px] text-ink hover:bg-surface-hover">
                    <FolderKanban className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                    <span>选择文件夹</span>
                    <input
                      type="file"
                      multiple
                      disabled={submitting}
                      {...({ webkitdirectory: '' } as Record<string, string>)}
                      onChange={handleFileInput}
                      className="hidden"
                    />
                  </label>
                  <label className="inline-flex min-h-[32px] cursor-pointer items-center gap-1.5 rounded-full border border-hairline bg-page px-3 text-[12px] text-ink hover:bg-surface-hover">
                    <Route className="h-3.5 w-3.5 text-postmark" aria-hidden="true" />
                    <span>导入轨迹</span>
                    <input
                      type="file"
                      accept=".gpx,.geojson,.json,.kml"
                      multiple
                      disabled={submitting}
                      onChange={handleFileInput}
                      className="hidden"
                    />
                  </label>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={resetWizardState}
                    className="inline-flex min-h-[32px] items-center gap-1 rounded-full px-2.5 text-[12px] text-ink-muted hover:text-postmark disabled:opacity-40"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>清空</span>
                  </button>
                </div>
              </div>
            )}

            {importedRoutes.length > 0 && (
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-hairline pt-2.5">
                {importedRoutes.map((route) => (
                  <span
                    key={route.id}
                    className="tabular-nums-mono inline-flex items-center gap-1.5 rounded-full border border-hairline bg-page px-2.5 py-0.5 text-[11.5px] text-ink"
                  >
                    <Route className="h-3 w-3 text-postmark" aria-hidden="true" />
                    <span className="max-w-[180px] truncate">{route.fileName}</span>
                    <span className="text-ink-muted uppercase">{route.format}</span>
                    <span className="text-ink-muted">
                      {route.stopCount} 站 · {route.trackPoints.length} 点
                    </span>
                  </span>
                ))}
              </div>
            )}
          </section>

          {/* Inline Notice / Error Banner */}
          {error && (
            <div
              role="alert"
              className="flex items-start justify-between gap-3 rounded-[14px] border border-postmark/45 bg-paper px-4 py-2.5 text-[13px] text-postmark"
            >
              <div className="flex items-start gap-2">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{error}</span>
              </div>
              <button
                type="button"
                onClick={() => setError('')}
                aria-label="关闭提示"
                className="rounded-full p-0.5 text-postmark/80 hover:text-postmark"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          )}

          {notice && (
            <div
              role="status"
              className="flex items-start justify-between gap-3 rounded-[14px] border border-accent/30 bg-paper px-4 py-2.5 text-[12.5px] text-ink"
            >
              <div className="flex items-start gap-2">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
                <span>{notice}</span>
              </div>
              <button
                type="button"
                onClick={() => setNotice('')}
                aria-label="关闭提示"
                className="rounded-full p-0.5 text-ink-muted hover:text-ink"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          )}

          {/* Instant Summary Strip */}
          {hasContent && (
            <section
              aria-label="导入概览统计"
              className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6"
            >
              <div className="rounded-[14px] border border-hairline bg-paper px-3.5 py-2.5">
                <div className="text-[11px] text-ink-muted">总照片数</div>
                <div className="tabular-nums-mono mt-0.5 text-[17px] font-medium text-ink">
                  {photos.length}
                </div>
              </div>
              <div className="rounded-[14px] border border-hairline bg-paper px-3.5 py-2.5">
                <div className="text-[11px] text-ink-muted">已含 GPS 坐标</div>
                <div className="tabular-nums-mono mt-0.5 text-[17px] font-medium text-accent">
                  {locatedPhotos.length}
                </div>
              </div>
              <div className="rounded-[14px] border border-hairline bg-paper px-3.5 py-2.5">
                <div className="text-[11px] text-ink-muted">缺少坐标</div>
                <div
                  className={[
                    'tabular-nums-mono mt-0.5 text-[17px] font-medium',
                    unlocatedPhotos.length > 0 ? 'text-postmark' : 'text-ink-muted',
                  ].join(' ')}
                >
                  {unlocatedPhotos.length}
                </div>
              </div>
              <div className="rounded-[14px] border border-hairline bg-paper px-3.5 py-2.5">
                <div className="text-[11px] text-ink-muted">轨迹点</div>
                <div className="tabular-nums-mono mt-0.5 text-[17px] font-medium text-ink">
                  {allTrackPoints.length.toLocaleString('en-US')}
                </div>
              </div>
              <div className="rounded-[14px] border border-hairline bg-paper px-3.5 py-2.5">
                <div className="text-[11px] text-ink-muted">草稿站点</div>
                <div className="tabular-nums-mono mt-0.5 text-[17px] font-medium text-ink">
                  {draftStops.length}
                </div>
              </div>
              <div className="rounded-[14px] border border-hairline bg-paper px-3.5 py-2.5">
                <div className="text-[11px] text-ink-muted">预计里程</div>
                <div className="tabular-nums-mono mt-0.5 text-[17px] font-medium text-ink">
                  {routeDistanceKm.toLocaleString('en-US')} <span className="text-[12px] font-normal text-ink-muted">km</span>
                </div>
              </div>
            </section>
          )}

          {/* Missing-GPS Quick-Fix Panel */}
          {unlocatedPhotos.length > 0 && (
            <section
              aria-label="未定位照片快速补全"
              className="space-y-3.5 rounded-[18px] border border-postmark/35 bg-paper p-4"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <Compass className="h-4 w-4 text-postmark" aria-hidden="true" />
                    <h3 className="m-0 text-[15px] font-medium text-ink">
                      缺坐标照片快速补全（{unlocatedPhotos.length} 张）
                    </h3>
                  </div>
                  <p className="mt-0.5 mb-0 text-[12.5px] text-ink-muted">
                    这些照片未包含 EXIF GPS，可按拍摄时间自动推算、多选后地图一次打点，或直接归入已有站点。
                  </p>
                </div>

                <button
                  type="button"
                  disabled={submitting}
                  onClick={removeAllUnlocatedPhotos}
                  className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-hairline bg-page px-3 text-[12px] text-postmark hover:bg-surface-hover disabled:opacity-40"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>移除未定位</span>
                </button>
              </div>

              {/* Time-based auto-match toolbar */}
              <div className="flex flex-wrap items-center gap-2 rounded-[14px] border border-hairline bg-surface/75 p-2.5">
                <div className="inline-flex items-center gap-1.5 text-[12px] text-ink-muted">
                  <Timer className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                  <span>时间窗口</span>
                </div>
                <div
                  role="group"
                  aria-label="时间匹配窗口"
                  className="inline-flex items-center rounded-full border border-hairline bg-page p-0.5"
                >
                  {MATCH_WINDOWS.map((win) => (
                    <button
                      key={win.minutes}
                      type="button"
                      disabled={submitting}
                      onClick={() => setMatchWindowMinutes(win.minutes)}
                      className={[
                        'rounded-full px-2.5 py-0.5 text-[11.5px] transition-colors',
                        matchWindowMinutes === win.minutes
                          ? 'bg-cta-bg font-medium text-cta-text'
                          : 'text-ink-muted hover:text-ink',
                      ].join(' ')}
                    >
                      {win.label}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  disabled={submitting || locatedPhotos.length === 0 || unlocatedWithTimeCount === 0}
                  title={
                    locatedPhotos.length === 0
                      ? '本批暂无含 GPS 的参考照片'
                      : unlocatedWithTimeCount === 0
                        ? '未定位照片缺少拍摄时间'
                        : '根据相近时间拍摄的已定位照片推算坐标'
                  }
                  onClick={handleInferFromNeighbors}
                  className="inline-flex min-h-[32px] items-center gap-1.5 rounded-full border border-hairline bg-page px-3 text-[12px] text-ink hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Sparkles className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                  <span>按拍摄时间套用邻近照片坐标</span>
                </button>

                <button
                  type="button"
                  disabled={submitting || timedTrackPointCount === 0 || unlocatedWithTimeCount === 0}
                  title={
                    timedTrackPointCount === 0
                      ? '请先导入包含时间戳的 GPX / GeoJSON / KML 轨迹'
                      : unlocatedWithTimeCount === 0
                        ? '未定位照片缺少拍摄时间'
                        : '将照片拍摄时间与轨迹点插值匹配'
                  }
                  onClick={handleMatchToTrack}
                  className="inline-flex min-h-[32px] items-center gap-1.5 rounded-full border border-hairline bg-page px-3 text-[12px] text-ink hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Route className="h-3.5 w-3.5 text-postmark" aria-hidden="true" />
                  <span>按 GPX 轨迹时间匹配坐标</span>
                </button>
              </div>

              {/* Multi-select & Batch localization bar */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={toggleSelectAllUnlocated}
                    className="inline-flex min-h-[32px] items-center gap-1.5 rounded-full border border-hairline bg-page px-3 text-[12px] text-ink hover:bg-surface-hover disabled:opacity-40"
                  >
                    <Check className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                    <span>
                      {selectedUnlocatedIds.size === unlocatedPhotos.length ? '取消全选' : '全选'}
                    </span>
                    <span className="tabular-nums-mono text-ink-muted">
                      ({selectedUnlocatedIds.size}/{unlocatedPhotos.length})
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={submitting || selectedUnlocatedIds.size === 0}
                    onClick={openBatchMapPicker}
                    className="inline-flex min-h-[32px] items-center gap-1.5 rounded-full bg-cta-bg px-3.5 text-[12px] font-medium text-cta-text disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>地图批量定位</span>
                  </button>
                </div>

                {draftStops.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <select
                      aria-label="选择目标已有站点"
                      disabled={submitting}
                      value={assignTargetStopIdx}
                      onChange={(e) => setAssignTargetStopIdx(Number(e.target.value))}
                      className="min-h-[32px] max-w-[210px] rounded-full border border-hairline bg-page px-3 text-[12px] text-ink"
                    >
                      {draftStops.map((s, idx) => (
                        <option key={s.id} value={idx}>
                          第 {idx + 1} 站 · {s.name || '未命名站点'}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={submitting || selectedUnlocatedIds.size === 0}
                      onClick={handleAssignUnlocatedToStop}
                      className="inline-flex min-h-[32px] items-center gap-1.5 rounded-full border border-hairline bg-page px-3 text-[12px] text-ink hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <Link2 className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                      <span>归入已有站点</span>
                    </button>
                  </div>
                )}
              </div>

              {/* Multi-select unlocated photos grid */}
              <div className="grid max-h-[250px] grid-cols-2 gap-2.5 overflow-y-auto pr-1 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
                {unlocatedPhotos.map((photo) => {
                  const selected = selectedUnlocatedIds.has(photo.id);
                  return (
                    <div
                      key={photo.id}
                      role="button"
                      tabIndex={0}
                      aria-pressed={selected}
                      onClick={() => toggleSelectUnlocated(photo.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          toggleSelectUnlocated(photo.id);
                        }
                      }}
                      className={[
                        'group relative flex cursor-pointer flex-col overflow-hidden rounded-[12px] border bg-page transition-colors',
                        selected
                          ? 'border-accent ring-1 ring-accent/40'
                          : 'border-hairline hover:border-hairline-strong',
                      ].join(' ')}
                    >
                      <div className="relative h-20 w-full bg-surface">
                        <img
                          src={photo.previewUrl}
                          alt={photo.name}
                          className="h-full w-full object-cover"
                        />
                        <span
                          className={[
                            'absolute top-1.5 left-1.5 inline-flex h-5 w-5 items-center justify-center rounded-full border text-[10px]',
                            selected
                              ? 'border-accent bg-accent text-white'
                              : 'border-white/70 bg-black/45 text-transparent',
                          ].join(' ')}
                          aria-hidden="true"
                        >
                          <Check className="h-3 w-3" />
                        </span>
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={(e) => {
                            e.stopPropagation();
                            removeSinglePhoto(photo.id);
                          }}
                          aria-label={`移除照片 ${photo.name}`}
                          title="从本次导入中移除"
                          className="absolute top-1.5 right-1.5 inline-flex h-5 w-5 items-center justify-center rounded-full bg-black/55 text-white/90 hover:bg-black/80 disabled:opacity-40"
                        >
                          <X className="h-3 w-3" aria-hidden="true" />
                        </button>
                      </div>
                      <div className="p-2">
                        <div className="truncate text-[11.5px] font-medium text-ink" title={photo.name}>
                          {photo.name}
                        </div>
                        <div className="tabular-nums-mono mt-0.5 truncate text-[10.5px] text-ink-muted">
                          {formatTakenShort(photo.takenAt)}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Unlocated submission policy */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline pt-2.5">
                <label className="inline-flex cursor-pointer items-center gap-2 text-[12.5px] text-ink">
                  <input
                    type="checkbox"
                    checked={uploadUnlocatedToPending}
                    disabled={submitting}
                    onChange={(e) => setUploadUnlocatedToPending(e.target.checked)}
                    className="h-4 w-4 rounded accent-accent"
                  />
                  <span>未定位照片仅入待定位队列（不阻塞本次创建）</span>
                </label>
                <span className="text-[11.5px] text-ink-muted">
                  {uploadUnlocatedToPending
                    ? '提交时无坐标照片将干净进入「待定位」，绝不伪造 GPS。'
                    : '提交时将跳过未定位照片，仅上传已定位照片。'}
                </span>
              </div>
            </section>
          )}

          {/* Draft Journey Metadata & Stops Editor */}
          {hasContent && (
            <>
              <section
                aria-label="旅程基础信息"
                className="space-y-4 rounded-[18px] border border-hairline bg-paper p-4"
              >
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                  <label className="text-[12px] text-ink-muted">
                    旅程标题 <span className="text-postmark">*</span>
                    <input
                      ref={titleInputRef}
                      type="text"
                      value={title}
                      disabled={submitting}
                      placeholder="例如：2025.10 川西秋行"
                      onChange={(e) => {
                        titleManuallyEditedRef.current = true;
                        setTitle(e.target.value);
                      }}
                      className="mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[13px] text-ink"
                    />
                  </label>
                  <label className="text-[12px] text-ink-muted">
                    副标题
                    <input
                      type="text"
                      value={subtitle}
                      disabled={submitting}
                      placeholder="一句旅程引子（可选）"
                      onChange={(e) => setSubtitle(e.target.value)}
                      className="mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[13px] text-ink"
                    />
                  </label>
                  <label className="text-[12px] text-ink-muted">
                    开始日期
                    <input
                      type="date"
                      value={startDate.slice(0, 10)}
                      disabled={submitting}
                      onChange={(e) => {
                        datesManuallyEditedRef.current = true;
                        const nextStart = e.target.value;
                        setStartDate(nextStart);
                        if (endDate.slice(0, 10) < nextStart) {
                          setEndDate(nextStart);
                        }
                      }}
                      className="tabular-nums-mono mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[13px] text-ink"
                    />
                  </label>
                  <label className="text-[12px] text-ink-muted">
                    结束日期
                    <input
                      type="date"
                      value={endDate.slice(0, 10)}
                      disabled={submitting}
                      onChange={(e) => {
                        datesManuallyEditedRef.current = true;
                        setEndDate(e.target.value);
                      }}
                      className="tabular-nums-mono mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[13px] text-ink"
                    />
                  </label>
                  <label className="text-[12px] text-ink-muted">
                    可见状态
                    <select
                      value={visibility}
                      disabled={submitting}
                      onChange={(e) =>
                        setVisibility(e.target.value === 'public' ? 'public' : 'private')
                      }
                      className="mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[13px] text-ink"
                    >
                      <option value="private">私密（仅管理员）</option>
                      <option value="public">公开展示</option>
                    </select>
                  </label>
                </div>

                {/* Cover Thumbnail Selector */}
                {coverCandidates.length > 0 && (
                  <div className="border-t border-hairline pt-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12.5px] font-medium text-ink">
                        旅程封面（点选本批影像）
                      </span>
                      {coverLocalId && (
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() => setCoverLocalId(null)}
                          className="text-[11.5px] text-ink-muted hover:text-ink disabled:opacity-40"
                        >
                          清除封面
                        </button>
                      )}
                    </div>
                    <div className="mt-2 flex gap-2 overflow-x-auto pb-1">
                      {coverCandidates.map((p) => {
                        const isCover = coverLocalId === p.id;
                        return (
                          <button
                            key={p.id}
                            type="button"
                            disabled={submitting}
                            onClick={() => setCoverLocalId(isCover ? null : p.id)}
                            className={[
                              'relative flex shrink-0 items-center gap-2 rounded-[10px] border p-1 pr-2.5 text-left transition-colors',
                              isCover
                                ? 'border-accent bg-surface'
                                : 'border-hairline bg-page hover:border-hairline-strong',
                            ].join(' ')}
                          >
                            <img
                              src={p.previewUrl}
                              alt={p.name}
                              className="h-9 w-12 rounded-[6px] object-cover"
                            />
                            <div className="max-w-[100px] min-w-0">
                              <div className="truncate text-[11.5px] font-medium text-ink">
                                {p.name}
                              </div>
                              <div className="text-[10px] text-ink-muted">
                                {isCover ? '已选封面' : isValidCoord(p.lat, p.lng) ? '已定位' : '待定位'}
                              </div>
                            </div>
                            {isCover && (
                              <Check className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </section>

              {/* Stops Toolbar + Draft Stop Cards */}
              <section aria-label="草稿站点编排" className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h3 className="m-0 text-[15px] font-medium text-ink">
                      草稿站点（{draftStops.length} 站）
                    </h3>

                    {locatedPhotos.length > 0 && (
                      <div
                        role="group"
                        aria-label="站点聚类粒度"
                        className="inline-flex items-center gap-0.5 rounded-full border border-hairline bg-paper p-0.5"
                      >
                        <span className="inline-flex items-center gap-1 px-2 text-[11.5px] text-ink-muted">
                          <Layers className="h-3 w-3 text-accent" aria-hidden="true" />
                          <span className="hidden sm:inline">聚类</span>
                        </span>
                        {CLUSTER_PRESETS.map((preset) => (
                          <button
                            key={preset.id}
                            type="button"
                            disabled={submitting}
                            title={preset.description}
                            onClick={() => handleSelectClusterPreset(preset.id)}
                            className={[
                              'rounded-full px-2.5 py-1 text-[11.5px] transition-colors disabled:opacity-40',
                              clusterPresetId === preset.id
                                ? 'bg-cta-bg font-medium text-cta-text'
                                : 'text-ink-muted hover:text-ink',
                            ].join(' ')}
                          >
                            {preset.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={submitting || resolvingStopNames || draftStops.length === 0}
                      onClick={() => void handleSmartFillStopNames()}
                      className="inline-flex min-h-[32px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-3 text-[12px] text-ink hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {resolvingStopNames ? (
                        <RefreshCw className="h-3.5 w-3.5 animate-spin text-accent" aria-hidden="true" />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                      )}
                      <span>{resolvingStopNames ? '正在识别站名…' : '智能填充站名'}</span>
                    </button>

                    <button
                      type="button"
                      disabled={submitting}
                      onClick={handleAddManualStop}
                      className="inline-flex min-h-[32px] items-center gap-1 rounded-full border border-hairline bg-paper px-3 text-[12px] text-ink hover:bg-surface-hover disabled:opacity-40"
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>手动加一站</span>
                    </button>
                  </div>
                </div>

                {unassignedLocatedPhotos.length > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-accent/30 bg-paper px-3.5 py-2 text-[12px]">
                    <span className="text-ink">
                      有{' '}
                      <strong className="tabular-nums-mono font-medium text-accent">
                        {unassignedLocatedPhotos.length}
                      </strong>{' '}
                      张已定位照片尚未归入任何站点（上传后仍会保留在影像库中）。
                    </span>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={handleClusterUnassignedLocated}
                      className="inline-flex min-h-[28px] items-center gap-1 rounded-full border border-hairline bg-page px-3 text-[11.5px] font-medium text-ink hover:bg-surface-hover disabled:opacity-40"
                    >
                      <Layers className="h-3 w-3 text-accent" aria-hidden="true" />
                      <span>聚为新站点</span>
                    </button>
                  </div>
                )}

                {draftStops.length === 0 ? (
                  <div className="rounded-[16px] border border-dashed border-hairline bg-paper/60 px-4 py-6 text-center text-[13px] text-ink-muted">
                    暂无草稿站点。可在上方为未定位照片补全坐标（自动成站），或点击「手动加一站」/「导入轨迹」。
                  </div>
                ) : (
                  <div className="space-y-3">
                    {draftStops.map((stop, idx) => (
                      <article
                        key={stop.id}
                        className="space-y-3 rounded-[16px] border border-hairline bg-paper p-3.5"
                      >
                        {/* Stop header & quick actions */}
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-0 flex-wrap items-center gap-2">
                            <span className="tabular-nums-mono inline-flex items-center rounded-full bg-surface px-2.5 py-0.5 text-[11.5px] font-medium text-ink">
                              第 {idx + 1} 站
                            </span>
                            <span className="tabular-nums-mono text-[11.5px] text-ink-muted">
                              {stop.lat.toFixed(4)}, {stop.lng.toFixed(4)}
                            </span>
                            <span className="tabular-nums-mono rounded-full border border-hairline bg-page px-2 py-0.5 text-[11px] text-ink-muted">
                              {stop.mediaIds.length} 张照片
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-1">
                            <button
                              type="button"
                              disabled={submitting}
                              onClick={() =>
                                setMapPicker({
                                  kind: 'stop',
                                  stopIndex: idx,
                                  title: `第 ${idx + 1} 站地图选点 · ${stop.name || '未命名站点'}`,
                                  initialLat: stop.lat,
                                  initialLng: stop.lng,
                                })
                              }
                              className="inline-flex min-h-[28px] items-center gap-1 rounded-full border border-hairline bg-page px-2.5 text-[11.5px] text-ink hover:bg-surface-hover disabled:opacity-40"
                            >
                              <MapPin className="h-3 w-3 text-accent" aria-hidden="true" />
                              <span>地图选点</span>
                            </button>

                            {idx < draftStops.length - 1 && (
                              <button
                                type="button"
                                disabled={submitting}
                                onClick={() => handleMergeWithNext(idx)}
                                className="inline-flex min-h-[28px] items-center gap-1 rounded-full border border-hairline bg-page px-2.5 text-[11.5px] text-ink hover:bg-surface-hover disabled:opacity-40"
                              >
                                <Layers className="h-3 w-3 text-postmark" aria-hidden="true" />
                                <span>与下一站合并</span>
                              </button>
                            )}

                            <button
                              type="button"
                              disabled={submitting || idx === 0}
                              onClick={() => moveStopOrder(idx, -1)}
                              aria-label={`上移第 ${idx + 1} 站`}
                              className="rounded-full p-1.5 text-ink-muted hover:text-ink disabled:opacity-30"
                            >
                              <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              disabled={submitting || idx === draftStops.length - 1}
                              onClick={() => moveStopOrder(idx, 1)}
                              aria-label={`下移第 ${idx + 1} 站`}
                              className="rounded-full p-1.5 text-ink-muted hover:text-ink disabled:opacity-30"
                            >
                              <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              disabled={submitting}
                              onClick={() => handleDeleteStop(idx)}
                              aria-label={`删除第 ${idx + 1} 站`}
                              className="rounded-full p-1.5 text-ink-muted hover:text-postmark disabled:opacity-30"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </div>

                        {/* Compact editable fields */}
                        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                          <input
                            type="text"
                            value={stop.name}
                            disabled={submitting}
                            placeholder="站点名称"
                            aria-label={`第 ${idx + 1} 站名称`}
                            onChange={(e) => updateStopField(idx, 'name', e.target.value)}
                            className="rounded-[8px] border border-hairline bg-page px-2.5 py-1.5 text-[12.5px] text-ink"
                          />
                          <input
                            type="text"
                            value={stop.region}
                            disabled={submitting}
                            placeholder="地区（可选）"
                            aria-label={`第 ${idx + 1} 站地区`}
                            onChange={(e) => updateStopField(idx, 'region', e.target.value)}
                            className="rounded-[8px] border border-hairline bg-page px-2.5 py-1.5 text-[12.5px] text-ink"
                          />
                          <input
                            type="date"
                            value={stop.date.slice(0, 10)}
                            disabled={submitting}
                            aria-label={`第 ${idx + 1} 站日期`}
                            onChange={(e) => updateStopField(idx, 'date', e.target.value)}
                            className="tabular-nums-mono rounded-[8px] border border-hairline bg-page px-2.5 py-1.5 text-[12.5px] text-ink"
                          />
                          <input
                            type="text"
                            value={stop.note}
                            disabled={submitting}
                            placeholder="一行站点手记（可选）"
                            aria-label={`第 ${idx + 1} 站手记`}
                            onChange={(e) => updateStopField(idx, 'note', e.target.value)}
                            className="font-editorial-serif rounded-[8px] border border-hairline bg-page px-2.5 py-1.5 text-[12.5px] text-ink"
                          />
                        </div>

                        {/* Assigned photos strip */}
                        {stop.mediaIds.length > 0 && (
                          <div className="flex flex-wrap gap-2 border-t border-hairline pt-2.5">
                            {stop.mediaIds.map((mid) => {
                              const photo = photoById.get(mid);
                              if (!photo) return null;
                              const sourceLabel = coordSourceBadge(photo.coordSource);
                              return (
                                <div
                                  key={mid}
                                  className={[
                                    'flex items-center gap-2 rounded-[10px] border bg-page p-1.5 pr-2',
                                    photo.uploadStatus === 'error'
                                      ? 'border-postmark'
                                      : photo.uploadStatus === 'done'
                                        ? 'border-accent/50'
                                        : 'border-hairline',
                                  ].join(' ')}
                                >
                                  <div className="relative h-10 w-13 shrink-0 overflow-hidden rounded-[6px] bg-surface">
                                    <img
                                      src={photo.previewUrl}
                                      alt={photo.name}
                                      className="h-full w-full object-cover"
                                    />
                                    {photo.uploadStatus === 'done' && (
                                      <span
                                        title="已上传"
                                        className="absolute right-0.5 bottom-0.5 inline-flex h-4 w-4 items-center justify-center rounded-full bg-accent text-white"
                                      >
                                        <Check className="h-2.5 w-2.5" aria-hidden="true" />
                                      </span>
                                    )}
                                    {photo.uploadStatus === 'error' && (
                                      <span
                                        title={photo.uploadError || '上传失败'}
                                        className="absolute right-0.5 bottom-0.5 inline-flex h-4 w-4 items-center justify-center rounded-full bg-postmark text-white"
                                      >
                                        <X className="h-2.5 w-2.5" aria-hidden="true" />
                                      </span>
                                    )}
                                  </div>

                                  <div className="max-w-[116px] min-w-0">
                                    <div
                                      className="truncate text-[11.5px] font-medium text-ink"
                                      title={photo.name}
                                    >
                                      {photo.name}
                                    </div>
                                    <div className="flex items-center gap-1 text-[10.5px] text-ink-muted">
                                      {sourceLabel && <span>{sourceLabel}</span>}
                                      {photo.uploadStatus === 'uploading' && (
                                        <span className="text-accent">上传中…</span>
                                      )}
                                      {photo.uploadStatus === 'error' && (
                                        <span className="truncate text-postmark">失败</span>
                                      )}
                                    </div>
                                  </div>

                                  {draftStops.length >= 2 && (
                                    <select
                                      aria-label={`将 ${photo.name} 移至其他站`}
                                      disabled={submitting}
                                      value=""
                                      onChange={(e) => {
                                        const toIdx = Number(e.target.value);
                                        if (Number.isInteger(toIdx) && toIdx !== idx) {
                                          handleMovePhotoStop(idx, toIdx, mid);
                                        }
                                      }}
                                      className="max-w-[82px] rounded-full border border-hairline bg-surface px-2 py-0.5 text-[11px] text-ink-muted hover:text-ink"
                                    >
                                      <option value="">移至…</option>
                                      {draftStops.map((targetStop, targetIdx) =>
                                        targetIdx === idx ? null : (
                                          <option key={targetStop.id} value={targetIdx}>
                                            第 {targetIdx + 1} 站 · {targetStop.name || '未命名'}
                                          </option>
                                        ),
                                      )}
                                    </select>
                                  )}

                                  <button
                                    type="button"
                                    disabled={submitting}
                                    onClick={() => removeSinglePhoto(mid)}
                                    aria-label={`移除照片 ${photo.name}`}
                                    title="从本次导入中移除此照片"
                                    className="rounded-full p-0.5 text-ink-muted hover:text-postmark disabled:opacity-30"
                                  >
                                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                                  </button>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </article>
                    ))}
                  </div>
                )}
              </section>
            </>
          )}
        </div>

        {/* Footer with Progress Bar, Partial-Failure Recovery, and Primary CTA */}
        <footer className="space-y-2.5 border-t border-hairline bg-paper px-5 py-3.5">
          {uploadProgress && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[12px]">
                <span className="truncate text-ink">
                  {uploadProgress.phase === 'creating'
                    ? `正在保存旅程「${uploadProgress.currentFileName}」…`
                    : `正在压缩并上传影像 ${uploadProgress.done} / ${uploadProgress.total} · ${uploadProgress.currentFileName}`}
                </span>
                <span className="tabular-nums-mono shrink-0 text-ink-muted">
                  {progressPercent}%
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-surface">
                <div
                  className="h-full rounded-full bg-accent transition-all duration-200"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
            </div>
          )}

          {failedPhotos.length > 0 && !submitting && (
            <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-[12px] border border-postmark/40 bg-surface px-3.5 py-2.5">
              <div className="min-w-0 space-y-0.5 text-[12px]">
                <div className="flex items-center gap-1.5 font-medium text-postmark">
                  <XCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{failedPhotos.length} 张影像上传失败</span>
                </div>
                <div className="truncate text-ink-muted">
                  {failedPhotos
                    .slice(0, 3)
                    .map((p) => `${p.name}（${p.uploadError || '网络错误'}）`)
                    .join('、')}
                  {failedPhotos.length > 3 ? ` 等 ${failedPhotos.length} 项` : ''}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void runUploadAndCreate('retry-failed')}
                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full bg-cta-bg px-3.5 text-[12.5px] font-medium text-cta-text"
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>重试失败项（{failedPhotos.length}）</span>
                </button>
                <button
                  type="button"
                  onClick={() => void runUploadAndCreate('skip-failed')}
                  className="min-h-[34px] rounded-full border border-hairline bg-page px-3.5 text-[12.5px] text-ink hover:bg-surface-hover"
                >
                  跳过失败项并创建旅程
                </button>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-[12.5px] text-ink-muted">
              {!hasContent ? (
                <span>选择照片或轨迹文件后，即可预览站点并一键创建旅程。</span>
              ) : isPureRouteMode ? (
                <span>
                  将直接创建包含 <strong className="font-medium text-ink">{draftStops.length}</strong> 个站点的轨迹旅程（无需上传照片）。
                </span>
              ) : (
                <span>
                  将并发压缩上传{' '}
                  <strong className="tabular-nums-mono font-medium text-ink">
                    {photosSelectedForUpload.length}
                  </strong>{' '}
                  张影像，创建{' '}
                  <strong className="tabular-nums-mono font-medium text-ink">
                    {draftStops.length}
                  </strong>{' '}
                  个站点（{activePreset.label}）
                  {!uploadUnlocatedToPending && unlocatedPhotos.length > 0
                    ? ` · 跳过 ${unlocatedPhotos.length} 张未定位`
                    : ''}
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={submitting}
                onClick={onClose}
                className="min-h-[38px] rounded-full border border-hairline bg-surface px-4 text-[13px] text-ink hover:bg-surface-hover disabled:opacity-40"
              >
                取消
              </button>
              <button
                type="button"
                disabled={!canSubmit}
                onClick={() => void runUploadAndCreate('normal')}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full bg-cta-bg px-5 text-[13px] font-medium text-cta-text transition-opacity hover:opacity-92 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {submitting ? (
                  <>
                    <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    <span>正在创建…</span>
                  </>
                ) : isPureRouteMode ? (
                  <>
                    <Route className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>直接创建轨迹旅程</span>
                  </>
                ) : (
                  <>
                    <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>上传并创建旅程</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </footer>
      </div>
    </div>
  );

  const portalTarget = typeof document !== 'undefined' ? document.body : null;

  return (
    <>
      {portalTarget ? createPortal(wizardDialog, portalTarget) : wizardDialog}

      {/* Nested Map Picker (z-[60] portals to document.body above wizard z-50) */}
      <AdminMapPicker
        open={mapPicker !== null}
        title={mapPicker?.title ?? '地图选点'}
        subtitle={
          mapPicker?.kind === 'batch-unlocated'
            ? `确认后将为已选的 ${mapPicker.photoIds.length} 张照片统一写入此坐标`
            : '点击地图、拖拽蓝点或搜索地名以更新站点坐标'
        }
        confirmLabel={mapPicker?.kind === 'batch-unlocated' ? '应用到所选照片' : '确认站点坐标'}
        initialLat={mapPicker?.initialLat ?? null}
        initialLng={mapPicker?.initialLng ?? null}
        referenceStops={draftStops
          .filter(
            (s, i) =>
              isValidCoord(s.lat, s.lng) &&
              !(mapPicker?.kind === 'stop' && mapPicker.stopIndex === i),
          )
          .map((s) => ({
            id: s.id,
            name: s.name || `第 ${draftStops.indexOf(s) + 1} 站`,
            lat: s.lat,
            lng: s.lng,
          }))}
        onClose={() => setMapPicker(null)}
        onConfirm={handleMapPickerConfirm}
      />
    </>
  );
}
