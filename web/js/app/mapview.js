/* The map: our dark style, the taxi network, the chosen route (green), other options (grey, tappable),
   walks (white dashes over a lit street band), ranks and stops, the start/destination chips and your blue dot.
   On the Check routes screen: the line being checked (green) and the ways riders suggested (white dashes), numbered.
   It draws from the state; it never changes the trip itself (taps are passed on through the callbacks). */
import { circle, dist, KX } from '../geo.js';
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
  /** @type {() => VisibleArea} the part of the map not covered by panels, in pixels */
  visibleArea: () => ({
    aim: null,
    roomLeft: 0,
    roomRight: innerWidth,
    roomTop: 0,
    roomBottom: innerHeight / 2,
    avoid: [],
  }),
};

/**
 * @typedef {object} VisibleArea where the map's labels may go, in pixels (camera.js visibleArea)
 * @property {{ center: LngLat, zoom: number } | null} aim where the camera is going while it moves to show a trip
 * @property {number} roomLeft name tags and bubbles stay between roomLeft and roomRight (beside the panel)
 * @property {number} roomRight
 * @property {number} roomTop and between roomTop and roomBottom (under the header, above the panel)
 * @property {number} roomBottom
 * @property {Array<{ left: number, top: number, right: number, bottom: number }>} avoid controls over the map (round
 *   buttons, the map credit) that name tags and bubbles keep clear of
 */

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
    // the route preview's labels were placed for where the camera was going: place them again where it is (the same,
    // unless it was stopped on the way or moved by hand), so they stay in the part of the map you can see
    if (S.view === 'preview') drawOverlays();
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
 * @property {number} [shift] pixels a bubble, or a name tag's words (not its tail), move sideways off the point
 * @property {number} [lift] pixels the marker moves down (a bubble or name tag below its point; negative: above)
 * @property {'' | 'up' | 'down'} [side] where a bubble or name tag stands: on its point (''), above it with its tail
 *   pointing down ('up'), or below it with its tail pointing up ('down')
 * @property {number} [reach] pixels a bubble stands farther off its point than its tail, joined to it by a line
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
    let mk = markers.get(s.key);
    if (!mk) {
      const el = s.make();
      // the map's markers repeat what the panel says in words: hide them from screen readers and the Tab key
      el.setAttribute('aria-hidden', 'true');
      el.setAttribute('role', 'presentation');
      el.setAttribute('aria-label', '');
      mk = new maplibregl.Marker({ element: el, anchor: s.anchor || 'center' }).setLngLat(s.p).addTo(map);
      markers.set(s.key, mk);
    }
    const at = mk.getLngLat();
    if (at.lng !== s.p[0] || at.lat !== s.p[1]) mk.setLngLat(s.p);
    // a name tag's words move (its tail stays on the point); a bubble moves as a whole, its tail turned back to the point
    const el = mk.getElement();
    const words = /** @type {HTMLElement | null} */ (el.querySelector('.chip'));
    const shift = s.shift || 0;
    if (words) words.style.setProperty('--shift', `${shift}px`);
    else {
      el.style.setProperty('--tail', `${-shift}px`);
      el.style.setProperty('--reach', `${s.reach || 0}px`);
    }
    if (s.side) el.dataset.side = s.side;
    else delete el.dataset.side;
    const offset = mk.getOffset();
    const want = { x: words ? 0 : shift, y: s.lift || 0 };
    if (offset.x !== want.x || offset.y !== want.y) mk.setOffset([want.x, want.y]);
  }
}

/**
 * How big a marker is on screen: its element on the map, or the one it will get (made now and kept for it). A name
 * tag is measured without its tail.
 * @param {MarkerSpec} spec
 */
