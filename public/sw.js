'use strict';

const PREFIX = 'lvtushouji-shell-';
const CACHE_NAME = PREFIX + '2-__BUILD_HASH__';
const SHELL = '/';
const PAGES = new Set(['/', '/index.html', '/toolkit', '/explore/uranus', '/projects', '/arcade']);
const NAV_FETCH_TIMEOUT_MS = 6000;
const GATEWAY_ERROR_STATUSES = new Set([502, 503, 504]);

// Only names from the public build. Never use a supplied URL, cookies, or a route
// containing a share token to populate the navigation fallback.
function assetType(path) {
  if (/^\/assets\/[\w.-]+-[\w-]{6,}\.m?js$/.test(path)) return /^(?:text|application)\/javascript\b/i;
  if (/^\/sandstorm\/bundle-[a-z]+\.[a-f0-9]{8}\.js$/.test(path)) return /^(?:text|application)\/javascript\b/i;
  if (/^\/assets\/[\w.-]+-[\w-]{6,}\.css$/.test(path) || path === '/fonts/fonts.css' || path === '/fonts/fonts-sandstorm.css') {
    return /^text\/css\b/i;
  }
  if (/^\/fonts\/(?:home\/)?[\w-]+\.[a-f0-9]{8}\.woff2$/.test(path)) return /^font\/woff2\b/i;
  if (/^\/cosmos\/planets\/[a-z0-9-]+\.webp$/.test(path)) return /^image\/webp\b/i;
  if (path === '/atlas/basemap-v1.json') return /^application\/json\b/i;
  if (path === '/stellarium/vendor/stellarium-web-engine.wasm') return /^application\/wasm\b/i;
  if (path === '/manifest.webmanifest') return /^application\/(?:manifest\+)?json\b/i;
  return null;
}

function cacheable(response, type) {
  return response.status === 200 && response.type === 'basic' && !response.redirected &&
    type.test(response.headers.get('content-type') || '') &&
    !/private|no-store/i.test(response.headers.get('cache-control') || '') &&
    !/(?:cookie|authorization|\*)/i.test(response.headers.get('vary') || '');
}

async function matchCachedAsset(path) {
  const current = await caches.open(CACHE_NAME);
  const direct = await current.match(path);
  if (direct) return direct;
  if (!path.startsWith('/assets/') && !path.startsWith('/sandstorm/bundle-') && !path.endsWith('.woff2')) {
    return undefined;
  }
  // Also check retained previous-generation shell cache so already-open tabs switching
  // to lazy routes mid-deployment don't blank out immediately after activation.
  const keys = (await caches.keys()).filter((k) => k.startsWith(PREFIX) && k !== CACHE_NAME);
  for (const key of keys) {
    const prevCache = await caches.open(key);
    const hit = await prevCache.match(path);
    if (hit) return hit;
  }
  return undefined;
}

async function asset(path, type) {
  const cached = await matchCachedAsset(path);
  if (cached) return cached;
  const response = await fetch(path, { credentials: 'omit', redirect: 'error' });
  if (cacheable(response, type)) {
    const cache = await caches.open(CACHE_NAME);
    try { await cache.put(path, response.clone()); } catch (err) { console.warn('静态缓存空间不足', err); }
  }
  return response;
}

async function fetchWithTimeout(request, timeoutMs) {
  if (typeof AbortController === 'undefined') {
    return fetch(request);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(request, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function navigateWithOfflineFallback(request) {
  const fallback = async () => {
    const cache = await caches.open(CACHE_NAME);
    const hit = await cache.match(SHELL);
    return hit || Response.error();
  };
  try {
    const res = await fetchWithTimeout(request, NAV_FETCH_TIMEOUT_MS);
    if (GATEWAY_ERROR_STATUSES.has(res.status)) {
      const cachedShell = await (await caches.open(CACHE_NAME)).match(SHELL);
      if (cachedShell) return cachedShell;
    }
    return res;
  } catch {
    return fallback();
  }
}

async function installShell() {
  const response = await fetch(SHELL, { credentials: 'omit', cache: 'reload', redirect: 'error' });
  if (!cacheable(response, /^text\/html\b/i)) throw new Error('静态入口不可缓存');
  // The edge may append a Cloudflare beacon. Never store it in the offline shell.
  const original = await response.clone().text();
  const html = original.replace(/<script type="module" src="https:\/\/static\.cloudflareinsights\.com\/beacon\.min\.js\/[\w-]+" [^<>]*data-cf-beacon=[^<>]*><\/script>(?=\s*<\/body>)/, '');
  if (!/<body>\s*<div id="root"><\/div>\s*<\/body>/.test(html)) throw new Error('静态入口非空');
  const paths = new Set(['/manifest.webmanifest', '/fonts/fonts.css']);
  for (const [, path] of html.matchAll(/(?:src|href)="(\/[^"]+)"/g)) {
    if (assetType(path)) paths.add(path);
  }
  await Promise.all([...paths].map(async (path) => {
    const hashed = path.startsWith('/assets/') || path.endsWith('.woff2');
    const res = hashed
      ? await asset(path, assetType(path))
      : await fetch(path, { credentials: 'omit', cache: 'no-cache', redirect: 'error' });
    if (!cacheable(res, assetType(path))) throw new Error('静态资源无效 ' + path);
    // Every installation must own a complete shell, even when reusing a hashed asset.
    await (await caches.open(CACHE_NAME)).put(path, res);
  }));
  const headers = new Headers(response.headers);
  for (const key of ['content-encoding', 'content-length', 'etag', 'content-md5', 'vary']) headers.delete(key);
  await (await caches.open(CACHE_NAME)).put(SHELL, new Response(html, { headers }));
  await self.skipWaiting();
}

self.addEventListener('install', (event) => event.waitUntil(installShell()));
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    // Retain at most 1 previous-generation shell cache so live tabs from the previous deploy
    // can finish loading their hashed lazy chunks without immediate blank-screen errors.
    const oldKeys = keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE_NAME);
    const toDelete = oldKeys.length > 1 ? oldKeys.slice(0, oldKeys.length - 1) : [];
    await Promise.all(toDelete.map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

// The first page's lazy chunks may have loaded before this worker took control.
self.addEventListener('message', (event) => {
  if (event.data?.type !== 'warm-shell' || !Array.isArray(event.data.paths)) return;
  const paths = [...new Set(event.data.paths.slice(0, 64))].filter((p) => typeof p === 'string' && assetType(p));
  event.waitUntil(Promise.allSettled(paths.map((p) => asset(p, assetType(p)))));
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || req.headers.has('authorization') || req.headers.has('range')) return;
  const url = new URL(req.url);
  const localTool = url.pathname === '/toolkit' && url.search === '?tool=twilight';
  if (url.origin !== self.location.origin || (url.search && !localTool) || url.pathname.startsWith('/api/') ||
      url.pathname.startsWith('/__setup')) return;
  const path = url.pathname;
  if (req.mode === 'navigate' && PAGES.has(path)) {
    event.respondWith(navigateWithOfflineFallback(req));
    return;
  }
  const type = assetType(path);
  if (type) event.respondWith(asset(path, type).catch(() => fetch(req)));
});
