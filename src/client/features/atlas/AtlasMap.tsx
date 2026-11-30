import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FeatureCollection, GeoJsonProperties, Geometry } from 'geojson';
import { Maximize2, Minus, Plus } from 'lucide-react';
import type { Map as MapLibreMap, Marker as MapLibreMarker } from 'maplibre-gl';
import type { Stop } from '../../../shared/types';
import { OFFLINE_WORLD_GEOJSON } from '../../data/offline-world-geojson';
import type { ResolvedScheme } from '../../lib/theme';

type BasemapMode = 'vec' | 'img' | 'ter';

const BASEMAP_LAYERS: Record<BasemapMode, { base: string; label: string; title: string }> = {
  vec: { base: 'vec_w', label: 'cva_w', title: '矢量' },
  img: { base: 'img_w', label: 'cia_w', title: '卫星' },
  ter: { base: 'ter_w', label: 'cta_w', title: '地形' },
};

type AtlasMapProps = {
  stops: Stop[];
  activeStopIndex: number;
  theme: ResolvedScheme;
  onSelectStop: (index: number) => void;
  onManualInteract: () => void;
};

/**
 * Splits Bezier curves across the ±180° antimeridian so trans-Pacific routes
 * wrap along the shorter arc instead of drawing a flat horizontal line.
 */
