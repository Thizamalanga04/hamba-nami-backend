/* Hamba nami trip planner: runs on the phone, no server.
   Input: the taxi network (web/data/network.json), a start point and an end point.
   Output: up to 3 ways to get there with taxis: walk to a road a taxi line uses, ride, maybe change once, walk.
   Taxi lines are one-directional (a line from A to B and a separate one from B to A).
   It never deals in time: options are ranked by changes, walking and ride length (all internal, never shown).
   With a walker (web/js/walk.js) walking is measured along real streets and each walk gets its street path (leg.geom);
   without one it falls back to straight lines. */
import { KX, KY, dist } from './geo.js';

export { dist };

/* ---------- the data this file reads and makes (the app imports these types too) ---------- */

/** @typedef {import('./geo.js').LngLat} LngLat */

/**
 * A place a taxi line starts or ends at: a rank or a pick-up point.
 * @typedef {object} Stop
 * @property {string} id
 * @property {string} name
 * @property {string} [kind] e.g. 'pickup' or 'hub'
 * @property {number} lat
 * @property {number} lon
 * @property {string} [status]
 */

/**
 * A taxi rank found in the map data. Its position is unverified until someone checks it.
 * @typedef {object} Rank
 * @property {string} name
 * @property {number} lat
 * @property {number} lon
 * @property {number} [confidence] 0 to 1
 */

/**
 * Where a line comes from: 'estimated' (drawn from the road map), 'permit' or 'verified' (published by the owner from a
 * taxi permit; 'verified' once the owner went through the permit checklist) or 'confirmed' (a way riders suggested and
 * voted for, published by the owner). How sure the app says it is also depends on riders' votes (`review`):
 * js/app/status.js puts the two together. Riders must always see 'estimated' lines marked as ESTIMATED.
 * @typedef {'estimated' | 'permit' | 'verified' | 'confirmed'} LineStatus
 */

/**
 * What riders decided about a line by peer review (GET /api/lines "reviews"): 'open' while they have not decided,
 * 'confirmed' or 'disputed' once they have; y riders said yes, n said not this way.
 * @typedef {{ s: 'none' | 'open' | 'confirmed' | 'disputed', y: number, n: number }} LineReview
 */

/**
 * One taxi line, in one direction, along real roads.
 * @typedef {object} Line
 * @property {string} id
 * @property {string} corridor the two directions of one route share a corridor; changing between them is pointless
 * @property {string | null} from id of the stop it starts at, or null when it does not start at a known stop
 * @property {string | null} to id of the stop it ends at, or null
 * @property {string} name e.g. "Montclair → Durban CBD (Warwick ranks)"
 * @property {string} toward the sign in the taxi window
 * @property {string[]} via main roads it uses, in order
 * @property {LineStatus} status
 * @property {number} [length_m]
 * @property {LngLat[]} coords the road path
 * @property {number[]} names for each point of coords: index into roads of the road leading into that point
 * @property {string[]} roads road names ('' = unnamed)
 * @property {Array<[number, number]>} [nostop] point index ranges [first, last) on a freeway: no getting on or off
 * @property {string[]} [replaces] published lines only: ids of the estimated lines they replace
 * @property {{listed: string[], published?: string, validUntil?: string}} [permit] published permit lines only: the
 *   roads the permit lists, the day it was published and the last month the permit is valid ('YYYY-MM', or '')
 * @property {'riders'} [source] published 'confirmed' lines: riders suggested this way and voted for it
 * @property {LineReview} [review] what riders decided about it, when they voted (set by withPublished)
 * @property {string} [fromName] where it starts, ready to show (set by withPublished)
 * @property {string} [toName] where it ends, ready to show (set by withPublished)
 */

/**
 * The whole taxi network, as in web/data/network.json.
 * @typedef {object} Network
 * @property {number} [version]
 * @property {string} [built]
 * @property {string} [source]
 * @property {number[]} [bbox]
 * @property {string} [status_note]
 * @property {Stop[]} stops
 * @property {Rank[]} ranks
 * @property {Line[]} lines
 */

/**
 * One step of a trip. Walks have t, from, to, len and maybe geom; the other fields are for rides only.
 * @typedef {object} Leg
 * @property {'walk' | 'ride'} t
 * @property {LngLat} from
 * @property {LngLat} to
 * @property {number} len metres (used to rank options; never shown)
 * @property {LngLat[]} [geom] the path to draw: a ride's road, or a walk's streets (when the walker knows them)
 * @property {string} [line] id of the taxi line
 * @property {string} [lineName]
 * @property {LineStatus} [status]
 * @property {string} [toward] the sign of this line
 * @property {string[]} [towards] every sign that does this ride (any of those taxis will do); towards[0] is toward
 * @property {string[]} [lines] ids of every line that does this ride
 * @property {boolean} [permit] one of those lines follows a taxi permit
 * @property {boolean} [disputed] riders say the line (`line`) may be wrong: such options rank after the others
 * @property {string[]} [via] main roads along the ride, in order
 * @property {string} [boardRoad] road name where you get on
 * @property {string} [alightRoad] road name where you get off
 * @property {string | null} [atHubFrom] stop id when you get on at the start of the line (at its rank), else null
 * @property {string | null} [atHubTo] stop id when you get off at the end of the line, else null
 * @property {number} [s0] metres along the line where you get on
 * @property {number} [s1] metres along the line where you get off
 */

