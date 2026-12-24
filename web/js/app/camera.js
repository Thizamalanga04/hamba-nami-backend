/* Where the map looks. The panel (sheet) and the top bars cover part of the map, so every camera move leaves room
   for them; in Go mode the camera follows the rider and turns the way they are going. */
import { bearing, dist } from '../geo.js';
import { $, reducedMotion } from '../shared/dom.js';
import { CAMERA, DISTANCE } from './config.js';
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

/** Room kept between a name tag or bubble and the panel, a button or the screen's edge (pixels). */
const EDGE = 8;

/** A box on screen, in pixels. @typedef {{ left: number, top: number, right: number, bottom: number }} Box */

/** Where an element is on screen, or null when it is not shown. @param {Element | null} el @returns {Box | null} */
function boxOf(el) {
  if (!el || !el.getClientRects().length || getComputedStyle(el).visibility === 'hidden') return null;
  const b = el.getBoundingClientRect();
  return { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
}

/** The controls drawn over the map: the round buttons, the map credit and (on a computer) the zoom buttons. */
function mapControls() {
  /** @type {Element[]} */
  const els = [$('menuBtn'), $('locate'), $('recenter')];
  els.push(...document.querySelectorAll('.maplibregl-ctrl-attrib, .maplibregl-ctrl-group'));
  return /** @type {Box[]} */ (els.map(boxOf).filter(Boolean));
}

/** Room above a trip for the name tags and route bubbles that stand over its ends (pixels). */
const LABEL_ROOM = 56;
/** However small the map, a trip is never squeezed into less than this height (pixels). */
const LEAST_TRIP = 100;

/**
 * Room to leave around a trip so nothing hides under the panel, the header, the round buttons or the map credit, with
 * room for the name tags and route bubbles over it. Never more than the map can give.
 */
function padding() {
  const m = getMap();
  const h = m ? m.getContainer().clientHeight : innerHeight;
  const w = m ? m.getContainer().clientWidth : innerWidth;
  // the column of round buttons at the right, and the map credit at the bottom
  const fabs = boxOf($('locate'));
  const right = Math.min(fabs ? w - fabs.left + 2 * EDGE : 76, w * 0.25);
  const credit = boxOf(document.querySelector('.maplibregl-ctrl-attrib'));
  const creditRoom = (credit ? credit.bottom - credit.top : 20) + 2 * EDGE;
  if (SIDE_PANEL.matches) {
    // the header sits over the panel, not the map: the top only keeps room for a name tag over the trip
    const panel = $('sheet').getBoundingClientRect();
    const left = Math.min(panel.right + 40, w * 0.6);
    return { top: Math.min(LABEL_ROOM + EDGE, h * 0.2), bottom: Math.min(creditRoom + EDGE, h * 0.2), left, right };
  }
  // under the header, with room for a name tag; above the panel and the map credit
  const below = Math.max(topCover(), 24) + EDGE;
  const above = sheetHeight() + creditRoom;
  // a short screen: the name tags' room goes first, so the trip keeps a useful height
  const room = Math.max(0, Math.min(LABEL_ROOM, h - below - above - LEAST_TRIP));
  return { top: below + room, bottom: above, left: Math.min(56, w * 0.14), right };
}

/**
 * Where the camera is going while it moves to show a trip (fitTo), so the map's labels can be placed for that view
 * before it gets there. @type {{ center: LngLat, zoom: number } | null}
 */
let aim = null;

/**
 * The part of the map the name tags and bubbles must stay in (roomLeft to roomRight, roomTop to roomBottom: beside the
 * panel when it sits at the side, between the header and the panel when it is at the bottom, never under them), the
 * controls over the map they must keep clear of (avoid: the round buttons, the map credit), and where the camera is
 * going while it moves to show the trip (aim).
 */
export function visibleArea() {
  const m = getMap();
  const w = m ? m.getContainer().clientWidth : innerWidth;
  const h = m ? m.getContainer().clientHeight : innerHeight;
  const side = SIDE_PANEL.matches;
  return {
    aim,
    roomLeft: (side ? $('sheet').getBoundingClientRect().right : 0) + EDGE,
    roomRight: w - EDGE,
    // (the flag bar runs along the top of the screen)
    roomTop: Math.max(side ? 0 : topCover(), $('flagbar').getBoundingClientRect().bottom) + EDGE,
    roomBottom: h - (side ? 0 : sheetHeight()) - EDGE,
    avoid: mapControls().map(c => ({
      left: c.left - EDGE,
      top: c.top - EDGE,
      right: c.right + EDGE,
      bottom: c.bottom + EDGE,
    })),
  };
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
  /** @type {[[number, number], [number, number]]} */
  const bounds = [
    [w, s],
    [e, n],
  ];
  const fit = {
    padding: padding(),
    maxZoom: options.maxZoom || CAMERA.fitMaxZoom,
    duration: duration(700),
    pitch: 0,
    bearing: options.bearing || 0,
  };
  try {
    // where it is going (the same sum fitBounds makes), for the labels placed while it moves (mapview.js)
    const to = m.cameraForBounds(bounds, fit);
    const c = to && to.center ? maplibregl.LngLat.convert(to.center) : null;
    aim = c && to && to.zoom != null ? { center: [c.lng, c.lat], zoom: Math.min(to.zoom, fit.maxZoom) } : null;
    m.fitBounds(bounds, fit);
  } catch {
    // the map is too small for the padding (e.g. while the phone rotates): the next move fixes it
    aim = null;
  }
}

/** The points of the trip the camera shows: in the route preview every option (so their bubbles show), in Go mode
 * the chosen one. */
export function tripPoints() {
  const O = origin();
  const shown = S.view === 'preview' ? S.opts : S.opts.slice(S.sel, S.sel + 1);
  /** @type {LngLat[]} */
  const pts = [];
  for (const o of shown) for (const leg of o.legs) pts.push(...(leg.geom || [leg.from, leg.to]));
  if (O) pts.push(O.p);
  if (S.to) pts.push(S.to.p);
  return pts;
}

/** Show the whole trip (tripPoints). */
export function fitTrip() {
  fitTo(tripPoints());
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
