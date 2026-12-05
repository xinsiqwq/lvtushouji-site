import { localDay } from '../../../shared/dates';
import type { Media, Stop } from '../../../shared/types';
import type { BasemapPlaceAnchor } from '../../data/offline-world-geojson';
import { findNearestPlace } from './place-gazetteer';

const EARTH_RADIUS_KM = 6371;
const PLACEHOLDER_STOP_NAME_RE = /^(?:归集站点|站点|新站点|轨迹站点|路标站点|地标)\s*\d*$/;

export type ClusterOptions = {
  maxDistanceKm?: number;
  maxTimeGapHours?: number;
  defaultDate?: string;
  idPrefix?: string;
  existingStopCount?: number;
};

export type ClusterPresetId = 'city' | 'regional' | 'roadtrip';

export type ClusterPreset = {
  id: ClusterPresetId;
  label: string;
  description: string;
  maxDistanceKm: number;
  maxTimeGapHours: number;
};

export const CLUSTER_PRESETS: readonly ClusterPreset[] = [
  {
    id: 'city',
    label: '同城精分',
    description: '3 km / 4 小时内合并，适合城市漫步与景点打卡',
    maxDistanceKm: 3,
    maxTimeGapHours: 4,
  },
  {
    id: 'regional',
    label: '常规旅行',
    description: '18 km / 12 小时内合并，适合跨区与多日行程',
    maxDistanceKm: 18,
    maxTimeGapHours: 12,
  },
  {
    id: 'roadtrip',
    label: '长途自驾',
    description: '60 km / 24 小时内合并，适合公路与大环线',
    maxDistanceKm: 60,
    maxTimeGapHours: 24,
  },
];

export type ClusterGeoInput = {
  id: string;
  name: string;
  takenAt: string | null;
  lat: number | null;
  lng: number | null;
  confirmed?: boolean;
};

export type ExtendedClusterOptions = ClusterOptions & {
  placeAnchors?: readonly BasemapPlaceAnchor[];
  useNearestPlaceName?: boolean;
};

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
}

export function parsePhotoTimeMs(takenAt: string | null | undefined): number | null {
  if (!takenAt) return null;
  const trimmed = takenAt.trim();
  if (!trimmed) return null;
  const normalized = /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? `${trimmed}T12:00:00Z` : trimmed;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : null;
}