/**
 * One way to make the trip.
 * @typedef {object} Option
 * @property {Leg[]} legs
 * @property {number} changes how many times you change taxis (0 for one taxi, and for walking only)
 * @property {number} walk metres on foot (internal, for ranking)
 * @property {number} ride metres in taxis (internal, for ranking)
 * @property {boolean} [walkOnly] it is close: just walk
 */

/**
 * What to rank options by: 'change' (fewest changes, the default), 'walk' (least walking) or 'short' (shortest ride).
 * @typedef {'change' | 'walk' | 'short'} Preference
 */

/**
 * A taxi line you can reach on foot, from nearby().
 * @typedef {object} NearbyLine
 * @property {string} line id of the nearest line going this way on this road
 * @property {string} toward
 * @property {string} road where to stand
 * @property {number} d metres from the point (straight line)
 * @property {LngLat} at where to stand
 * @property {LineStatus} status
 * @property {string[]} lines ids of every line going this way on this road
 */

/* Internal shapes. Local metres: [x, y] east and north of lon/lat 0, 0 (flat Earth around Durban, see geo.js). */

/** @typedef {[number, number]} XY */

/**
 * What prepare() measures on each line.
 * @typedef {object} Measured
 * @property {XY[]} P the points in metres
 * @property {number[]} cum metres from the start of the line at each point
 * @property {Uint8Array} ns 1 for each freeway piece (point i to i + 1): no getting on or off there
 * @property {boolean} canStop some piece is not freeway
 * @property {number} length metres
 * @property {Sample[]} stops places to stand, every STOP_STEP metres
 */

/** A line ready for planning. @typedef {Line & Measured} PreparedLine */

/** A point along a line: s metres from its start, at q. @typedef {{s: number, q: XY}} Sample */

/**
 * A place on a line: s metres along it, d metres from where the rider is, on piece i (point i to i + 1).
 * @typedef {{d: number, s: number, i: number, q: XY, p?: LngLat, road?: string}} Spot
 */

/**
 * Where two lines pass close: s1/q1 on the first line, s2/q2 on the second, d metres apart.
 * @typedef {{s1: number, q1: XY, s2: number, q2: XY, d: number}} Meeting
 */

/**
 * The network ready for planning, from prepare().
 * @typedef {object} Prepared
 * @property {Network} net
 * @property {PreparedLine[]} lines
 * @property {Record<string, PreparedLine>} byId
 * @property {Record<string, Meeting[]>} meet places to change, keyed 'fromLineId|toLineId'
 */

/* ---------- limits ---------- */

/** Furthest we send someone on foot to a taxi road (metres). */
export const WALK_MAX = 1200;
/** Walking along streets is about this much longer than a straight line (used for the on-foot limits). */
export const STREET = 1.25;
const CHANGE_MAX = 250; // furthest walk between two taxi lines at a change
const MIN_RIDE = 300; // shorter than this is not worth a taxi
const WALK_ONLY = 700; // closer than this: just walk
const STOP_STEP = 40; // with a walker, places to stand are tried every 40 m along a taxi line
const MEET_STEP = 50; // to find where lines meet, both are looked at every 50 m...
const MEET_CELL = 250; // ...and the points sorted into squares this size, so only neighbours are compared
const CHANGE_WALK_MIN = 25; // a change closer than this needs no walk of its own
const SHORT_WALK = 15; // walks shorter than this are left out of the instructions
const AT_HUB = 30; // getting on (or off) this close to the start (or end) of a line is at its rank
const VIA_MIN = 350; // a road must carry the taxi this far to be named in "via ..."
const CHANGE_SAVES = 300; // a change is only offered if it saves more walking than this
// places to get on (or off) closer than this are the same place to a rider: one street corner, a few doors apart.
// (At 30 m, Woodlands to Chatsworth still showed two options boarding at one corner and getting off 39 m apart.)
const SAME_SPOT = 50;
const MAX_OPTIONS = 3;
// added to an option's score for each taxi line riders dispute: larger than any real difference between options, so
// every other way ranks first; the option is still offered when there is no other way
const DISPUTED_PENALTY = 1e6;

/** @param {LngLat | number[]} p @returns {XY} */
const toXY = p => [p[0] * KX, p[1] * KY];
/** @param {XY | number[]} q @returns {LngLat} */
const toLngLat = q => [q[0] / KX, q[1] / KY];
/**
 * The point a fraction t of the way from a to b.
 * @param {number[]} a
 * @param {number[]} b
 * @param {number} t
 * @returns {XY}
 */
