/* Your trips, worked out without any screen: which trip is which, counting the days each trip is taken (so trips
   that repeat come back by themselves), starred (saved) trips, the trip the rider probably takes about now, and
   joining this phone's list with the copy backed up to the rider's account. Pure functions: each returns new values
   and never changes what it is given. Tested in tests/web/trips.test.js.

   Words used here:
     - a trip: from a start to a destination (Trip in community-rules.js). The start is a place the rider chose, or
       null for "from where I am".
     - a day: the rider's own calendar day as a number (days since 1 January 1970), so a trip just after midnight
       counts on the new day.
     - start hours: on how many days a trip was started in each hour of the day. They stay on this phone and are never
       sent anywhere: they only let home ask "Going to Warwick?" when the rider usually goes there. */
import { checkPlace, checkTrip, LIMITS, metres, scrubText } from '../shared/community-rules.js';

/** @typedef {import('../shared/community-rules.js').Trip} Trip */
/** @typedef {import('../shared/community-rules.js').SavedPlace} SavedPlace */
/** @typedef {import('../shared/community-rules.js').LngLat} LngLat */

/**
 * The two ends of a trip as the app knows them when the rider plans or starts it.
 * @typedef {object} TripEnds
 * @property {SavedPlace | null} from a place the rider chose; null: "from where I am"
 * @property {SavedPlace} to
 * @property {LngLat | null} [here] where the rider is (tells "from where I am" trips apart)
 */

/** Start hours: for each trip id, 24 numbers (on how many days it was started in each hour). @typedef {Record<string, number[]>} TripTimes */

/** A rider's trips and their start hours. @typedef {{ trips: Trip[], times: TripTimes }} TripLog */

/** Home and Work as they are backed up. @typedef {{ home?: SavedPlace, work?: SavedPlace }} Places */

export const TRIPS = Object.freeze({
  /** a trip repeats once it was started on this many different days */
  recurringDays: 2,
  /** "usual about now": started within an hour of now on at least this many days... */
  usualDays: 2,
  /** ...which are at least this share of all the days counted for it (an odd late trip is not a habit) */
  usualShare: 0.25,
  /** no "Going to ...?" for a place the rider is already this close to (metres) */
  atDestinationM: 300,
  /** a trip with a chosen start is suggested only this close to that start, when we know where the rider is */
  nearStartM: 1500,
  /** once a trip has this many days in its start hours they are halved, so a new routine takes over from an old one */
  maxTimes: 60,
  /** chips in the home row */
  chips: 4,
});

const DAY_MS = 24 * 60 * 60 * 1000;

/** The rider's calendar day of `date`, as a day number. */
export const dayNumber = (/** @type {Date} */ date) =>
  Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS;

/* ---------- which trip is which ---------- */

/** Two 32-bit FNV-1a hashes of the text, as 14 letters and digits: short, stable and the same on every phone. */
function hashId(/** @type {string} */ text) {
  /** @param {number} seed */
  const fnv = seed => {
    let h = seed;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
    return h.toString(36).padStart(7, '0');
  };
  return fnv(0x811c9dc5) + fnv(0x050c5d1f);
}

/** A place in an id: its name and where it is to about 100 m, so the same stop chosen again is the same place. */
const spotKey = (/** @type {SavedPlace} */ place) =>
  `${place.name.toLowerCase().replace(/\s+/g, ' ').trim()}@${Math.round(place.p[0] * 1000)},${Math.round(place.p[1] * 1000)}`;

/** The square of about 1 km that a point is in: hundredths of a degree east and north. */
const squareOf = (/** @type {LngLat} */ p) => [Math.round(p[0] * 100), Math.round(p[1] * 100)];

/** "From where I am", in a given square (or an unknown one). */
const hereKey = (/** @type {number[] | null} */ square) => (square ? `here:${square[0]},${square[1]}` : 'here:?');

const idFor = (/** @type {string} */ start, /** @type {SavedPlace} */ to) => hashId(`${start}>${spotKey(to)}`);

