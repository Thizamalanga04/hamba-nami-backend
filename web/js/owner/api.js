/* Talking to the server (worker/index.js) as the owner: publish and take down routes, rider reviews, rider feedback.
   The page acts as the owner in one of two ways, like a door that opens with a key or with a fingerprint:
     - 'key':     the owner key, typed in step 1. It stays in this file's pocket (a variable here), never on the page or
                  on `window`. It is written to the phone's storage only when the owner ticks "Remember on this phone";
                  otherwise it is kept for this browser tab only and forgotten when the tab closes.
     - 'account': the owner's own Hamba nami account, signed in with a passkey in the rider app. The session travels in
                  a cookie the page cannot read, so no key is sent at all. */
import { FetchError, fetchJSON } from '../shared/fetch.js';

/** @typedef {import('./data.js').Line} Line */
/** @typedef {import('../permit.js').PublishLine} PublishLine */
/** @typedef {import('../shared/community-rules.js').Review} Review */
/** @typedef {'none' | 'key' | 'account'} Access how this page acts as the owner */

/**
 * A rider signed in to Hamba nami on this phone (GET /api/me).
 * @typedef {object} Me
 * @property {string} name the nickname
 * @property {string} role 'rider', 'owner' (or later 'association')
 */

/**
 * One line riders voted on (GET /api/owner/reviews).
 * @typedef {object} ReviewSummary
 * @property {string} line the line's id
 * @property {Review} review
 * @property {number} suggestions how many other ways riders suggested
 * @property {number} at the last vote or suggestion (ms)
 */

/**
 * Everything riders said about one line (GET /api/owner/review/<id>).
 * @typedef {object} ReviewDetail
 * @property {Review} review
 * @property {Array<{ id: string, pts: [number, number][], votes: number, at: number, hidden: boolean }>} suggestions
 * @property {Array<{ acct: string, name: string, choice: string, reason: string | null, rode: boolean, at: number,
 *   blocked: boolean }>} votes
 */

/**
 * Something a rider sent from the app's feedback form (GET /api/owner/feedback).
 * @typedef {object} FeedbackItem
 * @property {string} id
 * @property {string} kind one of FEEDBACK_KINDS
 * @property {string | null} line the taxi line it is about, if any
 * @property {string} text
 * @property {[number, number] | null} p a spot on the map the rider chose to send, if any
 * @property {string} v the app version
 * @property {number} at ms
 * @property {string | null} name the rider's nickname, when they were signed in
 */

/* Saved as a plain string under this name (not through shared/storage.js, which stores JSON),
   so a key the owner already saved with an earlier version of this page still works. */
const SAVED_KEY = 'hn-owner-key';
const TIMEOUT = 15000;
/** A route line can be a few hundred KB: allow more time on a slow connection. */
const PUBLISH_TIMEOUT = 30000;
/** The local test server and other static hosts answer like this: there is no API there. */
const NOT_LIVE = new Set([404, 405, 501]);

let ownerKey = '';
/** @type {Access} */
let access = 'none';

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

/** How this page acts as the owner right now. */
export const ownerAccess = () => access;

/** Can this page act as the owner: signed in as the owner, or with a key typed? */
export const hasAccess = () => access === 'account' || hasOwnerKey();

/**
 * The owner's session (signed in with their passkey) is the way in from now on: no key is sent.
 * @param {Access} how
 */
export function setAccess(how) {
  access = how;
}

/**
 * The key goes with every request, unless the owner's own session does the job (then no key leaves the phone).
 * @param {Record<string, string>} [extra]
 */
const ownerHeaders = (extra = {}) =>
  access === 'account' ? { ...extra } : { Authorization: `Bearer ${ownerKey}`, ...extra };

/**
 * One request to the server as the owner.
 * @param {string} path below /api/
 * @param {{ method?: string, body?: unknown, timeout?: number, headers?: Record<string, string> }} [options]
 *   headers: used instead of the owner's (for the requests that must or must not carry the key)
 */
function ownerRequest(path, { method = 'GET', body, timeout = TIMEOUT, headers } = {}) {
  const json = body === undefined ? {} : { 'Content-Type': 'application/json' };
  /** @type {RequestInit & { timeout: number }} */
  const init = { method, headers: { ...(headers ?? ownerHeaders()), ...json }, cache: 'no-store', timeout };
  if (body !== undefined) init.body = JSON.stringify(body);
  return fetchJSON(`api/${path}`, init);
}

