import { env, SELF } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetTestDatabase } from './test-db';
import app from '../../src/server/index';
import type { AppBindings } from '../../src/server/types';
import type { Media, Stop } from '../../src/shared/types';
import { inspectAtlasImageMeta } from '../../src/client/lib/exif-webp';
import {
  BUILTIN_PLACE_GAZETTEER,
  findNearestPlace,
  searchOfflinePlaces,
} from '../../src/client/features/admin/place-gazetteer';
import {
  inferMissingCoordsFromNeighbors,
  matchPhotosToTrack,
  parseRouteFile,
  parseRouteText,
  type TrackPoint,
} from '../../src/client/features/admin/route-import';
import {
  CLUSTER_PRESETS,
  clusterGeoItemsIntoStops,
  clusterMediaIntoStops,
  mergeAdjacentStops,
  movePhotoBetweenStops,
} from '../../src/client/features/admin/exif-cluster';
import { DEMO_SAMPLE_JOURNEY } from '../../src/client/features/atlas/demo-journey';
import { buildJourneyGeoJson, buildJourneyGpx } from '../../src/client/features/atlas/route-export';

const ORIGIN = 'http://127.0.0.1:5173';

async function setupAdminSession(password = 'journey-import-admin-2026') {
  const res = await SELF.fetch(`${ORIGIN}/api/security/auth`, {
    method: 'POST',
    headers: {
      origin: ORIGIN,
      'content-type': 'application/json',
      'x-travel-setup-token': (env as unknown as AppBindings).SETUP_TOKEN!,
    },
    body: JSON.stringify({ action: 'setup', password }),
  });
  expect(res.status).toBe(200);
  const cookies = res.headers
    .getSetCookie()
    .filter((c: string) => !c.includes('Max-Age=0'))
    .map((c: string) => c.split(';')[0])
    .join('; ');
  const json = (await res.json()) as { csrfToken: string };
  return { cookies, csrfToken: json.csrfToken };
}

/**
 * Builds a minimal valid little-endian JPEG containing an APP1 EXIF segment
 * (Make, Model, Orientation=6, DateTimeOriginal, OffsetTimeOriginal, ISO, and optional GPS).
 */
