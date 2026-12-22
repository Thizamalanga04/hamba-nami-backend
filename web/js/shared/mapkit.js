/* Map helpers shared by the rider app and the owner page: create the map, and build GeoJSON for its layers. */
import { build as buildStyle } from '../mapstyle.js';

/** @typedef {import('../geo.js').LngLat} LngLat */

/** Where the map may be moved to when it shows our own tiles (a little more than the area we have data for). */
export const MAP_BOUNDS = /** @type {[LngLat, LngLat]} */ ([
  [30.55, -30.25],
  [31.35, -29.55],
]);

/** @returns {HambaConfig} */
export const config = () => window.HAMBA_CONFIG || {};

/**
 * Start a MapLibre map in the element with this id. Throws when the phone cannot draw maps (no WebGL);
 * the caller shows a message and the rest of the page keeps working.
 * @param {string} container element id
 * @param {Partial<import('maplibre-gl').MapOptions>} options
 */
export function createMap(container, options) {
  const cfg = config();
  const base = new URL('.', location.href).href;
  const map = new maplibregl.Map({
    container,
    style: cfg.MAP_STYLE_URL || buildStyle(base, cfg),
    minZoom: 9,
    maxZoom: 19,
    maxBounds: cfg.MAP_STYLE_URL ? undefined : MAP_BOUNDS,
    attributionControl: { compact: true },
    ...options,
  });
  if (cfg.MAP_STYLE_URL || cfg.TILES_URL) fallBackToOwnMap(map, cfg, base);
  return map;
}

/** The id of our own tiles in the style built by mapstyle.js. */
const OWN_SOURCE = 'b';

/**
 * A map from another site (config.js MAP_STYLE_URL or TILES_URL) that does not load would leave the screen dark with
 * no word of why: a wrong address, no signal, or the site's security rules (Content-Security-Policy in web/_headers
 * only allows our own site until that map's site is added there). Then our own map is shown instead, with a note in
 * the browser console. Like a spare tyre: only used when the one you chose is flat.
 * @param {import('maplibre-gl').Map} map
 * @param {HambaConfig} cfg
 * @param {string} base the page's folder URL
 */
function fallBackToOwnMap(map, cfg, base) {
  let styleLoaded = false;
  let tileLoaded = false;
  map.once('style.load', () => {
    styleLoaded = true;
  });
  map.on('data', (/** @type {any} */ event) => {
    if (event && event.dataType === 'source' && event.sourceId === OWN_SOURCE && event.tile) tileLoaded = true;
  });
  /** @param {any} event */
  const onError = event => {
    const why = event && event.error ? event.error.message || String(event.error) : 'unknown error';
    if (cfg.MAP_STYLE_URL && !styleLoaded) {
      map.off('error', onError);
      console.warn(
        `Map style from config.js (MAP_STYLE_URL) did not load (${why}): showing our own map. ` +
          'If it is on another site, add that site to connect-src and img-src in web/_headers.',
      );
      map.setMaxBounds(MAP_BOUNDS);
      map.setStyle(buildStyle(base, {}));
      return;
    }
    if (!cfg.MAP_STYLE_URL && cfg.TILES_URL && !tileLoaded && event && event.sourceId === OWN_SOURCE) {
      map.off('error', onError);
      console.warn(
        `Map tiles from config.js (TILES_URL) did not load (${why}): showing our own tiles. ` +
          'If they are on another site, add that site to connect-src and img-src in web/_headers.',
      );
      const source = /** @type {any} */ (map.getSource(OWN_SOURCE));
      const own = /** @type {any} */ (buildStyle(base, {}).sources[OWN_SOURCE]);
      if (source && typeof source.setTiles === 'function') source.setTiles(own.tiles);
    }
  };
  map.on('error', onError);
}

/** @type {GeoJSON.FeatureCollection} */
export const EMPTY = { type: 'FeatureCollection', features: [] };

/**
 * @param {GeoJSON.Feature[]} features
 * @returns {GeoJSON.FeatureCollection}
 */
export const collection = features => ({ type: 'FeatureCollection', features });

/**
 * @param {number[][]} coordinates
 * @param {Record<string, unknown>} [properties]
 * @returns {GeoJSON.Feature<GeoJSON.LineString>}
 */
export const lineFeature = (coordinates, properties = {}) => ({
  type: 'Feature',
  geometry: { type: 'LineString', coordinates },
  properties,
});

/**
 * @param {number[]} coordinates
 * @param {Record<string, unknown>} [properties]
 * @returns {GeoJSON.Feature<GeoJSON.Point>}
 */
export const pointFeature = (coordinates, properties = {}) => ({
  type: 'Feature',
  geometry: { type: 'Point', coordinates },
  properties,
});

/**
 * The box around some points, as [[west, south], [east, north]].
 * @param {number[][]} points
 * @returns {[LngLat, LngLat] | null}
 */
export function bounds(points) {
  if (!points.length) return null;
  let w = 180,
    s = 90,
    e = -180,
    n = -90;
  for (const p of points) {
    w = Math.min(w, p[0]);
    e = Math.max(e, p[0]);
    s = Math.min(s, p[1]);
    n = Math.max(n, p[1]);
  }
  return [
    [w, s],
    [e, n],
  ];
}
