/* Installs the offline helper (web/sw.js) and tells the page when a new version of the app is ready.
   Used by both pages: the rider app (js/app/main.js) and the owner page (js/owner/main.js).
   The new version is used after the person taps "Update", and the page never reloads in the middle of a trip. */

const CHECK_EVERY_MS = 60 * 60 * 1000;
/** While the page is busy (a trip in Go mode), look again this often whether it is free to reload. */
const BUSY_RECHECK_MS = 5000;
/** How long to wait for the offline helper to say which version of the app it serves. */
const ASK_TIMEOUT_MS = 10000;

/* The offline helper lives in web/, two folders up from this file. Worked out from this file's own address, not the
   page's, so it is the same helper (and the same reach: the whole app) whether the page is /, /owner or /owner.html. */
const SW_URL = new URL('../../sw.js', import.meta.url).href;

/** On this computer during development the offline copy would hide every edit: off unless the address has ?sw */
const isDev = () => /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) && !/[?&]sw\b/.test(location.search);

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

/**
 * @typedef {object} UpdateOptions
 * @property {(apply: () => void) => void} onUpdate  called when a new version is ready; `apply` switches to it
 * @property {() => boolean} [busy]  true while a reload would lose something (a trip in Go mode): the page then
 *   waits and reloads once it is free again
 */

/**
 * @param {UpdateOptions} options
 * @returns {Promise<ServiceWorkerRegistration | null>}
 */
export async function registerServiceWorker({ onUpdate, busy = () => false }) {
  if (!('serviceWorker' in navigator) || !location.protocol.startsWith('http') || isDev()) return null;
  const container = navigator.serviceWorker;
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
  const offer = async worker => {
    // A helper was in charge at the start but never said which box it serves: it is the old v0.13 helper, and this
    // new version replaces it by itself (replaceOldHelper in sw.js) while this page already runs the newest code.
    // (Read now, before the replacement: versions after it are offered as usual.)
    if (startHelper && !(await myShell)) return;
    // gone on by itself: nothing to offer
    if (worker.state !== 'installed') return;
    onUpdate(switchTo(worker));
  };

  if (reg.waiting && startHelper) offer(reg.waiting);
  reg.addEventListener('updatefound', () => {
    const next = reg.installing;
    if (!next) return;
    next.addEventListener('statechange', () => {
      if (next.state === 'installed' && container.controller) offer(next);
    });
  });
  // apps left open for days still hear about updates
  let lastCheck = Date.now();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && Date.now() - lastCheck > CHECK_EVERY_MS) {
      lastCheck = Date.now();
      reg.update().catch(() => {});
    }
  });
  return reg;
}
