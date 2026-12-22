/* Small DOM helpers shared by the rider app and the owner page. */

/**
 * The element with this id. Throws if it is missing, so a renamed id fails loudly in tests, not silently on a phone.
 * @template {HTMLElement} [T=HTMLElement]
 * @param {string} id
 * @returns {T}
 */
export function $(id) {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} is missing from the page`);
  return /** @type {T} */ (el);
}

/**
 * @callback ActionHandler
 * @param {DOMStringMap} data the data-* attributes of the element that was activated
 * @param {HTMLElement} el
 * @param {Event} event
 * @returns {void}
 */

/**
 * Event delegation: one listener on a container, buttons say what they do with data-action="name".
 * Content inside the container can be re-rendered freely; nothing needs binding again.
 * @param {HTMLElement} root
 * @param {string} type event type, e.g. 'click'
 * @param {Record<string, ActionHandler>} handlers
 */
export function delegate(root, type, handlers) {
  root.addEventListener(type, event => {
    const target = /** @type {Element | null} */ (event.target);
    const el = /** @type {HTMLElement | null} */ (target && target.closest('[data-action]'));
    if (!el || !root.contains(el)) return;
    const fn = handlers[el.dataset.action || ''];
    if (fn) fn(el.dataset, el, event);
  });
}

/**
 * Save a file on the phone (or computer).
 * @param {Blob} blob
 * @param {string} name
 */
export function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 1000);
}

/**
 * A short buzz, where the phone supports it (not on iPhones).
 * @param {number | number[]} pattern
 */
export function vibrate(pattern) {
  try {
    if (navigator.vibrate) navigator.vibrate(pattern);
  } catch {
    /* not supported */
  }
}

/** Does the user ask for less motion? */
export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
