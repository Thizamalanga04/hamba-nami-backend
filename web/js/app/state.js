/* What the rider app knows right now, in one object, plus what it keeps on the phone between visits.
   Screens read it and draw; actions change it and ask for a redraw (render.js invalidate()). */
import { createStorage, is } from '../shared/storage.js';
import { isFresh } from './recorder.js';

/** @typedef {import('../geo.js').LngLat} LngLat */
/** @typedef {import('../planner.js').Network} Network */
/** @typedef {import('../planner.js').Option} Option */
/** @typedef {'home' | 'search' | 'pick' | 'preview' | 'ride' | 'review' | 'record'} View */
/** @typedef {'to' | 'from' | 'home' | 'work'} Purpose what a search or a map pick is choosing */
/** @typedef {'off' | 'asking' | 'on' | 'outside' | 'denied' | 'unsupported'} GpsState */
/** @typedef {'change' | 'walk' | 'short'} Preference */

/**
 * @typedef {object} Place
 * @property {string} name
 * @property {LngLat} p
 * @property {string} kind 'gps' | 'pin' | 'stop' | a search kind
 * @property {string} [sub] second line in lists
 */

/**
 * The signed-in rider, as GET /api/me describes them; null for a guest. A guest pass (role 'guest', see S.guest) is
 * never kept here: the app treats it as not signed in.
 * @typedef {object} Me
 * @property {string} name the nickname they chose
 * @property {string} since when they joined, 'YYYY-MM'
 * @property {'rider' | 'owner' | 'association' | 'guest'} role
 * @property {boolean} backup their trips are backed up to their account
 * @property {number} votes how many lines they voted on
 * @property {number} agreed votes that agreed with what riders decided
 * @property {import('../shared/community-rules.js').Level} level
 */

/** What riders decided about one line, from GET /api/lines. @typedef {{ s: string, y: number, n: number }} LineReview */

/** The phone's storage for this app; every key starts with "hn-". */
export const storage = createStorage('hn-');

/** @param {unknown} v @returns {v is Place} */
const isPlace = v => is.object(v) && is.string(v.name) && is.point(v.p) && is.string(v.kind);
/** @param {unknown} v @returns {v is Preference} */
const isPreference = v => v === 'change' || v === 'walk' || v === 'short';

/** Keys used by versions before v0.11 that held location data: removed on start. */
const OLD_KEYS = ['prefs'];

/** Read what is saved, dropping anything damaged or stale. */
function loadSaved() {
  for (const k of OLD_KEYS) storage.remove(k);
  const saved = storage.get('saved', {}, is.object);
  /** @type {{ home?: Place, work?: Place }} */
  const places = {};
  if (isPlace(saved.home)) places.home = saved.home;
  if (isPlace(saved.work)) places.work = saved.work;
  const recent = storage.get('recent', [], Array.isArray).filter(isPlace).slice(0, 8);
  if (!isFresh(storage.get('lastRide', null), Date.now())) storage.remove('lastRide');
  // a taxi route the rider recorded and kept to send later (views/record.js): gone after a week like a ride
  if (!isFresh(storage.get('keptRoute', null), Date.now())) storage.remove('keptRoute');
  return { places, recent, pref: storage.get('pref', /** @type {Preference} */ ('change'), isPreference) };
}

const saved = loadSaved();

