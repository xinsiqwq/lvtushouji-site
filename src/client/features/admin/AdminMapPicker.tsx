import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
} from 'react';
import { createPortal } from 'react-dom';
import type { FeatureCollection, GeoJsonProperties, Geometry } from 'geojson';
import { Crosshair, Loader2, MapPin, Minus, Plus, Search, X } from 'lucide-react';
import type { Map as MapLibreMap, Marker as MapLibreMarker } from 'maplibre-gl';
import {
  extractBasemapAnchors,
  loadRichBasemapGeoJson,
  OFFLINE_WORLD_GEOJSON,
  type BasemapPlaceAnchor,
} from '../../data/offline-world-geojson';
import { apiJson } from '../../lib/api';
import { useTheme, type ResolvedScheme } from '../../lib/theme';
import { buildBezierSegments, haversineKm, isValidCoord } from '../atlas/atlas-geo';
import {
  fetchTiandituRuntimeState,
  getMapErrorSourceId,
  syncTiandituOverlayLayers,
  TIANDITU_LAYERS,
  type TiandituMode,
  type TiandituRuntimeState,
} from '../atlas/tianditu-tiles';
import { searchOfflinePlaces, type PlaceCandidate } from './place-gazetteer';

export type ReferenceStopPin = {
  id: string;
  name: string;
  lat: number;
  lng: number;
};

export type AdminMapPickerProps = {
  open: boolean;
  title?: string;
  subtitle?: string;
  confirmLabel?: string;
  initialLat?: number | null;
  initialLng?: number | null;
  defaultPlaceQuery?: string;
  referenceStops?: ReferenceStopPin[];
  onConfirm: (coords: { lat: number; lng: number; placeName?: string; region?: string }) => void;
  onClose: () => void;
};

type SelectedPlaceMeta = {
  name: string;
  region: string;
  lat: number;
  lng: number;
};

const DEFAULT_LAT = 30.2741;
const DEFAULT_LNG = 120.1551;

function normalizePlaceName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[\s·\-_()（）【】[\]]+/g, '')
    .replace(/(特别行政区|自治区|风景区|景区|古镇|古城|市|省|县|区)$/u, '');
}

function isSimilarPlaceName(a: string, b: string): boolean {
  const na = normalizePlaceName(a);
  const nb = normalizePlaceName(b);
  if (!na || !nb) return false;
  return na === nb || na.includes(nb) || nb.includes(na);
}

function mergePlaceCandidates(
  online: readonly PlaceCandidate[],
  offline: readonly PlaceCandidate[],
  limit = 10,
): PlaceCandidate[] {
  const merged: PlaceCandidate[] = [];
  const pushUnique = (candidate: PlaceCandidate) => {
    if (!isValidCoord(candidate.lat, candidate.lng)) return;
    const existingIdx = merged.findIndex(
      (existing) =>
        haversineKm(existing, candidate) < 5 && isSimilarPlaceName(existing.name, candidate.name),
    );
    if (existingIdx >= 0) {
      const existing = merged[existingIdx]!;
      if (!existing.region.trim() && candidate.region.trim()) {
        merged[existingIdx] = { ...existing, region: candidate.region };
      }
      return;
    }
    merged.push(candidate);
  };
  for (const item of online) pushUnique(item);
  for (const item of offline) pushUnique(item);
  return merged.slice(0, limit);
}

function getPickerPalette(theme: ResolvedScheme) {
  if (theme === 'dark') {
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
      graticule: 'rgba(227, 227, 227, 0.05)',
      graticuleMajor: 'rgba(227, 227, 227, 0.09)',
      routeLine: 'rgba(214, 159, 135, 0.55)',
      pin: '#8ab4f8',
      pinStroke: '#131314',
      refPin: '#d69f87',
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
    graticule: 'rgba(31, 31, 31, 0.05)',
    graticuleMajor: 'rgba(31, 31, 31, 0.09)',
    routeLine: 'rgba(154, 91, 66, 0.50)',
    pin: '#1a73e8',
    pinStroke: '#ffffff',
    refPin: '#9a5b42',
  };
}

function clampCoords(lat: number, lng: number): { lat: number; lng: number } {
  const safeLat = Math.max(-90, Math.min(90, Number(lat.toFixed(5))));
  const safeLng = Math.max(-180, Math.min(180, Number(lng.toFixed(5))));
  return { lat: safeLat, lng: safeLng };
}