const between = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

/* ---------- getting the network ready ---------- */

/**
 * Measure every line and find where lines meet (the places to change taxis). Done once per network;
 * plan() and nearby() take the result.
 * @param {Network} net
 * @returns {Prepared}
 */
export function prepare(net) {
  const lines = net.lines.map(prepareLine);
  /** @type {Record<string, PreparedLine>} */
  const byId = {};
  lines.forEach(L => {
    byId[L.id] = L;
  });
  return { net, lines, byId, meet: findMeetings(lines) };
}

/**
 * @param {Line} L
 * @returns {PreparedLine}
 */
function prepareLine(L) {
  const P = L.coords.map(toXY);
  const cum = [0];
  for (let i = 1; i < P.length; i++) cum.push(cum[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
  const ns = new Uint8Array(Math.max(0, P.length - 1)); // 1 = freeway piece: no getting on or off here
  (L.nostop || []).forEach(([a, b]) => ns.fill(1, a, b));
  /** @type {PreparedLine} */
  const out = { ...L, P, cum, ns, canStop: ns.some(x => !x), length: cum[cum.length - 1], stops: [] };
  out.stops = sample(out, STOP_STEP);
  return out;
}

/**
 * Where lines meet: every MEET_STEP metres along each line, the closest point of every other line within CHANGE_MAX.
 * The two directions of one route (same corridor) never count: changing between them takes you back.
 * @param {PreparedLine[]} lines
 * @returns {Record<string, Meeting[]>}
 */
function findMeetings(lines) {
  const samples = lines.map(L => sample(L, MEET_STEP));
  const cellKey = (/** @type {number} */ cx, /** @type {number} */ cy) => cx + ',' + cy;
  /** @type {Map<string, {li: number, s: Sample}[]>} */
  const grid = new Map();
  samples.forEach((points, li) =>
    points.forEach(s => {
      const k = cellKey(Math.floor(s.q[0] / MEET_CELL), Math.floor(s.q[1] / MEET_CELL));
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push({ li, s });
    }),
  );
  /** @type {Record<string, Meeting[]>} */
  const meet = {};
  samples.forEach((points, li) =>
    points.forEach(s => {
      const cx = Math.floor(s.q[0] / MEET_CELL);
      const cy = Math.floor(s.q[1] / MEET_CELL);
      /** @type {Record<number, {d: number, s2: number, q2: XY}>} closest point of each other line */
      const best = {};
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (const o of grid.get(cellKey(cx + dx, cy + dy)) || []) {
            if (o.li === li || lines[o.li].corridor === lines[li].corridor) continue;
            const d = Math.hypot(o.s.q[0] - s.q[0], o.s.q[1] - s.q[1]);
            if (d <= CHANGE_MAX && (!best[o.li] || d < best[o.li].d)) best[o.li] = { d, s2: o.s.s, q2: o.s.q };
          }
        }
      }
      for (const lj in best) {
        const k = lines[li].id + '|' + lines[lj].id;
        if (!meet[k]) meet[k] = [];
        meet[k].push({ s1: s.s, q1: s.q, s2: best[lj].s2, q2: best[lj].q2, d: best[lj].d });
      }
    }),
  );
  return meet;
}

/**
 * Points every `step` metres along a line, leaving out freeway pieces (no stopping there).
 * @param {PreparedLine} L
 * @param {number} step
 * @returns {Sample[]}
 */
function sample(L, step) {
  const out = [];
  let next = 0;
  for (let i = 1; i < L.P.length; i++) {
    const s0 = L.cum[i - 1];
    const len = L.cum[i] - s0;
    while (next <= L.cum[i] && len > 0) {
      if (!L.ns[i - 1]) out.push({ s: next, q: between(L.P[i - 1], L.P[i], (next - s0) / len) });
      next += step;
    }
  }
  return out;
}

/* ---------- places on a line ---------- */

/**
 * The nearest point on a line to p where a taxi can stop (not on a freeway).
 * @param {PreparedLine} L
 * @param {LngLat} p
 * @returns {Spot} s = metres along the line, d = metres from p, road = the road's name there
 */
export function nearest(L, p) {
  const q = toXY(p);
  /** @type {Spot} */
  let best = null;
  for (let i = 1; i < L.P.length; i++) {
    if (L.ns && L.ns[i - 1] && L.canStop) continue;
    const a = L.P[i - 1];
    const b = L.P[i];
    const vx = b[0] - a[0];
    const vy = b[1] - a[1];
    const len2 = vx * vx + vy * vy;
    const t = len2 ? Math.max(0, Math.min(1, ((q[0] - a[0]) * vx + (q[1] - a[1]) * vy) / len2)) : 0;
    const x = a[0] + vx * t;
    const y = a[1] + vy * t;
    const d = Math.hypot(q[0] - x, q[1] - y);
    if (!best || d < best.d) best = { d, s: L.cum[i - 1] + Math.sqrt(len2) * t, i: i - 1, q: [x, y] };
  }
  best.p = toLngLat(best.q);
  best.road = roadAt(L, best.i);
  return best;
}

