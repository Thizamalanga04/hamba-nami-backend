/* The map on the owner page. Think of it as a stack of see-through sheets, one per kind of line:
   the estimated taxi lines (faint grey), the published routes (mint), a line riders voted on (gold) with the other
   ways they suggested (one colour each, labelled "Way 1", "Way 2"...), the way back (dashed), the route being drawn
   (bright green, gold where it uses roads the permit does not list), a spot a rider's feedback points at (red), and
   the start, end and map points on top, and a taxi route a rider recorded and sent (Coverage: blue, a green dot where
   they got in, a red one where they got out). The page hands over a fresh MapView after every change; this file only
   draws it. The map is made the first time a screen needs it, and moves with its box (#mapband) from screen to
   screen (shell.js): it is resized when its box changes size, and a "show these points" asked for while the box was
   hidden is done once it can be seen. Riders send routes from all of South Africa, but our street map only covers
   Durban: for a route outside it the map lets go of Durban and shows the line on the plain background. */
import { MAP_BOUNDS, bounds, collection, config, createMap, lineFeature, pointFeature } from '../shared/mapkit.js';
import { reducedMotion } from '../shared/dom.js';

/** @typedef {import('../geo.js').LngLat} LngLat */
/** @typedef {import('./data.js').Line} Line */
/** @typedef {import('./data.js').RouteItem} RouteItem */
/** @typedef {import('./data.js').RouteResult} RouteResult */
/** @typedef {import('./data.js').Place} Place */

/**
 * A line riders voted on, and the other ways they suggested for it (Rider reviews).
 * @typedef {object} ReviewView
 * @property {LngLat[] | null} line the line they voted on (null when it is no longer known)
 * @property {Array<{ n: number, coords: LngLat[], shown: boolean }>} ways n: its number in the list (1, 2, ...);
 *   shown: picked with Show, drawn bold
 */

/**
 * Everything the map shows.
 * @typedef {object} MapView
 * @property {Line[]} estimated the estimated lines from data/network.json
 * @property {Line[]} published the routes already published from permits
 * @property {string | null} shownId the published route picked with Show: drawn bold
 * @property {RouteResult | null} route the route being made
 * @property {RouteResult | null} back its way back, when it could be drawn
 * @property {Place | null} from
 * @property {Place | null} to
 * @property {RouteItem[]} points map points the route must pass
 * @property {ReviewView | null} review
 * @property {LngLat | null} spot a spot from a rider's feedback
 * @property {LngLat[] | null} [sent] a route a rider sent, open in Coverage
 */

/* MapLibre paints with plain colour values, not CSS variables. These match the tokens in base.css. */
const COLOUR = {
  estimated: '#9aa3b2',
  published: '#7fe3bd',
  route: '#22c98a', // --route
  routeCasing: '#06281b',
  offList: '#ffb81c', // --gold
  start: '#22c98a', // --route
  end: '#de3831', // --red
  point: '#ffb81c', // --gold
  label: '#ffffff',
  labelHalo: '#0f1318',
  voted: '#ffb81c', // --gold: the line riders voted on is still an estimate or a route under review
  spot: '#de3831', // --red
  sent: '#5aa9ff', // a route a rider sent (owner.css .swatch.sent)
};

/** One colour per way riders suggested, in turn (owner.css .way-1 ... .way-5 use the same). */
const WAY_COLOURS = ['#5aa9ff', '#e879f9', '#fb923c', '#22d3ee', '#a3e635'];
/** @param {number} n a way's number (1, 2, ...) */
const wayColour = n => WAY_COLOURS[(n - 1) % WAY_COLOURS.length];

/** Where the map opens: Durban south, from Yellowwood Park to the CBD. */
const START_VIEW = { center: /** @type {LngLat} */ ([30.97, -29.89]), zoom: 11.3 };

const SOURCES = [
  'estimated',
  'published',
  'voted',
  'ways',
  'way-labels',
  'back',
  'route',
  'off-list',
  'spot',
  'sent',
  'sent-ends',
  'points',
];

/** @type {import('maplibre-gl').Map | null} */
let map = null;
let ready = false;
/** @type {MapView | null} the latest view, drawn as soon as the map has loaded */
let latest = null;
/** @type {number[][] | null} points to show once the map has loaded and can be seen */
let pendingFit = null;
let started = false;
let canDraw = true;

/**
 * Start the map in #map.
 * @param {{ onTap: (point: LngLat) => void }} options onTap gets every tap or click on the map
 * @returns {boolean} false when this phone cannot draw maps (no WebGL); every other step still works
 */
export function startMap({ onTap }) {
  if (started) return canDraw;
  started = true;
  try {
    map = createMap('map', START_VIEW);
  } catch {
    map = null;
    canDraw = false;
    return false;
  }
  map.on('load', () => {
    addLayers();
    ready = true;
    if (latest) drawMap(latest);
    if (pendingFit) fitTo(pendingFit);
  });
  map.on('click', event => onTap([event.lngLat.lng, event.lngLat.lat]));
  // the box moves between screens and changes size with them: the map follows
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(() => resizeMap()).observe(/** @type {HTMLElement} */ (map.getContainer()));
  }
  return true;
}

