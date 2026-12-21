/* Hamba nami walking router: runs on the phone, no server.
   Walks follow real streets and footpaths (web/data/walk/, built by scripts/build_map.py from Overture/OSM), not straight lines.
   The data is cut into ~2 km squares; only the squares around a trip are downloaded (and kept offline by sw.js).
   Like a taxi line, it never deals in time: only metres on foot, used to pick where to stand. Nothing here is shown as a number. */
(function (root) {
  'use strict';
  const LAT0 = -29.9, KX = 111320 * Math.cos(LAT0 * Math.PI / 180), KY = 110540;
  const GRID = 100;             // metres: size of the lookup squares used to find the nearest street
  const SNAP_MAX = 400;         // further than this from any street: we cannot help on foot
  const xy = p => [p[0] * KX, p[1] * KY];
  const ll = q => [q[0] / KX, q[1] / KY];
  const dist = (a, b) => Math.hypot((a[0] - b[0]) * KX, (a[1] - b[1]) * KY);

  /* load(path) -> Promise of parsed JSON, e.g. path => fetch('data/walk/' + path).then(r => r.json()) */
  function create(load) {
    let index = null, indexing = null;
    const cells = new Map();             // cell key -> Promise (loading or loaded)
    const node = new Map();              // junction id -> [x, y] metres
    const raw = new Map();               // junction id -> [lon, lat] as stored (integer steps)
    const adj = new Map();               // junction id -> [edge index]
    const E = [];                        // {a, b, f, P: [[x,y]...] from a to b, cum: [metres]}
    const grid = new Map();              // square key -> [edge index, segment index, ...]

    function getIndex() {
      if (index) return Promise.resolve(index);
      if (!indexing) indexing = new Promise(ok => ok(load('index.json'))).then(d => { index = d; index.has = new Set(d.cells); return d; })
        .catch(e => { indexing = null; throw e; });
      return indexing;
    }
    const gkey = (gx, gy) => (gx + 60000) * 200000 + (gy + 60000);

    function add(c) {
      const s = index.scale || 1e5;
      for (let k = 0; k < c.n.length; k += 3) { raw.set(c.n[k], [c.n[k + 1], c.n[k + 2]]); node.set(c.n[k], xy([c.n[k + 1] / s, c.n[k + 2] / s])); }
      c.e.forEach(([a, b, f, flat]) => {
        const A = node.get(a), B = node.get(b); if (!A || !B) return;
        const P = [A]; let [x, y] = raw.get(a);                           // bends are stored as steps from junction a
        for (let k = 0; k < flat.length; k += 2) { x += flat[k]; y += flat[k + 1]; P.push(xy([x / s, y / s])); }
        P.push(B);
        const cum = [0]; for (let i = 1; i < P.length; i++) cum.push(cum[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
        const id = E.length; E.push({ a, b, f: f / 100, P, cum, len: cum[cum.length - 1] });
        (adj.get(a) || adj.set(a, []).get(a)).push(id);
        if (b !== a) (adj.get(b) || adj.set(b, []).get(b)).push(id);
        for (let i = 1; i < P.length; i++) {                 // every square the piece passes through
          const x0 = Math.floor(Math.min(P[i - 1][0], P[i][0]) / GRID), x1 = Math.floor(Math.max(P[i - 1][0], P[i][0]) / GRID);
          const y0 = Math.floor(Math.min(P[i - 1][1], P[i][1]) / GRID), y1 = Math.floor(Math.max(P[i - 1][1], P[i][1]) / GRID);
          for (let gx = x0; gx <= x1; gx++) for (let gy = y0; gy <= y1; gy++) {
            const k = gkey(gx, gy); let g = grid.get(k); if (!g) grid.set(k, g = []); g.push(id, i - 1);
          }
        }
      });
    }

    /* make sure the streets within r metres of each point are loaded. Resolves to true when everything needed is in. */
    function ensure(points, r) {
      return getIndex().then(ix => {
        const keys = new Set(), dlon = r / KX, dlat = r / KY;
        points.forEach(p => {
          for (let i = Math.floor((p[0] - dlon) / ix.cell); i <= Math.floor((p[0] + dlon) / ix.cell); i++)
            for (let j = Math.floor((p[1] - dlat) / ix.cell); j <= Math.floor((p[1] + dlat) / ix.cell); j++) {
              const k = i + '_' + j; if (ix.has.has(k)) keys.add(k);
            }
        });
        return Promise.all([...keys].map(k => {
          if (!cells.has(k)) cells.set(k, new Promise(ok => ok(load(k + '.json'))).then(add).catch(e => { cells.delete(k); throw e; }));
          return cells.get(k);
        })).then(() => true);
      });
    }

    /* nearest street to p: the piece, where along it (metres from its start) and how far p is from it */
    function snap(p) {
      const q = xy(p), cx = Math.floor(q[0] / GRID), cy = Math.floor(q[1] / GRID), R = Math.ceil(SNAP_MAX / GRID);
      let best = null;
      for (let r = 0; r <= R; r++) {
        for (let gx = cx - r; gx <= cx + r; gx++) for (let gy = cy - r; gy <= cy + r; gy++) {
          if (Math.max(Math.abs(gx - cx), Math.abs(gy - cy)) !== r) continue;          // only the new ring
          const g = grid.get(gkey(gx, gy)); if (!g) continue;
          for (let k = 0; k < g.length; k += 2) {
            const id = g[k], i = g[k + 1];
            const e = E[id], a = e.P[i], b = e.P[i + 1], vx = b[0] - a[0], vy = b[1] - a[1], l2 = vx * vx + vy * vy;
            const t = l2 ? Math.max(0, Math.min(1, ((q[0] - a[0]) * vx + (q[1] - a[1]) * vy) / l2)) : 0;
            const x = a[0] + vx * t, y = a[1] + vy * t, d = Math.hypot(q[0] - x, q[1] - y);
            if (!best || d < best.d) best = { e: id, i, d, at: e.cum[i] + Math.sqrt(l2) * t, q: [x, y] };
          }
        }
        if (best && best.d <= r * GRID) break;                 // nothing in a further ring can be closer
      }
      return best && best.d <= SNAP_MAX ? best : null;
    }

    /* the part of piece e between metres s0 and s1 along it (either direction), as metre points */
    function part(e, s0, s1) {
      const at = s => { let i = 1; while (i < e.cum.length - 1 && e.cum[i] < s) i++; const a = e.P[i - 1], b = e.P[i], l = e.cum[i] - e.cum[i - 1], t = l ? (s - e.cum[i - 1]) / l : 0; return { i, q: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t] }; };
      const lo = Math.min(s0, s1), hi = Math.max(s0, s1), A = at(lo), B = at(hi), out = [A.q];
      for (let i = A.i; i < B.i; i++) out.push(e.P[i]);
      out.push(B.q);
      return s0 <= s1 ? out : out.reverse();
    }

    /* everywhere you can walk from p within max metres (street metres, footpaths a little favoured, private roads avoided).
       to(q) = metres on foot to q (Infinity if not reachable); path(q) = [lon,lat] points from p to q along the streets. */
    function reach(p, max) {
      const s = snap(p), D = new Map(), prev = new Map();
      const none = { ok: false, to: () => Infinity, path: () => null };
      if (!s) return none;
      const e0 = E[s.e], heap = [];
      const push = (n, d, via) => { if (d < (D.has(n) ? D.get(n) : Infinity) && d <= max) { D.set(n, d); prev.set(n, via); hpush(heap, [d, n]); } };
      push(e0.a, s.d + s.at * e0.f, { e: s.e, from: -1 });
      push(e0.b, s.d + (e0.len - s.at) * e0.f, { e: s.e, from: -1 });
      let settled = 0;
      while (heap.length) {
        const [d, n] = hpop(heap); if (d > D.get(n)) continue; settled++;
        (adj.get(n) || []).forEach(id => { const e = E[id], m = e.a === n ? e.b : e.a; push(m, d + e.len * e.f, { e: id, from: n }); });
      }
      function end(q) {
        const t = snap(q); if (!t) return null;
        const e = E[t.e], viaA = (D.has(e.a) ? D.get(e.a) : Infinity) + t.at * e.f, viaB = (D.has(e.b) ? D.get(e.b) : Infinity) + (e.len - t.at) * e.f;
        let best = viaA <= viaB ? { d: viaA, n: e.a } : { d: viaB, n: e.b };
        if (t.e === s.e) { const dd = s.d + Math.abs(t.at - s.at) * e.f; if (dd <= best.d) best = { d: dd, n: null }; }   // same street: straight along it
        best.d += t.d; best.t = t;
        return isFinite(best.d) ? best : null;
      }
      return {
        ok: settled >= 3,
        to: q => { const b = end(q); return b ? b.d : Infinity; },
        path: q => {
          const b = end(q); if (!b) return null;
          const t = b.t, et = E[t.e], back = [];                  // collected from q back to p, then turned round
          if (b.n === null) back.push(part(et, t.at, s.at));
          else {
            back.push(part(et, t.at, et.a === b.n ? 0 : et.len));
            let n = b.n;
            for (let guard = 0; guard < 100000; guard++) {
              const v = prev.get(n), e = E[v.e];
              if (v.from === -1) { back.push(part(e, n === e.a ? 0 : e.len, s.at)); break; }
              back.push(n === e.a ? e.P : e.P.slice().reverse());   // from n back to v.from
              n = v.from;
            }
          }
          const pts = [xy(q)];
          back.forEach(seg => seg.forEach(pt => { const l = pts[pts.length - 1]; if (Math.hypot(pt[0] - l[0], pt[1] - l[1]) > 0.5) pts.push(pt); }));
          const pq = xy(p); if (Math.hypot(pq[0] - pts[pts.length - 1][0], pq[1] - pts[pts.length - 1][1]) > 0.5) pts.push(pq);
          return pts.reverse().map(ll).map((c, i, a) => i === 0 ? p : i === a.length - 1 ? q : c);
        }
      };
    }

    /* walking route from a to b: {coords, len} or null */
    function route(a, b) {
      const R = reach(a, Math.max(1500, dist(a, b) * 3 + 500)), c = R.path(b);
      return c ? { coords: c, len: R.to(b) } : null;
    }

    return { ensure, snap, reach, route, stats: () => ({ cells: cells.size, junctions: node.size, pieces: E.length }) };
  }

  // a small binary heap of [distance, id]
  function hpush(h, x) { h.push(x); let i = h.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (h[p][0] <= h[i][0]) break; [h[p], h[i]] = [h[i], h[p]]; i = p; } }
  function hpop(h) {
    const top = h[0], last = h.pop();
    if (h.length) { h[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < h.length && h[l][0] < h[m][0]) m = l; if (r < h.length && h[r][0] < h[m][0]) m = r; if (m === i) break; [h[m], h[i]] = [h[i], h[m]]; i = m; } }
    return top;
  }

  const api = { create, dist };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.HNWalk = api;
})(this);
