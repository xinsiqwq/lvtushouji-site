import type { Media, Stop } from '../../../shared/types';

export function withShareParam(url: string, shareToken: string): string {
  if (!shareToken || !url.startsWith('/api/files/')) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}share=${encodeURIComponent(shareToken)}`;
}

export function resolveMediaThumbUrl(media: Media, shareToken = ''): string {
  const base = media.thumbnail || media.preview || media.url || `/api/files/${media.id}?variant=thumbnail`;
  return withShareParam(base, shareToken);
}

export function resolveMediaFullUrl(media: Media, shareToken = ''): string {
  const base = media.preview || media.url || `/api/files/${media.id}`;
  return withShareParam(base, shareToken);
}

export function isValidCoord(lat: unknown, lng: unknown): boolean {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180
  );
}

export function getValidCoordStops(stops: Stop[]): Stop[] {
  return stops.filter((s) => isValidCoord(s.lat, s.lng));
}

export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const r = 6371;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h = sinLat * sinLat + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinLng * sinLng;
  return 2 * r * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function computeJourneyDistanceKm(stops: Stop[]): number {
  const valid = getValidCoordStops(stops);
  let total = 0;
  for (let i = 0; i < valid.length - 1; i += 1) {
    total += haversineKm(valid[i]!, valid[i + 1]!);
  }
  return Math.round(total);
}

export function formatCoordPair(lat: number, lng: number, precision = 2): string {
  const ns = lat >= 0 ? 'N' : 'S';
  const ew = lng >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(precision)}°${ns} · ${Math.abs(lng).toFixed(precision)}°${ew}`;
}

export function computeScaleMetrics(lat: number, zoom: number): { widthPx: number; label: string } {
  const safeLat = Math.max(-85, Math.min(85, lat));
  const metersPerPx =
    (156543.03392 * Math.cos((safeLat * Math.PI) / 180)) / Math.pow(2, Math.max(0, zoom));
  const targetMeters = metersPerPx * 84;
  const steps = [
    100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000, 200000, 500000, 1000000, 2000000,
    5000000,
  ];
  let best = steps[0]!;
  for (const candidate of steps) {
    if (candidate <= targetMeters) best = candidate;
    else break;
  }
  const widthPx = Math.max(36, Math.min(112, Math.round(best / metersPerPx)));
  const label = best >= 1000 ? `${Math.round(best / 1000)} km` : `${best} m`;
  return { widthPx, label };
}

/**
 * Splits quadratic Bezier curves across the ±180° antimeridian so trans-Pacific routes
 * wrap along the shorter arc instead of drawing a flat horizontal line.
 */
export function buildBezierSegments(a: [number, number], b: [number, number], steps = 28): number[][][] {
  let bLng = b[0];
  if (bLng - a[0] > 180) bLng -= 360;
  else if (bLng - a[0] < -180) bLng += 360;

  const dx = bLng - a[0];
  const dy = b[1] - a[1];
  const dist = Math.hypot(dx, dy);
  if (dist < 0.0001) return [[a, b]];

  const mid: [number, number] = [(a[0] + bLng) / 2, (a[1] + b[1]) / 2];
  const nx = -dy / dist;
  const ny = dx / dist;
  const offset = Math.min(4.5, dist * 0.16);
  const ctrl: [number, number] = [mid[0] + nx * offset, Math.max(-85, Math.min(85, mid[1] + ny * offset))];

  const rawPoints: number[][] = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const inv = 1 - t;
    rawPoints.push([
      inv * inv * a[0] + 2 * inv * t * ctrl[0] + t * t * bLng,
      inv * inv * a[1] + 2 * inv * t * ctrl[1] + t * t * b[1],
    ]);
  }

  const normalizeLng = (lng: number) => {
    let v = lng;
    while (v > 180) v -= 360;
    while (v < -180) v += 360;
    return v;
  };

  const segments: number[][][] = [[]];
  for (let i = 0; i < rawPoints.length; i += 1) {
    const [rawLng, lat] = rawPoints[i]!;
    const wrappedLng = normalizeLng(rawLng);
    const current = segments[segments.length - 1]!;
    if (current.length > 0) {
      const prevLng = current[current.length - 1]![0]!;
      if (Math.abs(wrappedLng - prevLng) > 180) {
        const edge = prevLng > 0 ? 180 : -180;
        const otherEdge = -edge;
        const prevLat = current[current.length - 1]![1]!;
        const midLat = (prevLat + lat) / 2;
        current.push([edge, midLat]);
        segments.push([[otherEdge, midLat], [wrappedLng, lat]]);
        continue;
      }
    }
    current.push([wrappedLng, lat]);
  }
  return segments.filter((s) => s.length >= 2);
}