function buildBezierSegments(a: [number, number], b: [number, number], steps = 24): number[][][] {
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
        // Split cleanly across ±180° boundary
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

function buildRouteCollections(stops: Stop[], activeIndex: number) {
  const validStops = stops.filter(
    (s) => Number.isFinite(s.lat) && Number.isFinite(s.lng) && Math.abs(s.lat) <= 90 && Math.abs(s.lng) <= 180,
  );

  const completedCoords: number[][][] = [];
  const remainingCoords: number[][][] = [];

  for (let i = 0; i < validStops.length - 1; i += 1) {
    const segs = buildBezierSegments(
      [validStops[i]!.lng, validStops[i]!.lat],
      [validStops[i + 1]!.lng, validStops[i + 1]!.lat],
    );
    for (const seg of segs) {
      if (i < activeIndex) completedCoords.push(seg);
      else remainingCoords.push(seg);
    }
  }

  const completedGeo: FeatureCollection<Geometry, GeoJsonProperties> = {
    type: 'FeatureCollection',
    features: completedCoords.map((coordinates) => ({
      type: 'Feature',
      properties: {},
      geometry: { type: 'LineString', coordinates },
    })),
  };

  const remainingGeo: FeatureCollection<Geometry, GeoJsonProperties> = {
    type: 'FeatureCollection',
    features: remainingCoords.map((coordinates) => ({
      type: 'Feature',
      properties: {},
      geometry: { type: 'LineString', coordinates },
    })),
  };

  return { validStops, completedGeo, remainingGeo };
}

function getPalette(theme: ResolvedScheme) {
  if (theme === 'dark') {
    return {
      bg: '#131314',
      land: '#1e1f20',
      landStroke: '#2d3138',
      chinaStroke: '#3f4754',
      graticule: 'rgba(227, 227, 227, 0.06)',
      routeCompleted: '#8ab4f8',
      routeRemaining: 'rgba(138, 180, 248, 0.34)',
      markerActive: '#8ab4f8',
      markerIdle: '#d69f87',
    };
  }
  return {
    bg: '#eef2f7',
    land: '#faf8f4',
    landStroke: '#d5dde7',
    chinaStroke: '#b9c4d3',
    graticule: 'rgba(31, 31, 31, 0.06)',
    routeCompleted: '#1a73e8',
    routeRemaining: 'rgba(26, 115, 232, 0.28)',
    markerActive: '#1a73e8',
    markerIdle: '#9a5b42',
  };
}

type ManagedMarker = {
  marker: MapLibreMarker;
  button: HTMLButtonElement;
  dot: HTMLSpanElement;
  index: number;
};

export default function AtlasMap({
  stops,
  activeStopIndex,
  theme,
  onSelectStop,
  onManualInteract,
}: AtlasMapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markersMapRef = useRef<Map<string, ManagedMarker>>(new Map());
  const [mapReady, setMapReady] = useState(false);
  const [webglFailed, setWebglFailed] = useState(false);
  const [tiandituConfigured, setTiandituConfigured] = useState(false);
  const [basemap, setBasemap] = useState<BasemapMode>('vec');

  const onSelectStopRef = useRef(onSelectStop);
  const onManualInteractRef = useRef(onManualInteract);
  onSelectStopRef.current = onSelectStop;
  onManualInteractRef.current = onManualInteract;

  const { validStops, completedGeo, remainingGeo } = useMemo(
    () => buildRouteCollections(stops, activeStopIndex),
    [stops, activeStopIndex],
  );

  const palette = useMemo(() => getPalette(theme), [theme]);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/atlas/config', { cache: 'no-store' })
      .then((res) => (res.ok ? (res.json() as Promise<{ tiandituConfigured?: boolean }>) : null))
      .then((data) => {
        if (!cancelled && data && typeof data.tiandituConfigured === 'boolean') {
          setTiandituConfigured(data.tiandituConfigured);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let disposed = false;
    let mapInstance: MapLibreMap | null = null;
    let resizeObserver: ResizeObserver | null = null;

    const init = async () => {
      try {
        const [workerMod, maplibreMod] = await Promise.all([
          import('maplibre-gl/dist/maplibre-gl-worker.mjs?url'),
          import('maplibre-gl'),
          import('maplibre-gl/dist/maplibre-gl.css'),
        ]);
        const maplibregl = (
          'default' in maplibreMod && maplibreMod.default ? maplibreMod.default : maplibreMod
        ) as typeof import('maplibre-gl');
        if (typeof maplibregl.setWorkerUrl === 'function' && workerMod.default) {
          maplibregl.setWorkerUrl(workerMod.default);
        }
        if (disposed || !container) return;

        const initialStop = validStops[0];
        const center: [number, number] = initialStop
          ? [initialStop.lng, initialStop.lat]
          : [104.0, 34.0];

        const baseSources: Record<string, unknown> = {
          'offline-world': {
            type: 'geojson',
            data: OFFLINE_WORLD_GEOJSON,
          },
          'route-remaining': {
            type: 'geojson',
            data: remainingGeo,
          },
          'route-completed': {
            type: 'geojson',
            data: completedGeo,
          },
        };

        const baseLayers: Array<Record<string, unknown>> = [
          {
            id: 'bg-ocean',
            type: 'background',
            paint: { 'background-color': palette.bg },
          },
          {
            id: 'offline-land',
            type: 'fill',
            source: 'offline-world',
            filter: ['==', ['get', 'kind'], 'land'],
            paint: {
              'fill-color': palette.land,
              'fill-outline-color': palette.landStroke,
            },
          },
          {
            id: 'offline-graticule',
            type: 'line',
            source: 'offline-world',
            filter: ['==', ['get', 'kind'], 'graticule'],
            paint: {
              'line-color': palette.graticule,
              'line-width': 1,
            },
          },
          {
            id: 'offline-china',
            type: 'line',
            source: 'offline-world',
            filter: ['==', ['get', 'kind'], 'china-outline'],
            paint: {
              'line-color': palette.chinaStroke,
              'line-width': 1.25,
            },
          },
          {
            id: 'route-remaining-line',
            type: 'line',
            source: 'route-remaining',
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: {
              'line-color': palette.routeRemaining,
              'line-width': 2.5,
              'line-dasharray': [2, 2],
            },
          },
          {
            id: 'route-completed-line',
            type: 'line',
            source: 'route-completed',
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: {
              'line-color': palette.routeCompleted,
              'line-width': 3.2,
            },
          },
        ];

        const created = new maplibregl.Map({
          container,
          style: {
            version: 8,
            sources: baseSources as never,
            layers: baseLayers as never,
          },
          center,
          zoom: initialStop ? 4.4 : 3.2,
          pitch: 40,
          bearing: -8,
          attributionControl: false,
        });

        mapInstance = created;
        mapRef.current = created;
        if (typeof ResizeObserver !== 'undefined') {
          resizeObserver = new ResizeObserver(() => {
            if (!disposed) {
              try {
                created.resize();
              } catch {
                /* Ignore resize errors during teardown. */
              }
            }
          });
          resizeObserver.observe(container);
        }

        created.on('load', () => {
          if (disposed) return;
          setMapReady(true);
        });

        created.on('dragstart', () => onManualInteractRef.current());
        created.on('wheel', () => onManualInteractRef.current());
        created.on('error', () => {
          // Non-fatal tile/source error: keep offline GeoJSON contours intact.
        });
      } catch {
        if (!disposed) {
          setWebglFailed(true);
        }
      }
    };

    void init();

    return () => {
      disposed = true;
      resizeObserver?.disconnect();
      resizeObserver = null;
      setMapReady(false);
      for (const entry of markersMapRef.current.values()) entry.marker.remove();
      markersMapRef.current.clear();
      mapInstance?.remove();
      mapRef.current = null;
    };
  }, []);

  // Optional Tianditu raster base + label annotation overlay (Vector / Satellite / Terrain)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !tiandituConfigured) return;

    const spec = BASEMAP_LAYERS[basemap];
    const baseOpacity = basemap === 'img' ? (theme === 'dark' ? 0.72 : 0.92) : theme === 'dark' ? 0.42 : 0.82;
    const labelOpacity = theme === 'dark' ? 0.68 : 0.92;

    try {
      for (const layerId of ['tianditu-label-layer', 'tianditu-base-layer']) {
        if (map.getLayer(layerId)) map.removeLayer(layerId);
      }
      for (const sourceId of ['tianditu-label', 'tianditu-base']) {
        if (map.getSource(sourceId)) map.removeSource(sourceId);
      }

      map.addSource('tianditu-base', {
        type: 'raster',
        tiles: [`/api/atlas/tiles/${spec.base}/{z}/{y}/{x}`],
        tileSize: 256,
      });
      map.addLayer(
        {
          id: 'tianditu-base-layer',
          type: 'raster',
          source: 'tianditu-base',
          paint: { 'raster-opacity': baseOpacity },
        },
        'route-remaining-line',
      );

      map.addSource('tianditu-label', {
        type: 'raster',
        tiles: [`/api/atlas/tiles/${spec.label}/{z}/{y}/{x}`],
        tileSize: 256,
      });
      map.addLayer(
        {
          id: 'tianditu-label-layer',
          type: 'raster',
          source: 'tianditu-label',
          paint: { 'raster-opacity': labelOpacity },
        },
        'route-remaining-line',
      );
    } catch {
      /* Keep offline contours on source failure. */
    }
  }, [basemap, mapReady, tiandituConfigured, theme]);

  // Sync day/night colors cleanly without blanking or remounting map
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    try {
      map.setPaintProperty('bg-ocean', 'background-color', palette.bg);
      map.setPaintProperty('offline-land', 'fill-color', palette.land);
      map.setPaintProperty('offline-land', 'fill-outline-color', palette.landStroke);
      map.setPaintProperty('offline-graticule', 'line-color', palette.graticule);
      map.setPaintProperty('offline-china', 'line-color', palette.chinaStroke);
      map.setPaintProperty('route-remaining-line', 'line-color', palette.routeRemaining);
      map.setPaintProperty('route-completed-line', 'line-color', palette.routeCompleted);
      if (map.getLayer('tianditu-base-layer')) {
        map.setPaintProperty(
          'tianditu-base-layer',
          'raster-opacity',
          basemap === 'img' ? (theme === 'dark' ? 0.72 : 0.92) : theme === 'dark' ? 0.42 : 0.82,
        );
      }
      if (map.getLayer('tianditu-label-layer')) {
        map.setPaintProperty('tianditu-label-layer', 'raster-opacity', theme === 'dark' ? 0.68 : 0.92);
      }
    } catch {
      /* Ignore paint updates during map teardown. */
    }
  }, [basemap, mapReady, palette, theme]);

  // Sync Bezier route sources and REUSE DOM Marker instances across stop changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    let cancelled = false;
    const sync = async () => {
      try {
        const remainingSrc = map.getSource('route-remaining') as { setData?: (d: unknown) => void } | undefined;
        const completedSrc = map.getSource('route-completed') as { setData?: (d: unknown) => void } | undefined;
        remainingSrc?.setData?.(remainingGeo);
        completedSrc?.setData?.(completedGeo);

        const maplibreMod = await import('maplibre-gl');
        const maplibregl = (
          'default' in maplibreMod && maplibreMod.default ? maplibreMod.default : maplibreMod
        ) as typeof import('maplibre-gl');
        if (cancelled) return;

        const existing = markersMapRef.current;
        const activeKeys = new Set<string>();

        stops.forEach((stop, index) => {
          if (
            !Number.isFinite(stop.lat) ||
            !Number.isFinite(stop.lng) ||
            Math.abs(stop.lat) > 90 ||
            Math.abs(stop.lng) > 180
          ) {
            return;
          }
          const key = stop.id || `stop-${index}`;
          activeKeys.add(key);
          const isActive = index === activeStopIndex;
          const borderColor = theme === 'dark' ? '#131314' : '#ffffff';

          let managed = existing.get(key);
          if (!managed) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.dataset.stopMarker = 'true';
            btn.title = stop.name;
            btn.setAttribute('aria-label', `前往站点：${stop.name}`);
            btn.style.width = '36px';
            btn.style.height = '36px';
            btn.style.padding = '0';
            btn.style.border = '0';
            btn.style.background = 'transparent';
            btn.style.display = 'inline-flex';
            btn.style.alignItems = 'center';
            btn.style.justifyContent = 'center';
            btn.style.cursor = 'pointer';

            const dot = document.createElement('span');
            dot.style.borderRadius = '9999px';
            dot.style.transition = 'width 160ms ease, height 160ms ease, background-color 160ms ease';
            btn.appendChild(dot);

            const entry: ManagedMarker = {
              marker: new maplibregl.Marker({ element: btn }).setLngLat([stop.lng, stop.lat]).addTo(map),
              button: btn,
              dot,
              index,
            };
            btn.addEventListener('click', (event) => {
              event.stopPropagation();
              onManualInteractRef.current();
              onSelectStopRef.current(entry.index);
            });
            existing.set(key, entry);
            managed = entry;
          } else {
            managed.index = index;
            managed.button.title = stop.name;
            managed.button.setAttribute('aria-label', `前往站点：${stop.name}`);
            managed.marker.setLngLat([stop.lng, stop.lat]);
          }

          managed.dot.style.width = isActive ? '16px' : '11px';
          managed.dot.style.height = isActive ? '16px' : '11px';
          managed.dot.style.border = `2px solid ${borderColor}`;
          managed.dot.style.backgroundColor = isActive ? palette.markerActive : palette.markerIdle;
          managed.dot.style.boxShadow = isActive ? '0 0 0 4px rgba(26,115,232,0.22)' : 'none';
          managed.button.style.zIndex = isActive ? '5' : '1';
        });

        for (const [key, entry] of existing.entries()) {
          if (!activeKeys.has(key)) {
            entry.marker.remove();
            existing.delete(key);
          }
        }
      } catch {
        /* Ignore marker update failures during teardown. */
      }
    };

    void sync();
    return () => {
      cancelled = true;
    };
  }, [activeStopIndex, completedGeo, mapReady, palette, remainingGeo, stops, theme]);

  const handleFitAll = useCallback(() => {
    const map = mapRef.current;
    if (!map || !mapReady || validStops.length === 0) return;
    onManualInteractRef.current();
    if (validStops.length === 1) {
      map.flyTo({ center: [validStops[0]!.lng, validStops[0]!.lat], zoom: 6, pitch: 25, duration: 700 });
      return;
    }
    let minLng = Infinity;
    let maxLng = -Infinity;
    let minLat = Infinity;
    let maxLat = -Infinity;
    for (const s of validStops) {
      if (s.lng < minLng) minLng = s.lng;
      if (s.lng > maxLng) maxLng = s.lng;
      if (s.lat < minLat) minLat = s.lat;
      if (s.lat > maxLat) maxLat = s.lat;
    }
    try {
      map.fitBounds(
        [
          [minLng, minLat],
          [maxLng, maxLat],
        ],
        { padding: 56, maxZoom: 9, duration: 800 },
      );
    } catch {
      /* Ignore extreme bounds errors */
    }
  }, [mapReady, validStops]);

  // Smooth camera flight to active stop
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const stop = stops[activeStopIndex];
    if (
      !stop ||
      !Number.isFinite(stop.lat) ||
      !Number.isFinite(stop.lng) ||
      Math.abs(stop.lat) > 90 ||
      Math.abs(stop.lng) > 180
    ) {
      return;
    }

    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    try {
      if (reducedMotion) {
        map.jumpTo({ center: [stop.lng, stop.lat], zoom: 5.4, pitch: 40 });
      } else {
        map.flyTo({ center: [stop.lng, stop.lat], zoom: 5.4, pitch: 40, duration: 900 });
      }
    } catch {
      /* Ignore extreme coordinate camera errors. */
    }
  }, [activeStopIndex, mapReady, stops]);

  if (webglFailed) {
    return (
      <div
        role="region"
        aria-label="离线足迹轮廓图"
        className="relative flex h-full min-h-[160px] w-full flex-col items-center justify-center overflow-hidden rounded-[24px] bg-surface p-6 text-center"
      >
        <svg viewBox="0 0 360 180" className="h-auto w-full max-w-[520px] opacity-80" aria-hidden="true">
          <rect width="360" height="180" rx="16" fill={palette.bg} />
          <path d="M120 95 L195 85 L220 55 L265 70 L250 110 L175 120 Z" fill={palette.land} stroke={palette.landStroke} />
          {validStops.map((s, idx) => {
            const x = ((s.lng + 180) / 360) * 360;
            const y = ((90 - s.lat) / 180) * 180;
            return (
              <circle
                key={s.id}
                cx={x}
                cy={y}
                r={idx === activeStopIndex ? 5 : 3.5}
                fill={idx === activeStopIndex ? palette.markerActive : palette.markerIdle}
              />
            );
          })}
        </svg>
        <p className="mt-3 mb-0 text-[13px] text-ink-muted">
          当前环境未启用 WebGL，已切换为离线足迹轮廓。
        </p>
      </div>
    );
  }

  return (
    <div
      role="region"
      aria-label="旅图 2.5D 交互地图"
      className="relative h-full min-h-[160px] w-full overflow-hidden rounded-[24px] bg-surface"
    >
      <div ref={containerRef} className="h-full w-full" />

      {/* Top-right map zoom & fit-all controls */}
      <div className="absolute top-3 right-3 z-10 flex flex-col gap-1.5">
        <button
          type="button"
          onClick={() => {
            onManualInteractRef.current();
            mapRef.current?.zoomIn({ duration: 240 });
          }}
          aria-label="放大地图"
          title="放大地图"
          className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-hairline bg-page/88 text-ink shadow-xs backdrop-blur-md transition-colors hover:bg-surface-hover"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={() => {
            onManualInteractRef.current();
            mapRef.current?.zoomOut({ duration: 240 });
          }}
          aria-label="缩小地图"
          title="缩小地图"
          className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-hairline bg-page/88 text-ink shadow-xs backdrop-blur-md transition-colors hover:bg-surface-hover"
        >
          <Minus className="h-4 w-4" aria-hidden="true" />
        </button>
        {validStops.length > 0 && (
          <button
            type="button"
            onClick={handleFitAll}
            aria-label="俯瞰全程"
            title="俯瞰全程"
            className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-hairline bg-page/88 text-ink shadow-xs backdrop-blur-md transition-colors hover:bg-surface-hover"
          >
            <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
      </div>

      {/* Bottom-left basemap layer switcher (when Tianditu is configured) */}
      {tiandituConfigured && (
        <div
          role="group"
          aria-label="切换地图底图"
          className="absolute bottom-3 left-3 z-10 inline-flex items-center gap-0.5 rounded-full border border-hairline bg-page/88 p-1 backdrop-blur-md"
        >
          {(['vec', 'img', 'ter'] as const).map((mode) => {
            const active = basemap === mode;
            return (
              <button
                key={mode}
                type="button"
                onClick={() => setBasemap(mode)}
                aria-pressed={active}
                className={[
                  'min-h-[26px] rounded-full px-2.5 text-[11.5px] transition-colors',
                  active
                    ? 'bg-cta-bg font-medium text-cta-text'
                    : 'text-ink-muted hover:text-ink',
                ].join(' ')}
              >
                {BASEMAP_LAYERS[mode].title}
              </button>
            );
          })}
        </div>
      )}

      <div className="pointer-events-none absolute right-3 bottom-3 rounded-full bg-page/80 px-3 py-1 text-[11.5px] text-ink-muted backdrop-blur-sm">
        {tiandituConfigured ? `天地图 · ${BASEMAP_LAYERS[basemap].title}注记` : '内置离线矢量轮廓'}
      </div>
    </div>
  );
}
