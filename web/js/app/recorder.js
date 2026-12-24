/* Ride recordings: the path of a taxi ride, recorded only when the rider said yes, only while seated in the taxi
   (never the walk from home), kept on the phone, and sent only if the rider chooses to.
   The team uses them to confirm or redraw the ESTIMATED taxi lines. Pure functions: tested in tests/web/recorder.test.js. */
import { dist } from '../geo.js';
import { escapeHTML } from '../shared/html.js';
import { RATING, RECORDING } from './config.js';

/** A GPS fix kept in a recording: [longitude, latitude, accuracy in metres, time in ms]. @typedef {[number, number, number, number]} Fix */

/**
 * @typedef {object} Recording
 * @property {string} line the estimated taxi line being confirmed
 * @property {string} lineName
 * @property {string} board the road where the rider got on
 * @property {string} started ISO date and time
 * @property {Fix[]} pts
 * @property {Array<{ kind: string, p: number[] }>} reports problems the rider tapped while seated in the taxi
 * @property {boolean} [wrong] the rider said at the end that the taxi went another way (no place is kept for this)
 * @property {number} [savedAt] when it was stored on the phone (ms)
 */

/**
 * Is this a recording we stored (checked before it is used, in case storage holds something else)?
 * @type {(v: any) => v is Recording}
 */
export const isRecording = v =>
  !!v &&
  typeof v === 'object' &&
  typeof v.lineName === 'string' &&
  typeof v.started === 'string' &&
  Array.isArray(v.pts) &&
  Array.isArray(v.reports);

/**
 * @param {import('../planner.js').Leg} ride the first taxi of the trip
 * @param {number} now
 * @returns {Recording}
 */
export function newRecording(ride, now) {
  return {
    line: ride.line || '',
    lineName: ride.lineName || '',
    board: ride.boardRoad || '',
    started: new Date(now).toISOString(),
    pts: [],
    reports: [],
  };
}

/**
 * Add a GPS fix if it is accurate enough and far enough from the last one. Returns whether it was kept.
 * @param {Recording} rec
 * @param {{ longitude: number, latitude: number, accuracy: number }} coords
 * @param {number} now
 */
export function addFix(rec, coords, now) {
  if (!(coords.accuracy <= RECORDING.maxAccuracy)) return false;
  const p = [coords.longitude, coords.latitude];
  const last = rec.pts[rec.pts.length - 1];
  if (last && dist(last, p) < RECORDING.minStep && now - last[3] < RECORDING.minStepMs) return false;
  rec.pts.push([+p[0].toFixed(6), +p[1].toFixed(6), Math.round(coords.accuracy), now]);
  return true;
}

/**
 * Note a problem the rider tapped (queue, full, …) at a point of the ride.
 * @param {Recording} rec
 * @param {string} kind
 * @param {number[]} p
 */
export function addReport(rec, kind, p) {
  rec.reports.push({ kind, p: [+p[0].toFixed(6), +p[1].toFixed(6)] });
}

/**
 * Drop the first and the last `metres` of a path, so the places where a ride starts and ends never show.
 * @template {number[]} P
 * @param {P[]} pts
 * @param {number} [metres]
 * @returns {P[]}
 */
export function trimEnds(pts, metres = RECORDING.trimEnds) {
  const cut = (/** @type {P[]} */ arr) => {
    let walked = 0;
    let i = 1;
    for (; i < arr.length && walked < metres; i++) walked += dist(arr[i - 1], arr[i]);
    return arr.slice(i);
  };
  return cut(cut(pts).reverse()).reverse();
}

/**
 * What is stored on the phone after a ride: already trimmed, so the full track never sits in storage.
 * @param {Recording} rec
 * @param {number} now
 * @returns {Recording | null} null when there is too little to be useful
 */
export function finishRecording(rec, now) {
  const pts = trimEnds(rec.pts);
  if (pts.length < RECORDING.minPoints) return null;
  return { ...rec, pts, reports: pinReports(rec.reports, pts), savedAt: now };
}

/**
 * Each report moves onto the nearest point of the trimmed track; one far from it is left out. So a report can never
 * show a place the trimming removed (where the ride started or ended).
 * @param {Recording['reports']} reports
 * @param {Fix[]} pts the trimmed track
 */
