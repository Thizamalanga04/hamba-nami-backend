/* Moving between screens, in step with the phone's Back button.
   Screens: home -> search / pick (choose on map) -> preview (route options) -> ride (Go mode); review (Check routes)
   opens from the menu or a route; record (Add a taxi route I ride) from the menu or home.
   Every forward move adds a browser history entry, so Android's Back, the browser's Back, Escape and the app's own
   back arrow all do the same thing. An open dialog also takes one entry: Back closes the dialog first. */
import { $ } from '../shared/dom.js';
import { S } from './state.js';
import { invalidate } from './render.js';

/** @typedef {import('./state.js').View} View */

/** What Back does on each screen. Screens add their own clean-up with onLeave(). */
/** @type {Partial<Record<View, () => View>>} */
const BACK_TO = {
  search: () => S.search.returnTo,
  pick: () => S.pick.returnTo,
  preview: () => {
    S.from = null;
    return 'home';
  },
  ride: () => 'preview',
  review: () => S.review.returnTo, // set by views/review.js: the list, or where Check routes was opened from
  record: () => 'home', // Add a taxi route I ride (views/record.js) opens from the menu or home
};

/** @type {Partial<Record<View, () => void>>} */
const leaveHooks = {};
/** @type {Partial<Record<View, () => HTMLElement | null>>} */
const focusTargets = {};
/** @type {(() => void) | null} */
let afterBack = null;
/** @type {(() => void) | null} */
let closeOverlay = null;
/** @type {(() => void) | null} */
let overlayPopped = null;
/** where focus was when each screen was left going forward, to put it back on Back */
/** @type {Array<HTMLElement | null>} */
const focusStack = [];

/** Run `fn` when Back leaves this screen (e.g. ending a ride). */
export function onLeave(/** @type {View} */ view, /** @type {() => void} */ fn) {
  leaveHooks[view] = fn;
}

/** Where keyboard focus goes when this screen opens (its heading or main control). */
export function focusOnOpen(/** @type {View} */ view, /** @type {() => HTMLElement | null} */ target) {
  focusTargets[view] = target;
}

/**
 * Show a screen. Use go() or replace() instead, unless the history is already right.
 * @param {View} view
 * @param {{ focus?: HTMLElement | null | false }} [options] focus: false leaves focus alone
 */
export function setView(view, options = {}) {
  if (view === 'home' && (S.view === 'preview' || S.view === 'ride')) S.home.fitted = false; // frame you again
  if (view !== 'home') S.home.focusLine = null;
  S.view = view;
  document.body.dataset.view = view;
  // the search screen covers everything: the rest of the page must not be reachable behind it
  for (const id of ['sheet', 'fabs', 'top', 'map']) $(id).inert = view === 'search';
  invalidate();
  if (options.focus === false) return;
  requestAnimationFrame(() => {
    const target = options.focus || (focusTargets[view] && focusTargets[view]());
    if (target && target.isConnected) target.focus({ preventScroll: true });
  });
}

/** Go forward to a screen (Back returns from it). */
export function go(/** @type {View} */ view) {
  focusStack.push(/** @type {HTMLElement | null} */ (document.activeElement));
  history.pushState({ hn: view }, '');
  setView(view);
}

/** Swap the current screen for another (Back skips it). */
export function replace(/** @type {View} */ view) {
  history.replaceState({ hn: view }, '');
  setView(view);
}

/** Go back one screen. `after` runs once the previous screen is showing. */
/** @param {() => void} [after] */
export function back(after) {
  afterBack = after || null;
  if (history.state && history.state.hn) history.back();
  else handleBack();
}

function handleBack() {
  const from = S.view;
  const after = afterBack;
  afterBack = null;
  const exit = BACK_TO[from];
  if (exit) {
    const hook = leaveHooks[from];
    if (hook) hook();
    const returnFocus = focusStack.pop();
    setView(exit(), {
      focus: returnFocus && returnFocus.isConnected && returnFocus !== document.body ? returnFocus : undefined,
    });
  }
  if (after) after();
}

addEventListener('popstate', () => {
  if (overlayPopped) {
    // our own step back after a dialog closed by itself
    const done = overlayPopped;
    overlayPopped = null;
    done();
    return;
  }
  if (closeOverlay) {
    // Back pressed while a dialog is open: close the dialog, stay on this screen
    const close = closeOverlay;
    closeOverlay = null;
    close();
    return;
  }
  handleBack();
});

/** Connects shared/dialog.js to the Back button. */
export const dialogHistory = {
  /** @param {() => void} close */
  push(close) {
    history.pushState({ hn: S.view, overlay: true }, '');
    closeOverlay = close;
  },
  /** The dialog closed by itself: remove its history entry, then let the caller continue. */
  pop() {
    closeOverlay = null;
    if (!(history.state && history.state.overlay)) return Promise.resolve();
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        overlayPopped = null;
        resolve(undefined);
      }, 500);
      overlayPopped = () => {
        clearTimeout(timer);
        resolve(undefined);
      };
      history.back();
    });
  },
};

/** The first entry: Back from home leaves the app as usual. */
export function startNav() {
  history.replaceState({ hn: null }, '');
  setView('home', { focus: false });
}
