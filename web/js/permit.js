/* Hamba nami permit tool (owner page only): permit text -> the roads it lists, in order -> a taxi line along the real roads.
   Runs on the owner's phone. The permit photo and its text never leave the phone; only the finished route line is published.
   What a permit holds (National Land Transport Regulations, reg 22): a route described by road names or road numbers,
   plus where it starts and ends. No GPS. So the owner checks the drawn line before publishing, and riders still see it as
   ESTIMATED until ride recordings confirm it. */
(function (root) {
  'use strict';
  const LAT0 = -29.9, KX = 111320 * Math.cos(LAT0 * Math.PI / 180), KY = 110540;
  const dist = (a, b) => Math.hypot((a[0] - b[0]) * KX, (a[1] - b[1]) * KY);

  /* ---------- privacy first: names, ID numbers and phone numbers are removed before anything else ---------- */
  function redact(t) {
    return String(t || '')
      .replace(/^.*\bID\s*(?:NO|NUMBER)\b.*$/gim, '[ID line removed]')
      .replace(/^.*\b(?:HOLDER|SURNAME|INITIALS|NAME OF (?:HOLDER|OPERATOR)|OPERATOR(?:'S)? NAME)\b.*$/gim, '[name line removed]')
      .replace(/^.*\b(?:TEL|TELEPHONE|CELL|CELLPHONE|PHONE|MOBILE|FAX|E-?MAIL)\b.*$/gim, '[contact line removed]')
      .replace(/\b\d{13}\b/g, '[ID removed]')
      .replace(/(^|[^\d])((?:\+27[ -]?|0)[1-9]\d[ -]?\d{3}[ -]?\d{4})(?!\d)/g, '$1[phone removed]')
      .replace(/\S+@\S+\.\S+/g, '[email removed]');
  }

  /* ---------- the routes a permit describes ---------- */
  const RANK_CODE = /\(([A-Z]{3}\d{4})\)/g;
  const ROAD_CODE = /\b(?:MR|ZM|D|P|N|R|M)\s?\d{1,4}\b/g;
  const FROM_TO = [
    /\bFROM\s*\(?ORIGIN\)?\s*:?\s*([\s\S]+?)\s*\bTO\s*:?\s*\(?DESTINATION\)?\s*:?\s*([^\n(]+)/i,
    /\bFROM\s+([^\n,;:]{3,60}?)\s+TO\s+([^\n,;:(]{3,60})/i,
    /^\s*(?:ROUTE\s*\d+\s*)?([A-Z][A-Za-z' .]{2,40}?)\s+(?:TO|-|\u2013)\s+([A-Z][A-Za-z' .]{2,40})\s*$/m
  ];
  const cleanPlace = s => String(s || '').replace(RANK_CODE, '').replace(/\s+/g, ' ').replace(/^[\s.,:;-]+|[\s.,:;-]+$/g, '').trim();
  const placeQuery = s => cleanPlace(s).replace(/\b(taxi|rank|ranks|terminus|approved|and return|return)\b/gi, ' ').replace(/\s+/g, ' ').trim();

  function parse(raw) {
    const text = redact(raw), heads = [...text.matchAll(/^\s*ROUTE\s*(\d+)\b[:.\-\s]*/gim)], blocks = [];
    if (heads.length) heads.forEach((h, i) => blocks.push(['Route ' + h[1], text.slice(h.index + h[0].length, i + 1 < heads.length ? heads[i + 1].index : text.length)]));
    else blocks.push(['Route 1', text]);
    const routes = blocks.map(([label, body]) => {
      let from = '', to = '';
      for (const re of FROM_TO) { const m = body.match(re); if (m) { from = cleanPlace(m[1]); to = cleanPlace(m[2]); break; } }
      const via = [...body.matchAll(/\bVIA\s+([A-Za-z' .]{3,40}?)(?=[,.;\n]|\bTO\b|$)/gi)].map(m => cleanPlace(m[1])).filter(Boolean);
      const codes = [...new Set((body.toUpperCase().match(ROAD_CODE) || []).map(c => c.replace(/\s/g, '')))];
      return { label, from, to, via, codes, text: body.trim(), andBack: /\bRETURN\b|\bAND BACK\b|\bVICE VERSA\b/i.test(body) };
    });
    return { text, routes };
  }

  /* ---------- road names: one spelling for "Rd", "Rd.", "ROAD" ---------- */
  const ABBR = { RD: 'ROAD', ST: 'STREET', STR: 'STREET', AVE: 'AVENUE', AV: 'AVENUE', DR: 'DRIVE', DRV: 'DRIVE', CRES: 'CRESCENT',
    CR: 'CRESCENT', PL: 'PLACE', LN: 'LANE', CL: 'CLOSE', TCE: 'TERRACE', TER: 'TERRACE', HWY: 'HIGHWAY', FWY: 'FREEWAY',
    BLVD: 'BOULEVARD', GDNS: 'GARDENS', GRV: 'GROVE', SQ: 'SQUARE', PDE: 'PARADE', EXT: 'EXTENSION' };
  function tokens(s) {
    const t = String(s || '').toUpperCase().replace(/['\u2019`]/g, '').replace(/\b(MR|ZM|[DPNRM])\s+(\d{1,4})\b/g, '$1$2')
      .replace(/[^A-Z0-9]+/g, ' ').trim();
    return t ? t.split(' ').map((w, i) => (i > 0 && ABBR[w]) || w) : [];
  }
  const keyOf = s => tokens(s).join(' ');
  function lev(a, b, max) {                                 // edit distance, stops early past max
    if (Math.abs(a.length - b.length) > max) return max + 1;
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i]; let low = i;
      for (let j = 1; j <= b.length; j++) { cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); low = Math.min(low, cur[j]); }
      if (low > max) return max + 1; prev = cur;
    }
    return prev[b.length];
  }

  /* ---------- the road map (web/data/roads.json, built by scripts/build_map.py) ---------- */
  function roads(data) {
    const s = data.scale || 1e5, N = data.n.length / 2, M = data.e.length;
    const X = new Float64Array(N), Y = new Float64Array(N);
    for (let i = 0; i < N; i++) { X[i] = data.n[2 * i] / s * KX; Y[i] = data.n[2 * i + 1] / s * KY; }
    const EA = new Int32Array(M), EB = new Int32Array(M), ED = new Uint8Array(M), EN = new Int32Array(M), ER = new Int32Array(M), EC = new Uint8Array(M);
    const LEN = new Float64Array(M), PTS = new Array(M);
    const outN = new Int32Array(N + 1), inN = new Int32Array(N);
    data.e.forEach((e, k) => {
      const [a, b, d, nm, rf, cl, flat] = e;
      EA[k] = a; EB[k] = b; ED[k] = d; EN[k] = nm; ER[k] = rf; EC[k] = cl;
      const pts = [[data.n[2 * a] / s, data.n[2 * a + 1] / s]]; let x = data.n[2 * a], y = data.n[2 * a + 1];
      if (flat) for (let i = 0; i < flat.length; i += 2) { x += flat[i]; y += flat[i + 1]; pts.push([x / s, y / s]); }
      pts.push([data.n[2 * b] / s, data.n[2 * b + 1] / s]);
      PTS[k] = pts; let l = 0; for (let i = 1; i < pts.length; i++) l += dist(pts[i - 1], pts[i]); LEN[k] = l;
      if (d !== 2) { outN[a + 1]++; inN[b]++; }
      if (d !== 1) { outN[b + 1]++; inN[a]++; }
    });
    for (let i = 0; i < N; i++) outN[i + 1] += outN[i];
    const outE = new Int32Array(outN[N]), outF = new Uint8Array(outN[N]), fill = outN.slice(0, N);
    for (let k = 0; k < M; k++) {
      if (ED[k] !== 2) { outE[fill[EA[k]]] = k; outF[fill[EA[k]]++] = 1; }
      if (ED[k] !== 1) { outE[fill[EB[k]]] = k; outF[fill[EB[k]]++] = 0; }
    }
    const cls = data.classes || [], noStop = new Uint8Array(cls.length), isLink = new Uint8Array(cls.length);
    cls.forEach((c, i) => { noStop[i] = /^motorway/.test(c) ? 1 : 0; isLink[i] = /_link$/.test(c) ? 1 : 0; });
    const FACTOR = { motorway: .85, trunk: .85, primary: .9, secondary: 1, tertiary: 1.1, unclassified: 1.6, residential: 2.2, living_street: 4, service: 6, unknown: 3 };
    const clsF = cls.map(c => FACTOR[c.replace(/_link$/, '')] || 3);
    const label = k => data.names[EN[k]] || data.refs[ER[k]] || '';

    // name index: every road name and route number, by its first word
    const byKey = new Map();
    const addKey = (name, kind, id) => {
      const t = tokens(name); if (!t.length) return;
      if (kind === 'name' && t.length < 2) return;                 // one-word names ("Esplanade") match too much text
      const k = t.join(' '); let r = byKey.get(k);
      if (!r) byKey.set(k, r = { key: k, toks: t, label: name, names: [], refs: [] });
      r[kind === 'name' ? 'names' : 'refs'].push(id);
    };
    data.names.forEach((n, i) => n && addKey(n, 'name', i));
    data.refs.forEach((n, i) => n && addKey(n, 'ref', i));
    const first = new Map();
    byKey.forEach(r => { const f = r.toks[0]; if (!first.has(f)) first.set(f, []); first.get(f).push(r); });
    first.forEach(list => list.sort((a, b) => b.toks.length - a.toks.length));

    /* the roads named in a piece of text, in the order they appear. Road-like words that are not on the map
       (a spelling or photo-reading mistake, or a road too new for the map) come back with no names, and a best guess. */
    const SUFFIX = new Set(['ROAD', 'STREET', 'AVENUE', 'DRIVE', 'CRESCENT', 'PLACE', 'LANE', 'CLOSE', 'TERRACE', 'HIGHWAY', 'FREEWAY', 'BOULEVARD', 'WAY', 'GROVE', 'PARADE']);
    const STOP = new Set(['FROM', 'TO', 'VIA', 'ROUTE', 'AND', 'RETURN', 'ON', 'SAME', 'THE', 'INTO', 'ALONG', 'THEN', 'TURN', 'LEFT', 'RIGHT', 'ORIGIN', 'DESTINATION', 'RANK', 'TAXI', 'OFF', 'ONTO', 'OF', 'AT', 'BY']);
    function findRoads(text) {
      const t = tokens(text), out = [];
      const add = it => { if (!out.length || out[out.length - 1].key !== it.key) out.push(it); };
      for (let i = 0; i < t.length;) {
        const hit = (first.get(t[i]) || []).find(r => r.toks.every((w, j) => t[i + j] === w));
        if (hit) { add(item(hit)); i += hit.toks.length; continue; }
        let j = i;
        while (j < t.length && j - i < 4 && /^[A-Z][A-Z0-9]*$/.test(t[j]) && !STOP.has(t[j]) && !SUFFIX.has(t[j])) j++;
        if (j > i && j < t.length && SUFFIX.has(t[j])) {
          const words = t.slice(i, j + 1), label = words.map(w => w[0] + w.slice(1).toLowerCase()).join(' '), guess = suggest(label, 1)[0];
          add({ kind: 'road', key: words.join(' '), label, names: [], refs: [], unknown: true, guess: guess || null });
          i = j + 1; continue;
        }
        i++;
      }
      return out;
    }
    const item = r => ({ kind: 'road', key: r.key, label: r.label, names: r.names.slice(), refs: r.refs.slice() });
    /* road names like what the owner typed (spelling mistakes allowed), best first */
    function suggest(q, n) {
      const k = keyOf(q); if (k.length < 2) return [];
      const out = [];
      byKey.forEach(r => {
        let score = r.key === k ? 0 : r.key.startsWith(k) ? 1 : r.key.includes(k) ? 2 : 9;
        if (score === 9 && k.length >= 5) { const d = lev(k, r.key.slice(0, k.length + 2), 2); if (d <= 2) score = 3 + d; }
        if (score < 9) out.push([score, r.key.length, r]);
      });
      return out.sort((a, b) => a[0] - b[0] || a[1] - b[1]).slice(0, n || 6).map(x => item(x[2]));
    }
    const lookup = name => { const r = byKey.get(keyOf(name)); return r ? item(r) : null; };

    // nearest junction a taxi can both reach and leave
    const G = 200, grid = new Map();
    for (let i = 0; i < N; i++) {
      if (outN[i + 1] === outN[i] || !inN[i]) continue;
      const k = Math.floor(X[i] / G) + ',' + Math.floor(Y[i] / G); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(i);
    }
    function snap(p, max) {
      const x = p[0] * KX, y = p[1] * KY, cx = Math.floor(x / G), cy = Math.floor(y / G), R = Math.ceil((max || 1500) / G);
      let best = -1, bd = Infinity;
      for (let r = 0; r <= R; r++) {
        for (let gx = cx - r; gx <= cx + r; gx++) for (let gy = cy - r; gy <= cy + r; gy++) {
          if (Math.max(Math.abs(gx - cx), Math.abs(gy - cy)) !== r) continue;
          (grid.get(gx + ',' + gy) || []).forEach(i => { const d = Math.hypot(X[i] - x, Y[i] - y); if (d < bd) { bd = d; best = i; } });
        }
        if (best >= 0 && bd <= r * G) break;
      }
      return bd <= (max || 1500) ? best : -1;
    }

    /* the line from start to end that follows the listed roads (and map points) in order, obeying one-way streets.
       Roads not on the list can be used to join them up, but cost 4 times as much, so the line sticks to the list. */
    function route(start, end, items) {
      items = items || [];
      const L = items.length, S = L + 1, ns = snap(start), ne = snap(end);
      if (ns < 0) return { ok: false, error: 'The start is not near a road on the map.' };
      if (ne < 0) return { ok: false, error: 'The end is not near a road on the map.' };
      const sets = items.map(it => it.kind === 'road' ? { n: new Set(it.names), r: new Set(it.refs) } : null);
      const pnode = items.map(it => it.kind === 'point' ? snap(it.p) : -1);
      const bad = items.findIndex((it, i) => it.kind === 'point' && pnode[i] < 0);
      if (bad >= 0) return { ok: false, error: 'Point ' + (bad + 1) + ' is not near a road.' };
      const on = (k, j) => { const z = sets[j]; return !!z && ((EN[k] && z.n.has(EN[k])) || (ER[k] && z.r.has(ER[k]))); };
      const other = k => L ? (EN[k] || ER[k] ? 4 : 1.6) : clsF[EC[k]];     // with no list: like the estimated lines
      const NS = N * S, g = new Float64Array(NS).fill(Infinity), prev = new Int32Array(NS).fill(-1), via = new Int32Array(NS).fill(-1), done = new Uint8Array(NS);
      const ex = X[ne], ey = Y[ne], h = u => Math.hypot(X[u] - ex, Y[u] - ey);
      const heap = [];
      const relax = (st, cost, from, e) => { if (cost < g[st]) { g[st] = cost; prev[st] = from; via[st] = e; hpush(heap, [cost + h((st / S) | 0), st]); } };
      relax(ns * S, 0, -1, -1);
      let goal = -1, deepest = 0, settled = 0;
      while (heap.length) {
        const st = hpop(heap)[1]; if (done[st]) continue; done[st] = 1;
        if (++settled > 6e6) break;
        const u = (st / S) | 0, j = st % S, d = g[st];
        if (j > deepest) deepest = j;
        if (u === ne && j === L) { goal = st; break; }
        if (j < L && pnode[j] === u) relax(st + 1, d, st, -1);                      // reached the next map point
        for (let q = outN[u]; q < outN[u + 1]; q++) {
          const k = outE[q], f = outF[q], v = f ? EB[k] : EA[k], l = LEN[k], code = k * 2 + f;
          if (j < L && on(k, j)) relax(v * S + j + 1, d + l, st, code);             // turned onto the next road on the list
          relax(v * S + j, d + l * (j > 0 && on(k, j - 1) ? 1 : other(k)), st, code);
        }
      }
      if (goal < 0) {
        const at = items[deepest], before = deepest > 0 ? items[deepest - 1].label : 'the start';
        return { ok: false, deepest, error: deepest < L
          ? 'Could not get from ' + before + ' onto ' + at.label + '. Check the order and spelling, or add a point on the map between them.'
          : 'Could not reach the end from ' + before + '. Check the end place.' };
      }
      // walk back from the end, then build the line the app uses
      const steps = [];
      for (let st = goal; prev[st] >= 0; st = prev[st]) if (via[st] >= 0) steps.push({ k: via[st] >> 1, f: via[st] & 1, j: prev[st] % S, j2: st % S });
      steps.reverse();
      const coords = [], labels = [], ns2 = [], onList = [], per = items.map(() => 0), others = [];
      let run = null;
      steps.forEach(s => {
        const pts = s.f ? PTS[s.k] : PTS[s.k].slice().reverse(), lb = label(s.k);
        const which = s.j2 > s.j ? s.j : (s.j > 0 && on(s.k, s.j - 1) ? s.j - 1 : -1);
        pts.forEach((p, i) => {
          if (coords.length && i === 0) return;
          if (coords.length) { ns2.push(noStop[EC[s.k]]); onList.push(which >= 0 || !L ? 1 : 0); }
          coords.push([Math.round(p[0] * 1e5) / 1e5, Math.round(p[1] * 1e5) / 1e5]); labels.push(lb);
        });
        if (which >= 0) { per[which] += LEN[s.k]; run = null; }
        else { if (!run) others.push(run = { m: 0, roads: [], after: s.j > 0 ? items[s.j - 1].label : 'the start', before: s.j < L ? items[s.j].label : 'the end' });
          run.m += LEN[s.k]; if (lb && !run.roads.includes(lb)) run.roads.push(lb); }
      });
      const table = [...new Set(labels)].sort(), ix = new Map(table.map((n, i) => [n, i]));
      const nostop = []; let a = null;
      ns2.concat([0]).forEach((f, i) => { if (f && a === null) a = i; else if (!f && a !== null) { nostop.push([a, i]); a = null; } });
      const viaRoads = []; let cur = null, m = 0;
      const flush = () => { if (cur && m >= 400 && !viaRoads.includes(cur)) viaRoads.push(cur); };
      steps.forEach(s => { const lb = label(s.k); if (lb === cur) m += LEN[s.k]; else { flush(); cur = lb; m = LEN[s.k]; } }); flush();
      let length = 0; for (let i = 1; i < coords.length; i++) length += dist(coords[i - 1], coords[i]);
      const warnings = others.filter(o => o.m >= 400).map(o => 'Between ' + o.after + ' and ' + o.before + ' the line uses ' + (o.m / 1000).toFixed(1) +
        ' km of roads not on the permit' + (o.roads.length ? ' (' + o.roads.slice(0, 3).join(', ') + ')' : '') + '. Check the order, or add those roads.');
      return { ok: true, coords, names: labels.map(n => ix.get(n)), roads: table, nostop, via: viaRoads.slice(0, 6), length_m: Math.round(length),
        perItem: per.map(Math.round), offList: Math.round(others.reduce((x, o) => x + o.m, 0)), onList, warnings };
    }
    return { route, findRoads, suggest, lookup, snap, size: { junctions: N, pieces: M, names: byKey.size } };
  }

  /* ---------- a finished route as a taxi line the rider app understands (same shape as data/network.json lines) ---------- */
  const slug = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'x';
  function nearestStop(p, stops, max) {
    let best = null; (stops || []).forEach(s => { const d = dist(p, [s.lon, s.lat]); if (d <= (max || 400) && (!best || d < best.d)) best = { id: s.id, d }; });
    return best ? best.id : null;
  }
  function toLine(res, o) {
    const id = o.id || 'permit-' + slug(o.fromName) + '-to-' + slug(o.toName);
    return { id, corridor: o.corridor || id, from: o.from || null, to: o.to || null, name: o.name || (o.fromName + ' \u2192 ' + o.toName),
      toward: o.toName, via: res.via, status: 'permit', length_m: res.length_m, coords: res.coords, names: res.names, roads: res.roads,
      nostop: res.nostop, replaces: o.replaces || [], permit: { listed: (o.listed || []).slice(0, 60) } };
  }

  function hpush(h, x) { h.push(x); let i = h.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (h[p][0] <= h[i][0]) break; [h[p], h[i]] = [h[i], h[p]]; i = p; } }
  function hpop(h) {
    const top = h[0], last = h.pop();
    if (h.length) { h[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < h.length && h[l][0] < h[m][0]) m = l; if (r < h.length && h[r][0] < h[m][0]) m = r; if (m === i) break; [h[m], h[i]] = [h[i], h[m]]; i = m; } }
    return top;
  }

  const api = { redact, parse, placeQuery, tokens, keyOf, roads, toLine, nearestStop, slug, dist };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.HNPermit = api;
})(this);
