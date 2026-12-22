/* Installs the offline helper (web/sw.js) and tells the page when a new version of the app is ready.
   Used by both pages: the rider app (js/app/updates.js) and the owner page (js/owner/main.js).
   The new version is used after the person taps "Update", and the page never reloads in the middle of a trip.

   When does the phone look for a new version? The browser looks by itself only when a page is opened fresh. An app
   on an iPhone home screen, or one left open on Android, is mostly brought back to the screen, not opened fresh, so
   it could miss a new version for days. So this file looks too, like a shop that checks the shelf whenever a customer
   walks in, not only when it opens in the morning:
     - at start, when the last look was more than 15 minutes ago (the browser has usually just looked itself)
     - each time the app comes back to the screen, also when the browser brings a page back with Back
     - when the phone has signal again
     - every hour while the app is on screen
     - when the person taps "Check for updates" (checkForUpdate below)
   Each look is one small request (the browser asks whether sw.js changed), at most one at a time, and automatic
   looks are at least a minute apart, so switching quickly between apps costs nothing. */
import { createStorage } from './storage.js';

/** While the app is on screen, look this often. */
const CHECK_EVERY_MS = 60 * 60 * 1000;
/** At start, look only when the last look is older than this (the browser has usually just looked by itself). */
const START_GAP_MS = 15 * 60 * 1000;
/** Back on screen or back online: look unless the last look was this recent. */
const AGAIN_GAP_MS = 60 * 1000;
/** "Check for updates" gives up waiting for a new version to download after this long (it keeps downloading). */
const CHECK_TIMEOUT_MS = 20000;
/** While the page is busy (a trip in Go mode), look again this often whether it is free to reload. */
const BUSY_RECHECK_MS = 5000;
/** How long to wait for the offline helper to say which version of the app it serves. */
const ASK_TIMEOUT_MS = 10000;
/** When the last look happened, kept on the phone so a fresh start knows (not personal data). */
const LAST_CHECK_KEY = 'updateChecked';

/* The offline helper lives in web/, two folders up from this file. Worked out from this file's own address, not the
   page's, so it is the same helper (and the same reach: the whole app) whether the page is /, /owner or /owner.html. */
const SW_URL = new URL('../../sw.js', import.meta.url).href;

const store = createStorage('hn-');

/** On this computer during development the offline copy would hide every edit: off unless the address has ?sw */
const isDev = () => /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) && !/[?&]sw\b/.test(location.search);

/**
 * What a look for a new version found:
 *   'latest'      this is the newest version
 *   'ready'       a new version is downloaded and waiting: the page has been told (UpdateOptions.onUpdate)
 *   'offline'     no answer (no signal), or the new version could not be downloaded in time; it keeps downloading
 *                 and is offered by itself once it is ready
 *   'unsupported' this browser (or this computer during development) has no offline helper: every visit gets the
 *                 newest version straight from the internet
 * @typedef {'latest' | 'ready' | 'offline' | 'unsupported'} CheckResult
 */

/* ---------- pure parts (tested in tests/web/updates.test.js) ---------- */

/** States a new helper passes through and stays in until something else happens. */
const SETTLED = ['installed', 'activating', 'activated', 'redundant'];

/**
 * Wait until a new helper has finished downloading the app (or failed, or taken charge).
 * @param {Pick<ServiceWorker, 'state' | 'addEventListener' | 'removeEventListener'>} worker
 * @param {number} ms give up after this long
 * @returns {Promise<ServiceWorkerState | 'timeout'>}
 */
export function settled(worker, ms) {
  if (SETTLED.includes(worker.state)) return Promise.resolve(worker.state);
  return new Promise(resolve => {
    const done = (/** @type {ServiceWorkerState | 'timeout'} */ state) => {
      clearTimeout(timer);
      worker.removeEventListener('statechange', onChange);
      resolve(state);
    };
    const onChange = () => {
      if (SETTLED.includes(worker.state)) done(worker.state);
    };
    const timer = setTimeout(() => done('timeout'), ms);
    worker.addEventListener('statechange', onChange);
  });
}

/**
 * @typedef {object} CheckDeps
 * @property {() => boolean} online the phone says it has a connection
 * @property {() => boolean} controlled a helper serves this page now (on a first visit none does yet)
 * @property {(worker: ServiceWorker) => Promise<boolean>} offer tell the page about a waiting new version; false
 *   when it is not offered (the one-time replacement of the old v0.13 helper takes charge by itself)
 * @property {number} timeoutMs
 */

