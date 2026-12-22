/* The map: our dark style, the taxi network, the chosen route (green), other options (grey, tappable),
   walks (white dashes over a lit street band), ranks and stops, the start/destination chips and your blue dot.
   On the Check routes screen: the line being checked (green) and the ways riders suggested (white dashes), numbered.
   It draws from the state; it never changes the trip itself (taps are passed on through the callbacks). */
import { circle, dist, KX, KY } from '../geo.js';
import { closest } from '../search.js';
import { collection, createMap, EMPTY, lineFeature, pointFeature } from '../shared/mapkit.js';
import { html, icon, setHTML } from '../shared/html.js';
import { COLOR, DISTANCE, TIMING } from './config.js';
import { origin } from './planning.js';
import { S } from './state.js';
import { bubbleLabels, rides, shortName } from './trip.js';

/** @typedef {import('../geo.js').LngLat} LngLat */

/** @type {import('maplibre-gl').Map | null} */
let map = null;
let ready = false;
/** the map's style has loaded (our layers can be added) */
let loaded = false;
/** @type {import('maplibre-gl').Marker | null} */
let youMarker = null;

const callbacks = {
  /** @type {(index: number) => void} */ selectOption: () => {},
  /** @type {(p: LngLat) => void} */ longPress: () => {},
  /** @type {() => void} */ pickMoved: () => {},
  /** @type {() => void} */ userPanned: () => {},
  /** @type {() => void} */ loaded: () => {},
  /** @type {() => { width: number, height: number }} the part of the map not covered by panels, in pixels */
  visibleArea: () => ({ width: innerWidth, height: innerHeight / 2 }),
};

export const getMap = () => map;
export const isMapReady = () => ready;

/**
 * Start the map. Returns false when this phone cannot draw it; search and directions still work.
 * @param {Partial<typeof callbacks>} handlers
 */
export function initMap(handlers) {
  Object.assign(callbacks, handlers);
  try {
    map = createMap('map', { center: [30.9575, -29.9235], zoom: 13, fadeDuration: 120 });
  } catch {
    map = null;
    return false;
  }
  if (matchMedia('(min-width: 900px)').matches) {
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-right');
  }
  map.on('error', e => {
    if (e && e.error && /webgl/i.test(String(e.error.message))) document.body.classList.add('no-map');
  });
  map.on('load', () => {
    loaded = true;
    callbacks.loaded();
  });
  map.on('dragstart', () => callbacks.userPanned());
  map.on('moveend', () => {
    if (S.view === 'pick') callbacks.pickMoved();
  });
  map.on('contextmenu', e => callbacks.longPress([e.lngLat.lng, e.lngLat.lat]));
  watchLongPress(map);
  return true;
}

/** Press and hold (touch) drops a pin, like right-click with a mouse. Panning cancels it. */
function watchLongPress(/** @type {import('maplibre-gl').Map} */ m) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  /** @type {{ x: number, y: number } | null} */
  let start = null;
  const cancel = () => {
    clearTimeout(timer);
    timer = undefined;
    start = null;
  };
  m.on('touchstart', e => {
    cancel();
    if (e.originalEvent.touches.length !== 1) return;
    const at = e.lngLat;
    start = { x: e.point.x, y: e.point.y };
    timer = setTimeout(() => {
      cancel();
      callbacks.longPress([at.lng, at.lat]);
    }, TIMING.longPressMs);
  });
  m.on('touchmove', e => {
    if (start && Math.hypot(e.point.x - start.x, e.point.y - start.y) > DISTANCE.longPressMovePx) cancel();
  });
  for (const ev of /** @type {const} */ (['touchend', 'touchcancel', 'dragstart', 'zoomstart'])) m.on(ev, cancel);
}

/** A white arrow drawn along routes and walks to show the direction. */
function chevron() {
  const c = document.createElement('canvas');
  c.width = c.height = 40;
  const x = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d'));
  x.strokeStyle = '#fff';
  x.lineWidth = 6;
  x.lineCap = 'round';
  x.lineJoin = 'round';
  x.beginPath();
  x.moveTo(14, 9);
  x.lineTo(26, 20);
  x.lineTo(14, 31);
  x.stroke();
  return x.getImageData(0, 0, 40, 40);
}

/** Line width that grows with zoom. */
const widthByZoom = (/** @type {number} */ at10, /** @type {number} */ at16) =>
  /** @type {any} */ (['interpolate', ['exponential', 1.5], ['zoom'], 10, at10, 16, at16]);