function buildSyntheticExifJpeg(opts: {
  lat?: number;
  lng?: number;
  dateTimeOriginal?: string;
  offsetTimeOriginal?: string;
  orientation?: number;
  make?: string;
  model?: string;
}): Uint8Array<ArrayBuffer> {
  const chunks: number[] = [];
  const pushU16LE = (buf: number[], v: number) => {
    buf.push(v & 0xff, (v >> 8) & 0xff);
  };
  const pushU32LE = (buf: number[], v: number) => {
    buf.push(v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff);
  };

  // Build TIFF block (little-endian "II", 42, IFD0 offset = 8)
  const tiff: number[] = [0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00];
  type RawEntry = { tag: number; type: number; count: number; data: number[] };

  const writeIfd = (entries: RawEntry[], baseOffset: number): { bytes: number[]; nextOffset: number } => {
    const sorted = [...entries].sort((a, b) => a.tag - b.tag);
    const headerSize = 2 + sorted.length * 12 + 4;
    let extraCursor = baseOffset + headerSize;
    const ifdBytes: number[] = [];
    const extraBytes: number[] = [];
    pushU16LE(ifdBytes, sorted.length);
    for (const entry of sorted) {
      pushU16LE(ifdBytes, entry.tag);
      pushU16LE(ifdBytes, entry.type);
      pushU32LE(ifdBytes, entry.count);
      if (entry.data.length <= 4) {
        for (let i = 0; i < 4; i += 1) {
          ifdBytes.push(entry.data[i] ?? 0);
        }
      } else {
        pushU32LE(ifdBytes, extraCursor);
        extraBytes.push(...entry.data);
        extraCursor += entry.data.length;
      }
    }
    pushU32LE(ifdBytes, 0);
    return { bytes: [...ifdBytes, ...extraBytes], nextOffset: extraCursor };
  };

  const asciiData = (value: string): number[] => {
    const out = Array.from(value, (ch) => ch.charCodeAt(0));
    out.push(0);
    return out;
  };

  const dmsRationalData = (decimal: number): number[] => {
    const abs = Math.abs(decimal);
    const deg = Math.floor(abs);
    const minFloat = (abs - deg) * 60;
    const min = Math.floor(minFloat);
    const secScaled = Math.round((minFloat - min) * 60 * 1000);
    const out: number[] = [];
    pushU32LE(out, deg);
    pushU32LE(out, 1);
    pushU32LE(out, min);
    pushU32LE(out, 1);
    pushU32LE(out, secScaled);
    pushU32LE(out, 1000);
    return out;
  };

  const makeBytes = asciiData(opts.make ?? 'Fujifilm');
  const modelBytes = asciiData(opts.model ?? 'X-T5');
  const hasGps = typeof opts.lat === 'number' && typeof opts.lng === 'number';

  // Placeholder IFD0 to measure exact byte size
  const ifd0Entries: RawEntry[] = [
    { tag: 0x010f, type: 2, count: makeBytes.length, data: makeBytes },
    { tag: 0x0110, type: 2, count: modelBytes.length, data: modelBytes },
    {
      tag: 0x0112,
      type: 3,
      count: 1,
      data: [(opts.orientation ?? 6) & 0xff, ((opts.orientation ?? 6) >> 8) & 0xff],
    },
    { tag: 0x8769, type: 4, count: 1, data: [0, 0, 0, 0] },
  ];
  if (hasGps) {
    ifd0Entries.push({ tag: 0x8825, type: 4, count: 1, data: [0, 0, 0, 0] });
  }

  const ifd0Measure = writeIfd(ifd0Entries, 8);
  const exifOffset = ifd0Measure.nextOffset;

  const dtBytes = asciiData(opts.dateTimeOriginal ?? '2026:09:12 08:30:00');
  const offsetBytes = asciiData(opts.offsetTimeOriginal ?? '+08:00');
  const exifEntries: RawEntry[] = [
    { tag: 0x8827, type: 3, count: 1, data: [0x90, 0x01] }, // ISO 400
    { tag: 0x9003, type: 2, count: dtBytes.length, data: dtBytes },
    { tag: 0x9011, type: 2, count: offsetBytes.length, data: offsetBytes },
  ];
  const exifBuilt = writeIfd(exifEntries, exifOffset);
  const gpsOffset = exifBuilt.nextOffset;

  let gpsBytes: number[] = [];
  if (hasGps) {
    const latRef = asciiData(opts.lat! >= 0 ? 'N' : 'S');
    const lngRef = asciiData(opts.lng! >= 0 ? 'E' : 'W');
    const gpsEntries: RawEntry[] = [
      { tag: 0x0001, type: 2, count: latRef.length, data: latRef },
      { tag: 0x0002, type: 5, count: 3, data: dmsRationalData(opts.lat!) },
      { tag: 0x0003, type: 2, count: lngRef.length, data: lngRef },
      { tag: 0x0004, type: 5, count: 3, data: dmsRationalData(opts.lng!) },
    ];
    gpsBytes = writeIfd(gpsEntries, gpsOffset).bytes;
  }

  // Patch IFD0 pointers with actual offsets
  for (const entry of ifd0Entries) {
    if (entry.tag === 0x8769) {
      entry.data = [];
      pushU32LE(entry.data, exifOffset);
    } else if (entry.tag === 0x8825) {
      entry.data = [];
      pushU32LE(entry.data, gpsOffset);
    }
  }
  const ifd0Built = writeIfd(ifd0Entries, 8);
  tiff.push(...ifd0Built.bytes, ...exifBuilt.bytes, ...gpsBytes);

  const app1Payload = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00, ...tiff];
  const app1Len = app1Payload.length + 2;

  chunks.push(0xff, 0xd8); // SOI
  chunks.push(0xff, 0xe1, (app1Len >> 8) & 0xff, app1Len & 0xff, ...app1Payload);
  chunks.push(0xff, 0xd9); // EOI
  const out = new Uint8Array(new ArrayBuffer(chunks.length));
  out.set(chunks);
  return out;
}

