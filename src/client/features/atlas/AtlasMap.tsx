import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FeatureCollection, GeoJsonProperties, Geometry } from 'geojson';
import {
  Compass,
  Image as ImageIcon,
  Layers,
  Maximize2,
  Minimize2,
  Minus,
  Plus,
} from 'lucide-react';
import type { Map as MapLibreMap, Marker as MapLibreMarker } from 'maplibre-gl';
import type { Journey, Media, Stop } from '../../../shared/types';
import { formatDay } from '../../../shared/dates';
import {
  extractBasemapAnchors,
  loadRichBasemapGeoJson,
  OFFLINE_WORLD_GEOJSON,
  type BasemapPlaceAnchor,
  type VectorBasemapStyle,
} from '../../data/offline-world-geojson';
import { logClientEvent } from '../../lib/logger';
import type { ResolvedScheme } from '../../lib/theme';
import {
  buildBezierSegments,
  computeScaleMetrics,
  formatCoordPair,
  getValidCoordStops,
  isValidCoord,
  resolveMediaThumbUrl,
} from './atlas-geo';
import {
  fetchTiandituRuntimeState,
  getMapErrorSourceId,
  syncTiandituOverlayLayers,
  TIANDITU_LAYERS,
  type TiandituMode,
  type TiandituRuntimeState,
} from './tianditu-tiles';

type AtlasMapProps = {
  stops: Stop[];
  activeStopIndex: number;
  theme: ResolvedScheme;
  onSelectStop: (index: number) => void;
  onManualInteract: () => void;
  allJourneys?: Journey[];
  activeJourneyId?: string;
  overviewMode?: boolean;
  playing?: boolean;
  mediaById?: Record<string, Media>;
  shareToken?: string;
  onSelectJourney?: (journeyId: string) => void;
  mapMode?: 'split' | 'theater';
  onToggleTheater?: () => void;
};

type MapHudState = {
  lng: number;
  lat: number;
  zoom: number;
  bearing: number;
  pitch: number;
};

type ProjectedLabel = {
  name: string;
  x: number;
  y: number;
  role: string;
};

