import { localDay } from '../../../shared/dates';
import { haversineKm } from '../atlas/atlas-geo';
import { parsePhotoTimeMs } from './exif-cluster';
import { findNearestPlace } from './place-gazetteer';

export type TrackPoint = {
  lat: number;
  lng: number;
  timeMs: number | null;
  ele?: number | null;
  name?: string;
};

export type ImportedStopDraft = {
  name: string;
  region: string;
  lat: number;
  lng: number;
  date: string;
  note: string;
};

export type ImportedRouteDraft = {
  format: 'gpx' | 'geojson' | 'kml';
  title: string;
  subtitle: string;
  stops: ImportedStopDraft[];
  trackPoints: TrackPoint[];
};

export type TimeTaggedGeoItem = {
  id: string;
  takenAt: string | null;
  lat: number | null;
  lng: number | null;
};

export type GeoMatchResult = {
  id: string;
  lat: number;
  lng: number;
  matchedDeltaMinutes: number;
  source: 'track' | 'neighbor';
};

const MAX_SAMPLED_STOPS = 24;

function isValidLatLng(lat: unknown, lng: unknown): boolean {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180
  );
}

function hasValidGeoCoords<T extends { lat: number | null; lng: number | null }>(
  item: T,
): item is T & { lat: number; lng: number } {
  return isValidLatLng(item.lat, item.lng);
}

function roundCoord(value: number): number {
  return Number(value.toFixed(6));
}

function normalizeLng(lng: number): number {
  let v = lng;
  while (v > 180) v -= 360;
  while (v < -180) v += 360;
  return v;
}

function baseFilename(filename?: string): string {
  if (!filename) return '';
  const justName = filename.split(/[\\/]/).pop() || '';
  return justName.replace(/\.(?:gpx|geojson|json|kml)$/i, '').trim();
}

function stripXmlComments(xml: string): string {
  return xml.replace(/<!--[\s\S]*?-->/g, '');
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    })
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
}

function decodeXmlText(raw: string): string {
  return decodeXmlEntities(raw).replace(/\s+/g, ' ').trim();
}

