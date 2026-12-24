/* One accessible dialog, built on the browser's own <dialog>: it keeps keyboard focus inside while open,
   closes with Escape, hides the page behind it from screen readers, and puts focus back where it was.
   Pages need: <dialog id="dialog" aria-labelledby="dlg-title"><form method="dialog">
                 <h2 id="dlg-title"></h2><div id="dlg-body"></div><div id="dlg-btns"></div></form></dialog> */
import { $ } from './dom.js';
import { html, setHTML } from './html.js';

/**
 * @typedef {object} DialogButton
 * @property {string} label
 * @property {string} value what the dialog resolves with when this button is pressed
 * @property {boolean} [primary] the main action (solid style, focused first)
 * @property {boolean} [danger] it deletes, clears or takes something down: the red danger style instead of green
 *   (it is still focused first when also primary)
 */

/**
 * Optional link to the browser's Back button: the rider app closes a dialog with the phone's Back
 * instead of leaving the screen behind it.
 * @typedef {object} DialogHistory
 * @property {(close: () => void) => void} push called when a dialog opens
 * @property {() => (Promise<unknown> | void)} pop called when a dialog closes by itself (button, Escape, backdrop);
 *   the dialog's answer is given once it has finished
 */

/** @type {DialogHistory | null} */
let history = null;
/** @type {((value: string | null) => void) | null} */
let settle = null;
let closingFromHistory = false;
let inHistory = false;
/** @type {HTMLElement | null} where keyboard focus was before the dialog opened; it goes back there */
let returnFocus = null;

/** @param {DialogHistory} h */
export function setDialogHistory(h) {
  history = h;
}

export const isDialogOpen = () => settle !== null;

/** Close the open dialog, if any, as if it was dismissed. */
export function closeDialog() {
  const dlg = /** @type {HTMLDialogElement} */ ($('dialog'));
  if (dlg.open) dlg.close('');
}

let wired = false;
function wire() {
  if (wired) return;
  wired = true;
  const dlg = /** @type {HTMLDialogElement} */ ($('dialog'));
  // a tap on the dimmed backdrop (the dialog element itself, outside its content box) dismisses it
  dlg.addEventListener('click', e => {
    if (e.target === dlg) dlg.close('');
  });
  dlg.addEventListener('close', () => {
    if (dlg.open) return; // a late event from a dialog that was replaced by the one now showing
    const done = settle;
    settle = null;
    const value = dlg.returnValue || null;
    const popped = history && inHistory && !closingFromHistory ? history.pop() : undefined;
    inHistory = false;
    closingFromHistory = false;
    const back = returnFocus;
    returnFocus = null;
    if (back && back.isConnected && typeof back.focus === 'function') back.focus({ preventScroll: true });
    // answer only after the Back-button entry is gone, so whatever the caller does next starts from a clean history
    Promise.resolve(popped).then(() => {
      if (done) done(value);
    });
  });
}

/**
 * Show a dialog and wait for the answer.
 * @param {object} options
 * @param {string} options.title
 * @param {import('./html.js').SafeHTML} options.body
 * @param {DialogButton[]} options.buttons
 * @returns {Promise<string | null>} the value of the button pressed, or null when dismissed
 */
export function openDialog({ title, body, buttons }) {
  wire();
  const dlg = /** @type {HTMLDialogElement} */ ($('dialog'));
  if (settle) {
    // one dialog replaces another: the first one counts as dismissed; focus return and Back entry are kept
    const previous = settle;
    settle = null;
    previous(null);
  } else {
    returnFocus = /** @type {HTMLElement | null} */ (document.activeElement);
  }
  $('dlg-title').textContent = title;
  setHTML($('dlg-body'), body);
  const btns = $('dlg-btns');
  btns.className = 'btn-row' + (buttons.length === 1 ? ' one' : buttons.length > 2 ? ' stack' : '');
  setHTML(
    btns,
    html`${buttons.map(
      b =>
        html`<button
          class="btn ${b.danger ? 'danger' : b.primary ? 'solid' : 'ghost'}"
          value="${b.value}"
          ${b.primary ? html`autofocus` : ''}
        >
          ${b.label}
        </button>`,
    )}`,
  );
  return new Promise(resolve => {
    settle = resolve;
    dlg.returnValue = '';
    if (!dlg.open) dlg.showModal();
    if (history && !inHistory) {
      inHistory = true;
      history.push(() => {
        closingFromHistory = true;
        dlg.close('');
      });
    }
  });
}
