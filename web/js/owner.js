/* Hamba nami owner page: a taxi permit -> the roads it lists -> a route line on the real roads -> published for every rider.
   The permit photo is read on this phone (Tesseract, loaded only when a photo is chosen) and never leaves it.
   Publishing needs the owner key (the OWNER_KEY secret in Cloudflare). */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const PM = window.HNPermit, SR = window.HNSearch, CFG = window.HAMBA_CONFIG || {};
  const BASE = new URL('.', location.href).href, KEYSTORE = 'hn-owner-key';
  const O = { net: null, roads: null, idx: null, parsed: null, from: null, to: null, items: [], res: null, back: null, tap: null, key: '', live: [], fix: -1 };
  const EMPTY = { type: 'FeatureCollection', features: [] };
  const fc = f => ({ type: 'FeatureCollection', features: f });
  const lineF = (c, p) => ({ type: 'Feature', geometry: { type: 'LineString', coordinates: c }, properties: p || {} });
  const ptF = (c, p) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: c }, properties: p || {} });
  const km = m => (m / 1000).toFixed(1) + ' km';
  const short = s => String(s || '').replace(/ pick-up$/, '');
  function msg(id, text, kind) { const e = $(id); e.textContent = text || ''; e.className = 'msg' + (kind ? ' ' + kind : ''); }
  const getJSON = p => fetch(p).then(r => { if (!r.ok) throw new Error(p + ' ' + r.status); return r.json(); });

  /* ---------- data ---------- */
  const netP = getJSON('data/network.json').then(d => { O.net = d; drawMap(); fillReplaces(); return d; });
  const roadsP = getJSON('data/roads.json').then(d => (O.roads = PM.roads(d)));
  roadsP.catch(() => msg('readMsg', 'Could not load the road map. Check the connection and reload.', 'bad'));
  let idxP = null;
  const places = () => idxP || (idxP = getJSON('data/places.json').then(d => (O.idx = SR.index(d))).catch(() => { idxP = null; return null; }));

  /* ---------- owner key ---------- */
  O.key = localStorage.getItem(KEYSTORE) || sessionStorage.getItem(KEYSTORE) || '';
  $('key').value = O.key; $('keyKeep').checked = !!localStorage.getItem(KEYSTORE);
  const auth = () => ({ Authorization: 'Bearer ' + O.key });
  async function api(path, opts) {
    const r = await fetch(path, Object.assign({ cache: 'no-store' }, opts || {}));
    let body = {}; try { body = await r.json(); } catch (e) { /* not JSON */ }
    return { ok: r.ok, status: r.status, body };
  }
  function saveKey() {
    O.key = $('key').value.trim();
    localStorage.removeItem(KEYSTORE); sessionStorage.removeItem(KEYSTORE);
    if (O.key) ($('keyKeep').checked ? localStorage : sessionStorage).setItem(KEYSTORE, O.key);
  }
  const noServer = s => s === 404 || s === 405 || s === 501;
  $('keyBtn').onclick = async () => {
    saveKey(); if (!O.key) return msg('keyMsg', 'Type the owner key first.', 'bad');
    msg('keyMsg', 'Checking…', 'info');
    const r = await api('api/owner', { headers: auth() }).catch(() => null);
    if (!r) msg('keyMsg', 'No connection. Try again when you have signal.', 'bad');
    else if (r.ok) msg('keyMsg', 'Key OK. You can publish.', 'good');
    else if (noServer(r.status)) msg('keyMsg', 'Publishing only works on the live site.', 'bad');
    else msg('keyMsg', r.body.error || 'Could not check the key.', 'bad');
  };
  $('keyKeep').onchange = saveKey;

  /* ---------- 2. permit photo -> text (on this phone) ---------- */
  function loadScript(src) {
    return new Promise((ok, no) => { if (window.Tesseract) return ok(); const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => no(new Error('load ' + src)); document.head.appendChild(s); });
  }
  const SIMD = (() => { try { return WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11])); } catch (e) { return false; } })();
  async function prepImage(file) {                     // smaller, grey, stronger contrast: faster and easier to read
    const bmp = await createImageBitmap(file), s = Math.min(1, 2400 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
    const x = c.getContext('2d'); x.filter = 'grayscale(1) contrast(1.35)'; x.drawImage(bmp, 0, 0, c.width, c.height);
    return c;
  }
  $('photo').onchange = async () => {
    const f = $('photo').files[0]; $('photo').value = ''; if (!f) return;
    if (typeof WebAssembly !== 'object') return msg('ocrMsg', 'This phone cannot read photos here. Type the route instead.', 'bad');
    msg('ocrMsg', 'Getting the photo reader ready (about 7 MB the first time)…', 'info');
    let worker = null;
    try {
      await loadScript('vendor/tesseract/tesseract.min.js');
      const abs = p => new URL(p, BASE).href;
      worker = await window.Tesseract.createWorker('eng', 1, {
        workerPath: abs('vendor/tesseract/worker.min.js'), workerBlobURL: false, gzip: true, langPath: abs('vendor/tesseract/lang'),
        corePath: abs('vendor/tesseract/' + (SIMD ? 'tesseract-core-simd-lstm.wasm.js' : 'tesseract-core-lstm.wasm.js')),
        logger: m => { if (m.status === 'recognizing text') msg('ocrMsg', 'Reading the permit on this phone… ' + Math.round(m.progress * 100) + '%', 'info'); }
      });
      const { data } = await worker.recognize(await prepImage(f));
      const text = PM.redact(data.text || '').trim();
      if (text.length < 10) return msg('ocrMsg', 'Could not read words in that photo. Try again in good light, flat and straight on, or type the route.', 'bad');
      $('text').value = text;
      msg('ocrMsg', 'Read. Check the text below (fix any mistakes), then tap Find the roads.', 'good');
    } catch (e) {
      msg('ocrMsg', 'Could not read the photo on this phone (' + (e && e.message || e) + '). Type the route instead, or copy the text with your phone camera\u2019s text tool and paste it.', 'bad');
    } finally { if (worker) worker.terminate(); }
  };

  /* ---------- 3. text -> route items ---------- */
  $('readBtn').onclick = async () => {
    const text = PM.redact($('text').value); $('text').value = text;
    if (text.trim().length < 5) return msg('readMsg', 'Add a photo or type the route first.', 'bad');
    msg('readMsg', 'Looking for the roads…', 'info');
    try { await roadsP; } catch (e) { return; }
    O.parsed = PM.parse(text);
    const rs = O.parsed.routes;
    $('which').hidden = rs.length < 2;
    $('which').innerHTML = rs.map((r, i) => `<option value="${i}">${esc(r.label)}${r.from ? ': ' + esc(r.from) + ' to ' + esc(r.to) : ''}</option>`).join('');
    await useRoute(0);
    msg('readMsg', '', '');
    $('s-route').hidden = false; $('s-route').scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  $('which').onchange = () => useRoute(+$('which').value);

  async function useRoute(i) {
    const r = O.parsed.routes[i];
    O.items = O.roads.findRoads(r.text); O.res = O.back = null; $('s-publish').hidden = true; $('warn').innerHTML = ''; msg('drawMsg', '');
    $('back').checked = true;
    O.from = await findPlace(r.from); O.to = await findPlace(r.to);
    $('from').value = O.from ? O.from.name : (r.from || ''); $('to').value = O.to ? O.to.name : (r.to || '');
    const missingCodes = r.codes.filter(c => !O.items.some(it => it.label.toUpperCase() === c));
    const info = [];
    if (missingCodes.length) info.push('Road numbers not on the map: ' + missingCodes.join(', ') + '. Add those roads by name.');
    if (r.via.length) info.push('Passes through ' + r.via.join(', ') + '. If the line misses it, add a point there.');
    if (!O.items.length) info.push('No road names found. Add the roads below, in order.');
    msg('infoMsg', info.join(' '), 'info');
    renderItems(); drawMap(); fit();
  }

  // a rank or place for the start/end: our known pick-ups and ranks first, then any place on the map
  async function findPlace(text) {
    const q = PM.placeQuery(text); if (!q) return null;
    const k = PM.keyOf(q), st = (O.net || await netP).stops.find(s => { const n = PM.keyOf(short(s.name)); return n && (n.includes(k) || k.includes(n)); });
    if (st) return { name: short(st.name), p: [st.lon, st.lat] };
    const idx = await places(); if (!idx) return null;
    const hit = SR.search(idx, q, null, 1)[0];
    return hit ? { name: hit.name, p: [hit.lon, hit.lat] } : null;
  }
  async function placeOptions(which) {
    const q = $(which).value.trim(), box = $(which + 'Opts');
    if (q.length < 2) { box.innerHTML = ''; return; }
    const net = O.net || await netP, k = PM.keyOf(q);
    const stops = net.stops.filter(s => PM.keyOf(s.name).includes(k)).map(s => ({ name: short(s.name), p: [s.lon, s.lat], sub: s.kind === 'hub' ? 'Taxi rank' : 'Pick-up area' }));
    const idx = await places();
    const more = idx ? SR.search(idx, q, null, 6).map(h => ({ name: h.name, p: [h.lon, h.lat], sub: [h.cat, h.area].filter(Boolean).join(' \u00b7 ') })) : [];
    const list = stops.concat(more).slice(0, 6);
    box.innerHTML = list.map((x, i) => `<button data-i="${i}">${esc(x.name)}<small>${esc(x.sub || '')}</small></button>`).join('');
    box.querySelectorAll('button').forEach(b => { b.onclick = () => { setEnd(which, list[+b.dataset.i]); box.innerHTML = ''; }; });
  }
  function setEnd(which, place) { O[which] = place; $(which).value = place.name; changed(); drawMap(); fit(); }
  ['from', 'to'].forEach(w => { $(w).oninput = () => { O[w] = null; placeOptions(w); }; });

  // the road list
  function renderItems() {
    const its = O.items, per = O.res && O.res.ok ? usable() : [];
    $('items').innerHTML = its.map((it, i) => {
      const bad = it.kind === 'road' && !it.names.length && !it.refs.length, k = per.indexOf(it);
      const sub = bad ? 'Not on the map' + (it.guess ? '. Did you mean ' + it.guess.label + '?' : '. Fix the spelling or remove it.')
        : it.kind === 'point' ? 'The route must pass here' : k >= 0 ? km(O.res.perItem[k]) + ' on this road' : 'On the map';
      return `<li class="${bad ? 'bad' : ''}"><span class="ic" aria-hidden="true">${it.kind === 'point' ? '&#128205;' : '&#128739;&#65039;'}</span>
        <span class="nm">${esc(it.label)}<small>${esc(sub)}</small></span>
        ${bad && it.guess ? `<button class="use" data-a="use" data-i="${i}">Use</button>` : ''}${bad ? `<button data-a="fix" data-i="${i}" aria-label="Fix">&#9998;</button>` : ''}
        <button data-a="up" data-i="${i}" aria-label="Move up">&#8593;</button><button data-a="down" data-i="${i}" aria-label="Move down">&#8595;</button><button data-a="del" data-i="${i}" aria-label="Remove">&#10005;</button></li>`;
    }).join('');
    $('items').querySelectorAll('button').forEach(b => { b.onclick = () => itemAction(b.dataset.a, +b.dataset.i); });
  }
  function itemAction(a, i) {
    const its = O.items;
    if (a === 'del') its.splice(i, 1);
    else if (a === 'up' && i > 0) [its[i - 1], its[i]] = [its[i], its[i - 1]];
    else if (a === 'down' && i < its.length - 1) [its[i + 1], its[i]] = [its[i], its[i + 1]];
    else if (a === 'use') its[i] = its[i].guess;
    else if (a === 'fix') { O.fix = i; $('addRoad').value = its[i].label; $('addRoad').focus(); roadOptions(); return; }
    changed(); renderItems();
  }
  function roadOptions() {
    const q = $('addRoad').value.trim(), box = $('roadOpts');
    const list = q.length >= 2 && O.roads ? O.roads.suggest(q, 6) : [];
    box.innerHTML = list.map((x, i) => `<button data-i="${i}">${esc(x.label)}</button>`).join('') || (q.length >= 3 ? '<div class="fine">No road with that name on the map.</div>' : '');
    box.querySelectorAll('button').forEach(b => { b.onclick = () => addRoad(list[+b.dataset.i]); });
    return list;
  }
  function addRoad(it) {
    if (O.fix >= 0 && O.fix < O.items.length) O.items[O.fix] = it; else O.items.push(it);
    O.fix = -1; $('addRoad').value = ''; $('roadOpts').innerHTML = ''; changed(); renderItems();
  }
  $('addRoad').oninput = roadOptions;
  $('addRoad').onkeydown = e => { if (e.key === 'Enter') { const l = roadOptions(); if (l[0]) addRoad(l[0]); } };

  // tap the map: start, end, or a point the route must pass
  document.querySelectorAll('[data-tap]').forEach(b => { b.onclick = () => { O.tap = b.dataset.tap; $('tapnote').hidden = false;
    $('tapnote').textContent = O.tap === 'point' ? 'Tap the map where the route passes' : O.tap === 'from' ? 'Tap the map where the route starts' : 'Tap the map where the route ends';
    window.scrollTo({ top: 0, behavior: 'smooth' }); }; });
  function mapTap(p) {
    const t = O.tap; O.tap = null; $('tapnote').hidden = true; if (!t) return;
    if (t === 'point') { O.items.push({ kind: 'point', key: 'pt' + Date.now(), label: 'Point ' + (O.items.filter(x => x.kind === 'point').length + 1), p }); changed(); renderItems(); drawMap(); }
    else setEnd(t, { name: t === 'from' ? 'Start (map point)' : 'End (map point)', p });
  }

  /* ---------- draw ---------- */
  const usable = () => O.items.filter(it => it.kind === 'point' || it.names.length || it.refs.length);
  function changed() { O.res = O.back = null; $('s-publish').hidden = true; $('warn').innerHTML = ''; msg('drawMsg', ''); drawMap(); }
  $('drawBtn').onclick = async () => {
    await roadsP;
    if (!O.from || !O.to) return msg('drawMsg', 'Choose where the route starts and ends (type a rank or place, or tap \ud83d\udccd and the map).', 'bad');
    const its = usable(), skipped = O.items.length - its.length;
    const res = O.roads.route(O.from.p, O.to.p, its);
    if (!res.ok) { O.res = null; drawMap(); return msg('drawMsg', res.error, 'bad'); }
    O.res = res;
    O.back = $('back').checked ? O.roads.route(O.to.p, O.from.p, its.slice().reverse()) : null;
    const roadsN = its.filter(x => x.kind === 'road').length;
    msg('drawMsg', km(res.length_m) + ', along ' + roadsN + ' road' + (roadsN === 1 ? '' : 's') + ' from the permit' + (skipped ? ' (' + skipped + ' not on the map, left out)' : '') +
      (O.back ? (O.back.ok ? '. Way back: ' + km(O.back.length_m) + '.' : '. The way back could not follow these roads: ' + O.back.error) : '.'), 'good');
    const warns = res.warnings.concat(O.back && O.back.ok ? O.back.warnings.map(w => 'Way back: ' + w) : []);
    $('warn').innerHTML = warns.map(w => `<li>${esc(w)}</li>`).join('');
    renderItems(); drawMap(); fit();
    $('name').value = O.from.name + ' \u2192 ' + O.to.name;
    autoReplace(); $('s-publish').hidden = false;
  };

  /* ---------- 4. publish ---------- */
  function fillReplaces() {
    if (!O.net) return;
    $('replaces').innerHTML = '<option value="">Nothing: add it as a new route</option>' +
      O.net.lines.map(l => `<option value="${esc(l.id)}">${esc(l.name)} (estimated)</option>`).join('');
  }
  function autoReplace() {
    const a = PM.nearestStop(O.from.p, O.net.stops, 600), b = PM.nearestStop(O.to.p, O.net.stops, 600);
    const l = O.net.lines.find(x => x.from === a && x.to === b);
    $('replaces').value = l ? l.id : '';
  }
  $('pubBtn').onclick = async () => {
    saveKey();
    if (!O.key) return msg('pubMsg', 'Type the owner key in step 1 first.', 'bad');
    if (!O.res) return msg('pubMsg', 'Draw the route first.', 'bad');
    const net = O.net, rep = $('replaces').value, repLine = net.lines.find(l => l.id === rep);
    const fromStop = PM.nearestStop(O.from.p, net.stops, 400), toStop = PM.nearestStop(O.to.p, net.stops, 400);
    const listed = usable().filter(x => x.kind === 'road').map(x => x.label);
    const name = $('name').value.trim() || (O.from.name + ' \u2192 ' + O.to.name);
    const first = PM.toLine(O.res, { fromName: O.from.name, toName: O.to.name, from: fromStop, to: toStop, name, listed,
      corridor: repLine ? repLine.corridor : null, replaces: rep ? [rep] : [] });
    const lines = [first];
    if (O.back && O.back.ok) {
      const rev = repLine && net.lines.find(l => l.corridor === repLine.corridor && l.from === repLine.to && l.to === repLine.from);
      lines.push(PM.toLine(O.back, { fromName: O.to.name, toName: O.from.name, from: toStop, to: fromStop, name: O.to.name + ' \u2192 ' + O.from.name,
        listed: listed.slice().reverse(), corridor: first.corridor, replaces: rev ? [rev.id] : [] }));
    }
    $('pubBtn').disabled = true; msg('pubMsg', 'Publishing…', 'info');
    try {
      for (const l of lines) {
        const r = await api('api/lines', { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, auth()), body: JSON.stringify(l) });
        if (!r.ok) return msg('pubMsg', noServer(r.status) ? 'Publishing only works on the live site.' : (r.body.error || 'Could not publish (' + r.status + ').'), 'bad');
      }
      msg('pubMsg', (lines.length > 1 ? 'Both directions are' : 'The route is') + ' live. Riders get it the next time they open Hamba nami.', 'good');
      loadLive();
    } catch (e) { msg('pubMsg', 'No connection. Nothing was published; try again.', 'bad'); }
    finally { $('pubBtn').disabled = false; }
  };

  /* ---------- published routes ---------- */
  async function loadLive() {
    const r = await api('api/lines').catch(() => null);
    if (!r || !r.ok) { $('live').innerHTML = `<li><div><small>${r && noServer(r.status) ? 'Published routes show here on the live site.' : 'Could not load the published routes.'}</small></div></li>`; return; }
    O.live = r.body.lines || [];
    $('live').innerHTML = O.live.length ? O.live.map((l, i) => `<li><div>${esc(l.name)}<small>${km(l.length_m || 0)} \u00b7 published ${esc((l.permit && l.permit.published) || '')}${l.replaces && l.replaces.length ? ' \u00b7 replaces the estimated route' : ''}</small></div>
      <button data-a="show" data-i="${i}">Show</button><button class="down" data-a="down" data-i="${i}">Take down</button></li>`).join('')
      : '<li><div><small>None yet. Riders see the estimated routes.</small></div></li>';
    $('live').querySelectorAll('button').forEach(b => { b.onclick = () => liveAction(b.dataset.a, O.live[+b.dataset.i]); });
    drawMap();
  }
  async function liveAction(a, l) {
    if (a === 'show') { O.shown = l.id; drawMap(); fit(l.coords); window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
    saveKey();
    if (!O.key) return alert('Type the owner key in step 1 first.');
    if (!confirm('Take down "' + l.name + '"? Riders go back to the estimated route.')) return;
    const r = await api('api/lines/' + encodeURIComponent(l.id), { method: 'DELETE', headers: auth() }).catch(() => null);
    if (!r || !r.ok) return alert((r && r.body.error) || 'Could not take it down. Check the connection.');
    loadLive();
  }
  $('dl').onclick = () => {
    const blob = new Blob([JSON.stringify({ saved: new Date().toISOString(), lines: O.live }, null, 1)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'hamba-nami-permit-routes.json'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };

  /* ---------- map ---------- */
  let map = null, ready = false;
  try {
    map = new maplibregl.Map({ container: 'map', style: CFG.MAP_STYLE_URL || window.HNMapStyle.build(BASE), center: [30.97, -29.89], zoom: 11.3, minZoom: 9, maxZoom: 19,
      maxBounds: CFG.MAP_STYLE_URL ? undefined : [[30.55, -30.25], [31.35, -29.55]], attributionControl: { compact: true } });
    map.on('load', () => {
      ['est', 'live', 'back', 'draft', 'off', 'pts'].forEach(s => map.addSource(s, { type: 'geojson', data: EMPTY }));
      const lay = { 'line-cap': 'round', 'line-join': 'round' };
      map.addLayer({ id: 'est', type: 'line', source: 'est', layout: lay, paint: { 'line-color': '#9aa3b2', 'line-opacity': .3, 'line-width': 3 } });
      map.addLayer({ id: 'live', type: 'line', source: 'live', layout: lay, paint: { 'line-color': '#7fe3bd', 'line-opacity': ['case', ['get', 'shown'], .95, .45], 'line-width': ['case', ['get', 'shown'], 6, 3] } });
      map.addLayer({ id: 'back', type: 'line', source: 'back', layout: lay, paint: { 'line-color': '#7fe3bd', 'line-width': 3.5, 'line-dasharray': [2, 1.4] } });
      map.addLayer({ id: 'draft-case', type: 'line', source: 'draft', layout: lay, paint: { 'line-color': '#06281b', 'line-width': 10 } });
      map.addLayer({ id: 'draft', type: 'line', source: 'draft', layout: lay, paint: { 'line-color': '#22c98a', 'line-width': 6 } });
      map.addLayer({ id: 'off', type: 'line', source: 'off', layout: lay, paint: { 'line-color': '#FFB81C', 'line-width': 6 } });
      map.addLayer({ id: 'pts', type: 'circle', source: 'pts', paint: { 'circle-radius': 8, 'circle-color': ['match', ['get', 'k'], 'from', '#22c98a', 'to', '#DE3831', '#FFB81C'], 'circle-stroke-color': '#fff', 'circle-stroke-width': 2.5 } });
      map.addLayer({ id: 'pts-label', type: 'symbol', source: 'pts', layout: { 'text-field': ['get', 'label'], 'text-font': ['Noto Sans Medium'], 'text-size': 12.5, 'text-offset': [0, 1.3], 'text-anchor': 'top', 'text-max-width': 10 },
        paint: { 'text-color': '#fff', 'text-halo-color': '#0f1318', 'text-halo-width': 1.6 } });
      ready = true; drawMap();
    });
    map.on('click', e => mapTap([e.lngLat.lng, e.lngLat.lat]));
  } catch (e) { map = null; }
  function drawMap() {
    if (!ready) return;
    const set = (id, f) => map.getSource(id).setData(fc(f));
    set('est', O.net ? O.net.lines.map(l => lineF(l.coords)) : []);
    set('live', O.live.map(l => lineF(l.coords, { shown: l.id === O.shown })));
    set('draft', O.res ? [lineF(O.res.coords)] : []);
    set('back', O.back && O.back.ok ? [lineF(O.back.coords)] : []);
    const off = [];                                   // stretches on roads the permit does not list (gold)
    if (O.res) { let run = null; O.res.onList.forEach((on, i) => { if (!on) { if (!run) off.push(run = [O.res.coords[i]]); run.push(O.res.coords[i + 1]); } else run = null; }); }
    set('off', off.map(c => lineF(c)));
    const pts = [];
    if (O.from) pts.push(ptF(O.from.p, { k: 'from', label: O.from.name }));
    if (O.to) pts.push(ptF(O.to.p, { k: 'to', label: O.to.name }));
    O.items.forEach(it => { if (it.kind === 'point') pts.push(ptF(it.p, { k: 'pt', label: it.label })); });
    set('pts', pts);
  }
  function fit(coords) {
    if (!ready) return;
    const c = coords || (O.res ? O.res.coords : [O.from && O.from.p, O.to && O.to.p].filter(Boolean));
    if (!c.length) return;
    const xs = c.map(p => p[0]), ys = c.map(p => p[1]);
    map.fitBounds([[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]], { padding: 40, maxZoom: 15.5, duration: 600 });
  }
  O.map = map; window.ownerState = O;                  // for checks in the browser console
  loadLive();
})();