function sizeOf(spec) {
  const mk = markers.get(spec.key);
  let el = mk && mk.getElement();
  if (!el) {
    const made = spec.make();
    spec.make = () => made;
    el = made;
  }
  const loose = !el.isConnected && map;
  if (loose) {
    el.style.position = 'absolute';
    el.style.visibility = 'hidden';
    map.getContainer().append(el);
  }
  const box = /** @type {HTMLElement} */ (el.querySelector('.chip') || el);
  const size = { width: box.offsetWidth, height: box.offsetHeight };
  if (loose) {
    el.remove();
    el.style.position = '';
    el.style.visibility = '';
  }
  return size;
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

/** @type {LngLat[] | null} a taxi route being recorded (views/record.js), drawn while that screen shows */
let recordedLine = null;

/** Show the taxi route being recorded so far (null: none). Drawn on the next redraw. */
export function showRecordedLine(/** @type {LngLat[] | null} */ pts) {
  recordedLine = pts;
}

/** @type {import('maplibre-gl').LngLatBounds | null} the map's usual limits while it may go anywhere */
let usualBounds = null;

/**
 * Let the map go anywhere in South Africa (a taxi route recorded in Johannesburg: there are no street tiles there, so
 * the line shows on the plain background), or keep it to the area our own map covers again (false).
 */
export function letMapRoam(/** @type {boolean} */ roam) {
  if (!map) return;
  if (roam && !usualBounds) {
    usualBounds = map.getMaxBounds();
    if (usualBounds) map.setMaxBounds(null);
  } else if (!roam && usualBounds) {
    map.setMaxBounds(usualBounds);
    usualBounds = null;
  }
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
  if (S.view === 'record') {
    // only the road recorded so far, in the route colour, over the faint network
    map && map.setPaintProperty('net-line', 'line-opacity', 0.14);
    setData('alt', []);
    setData('walk', []);
    setData('route', recordedLine && recordedLine.length > 1 ? [lineFeature(recordedLine)] : []);
    syncMarkers([]);
    return;
  }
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
  /** the start and destination name tags (null: none on this screen) */
  let startTag = /** @type {MarkerSpec | null} */ (null);
  let destTag = /** @type {MarkerSpec | null} */ (null);
  if (O && O.kind !== 'gps') {
    startTag = {
      key: 'start:' + O.name + keyOf(O.p),
      p: O.p,
      anchor: 'bottom',
      make: () => chip('start', 'pin', shortName(O.name)),
    };
    specs.push(startTag);
  }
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

  if (S.to) {
    const to = S.to;
    destTag = {
      key: 'dest:' + to.name + keyOf(to.p),
      p: to.p,
      anchor: 'bottom',
      make: () => chip('dest', 'flag', shortName(to.name)),
    };
    specs.push(destTag);
  }
  if (sel) {
    const r = rides(sel);
    if (r[0]) specs.push({ key: 'on:' + keyOf(r[0].from), p: r[0].from, make: () => dot('on') });
    r.slice(1).forEach(l => specs.push({ key: 'chg:' + keyOf(l.from), p: l.from, make: () => dot('chg') }));
  }
  // The route preview shows the whole trip (camera.js fitTrip): its name tags and bubbles stay in the part of the
  // map you can see, beside the panel and not under it, clear of the round buttons and the map credit, and clear of
  // the dots that mark you, where to stand and where to change.
  const frame = S.view === 'preview' && S.opts.length && map ? framing(map, callbacks.visibleArea()) : null;
  /** @type {PlacedTag[]} */
  const placed = [];
  /** points along the routes on screen, which labels should not hide */
  let samples = null;
  if (frame) {
    if (S.here) placed.push(markAt(frame, S.here.p, 30));
    for (const s of specs) if (s.key.startsWith('on:') || s.key.startsWith('chg:')) placed.push(markAt(frame, s.p, 30));
    samples = routeSamples(S.opts, frame);
    for (const tag of [destTag, startTag]) if (tag) placed.push(...placeTag(tag, sizeOf(tag), frame, placed, samples));
  }
  if (frame && samples && S.opts.length > 1) {
    const labels = bubbleLabels(S.opts, rankName);
    /** @type {MarkerSpec[]} */
    const bubbles = S.opts.map((o, i) => {
      const { main, detail } = labels[i];
      const selected = i === S.sel;
      return {
        key: `bubble:${i}:${selected}:${main}:${detail}`, // the same bubble moves when it is placed elsewhere
        p: o.legs[0].from, // placed below, once its size is known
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
      };
    });
    const places = placeBubbles(S.opts, S.sel, frame, placed, bubbles.map(sizeOf), samples);
    bubbles.forEach((b, i) => {
      const at = places[i];
      if (!at) return; // no room for it on this screen without covering something
      Object.assign(b, at);
      specs.push(b);
    });
  }
  syncMarkers(specs);
}

/** The tail of a name tag or a bubble: how far its words stand off its point (pixels). */
const TAIL = 7;
/** The least room kept between two bubbles, or a bubble and a name tag or a dot (pixels). */
const BUBBLE_GAP = { x: 10, y: 8 };
/** Only boxes that really overlap. */
const NO_GAP = { x: 0, y: 0 };

/** @typedef {{ x: number, y: number, width: number, height: number }} PlacedTag a box on screen, by its middle */
/** @typedef {ReturnType<typeof framing>} Frame */
/** @typedef {{ p: LngLat, shift: number, lift: number, side: '' | 'up' | 'down', reach: number }} BubblePlace */
/** How much farther than its tail a bubble may stand off its route, on a line, to keep clear of the routes (pixels). */
const REACHES = [0, 14, 28, 48];
/** How many route points (6 px apart) the bubble of a way not chosen may hide; with more it is left off. */
const HIDE_AT_MOST = 6;
/** Where a bubble may stand: above or below its point (as far off as REACHES), or on it. */
const SIDES = /** @type {Array<['' | 'up' | 'down', number]>} */ ([
  ...REACHES.flatMap(r => [
    ['up', r],
    ['down', r],
  ]),
  ['', 0],
]);

/** A dot on the map (you, where to stand, where to change) as a box this many pixels across. */
const markAt = (/** @type {Frame} */ frame, /** @type {LngLat} */ p, /** @type {number} */ size) => {
  const [x, y] = frame.at(p);
  return { x, y, width: size, height: size };
};

/** How much two boxes overlap, as a share of the first one's area (0: not at all), with a gap kept around b. */
function overlap(/** @type {PlacedTag} */ a, /** @type {PlacedTag} */ b, gap = BUBBLE_GAP) {
  const w =
    Math.min(a.x + a.width / 2, b.x + b.width / 2 + gap.x) - Math.max(a.x - a.width / 2, b.x - b.width / 2 - gap.x);
  const h =
    Math.min(a.y + a.height / 2, b.y + b.height / 2 + gap.y) - Math.max(a.y - a.height / 2, b.y - b.height / 2 - gap.y);
  return w > 0 && h > 0 ? (w * h) / Math.max(1, a.width * a.height) : 0;
}

/** Sideways places to try for a box over its point: where the room puts it, centred, and toward either end. */
function shiftsToTry(/** @type {number} */ fit, /** @type {number} */ width) {
  const most = Math.max(0, width / 2 - 14); // it still stands over its point (its tail stays under it)
  return [...new Set([fit, 0, -most, most, -most / 2, most / 2].map(Math.round))];
}

/**
 * How the map shows the trip, in pixels: where the camera is going while it moves to show it (camera.js fitTo, so the
 * labels are in place when it arrives), else where it is. at() says where a point is on screen; shift() how far a box
 * standing over a screen point moves sideways to stay in the room for labels and clear of the controls beside it
 * (never so far that it leaves its point); clash() how much of a box is outside that room or over a control.
 * @param {import('maplibre-gl').Map} m
 * @param {VisibleArea} area
 */
function framing(m, area) {
  /** @type {(p: LngLat) => [number, number]} */
  let at = p => {
    const q = m.project(p);
    return [q.x, q.y];
  };
  let zoom = m.getZoom();
  if (area.aim && m.isMoving()) {
    // the map's own projection (Web Mercator): the whole world is 512 * 2^zoom pixels across
    const world = 512 * 2 ** area.aim.zoom;
    const merc = (/** @type {LngLat} */ p) => [
      ((p[0] + 180) / 360) * world,
      (0.5 - Math.log(Math.tan(Math.PI / 4 + (p[1] * Math.PI) / 360)) / (2 * Math.PI)) * world,
    ];
    const [cx, cy] = merc(area.aim.center);
    const box = m.getContainer();
    at = p => {
      const [x, y] = merc(p);
      return [box.clientWidth / 2 + x - cx, box.clientHeight / 2 + y - cy];
    };
    zoom = area.aim.zoom;
  }
  /** @param {PlacedTag} b */
  const outside = b =>
    Math.max(0, area.roomLeft - (b.x - b.width / 2)) +
    Math.max(0, b.x + b.width / 2 - area.roomRight) +
    Math.max(0, area.roomTop - (b.y - b.height / 2)) +
    Math.max(0, b.y + b.height / 2 - area.roomBottom);
  return {
    /** pixels per metre around Durban */
    scale: (512 * 2 ** zoom) / (360 * KX),
    at,
    /**
     * @param {number} x the point it stands over
     * @param {number} y the middle of the box, up or down
     * @param {number} width
     * @param {number} height
     */
    shift(x, y, width, height) {
      let lo = area.roomLeft + width / 2;
      let hi = area.roomRight - width / 2;
      for (const c of area.avoid) {
        if (c.bottom <= y - height / 2 || c.top >= y + height / 2) continue; // not beside it
        if ((c.left + c.right) / 2 >= x) hi = Math.min(hi, c.left - width / 2);
        else lo = Math.max(lo, c.right + width / 2);
      }
      const middle = lo > hi ? (lo + hi) / 2 : Math.min(Math.max(x, lo), hi);
      const most = Math.max(0, width / 2 - 14);
      return Math.round(Math.max(-most, Math.min(most, middle - x)));
    },
    /** @param {PlacedTag} b @returns {number} 0: all of it is in the room for labels and clear of the controls */
    clash(b) {
      let share = outside(b) / Math.max(1, Math.min(b.width, b.height));
      for (const c of area.avoid) {
        const box = {
          x: (c.left + c.right) / 2,
          y: (c.top + c.bottom) / 2,
          width: c.right - c.left,
          height: c.bottom - c.top,
        };
        share += overlap(b, box, NO_GAP);
      }
      return share;
    },
  };
}

/**
 * Where a name tag (start or destination) stands: above its point on its tail, its words moved sideways to stay on
 * the screen and clear of the buttons (toward the end where there is room: near the right edge they stand to the left
 * of the tail); below its point (the tail pointing up) when there is no room above.
 * Sets the tag's shift, lift and side, and returns the boxes it takes up on screen: its words, and its point.
 * @param {MarkerSpec} tag
 * @param {{ width: number, height: number }} size its words
 * @param {Frame} frame
 * @param {PlacedTag[]} placed what is on the map already
 * @param {Array<[number, number]>} samples points along the routes on screen (routeSamples)
 * @returns {PlacedTag[]}
 */
function placeTag(tag, size, frame, placed, samples) {
  const [x, y] = frame.at(tag.p);
  /** @type {{ cost: number, box: PlacedTag, shift: number, below: boolean } | null} */
  let best = null;
  for (const below of [false, true]) {
    const middle = below ? y + TAIL + size.height / 2 : y - TAIL - size.height / 2;
    for (const shift of shiftsToTry(frame.shift(x, middle, size.width, size.height), size.width)) {
      const box = { x: x + shift, y: middle, ...size };
      // on the screen and clear of the buttons first; then clear of the dots, and of the routes where it can be;
      // above its point, near the middle
      let cost = 10 * frame.clash(box) + 0.02 * covered(box, samples) + (below ? 0.05 : 0) + Math.abs(shift) / 10000;
      for (const q of placed) cost += overlap(box, q, { x: 4, y: 4 });
      if (!best || cost < best.cost) best = { cost, box, shift, below };
    }
  }
  const chosen = /** @type {NonNullable<typeof best>} */ (best);
  tag.shift = chosen.shift;
  tag.side = chosen.below ? 'down' : '';
  // the marker stands on its point by its foot: below the point, its top (the tail) is on the point
  tag.lift = chosen.below ? size.height + TAIL : 0;
  return [chosen.box, { x, y: chosen.below ? y + TAIL / 2 : y - TAIL / 2, width: 12, height: TAIL }];
}

/** How many of these points a box covers. */
function covered(/** @type {PlacedTag} */ b, /** @type {Array<[number, number]>} */ points) {
  let n = 0;
  for (const [x, y] of points) if (Math.abs(x - b.x) < b.width / 2 && Math.abs(y - b.y) < b.height / 2) n++;
  return n;
}

/**
 * Points along the routes on screen, a few pixels apart: what a bubble should not hide.
 * @param {import('../planner.js').Option[]} opts
 * @param {Frame} frame
 */
function routeSamples(opts, frame) {
  /** @type {Array<[number, number]>} */
  const out = [];
  for (const o of opts)
    for (const leg of o.legs) {
      const g = (leg.geom || [leg.from, leg.to]).map(frame.at);
      for (let i = 1; i < g.length; i++) {
        const [x0, y0] = g[i - 1];
        const [x1, y1] = g[i];
        const n = Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 6);
        for (let k = 0; k < n; k++) out.push([x0 + ((x1 - x0) * k) / n, y0 + ((y1 - y0) * k) / n]);
      }
    }
  return out;
}

