/* The owner dashboard's frame: the menu on the left, and which screen ("view") shows.
     - Each view has its own web address ending (#overview, #coverage, #scan, #routes, #prices, #reviews,
       #feedback, #access), so the browser's Back button moves between them and the rider app can link straight to one.
     - Wide screens keep the menu on the left (#rail). Phones get a menu button at the top left that opens the same
       menu from the left (#drawer, a <dialog>: focus stays inside while it is open, Escape closes it).
     - The owner-access chip says how this page acts as the owner (signed in, key on this phone, or locked).
     - Two things move to where they are needed, like a tool on a belt: the map (one map, shown only where it helps)
       and the owner-key card (at the top of the view on screen while the page has no owner access). */
import { $ } from '../shared/dom.js';
import { resizeMap, startMap } from './ownermap.js';
import { handleMapTap } from './tapmode.js';

/** @typedef {'overview' | 'coverage' | 'scan' | 'routes' | 'prices' | 'reviews' | 'feedback' | 'access'} View */
/** @typedef {'checking' | 'account' | 'key' | 'locked'} AccessStatus */
/** @typedef {'route' | 'routes' | 'review' | 'feedback' | 'coverage'} MapSlot */

/** Each view's name, for the browser tab. */
const TITLES = /** @type {Record<View, string>} */ ({
  overview: 'Overview',
  coverage: 'Coverage',
  scan: 'Scan a permit',
  routes: 'Published routes',
  prices: 'Prices',
  reviews: 'Rider reviews',
  feedback: 'Feedback',
  access: 'Owner access',
});
const VIEWS = /** @type {View[]} */ (Object.keys(TITLES));

/** Where the map can go, and the view each place is in. */
const MAP_HOMES = /** @type {Record<MapSlot, View>} */ ({
  route: 'scan',
  routes: 'routes',
  review: 'reviews',
  feedback: 'feedback',
  coverage: 'coverage',
});

/** What the chip says for each way in: long on the rail, short in the phone's top bar. */
const CHIP = /** @type {Record<AccessStatus, { icon: string, long: string, short: string }>} */ ({
  checking: { icon: 'lock', long: 'Checking…', short: '…' },
  account: { icon: 'shield', long: 'Signed in as the owner', short: 'Owner' },
  key: { icon: 'key', long: 'Key on this phone', short: 'Key' },
  locked: { icon: 'lock', long: 'Locked', short: 'Locked' },
});

/** @type {View | null} */
let current = null;
/** @type {Array<(view: View, previous: View | null) => void>} */
const viewListeners = [];
/** @type {Set<MapSlot>} the places that want the map now */
const mapWanted = new Set();
/** @type {AccessStatus} */
let status = 'checking';
/** @type {Partial<Record<View, () => HTMLElement>>} where keyboard focus goes in a view, when not its heading */
const focusTargets = {};

/**
 * Say where keyboard focus goes when a view shows (its heading unless this says otherwise).
 * @param {View} view
 * @param {() => HTMLElement} target
 */
export function setFocusTarget(view, target) {
  focusTargets[view] = target;
}

/** The view on screen now. */
export const currentView = () => current;

/**
 * Be told when another view shows (after it is on screen).
 * @param {(view: View, previous: View | null) => void} listener
 */
export function onView(listener) {
  viewListeners.push(listener);
}