export function formatCoordsCompact(lat: number, lng: number): string {
  const latDir = lat >= 0 ? 'N' : 'S';
  const lngDir = lng >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(2)}°${latDir} · ${Math.abs(lng).toFixed(2)}°${lngDir}`;
}

type ValidGeoInput = ClusterGeoInput & { lat: number; lng: number };

type DraftCluster = {
  items: ValidGeoInput[];
  sumLat: number;
  sumLng: number;
  lastTimeMs: number | null;
};

function isValidGeoCoord(lat: unknown, lng: unknown): boolean {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180
  );
}

function isEligibleGeoInput(item: ClusterGeoInput): item is ValidGeoInput {
  return item.confirmed !== false && isValidGeoCoord(item.lat, item.lng);
}

/**
 * Pure client-side Haversine + time-gap clustering of geolocated items (local or uploaded)
 * into draft Journey stops with optional nearest offline place-name prefill.
 */
export function clusterGeoItemsIntoStops(
  items: readonly ClusterGeoInput[],
  options: ExtendedClusterOptions = {},
): Stop[] {
  const maxDistanceKm = options.maxDistanceKm ?? 18;
  const maxTimeGapMs = (options.maxTimeGapHours ?? 12) * 3600_000;
  const fallbackDate = localDay(options.defaultDate) || new Date().toISOString().slice(0, 10);
  const idPrefix = options.idPrefix ?? `stop_cluster_${Date.now().toString(36)}`;
  const existingCount = options.existingStopCount ?? 0;

  const eligible = items.filter(isEligibleGeoInput);
  if (eligible.length === 0) return [];

  const dated: Array<{ item: ValidGeoInput; ms: number }> = [];
  const undated: ValidGeoInput[] = [];

  for (const item of eligible) {
    const ms = parsePhotoTimeMs(item.takenAt);
    if (ms !== null) {
      dated.push({ item, ms });
    } else {
      undated.push(item);
    }
  }

  dated.sort((a, b) => a.ms - b.ms || a.item.name.localeCompare(b.item.name));
  undated.sort((a, b) => a.name.localeCompare(b.name));

  const clusters: DraftCluster[] = [];

  for (const entry of dated) {
    const { item, ms } = entry;
    const prev = clusters[clusters.length - 1];
    if (prev) {
      const avgLat = prev.sumLat / prev.items.length;
      const avgLng = prev.sumLng / prev.items.length;
      const distKm = haversineKm(avgLat, avgLng, item.lat, item.lng);
      const timeGap = prev.lastTimeMs !== null ? Math.abs(ms - prev.lastTimeMs) : 0;
      if (distKm <= maxDistanceKm && timeGap <= maxTimeGapMs) {
        prev.items.push(item);
        prev.sumLat += item.lat;
        prev.sumLng += item.lng;
        prev.lastTimeMs = ms;
        continue;
      }
    }
    clusters.push({
      items: [item],
      sumLat: item.lat,
      sumLng: item.lng,
      lastTimeMs: ms,
    });
  }

  for (const item of undated) {
    let bestCluster: DraftCluster | null = null;
    let bestDist = Infinity;
    for (const cluster of clusters) {
      const avgLat = cluster.sumLat / cluster.items.length;
      const avgLng = cluster.sumLng / cluster.items.length;
      const distKm = haversineKm(avgLat, avgLng, item.lat, item.lng);
      if (distKm <= maxDistanceKm && distKm < bestDist) {
        bestDist = distKm;
        bestCluster = cluster;
      }
    }
    if (bestCluster) {
      bestCluster.items.push(item);
      bestCluster.sumLat += item.lat;
      bestCluster.sumLng += item.lng;
    } else {
      clusters.push({
        items: [item],
        sumLat: item.lat,
        sumLng: item.lng,
        lastTimeMs: null,
      });
    }
  }

  const usedNames = new Map<string, number>();

  return clusters.map((cluster, idx) => {
    const avgLat = Number((cluster.sumLat / cluster.items.length).toFixed(5));
    const avgLng = Number((cluster.sumLng / cluster.items.length).toFixed(5));
    const firstValidDay =
      cluster.items.map((m) => localDay(m.takenAt)).find((d) => d.length === 10) || fallbackDate;

    let stopName = `归集站点 ${existingCount + idx + 1}`;
    let stopRegion = '';

    if (options.useNearestPlaceName) {
      const nearest = findNearestPlace(avgLat, avgLng, options.placeAnchors, 60);
      if (nearest) {
        const baseName = nearest.distanceKm < 15 ? nearest.place.name : `${nearest.place.name}附近`;
        const seen = (usedNames.get(baseName) ?? 0) + 1;
        usedNames.set(baseName, seen);
        stopName = seen === 1 ? baseName : `${baseName} #${seen}`;
        stopRegion = nearest.place.region;
      }
    }

    return {
      id: `${idPrefix}_${existingCount + idx}`,
      name: stopName,
      region: stopRegion,
      lat: avgLat,
      lng: avgLng,
      date: firstValidDay,
      note: '',
      mediaIds: cluster.items.map((m) => m.id),
    };
  });
}

/**
 * Pure client-side Haversine + time-gap clustering of confirmed geolocated photos
 * into draft Journey stops with `mediaIds` pre-bound, coordinates averaged, and date prefilled.
 */
export function clusterMediaIntoStops(mediaList: Media[], options: ClusterOptions = {}): Stop[] {
  return clusterGeoItemsIntoStops(
    mediaList.filter((m) => m.confirmed),
    options,
  );
}

function isPlaceholderStopName(name: string): boolean {
  const trimmed = name.trim();
  return !trimmed || PLACEHOLDER_STOP_NAME_RE.test(trimmed);
}

function normalizeLng(lng: number): number {
  let v = lng;
  while (v > 180) v -= 360;
  while (v < -180) v += 360;
  return v;
}