function decodeXmlNote(raw: string): string {
  return decodeXmlEntities(raw)
    .replace(/<[^>]+>/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function getXmlAttr(attrs: string, name: string): string | null {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const match = re.exec(attrs);
  if (!match) return null;
  return decodeXmlEntities(match[1] ?? match[2] ?? '').trim();
}

type XmlElementMatch = {
  attrs: string;
  body: string;
};

function matchXmlElements(xml: string, tagName: string): XmlElementMatch[] {
  const results: XmlElementMatch[] = [];
  const re = new RegExp(
    `<(?:[\\w.-]+:)?${tagName}\\b([^>]*?)(?:/>|>([\\s\\S]*?)</(?:[\\w.-]+:)?${tagName}\\s*>)`,
    'gi',
  );
  let match: RegExpExecArray | null;
  while ((match = re.exec(xml)) !== null) {
    results.push({
      attrs: match[1] ?? '',
      body: match[2] ?? '',
    });
  }
  return results;
}

function extractFirstTagRaw(xml: string, tagName: string): string | null {
  const re = new RegExp(
    `<(?:[\\w.-]+:)?${tagName}\\b[^>]*>([\\s\\S]*?)</(?:[\\w.-]+:)?${tagName}\\s*>`,
    'i',
  );
  const match = re.exec(xml);
  return match ? (match[1] ?? '') : null;
}

function parseOptionalNumber(raw: string | null | undefined): number | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

function parseStrictFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function parseTimeMsFromRaw(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw > 1e12 ? raw : raw > 1e9 ? raw * 1000 : null;
  }
  if (typeof raw === 'string') {
    return parsePhotoTimeMs(raw);
  }
  return null;
}

function extractDayFromRaw(raw: unknown, timeMs: number | null): string {
  if (typeof raw === 'string') {
    const direct = localDay(raw.trim());
    if (direct) return direct;
  }
  if (timeMs !== null && Number.isFinite(timeMs)) {
    return new Date(timeMs).toISOString().slice(0, 10);
  }
  return '';
}

function sampleTrackPointsToStops(trackPoints: readonly TrackPoint[]): ImportedStopDraft[] {
  if (trackPoints.length === 0) return [];

  const totalKm = trackPoints.reduce((acc, pt, idx) => {
    if (idx === 0) return 0;
    return acc + haversineKm(trackPoints[idx - 1]!, pt);
  }, 0);

  const timedPoints = trackPoints.filter((pt) => pt.timeMs !== null);
  const totalTimeMs =
    timedPoints.length >= 2
      ? Math.max(0, timedPoints[timedPoints.length - 1]!.timeMs! - timedPoints[0]!.timeMs!)
      : 0;

  const minDistKm = totalKm > 2 ? Math.max(0.5, totalKm / 18) : Math.max(0.05, totalKm / 8);
  const minTimeMs = totalTimeMs > 0 ? Math.max(20 * 60_000, totalTimeMs / 20) : Infinity;

  const picked: TrackPoint[] = [];
  for (let i = 0; i < trackPoints.length; i += 1) {
    const pt = trackPoints[i]!;
    const isEdge = i === 0 || i === trackPoints.length - 1;
    if (isEdge) {
      if (picked.length === 0 || picked[picked.length - 1] !== pt) {
        picked.push(pt);
      }
      continue;
    }

    const prev = picked[picked.length - 1]!;
    const dist = haversineKm(prev, pt);
    const timeGap =
      pt.timeMs !== null && prev.timeMs !== null ? Math.abs(pt.timeMs - prev.timeMs) : 0;
    const hasCustomName = Boolean(pt.name && pt.name.trim());

    if (hasCustomName || dist >= minDistKm || (timeGap >= minTimeMs && dist >= 0.1)) {
      picked.push(pt);
    }
  }

  let selected = picked;
  if (selected.length > MAX_SAMPLED_STOPS) {
    const thinned: TrackPoint[] = [selected[0]!];
    const interiorSlots = MAX_SAMPLED_STOPS - 2;
    const interiorCount = selected.length - 2;
    for (let slot = 0; slot < interiorSlots; slot += 1) {
      const idx = 1 + Math.round((slot * (interiorCount - 1)) / Math.max(1, interiorSlots - 1));
      const candidate = selected[idx];
      if (candidate && thinned[thinned.length - 1] !== candidate) {
        thinned.push(candidate);
      }
    }
    const last = selected[selected.length - 1]!;
    if (thinned[thinned.length - 1] !== last) {
      thinned.push(last);
    }
    selected = thinned;
  }

  const usedNames = new Map<string, number>();

  return selected.map((pt, idx) => {
    const explicitName = pt.name?.trim() || '';
    const nearest = findNearestPlace(pt.lat, pt.lng, undefined, 25);
    const regionFallback = nearest?.place.region || findNearestPlace(pt.lat, pt.lng, undefined, 60)?.place.region || '';

    let name = explicitName;
    if (!name && nearest) {
      const base = nearest.place.name;
      const seen = (usedNames.get(base) ?? 0) + 1;
      usedNames.set(base, seen);
      name = seen === 1 ? base : `${base} #${seen}`;
    }
    if (!name) {
      name = `轨迹站点 ${idx + 1}`;
    }

    return {
      name,
      region: regionFallback,
      lat: roundCoord(pt.lat),
      lng: roundCoord(pt.lng),
      date: extractDayFromRaw(null, pt.timeMs),
      note: '',
    };
  });
}

function parseGpx(rawXml: string, filename?: string): ImportedRouteDraft {
  const xml = stripXmlComments(rawXml);

  const metadataRaw = extractFirstTagRaw(xml, 'metadata') ?? '';
  const metadataName = decodeXmlText(extractFirstTagRaw(metadataRaw, 'name') ?? '');
  const metadataDesc = decodeXmlNote(extractFirstTagRaw(metadataRaw, 'desc') ?? '');

  const trkRaw = extractFirstTagRaw(xml, 'trk') ?? '';
  const trkHeader = trkRaw.replace(/<(?:[\w.-]+:)?trkseg\b[\s\S]*$/i, '');
  const trkName = decodeXmlText(extractFirstTagRaw(trkHeader, 'name') ?? '');
  const trkDesc = decodeXmlNote(extractFirstTagRaw(trkHeader, 'desc') ?? '');

  const rteRaw = extractFirstTagRaw(xml, 'rte') ?? '';
  const rteHeader = rteRaw.replace(/<(?:[\w.-]+:)?rtept\b[\s\S]*$/i, '');
  const rteName = decodeXmlText(extractFirstTagRaw(rteHeader, 'name') ?? '');

  const title = metadataName || trkName || rteName || baseFilename(filename) || '导入的 GPX 旅程';
  const subtitle = metadataDesc || trkDesc || '';

  const parsePointElement = (el: XmlElementMatch) => {
    const lat = parseOptionalNumber(getXmlAttr(el.attrs, 'lat'));
    const lng = parseOptionalNumber(getXmlAttr(el.attrs, 'lon'));
    if (lat === null || lng === null || !isValidLatLng(lat, lng)) return null;
    const rawTime = extractFirstTagRaw(el.body, 'time');
    const timeMs = parseTimeMsFromRaw(rawTime ? decodeXmlText(rawTime) : null);
    const ele = parseOptionalNumber(extractFirstTagRaw(el.body, 'ele'));
    const name = decodeXmlText(extractFirstTagRaw(el.body, 'name') ?? '');
    const desc = decodeXmlNote(
      extractFirstTagRaw(el.body, 'desc') ?? extractFirstTagRaw(el.body, 'cmt') ?? '',
    );
    return {
      lat: roundCoord(lat),
      lng: roundCoord(lng),
      timeMs,
      ele,
      name,
      desc,
      date: extractDayFromRaw(rawTime ? decodeXmlText(rawTime) : null, timeMs),
    };
  };

  const wpts = matchXmlElements(xml, 'wpt')
    .map(parsePointElement)
    .filter((pt): pt is NonNullable<typeof pt> => pt !== null);

  const trkpts = matchXmlElements(xml, 'trkpt')
    .map(parsePointElement)
    .filter((pt): pt is NonNullable<typeof pt> => pt !== null);

  const rtepts = matchXmlElements(xml, 'rtept')
    .map(parsePointElement)
    .filter((pt): pt is NonNullable<typeof pt> => pt !== null);

  const rawTrackSource = trkpts.length > 0 ? trkpts : rtepts.length > 0 ? rtepts : wpts;
  const trackPoints: TrackPoint[] = rawTrackSource.map((pt) => ({
    lat: pt.lat,
    lng: pt.lng,
    timeMs: pt.timeMs,
    ...(pt.ele !== null ? { ele: pt.ele } : {}),
    ...(pt.name ? { name: pt.name } : {}),
  }));

  let stops: ImportedStopDraft[] = [];
  if (wpts.length > 0) {
    stops = wpts.map((pt, idx) => {
      const nearestRegion = findNearestPlace(pt.lat, pt.lng, undefined, 60)?.place.region ?? '';
      return {
        name: pt.name || `路标站点 ${idx + 1}`,
        region: nearestRegion,
        lat: pt.lat,
        lng: pt.lng,
        date: pt.date,
        note: pt.desc,
      };
    });
  } else {
    stops = sampleTrackPointsToStops(trackPoints);
  }

  if (stops.length === 0 && trackPoints.length === 0) {
    throw new Error('GPX 文件中未找到有效的经纬度坐标');
  }

  return {
    format: 'gpx',
    title,
    subtitle,
    stops,
    trackPoints,
  };
}

function parseGeoJsonCoord(coord: unknown): { lat: number; lng: number; ele: number | null } | null {
  if (!Array.isArray(coord) || coord.length < 2) return null;
  const lng = parseStrictFiniteNumber(coord[0]);
  const lat = parseStrictFiniteNumber(coord[1]);
  if (lat === null || lng === null || !isValidLatLng(lat, lng)) return null;
  const ele = coord.length >= 3 ? parseStrictFiniteNumber(coord[2]) : null;
  return { lat: roundCoord(lat), lng: roundCoord(lng), ele };
}

function parseGeoJson(rawText: string, filename?: string): ImportedRouteDraft {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('GeoJSON 文件解析失败，请确认 JSON 格式正确');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('无效的 GeoJSON 结构');
  }

  const root = parsed as Record<string, unknown>;
  const rootType = String(root.type || '');

  let features: Array<{ properties: Record<string, unknown>; geometry: Record<string, unknown> }> = [];
  if (rootType === 'FeatureCollection' && Array.isArray(root.features)) {
    features = root.features
      .filter((f): f is Record<string, unknown> => Boolean(f && typeof f === 'object'))
      .map((f) => ({
        properties:
          f.properties && typeof f.properties === 'object' && !Array.isArray(f.properties)
            ? (f.properties as Record<string, unknown>)
            : {},
        geometry:
          f.geometry && typeof f.geometry === 'object' && !Array.isArray(f.geometry)
            ? (f.geometry as Record<string, unknown>)
            : {},
      }));
  } else if (rootType === 'Feature' && root.geometry && typeof root.geometry === 'object') {
    features = [
      {
        properties:
          root.properties && typeof root.properties === 'object' && !Array.isArray(root.properties)
            ? (root.properties as Record<string, unknown>)
            : {},
        geometry: root.geometry as Record<string, unknown>,
      },
    ];
  } else if (
    ['Point', 'MultiPoint', 'LineString', 'MultiLineString', 'GeometryCollection'].includes(rootType)
  ) {
    features = [{ properties: {}, geometry: root }];
  } else {
    throw new Error('不支持的 GeoJSON 类型，需为 FeatureCollection、Feature 或点线几何体');
  }

  const stops: ImportedStopDraft[] = [];
  const lineTrackPoints: TrackPoint[] = [];
  const pointTrackPoints: TrackPoint[] = [];
  let routeTitle = typeof root.name === 'string' ? root.name.trim() : typeof root.title === 'string' ? root.title.trim() : '';
  let routeSubtitle =
    typeof root.subtitle === 'string'
      ? root.subtitle.trim()
      : typeof root.description === 'string'
        ? root.description.trim()
        : '';

  const readString = (obj: Record<string, unknown>, ...keys: string[]): string => {
    for (const key of keys) {
      const val = obj[key];
      if (typeof val === 'string' && val.trim()) return val.trim();
    }
    return '';
  };

  const processGeometry = (
    geometry: Record<string, unknown>,
    props: Record<string, unknown>,
  ): void => {
    const gType = String(geometry.type || '');
    if (gType === 'GeometryCollection' && Array.isArray(geometry.geometries)) {
      for (const child of geometry.geometries) {
        if (child && typeof child === 'object') {
          processGeometry(child as Record<string, unknown>, props);
        }
      }
      return;
    }

    if (gType === 'Point') {
      const pt = parseGeoJsonCoord(geometry.coordinates);
      if (!pt) return;
      const rawTime = props.time ?? props.timestamp ?? props.takenAt ?? props.date;
      const timeMs = parseTimeMsFromRaw(rawTime);
      const day = extractDayFromRaw(props.date ?? rawTime, timeMs);
      const name = readString(props, 'name', 'title', 'label') || `站点 ${stops.length + 1}`;
      const region =
        readString(props, 'region', 'city', 'province') ||
        (findNearestPlace(pt.lat, pt.lng, undefined, 60)?.place.region ?? '');
      const note = readString(props, 'note', 'description', 'desc');
      stops.push({ name, region, lat: pt.lat, lng: pt.lng, date: day, note });
      pointTrackPoints.push({
        lat: pt.lat,
        lng: pt.lng,
        timeMs,
        ...(pt.ele !== null ? { ele: pt.ele } : {}),
        name,
      });
      return;
    }

    if (gType === 'MultiPoint' && Array.isArray(geometry.coordinates)) {
      const baseName = readString(props, 'name', 'title');
      const rawTime = props.time ?? props.timestamp ?? props.date;
      const timeMs = parseTimeMsFromRaw(rawTime);
      const day = extractDayFromRaw(props.date ?? rawTime, timeMs);
      const region = readString(props, 'region');
      const note = readString(props, 'note', 'description', 'desc');
      for (let i = 0; i < geometry.coordinates.length; i += 1) {
        const pt = parseGeoJsonCoord(geometry.coordinates[i]);
        if (!pt) continue;
        const name = baseName ? `${baseName} ${i + 1}` : `站点 ${stops.length + 1}`;
        stops.push({
          name,
          region: region || (findNearestPlace(pt.lat, pt.lng, undefined, 60)?.place.region ?? ''),
          lat: pt.lat,
          lng: pt.lng,
          date: day,
          note,
        });
        pointTrackPoints.push({
          lat: pt.lat,
          lng: pt.lng,
          timeMs,
          ...(pt.ele !== null ? { ele: pt.ele } : {}),
          name,
        });
      }
      return;
    }

    if (gType === 'LineString' && Array.isArray(geometry.coordinates)) {
      if (!routeTitle) routeTitle = readString(props, 'title', 'name');
      if (!routeSubtitle) routeSubtitle = readString(props, 'subtitle', 'description', 'desc');
      const coordTimes = Array.isArray(props.coordTimes)
        ? props.coordTimes
        : Array.isArray(props.times)
          ? props.times
          : null;
      for (let i = 0; i < geometry.coordinates.length; i += 1) {
        const pt = parseGeoJsonCoord(geometry.coordinates[i]);
        if (!pt) continue;
        const timeMs = coordTimes ? parseTimeMsFromRaw(coordTimes[i]) : null;
        lineTrackPoints.push({
          lat: pt.lat,
          lng: pt.lng,
          timeMs,
          ...(pt.ele !== null ? { ele: pt.ele } : {}),
        });
      }
      return;
    }

    if (gType === 'MultiLineString' && Array.isArray(geometry.coordinates)) {
      if (!routeTitle) routeTitle = readString(props, 'title', 'name');
      if (!routeSubtitle) routeSubtitle = readString(props, 'subtitle', 'description', 'desc');
      for (const segment of geometry.coordinates) {
        if (!Array.isArray(segment)) continue;
        for (const coord of segment) {
          const pt = parseGeoJsonCoord(coord);
          if (!pt) continue;
          lineTrackPoints.push({
            lat: pt.lat,
            lng: pt.lng,
            timeMs: null,
            ...(pt.ele !== null ? { ele: pt.ele } : {}),
          });
        }
      }
    }
  };

  for (const feature of features) {
    processGeometry(feature.geometry, feature.properties);
  }

  const trackPoints = lineTrackPoints.length > 0 ? lineTrackPoints : pointTrackPoints;
  const finalStops = stops.length > 0 ? stops : sampleTrackPointsToStops(trackPoints);

  if (finalStops.length === 0 && trackPoints.length === 0) {
    throw new Error('GeoJSON 文件中未找到有效的地理坐标');
  }

  return {
    format: 'geojson',
    title: routeTitle || baseFilename(filename) || '导入的 GeoJSON 旅程',
    subtitle: routeSubtitle,
    stops: finalStops,
    trackPoints,
  };
}

