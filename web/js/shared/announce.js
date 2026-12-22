/* Tell screen-reader users what changed on screen, for example the next Go-mode step.
   Pages need two hidden live regions: <div id="sr-polite" class="sr-only" aria-live="polite"></div>
   and <div id="sr-alert" class="sr-only" role="alert"></div>. */
import { $ } from './dom.js';

/**
 * @param {string} text
 * @param {{ urgent?: boolean }} [options] urgent interrupts what is being read (use for "Get off soon")
 */
export function say(text, options = {}) {
  const region = $(options.urgent ? 'sr-alert' : 'sr-polite');
  // clear first, then set on the next frame: the same sentence twice in a row is still read twice
  region.textContent = '';
  requestAnimationFrame(() => {
    region.textContent = text;
  });
}