/**
 * Where each option's bubble sits: pointing at its own taxi ride (beside it on a tail, or on it), away from the other
 * routes, not on top of another bubble, a name tag or a dot, not hiding the routes, and in the part of the map you
 * can see, clear of the buttons and the map credit. Works in pixels, the way the map shows the trip. A bubble that
 * would cover a button, the map credit, a name tag, a dot or another bubble wherever it went is left off (null): its
 * route is still on the map, and in the panel's list of ways to go.
 * @param {import('../planner.js').Option[]} opts
 * @param {number} selected
 * @param {Frame} frame
 * @param {PlacedTag[]} placed what is on the map already: name tags and dots, where they will be on screen
 * @param {Array<{ width: number, height: number }>} sizes each option's bubble
 * @param {Array<[number, number]>} samples points along the routes on screen (routeSamples)
 * @returns {Array<BubblePlace | null>} shift: pixels the bubble moves sideways off its point; lift: pixels down
 *   (negative: up)
 */
function placeBubbles(opts, selected, frame, placed, sizes, samples) {
  /** @param {import('../planner.js').Option} o */
  const path = o => {
    const r = rides(o).flatMap(l => l.geom);
    return r.length ? r : o.legs.flatMap(l => l.geom || [l.from, l.to]);
  };
  const paths = opts.map(path);
  /** @type {Array<BubblePlace | null>} */
  const out = new Array(opts.length).fill(null);
  const order = [selected, ...opts.map((_, i) => i).filter(i => i !== selected)];
  for (const i of order) {
    const g = paths[i];
    const others = paths.filter((_, j) => j !== i).flat();
    const { width, height } = sizes[i];
    /** @type {{ at: BubblePlace, box: PlacedTag, cost: number } | null} */
    let best = null;
    const step = Math.max(1, Math.floor(g.length / 40));
    for (let k = Math.floor(g.length * 0.1); k < Math.ceil(g.length * 0.9); k += step) {
      const p = g[k];
      const [x, y] = frame.at(p);
      // how clearly the bubble points at this route: distance to the other routes, in pixels
      let road = Infinity;
      for (let j = 0; j < others.length; j += 2) road = Math.min(road, dist(p, others[j]) * frame.scale);
      const middle = 1 - Math.abs(k / g.length - 0.5);
      for (const [side, reach] of SIDES) {
        // beside its point on a tail (above or below it, the tail drawn longer when it stands farther off), or on it
        const off = height / 2 + TAIL + reach;
        const lift = side === 'up' ? -off : side === 'down' ? off : 0;
        for (const shift of shiftsToTry(frame.shift(x, y + lift, width, height), width)) {
          const b = { x: x + shift, y: y + lift, width, height };
          // its tail and line, from its edge to the point it points at
          const reachTo = Math.sign(lift) * (Math.abs(lift) - height / 2);
          const tail = { x, y: y + reachTo / 2, width: 6, height: Math.abs(reachTo) + 2 };
          // what it covers: other labels and dots, controls, the edge of the room, the routes themselves
          let hits = 0; // how close it comes to them (with a gap around them)
          let touch = 0; // whether it covers any of them, its tail and line too
          for (const q of placed) {
            hits += overlap(b, q);
            touch += overlap(b, q, NO_GAP);
            if (side) touch += overlap(tail, q, NO_GAP);
          }
          const hidden = covered(b, samples);
          // never over a control, the edge of the room, a name tag, a dot or another bubble; the chosen route's
          // bubble may hide a little of the routes, another way's bubble next to none of them
          if (touch || frame.clash(b) || (i !== selected && hidden > HIDE_AT_MOST)) continue;
          // the best of the rest: room around it, not hiding the routes, away from the other routes, beside its route
          // rather than on it and close to it; a small pull toward the middle of the ride
          const cost = 100 * hits + 6 * hidden - Math.min(road, 40) - 10 * middle + (side ? 0.6 * reach : 20);
          if (!best || cost < best.cost) best = { at: { p, shift, lift: Math.round(lift), side, reach }, box: b, cost };
        }
      }
    }
    if (!best) continue; // no room for it here
    out[i] = best.at;
    placed.push(best.box);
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