describe('Offline place gazetteer', () => {
  it('provides a rich curated gazetteer with valid WGS-84 coordinates', () => {
    expect(BUILTIN_PLACE_GAZETTEER.length).toBeGreaterThanOrEqual(80);
    const names = new Set(BUILTIN_PLACE_GAZETTEER.map((p) => p.name));
    for (const required of ['大理', '丽江', '香格里拉', '稻城亚丁', '拉萨', '喀什', '敦煌', '青海湖', '东京', '雷克雅未克', '皇后镇']) {
      expect(names.has(required)).toBe(true);
    }
    for (const place of BUILTIN_PLACE_GAZETTEER) {
      expect(place.source).toBe('offline');
      expect(Number.isFinite(place.lat)).toBe(true);
      expect(Number.isFinite(place.lng)).toBe(true);
      expect(Math.abs(place.lat)).toBeLessThanOrEqual(90);
      expect(Math.abs(place.lng)).toBeLessThanOrEqual(180);
    }
  });

  it('ranks exact/prefix matches first, supports aliases & regions, and deduplicates basemap anchors', () => {
    expect(searchOfflinePlaces('')).toEqual([]);
    expect(searchOfflinePlaces('   ')).toEqual([]);

    const daliHits = searchOfflinePlaces('大理');
    expect(daliHits[0]?.name).toBe('大理');
    expect(daliHits[0]?.region).toContain('云南');

    const aliasHits = searchOfflinePlaces('TOKYO');
    expect(aliasHits[0]?.name).toBe('东京');

    const regionHits = searchOfflinePlaces('云南', undefined, 20);
    expect(regionHits.some((p) => p.name === '丽江')).toBe(true);
    expect(regionHits.some((p) => p.name === '香格里拉')).toBe(true);

    // Deduplicate near-identical basemap anchor while including a genuinely new one
    const anchors = [
      { name: '拉萨市', lat: 29.652, lng: 91.172, minZoom: 4, role: 'city' },
      { name: '乌兰巴托', lat: 47.9188, lng: 106.9176, minZoom: 4, role: 'capital' },
    ];
    const lhasaHits = searchOfflinePlaces('拉萨', anchors, 10);
    expect(lhasaHits.filter((p) => p.name.includes('拉萨')).length).toBe(1);

    const ubHits = searchOfflinePlaces('乌兰巴托', anchors, 5);
    expect(ubHits[0]?.name).toBe('乌兰巴托');
    expect(ubHits[0]?.source).toBe('offline');
  });

  it('finds nearest place within maxDistanceKm and returns null outside radius or for invalid coords', () => {
    const nearDali = findNearestPlace(25.61, 100.27);
    expect(nearDali).not.toBeNull();
    expect(nearDali!.place.name).toBe('大理');
    expect(nearDali!.distanceKm).toBeLessThan(5);

    const midPacific = findNearestPlace(0, -160, undefined, 80);
    expect(midPacific).toBeNull();

    expect(findNearestPlace(Number.NaN, 100)).toBeNull();
    expect(findNearestPlace(95, 100)).toBeNull();

    const customHit = findNearestPlace(
      47.92,
      106.92,
      [{ name: '乌兰巴托', lat: 47.9188, lng: 106.9176, minZoom: 4, role: 'capital' }],
      30,
    );
    expect(customHit?.place.name).toBe('乌兰巴托');
  });
});