function buildReferenceGeoJson(stops?: ReferenceStopPin[]): FeatureCollection<Geometry, GeoJsonProperties> {
  if (!stops || stops.length < 2) {
    return { type: 'FeatureCollection', features: [] };
  }
  const valid = stops.filter((s) => isValidCoord(s.lat, s.lng));
  const features: FeatureCollection<Geometry, GeoJsonProperties>['features'] = [];
  for (let i = 0; i < valid.length - 1; i += 1) {
    const segs = buildBezierSegments([valid[i]!.lng, valid[i]!.lat], [valid[i + 1]!.lng, valid[i + 1]!.lat], 16);
    for (const coordinates of segs) {
      features.push({
        type: 'Feature',
        properties: {},
        geometry: { type: 'LineString', coordinates },
      });
    }
  }
  return { type: 'FeatureCollection', features };
}

export function AdminMapPicker({
  open,
  title = '地图选点',
  subtitle,
  confirmLabel = '确认选点',
  initialLat,
  initialLng,
  defaultPlaceQuery,
  referenceStops,
  onConfirm,
  onClose,
}: AdminMapPickerProps) {
  const { resolved: theme } = useTheme();
  const palette = useMemo(() => getPickerPalette(theme), [theme]);

  const hasValidInitial =
    typeof initialLat === 'number' &&
    typeof initialLng === 'number' &&
    Number.isFinite(initialLat) &&
    Number.isFinite(initialLng) &&
    Math.abs(initialLat) <= 90 &&
    Math.abs(initialLng) <= 180;

  const startLat = hasValidInitial ? initialLat : DEFAULT_LAT;
  const startLng = hasValidInitial ? initialLng : DEFAULT_LNG;

  const [picked, setPicked] = useState<{ lat: number; lng: number }>({
    lat: startLat,
    lng: startLng,
  });
  const [latInput, setLatInput] = useState(() => String(Number(startLat.toFixed(5))));
  const [lngInput, setLngInput] = useState(() => String(Number(startLng.toFixed(5))));
  const [mapReady, setMapReady] = useState(false);
  const [webglFailed, setWebglFailed] = useState(false);
  const [tiandituState, setTiandituState] = useState<TiandituRuntimeState>({
    configured: false,
    directToken: null,
  });
  const tiandituConfigured = tiandituState.configured;
  const [tiandituMode, setTiandituMode] = useState<TiandituMode | null>(null);

  const [basemapAnchors, setBasemapAnchors] = useState<BasemapPlaceAnchor[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [onlineResults, setOnlineResults] = useState<PlaceCandidate[]>([]);
  const [searchingOnline, setSearchingOnline] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [activeResultIndex, setActiveResultIndex] = useState(0);
  const [selectedPlace, setSelectedPlace] = useState<SelectedPlaceMeta | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const searchBoxRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markerRef = useRef<MapLibreMarker | null>(null);
  const refMarkersRef = useRef<MapLibreMarker[]>([]);
  const userSwitchedLayerRef = useRef(false);
  const tiandituStateRef = useRef(tiandituState);
  const tiandituModeRef = useRef<TiandituMode | null>(null);
  const dropdownOpenRef = useRef(false);
  const selectedPlaceRef = useRef<SelectedPlaceMeta | null>(null);

  useEffect(() => {
    tiandituStateRef.current = tiandituState;
  }, [tiandituState]);

  useEffect(() => {
    tiandituModeRef.current = tiandituMode;
  }, [tiandituMode]);

  useEffect(() => {
    dropdownOpenRef.current = dropdownOpen;
  }, [dropdownOpen]);

  const validReferenceStops = useMemo(
    () => (referenceStops ?? []).filter((s) => isValidCoord(s.lat, s.lng)),
    [referenceStops],
  );

  const referenceRouteGeo = useMemo(
    () => buildReferenceGeoJson(validReferenceStops),
    [validReferenceStops],
  );

  // Reset session state on open
  useEffect(() => {
    if (!open) return;
    const nextLat = hasValidInitial ? initialLat : DEFAULT_LAT;
    const nextLng = hasValidInitial ? initialLng : DEFAULT_LNG;
    const clamped = clampCoords(nextLat, nextLng);
    setPicked(clamped);
    setLatInput(String(clamped.lat));
    setLngInput(String(clamped.lng));
    setWebglFailed(false);
    const initialQuery = defaultPlaceQuery?.trim() ?? '';
    setSearchQuery(initialQuery);
    setOnlineResults([]);
    setSearchingOnline(false);
    setActiveResultIndex(0);
    setDropdownOpen(Boolean(initialQuery && !hasValidInitial));
    selectedPlaceRef.current = null;
    setSelectedPlace(null);
  }, [open, hasValidInitial, initialLat, initialLng, defaultPlaceQuery]);

  // Escape key handling (close dropdown first if open, otherwise close modal)
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (dropdownOpenRef.current) {
          setDropdownOpen(false);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  // Dismiss search dropdown on outside click
  useEffect(() => {
    if (!open || !dropdownOpen) return;
    const onMouseDown = (event: globalThis.MouseEvent) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(event.target as Node)) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    return () => document.removeEventListener('mousedown', onMouseDown);
  }, [open, dropdownOpen]);

  // Fetch Tianditu runtime state and auto-default to 'vec' when configured
  useEffect(() => {
    if (!open) return;
    userSwitchedLayerRef.current = false;
    if (tiandituStateRef.current.configured) {
      setTiandituMode('vec');
    }
    let cancelled = false;
    void fetchTiandituRuntimeState()
      .then((state) => {
        if (cancelled) return;
        setTiandituState(state);
        if (state.configured && !userSwitchedLayerRef.current) {
          setTiandituMode('vec');
        } else if (!state.configured) {
          setTiandituMode(null);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open]);

  // Load offline basemap place anchors for instant local search
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void loadRichBasemapGeoJson()
      .then((rich) => {
        if (!cancelled && rich) {
          setBasemapAnchors(extractBasemapAnchors(rich));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open]);

  // Instant local gazetteer search
  const offlineResults = useMemo(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed) return [];
    return searchOfflinePlaces(trimmed, basemapAnchors, 8);
  }, [searchQuery, basemapAnchors]);

  // Debounced online geocode query
  useEffect(() => {
    if (!open) return;
    const trimmed = searchQuery.trim().slice(0, 80);
    if (!trimmed) {
      setOnlineResults([]);
      setSearchingOnline(false);
      return;
    }
    if (selectedPlaceRef.current && selectedPlaceRef.current.name === trimmed && !dropdownOpen) {
      setSearchingOnline(false);
      return;
    }

    const controller = new AbortController();
    let active = true;
    setSearchingOnline(true);

    const timer = window.setTimeout(() => {
      void apiJson<{ results?: PlaceCandidate[]; provider?: 'tianditu' | 'offline' }>(
        `/api/atlas/geocode?q=${encodeURIComponent(trimmed)}`,
        { signal: controller.signal },
      )
        .then((res) => {
          if (!active) return;
          const valid = Array.isArray(res?.results)
            ? res.results.filter(
                (item): item is PlaceCandidate =>
                  Boolean(item) &&
                  typeof item.name === 'string' &&
                  isValidCoord(item.lat, item.lng),
              )
            : [];
          setOnlineResults(valid);
        })
        .catch(() => {
          if (!active) return;
          setOnlineResults([]);
        })
        .finally(() => {
          if (active) setSearchingOnline(false);
        });
    }, 280);

    return () => {
      active = false;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, searchQuery, dropdownOpen]);

  const mergedResults = useMemo(
    () => mergePlaceCandidates(onlineResults, offlineResults, 10),
    [onlineResults, offlineResults],
  );

  useEffect(() => {
    setActiveResultIndex(0);
  }, [mergedResults]);

  const handleSelectLayerMode = useCallback((mode: TiandituMode | null) => {
    userSwitchedLayerRef.current = true;
    setTiandituMode(mode);
  }, []);

  const updatePoint = useCallback((lat: number, lng: number) => {
    const next = clampCoords(lat, lng);
    setPicked(next);
    setLatInput(String(next.lat));
    setLngInput(String(next.lng));
    if (selectedPlaceRef.current && haversineKm(selectedPlaceRef.current, next) > 5) {
      selectedPlaceRef.current = null;
      setSelectedPlace(null);
    }
  }, []);

  const snapToReferenceStop = useCallback(
    (refStop: ReferenceStopPin) => {
      const clamped = clampCoords(refStop.lat, refStop.lng);
      const safeLat = Math.max(-84.9, Math.min(84.9, clamped.lat));
      updatePoint(clamped.lat, clamped.lng);
      setDropdownOpen(false);
      markerRef.current?.setLngLat([clamped.lng, safeLat]);
      const map = mapRef.current;
      if (map) {
        const targetZoom = tiandituModeRef.current !== null ? 10 : 7.5;
        map.flyTo({
          center: [clamped.lng, safeLat],
          zoom: Math.max(map.getZoom(), targetZoom),
          duration: 450,
        });
      }
    },
    [updatePoint],
  );

  const selectPlaceCandidate = useCallback((candidate: PlaceCandidate) => {
    const clamped = clampCoords(candidate.lat, candidate.lng);
    const safeLat = Math.max(-84.9, Math.min(84.9, clamped.lat));
    const remembered: SelectedPlaceMeta = {
      name: candidate.name,
      region: candidate.region || '',
      lat: clamped.lat,
      lng: clamped.lng,
    };
    selectedPlaceRef.current = remembered;
    setSelectedPlace(remembered);
    setPicked(clamped);
    setLatInput(String(clamped.lat));
    setLngInput(String(clamped.lng));
    setSearchQuery(candidate.name);
    setDropdownOpen(false);

    markerRef.current?.setLngLat([clamped.lng, safeLat]);
    const map = mapRef.current;
    if (map) {
      const minTargetZoom =
        tiandituModeRef.current !== null || candidate.source === 'tianditu' ? 10.5 : 7.5;
      map.flyTo({
        center: [clamped.lng, safeLat],
        zoom: Math.max(map.getZoom(), minTargetZoom),
        duration: 550,
      });
    }
  }, []);

  const handleSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      if (mergedResults.length > 0) {
        event.preventDefault();
        setDropdownOpen(true);
        setActiveResultIndex((prev) => (dropdownOpen ? (prev + 1) % mergedResults.length : 0));
      }
      return;
    }
    if (event.key === 'ArrowUp') {
      if (mergedResults.length > 0) {
        event.preventDefault();
        setDropdownOpen(true);
        setActiveResultIndex((prev) => (prev - 1 + mergedResults.length) % mergedResults.length);
      }
      return;
    }
    if (event.key === 'Enter') {
      if (mergedResults.length > 0) {
        event.preventDefault();
        const chosen = mergedResults[activeResultIndex] ?? mergedResults[0];
        if (chosen) selectPlaceCandidate(chosen);
      }
    }
  };

  useEffect(() => {
    if (!open) return;
    const container = containerRef.current;
    if (!container) return;

    let disposed = false;
    let mapInstance: MapLibreMap | null = null;
    let markerInstance: MapLibreMarker | null = null;
    let resizeObserver: ResizeObserver | null = null;

    const init = async () => {
      try {
        const { loadMapLibre } = await import('../atlas/maplibre-loader');
        const maplibregl = await loadMapLibre();
        if (disposed || !container) return;

        const safeStartLat = Math.max(-84.9, Math.min(84.9, startLat));

        const created = new maplibregl.Map({
          container,
          style: {
            version: 8,
            sources: {
              'offline-world': {
                type: 'geojson',
                data: OFFLINE_WORLD_GEOJSON,
              },
              'reference-route': {
                type: 'geojson',
                data: referenceRouteGeo,
              },
            } as never,
            layers: [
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
                paint: { 'line-color': palette.graticule, 'line-width': 0.85 },
              },
              {
                id: 'offline-graticule-major',
                type: 'line',
                source: 'offline-world',
                filter: ['==', ['get', 'kind'], 'graticule-major'],
                paint: { 'line-color': palette.graticuleMajor, 'line-width': 1.1 },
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
                paint: { 'fill-color': palette.reliefFill },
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
                paint: { 'fill-color': palette.bg },
              },
              {
                id: 'offline-rivers',
                type: 'line',
                source: 'offline-world',
                filter: ['==', ['get', 'kind'], 'river'],
                paint: { 'line-color': palette.riverLine, 'line-width': 0.9 },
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
                id: 'reference-route-line',
                type: 'line',
                source: 'reference-route',
                layout: { 'line-cap': 'round', 'line-join': 'round' },
                paint: {
                  'line-color': palette.routeLine,
                  'line-width': 2.0,
                  'line-dasharray': [2, 2],
                },
              },
            ] as never,
          },
          center: [startLng, safeStartLat],
          zoom: hasValidInitial ? 6.2 : 3.6,
          attributionControl: false,
        });

        mapInstance = created;
        mapRef.current = created;

        // Reference sibling stop pins (warm ochre dots) — clickable to snap active pin
        if (validReferenceStops.length > 0) {
          validReferenceStops.forEach((refStop, idx) => {
            const dot = document.createElement('button');
            dot.type = 'button';
            dot.title = `点击吸附至参考站点：${idx + 1}. ${refStop.name}`;
            dot.setAttribute('aria-label', `参考站点 ${refStop.name}，点击吸附至此坐标`);
            dot.style.width = '18px';
            dot.style.height = '18px';
            dot.style.borderRadius = '9999px';
            dot.style.backgroundColor = palette.refPin;
            dot.style.border = `2px solid ${palette.pinStroke}`;
            dot.style.color = '#ffffff';
            dot.style.fontSize = '9px';
            dot.style.fontWeight = '600';
            dot.style.display = 'inline-flex';
            dot.style.alignItems = 'center';
            dot.style.justifyContent = 'center';
            dot.style.cursor = 'pointer';
            dot.textContent = String(idx + 1);

            dot.addEventListener('click', (event) => {
              event.stopPropagation();
              snapToReferenceStop(refStop);
            });

            const m = new maplibregl.Marker({ element: dot })
              .setLngLat([refStop.lng, Math.max(-84.9, Math.min(84.9, refStop.lat))])
              .addTo(created);
            refMarkersRef.current.push(m);
          });
        }

        const pinEl = document.createElement('div');
        pinEl.style.width = '18px';
        pinEl.style.height = '18px';
        pinEl.style.borderRadius = '9999px';
        pinEl.style.backgroundColor = palette.pin;
        pinEl.style.border = `2.5px solid ${palette.pinStroke}`;
        pinEl.style.boxShadow = '0 0 0 5px rgba(26,115,232,0.22)';
        pinEl.style.cursor = 'grab';

        const marker = new maplibregl.Marker({ element: pinEl, draggable: true })
          .setLngLat([startLng, safeStartLat])
          .addTo(created);
        markerInstance = marker;
        markerRef.current = marker;

        marker.on('dragend', () => {
          const lngLat = marker.getLngLat();
          updatePoint(lngLat.lat, lngLat.lng);
        });

        created.on('click', (event) => {
          const { lat, lng } = event.lngLat;
          marker.setLngLat([lng, lat]);
          setDropdownOpen(false);
          updatePoint(lat, lng);
        });

        created.on('load', () => {
          if (disposed) return;
          setMapReady(true);
          void loadRichBasemapGeoJson().then((rich) => {
            if (disposed || !rich) return;
            try {
              const src = created.getSource('offline-world') as { setData?: (d: unknown) => void } | undefined;
              src?.setData?.(rich);
            } catch {
              /* Ignore source upgrade errors if torn down. */
            }
          });
        });
        created.on('error', (event: unknown) => {
          if (getMapErrorSourceId(event).startsWith('picker-tianditu-')) {
            userSwitchedLayerRef.current = true;
            setTiandituMode((prev) => (prev ? null : prev));
          }
        });

        if (typeof ResizeObserver !== 'undefined') {
          resizeObserver = new ResizeObserver(() => {
            if (!disposed) {
              try {
                created.resize();
              } catch {
                /* Ignore teardown resize errors. */
              }
            }
          });
          resizeObserver.observe(container);
        }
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
      markerInstance?.remove();
      markerRef.current = null;
      for (const rm of refMarkersRef.current) rm.remove();
      refMarkersRef.current = [];
      mapInstance?.remove();
      mapRef.current = null;
    };
    // Initialize map fresh per open session
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Add Tianditu raster overlay (browser-direct when TIANDITU_BROWSER_KEY is configured, otherwise proxy)
  useEffect(() => {
    const map = mapRef.current;
    if (!open || !map || !mapReady) return;
    try {
      syncTiandituOverlayLayers(map, {
        sourcePrefix: 'picker-',
        beforeLayerId: 'reference-route-line',
        mode: tiandituMode,
        theme,
        configured: tiandituState.configured,
        directToken: tiandituState.directToken,
      });
    } catch {
      /* Fallback gracefully to offline contours. */
    }
  }, [open, mapReady, tiandituState, tiandituMode, theme]);

  // Keep map colors synced on theme switch
  useEffect(() => {
    const map = mapRef.current;
    if (!open || !map || !mapReady) return;
    try {
      map.setPaintProperty('bg-ocean', 'background-color', palette.bg);
      map.setPaintProperty('offline-land', 'fill-color', palette.land);
      map.setPaintProperty('offline-land', 'fill-outline-color', palette.landStroke);
      map.setPaintProperty('offline-province', 'fill-color', palette.provinceFill);
      map.setPaintProperty('offline-province', 'fill-outline-color', palette.provinceLine);
      map.setPaintProperty('offline-lakes', 'fill-color', palette.bg);
      map.setPaintProperty('offline-rivers', 'line-color', palette.riverLine);
      map.setPaintProperty('offline-borders', 'line-color', palette.borderLine);
      map.setPaintProperty('offline-graticule', 'line-color', palette.graticule);
      map.setPaintProperty('offline-graticule-major', 'line-color', palette.graticuleMajor);
      map.setPaintProperty('offline-china', 'line-color', palette.chinaStroke);
      map.setPaintProperty('reference-route-line', 'line-color', palette.routeLine);
    } catch {
      /* Ignore paint updates during teardown. */
    }
  }, [open, mapReady, palette]);

  const applyManualInputs = () => {
    const latTrim = latInput.trim();
    const lngTrim = lngInput.trim();
    if (!latTrim || !lngTrim) return;
    const lat = Number(latTrim);
    const lng = Number(lngTrim);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      return;
    }
    const next = clampCoords(lat, lng);
    updatePoint(next.lat, next.lng);
    const safeLat = Math.max(-84.9, Math.min(84.9, next.lat));
    markerRef.current?.setLngLat([next.lng, safeLat]);
    mapRef.current?.flyTo({
      center: [next.lng, safeLat],
      zoom: Math.max(mapRef.current.getZoom(), 5.5),
      duration: 500,
    });
  };

  const handleFallbackSvgClick = (event: MouseEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const xRatio = (event.clientX - rect.left) / rect.width;
    const yRatio = (event.clientY - rect.top) / rect.height;
    const lng = xRatio * 360 - 180;
    const lat = 90 - yRatio * 180;
    updatePoint(lat, lng);
  };

  if (!open) return null;

  const trimmedQuery = searchQuery.trim();
  const showResultsDropdown = dropdownOpen && Boolean(trimmedQuery);

  const dialog = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[92vh] w-full max-w-[820px] flex-col overflow-hidden rounded-[24px] border border-hairline bg-surface shadow-2xl">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-hairline px-5 py-3.5">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <MapPin className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
              <h3 className="m-0 truncate text-[16px] font-medium text-ink">{title}</h3>
            </div>
            {subtitle && (
              <p className="mt-0.5 mb-0 truncate text-[12px] text-ink-muted">{subtitle}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭地图选点"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-paper text-ink-muted hover:text-ink"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Place-name Search Bar & Quick-Jump Reference Stops */}
        <div
          ref={searchBoxRef}
          className="relative z-20 shrink-0 border-b border-hairline bg-paper/80 px-5 py-2.5"
        >
          <div className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-ink-muted"
              aria-hidden="true"
            />
            <input
              type="text"
              maxLength={80}
              value={searchQuery}
              onFocus={() => {
                if (searchQuery.trim()) setDropdownOpen(true);
              }}
              onChange={(e) => {
                const value = e.target.value;
                setSearchQuery(value);
                setDropdownOpen(Boolean(value.trim()));
              }}
              onKeyDown={handleSearchKeyDown}
              placeholder="搜索城市、景点或地名（支持离线常用地标与天地图）"
              aria-label="搜索城市、景点或地名"
              aria-expanded={showResultsDropdown}
              aria-autocomplete="list"
              className="w-full rounded-full border border-hairline bg-page py-2 pr-14 pl-10 text-[13px] text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
            />
            <div className="absolute top-1/2 right-2.5 flex -translate-y-1/2 items-center gap-1">
              {searchingOnline && (
                <Loader2
                  className="h-3.5 w-3.5 animate-spin text-accent"
                  aria-label="正在搜索在线地标"
                />
              )}
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setOnlineResults([]);
                    setDropdownOpen(false);
                  }}
                  aria-label="清空地名搜索"
                  className="inline-flex h-6 w-6 items-center justify-center rounded-full text-ink-muted hover:bg-surface-hover hover:text-ink"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>

            {showResultsDropdown && (
              <div
                role="listbox"
                aria-label="地名搜索结果"
                className="absolute top-full right-0 left-0 z-30 mt-1.5 max-h-[248px] overflow-y-auto rounded-[16px] border border-hairline-strong bg-page p-1.5 shadow-xl"
              >
                {mergedResults.length === 0 ? (
                  <div className="px-3 py-3 text-center text-[12.5px] text-ink-muted">
                    {searchingOnline
                      ? '正在检索地名坐标…'
                      : '未找到匹配地名，可直接点击地图或输入经纬度定位'}
                  </div>
                ) : (
                  mergedResults.map((item, idx) => {
                    const active = idx === activeResultIndex;
                    return (
                      <button
                        key={`${item.source}-${item.name}-${item.lat.toFixed(4)}-${item.lng.toFixed(4)}-${idx}`}
                        type="button"
                        role="option"
                        aria-selected={active}
                        onMouseEnter={() => setActiveResultIndex(idx)}
                        onClick={() => selectPlaceCandidate(item)}
                        className={[
                          'flex w-full items-center justify-between gap-2 rounded-[10px] px-3 py-2 text-left transition-colors',
                          active ? 'bg-surface-hover text-ink' : 'text-ink hover:bg-surface',
                        ].join(' ')}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <MapPin
                            className={[
                              'h-3.5 w-3.5 shrink-0',
                              item.source === 'tianditu' ? 'text-accent' : 'text-postmark',
                            ].join(' ')}
                            aria-hidden="true"
                          />
                          <div className="min-w-0">
                            <div className="truncate text-[13px] font-medium text-ink">
                              {item.name}
                            </div>
                            {item.region && (
                              <div className="truncate text-[11.5px] text-ink-muted">
                                {item.region}
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          <span className="tabular-nums-mono hidden text-[11px] text-ink-muted sm:inline">
                            {item.lat.toFixed(2)}, {item.lng.toFixed(2)}
                          </span>
                          <span
                            className={[
                              'rounded-full px-2 py-0.5 text-[10.5px] font-medium',
                              item.source === 'tianditu'
                                ? 'bg-accent/12 text-accent'
                                : 'border border-hairline bg-surface text-ink-muted',
                            ].join(' ')}
                          >
                            {item.source === 'tianditu' ? '天地图' : '离线地标'}
                          </span>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            )}
          </div>

          {!trimmedQuery && validReferenceStops.length > 0 && (
            <div className="mt-2 flex items-center gap-1.5 overflow-x-auto pb-0.5">
              <span className="shrink-0 text-[11px] text-ink-muted">参考站点：</span>
              {validReferenceStops.map((refStop, idx) => (
                <button
                  key={refStop.id}
                  type="button"
                  onClick={() => snapToReferenceStop(refStop)}
                  title={`点击吸附至参考站点：${idx + 1}. ${refStop.name}`}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-hairline bg-page px-2.5 py-0.5 text-[11.5px] text-ink transition-colors hover:border-accent/50 hover:bg-surface-hover"
                >
                  <span
                    className="h-2 w-2 shrink-0 rounded-full bg-postmark"
                    aria-hidden="true"
                  />
                  <span className="max-w-[120px] truncate">
                    {idx + 1}. {refStop.name}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Map Canvas / SVG Fallback */}
        <div className="relative h-[340px] w-full bg-paper sm:h-[400px]">
          {webglFailed ? (
            <div className="flex h-full w-full flex-col items-center justify-center p-4">
              <svg
                viewBox="0 0 360 180"
                onClick={handleFallbackSvgClick}
                className="h-auto max-h-[290px] w-full max-w-[600px] cursor-crosshair rounded-[14px] border border-hairline"
                role="img"
                aria-label="点击离线轮廓图选择经纬度"
              >
                <rect width="360" height="180" fill={palette.bg} />
                <path
                  d="M120 95 L195 85 L220 55 L265 70 L250 110 L175 120 Z"
                  fill={palette.land}
                  stroke={palette.landStroke}
                />
                {validReferenceStops.map((rs, idx) => (
                  <circle
                    key={rs.id}
                    cx={((rs.lng + 180) / 360) * 360}
                    cy={((90 - rs.lat) / 180) * 180}
                    r={4}
                    fill={palette.refPin}
                    className="cursor-pointer"
                    onClick={(event) => {
                      event.stopPropagation();
                      updatePoint(rs.lat, rs.lng);
                    }}
                  >
                    <title>{`点击吸附至参考站点：${idx + 1}. ${rs.name}`}</title>
                  </circle>
                ))}
                <circle
                  cx={((picked.lng + 180) / 360) * 360}
                  cy={((90 - picked.lat) / 180) * 180}
                  r={5}
                  fill={palette.pin}
                  stroke={palette.pinStroke}
                  strokeWidth={1.5}
                />
              </svg>
              <p className="mt-2 mb-0 text-[12px] text-ink-muted">
                当前环境未启用 WebGL，可点击轮廓图、使用地名搜索或直接输入经纬度微调。
              </p>
            </div>
          ) : (
            <>
              <div ref={containerRef} className="h-full w-full" />
              <div className="pointer-events-none absolute top-3 left-3 rounded-full bg-page/88 px-3 py-1 text-[11.5px] text-ink-muted backdrop-blur-xs">
                点击地图、拖拽蓝点或点击参考站点定位
              </div>

              <div className="absolute top-3 right-3 z-10 flex flex-col gap-1.5">
                <button
                  type="button"
                  onClick={() => mapRef.current?.zoomIn({ duration: 220 })}
                  aria-label="放大地图"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-hairline bg-page/88 text-ink shadow-xs backdrop-blur-xs hover:bg-surface-hover"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => mapRef.current?.zoomOut({ duration: 220 })}
                  aria-label="缩小地图"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-hairline bg-page/88 text-ink shadow-xs backdrop-blur-xs hover:bg-surface-hover"
                >
                  <Minus className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>

              <div
                role="group"
                aria-label="选点底图切换"
                className="absolute bottom-3 left-3 z-10 inline-flex items-center gap-0.5 rounded-full border border-hairline bg-page/88 p-1 backdrop-blur-xs"
              >
                <button
                  type="button"
                  onClick={() => handleSelectLayerMode(null)}
                  className={[
                    'rounded-full px-2.5 py-0.5 text-[11px]',
                    tiandituMode === null ? 'bg-cta-bg font-medium text-cta-text' : 'text-ink-muted hover:text-ink',
                  ].join(' ')}
                >
                  纸面矢量
                </button>
                {tiandituConfigured &&
                  (['vec', 'img', 'ter'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => handleSelectLayerMode(m)}
                      className={[
                        'rounded-full px-2.5 py-0.5 text-[11px]',
                        tiandituMode === m ? 'bg-cta-bg font-medium text-cta-text' : 'text-ink-muted hover:text-ink',
                      ].join(' ')}
                    >
                      {TIANDITU_LAYERS[m].shortTitle}
                    </button>
                  ))}
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex shrink-0 flex-wrap items-end justify-between gap-3 border-t border-hairline bg-paper px-5 py-3.5">
          <div className="flex flex-wrap items-end gap-2.5">
            <label className="text-[12px] text-ink-muted">
              纬度
              <input
                type="text"
                value={latInput}
                onChange={(e) => setLatInput(e.target.value)}
                onBlur={applyManualInputs}
                className="tabular-nums-mono mt-1 block w-28 rounded-[8px] border border-hairline bg-page px-2.5 py-1.5 text-[12.5px] text-ink"
              />
            </label>
            <label className="text-[12px] text-ink-muted">
              经度
              <input
                type="text"
                value={lngInput}
                onChange={(e) => setLngInput(e.target.value)}
                onBlur={applyManualInputs}
                className="tabular-nums-mono mt-1 block w-28 rounded-[8px] border border-hairline bg-page px-2.5 py-1.5 text-[12.5px] text-ink"
              />
            </label>
            <button
              type="button"
              onClick={applyManualInputs}
              className="inline-flex min-h-[34px] items-center gap-1 rounded-full border border-hairline bg-surface px-3 text-[12px] text-ink hover:bg-surface-hover"
            >
              <Crosshair className="h-3.5 w-3.5" aria-hidden="true" />
              <span>移至坐标</span>
            </button>
            {selectedPlace && (
              <span className="inline-flex min-h-[34px] max-w-[200px] items-center gap-1 rounded-full border border-accent/35 bg-page px-2.5 text-[11.5px] text-accent">
                <MapPin className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span className="truncate">
                  {selectedPlace.name}
                  {selectedPlace.region ? ` · ${selectedPlace.region}` : ''}
                </span>
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[36px] rounded-full border border-hairline bg-surface px-4 text-[13px] text-ink hover:bg-surface-hover"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => {
                const latTrim = latInput.trim();
                const lngTrim = lngInput.trim();
                const lat = latTrim !== '' ? Number(latTrim) : Number.NaN;
                const lng = lngTrim !== '' ? Number(lngTrim) : Number.NaN;
                const finalCoords =
                  Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
                    ? clampCoords(lat, lng)
                    : picked;
                const activePlace =
                  selectedPlace && haversineKm(selectedPlace, finalCoords) <= 5 ? selectedPlace : null;
                onConfirm({
                  lat: finalCoords.lat,
                  lng: finalCoords.lng,
                  ...(activePlace?.name ? { placeName: activePlace.name } : {}),
                  ...(activePlace?.region ? { region: activePlace.region } : {}),
                });
                onClose();
              }}
              className="min-h-[36px] rounded-full bg-cta-bg px-4 text-[13px] font-medium text-cta-text"
            >
              {confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  return typeof document === 'undefined' ? dialog : createPortal(dialog, document.body);
}