function parseKmlCoordinatesList(raw: string): Array<{ lat: number; lng: number; ele: number | null }> {
  const cleaned = decodeXmlEntities(raw).trim();
  if (!cleaned) return [];
  const results: Array<{ lat: number; lng: number; ele: number | null }> = [];
  const tokens = cleaned.split(/\s+/);
  for (const token of tokens) {
    const parts = token.split(',');
    if (parts.length < 2) continue;
    const lng = parseOptionalNumber(parts[0]);
    const lat = parseOptionalNumber(parts[1]);
    if (lat === null || lng === null || !isValidLatLng(lat, lng)) continue;
    const ele = parts.length >= 3 ? parseOptionalNumber(parts[2]) : null;
    results.push({ lat: roundCoord(lat), lng: roundCoord(lng), ele });
  }
  return results;
}

function parseKml(rawXml: string, filename?: string): ImportedRouteDraft {
  const xml = stripXmlComments(rawXml);
  const docBody = extractFirstTagRaw(xml, 'Document') ?? xml;
  const docHeader = docBody.replace(/<(?:[\w.-]+:)?Placemark\b[\s\S]*?<\/(?:[\w.-]+:)?Placemark\s*>/gi, '');

  const title =
    decodeXmlText(extractFirstTagRaw(docHeader, 'name') ?? '') ||
    baseFilename(filename) ||
    '导入的 KML 旅程';
  const subtitle = decodeXmlNote(extractFirstTagRaw(docHeader, 'description') ?? '');

  const placemarks = matchXmlElements(xml, 'Placemark');
  const stops: ImportedStopDraft[] = [];
  const lineTrackPoints: TrackPoint[] = [];
  const pointTrackPoints: TrackPoint[] = [];

  for (const pm of placemarks) {
    const pmName = decodeXmlText(extractFirstTagRaw(pm.body, 'name') ?? '');
    const pmDesc = decodeXmlNote(extractFirstTagRaw(pm.body, 'description') ?? '');
    const rawWhen =
      extractFirstTagRaw(pm.body, 'when') ?? extractFirstTagRaw(pm.body, 'begin') ?? null;
    const pmTimeMs = parseTimeMsFromRaw(rawWhen ? decodeXmlText(rawWhen) : null);
    const pmDate = extractDayFromRaw(rawWhen ? decodeXmlText(rawWhen) : null, pmTimeMs);

    const points = matchXmlElements(pm.body, 'Point');
    for (const pointEl of points) {
      const coordsRaw = extractFirstTagRaw(pointEl.body, 'coordinates') ?? '';
      const parsed = parseKmlCoordinatesList(coordsRaw);
      const first = parsed[0];
      if (!first) continue;
      const stopName = pmName || `地标 ${stops.length + 1}`;
      stops.push({
        name: stopName,
        region: findNearestPlace(first.lat, first.lng, undefined, 60)?.place.region ?? '',
        lat: first.lat,
        lng: first.lng,
        date: pmDate,
        note: pmDesc,
      });
      pointTrackPoints.push({
        lat: first.lat,
        lng: first.lng,
        timeMs: pmTimeMs,
        ...(first.ele !== null ? { ele: first.ele } : {}),
        name: stopName,
      });
    }

    const lineStrings = matchXmlElements(pm.body, 'LineString');
    for (const lsEl of lineStrings) {
      const coordsRaw = extractFirstTagRaw(lsEl.body, 'coordinates') ?? '';
      for (const pt of parseKmlCoordinatesList(coordsRaw)) {
        lineTrackPoints.push({
          lat: pt.lat,
          lng: pt.lng,
          timeMs: pmTimeMs,
          ...(pt.ele !== null ? { ele: pt.ele } : {}),
        });
      }
    }

    const gxTracks = matchXmlElements(pm.body, 'Track');
    for (const trackEl of gxTracks) {
      const whenEls = matchXmlElements(trackEl.body, 'when');
      const coordEls = matchXmlElements(trackEl.body, 'coord');
      const count = coordEls.length;
      for (let i = 0; i < count; i += 1) {
        const parts = decodeXmlText(coordEls[i]!.body).split(/\s+/);
        if (parts.length < 2) continue;
        const lng = parseOptionalNumber(parts[0]);
        const lat = parseOptionalNumber(parts[1]);
        if (lat === null || lng === null || !isValidLatLng(lat, lng)) continue;
        const ele = parts.length >= 3 ? parseOptionalNumber(parts[2]) : null;
        const whenText = whenEls[i] ? decodeXmlText(whenEls[i]!.body) : null;
        lineTrackPoints.push({
          lat: roundCoord(lat),
          lng: roundCoord(lng),
          timeMs: parseTimeMsFromRaw(whenText),
          ...(ele !== null ? { ele } : {}),
        });
      }
    }
  }

  const trackPoints = lineTrackPoints.length > 0 ? lineTrackPoints : pointTrackPoints;
  const finalStops = stops.length > 0 ? stops : sampleTrackPointsToStops(trackPoints);

  if (finalStops.length === 0 && trackPoints.length === 0) {
    throw new Error('KML 文件中未找到有效的坐标点');
  }

  return {
    format: 'kml',
    title,
    subtitle,
    stops: finalStops,
    trackPoints,
  };
}