describe('GPX / GeoJSON / KML route parser and timestamp photo matching', () => {
  it('round-trips buildJourneyGpx output cleanly without DOMParser', () => {
    const gpx = buildJourneyGpx(DEMO_SAMPLE_JOURNEY);
    const parsed = parseRouteText(gpx, 'demo.gpx');

    expect(parsed.format).toBe('gpx');
    expect(parsed.title).toBe(DEMO_SAMPLE_JOURNEY.title);
    expect(parsed.subtitle).toBe(DEMO_SAMPLE_JOURNEY.subtitle);
    expect(parsed.stops.length).toBe(DEMO_SAMPLE_JOURNEY.stops.length);
    expect(parsed.stops[0]?.name).toBe(DEMO_SAMPLE_JOURNEY.stops[0]?.name);
    expect(parsed.stops[0]?.date).toBe(DEMO_SAMPLE_JOURNEY.stops[0]?.date);
    expect(parsed.trackPoints.length).toBe(DEMO_SAMPLE_JOURNEY.stops.length);
  });

  it('samples dense trkpt-only GPX into manageable stops while keeping all trackPoints', async () => {
    const trkpts: string[] = [];
    const baseMs = Date.parse('2026-09-01T08:00:00Z');
    for (let i = 0; i < 80; i += 1) {
      const lat = (25.6 + i * 0.02).toFixed(5);
      const lon = (100.2 + i * 0.015).toFixed(5);
      const timeIso = new Date(baseMs + i * 5 * 60_000).toISOString();
      if (i % 2 === 0) {
        trkpts.push(`<trkpt lat="${lat}" lon="${lon}"><ele>${1900 + i}</ele><time>${timeIso}</time></trkpt>`);
      } else {
        trkpts.push(`<trkpt lon="${lon}" lat="${lat}" />`);
      }
    }
    const gpx = `<?xml version="1.0" encoding="UTF-8"?>
      <gpx version="1.1">
        <!-- route comment -->
        <metadata><name><![CDATA[滇西自驾 & 湖畔]]></name><desc>从大理一路向北</desc></metadata>
        <trk><trkseg>${trkpts.join('')}</trkseg></trk>
      </gpx>`;

    const file = new File([gpx], 'yunnan-track.gpx', { type: 'application/gpx+xml' });
    const parsed = await parseRouteFile(file);

    expect(parsed.format).toBe('gpx');
    expect(parsed.title).toBe('滇西自驾 & 湖畔');
    expect(parsed.subtitle).toBe('从大理一路向北');
    expect(parsed.trackPoints.length).toBe(80);
    expect(parsed.stops.length).toBeGreaterThanOrEqual(2);
    expect(parsed.stops.length).toBeLessThanOrEqual(24);
    expect(parsed.stops[0]?.lat).toBeCloseTo(25.6, 4);
    expect(parsed.stops[parsed.stops.length - 1]?.lat).toBeCloseTo(25.6 + 79 * 0.02, 4);
  });

  it('round-trips buildJourneyGeoJson output and parses LineString-only GeoJSON', () => {
    const geojson = buildJourneyGeoJson(DEMO_SAMPLE_JOURNEY);
    const parsed = parseRouteText(geojson, 'demo.geojson');

    expect(parsed.format).toBe('geojson');
    expect(parsed.title).toBe(DEMO_SAMPLE_JOURNEY.title);
    expect(parsed.subtitle).toBe(DEMO_SAMPLE_JOURNEY.subtitle);
    expect(parsed.stops.length).toBe(DEMO_SAMPLE_JOURNEY.stops.length);
    expect(parsed.stops[0]?.region).toBe(DEMO_SAMPLE_JOURNEY.stops[0]?.region);
    expect(parsed.trackPoints.length).toBe(DEMO_SAMPLE_JOURNEY.stops.length);

    const lineOnly = JSON.stringify({
      type: 'Feature',
      properties: {
        title: '纯轨迹线',
        coordTimes: ['2026-09-01T08:00:00Z', '2026-09-01T09:00:00Z', '2026-09-01T10:00:00Z'],
      },
      geometry: {
        type: 'LineString',
        coordinates: [
          [100.26, 25.6],
          [100.24, 26.2],
          [100.23, 26.87],
        ],
      },
    });
    const parsedLine = parseRouteText(lineOnly, 'line.geojson');
    expect(parsedLine.title).toBe('纯轨迹线');
    expect(parsedLine.trackPoints.length).toBe(3);
    expect(parsedLine.trackPoints[1]?.timeMs).toBe(Date.parse('2026-09-01T09:00:00Z'));
    expect(parsedLine.stops.length).toBeGreaterThanOrEqual(2);
  });

  it('parses KML Placemarks with Point, LineString, and gx:Track', () => {
    const kml = `<?xml version="1.0" encoding="UTF-8"?>
      <kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2">
        <Document>
          <name>川西环线 KML</name>
          <description>康定到新都桥</description>
          <Placemark>
            <name>康定</name>
            <description>出发地</description>
            <TimeStamp><when>2026-10-01T09:00:00Z</when></TimeStamp>
            <Point><coordinates>101.9625,30.0506,2560</coordinates></Point>
          </Placemark>
          <Placemark>
            <name>新都桥</name>
            <TimeStamp><when>2026-10-01T14:00:00Z</when></TimeStamp>
            <Point><coordinates>101.4876,30.0445,3300</coordinates></Point>
          </Placemark>
          <Placemark>
            <name>轨迹</name>
            <gx:Track>
              <when>2026-10-01T09:00:00Z</when>
              <when>2026-10-01T14:00:00Z</when>
              <gx:coord>101.9625 30.0506 2560</gx:coord>
              <gx:coord>101.4876 30.0445 3300</gx:coord>
            </gx:Track>
          </Placemark>
        </Document>
      </kml>`;

    const parsed = parseRouteText(kml, 'chuanxi.kml');
    expect(parsed.format).toBe('kml');
    expect(parsed.title).toBe('川西环线 KML');
    expect(parsed.subtitle).toBe('康定到新都桥');
    expect(parsed.stops.length).toBe(2);
    expect(parsed.stops[0]?.name).toBe('康定');
    expect(parsed.stops[0]?.date).toBe('2026-10-01');
    expect(parsed.trackPoints.length).toBe(2);
    expect(parsed.trackPoints[1]?.ele).toBe(3300);
  });

  it('rejects empty or invalid route text cleanly', () => {
    expect(() => parseRouteText('   ')).toThrow();
    expect(() => parseRouteText('<gpx></gpx>', 'empty.gpx')).toThrow();
    expect(() => parseRouteText('not a route file', 'notes.txt')).toThrow();
  });

  it('never coerces missing, empty, null, or boolean coordinates to (0, 0) across GPX, GeoJSON, and KML', () => {
    // GPX with missing/empty lat/lon attributes alongside one valid waypoint
    const gpx = `<?xml version="1.0" encoding="UTF-8"?>
      <gpx version="1.1">
        <wpt lat="" lon="100.2"><name>空纬度</name></wpt>
        <wpt lat="25.6"><name>缺经度</name></wpt>
        <wpt lat="   " lon="   "><name>空格坐标</name></wpt>
        <wpt lat="25.6065" lon="100.2676"><name>有效大理</name></wpt>
      </gpx>`;
    const parsedGpx = parseRouteText(gpx, 'partial.gpx');
    expect(parsedGpx.stops).toHaveLength(1);
    expect(parsedGpx.stops[0]?.name).toBe('有效大理');
    expect(parsedGpx.trackPoints).toHaveLength(1);

    expect(() =>
      parseRouteText('<gpx><wpt lat="" lon=""><name>bad</name></wpt><trkpt /></gpx>', 'bad.gpx'),
    ).toThrow();

    // GeoJSON with null, empty string, and boolean coordinates alongside one valid Point
    const geojson = JSON.stringify({
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', properties: { name: 'null点' }, geometry: { type: 'Point', coordinates: [null, null] } },
        { type: 'Feature', properties: { name: '空串点' }, geometry: { type: 'Point', coordinates: ['', ''] } },
        { type: 'Feature', properties: { name: '布尔点' }, geometry: { type: 'Point', coordinates: [false, true] } },
        { type: 'Feature', properties: { name: '有效点' }, geometry: { type: 'Point', coordinates: [100.2299, 26.8721] } },
      ],
    });
    const parsedGeo = parseRouteText(geojson, 'partial.geojson');
    expect(parsedGeo.stops).toHaveLength(1);
    expect(parsedGeo.stops[0]?.name).toBe('有效点');

    expect(() =>
      parseRouteText(
        JSON.stringify({
          type: 'Feature',
          properties: { name: 'null only' },
          geometry: { type: 'Point', coordinates: [null, ''] },
        }),
        'bad.geojson',
      ),
    ).toThrow();

    // KML with empty comma tokens and blank gx:coord alongside valid Placemark
    const kml = `<?xml version="1.0" encoding="UTF-8"?>
      <kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2">
        <Document>
          <Placemark>
            <name>空逗号</name>
            <Point><coordinates>,</coordinates></Point>
          </Placemark>
          <Placemark>
            <name>缺纬度</name>
            <Point><coordinates>100.2,</coordinates></Point>
          </Placemark>
          <Placemark>
            <name>有效丽江</name>
            <Point><coordinates>100.2299,26.8721,2400</coordinates></Point>
          </Placemark>
        </Document>
      </kml>`;
    const parsedKml = parseRouteText(kml, 'partial.kml');
    expect(parsedKml.stops).toHaveLength(1);
    expect(parsedKml.stops[0]?.name).toBe('有效丽江');

    expect(() =>
      parseRouteText('<kml><Document><Placemark><Point><coordinates>,</coordinates></Point></Placemark></Document></kml>', 'bad.kml'),
    ).toThrow();
  });

  it('interpolates and snaps missing photo coords against timed trackPoints including antimeridian wrap', () => {
    const track: TrackPoint[] = [
      { lat: 30.0, lng: 100.0, timeMs: Date.parse('2026-09-01T08:00:00Z') },
      { lat: 31.0, lng: 102.0, timeMs: Date.parse('2026-09-01T09:00:00Z') },
      { lat: 32.0, lng: 179.5, timeMs: Date.parse('2026-09-02T08:00:00Z') },
      { lat: 32.0, lng: -179.5, timeMs: Date.parse('2026-09-02T09:00:00Z') },
    ];

    const matches = matchPhotosToTrack(
      [
        { id: 'mid', takenAt: '2026-09-01T08:30:00Z', lat: null, lng: null },
        { id: 'snap', takenAt: '2026-09-01T09:20:00Z', lat: null, lng: null },
        { id: 'far', takenAt: '2026-09-01T15:00:00Z', lat: null, lng: null },
        { id: 'already', takenAt: '2026-09-01T08:30:00Z', lat: 25.0, lng: 100.0 },
        { id: 'antimeridian', takenAt: '2026-09-02T08:30:00Z', lat: null, lng: null },
      ],
      track,
      60,
    );

    expect(matches.get('mid')).toEqual({
      id: 'mid',
      lat: 30.5,
      lng: 101.0,
      matchedDeltaMinutes: 30,
      source: 'track',
    });
    expect(matches.get('snap')).toEqual({
      id: 'snap',
      lat: 31.0,
      lng: 102.0,
      matchedDeltaMinutes: 20,
      source: 'track',
    });
    expect(matches.has('far')).toBe(false);
    expect(matches.has('already')).toBe(false);
    expect(Math.abs(matches.get('antimeridian')!.lng)).toBeCloseTo(180, 4);
  });

  it('infers missing coords from closest timed neighbor within maxGapMinutes', () => {
    const matches = inferMissingCoordsFromNeighbors(
      [
        { id: 'gps1', takenAt: '2026-09-01T10:00:00Z', lat: 25.6065, lng: 100.2676 },
        { id: 'gps2', takenAt: '2026-09-01T14:00:00Z', lat: 26.8721, lng: 100.2299 },
        { id: 'missing_near_1', takenAt: '2026-09-01T10:15:00Z', lat: null, lng: null },
        { id: 'missing_near_2', takenAt: '2026-09-01T13:40:00Z', lat: null, lng: null },
        { id: 'missing_too_far', takenAt: '2026-09-01T12:00:00Z', lat: null, lng: null },
        { id: 'missing_no_time', takenAt: null, lat: null, lng: null },
      ],
      60,
    );

    expect(matches.get('missing_near_1')).toEqual({
      id: 'missing_near_1',
      lat: 25.6065,
      lng: 100.2676,
      matchedDeltaMinutes: 15,
      source: 'neighbor',
    });
    expect(matches.get('missing_near_2')).toEqual({
      id: 'missing_near_2',
      lat: 26.8721,
      lng: 100.2299,
      matchedDeltaMinutes: 20,
      source: 'neighbor',
    });
    expect(matches.has('missing_too_far')).toBe(false);
    expect(matches.has('missing_no_time')).toBe(false);
    expect(matches.has('gps1')).toBe(false);
  });
});

