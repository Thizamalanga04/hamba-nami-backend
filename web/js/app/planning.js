/* Planning a trip on the phone. Walks follow real streets: the street data comes in ~2 km squares, fetched only
   around the trip. If the streets cannot load in time (no signal), walks are drawn as straight dashed lines. */
import { cleanReview, plan as planTrip } from '../planner.js';
import { create as createWalker } from '../walk.js';
import { fetchJSON, within } from '../shared/fetch.js';
import { say } from '../shared/announce.js';
import { DISTANCE, TIMING } from './config.js';
import { invalidate } from './render.js';
import { S } from './state.js';
import { lineStatus, tripStatus } from './status.js';
import { rides, shortName } from './trip.js';

/** @typedef {import('./state.js').Place} Place */

const walker = createWalker((/** @type {string} */ file) =>
  fetchJSON('data/walk/' + file, { timeout: TIMING.streetsMs }),
);

/** Where the trip starts: the chosen start, else where you are (only inside the area we cover). */
export function origin() {
  if (S.from) return S.from;
  if (S.here && S.gps === 'on') return /** @type {Place} */ ({ name: 'Your location', p: S.here.p, kind: 'gps' });
  return null;
}

/** A taxi line by id, as the planner has it (with what riders decided about it), or null. */
export const lineById = (/** @type {string | null | undefined} */ lineId) =>
  (lineId && S.graph && S.graph.byId[lineId]) || null;

/** How sure we are of a taxi line now (status.js), by id. A line we do not know of is an estimate. */
export const statusOf = (/** @type {string | null | undefined} */ lineId) => lineStatus(lineById(lineId));

/**
 * The taxi lines a rider could get into on one taxi step. Where several lines go the same way from the same road the
 * planner makes them one choice ("any of those taxis will do"), and the rider cannot tell which line a taxi follows,
 * so every one of them counts.
 * @param {import('../planner.js').Leg} leg
 */
export const stepLineIds = leg => (leg.lines && leg.lines.length ? leg.lines : [leg.line]);

/**
 * How sure a taxi step is: as sure as the least sure line a rider could get into there.
 * @param {import('../planner.js').Leg} leg
 * @returns {import('./status.js').Sureness}
 */
export const stepStatus = leg => tripStatus(stepLineIds(leg).map(lineById)) || 'estimated';

/**
 * How sure a whole route is: as sure as the least sure line a rider could get into anywhere on it. The one rule for
 * the home card, the lists, the route preview, Go mode, shared text and what a screen reader says, so a route never
 * carries two different labels. null for a walk.
 * @param {import('../planner.js').Option} option
 */
export const routeStatus = option => tripStatus(rides(option).flatMap(leg => stepLineIds(leg).map(lineById)));

/** Counts each change to what riders decided, so the routes on screen are planned again (disputed lines rank last). */
let reviewsSeen = 0;

/**
 * Riders' decision about a line changed (this rider voted, or suggested a way): keep the new one everywhere the app
 * reads it (S.reviews, the line in S.net and in the planner's copy), so every screen shows the new status.
 * @param {string} lineId
 * @param {unknown} review as the server sent it
 */
export function setLineReview(lineId, review) {
  const clean = cleanReview(review);
  if (!clean) return;
  S.reviews = { ...S.reviews, [lineId]: clean };
  const inNet = S.net ? S.net.lines.find(l => l.id === lineId) : null;
  for (const line of [inNet, lineById(lineId)]) if (line) line.review = clean;
  reviewsSeen++;
  invalidate();
}

let seq = 0;
/** Changes every time a new set of routes arrives (the preview re-frames the map when it does). */
export const planVersion = () => seq;

/**
 * What a plan was made for: the start (just "your location" for GPS, so moving does not re-plan), the destination,
 * the preference, whether the taxi lines had loaded, and what riders had decided about them.
 */
function planInputs() {
  const O = origin();
  return [
    O ? (O.kind === 'gps' ? 'gps' : O.p.join()) : '-',
    S.to ? S.to.p.join() : '-',
    S.pref,
    S.graph ? 'lines' : S.netFailed ? 'failed' : '-',
    reviewsSeen,
  ].join('|');
}
let plannedFor = '';

/**
 * The routes on screen were worked out for something else: the first GPS fix or the taxi lines arrived while
 * another screen was open, for example. The preview then plans again.
 */
export const planIsStale = () => planInputs() !== plannedFor;

/** Work out the routes for the current start, destination and preference. Older answers are dropped. */
export function plan() {
  plannedFor = planInputs();
  const O = origin();
  const to = S.to;
  const mine = ++seq;
  const pref = S.pref;
  /** @param {import('../planner.js').Option[]} opts */
  const show = opts => {
    if (mine !== seq) return; // the trip changed while we were working
    S.planning = false;
    S.opts = opts;
    S.sel = Math.min(S.sel, Math.max(0, opts.length - 1));
    seq++; // a new version: the preview frames the new routes
    announce(opts);
    invalidate();
  };
  if (!O || !to) {
    S.planning = false;
    S.opts = [];
    invalidate();
    return;
  }
  if (!S.graph) {
    // the taxi lines are still loading: show "Finding the way…" (not "no route"); planIsStale() plans again
    // once they are in. If they could not load, the preview says that instead.
    S.planning = !S.netFailed;
    S.opts = [];
    invalidate();
    return;
  }
  S.planning = true;
  S.opts = [];
  invalidate();
  routeAlongStreets(O.p, to.p, pref, () => mine === seq).then(
    opts => opts && show(opts),
    err => {
      show([]);
      throw err; // kept by the page's error log (About > Send a problem report)
    },
  );
}

const SLOW = Symbol('slow');

/**
 * Routes whose walks follow the streets: first the streets around the start and the end, then the streets at any
 * change of taxi. Without street data in time, walks stay straight lines. Returns null if the trip changed meanwhile.
 * @param {import('../geo.js').LngLat} from
 * @param {import('../geo.js').LngLat} to
 * @param {import('./state.js').Preference} pref
 * @param {() => boolean} current false once a newer plan has started
 */
async function routeAlongStreets(from, to, pref, current) {
  const ends = await within(walker.ensure([from, to], DISTANCE.streetsAround), TIMING.streetsMs, SLOW);
  if (!current()) return null;
  if (ends === SLOW) return planTrip(S.graph, from, to, pref);
  const opts = planTrip(S.graph, from, to, pref, walker);
  const mid = opts.flatMap(o => o.legs.filter(l => l.t === 'walk' && !l.geom));
  if (!mid.length) return opts;
  const middle = await within(
    walker.ensure(
      mid.map(l => l.from),
      DISTANCE.streetsAround,
    ),
    TIMING.streetsMidMs,
    SLOW,
  );
  if (!current()) return null;
  if (middle !== SLOW) {
    for (const leg of mid) {
      const r = walker.route(leg.from, leg.to);
      if (r) leg.geom = r.coords;
    }
  }
  return opts;
}

/** Tell screen-reader users that the routes changed. */
function announce(/** @type {import('../planner.js').Option[]} */ opts) {
  if (S.view !== 'preview') return;
  if (!opts.length) return say('No taxi route found for this trip.');
  const best = opts[0];
  const r = rides(best);
  const what = best.walkOnly ? 'walk there' : `taxi toward ${shortName(r[r.length - 1].toward)}`;
  say(`${opts.length === 1 ? 'One way' : `${opts.length} ways`} to go. Best: ${what}.`);
}
