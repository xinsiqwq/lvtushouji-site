import type { Journey, Stop } from '../../../shared/types';

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function validCoordStops(stops: Stop[]): Stop[] {
  return stops.filter(
    (s) =>
      Number.isFinite(s.lat) &&
      Number.isFinite(s.lng) &&
      Math.abs(s.lat) <= 90 &&
      Math.abs(s.lng) <= 180,
  );
}

/**
 * Generates an ISO GPX 1.1 document containing waypoints (<wpt>) and track (<trk>) for a journey.
 */
export function buildJourneyGpx(journey: Journey): string {
  const stops = validCoordStops(journey.stops);
  const created = new Date().toISOString();
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="Lvtushouji Atlas" xmlns="http://www.topografix.com/GPX/1/1">',
    '  <metadata>',
    `    <name>${escapeXml(journey.title || '旅途手记')}</name>`,
    ...(journey.subtitle ? [`    <desc>${escapeXml(journey.subtitle)}</desc>`] : []),
    `    <time>${created}</time>`,
    '  </metadata>',
  ];

  for (const stop of stops) {
    lines.push(`  <wpt lat="${stop.lat.toFixed(6)}" lon="${stop.lng.toFixed(6)}">`);
    lines.push(`    <name>${escapeXml(stop.name)}</name>`);
    if (stop.note) {
      lines.push(`    <desc>${escapeXml(stop.note)}</desc>`);
    }
    if (stop.date) {
      lines.push(`    <time>${escapeXml(stop.date.includes('T') ? stop.date : `${stop.date}T12:00:00Z`)}</time>`);
    }
    lines.push('  </wpt>');
  }

  if (stops.length >= 2) {
    lines.push('  <trk>');
    lines.push(`    <name>${escapeXml(journey.title || '旅途轨迹')}</name>`);
    lines.push('    <trkseg>');
    for (const stop of stops) {
      lines.push(`      <trkpt lat="${stop.lat.toFixed(6)}" lon="${stop.lng.toFixed(6)}">`);
      if (stop.date) {
        lines.push(`        <time>${escapeXml(stop.date.includes('T') ? stop.date : `${stop.date}T12:00:00Z`)}</time>`);
      }
      lines.push('      </trkpt>');
    }
    lines.push('    </trkseg>');
    lines.push('  </trk>');
  }

  lines.push('</gpx>');
  return lines.join('\n');
}

/**
 * Generates a RFC 7946 GeoJSON FeatureCollection with Point features per stop and a LineString route.
 */
export function buildJourneyGeoJson(journey: Journey): string {
  const stops = validCoordStops(journey.stops);
  const features: Array<Record<string, unknown>> = stops.map((stop, idx) => ({
    type: 'Feature',
    properties: {
      index: idx + 1,
      id: stop.id,
      name: stop.name,
      region: stop.region,
      date: stop.date,
      note: stop.note,
    },
    geometry: {
      type: 'Point',
      coordinates: [Number(stop.lng.toFixed(6)), Number(stop.lat.toFixed(6))],
    },
  }));

  if (stops.length >= 2) {
    features.push({
      type: 'Feature',
      properties: {
        kind: 'route',
        journeyId: journey.id,
        title: journey.title,
        subtitle: journey.subtitle,
        startDate: journey.startDate,
        endDate: journey.endDate,
      },
      geometry: {
        type: 'LineString',
        coordinates: stops.map((s) => [Number(s.lng.toFixed(6)), Number(s.lat.toFixed(6))]),
      },
    });
  }

  return JSON.stringify(
    {
      type: 'FeatureCollection',
      name: journey.title,
      features,
    },
    null,
    2,
  );
}

export function downloadTextFile(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