/**
 * Name of the road on piece i (point i to point i + 1). Unnamed bits at junctions borrow the nearest name.
 * @param {PreparedLine} L
 * @param {number} i
 */
function roadAt(L, i) {
  const n = L.names.length;
  // names[j] is the road leading into point j, so piece k is names[k + 1]
  const nameOfPiece = (/** @type {number} */ k) => L.roads[L.names[Math.max(0, Math.min(k + 1, n - 1))]] || '';
  for (let k = 0; k < 40; k++) {
    const ahead = nameOfPiece(i + k);
    if (ahead) return ahead;
    const behind = nameOfPiece(i - k);
    if (behind) return behind;
  }
  return '';
}

/**
 * The piece of the line that s metres along it falls on.
 * @param {PreparedLine} L
 * @param {number} s
 */
function pieceAt(L, s) {
  let i = 1;
  while (i < L.cum.length - 1 && L.cum[i] < s) i++;
  return i - 1;
}

/**
 * Where s metres along the line is, and the piece it is on.
 * @param {PreparedLine} L
 * @param {number} s
 */
function pointAt(L, s) {
  const i = pieceAt(L, s) + 1;
  const len = L.cum[i] - L.cum[i - 1];
  const t = len ? (s - L.cum[i - 1]) / len : 0;
  return { i, q: between(L.P[i - 1], L.P[i], t) };
}

/**
 * The part of a line between s0 and s1 metres along it.
 * @param {PreparedLine} L
 * @param {number} s0
 * @param {number} s1
 * @returns {LngLat[]}
 */
export function slice(L, s0, s1) {
  const A = pointAt(L, s0);
  const B = pointAt(L, s1);
  const out = [toLngLat(A.q)];
  for (let i = A.i; i < B.i; i++) out.push(L.coords[i]);
  out.push(toLngLat(B.q));
  return out;
}

/**
 * Main-road names along a ride, in order (for "via ...").
 * @param {PreparedLine} L
 * @param {number} s0
 * @param {number} s1
 */
function viaRoads(L, s0, s1) {
  /** @type {string[]} */
  const out = [];
  let current = null;
  let run = 0;
  const finishRun = () => {
    if (current && run >= VIA_MIN && !out.includes(current)) out.push(current);
  };
  for (let i = 1; i < L.P.length; i++) {
    if (L.cum[i] < s0 || L.cum[i - 1] > s1) continue;
    const name = roadAt(L, i - 1);
    const len = Math.min(L.cum[i], s1) - Math.max(L.cum[i - 1], s0);
    if (name === current) {
      run += len;
    } else {
      finishRun();
      current = name;
      run = len;
    }
  }
  finishRun();
  return out;
}

/* ---------- legs and options ---------- */

/**
 * A ride on line L, getting on at a and off at b.
 * @param {PreparedLine} L
 * @param {Spot} a
 * @param {Spot} b
 * @returns {Leg}
 */
function rideLeg(L, a, b) {
  return {
    t: 'ride',
    line: L.id,
    toward: L.toward,
    lineName: L.name,
    status: L.status,
    from: a.p,
    to: b.p,
    boardRoad: a.road || roadAt(L, a.i),
    alightRoad: b.road || roadAt(L, b.i),
    s0: a.s,
    s1: b.s,
    len: b.s - a.s,
    geom: slice(L, a.s, b.s),
    via: viaRoads(L, a.s, b.s),
    atHubFrom: a.s < AT_HUB ? L.from : null,
    atHubTo: L.length - b.s < AT_HUB ? L.to : null,
    towards: [L.toward],
    lines: [L.id],
    permit: L.status === 'permit' || L.status === 'verified',
    disputed: !!(L.review && L.review.s === 'disputed'),
  };
}

/**
 * @param {LngLat} from
 * @param {LngLat} to
 * @param {number | null} [len] metres on foot when known (along the streets), else the straight line
 * @returns {Leg}
 */
const walkLeg = (from, to, len) => ({ t: 'walk', from, to, len: len == null ? dist(from, to) : len });

/**
 * @param {Leg[]} allLegs
 * @returns {Option}
 */
function makeOption(allLegs) {
  const legs = allLegs.filter(l => l.t !== 'walk' || l.len > SHORT_WALK);
  const rides = legs.filter(l => l.t === 'ride');
  const walks = legs.filter(l => l.t === 'walk');
  return {
    legs,
    changes: rides.length - 1,
    walk: walks.reduce((sum, l) => sum + l.len, 0),
    ride: rides.reduce((sum, l) => sum + l.len, 0),
  };
}

