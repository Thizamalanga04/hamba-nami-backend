/* "Choose on the map": the owner taps the map to set the start, the end, or a point the route must pass.
   A banner over the map says what to tap, with Cancel. Owners who use a keyboard move the map with the arrow keys
   (Tab into the map first) and press "Use the middle"; a crosshair marks the middle while this mode is on. */
import { $ } from '../shared/dom.js';
import { say } from '../shared/announce.js';
import { mapCentre } from './ownermap.js';

/** @typedef {import('../geo.js').LngLat} LngLat */
/** @typedef {'from' | 'to' | 'point'} TapTarget */

const PROMPT = {
  from: 'Tap the map where the route starts',
  to: 'Tap the map where the route ends',
  point: 'Tap the map where the route passes',
};

/** @type {((point: LngLat) => void) | null} what to do with the tap; null when the mode is off */
let onPick = null;
/** @type {HTMLElement | null} the button that turned the mode on: keyboard focus goes back to it */
let opener = null;
let wired = false;

function wire() {
  if (wired) return;
  wired = true;
  $('tapCentre').addEventListener('click', () => {
    const centre = mapCentre();
    if (centre) usePoint(centre);
  });
  $('tapCancel').addEventListener('click', () => {
    stop();
    say('Cancelled.');
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && onPick) stop();
  });
}

/**
 * Wait for a tap on the map.
 * @param {TapTarget} target what the tap chooses
 * @param {HTMLElement} button the button pressed to start this
 * @param {(point: LngLat) => void} pick gets the chosen point
 */
export function startTapMode(target, button, pick) {
  wire();
  onPick = pick;
  opener = button;
  $('tapText').textContent = PROMPT[target];
  $('tapbar').hidden = false;
  $('crosshair').hidden = false;
  say(`${PROMPT[target]}, or press Use the middle.`);
  $('tapCentre').focus({ preventScroll: true });
  // on a short screen the map is not pinned and may have scrolled away: bring it back so the owner sees the tap bar
  const map = document.getElementById('slot-route');
  const box = map?.getBoundingClientRect();
  if (map && box && (box.bottom < 80 || box.top > innerHeight - 80)) {
    map.scrollIntoView({
      block: 'start',
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    });
  }
}

/**
 * Every tap on the map comes here. It is used while the mode is on and ignored otherwise.
 * @param {LngLat} point
 */
export function handleMapTap(point) {
  if (onPick) usePoint(point);
}

/** @param {LngLat} point */
function usePoint(point) {
  const pick = onPick;
  stop();
  pick(point);
}

function stop() {
  onPick = null;
  $('tapbar').hidden = true;
  $('crosshair').hidden = true;
  if (opener && opener.isConnected) opener.focus({ preventScroll: true });
  opener = null;
}