/**
 * Add our layers once both the map and the taxi data are ready. Safe to call more than once.
 * @param {import('../planner.js').Network} net
 */
export function addOverlays(net) {
  if (!map || ready || !loaded) return false;
  const m = map;
  const firstLabel = (m.getStyle().layers.find(l => l.type === 'symbol') || {}).id;
  m.addImage('chev', chevron(), { pixelRatio: 2 });
  for (const id of ['net', 'alt', 'route', 'walk', 'acc', 'ranks', 'stops', 'rv-ways', 'rv-num'])
    m.addSource(id, { type: 'geojson', data: EMPTY });
  const round = /** @type {const} */ ({ 'line-cap': 'round', 'line-join': 'round' });
  /** @type {(layer: any, before?: string) => void} */
  const add = (layer, before) => {
    m.addLayer(layer, before);
  };
  add(
    {
      id: 'net-line',
      type: 'line',
      source: 'net',
      layout: round,
      paint: { 'line-color': COLOR.network, 'line-opacity': 0.45, 'line-width': widthByZoom(2, 6) },
    },
    firstLabel,
  );
  add(
    { id: 'acc-fill', type: 'fill', source: 'acc', paint: { 'fill-color': COLOR.you, 'fill-opacity': 0.12 } },
    firstLabel,
  );
  add(
    {
      id: 'alt-line',
      type: 'line',
      source: 'alt',
      layout: round,
      paint: { 'line-color': COLOR.alt, 'line-opacity': 0.6, 'line-width': widthByZoom(4, 10) },
    },
    firstLabel,
  );
  add(
    {
      id: 'route-case',
      type: 'line',
      source: 'route',
      layout: round,
      paint: { 'line-color': COLOR.routeCase, 'line-width': widthByZoom(8, 17) },
    },
    firstLabel,
  );
  add(
    {
      id: 'route-line',
      type: 'line',
      source: 'route',
      layout: round,
      paint: { 'line-color': COLOR.route, 'line-width': widthByZoom(5, 11) },
    },
    firstLabel,
  );
  // walking: the streets you walk along light up (under the taxi route and street names), white dashes on top
  const streetWidth = ['interpolate', ['exponential', 1.6], ['zoom'], 12, 2.5, 14, 4.5, 16, 8, 18, 15];
  add(
    {
      id: 'walk-case',
      type: 'line',
      source: 'walk',
      layout: round,
      paint: { 'line-color': COLOR.walkBand, 'line-width': streetWidth },
    },
    'route-case',
  );
  // ways riders suggested for the line being checked: white dashes on a dark edge, under the line itself
  add(
    {
      id: 'rv-ways-case',
      type: 'line',
      source: 'rv-ways',
      layout: round,
      paint: { 'line-color': COLOR.halo, 'line-opacity': 0.8, 'line-width': widthByZoom(5, 10) },
    },
    'route-case',
  );
  add(
    {
      id: 'rv-ways-line',
      type: 'line',
      source: 'rv-ways',
      layout: { 'line-join': 'round' },
      paint: { 'line-color': '#fff', 'line-width': widthByZoom(2.5, 5), 'line-dasharray': [2, 1.6] },
    },
    'route-case',
  );
  add({
    id: 'walk-line',
    type: 'line',
    source: 'walk',
    layout: { 'line-join': 'round' },
    paint: { 'line-color': '#fff', 'line-width': widthByZoom(2.2, 3.6), 'line-dasharray': [1.3, 1.5] },
  });
  add({
    id: 'route-arrows',
    type: 'symbol',
    source: 'route',
    minzoom: 12,
    layout: {
      'symbol-placement': 'line',
      'symbol-spacing': 70,
      'icon-image': 'chev',
      'icon-size': widthByZoom(0.5, 0.8),
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
      'icon-rotation-alignment': 'map',
    },
    paint: { 'icon-opacity': 0.9 },
  });
  add({
    id: 'walk-arrows',
    type: 'symbol',
    source: 'walk',
    minzoom: 13,
    layout: {
      'symbol-placement': 'line',
      'symbol-spacing': 60,
      'icon-image': 'chev',
      'icon-size': 0.55,
      'icon-allow-overlap': true,
      'icon-rotation-alignment': 'map',
    },
  });
  add({
    id: 'rank-dot',
    type: 'circle',
    source: 'ranks',
    minzoom: 11,
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 11, 3, 16, 6],
      'circle-color': COLOR.halo,
      'circle-stroke-color': COLOR.rank,
      'circle-stroke-width': 2.5,
    },
  });
  add({
    id: 'rank-label',
    type: 'symbol',
    source: 'ranks',
    minzoom: 13.5,
    layout: {
      'text-field': ['get', 'name'],
      'text-font': ['Noto Sans Medium'],
      'text-size': 11.5,
      'text-anchor': 'top',
      'text-offset': [0, 0.7],
      'text-max-width': 9,
      'text-optional': true,
    },
    paint: { 'text-color': COLOR.rankText, 'text-halo-color': COLOR.halo, 'text-halo-width': 1.5 },
  });
  // the number of each way (1 is the line being checked), as in the panel: "Way 2: this one"
  add({
    id: 'rv-num-dot',
    type: 'circle',
    source: 'rv-num',
    paint: {
      'circle-radius': 12,
      'circle-color': ['match', ['get', 'kind'], 'line', COLOR.route, '#fff'],
      'circle-stroke-color': COLOR.halo,
      'circle-stroke-width': 2,
    },
  });
  add({
    id: 'rv-num-text',
    type: 'symbol',
    source: 'rv-num',
    layout: {
      'text-field': ['get', 'n'],
      'text-font': ['Noto Sans Medium'],
      'text-size': 14,
      'text-allow-overlap': true,
      'text-ignore-placement': true,
    },
    paint: { 'text-color': COLOR.halo },
  });
  add({
    id: 'stop-dot',
    type: 'circle',
    source: 'stops',
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 4, 16, 8],
      'circle-color': COLOR.halo,
      'circle-stroke-color': ['match', ['get', 'kind'], 'hub', COLOR.route, COLOR.alt],
      'circle-stroke-width': 3,
    },
  });
  add({
    id: 'stop-label',
    type: 'symbol',
    source: 'stops',
    minzoom: 11,
    layout: {
      'text-field': ['get', 'label'],
      'text-font': ['Noto Sans Medium'],
      'text-size': 12,
      'text-anchor': 'top',
      'text-offset': [0, 0.9],
      'text-max-width': 10,
    },
    paint: { 'text-color': '#e6f6ef', 'text-halo-color': COLOR.halo, 'text-halo-width': 1.6 },
  });
  setData(
    'net',
    net.lines.map(l => lineFeature(l.coords, { id: l.id })),
  );
  setData(
    'ranks',
    net.ranks.map(r => pointFeature([r.lon, r.lat], { name: r.name })),
  );
  setData(
    'stops',
    net.stops.map(s =>
      pointFeature([s.lon, s.lat], {
        kind: s.kind,
        label: s.kind === 'hub' ? shortName(s.name) : `${shortName(s.name)} (estimated)`,
      }),
    ),
  );
  m.on('click', 'alt-line', e => {
    const i = e.features && e.features[0] && e.features[0].properties.i;
    if (i != null) callbacks.selectOption(Number(i));
  });
  m.on('mouseenter', 'alt-line', () => (m.getCanvas().style.cursor = 'pointer'));
  m.on('mouseleave', 'alt-line', () => (m.getCanvas().style.cursor = ''));
  ready = true;
  return true;
}

