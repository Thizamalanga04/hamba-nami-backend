/* Talking to the server (worker/index.js) as the owner: publish and take down routes, rider reviews, rider feedback.
   The page acts as the owner in one of two ways, like a door that opens with a key or with a fingerprint:
     - 'key':     the owner key, typed in step 1. It stays in this file's pocket (a variable here), never on the page or
                  on `window`. It is written to the phone's storage only when the owner ticks "Remember on this phone";
                  otherwise it is kept for this browser tab only and forgotten when the tab closes.
     - 'account': the owner's own Hamba nami account, signed in with a passkey in the rider app. The session travels in
                  a cookie the page cannot read, so no key is sent at all.
   While the page has owner access it also leaves a note on the phone, hn.ownerDevice = '1', so the rider app shows its
   owner rows in the menu (the note holds no secret: this page still asks the server for every owner action). */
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

/**
 * How one province is doing (GET /api/owner/coverage).
 * @typedef {object} ProvinceCoverage
 * @property {number} asks riders who asked for routes there
 * @property {number} routes taxi routes riders sent from there
 * @property {number} published published permit routes there
 * @property {number} confirmed lines riders confirmed
 * @property {number} disputed lines riders say may be wrong (CHECK)
 * @property {number} open lines with votes, not decided yet
 */

/**
 * A route a rider recorded and sent ("Add a taxi route I ride"), as the coverage list has it (no track).
 * @typedef {object} SentRoute
 * @property {string} id
 * @property {string} province a PROVINCE_NAMES code
 * @property {string} from typed by the rider
 * @property {string} to typed by the rider
 * @property {string} [board] the words on the taxi's sign, if the rider typed them
 * @property {number} length_m
 * @property {number} created ms
 * @property {'guest' | 'rider'} by
 * @property {[number, number]} a the first point
 * @property {[number, number]} b the last point
 */

/**
 * Where routes are confirmed, disputed, missing or asked for (GET /api/owner/coverage).
 * @typedef {object} Coverage
 * @property {Record<string, ProvinceCoverage>} provinces by province code
 * @property {Array<{ c: [number, number], province: string, asks: number }>} cells the ~5 km areas riders asked
 *   for routes in, most asked first
 * @property {SentRoute[]} routes newest first
 */

/**
 * The price of one taxi line, for one rider, one way (GET /api/owner/fares). Owner-only: riders get only confirmed
 * prices, without the association or the note.
 * @typedef {object} Fare
 * @property {string} line the line's id
 * @property {number | null} cents e.g. 1850 for R 18.50; null: no price typed yet
 * @property {boolean} confirmed the owner checked it with the taxi association (only then do riders see it)
 * @property {string} association the association that said so ('' when not typed)
 * @property {string} note the owner's own note ('' when none)
 * @property {number} [updated] when it was last saved (ms)
 */

/* Saved as a plain string under this name (not through shared/storage.js, which stores JSON),
   so a key the owner already saved with an earlier version of this page still works. */
const SAVED_KEY = 'hn-owner-key';
const TIMEOUT = 15000;
/** A route line can be a few hundred KB: allow more time on a slow connection. */
const PUBLISH_TIMEOUT = 30000;
/** The local test server and other static hosts answer like this: there is no API there. */
const NOT_LIVE = new Set([404, 405, 501]);
/** The note for the rider app's menu (contract v0.16): '1' while this phone has owner access. */
const OWNER_DEVICE = 'hn.ownerDevice';

let ownerKey = '';
/** @type {Access} */
let access = 'none';
/** @type {() => void} told when the server says this page is not the owner any more (401) */
let accessLost = () => {};

/**
 * Leave (or take away) the note that tells the rider app this phone is the owner's.
 * @param {boolean} on
 */
export function markOwnerDevice(on) {
  tryStorage(() => (on ? localStorage.setItem(OWNER_DEVICE, '1') : localStorage.removeItem(OWNER_DEVICE)), undefined);
}

/**
 * Be told when an owner request is refused (401): the key is wrong now, or the owner's session ended.
 * @param {() => void} listener
 */
export function onAccessLost(listener) {
  accessLost = listener;
}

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
async function ownerRequest(path, { method = 'GET', body, timeout = TIMEOUT, headers } = {}) {
  const json = body === undefined ? {} : { 'Content-Type': 'application/json' };
  /** @type {RequestInit & { timeout: number }} */
  const init = { method, headers: { ...(headers ?? ownerHeaders()), ...json }, cache: 'no-store', timeout };
  if (body !== undefined) init.body = JSON.stringify(body);
  try {
    return await fetchJSON(`api/${path}`, init);
  } catch (error) {
    // an owner request refused: this page is not the owner any more (requests with their own headers decide this
    // themselves: "who is signed in" is asked without a key, and a refused link only means signed out)
    if (!headers && error instanceof FetchError && error.status === 401) accessLost();
    throw error;
  }
}

/** Ask the server whether the key is right. Resolves when it is; throws a FetchError when not. */
export async function checkKey() {
  try {
    return await ownerRequest('owner', { headers: { Authorization: `Bearer ${ownerKey}` } });
  } catch (error) {
    if (error instanceof FetchError && error.status === 401) accessLost();
    throw error;
  }
}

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

/** Forget the key typed or kept on this phone (the owner's passkey session, if any, is not touched). */
export function forgetOwnerKey() {
  setOwnerKey('', false);
  if (access === 'key') access = 'none';
}

/**
 * Take a published route down. Riders get the estimated route back.
 * @param {string} id
 */
export const takeDown = id => ownerRequest(`lines/${encodeURIComponent(id)}`, { method: 'DELETE' });

