/* Hamba nami place search: runs on the phone over web/data/places.json (suburbs, ranks, streets, stations, places).
   No server and no API key. Understands short forms (rd, st, ave...) and ranks closer and more useful places first. */
import { KX, KY } from './geo.js';

/** @typedef {import('./geo.js').LngLat} LngLat */

/**
 * The kind of a place: s = suburb, r = taxi rank, t = street, b = station, p = any other place.
 * @typedef {'s' | 'r' | 't' | 'b' | 'p'} PlaceKind
 */

/**
 * web/data/places.json: one row per place, [name, kind, lat, lon, area, category].
 * @typedef {object} PlacesData
 * @property {Array<[string, PlaceKind, number, number, string, string]>} rows
 */

/**
 * A searchable place, from index().
 * @typedef {object} Place
 * @property {string} name
 * @property {PlaceKind} kind
 * @property {number} lat
 * @property {number} lon
 * @property {string} area the suburb it is in ('' when unknown)
 * @property {string} cat category, e.g. 'Suburb'
 * @property {string[]} w words of the name, normalised
 * @property {string[]} wa words of the area, normalised
 * @property {string} n the whole name, normalised
 */

const ABBR = {
  rd: 'road',
  st: 'street',
  str: 'street',
  ave: 'avenue',
  av: 'avenue',
  dr: 'drive',
  cres: 'crescent',
  cr: 'crescent',
  pl: 'place',
  ln: 'lane',
  hwy: 'highway',
  blvd: 'boulevard',
  ctr: 'centre',
  center: 'centre',
  mt: 'mount',
  stn: 'station',
};
/** Extra points by kind: suburbs and ranks are what people most often mean. */
const KIND_BOOST = { s: 18, r: 16, b: 12, t: 9, p: 0 };
const DEFAULT_LIMIT = 25;
const CLOSEST_MAX = 200; // metres

/**
 * Text as search compares it: lower case, no accents, only letters, digits and single spaces.
 * @param {string | null | undefined} s
 */
export const norm = s =>
  (s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** @param {string} s */
const words = s =>
  norm(s)
    .split(' ')
    .filter(Boolean)
    .map(w => ABBR[w] || w);

/** @param {Place} e @param {LngLat} p */
const metresBetween = (e, p) => Math.hypot((e.lat - p[1]) * KY, (e.lon - p[0]) * KX);

/**
 * Get places.json ready for searching (once).
 * @param {PlacesData} data
 * @returns {Place[]}
 */
export function index(data) {
  return data.rows.map(r => ({
    name: r[0],
    kind: r[1],
    lat: r[2],
    lon: r[3],
    area: r[4],
    cat: r[5],
    w: words(r[0]),
    wa: words(r[4]),
    n: words(r[0]).join(' '),
  }));
}

/**
 * How well a place matches the query words (0 = not at all).
 * @param {Place} e
 * @param {string[]} q query words
 * @param {string} qs query words joined by spaces
 */
function matchScore(e, q, qs) {
  if (e.n === qs) return 100;
  if (e.n.startsWith(qs)) return 80;
  // every query word must start a word of the name or (for later words) of the area
  let okName = 0;
  let okArea = 0;
  let miss = 0;
  for (const w of q) {
    if (e.w.some(x => x.startsWith(w))) okName++;
    else if (e.wa.some(x => x.startsWith(w))) okArea++;
    else miss++;
  }
  if (okName > 0 && !miss) return okArea ? 50 : 62;
  if (okName > 0 && miss === 1 && q.length >= 2 && q[0].length >= 3) {
    return e.w.some(x => x.startsWith(q[0])) ? 52 : 26; // one wrong or extra word (e.g. a neighbouring suburb)
  }
  if (qs.length >= 4 && e.n.includes(qs)) return 35;
  return 0;
}

/**
 * Places matching what someone typed, best first: better matches, more useful kinds and (with `near`) closer places.
 * The same name in the same area comes back once.
 * @param {Place[]} idx from index()
 * @param {string} query
 * @param {LngLat} [near] where the person is, to rank nearby places higher
 * @param {number} [limit] at most this many (25 when not given)
 * @returns {Place[]}
 */
export function search(idx, query, near, limit) {
  const q = words(query);
  if (!q.length) return [];
  const qs = q.join(' ');
  /** @type {Array<[number, Place]>} */
  const out = [];
  for (const e of idx) {
    let s = matchScore(e, q, qs);
    if (!s) continue;
    s += KIND_BOOST[e.kind] || 0;
    if (near) {
      const km = metresBetween(e, near) / 1000;
      s += Math.max(0, 14 - 4 * Math.log2(1 + km));
    }
    out.push([s, e]);
  }
  out.sort((a, b) => b[0] - a[0] || a[1].name.length - b[1].name.length);
  const seen = new Set();
  /** @type {Place[]} */
  const res = [];
  for (const [, e] of out) {
    const key = e.n + '|' + e.area + '|' + e.kind;
    if (seen.has(key)) continue;
    seen.add(key);
    res.push(e);
    if (res.length >= (limit || DEFAULT_LIMIT)) break;
  }
  return res;
}

/**
 * The closest named thing to a point, for "near ..." hints.
 * @param {Place[]} idx
 * @param {LngLat} p
 * @param {string} [kinds] allowed kind letters, e.g. 'tps'; all kinds when not given
 * @param {number} [maxM] metres (200 when not given)
 * @returns {Place | null} null when no such place is that close
 */
export function closest(idx, p, kinds, maxM) {
  let best = null;
  let bestD = Infinity;
  for (const e of idx) {
    if (kinds && !kinds.includes(e.kind)) continue;
    const d = metresBetween(e, p);
    if (d <= (maxM || CLOSEST_MAX) && d < bestD) {
      best = e;
      bestD = d;
    }
  }
  return best;
}