/**
 * Pure-JS GPX 1.1 / GeoJSON / KML parser safe for both browsers and Workers/Node environments.
 */
export function parseRouteText(text: string, filename?: string): ImportedRouteDraft {
  const cleaned = text.replace(/^\uFEFF/, '').trim();
  if (!cleaned) {
    throw new Error('路线文件内容为空');
  }

  const lowerName = (filename || '').toLowerCase();
  if (cleaned.startsWith('{') || cleaned.startsWith('[')) {
    return parseGeoJson(cleaned, filename);
  }
  if (/<(?:[\w.-]+:)?gpx\b/i.test(cleaned)) {
    return parseGpx(cleaned, filename);
  }
  if (/<(?:[\w.-]+:)?kml\b/i.test(cleaned) || /<(?:[\w.-]+:)?Placemark\b/i.test(cleaned)) {
    return parseKml(cleaned, filename);
  }
  if (lowerName.endsWith('.geojson') || lowerName.endsWith('.json')) {
    return parseGeoJson(cleaned, filename);
  }
  if (lowerName.endsWith('.gpx')) {
    return parseGpx(cleaned, filename);
  }
  if (lowerName.endsWith('.kml')) {
    return parseKml(cleaned, filename);
  }

  throw new Error('不支持的路线文件格式，请导入 GPX、GeoJSON 或 KML 文件');
}

