/* Backing up your trips to your account, only when the rider is signed in and turned backup on. The trips and Home
   and Work go to the server; the start hours never leave the phone. Like a notebook kept at the server: read it at
   start and after signing in, add what this phone knows, and write it back; after each change here, write it again a
   few seconds later. One request at a time; with no signal, again once the phone is back online.
   What to keep and whether to write are decided by pure functions in trips.js (reconcile, backupBody). */
import { api, ApiError } from '../shared/api.js';
import { checkPlace } from '../shared/community-rules.js';
import { is } from '../shared/storage.js';
import { onAccountChange } from './account.js';
import { invalidate, onRender } from './render.js';
import { S, storage } from './state.js';
import { backupBody, checkTrips, placesKey, reconcile } from './trips.js';

/** @typedef {import('../shared/community-rules.js').Trip} Trip */
/** @typedef {import('./trips.js').Places} Places */

/** Changes are written this long after the last one, so a few taps in a row make one request. */
const SEND_AFTER_MS = 4000;
/** After no answer or a busy server, try again this long after (or as soon as the phone is back online). */
const RETRY_MS = 60000;

/**
 * What this phone knows about the backup (storage 'tripsSync').
 * @typedef {object} SyncMarks
 * @property {number} synced the backup's `updated` when this phone last read or wrote it
 * @property {boolean} dirty the trips or Home/Work changed here since they were last written
 */

/** @type {SyncMarks} */
let marks = { synced: 0, dirty: false };
/** signed in with backup on */
let on = false;
/** counts sign-ins and sign-outs: an answer that comes back after one is about another account, and is dropped */
let session = 0;
/** the backup was read since backup was switched on (it is read before anything is written) */
let pulled = false;
/** a request is on its way */
let busy = false;
/** something asked for a request while one was on its way */
let again = false;
/** counts changes, to tell whether one happened while a request was on its way */
let changes = 0;
/** @type {ReturnType<typeof setTimeout> | undefined} */
let timer;
/** words for the rider when the last try failed */
let problem = '';
/** Home and Work as last seen, to notice when they change */
let placesSeen = '';
/** @type {(trips: Trip[]) => void} keeps trips read from the backup (tripsui.js) */
let restore = () => {};

function loadMarks() {
  // Marks without trips are left over from "Delete my data": start afresh, so the backup is read, not overwritten.
  if (storage.get('trips', null) === null) return { synced: 0, dirty: false };
  const saved = storage.get('tripsSync', {}, is.object);
  return { synced: Number.isFinite(saved.synced) ? Number(saved.synced) : 0, dirty: saved.dirty === true };
}

const saveMarks = () => storage.set('tripsSync', marks);

/**
 * Home and Work made safe to keep and send, leaving out what is missing or damaged.
 * @param {Record<string, unknown>} value
 * @returns {Places}
 */
function safePlaces(value) {
  /** @type {Places} */
  const places = {};
  const home = checkPlace(value.home);
  const work = checkPlace(value.work);
  if (home) places.home = home;
  if (work) places.work = work;
  return places;
}

/** Home and Work on this phone, as they are backed up. */
const placesOnPhone = () => safePlaces(S.saved);

/** Home and Work from the backup, for a phone that has none (a new phone, or after "Delete my data"). */
function fillPlaces(/** @type {Places} */ places) {
  let filled = false;
  for (const key of /** @type {const} */ (['home', 'work'])) {
    const place = places[key];
    if (!S.saved[key] && place) {
      S.saved[key] = place;
      filled = true;
    }
  }
  if (!filled) return;
  storage.set('saved', S.saved);
  placesSeen = placesKey(placesOnPhone());
  invalidate();
}

/** Run a request in `ms`, replacing any that was waiting. */
function soon(/** @type {number} */ ms) {
  clearTimeout(timer);
  timer = setTimeout(run, ms);
}