/**
 * A trip's id. "From where I am" trips are told apart by the square of about 1 km the rider was in: the commute from
 * home on different days is one trip, the same destination from a friend's place another. The id is a hash, so it
 * does not show the place; the backup that carries it is only made when the rider turns it on.
 * @param {TripEnds} ends
 */
export function tripId({ from, to, here }) {
  return idFor(from ? spotKey(from) : hereKey(here ? squareOf(here) : null), to);
}

const AROUND = [
  [0, 0],
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
];

/**
 * Every id a trip with these ends may already have, the most likely first. GPS wanders, so a commute that starts
 * near the edge of a square may have been counted in the square next to it the first time.
 * @param {TripEnds} ends
 */
function idsAround(ends) {
  if (ends.from || !ends.here) return [tripId(ends)];
  const [x, y] = squareOf(ends.here);
  return AROUND.map(([dx, dy]) => idFor(hereKey([x + dx, y + dy]), ends.to));
}

/**
 * The rider's trip with these ends, or null.
 * @param {Trip[]} trips
 * @param {TripEnds} ends
 * @returns {Trip | null}
 */
export function findTrip(trips, ends) {
  for (const id of idsAround(ends)) {
    const trip = trips.find(t => t.id === id);
    if (trip) return trip;
  }
  return null;
}

/* ---------- counting and keeping ---------- */

/** Started on 2 or more different days. */
export const isRecurring = (/** @type {Trip} */ trip) => trip.d >= TRIPS.recurringDays;

/** Most worth keeping first: saved, then taken on more days, more often, more lately. */
const byUse = (/** @type {Trip} */ a, /** @type {Trip} */ b) =>
  Number(b.saved) - Number(a.saved) || b.d - a.d || b.n - a.n || b.last - a.last;

/**
 * At most LIMITS.trips trips: saved ones and the most used are kept.
 * @param {Trip[]} trips
 */
export function keepTrips(trips) {
  return trips.length <= LIMITS.trips ? trips : [...trips].sort(byUse).slice(0, LIMITS.trips);
}

/** @param {number[]} counts */
const total = counts => counts.reduce((a, b) => a + b, 0);

/**
 * Start hours with one more day in this hour.
 * @param {TripTimes} times
 * @param {string} id
 * @param {number} hour 0 to 23
 */
function addHour(times, id, hour) {
  let counts = (times[id] || new Array(24).fill(0)).slice();
  counts[Math.min(23, Math.max(0, Math.floor(hour)))]++;
  if (total(counts) > TRIPS.maxTimes) counts = counts.map(c => Math.floor(c / 2));
  return { ...times, [id]: counts };
}

/**
 * Start hours of the trips that are kept, without damaged entries.
 * @param {unknown} value
 * @param {Trip[]} trips
 * @returns {TripTimes}
 */
export function checkTimes(value, trips) {
  /** @type {TripTimes} */
  const out = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  const all = /** @type {Record<string, unknown>} */ (value);
  for (const trip of trips) {
    const counts = all[trip.id];
    if (Array.isArray(counts) && counts.length === 24 && counts.every(c => Number.isInteger(c) && c >= 0)) {
      out[trip.id] = counts;
    }
  }
  return out;
}

/**
 * Trips read back from the phone or the backup: each made safe, once, at most LIMITS.trips.
 * @param {unknown} value
 * @returns {Trip[]}
 */
export function checkTrips(value) {
  if (!Array.isArray(value)) return [];
  /** @type {Map<string, Trip>} */
  const byId = new Map();
  for (const raw of value) {
    const trip = checkTrip(raw);
    if (trip && !byId.has(trip.id)) byId.set(trip.id, trip);
  }
  return keepTrips([...byId.values()]);
}

/**
 * A trip was started (Go now): one more start, and on a new day one more day, counted in the hour it started.
 * Starting the same trip again on the same day counts a start but not a day, so pressing Go twice is not a habit.
 * @param {TripLog} log
 * @param {TripEnds} ends
 * @param {{ day: number, hour: number }} when
 * @returns {TripLog & { trip: Trip }}
 */