export async function parseRouteFile(file: File): Promise<ImportedRouteDraft> {
  const text = await file.text();
  return parseRouteText(text, file.name);
}

function findBracketingIndex<T extends { timeMs: number }>(sorted: readonly T[], targetMs: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid]!.timeMs <= targetMs) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/**
 * Matches photos missing coordinates against timed track points by linear interpolation
 * between bracketing points (within `maxGapMinutes`, default 60) or snapping to the nearest point.
 */
export function matchPhotosToTrack(
  items: readonly TimeTaggedGeoItem[],
  trackPoints: readonly TrackPoint[],
  maxGapMinutes = 60,
): Map<string, GeoMatchResult> {
  const matches = new Map<string, GeoMatchResult>();
  if (items.length === 0 || trackPoints.length === 0 || maxGapMinutes < 0) {
    return matches;
  }

  const timedTrack: Array<{ lat: number; lng: number; timeMs: number }> = [];
  for (const pt of trackPoints) {
    if (pt.timeMs !== null && Number.isFinite(pt.timeMs) && isValidLatLng(pt.lat, pt.lng)) {
      timedTrack.push({ lat: pt.lat, lng: pt.lng, timeMs: pt.timeMs });
    }
  }
  if (timedTrack.length === 0) return matches;

  timedTrack.sort((a, b) => a.timeMs - b.timeMs);
  const maxGapMs = maxGapMinutes * 60_000;

  for (const item of items) {
    if (isValidLatLng(item.lat, item.lng)) continue;
    const itemMs = parsePhotoTimeMs(item.takenAt);
    if (itemMs === null) continue;

    const afterIdx = findBracketingIndex(timedTrack, itemMs);
    const before = afterIdx > 0 ? timedTrack[afterIdx - 1]! : null;
    const after = afterIdx < timedTrack.length ? timedTrack[afterIdx]! : null;

    if (before && before.timeMs === itemMs) {
      matches.set(item.id, {
        id: item.id,
        lat: roundCoord(before.lat),
        lng: roundCoord(before.lng),
        matchedDeltaMinutes: 0,
        source: 'track',
      });
      continue;
    }

    if (
      before &&
      after &&
      after.timeMs > before.timeMs &&
      itemMs - before.timeMs <= maxGapMs &&
      after.timeMs - itemMs <= maxGapMs
    ) {
      const ratio = (itemMs - before.timeMs) / (after.timeMs - before.timeMs);
      let deltaLng = after.lng - before.lng;
      if (deltaLng > 180) deltaLng -= 360;
      else if (deltaLng < -180) deltaLng += 360;

      const lat = roundCoord(before.lat + (after.lat - before.lat) * ratio);
      const lng = roundCoord(normalizeLng(before.lng + deltaLng * ratio));
      const nearestDeltaMs = Math.min(itemMs - before.timeMs, after.timeMs - itemMs);
      matches.set(item.id, {
        id: item.id,
        lat,
        lng,
        matchedDeltaMinutes: Number((nearestDeltaMs / 60_000).toFixed(2)),
        source: 'track',
      });
      continue;
    }

    const beforeDiff = before ? Math.abs(itemMs - before.timeMs) : Infinity;
    const afterDiff = after ? Math.abs(after.timeMs - itemMs) : Infinity;
    const chosen = beforeDiff <= afterDiff ? before : after;
    const chosenDiff = Math.min(beforeDiff, afterDiff);

    if (chosen && chosenDiff <= maxGapMs) {
      matches.set(item.id, {
        id: item.id,
        lat: roundCoord(chosen.lat),
        lng: roundCoord(chosen.lng),
        matchedDeltaMinutes: Number((chosenDiff / 60_000).toFixed(2)),
        source: 'track',
      });
    }
  }

  return matches;
}

