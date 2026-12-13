// Track B (Codex) owns this file — static-shell-only PWA Service Worker.
// HARD PRIVACY REDLINE: NEVER cache /api/*, /__setup, or any private media.
const CACHE_NAME = 'lvtushouji-shell-__BUILD_HASH__';
const STATIC_PREFIXES = ['/assets/', '/fonts/', '/cosmos/'];
const STATIC_EXACT = ['/manifest.webmanifest', '/fonts/fonts.css'];

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))),
    ).then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/__setup') return;
  const isStatic =
    STATIC_EXACT.includes(url.pathname) ||
    STATIC_PREFIXES.some((prefix) => url.pathname.startsWith(prefix));
  if (!isStatic) return;
  event.respondWith(
    caches.open(CACHE_NAME).then((cache) =>
      cache.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res.ok && res.type === 'basic') {
            cache.put(req, res.clone());
          }
          return res;
        });
      }),
    ),
  );
});