/** Ask the server whether the key is right. Resolves when it is; throws a FetchError when not. */
export const checkKey = () => ownerRequest('owner', { headers: { Authorization: `Bearer ${ownerKey}` } });

/**
 * Is a rider signed in to Hamba nami on this phone, and who? Never throws: no answer counts as nobody.
 * @returns {Promise<Me | null>}
 */
export async function signedInRider() {
  try {
    const body = await ownerRequest('me', { headers: {} });
    return body?.me && typeof body.me.name === 'string' ? body.me : null;
  } catch {
    return null;
  }
}

/**
 * Does the owner's own session open the owner actions? Asked without a key. Never throws.
 * @returns {Promise<boolean>}
 */
export async function sessionIsOwner() {
  try {
    const body = await ownerRequest('owner', { headers: {} });
    return body?.ok === true && body.via === 'account';
  } catch {
    return false;
  }
}

/** Link the rider account signed in on this phone to the owner (needs the right key). Resolves with { me }. */
export const linkPasskey = () =>
  ownerRequest('me/owner', { method: 'POST', headers: { Authorization: `Bearer ${ownerKey}` } });

/**
 * Publish one route line (or replace the one with the same id).
 * @param {PublishLine} line made by permit.js toLine(); worker/lines.js decides what is stored
 */
export const publishLine = line => ownerRequest('lines', { method: 'POST', body: line, timeout: PUBLISH_TIMEOUT });

/**
 * Take a published route down. Riders get the estimated route back.
 * @param {string} id
 */
export const takeDown = id => ownerRequest(`lines/${encodeURIComponent(id)}`, { method: 'DELETE' });

/**
 * Every published route. Anyone may read these; riders' phones load them too.
 * @returns {Promise<Line[]>}
 */
export async function listPublished() {
  const body = await fetchJSON('api/lines', { cache: 'no-store', timeout: TIMEOUT });
  return Array.isArray(body?.lines) ? body.lines : [];
}

/** @returns {Promise<ReviewSummary[]>} newest activity first */
export async function listReviews() {
  const body = await ownerRequest('owner/reviews');
  return Array.isArray(body?.lines) ? body.lines : [];
}

/**
 * @param {string} lineId
 * @returns {Promise<ReviewDetail>}
 */
export async function getReview(lineId) {
  const body = await ownerRequest(`owner/review/${encodeURIComponent(lineId)}`);
  return {
    review: body?.review ?? null,
    suggestions: Array.isArray(body?.suggestions) ? body.suggestions : [],
    votes: Array.isArray(body?.votes) ? body.votes : [],
  };
}

/**
 * Hide a way riders suggested: riders no longer see it and its votes stop counting.
 * @param {string} id
 */
export const hideSuggestion = id => ownerRequest(`owner/suggestions/${encodeURIComponent(id)}`, { method: 'DELETE' });

/**
 * Remove every vote and suggested way of a line (and the reputation riders earned from them).
 * @param {string} lineId
 */
export const resetVotes = lineId =>
  ownerRequest(`owner/review/${encodeURIComponent(lineId)}/reset`, { method: 'POST' });

/**
 * Block or unblock a rider: a blocked rider's votes weigh nothing.
 * @param {string} acct
 * @param {boolean} blocked
 */
export const blockRider = (acct, blocked) =>
  ownerRequest(`owner/accounts/${encodeURIComponent(acct)}/block`, { method: 'POST', body: { blocked } });

/** @returns {Promise<FeedbackItem[]>} newest first */
export async function listFeedback() {
  const body = await ownerRequest('owner/feedback');
  return Array.isArray(body?.items) ? body.items : [];
}

/** @param {string} id */
export const deleteFeedback = id => ownerRequest(`owner/feedback/${encodeURIComponent(id)}`, { method: 'DELETE' });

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
  if (error.status === 401 && access === 'account') {
    return 'You are signed out of Hamba nami. Sign in again with your passkey, or type the owner key in step 1.';
  }
  if (error.status === 401) return 'That owner key is not right. Check it in step 1.';
  if (error.status === 429) return 'Too many wrong owner keys. Owner actions are paused for an hour.';
  if (error.status === 503) return serverSaid || 'Publishing is not switched on yet.';
  return serverSaid || `The server could not do that (error ${error.status}).`;
}
