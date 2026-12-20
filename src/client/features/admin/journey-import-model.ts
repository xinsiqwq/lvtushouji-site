import { localDay } from '../../../shared/dates';
import type { ExifSummary, Stop } from '../../../shared/types';
import { type BasemapPlaceAnchor } from '../../data/offline-world-geojson';
import { isValidCoord } from '../atlas/atlas-geo';
import { findNearestPlace } from './place-gazetteer';
import { type ImportedRouteDraft, type TrackPoint } from './route-import';

type PhotoCoordSource = 'exif' | 'neighbor' | 'track' | 'manual' | 'stop' | null;
type PhotoUploadStatus = 'idle' | 'uploading' | 'done' | 'error';

export type LocalPhotoItem = {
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

export type ImportedRouteMeta = {
  id: string;
  fileName: string;
  format: ImportedRouteDraft['format'];
  title: string;
  subtitle: string;
  stopCount: number;
  trackPoints: TrackPoint[];
};

export type WizardMapPickerState =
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

export type RegeoResponse = {
  name: string | null;
  region: string | null;
  address: string | null;
  provider: 'tianditu' | 'offline';
};

export type UploadProgressState = {
  done: number;
  total: number;
  currentFileName: string;
  phase: 'uploading' | 'creating';
};

export const MATCH_WINDOWS: readonly { minutes: number; label: string }[] = [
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

export const DEFAULT_FALLBACK_LAT = 30.2741;
export const DEFAULT_FALLBACK_LNG = 120.1551;

export function todayDayString(): string {
  return new Date().toISOString().slice(0, 10);
}

export function isImageFile(file: File): boolean {
  return (
    file.type.startsWith('image/') ||
    /\.(jpe?g|png|webp|avif|heic|heif|gif)$/i.test(file.name)
  );
}

export function isRouteFile(file: File): boolean {
  return /\.(gpx|geojson|kml|json)$/i.test(file.name);
}

export function fileFingerprint(file: File): string {
  return `${file.name}::${file.size}::${file.lastModified}`;
}

export function extractFolderHint(files: readonly File[]): string {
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

export function isPlaceholderOrAutoStopName(name: string): boolean {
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

export function coordSourceBadge(source: PhotoCoordSource): string {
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

export function formatTakenShort(takenAt: string | null): string {
  if (!takenAt) return '无拍摄时间';
  const match = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/.exec(takenAt);
  if (match) return `${match[1]} ${match[2]}`;
  const day = localDay(takenAt);
  return day || '无拍摄时间';
}

export function inferSmartJourneyTitle(params: {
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

export function computeDateRange(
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

export function preserveCustomNamesAcrossRecluster(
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

export async function runWithConcurrency<T>(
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