/** @param {string} id @param {GeoJSON.Feature[]} features */
function setData(id, features) {
  const src = /** @type {import('maplibre-gl').GeoJSONSource | undefined} */ (map && map.getSource(id));
  if (src) src.setData(collection(features));
}

/* ---------- markers: reused between redraws, re-made only when what they show changes ---------- */

/** @type {Map<string, import('maplibre-gl').Marker>} */
const markers = new Map();

/**
 * @typedef {object} MarkerSpec
 * @property {string} key changes when the marker must be re-made
 * @property {LngLat} p
 * @property {'center' | 'bottom' | 'left' | 'right'} [anchor]
 * @property {() => HTMLElement} make
 */

/** @param {MarkerSpec[]} specs */
function syncMarkers(specs) {
  if (!map) return;
  const keep = new Set(specs.map(s => s.key));
  for (const [key, mk] of markers) {
    if (!keep.has(key)) {
      mk.remove();
      markers.delete(key);
    }
  }
  for (const s of specs) {
    if (markers.has(s.key)) continue;
    const el = s.make();
    // the map's markers repeat what the panel says in words: hide them from screen readers and the Tab key
    el.setAttribute('aria-hidden', 'true');
    el.setAttribute('role', 'presentation');
    el.setAttribute('aria-label', '');
    markers.set(s.key, new maplibregl.Marker({ element: el, anchor: s.anchor || 'center' }).setLngLat(s.p).addTo(map));
  }
}

