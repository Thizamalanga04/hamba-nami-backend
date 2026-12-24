/* Hamba nami offline helper (a service worker). It keeps the app on the phone so it opens fast and works with weak or
   no signal. Think of a pantry with three kinds of shelves:
     - the shell: the app's own pages, code and styles, packed in one box per version (SHELL below)
     - the static shelves: map tiles, map fonts, walking-street squares and the owner page's photo reader, kept file by
       file as they are used. Each folder has its own shelf, named after a fingerprint of everything in that folder
       (STATIC_REVS), so when a folder changes, the new version starts that shelf afresh and the old one is thrown
       away. The oldest files are thrown out when a shelf holds too many.
     - the data shelf: place and road lists, published routes and settings, refreshed whenever the network allows

   Safe updates: a new version is packed in full while the old one keeps running, then waits. Both pages (the rider
   app and the owner page) say "A new version is ready" with an Update button (web/js/shared/sw-client.js) and only
   switch when the person taps it, never in the middle of a trip. If packing fails (weak signal), the old version
   simply stays. The browser compares this file with its copy to find a new version: at every fresh start, and also
   whenever the app comes back to the screen or the phone has signal again (sw-client.js asks it to), because apps on
   a home screen are seldom started fresh.

   Written by scripts, never by hand: VERSION by scripts/release.sh; REVISION, STATIC_REVS and the SHELL list by
   scripts/stamp-sw.mjs (npm run stamp; release.sh runs it for you). REVISION changes whenever any shell file changes,
   so every change reaches phones, and the shell files always come from the same version. */

const VERSION = '0.17.0';
const REVISION = '9afcc92f4d5a';

// @static-start
const STATIC_REVS = {
  'data/walk/': '4df0a281',
  'fonts/': '0e41a142',
  'tiles/': 'a32e62eb',
  'vendor/tesseract/': '290c0e1d',
};
// @static-end

// @shell-start
const SHELL = [
  './',
  'account.css',
  'base.css',
  'community.css',
  'data/network.json',
  'icons/apple-touch-icon.png',
  'icons/favicon-32.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon.svg',
  'index.html',
  'js/app/about.js',
  'js/app/account.js',
  'js/app/actions.js',
  'js/app/camera.js',
  'js/app/config.js',
  'js/app/fares.js',
  'js/app/feedback.js',
  'js/app/gps.js',
  'js/app/intro.js',
  'js/app/main.js',
  'js/app/mapview.js',
  'js/app/menu.js',
  'js/app/nav.js',
  'js/app/passkey.js',
  'js/app/planning.js',
  'js/app/profile.js',
  'js/app/rate.js',
  'js/app/recorder.js',
  'js/app/render.js',
  'js/app/screenon.js',
  'js/app/share.js',
  'js/app/state.js',
  'js/app/status.js',
  'js/app/trip.js',
  'js/app/trips.js',
  'js/app/tripsui.js',
  'js/app/tripsync.js',
  'js/app/updates.js',
  'js/app/views/home.js',
  'js/app/views/pick.js',
  'js/app/views/preview.js',
  'js/app/views/record.js',
  'js/app/views/review.js',
  'js/app/views/ride.js',
  'js/app/views/search.js',
  'js/app/whatsnew.js',
  'js/boot.js',
  'js/geo.js',
  'js/mapstyle.js',
  'js/owner/access.js',
  'js/owner/api.js',
  'js/owner/camera.js',
  'js/owner/checklist.js',
  'js/owner/coverage.js',
  'js/owner/data.js',
  'js/owner/editor.js',
  'js/owner/evidence.js',
  'js/owner/feedback.js',
  'js/owner/inbox.js',
  'js/owner/main.js',
  'js/owner/ocr.js',
  'js/owner/overview.js',
  'js/owner/ownermap.js',
  'js/owner/photo.js',
  'js/owner/price-rules.js',
  'js/owner/prices.js',
  'js/owner/publish.js',
  'js/owner/reviews.js',
  'js/owner/scan.js',
  'js/owner/shell.js',
  'js/owner/suggestions.js',
  'js/owner/tapmode.js',
  'js/permit-check.js',
  'js/permit-fields.js',
  'js/permit.js',
  'js/planner.js',
  'js/search.js',
  'js/shared/announce.js',
  'js/shared/api.js',
  'js/shared/community-rules.js',
  'js/shared/dialog.js',
  'js/shared/dom.js',
  'js/shared/errors.js',
  'js/shared/fetch.js',
  'js/shared/html.js',
  'js/shared/install.js',
  'js/shared/mapkit.js',
  'js/shared/provinces.js',
  'js/shared/storage.js',
  'js/shared/sw-client.js',
  'js/shared/toast.js',
  'js/walk.js',
  'manifest.webmanifest',
  'owner.css',
  'owner.html',
  'style.css',
  'type/archivo-wide-v1.woff2',
  'type/atkinson-next-v1.woff2',
  'vendor/maplibre-gl.css',
  'vendor/maplibre-gl.js',
  'version.json',
  'whats-new.json',
];
// @shell-end

