/* Planning a trip on the phone. Walks follow real streets: the street data comes in ~2 km squares, fetched only
   around the trip. If the streets cannot load in time (no signal), walks are drawn as straight dashed lines. */
import { plan as planTrip } from '../planner.js';
import { create as createWalker } from '../walk.js';
import { fetchJSON, within } from '../shared/fetch.js';
import { say } from '../shared/announce.js';
import { DISTANCE, TIMING } from './config.js';
import { invalidate } from './render.js';
import { S } from './state.js';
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

/** A taxi line is an estimate until riders confirm it (owner rule: the app always says so). */
export function isEstimated(/** @type {string | undefined} */ lineId) {
  const line = lineId && S.graph ? S.graph.byId[lineId] : null;
  return !line || line.status !== 'confirmed';
}

let seq = 0;
/** Changes every time a new set of routes arrives (the preview re-frames the map when it does). */
export const planVersion = () => seq;

/**
 * What a plan was made for: the start (just "your location" for GPS, so moving does not re-plan), the destination,
 * the preference, and whether the taxi lines had loaded.
 */
function planInputs() {
  const O = origin();
  return [
    O ? (O.kind === 'gps' ? 'gps' : O.p.join()) : '-',
    S.to ? S.to.p.join() : '-',
    S.pref,
    S.graph ? 'lines' : S.netFailed ? 'failed' : '-',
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