/** @param {'start' | 'dest'} kind @param {string} iconId @param {string} text */
function chip(kind, iconId, text) {
  const d = document.createElement('div');
  d.className = 'chipwrap';
  setHTML(d, html`<div class="chip ${kind}">${icon(iconId)}<span>${text}</span></div><div class="tail"></div>`);
  return d;
}

/** @param {string} cls */
function dot(cls) {
  const d = document.createElement('div');
  d.className = 'mk ' + cls;
  return d;
}

/** @param {LngLat} p */
const keyOf = p => p[0].toFixed(5) + ',' + p[1].toFixed(5);

/** Name of a real rank (hub) by stop id, or ''. Pick-up points are estimates, so they are never named as places. */
export function rankName(/** @type {string | null | undefined} */ id) {
  const s = id && S.net ? S.net.stops.find(x => x.id === id) : null;
  return s && s.kind === 'hub' ? shortName(s.name) : '';
}

/* ---------- the Check routes screen ---------- */

/**
 * The line being checked and the ways riders suggested for it, set by views/review.js.
 * @typedef {{ line: LngLat[], ways: LngLat[][] }} ReviewShapes
 */
/** @type {ReviewShapes | null} */
let reviewShapes = null;

/**
 * Show a line being checked and the ways riders suggested for it (numbered from 2: the line itself is way 1),
 * or nothing (null). Drawn on the next redraw, only while the Check routes screen shows.
 * @param {ReviewShapes | null} shapes
 */
export function showReviewLine(shapes) {
  reviewShapes = shapes;
}

/**
 * The point a share t (0 to 1) of the way along a path: where a way's number stands.
 * @param {LngLat[]} path
 * @param {number} t
 * @returns {LngLat}
 */
function pointAlong(path, t) {
  let total = 0;
  for (let i = 1; i < path.length; i++) total += dist(path[i - 1], path[i]);
  let left = total * t;
  for (let i = 1; i < path.length; i++) {
    const step = dist(path[i - 1], path[i]);
    if (step >= left && step > 0) {
      const k = left / step;
      return [path[i - 1][0] + (path[i][0] - path[i - 1][0]) * k, path[i - 1][1] + (path[i][1] - path[i - 1][1]) * k];
    }
    left -= step;
  }
  return path[path.length - 1];
}

/** What the review layers show now: they are sent to the map again only when it changes. */
/** @type {ReviewShapes | null} */
let drawnReview = null;

/** The review layers: the suggested ways and every way's number (empty on other screens). */
function drawReview(/** @type {ReviewShapes | null} */ shapes) {
  if (shapes === drawnReview) return;
  drawnReview = shapes;
  setData('rv-ways', shapes ? shapes.ways.map(w => lineFeature(w)) : []);
  // numbers stand at different points along each way, so ways that share a road do not hide each other's number
  const numbers = shapes
    ? [
        pointFeature(pointAlong(shapes.line, 0.2), { n: '1', kind: 'line' }),
        ...shapes.ways.map((w, i) =>
          pointFeature(pointAlong(w, Math.min(0.85, 0.35 + 0.12 * i)), { n: String(i + 2) }),
        ),
      ]
    : [];
  setData('rv-num', numbers);
}

/* ---------- drawing the trip ---------- */

