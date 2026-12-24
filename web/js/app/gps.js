/* Your location. Asked for only when you tap "Turn on location" (or if you allowed it before); it never leaves the
   phone. Other parts of the app listen with onFix(). */
import { inBox } from '../geo.js';
import { SERVICE_BOX } from '../shared/community-rules.js';
import { provinceAt } from '../shared/provinces.js';
import { toast } from '../shared/toast.js';
import { AREA } from './config.js';
import { invalidate } from './render.js';
import { S } from './state.js';

/** @typedef {GeolocationCoordinates} Coords */
/** @typedef {(coords: Coords, first: boolean) => void} FixListener */

/** @type {number | null} */
let watchId = null;
/** @type {FixListener[]} */
const listeners = [];

/** Run `fn` on every new position (after the state is updated). */
export function onFix(/** @type {FixListener} */ fn) {
  listeners.push(fn);
}

export const inArea = (/** @type {import('../geo.js').LngLat | null | undefined} */ p) => inBox(p, AREA);

/**
 * Start following your location.
 * @param {boolean} asked true when you tapped a button for it (then we explain problems); false on start-up
 * @returns {boolean} true if the location was already on
 */
export function startGPS(asked) {
  if (!('geolocation' in navigator)) {
    S.gps = 'unsupported';
    if (asked) toast('This browser cannot share your location. Search your start instead.');
    invalidate();
    return false;
  }
  if (watchId != null) return true;
  S.gps = 'asking';
  invalidate();
  watchId = navigator.geolocation.watchPosition(onPosition, onError, {
    enableHighAccuracy: true,
    maximumAge: 5000,
    timeout: 30000,
  });
  return false;
}

/** @param {GeolocationPosition} pos */
function onPosition(pos) {
  const c = pos.coords;
  /** @type {import('../geo.js').LngLat} */
  const p = [c.longitude, c.latitude];
  const first = !S.here;
  const moving = c.speed != null && c.speed > 1;
  const heading = moving && c.heading != null && !Number.isNaN(c.heading) ? c.heading : S.here ? S.here.heading : null;
  S.here = { p, acc: c.accuracy || 50, heading, t: Date.now() };
  const was = S.gps;
  S.gps = inArea(p) ? 'on' : 'outside';
  // elsewhere in South Africa home says so on a card of its own (Ask for routes here), so no message then
  const elsewhereInSA = !inBox(p, SERVICE_BOX) && !!provinceAt(p);
  if (S.gps === 'outside' && was !== 'outside' && !elsewhereInSA) {
    toast('You are outside the area Hamba nami covers (Durban south). Search a start point to try it.', { ms: 5000 });
  }
  for (const fn of listeners) fn(c, first);
  invalidate();
}

/** @param {GeolocationPositionError} err */
function onError(err) {
  if (err.code === err.PERMISSION_DENIED) {
    S.gps = 'denied';
    if (watchId != null) navigator.geolocation.clearWatch(watchId);
    watchId = null;
    toast('Location is off. You can still search where you are.');
  } else if (!S.here) {
    toast('Still looking for your location. Going outside or near a window helps.');
  }
  invalidate();
}

/** If you allowed location on an earlier visit, start straight away (no prompt is shown). */
export async function resumeGPSIfAllowed() {
  try {
    const status = await navigator.permissions.query({ name: 'geolocation' });
    if (status.state === 'granted') startGPS(false);
  } catch {
    // no Permissions API (older Safari): wait for a tap
  }
}
