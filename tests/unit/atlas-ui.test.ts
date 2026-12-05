import { describe, expect, it } from 'vitest';
import {
  buildBezierSegments,
  computeJourneyDistanceKm,
  computeScaleMetrics,
  formatCoordPair,
  haversineKm,
  isValidCoord,
  resolveMediaFullUrl,
  resolveMediaThumbUrl,
  withShareParam,
} from '../../src/client/features/atlas/atlas-geo';
import { DEMO_JOURNEY_ID, DEMO_SAMPLE_JOURNEY, DEMO_SAMPLE_MEDIA } from '../../src/client/features/atlas/demo-journey';
import { buildJourneyGeoJson, buildJourneyGpx } from '../../src/client/features/atlas/route-export';
import { extractBasemapAnchors } from '../../src/client/data/offline-world-geojson';
import { buildTiandituTileUrls, getMapErrorSourceId } from '../../src/client/features/atlas/tianditu-tiles';

describe('Atlas cartographic & editorial helpers', () => {
  it('validates coordinates safely including poles and antimeridian edges', () => {
    expect(isValidCoord(30.27, 120.15)).toBe(true);
    expect(isValidCoord(-84.9, -179.5)).toBe(true);
    expect(isValidCoord(91, 0)).toBe(false);
    expect(isValidCoord(0, 181)).toBe(false);
    expect(isValidCoord(Number.NaN, 120)).toBe(false);
    expect(isValidCoord(null, 120)).toBe(false);
  });

  it('computes accurate great-circle distance and route telemetry', () => {
    // Chengdu (~30.67, 104.06) to Kangding (~30.05, 101.96) ~ 213 km
    const km = haversineKm({ lat: 30.67, lng: 104.06 }, { lat: 30.05, lng: 101.96 });
    expect(km).toBeGreaterThan(190);
    expect(km).toBeLessThan(240);

    const demoKm = computeJourneyDistanceKm(DEMO_SAMPLE_JOURNEY.stops);
    expect(demoKm).toBeGreaterThan(2000);
  });

  it('splits trans-Pacific Bezier arcs across ±180 degrees cleanly', () => {
    const segments = buildBezierSegments([170, 35], [-170, 38], 20);
    expect(segments.length).toBeGreaterThanOrEqual(2);
    for (const seg of segments) {
      for (const [lng, lat] of seg) {
        expect(lng).toBeGreaterThanOrEqual(-180);
        expect(lng).toBeLessThanOrEqual(180);
        expect(lat).toBeGreaterThanOrEqual(-85);
        expect(lat).toBeLessThanOrEqual(85);
      }
    }
  });

  it('formats coordinate HUD telemetry and metric scale bar values', () => {
    expect(formatCoordPair(30.052, 101.964, 2)).toBe('30.05°N · 101.96°E');
    expect(formatCoordPair(-33.87, -70.67, 1)).toBe('33.9°S · 70.7°W');

    const scale = computeScaleMetrics(30, 5);
    expect(scale.widthPx).toBeGreaterThanOrEqual(36);
    expect(scale.widthPx).toBeLessThanOrEqual(112);
    expect(scale.label).toMatch(/(km|m)$/);
  });

  it('appends share tokens only to private /api/files URLs', () => {
    expect(withShareParam('/api/files/m1?variant=preview', 'tok123')).toBe(
      '/api/files/m1?variant=preview&share=tok123',
    );
    expect(withShareParam('/demo/mountain.webp', 'tok123')).toBe('/demo/mountain.webp');
    expect(resolveMediaThumbUrl(DEMO_SAMPLE_MEDIA[0]!, 'tok')).toBe('/demo/mountain-thumb.webp');
    expect(resolveMediaFullUrl(DEMO_SAMPLE_MEDIA[0]!, 'tok')).toBe('/demo/mountain.webp');
  });

  it('maintains valid schema and static /demo media on the built-in sample journey', () => {
    expect(DEMO_SAMPLE_JOURNEY.id).toBe(DEMO_JOURNEY_ID);
    expect(DEMO_SAMPLE_JOURNEY.stops.length).toBe(4);
    const mediaIds = new Set(DEMO_SAMPLE_MEDIA.map((m) => m.id));

    for (const m of DEMO_SAMPLE_MEDIA) {
      expect(m.url).toMatch(/^\/demo\/[a-z]+\.webp$/);
      expect(m.width).toBeGreaterThan(0);
      expect(m.height).toBeGreaterThan(0);
    }

    for (const stop of DEMO_SAMPLE_JOURNEY.stops) {
      expect(isValidCoord(stop.lat, stop.lng)).toBe(true);
      expect(stop.mediaIds.length).toBeGreaterThanOrEqual(1);
      for (const id of stop.mediaIds) {
        expect(mediaIds.has(id)).toBe(true);
      }
    }

    const gpx = buildJourneyGpx(DEMO_SAMPLE_JOURNEY);
    const geojson = JSON.parse(buildJourneyGeoJson(DEMO_SAMPLE_JOURNEY)) as {
      type: string;
      features: unknown[];
    };
    expect(gpx).toContain('<wpt lat=');
    expect(gpx).toContain('<trkseg>');
    expect(geojson.type).toBe('FeatureCollection');
    expect(geojson.features.length).toBe(5);
  });

  it('extracts valid geographic anchors cleanly from FeatureCollection metadata', () => {
    const anchors = extractBasemapAnchors({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { kind: 'place-anchor', name: '拉萨', minZoom: 4, role: 'city' },
          geometry: { type: 'Point', coordinates: [91.172, 29.652] },
        },
        {
          type: 'Feature',
          properties: { kind: 'land' },
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [0, 0],
                [1, 0],
                [1, 1],
                [0, 0],
              ],
            ],
          },
        },
      ],
    });
    expect(anchors).toEqual([{ name: '拉萨', lng: 91.172, lat: 29.652, minZoom: 4, role: 'city' }]);
  });

  it('builds direct sharded Tianditu WMTS URLs when a browser key is given and proxy fallback otherwise', () => {
    const proxyUrls = buildTiandituTileUrls('vec_w', null);
    expect(proxyUrls).toEqual(['/api/atlas/tiles/vec_w/{z}/{y}/{x}']);

    const directUrls = buildTiandituTileUrls('img_w', 'browser-demo-key');
    expect(directUrls.length).toBe(8);
    expect(directUrls[0]).toBe(
      'https://t0.tianditu.gov.cn/img_w/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=img&STYLE=default&TILEMATRIXSET=w&FORMAT=tiles&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&tk=browser-demo-key',
    );
    expect(directUrls[7]).toContain('https://t7.tianditu.gov.cn/img_w/wmts');
    expect(getMapErrorSourceId({ sourceId: 'tianditu-base' })).toBe('tianditu-base');
    expect(getMapErrorSourceId(null)).toBe('');
  });
});