/** Redraw the overlays for the current screen and trip. */
export function drawOverlays() {
  if (!ready) return;
  const checking = S.view === 'review' && reviewShapes && reviewShapes.line.length > 1 ? reviewShapes : null;
  drawReview(checking);
  if (S.view === 'review') {
    // the list of lines to check shows the whole network; one line being checked stands out from it
    map && map.setPaintProperty('net-line', 'line-opacity', checking ? 0.14 : 0.5);
    setData('alt', []);
    setData('walk', []);
    setData('route', checking ? [lineFeature(checking.line)] : []);
    syncMarkers([]);
    return;
  }
  const O = origin();
  /** @type {MarkerSpec[]} */
  const specs = [];
  if (O && O.kind !== 'gps')
    specs.push({
      key: 'start:' + O.name + keyOf(O.p),
      p: O.p,
      anchor: 'bottom',
      make: () => chip('start', 'pin', shortName(O.name)),
    });
  map && map.setPaintProperty('net-line', 'line-opacity', ['home', 'pick', 'search'].includes(S.view) ? 0.5 : 0.14);

  if (S.view === 'home' || S.view === 'search' || S.view === 'pick') {
    setData('alt', []);
    setData('walk', []);
    const focus = S.home.focusLine && S.graph && S.graph.byId[S.home.focusLine];
    setData('route', focus && S.view === 'home' ? [lineFeature(focus.coords)] : []);
    syncMarkers(specs);
    return;
  }

  const sel = S.opts[S.sel];
  /** @type {GeoJSON.Feature[]} */
  const alt = [];
  /** @type {GeoJSON.Feature[]} */
  const route = [];
  /** @type {GeoJSON.Feature[]} */
  const walk = [];
  if (S.view === 'preview')
    S.opts.forEach((o, i) => i !== S.sel && rides(o).forEach(l => alt.push(lineFeature(l.geom, { i }))));
  if (sel)
    for (const leg of sel.legs) (leg.t === 'walk' ? walk : route).push(lineFeature(leg.geom || [leg.from, leg.to]));
  setData('alt', alt);
  setData('route', route);
  setData('walk', walk);

  if (S.to)
    specs.push({
      key: 'dest:' + S.to.name + keyOf(S.to.p),
      p: S.to.p,
      anchor: 'bottom',
      make: () => chip('dest', 'flag', shortName(S.to.name)),
    });
  if (sel) {
    const r = rides(sel);
    if (r[0]) specs.push({ key: 'on:' + keyOf(r[0].from), p: r[0].from, make: () => dot('on') });
    r.slice(1).forEach(l => specs.push({ key: 'chg:' + keyOf(l.from), p: l.from, make: () => dot('chg') }));
  }
  if (S.view === 'preview' && S.opts.length > 1) {
    const labels = bubbleLabels(S.opts, rankName);
    // the start and destination name tags are in the way too
    const tags = [S.to && S.to.p, O && O.p].filter(Boolean);
    const points = placeBubbles(S.opts, S.sel, callbacks.visibleArea(), /** @type {LngLat[]} */ (tags));
    S.opts.forEach((o, i) => {
      const { p, anchor } = points[i];
      const { main, detail } = labels[i];
      const selected = i === S.sel;
      specs.push({
        key: `bubble:${i}:${selected}:${main}:${detail}:${anchor}:${keyOf(p)}`,
        p,
        anchor,
        make: () => {
          const el = document.createElement('div');
          el.className = 'bubble' + (selected ? ' sel' : '');
          setHTML(
            el,
            html`<span>${main}${i === 0 ? html`<em>Best</em>` : ''}</span>${detail ? html`<small>${detail}</small>` : ''}`,
          );
          // a pointer shortcut: the same choice is a real button in the panel
          el.addEventListener('click', ev => {
            ev.stopPropagation();
            callbacks.selectOption(i);
          });
          return el;
        },
      });
    });
  }
  syncMarkers(specs);
}

/** A bubble's size on screen (pixels), with a little room around it. */
const BUBBLE = { width: 170, height: 46 };

/**
 * Where each option's bubble sits: on its own taxi ride, away from the other routes, and not on top of another
 * bubble once the map shows the whole trip. Works in metres, scaled the way the map will show the trip.
 * @param {import('../planner.js').Option[]} opts
 * @param {number} selected
 * @param {{ width: number, height: number }} area the part of the map you can see, in pixels
 * @param {LngLat[]} tags points with a name tag standing above them (start, destination)
 * @returns {Array<{ p: LngLat, anchor: 'center' | 'left' | 'right' }>}
 */
