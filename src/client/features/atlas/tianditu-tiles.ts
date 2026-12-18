import type { Map as MapLibreMap } from 'maplibre-gl';
import { createTimeoutSignal } from '../../lib/api';
import { logClientEvent } from '../../lib/logger';
import type { ResolvedScheme } from '../../lib/theme';

export type TiandituMode = 'vec' | 'img' | 'ter';

export type TiandituRuntimeState = {
  configured: boolean;
  directToken: string | null;
};

const TIANDITU_FETCH_TIMEOUT_MS = 5_000;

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

export async function fetchTiandituRuntimeState(
  parentSignal?: AbortSignal,
): Promise<TiandituRuntimeState> {
  const cfgTimeout = createTimeoutSignal(TIANDITU_FETCH_TIMEOUT_MS, parentSignal);
  let cfgRes: Response;
  try {
    cfgRes = await fetch('/api/atlas/config', {
      cache: 'no-store',
      credentials: 'same-origin',
      signal: cfgTimeout.signal,
    });
  } catch (err) {
    if (!parentSignal?.aborted) {
      logClientEvent('warn', 'atlas', '天地图配置拉取失败，保留本地离线底图', {
        path: '/api/atlas/config',
        meta: { error: err instanceof Error ? err.message : String(err) },
      });
    }
    return { configured: false, directToken: null };
  } finally {
    cfgTimeout.cleanup();
  }

  if (!cfgRes.ok) {
    logClientEvent('warn', 'atlas', `天地图配置接口响应异常 (${cfgRes.status})`, {
      path: '/api/atlas/config',
      status: cfgRes.status,
    });
    return { configured: false, directToken: null };
  }

  const cfg = (await cfgRes.json().catch(() => null)) as {
    tiandituConfigured?: boolean;
    tiandituMode?: 'browser' | 'proxy' | 'none';
    proxyAvailable?: boolean;
  } | null;
  if (!cfg?.tiandituConfigured) {
    return { configured: false, directToken: null };
  }

  if (cfg.tiandituMode === 'browser') {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (parentSignal?.aborted) return { configured: false, directToken: null };
      const keyTimeout = createTimeoutSignal(TIANDITU_FETCH_TIMEOUT_MS, parentSignal);
      try {
        const keyRes = await fetch('/api/atlas/browser-token', {
          cache: 'no-store',
          credentials: 'same-origin',
          signal: keyTimeout.signal,
        });
        if (keyRes.ok) {
          const payload = (await keyRes.json().catch(() => null)) as { token?: string } | null;
          const token = payload?.token?.trim();
          if (token) {
            return { configured: true, directToken: token };
          }
        }
      } catch {
        /* retry once then degrade cleanly */
      } finally {
        keyTimeout.cleanup();
      }
    }
    // If browser token fails transiently, fall back to same-origin tile proxy when supported
    // (or let AtlasMap fall back to local vector basemap cleanly on proxy 404/503).
    logClientEvent('warn', 'atlas', '天地图直连 Token 获取失败，已尝试降级为同源代理模式', {
      path: '/api/atlas/browser-token',
    });
    return { configured: cfg.proxyAvailable !== false, directToken: null };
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