function pinReports(reports, pts) {
  /** @type {Recording['reports']} */
  const kept = [];
  for (const r of reports) {
    /** @type {Fix | null} */
    let best = null;
    /** @type {number} */
    let bestD = RECORDING.reportSnap;
    for (const q of pts) {
      const d = dist(r.p, q);
      if (d <= bestD) {
        best = q;
        bestD = d;
      }
    }
    if (best) kept.push({ kind: r.kind, p: [best[0], best[1]] });
  }
  return kept;
}

/** Is a stored recording still worth keeping? Unsent recordings are deleted after a few days. */
export const isFresh = (/** @type {Recording | null} */ rec, /** @type {number} */ now) =>
  !!rec && typeof rec.savedAt === 'number' && now - rec.savedAt < RECORDING.keepDays * 86400e3;

/**
 * The recording as a GPX file, the standard format for GPS tracks.
 * @param {Recording} rec a finished (already trimmed) recording
 */
export function toGPX(rec) {
  const name = escapeHTML(rec.lineName);
  const marks = rec.reports.map(r => `<wpt lat="${r.p[1]}" lon="${r.p[0]}"><name>${escapeHTML(r.kind)}</name></wpt>`);
  const track = rec.pts.map(
    q => `<trkpt lat="${q[1]}" lon="${q[0]}"><time>${new Date(q[3]).toISOString()}</time></trkpt>`,
  );
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="Hamba nami" xmlns="http://www.topografix.com/GPX/1/1">',
    `<metadata><name>Hamba nami ride: ${name}</name>`,
    `<desc>Estimated line ${escapeHTML(rec.line)}; boarded on ${escapeHTML(rec.board)}. ` +
      `Recorded with consent, taxi part only; first and last ${RECORDING.trimEnds} m removed.` +
      `${rec.wrong ? ' The rider said the taxi went another way.' : ''}</desc></metadata>`,
    ...marks,
    `<trk><name>${name}</name><trkseg>`,
    ...track,
    '</trkseg></trk></gpx>',
    '',
  ].join('\n');
}

/* ---------- how far a ride kept to a taxi line (for the rating after a trip) ---------- */

/**
 * Metres from a point to the nearest point of a path (flat Earth around the point: fine for tens of metres).
 * @param {number[]} p [lng, lat]
 * @param {number[][]} path
 */
export function distToPath(p, path) {
  const kx = 111320 * Math.cos((p[1] * Math.PI) / 180);
  const ky = 110540;
  let best = Infinity;
  for (let i = 0; i < path.length; i++) {
    const a = path[i];
    const b = path[i + 1] || a;
    const ax = (a[0] - p[0]) * kx;
    const ay = (a[1] - p[1]) * ky;
    const dx = (b[0] - a[0]) * kx;
    const dy = (b[1] - a[1]) * ky;
    const len = dx * dx + dy * dy;
    const t = len ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len)) : 0;
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best;
}

/**
 * Count one GPS fix taken while the rider sat in a taxi: was it on the taxi line's path? Only this count is kept,
 * never the place itself.
 * @param {{ fixes?: number, onLine?: number }} tally the ride step
 * @param {{ longitude: number, latitude: number, accuracy: number }} coords
 * @param {number[][]} path the taxi line
 */
export function countFix(tally, coords, path) {
  if (!(coords.accuracy <= RATING.maxAccuracy) || path.length < 2) return;
  tally.fixes = (tally.fixes || 0) + 1;
  if (distToPath([coords.longitude, coords.latitude], path) <= RATING.onLineM) tally.onLine = (tally.onLine || 0) + 1;
}

/**
 * The share of a ride's GPS fixes that were on the taxi line (0 to 1, two decimals), or undefined when the phone
 * had too few fixes to say.
 * @param {{ fixes?: number, onLine?: number }} tally
 */
export function onLineShare(tally) {
  const fixes = tally.fixes || 0;
  if (fixes < RATING.minFixes) return undefined;
  return Math.round(((tally.onLine || 0) / fixes) * 100) / 100;
}

/**
 * At most `max` points of a track, evenly spread, keeping the first and the last (a long ride has more fixes than
 * the server takes).
 * @template T
 * @param {T[]} pts
 * @param {number} max
 * @returns {T[]}
 */
export function thinTrack(pts, max) {
  if (pts.length <= max) return pts.slice();
  const out = [];
  for (let k = 0; k < max; k++) out.push(pts[Math.round((k * (pts.length - 1)) / (max - 1))]);
  return out;
}
