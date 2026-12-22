/* Drawing the screen. Any change to the state calls invalidate(); the screen is redrawn once, just before the
   next frame, however many changes there were. Each screen registers how it draws itself. */
import { S } from './state.js';

/** @type {Map<string, () => void>} */
const views = new Map();
/** @type {Array<() => void>} */
const afterRender = [];
let queued = false;

/**
 * @param {import('./state.js').View} view
 * @param {() => void} render draws that screen from the state
 */
export function registerView(view, render) {
  views.set(view, render);
}

/** Something to redraw after every screen render (the map overlays). */
export function onRender(/** @type {() => void} */ fn) {
  afterRender.push(fn);
}

/** Ask for a redraw before the next frame. */
export function invalidate() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(flushRender);
}

/** Redraw now (for code that needs the new layout straight away, e.g. to measure it). */
export function flushRender() {
  queued = false;
  const draw = views.get(S.view);
  if (draw) draw();
  for (const fn of afterRender) fn();
}