describe('Enhanced EXIF clustering, presets, stop merge & photo reassignment', () => {
  it('exposes city, regional, and roadtrip clustering presets and applies nearest place naming', () => {
    expect(CLUSTER_PRESETS.map((p) => p.id)).toEqual(['city', 'regional', 'roadtrip']);
    const cityPreset = CLUSTER_PRESETS.find((p) => p.id === 'city')!;
    const regionalPreset = CLUSTER_PRESETS.find((p) => p.id === 'regional')!;

    // Two photos ~8 km apart near Dali
    const items = [
      { id: 'p1', name: 'a.jpg', takenAt: '2026-09-01T08:00:00Z', lat: 25.6065, lng: 100.2676 },
      { id: 'p2', name: 'b.jpg', takenAt: '2026-09-01T09:00:00Z', lat: 25.678, lng: 100.2676 },
      { id: 'unconfirmed', name: 'c.jpg', takenAt: '2026-09-01T09:30:00Z', lat: 25.61, lng: 100.27, confirmed: false },
    ];

    const cityStops = clusterGeoItemsIntoStops(items, {
      maxDistanceKm: cityPreset.maxDistanceKm,
      maxTimeGapHours: cityPreset.maxTimeGapHours,
      useNearestPlaceName: true,
    });
    expect(cityStops.length).toBe(2);
    expect(cityStops[0]?.name).toBe('大理');
    expect(cityStops[1]?.name).toBe('大理 #2');
    expect(cityStops[0]?.region).toContain('云南');
    expect(cityStops.flatMap((s) => s.mediaIds)).toEqual(['p1', 'p2']);

    const regionalStops = clusterGeoItemsIntoStops(items, {
      maxDistanceKm: regionalPreset.maxDistanceKm,
      maxTimeGapHours: regionalPreset.maxTimeGapHours,
      useNearestPlaceName: true,
    });
    expect(regionalStops.length).toBe(1);
    expect(regionalStops[0]?.mediaIds).toEqual(['p1', 'p2']);
  });

  it('preserves backward compatibility of clusterMediaIntoStops', () => {
    const media: Media[] = [
      {
        id: 'm1',
        name: '1.jpg',
        url: '/api/files/m1',
        thumbnail: '/api/files/m1?variant=thumbnail',
        preview: '/api/files/m1?variant=preview',
        width: 1200,
        height: 800,
        kind: 'image',
        mime: 'image/jpeg',
        size: 100,
        takenAt: '2026-09-01T08:00:00Z',
        lat: 30.2741,
        lng: 120.1551,
        confirmed: true,
        caption: '',
      },
      {
        id: 'm2',
        name: '2.jpg',
        url: '/api/files/m2',
        thumbnail: '/api/files/m2?variant=thumbnail',
        preview: '/api/files/m2?variant=preview',
        width: 1200,
        height: 800,
        kind: 'image',
        mime: 'image/jpeg',
        size: 100,
        takenAt: '2026-09-01T09:00:00Z',
        lat: 30.28,
        lng: 120.16,
        confirmed: false,
        caption: '',
      },
    ];
    const stops = clusterMediaIntoStops(media);
    expect(stops.length).toBe(1);
    expect(stops[0]?.name).toBe('归集站点 1');
    expect(stops[0]?.mediaIds).toEqual(['m1']);
  });

  it('merges adjacent stops and moves photos between stops immutably', () => {
    const initial: Stop[] = [
      {
        id: 's1',
        name: '归集站点 1',
        region: '',
        lat: 25.6,
        lng: 100.2,
        date: '2026-09-02',
        note: '洱海日出',
        mediaIds: ['m1', 'm2'],
      },
      {
        id: 's2',
        name: '大理古城',
        region: '中国 · 云南',
        lat: 25.7,
        lng: 100.3,
        date: '2026-09-01',
        note: '古城夜色',
        mediaIds: ['m2', 'm3'],
      },
      {
        id: 's3',
        name: '丽江',
        region: '中国 · 云南',
        lat: 26.87,
        lng: 100.23,
        date: '2026-09-03',
        note: '',
        mediaIds: ['m4'],
      },
    ];

    const merged = mergeAdjacentStops(initial, 0, 1);
    expect(initial.length).toBe(3); // immutable
    expect(merged.length).toBe(2);
    expect(merged[0]?.name).toBe('大理古城');
    expect(merged[0]?.region).toBe('中国 · 云南');
    expect(merged[0]?.date).toBe('2026-09-01');
    expect(merged[0]?.mediaIds).toEqual(['m1', 'm2', 'm3']);
    expect(merged[0]?.note).toBe('洱海日出\n\n古城夜色');
    expect(merged[0]?.lat).toBeCloseTo(25.65, 4);

    const moved = movePhotoBetweenStops(merged, 0, 1, 'm3');
    expect(moved[0]?.mediaIds).toEqual(['m1', 'm2']);
    expect(moved[1]?.mediaIds).toEqual(['m4', 'm3']);
    expect(merged[0]?.mediaIds).toEqual(['m1', 'm2', 'm3']); // immutable
  });
});