/**
 * Ask the browser to look for a new version now, and wait until it is clear what it found.
 * @param {Pick<ServiceWorkerRegistration, 'update' | 'installing' | 'waiting'>} reg
 * @param {CheckDeps} deps
 * @returns {Promise<CheckResult>}
 */
export async function checkRegistration(reg, { online, controlled, offer, timeoutMs }) {
  if (!online()) return 'offline';
  try {
    await reg.update();
  } catch {
    return 'offline'; // no answer from the site
  }
  const worker = reg.installing || reg.waiting;
  if (!worker) return 'latest';
  const state = await settled(worker, timeoutMs);
  // could not download every file of the new version (weak signal): the old one stays, and it is tried again
  if (state === 'redundant' || state === 'timeout') return 'offline';
  // 'installed' with a helper in charge: the new version waits for the Update button
  if (state === 'installed' && controlled()) return (await offer(worker)) ? 'ready' : 'latest';
  return 'latest'; // it took charge by itself (a first visit): this page already runs it
}

/**
 * Run at most one at a time: a call while one is running gets the running one's answer.
 * @template T
 * @param {() => Promise<T>} fn
 * @returns {() => Promise<T>}
 */
export function oneAtATime(fn) {
  /** @type {Promise<T> | null} */
  let running = null;
  return () => {
    if (!running) {
      running = fn().finally(() => {
        running = null;
      });
    }
    return running;
  };
}

/* ---------- the page side ---------- */

/** @type {Promise<(() => Promise<CheckResult>) | null>} how to look now; null when there is no offline helper */
let looker = Promise.resolve(null);

/**
 * Look for a new version now (the "Check for updates" button). When one is found, it is downloaded and the page is
 * told through UpdateOptions.onUpdate before this answers 'ready'.
 * @returns {Promise<CheckResult>}
 */
export async function checkForUpdate() {
  const look = await looker;
  return look ? look() : 'unsupported';
}

/**
 * Ask an offline helper which box of app files (its shell cache) it serves.
 * @param {ServiceWorker} worker
 * @returns {Promise<string | null>} null when it does not answer in time (the old v0.13 helper never answers)
 */
function askShell(worker) {
  return new Promise(resolve => {
    const channel = new MessageChannel();
    const done = (/** @type {string | null} */ shell) => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(shell);
    };
    const timer = setTimeout(() => done(null), ASK_TIMEOUT_MS);
    channel.port1.onmessage = event => done((event.data && event.data.shell) || null);
    try {
      worker.postMessage({ type: 'WHICH_SHELL' }, [channel.port2]);
    } catch {
      done(null);
    }
  });
}

/**
 * @param {() => boolean} busy
 * @returns {boolean}
 */
function isBusy(busy) {
  try {
    return Boolean(busy());
  } catch {
    return false; // a broken check must not block updates forever
  }
}

/** @param {unknown} value @returns {value is number} */
const isTime = value => typeof value === 'number' && Number.isFinite(value);

/** @returns {number} when the last look that got an answer happened (0: never) */
const lastCheck = () => store.get(LAST_CHECK_KEY, 0, isTime);

/**
 * @typedef {object} UpdateOptions
 * @property {(apply: () => void) => void} onUpdate  called once for each new version that is ready; `apply`
 *   switches to it
 * @property {() => boolean} [busy]  true while a reload would lose something (a trip in Go mode): the page then
 *   waits and reloads once it is free again
 */

/**
 * @param {UpdateOptions} options
 * @returns {Promise<ServiceWorkerRegistration | null>}
 */
export function registerServiceWorker(options) {
  const registering = register(options);
  looker = registering.then(
    started => started && started.look,
    () => null, // (the caller hears about the failure from the promise below)
  );
  return registering.then(started => started && started.reg);
}

/**
 * @param {UpdateOptions} options
 * @returns {Promise<{ reg: ServiceWorkerRegistration, look: () => Promise<CheckResult> } | null>}
 */