function buildRouteCollections(stops: Stop[], activeIndex: number) {
  const validStops = getValidCoordStops(stops);
  const completedCoords: number[][][] = [];
  const remainingCoords: number[][][] = [];
  const polylinePts: [number, number][] = [];

  for (let i = 0; i < validStops.length - 1; i += 1) {
    const segs = buildBezierSegments(
      [validStops[i]!.lng, validStops[i]!.lat],
      [validStops[i + 1]!.lng, validStops[i + 1]!.lat],
    );
    for (const seg of segs) {
      if (i < activeIndex) completedCoords.push(seg);
      else remainingCoords.push(seg);
      for (const pt of seg) {
        if (polylinePts.length === 0) {
          polylinePts.push([pt[0]!, pt[1]!]);
        } else {
          const prev = polylinePts[polylinePts.length - 1]!;
          if (Math.hypot(pt[0]! - prev[0], pt[1]! - prev[1]) > 0.0005) {
            polylinePts.push([pt[0]!, pt[1]!]);
          }
        }
      }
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

  return { validStops, completedGeo, remainingGeo, polylinePts };
}

function buildOverviewRoutes(
  journeys: Journey[] | undefined,
  activeJourneyId: string | undefined,
  overviewMode: boolean,
): FeatureCollection<Geometry, GeoJsonProperties> {
  if (!journeys || journeys.length === 0) {
    return { type: 'FeatureCollection', features: [] };
  }
  const features: FeatureCollection<Geometry, GeoJsonProperties>['features'] = [];
  for (const journey of journeys) {
    if (!overviewMode && journey.id === activeJourneyId) continue;
    const valid = getValidCoordStops(journey.stops);
    for (let i = 0; i < valid.length - 1; i += 1) {
      const segs = buildBezierSegments([valid[i]!.lng, valid[i]!.lat], [valid[i + 1]!.lng, valid[i + 1]!.lat], 18);
      for (const coordinates of segs) {
        features.push({
          type: 'Feature',
          properties: {
            journeyId: journey.id,
            title: journey.title,
            active: journey.id === activeJourneyId ? 1 : 0,
          },
          geometry: { type: 'LineString', coordinates },
        });
      }
    }
  }
  return { type: 'FeatureCollection', features };
}

function getPalette(theme: ResolvedScheme, vectorStyle: VectorBasemapStyle) {
  if (theme === 'dark') {
    if (vectorStyle === 'relief') {
      return {
        bg: '#0d1117',
        land: '#1c2026',
        landStroke: '#2d3540',
        provinceFill: '#21262d',
        provinceLine: 'rgba(180, 194, 212, 0.12)',
        reliefFill: 'rgba(214, 159, 135, 0.085)',
        riverLine: 'rgba(138, 180, 248, 0.20)',
        borderLine: 'rgba(227, 227, 227, 0.14)',
        chinaStroke: 'rgba(214, 159, 135, 0.42)',
        graticule: 'rgba(227, 227, 227, 0.045)',
        graticuleMajor: 'rgba(227, 227, 227, 0.09)',
        routeCompleted: '#8ab4f8',
        routeCasing: 'rgba(13, 17, 23, 0.85)',
        routeRemaining: 'rgba(138, 180, 248, 0.36)',
        routeOverview: 'rgba(214, 159, 135, 0.48)',
        markerActive: '#8ab4f8',
        markerIdle: '#d69f87',
      };
    }
    return {
      bg: '#111317',
      land: '#1c1f24',
      landStroke: '#2b3038',
      provinceFill: '#1f2329',
      provinceLine: 'rgba(227, 227, 227, 0.09)',
      reliefFill: 'rgba(227, 227, 227, 0.025)',
      riverLine: 'rgba(138, 180, 248, 0.16)',
      borderLine: 'rgba(227, 227, 227, 0.13)',
      chinaStroke: '#4c5767',
      graticule: 'rgba(227, 227, 227, 0.045)',
      graticuleMajor: 'rgba(227, 227, 227, 0.085)',
      routeCompleted: '#8ab4f8',
      routeCasing: 'rgba(17, 19, 23, 0.85)',
      routeRemaining: 'rgba(138, 180, 248, 0.34)',
      routeOverview: 'rgba(138, 180, 248, 0.36)',
      markerActive: '#8ab4f8',
      markerIdle: '#d69f87',
    };
  }

  if (vectorStyle === 'relief') {
    return {
      bg: '#e5ebf2',
      land: '#f5efe4',
      landStroke: '#d5cbb9',
      provinceFill: '#f9f5ec',
      provinceLine: 'rgba(154, 91, 66, 0.14)',
      reliefFill: 'rgba(154, 91, 66, 0.09)',
      riverLine: 'rgba(26, 115, 232, 0.24)',
      borderLine: 'rgba(68, 71, 70, 0.16)',
      chinaStroke: '#a96d54',
      graticule: 'rgba(31, 31, 31, 0.045)',
      graticuleMajor: 'rgba(31, 31, 31, 0.09)',
      routeCompleted: '#1a73e8',
      routeCasing: 'rgba(255, 255, 255, 0.9)',
      routeRemaining: 'rgba(26, 115, 232, 0.30)',
      routeOverview: 'rgba(154, 91, 66, 0.45)',
      markerActive: '#1a73e8',
      markerIdle: '#9a5b42',
    };
  }

  return {
    bg: '#e9eff6',
    land: '#faf8f4',
    landStroke: '#d4dde7',
    provinceFill: '#fcfaf6',
    provinceLine: 'rgba(116, 129, 147, 0.18)',
    reliefFill: 'rgba(154, 91, 66, 0.03)',
    riverLine: 'rgba(114, 158, 212, 0.28)',
    borderLine: 'rgba(92, 104, 122, 0.18)',
    chinaStroke: '#96a5ba',
    graticule: 'rgba(31, 31, 31, 0.045)',
    graticuleMajor: 'rgba(31, 31, 31, 0.085)',
    routeCompleted: '#1a73e8',
    routeCasing: 'rgba(255, 255, 255, 0.92)',
    routeRemaining: 'rgba(26, 115, 232, 0.28)',
    routeOverview: 'rgba(26, 115, 232, 0.34)',
    markerActive: '#1a73e8',
    markerIdle: '#9a5b42',
  };
}

function resolveStopCoverMedia(stop: Stop, mediaById?: Record<string, Media>): Media | undefined {
  if (!mediaById) return undefined;
  for (const id of stop.mediaIds) {
    const m = mediaById[id];
    if (m) return m;
  }
  return undefined;
}

type ManagedMarker = {
  marker: MapLibreMarker;
  button: HTMLAnchorElement;
  inner: HTMLSpanElement;
  index: number;
};

type ManagedOverviewMarker = {
  marker: MapLibreMarker;
  button: HTMLButtonElement;
  journeyId: string;
};

export default function AtlasMap({
  stops,
  activeStopIndex,
  theme,
  onSelectStop,
  onManualInteract,
  allJourneys,
  activeJourneyId,
  overviewMode = false,
  playing = false,
  mediaById,
  shareToken,
  onSelectJourney,
  mapMode = 'split',
  onToggleTheater,
}: AtlasMapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markersMapRef = useRef<Map<string, ManagedMarker>>(new Map());
  const overviewMarkersRef = useRef<Map<string, ManagedOverviewMarker>>(new Map());
  const anchorsRef = useRef<BasemapPlaceAnchor[]>([]);
  const tracerRafRef = useRef<number | null>(null);
  const hudRafRef = useRef<number | null>(null);
  const lastHudSyncRef = useRef<number>(0);
  const tiandituErrTimestampsRef = useRef<number[]>([]);
  const tiandituLastSuccessRef = useRef<number>(0);
  const tiandituModeRef = useRef<TiandituMode | null>(null);
  const tiandituDegradedModeRef = useRef<TiandituMode | null>(null);

  const [mapReady, setMapReady] = useState(false);
  const [webglFailed, setWebglFailed] = useState(false);
  const [tiandituState, setTiandituState] = useState<TiandituRuntimeState>({
    configured: false,
    directToken: null,
  });
  const tiandituConfigured = tiandituState.configured;
  const [vectorStyle, setVectorStyle] = useState<VectorBasemapStyle>('paper');
  const [tiandituMode, setTiandituMode] = useState<TiandituMode | null>(null);
  tiandituModeRef.current = tiandituMode;
  const [tiandituNotice, setTiandituNotice] = useState<string | null>(null);
  const [pinStyle, setPinStyle] = useState<'number' | 'photo'>('number');
  const [is3d, setIs3d] = useState(true);
  const [hoveredStopIndex, setHoveredStopIndex] = useState<number | null>(null);
  const [projectedLabels, setProjectedLabels] = useState<ProjectedLabel[]>([]);
  const [hud, setHud] = useState<MapHudState>({
    lng: 104,
    lat: 34,
    zoom: 4.4,
    bearing: -8,
    pitch: 40,
  });

  const onSelectStopRef = useRef(onSelectStop);
  const onManualInteractRef = useRef(onManualInteract);
  const onSelectJourneyRef = useRef(onSelectJourney);
  onSelectStopRef.current = onSelectStop;
  onManualInteractRef.current = onManualInteract;
  onSelectJourneyRef.current = onSelectJourney;

  const { validStops, completedGeo, remainingGeo, polylinePts } = useMemo(
    () => buildRouteCollections(stops, activeStopIndex),
    [stops, activeStopIndex],
  );

  const overviewGeo = useMemo(
    () => buildOverviewRoutes(allJourneys, activeJourneyId, overviewMode),
    [allJourneys, activeJourneyId, overviewMode],
  );

  const hasAnyPhotos = useMemo(
    () => Boolean(mediaById && stops.some((s) => Boolean(resolveStopCoverMedia(s, mediaById)))),
    [mediaById, stops],
  );

  const effectivePinStyle = pinStyle === 'photo' && hasAnyPhotos ? 'photo' : 'number';
  const palette = useMemo(() => getPalette(theme, vectorStyle), [theme, vectorStyle]);

  const recomputeLabelsAndHud = useCallback((map: MapLibreMap) => {
    const center = map.getCenter();
    const zoom = map.getZoom();
    const bearing = map.getBearing();
    const pitch = map.getPitch();

    setHud({
      lng: Number.isFinite(center.lng) ? center.lng : 104,
      lat: Number.isFinite(center.lat) ? center.lat : 34,
      zoom: Number.isFinite(zoom) ? zoom : 4,
      bearing: Number.isFinite(bearing) ? bearing : 0,
      pitch: Number.isFinite(pitch) ? pitch : 0,
    });

    const anchors = anchorsRef.current;
    if (anchors.length === 0) return;

    const canvas = map.getCanvas();
    const width = canvas.clientWidth || 640;
    const height = canvas.clientHeight || 400;
    const accepted: Array<{ x: number; y: number; name: string; role: string }> = [];

    for (const anchor of anchors) {
      if (zoom + 0.15 < anchor.minZoom) continue;
      try {
        const pt = map.project([anchor.lng, anchor.lat]);
        if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue;
        if (pt.x < 32 || pt.x > width - 32 || pt.y < 32 || pt.y > height - 48) continue;

        const collides = accepted.some(
          (other) => Math.abs(other.x - pt.x) < 62 && Math.abs(other.y - pt.y) < 24,
        );
        if (collides) continue;
        accepted.push({ name: anchor.name, x: Math.round(pt.x), y: Math.round(pt.y), role: anchor.role });
        if (accepted.length >= 14) break;
      } catch {
        /* Ignore projection errors on extreme tilt */
      }
    }
    setProjectedLabels(accepted);
  }, []);

  const scheduleLabelsAndHud = useCallback(
    (map: MapLibreMap, immediate = false) => {
      if (immediate) {
        if (hudRafRef.current !== null) {
          cancelAnimationFrame(hudRafRef.current);
          hudRafRef.current = null;
        }
        lastHudSyncRef.current = performance.now();
        recomputeLabelsAndHud(map);
        return;
      }
      if (hudRafRef.current !== null) return;
      hudRafRef.current = requestAnimationFrame((now) => {
        hudRafRef.current = null;
        if (now - lastHudSyncRef.current < 66) return;
        lastHudSyncRef.current = now;
        recomputeLabelsAndHud(map);
      });
    },
    [recomputeLabelsAndHud],
  );

  useEffect(() => {
    let cancelled = false;
    void fetchTiandituRuntimeState()
      .then((state) => {
        if (!cancelled) setTiandituState(state);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // Dismiss hover preview on Escape
  useEffect(() => {
    if (hoveredStopIndex === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setHoveredStopIndex(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [hoveredStopIndex]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let disposed = false;
    let mapInstance: MapLibreMap | null = null;
    let resizeObserver: ResizeObserver | null = null;

    const init = async () => {
      try {
        const { loadMapLibre } = await import('./maplibre-loader');
        const maplibregl = await loadMapLibre();
        if (disposed || !container) return;

        const initialStop = validStops[0];
        const center: [number, number] = initialStop
          ? [initialStop.lng, Math.max(-84.9, Math.min(84.9, initialStop.lat))]
          : [104.0, 34.0];

        const baseSources: Record<string, unknown> = {
          'offline-world': {
            type: 'geojson',
            data: OFFLINE_WORLD_GEOJSON,
          },
          'overview-routes': {
            type: 'geojson',
            data: overviewGeo,
          },
          'route-remaining': {
            type: 'geojson',
            data: remainingGeo,
          },
          'route-completed': {
            type: 'geojson',
            data: completedGeo,
          },
          'flight-tracer': {
            type: 'geojson',
            data: { type: 'FeatureCollection', features: [] },
          },
        };

        const baseLayers: Array<Record<string, unknown>> = [
          {
            id: 'bg-ocean',
            type: 'background',
            paint: { 'background-color': palette.bg },
          },
          {
            id: 'offline-graticule',
            type: 'line',
            source: 'offline-world',
            filter: ['==', ['get', 'kind'], 'graticule'],
            paint: {
              'line-color': palette.graticule,
              'line-width': 0.85,
            },
          },
          {
            id: 'offline-graticule-major',
            type: 'line',
            source: 'offline-world',
            filter: ['==', ['get', 'kind'], 'graticule-major'],
            paint: {
              'line-color': palette.graticuleMajor,
              'line-width': 1.1,
            },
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
            id: 'offline-relief',
            type: 'fill',
            source: 'offline-world',
            filter: ['==', ['get', 'kind'], 'relief'],
            paint: {
              'fill-color': palette.reliefFill,
            },
          },
          {
            id: 'offline-province',
            type: 'fill',
            source: 'offline-world',
            filter: ['==', ['get', 'kind'], 'province'],
            paint: {
              'fill-color': palette.provinceFill,
              'fill-outline-color': palette.provinceLine,
            },
          },
          {
            id: 'offline-lakes',
            type: 'fill',
            source: 'offline-world',
            filter: ['==', ['get', 'kind'], 'lake'],
            paint: {
              'fill-color': palette.bg,
            },
          },
          {
            id: 'offline-rivers',
            type: 'line',
            source: 'offline-world',
            filter: ['==', ['get', 'kind'], 'river'],
            paint: {
              'line-color': palette.riverLine,
              'line-width': 0.9,
            },
          },
          {
            id: 'offline-borders',
            type: 'line',
            source: 'offline-world',
            filter: ['==', ['get', 'kind'], 'border'],
            paint: {
              'line-color': palette.borderLine,
              'line-width': 0.85,
              'line-dasharray': [2, 2],
            },
          },
          {
            id: 'offline-china',
            type: 'line',
            source: 'offline-world',
            filter: ['==', ['get', 'kind'], 'china-outline'],
            paint: {
              'line-color': palette.chinaStroke,
              'line-width': 1.35,
            },
          },
          {
            id: 'overview-routes-line',
            type: 'line',
            source: 'overview-routes',
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: {
              'line-color': palette.routeOverview,
              'line-width': 1.9,
              'line-dasharray': [3, 2],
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
            id: 'route-completed-casing',
            type: 'line',
            source: 'route-completed',
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: {
              'line-color': palette.routeCasing,
              'line-width': 6.0,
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
          {
            id: 'flight-tracer-halo',
            type: 'circle',
            source: 'flight-tracer',
            paint: {
              'circle-radius': 8.5,
              'circle-color': palette.routeCompleted,
              'circle-opacity': 0.24,
            },
          },
          {
            id: 'flight-tracer-core',
            type: 'circle',
            source: 'flight-tracer',
            paint: {
              'circle-radius': 4.5,
              'circle-color': palette.routeCompleted,
              'circle-stroke-width': 1.8,
              'circle-stroke-color': palette.routeCasing,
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

        const mapCanvas = created.getCanvas();
        const handleContextLost = (event: Event) => {
          event.preventDefault();
          if (disposed) return;
          logClientEvent('error', 'atlas', 'MapLibre WebGL 上下文丢失，降级为 SVG 路线底图');
          setWebglFailed(true);
        };
        mapCanvas.addEventListener('webglcontextlost', handleContextLost);

        const handleOnline = () => {
          const prevMode = tiandituDegradedModeRef.current;
          if (!disposed && prevMode && !tiandituModeRef.current) {
            tiandituDegradedModeRef.current = null;
            tiandituErrTimestampsRef.current = [];
            setTiandituMode(prevMode);
            setTiandituNotice('网络已恢复，重新尝试加载天地图图层');
          }
        };
        window.addEventListener('online', handleOnline);

        mapInstance = created;
        mapRef.current = created;
        if (typeof ResizeObserver !== 'undefined') {
          resizeObserver = new ResizeObserver(() => {
            if (!disposed) {
              try {
                created.resize();
                scheduleLabelsAndHud(created, true);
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
          scheduleLabelsAndHud(created, true);

          void loadRichBasemapGeoJson().then((rich) => {
            if (disposed || !rich) return;
            anchorsRef.current = extractBasemapAnchors(rich);
            try {
              const src = created.getSource('offline-world') as { setData?: (d: unknown) => void } | undefined;
              src?.setData?.(rich);
              scheduleLabelsAndHud(created, true);
            } catch {
              /* Ignore source upgrade errors if torn down. */
            }
          });
        });

        created.on('move', () => {
          if (!disposed) scheduleLabelsAndHud(created, false);
        });
        created.on('zoom', () => {
          if (!disposed) scheduleLabelsAndHud(created, false);
        });
        created.on('moveend', () => {
          if (!disposed) scheduleLabelsAndHud(created, true);
        });
        created.on('zoomend', () => {
          if (!disposed) scheduleLabelsAndHud(created, true);
        });
        created.on('dragstart', () => onManualInteractRef.current());
        created.on('wheel', () => onManualInteractRef.current());
        created.on('sourcedata', (ev: { sourceId?: string; isSourceLoaded?: boolean }) => {
          if (ev?.sourceId?.startsWith('tianditu-') && ev.isSourceLoaded) {
            tiandituLastSuccessRef.current = Date.now();
            tiandituErrTimestampsRef.current = [];
          }
        });
        created.on('error', (event: unknown) => {
          if (getMapErrorSourceId(event).startsWith('tianditu-')) {
            const now = Date.now();
            const recent = tiandituErrTimestampsRef.current.filter((ts) => now - ts <= 5_000);
            recent.push(now);
            tiandituErrTimestampsRef.current = recent;
            // Require >=6 tile errors within 5s without recent successful loads before tearing down Tianditu overlay
            if (recent.length >= 6 && now - tiandituLastSuccessRef.current > 4_000) {
              const currentMode = tiandituModeRef.current;
              if (currentMode) {
                tiandituDegradedModeRef.current = currentMode;
                tiandituErrTimestampsRef.current = [];
                setTiandituMode(null);
                setTiandituNotice('天地图上游连续异常，已切换回本地矢量底图（联网恢复后将自动重试）');
                logClientEvent('warn', 'atlas', '天地图瓦片 5s 内连续失败 >=6 次，降级本地矢量底图', {
                  meta: { previousMode: currentMode, errorCount: recent.length },
                });
              }
            }
          }
        });

        return () => {
          mapCanvas.removeEventListener('webglcontextlost', handleContextLost);
          window.removeEventListener('online', handleOnline);
        };
      } catch (err) {
        if (!disposed) {
          logClientEvent('error', 'atlas', 'MapLibre 初始化失败，降级为 SVG 路线底图', {
            meta: { reason: err instanceof Error ? err.message.slice(0, 140) : String(err) },
          });
          setWebglFailed(true);
        }
      }
      return undefined;
    };

    let detachListeners: (() => void) | undefined;
    void init().then((cleanup) => {
      if (disposed) {
        cleanup?.();
      } else {
        detachListeners = cleanup;
      }
    });

    return () => {
      disposed = true;
      detachListeners?.();
      if (hudRafRef.current !== null) {
        cancelAnimationFrame(hudRafRef.current);
        hudRafRef.current = null;
      }
      if (tracerRafRef.current !== null) {
        cancelAnimationFrame(tracerRafRef.current);
        tracerRafRef.current = null;
      }
      resizeObserver?.disconnect();
      resizeObserver = null;
      setMapReady(false);
      for (const entry of markersMapRef.current.values()) entry.marker.remove();
      markersMapRef.current.clear();
      for (const entry of overviewMarkersRef.current.values()) entry.marker.remove();
      overviewMarkersRef.current.clear();
      mapInstance?.remove();
      mapRef.current = null;
    };
  }, [scheduleLabelsAndHud]);

  // Optional Tianditu raster overlay (browser-direct when TIANDITU_BROWSER_KEY is set, otherwise proxy fallback)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    try {
      syncTiandituOverlayLayers(map, {
        sourcePrefix: '',
        beforeLayerId: 'overview-routes-line',
        mode: tiandituMode,
        theme,
        configured: tiandituState.configured,
        directToken: tiandituState.directToken,
      });
    } catch {
      /* Keep offline contours cleanly active if tile layers fail. */
    }
  }, [mapReady, tiandituState, tiandituMode, theme]);

  // Sync day/night and paper/relief palette colors cleanly without remounting
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    try {
      map.setPaintProperty('bg-ocean', 'background-color', palette.bg);
      map.setPaintProperty('offline-graticule', 'line-color', palette.graticule);
      map.setPaintProperty('offline-graticule-major', 'line-color', palette.graticuleMajor);
      map.setPaintProperty('offline-land', 'fill-color', palette.land);
      map.setPaintProperty('offline-land', 'fill-outline-color', palette.landStroke);
      map.setPaintProperty('offline-relief', 'fill-color', palette.reliefFill);
      map.setPaintProperty('offline-province', 'fill-color', palette.provinceFill);
      map.setPaintProperty('offline-province', 'fill-outline-color', palette.provinceLine);
      map.setPaintProperty('offline-lakes', 'fill-color', palette.bg);
      map.setPaintProperty('offline-rivers', 'line-color', palette.riverLine);
      map.setPaintProperty('offline-borders', 'line-color', palette.borderLine);
      map.setPaintProperty('offline-china', 'line-color', palette.chinaStroke);
      map.setPaintProperty('overview-routes-line', 'line-color', palette.routeOverview);
      map.setPaintProperty('route-remaining-line', 'line-color', palette.routeRemaining);
      map.setPaintProperty('route-completed-casing', 'line-color', palette.routeCasing);
      map.setPaintProperty('route-completed-line', 'line-color', palette.routeCompleted);
      map.setPaintProperty('flight-tracer-halo', 'circle-color', palette.routeCompleted);
      map.setPaintProperty('flight-tracer-core', 'circle-color', palette.routeCompleted);
      map.setPaintProperty('flight-tracer-core', 'circle-stroke-color', palette.routeCasing);
    } catch {
      /* Ignore paint updates during map teardown. */
    }
  }, [mapReady, palette]);

  // Sync route sources + markers (journey stops + optional global overview pins)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    let cancelled = false;
    const sync = async () => {
      try {
        const overviewSrc = map.getSource('overview-routes') as { setData?: (d: unknown) => void } | undefined;
        const remainingSrc = map.getSource('route-remaining') as { setData?: (d: unknown) => void } | undefined;
        const completedSrc = map.getSource('route-completed') as { setData?: (d: unknown) => void } | undefined;
        overviewSrc?.setData?.(overviewGeo);
        if (overviewMode) {
          remainingSrc?.setData?.({ type: 'FeatureCollection', features: [] });
          completedSrc?.setData?.({ type: 'FeatureCollection', features: [] });
        } else {
          remainingSrc?.setData?.(remainingGeo);
          completedSrc?.setData?.(completedGeo);
        }

        const { loadMapLibre } = await import('./maplibre-loader');
        const maplibregl = await loadMapLibre();
        if (cancelled) return;

        // 1. Active journey stop pins (hidden in overview mode to avoid overlap)
        const existing = markersMapRef.current;
        const activeKeys = new Set<string>();

        if (!overviewMode) {
          stops.forEach((stop, index) => {
            if (!isValidCoord(stop.lat, stop.lng)) return;
            const safeLat = Math.max(-84.9, Math.min(84.9, stop.lat));
            const key = stop.id || `stop-${index}`;
            activeKeys.add(key);
            const isActive = index === activeStopIndex;
            const coverMedia = effectivePinStyle === 'photo' ? resolveStopCoverMedia(stop, mediaById) : undefined;
            const coverSrc = coverMedia ? resolveMediaThumbUrl(coverMedia, shareToken ?? '') : null;

            let managed = existing.get(key);
            if (!managed) {
              const btn = document.createElement('a');
              btn.href = `#stop-${encodeURIComponent(key)}`;
              btn.dataset.stopMarker = 'true';
              btn.title = stop.name;
              btn.setAttribute('aria-label', `标点：${stop.name}`);
              btn.className = 'atlas-stop-pin';
              btn.style.minWidth = '36px';
              btn.style.minHeight = '36px';
              btn.style.padding = '0';
              btn.style.border = '0';
              btn.style.background = 'transparent';
              btn.style.textDecoration = 'none';
              btn.style.display = 'inline-flex';
              btn.style.alignItems = 'center';
              btn.style.justifyContent = 'center';
              btn.style.cursor = 'pointer';

              const inner = document.createElement('span');
              inner.style.display = 'inline-flex';
              inner.style.alignItems = 'center';
              inner.style.justifyContent = 'center';
              inner.style.transition = 'transform 160ms ease, background-color 160ms ease, box-shadow 160ms ease';
              btn.appendChild(inner);

              const entry: ManagedMarker = {
                marker: new maplibregl.Marker({ element: btn }).setLngLat([stop.lng, safeLat]).addTo(map),
                button: btn,
                inner,
                index,
              };
              btn.addEventListener('click', (event) => {
                event.preventDefault();
                event.stopPropagation();
                onManualInteractRef.current();
                onSelectStopRef.current(entry.index);
              });
              btn.addEventListener('mouseenter', () => setHoveredStopIndex(entry.index));
              btn.addEventListener('mouseleave', () =>
                setHoveredStopIndex((curr) => (curr === entry.index ? null : curr)),
              );
              btn.addEventListener('focus', () => setHoveredStopIndex(entry.index));
              btn.addEventListener('blur', () =>
                setHoveredStopIndex((curr) => (curr === entry.index ? null : curr)),
              );
              existing.set(key, entry);
              managed = entry;
            } else {
              managed.index = index;
              managed.button.title = stop.name;
              managed.button.setAttribute('aria-label', `标点：${stop.name}`);
              managed.marker.setLngLat([stop.lng, safeLat]);
            }

            const borderColor = theme === 'dark' ? '#131314' : '#ffffff';
            const inner = managed.inner;

            if (coverSrc) {
              inner.innerHTML = '';
              inner.style.width = 'auto';
              inner.style.height = 'auto';
              inner.style.padding = '2px';
              inner.style.borderRadius = '6px';
              inner.style.backgroundColor = theme === 'dark' ? '#222427' : '#faf8f4';
              inner.style.border = `2px solid ${isActive ? palette.markerActive : borderColor}`;
              inner.style.boxShadow = isActive
                ? '0 4px 14px rgba(26,115,232,0.34)'
                : '0 2px 8px rgba(0,0,0,0.22)';
              const thumb = document.createElement('img');
              thumb.src = coverSrc;
              thumb.alt = stop.name;
              thumb.style.display = 'block';
              thumb.style.width = 'auto';
              thumb.style.height = '22px';
              thumb.style.borderRadius = '3px';
              inner.appendChild(thumb);
            } else {
              inner.innerHTML = '';
              inner.textContent = String(index + 1).padStart(2, '0');
              const size = isActive ? '24px' : '19px';
              inner.style.width = size;
              inner.style.height = size;
              inner.style.padding = '0';
              inner.style.borderRadius = '9999px';
              inner.style.border = `2px solid ${borderColor}`;
              inner.style.backgroundColor = isActive ? palette.markerActive : palette.markerIdle;
              inner.style.color = '#ffffff';
              inner.style.fontSize = isActive ? '10px' : '9px';
              inner.style.fontWeight = '600';
              inner.style.fontFamily = 'var(--font-mono)';
              inner.style.fontVariantNumeric = 'tabular-nums';
              inner.style.boxShadow = isActive ? '0 0 0 4px rgba(26,115,232,0.24)' : 'none';
            }
            managed.button.style.zIndex = isActive ? '6' : '2';
          });
        }

        for (const [key, entry] of existing.entries()) {
          if (!activeKeys.has(key)) {
            entry.marker.remove();
            existing.delete(key);
          }
        }

        // 2. Global overview journey pins (shown when overviewMode === true)
        const existingOverview = overviewMarkersRef.current;
        const activeOverviewKeys = new Set<string>();

        if (overviewMode && allJourneys) {
          for (const journey of allJourneys) {
            const first = getValidCoordStops(journey.stops)[0];
            if (!first) continue;
            const key = journey.id;
            activeOverviewKeys.add(key);
            let managed = existingOverview.get(key);
            if (!managed) {
              const btn = document.createElement('button');
              btn.type = 'button';
              btn.dataset.journeyPin = 'true';
              btn.title = journey.title;
              btn.setAttribute('aria-label', `进入旅程：${journey.title}`);
              btn.style.display = 'inline-flex';
              btn.style.alignItems = 'center';
              btn.style.gap = '6px';
              btn.style.padding = '5px 10px';
              btn.style.borderRadius = '9999px';
              btn.style.fontSize = '11.5px';
              btn.style.fontWeight = '500';
              btn.style.cursor = 'pointer';
              btn.style.boxShadow = '0 4px 12px rgba(0,0,0,0.16)';
              btn.textContent = journey.title;

              btn.addEventListener('click', (event) => {
                event.stopPropagation();
                onManualInteractRef.current();
                onSelectJourneyRef.current?.(journey.id);
              });

              const marker = new maplibregl.Marker({ element: btn })
                .setLngLat([first.lng, Math.max(-84.9, Math.min(84.9, first.lat))])
                .addTo(map);
              managed = { marker, button: btn, journeyId: journey.id };
              existingOverview.set(key, managed);
            } else {
              managed.button.textContent = journey.title;
              managed.button.title = journey.title;
              managed.marker.setLngLat([first.lng, Math.max(-84.9, Math.min(84.9, first.lat))]);
            }

            const isCurr = journey.id === activeJourneyId;
            managed.button.style.backgroundColor = isCurr
              ? palette.markerActive
              : theme === 'dark'
                ? '#1e1f20'
                : '#faf8f4';
            managed.button.style.color = isCurr ? '#ffffff' : theme === 'dark' ? '#e3e3e3' : '#1f1f1f';
            managed.button.style.border = `1px solid ${palette.chinaStroke}`;
          }
        }

        for (const [key, entry] of existingOverview.entries()) {
          if (!activeOverviewKeys.has(key)) {
            entry.marker.remove();
            existingOverview.delete(key);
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
  }, [
    activeJourneyId,
    activeStopIndex,
    allJourneys,
    completedGeo,
    effectivePinStyle,
    mapReady,
    mediaById,
    overviewGeo,
    overviewMode,
    palette,
    remainingGeo,
    shareToken,
    stops,
    theme,
  ]);

  // Animated flight tracer dot along the Bezier route when playing (paused cleanly when hidden/stopped/reduced-motion)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const tracerSrc = map.getSource('flight-tracer') as { setData?: (d: unknown) => void } | undefined;

    const clearTracer = () => {
      tracerSrc?.setData?.({ type: 'FeatureCollection', features: [] });
    };

    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (!playing || overviewMode || polylinePts.length < 2 || reducedMotion) {
      clearTracer();
      return;
    }

    let startTime: number | null = null;
    let lastEmit = 0;
    const cycleMs = Math.max(4200, polylinePts.length * 45);
    const TRACER_MIN_INTERVAL_MS = 33; // Cap GeoJSON Worker serialization to ~30fps on 120Hz/144Hz displays

    const stopTracer = () => {
      if (tracerRafRef.current !== null) {
        cancelAnimationFrame(tracerRafRef.current);
        tracerRafRef.current = null;
      }
    };

    const tick = (now: number) => {
      if (document.hidden) {
        tracerRafRef.current = null;
        return;
      }
      if (startTime === null) startTime = now;
      if (now - lastEmit >= TRACER_MIN_INTERVAL_MS) {
        lastEmit = now;
        const elapsed = Math.max(0, now - startTime);
        const progress = (elapsed % cycleMs) / cycleMs;
        const exactIdx = progress * (polylinePts.length - 1);
        const i0 = Math.max(0, Math.min(polylinePts.length - 1, Math.floor(exactIdx)));
        const i1 = Math.max(0, Math.min(polylinePts.length - 1, i0 + 1));
        const t = exactIdx - i0;
        const p0 = polylinePts[i0];
        const p1 = polylinePts[i1];
        if (p0 && p1) {
          const lng = p0[0] + (p1[0] - p0[0]) * t;
          const lat = p0[1] + (p1[1] - p0[1]) * t;
          try {
            tracerSrc?.setData?.({
              type: 'FeatureCollection',
              features: [
                {
                  type: 'Feature',
                  properties: {},
                  geometry: { type: 'Point', coordinates: [lng, lat] },
                },
              ],
            });
          } catch {
            /* Ignore update errors on teardown */
          }
        }
      }
      tracerRafRef.current = requestAnimationFrame(tick);
    };

    const startTracer = () => {
      if (tracerRafRef.current === null && !document.hidden) {
        tracerRafRef.current = requestAnimationFrame(tick);
      }
    };

    const handleVisibility = () => {
      if (document.hidden) stopTracer();
      else startTracer();
    };
    document.addEventListener('visibilitychange', handleVisibility);
    startTracer();
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      stopTracer();
      clearTracer();
    };
  }, [mapReady, overviewMode, playing, polylinePts]);

  const handleFitAll = useCallback(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const targetStops =
      overviewMode && allJourneys
        ? getValidCoordStops(allJourneys.flatMap((j) => j.stops))
        : validStops;
    if (targetStops.length === 0) return;

    onManualInteractRef.current();
    if (targetStops.length === 1) {
      map.flyTo({
        center: [targetStops[0]!.lng, Math.max(-84.9, Math.min(84.9, targetStops[0]!.lat))],
        zoom: 6,
        pitch: is3d ? 36 : 0,
        duration: 700,
      });
      return;
    }

    let minLng = Infinity;
    let maxLng = -Infinity;
    let minLat = Infinity;
    let maxLat = -Infinity;
    for (const s of targetStops) {
      if (s.lng < minLng) minLng = s.lng;
      if (s.lng > maxLng) maxLng = s.lng;
      if (s.lat < minLat) minLat = s.lat;
      if (s.lat > maxLat) maxLat = s.lat;
    }
    try {
      map.fitBounds(
        [
          [minLng, Math.max(-84.9, minLat)],
          [maxLng, Math.min(84.9, maxLat)],
        ],
        { padding: 64, maxZoom: 9, duration: 800 },
      );
    } catch {
      /* Ignore extreme bounds errors */
    }
  }, [allJourneys, is3d, mapReady, overviewMode, validStops]);

  // Fit bounds automatically when entering global overviewMode; otherwise fly smoothly to active stop
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    if (overviewMode && allJourneys && allJourneys.length > 0) {
      const targetStops = getValidCoordStops(allJourneys.flatMap((j) => j.stops));
      if (targetStops.length >= 2) {
        let minLng = Infinity;
        let maxLng = -Infinity;
        let minLat = Infinity;
        let maxLat = -Infinity;
        for (const s of targetStops) {
          if (s.lng < minLng) minLng = s.lng;
          if (s.lng > maxLng) maxLng = s.lng;
          if (s.lat < minLat) minLat = s.lat;
          if (s.lat > maxLat) maxLat = s.lat;
        }
        try {
          map.fitBounds(
            [
              [minLng, Math.max(-84.9, minLat)],
              [maxLng, Math.min(84.9, maxLat)],
            ],
            { padding: 72, maxZoom: 5.5, pitch: is3d ? 24 : 0, duration: 900 },
          );
        } catch {
          /* Ignore extreme bounds errors */
        }
      }
      return;
    }

    const stop = stops[activeStopIndex];
    if (!stop || !isValidCoord(stop.lat, stop.lng)) return;

    const safeLat = Math.max(-84.9, Math.min(84.9, stop.lat));
    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    try {
      if (reducedMotion) {
        map.jumpTo({ center: [stop.lng, safeLat], zoom: 5.4, pitch: is3d ? 40 : 0 });
      } else {
        map.flyTo({ center: [stop.lng, safeLat], zoom: 5.4, pitch: is3d ? 40 : 0, duration: 900 });
      }
    } catch {
      /* Ignore extreme coordinate camera errors. */
    }
  }, [activeStopIndex, allJourneys, is3d, mapReady, overviewMode, stops]);

  const handleToggle3d = useCallback(() => {
    const map = mapRef.current;
    const next = !is3d;
    setIs3d(next);
    if (!map || !mapReady) return;
    onManualInteractRef.current();
    map.easeTo({ pitch: next ? 42 : 0, duration: 420 });
  }, [is3d, mapReady]);

  const handleResetNorth = useCallback(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    onManualInteractRef.current();
    map.easeTo({ bearing: 0, pitch: is3d ? 40 : 0, duration: 450 });
  }, [is3d, mapReady]);

  const scaleMetrics = useMemo(() => computeScaleMetrics(hud.lat, hud.zoom), [hud.lat, hud.zoom]);
  const hoveredStop = hoveredStopIndex !== null ? stops[hoveredStopIndex] : undefined;
  const hoveredMedia = hoveredStop ? resolveStopCoverMedia(hoveredStop, mediaById) : undefined;
  const hoveredPhotoUrl = hoveredMedia ? resolveMediaThumbUrl(hoveredMedia, shareToken ?? '') : null;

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

      {/* Collision-filtered cartographic place labels rendered with self-hosted Noto Sans SC */}
      {!tiandituMode && projectedLabels.length > 0 && (
        <div className="pointer-events-none absolute inset-0 z-[1] overflow-hidden select-none" aria-hidden="true">
          {projectedLabels.map((lbl) => (
            <span
              key={lbl.name}
              style={{
                left: `${lbl.x}px`,
                top: `${lbl.y}px`,
                transform: 'translate(-50%, -50%)',
              }}
              className={[
                'absolute whitespace-nowrap font-sans tracking-[0.04em]',
                lbl.role === 'peak'
                  ? 'text-[10px] font-medium text-postmark/70'
                  : lbl.role === 'nature'
                    ? 'text-[10px] italic text-accent/65'
                    : 'text-[10.5px] text-ink-muted/70',
              ].join(' ')}
            >
              {lbl.name}
            </span>
          ))}
        </div>
      )}

      {/* Top-right cartographic control stack (wraps to compact 2-row cluster on narrow viewports so 164px expanded mobile maps never clip) */}
      <div className="absolute top-2.5 right-2.5 z-10 flex max-w-[116px] flex-row-reverse flex-wrap gap-1 sm:top-3 sm:right-3 sm:max-w-none sm:flex-col sm:flex-nowrap sm:gap-1.5">
        <button
          type="button"
          onClick={() => {
            onManualInteractRef.current();
            mapRef.current?.zoomIn({ duration: 240 });
          }}
          aria-label="放大地图"
          title="放大地图"
          className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-hairline bg-page/88 text-ink shadow-xs backdrop-blur-md transition-colors hover:bg-surface-hover sm:h-9 sm:w-9"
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
          className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-hairline bg-page/88 text-ink shadow-xs backdrop-blur-md transition-colors hover:bg-surface-hover sm:h-9 sm:w-9"
        >
          <Minus className="h-4 w-4" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={handleToggle3d}
          aria-label={is3d ? '切换为 2D 平面视角' : '切换为 2.5D 立体视角'}
          title={is3d ? '2.5D 俯仰视角' : '2D 平面正射'}
          className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-hairline bg-page/88 text-[10px] font-medium text-ink shadow-xs backdrop-blur-md transition-colors hover:bg-surface-hover sm:h-9 sm:w-9 sm:text-[10.5px]"
        >
          {is3d ? '2.5D' : '2D'}
        </button>
        <button
          type="button"
          onClick={handleResetNorth}
          aria-label="指北回正"
          title="指北回正"
          className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-hairline bg-page/88 text-ink shadow-xs backdrop-blur-md transition-colors hover:bg-surface-hover sm:h-9 sm:w-9"
        >
          <Compass
            className="h-4 w-4 transition-transform duration-150"
            style={{ transform: `rotate(${-hud.bearing}deg)` }}
            aria-hidden="true"
          />
        </button>
        {validStops.length > 0 && (
          <button
            type="button"
            onClick={handleFitAll}
            aria-label="俯瞰全程"
            title="俯瞰全程"
            className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-hairline bg-page/88 text-ink shadow-xs backdrop-blur-md transition-colors hover:bg-surface-hover sm:h-9 sm:w-9"
          >
            <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
        {hasAnyPhotos && !overviewMode && (
          <button
            type="button"
            onClick={() => setPinStyle((prev) => (prev === 'number' ? 'photo' : 'number'))}
            aria-label={effectivePinStyle === 'photo' ? '切换为序号图钉' : '切换为照片图钉'}
            title={effectivePinStyle === 'photo' ? '当前：照片图钉（点切序号）' : '切换为照片图钉'}
            className={[
              'inline-flex h-8 w-8 items-center justify-center rounded-full border shadow-xs backdrop-blur-md transition-colors sm:h-9 sm:w-9',
              effectivePinStyle === 'photo'
                ? 'border-accent/40 bg-cta-bg text-cta-text'
                : 'border-hairline bg-page/88 text-ink hover:bg-surface-hover',
            ].join(' ')}
          >
            <ImageIcon className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
        {onToggleTheater && (
          <button
            type="button"
            onClick={onToggleTheater}
            aria-label={mapMode === 'theater' ? '还原分栏视图' : '切换为全幅地图剧场'}
            title={mapMode === 'theater' ? '还原分栏视图' : '全幅地图剧场'}
            className="hidden h-9 w-9 items-center justify-center rounded-full border border-hairline bg-page/88 text-ink shadow-xs backdrop-blur-md transition-colors hover:bg-surface-hover lg:inline-flex"
          >
            {mapMode === 'theater' ? (
              <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Layers className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
        )}
      </div>

      {/* Hover / keyboard-focus station preview floating card (desktop & larger viewports; Escape-dismissible) */}
      {hoveredStop && !overviewMode && (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none absolute top-3 left-3 z-10 hidden max-w-[240px] items-center gap-2.5 rounded-[16px] border border-hairline bg-page/92 p-2 shadow-sm backdrop-blur-md sm:flex"
        >
          {hoveredPhotoUrl && (
            <div className="shrink-0 rounded-[8px] bg-paper p-1 shadow-2xs">
              <img
                src={hoveredPhotoUrl}
                alt={hoveredStop.name}
                width={hoveredMedia?.width}
                height={hoveredMedia?.height}
                className="block h-[42px] w-auto rounded-[4px]"
              />
            </div>
          )}
          <div className="min-w-0">
            <p className="m-0 truncate text-[12.5px] font-medium text-ink">
              #{String((hoveredStopIndex ?? 0) + 1).padStart(2, '0')} · {hoveredStop.name}
            </p>
            <p className="m-0 mt-0.5 truncate text-[11px] text-ink-muted tabular-nums-mono">
              {hoveredStop.date ? formatDay(hoveredStop.date) : hoveredStop.region || '经停此站'}
            </p>
          </div>
        </div>
      )}

      {/* Bottom-left basemap layer switcher (offline vector paper/relief + optional Tianditu) */}
      <div
        role="group"
        aria-label="切换地图底图"
        className="absolute bottom-3 left-3 z-10 inline-flex flex-wrap items-center gap-0.5 rounded-full border border-hairline bg-page/88 p-1 backdrop-blur-md"
      >
        {(
          [
            { id: 'paper', label: '纸面图' },
            { id: 'relief', label: '山川舆图' },
          ] as const
        ).map((item) => {
          const active = tiandituMode === null && vectorStyle === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setTiandituNotice(null);
                setTiandituMode(null);
                setVectorStyle(item.id);
              }}
              className={[
                'min-h-[26px] rounded-full px-2.5 text-[11.5px] transition-colors',
                active
                  ? 'bg-cta-bg font-medium text-cta-text'
                  : 'text-ink-muted hover:text-ink',
              ].join(' ')}
            >
              {item.label}
            </button>
          );
        })}

        {tiandituConfigured &&
          (['vec', 'img', 'ter'] as const).map((mode) => {
            const active = tiandituMode === mode;
            const shortTitle = TIANDITU_LAYERS[mode].shortTitle;
            return (
              <button
                key={mode}
                type="button"
                onClick={() => {
                  setTiandituNotice(null);
                  setTiandituMode(mode);
                }}
                className={[
                  'min-h-[26px] rounded-full px-2.5 text-[11.5px] transition-colors',
                  active
                    ? 'bg-cta-bg font-medium text-cta-text'
                    : 'text-ink-muted hover:text-ink',
                ].join(' ')}
              >
                {shortTitle}
              </button>
            );
          })}
      </div>

      {/* Temporary fallback notice if Tianditu upstream blocks edge IP */}
      {tiandituNotice && (
        <div
          role="status"
          className="pointer-events-none absolute bottom-12 left-3 z-20 rounded-full border border-hairline bg-page/92 px-3 py-1 text-[11.5px] text-postmark shadow-xs backdrop-blur-md"
        >
          {tiandituNotice}
        </div>
      )}

      {/* Bottom-right scale bar + center coordinate & zoom HUD */}
      <div className="pointer-events-none absolute right-3 bottom-3 z-10 hidden items-center gap-2.5 rounded-full border border-hairline bg-page/88 px-3 py-1 text-[11px] text-ink-muted backdrop-blur-md sm:inline-flex">
        <span className="inline-flex items-center gap-1.5 tabular-nums-mono">
          <span
            aria-hidden="true"
            style={{ width: `${scaleMetrics.widthPx}px` }}
            className="inline-block h-[4px] border-x border-b border-ink-muted/75"
          />
          <span>{scaleMetrics.label}</span>
        </span>
        <span aria-hidden="true" className="text-ink-muted/35">
          |
        </span>
        <span className="tabular-nums-mono">
          {formatCoordPair(hud.lat, hud.lng)} · Z{hud.zoom.toFixed(1)}
        </span>
      </div>
    </div>
  );
}
