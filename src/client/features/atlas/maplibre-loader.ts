import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import * as maplibreNamespace from 'maplibre-gl';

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
    workerConfigured = true;
    const rawWorkerUrl = workerUrl as unknown;
    const resolvedUrl =
      typeof rawWorkerUrl === 'string' && /\.(m?js|cjs)(\?|#|$)/.test(rawWorkerUrl)
        ? rawWorkerUrl
        : null;
    if (resolvedUrl && typeof maplibregl.setWorkerUrl === 'function') {
      maplibregl.setWorkerUrl(resolvedUrl);
    }
  }

  return maplibregl;
}
