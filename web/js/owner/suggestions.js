/* A list of suggestions under a text box: places for the start and end, road names to add. Each suggestion is a
   real button, so it works with a tap, a keyboard and a screen reader alike. With a keyboard: the down arrow in
   the box moves to the first suggestion, up and down move between them, and Escape goes back to the box. */
import { delegate } from '../shared/dom.js';
import { html, nothing, setHTML } from '../shared/html.js';
import { say } from '../shared/announce.js';

/** @typedef {import('../shared/html.js').SafeHTML} SafeHTML */

/**
 * @template T
 * @typedef {object} SuggestionList
 * @property {(items: T[], emptyText?: string) => void} show show these suggestions (emptyText when there are none)
 * @property {() => void} clear
 * @property {() => T | undefined} first the top suggestion, for Enter in the box
 */

/**
 * @template T
 * @param {object} options
 * @param {HTMLInputElement} options.input the text box
 * @param {HTMLElement} options.list the <ul> under it
 * @param {(item: T) => SafeHTML} options.render what one suggestion shows
 * @param {(item: T) => void} options.onPick
 * @returns {SuggestionList<T>}
 */
export function createSuggestions({ input, list, render, onPick }) {
  /** @type {T[]} */
  let items = [];

  const buttons = () => /** @type {HTMLButtonElement[]} */ ([...list.querySelectorAll('button')]);

  function clear() {
    items = [];
    setHTML(list, nothing);
  }

  /** @param {T[]} next @param {string} [emptyText] */
  function show(next, emptyText = '') {
    const hadNone = items.length === 0;
    items = next;
    if (!items.length) {
      setHTML(list, emptyText ? html`<li class="opt-none">${emptyText}</li>` : nothing);
      return;
    }
    setHTML(
      list,
      html`${items.map(
        (item, i) =>
          html`<li>
            <button type="button" class="opt" data-action="pick" data-index="${i}">${render(item)}</button>
          </li>`,
      )}`,
    );
    // said once when the list appears, not on every letter typed
    if (hadNone) say(`${items.length} suggestion${items.length === 1 ? '' : 's'} below.`);
  }

  /**
   * @param {number} index
   * @param {boolean} byKeyboard keyboard users get focus back in the box; on a phone that would pop up the keyboard
   */
  function pick(index, byKeyboard) {
    const item = items[index];
    if (item === undefined) return;
    clear();
    if (byKeyboard) input.focus();
    onPick(item);
  }

  // a click made with Enter or Space has detail 0; a tap or mouse click counts its clicks (1 or more)
  delegate(list, 'click', {
    pick: (data, _el, event) => pick(Number(data.index), /** @type {MouseEvent} */ (event).detail === 0),
  });

  input.addEventListener('keydown', event => {
    if (!items.length) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      buttons()[0].focus();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      clear();
    }
  });

  list.addEventListener('keydown', event => {
    const all = buttons();
    const at = all.indexOf(/** @type {HTMLButtonElement} */ (document.activeElement));
    if (at < 0) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      all[Math.min(at + 1, all.length - 1)].focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      (at === 0 ? input : all[at - 1]).focus();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      input.focus();
      clear();
    }
  });

  return { show, clear, first: () => items[0] };
}