/** Read the backup, keep what reconcile() says, and write back when the two differ. */
async function pull() {
  const mine = session;
  const got = (await api('me/trips')) || {};
  if (mine !== session) return;
  const backup = {
    trips: checkTrips(got.trips),
    places: safePlaces(is.object(got.places) ? got.places : {}),
    updated: Number(got.updated) || 0,
  };
  const result = reconcile({ trips: S.trips, places: placesOnPhone(), ...marks }, backup);
  pulled = true;
  marks = { synced: backup.updated, dirty: result.send };
  saveMarks();
  restore(result.trips);
  fillPlaces(result.places);
  if (result.send) await push();
}

/** Write this phone's trips and Home/Work to the backup. */
async function push() {
  const mine = session;
  const at = changes;
  const body = backupBody(S.trips, placesOnPhone(), Date.now());
  const answer = await api('me/trips', { method: 'PUT', body });
  if (mine !== session) return;
  marks.synced = Number(answer && answer.updated) || body.updated;
  if (changes === at) marks.dirty = false; // else a change came in meanwhile: it is written next
  saveMarks();
}

/** The last try failed: say why, and try again later when that can help. */
function failed(/** @type {ApiError} */ err) {
  problem = err.status === 0 ? 'No signal. Your trips are backed up when you are online again.' : err.message;
  if (err.status === 0 || err.status === 429 || err.status >= 500) soon(RETRY_MS);
  // signed out, or backup turned off on the server: stop until the account changes again
  if (err.status === 401 || err.status === 409) on = false;
}

async function run() {
  if (!on) return;
  if (busy) {
    again = true;
    return;
  }
  busy = true;
  const mine = session;
  try {
    if (!pulled) await pull();
    else if (marks.dirty) await push();
    if (mine === session) problem = '';
  } catch (err) {
    if (!(err instanceof ApiError)) throw err; // a mistake in the app: the error log keeps it
    if (mine === session) failed(err);
  } finally {
    busy = false;
    invalidate(); // the trips list says how the backup is doing
    if (again) {
      again = false;
      soon(SEND_AFTER_MS);
    }
  }
}

/** Sign in, sign out, backup switched on or off. */
function follow(/** @type {import('./state.js').Me | null} */ me) {
  const now = !!(me && me.backup);
  if (now === on) return;
  on = now;
  session++;
  pulled = false;
  problem = '';
  clearTimeout(timer);
  if (on) soon(0);
}

/** Home or Work changed on this phone (they are set in actions.js): back them up too. */
function watchPlaces() {
  const key = placesKey(placesOnPhone());
  if (key === placesSeen) return;
  placesSeen = key;
  backupChanged();
}

/**
 * Start-up: follow the account, and write when the app goes to the background with changes not yet written.
 * @param {(trips: Trip[]) => void} keepTrips keeps the trips read from the backup on the phone (not as a change)
 */
export function startBackup(keepTrips) {
  restore = keepTrips;
  marks = loadMarks();
  placesSeen = placesKey(placesOnPhone());
  onAccountChange(follow);
  follow(S.me);
  onRender(watchPlaces);
  addEventListener('online', () => {
    if (on && (!pulled || marks.dirty)) soon(0);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && on && pulled && marks.dirty) soon(0);
  });
}

/** The trips changed on this phone: write them to the backup a few seconds from now. */
export function backupChanged() {
  changes++;
  if (!marks.dirty) {
    marks.dirty = true;
    saveMarks();
  }
  if (on) soon(SEND_AFTER_MS);
}

/**
 * How the backup is doing, for the trips list.
 * @returns {{ state: 'guest' | 'off' | 'waiting' | 'saved' | 'problem', message?: string }}
 */
export function backupStatus() {
  if (!S.me) return { state: 'guest' };
  if (!S.me.backup) return { state: 'off' };
  if (problem) return { state: 'problem', message: problem };
  if (!pulled || marks.dirty) return { state: 'waiting' };
  return { state: 'saved' };
}
