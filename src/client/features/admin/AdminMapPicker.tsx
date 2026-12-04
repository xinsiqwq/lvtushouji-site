import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import type { FeatureCollection, GeoJsonProperties, Geometry } from 'geojson';
import { Crosshair, MapPin, Minus, Plus, X } from 'lucide-react';
import type { Map as MapLibreMap, Marker as MapLibreMarker } from 'maplibre-gl';
import { loadRichBasemapGeoJson, OFFLINE_WORLD_GEOJSON } from '../../data/offline-world-geojson';
import { useTheme, type ResolvedScheme } from '../../lib/theme';
import { buildBezierSegments, isValidCoord } from '../atlas/atlas-geo';

export type ReferenceStopPin = {
  id: string;
  name: string;
  lat: number;
  lng: number;
};

type AdminMapPickerProps = {
  open: boolean;
  title?: string;
  initialLat?: number | null;
  initialLng?: number | null;
  referenceStops?: ReferenceStopPin[];
  onConfirm: (coords: { lat: number; lng: number }) => void;
  onClose: () => void;
};

type TiandituMode = 'vec' | 'img' | 'ter';

const TIANDITU_LAYERS: Record<TiandituMode, { base: string; label: string; title: string }> = {
  vec: { base: 'vec_w', label: 'cva_w', title: '矢量' },
  img: { base: 'img_w', label: 'cia_w', title: '卫星' },
  ter: { base: 'ter_w', label: 'cta_w', title: '地形' },
};

