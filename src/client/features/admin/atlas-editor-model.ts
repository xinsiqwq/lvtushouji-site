import { localDay } from '../../../shared/dates';
import type { ExifSummary, Journey, Media, Stop } from '../../../shared/types';
import { apiJson } from '../../lib/api';
import { processAtlasImage } from '../../lib/exif-webp';
import { isValidCoord } from '../atlas/atlas-geo';

export type MediaPatchItem = {
  id: string;
  lat?: number | null;
  lng?: number | null;
  confirmed?: boolean;
  caption?: string;
};

export type UploadedPhotoOutcome = {
  media: Media;
  inheritedStopCoords: boolean;
};

export const UPLOAD_CONCURRENCY = 3;
const PATCH_BATCH_LIMIT = 100;

export function isImageFile(file: File): boolean {
  return file.type.startsWith('image/') || /\.(jpe?g|png|webp|avif|heic|heif)$/i.test(file.name);
}

export function isRouteFile(file: File): boolean {
  return /\.(gpx|geojson|kml|json)$/i.test(file.name);
}

export function isPlaceholderStopName(name: string): boolean {
  const trimmed = name.trim();
  return (
    !trimmed ||
    trimmed === '新站点' ||
    trimmed === '未命名站点' ||
    /^归集站点\s*\d+$/.test(trimmed) ||
    /^轨迹站点\s*\d+$/.test(trimmed)
  );
}

export function formatExifSummary(exif?: ExifSummary): string {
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

export function formatTakenAtShort(takenAt: string | null): string {
  if (!takenAt) return '';
  const trimmed = takenAt.trim();
  if (trimmed.length >= 16 && trimmed.includes('T')) {
    return `${trimmed.slice(0, 10)} ${trimmed.slice(11, 16)}`;
  }
  return trimmed.slice(0, 10);
}

export function generateShareToken(length = 20): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += alphabet.charAt(bytes[i]! % alphabet.length);
  }
  return out;
}

export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* Fall through to textarea fallback */
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

export function createBlankJourney(sortOrder: number): Journey {
  const today = new Date().toISOString().slice(0, 10);
  return {
    id: `journey_${Date.now().toString(36)}`,
    title: '',
    subtitle: '',
    startDate: today,
    endDate: today,
    visibility: 'private',
    coverId: null,
    stops: [],
    createdAt: new Date().toISOString(),
    sortOrder,
    shareToken: null,
  };
}

export async function runWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<Array<PromiseSettledResult<R>>> {
  const results = new Array<PromiseSettledResult<R>>(items.length);
  let cursor = 0;

  const workerCount = Math.max(1, Math.min(limit, items.length));
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (true) {
        const current = cursor;
        cursor += 1;
        if (current >= items.length) break;
        try {
          const value = await worker(items[current]!, current);
          results[current] = { status: 'fulfilled', value };
        } catch (reason) {
          results[current] = { status: 'rejected', reason };
        }
      }
    }),
  );

  return results;
}

export async function uploadSingleProcessedImage(
  file: File,
  fallbackCoords?: { lat: number; lng: number },
): Promise<UploadedPhotoOutcome> {
  const processed = await processAtlasImage(file);
  const form = new FormData();
  form.append('files', processed.file, processed.file.name);
  form.append('thumbnail', processed.thumbnail, 'thumb-600.webp');
  form.append('preview', processed.preview, 'preview-1600.webp');
  form.append('width', String(processed.width));
  form.append('height', String(processed.height));
  if (processed.takenAt) form.append('takenAt', processed.takenAt);

  let inheritedStopCoords = false;
  if (processed.lat !== null && processed.lng !== null) {
    form.append('lat', String(processed.lat));
    form.append('lng', String(processed.lng));
    form.append('confirmed', String(processed.confirmed));
  } else if (fallbackCoords && isValidCoord(fallbackCoords.lat, fallbackCoords.lng)) {
    form.append('lat', String(fallbackCoords.lat));
    form.append('lng', String(fallbackCoords.lng));
    form.append('confirmed', 'true');
    inheritedStopCoords = true;
  }

  if (processed.exif) form.append('exif', JSON.stringify(processed.exif));

  const res = await apiJson<{ media: Media[] }>('/api/media', {
    method: 'POST',
    body: form,
  });
  const created = res.media[0];
  if (!created) {
    throw new Error(`上传「${file.name}」未返回有效影像记录`);
  }
  return { media: created, inheritedStopCoords };
}

export async function patchMediaBatch(updates: readonly MediaPatchItem[]): Promise<void> {
  for (let i = 0; i < updates.length; i += PATCH_BATCH_LIMIT) {
    const chunk = updates.slice(i, i + PATCH_BATCH_LIMIT);
    await apiJson<{ media: Media[] }>('/api/media', {
      method: 'PATCH',
      json: chunk,
    });
  }
}

export function syncJourneyDateRange(prev: Journey, nextStops: Stop[]): { startDate: string; endDate: string } {
  const allDates = nextStops
    .map((s) => localDay(s.date))
    .filter((d) => d.length === 10)
    .sort();
  if (allDates.length === 0) {
    return { startDate: prev.startDate, endDate: prev.endDate };
  }
  const firstDate = allDates[0]!;
  const lastDate = allDates[allDates.length - 1]!;
  const nextStart =
    prev.stops.length === 0 || firstDate < prev.startDate.slice(0, 10) ? firstDate : prev.startDate;
  const nextEnd =
    prev.stops.length === 0 || lastDate > prev.endDate.slice(0, 10) ? lastDate : prev.endDate;
  return {
    startDate: nextStart,
    endDate: nextEnd < nextStart ? nextStart : nextEnd,
  };
}

// Journey edits use structural sharing. Skip unchanged subtrees and stop at
// the first changed field, including edits later reverted to their saved value.
export function sameJourneyValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) =>
    Object.hasOwn(b, key) && sameJourneyValue(
      (a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key],
    ));
}