/** @returns {View} the view the web address names (#overview when it names none) */
function viewFromAddress() {
  const name = location.hash.replace(/^#/, '');
  return VIEWS.includes(/** @type {View} */ (name)) ? /** @type {View} */ (name) : 'overview';
}

/** Start the frame: the drawer, the views and the Back button. Call once, before anything shows a view. */
export function startShell() {
  // the drawer holds a copy of the rail's menu (the rail is hidden on phones, the drawer is never opened on wide ones)
  $('drawerNav').append($('rail').querySelector('.rail-inner').cloneNode(true));
  startDrawer();
  window.addEventListener('hashchange', () => showView(viewFromAddress(), { focus: true }));
  showView(viewFromAddress(), { focus: false });
}

/**
 * Go to a view, as a new step in the browser's history (so Back comes back here).
 * @param {View} view
 */
export function goTo(view) {
  if (location.hash === `#${view}`) showView(view, { focus: true });
  else location.hash = view;
}

/**
 * @param {View} view
 * @param {{ focus: boolean }} options focus: move keyboard focus to the view's heading (not on the first load)
 */
function showView(view, { focus }) {
  const previous = current;
  current = view;
  for (const name of VIEWS) $(`v-${name}`).hidden = name !== view;
  for (const link of document.querySelectorAll('[data-nav]')) {
    if (/** @type {HTMLElement} */ (link).dataset.nav === view) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  document.title = `${TITLES[view]} · Hamba nami owner`;
  placeAccessCard();
  for (const [slot, home] of Object.entries(MAP_HOMES)) {
    if (home === view && mapWanted.has(/** @type {MapSlot} */ (slot))) placeMap(/** @type {MapSlot} */ (slot));
  }
  for (const listener of viewListeners) listener(view, previous);
  if (focus) {
    window.scrollTo({ top: 0 });
    (focusTargets[view]?.() ?? $(`h-${view}`)).focus({ preventScroll: true });
  }
}

/* ---------- the menu on phones ---------- */

function startDrawer() {
  const drawer = /** @type {HTMLDialogElement} */ ($('drawer'));
  const button = $('menuBtn');
  button.addEventListener('click', () => {
    drawer.showModal();
    button.setAttribute('aria-expanded', 'true');
    // the menu opens on the view on screen, so a screen reader starts where the owner is
    const here = /** @type {HTMLElement | null} */ (drawer.querySelector('[aria-current="page"]'));
    (here ?? $('drawerClose')).focus();
  });
  $('drawerClose').addEventListener('click', () => drawer.close());
  // a tap on the dimmed page next to the menu closes it (the dialog itself gets taps on its own padding too)
  drawer.addEventListener('click', event => {
    if (event.target !== drawer) return;
    const box = drawer.getBoundingClientRect();
    if (event.clientX > box.right || event.clientY > box.bottom) drawer.close();
  });
  // choosing a view closes the menu; the new view's heading gets keyboard focus (showView)
  drawer.addEventListener('click', event => {
    const link = /** @type {Element} */ (event.target).closest('a[href]');
    if (link) drawer.close('nav');
  });
  drawer.addEventListener('close', () => {
    button.setAttribute('aria-expanded', 'false');
    if (drawer.returnValue !== 'nav') button.focus({ preventScroll: true });
    drawer.returnValue = '';
  });
  // the phone turned, or the window got wide: the rail is there now, so the drawer goes
  matchMedia('(min-width: 900px)').addEventListener('change', event => {
    if (event.matches && drawer.open) drawer.close();
  });
}

/* ---------- how the page acts as the owner ---------- */

/**
 * Show how the page acts as the owner now, and put the owner-key card where it is needed.
 * @param {AccessStatus} next
 */
export function setAccessStatus(next) {
  const was = status;
  status = next;
  const look = CHIP[next];
  for (const chip of document.querySelectorAll('[data-chip]')) {
    const el = /** @type {HTMLElement} */ (chip);
    el.dataset.state = next;
    el.querySelector('use').setAttribute('href', `#i-${look.icon}`);
    el.querySelector('.chip-text').textContent = el.classList.contains('compact') ? look.short : look.long;
    el.querySelector('.chip-sr').textContent = el.classList.contains('compact') ? `Owner access: ${look.long}` : '';
  }
  // the card comes to the owner when the page loses its way in, and stays where it is when it gets one (its messages
  // and the passkey offer are still to be read); it goes home on the next change of view
  if (next === 'locked' || was === 'checking') placeAccessCard();
}

/** Without owner access the owner-key card is at the top of the view on screen; otherwise in Owner access. */
function placeAccessCard() {
  if (!current) return;
  const card = $('accessCard');
  const locked = status === 'locked';
  const slot = locked && current !== 'access' ? $(`v-${current}`).querySelector('.access-slot') : $('accessHome');
  if (card.parentElement !== slot) slot.append(card);
  card.classList.toggle('is-away', slot !== $('accessHome'));
}

/* ---------- the map ---------- */

/**
 * Show the map in this place (it moves there when its view is on screen).
 * @param {MapSlot} slot
 */
export function showMapIn(slot) {
  mapWanted.add(slot);
  if (MAP_HOMES[slot] === current) placeMap(slot);
}

/**
 * This place no longer needs the map.
 * @param {MapSlot} slot
 */
export function hideMapIn(slot) {
  mapWanted.delete(slot);
  const place = $(`slot-${slot}`);
  if (place.contains($('mapband'))) $('mapPark').append($('mapband'));
  if (slot !== 'route' && slot !== 'review' && slot !== 'coverage') place.hidden = true;
}

/** @param {MapSlot} slot */
function placeMap(slot) {
  const place = $(`slot-${slot}`);
  place.hidden = false;
  if (!place.contains($('mapband'))) place.append($('mapband'));
  // the map is made the first time it is shown, in a box that has its size
  if (!startMap({ onTap: handleMapTap })) {
    // no WebGL: everything still works by typing places; the "choose on the map" buttons are hidden
    document.documentElement.classList.add('no-map');
    $('mapNote').hidden = false;
  }
  resizeMap();
}