const DEFAULT_LAT = 30.2741;
const DEFAULT_LNG = 120.1551;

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
  initialLat,
  initialLng,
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
  const [tiandituConfigured, setTiandituConfigured] = useState(false);
  const [tiandituMode, setTiandituMode] = useState<TiandituMode | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markerRef = useRef<MapLibreMarker | null>(null);
  const refMarkersRef = useRef<MapLibreMarker[]>([]);

  const referenceRouteGeo = useMemo(() => buildReferenceGeoJson(referenceStops), [referenceStops]);

  useEffect(() => {
    if (!open) return;
    const nextLat = hasValidInitial ? initialLat : DEFAULT_LAT;
    const nextLng = hasValidInitial ? initialLng : DEFAULT_LNG;
    const clamped = clampCoords(nextLat, nextLng);
    setPicked(clamped);
    setLatInput(String(clamped.lat));
    setLngInput(String(clamped.lng));
    setWebglFailed(false);
  }, [open, hasValidInitial, initialLat, initialLng]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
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
  }, [open]);

  const updatePoint = (lat: number, lng: number) => {
    const next = clampCoords(lat, lng);
    setPicked(next);
    setLatInput(String(next.lat));
    setLngInput(String(next.lng));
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

        // Reference sibling stop pins (warm ochre dots)
        if (referenceStops && referenceStops.length > 0) {
          referenceStops.forEach((refStop, idx) => {
            if (!isValidCoord(refStop.lat, refStop.lng)) return;
            const dot = document.createElement('button');
            dot.type = 'button';
            dot.title = `${idx + 1}. ${refStop.name}`;
            dot.setAttribute('aria-label', `参考站点 ${refStop.name}`);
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
          const srcId =
            event && typeof event === 'object' && 'sourceId' in event
              ? String((event as { sourceId?: unknown }).sourceId ?? '')
              : '';
          if (srcId.startsWith('picker-tianditu-')) {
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

  // Add Tianditu raster overlay when configured
  useEffect(() => {
    const map = mapRef.current;
    if (!open || !map || !mapReady) return;

    try {
      for (const layerId of ['picker-tianditu-label-layer', 'picker-tianditu-base-layer']) {
        if (map.getLayer(layerId)) map.removeLayer(layerId);
      }
      for (const sourceId of ['picker-tianditu-label', 'picker-tianditu-base']) {
        if (map.getSource(sourceId)) map.removeSource(sourceId);
      }

      if (!tiandituConfigured || !tiandituMode) return;
      const spec = TIANDITU_LAYERS[tiandituMode];
      const baseOpacity = tiandituMode === 'img' ? (theme === 'dark' ? 0.78 : 0.92) : theme === 'dark' ? 0.38 : 0.84;

      map.addSource('picker-tianditu-base', {
        type: 'raster',
        tiles: [`/api/atlas/tiles/${spec.base}/{z}/{y}/{x}`],
        tileSize: 256,
      });
      map.addLayer(
        {
          id: 'picker-tianditu-base-layer',
          type: 'raster',
          source: 'picker-tianditu-base',
          paint: {
            'raster-opacity': baseOpacity,
            'raster-brightness-max': theme === 'dark' ? (tiandituMode === 'img' ? 0.85 : 0.72) : 1,
            'raster-contrast': theme === 'dark' ? 0.14 : 0,
          },
        },
        'reference-route-line',
      );

      map.addSource('picker-tianditu-label', {
        type: 'raster',
        tiles: [`/api/atlas/tiles/${spec.label}/{z}/{y}/{x}`],
        tileSize: 256,
      });
      map.addLayer(
        {
          id: 'picker-tianditu-label-layer',
          type: 'raster',
          source: 'picker-tianditu-label',
          paint: {
            'raster-opacity': theme === 'dark' ? 0.68 : 0.92,
            'raster-brightness-max': theme === 'dark' ? 0.82 : 1,
          },
        },
        'reference-route-line',
      );
    } catch {
      /* Fallback gracefully to offline contours. */
    }
  }, [open, mapReady, tiandituConfigured, tiandituMode, theme]);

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
    const lat = Number(latInput);
    const lng = Number(lngInput);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      return;
    }
    const next = clampCoords(lat, lng);
    setPicked(next);
    markerRef.current?.setLngLat([next.lng, next.lat]);
    mapRef.current?.flyTo({
      center: [next.lng, Math.max(-84.9, Math.min(84.9, next.lat))],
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

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[90vh] w-full max-w-[780px] flex-col overflow-hidden rounded-[24px] border border-hairline bg-surface shadow-2xl">
        <div className="flex items-center justify-between gap-3 border-b border-hairline px-5 py-3.5">
          <div className="flex items-center gap-2">
            <MapPin className="h-4 w-4 text-accent" aria-hidden="true" />
            <h3 className="m-0 text-[16px] font-medium text-ink">{title}</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭地图选点"
            className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-paper text-ink-muted hover:text-ink"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="relative h-[360px] w-full bg-paper sm:h-[420px]">
          {webglFailed ? (
            <div className="flex h-full w-full flex-col items-center justify-center p-4">
              <svg
                viewBox="0 0 360 180"
                onClick={handleFallbackSvgClick}
                className="h-auto max-h-[300px] w-full max-w-[600px] cursor-crosshair rounded-[14px] border border-hairline"
                role="img"
                aria-label="点击离线轮廓图选择经纬度"
              >
                <rect width="360" height="180" fill={palette.bg} />
                <path
                  d="M120 95 L195 85 L220 55 L265 70 L250 110 L175 120 Z"
                  fill={palette.land}
                  stroke={palette.landStroke}
                />
                {referenceStops?.map((rs) =>
                  isValidCoord(rs.lat, rs.lng) ? (
                    <circle
                      key={rs.id}
                      cx={((rs.lng + 180) / 360) * 360}
                      cy={((90 - rs.lat) / 180) * 180}
                      r={3.5}
                      fill={palette.refPin}
                    />
                  ) : null,
                )}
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
                当前环境未启用 WebGL，可点击轮廓图或直接输入经纬度微调。
              </p>
            </div>
          ) : (
            <>
              <div ref={containerRef} className="h-full w-full" />
              <div className="pointer-events-none absolute top-3 left-3 rounded-full bg-page/88 px-3 py-1 text-[11.5px] text-ink-muted backdrop-blur-xs">
                点击地图或拖拽蓝点定位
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
                  onClick={() => setTiandituMode(null)}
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
                      onClick={() => setTiandituMode(m)}
                      className={[
                        'rounded-full px-2.5 py-0.5 text-[11px]',
                        tiandituMode === m ? 'bg-cta-bg font-medium text-cta-text' : 'text-ink-muted hover:text-ink',
                      ].join(' ')}
                    >
                      {TIANDITU_LAYERS[m].title}
                    </button>
                  ))}
              </div>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-end justify-between gap-3 border-t border-hairline bg-paper px-5 py-4">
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
                const lat = Number(latInput);
                const lng = Number(lngInput);
                const finalCoords =
                  Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
                    ? clampCoords(lat, lng)
                    : picked;
                onConfirm(finalCoords);
                onClose();
              }}
              className="min-h-[36px] rounded-full bg-cta-bg px-4 text-[13px] font-medium text-cta-text"
            >
              确认选点
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