/**
 * Merges two stops into one, averaging coordinates weighted by photo count,
 * deduplicating `mediaIds`, combining non-empty notes, and keeping earliest date & best name.
 */
export function mergeAdjacentStops(
  stops: readonly Stop[],
  indexA: number,
  indexB: number,
): Stop[] {
  if (
    indexA === indexB ||
    !Number.isInteger(indexA) ||
    !Number.isInteger(indexB) ||
    indexA < 0 ||
    indexB < 0 ||
    indexA >= stops.length ||
    indexB >= stops.length
  ) {
    return [...stops];
  }

  const firstIdx = Math.min(indexA, indexB);
  const secondIdx = Math.max(indexA, indexB);
  const first = stops[firstIdx]!;
  const second = stops[secondIdx]!;

  const w1 = Math.max(1, first.mediaIds.length);
  const w2 = Math.max(1, second.mediaIds.length);
  const totalW = w1 + w2;

  let mergedLat = first.lat;
  let mergedLng = first.lng;
  const firstValid = isValidGeoCoord(first.lat, first.lng);
  const secondValid = isValidGeoCoord(second.lat, second.lng);
  if (firstValid && secondValid) {
    let secondLngAdjusted = second.lng;
    if (secondLngAdjusted - first.lng > 180) secondLngAdjusted -= 360;
    else if (secondLngAdjusted - first.lng < -180) secondLngAdjusted += 360;
    mergedLat = Number(((first.lat * w1 + second.lat * w2) / totalW).toFixed(5));
    mergedLng = Number(normalizeLng((first.lng * w1 + secondLngAdjusted * w2) / totalW).toFixed(5));
  } else if (secondValid) {
    mergedLat = second.lat;
    mergedLng = second.lng;
  }

  const mergedMediaIds: string[] = [];
  const seenMedia = new Set<string>();
  for (const id of [...first.mediaIds, ...second.mediaIds]) {
    if (!seenMedia.has(id)) {
      seenMedia.add(id);
      mergedMediaIds.push(id);
    }
  }

  const name = !isPlaceholderStopName(first.name)
    ? first.name
    : !isPlaceholderStopName(second.name)
      ? second.name
      : first.name || second.name;

  const region = first.region.trim() || second.region.trim();

  const day1 = localDay(first.date);
  const day2 = localDay(second.date);
  const date =
    day1 && day2 ? (day1 <= day2 ? day1 : day2) : day1 || day2 || first.date || second.date;

  const note1 = first.note.trim();
  const note2 = second.note.trim();
  const note =
    note1 && note2 ? (note1 === note2 ? note1 : `${note1}\n\n${note2}`) : note1 || note2;

  const mergedStop: Stop = {
    ...first,
    name,
    region,
    lat: mergedLat,
    lng: mergedLng,
    date,
    note,
    mediaIds: mergedMediaIds,
  };

  return stops
    .map((stop, idx) => (idx === firstIdx ? mergedStop : stop))
    .filter((_stop, idx) => idx !== secondIdx);
}

/**
 * Moves a photo ID from one stop to another without mutating the original array.
 */
export function movePhotoBetweenStops(
  stops: readonly Stop[],
  fromStopIndex: number,
  toStopIndex: number,
  mediaId: string,
): Stop[] {
  if (
    !mediaId ||
    fromStopIndex === toStopIndex ||
    !Number.isInteger(fromStopIndex) ||
    !Number.isInteger(toStopIndex) ||
    fromStopIndex < 0 ||
    toStopIndex < 0 ||
    fromStopIndex >= stops.length ||
    toStopIndex >= stops.length
  ) {
    return [...stops];
  }

  const source = stops[fromStopIndex]!;
  if (!source.mediaIds.includes(mediaId)) {
    return [...stops];
  }

  return stops.map((stop, idx) => {
    if (idx === fromStopIndex) {
      return {
        ...stop,
        mediaIds: stop.mediaIds.filter((id) => id !== mediaId),
      };
    }
    if (idx === toStopIndex) {
      return {
        ...stop,
        mediaIds: stop.mediaIds.includes(mediaId) ? [...stop.mediaIds] : [...stop.mediaIds, mediaId],
      };
    }
    return stop;
  });
}
