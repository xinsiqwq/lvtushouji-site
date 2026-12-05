import type { Map as MapLibreMap } from 'maplibre-gl';
import type { ResolvedScheme } from '../../lib/theme';

export type TiandituMode = 'vec' | 'img' | 'ter';

export type TiandituRuntimeState = {
  configured: boolean;
  directToken: string | null;
};

export const TIANDITU_LAYERS: Record<
  TiandituMode,
  { base: string; label: string; title: string; shortTitle: string }
> = {
  vec: { base: 'vec_w', label: 'cva_w', title: '天地图矢量', shortTitle: '矢量' },
  img: { base: 'img_w', label: 'cia_w', title: '卫星影像', shortTitle: '卫星' },
  ter: { base: 'ter_w', label: 'cta_w', title: '地形晕渲', shortTitle: '地形' },
};

const TIANDITU_SUBDOMAINS = ['0', '1', '2', '3', '4', '5', '6', '7'] as const;

export function buildTiandituTileUrls(layer: string, directToken: string | null): string[] {
  const token = directToken?.trim();
  if (!token) {
    return [`/api/atlas/tiles/${layer}/{z}/{y}/{x}`];
  }
  const layerName = layer.slice(0, 3);
  const encodedTk = encodeURIComponent(token);
  return TIANDITU_SUBDOMAINS.map(
    (s) =>
      `https://t${s}.tianditu.gov.cn/${layer}/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=${layerName}&STYLE=default&TILEMATRIXSET=w&FORMAT=tiles&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&tk=${encodedTk}`,
  );
}

export function getMapErrorSourceId(event: unknown): string {
  if (!event || typeof event !== 'object' || !('sourceId' in event)) return '';
  return String((event as { sourceId?: unknown }).sourceId ?? '');
}

export async function fetchTiandituRuntimeState(): Promise<TiandituRuntimeState> {
  const cfgRes = await fetch('/api/atlas/config', { cache: 'no-store' });
  if (!cfgRes.ok) return { configured: false, directToken: null };
  const cfg = (await cfgRes.json()) as {
    tiandituConfigured?: boolean;
    tiandituMode?: 'browser' | 'proxy' | 'none';
  };
  if (!cfg.tiandituConfigured) {
    return { configured: false, directToken: null };
  }
  if (cfg.tiandituMode === 'browser') {
    const keyRes = await fetch('/api/atlas/browser-token', { cache: 'no-store' });
    if (keyRes.ok) {
      const payload = (await keyRes.json()) as { token?: string };
      const token = payload.token?.trim();
      if (token) {
        return { configured: true, directToken: token };
      }
    }
    return { configured: false, directToken: null };
  }
  return { configured: true, directToken: null };
}

export function syncTiandituOverlayLayers(
  map: MapLibreMap,
  options: {
    sourcePrefix: string;
    beforeLayerId: string;
    mode: TiandituMode | null;
    theme: ResolvedScheme;
    configured: boolean;
    directToken: string | null;
  },
): void {
  const { sourcePrefix, beforeLayerId, mode, theme, configured, directToken } = options;
  const baseSourceId = `${sourcePrefix}tianditu-base`;
  const labelSourceId = `${sourcePrefix}tianditu-label`;
  const baseLayerId = `${sourcePrefix}tianditu-base-layer`;
  const labelLayerId = `${sourcePrefix}tianditu-label-layer`;

  for (const layerId of [labelLayerId, baseLayerId]) {
    if (map.getLayer(layerId)) map.removeLayer(layerId);
  }
  for (const sourceId of [labelSourceId, baseSourceId]) {
    if (map.getSource(sourceId)) map.removeSource(sourceId);
  }

  if (!configured || !mode) return;

  const spec = TIANDITU_LAYERS[mode];
  const baseOpacity =
    mode === 'img' ? (theme === 'dark' ? 0.78 : 0.94) : theme === 'dark' ? 0.38 : 0.84;
  const labelOpacity = theme === 'dark' ? 0.68 : 0.92;
  const darkBrightness = mode === 'img' ? 0.85 : 0.72;

  map.addSource(baseSourceId, {
    type: 'raster',
    tiles: buildTiandituTileUrls(spec.base, directToken),
    tileSize: 256,
  });
  map.addLayer(
    {
      id: baseLayerId,
      type: 'raster',
      source: baseSourceId,
      paint: {
        'raster-opacity': baseOpacity,
        'raster-brightness-max': theme === 'dark' ? darkBrightness : 1,
        'raster-contrast': theme === 'dark' ? 0.14 : 0,
        'raster-saturation': theme === 'dark' ? -0.25 : 0,
      },
    },
    beforeLayerId,
  );

  map.addSource(labelSourceId, {
    type: 'raster',
    tiles: buildTiandituTileUrls(spec.label, directToken),
    tileSize: 256,
  });
  map.addLayer(
    {
      id: labelLayerId,
      type: 'raster',
      source: labelSourceId,
      paint: {
        'raster-opacity': labelOpacity,
        'raster-brightness-max': theme === 'dark' ? 0.82 : 1,
      },
    },
    beforeLayerId,
  );
}
