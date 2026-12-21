/* Hamba nami place search: runs on the phone over web/data/places.json (suburbs, ranks, streets, stations, places).
   No server and no API key. Understands short forms (rd, st, ave...) and ranks closer and more useful places first. */
(function (root) {
  'use strict';
  const ABBR = { rd: 'road', st: 'street', str: 'street', ave: 'avenue', av: 'avenue', dr: 'drive', cres: 'crescent', cr: 'crescent',
    pl: 'place', ln: 'lane', hwy: 'highway', blvd: 'boulevard', ctr: 'centre', center: 'centre', mt: 'mount', stn: 'station' };
  const KIND_BOOST = { s: 18, r: 16, b: 12, t: 9, p: 0 };
  const norm = s => (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  const words = s => norm(s).split(' ').filter(Boolean).map(w => ABBR[w] || w);

  function index(data) {
    return data.rows.map(r => ({ name: r[0], kind: r[1], lat: r[2], lon: r[3], area: r[4], cat: r[5],
      w: words(r[0]), wa: words(r[4]), n: words(r[0]).join(' ') }));
  }

  function search(idx, query, near, limit) {
    const q = words(query); if (!q.length) return [];
    const qs = q.join(' '), out = [];
    for (const e of idx) {
      let s = 0;
      if (e.n === qs) s = 100;
      else if (e.n.startsWith(qs)) s = 80;
      else {
        // every query word must start a word of the name or (for later words) of the area
        let okName = 0, okArea = 0, miss = 0;
        for (const w of q) { if (e.w.some(x => x.startsWith(w))) okName++; else if (e.wa.some(x => x.startsWith(w))) okArea++; else miss++; }
        if (okName > 0 && !miss) s = okArea ? 50 : 62;
        else if (okName > 0 && miss === 1 && q.length >= 2 && q[0].length >= 3) s = e.w.some(x => x.startsWith(q[0])) ? 52 : 26;   // one wrong/extra word (e.g. a neighbouring suburb)
        else if (qs.length >= 4 && e.n.includes(qs)) s = 35;
        else continue;
      }
      s += KIND_BOOST[e.kind] || 0;
      if (near) { const d = Math.hypot((e.lat - near[1]) * 110.5, (e.lon - near[0]) * 96.6); s += Math.max(0, 14 - 4 * Math.log2(1 + d)); }
      out.push([s, e]);
    }
    out.sort((a, b) => b[0] - a[0] || a[1].name.length - b[1].name.length);
    const seen = new Set(), res = [];
    for (const [, e] of out) {                        // same name in the same area once
      const k = e.n + '|' + e.area + '|' + e.kind; if (seen.has(k)) continue;
      seen.add(k); res.push(e); if (res.length >= (limit || 25)) break;
    }
    return res;
  }

  /* closest named thing to a point, for "near ..." hints (kinds: string of allowed kind letters) */
  function closest(idx, p, kinds, maxM) {
    let best = null;
    for (const e of idx) {
      if (kinds && !kinds.includes(e.kind)) continue;
      const d = Math.hypot((e.lat - p[1]) * 110540, (e.lon - p[0]) * 96600);
      if (d <= (maxM || 200) && (!best || d < best.d)) best = { e, d };
    }
    return best && best.e;
  }

  const api = { index, search, closest, norm };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.HNSearch = api;
})(this);
