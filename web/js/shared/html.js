/* Safe HTML. Every value put into html`...` is escaped unless it is itself html`...` output,
   so text from map data, the network or storage can never become markup. setHTML() accepts only that output.
   This is the only file allowed to touch innerHTML (enforced by eslint.config.js). */

const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** @param {unknown} value */
export const escapeHTML = value =>
  String(value == null ? '' : value).replace(/[&<>"']/g, c => ENTITIES[/** @type {keyof ENTITIES} */ (c)]);

/** Markup that is known to be safe: made by html`` from escaped parts. */
export class SafeHTML {
  /** @param {string} value */
  constructor(value) {
    this.value = value;
    Object.freeze(this);
  }
  toString() {
    return this.value;
  }
}

/** @param {unknown} v @returns {string} */
function part(v) {
  if (v instanceof SafeHTML) return v.value;
  if (Array.isArray(v)) return v.map(part).join('');
  if (v == null || v === false) return '';
  return escapeHTML(v);
}

/**
 * Tagged template: html`<b>${name}</b>` escapes name. Arrays are joined; null, undefined and false render nothing.
 * @param {TemplateStringsArray} strings
 * @param {...unknown} values
 */
export function html(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) out += part(values[i]) + strings[i + 1];
  return new SafeHTML(out);
}

/** The empty fragment. */
export const nothing = new SafeHTML('');

const lastHTML = new WeakMap();

/**
 * Replace an element's content. Skips the DOM work when nothing changed, so focus and scroll stay put
 * when the same list is rendered again (for example on a GPS update).
 * @param {Element} el
 * @param {SafeHTML} content
 * @returns {boolean} whether the DOM changed
 */
export function setHTML(el, content) {
  if (!(content instanceof SafeHTML)) throw new TypeError('setHTML needs html`...` output, not a plain string');
  if (lastHTML.get(el) === content.value) return false;
  el.innerHTML = content.value;
  lastHTML.set(el, content.value);
  return true;
}

/**
 * One icon from the SVG sprite in the page (<symbol id="i-...">). Decorative: hidden from screen readers.
 * @param {string} id
 * @param {string} [cls]
 */
export const icon = (id, cls = '') =>
  html`<svg class="ic ${cls}" aria-hidden="true" focusable="false"><use href="#i-${id}"></use></svg>`;
