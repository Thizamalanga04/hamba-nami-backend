/* The map data the owner page needs, each file loaded once and shared by every step:
     data/network.json  the estimated taxi lines and their stops (for names, "It replaces", and the map)
     data/roads.json    every drivable road with its name (to find the permit's roads and draw the route)
     data/places.json   place search (only loaded once a start or end is typed)
   Also: finding the place a permit names as its start or end. */
import { fetchJSON } from '../shared/fetch.js';
import { keyOf, nearestStop, placeQuery, roads } from '../permit.js';
import { closest, index as indexPlaces, search as searchPlaces } from '../search.js';

/* The shapes of the data are described where they are made: planner.js (the network) and permit.js (roads, routes). */
/** @typedef {import('../geo.js').LngLat} LngLat */
/** @typedef {import('../planner.js').Stop} Stop */
/** @typedef {import('../planner.js').Line} Line */
/** @typedef {import('../planner.js').Network} Network */
/** @typedef {import('../permit.js').RouteItem} RouteItem a road the taxi drives along, or a map point it passes */
/** @typedef {import('../permit.js').RouteResult} RouteResult */
/** @typedef {import('../permit.js').PermitRoute} PermitRoute */
/** @typedef {ReturnType<typeof import('../permit.js').parse>} ParsedPermit */
/** @typedef {ReturnType<typeof roads>} RoadMap finds the roads named in text, and draws routes along them */

/**
 * A start or end of the route.
 * @typedef {object} Place
 * @property {string} name
 * @property {LngLat} p
 */

/**
 * A suggested start or end while the owner types.
 * @typedef {Place & { detail: string }} PlaceSuggestion
 */

/**
 * Can the route follow this item? Map points always; a road only when the map knows it by name or number.
 * @param {RouteItem} item
 */
export const isOnMap = item => item.kind === 'point' || item.names?.length > 0 || item.refs?.length > 0;

/* How far from a point chosen on the map a known place may be, to give that point its name (metres). */
const NAME_NEAR_STOP = 400;
const NAME_NEAR_RANK = 300;
const NAME_NEAR_SUBURB = 2000;

/* The road map and place list are a few MB each: give a slow phone connection time. */
const SMALL_FILE_TIMEOUT = 20000;
const BIG_FILE_TIMEOUT = 60000;

/**
 * Load something once and share the answer with everyone who asks. A failed load is forgotten,
 * so the next request tries again (a phone that lost signal for a moment does not need a reload).
 * @template T
 * @param {() => Promise<T>} load
 * @returns {() => Promise<T>}
 */
function once(load) {
  /** @type {Promise<T> | null} */
  let pending = null;
  return () => {
    if (!pending) {
      pending = load().catch(error => {
        pending = null;
        throw error;
      });
    }
    return pending;
  };
}

/** @type {() => Promise<Network>} */
export const loadNetwork = once(() => fetchJSON('data/network.json', { timeout: SMALL_FILE_TIMEOUT }));

/** @type {() => Promise<RoadMap>} */
export const loadRoadMap = once(async () => roads(await fetchJSON('data/roads.json', { timeout: BIG_FILE_TIMEOUT })));

const loadPlaces = once(async () => indexPlaces(await fetchJSON('data/places.json', { timeout: BIG_FILE_TIMEOUT })));

/** Stop names end in " pick-up" in the data; the owner sees the place name only. */
const placeName = (/** @type {string} */ stopName) => String(stopName || '').replace(/ pick-up$/, '');

/** @param {Stop} stop @returns {LngLat} */
const stopPoint = stop => [stop.lon, stop.lat];

/**
 * The place a permit names as a start or end. Our own ranks and pick-ups come first, then any place on the map.
 * @param {string} text as written on the permit, e.g. "MONTCLAIR TAXI RANK (MTR0001)"
 * @returns {Promise<Place | null>}
 */
export async function findPlace(text) {
  const query = placeQuery(text);
  const key = keyOf(query);
  if (!key) return null;
  const network = await loadNetwork().catch(() => null);
  const stop = network?.stops.find(s => {
    const name = keyOf(placeName(s.name));
    return name && (name.includes(key) || key.includes(name));
  });
  if (stop) return { name: placeName(stop.name), p: stopPoint(stop) };
  const places = await loadPlaces().catch(() => null);
  const hit = places ? searchPlaces(places, query, null, 1)[0] : null;
  return hit ? { name: hit.name, p: [hit.lon, hit.lat] } : null;
}

/**
 * Starts or ends like the text the owner is typing: matching ranks and pick-ups first, then places.
 * @param {string} query
 * @param {number} [limit]
 * @returns {Promise<PlaceSuggestion[]>}
 */
export async function suggestPlaces(query, limit = 6) {
  const key = keyOf(query);
  if (!key) return [];
  const network = await loadNetwork().catch(() => null);
  const stops = (network?.stops ?? [])
    .filter(stop => keyOf(stop.name).includes(key))
    .map(stop => ({
      name: placeName(stop.name),
      p: stopPoint(stop),
      detail: stop.kind === 'hub' ? 'Taxi rank' : 'Pick-up area',
    }));
  const places = await loadPlaces().catch(() => null);
  const others = places
    ? searchPlaces(places, query, null, limit).map(hit => ({
        name: hit.name,
        p: /** @type {LngLat} */ ([hit.lon, hit.lat]),
        detail: [hit.cat, hit.area].filter(Boolean).join(' · '),
      }))
    : [];
  return stops.concat(others).slice(0, limit);
}

/**
 * A name riders would know for a point chosen on the map, for the taxi sign: one of our ranks or pick-ups within
 * 400 m, else a taxi rank or station within 300 m, else the suburb within 2 km. Shops, schools and streets are left
 * out: riders do not look for those on a taxi sign.
 * @param {LngLat} p
 * @returns {Promise<string | null>} null when nothing that close has a name: the owner types one
 */
export async function nameNear(p) {
  const network = await loadNetwork().catch(() => null);
  const stopId = network ? nearestStop(p, network.stops, NAME_NEAR_STOP) : null;
  const stop = stopId ? network.stops.find(s => s.id === stopId) : null;
  if (stop) return placeName(stop.name);
  const places = await loadPlaces().catch(() => null);
  if (!places) return null;
  const hit = closest(places, p, 'rb', NAME_NEAR_RANK) || closest(places, p, 's', NAME_NEAR_SUBURB);
  return hit ? hit.name : null;
}

/**
 * A taxi line by its id, for rider reviews and feedback: a published route first (it takes the place of an
 * estimated line), then an estimated line from data/network.json.
 * @param {string} id
 * @param {Line[]} published the routes published now
 * @returns {Promise<{ line: Line, published: boolean } | null>} null when no line has that id (or none could load)
 */
export async function findLine(id, published) {
  const live = published.find(line => line.id === id);
  if (live) return { line: live, published: true };
  const network = await loadNetwork().catch(() => null);
  const estimated = network?.lines.find(line => line.id === id);
  return estimated ? { line: estimated, published: false } : null;
}
