/* The rules of Hamba nami's rider community, in one place, used by both sides:
     - the Worker (worker/community.js) checks everything it is sent against them and keeps only what they allow;
     - the rider app (js/app/) and the owner page use them to check before sending and to explain the result.
   So the phone and the server can never disagree about what a valid name, track or trip is, or about when a route
   counts as confirmed by riders. Pure functions, no page or Cloudflare code: tested in tests/web/community-rules.test.js.

   How peer review decides (like a jury that trusts members more as their earlier verdicts prove right):
     - Each rider has one vote per taxi line: "yes, taxis go this way" (Good), "no" (Bad, with a reason), or a vote for
       another way a rider recorded (a suggestion, choice "s:<id>"). Riders without an account vote with a guest pass
       (an anonymous account the phone gets when they first rate a route: no name, nothing typed).
     - A vote weighs more when the rider's earlier votes agreed with what riders decided (reputation), when the rider
       says they rode that taxi, and less for an account younger than a day. A guest's vote weighs half. Blocked
       accounts weigh nothing.
     - A "yes" weighs a little more (x1.25) when the phone stayed on the line's path for at least 70% of the ride.
       The phone works this out itself and sends only that one number, never where the rider was.
     - A line is CONFIRMED when at least 3 riders said yes, at least 2 of them signed in (not guests), their weight is
       at least 3, and yes has at least 75% of all the weight. It is DISPUTED ("riders say this may be wrong") when at
       least 3 riders said not this way, at least 1 of them signed in, with 60% of the weight: a lower bar, so riders
       hear about a likely mistake sooner than about a likely truth. Guests alone can never decide either way. */
import { associationProblem, PERSON_IN_ASSOCIATION } from '../permit-fields.js';
import { redact } from '../permit.js';
import { provinceAt } from './provinces.js';

/** Durban south and around, [west, south, east, north] in degrees: tracks and suggested ways must stay inside it. */
export const SERVICE_BOX = Object.freeze([30.7, -30.2, 31.25, -29.6]);
/** South Africa, roughly: saved places, routes riders send and asks for routes must be inside it. */
export const SA_BOX = Object.freeze([16.3, -35.0, 33.0, -22.0]);

/** Taxi line ids, as in network.json and published lines (also used in /api/ paths). */
export const LINE_ID = /^[a-z0-9][a-z0-9-]{2,79}$/i;
/** Suggestion ids (random, made by the server). */
export const SUGGESTION_ID = /^[a-z0-9]{10,16}$/;
/** A vote for a suggestion: "s:" and its id. */
export const SUGGESTION_CHOICE = /^s:([a-z0-9]{10,16})$/;

/** Why a rider says "no, not this way". */
export const NO_REASONS = Object.freeze(['other-road', 'no-taxis', 'other-end', 'other-start']);
/** What feedback is about. */
export const FEEDBACK_KINDS = Object.freeze(['wrong-route', 'missing-route', 'wrong-stop', 'idea', 'other']);
/** Account roles. 'association' is ready for later (taxi associations publishing permit routes in their own area).
    'guest': an anonymous guest pass (no passkey, no name), made when a rider without an account first rates a route. */
export const ROLES = Object.freeze(['rider', 'owner', 'association', 'guest']);

export const LIMITS = Object.freeze({
  nameMin: 2,
  nameMax: 24,
  feedbackText: 300,
  placeName: 80,
  trips: 50,
  tripsBodyChars: 40000,
  trackMinPoints: 20,
  trackMaxPoints: 1500,
  /** largest gap between two points of a track (GPS lost for a while): beyond it the track is not trusted */
  trackMaxGapM: 3000,
  trackMinM: 300,
  trackMaxM: 100000,
  /** visible suggestions kept per line */
  suggestionsPerLine: 5,
  /** new guest passes from one connection a day (many riders share one address on South African mobile networks) */
  guestsPerClientPerDay: 20,
  /** taxi routes one account may send a day (POST /api/routes) */
  routesPerAccountPerDay: 3,
  /** asks for routes one account may send a day (POST /api/asks) */
  asksPerAccountPerDay: 10,
  /** routes riders sent, kept at most (the oldest go) */
  routesKept: 2000,
  /** asked-for cells kept at most (the least asked go) */
  cellsKept: 5000,
});

