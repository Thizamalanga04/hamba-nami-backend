/* Hamba nami trip planner: runs on the phone, no server.
   Input: the taxi network (web/data/network.json), a start point and an end point.
   Output: up to 3 ways to get there with taxis: walk to a road a taxi line uses, ride, maybe change once, walk.
   Taxi lines are one-directional (a line from A to B and a separate one from B to A).
   It never deals in time: options are ranked by changes, walking and ride length (all internal, never shown).
   With a walker (web/js/walk.js) walking is measured along real streets and each walk gets its street path (leg.geom);
   without one it falls back to straight lines. */
(function (root) {
  'use strict';
  const LAT0 = -29.9, KX = 111320 * Math.cos(LAT0 * Math.PI / 180), KY = 110540;
  const WALK_MAX = 1200;        // furthest we send someone on foot to a taxi road (metres)
  const CHANGE_MAX = 250;       // furthest walk between two taxi lines at a change
  const MIN_RIDE = 300;         // shorter than this is not worth a taxi
  const WALK_ONLY = 700;        // closer than this: just walk
  const STREET = 1.25;          // walking along streets is about this much longer than a straight line (used for the on-foot limits)
  const STOP_STEP = 40;         // with a walker, places to stand are tried every 40 m along a taxi line
  const xy = p => [p[0] * KX, p[1] * KY];                 // [lon, lat] -> local metres
  const ll = q => [q[0] / KX, q[1] / KY];
  const dist = (a, b) => Math.hypot((a[0] - b[0]) * KX, (a[1] - b[1]) * KY);

  function prepare(net) {
    const lines = net.lines.map(L => {
      const P = L.coords.map(xy), cum = [0];
      for (let i = 1; i < P.length; i++) cum.push(cum[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
      const ns = new Uint8Array(Math.max(0, P.length - 1));          // 1 = freeway piece: no getting on or off here
      (L.nostop || []).forEach(([a, b]) => ns.fill(1, a, b));
      const out = Object.assign({}, L, { P, cum, ns, canStop: ns.some(x => !x), length: cum[cum.length - 1] });
      out.stops = sample(out, STOP_STEP);
      return out;
    });
    const byId = {}; lines.forEach(L => { byId[L.id] = L; });
    // where lines meet: sample every 50 m, match against other lines' samples in a 250 m grid
    const CELL = 250, grid = new Map(), samples = lines.map(L => sample(L, 50));
    samples.forEach((ss, li) => ss.forEach(s => {
      const k = Math.floor(s.q[0] / CELL) + ',' + Math.floor(s.q[1] / CELL);
      if (!grid.has(k)) grid.set(k, []); grid.get(k).push({ li, s });
    }));
    const meet = {};               // meet['a|b'] = [{s1, s2, d, q1, q2}]
    samples.forEach((ss, li) => ss.forEach(s => {
      const cx = Math.floor(s.q[0] / CELL), cy = Math.floor(s.q[1] / CELL), best = {};
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) (grid.get((cx + dx) + ',' + (cy + dy)) || []).forEach(o => {
        if (o.li === li || lines[o.li].corridor === lines[li].corridor) return;
        const d = Math.hypot(o.s.q[0] - s.q[0], o.s.q[1] - s.q[1]);
        if (d <= CHANGE_MAX && (!best[o.li] || d < best[o.li].d)) best[o.li] = { d, s2: o.s.s, q2: o.s.q };
      });
      for (const lj in best) { const k = lines[li].id + '|' + lines[lj].id; (meet[k] = meet[k] || []).push({ s1: s.s, q1: s.q, s2: best[lj].s2, q2: best[lj].q2, d: best[lj].d }); }
    }));
    return { net, lines, byId, meet };
  }

  function sample(L, step) {
    const out = []; let next = 0;
    for (let i = 1; i < L.P.length; i++) {
      const a = L.P[i - 1], b = L.P[i], s0 = L.cum[i - 1], len = L.cum[i] - s0;
      while (next <= L.cum[i] && len > 0) { const t = (next - s0) / len; if (!L.ns[i - 1]) out.push({ s: next, q: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t] }); next += step; }
    }
    return out;
  }

  /* nearest point on a line to p ([lon,lat]) where a taxi can stop (not on a freeway); s = metres along the line */
  function nearest(L, p) {
    const q = xy(p); let best = null;
    for (let i = 1; i < L.P.length; i++) {
      if (L.ns && L.ns[i - 1] && L.canStop) continue;
      const a = L.P[i - 1], b = L.P[i], vx = b[0] - a[0], vy = b[1] - a[1], len2 = vx * vx + vy * vy;
      const t = len2 ? Math.max(0, Math.min(1, ((q[0] - a[0]) * vx + (q[1] - a[1]) * vy) / len2)) : 0;
      const x = a[0] + vx * t, y = a[1] + vy * t, d = Math.hypot(q[0] - x, q[1] - y);
      if (!best || d < best.d) best = { d, s: L.cum[i - 1] + Math.sqrt(len2) * t, i: i - 1, q: [x, y] };
    }
    best.p = ll(best.q); best.road = roadAt(L, best.i);
    return best;
  }
  function roadAt(L, i) {                       // name of the road piece i (vertex i to i+1); unnamed junction bits borrow the nearest name
    const n = L.names.length, at = k => L.roads[L.names[Math.max(0, Math.min(k + 1, n - 1))]] || '';   // names[j] = road leading into vertex j
    for (let k = 0; k < 40; k++) { const a = at(i + k); if (a) return a; const b = at(i - k); if (b) return b; }
    return '';
  }

  /* the part of a line between s0 and s1, as [lon,lat] coords */
  function slice(L, s0, s1) {
    const out = [];
    const at = s => { let i = 1; while (i < L.cum.length - 1 && L.cum[i] < s) i++; const a = L.P[i - 1], b = L.P[i], len = L.cum[i] - L.cum[i - 1], t = len ? (s - L.cum[i - 1]) / len : 0; return { i, q: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t] }; };
    const A = at(s0), B = at(s1);
    out.push(ll(A.q)); for (let i = A.i; i < B.i; i++) out.push(L.coords[i]); out.push(ll(B.q));
    return out;
  }

  /* main-road names along a ride, in order (for "via ...") */
  function viaRoads(L, s0, s1) {
    const out = [], seen = new Set(); let cur = null, run = 0;
    for (let i = 1; i < L.P.length; i++) {
      if (L.cum[i] < s0 || L.cum[i - 1] > s1) continue;
      const nm = roadAt(L, i - 1), len = Math.min(L.cum[i], s1) - Math.max(L.cum[i - 1], s0);
      if (nm === cur) run += len; else { flush(); cur = nm; run = len; }
    }
    flush(); return out;
    function flush() { if (cur && run >= 350 && !seen.has(cur)) { seen.add(cur); out.push(cur); } }
  }

  function rideLeg(L, a, b) {
    return { t: 'ride', line: L.id, toward: L.toward, lineName: L.name, status: L.status, from: a.p, to: b.p,
      boardRoad: a.road || roadAt(L, a.i), alightRoad: b.road || roadAt(L, b.i), s0: a.s, s1: b.s, len: b.s - a.s,
      geom: slice(L, a.s, b.s), via: viaRoads(L, a.s, b.s), atHubFrom: a.s < 30 && L.from, atHubTo: L.length - b.s < 30 && L.to };
  }
  const walkLeg = (from, to, len) => ({ t: 'walk', from, to, len: len == null ? dist(from, to) : len });

  /* where to stand on line L to walk the least from p along the streets (R = walker.reach(p)) */
  function nearestWalk(L, p, R, cap) {
    const q = xy(p); let best = null;
    for (const st of L.stops) {
      if (Math.hypot(st.q[0] - q[0], st.q[1] - q[1]) > cap) continue;          // a street walk is never shorter than the straight line
      const d = R.to(ll(st.q));
      if (d <= cap && (!best || d < best.d)) best = { d, s: st.s, q: st.q };
    }
    if (!best) { const n = nearest(L, p); n.d = Infinity; return n; }           // nowhere on this line within walking distance
    best.i = idxAt(L, best.s); best.p = ll(best.q); best.road = roadAt(L, best.i);
    return best;
  }

  function plan(G, O, T, pref, W) {
    const RO = W && W.reach(O, WALK_MAX * STREET), RT = W && W.reach(T, WALK_MAX * STREET);
    const onFoot = !!(RO && RO.ok && RT && RT.ok), CAP = onFoot ? WALK_MAX * STREET : WALK_MAX;
    const opts = [], direct = onFoot ? RO.to(T) : dist(O, T);
    if (direct <= (onFoot ? WALK_ONLY * STREET : WALK_ONLY)) opts.push({ legs: [walkLeg(O, T, direct)], changes: 0, walk: direct, ride: 0, walkOnly: true });
    const nO = {}, nT = {};
    G.lines.forEach(L => { nO[L.id] = onFoot ? nearestWalk(L, O, RO, CAP) : nearest(L, O); nT[L.id] = onFoot ? nearestWalk(L, T, RT, CAP) : nearest(L, T); });
    G.lines.forEach(L => {                                                       // one taxi
      const a = nO[L.id], b = nT[L.id];
      if (a.d <= CAP && b.d <= CAP && b.s - a.s >= MIN_RIDE)
        opts.push(mk([walkLeg(O, a.p, onFoot ? a.d : null), rideLeg(L, a, b), walkLeg(b.p, T, onFoot ? b.d : null)]));
    });
    G.lines.forEach(L1 => {                                                      // two taxis, one change
      const a = nO[L1.id]; if (a.d > CAP) return;
      G.lines.forEach(L2 => {
        const b = nT[L2.id]; if (L2 === L1 || b.d > CAP) return;
        const m = G.meet[L1.id + '|' + L2.id]; if (!m) return;
        let best = null;
        for (const c of m) {
          if (c.s1 - a.s < MIN_RIDE || b.s - c.s2 < MIN_RIDE) continue;
          const cost = (c.s1 - a.s) + (b.s - c.s2) + 4 * c.d;
          if (!best || cost < best.cost) best = { c, cost };
        }
        if (!best) return;
        const c = best.c, x1 = { s: c.s1, p: ll(c.q1), i: idxAt(L1, c.s1) }, x2 = { s: c.s2, p: ll(c.q2), i: idxAt(L2, c.s2) };
        x1.road = roadAt(L1, x1.i); x2.road = roadAt(L2, x2.i);
        const legs = [walkLeg(O, a.p, onFoot ? a.d : null), rideLeg(L1, a, x1)];
        if (c.d > 25) legs.push(walkLeg(x1.p, x2.p));
        legs.push(rideLeg(L2, x2, b), walkLeg(b.p, T, onFoot ? b.d : null));
        opts.push(mk(legs));
      });
    });
    // a change is pointless if one taxi does it with about the same walking
    const directs = opts.filter(o => o.changes === 0 && !o.walkOnly);
    const kept = opts.filter(o => o.changes === 0 || !directs.some(d => d.walk <= o.walk + 300));
    // several lines between the same roads are one choice for the rider: any of those taxis will do.
    // The last taxi must also go the same way; an earlier one only has to pass the change road.
    const groups = new Map(), ridesOf = o => o.legs.filter(l => l.t === 'ride');
    kept.forEach(o => {
      const rs = ridesOf(o);
      rs.forEach(l => { l.towards = [l.toward]; l.lines = [l.lineName]; l.permit = l.status === 'permit'; });
      const k = o.walkOnly ? 'walk' : rs.map((l, i) => (i === rs.length - 1 ? l.toward : '*') + '@' + l.boardRoad + '>' + l.alightRoad).join('|');
      const g = groups.get(k);
      if (!g) { groups.set(k, o); return; }
      const [keep, other] = score(o, 'walk') < score(g, 'walk') ? [o, g] : [g, o], kr = ridesOf(keep);
      ridesOf(other).forEach((l, i) => {
        l.towards.forEach(x => { if (!kr[i].towards.includes(x)) kr[i].towards.push(x); });
        l.lines.forEach(x => { if (!kr[i].lines.includes(x)) kr[i].lines.push(x); });
        if (l.permit) kr[i].permit = true;                                        // one of these taxis follows a permit route
      });
      groups.set(k, keep);
    });
    const best = [...groups.values()].sort((x, y) => score(x, pref) - score(y, pref)).slice(0, 3);
    if (onFoot) best.forEach(o => o.legs.forEach((l, i) => {                    // street paths for the walks at the start and the end
      if (l.t !== 'walk' || l.geom) return;
      if (i === 0) l.geom = RO.path(l.to);
      else if (i === o.legs.length - 1) { const g = RT.path(l.from); if (g) l.geom = g.reverse(); }
      if (!l.geom) delete l.geom;
    }));
    return best;
  }
  const idxAt = (L, s) => { let i = 1; while (i < L.cum.length - 1 && L.cum[i] < s) i++; return i - 1; };
  function mk(legs) {
    legs = legs.filter(l => l.t !== 'walk' || l.len > 15);
    const rides = legs.filter(l => l.t === 'ride');
    return { legs, changes: rides.length - 1, walk: legs.filter(l => l.t === 'walk').reduce((a, l) => a + l.len, 0), ride: rides.reduce((a, l) => a + l.len, 0) };
  }
  function score(o, pref) {
    const w = o.walk, c = o.changes, r = o.ride, longWalk = Math.max(0, w - 800) * 3;
    if (o.walkOnly) return pref === 'walk' ? 1e5 + w : -1;                    // it's close: walking first, taxis as alternatives
    if (pref === 'walk') return w * 10 + c * 1500 + r * .05;
    if (pref === 'short') return r + w * 1.5 + c * 800;
    return c * 100000 + w * 2 + longWalk + r * .1;                             // 'change' (default): fewest changes first
  }

  /* taxi lines you can reach on foot from p, one entry per (direction, road) */
  function nearby(G, p, radius) {
    const out = new Map();
    G.lines.forEach(L => {
      const a = nearest(L, p);
      if (a.d > (radius || WALK_MAX) || L.length - a.s < MIN_RIDE) return;
      const k = L.toward + '@' + a.road, g = out.get(k);
      if (!g || a.d < g.d) out.set(k, { line: L.id, toward: L.toward, road: a.road, d: a.d, at: a.p, status: L.status, lines: g ? g.lines.concat(L.name) : [L.name] });
      else g.lines.push(L.name);
    });
    return [...out.values()].sort((x, y) => x.d - y.d);
  }

  /* routes the owner published from taxi permits (owner.html) replace the estimated lines they name */
  function withPublished(net, extra) {
    const good = (extra || []).filter(l => l && l.id && Array.isArray(l.coords) && l.coords.length >= 2 && Array.isArray(l.roads) &&
      Array.isArray(l.names) && l.names.length === l.coords.length);
    if (!good.length) return net;
    const gone = new Set(); good.forEach(l => { gone.add(l.id); (l.replaces || []).forEach(id => gone.add(id)); });
    return Object.assign({}, net, { lines: net.lines.filter(l => !gone.has(l.id)).concat(good) });
  }

  const api = { prepare, plan, nearby, nearest, dist, slice, withPublished, WALK_MAX, STREET };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.HNPlanner = api;
})(this);