/** @param {Option} o */
const ridesOf = o => o.legs.filter(l => l.t === 'ride');

/** Does a taxi of this option ride a line riders dispute? @param {Option} o */
const isDisputed = o => ridesOf(o).some(l => l.disputed);

/**
 * Lower is better. Internal only: the rider sees the order, never these numbers.
 * @param {Option} o
 * @param {Preference | string} pref
 */
function score(o, pref) {
  const w = o.walk;
  const c = o.changes;
  const r = o.ride;
  const longWalk = Math.max(0, w - 800) * 3;
  if (o.walkOnly) return pref === 'walk' ? 1e5 + w : -1; // it's close: walking first, taxis as alternatives
  const doubt = ridesOf(o).filter(l => l.disputed).length * DISPUTED_PENALTY;
  if (pref === 'walk') return doubt + w * 10 + c * 1500 + r * 0.05;
  if (pref === 'short') return doubt + r + w * 1.5 + c * 800;
  return doubt + c * 100000 + w * 2 + longWalk + r * 0.1; // 'change' (default): fewest changes first
}

/* ---------- planning a trip ---------- */

/**
 * Where to stand on line L to walk the least from p along the streets.
 * @param {PreparedLine} L
 * @param {LngLat} p
 * @param {import('./walk.js').Reach} reach walker.reach(p)
 * @param {number} cap furthest walk, metres
 * @returns {Spot} d is Infinity when nowhere on the line is within walking distance
 */
function nearestWalk(L, p, reach, cap) {
  const q = toXY(p);
  /** @type {Spot} */
  let best = null;
  for (const st of L.stops) {
    // a street walk is never shorter than the straight line, so skip the street search for places too far anyway
    if (Math.hypot(st.q[0] - q[0], st.q[1] - q[1]) > cap) continue;
    const d = reach.to(toLngLat(st.q));
    if (d <= cap && (!best || d < best.d)) best = { d, s: st.s, q: st.q, i: 0 };
  }
  if (!best) {
    const n = nearest(L, p);
    n.d = Infinity;
    return n;
  }
  best.i = pieceAt(L, best.s);
  best.p = toLngLat(best.q);
  best.road = roadAt(L, best.i);
  return best;
}

/**
 * What every option for one trip shares.
 * @typedef {object} Trip
 * @property {LngLat} O start
 * @property {LngLat} T destination
 * @property {boolean} onFoot walks are measured along the streets
 * @property {number} cap furthest walk to or from a taxi, metres
 * @property {Record<string, Spot>} board where to get on each line
 * @property {Record<string, Spot>} alight where to get off each line
 */

/**
 * Up to 3 ways from O to T, best first.
 * @param {Prepared} G from prepare()
 * @param {LngLat} O start
 * @param {LngLat} T destination
 * @param {Preference} [pref]
 * @param {import('./walk.js').Walker} [W] street walker with the streets around O and T loaded;
 *   without it walks are straight lines
 * @returns {Option[]}
 */
export function plan(G, O, T, pref, W) {
  const reachO = W && W.reach(O, WALK_MAX * STREET);
  const reachT = W && W.reach(T, WALK_MAX * STREET);
  const onFoot = !!(reachO && reachO.ok && reachT && reachT.ok);
  const cap = onFoot ? WALK_MAX * STREET : WALK_MAX;

  /** @type {Option[]} */
  const options = [];
  const direct = onFoot ? reachO.to(T) : dist(O, T);
  if (direct <= (onFoot ? WALK_ONLY * STREET : WALK_ONLY)) {
    options.push({ legs: [walkLeg(O, T, direct)], changes: 0, walk: direct, ride: 0, walkOnly: true });
  }

  /** @type {Trip} */
  const trip = { O, T, onFoot, cap, board: {}, alight: {} };
  G.lines.forEach(L => {
    trip.board[L.id] = onFoot ? nearestWalk(L, O, reachO, cap) : nearest(L, O);
    trip.alight[L.id] = onFoot ? nearestWalk(L, T, reachT, cap) : nearest(L, T);
  });
  options.push(...oneTaxi(G, trip), ...twoTaxis(G, trip));

  // a change is pointless if one taxi does it with about the same walking (one riders say may be wrong does not count)
  const directs = options.filter(o => o.changes === 0 && !o.walkOnly && !isDisputed(o));
  const worthIt = options.filter(o => o.changes === 0 || !directs.some(d => d.walk <= o.walk + CHANGE_SAVES));

  const choices = mergeSameSpots(mergeSameRoads(worthIt));
  const best = choices.sort((x, y) => score(x, pref) - score(y, pref)).slice(0, MAX_OPTIONS);
  if (onFoot) best.forEach(o => addStreetPaths(o, reachO, reachT));
  return best;
}

/**
 * Options with one taxi: walk to the line, ride, walk to the destination.
 * @param {Prepared} G
 * @param {Trip} trip
 */