export function noteTrip(log, ends, when) {
  const old = findTrip(log.trips, ends);
  const newDay = !old || when.day > old.last;
  /** @type {Trip} */
  const trip = old
    ? { ...old, n: old.n + 1, d: newDay ? old.d + 1 : old.d, last: Math.max(old.last, when.day) }
    : { id: tripId(ends), from: ends.from, to: ends.to, saved: false, n: 1, d: 1, last: when.day };
  const trips = keepTrips([trip, ...log.trips.filter(t => t !== old)]);
  const times = newDay ? addHour(log.times, trip.id, when.hour) : log.times;
  return { trips, times: checkTimes(times, trips), trip };
}

/**
 * Star or unstar the trip with these ends (from the route preview). A trip that is unstarred and was never started
 * is forgotten: there is nothing left to remember about it.
 * @param {Trip[]} trips
 * @param {TripEnds} ends
 * @param {boolean} saved
 * @returns {{ trips: Trip[], trip: Trip | null } | { error: string }}
 */
export function setSaved(trips, ends, saved) {
  const old = findTrip(trips, ends);
  if (!saved) {
    if (!old) return { trips, trip: null };
    if (old.n === 0) return { trips: trips.filter(t => t !== old), trip: null };
    const trip = { ...old, saved: false };
    return { trips: trips.map(t => (t === old ? trip : t)), trip };
  }
  if (!(old && old.saved) && trips.filter(t => t.saved).length >= LIMITS.trips) {
    return { error: `You can save up to ${LIMITS.trips} trips. Delete one first.` };
  }
  /** @type {Trip} */
  const trip = old
    ? { ...old, saved: true }
    : { id: tripId(ends), from: ends.from, to: ends.to, saved: true, n: 0, d: 0, last: 0 };
  return { trips: keepTrips([trip, ...trips.filter(t => t !== old)]), trip };
}

/**
 * Give a trip the rider's own name. An empty name, or the destination's own name, goes back to the destination's name.
 * @param {Trip[]} trips
 * @param {string} id
 * @param {string} name
 */
export function renameTrip(trips, id, name) {
  const clean = scrubText(name, LIMITS.placeName);
  return trips.map(t => {
    if (t.id !== id) return t;
    /** @type {Trip} */
    const trip = { id: t.id, from: t.from, to: t.to, saved: t.saved, n: t.n, d: t.d, last: t.last };
    if (clean && clean !== t.to.name) trip.name = clean;
    return trip;
  });
}

/**
 * Forget a trip: its counts and its start hours.
 * @param {TripLog} log
 * @param {string} id
 * @returns {TripLog}
 */
export function removeTrip(log, id) {
  const trips = log.trips.filter(t => t.id !== id);
  return { trips, times: checkTimes(log.times, trips) };
}

/**
 * The trips the rider sees: saved ones first, then the ones that repeat, the most used first.
 * @param {Trip[]} trips
 */
export const yourTrips = trips => trips.filter(t => t.saved || isRecurring(t)).sort(byUse);

/* ---------- the trip you probably take now ---------- */

/**
 * Is the rider about where this trip starts?
 * @param {Trip} trip
 * @param {LngLat} here
 */
function startsHere(trip, here) {
  if (trip.from) return metres(here, trip.from.p) <= TRIPS.nearStartM;
  return idsAround({ from: null, to: trip.to, here }).includes(trip.id);
}

/**
 * The trip the rider probably takes about now, or null. A trip qualifies when it was started within an hour of now
 * on at least 2 different days (and those are at least a quarter of its days), and, when we know where the rider
 * is, they are about where it starts and not already where it goes. The most usual one wins, then a saved one, then
 * the one taken on more days.
 * @param {TripLog} log
 * @param {{ hour: number, here?: LngLat | null }} now
 * @returns {Trip | null}
 */
export function likelyNow({ trips, times }, { hour, here = null }) {
  /** @type {Trip | null} */
  let best = null;
  let bestDays = 0;
  for (const trip of trips) {
    const counts = times[trip.id];
    if (!counts) continue;
    const days = counts[(hour + 23) % 24] + counts[hour % 24] + counts[(hour + 1) % 24];
    if (days < TRIPS.usualDays || days < TRIPS.usualShare * total(counts)) continue;
    if (here && (!startsHere(trip, here) || metres(here, trip.to.p) < TRIPS.atDestinationM)) continue;
    if (!best || days > bestDays || (days === bestDays && byUse(trip, best) < 0)) {
      best = trip;
      bestDays = days;
    }
  }
  return best;
}

