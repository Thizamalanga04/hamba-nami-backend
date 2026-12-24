/* How the page tells the owner what is happening: the short message under each step, buttons that are busy
   waiting for something, and distances and dates in words. Screen readers hear the messages too: progress and good news
   politely when they finish speaking (role="status"), problems straight away (role="alert"). */

/** @typedef {'info' | 'good' | 'bad'} MessageKind */

/**
 * @param {HTMLElement} slot a message slot in the page (<p class="msg">)
 * @param {string} text an empty text hides the slot
 * @param {MessageKind} [kind]
 */
export function showMessage(slot, text, kind = 'info') {
  // the role is set before the text, so the reader announces the new text with the right urgency
  slot.setAttribute('role', kind === 'bad' ? 'alert' : 'status');
  slot.className = `msg ${kind}`;
  slot.textContent = text;
}

/** @param {HTMLElement} slot */
export const clearMessage = slot => showMessage(slot, '');

/**
 * Mark a button as busy (waiting for the server, or reading). Unlike `disabled`, the button keeps keyboard focus;
 * the click handler checks isBusy() so a second press does not send the same thing twice.
 * @param {HTMLElement} button
 * @param {boolean} busy
 */
export function setBusy(button, busy) {
  if (busy) button.setAttribute('aria-disabled', 'true');
  else button.removeAttribute('aria-disabled');
}

/** @param {HTMLElement} button */
export const isBusy = button => button.getAttribute('aria-disabled') === 'true';

/**
 * A length for the owner, e.g. "4.2 km". (Distances only: the app never shows travel times.)
 * @param {unknown} metres
 * @returns {string} '' when there is no length to show
 */
export const formatKm = metres =>
  typeof metres === 'number' && Number.isFinite(metres) && metres > 0 ? `${(metres / 1000).toFixed(1)} km` : '';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * A day for the owner, e.g. "22 Dec 2026", on this phone's calendar. Never a clock time: the app shows no times.
 * @param {number | string} when ms or an ISO date
 * @returns {string} '' when it is not a date
 */
export function formatDate(when) {
  const date = new Date(when);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}`;
}
