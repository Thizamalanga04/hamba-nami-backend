/* Hamba nami walking router: runs on the phone, no server.
   Walks follow real streets and footpaths (web/data/walk/, built by scripts/build_map.py from Overture/OSM), not straight lines.
   The data is cut into ~2 km squares; only the squares around a trip are downloaded (and kept offline by sw.js).
   Like a taxi line, it never deals in time: only metres on foot, used to pick where to stand. Nothing here is shown as a number. */
import { KX, KY, dist } from './geo.js';

export { dist };

/** @typedef {import('./geo.js').LngLat} LngLat */
/** Local metres east and north of lon/lat 0, 0. @typedef {[number, number]} XY */

/**
 * Everywhere you can walk from one point, from walker.reach(p, max).
 * @typedef {object} Reach
 * @property {boolean} ok false when p is not near any loaded street (then walks fall back to straight lines)
 * @property {(q: LngLat) => number} to metres on foot from p to q (Infinity if out of reach)
 * @property {(q: LngLat) => LngLat[] | null} path points from p to q along the streets, or null
 */

/**
 * The walking router for one map, from create().
 * @typedef {object} Walker
 * @property {(points: LngLat[], r: number) => Promise<boolean>} ensure load the streets within r metres of each point
 * @property {(p: LngLat) => Snap | null} snap nearest loaded street to p (null when none within SNAP_MAX)
 * @property {(p: LngLat, max: number) => Reach} reach
 * @property {(a: LngLat, b: LngLat) => {coords: LngLat[], len: number} | null} route walking route from a to b
 * @property {() => {cells: number, junctions: number, pieces: number}} stats what is loaded
 */

/**
 * Where a point meets the nearest street: piece e, segment i of it, `at` metres from the piece's start,
 * d metres from the point, at q.
 * @typedef {{e: number, i: number, d: number, at: number, q: XY}} Snap
 */

/**
 * A street piece between two junctions a and b. f = how much a metre on it counts (footpaths a little less,
 * private roads more). P = its points in metres from a to b; cum = metres from a at each point.
 * @typedef {{a: number, b: number, f: number, P: XY[], cum: number[], len: number}} Edge
 */

const GRID = 100; // metres: size of the lookup squares used to find the nearest street
const SNAP_MAX = 400; // further than this from any street: we cannot help on foot
const MIN_SETTLED = 3; // a start that reaches fewer junctions than this is on a scrap of street: not trusted
const SAME_POINT = 0.5; // metres: path points closer than this are one point

/** @param {LngLat | number[]} p @returns {XY} */
const toXY = p => [p[0] * KX, p[1] * KY];
/** @param {XY | number[]} q @returns {LngLat} */
const toLngLat = q => [q[0] / KX, q[1] / KY];
/** @param {number[]} a @param {number[]} b @param {number} t @returns {XY} */
const between = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
/** One number per lookup square (fast Map key). @param {number} gx @param {number} gy */
const gridKey = (gx, gy) => (gx + 60000) * 200000 + (gy + 60000);

/**
 * A walking router that loads street squares on demand.
 * @param {(path: string) => any} load reads one data file, e.g.
 *   path => fetch('data/walk/' + path).then(r => r.json()); may return the parsed JSON or a Promise of it
 * @returns {Walker}
 */
