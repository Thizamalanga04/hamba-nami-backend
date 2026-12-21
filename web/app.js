// Hamba nami web app (prototype). One UI, two map back-ends:
//   Google Maps (when config.js holds a key)  |  a plain schematic drawing (fallback and previews)
// Design rules: one green route, faint blue alternatives, ranks always shown as named badges,
// walking = thin dashed line with an arrowhead (no distance), icons before words.
const CFG = window.HAMBA_CONFIG || {};
const $ = id => document.getElementById(id);
const GREEN = '#22c98a', BLUE = '#3b82f6', ALT = '#9aa3b2', RED = '#DE3831', GOLD = '#FFB81C', INK = '#f3f5f8', CARD = '#1b212a';
const short = n => (n || '').replace(/ Rank$/, '').replace(/^Durban /, '');
const icon = (id, cls = '') => `<svg class="ic ${cls}"><use href="#i-${id}"/></svg>`;
const wide = () => innerWidth >= 900;
let D, map, S = { view: 'home', from: 'home-yp', to: 'cbd-rank', sel: 0, step: -1, pref: 'change', back: 'home' };

/* ---------- small geometry helpers ---------- */
function midpoint(c, f = .5) {                       // point halfway along a polyline [[lon,lat],...]
  const seg = [], R = Math.PI / 180; let tot = 0;
  for (let i = 1; i < c.length; i++) { const dx = (c[i][0] - c[i - 1][0]) * Math.cos(c[0][1] * R), dy = c[i][1] - c[i - 1][1], L = Math.hypot(dx, dy); seg.push(L); tot += L; }
  let h = tot * f;
  for (let i = 0; i < seg.length; i++) { if (h <= seg[i] || i === seg.length - 1) { const t = seg[i] ? Math.min(1, h / seg[i]) : 0; return [c[i][1] + (c[i + 1][1] - c[i][1]) * t, c[i][0] + (c[i + 1][0] - c[i][0]) * t]; } h -= seg[i]; }
  return [c[0][1], c[0][0]];
}
const fitPad = () => wide() ? { top: 70, bottom: 70, left: 500, right: 90 } : { top: S.step >= 0 ? 150 : S.view === 'preview' ? 170 : 90, bottom: $('sheet').offsetHeight + 36, left: 70, right: 70 };

