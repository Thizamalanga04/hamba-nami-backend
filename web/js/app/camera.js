/* Where the map looks. The panel (sheet) and the top bars cover part of the map, so every camera move leaves room
   for them; in Go mode the camera follows the rider and turns the way they are going. */
import { bearing, dist } from '../geo.js';
import { $, reducedMotion } from '../shared/dom.js';
import { DISTANCE } from './config.js';
import { getMap } from './mapview.js';
import { origin } from './planning.js';
import { S } from './state.js';

/** @typedef {import('../geo.js').LngLat} LngLat */

/** The layout with the panel at the side (wide screens, phones turned sideways). Same rule as in style.css. */
export const SIDE_PANEL = matchMedia('(min-width: 900px), (orientation: landscape) and (max-height: 520px)');

/** How much of the map's bottom the panel covers (0 when it sits at the side). */
export const sheetHeight = () => (SIDE_PANEL.matches ? 0 : $('sheet').offsetHeight);

const NO_PADDING = { top: 0, bottom: 0, left: 0, right: 0 };
const duration = (/** @type {number} */ ms) => (reducedMotion() ? 0 : ms);

/** The lowest edge of whatever covers the top of the map on this screen (header, instruction card). */
function topCover() {
  let bottom = 0;
  for (const id of ['top', 'instr']) {
    const el = document.getElementById(id);
    // (offsetParent is always null for these fixed bars, so ask whether the element has a box on screen instead)
    if (el && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden') {
      bottom = Math.max(bottom, el.getBoundingClientRect().bottom);
    }
  }
  return bottom;
}

/** Room to leave around a trip so nothing hides under the panel or the header. Never more than the map can give. */
function padding() {
  const m = getMap();
  const h = m ? m.getContainer().clientHeight : innerHeight;
  const w = m ? m.getContainer().clientWidth : innerWidth;
  if (SIDE_PANEL.matches) {
    const panel = $('sheet').getBoundingClientRect();
    const left = Math.min(panel.right + 40, w * 0.6);
    return { top: Math.min(topCover() + 30, h * 0.3), bottom: 40, left, right: 60 };
  }
  // name tags (start, destination, bubbles) stand above their point: leave room for them at the top
  let top = Math.max(topCover(), 24) + 56;
  let bottom = sheetHeight() + 30;
  // a short screen: keep at least 30% of the map for the trip itself
  const spare = h * 0.7;
  if (top + bottom > spare) {
    const k = spare / (top + bottom);
    top *= k;
    bottom *= k;
  }
  // the right side has the round buttons (48 px + margins)
  return { top, bottom, left: Math.min(56, w * 0.14), right: Math.min(76, w * 0.2) };
}

/** The part of the map not covered by the panel and the header, in pixels (where a trip is shown). */
export function visibleArea() {
  const m = getMap();
  const w = m ? m.getContainer().clientWidth : innerWidth;
  const h = m ? m.getContainer().clientHeight : innerHeight;
  const p = padding();
  return { width: Math.max(80, w - p.left - p.right), height: Math.max(80, h - p.top - p.bottom) };
}

/**
 * Show all these points.
 * @param {LngLat[]} points
 * @param {{ maxZoom?: number, bearing?: number }} [options]
 */
export function fitTo(points, options = {}) {
  const m = getMap();
  if (!m || !points.length) return;
  let w = 180;
  let s = 90;
  let e = -180;
  let n = -90;
  for (const p of points) {
    w = Math.min(w, p[0]);
    e = Math.max(e, p[0]);
    s = Math.min(s, p[1]);
    n = Math.max(n, p[1]);
  }
  m.setPadding(NO_PADDING);
  try {
    m.fitBounds(
      [
        [w, s],
        [e, n],
      ],
      {
        padding: padding(),
        maxZoom: options.maxZoom || 16,
        duration: duration(700),
        pitch: 0,
        bearing: options.bearing || 0,
      },
    );
  } catch {
    // the map is too small for the padding (e.g. while the phone rotates): the next move fixes it
  }
}