export const S = {
  /** @type {View} */
  view: 'home',

  /* data */
  /** @type {Network | null} taxi lines, stops and ranks */
  net: null,
  /** @type {any} the planner's prepared network (planner.prepare) */
  graph: null,
  /** the taxi lines could not be loaded (no signal on a first visit): say so instead of "finding the way" */
  netFailed: false,
  /** @type {any} the place search index, loaded on first use */
  places: null,
  /** @type {Record<string, LineReview>} what riders decided about each line (peer review), by line id */
  reviews: {},
  /** @type {Record<string, number>} confirmed prices in cents, by line id (GET /api/lines "fares"; fares.js) */
  fares: {},

  /* the rider */
  /** @type {Me | null} signed in (null: a guest) */
  me: null,
  /** this phone has an anonymous guest pass (a guest who rated a route, sent a route or asked for routes) */
  guest: false,
  /** @type {import('../shared/community-rules.js').Trip[]} trips started and saved (tripsui.js loads them) */
  trips: [],

  /* location */
  /** @type {GpsState} */
  gps: 'off',
  /** @type {{ p: LngLat, acc: number, heading: number | null, t: number } | null} */
  here: null,

  /* the trip */
  /** @type {Place | null} a chosen start; null means "where I am" */
  from: null,
  /** @type {Place | null} */
  to: null,
  /** @type {Option[]} */
  opts: [],
  sel: 0,
  planning: false,
  /** @type {Preference} */
  pref: saved.pref,

  /* saved on the phone */
  /** @type {{ home?: Place, work?: Place }} */
  saved: saved.places,
  /** @type {Place[]} */
  recent: saved.recent,

  /* screens */
  search: {
    /** @type {Purpose} */ for: 'to',
    /** @type {View} */ returnTo: 'home',
    /** @type {import('../search.js').Place[]} */ results: [],
    /** counts each opening of the search screen (it starts empty each time) */
    session: 0,
  },
  pick: {
    /** @type {Purpose} */ for: 'to',
    /** @type {View} */ returnTo: 'home',
    /** @type {LngLat | null} the spot under the cross */ p: null,
    label: '',
  },
  home: {
    fitted: false,
    /** @type {LngLat | null} where "taxis near you" was last worked out */
    nearFrom: null,
    suggestionDismissed: false,
    /** @type {string | null} a taxi line highlighted from the list */
    focusLine: null,
  },
  review: {
    /** @type {string | null} the line being checked (null: the list of lines near you) */
    line: null,
    /** @type {View} */ returnTo: 'home',
  },
  ride: {
    /** @type {import('./trip.js').Step[]} */
    steps: [],
    step: -1,
    /** the camera follows the rider */
    follow: false,
    /** @type {import('./recorder.js').Recording | null} */
    rec: null,
    adShown: false,
  },
};

/** Remember a destination in the recent list (newest first, no duplicates). */
export function rememberPlace(/** @type {Place} */ place) {
  if (place.kind === 'gps') return;
  S.recent = [place].concat(S.recent.filter(r => r.name !== place.name)).slice(0, 8);
  storage.set('recent', S.recent);
}

/* What the owner page (js/owner/api.js) leaves on this phone, outside the 'hn-' settings above: its note that this is
   the owner's phone (the menu's Owner rows) and the owner key, when it is remembered (on the phone or for one tab). */
const OWNER_DEVICE = 'hn.ownerDevice';
const OWNER_KEY = 'hn-owner-key';

/** Has the owner page had owner access on this phone? (The note holds no secret.) */
export function ownerNoteOnPhone() {
  try {
    return localStorage.getItem(OWNER_DEVICE) === '1';
  } catch {
    return false; // storage blocked (private mode)
  }
}

/** Is an owner key kept on this phone or in this tab? */
export function ownerKeyOnPhone() {
  try {
    return !!(localStorage.getItem(OWNER_KEY) || sessionStorage.getItem(OWNER_KEY));
  } catch {
    return false;
  }
}

/** "Delete my data": forget the owner page's note and key too, so a phone that is passed on shows no Owner rows. */
export function forgetOwnerOnPhone() {
  // reaching either store can throw in private mode: each is tried on its own
  for (const kept of [() => localStorage, () => sessionStorage]) {
    try {
      kept().removeItem(OWNER_DEVICE);
      kept().removeItem(OWNER_KEY);
    } catch {
      /* storage blocked: nothing kept there */
    }
  }
}

/** Every key this app stores on the phone, for "Delete my data" (with forgetOwnerOnPhone for the owner page's). */
export const RIDER_KEYS = [
  'saved',
  'recent',
  'pref',
  'rec',
  'lastRide',
  'keptRoute',
  'asked',
  'reports',
  'tip',
  'errors',
  'trips',
  'tripTimes',
  'intro',
  'seenVersion',
  'tripsSync',
];