function oneTaxi(G, trip) {
  /** @type {Option[]} */
  const out = [];
  G.lines.forEach(L => {
    const a = trip.board[L.id];
    const b = trip.alight[L.id];
    if (a.d > trip.cap || b.d > trip.cap || b.s - a.s < MIN_RIDE) return;
    out.push(makeOption([firstWalk(trip, a), rideLeg(L, a, b), lastWalk(trip, b)]));
  });
  return out;
}

/**
 * Options with two taxis and one change, at the meeting point that keeps the rides and the change walk shortest.
 * @param {Prepared} G
 * @param {Trip} trip
 */
function twoTaxis(G, trip) {
  /** @type {Option[]} */
  const out = [];
  G.lines.forEach(L1 => {
    const a = trip.board[L1.id];
    if (a.d > trip.cap) return;
    G.lines.forEach(L2 => {
      const b = trip.alight[L2.id];
      if (L2 === L1 || b.d > trip.cap) return;
      const meetings = G.meet[L1.id + '|' + L2.id];
      if (!meetings) return;
      const c = bestChange(meetings, a, b);
      if (!c) return;
      /** @type {Spot} */
      const off = { s: c.s1, p: toLngLat(c.q1), i: pieceAt(L1, c.s1), q: c.q1, d: 0 };
      /** @type {Spot} */
      const on = { s: c.s2, p: toLngLat(c.q2), i: pieceAt(L2, c.s2), q: c.q2, d: 0 };
      off.road = roadAt(L1, off.i);
      on.road = roadAt(L2, on.i);
      const legs = [firstWalk(trip, a), rideLeg(L1, a, off)];
      if (c.d > CHANGE_WALK_MIN) legs.push(walkLeg(off.p, on.p));
      legs.push(rideLeg(L2, on, b), lastWalk(trip, b));
      out.push(makeOption(legs));
    });
  });
  return out;
}

/**
 * The meeting point to change at: both rides long enough, least riding and change walking.
 * @param {Meeting[]} meetings
 * @param {Spot} a where you get on the first line
 * @param {Spot} b where you get off the second line
 */
function bestChange(meetings, a, b) {
  let best = null;
  let bestCost = Infinity;
  for (const c of meetings) {
    if (c.s1 - a.s < MIN_RIDE || b.s - c.s2 < MIN_RIDE) continue;
    const cost = c.s1 - a.s + (b.s - c.s2) + 4 * c.d;
    if (cost < bestCost) {
      best = c;
      bestCost = cost;
    }
  }
  return best;
}

/** @param {Trip} trip @param {Spot} a */
const firstWalk = (trip, a) => walkLeg(trip.O, a.p, trip.onFoot ? a.d : null);
/** @param {Trip} trip @param {Spot} b */
const lastWalk = (trip, b) => walkLeg(b.p, trip.T, trip.onFoot ? b.d : null);

/**
 * Two options are one choice for the rider; keep the one with less walking, and let each of its rides list every
 * taxi (sign and line) the other one could use.
 * @param {Option} kept
 * @param {Option} other
 * @returns {Option}
 */
function combine(kept, other) {
  const [keep, drop] = score(other, 'walk') < score(kept, 'walk') ? [other, kept] : [kept, other];
  const keepRides = ridesOf(keep);
  ridesOf(drop).forEach((ride, i) => {
    const into = keepRides[i];
    ride.towards.forEach(x => {
      if (!into.towards.includes(x)) into.towards.push(x);
    });
    ride.lines.forEach(x => {
      if (!into.lines.includes(x)) into.lines.push(x);
    });
    if (ride.permit) into.permit = true; // one of these taxis follows a permit route
  });
  return keep;
}

/**
 * Several lines between the same roads are one choice for the rider: any of those taxis will do.
 * The last taxi must also go the same way; an earlier one only has to pass the change road.
 * @param {Option[]} options
 */
function mergeSameRoads(options) {
  /** @param {Option} o */
  const roadsKey = o => {
    if (o.walkOnly) return 'walk';
    const rides = ridesOf(o);
    return rides
      .map((l, i) => (i === rides.length - 1 ? l.toward : '*') + '@' + l.boardRoad + '>' + l.alightRoad)
      .join('|');
  };
  /** @type {Map<string, Option>} */
  const groups = new Map();
  for (const o of options) {
    const key = roadsKey(o);
    const same = groups.get(key);
    groups.set(key, same ? combine(same, o) : o);
  }
  return [...groups.values()];
}

/**
 * Options that get on, change and get off at the same places (within SAME_SPOT) are the same trip,
 * even when the taxis' signs differ (for example a last taxi toward Woodlands, Yellowwood Park or Woodhaven
 * that all pass the destination): one choice that lists every sign.
 * @param {Option[]} options
 */
function mergeSameSpots(options) {
  /** @type {Option[]} */
  const out = [];
  for (const o of options) {
    const at = out.findIndex(k => sameSpots(k, o));
    if (at < 0) out.push(o);
    else out[at] = combine(out[at], o);
  }
  return out;
}