/** The thresholds and weights of peer review (see the comment at the top). */
export const REVIEW = Object.freeze({
  minVoters: 3,
  minWeight: 3,
  confirmShare: 0.75,
  disputeShare: 0.6,
  rodeBonus: 1.5,
  newAccountMs: 24 * 60 * 60 * 1000,
  newAccountFactor: 0.5,
  base: 1,
  perAgree: 0.25,
  perDisagree: 0.5,
  minWeightEach: 0.25,
  maxWeightEach: 4,
  /** a guest's vote weighs this much of what it would earn (instead of the new-account factor) */
  guestFactor: 0.5,
  /** CONFIRMED also needs this many yes votes from accounts that are not guests */
  minSignedYes: 2,
  /** DISPUTED also needs this many not-this-way votes from accounts that are not guests */
  minSignedNo: 1,
  /** a yes whose phone stayed on the line for at least this share of the ride's GPS fixes ... */
  gpsAgree: 0.7,
  /** ... weighs this much more (self-reported by the phone, so small) */
  gpsBonus: 1.25,
});

/**
 * @typedef {'none' | 'open' | 'confirmed' | 'disputed'} ReviewState
 *   none: no votes; open: votes, but riders have not decided; confirmed: riders say taxis go this way;
 *   disputed: riders say taxis do not go this way (or go another way)
 */

/**
 * What riders decided about one line (sent to the app in GET /api/lines as { s, y, n } for lines with votes).
 * @typedef {object} Review
 * @property {ReviewState} s
 * @property {number} y riders who said yes
 * @property {number} n riders who said not this way (no, or another way)
 * @property {string | null} top the suggestion with the most weight, when there is one
 * @property {number} wy weight of yes (2 decimals)
 * @property {number} wn weight of not this way (2 decimals)
 * @property {number} g how many of the riders counted voted with a guest pass (the owner page shows it)
 */

/** @typedef {[number, number]} LngLat */

/**
 * A place as saved in a trip or as Home/Work.
 * @typedef {object} SavedPlace
 * @property {string} name
 * @property {LngLat} p
 * @property {string} kind
 * @property {string} [sub]
 */

/**
 * A trip the rider made or saved. from null: "from where I am".
 * @typedef {object} Trip
 * @property {string} id
 * @property {SavedPlace | null} from
 * @property {SavedPlace} to
 * @property {boolean} saved the rider starred it
 * @property {number} n how many times it was started
 * @property {number} d on how many different days
 * @property {number} last the last day it was started: the rider's calendar day, as days since 1 January 1970
 * @property {string} [name] the rider's own name for it
 */

/* ---------- small helpers ---------- */

/** @param {unknown} v @returns {v is Record<string, any>} */
const isObject = v => !!v && typeof v === 'object' && !Array.isArray(v);
/** @param {unknown} v @returns {v is LngLat} */
export const isLngLat = v => Array.isArray(v) && v.length >= 2 && Number.isFinite(v[0]) && Number.isFinite(v[1]);
/** @param {LngLat} p @param {readonly number[]} box */
export const inBox = (p, box) => p[0] >= box[0] && p[0] <= box[2] && p[1] >= box[1] && p[1] <= box[3];
/** @param {number} x */
const round5 = x => Math.round(x * 1e5) / 1e5;
/** @param {number} x */
const round2 = x => Math.round(x * 100) / 100;

/** Metres between two points (flat Earth at Durban's latitude: within 0.5% over this area). */
export function metres(/** @type {LngLat} */ a, /** @type {LngLat} */ b) {
  return Math.hypot((a[0] - b[0]) * 96500, (a[1] - b[1]) * 110540);
}

/** Metres between two points close together anywhere in South Africa (flat Earth at their own latitude). */
function groundMetres(/** @type {LngLat} */ a, /** @type {LngLat} */ b) {
  const perLon = 111320 * Math.cos((((a[1] + b[1]) / 2) * Math.PI) / 180);
  return Math.hypot((a[0] - b[0]) * perLon, (a[1] - b[1]) * 110540);
}

/* ---------- text people type ---------- */

/**
 * Make typed text safe to keep and show: no control characters or angle brackets, no e-mail addresses, links, or
 * numbers of 7 or more digits (phone and ID numbers: POPIA, and never wanted here), single spaces, at most `max`
 * characters.
 * @param {unknown} value
 * @param {number} max
 * @returns {string}
 */