/* ---------- the backup ---------- */

/**
 * This phone's trips joined with another copy (the backup, or another phone's): every trip in either, once. For a
 * trip in both: the higher counts and the later day, saved if it is saved in either, and this phone's own name for
 * it (else the other's).
 * A join cannot tell a trip deleted here from one added elsewhere, so a deleted trip comes back from a copy that still
 * has it. That is why reconcile() sends this phone's list as it is when nothing else changed the backup since this
 * phone last saw it, and only joins when another phone did.
 * @param {Trip[]} local
 * @param {Trip[]} remote
 * @returns {Trip[]}
 */
export function merge(local, remote) {
  const byId = new Map(local.map(t => [t.id, t]));
  for (const r of remote) {
    const l = byId.get(r.id);
    if (!l) {
      byId.set(r.id, r);
      continue;
    }
    /** @type {Trip} */
    const trip = {
      ...l,
      saved: l.saved || r.saved,
      n: Math.max(l.n, r.n),
      d: Math.max(l.d, r.d),
      last: Math.max(l.last, r.last),
    };
    if (!l.name && r.name) trip.name = r.name;
    byId.set(r.id, trip);
  }
  return keepTrips([...byId.values()]);
}

/** Trips as text that is the same whatever order they and their fields are in. */
const tripsKey = (/** @type {Trip[]} */ trips) =>
  JSON.stringify(
    trips
      .map(checkTrip)
      .filter(t => t !== null)
      .sort((a, b) => (a.id < b.id ? -1 : 1)),
  );
/** Home and Work as text, the same way. */
export const placesKey = (/** @type {Places} */ places) =>
  JSON.stringify([checkPlace(places.home), checkPlace(places.work)]);

/**
 * What to keep when the backup has been read, and whether to write it back.
 * @param {{ trips: Trip[], places: Places, dirty: boolean, synced: number }} phone this phone's trips and Home/Work;
 *   dirty: changed since they were last written to the backup; synced: the backup's `updated` when this phone last
 *   read or wrote it
 * @param {{ trips: Trip[], places: Places, updated: number }} backup
 * @returns {{ trips: Trip[], places: Places, send: boolean }}
 */
export function reconcile(phone, backup) {
  // nobody else wrote since this phone did: its list is the newest, deletions included
  const phoneWins = phone.dirty && backup.updated === phone.synced;
  const trips = phoneWins ? phone.trips : merge(phone.trips, backup.trips);
  // Home and Work set on this phone are kept; the backup fills in the ones the phone does not have
  /** @type {Places} */
  const places = {};
  const home = phone.places.home || backup.places.home;
  const work = phone.places.work || backup.places.work;
  if (home) places.home = home;
  if (work) places.work = work;
  const send = tripsKey(trips) !== tripsKey(backup.trips) || placesKey(places) !== placesKey(backup.places);
  return { trips, places, send };
}

/**
 * The body of PUT /api/me/trips. Should it ever be too long for the server, the least used trips that are not saved
 * are left out of it (they stay on the phone).
 * @param {Trip[]} trips
 * @param {Places} places
 * @param {number} updated ms
 */
export function backupBody(trips, places, updated) {
  /** @type {Places} */
  const safe = {};
  const home = checkPlace(places.home);
  const work = checkPlace(places.work);
  if (home) safe.home = home;
  if (work) safe.work = work;
  let list = keepTrips(trips.map(checkTrip).filter(t => t !== null)).sort(byUse);
  let body = { trips: list, places: safe, updated };
  while (JSON.stringify(body).length > LIMITS.tripsBodyChars && list.length && !list[list.length - 1].saved) {
    list = list.slice(0, -1);
    body = { trips: list, places: safe, updated };
  }
  return body;
}
