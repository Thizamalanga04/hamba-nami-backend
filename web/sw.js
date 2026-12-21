/* Hamba nami offline helper. Keeps the app, map tiles and fonts on the phone so it opens fast and works with weak signal.
   VERSION is set by scripts/release.sh; a new version clears the old copies. */
const VERSION = '0.13.0';
const CACHE = 'hamba-nami-' + VERSION;
const SHELL = ['./', 'style.css', 'js/app.js', 'js/planner.js', 'js/walk.js', 'js/search.js', 'js/mapstyle.js', 'vendor/maplibre-gl.js', 'vendor/maplibre-gl.css',
  'data/network.json', 'manifest.webmanifest', 'icons/icon-192.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('hamba-nami-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// tiles, fonts, icons, street squares and the map engine only change with a new version: phone copy first.
// Everything else: fresh copy first, phone copy when offline.
const STATIC = /\/(tiles|fonts|vendor|icons|data\/walk)\//;
self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.endsWith('/config.js')) return;
  if (url.pathname.startsWith('/api/') && url.pathname !== '/api/lines') return;          // owner actions: never kept on the phone
  if (STATIC.test(url.pathname)) {
    e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(res => { if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); } return res; })));
    return;
  }
  e.respondWith(fetch(req).then(res => {
    if (res.ok && !res.redirected) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
    return res;
  }).catch(() => caches.match(req).then(hit => hit || (req.mode === 'navigate' ? caches.match('./') : Response.error()))));
});