/** @param {Option} a @param {Option} b */
function sameSpots(a, b) {
  const ra = ridesOf(a);
  const rb = ridesOf(b);
  if (!ra.length || ra.length !== rb.length) return false;
  return ra.every((r, i) => dist(r.from, rb[i].from) <= SAME_SPOT && dist(r.to, rb[i].to) <= SAME_SPOT);
}

/**
 * Street paths for the walks at the start and the end (the change walk stays a straight line here).
 * @param {Option} option
 * @param {import('./walk.js').Reach} reachO
 * @param {import('./walk.js').Reach} reachT
 */
function addStreetPaths(option, reachO, reachT) {
  const last = option.legs.length - 1;
  option.legs.forEach((leg, i) => {
    if (leg.t !== 'walk' || leg.geom) return;
    let path = null;
    if (i === 0) {
      path = reachO.path(leg.to);
    } else if (i === last) {
      const back = reachT.path(leg.from);
      if (back) path = back.reverse();
    }
    if (path) leg.geom = path;
  });
}

/**
 * Taxi lines you can reach on foot from p, one entry per (direction, road), nearest first.
 * @param {Prepared} G
 * @param {LngLat} p
 * @param {number} [radius] metres, WALK_MAX when not given
 * @returns {NearbyLine[]}
 */
export function nearby(G, p, radius) {
  const max = radius || WALK_MAX;
  /** @type {Map<string, NearbyLine>} */
  const out = new Map();
  G.lines.forEach(L => {
    const a = nearest(L, p);
    if (a.d > max || L.length - a.s < MIN_RIDE) return;
    const key = L.toward + '@' + a.road;
    const same = out.get(key);
    if (!same || a.d < same.d) {
      const lines = same ? same.lines.concat(L.id) : [L.id];
      out.set(key, { line: L.id, toward: L.toward, road: a.road, d: a.d, at: a.p, status: L.status, lines });
    } else {
      same.lines.push(L.id);
    }
  });
  return [...out.values()].sort((x, y) => x.d - y.d);
}

/* ---------- routes published by the owner ---------- */

/**
 * Routes the owner published (owner.html, served by /api/lines) replace the estimated lines they name, and each line
 * gets what riders decided about it by vote (`review`). Both arrive over the network, so each one is checked here: a
 * broken or odd line or review is dropped, never fatal. Every line of the result, estimated or published, gets fromName
 * and toName ready to show, so the app never has to look a stop up by id (a published route may start or end away from
 * every known stop: from/to are then null).
 * @param {Network} net
 * @param {unknown} extra the published lines, as received
 * @param {unknown} [reviews] what riders decided about each line, by line id (GET /api/lines "reviews"), as received
 * @returns {Network} a new network (net itself is not changed)
 */
export function withPublished(net, extra, reviews) {
  /** @type {Map<string, string>} */
  const stopNames = new Map(net.stops.map(s => [s.id, s.name]));
  /** @type {Line[]} */
  const published = [];
  for (const raw of Array.isArray(extra) ? extra : []) {
    const line = cleanPublished(raw, stopNames);
    if (line && !published.some(l => l.id === line.id)) published.push(line);
  }
  const gone = new Set();
  published.forEach(l => {
    gone.add(l.id);
    l.replaces.forEach(id => gone.add(id));
  });
  /** @type {Line[]} */
  const kept = net.lines.filter(l => !gone.has(l.id)).map(l => ({ ...l, ...displayNames(l, stopNames) }));
  const byLine = reviews && typeof reviews === 'object' ? /** @type {Record<string, unknown>} */ (reviews) : {};
  return {
    ...net,
    lines: kept.concat(published).map(l => {
      const review = Object.prototype.hasOwnProperty.call(byLine, l.id) ? cleanReview(byLine[l.id]) : null;
      return review ? { ...l, review } : l;
    }),
  };
}

const REVIEW_STATES = ['none', 'open', 'confirmed', 'disputed'];
/** @param {unknown} n */
const riders = n => (Number.isInteger(n) && /** @type {number} */ (n) >= 0 ? /** @type {number} */ (n) : 0);

/**
 * What riders decided about a line, as received from the server, or null when it is not one.
 * @param {unknown} raw
 * @returns {LineReview | null}
 */
export function cleanReview(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const { s, y, n } = /** @type {Record<string, unknown>} */ (raw);
  if (!REVIEW_STATES.includes(/** @type {string} */ (s))) return null;
  return { s: /** @type {LineReview['s']} */ (s), y: riders(y), n: riders(n) };
}

/**
 * Where a published line comes from. The server stored only permit routes before v0.15, so anything else it sends is
 * one: 'confirmed' needs riders as its source (a way riders suggested), never an assumption.
 * @param {any} raw
 * @returns {LineStatus}
 */