/** Has the map been made? */
export const mapStarted = () => started;

/** The map's box was moved or shown: fit the map to it, and show what was asked for while it was hidden. */
export function resizeMap() {
  if (!map) return;
  if (!canSee()) return;
  map.resize();
  if (ready && pendingFit) fitTo(pendingFit);
}

/** Can the map be seen (its box is on screen and has a size)? */
const canSee = () => {
  const box = map ? map.getContainer() : null;
  return !!box && box.clientWidth > 0 && box.clientHeight > 0;
};

function addLayers() {
  for (const id of SOURCES) map.addSource(id, { type: 'geojson', data: collection([]) });
  const round = /** @type {const} */ ({ 'line-cap': 'round', 'line-join': 'round' });
  map.addLayer({
    id: 'estimated',
    type: 'line',
    source: 'estimated',
    layout: round,
    paint: { 'line-color': COLOUR.estimated, 'line-opacity': 0.3, 'line-width': 3 },
  });
  map.addLayer({
    id: 'published',
    type: 'line',
    source: 'published',
    layout: round,
    paint: {
      'line-color': COLOUR.published,
      'line-opacity': ['case', ['get', 'shown'], 0.95, 0.45],
      'line-width': ['case', ['get', 'shown'], 6, 3],
    },
  });
  map.addLayer({
    id: 'voted',
    type: 'line',
    source: 'voted',
    layout: round,
    paint: { 'line-color': COLOUR.voted, 'line-width': 5, 'line-opacity': 0.9 },
  });
  map.addLayer({
    id: 'ways',
    type: 'line',
    source: 'ways',
    layout: round,
    paint: {
      'line-color': ['get', 'colour'],
      'line-width': ['case', ['get', 'shown'], 7, 4],
      'line-opacity': ['case', ['get', 'shown'], 1, 0.85],
    },
  });
  map.addLayer({
    id: 'back',
    type: 'line',
    source: 'back',
    layout: round,
    paint: { 'line-color': COLOUR.published, 'line-width': 3.5, 'line-dasharray': [2, 1.4] },
  });
  map.addLayer({
    id: 'route-casing',
    type: 'line',
    source: 'route',
    layout: round,
    paint: { 'line-color': COLOUR.routeCasing, 'line-width': 10 },
  });
  map.addLayer({
    id: 'route',
    type: 'line',
    source: 'route',
    layout: round,
    paint: { 'line-color': COLOUR.route, 'line-width': 6 },
  });
  map.addLayer({
    id: 'off-list',
    type: 'line',
    source: 'off-list',
    layout: round,
    paint: { 'line-color': COLOUR.offList, 'line-width': 6 },
  });
  map.addLayer({
    id: 'sent',
    type: 'line',
    source: 'sent',
    layout: round,
    paint: { 'line-color': COLOUR.sent, 'line-width': 5, 'line-opacity': 0.95 },
  });
  map.addLayer({
    id: 'sent-ends',
    type: 'circle',
    source: 'sent-ends',
    paint: {
      'circle-radius': 8,
      'circle-color': ['match', ['get', 'kind'], 'from', COLOUR.start, COLOUR.end],
      'circle-stroke-color': COLOUR.label,
      'circle-stroke-width': 2.5,
    },
  });
  map.addLayer({
    id: 'spot',
    type: 'circle',
    source: 'spot',
    paint: {
      'circle-radius': 10,
      'circle-color': COLOUR.spot,
      'circle-stroke-color': COLOUR.label,
      'circle-stroke-width': 3,
    },
  });
  map.addLayer({
    id: 'points',
    type: 'circle',
    source: 'points',
    paint: {
      'circle-radius': 8,
      'circle-color': ['match', ['get', 'kind'], 'from', COLOUR.start, 'to', COLOUR.end, COLOUR.point],
      'circle-stroke-color': COLOUR.label,
      'circle-stroke-width': 2.5,
    },
  });
  map.addLayer({
    id: 'point-labels',
    type: 'symbol',
    source: 'points',
    layout: {
      'text-field': ['get', 'label'],
      'text-font': ['Noto Sans Medium'],
      'text-size': 12.5,
      'text-offset': [0, 1.3],
      'text-anchor': 'top',
      'text-max-width': 10,
    },
    paint: { 'text-color': COLOUR.label, 'text-halo-color': COLOUR.labelHalo, 'text-halo-width': 1.6 },
  });
  map.addLayer({
    id: 'way-labels',
    type: 'symbol',
    source: 'way-labels',
    layout: {
      'text-field': ['get', 'label'],
      'text-font': ['Noto Sans Medium'],
      'text-size': 13,
      'text-anchor': 'center',
    },
    paint: { 'text-color': ['get', 'colour'], 'text-halo-color': COLOUR.labelHalo, 'text-halo-width': 2 },
  });
}

