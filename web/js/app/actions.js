/* What the rider's taps do to the trip: choosing places, swapping start and destination, choosing on the map.
   Screens call these; these change the state, move between screens and ask for a redraw. */
import { say } from '../shared/announce.js';
import { vibrate } from '../shared/dom.js';
import { toast } from '../shared/toast.js';
import { centreOn } from './camera.js';
import { inArea } from './gps.js';
import { back, go, replace } from './nav.js';
import { origin, plan, routeStatus } from './planning.js';
import { spokenStatus } from './status.js';
import { flushRender, invalidate } from './render.js';
import { rememberPlace, S, storage } from './state.js';
import { summary } from './trip.js';

/** @typedef {import('./state.js').Place} Place */
/** @typedef {import('./state.js').Purpose} Purpose */
/** @typedef {import('./state.js').View} View */

/** Open the search screen to choose a destination, a start, or your Home / Work. */
export function openSearch(/** @type {Purpose} */ purpose) {
  S.search.for = purpose;
  if (S.view !== 'search') S.search.returnTo = S.view === 'preview' ? 'preview' : 'home';
  S.search.results = [];
  S.search.session++;
  go('search');
  flushRender(); // empty the box now, in the same moment as the tap, so nothing typed straight after is wiped
}

/**
 * Open "choose on map".
 * @param {Purpose} purpose
 * @param {View} returnTo the screen Back returns to
 * @param {boolean} [fromSearch] opened from the search screen: replaces it, so Back skips it
 */
export function openPick(purpose, returnTo, fromSearch = false) {
  S.pick.for = purpose;
  S.pick.returnTo = returnTo;
  S.pick.p = null;
  if (fromSearch) replace('pick');
  else go('pick');
}

/** Press and hold on the map (or right-click): choose that exact spot as the destination. */
export function dropPin(/** @type {import('../geo.js').LngLat} */ p) {
  if (S.view !== 'home' && S.view !== 'preview') return;
  vibrate(30);
  openPick('to', S.view);
  flushRender(); // lay out the pick screen now, so the map's centre is already under the cross when it moves
  centreOn(p, 16);
}

/** Set the destination and show the routes. */
function setDestination(/** @type {Place} */ place) {
  rememberPlace(place);
  S.to = place;
  S.sel = 0;
}

/** A place chosen in search or on the map, for whatever we were choosing. */
export function choose(/** @type {Place | null | undefined} */ place) {
  if (!place) return;
  const purpose = S.view === 'pick' ? S.pick.for : S.search.for;
  const returnTo = S.view === 'pick' ? S.pick.returnTo : S.search.returnTo;
  if (purpose === 'home' || purpose === 'work') {
    S.saved[purpose] = place;
    storage.set('saved', S.saved);
    toast(purpose === 'home' ? 'Home saved' : 'Work saved');
    back();
    return;
  }
  if (purpose === 'from') {
    S.from = place;
    back(returnTo === 'preview' ? plan : undefined);
    return;
  }
  setDestination(place);
  if (returnTo === 'preview') {
    back(plan);
    return;
  }
  // home -> search -> preview: Back from the routes goes home, not to the search
  replace('preview');
  plan();
}

/** A destination chosen straight from home (a chip, a suggestion, a taxi line near you). */
export function chooseDestination(/** @type {Place | null | undefined} */ place) {
  if (!place) return;
  setDestination(place);
  go('preview');
  plan();
}

/** Use your location as the start again. */
export function useMyLocation() {
  S.from = null;
  if (S.view === 'preview') plan();
  invalidate();
}

/** Swap start and destination. */
export function swap() {
  const O = origin();
  if (!O || !S.to) {
    toast('Choose a start and destination first');
    return;
  }
  const to = S.to;
  S.to = O.kind === 'gps' ? { name: 'Where I am now', p: O.p, kind: 'pin' } : O;
  S.from = to;
  S.sel = 0;
  plan();
}

/** Which routes to show first. */
export function setPreference(/** @type {string} */ value) {
  if (value !== 'change' && value !== 'walk' && value !== 'short') return;
  S.pref = value;
  storage.set('pref', value);
  S.sel = 0;
  plan();
}

/** Choose one of the route options. */
export function selectOption(/** @type {number} */ i) {
  if (i < 0 || i >= S.opts.length || i === S.sel) return;
  S.sel = i;
  const o = S.opts[i];
  const sure = routeStatus(o);
  say(`Route ${i + 1} of ${S.opts.length}: ${summary(o)}${sure ? `. ${spokenStatus(sure)}.` : ''}`);
  invalidate();
}

/** The spot under the cross in "choose on map", once confirmed. */
export function confirmPick() {
  const p = S.pick.p;
  if (!p) return;
  if (!inArea(p)) {
    toast('That spot is outside the area Hamba nami covers.');
    return;
  }
  choose({ name: S.pick.label || 'Dropped pin', p, kind: 'pin' });
}