/** Show the whole trip: in the route preview every option (so their bubbles show), in Go mode the chosen one. */
export function fitTrip() {
  const O = origin();
  const shown = S.view === 'preview' ? S.opts : S.opts.slice(S.sel, S.sel + 1);
  /** @type {LngLat[]} */
  const pts = [];
  for (const o of shown) for (const leg of o.legs) pts.push(...(leg.geom || [leg.from, leg.to]));
  if (O) pts.push(O.p);
  if (S.to) pts.push(S.to.p);
  fitTo(pts);
}

/** Move the map to a point without changing how it is turned. */
export function centreOn(/** @type {LngLat} */ p, /** @type {number} */ zoom) {
  const m = getMap();
  if (m) m.easeTo({ center: p, zoom: Math.max(m.getZoom(), zoom), duration: duration(600) });
}

/** While choosing on the map, the map's centre is the middle of the part you can see (the cross is drawn there). */
export function pickPadding(/** @type {boolean} */ on) {
  const m = getMap();
  if (!m) return;
  if (!on) {
    m.setPadding(NO_PADDING);
    return;
  }
  const side = SIDE_PANEL.matches;
  const want = {
    top: 0,
    bottom: side ? 0 : sheetHeight(),
    left: side ? $('sheet').getBoundingClientRect().right : 0,
    right: 0,
  };
  const now = m.getPadding();
  // setting the padding stops a moving map: only change it when it is different
  if (Math.abs(now.bottom - want.bottom) > 1 || Math.abs(now.left - want.left) > 1 || now.top || now.right)
    m.setPadding(want);
}

/** Back to north-up and flat (leaving Go mode). */
export function levelCamera() {
  const m = getMap();
  if (m) m.easeTo({ pitch: 0, bearing: 0, duration: duration(500), padding: NO_PADDING });
}

/** Which way the taxi road goes from here: look about 150 m along it. */
function bearingAhead(/** @type {LngLat[]} */ g, /** @type {LngLat} */ here) {
  let i = 0;
  let best = Infinity;
  g.forEach((q, k) => {
    const d = dist(q, here);
    if (d < best) {
      best = d;
      i = k;
    }
  });
  let j = i;
  let run = 0;
  while (j < g.length - 1 && run < DISTANCE.lookAhead) {
    run += dist(g[j], g[j + 1]);
    j++;
  }
  return j > i ? bearing(g[i], g[j]) : bearing(here, g[g.length - 1]);
}

/** Go mode camera: your dot plus where you are heading, turned the way you are going. */
export function followRider(/** @type {boolean} */ jump = false) {
  const m = getMap();
  if (!m || !S.here) return;
  const s = S.ride.steps[S.ride.step];
  const here = S.here.p;
  const d = s ? dist(here, s.target) : 0;
  const heading =
    S.here.heading != null
      ? S.here.heading
      : s && d > 15
        ? s.kind === 'ride' || s.geom.length > 2
          ? bearingAhead(s.geom, here)
          : bearing(here, s.target)
        : m.getBearing();
  const top = topCover() + 24;
  const bottom = sheetHeight() + 30;
  const ms = duration(jump ? 900 : 700);
  if (s && s.kind !== 'arrive' && d < (s.kind === 'ride' ? DISTANCE.frameRide : DISTANCE.frameWalk)) {
    // close to the next point: keep both you and it on screen (on a walk, the whole street path)
    const box = [here, s.target].concat(s.kind === 'ride' ? [] : s.geom);
    const xs = box.map(q => q[0]);
    const ys = box.map(q => q[1]);
    m.setPadding(NO_PADDING);
    const cam = m.cameraForBounds(
      [
        [Math.min(...xs), Math.min(...ys)],
        [Math.max(...xs), Math.max(...ys)],
      ],
      { padding: { top: top + 30, bottom: bottom + 30, left: 50, right: 50 }, bearing: heading },
    );
    if (cam) {
      m.easeTo({
        center: cam.center,
        zoom: Math.min(Number(cam.zoom), 17.5),
        bearing: heading,
        pitch: 0,
        duration: ms,
      });
      return;
    }
  }
  // riding: look ahead, your dot in the lower part of the map
  const room = Math.max(0, m.getContainer().clientHeight - top - bottom);
  m.easeTo({
    center: here,
    zoom: s && s.kind === 'ride' ? 15.4 : 16.5,
    pitch: reducedMotion() ? 0 : 50,
    bearing: heading,
    padding: { top: top + room * 0.4, bottom, left: 0, right: 0 },
    duration: ms,
  });
}