describe('Fast EXIF pre-inspector (inspectAtlasImageMeta)', () => {
  it('extracts authentic GPS, takenAt, orientation, and ExifSummary without ImageBitmap decoding', async () => {
    const jpegWithGps = buildSyntheticExifJpeg({
      lat: 25.6065,
      lng: 100.2676,
      dateTimeOriginal: '2026:09:12 08:30:00',
      offsetTimeOriginal: '+08:00',
      orientation: 6,
      make: 'Fujifilm',
      model: 'X-T5',
    });
    const fileWithGps = new File([jpegWithGps], 'dali.jpg', { type: 'image/jpeg' });
    const meta = await inspectAtlasImageMeta(fileWithGps);

    expect(meta.file).toBe(fileWithGps);
    expect(meta.lat).toBeCloseTo(25.6065, 3);
    expect(meta.lng).toBeCloseTo(100.2676, 3);
    expect(meta.takenAt).toBe('2026-09-12T08:30:00+08:00');
    expect(meta.orientation).toBe(6);
    expect(meta.exif?.make).toBe('Fujifilm');
    expect(meta.exif?.model).toBe('X-T5');
    expect(meta.exif?.iso).toBe(400);
  });

  it('never fabricates GPS for EXIF-less images', async () => {
    const plainBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    const plainFile = new File([plainBytes], 'no-exif.jpg', { type: 'image/jpeg' });
    const meta = await inspectAtlasImageMeta(plainFile);

    expect(meta.lat).toBeNull();
    expect(meta.lng).toBeNull();
    expect(meta.takenAt).toBeNull();
    expect(meta.orientation).toBe(1);
    expect(meta.exif).toBeUndefined();
  });
});