const SHELL_CACHE = 'hamba-nami-shell-' + VERSION + '-' + REVISION;
const DATA_CACHE = 'hamba-nami-data';

/** One shelf per kept folder, named after its fingerprint, e.g. data/walk/ -> 'hamba-nami-static-data-walk-1a2b3c4d'. */
const STATIC_SHELVES = Object.entries(STATIC_REVS).map(([folder, rev]) => ({
  folder,
  cacheName: 'hamba-nami-static-' + folder.replace(/\/$/, '').replace(/\//g, '-') + '-' + rev,
}));
const OUR_CACHES = [SHELL_CACHE, DATA_CACHE, ...STATIC_SHELVES.map(shelf => shelf.cacheName)];

/** The app's folder on the site ('/' on Cloudflare); every path below is relative to it. */
const ROOT = new URL('./', self.location.href).pathname;
const HOME = new URL('./', self.location.href).href;
const SHELL_URLS = new Set(SHELL.map(path => new URL(path, self.location.href).href));

/** Pages under their clean addresses: Cloudflare serves owner.html at /owner (and redirects /owner.html there). */
const PAGE_ALIASES = { '': './', 'index.html': './', owner: 'owner.html', 'owner.html': 'owner.html' };
const OWNER_PAGES = ['owner', 'owner.html'];

const STATIC_MAX_ENTRIES = 3000;
const TRIM_EVERY = 50;

/** Big lists the app can use while a fresh copy downloads in the background. */
const REFRESH_LATER = ['data/places.json', 'data/roads.json'];

/* Published routes. The rider app stops waiting for them after 3 s (TIMING.publishedMs in js/app/config.js), so on a
   slow network the phone's copy has to reach the app well before that: after 2 s, which leaves time for this helper
   to wake up and read its copy. */
const LINES_API = 'api/lines';
const LINES_TIMEOUT_MS = 2000;

/* Optional settings (web/config.js). Both pages wait for this little file before they start, so it may never hang:
   after 1.5 s the phone's copy is used, or empty settings (the app's own map) when there is none. */
const CONFIG_FILE = 'config.js';
const CONFIG_TIMEOUT_MS = 1500;
const DEFAULT_CONFIG =
  '/* no answer in time: the app uses its own map tiles */\nself.HAMBA_CONFIG = self.HAMBA_CONFIG || {};\n';

/**
 * Only answers that are complete and from our own site are worth keeping.
 * @param {Response} response
 */
const isKeepable = response => response.ok && response.type === 'basic';

/**
 * A copy of the page's request that is not cancelled when the page stops waiting, so a late answer still updates
 * the phone's copy for next time.
 * @param {Request} request
 */
const unhooked = request =>
  new Request(request.url, {
    cache: request.cache === 'only-if-cached' ? 'default' : request.cache,
    credentials: 'same-origin',
  });

/**
 * A copy of a response without the "this was redirected" mark. Browsers refuse to show a page from a redirected
 * answer, and Cloudflare redirects /owner.html to /owner and /index.html to /.
 * @param {Response} response
 * @returns {Response}
 */
const withoutRedirect = response => {
  if (!response.redirected) return response;
  const { status, statusText, headers } = response;
  return new Response(response.body, { status, statusText, headers });
};

/**
 * Fetch from the network and keep a copy of a good answer.
 * @param {Request} request
 * @param {string} cacheName
 * @returns {Promise<Response>} resolves once the copy is saved
 */
const fetchAndKeep = async (request, cacheName) => {
  const response = await fetch(request);
  if (isKeepable(response)) {
    const cache = await caches.open(cacheName);
    await cache.put(request, withoutRedirect(response.clone()));
  }
  return response;
};

/**
 * @template T
 * @param {Promise<T>} promise
 * @param {number} ms
 * @returns {Promise<T>} rejects when `promise` takes longer than `ms`
 */
const withTimeout = (promise, ms) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out')), ms);
    promise.then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      error => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });

/**
 * The phone's copy of an address on the data shelf.
 * @param {Request | string} request
 * @returns {Promise<Response | undefined>}
 */
const keptCopy = request => caches.match(request, { cacheName: DATA_CACHE });

// ---------- install: pack the new version ----------

/** Download every shell file fresh (not from the browser's own cache). One failure stops the install. */
const packShell = async () => {
  const cache = await caches.open(SHELL_CACHE);
  const downloads = SHELL.map(async path => {
    const address = new URL(path, self.location.href).href;
    const response = await fetch(new Request(address, { cache: 'reload' }));
    if (!isKeepable(response)) throw new Error('Could not download ' + path + ' (' + response.status + ')');
    await cache.put(address, withoutRedirect(response));
  });
  await Promise.all(downloads);
};

// Phones still running the old offline helper (v0.13.0 and before; its caches are named 'hamba-nami-<version>') have
// no Update button, so this version would wait until every Hamba nami tab is closed. Take over at once, this one time.
// The open page does not reload for it: the old helper fetched every page fresh from the internet, so the page
// already runs this version's code (sw-client.js works that out by asking WHICH_SHELL, see the message handler).
const replaceOldHelper = async () => {
  const names = await caches.keys();
  if (names.some(name => /^hamba-nami-\d+\.\d+\.\d+$/.test(name))) await self.skipWaiting();
};

self.addEventListener('install', event => {
  event.waitUntil(packShell().then(replaceOldHelper));
});

// ---------- activate: the new version is in charge ----------

/** Throw away every shelf this version does not use: the old shell, and static shelves whose folder changed. */
const deleteOldCaches = async () => {
  const names = await caches.keys();
  const old = names.filter(name => name.startsWith('hamba-nami-') && !OUR_CACHES.includes(name));
  await Promise.all(old.map(name => caches.delete(name)));
};

self.addEventListener('activate', event => {
  event.waitUntil(deleteOldCaches().then(() => self.clients.claim()));
});

self.addEventListener('message', event => {
  const type = event.data && event.data.type;
  // the page's Update button
  if (type === 'SKIP_WAITING') self.skipWaiting();
  // the page asks which box of app files this helper serves, to know whether it runs old code (sw-client.js)
  if (type === 'WHICH_SHELL' && event.ports && event.ports[0]) event.ports[0].postMessage({ shell: SHELL_CACHE });
});

// ---------- fetch: where each kind of file comes from ----------

/**
 * A page: always from this version's shell, so the page and its code match. Unknown addresses get the app's home page.
 * @param {FetchEvent} event
 */
const servePage = async event => {
  const url = new URL(event.request.url);
  const alias = PAGE_ALIASES[url.pathname.slice(ROOT.length)];
  const address = alias ? new URL(alias, self.location.href).href : url.origin + url.pathname;
  const cache = await caches.open(SHELL_CACHE);
  const page = (await cache.match(address)) || (await cache.match(HOME));
  return page || fetch(event.request);
};

/**
 * A file of the app, from this version's box. version.json and whats-new.json are in the box too, so they always
 * describe the code this phone runs: a fresher version.json from the internet would make the app say "Updated to"
 * a version that is still waiting for the Update button, and What's new opens with no signal.
 * @param {FetchEvent} event
 */
const serveShellFile = async event => {
  const cached = await caches.match(event.request, { cacheName: SHELL_CACHE });
  return cached || fetch(event.request);
};

/** Files kept on each static shelf since its last trim. */
const keptSinceTrim = new Map();

/**
 * Keep a static file; every TRIM_EVERY files, throw out the oldest so the shelf stays under STATIC_MAX_ENTRIES.
 * @param {string} cacheName
 * @param {Request} request
 * @param {Response} response
 */
const keepStatic = async (cacheName, request, response) => {
  const cache = await caches.open(cacheName);
  await cache.put(request, response);
  const kept = (keptSinceTrim.get(cacheName) || 0) + 1;
  keptSinceTrim.set(cacheName, kept % TRIM_EVERY);
  if (kept < TRIM_EVERY) return;
  const keys = await cache.keys(); // oldest first
  const extra = keys.length - STATIC_MAX_ENTRIES;
  for (const key of keys.slice(0, Math.max(0, extra))) await cache.delete(key);
};

/**
 * Map tiles, fonts, street squares, the photo reader: the phone's copy first, from this folder's own shelf.
 * @param {FetchEvent} event
 * @param {string} cacheName
 */