export function scrubText(value, max) {
  return (
    String(value == null ? '' : value)
      // eslint-disable-next-line no-control-regex -- control characters are exactly what this removes
      .replace(/[\u0000-\u001f\u007f<>]/g, ' ')
      .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[email removed]')
      .replace(/\b(?:https?:\/\/|www\.)\S+/gi, '[link removed]')
      .replace(/\+?\d[\d\s().-]{5,}\d/g, m => (m.replace(/\D/g, '').length >= 7 ? '[number removed]' : m))
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, max)
  );
}

/**
 * A rider's nickname: 2 to 24 letters, numbers, spaces and . ' _ - with at least one letter. Not a phone number.
 * Nicknames do not have to be unique: they are only shown, never used to sign in.
 * @param {unknown} value
 * @returns {{ name: string } | { error: string }}
 */
export function checkName(value) {
  const raw = String(value == null ? '' : value)
    .replace(/\s+/g, ' ')
    .trim();
  const name = scrubText(raw, LIMITS.nameMax + 20);
  if (name !== raw) return { error: 'Use a nickname without numbers, links or e-mail addresses.' };
  if (name.length < LIMITS.nameMin || name.length > LIMITS.nameMax) {
    return { error: `A nickname has ${LIMITS.nameMin} to ${LIMITS.nameMax} letters.` };
  }
  if (!/^[\p{L}\p{N} .'_-]+$/u.test(name) || !/\p{L}/u.test(name)) {
    return { error: 'Use letters and numbers in your nickname.' };
  }
  return { name };
}

/* ---------- places, trips and tracks ---------- */

/**
 * A saved place made safe, or null when it is not one.
 * @param {unknown} v
 * @returns {SavedPlace | null}
 */
export function checkPlace(v) {
  if (!isObject(v) || !isLngLat(v.p)) return null;
  const p = /** @type {LngLat} */ ([round5(v.p[0]), round5(v.p[1])]);
  if (!inBox(p, SA_BOX)) return null;
  const name = scrubText(v.name, LIMITS.placeName);
  if (!name) return null;
  /** @type {SavedPlace} */
  const place = { name, p, kind: scrubText(v.kind, 12) || 'place' };
  const sub = scrubText(v.sub, LIMITS.placeName);
  if (sub) place.sub = sub;
  return place;
}

/** @param {unknown} v @param {number} max */
const count = (v, max) => (Number.isInteger(v) && /** @type {number} */ (v) >= 0 ? Math.min(Number(v), max) : 0);

/**
 * A trip made safe, or null.
 * @param {unknown} v
 * @returns {Trip | null}
 */
export function checkTrip(v) {
  if (!isObject(v) || typeof v.id !== 'string' || !/^[a-z0-9-]{4,40}$/.test(v.id)) return null;
  const to = checkPlace(v.to);
  if (!to) return null;
  const from = v.from == null ? null : checkPlace(v.from);
  if (v.from != null && !from) return null;
  /** @type {Trip} */
  const trip = {
    id: v.id,
    from,
    to,
    saved: v.saved === true,
    n: count(v.n, 99999),
    d: count(v.d, 99999),
    last: count(v.last, 200000),
  };
  const name = scrubText(v.name, LIMITS.placeName);
  if (name) trip.name = name;
  return trip;
}

/**
 * The body of PUT /api/me/trips (and what GET gives back): the rider's trips and Home/Work, made safe.
 * Damaged trips are left out rather than refusing everything.
 * @param {unknown} body
 * @returns {{ trips: Trip[], places: { home?: SavedPlace, work?: SavedPlace }, updated: number } | { error: string }}
 */
export function checkTripsBody(body) {
  if (!isObject(body) || !Array.isArray(body.trips)) return { error: 'That is not a list of trips.' };
  if (body.trips.length > LIMITS.trips) return { error: `Keep at most ${LIMITS.trips} trips.` };
  if (!(Number.isFinite(body.updated) && body.updated > 0)) return { error: 'The trips have no date.' };
  /** @type {Trip[]} */
  const trips = [];
  for (const raw of body.trips) {
    const trip = checkTrip(raw);
    if (trip && !trips.some(t => t.id === trip.id)) trips.push(trip);
  }
  /** @type {{ home?: SavedPlace, work?: SavedPlace }} */
  const places = {};
  if (isObject(body.places)) {
    const home = checkPlace(body.places.home);
    const work = checkPlace(body.places.work);
    if (home) places.home = home;
    if (work) places.work = work;
  }
  return { trips, places, updated: Math.round(body.updated) };
}

/**
 * A recorded taxi ride: [lon, lat] points in order, offered as the right way for a line (inside SERVICE_BOX) or sent
 * as a new route (inside SA_BOX). Points are rounded to about 1 m. Refused when it is too short or long, leaves the
 * box, or has a gap where the phone lost GPS for a while.
 * @param {unknown} pts
 * @param {readonly number[]} [box] SERVICE_BOX or SA_BOX
 * @returns {{ pts: LngLat[], length_m: number } | { error: string }}
 */
export function checkTrack(pts, box = SERVICE_BOX) {
  const leaves =
    box === SERVICE_BOX ? 'That ride leaves the area Hamba nami covers.' : 'That ride is not in South Africa.';
  if (!Array.isArray(pts) || pts.length < LIMITS.trackMinPoints) {
    return { error: 'That ride is too short to show the way.' };
  }
  if (pts.length > LIMITS.trackMaxPoints) return { error: 'That ride has too many points.' };
  /** @type {LngLat[]} */
  const out = [];
  let length = 0;
  for (const raw of pts) {
    if (!isLngLat(raw)) return { error: 'That ride has a damaged point.' };
    const p = /** @type {LngLat} */ ([round5(raw[0]), round5(raw[1])]);
    if (!inBox(p, box)) return { error: leaves };
    const last = out[out.length - 1];
    if (last) {
      const step = groundMetres(last, p);
      if (step > LIMITS.trackMaxGapM) return { error: 'That ride has a gap where the phone lost its location.' };
      length += step;
    }
    out.push(p);
  }
  if (length < LIMITS.trackMinM) return { error: 'That ride is too short to show the way.' };
  if (length > LIMITS.trackMaxM) return { error: 'That ride is too long for one taxi.' };
  return { pts: out, length_m: Math.round(length) };
}

/* ---------- routes riders send, and asks for routes (anywhere in South Africa) ---------- */

/** Words a rider types about a place, or null when they hold a person's name or a number (POPIA). @param {string} s */
const isPlaceText = s => redact(s) === s && !/\[(?:number|email|link) removed\]/.test(s);

const NOT_A_PLACE = "Type a place, not a person's name or number.";

/**
 * A taxi route a rider rode and sends (POST /api/routes), anywhere in South Africa. Its province is that of the first
 * point that has one (a ride along the coast may start on a pier or beach road just outside every province).
 * @param {unknown} body { pts, from, to, board? }
 * @returns {{ pts: LngLat[], length_m: number, from: string, to: string, board: string, province: string }
 *   | { error: string }}
 */
export function checkNewRoute(body) {
  if (!isObject(body)) return { error: 'That ride is too short to show the way.' };
  const track = checkTrack(body.pts, SA_BOX);
  if ('error' in track) return track;
  // the first point that has a province: a ride that starts on a beach road or a pier is still found. Only the
  // first 50 points are tried, so a refused ride costs the server little
  let province = null;
  for (const p of track.pts.slice(0, 50)) if ((province = provinceAt(p))) break;
  if (!province) return { error: 'That ride is not in South Africa.' };
  const from = scrubText(body.from, LIMITS.placeName);
  if (!from) return { error: 'Type where the taxi starts.' };
  const to = scrubText(body.to, LIMITS.placeName);
  if (!to) return { error: 'Type where the taxi goes.' };
  const board = scrubText(body.board, 40);
  if (![from, to, board].every(isPlaceText)) return { error: NOT_A_PLACE };
  return { pts: track.pts, length_m: track.length_m, from, to, board, province };
}

/** An ask for routes carries only the middle of its cell, this many degrees wide (about 5 km). */
export const ASK_CELL_DEG = 0.05;

/** @param {number} x */
const round3 = x => Math.round(x * 1000) / 1000;

/**
 * The middle of the 0.05-degree cell a point is in, rounded to 3 decimals: the only place an ask ever carries.
 * @param {LngLat} p
 * @returns {LngLat}
 */
export function cellOf(p) {
  // the tiny nudge keeps a point exactly on a cell's edge (28.05 / 0.05 = 560.99999...) in the cell it starts
  const mid = (/** @type {number} */ x) => round3((Math.floor(x / ASK_CELL_DEG + 1e-9) + 0.5) * ASK_CELL_DEG);
  return [mid(p[0]), mid(p[1])];
}

/**
 * An ask for routes where the app has none yet (POST /api/asks): the rider's point becomes its cell, and the point
 * itself goes no further.
 * @param {unknown} body { p: [lng, lat] }
 * @returns {{ c: LngLat, province: string } | { error: string }}
 */
export function checkAsk(body) {
  const outside = { error: 'Asking for routes works inside South Africa.' };
  if (!isObject(body) || !isLngLat(body.p) || !inBox(body.p, SA_BOX)) return outside;
  const c = cellOf(body.p);
  // a cell on the coast or a border may have its middle outside: the point itself then says the province
  const province = provinceAt(c) || provinceAt(body.p);
  return province ? { c, province } : outside;
}

/* ---------- prices (owner decision v0.17) ----------
   Like a shelf label: riders see a taxi line's price only once the owner marked it confirmed with the taxi
   association. Until then the price is a placeholder the owner alone sees, and riders read "Price: coming soon". */

/** A price in cents, from R 1 to R 1 000: one rider, one taxi, one way. */
export const FARE_CENTS = Object.freeze({ min: 100, max: 100000 });

/**
 * A taxi line's price as the owner saves it (PUT /api/owner/fares/<line>).
 * @typedef {object} Fare
 * @property {string} line
 * @property {number | null} cents null: no price yet (the owner may still keep the association or a note)
 * @property {boolean} confirmed the owner checked it with the taxi association: riders see it
 * @property {string} association the taxi association it was checked with ('' when not given)
 * @property {string} note the owner's own note, never shown to riders ('' when none)
 */

/**
 * A price the owner saves for a line, made safe. A price is confirmed only when it has an amount.
 * @param {unknown} body { line, cents (null or left out: no price), confirmed?, association?, note? }
 * @returns {Fare | { error: string }}
 */
export function checkFare(body) {
  if (!isObject(body) || typeof body.line !== 'string' || !LINE_ID.test(body.line)) {
    return { error: 'That taxi line is not known here.' };
  }
  const cents = body.cents === undefined ? null : body.cents;
  if (
    cents !== null &&
    !(Number.isInteger(cents) && /** @type {number} */ (cents) >= FARE_CENTS.min && cents <= FARE_CENTS.max)
  ) {
    return { error: 'Type a price from R 1 to R 1 000.' };
  }
  if (body.confirmed !== undefined && typeof body.confirmed !== 'boolean') {
    return { error: 'Say whether the price is confirmed.' };
  }
  const confirmed = body.confirmed === true;
  if (confirmed && cents === null) return { error: 'Type the price before you mark it confirmed.' };
  const association = scrubText(body.association, 80);
  if (association) {
    // scrubText already blacked out a number, link or e-mail address: the name held one
    const problem = /\[(?:number|email|link) removed\]/.test(association)
      ? PERSON_IN_ASSOCIATION
      : associationProblem(association);
    if (problem) return { error: problem };
  }
  return {
    line: body.line,
    cents: /** @type {number | null} */ (cents),
    confirmed,
    association,
    note: scrubText(body.note, 120),
  };
}

/**
 * A price in rand as riders and the owner read it: "R 18", "R 18.50", "R 1 000". '' for anything that is not a
 * whole number of cents.
 * @param {unknown} cents
 * @returns {string}
 */
export function formatRand(cents) {
  if (!Number.isInteger(cents) || /** @type {number} */ (cents) < 0) return '';
  const n = /** @type {number} */ (cents);
  const rand = String(Math.floor(n / 100)).replace(/\B(?=(\d{3})+$)/g, ' ');
  const rest = n % 100;
  return rest ? `R ${rand}.${String(rest).padStart(2, '0')}` : `R ${rand}`;
}

/* ---------- votes ---------- */

/**
 * Is this a vote choice? 'yes', 'no', or 's:<suggestion id>'.
 * @param {unknown} choice
 * @returns {choice is string}
 */
export const isChoice = choice =>
  choice === 'yes' || choice === 'no' || (typeof choice === 'string' && SUGGESTION_CHOICE.test(choice));

/**
 * @typedef {object} Voter what a vote's weight depends on
 * @property {number} created ms
 * @property {number} agreed votes that agreed with what riders decided
 * @property {number} disagreed
 * @property {boolean} [blocked]
 * @property {string} [role] 'guest': a guest pass, weighs REVIEW.guestFactor of what it earned
 */

/**
 * How much one rider's vote weighs now.
 * @param {Voter | null | undefined} voter
 * @param {number} now ms
 */
export function weightOf(voter, now) {
  if (!voter || voter.blocked) return 0;
  if (voter.role === 'owner') return REVIEW.maxWeightEach;
  const earned = REVIEW.base + REVIEW.perAgree * (voter.agreed || 0) - REVIEW.perDisagree * (voter.disagreed || 0);
  const weight = Math.min(REVIEW.maxWeightEach, Math.max(REVIEW.minWeightEach, earned));
  if (voter.role === 'guest') return weight * REVIEW.guestFactor;
  return now - voter.created < REVIEW.newAccountMs ? weight * REVIEW.newAccountFactor : weight;
}

/**
 * What riders decided about one line.
 * @param {Array<{ choice: string, rode?: boolean, weight: number, guest?: boolean, gps?: number | null }>} votes
 *   one per rider; guest: voted with a guest pass; gps: the share (0..1) of the ride's GPS fixes on the line's path
 * @returns {Review}
 */
export function tally(votes) {
  let wy = 0;
  let wn = 0;
  let y = 0;
  let n = 0;
  /** yes and not-this-way votes from accounts that are not guests, and guest voters */
  let sy = 0;
  let sn = 0;
  let g = 0;
  /** @type {Map<string, number>} */
  const perSuggestion = new Map();
  for (const v of votes) {
    if (!isChoice(v.choice) || !(v.weight > 0)) continue;
    const onLine = v.choice === 'yes' && Number(v.gps) >= REVIEW.gpsAgree;
    const w = v.weight * (v.rode ? REVIEW.rodeBonus : 1) * (onLine ? REVIEW.gpsBonus : 1);
    if (v.guest) g++;
    if (v.choice === 'yes') {
      wy += w;
      y++;
      if (!v.guest) sy++;
    } else {
      wn += w;
      n++;
      if (!v.guest) sn++;
      const s = SUGGESTION_CHOICE.exec(v.choice);
      if (s) perSuggestion.set(s[1], (perSuggestion.get(s[1]) || 0) + w);
    }
  }
  let top = null;
  let topWeight = 0;
  for (const [id, w] of perSuggestion) {
    if (w > topWeight) [top, topWeight] = [id, w];
  }
  const total = wy + wn;
  /** @type {ReviewState} */
  let s = total > 0 || y + n > 0 ? 'open' : 'none';
  if (
    y >= REVIEW.minVoters &&
    sy >= REVIEW.minSignedYes &&
    wy >= REVIEW.minWeight &&
    wy >= REVIEW.confirmShare * total
  ) {
    s = 'confirmed';
  } else if (
    n >= REVIEW.minVoters &&
    sn >= REVIEW.minSignedNo &&
    wn >= REVIEW.minWeight &&
    wn >= REVIEW.disputeShare * total
  ) {
    s = 'disputed';
  }
  return { s, y, n, top, wy: round2(wy), wn: round2(wn), g };
}

/**
 * Reputation from one vote, once riders have decided: +1 when the vote agreed, -1 when it did not, 0 while open.
 * @param {ReviewState} state
 * @param {string} choice
 * @returns {-1 | 0 | 1}
 */
export function creditFor(state, choice) {
  if (state === 'confirmed') return choice === 'yes' ? 1 : -1;
  if (state === 'disputed') return choice === 'yes' ? -1 : 1;
  return 0;
}

/** @typedef {'new' | 'helper' | 'trusted' | 'expert'} Level */

/**
 * A rider's level, from the votes that agreed with what riders decided.
 * @param {number} agreed
 * @returns {Level}
 */
export function levelOf(agreed) {
  if (agreed >= 30) return 'expert';
  if (agreed >= 10) return 'trusted';
  if (agreed >= 3) return 'helper';
  return 'new';
}

/** Words for each level, as riders see them. */
export const LEVEL_NAMES = Object.freeze({
  new: 'New route checker',
  helper: 'Route helper',
  trusted: 'Trusted route checker',
  expert: 'Route expert',
});

/**
 * May this account publish a permit route here? The owner anywhere; an association only inside its own area
 * (ready for later: no association accounts exist yet).
 * @param {{ role?: string, area?: number[] } | null | undefined} account
 * @param {LngLat[]} coords the route
 */
export function mayPublish(account, coords) {
  if (!account) return false;
  if (account.role === 'owner') return true;
  if (account.role !== 'association' || !Array.isArray(account.area) || account.area.length !== 4) return false;
  return coords.length > 0 && coords.every(p => inBox(p, /** @type {number[]} */ (account.area)));
}