describe('Backend /api/atlas/geocode and /api/atlas/regeo routes', () => {
  beforeEach(async () => {
    await resetTestDatabase(env.DB);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('enforces admin authentication (401 when unauthenticated)', async () => {
    const geocodeRes = await SELF.fetch(`${ORIGIN}/api/atlas/geocode?q=${encodeURIComponent('大理')}`);
    expect(geocodeRes.status).toBe(401);

    const regeoRes = await SELF.fetch(`${ORIGIN}/api/atlas/regeo?lat=25.6065&lng=100.2676`);
    expect(regeoRes.status).toBe(401);
  });

  it('validates parameters (400) and degrades gracefully to offline when no Tianditu key is configured', async () => {
    const auth = await setupAdminSession();

    const emptyQ = await SELF.fetch(`${ORIGIN}/api/atlas/geocode?q=`, {
      headers: { cookie: auth.cookies },
    });
    expect(emptyQ.status).toBe(200);
    expect(await emptyQ.json()).toEqual({ results: [], provider: 'offline' });

    const longQ = await SELF.fetch(`${ORIGIN}/api/atlas/geocode?q=${encodeURIComponent('a'.repeat(81))}`, {
      headers: { cookie: auth.cookies },
    });
    expect(longQ.status).toBe(400);

    const offlineGeocode = await SELF.fetch(`${ORIGIN}/api/atlas/geocode?q=${encodeURIComponent('大理')}`, {
      headers: { cookie: auth.cookies },
    });
    expect(offlineGeocode.status).toBe(200);
    expect(await offlineGeocode.json()).toEqual({ results: [], provider: 'offline' });

    expect(
      (await SELF.fetch(`${ORIGIN}/api/atlas/regeo`, { headers: { cookie: auth.cookies } })).status,
    ).toBe(400);
    expect(
      (await SELF.fetch(`${ORIGIN}/api/atlas/regeo?lat=95&lng=100`, { headers: { cookie: auth.cookies } })).status,
    ).toBe(400);
    expect(
      (await SELF.fetch(`${ORIGIN}/api/atlas/regeo?lat=25&lng=abc`, { headers: { cookie: auth.cookies } })).status,
    ).toBe(400);

    const offlineRegeo = await SELF.fetch(`${ORIGIN}/api/atlas/regeo?lat=25.6065&lng=100.2676`, {
      headers: { cookie: auth.cookies },
    });
    expect(offlineRegeo.status).toBe(200);
    expect(await offlineRegeo.json()).toEqual({
      name: null,
      region: null,
      address: null,
      provider: 'offline',
    });
  });

  it('proxies Tianditu geocode & regeo when configured and falls back cleanly on upstream errors', async () => {
    const auth = await setupAdminSession();
    const envWithKey: AppBindings = {
      ...(env as unknown as AppBindings),
      TIANDITU_KEY: 'mock-tianditu-key',
    };

    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    // 1. Tianditu v2/search success
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          pois: [
            {
              name: '大理古城',
              lonlat: '100.1618,25.6942',
              province: '云南省',
              city: '大理白族自治州',
              county: '大理市',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    const geoRes = await app.fetch(
      new Request(`${ORIGIN}/api/atlas/geocode?q=${encodeURIComponent('大理古城')}`, {
        headers: { cookie: auth.cookies },
      }),
      envWithKey,
    );
    expect(geoRes.status).toBe(200);
    expect(await geoRes.json()).toEqual({
      provider: 'tianditu',
      results: [
        {
          name: '大理古城',
          region: '云南省 · 大理白族自治州 · 大理市',
          lat: 25.6942,
          lng: 100.1618,
          source: 'tianditu',
        },
      ],
    });

    // 2. Tianditu regeo success
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          result: {
            formatted_address: '云南省大理白族自治州大理市复兴路',
            addressComponent: {
              nation: '中国',
              province: '云南省',
              city: '大理白族自治州',
              county: '大理市',
              poi: '五华楼',
              address: '复兴路',
            },
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    const regeoRes = await app.fetch(
      new Request(`${ORIGIN}/api/atlas/regeo?lat=25.6942&lng=100.1618`, {
        headers: { cookie: auth.cookies },
      }),
      envWithKey,
    );
    expect(regeoRes.status).toBe(200);
    expect(await regeoRes.json()).toEqual({
      name: '五华楼',
      region: '云南省 · 大理白族自治州 · 大理市',
      address: '云南省大理白族自治州大理市复兴路',
      provider: 'tianditu',
    });

    // 3. Upstream failure degrades to HTTP 200 offline fallback
    fetchSpy.mockRejectedValueOnce(new Error('network timeout'));
    fetchSpy.mockRejectedValueOnce(new Error('fallback timeout'));
    const failedGeo = await app.fetch(
      new Request(`${ORIGIN}/api/atlas/geocode?q=${encodeURIComponent('香格里拉')}`, {
        headers: { cookie: auth.cookies },
      }),
      envWithKey,
    );
    expect(failedGeo.status).toBe(200);
    expect(await failedGeo.json()).toEqual({ results: [], provider: 'offline' });

    fetchSpy.mockResolvedValueOnce(new Response('not json', { status: 502 }));
    const failedRegeo = await app.fetch(
      new Request(`${ORIGIN}/api/atlas/regeo?lat=27.8269&lng=99.7064`, {
        headers: { cookie: auth.cookies },
      }),
      envWithKey,
    );
    expect(failedRegeo.status).toBe(200);
    expect(await failedRegeo.json()).toEqual({
      name: null,
      region: null,
      address: null,
      provider: 'offline',
    });
  });
});