/**
 * Infers coordinates for photos missing GPS from the chronologically closest timed photo
 * in the same batch that already has valid coordinates within `maxGapMinutes` (default 60).
 */
export function inferMissingCoordsFromNeighbors(
  items: readonly TimeTaggedGeoItem[],
  maxGapMinutes = 60,
): Map<string, GeoMatchResult> {
  const matches = new Map<string, GeoMatchResult>();
  if (items.length === 0 || maxGapMinutes < 0) {
    return matches;
  }

  const located: Array<{ lat: number; lng: number; timeMs: number }> = [];
  for (const item of items) {
    if (!hasValidGeoCoords(item)) continue;
    const timeMs = parsePhotoTimeMs(item.takenAt);
    if (timeMs === null) continue;
    located.push({ lat: item.lat, lng: item.lng, timeMs });
  }
  if (located.length === 0) return matches;

  located.sort((a, b) => a.timeMs - b.timeMs);
  const maxGapMs = maxGapMinutes * 60_000;

  for (const item of items) {
    if (isValidLatLng(item.lat, item.lng)) continue;
    const itemMs = parsePhotoTimeMs(item.takenAt);
    if (itemMs === null) continue;

    const afterIdx = findBracketingIndex(located, itemMs);
    const before = afterIdx > 0 ? located[afterIdx - 1]! : null;
    const after = afterIdx < located.length ? located[afterIdx]! : null;

    const beforeDiff = before ? Math.abs(itemMs - before.timeMs) : Infinity;
    const afterDiff = after ? Math.abs(after.timeMs - itemMs) : Infinity;
    const chosen = beforeDiff <= afterDiff ? before : after;
    const chosenDiff = Math.min(beforeDiff, afterDiff);

    if (chosen && chosenDiff <= maxGapMs) {
      matches.set(item.id, {
        id: item.id,
        lat: roundCoord(chosen.lat),
        lng: roundCoord(chosen.lng),
        matchedDeltaMinutes: Number((chosenDiff / 60_000).toFixed(2)),
        source: 'neighbor',
      });
    }
  }

  return matches;
}
