/* Hamba nami web app. Map: MapLibre over our own tiles (or any style in config.js). Planner + search run on the phone.
   Views: home -> search / pick (choose on map) -> preview (trip options) -> ride (Go mode).
   Rules from the owner: routes, not time (no minutes or clocks anywhere); walking = dashed line, no distances shown;
   one bright route, faint alternatives; every rank named; ads only while riding; location data stays on the phone. */
'use strict';
const CFG = window.HAMBA_CONFIG || {};
const $ = id => document.getElementById(id);
const BASE = new URL('.', location.href).href;
const GREEN = '#22c98a', BLUE = '#3b82f6';
const BBOX = [30.84, -30.0, 31.07, -29.82];
const DEFAULT_START = { name: 'Kenyon Howden Road, Woodlands', p: [30.9575, -29.9235], kind: 'demo' };
const P = window.HNPlanner, SR = window.HNSearch;
// walking along real streets: the street data comes in ~2 km squares, fetched only around a trip (see js/walk.js)
const WK = window.HNWalk ? window.HNWalk.create(f => fetch('data/walk/' + f).then(r => { if (!r.ok) throw new Error('walk ' + r.status); return r.json(); })) : null;
const icon = (id, cls = '') => `<svg class="ic ${cls}"><use href="#i-${id}"/></svg>`;
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const short = n => (n || '').replace(/ \((Warwick ranks)\)$/, '').replace(/ Taxi Rank$/, '').replace(/ pick-up$/, '');
const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
const wide = () => innerWidth >= 900;
const inArea = p => p && p[0] >= BBOX[0] && p[0] <= BBOX[2] && p[1] >= BBOX[1] && p[1] <= BBOX[3];
const store = {
  get(k, d) { try { const v = localStorage.getItem('hn-' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('hn-' + k, JSON.stringify(v)); } catch (e) { /* private mode: fine */ } }
};

let NET, G, IDX = null, idxLoading = null, map = null, mapReady = false, meMarker = null, marks = [];
const S = {
  view: 'home', gps: 'off', here: null, watch: null, from: null, to: null, opts: [], sel: 0,
  pref: store.get('pref', 'change'), saved: store.get('saved', {}), recent: store.get('recent', []),
  searchFor: 'to', searchReturn: 'home', pickFor: 'to', pickReturn: 'home', afterBack: null,
  step: -1, steps: [], follow: false, rec: null, lastNear: null, dismissed: false
};

/* ---------------- small UI helpers ---------------- */
let toastTimer;
function toast(t, ms) { $('toast').textContent = t; $('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, ms || 3200); }
function modal(title, html, buttons) {
  $('mtitle').textContent = title; $('mbody').innerHTML = html;
  const b = $('mbtns'); b.innerHTML = ''; b.className = 'two' + (buttons.length === 1 ? ' one' : '');
  buttons.forEach(x => { const el = document.createElement('button'); el.className = 'btn ' + (x.solid ? 'solid' : 'ghost'); el.textContent = x.label;
    el.onclick = () => { closeModal(); x.fn && x.fn(); }; b.appendChild(el); });
  $('modal').hidden = false; (b.lastChild || $('modal')).focus && b.lastChild && b.lastChild.focus();
}
function closeModal() { $('modal').hidden = true; }
const vibrate = p => { try { navigator.vibrate && navigator.vibrate(p); } catch (e) { /* not supported */ } };
function sheetH() { return wide() ? 0 : $('sheet').offsetHeight; }
new ResizeObserver(() => { document.documentElement.style.setProperty('--sheet-h', sheetH() + 'px'); }).observe($('sheet'));
new ResizeObserver(() => { if ($('instr').offsetHeight) document.documentElement.style.setProperty('--instr-h', $('instr').offsetHeight + 'px'); }).observe($('instr'));

/* ---------------- map ---------------- */
function initMap() {
  try {
    const style = CFG.MAP_STYLE_URL || window.HNMapStyle.build(BASE);
    map = new maplibregl.Map({
      container: 'map', style, center: DEFAULT_START.p, zoom: 13, minZoom: 9, maxZoom: 19, pitchWithRotate: true,
      maxBounds: CFG.MAP_STYLE_URL ? undefined : [[30.55, -30.25], [31.35, -29.55]],
      attributionControl: { compact: true }, fadeDuration: 120, dragRotate: true, touchPitch: true
    });
  } catch (e) { map = null; $('nomap').hidden = false; return; }
  if (wide()) map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-right');
  map.on('error', e => { if (e && e.error && /webgl/i.test(String(e.error.message))) $('nomap').hidden = false; });
  map.on('load', () => { addOverlays(); mapReady = true; draw(true); });
  map.on('dragstart', () => { if (S.view === 'ride' && S.follow) { S.follow = false; $('recenter').hidden = false; } });
  map.on('moveend', () => { if (S.view === 'pick') pickName(); });
  // long-press (touch) or right-click: choose this exact spot
  let lp = null;
  map.on('touchstart', e => { if (e.originalEvent.touches.length !== 1) return; const pt = e.point, ll = e.lngLat; clearTimeout(lp);
    lp = setTimeout(() => { lp = null; dropPin([ll.lng, ll.lat]); }, 600); lp.pt = pt; });
  map.on('touchmove', e => { if (lp && lp.pt && Math.hypot(e.point.x - lp.pt.x, e.point.y - lp.pt.y) > 10) { clearTimeout(lp); lp = null; } });
  ['touchend', 'touchcancel', 'dragstart', 'zoomstart'].forEach(ev => map.on(ev, () => { clearTimeout(lp); lp = null; }));
  map.on('contextmenu', e => dropPin([e.lngLat.lng, e.lngLat.lat]));
}
const EMPTY = { type: 'FeatureCollection', features: [] };
const fc = features => ({ type: 'FeatureCollection', features });
const lineF = (coords, props) => ({ type: 'Feature', geometry: { type: 'LineString', coordinates: coords }, properties: props || {} });
const ptF = (p, props) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: p }, properties: props || {} });
function chevron() {                                   // small white arrow drawn along routes and walks
  const c = document.createElement('canvas'); c.width = c.height = 40; const x = c.getContext('2d');
  x.strokeStyle = '#fff'; x.lineWidth = 6; x.lineCap = 'round'; x.lineJoin = 'round';
  x.beginPath(); x.moveTo(14, 9); x.lineTo(26, 20); x.lineTo(14, 31); x.stroke();
  return x.getImageData(0, 0, 40, 40);
}
function addOverlays() {
  const firstLabel = (map.getStyle().layers.find(l => l.type === 'symbol') || {}).id;
  map.addImage('chev', chevron(), { pixelRatio: 2 });
  ['net', 'alt', 'route', 'walk', 'acc', 'ranks', 'stops'].forEach(id => map.addSource(id, { type: 'geojson', data: EMPTY }));
  const add = (l, before) => map.addLayer(l, before);
  const w = (a, b) => ['interpolate', ['exponential', 1.5], ['zoom'], 10, a, 16, b];
  add({ id: 'net-line', type: 'line', source: 'net', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#3fb28a', 'line-opacity': .45, 'line-width': w(2, 6) } }, firstLabel);
  add({ id: 'acc-fill', type: 'fill', source: 'acc', paint: { 'fill-color': BLUE, 'fill-opacity': .12 } }, firstLabel);
  add({ id: 'alt-line', type: 'line', source: 'alt', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#9aa3b2', 'line-opacity': .6, 'line-width': w(4, 10) } }, firstLabel);
  add({ id: 'route-case', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#06281b', 'line-width': w(8, 17) } }, firstLabel);
  add({ id: 'route-line', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': GREEN, 'line-width': w(5, 11) } }, firstLabel);
  // walking: the streets you walk along light up (under the taxi route and street names), white dashes on top
  const sw = ['interpolate', ['exponential', 1.6], ['zoom'], 12, 2.5, 14, 4.5, 16, 8, 18, 15];
  add({ id: 'walk-case', type: 'line', source: 'walk', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#5a6579', 'line-width': sw } }, 'route-case');
  add({ id: 'walk-line', type: 'line', source: 'walk', layout: { 'line-join': 'round' }, paint: { 'line-color': '#fff', 'line-width': w(2.2, 3.6), 'line-dasharray': [1.3, 1.5] } });
  add({ id: 'route-arrows', type: 'symbol', source: 'route', minzoom: 12, layout: { 'symbol-placement': 'line', 'symbol-spacing': 70, 'icon-image': 'chev', 'icon-size': w(.5, .8), 'icon-allow-overlap': true, 'icon-ignore-placement': true, 'icon-rotation-alignment': 'map' }, paint: { 'icon-opacity': .9 } });
  add({ id: 'walk-arrows', type: 'symbol', source: 'walk', minzoom: 13, layout: { 'symbol-placement': 'line', 'symbol-spacing': 60, 'icon-image': 'chev', 'icon-size': .55, 'icon-allow-overlap': true, 'icon-rotation-alignment': 'map' } });
  add({ id: 'rank-dot', type: 'circle', source: 'ranks', minzoom: 11, paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 11, 3, 16, 6], 'circle-color': '#0f1318', 'circle-stroke-color': '#e8c35a', 'circle-stroke-width': 2.5 } });
  add({ id: 'rank-label', type: 'symbol', source: 'ranks', minzoom: 13.5, layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Medium'], 'text-size': 11.5, 'text-anchor': 'top', 'text-offset': [0, .7], 'text-max-width': 9, 'text-optional': true }, paint: { 'text-color': '#ecd38a', 'text-halo-color': '#0f1318', 'text-halo-width': 1.5 } });
  add({ id: 'stop-dot', type: 'circle', source: 'stops', paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 4, 16, 8], 'circle-color': '#0f1318', 'circle-stroke-color': ['match', ['get', 'kind'], 'hub', GREEN, '#9aa3b2'], 'circle-stroke-width': 3 } });
  add({ id: 'stop-label', type: 'symbol', source: 'stops', minzoom: 11, layout: { 'text-field': ['get', 'label'], 'text-font': ['Noto Sans Medium'], 'text-size': 12, 'text-anchor': 'top', 'text-offset': [0, .9], 'text-max-width': 10 }, paint: { 'text-color': '#e6f6ef', 'text-halo-color': '#0f1318', 'text-halo-width': 1.6 } });
  map.getSource('net').setData(fc(NET.lines.map(L => lineF(L.coords, { id: L.id }))));
  map.getSource('ranks').setData(fc(NET.ranks.map(r => ptF([r.lon, r.lat], { name: r.name }))));
  map.getSource('stops').setData(fc(NET.stops.map(s => ptF([s.lon, s.lat], { kind: s.kind, label: s.kind === 'hub' ? short(s.name) : short(s.name) + ' (estimated)' }))));
  map.on('click', 'alt-line', e => { const i = e.features[0].properties.i; if (i != null) { S.sel = +i; render(); } });
  map.on('mouseenter', 'alt-line', () => { map.getCanvas().style.cursor = 'pointer'; });
  map.on('mouseleave', 'alt-line', () => { map.getCanvas().style.cursor = ''; });
}
function clearMarks() { marks.forEach(m => m.remove()); marks = []; }
function mark(el, p, anchor) { if (!map) return; marks.push(new maplibregl.Marker({ element: el, anchor: anchor || 'center' }).setLngLat(p).addTo(map)); }
function chipEl(cls, ic, text) { const d = document.createElement('div'); d.className = 'chipwrap'; d.innerHTML = `<div class="chip ${cls}">${icon(ic)}<span>${esc(text)}</span></div><div class="tail"></div>`; return d; }
function dotEl(cls) { const d = document.createElement('div'); d.className = 'mk ' + cls; return d; }
function pad() {
  if (wide()) return { top: 80, bottom: 60, left: 470, right: 80 };
  const top = S.view === 'preview' ? 215 : S.view === 'ride' ? 150 : 100;
  return { top, bottom: sheetH() + 40, left: 50, right: 90 };
}
const NOPAD = { top: 0, bottom: 0, left: 0, right: 0 };
function fit(points, maxZoom, bearing) {
  if (!map || !points.length) return;
  map.setPadding(NOPAD);
  let w = 180, s = 90, e = -180, n = -90; points.forEach(p => { w = Math.min(w, p[0]); e = Math.max(e, p[0]); s = Math.min(s, p[1]); n = Math.max(n, p[1]); });
  try { map.fitBounds([[w, s], [e, n]], { padding: pad(), maxZoom: maxZoom || 16, duration: 700, pitch: 0, bearing: bearing || 0 }); } catch (err) { /* padding larger than map: ignore */ }
}
function setLayerVis() {
  if (!mapReady) return;
  const home = S.view === 'home' || S.view === 'pick' || S.view === 'search';
  map.setPaintProperty('net-line', 'line-opacity', home ? .5 : .14);
}

/* ---------------- location ---------------- */
function startGPS(asked) {
  if (!navigator.geolocation) { S.gps = 'unsupported'; if (asked) toast('This browser cannot share your location. Search your start instead.'); renderHome(); return; }
  if (S.watch != null) { if (asked && S.here) { if (inArea(S.here.p)) map && map.easeTo({ center: S.here.p, zoom: Math.max(map.getZoom(), 15) }); else toast('You are outside the area Hamba nami covers (Durban south).'); } return; }
  S.gps = 'asking'; $('locate').classList.add('wait'); renderHome();
  S.watch = navigator.geolocation.watchPosition(onPos, onPosErr, { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 });
}
function onPos(pos) {
  const c = pos.coords, p = [c.longitude, c.latitude], first = !S.here;
  const moving = c.speed != null && c.speed > 1;
  S.here = { p, acc: c.accuracy || 50, heading: moving && c.heading != null && !isNaN(c.heading) ? c.heading : (S.here && S.here.heading), t: Date.now() };
  S.gps = inArea(p) ? 'on' : 'outside';
  $('locate').classList.remove('wait'); $('locate').classList.toggle('on', S.gps === 'on');
  drawMe();
  if (first && S.gps === 'outside') toast('You are outside the area Hamba nami covers (Durban south). Search a start point to try it.', 5000);
  if (first && S.gps === 'on' && S.view === 'home') S.homeFitted = false;                     // re-frame the map around you
  if (first && S.gps === 'on' && map && S.view === 'pick') map.easeTo({ center: p, zoom: 16, duration: 900 });
  if (S.view === 'home' && (!S.lastNear || P.dist(S.lastNear, p) > 40)) renderHome();
  if (S.view === 'preview' && !S.from && first) plan();
  if (S.view === 'ride') rideProgress();
  if (S.rec) recordPoint(c, p);
}
function onPosErr(err) {
  $('locate').classList.remove('wait');
  if (err.code === 1) { S.gps = 'denied'; navigator.geolocation.clearWatch(S.watch); S.watch = null; toast('Location is off. You can still search where you are.'); }
  else if (!S.here) toast('Still looking for your location. Going outside or near a window helps.');
  renderHome();
}
function drawMe() {
  if (!map || !S.here) return;
  if (!meMarker) { const el = document.createElement('div'); el.className = 'me'; el.innerHTML = '<i></i>'; meMarker = new maplibregl.Marker({ element: el, rotationAlignment: 'map' }).setLngLat(S.here.p).addTo(map); }
  meMarker.setLngLat(S.here.p);
  const el = meMarker.getElement(); el.classList.toggle('hd', S.here.heading != null); el.style.setProperty('--hd', (S.here.heading || 0) + 'deg');
  if (mapReady) { const n = 40, r = Math.min(S.here.acc, 400), ring = [];
    for (let i = 0; i <= n; i++) { const a = i / n * 2 * Math.PI; ring.push([S.here.p[0] + r * Math.cos(a) / 96600, S.here.p[1] + r * Math.sin(a) / 110540]); }
    map.getSource('acc').setData(fc([{ type: 'Feature', geometry: { type: 'Polygon', coordinates: [ring] }, properties: {} }])); }
}
function origin() {
  if (S.from) return S.from;
  if (S.here && S.gps === 'on') return { name: 'Your location', p: S.here.p, kind: 'gps' };
  return null;
}

/* ---------------- views + back button ---------------- */
function setView(v) {
  if (v === 'home' && (S.view === 'preview' || S.view === 'ride')) S.homeFitted = false;   // back home: frame you and your taxi roads again
  S.view = v; document.body.dataset.view = v;
  if (v !== 'home') S.focusLine = null;
  $('search').hidden = v !== 'search'; $('crosshair').hidden = v !== 'pick';
  $('instr').hidden = v !== 'ride'; $('recdot').hidden = !(v === 'ride' && S.rec);
  if (v !== 'ride') { $('reports').hidden = true; $('banner').classList.remove('show'); }
  $('recenter').hidden = !(v === 'preview' || (v === 'ride' && !S.follow));
  if (map) map.setPadding(v === 'pick' && !wide() ? { top: 0, bottom: sheetH(), left: 0, right: 0 } : { top: 0, bottom: 0, left: 0, right: 0 });
  render();
}
function goForward(v) { history.pushState({ hn: v }, ''); setView(v); }
function replaceView(v) { history.replaceState({ hn: v }, ''); setView(v); }
function back(after) { S.afterBack = after || null; if (history.state && history.state.hn) history.back(); else onBack(); }
function onBack() {
  const v = S.view, after = S.afterBack; S.afterBack = null;
  if (!$('modal').hidden) closeModal();
  if (v === 'search') setView(S.searchReturn);
  else if (v === 'pick') setView(S.pickReturn);
  else if (v === 'preview') { S.from = null; setView('home'); }
  else if (v === 'ride') { finishRide(); setView('preview'); }
  if (after) after();
}
addEventListener('popstate', onBack);

function render() {
  setLayerVis();
  if (S.view === 'home') renderHome();
  else if (S.view === 'preview') renderPlan();
  else if (S.view === 'ride') paintStep();
  else if (S.view === 'pick') { draw(); pickName(); }
}

/* ---------------- home ---------------- */
function renderHome() {
  if (S.view !== 'home') return;
  const O = origin();
  // chips: Home, Work, recent places, choose on map
  const ch = [['home', 'home', 'Home', S.saved.home], ['work', 'work', 'Work', S.saved.work]].map(([k, ic, label, v]) => `<button class="cc" data-k="${k}">${icon(ic)}${v ? label : 'Set ' + label.toLowerCase()}</button>`);
  S.recent.slice(0, 4).forEach((r, i) => ch.push(`<button class="cc" data-r="${i}">${icon('hist')}${esc(short(r.name).slice(0, 26))}</button>`));
  ch.push(`<button class="cc" data-k="map">${icon('pin')}Choose on map</button>`);
  $('chips').innerHTML = ch.join('');
  $('chips').querySelectorAll('button').forEach(b => b.onclick = () => {
    const k = b.dataset.k;
    if (b.dataset.r != null) return chooseDest(S.recent[+b.dataset.r]);
    if (k === 'map') return openPick('to', 'home');
    if (S.saved[k]) return chooseDest(S.saved[k]);
    openSearch(k);
  });
  // location card
  const lc = $('locCard');
  const msg = { off: ['Find taxis near you', 'Turn on location to see the taxi roads you can walk to.', 'Turn on location'],
    asking: ['Finding you…', 'Allow location when your phone asks.', ''],
    denied: ['Location is off', 'Search your street or suburb instead, or allow location in your browser settings.', 'Search my start'],
    outside: ['You are outside Durban south', 'Hamba nami is being tested in Montclair, Woodlands, Yellowwood Park and Woodhaven. Search a start point there to try it.', 'Search a start'],
    unsupported: ['Location not available', 'Search your street or suburb instead.', 'Search my start'] }[S.gps];
  lc.hidden = !msg || (S.gps === 'on');
  if (msg) { lc.innerHTML = `<b>${msg[0]}</b><p>${msg[1]}</p>${msg[2] ? `<div class="two" style="grid-template-columns:1fr"><button class="btn solid" id="lcBtn">${msg[2]}</button></div>` : ''}`;
    const b = $('lcBtn'); if (b) b.onclick = () => (S.gps === 'off' ? startGPS(true) : openSearch('from')); }
  // heading to work?
  let sug = null;
  if (O && S.saved.work && !S.dismissed) { const o = P.plan(G, O.p, S.saved.work.p, S.pref)[0]; if (o && !o.walkOnly) sug = o; }
  $('suggest').hidden = !sug;
  if (sug) $('sg-route').textContent = summary(sug);
  // taxis near you
  const near = O ? P.nearby(G, O.p) : [];
  S.lastNear = O && O.p;
  $('nearCap').textContent = O ? (O.kind === 'gps' ? 'Taxis near you' : 'Taxis near ' + short(O.name)) : 'Taxi routes mapped so far';
  let h = '';
  if (O && near.length) h = near.slice(0, 5).map((n, i) => `<button class="li" data-n="${i}"><span class="lic taxi">${icon('taxi')}</span><span class="lt"><b>Toward ${esc(short(n.toward))}</b><small>Stand on ${esc(n.road || 'the main road')}${n.lines.length > 1 ? ' · ' + n.lines.length + ' taxi lines' : ''}</small></span><span class="tagx">EST.</span></button>`).join('');
  else if (O) h = `<div class="fine">No taxi road we know of is within walking distance of ${O.kind === 'gps' ? 'you' : esc(short(O.name))} yet. The routes below are what is mapped so far.</div>`;
  if (!O || !near.length) {
    const seen = new Set();
    h += NET.lines.filter(L => { const k = [L.from, L.to].sort().join(); if (seen.has(k)) return false; seen.add(k); return true; })
      .map(L => `<button class="li" data-l="${esc(L.id)}"><span class="lic taxi">${icon('taxi')}</span><span class="lt"><b>${esc(short(NET.stops.find(s => s.id === L.from).name))} \u2194 ${esc(short(L.toward))}</b><small>Via ${esc(L.via.slice(0, 3).join(', '))}</small></span><span class="tagx">EST.</span></button>`).join('');
  }
  $('near').innerHTML = h;
  $('near').querySelectorAll('[data-n]').forEach(b => b.onclick = () => { const n = near[+b.dataset.n], L = G.byId[n.line], end = NET.stops.find(s => s.id === L.to);
    chooseDest({ name: end.name, p: [end.lon, end.lat], kind: 'stop' }, true); });
  $('near').querySelectorAll('[data-l]').forEach(b => b.onclick = () => { const L = G.byId[b.dataset.l]; S.focusLine = L.id; draw(); fit(L.coords, 15);
    toast(O ? 'This taxi line is not within walking distance. Search a place on it to plan a trip.' : 'Turn on location or search your start to see where to stand.'); });
  draw();
}

/* ---------------- search ---------------- */
function loadIndex() {
  if (IDX) return Promise.resolve(IDX);
  if (!idxLoading) idxLoading = fetch('data/places.json').then(r => r.json()).then(d => { IDX = SR.index(d); return IDX; }).catch(() => { idxLoading = null; return null; });
  return idxLoading;
}
function openSearch(forWhat) {
  S.searchFor = forWhat; S.searchReturn = S.view === 'search' ? S.searchReturn : S.view === 'preview' ? 'preview' : 'home';
  $('q').value = ''; $('q').placeholder = { to: 'Where to?', from: 'Where are you starting?', home: 'Search your home street or suburb', work: 'Search where you work' }[forWhat];
  goForward('search'); renderSearch(); setTimeout(() => $('q').focus(), 60); loadIndex().then(() => S.view === 'search' && renderSearch());
}
function rowHTML(ic, name, sub, attrs, iconCls) {
  return `<button class="li" ${attrs}><span class="lic ${iconCls || ''}">${icon(ic)}</span><span class="lt"><b>${esc(name)}</b><small>${esc(sub || '')}</small></span></button>`;
}
const KIND_IC = { s: ['pin', 'hot', 'Suburb'], r: ['taxi', 'taxi', 'Taxi rank'], t: ['pin', '', 'Street'], b: ['taxi', 'blue', 'Station'], p: ['pin', '', ''] };
function renderSearch() {
  const q = $('q').value.trim(); $('s-clear').hidden = !q;
  const near = (origin() || DEFAULT_START).p;
  let quick = '';
  if (!q) {
    if (S.searchFor === 'from' && S.here) quick += rowHTML('locate', 'Your location', S.gps === 'on' ? 'Use GPS' : 'Outside the area', 'data-q="gps"', 'blue');
    if (S.searchFor === 'from' && !S.here) quick += rowHTML('locate', 'Use my location', 'Turn on GPS', 'data-q="gps"', 'blue');
    quick += rowHTML('pin', 'Choose on map', 'Move the map to the exact spot', 'data-q="map"', 'hot');
    if (S.searchFor === 'to' || S.searchFor === 'from') {
      ['home', 'work'].forEach(k => { if (S.saved[k]) quick += rowHTML(k, k === 'home' ? 'Home' : 'Work', S.saved[k].name, `data-q="${k}"`, 'hot'); });
      S.recent.slice(0, 5).forEach((r, i) => { quick += rowHTML('hist', r.name, r.sub || 'Recent', `data-rec="${i}"`); });
    }
  }
  $('s-quick').innerHTML = quick;
  $('s-quick').querySelectorAll('button').forEach(b => b.onclick = () => {
    const k = b.dataset.q;
    if (b.dataset.rec != null) return choose(S.recent[+b.dataset.rec]);
    if (k === 'gps') { S.from = null; if (!S.here) startGPS(true); return back(() => { if (S.view === 'preview') plan(); else renderHome(); }); }
    if (k === 'map') return openPick(S.searchFor, S.searchReturn, true);
    choose(S.saved[k]);
  });
  let h = '';
  if (q) {
    if (!IDX) h = '<div class="fine">Loading places…</div>';
    else {
      const res = SR.search(IDX, q, near, 25);
      h = res.length ? res.map((e, i) => { const k = KIND_IC[e.kind] || KIND_IC.p; return rowHTML(k[0], e.name, [k[2] || e.cat, e.area].filter(Boolean).join(' \u00b7 '), `data-i="${i}"`, k[1]); }).join('')
        : `<div class="fine">Nothing found for “${esc(q)}”. Try a street or suburb name, or choose the spot on the map.</div>`;
      S.results = res;
    }
  }
  $('s-list').innerHTML = h;
  $('s-list').querySelectorAll('[data-i]').forEach(b => b.onclick = () => { const e = S.results[+b.dataset.i]; choose({ name: e.name, p: [e.lon, e.lat], kind: e.kind, sub: [KIND_IC[e.kind] && KIND_IC[e.kind][2], e.area].filter(Boolean).join(' \u00b7 ') }); });
}
function choose(place) {                      // a search / map result for whatever we were choosing
  if (!place) return;
  const f = S.searchFor;
  if (f === 'home' || f === 'work') {
    S.saved[f] = place; store.set('saved', S.saved); toast((f === 'home' ? 'Home' : 'Work') + ' saved');
    return back(() => renderHome());
  }
  if (f === 'from') { S.from = place; return S.searchReturn === 'preview' ? back(() => plan()) : back(() => renderHome()); }
  remember(place);
  if (S.searchReturn === 'preview') return back(() => { S.to = place; S.sel = 0; plan(); });
  S.to = place; S.sel = 0; replaceView('preview'); plan();
}
function chooseDest(place, push) { if (!place) return; remember(place); S.to = place; S.sel = 0; goForward('preview'); plan(); }
function remember(place) {
  if (place.kind === 'gps') return;
  S.recent = [place].concat(S.recent.filter(r => r.name !== place.name)).slice(0, 8); store.set('recent', S.recent);
}

/* ---------------- choose on map ---------------- */
function openPick(forWhat, ret, fromSearch) {
  S.pickFor = forWhat; S.pickReturn = ret;
  $('pickYes').textContent = { to: 'Set destination', from: 'Set start', home: 'Save as Home', work: 'Save as Work' }[forWhat];
  if (fromSearch) replaceView('pick'); else goForward('pick');
  document.documentElement.style.setProperty('--cy', wide() ? '50%' : ((innerHeight - sheetH()) / 2) + 'px');
}
function dropPin(p) {
  if (!(S.view === 'home' || S.view === 'preview')) return;
  vibrate(30); openPick('to', S.view);
  if (map) map.easeTo({ center: p, zoom: Math.max(map.getZoom(), 16), duration: 400 });
}
function pickName() {
  if (!map) return;
  const c = map.getCenter(), p = [c.lng, c.lat], name = placeName(p);
  $('pickName').textContent = name.road || 'Dropped pin'; $('pickSub').textContent = inArea(p) ? (name.area || 'Durban south') : 'Outside the area Hamba nami covers';
  S.pickP = p; S.pickLabel = name.road ? name.road + (name.area ? ', ' + name.area : '') : 'Pin' + (name.area ? ' in ' + name.area : '');
}
function placeName(p) {
  let road = '', area = '';
  if (mapReady) {
    const pt = map.project(p), layers = ['road-street', 'road-minor', 'road-major', 'road-highway', 'road-service'].filter(id => map.getLayer(id));
    const f = map.queryRenderedFeatures([[pt.x - 22, pt.y - 22], [pt.x + 22, pt.y + 22]], { layers }).find(x => x.properties.name);
    if (f) road = f.properties.name;
  }
  if (IDX) { const a = SR.closest(IDX, p, 's', 4000); if (a) area = a.name; if (!road) { const t = SR.closest(IDX, p, 't', 150); if (t) road = t.name; } }
  return { road, area };
}

/* ---------------- planning + preview ---------------- */
let planSeq = 0;
function plan() {
  const O = origin(), to = S.to, seq = ++planSeq, pref = S.pref;
  const show = opts => {
    if (seq !== planSeq) return;                         // the trip changed while we were working: drop this answer
    S.planning = false; S.opts = opts;
    S.sel = Math.min(S.sel, Math.max(0, S.opts.length - 1));
    if (S.view === 'preview') renderPlan();
  };
  const straight = () => show(O && to ? P.plan(G, O.p, to.p, pref) : []);
  if (!WK || !O || !to) return straight();
  // fetch the streets around the start and the end, plan with walks along them, then the streets at any change of taxi
  S.planning = true; S.opts = [];
  setTimeout(() => { if (seq === planSeq && S.planning && S.view === 'preview') renderPlan(); }, 150);
  const wait = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('slow')), ms))]);
  wait(WK.ensure([O.p, to.p], 1600), 8000).then(() => {
    if (seq !== planSeq) return;
    const opts = P.plan(G, O.p, to.p, pref, WK), mid = [];
    opts.forEach(o => o.legs.forEach(l => { if (l.t === 'walk' && !l.geom) mid.push(l); }));
    if (!mid.length) return show(opts);
    return wait(WK.ensure(mid.map(l => l.from), 1600), 5000).then(() => mid.forEach(l => { const r = WK.route(l.from, l.to); if (r) l.geom = r.coords; }), () => {})
      .then(() => show(opts));
  }).catch(straight);                                     // no street data (offline first time, slow line): straight walking lines
}
const rides = o => o.legs.filter(l => l.t === 'ride');
function orList(a) { a = a.slice(0, 3); return a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' or ' + a[a.length - 1]; }
const towardText = l => orList((l.towards || [l.toward]).map(short));
function summary(o) {
  if (o.walkOnly) return 'It is close: walk there';
  const r = rides(o), last = r[r.length - 1];
  if (r.length > 1) return 'Change on ' + (r[0].alightRoad || 'the main road') + ' \u00b7 toward ' + short(last.toward);
  return 'Toward ' + short(last.toward) + (last.via.length ? ' \u00b7 via ' + last.via.slice(0, 2).join(', ') : '');
}
const PREF = { change: 'Fewest changes', walk: 'Least walking', short: 'Shortest trip' };
function stripHTML(o, mini) {
  const parts = [], r = rides(o);
  if (o.walkOnly) parts.push(`<div class="n walk"><div class="c">${icon('walk')}</div><div class="l">Walk</div></div>`);
  else {
    o.legs.forEach((l, i) => {
      const nxt = o.legs[i + 1];
      if (l.t === 'walk') parts.push(`<div class="n walk"><div class="c">${icon('walk')}</div><div class="l">&nbsp;</div></div>`, `<div class="k walk"></div>`);
      else { const tw = l.towards || [l.toward]; parts.push(`<div class="n"><div class="c">${icon('taxi')}</div><div class="l">${esc(short(tw[0]))}${tw.length > 1 ? ' +' + (tw.length - 1) : ''}</div></div>`);
        parts.push(nxt && (nxt.t === 'ride' || (o.legs[i + 2] && o.legs[i + 2].t === 'ride')) ? `<div class="k chg">${icon('change')}</div>` : '<div class="k"></div>'); }
    });
    // a change walk sits between rides: drop the walking node there to keep the row short
    for (let i = parts.length - 1; i >= 0; i--) if (parts[i].includes('k chg') && parts[i + 1] && parts[i + 1].includes('n walk')) parts.splice(i + 1, 2);
    if (o.legs[o.legs.length - 1].t === 'ride') parts.push('<div class="k"></div>');
  }
  parts.push(`<div class="n flag"><div class="c">${icon('flag')}</div><div class="l">&nbsp;</div></div>`);
  if (!r.length) parts.splice(1, 0, '<div class="k walk"></div>');
  return `<div class="strip ${mini ? 'mini' : ''}">${parts.join('')}</div>`;
}
function renderPlan() {
  if (S.view !== 'preview') return;
  const O = origin();
  $('fromName').textContent = O ? (O.kind === 'gps' ? 'Your location' : O.name) : 'Choose start';
  $('toName').textContent = S.to ? S.to.name : '';
  $('pref').value = S.pref;
  const nr = $('noroute'), o = S.opts[S.sel];
  $('best').hidden = !o; $('alts').hidden = !o;
  nr.hidden = !!o;
  if (!O) { nr.innerHTML = `<b>Where are you starting?</b><p>Turn on location, search your street, or choose the spot on the map.</p><div class="two"><button class="btn ghost" id="nrGps">Use my location</button><button class="btn solid" id="nrSearch">Search start</button></div>`;
    $('nrGps').onclick = () => startGPS(true); $('nrSearch').onclick = () => openSearch('from'); }
  else if (!o && S.planning) { nr.innerHTML = `<b>Finding the way…</b><p>Getting the streets around your trip.</p>`; }
  else if (!o) { nr.innerHTML = `<b>No taxi route we know of yet</b><p>The taxi lines mapped so far run along Kenyon Howden Road, South Coast Road and toward the CBD and Chatsworth. Try a place near one of those roads, or record your ride next time so we can add yours.</p>`; }
  if (o) {
    const r = rides(o);
    $('total').textContent = o.walkOnly ? '' : r.length; $('total-unit').textContent = o.walkOnly ? 'Walk there' : (r.length === 1 ? 'taxi' : 'taxis');
    $('count').textContent = o.walkOnly ? '' : (o.changes ? plural(o.changes, 'change') : 'No changes');
    $('via').innerHTML = o.walkOnly ? 'It is close enough to walk.' : r.map((l, i) => `${i === 0 ? 'Stand on <b>' + esc(l.boardRoad || 'the main road') + '</b>, t' : 'Change on <b>' + esc(l.boardRoad || 'the main road') + '</b>, t'}ake a taxi toward <b>${esc(towardText(l))}</b>`).join('. ') + '.';
    $('tag').innerHTML = (S.sel === 0 ? esc(PREF[S.pref]) : '') + (o.walkOnly ? '' : ' <span class="est">ESTIMATED</span>');
    $('strip').innerHTML = stripHTML(o, false);
    $('also').textContent = o.walkOnly ? '' : [r[0].lines && r[0].lines.length > 1 ? r[0].lines.length + ' taxi lines pass where you stand' : '',
      r.some(l => l.permit) ? 'Route taken from a taxi permit' : ''].filter(Boolean).join(' \u00b7 ');
    $('alts').innerHTML = S.opts.length > 1 ? S.opts.map((x, i) => { const rr = rides(x);
      return `<div class="alt ${i === S.sel ? 'sel' : ''}" data-i="${i}" role="button" tabindex="0" aria-pressed="${i === S.sel}"><div class="t">${x.walkOnly ? 'Walk' : rr.length + '<small>' + (rr.length === 1 ? 'taxi' : 'taxis') + '</small>'}</div><div class="d"><div class="v">${esc(summary(x))}</div><div class="g">${i === 0 ? esc(PREF[S.pref]) + ' \u00b7 ' : ''}${x.walkOnly ? 'No taxi' : x.changes ? plural(x.changes, 'change') : 'No changes'}</div>${stripHTML(x, true)}</div></div>`; }).join('') : '';
    $('alts').querySelectorAll('.alt').forEach(a => { a.onclick = () => { S.sel = +a.dataset.i; renderPlan(); }; a.onkeydown = e => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), a.click()); });
  }
  draw(true);
}

/* ---------------- drawing ---------------- */
function draw(refit) {
  if (!mapReady) return;
  clearMarks(); setLayerVis();
  const set = (id, f) => map.getSource(id).setData(fc(f));
  const O = origin();
  if (S.view === 'home' || S.view === 'search' || S.view === 'pick') {
    set('alt', []); set('route', []); set('walk', []);
    if (S.focusLine && S.view === 'home') set('route', [lineF(G.byId[S.focusLine].coords)]);
    if (O && O.kind !== 'gps') mark(chipEl('start', 'pin', short(O.name)), O.p, 'bottom');
    if (S.view === 'home' && refit !== false && !S.homeFitted) {
      S.homeFitted = true;
      // show where you are and the taxi roads you can walk to (or all taxi lines when we don't know where you are)
      if (O) fit([O.p].concat(P.nearby(G, O.p).slice(0, 3).map(n => n.at)), 16); else fit(NET.lines.flatMap(L => L.coords), 13);
    }
    return;
  }
  const o = S.opts[S.sel];
  const alt = [], route = [], walk = [], pts = [];
  S.opts.forEach((x, i) => { if (i !== S.sel) rides(x).forEach(l => alt.push(lineF(l.geom, { i }))); });
  if (o) o.legs.forEach(l => { const g = l.geom || [l.from, l.to]; (l.t === 'walk' ? walk : route).push(lineF(g)); pts.push(...g); });   // walks follow the streets when we have them
  set('alt', S.view === 'ride' ? [] : alt); set('route', route); set('walk', walk);
  if (O && O.kind !== 'gps') mark(chipEl('start', 'pin', short(O.name)), O.p, 'bottom');
  if (S.to) mark(chipEl('dest', 'flag', short(S.to.name)), S.to.p, 'bottom');
  if (o) {
    const r = rides(o);
    if (r[0]) mark(dotEl('on'), r[0].from);
    r.slice(1).forEach(l => mark(dotEl('chg'), l.from));
    if (S.view === 'preview' && S.opts.length > 1) S.opts.forEach((x, i) => {
      const rr = rides(x), L = rr.slice().sort((a, b) => b.geom.length - a.geom.length)[0];
      const g = L ? L.geom : (x.legs[0].geom || [x.legs[0].from, x.legs[0].to]), p = g[Math.floor(g.length * (i === S.sel ? .45 : .7))] || g[0];
      const el = document.createElement('div'); el.className = 'bubble' + (i === S.sel ? ' sel' : '');
      el.innerHTML = esc(x.walkOnly ? 'Walk' : x.changes ? 'Change at ' + (rr[0].alightRoad || 'the road') : 'Direct') + (i === 0 ? '<em>Best</em>' : '');
      el.onclick = ev => { ev.stopPropagation(); S.sel = i; renderPlan(); }; mark(el, p);
    });
  }
  if (refit && S.view === 'preview') fit(pts.concat(O ? [O.p] : [], S.to ? [S.to.p] : []));
}

/* ---------------- Go mode ---------------- */
function buildSteps(o) {
  const out = [], T = S.to, legs = o.legs;
  legs.forEach((l, i) => {
    const prev = legs[i - 1], next = legs[i + 1];
    if (l.t === 'walk') {
      const rank = next && rankName(next.atHubFrom);
      if (!prev && next) out.push({ ic: 'walk', big: 'Walk to ' + (rank || next.boardRoad || 'the main road'), sub: rank ? 'Taxis toward ' + towardText(next) + ' leave here' : 'Stand where the green dot is. Taxis toward ' + towardText(next) + ' pass here', target: l.to, geom: l.geom || [l.from, l.to], kind: 'walk' });
      else if (prev && next) out.push({ ic: 'change', big: 'Cross to ' + (next.boardRoad || 'the next road'), sub: 'Change taxi. Next one goes toward ' + towardText(next), target: l.to, geom: l.geom || [l.from, l.to], kind: 'walk' });
      else out.push({ ic: 'walk', big: 'Walk to ' + short(T.name), sub: 'Follow the dashed line', target: l.to, geom: l.geom || [l.from, l.to], kind: 'final' });
    } else {
      const lm = landmark(l.to), off = rankName(l.atHubTo) || (l.alightRoad || 'the road') + (lm ? ' near ' + lm : '');
      out.push({ ic: 'taxi', big: 'Taxi toward ' + towardText(l), sub: 'Get off at ' + off, off, target: l.to, geom: l.geom, kind: 'ride', line: l.line, boardRoad: l.boardRoad });
      if (next && next.t === 'ride') out.push({ ic: 'change', big: 'Change taxi on ' + (next.boardRoad || 'this road'), sub: 'Next one goes toward ' + towardText(next), target: next.from, geom: [l.to], kind: 'walk' });
    }
  });
  out.push({ ic: 'flag', big: short(T.name), sub: 'You have arrived', target: T.p, geom: [T.p], kind: 'arrive' });
  return out;
}
// only real ranks (hubs) are named as places; the suburb pick-up points are estimates, so we name the road there instead
const rankName = id => { const s = id && NET.stops.find(x => x.id === id); return s && s.kind === 'hub' ? short(s.name) : ''; };
function landmark(p) { if (!IDX) return ''; const e = SR.closest(IDX, p, 'rbp', 160); return e ? e.name : ''; }
function startRide() {
  const o = S.opts[S.sel]; if (!o) return;
  S.steps = buildSteps(o); S.step = 0; S.follow = !!(S.here && S.gps === 'on'); S.warned = false;
  S.adShown = false;
  const consent = store.get('rec', null), go = () => { goForward('ride'); if (S.follow) followCam(true); };
  if (consent === null && S.gps === 'on' && !o.walkOnly) {
    modal('Help map taxi routes?', '<p>Hamba nami can <b>record the path of this taxi ride</b> on your phone. It shows us the real roads taxis use, so the routes stop being estimates.</p><p><small>Nothing is sent unless you choose to send it at the end. The start and end of the ride are cut off so your home is never shown. You can change this in About.</small></p>',
      [{ label: 'Not now', fn: () => { store.set('rec', false); go(); } }, { label: 'Yes, record', solid: true, fn: () => { store.set('rec', true); S.rec = newRec(o); go(); } }]);
    return;
  }
  if (consent && S.gps === 'on' && !o.walkOnly) S.rec = newRec(o);
  go();
}
function paintStep() {
  const st = S.steps, s = st[S.step]; if (!s) return;
  $('instr').classList.remove('soon');
  $('instr-ic').innerHTML = icon(s.ic); $('instr-big').textContent = s.big; $('instr-sub').textContent = s.sub;
  $('instr-dots').innerHTML = st.map((_, i) => `<i class="${i === S.step ? 'on' : ''}"></i>`).join('');
  $('nav-step').textContent = 'Step ' + (S.step + 1) + ' of ' + st.length;
  const nx = st[S.step + 1]; $('nav-rem').textContent = nx ? 'Next: ' + nx.big : 'Last step';
  $('next').innerHTML = S.step === st.length - 1 ? icon('flag') : icon('go');
  $('next').setAttribute('aria-label', S.step === st.length - 1 ? 'Finish' : 'Next step');
  draw(false);
  if (S.follow) followCam(); else fit(s.geom.concat(S.here && S.gps === 'on' ? [S.here.p] : []), 16.5);
  if (s.kind === 'ride' && !S.adShown) { S.adShown = true; setTimeout(showAd, 6000); }      // one short ad, only once seated in the taxi
}
const bearingTo = (a, b) => Math.atan2((b[0] - a[0]) * 96600, (b[1] - a[1]) * 110540) * 180 / Math.PI;
function aheadBearing(g, here) {           // which way the taxi road goes from here: look about 150 m along it
  let i = 0, best = Infinity; g.forEach((q, k) => { const d = P.dist(q, here); if (d < best) { best = d; i = k; } });
  let j = i, run = 0; while (j < g.length - 1 && run < 150) { run += P.dist(g[j], g[j + 1]); j++; }
  return j > i ? bearingTo(g[i], g[j]) : bearingTo(here, g[g.length - 1]);
}
function followCam(jump) {                 // the camera while you move: your dot plus where you are heading
  if (!map || !S.here) return;
  const s = S.steps[S.step], here = S.here.p, d = s ? P.dist(here, s.target) : 0;
  const bearing = S.here.heading != null ? S.here.heading : s && d > 15 && (s.kind === 'ride' || s.geom.length > 2) ? aheadBearing(s.geom, here) : (s && d > 15 ? bearingTo(here, s.target) : map.getBearing());
  const top = ($('instr').hidden ? 0 : $('instr').getBoundingClientRect().bottom) + 24, bottom = sheetH() + 30;
  if (s && s.kind !== 'arrive' && d < (s.kind === 'ride' ? 800 : 1600)) {
    // close to the next point: keep both you and it on screen, turned the way you are going
    map.setPadding(NOPAD);
    const box = [here, s.target].concat(s.kind === 'ride' ? [] : s.geom), xs = box.map(q => q[0]), ys = box.map(q => q[1]);   // a walk: the whole street path
    const cam = map.cameraForBounds([[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]],
      { padding: { top: top + 30, bottom: bottom + 30, left: 50, right: 50 }, bearing });
    if (cam) return map.easeTo({ center: cam.center, zoom: Math.min(cam.zoom, 17.5), bearing, pitch: 0, duration: jump ? 900 : 700 });
  }
  // riding: look ahead, your dot in the lower part of the map
  const room = innerHeight - top - bottom;
  map.easeTo({ center: here, zoom: s && s.kind === 'ride' ? 15.4 : 16.5, pitch: 50, bearing, padding: { top: top + room * .4, bottom, left: 0, right: 0 }, duration: jump ? 900 : 700 });
}
function rideProgress() {
  const s = S.steps[S.step]; if (!s || !S.here) return;
  if (S.follow) followCam();
  const d = P.dist(S.here.p, s.target);
  if (s.kind === 'ride') {
    if (d < 350 && !s.warned) { s.warned = true; $('instr').classList.add('soon'); $('instr-big').textContent = 'Get off soon'; $('instr-sub').textContent = 'At ' + s.off; vibrate([250, 120, 250]); }
    if (d < 70) nextStep(true);
  } else if (s.kind !== 'arrive' && d < (s.kind === 'final' ? 30 : 40)) nextStep(true);
}
function nextStep(auto) {
  if (S.step >= S.steps.length - 1) return back();
  S.step++; if (auto) vibrate(80);
  paintStep();
}
function finishRide() {
  const rec = S.rec; S.rec = null; S.step = -1; S.follow = false;
  if (map) map.easeTo({ pitch: 0, bearing: 0, duration: 500 });
  if (rec && rec.pts.length >= 15) { store.set('lastRide', rec); offerSend(rec); }
}

/* ---------------- ride recorder (consented, stays on the phone until sent) ---------------- */
function newRec(o) { const r = rides(o)[0]; return { line: r.line, lineName: r.lineName, board: r.boardRoad, started: new Date().toISOString(), pts: [], reports: [] }; }
function recordPoint(c, p) {
  const r = S.rec; if (!r || c.accuracy > 60) return;
  const last = r.pts[r.pts.length - 1], now = Date.now();
  if (last && P.dist([last[0], last[1]], p) < 12 && now - last[3] < 10000) return;
  r.pts.push([+p[0].toFixed(6), +p[1].toFixed(6), Math.round(c.accuracy), now]);
  if (r.pts.length % 20 === 0) store.set('lastRide', r);
}
function trimmed(pts) {                                // drop the first and last 200 m so nobody's home shows
  const cut = (arr) => { let d = 0, i = 1; for (; i < arr.length && d < 200; i++) d += P.dist(arr[i - 1], arr[i]); return arr.slice(i); };
  return cut(cut(pts).reverse()).reverse();
}
function gpx(rec) {
  const pts = trimmed(rec.pts);
  const wpt = rec.reports.map(x => `<wpt lat="${x.p[1]}" lon="${x.p[0]}"><name>${esc(x.kind)}</name></wpt>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Hamba nami" xmlns="http://www.topografix.com/GPX/1/1"><metadata><name>Hamba nami ride: ${esc(rec.lineName)}</name><desc>Estimated line ${esc(rec.line)}; boarded on ${esc(rec.board)}. Recorded with consent; first and last 200 m removed.</desc></metadata>${wpt}<trk><name>${esc(rec.lineName)}</name><trkseg>${pts.map(q => `<trkpt lat="${q[1]}" lon="${q[0]}"><time>${new Date(q[3]).toISOString()}</time></trkpt>`).join('')}</trkseg></trk></gpx>`;
}
function offerSend(rec) {
  modal('Send this ride?', `<p>You recorded the path of your taxi toward <b>${esc(short(rec.lineName.split(' \u2192 ')[1] || ''))}</b>. Sending it helps confirm the route for everyone.</p><p><small>It goes wherever you choose, for example WhatsApp to the Hamba nami team. Start and end are cut off.</small></p>`,
    [{ label: 'Not now' }, { label: 'Send ride', solid: true, fn: () => sendRide(rec) }]);
}
function sendRide(rec) {
  const name = 'hamba-nami-ride-' + rec.started.slice(0, 10) + '.gpx', blob = new Blob([gpx(rec)], { type: 'application/gpx+xml' });
  const file = typeof File === 'function' ? new File([blob], name, { type: 'application/gpx+xml' }) : null;
  if (file && navigator.canShare && navigator.canShare({ files: [file] })) navigator.share({ files: [file], title: 'Hamba nami ride', text: 'Taxi ride recording for Hamba nami: ' + rec.lineName }).catch(() => {});
  else { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000); toast('Saved the ride file. Send it to the Hamba nami team.'); }
}

/* ---------------- share, reports, ad, about ---------------- */
function shareRoute() {
  const o = S.opts[S.sel], O = origin(); if (!o || !O) return;
  const text = 'Taxi route from ' + (O.kind === 'gps' ? 'my location' : O.name) + ' to ' + S.to.name + ' (Hamba nami, estimated):\n' + buildSteps(o).map((s, i) => (i + 1) + '. ' + s.big + ': ' + s.sub).join('\n');
  if (navigator.share) navigator.share({ text, title: 'Hamba nami route' }).catch(() => {});
  else window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank', 'noopener');
}
function report(kind) {
  const c = store.get('reports', {}); c[kind] = (c[kind] || 0) + 1; store.set('reports', c);
  if (S.rec && S.here) S.rec.reports.push({ kind, p: S.here.p });
  $('reports').hidden = true;
  toast(S.rec ? 'Thanks. Added to your ride recording.' : 'Thanks. Saved on this phone.');
}
let adTimer;
function showAd() {
  if (S.view !== 'ride') return;
  $('adtext').textContent = ['Your shop here: specials for commuters on the move', 'Demo ad: a supermarket special would show here'][Math.floor(Math.random() * 2)];
  $('banner').classList.add('show'); clearTimeout(adTimer); adTimer = setTimeout(() => $('banner').classList.remove('show'), 3000);
}
function about() {
  const rec = store.get('rec', null), last = store.get('lastRide', null);
  modal('About Hamba nami', `<p><b>Find the taxi you need, without asking anyone.</b> Search where you want to go and Hamba nami shows which road to stand on, which taxi to take, where to change and where to get off.</p>
    <p><b>The routes are estimates.</b> Minibus taxi routes in Durban south are not published anywhere, so we worked them out from road maps: taxis keep to main roads like Kenyon Howden Road and South Coast Road. Real rides fix the mistakes. If a route is wrong, tap the warning button while riding, or record your ride.</p>
    <p><b>Your privacy.</b> Your location stays on your phone. Ride recordings are only made if you say yes, and only sent if you send them. Recording is <b>${rec ? 'on' : 'off'}</b>.</p>
    <p><small>Taxi owner or association? <a href="owner.html">Update a route from a permit</a>.</small></p>
    <p><small>Map data: Overture Maps and © OpenStreetMap contributors (ODbL). Map engine: MapLibre. Ranks shown are from public map data and are not yet checked. Version <span id="ver">…</span>.</small></p>`,
    [{ label: rec ? 'Turn recording off' : 'Turn recording on', fn: () => { store.set('rec', !rec); toast('Ride recording ' + (rec ? 'off' : 'on')); } },
     last ? { label: 'Send last ride', solid: true, fn: () => sendRide(last) } : { label: 'Close', solid: true }]);
  fetch('version.json').then(r => r.json()).then(v => { const e = $('ver'); if (e) e.textContent = v.version; }).catch(() => { const e = $('ver'); if (e) e.textContent = 'dev'; });
}

/* ---------------- start ---------------- */
async function main() {
  // routes the owner updated from taxi permits (owner.html), fetched alongside the map's routes; if slow or missing, the mapped routes are used
  const published = Promise.race([fetch('api/lines', { cache: 'no-store' }).then(r => (r.ok ? r.json() : null)), new Promise(ok => setTimeout(() => ok(null), 3000))]).catch(() => null);
  try { NET = await (await fetch('data/network.json')).json(); }
  catch (e) { modal('Could not load taxi routes', '<p>Check your internet connection and try again.</p>', [{ label: 'Try again', solid: true, fn: () => location.reload() }]); return; }
  const pub = await published;
  if (pub && Array.isArray(pub.lines)) NET = P.withPublished(NET, pub.lines);
  G = P.prepare(NET);
  history.replaceState({ hn: null }, '');
  initMap();
  $('pref').value = S.pref;
  $('pill').onclick = () => openSearch('to');
  $('toBtn').onclick = () => openSearch('to'); $('fromBtn').onclick = () => openSearch('from');
  $('s-back').onclick = () => back();
  $('q').oninput = () => { renderSearch(); if (!IDX) loadIndex().then(() => S.view === 'search' && renderSearch()); };
  $('q').onkeydown = e => { if (e.key === 'Enter') { const b = $('s-list').querySelector('[data-i]'); if (b) b.click(); } };
  $('s-clear').onclick = () => { $('q').value = ''; renderSearch(); $('q').focus(); };
  $('back').onclick = () => back();
  $('swap').onclick = () => { const O = origin(); if (!O || !S.to) return toast('Choose a start and destination first');
    const t = S.to; S.to = O.kind === 'gps' ? { name: 'Where I am now', p: O.p, kind: 'pin' } : O; S.from = t; S.sel = 0; plan(); };
  $('pref').onchange = () => { S.pref = $('pref').value; store.set('pref', S.pref); S.sel = 0; plan(); };
  $('grip').onclick = () => { $('sheet').classList.toggle('peek'); };
  $('sg-no').onclick = () => { S.dismissed = true; $('suggest').hidden = true; };
  $('sg-go').onclick = () => chooseDest(S.saved.work);
  $('howLink').onclick = about; $('info').onclick = about;
  $('locate').onclick = () => { if (S.view === 'ride') { S.follow = true; $('recenter').hidden = true; followCam(true); } else startGPS(true); };
  $('recenter').onclick = () => { if (S.view === 'ride') { S.follow = !!S.here; $('recenter').hidden = S.follow; S.follow ? followCam(true) : paintStep(); } else draw(true); };
  $('go').onclick = startRide; $('share').onclick = shareRoute;
  $('next').onclick = () => nextStep(false); $('end').onclick = () => back();
  $('report').onclick = () => { $('reports').hidden = !$('reports').hidden; };
  $('reports').querySelectorAll('button').forEach(b => b.onclick = () => report(b.dataset.r));
  $('adx').onclick = () => { clearTimeout(adTimer); $('banner').classList.remove('show'); };
  $('pickNo').onclick = () => back();
  $('pickYes').onclick = () => {
    if (!inArea(S.pickP)) return toast('That spot is outside the area Hamba nami covers.');
    const place = { name: S.pickLabel || 'Dropped pin', p: S.pickP, kind: 'pin' };
    S.searchFor = S.pickFor; S.searchReturn = S.pickReturn;
    if (S.pickFor === 'to' && S.pickReturn !== 'preview') { remember(place); S.to = place; S.sel = 0; replaceView('preview'); plan(); }
    else choose(place);
  };
  $('modal').onclick = e => { if (e.target === $('modal')) closeModal(); };
  addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (!$('modal').hidden) return closeModal();
    if (!$('reports').hidden) { $('reports').hidden = true; return; }
    if (S.view !== 'home') back();
  });
  addEventListener('resize', () => { if (S.view === 'pick') document.documentElement.style.setProperty('--cy', wide() ? '50%' : ((innerHeight - sheetH()) / 2) + 'px'); });
  setView('home');
  try { const st = await navigator.permissions.query({ name: 'geolocation' }); if (st.state === 'granted') startGPS(false); } catch (e) { /* Permissions API missing: wait for a tap */ }
  setTimeout(loadIndex, 2500);
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});
}
main();
