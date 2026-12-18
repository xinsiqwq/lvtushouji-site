import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import * as maplibreNamespace from 'maplibre-gl';
import { logClientEvent } from '../../lib/logger';

let workerConfigured = false;

/**
 * Lazy-loaded MapLibre wrapper ensuring the ESM worker URL is only configured when
 * a valid URL string is resolved (preventing non-string worker errors in dev mode).
 */
export async function loadMapLibre(): Promise<typeof import('maplibre-gl')> {
  const mod = maplibreNamespace as typeof import('maplibre-gl') & {
    default?: typeof import('maplibre-gl');
  };
  const maplibregl = (mod.default ?? mod) as typeof import('maplibre-gl');

  if (!workerConfigured) {
    const rawWorkerUrl = workerUrl as unknown;
    const resolvedUrl =
      typeof rawWorkerUrl === 'string' && /\.(m?js|cjs)(\?|#|$)/.test(rawWorkerUrl)
        ? rawWorkerUrl
        : null;
    if (resolvedUrl && typeof maplibregl.setWorkerUrl === 'function') {
      try {
        maplibregl.setWorkerUrl(resolvedUrl);
        workerConfigured = true;
      } catch (err) {
        logClientEvent('warn', 'atlas', 'MapLibre Worker URL 配置失败，回退默认加载', {
          meta: { error: err instanceof Error ? err.message : String(err) },
        });
      }
    } else {
      workerConfigured = true;
    }
  }

  return maplibregl;
}