const serveStatic = async (event, cacheName) => {
  const cached = await caches.match(event.request, { cacheName });
  if (cached) return cached;
  const response = await fetch(event.request);
  if (isKeepable(response)) event.waitUntil(keepStatic(cacheName, event.request, response.clone()));
  return response;
};

/**
 * True for the owner page's address (/owner or /owner.html).
 * @param {string} address
 */
const isOwnerPage = address => {
  try {
    const url = new URL(address);
    return url.origin === self.location.origin && OWNER_PAGES.includes(url.pathname.slice(ROOT.length));
  } catch {
    return false; // no address to go by
  }
};

/**
 * Did the owner page ask (not the rider app)? Told by the tab that asked, or else by the request's referrer.
 * @param {FetchEvent} event
 */
const isFromOwnerPage = async event => {
  const client = event.clientId ? await self.clients.get(event.clientId) : undefined;
  return isOwnerPage(client ? client.url : event.request.referrer);
};

/**
 * Published routes.
 *   - The rider app: fresh when the network answers within 2 s, otherwise the phone's copy. A late answer still
 *     updates the copy for next time.
 *   - The owner page: always the network, so right after publishing or taking a route down the list shows what is
 *     really live. The phone's copy only when there is no network at all.
 * @param {FetchEvent} event
 */
const serveLines = async event => {
  const network = fetchAndKeep(unhooked(event.request), DATA_CACHE);
  event.waitUntil(network.catch(() => undefined));
  const inTime = withTimeout(network, LINES_TIMEOUT_MS); // the clock starts now
  inTime.catch(() => undefined); // (a late or failed answer is handled below, not reported as an error)
  if (await isFromOwnerPage(event)) {
    try {
      return await network;
    } catch (error) {
      const copy = await keptCopy(event.request.url);
      if (copy) return copy;
      throw error;
    }
  }
  try {
    return await inTime;
  } catch {
    return (await keptCopy(event.request.url)) || network; // nothing kept yet: keep waiting for the network
  }
};

/**
 * Optional settings: fresh when the network answers within 1.5 s, otherwise the phone's copy, otherwise empty
 * settings. Never leaves the page waiting.
 * @param {FetchEvent} event
 */
const serveConfig = async event => {
  const network = fetchAndKeep(unhooked(event.request), DATA_CACHE);
  event.waitUntil(network.catch(() => undefined));
  try {
    return await withTimeout(network, CONFIG_TIMEOUT_MS);
  } catch {
    const copy = await keptCopy(event.request.url);
    if (copy) return copy;
    return new Response(DEFAULT_CONFIG, {
      headers: { 'Content-Type': 'text/javascript; charset=utf-8', 'X-Content-Type-Options': 'nosniff' },
    });
  }
};

/**
 * The phone's copy now, a fresh copy for next time.
 * @param {FetchEvent} event
 */
const serveThenRefresh = async event => {
  const refresh = fetchAndKeep(event.request, DATA_CACHE);
  event.waitUntil(refresh.catch(() => undefined));
  const cached = await keptCopy(event.request);
  return cached || refresh;
};

/**
 * Anything else from our site: fresh copy first, the phone's copy when offline.
 * @param {FetchEvent} event
 */
const serveNetworkFirst = async event => {
  try {
    return await fetchAndKeep(event.request, DATA_CACHE);
  } catch (error) {
    const cached = await keptCopy(event.request);
    if (cached) return cached;
    throw error;
  }
};

/**
 * @param {Request} request
 * @returns {((event: FetchEvent) => Promise<Response>) | null} null: leave the request to the browser
 */
const chooseHandler = request => {
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || !url.pathname.startsWith(ROOT)) return null;
  const path = url.pathname.slice(ROOT.length);
  if (path === LINES_API) return serveLines;
  if (path.startsWith('api/')) return null; // owner actions: never kept on the phone
  if (request.mode === 'navigate') return servePage;
  if (SHELL_URLS.has(url.href)) return serveShellFile;
  if (path === CONFIG_FILE) return serveConfig;
  const shelf = STATIC_SHELVES.find(({ folder }) => path.startsWith(folder));
  if (shelf) return event => serveStatic(event, shelf.cacheName);
  if (REFRESH_LATER.includes(path)) return serveThenRefresh;
  return serveNetworkFirst;
};

self.addEventListener('fetch', event => {
  const handler = chooseHandler(event.request);
  if (handler) event.respondWith(handler(event));
});