/* real road basemap (OpenStreetMap, ODbL) – parsed once from basemap.js */
let ROADS = null;
function roads() {
  if (ROADS || !window.BASEMAP) return ROADS || [];
  ROADS = window.BASEMAP.trim().split('\n').map(l => { const [c, , g] = l.split('|'); let x = 0, y = 0;
    return { c: +c, pts: g.split(' ').map((s, i) => { const [a, b] = s.split(',').map(Number); if (i) { x += a; y += b; } else { x = a; y = b; } return [y / 1e4, x / 1e4]; }) }; });
  return ROADS;
}
/* ================= map back-end 1: schematic drawing (SVG) ================= */
function schematicMap() {
  const host = $('map'), NS = 'http://www.w3.org/2000/svg';
  let svg, view = [], items = [];
  const mk = (n, a, parent) => { const e = document.createElementNS(NS, n); for (const k in a) e.setAttribute(k, a[k]); (parent || svg).appendChild(e); return e; };
  const drawRoads = P => {
    const st = [[0, '#46505f', 5.5, '#0f1318', 8], [1, '#3d4654', 4.2, '#0f1318', 6.2], [2, '#343c49', 3, '#12171d', 4.6], [3, '#2b323d', 1.9, '#141a21', 3]];
    const rs = roads(); if (!rs.length) return;
    st.slice().reverse().forEach(([c, , , , ]) => {});
    for (const lvl of [3, 2, 1, 0]) {
      const s = st[lvl], dd = rs.filter(r => r.c === lvl).map(r => r.pts.map((q, i) => (i ? 'L' : 'M') + P(q[0], q[1]).map(v => v.toFixed(0)).join(' ')).join('')).join('');
      mk('path', { d: dd, fill: 'none', stroke: s[3], 'stroke-width': s[4], 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
      mk('path', { d: dd, fill: 'none', stroke: s[1], 'stroke-width': s[2], 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
    }
  };
  return {
    name: 'schematic',
    async init() { svg = document.createElementNS(NS, 'svg'); host.appendChild(svg); },
    clear() { svg.innerHTML = ''; items = []; },
    line(c, o) { items.push({ t: 'line', c, o }); },
    point(kind, lat, lon, o) { items.push({ t: 'pt', kind, lat, lon, o: o || {} }); },
    fit(points) { view = points; },
    draw() {
      const w = host.clientWidth, h = host.clientHeight, pd = fitPad();
      const k = Math.cos(view[0][0] * Math.PI / 180), xs = view.map(p => p[1] * k), ys = view.map(p => -p[0]);
      const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
      const aw = w - pd.left - pd.right, ah = h - pd.top - pd.bottom;
      const sc = Math.min(aw / Math.max(x1 - x0, 1e-6), ah / Math.max(y1 - y0, 1e-6));
      const ox = pd.left + (aw - sc * (x1 - x0)) / 2, oy = pd.top + (ah - sc * (y1 - y0)) / 2;
      const P = (la, lo) => [ox + (lo * k - x0) * sc, oy + (-la - y0) * sc];
      const d = c => c.map((q, i) => (i ? 'L' : 'M') + P(q[1], q[0]).map(v => v.toFixed(1)).join(' ')).join('');
      svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
      drawRoads(P);
      const order = { base: 0, faint: 1, main: 2, walk: 3 };
      items.filter(i => i.t === 'line').sort((a, b) => order[a.o.kind] - order[b.o.kind]).forEach(({ c, o }) => {
        const p = d(c);
        if (o.kind === 'base') mk('path', { d: p, fill: 'none', stroke: '#6b7585', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-dasharray': '1 5', opacity: .9 });
        else if (o.kind === 'faint') {
          mk('path', { d: p, fill: 'none', stroke: ALT, 'stroke-width': 7, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', opacity: .6 });
          if (o.onclick) { const hit = mk('path', { d: p, fill: 'none', stroke: 'transparent', 'stroke-width': 26, style: 'cursor:pointer' }); hit.onclick = o.onclick; }
        } else if (o.kind === 'main') {
          mk('path', { d: p, fill: 'none', stroke: '#0a2a1e', 'stroke-width': 13, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
          mk('path', { d: p, fill: 'none', stroke: GREEN, 'stroke-width': 8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
        } else if (o.kind === 'walk') {
          mk('path', { d: p, fill: 'none', stroke: '#000', 'stroke-width': 5.5, 'stroke-linecap': 'round', opacity: .5 });
          mk('path', { d: p, fill: 'none', stroke: '#fff', 'stroke-width': 2.5, 'stroke-dasharray': '6 6', 'stroke-linecap': 'butt' });
          const e = P(c[c.length - 1][1], c[c.length - 1][0]), s = P(c[c.length - 2][1], c[c.length - 2][0]), a = Math.atan2(e[1] - s[1], e[0] - s[0]), L = 10;
          mk('path', { d: `M${e[0] - L * Math.cos(a - .5)} ${e[1] - L * Math.sin(a - .5)}L${e[0]} ${e[1]}L${e[0] - L * Math.cos(a + .5)} ${e[1] - L * Math.sin(a + .5)}`, fill: 'none', stroke: '#fff', 'stroke-width': 2.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
        }
      });
      const pts = items.filter(i => i.t === 'pt').map(i => ({ ...i, xy: P(i.lat, i.lon) }));
      const placed = pts.filter(i => ['you', 'on', 'chg'].includes(i.kind)).map(i => ({ x0: i.xy[0] - 14, x1: i.xy[0] + 14, y0: i.xy[1] - 14, y1: i.xy[1] + 14 }));
      pts.filter(i => i.kind === 'dot').forEach(i => mk('circle', { cx: i.xy[0], cy: i.xy[1], r: 3.5, fill: '#6b7585' }));
      const ranks = pts.filter(i => i.kind === 'rank').sort((a, b) => ({ dest: 0, route: 1, normal: 2 }[a.o.state] - { dest: 0, route: 1, normal: 2 }[b.o.state]));
      ranks.forEach(i => {
        const [x, y] = i.xy, st = i.o.state, col = st === 'dest' ? RED : st === 'route' ? GREEN : '#5b6576', name = i.o.name;
        const w = 40 + name.length * 6.9, hgt = 28, w0 = host.clientWidth;
        const cand = [[x - w / 2, y - 11 - hgt], [x - w / 2, y + 11], [x + 12, y - hgt / 2], [x - 12 - w, y - hgt / 2]];
        const ov = b => placed.reduce((s, q) => s + Math.max(0, Math.min(b.x1, q.x1) - Math.max(b.x0, q.x0)) * Math.max(0, Math.min(b.y1, q.y1) - Math.max(b.y0, q.y0)), 0);
        let best = null; for (const [rx, by] of cand) { const bx = Math.max(8, Math.min(w0 - 8 - w, rx)); const b = { x0: bx, x1: bx + w, y0: by, y1: by + hgt }; const s = ov(b) + Math.abs(bx - rx) * 40; if (!best || s < best.s) best = { s, bx, by, b }; if (s === 0) break; }
        mk('circle', { cx: x, cy: y, r: 6, fill: '#0f1318', stroke: col, 'stroke-width': 3.5 });
        if (st === 'normal' && best.s > 600) return;      // crowded: keep the ring, drop this badge (zoom shows it)
        placed.push(best.b);
        mk('rect', { x: best.bx, y: best.by, width: w, height: hgt, rx: 10, fill: st === 'dest' ? RED : '#1f2630', stroke: col, 'stroke-width': 2.5 });
        const ic = mk('use', { href: st === 'dest' ? '#i-flag' : '#i-taxi', x: best.bx + 7, y: best.by + 5, width: 18, height: 18 }); ic.style.color = st === 'dest' ? '#fff' : GREEN;
        const t = mk('text', { x: best.bx + 29, y: best.by + 18.5, 'font-size': 12.5, 'font-weight': 800, fill: '#fff' }); t.textContent = name;
      });
      pts.filter(i => i.kind === 'chg').forEach(i => mk('rect', { x: i.xy[0] - 9, y: i.xy[1] - 9, width: 18, height: 18, transform: `rotate(45 ${i.xy[0]} ${i.xy[1]})`, fill: GOLD, stroke: '#000', 'stroke-width': 3 }));
      pts.filter(i => i.kind === 'on').forEach(i => { mk('circle', { cx: i.xy[0], cy: i.xy[1], r: 17, fill: GREEN, opacity: .25 }); mk('circle', { cx: i.xy[0], cy: i.xy[1], r: 10, fill: GREEN, stroke: '#fff', 'stroke-width': 4 }); });
      pts.filter(i => i.kind === 'you').forEach(i => { mk('circle', { cx: i.xy[0], cy: i.xy[1], r: 19, fill: BLUE, opacity: .3 }); mk('circle', { cx: i.xy[0], cy: i.xy[1], r: 9, fill: BLUE, stroke: '#fff', 'stroke-width': 3.5 }); });
      pts.filter(i => i.kind === 'bubble').forEach(i => {
        const [x, y] = i.xy, txt = i.o.text, tag = i.o.tag, w = 22 + txt.length * 8 + (tag ? 8 + tag.length * 7 : 0), g = mk('g', { style: 'cursor:pointer' });
        mk('rect', { x: x - w / 2, y: y - 15, width: w, height: 30, rx: 12, fill: CARD, stroke: i.o.sel ? GREEN : '#5b6576', 'stroke-width': 2.5 }, g);
        const t = mk('text', { x: x - w / 2 + 11, y: y + 5.5, 'font-size': 14, 'font-weight': 800, fill: '#fff' }, g); t.textContent = txt;
        if (tag) { const u = mk('text', { x: x - w / 2 + 19 + txt.length * 8, y: y + 5, 'font-size': 12.5, 'font-weight': 800, fill: GREEN }, g); u.textContent = tag; }
        g.onclick = i.o.onclick;
      });
    }
  };
}

/* ================= map back-end 2: Google Maps ================= */
function googleMap(key) {
  let gmap, AME, ov = [], bounds;
  const dom = (cls, html) => { const d = document.createElement('div'); d.className = cls; if (html) d.innerHTML = html; return d; };
  return {
    name: 'google',
    async init() {
      await new Promise((ok, bad) => {
        window.gm_authFailure = () => bad(new Error('Google rejected the key'));
        const s = document.createElement('script');
        s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&loading=async&v=weekly`;
        s.onload = ok; s.onerror = () => bad(new Error('Could not load Google Maps'));
        document.head.appendChild(s);
      });
      const { Map } = await google.maps.importLibrary('maps');
      ({ AdvancedMarkerElement: AME } = await google.maps.importLibrary('marker'));
      gmap = new Map($('map'), { center: { lat: -29.92, lng: 30.945 }, zoom: 14, mapId: 'DEMO_MAP_ID', colorScheme: google.maps.ColorScheme.DARK, disableDefaultUI: true, zoomControl: true, gestureHandling: 'greedy', clickableIcons: false });
    },
    clear() { ov.forEach(o => (o.setMap ? o.setMap(null) : (o.map = null))); ov = []; },
    line(c, o) {
      const path = c.map(q => ({ lat: q[1], lng: q[0] })), L = x => { const pl = new google.maps.Polyline({ map: gmap, path, ...x }); ov.push(pl); return pl; };
      if (o.kind === 'base') L({ strokeColor: '#6b7585', strokeOpacity: .8, strokeWeight: 2.5, clickable: false });
      else if (o.kind === 'faint') { const pl = L({ strokeColor: ALT, strokeOpacity: .6, strokeWeight: 7, zIndex: 2 }); if (o.onclick) pl.addListener('click', o.onclick); }
      else if (o.kind === 'main') { L({ strokeColor: '#0a2a1e', strokeOpacity: 1, strokeWeight: 13, zIndex: 3, clickable: false }); L({ strokeColor: GREEN, strokeOpacity: 1, strokeWeight: 8, zIndex: 4, clickable: false }); }
      else if (o.kind === 'walk') L({ strokeOpacity: 0, zIndex: 6, clickable: false, icons: [
        { icon: { path: 'M 0,-1 0,1', strokeOpacity: 1, strokeColor: '#fff', strokeWeight: 2.5, scale: 2 }, offset: '0', repeat: '12px' },
        { icon: { path: google.maps.SymbolPath.FORWARD_OPEN_ARROW, strokeOpacity: 1, strokeColor: '#fff', strokeWeight: 3, scale: 3 }, offset: '100%' }] });
    },
    point(kind, lat, lon, o = {}) {
      let content, z = 10, lift = true;
      if (kind === 'rank') {
        const st = o.state; content = dom('chipwrap', `<div class="chip ${st === 'dest' ? 'dest' : st === 'route' ? 'route' : ''}">${icon(st === 'dest' ? 'flag' : 'taxi')}<span>${o.name}</span></div><div class="tail"></div>`);
        z = st === 'dest' ? 9 : st === 'route' ? 7 : 5; lift = false;
      } else if (kind === 'bubble') { content = dom('bubble' + (o.sel ? ' sel' : '')); content.textContent = o.text + (o.tag ? '  ' + o.tag : ''); content.onclick = o.onclick; z = 8; }
      else content = dom('mk ' + kind);
      if (lift) content.style.transform = 'translateY(50%)';
      ov.push(new AME({ map: gmap, position: { lat, lng: lon }, content, zIndex: z }));
    },
    fit(points) { bounds = new google.maps.LatLngBounds(); points.forEach(p => bounds.extend({ lat: p[0], lng: p[1] })); },
    draw() { gmap.fitBounds(bounds, fitPad()); }
  };
}

function placeRecenter() {}
/* ================= trip helpers ================= */
const key = () => S.from + '|' + S.to;
const plans = () => {
  const p = D.plans[key()]; if (!p) return null;
  const walkM = x => (walkOf(x) || { m: 0 }).m;
  const by = { change: (a, b) => a.changes - b.changes || nStops(a) - nStops(b), walk: (a, b) => walkM(a) - walkM(b) || a.changes - b.changes, stops: (a, b) => nStops(a) - nStops(b) || a.changes - b.changes }[S.pref] || (() => 0);
  return p.slice().sort(by);   // sort is stable: ties keep the planner's order
};
const journey = () => { const p = plans(); return p && p[Math.min(S.sel, p.length - 1)]; };
const rides = j => j.legs.filter(l => l.t === 'ride');
const walkOf = j => j.legs.find(l => l.t === 'walk' && l.m >= 15);
const nStops = j => rides(j).reduce((a, l) => a + l.stops, 0);
const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
const km = (a, b) => { const R = Math.PI / 180, dx = (b.lon - a.lon) * Math.cos(a.lat * R), dy = b.lat - a.lat; return Math.hypot(dx, dy) * 111.2; };
const here = () => D.origins[S.from];
const viaOf = j => { const r = rides(j); return (r.length > 1 ? 'Via ' + r.slice(0, -1).map(l => short(l.alight.name)).join(', ') : 'Direct taxi') + (j.changes ? ' \u00b7 ' + j.changes + (j.changes === 1 ? ' change' : ' changes') : ''); };
const PREF = { change: 'Fewest changes', walk: 'Least walking', stops: 'Fewest stops' };
const tagOf = (x, all) => x === all[0] ? PREF[S.pref] : !x.changes ? 'Direct' : walkOf(x) ? '' : 'No walking';
const bubbleOf = x => { const r = rides(x); return r.length > 1 ? 'Via ' + short(r[r.length - 2].alight.name) : 'Direct'; };   // last change: where routes differ most

function stripHTML(j, mini) {
  const r = rides(j), w = walkOf(j), parts = [];
  parts.push(`<div class="n walk ${w ? '' : 'dim'}"><div class="c">${icon('walk')}</div><div class="l">&nbsp;</div><div class="m">&nbsp;</div></div>`);
  r.forEach((l, i) => {
    parts.push(`<div class="k ${i === 0 && w ? 'walk' : ''}"></div>`);
    parts.push(`<div class="n"><div class="c">${icon('taxi')}</div><div class="l">${short(l.alight.name)}</div><div class="m">${plural(l.stops, 'stop')}</div></div>`);
    if (i < r.length - 1) parts.push(`<div class="k chg">${icon('change')}</div>`);
  });
  parts.push('<div class="k"></div>', `<div class="n flag"><div class="c">${icon('flag')}</div><div class="l">&nbsp;</div><div class="m">&nbsp;</div></div>`);
  return `<div class="strip ${mini ? 'mini' : ''} ${r.length >= 3 ? 'tight' : ''}">${parts.join('')}</div>`;
}

function stepsOf(j) {
  const out = [], w = walkOf(j), r = rides(j), o = D.origins[S.from], d = D.dests[S.to];
  if (w) out.push({ ic: 'walk', big: w.to.kind === 'rank' ? 'Walk to ' + w.to.name : 'Walk to the road', sub: w.to.kind === 'rank' ? 'Taxis leave from this rank' : 'Wait on the road where the taxi passes', stops: 0, pts: [[o.lat, o.lon], [w.to.lat, w.to.lon]] });
  r.forEach((l, i) => {
    out.push({ ic: 'taxi', big: '\u2192 ' + l.alight.name, sub: 'Taxi toward ' + short(l.toward) + ' \u00b7 ' + plural(l.stops, 'stop'), stops: l.stops, pts: l.geom.map(q => [q[1], q[0]]) });
    if (i < r.length - 1) out.push({ ic: 'change', big: 'Change taxi', sub: l.alight.name, stops: 0, pts: [[l.alight.lat, l.alight.lon]] });
  });
  out.push({ ic: 'flag', big: d.label, sub: 'Get off', stops: 0, pts: [[d.lat, d.lon]] });
  return out;
}

/* ================= views: home -> search -> preview -> ride ================= */
function setView(v) {
  S.view = v; document.body.dataset.view = v;
  $('search').hidden = v !== 'search';
  $('instr').hidden = v !== 'ride';
  if (v !== 'ride') { $('reports').hidden = true; $('banner').classList.remove('show'); }
  if (v === 'preview') $('sheet').classList.add('peek');
  render();
}

const PLACES = () => Object.entries(D.dests).map(([id, o]) => ({ id, name: o.label, lat: o.lat, lon: o.lon, sub: 'Taxi rank' }));
function rowHTML(ic, name, sub, right, hot, id) {
  return `<button class="li" data-id="${id || ''}"><span class="lic ${hot ? 'hot' : ''}">${icon(ic)}</span><span class="lt"><b>${name}</b><small>${sub || ''}</small></span>${right ? `<span class="km">${right}</span>` : ''}</button>`;
}
function homeLists() {
  const rec = ['montclair', 'woodlands', 'woodhaven'].filter(id => id !== S.from);
  $('recents').innerHTML = rec.map(id => { const o = D.dests[id]; return rowHTML('hist', o.label, 'Taxi rank', km(here(), o).toFixed(1) + ' km', false, id); }).join('');
  $('chips').innerHTML = `<button class="cc" data-id="home">${icon('home')}Home</button><button class="cc" data-id="cbd-rank">${icon('work')}Work</button><button class="cc" data-id="woodlands">${icon('star')}Woodlands</button>`;
  const p = D.plans[S.from + '|cbd-rank'];
  $('sg-route').textContent = p ? viaOf(p[0]) : '';
  $('suggest').hidden = !p || S.dismissed;
  [$('recents'), $('chips')].forEach(el => el.querySelectorAll('[data-id]').forEach(b => b.onclick = () => pick(b.dataset.id)));
}
function pick(id) {
  if (id === 'home') return toast('Trips home need the return routes. They arrive with the real permit data');
  if (!D.dests[id]) return;
  if (S.from === id) return toast('You are already at this rank');
  S.to = id; S.sel = 0; setView('preview');
}
let cat = '';
function renderSearch() {
  const q = $('q').value.trim().toLowerCase(); $('s-clear').hidden = !q;
  const cats = [['saved', 'star', 'Saved'], ['rank', 'taxi', 'Ranks'], ['shop', 'bag', 'Shops'], ['care', 'med', 'Clinics']];
  $('s-chips').innerHTML = cats.map(c => `<button class="cc ${cat === c[0] ? 'on' : ''}" data-c="${c[0]}">${icon(c[1])}${c[2]}</button>`).join('');
  $('s-chips').querySelectorAll('button').forEach(b => b.onclick = () => { if (['shop', 'care'].includes(b.dataset.c)) return toast('Shops and clinics come with the business section'); cat = cat === b.dataset.c ? '' : b.dataset.c; renderSearch(); });
  let h = '';
  if (!q && cat !== 'rank') {
    h += rowHTML('home', 'Home', here().label.replace('Home \u00b7 ', ''), '', true, 'home') + rowHTML('work', 'Work', 'Durban CBD Rank', '', true, 'cbd-rank') + '<div class="cap">Recent</div>';
    h += ['montclair', 'woodlands', 'woodhaven'].map(id => rowHTML('hist', D.dests[id].label, 'Taxi rank', km(here(), D.dests[id]).toFixed(1) + ' km', false, id)).join('');
  } else {
    const r = PLACES().filter(p => (!q || p.name.toLowerCase().includes(q)) && p.id !== S.from).sort((a, b) => km(here(), a) - km(here(), b));
    h = r.length ? r.map(p => rowHTML('pin', p.name, p.sub, km(here(), p).toFixed(1) + ' km', false, p.id)).join('') : '<div class="cap" style="padding:18px 4px">No ranks match. Only 5 demo ranks are loaded.</div>';
  }
  $('s-list').innerHTML = h; $('s-list').querySelectorAll('[data-id]').forEach(b => b.onclick = () => pick(b.dataset.id));
}
function openSearch() { S.back = S.view === 'preview' ? 'preview' : 'home'; cat = ''; $('q').value = ''; setView('search'); renderSearch(); setTimeout(() => $('q').focus(), 50); }

/* ================= render ================= */
function render() {
  map.clear();
  const p = S.view === 'home' || S.view === 'search' ? null : plans(), o = D.origins[S.from], d = D.dests[S.to];
  const sel = p ? Math.min(S.sel, p.length - 1) : 0, j = p && p[sel];
  const routeIds = new Set(); if (j) rides(j).forEach(l => { routeIds.add(l.board.id); routeIds.add(l.alight.id); });
  D.routes.forEach(r => map.line(r.coords, { kind: 'base' }));
  D.stops.forEach(s => {
    if (s.kind === 'rank') map.point('rank', s.lat, s.lon, { name: s.name, state: p && s.id === S.to ? 'dest' : routeIds.has(s.id) ? 'route' : 'normal' });
    else map.point('dot', s.lat, s.lon);
  });
  const pts = [[o.lat, o.lon], [d.lat, d.lon]];
  if (!p) {
    map.point('you', o.lat, o.lon); map.fit(D.stops.filter(s => s.kind === 'rank' && s.id !== 'cbd-rank').map(s => [s.lat, s.lon]).concat([[o.lat, o.lon]])); map.draw();
    if (S.view !== 'search') homeLists(); return;
  }
  const all = p;
  p.forEach((x, i) => { if (i === sel) return; rides(x).forEach(l => map.line(l.geom, { kind: 'faint', onclick: () => { S.sel = i; render(); } })); });
  j.legs.forEach(l => { if (l.t === 'walk') { if (l.m >= 15) { const [a0, b0] = [l.geom[0], l.geom[l.geom.length - 1]]; map.line([a0, [a0[0] + (b0[0] - a0[0]) * .86, a0[1] + (b0[1] - a0[1]) * .86]], { kind: 'walk' }); } }
    else map.line(l.geom, { kind: 'main' }); l.geom.forEach(q => pts.push([q[1], q[0]])); });
  if (S.step < 0) {
    const mainRoutes = new Set(rides(j).map(l => l.route));
    p.forEach((x, i) => {                         // route bubble on every route; tap to switch
      const rs = rides(x), cand = i === sel ? rs : rs.filter(l => !mainRoutes.has(l.route)), pick = (cand.length ? cand : rs).slice().sort((a, b) => b.geom.length - a.geom.length)[0];
      if (!pick) return; const [la, lo] = midpoint(pick.geom, i === sel ? .38 : .64);
      map.point('bubble', la, lo, { text: bubbleOf(x), tag: i === sel && i === 0 ? 'Best' : '', sel: i === sel, onclick: () => { S.sel = i; render(); } });
    });
  }
  const r = rides(j);
  if (r[0] && r[0].board.kind === 'road') map.point('on', r[0].board.lat, r[0].board.lon);
  r.forEach((l, i) => { if (i < r.length - 1) map.point('chg', l.alight.lat, l.alight.lon); });
  map.point('you', o.lat, o.lon);
  const near = D.stops.filter(s => s.kind === 'rank' && pts.some(q => Math.hypot((s.lat - q[0]) * 111, (s.lon - q[1]) * 96) < 1.6)).map(s => [s.lat, s.lon]);
  map.fit(S.step >= 0 ? stepsOf(j)[S.step].pts : pts.concat(near)); map.draw();

  $('from').value = S.from; $('toName').textContent = d.label;
  $('total').textContent = r.length; $('total-unit').textContent = r.length === 1 ? 'taxi' : 'taxis'; $('count').textContent = plural(nStops(j), 'stop');
  $('via').textContent = viaOf(j); $('tag').textContent = tagOf(j, all);
  $('strip').innerHTML = stripHTML(j, false);
  $('alts').innerHTML = p.map((x, i) => `<div class="alt ${i === sel ? 'sel' : ''}" data-i="${i}" role="button" tabindex="0" aria-pressed="${i === sel}"><div class="t">${rides(x).length}<small>${rides(x).length === 1 ? 'taxi' : 'taxis'}</small></div><div class="d"><div class="v">${viaOf(x)}</div><div class="g">${[tagOf(x, all), plural(nStops(x), 'stop')].filter(Boolean).join(' \u00b7 ')}</div>${stripHTML(x, true)}</div></div>`).join('');
  $('alts').querySelectorAll('.alt').forEach(a => { a.onclick = () => { S.sel = +a.dataset.i; render(); }; a.onkeydown = e => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), a.click()); });
}

/* ================= Go mode (simulated: no GPS yet) + ad slot + reports ================= */
let adTimer, toastTimer;
function toast(t) { $('toast').textContent = t; $('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').hidden = true, 2600); }
function showAd() {
  const ads = ['Your shop here: specials for commuters on the move', 'Demo ad: a supermarket special would show here'];
  $('adtext').textContent = ads[Math.floor(Math.random() * ads.length)];
  $('banner').classList.add('show'); clearTimeout(adTimer); adTimer = setTimeout(() => $('banner').classList.remove('show'), 3000);
}
function paintStep() {
  const st = stepsOf(journey()), s = st[S.step], left = st.slice(S.step).reduce((a, x) => a + x.stops, 0);
  setViewQuiet('ride');
  $('instr-ic').innerHTML = icon(s.ic); $('instr-big').textContent = s.big; $('instr-sub').textContent = s.sub;
  $('instr-dots').innerHTML = st.map((_, i) => `<i class="${i === S.step ? 'on' : ''}"></i>`).join('');
  $('nav-step').textContent = 'Step ' + (S.step + 1) + '/' + st.length; $('nav-rem').textContent = left ? plural(left, 'stop') + ' to go' : 'Almost there';
  $('next').innerHTML = S.step === st.length - 1 ? icon('flag') : icon('go');
  render();
}
function setViewQuiet(v) { S.view = v; document.body.dataset.view = v; $('search').hidden = true; $('instr').hidden = v !== 'ride'; }
function startRide() { S.step = 0; paintStep(); }
function nextStep() { const st = stepsOf(journey()); if (S.step >= st.length - 1) return endRide(); S.step++; if (S.step === 1) setTimeout(showAd, 1500); paintStep(); }
function shareTrip() {
  const text = 'Taxi route from ' + here().label + ' to ' + D.dests[S.to].label + ' (Hamba nami, demo data):\n'
    + stepsOf(journey()).map((s, i) => (i + 1) + '. ' + s.big.replace('\u2192 ', 'Taxi to ') + ': ' + s.sub).join('\n');
  if (navigator.share) navigator.share({ text }).catch(() => {});
  else window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank', 'noopener');
}
function endRide() { S.step = -1; setView('preview'); }
function report(kind) {
  let n = 0; try { const c = JSON.parse(localStorage.getItem('hn-reports') || '{}'); c[kind] = (c[kind] || 0) + 1; localStorage.setItem('hn-reports', JSON.stringify(c)); n = c[kind]; } catch (e) {}
  $('reports').hidden = true; toast('Thanks. Saved on this phone only (demo)' + (n > 1 ? ' \u00b7 ' + n : ''));
}

function save() { try { localStorage.setItem('hn-prefs', JSON.stringify({ from: S.from, pref: S.pref })); } catch (e) {} }
function restore() { try { const p = JSON.parse(localStorage.getItem('hn-prefs') || '{}');
  if (D.origins[p.from]) S.from = $('from').value = p.from; if (PREF[p.pref]) S.pref = $('pref').value = p.pref;
  if (!D.plans[key()]) S.to = Object.keys(D.dests).find(d => D.plans[S.from + '|' + d]) || S.to; } catch (e) {} }
async function main() {
  const inline = $('inline-data').textContent.trim();
  D = inline ? JSON.parse(inline) : window.HAMBA_DATA || await (await fetch('data.json')).json();
  if (CFG.GOOGLE_MAPS_API_KEY && CFG.GOOGLE_MAPS_API_KEY.length > 10) {
    try { map = googleMap(CFG.GOOGLE_MAPS_API_KEY); await map.init(); }
    catch (e) { map = null; $('map').innerHTML = ''; $('notice').hidden = false; $('notice').textContent = 'Google Maps did not load (' + e.message + '). Showing a simple drawing.'; }
  }
  if (!map) { map = schematicMap(); await map.init(); }
  for (const [id, o] of Object.entries(D.origins)) $('from').add(new Option(o.label, id));
  $('notice').hidden = $('notice').textContent === '';
  $('pill').onclick = openSearch; $('toBtn').onclick = openSearch;
  $('s-back').onclick = () => setView(S.back);
  $('q').oninput = renderSearch; $('s-clear').onclick = () => { $('q').value = ''; renderSearch(); $('q').focus(); };
  $('s-mic').onclick = $('pill').querySelector('.mic').onclick = e => { e.stopPropagation(); toast('Voice search comes later'); };
  $('back').onclick = () => setView('home');
  $('sg-no').onclick = () => { S.dismissed = true; $('suggest').hidden = true; };
  $('sg-go').onclick = () => pick('cbd-rank');
  $('from').onchange = () => { S.from = $('from').value; if (!D.plans[key()]) S.to = Object.keys(D.dests).find(d => D.plans[S.from + '|' + d]) || S.to; S.sel = 0; save(); render(); };
  $('pref').onchange = () => { S.pref = $('pref').value; S.sel = 0; save(); render(); };
  $('swap').onclick = () => { if (D.dests[S.from] && D.origins[S.to]) { [S.from, S.to] = [S.to, S.from]; S.sel = 0; render(); } else toast('Start from a rank to swap'); };
  $('grip').onclick = () => { $('sheet').classList.toggle('peek'); setTimeout(render, 30); };
  $('recenter').onclick = () => { const k = S.step; S.step = -1; render(); S.step = k; };
  $('go').onclick = startRide;  $('next').onclick = nextStep; $('end').onclick = endRide;
  $('share').onclick = shareTrip; $('report').onclick = () => { $('reports').hidden = !$('reports').hidden; };
  $('reports').querySelectorAll('button').forEach(b => b.onclick = () => report(b.dataset.r));
  $('adx').onclick = () => { clearTimeout(adTimer); $('banner').classList.remove('show'); };
  addEventListener('keydown', e => { if (e.key !== 'Escape') return;
    if (!$('reports').hidden) $('reports').hidden = true; else if (S.view === 'search') setView(S.back); else if (S.view === 'preview') setView('home'); });
  addEventListener('resize', () => map.name === 'schematic' && render());
  restore();
  const m = location.hash.match(/view=(\w+)/); // test hook: #view=preview
  if (m && m[1] === 'preview') { S.view = 'preview'; document.body.dataset.view = 'preview'; $('sheet').classList.add('peek'); }
  render();
}
main();