export function create(load) {
  let index = null;
  let indexing = null;
  /** @type {Map<string, Promise<void>>} cell key -> loading or loaded */
  const cells = new Map();
  /** @type {Map<number, XY>} junction id -> metres */
  const node = new Map();
  /** @type {Map<number, number[]>} junction id -> [lon, lat] as stored (integer steps) */
  const raw = new Map();
  /** @type {Map<number, number[]>} junction id -> edge indexes */
  const adj = new Map();
  /** @type {Edge[]} */
  const E = [];
  /** @type {Map<number, number[]>} square key -> [edge index, segment index, edge index, segment index, ...] */
  const grid = new Map();

  function getIndex() {
    if (index) return Promise.resolve(index);
    if (!indexing) {
      indexing = new Promise(ok => ok(load('index.json')))
        .then(d => {
          index = d;
          index.has = new Set(d.cells);
          return d;
        })
        .catch(e => {
          indexing = null; // try again next time (the phone may be back online)
          throw e;
        });
    }
    return indexing;
  }

  /** @param {number} id @param {number} edge */
  function link(id, edge) {
    if (!adj.has(id)) adj.set(id, []);
    adj.get(id).push(edge);
  }

  /** Add one loaded square: its junctions, then its street pieces. @param {any} c */
  function add(c) {
    // A square from another build of the map (the phone is between two versions of the app) numbers its junctions
    // differently: joined up, a walk could follow the wrong streets. Refused, the trip's walks are drawn as straight lines.
    if (index.build && c.b !== index.build) throw new Error('walking square from another map build');
    const scale = index.scale || 1e5;
    for (let k = 0; k < c.n.length; k += 3) {
      raw.set(c.n[k], [c.n[k + 1], c.n[k + 2]]);
      node.set(c.n[k], toXY([c.n[k + 1] / scale, c.n[k + 2] / scale]));
    }
    c.e.forEach(([a, b, f, flat]) => {
      const A = node.get(a);
      const B = node.get(b);
      if (!A || !B) return;
      /** @type {XY[]} */
      const P = [A];
      let [x, y] = raw.get(a); // bends are stored as steps from junction a
      for (let k = 0; k < flat.length; k += 2) {
        x += flat[k];
        y += flat[k + 1];
        P.push(toXY([x / scale, y / scale]));
      }
      P.push(B);
      const cum = [0];
      for (let i = 1; i < P.length; i++)
        cum.push(cum[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
      const id = E.length;
      E.push({ a, b, f: f / 100, P, cum, len: cum[cum.length - 1] });
      link(a, id);
      if (b !== a) link(b, id);
      for (let i = 1; i < P.length; i++) addToGrid(id, i - 1, P[i - 1], P[i]);
    });
  }

  /**
   * Note segment i (from p to q) of edge id in every square it passes through.
   * @param {number} id
   * @param {number} i
   * @param {XY} p
   * @param {XY} q
   */
  function addToGrid(id, i, p, q) {
    const x0 = Math.floor(Math.min(p[0], q[0]) / GRID);
    const x1 = Math.floor(Math.max(p[0], q[0]) / GRID);
    const y0 = Math.floor(Math.min(p[1], q[1]) / GRID);
    const y1 = Math.floor(Math.max(p[1], q[1]) / GRID);
    for (let gx = x0; gx <= x1; gx++) {
      for (let gy = y0; gy <= y1; gy++) {
        const k = gridKey(gx, gy);
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k).push(id, i);
      }
    }
  }

  /**
   * Make sure the streets within r metres of each point are loaded. Resolves to true when everything needed is in.
   * @param {LngLat[]} points
   * @param {number} r
   */
  function ensure(points, r) {
    return getIndex().then(ix => {
      const keys = new Set();
      const dlon = r / KX;
      const dlat = r / KY;
      points.forEach(p => {
        for (let i = Math.floor((p[0] - dlon) / ix.cell); i <= Math.floor((p[0] + dlon) / ix.cell); i++) {
          for (let j = Math.floor((p[1] - dlat) / ix.cell); j <= Math.floor((p[1] + dlat) / ix.cell); j++) {
            const key = i + '_' + j;
            if (ix.has.has(key)) keys.add(key);
          }
        }
      });
      return Promise.all([...keys].map(loadCell)).then(() => true);
    });
  }

  /** @param {string} key */
  function loadCell(key) {
    if (!cells.has(key)) {
      const loading = new Promise(ok => ok(load(key + '.json'))).then(add).catch(e => {
        cells.delete(key); // try again next time
        throw e;
      });
      cells.set(key, loading);
    }
    return cells.get(key);
  }

  /**
   * Nearest street to p: the piece, where along it (metres from its start) and how far p is from it.
   * Looks in rings of squares around p, stopping once nothing further out can be closer.
   * @param {LngLat} p
   * @returns {Snap | null}
   */
  function snap(p) {
    const q = toXY(p);
    const cx = Math.floor(q[0] / GRID);
    const cy = Math.floor(q[1] / GRID);
    const rings = Math.ceil(SNAP_MAX / GRID);
    /** @type {Snap} */
    let best = null;
    for (let r = 0; r <= rings; r++) {
      for (let gx = cx - r; gx <= cx + r; gx++) {
        for (let gy = cy - r; gy <= cy + r; gy++) {
          if (Math.max(Math.abs(gx - cx), Math.abs(gy - cy)) !== r) continue; // only the new ring
          const g = grid.get(gridKey(gx, gy));
          if (!g) continue;
          for (let k = 0; k < g.length; k += 2) {
            const hit = closestOnSegment(g[k], g[k + 1], q);
            if (!best || hit.d < best.d) best = hit;
          }
        }
      }
      if (best && best.d <= r * GRID) break; // nothing in a further ring can be closer
    }
    return best && best.d <= SNAP_MAX ? best : null;
  }

  /** @param {number} id edge @param {number} i segment @param {XY} q @returns {Snap} */
  function closestOnSegment(id, i, q) {
    const e = E[id];
    const a = e.P[i];
    const b = e.P[i + 1];
    const vx = b[0] - a[0];
    const vy = b[1] - a[1];
    const l2 = vx * vx + vy * vy;
    const t = l2 ? Math.max(0, Math.min(1, ((q[0] - a[0]) * vx + (q[1] - a[1]) * vy) / l2)) : 0;
    const x = a[0] + vx * t;
    const y = a[1] + vy * t;
    return { e: id, i, d: Math.hypot(q[0] - x, q[1] - y), at: e.cum[i] + Math.sqrt(l2) * t, q: [x, y] };
  }

  /**
   * The part of piece e between metres s0 and s1 along it (either direction), as metre points.
   * @param {Edge} e
   * @param {number} s0
   * @param {number} s1
   * @returns {XY[]}
   */
  function part(e, s0, s1) {
    const at = (/** @type {number} */ s) => {
      let i = 1;
      while (i < e.cum.length - 1 && e.cum[i] < s) i++;
      const l = e.cum[i] - e.cum[i - 1];
      const t = l ? (s - e.cum[i - 1]) / l : 0;
      return { i, q: between(e.P[i - 1], e.P[i], t) };
    };
    const A = at(Math.min(s0, s1));
    const B = at(Math.max(s0, s1));
    const out = [A.q];
    for (let i = A.i; i < B.i; i++) out.push(e.P[i]);
    out.push(B.q);
    return s0 <= s1 ? out : out.reverse();
  }

  /**
   * Everywhere you can walk from p within max metres (street metres, footpaths a little favoured, private roads
   * avoided). A shortest-path search outwards from the street p is on (Dijkstra).
   * @param {LngLat} p
   * @param {number} max
   * @returns {Reach}
   */
  function reach(p, max) {
    const start = snap(p);
    /** @type {Reach} */
    const none = { ok: false, to: () => Infinity, path: () => null };
    if (!start) return none;
    /** @type {Map<number, number>} junction -> metres on foot from p */
    const D = new Map();
    /** @type {Map<number, {e: number, from: number}>} junction -> how we got there (from -1 = the start street) */
    const prev = new Map();
    const heap = [];
    const known = (/** @type {number} */ n) => (D.has(n) ? D.get(n) : Infinity);
    const push = (/** @type {number} */ n, /** @type {number} */ d, /** @type {{e: number, from: number}} */ via) => {
      if (d < known(n) && d <= max) {
        D.set(n, d);
        prev.set(n, via);
        hpush(heap, [d, n]);
      }
    };
    const e0 = E[start.e];
    push(e0.a, start.d + start.at * e0.f, { e: start.e, from: -1 });
    push(e0.b, start.d + (e0.len - start.at) * e0.f, { e: start.e, from: -1 });
    let settled = 0;
    while (heap.length) {
      const [d, n] = hpop(heap);
      if (d > D.get(n)) continue;
      settled++;
      (adj.get(n) || []).forEach(id => {
        const e = E[id];
        push(e.a === n ? e.b : e.a, d + e.len * e.f, { e: id, from: n });
      });
    }

    /** The best way to finish at q: through junction n (null = straight along the start street), d metres in all. */
    function finish(/** @type {LngLat} */ q) {
      const t = snap(q);
      if (!t) return null;
      const e = E[t.e];
      const viaA = known(e.a) + t.at * e.f;
      const viaB = known(e.b) + (e.len - t.at) * e.f;
      let best = viaA <= viaB ? { d: viaA, n: e.a, t } : { d: viaB, n: e.b, t };
      if (t.e === start.e) {
        const along = start.d + Math.abs(t.at - start.at) * e.f; // same street: straight along it
        if (along <= best.d) best = { d: along, n: null, t };
      }
      best.d += t.d;
      return isFinite(best.d) ? best : null;
    }

    /** @param {LngLat} q */
    function path(q) {
      const b = finish(q);
      if (!b) return null;
      const t = b.t;
      const et = E[t.e];
      const back = []; // collected from q back to p, then turned round
      if (b.n === null) {
        back.push(part(et, t.at, start.at));
      } else {
        back.push(part(et, t.at, et.a === b.n ? 0 : et.len));
        let n = b.n;
        for (let guard = 0; guard < 100000; guard++) {
          const v = prev.get(n);
          const e = E[v.e];
          if (v.from === -1) {
            back.push(part(e, n === e.a ? 0 : e.len, start.at));
            break;
          }
          back.push(n === e.a ? e.P : e.P.slice().reverse()); // from n back to v.from
          n = v.from;
        }
      }
      /** @type {XY[]} */
      const pts = [toXY(q)];
      const addPoint = (/** @type {XY} */ pt) => {
        const last = pts[pts.length - 1];
        if (Math.hypot(pt[0] - last[0], pt[1] - last[1]) > SAME_POINT) pts.push(pt);
      };
      back.forEach(seg => seg.forEach(addPoint));
      addPoint(toXY(p));
      // the exact points asked for at both ends (not their metre round trip)
      const coords = pts.reverse().map(toLngLat);
      coords[coords.length - 1] = q;
      coords[0] = p;
      return coords;
    }

    return {
      ok: settled >= MIN_SETTLED,
      to: q => {
        const b = finish(q);
        return b ? b.d : Infinity;
      },
      path,
    };
  }

  /**
   * Walking route from a to b, or null.
   * @param {LngLat} a
   * @param {LngLat} b
   */
  function route(a, b) {
    const R = reach(a, Math.max(1500, dist(a, b) * 3 + 500));
    const coords = R.path(b);
    return coords ? { coords, len: R.to(b) } : null;
  }

  return { ensure, snap, reach, route, stats: () => ({ cells: cells.size, junctions: node.size, pieces: E.length }) };
}

/* A small binary heap of [distance, id]: always hands back the smallest distance first. */

/** @param {number[][]} h @param {number[]} x */
function hpush(h, x) {
  h.push(x);
  let i = h.length - 1;
  while (i > 0) {
    const p = (i - 1) >> 1;
    if (h[p][0] <= h[i][0]) break;
    [h[p], h[i]] = [h[i], h[p]];
    i = p;
  }
}

/** @param {number[][]} h */
function hpop(h) {
  const top = h[0];
  const last = h.pop();
  if (h.length) {
    h[0] = last;
    let i = 0;
    for (;;) {
      const l = 2 * i + 1;
      const r = l + 1;
      let m = i;
      if (l < h.length && h[l][0] < h[m][0]) m = l;
      if (r < h.length && h[r][0] < h[m][0]) m = r;
      if (m === i) break;
      [h[m], h[i]] = [h[i], h[m]];
      i = m;
    }
  }
  return top;
}