/**
 * The point halfway along a line, where its label goes.
 * @param {LngLat[]} coords
 * @returns {LngLat}
 */
const middleOf = coords => coords[Math.floor(coords.length / 2)];

/**
 * The stretches of a route on roads the permit does not list. They are drawn gold so the owner checks them.
 * route.onList has one flag per piece between two neighbouring coordinates.
 * @param {RouteResult} route
 * @returns {number[][][]} one list of coordinates per stretch
 */
function offListStretches(route) {
  /** @type {number[][][]} */
  const stretches = [];
  /** @type {number[][] | null} */
  let current = null;
  route.onList.forEach((onList, i) => {
    if (onList) {
      current = null;
      return;
    }
    if (!current) {
      current = [route.coords[i]];
      stretches.push(current);
    }
    current.push(route.coords[i + 1]);
  });
  return stretches;
}

/**
 * Draw this view. Before the map has loaded, the view is kept and drawn on load.
 * @param {MapView} view
 */
export function drawMap(view) {
  latest = view;
  if (!ready) return;
  /** @param {string} id @param {import('geojson').Feature[]} features */
  const show = (id, features) =>
    /** @type {import('maplibre-gl').GeoJSONSource} */ (map.getSource(id)).setData(collection(features));

  show(
    'estimated',
    view.estimated.map(line => lineFeature(line.coords)),
  );
  show(
    'published',
    view.published.map(line => lineFeature(line.coords, { shown: line.id === view.shownId })),
  );
  show('route', view.route ? [lineFeature(view.route.coords)] : []);
  show('back', view.back ? [lineFeature(view.back.coords)] : []);
  show('off-list', view.route ? offListStretches(view.route).map(stretch => lineFeature(stretch)) : []);
  const review = view.review;
  show('voted', review?.line ? [lineFeature(review.line)] : []);
  const ways = review ? review.ways : [];
  show(
    'ways',
    ways.map(way => lineFeature(way.coords, { colour: wayColour(way.n), shown: way.shown })),
  );
  show(
    'way-labels',
    ways.map(way => pointFeature(middleOf(way.coords), { colour: wayColour(way.n), label: `Way ${way.n}` })),
  );
  show('spot', view.spot ? [pointFeature(view.spot)] : []);
  const sent = view.sent?.length ? view.sent : null;
  show('sent', sent ? [lineFeature(sent)] : []);
  show(
    'sent-ends',
    sent ? [pointFeature(sent[0], { kind: 'from' }), pointFeature(sent[sent.length - 1], { kind: 'to' })] : [],
  );

  /** @type {import('geojson').Feature[]} */
  const points = [];
  if (view.from) points.push(pointFeature(view.from.p, { kind: 'from', label: view.from.name }));
  if (view.to) points.push(pointFeature(view.to.p, { kind: 'to', label: view.to.name }));
  for (const point of view.points) points.push(pointFeature(point.p, { kind: 'point', label: point.label }));
  show('points', points);
}

/**
 * Move the map so all these points are in view.
 * @param {number[][]} points
 */
export function fitTo(points) {
  const box = bounds(points);
  if (!box) return;
  if (!ready || !canSee()) {
    pendingFit = points; // done once the map has loaded and its box is on screen
    return;
  }
  pendingFit = null;
  const outside = !points.every(inStreetMap);
  if (outside !== roaming) letGoOfDurban(outside);
  map.fitBounds(box, { padding: 40, maxZoom: 15.5, duration: reducedMotion() || outside ? 0 : 600 });
}

/** The map has let go of Durban, to show a route from elsewhere in South Africa. */
let roaming = false;

/**
 * Is this point on our own street map (Durban)? Outside it the map has no streets, only the plain background.
 * @param {number[]} p [lng, lat]
 */
export const inStreetMap = p =>
  p[0] >= MAP_BOUNDS[0][0] && p[0] <= MAP_BOUNDS[1][0] && p[1] >= MAP_BOUNDS[0][1] && p[1] <= MAP_BOUNDS[1][1];

/**
 * Let the map move anywhere and zoom out far (true), or keep it on Durban, where our streets are (false).
 * @param {boolean} free
 */
function letGoOfDurban(free) {
  roaming = free;
  map.setMinZoom(free ? 4 : 9);
  // a map from another site (config.js MAP_STYLE_URL) was never held to Durban
  if (!config().MAP_STYLE_URL) map.setMaxBounds(free ? null : MAP_BOUNDS);
}

/**
 * The middle of the map, for owners who move the map with the keyboard instead of tapping it.
 * @returns {LngLat | null}
 */
export function mapCentre() {
  if (!map) return null;
  const centre = map.getCenter();
  return [centre.lng, centre.lat];
}