function publishedStatus(raw) {
  if (raw.status === 'verified') return 'verified';
  if (raw.status === 'confirmed' && raw.source === 'riders') return 'confirmed';
  return 'permit';
}

/** A permit's last valid month, 'YYYY-MM', or '' when it has none we can read. @param {unknown} value */
const month = value => (typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value) ? value : '');

/** @param {unknown} value @returns {string} */
const text = value => (typeof value === 'string' ? value.trim() : '');
/** @param {unknown} value @returns {string[]} */
const textList = value => (Array.isArray(value) ? value.map(text).filter(Boolean) : []);
/** @param {unknown} c */
const isLngLat = c =>
  Array.isArray(c) &&
  c.length >= 2 &&
  Number.isFinite(c[0]) &&
  Number.isFinite(c[1]) &&
  Math.abs(c[0]) <= 180 &&
  Math.abs(c[1]) <= 90;

/**
 * A published line as the planner needs it, or null when it cannot be drawn safely.
 * Only the fields the app uses are kept, each as the type the app expects. Text stays plain text:
 * the app escapes it when it shows it.
 * @param {any} raw
 * @param {Map<string, string>} stopNames
 * @returns {Line | null}
 */
function cleanPublished(raw, stopNames) {
  if (!raw || typeof raw !== 'object') return null;
  const { id, coords, names, roads } = raw;
  if (typeof id !== 'string' || !id) return null;
  if (!Array.isArray(coords) || coords.length < 2 || !coords.every(isLngLat)) return null;
  if (!Array.isArray(roads)) return null;
  const roadIndex = (/** @type {any} */ n) => Number.isInteger(n) && n >= 0 && n < roads.length;
  if (!Array.isArray(names) || names.length !== coords.length || !names.every(roadIndex)) return null;
  const nostop = cleanNoStop(raw.nostop, coords.length);
  // a freeway stretch we cannot read: better no line than telling someone to get off on a freeway
  if (!nostop) return null;

  /** @type {LngLat[]} */
  const path = coords.map(c => [c[0], c[1]]);
  let length = 0;
  for (let i = 1; i < path.length; i++) length += dist(path[i - 1], path[i]);
  const status = publishedStatus(raw);
  const permit = raw.permit || {};
  /** @type {Line} */
  const line = {
    id,
    corridor: text(raw.corridor) || id,
    from: stopNames.has(raw.from) ? raw.from : null,
    to: stopNames.has(raw.to) ? raw.to : null,
    name: text(raw.name),
    toward: text(raw.toward),
    via: textList(raw.via),
    status,
    length_m: Math.round(length),
    coords: path,
    names: names.slice(),
    roads: roads.map(text),
    nostop,
    replaces: textList(raw.replaces),
  };
  if (status === 'confirmed') line.source = 'riders';
  else
    line.permit = {
      listed: textList(permit.listed),
      published: text(permit.published),
      validUntil: month(permit.validUntil),
    };
  const shown = displayNames(line, stopNames);
  if (!line.toward) line.toward = shown.toName;
  if (!line.name) line.name = shown.fromName + ' \u2192 ' + shown.toName;
  return { ...line, ...shown };
}

/**
 * The freeway stretches of a published line, or null when they are not a list of [first, last) point indexes.
 * @param {unknown} value
 * @param {number} points how many points the line has
 * @returns {Array<[number, number]> | null}
 */
function cleanNoStop(value, points) {
  if (value == null) return [];
  if (!Array.isArray(value)) return null;
  /** @type {Array<[number, number]>} */
  const out = [];
  for (const r of value) {
    const ok = Array.isArray(r) && Number.isInteger(r[0]) && Number.isInteger(r[1]) && r[0] >= 0 && r[0] < r[1];
    if (!ok || r[1] > points) return null;
    out.push([r[0], r[1]]);
  }
  return out;
}

/**
 * Where a line starts and ends, in words: the stop's name when it is a known stop; otherwise the line's own name
 * ("A → B"), its sign (for the end), the first or last road it uses, or a plain description.
 * @param {Line} line
 * @param {Map<string, string>} stopNames
 * @returns {{fromName: string, toName: string}}
 */
function displayNames(line, stopNames) {
  const [nameFrom, nameTo] = nameParts(line.name);
  const roadsInOrder = line.names.map(n => line.roads[n]).filter(Boolean);
  return {
    fromName: stopNames.get(line.from) || nameFrom || roadsInOrder[0] || 'Start of route',
    toName: stopNames.get(line.to) || nameTo || line.toward || roadsInOrder[roadsInOrder.length - 1] || 'End of route',
  };
}

/**
 * "Montclair → Durban CBD" -> ['Montclair', 'Durban CBD']; anything else -> ['', ''].
 * @param {string} name
 */
function nameParts(name) {
  const parts = (name || '').split('\u2192').map(s => s.trim());
  return parts.length === 2 && parts[0] && parts[1] ? parts : ['', ''];
}
