/* Talking to the server (worker/index.js) as the owner: check the key, publish a route, take one down, list them.
   The owner key is like a house key: it stays in this file's pocket (a variable here), never on the page or on
   `window`. It is written to the phone's storage only when the owner ticks "Remember on this phone"; otherwise
   it is kept for this browser tab only and forgotten when the tab closes. */
import { FetchError, fetchJSON } from '../shared/fetch.js';

/** @typedef {import('./data.js').Line} Line */

/* Saved as a plain string under this name (not through shared/storage.js, which stores JSON),
   so a key the owner already saved with an earlier version of this page still works. */
const SAVED_KEY = 'hn-owner-key';
const TIMEOUT = 15000;
/** A route line can be a few hundred KB: allow more time on a slow connection. */
const PUBLISH_TIMEOUT = 30000;
/** The local test server and other static hosts answer like this: there is no API there. */
const NOT_LIVE = new Set([404, 405, 501]);

let ownerKey = '';

/**
 * Run a storage call; private browsing and blocked storage throw, which must never break the page.
 * @template T
 * @param {() => T} use
 * @param {T} fallback
 * @returns {T}
 */
function tryStorage(use, fallback) {
  try {
    return use();
  } catch {
    return fallback;
  }
}

/**
 * The key saved on this phone or in this tab, if any. It becomes the key in use.
 * @returns {{ key: string, remembered: boolean }} remembered: it is saved on the phone, not only in the tab
 */
export function loadSavedKey() {
  const onPhone = tryStorage(() => localStorage.getItem(SAVED_KEY), null);
  const inTab = tryStorage(() => sessionStorage.getItem(SAVED_KEY), null);
  ownerKey = onPhone || inTab || '';
  return { key: ownerKey, remembered: !!onPhone };
}

/**
 * Use this key from now on, and keep it where the owner chose.
 * @param {string} key
 * @param {boolean} remember true: keep it on this phone; false: only until this tab is closed
 */
export function setOwnerKey(key, remember) {
  ownerKey = key.trim();
  tryStorage(() => localStorage.removeItem(SAVED_KEY), undefined);
  tryStorage(() => sessionStorage.removeItem(SAVED_KEY), undefined);
  if (!ownerKey) return;
  tryStorage(() => (remember ? localStorage : sessionStorage).setItem(SAVED_KEY, ownerKey), undefined);
}

export const hasOwnerKey = () => ownerKey !== '';

/** @param {Record<string, string>} [extra] */
const ownerHeaders = (extra = {}) => ({ Authorization: `Bearer ${ownerKey}`, ...extra });

/** Ask the server whether the key is right. Resolves when it is; throws a FetchError when not. */
export function checkKey() {
  return fetchJSON('api/owner', { headers: ownerHeaders(), cache: 'no-store', timeout: TIMEOUT });
}

/**
 * Publish one route line (or replace the one with the same id).
 * @param {Line} line made by permit.js toLine(); worker/lines.js decides what is stored
 */
export function publishLine(line) {
  return fetchJSON('api/lines', {
    method: 'POST',
    headers: ownerHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(line),
    cache: 'no-store',
    timeout: PUBLISH_TIMEOUT,
  });
}

/**
 * Take a published route down. Riders get the estimated route back.
 * @param {string} id
 */
export function takeDown(id) {
  return fetchJSON(`api/lines/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: ownerHeaders(),
    cache: 'no-store',
    timeout: TIMEOUT,
  });
}

/**
 * Every route published from a permit. Anyone may read these; riders' phones load them too.
 * @returns {Promise<Line[]>}
 */
export async function listPublished() {
  const body = await fetchJSON('api/lines', { cache: 'no-store', timeout: TIMEOUT });
  return Array.isArray(body?.lines) ? body.lines : [];
}

/**
 * Is this the answer of a server without the owner API (the local test server, a plain static host)?
 * @param {unknown} error
 */
export const isNotLiveSite = error => error instanceof FetchError && NOT_LIVE.has(error.status);

/**
 * One plain sentence for why a server call failed.
 * @param {unknown} error
 * @returns {string}
 */
export function explainError(error) {
  if (!(error instanceof FetchError)) return 'Something went wrong on this phone. Try again.';
  const serverSaid = typeof error.body?.error === 'string' ? error.body.error : '';
  if (error.status === 0) return 'No connection, or the server did not answer. Try again when you have signal.';
  if (isNotLiveSite(error)) return 'Publishing only works on the live site.';
  if (error.status === 401) return 'That owner key is not right. Check it in step 1.';
  if (error.status === 429) return 'Too many wrong owner keys. Owner actions are paused for an hour.';
  if (error.status === 503) return serverSaid || 'Publishing is not switched on yet.';
  return serverSaid || `The server could not do that (error ${error.status}).`;
}