function placeBubbles(opts, selected, area, tags) {
  /** @param {import('../planner.js').Option} o */
  const path = o => {
    const r = rides(o).flatMap(l => l.geom);
    return r.length ? r : o.legs.flatMap(l => l.geom || [l.from, l.to]);
  };
  const paths = opts.map(path);
  // metres to pixels, as the map will be framed (all routes fit the visible area)
  const all = paths.flat();
  const xs = all.map(p => p[0] * KX);
  const ys = all.map(p => p[1] * KY);
  const minX = Math.min(...xs);
  const spanX = Math.max(1, Math.max(...xs) - minX);
  const spanY = Math.max(1, Math.max(...ys) - Math.min(...ys));
  const scale = Math.min(area.width / spanX, area.height / spanY); // pixels per metre
  /** @type {LngLat[]} the middles of what is already on the map: name tags first (they stand ~20 px above) */
  const placed = [];
  /** @type {Array<{ p: LngLat, anchor: 'center' | 'left' | 'right' }>} */
  const out = new Array(opts.length);
  // near the left or right edge, a bubble grows inward instead of past the edge
  const halfWidth = BUBBLE.width / 2 / (spanX * scale); // half a bubble, as a share of the trip's width
  /** @param {LngLat} p */
  const anchorAt = p => {
    const u = (p[0] * KX - minX) / spanX;
    return u < halfWidth ? 'left' : u > 1 - halfWidth ? 'right' : 'center';
  };
  /** the bubble's middle on screen, in metres (moved inward when it grows to one side) */
  const middleOf = (/** @type {LngLat} */ p) => {
    const a = anchorAt(p);
    const shift = a === 'left' ? BUBBLE.width / 2 / scale / KX : a === 'right' ? -BUBBLE.width / 2 / scale / KX : 0;
    return /** @type {LngLat} */ ([p[0] + shift, p[1]]);
  };
  for (const t of tags) placed.push([t[0], t[1] + 20 / scale / KY]);
  const order = [selected, ...opts.map((_, i) => i).filter(i => i !== selected)];
  for (const i of order) {
    const g = paths[i];
    const others = paths.filter((_, j) => j !== i).flat();
    let best = g[Math.floor(g.length * 0.45)] || g[0];
    let bestScore = -Infinity;
    const step = Math.max(1, Math.floor(g.length / 40));
    for (let k = Math.floor(g.length * 0.1); k < Math.ceil(g.length * 0.9); k += step) {
      const p = g[k];
      // how clearly the bubble points at this route: distance to the other routes, in pixels
      let road = Infinity;
      for (let j = 0; j < others.length; j += 2) road = Math.min(road, dist(p, others[j]) * scale);
      // how far from the bubbles already placed, in bubble sizes (1 = just touching)
      let gap = Infinity;
      const c = middleOf(p);
      for (const q of placed) {
        const dx = (Math.abs(c[0] - q[0]) * KX * scale) / BUBBLE.width;
        const dy = (Math.abs(c[1] - q[1]) * KY * scale) / BUBBLE.height;
        gap = Math.min(gap, Math.max(dx, dy));
      }
      // first: no overlap; then: away from the other routes; a small pull toward the middle of the ride
      const middle = 1 - Math.abs(k / g.length - 0.5);
      const score = Math.min(gap, 1.2) * 100 + Math.min(road, 60) + middle * 10;
      if (score > bestScore) {
        bestScore = score;
        best = p;
      }
    }
    out[i] = { p: best, anchor: anchorAt(best) };
    placed.push(middleOf(best));
  }
  return out;
}

/* ---------- you ---------- */

/** Draw (or move) your blue dot, its direction and the accuracy halo. */
export function drawYou() {
  if (!map || !S.here) return;
  if (!youMarker) {
    const el = document.createElement('div');
    el.className = 'me';
    el.setAttribute('aria-hidden', 'true');
    el.setAttribute('role', 'presentation');
    el.setAttribute('aria-label', '');
    setHTML(el, html`<i></i>`);
    youMarker = new maplibregl.Marker({ element: el, rotationAlignment: 'map' }).setLngLat(S.here.p).addTo(map);
  }
  youMarker.setLngLat(S.here.p);
  const el = youMarker.getElement();
  el.classList.toggle('hd', S.here.heading != null);
  el.style.setProperty('--hd', (S.here.heading || 0) + 'deg');
  if (ready)
    setData('acc', [
      {
        type: 'Feature',
        geometry: { type: 'Polygon', coordinates: [circle(S.here.p, Math.min(S.here.acc, DISTANCE.maxHalo))] },
        properties: {},
      },
    ]);
}

/* ---------- names of places under the map's centre (choose on map) ---------- */

const ROAD_LAYERS = ['road-street', 'road-minor', 'road-major', 'road-highway', 'road-service'];

/**
 * The street and suburb at a point, from the map's own street names and the place search.
 * @param {LngLat} p
 */
export function placeName(p) {
  let road = '';
  let area = '';
  if (ready && map) {
    const m = map;
    const pt = m.project(p);
    const layers = ROAD_LAYERS.filter(id => m.getLayer(id));
    const f = m
      .queryRenderedFeatures(
        [
          [pt.x - 22, pt.y - 22],
          [pt.x + 22, pt.y + 22],
        ],
        { layers },
      )
      .find(x => x.properties.name);
    if (f) road = String(f.properties.name);
  }
  if (S.places) {
    const a = closest(S.places, p, 's', 4000);
    if (a) area = a.name;
    if (!road) {
      const t = closest(S.places, p, 't', 150);
      if (t) road = t.name;
    }
  }
  return { road, area };
}