async function register({ onUpdate, busy = () => false }) {
  if (!('serviceWorker' in navigator) || !location.protocol.startsWith('http') || isDev()) return null;
  const container = navigator.serviceWorker;
  /** @type {ServiceWorkerRegistration} */
  let reg;
  try {
    reg = await container.register(SW_URL);
  } catch {
    return null; // offline mode is a bonus: the app works without it
  }

  /* Does this page run old code once a new helper takes charge? Only if the page itself came out of an older box of
     app files. So, once at the start, the helper in charge is asked which box it serves (WHICH_SHELL in sw.js), and
     when another helper takes charge, it is asked too: a different box means the page runs old code.
     No helper in charge at the start (first visit): the page came from the internet, and the first install takes
     charge silently. The old v0.13 helper never answers the question: it fetched every page fresh from the internet,
     so the page already runs the newest code, and its one-time replacement (replaceOldHelper in sw.js) reloads
     nothing; from then on the helper that replaced it serves this page's box. */
  const startHelper = container.controller;
  /** The box of app files this page's code came from; null while not known. */
  let myShell = startHelper ? askShell(startHelper) : Promise.resolve(null);
  let updateTapped = false; // this page's own Update button: reload as soon as the new version is in charge
  let reloading = false;

  /** Reload now: for this page's own Update button (the page asked for it, after any question of its own). */
  const reloadNow = () => {
    reloading = true;
    location.reload();
  };

  /** Reload once the page is free: for a new version switched on from another tab. */
  const reloadWhenFree = () => {
    if (reloading) return;
    reloading = true;
    const tryNow = () => {
      if (isBusy(busy)) return false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      location.reload();
      return true;
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') tryNow();
    };
    const timer = setInterval(tryNow, BUSY_RECHECK_MS);
    document.addEventListener('visibilitychange', onVisible);
    tryNow();
  };

  container.addEventListener('controllerchange', async () => {
    if (updateTapped) {
      reloadNow(); // also on a page that opened without a helper
      return;
    }
    if (reloading || !startHelper) return;
    const mine = await myShell;
    const now = container.controller;
    if (!mine) {
      // the one-time replacement of the old v0.13 helper: this page already runs the code the new helper serves
      if (now) myShell = askShell(now);
      return;
    }
    if (!now || (await askShell(now)) !== mine) reloadWhenFree();
  });

  /** @param {ServiceWorker} worker */
  const switchTo = worker => () => {
    updateTapped = true;
    const next = reg.waiting || worker;
    if (next.state === 'installed') next.postMessage({ type: 'SKIP_WAITING' });
    else if (next.state !== 'activating') reloadNow(); // already in charge (switched from another tab)
  };

  /** @param {ServiceWorker} worker  a new version, packed and waiting */
  const decide = async worker => {
    // A helper was in charge at the start but never said which box it serves: it is the old v0.13 helper, and this
    // new version replaces it by itself (replaceOldHelper in sw.js) while this page already runs the newest code.
    // (Read now, before the replacement: versions after it are offered as usual.)
    if (startHelper && !(await myShell)) return false;
    // gone on by itself: nothing to offer
    if (worker.state !== 'installed') return false;
    onUpdate(switchTo(worker));
    return true;
  };
  /** @type {WeakMap<ServiceWorker, Promise<boolean>>} the page hears about each new version once */
  const offers = new WeakMap();
  /** @param {ServiceWorker} worker */
  const offer = worker => {
    let offered = offers.get(worker);
    if (!offered) {
      offered = decide(worker);
      offers.set(worker, offered);
    }
    return offered;
  };

  /** @param {ServiceWorker} worker  a new version, downloading: offered once it is packed */
  const watchNew = worker => {
    worker.addEventListener('statechange', () => {
      if (worker.state === 'installed' && container.controller) offer(worker);
    });
  };
  if (reg.waiting && startHelper) offer(reg.waiting);
  // the browser may have found a new version by itself while this page was opening (it looks on every fresh start)
  if (reg.installing) watchNew(reg.installing);
  reg.addEventListener('updatefound', () => {
    if (reg.installing) watchNew(reg.installing);
  });

  const look = oneAtATime(async () => {
    const result = await checkRegistration(reg, {
      online: () => navigator.onLine !== false,
      controlled: () => Boolean(container.controller),
      offer,
      timeoutMs: CHECK_TIMEOUT_MS,
    });
    if (result !== 'offline') store.set(LAST_CHECK_KEY, Date.now());
    return result;
  });
  /** Look by itself, unless the last look is more recent than `gap`. */
  const lookIfDue = (/** @type {number} */ gap) => {
    if (Date.now() - lastCheck() >= gap) look();
  };

  if (startHelper) lookIfDue(START_GAP_MS);
  else store.set(LAST_CHECK_KEY, Date.now()); // a first visit: the page came straight from the internet
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') lookIfDue(AGAIN_GAP_MS);
  });
  addEventListener('pageshow', event => {
    if (event.persisted) lookIfDue(AGAIN_GAP_MS); // brought back by Back, from the browser's memory
  });
  addEventListener('online', () => lookIfDue(AGAIN_GAP_MS));
  setInterval(() => {
    if (document.visibilityState === 'visible') lookIfDue(AGAIN_GAP_MS);
  }, CHECK_EVERY_MS);

  return { reg, look };
}
