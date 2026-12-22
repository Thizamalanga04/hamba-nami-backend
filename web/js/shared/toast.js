/* Short messages at the bottom of the screen, also read out by screen readers.
   The live region stays in the page the whole time (adding and removing it would make some readers miss it).
   Pages need: <div id="toast" class="toast" role="status" aria-live="polite"><span id="toast-text"></span>
               <button id="toast-btn" type="button" hidden></button></div> */
import { $ } from './dom.js';

/** @type {ReturnType<typeof setTimeout> | undefined} */
let timer;
/** @type {(() => void) | null} */
let action = null;
let wired = false;

/** The tag of the message on screen (see toast's options.tag). */
let shownTag = null;

/**
 * @param {string} text
 * @param {{ ms?: number, action?: { label: string, run: () => void }, tag?: string }} [options]
 *   tag: names the message, so hideToast(tag) puts away this one and never a newer message
 */
export function toast(text, options = {}) {
  const box = $('toast');
  const btn = $('toast-btn');
  if (!wired) {
    wired = true;
    btn.addEventListener('click', () => {
      const run = action;
      hideToast();
      if (run) run();
    });
  }
  $('toast-text').textContent = text;
  action = options.action ? options.action.run : null;
  shownTag = options.tag || null;
  btn.hidden = !options.action;
  if (options.action) btn.textContent = options.action.label;
  box.classList.add('show');
  clearTimeout(timer);
  // a message with a button stays until it is used or replaced; a plain one goes away by itself
  if (!options.action) timer = setTimeout(hideToast, options.ms || 3500);
}

/**
 * Is a message on screen? With a tag: is that message on screen?
 * @param {string} [tag]
 */
export function isToastShown(tag) {
  return $('toast').classList.contains('show') && (!tag || tag === shownTag);
}

/** @param {string} [tag] only when the message on screen has this tag */
export function hideToast(tag) {
  if (tag && tag !== shownTag) return;
  shownTag = null;
  clearTimeout(timer);
  $('toast-btn').hidden = true; // a faded message leaves no button behind for the keyboard or a screen reader
  action = null;
  const box = $('toast');
  box.classList.remove('show');
  // clear the text once it has faded, so a screen reader browsing the page does not find an old message
  setTimeout(() => {
    if (!box.classList.contains('show')) $('toast-text').textContent = '';
  }, 400);
}