/**
 * Every published route. With owner access, the owner's list (GET /api/owner/lines), which also has the last 4
 * characters of each route's permit number; otherwise the list riders' phones load (GET /api/lines), without them.
 * @returns {Promise<Line[]>}
 */
export async function listPublished() {
  // only once a way in was checked: a key typed but not checked yet is never sent (wrong keys pause owner actions)
  if (access !== 'none') {
    try {
      const body = await ownerRequest('owner/lines');
      return Array.isArray(body?.lines) ? body.lines : [];
    } catch (error) {
      // an older server has no owner list, and a refused key still may read the public one
      if (!(error instanceof FetchError) || ![401, 404, 405].includes(error.status)) throw error;
    }
  }
  const body = await fetchJSON('api/lines', { cache: 'no-store', timeout: TIMEOUT });
  return Array.isArray(body?.lines) ? body.lines : [];
}

/**
 * The published routes made from this permit before (both directions), so publishing now updates them. The number
 * goes in the request's body only: never in the address, the phone's storage or a log.
 * @param {string} number the permit number the owner confirmed
 * @returns {Promise<Array<{ id: string, name: string, toward: string }>>} [] from a server that cannot tell yet
 */
export async function matchPermit(number) {
  try {
    const body = await ownerRequest('owner/permit-match', { method: 'POST', body: { number } });
    return Array.isArray(body?.lines) ? body.lines.filter(line => line && typeof line.id === 'string') : [];
  } catch (error) {
    if (isNotLiveSite(error)) return []; // an older server, or the local test server: nothing to match
    throw error;
  }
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

/** @returns {Promise<Coverage>} */
export async function coverage() {
  const body = await ownerRequest('owner/coverage');
  return {
    provinces: body?.provinces && typeof body.provinces === 'object' ? body.provinces : {},
    cells: Array.isArray(body?.cells) ? body.cells : [],
    routes: Array.isArray(body?.routes) ? body.routes : [],
  };
}

/**
 * One route a rider sent, with its track.
 * @param {string} id
 * @returns {Promise<SentRoute & { pts: [number, number][] }>}
 */
export async function route(id) {
  const body = await ownerRequest(`owner/routes/${encodeURIComponent(id)}`);
  const sent = body?.route;
  if (!sent || !Array.isArray(sent.pts)) {
    const error = 'The server sent no track for that route.';
    throw new FetchError(error, 502, { error });
  }
  return sent;
}

/**
 * Delete a route a rider sent, for good.
 * @param {string} id
 */
export const deleteRoute = id => ownerRequest(`owner/routes/${encodeURIComponent(id)}`, { method: 'DELETE' });

/**
 * One fare as the server sent it, made safe to use (anything odd becomes "nothing typed").
 * @param {any} raw
 * @param {string} [line] the line, when the server keyed the fares by line
 * @returns {Fare | null}
 */
function fareOf(raw, line = raw?.line) {
  if (!raw || typeof raw !== 'object' || typeof line !== 'string' || !line) return null;
  const cents = Number.isInteger(raw.cents) && raw.cents > 0 ? raw.cents : null;
  return {
    line,
    cents,
    confirmed: raw.confirmed === true && cents !== null,
    association: typeof raw.association === 'string' ? raw.association : '',
    note: typeof raw.note === 'string' ? raw.note : '',
    updated: Number.isFinite(raw.updated) ? raw.updated : undefined,
  };
}

/**
 * Every price the owner typed, confirmed or not, by line (GET /api/owner/fares).
 * @returns {Promise<Map<string, Fare>>}
 */
export async function fares() {
  const body = await ownerRequest('owner/fares');
  const list = body?.fares;
  /** @type {Map<string, Fare>} */
  const byLine = new Map();
  // a list of fares, or an object keyed by line: both are read
  const entries = Array.isArray(list)
    ? list.map(raw => fareOf(raw))
    : list && typeof list === 'object'
      ? Object.entries(list).map(([line, raw]) => fareOf(raw, line))
      : [];
  for (const fare of entries) if (fare) byLine.set(fare.line, fare);
  return byLine;
}

/**
 * Save the price of a line (a placeholder, or confirmed with the association).
 * @param {string} line the line's id
 * @param {{ cents: number | null, confirmed: boolean, association: string, note: string }} body
 * @returns {Promise<Fare>} what the server kept
 */
export async function saveFare(line, body) {
  const answer = await ownerRequest(`owner/fares/${encodeURIComponent(line)}`, {
    method: 'PUT',
    body: { line, ...body },
  });
  return fareOf(answer?.fare, line) ?? { line, ...body, updated: Date.now() };
}

/**
 * Remove the price of a line: riders see "Price: coming soon" again.
 * @param {string} line
 */
export const clearFare = line => ownerRequest(`owner/fares/${encodeURIComponent(line)}`, { method: 'DELETE' });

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
 * Did our server say the thing asked for is not there (any more)? A 404 with the server's own words, on a page that
 * already loaded the list it came from (the local test server's 404 means "no API here": callers ask this only
 * once their list loaded from the live server).
 * @param {unknown} error
 */
export const isGone = error =>
  error instanceof FetchError && error.status === 404 && typeof error.body?.error === 'string';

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
    return 'You are signed out of Hamba nami. Sign in again with your passkey, or type the owner key in Owner access.';
  }
  if (error.status === 401) return 'That owner key is not right. Check it in Owner access.';
  if (error.status === 429) return 'Too many wrong owner keys. Owner actions are paused for an hour.';
  if (error.status === 503) return serverSaid || 'Publishing is not switched on yet.';
  return serverSaid || `The server could not do that (error ${error.status}).`;
}
