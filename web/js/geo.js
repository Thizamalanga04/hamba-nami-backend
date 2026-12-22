/* Distances and directions on the map, accurate enough for one city.
   Durban is small enough to treat the Earth as flat around latitude -29.9: one formula, used everywhere. */

/** A point as [longitude, latitude]. @typedef {[number, number]} LngLat */

const LAT0 = -29.9;
/** Metres per degree of longitude around Durban. */
export const KX = 111320 * Math.cos((LAT0 * Math.PI) / 180);
/** Metres per degree of latitude. */
export const KY = 110540;

/**
 * Straight-line distance in metres.
 * @param {LngLat | number[]} a
 * @param {LngLat | number[]} b
 */
export const dist = (a, b) => Math.hypot((a[0] - b[0]) * KX, (a[1] - b[1]) * KY);

/**
 * Compass bearing in degrees (0 = north, 90 = east) from a to b.
 * @param {LngLat | number[]} a
 * @param {LngLat | number[]} b
 */
export const bearing = (a, b) => (Math.atan2((b[0] - a[0]) * KX, (b[1] - a[1]) * KY) * 180) / Math.PI;

/**
 * Is the point inside the box [west, south, east, north]?
 * @param {LngLat | number[] | null | undefined} p
 * @param {readonly number[]} box
 */
export const inBox = (p, box) => !!p && p[0] >= box[0] && p[0] <= box[2] && p[1] >= box[1] && p[1] <= box[3];

/**
 * A circle of the given radius around a point, as a GeoJSON ring (for the GPS accuracy halo).
 * @param {LngLat} center
 * @param {number} radius metres
 * @param {number} [steps]
 * @returns {LngLat[]}
 */
export function circle(center, radius, steps = 40) {
  /** @type {LngLat[]} */
  const ring = [];
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * 2 * Math.PI;
    ring.push([center[0] + (radius * Math.cos(a)) / KX, center[1] + (radius * Math.sin(a)) / KY]);
  }
  return ring;
}
