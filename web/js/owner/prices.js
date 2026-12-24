/* Prices: what one rider pays for one taxi line, one way (owner decision v0.17). Like the shelf labels in a shop:
   the owner may pencil in a price while checking it with the taxi association (a placeholder, which only the owner
   sees), and ticks "Confirmed with the association" once the association said so. Only then do riders see it; until
   then they see "Price: coming soon".
   Every line is here: the routes the owner published (permit routes, and riders' ways) and the estimated lines of
   data/network.json. A price saved for a line the app no longer has is listed too, so it can be cleared. */
import { openDialog } from '../shared/dialog.js';
import { $, delegate, reducedMotion } from '../shared/dom.js';
import { FetchError } from '../shared/fetch.js';
import { html, icon, nothing, setHTML } from '../shared/html.js';
import { clearFare, explainError, fares as loadFares, isGone, isNotLiveSite, saveFare } from './api.js';
import { loadNetwork } from './data.js';
import { clearMessage, isBusy, setBusy, showMessage } from './feedback.js';
import {
  countStates,
  countsInWords,
  formatRand,
  matchesSearch,
  parseRand,
  priceState,
  randInput,
} from './price-rules.js';
import { knownAssociations, publishedCount, publishedView } from './publish.js';

/** @typedef {import('./api.js').Fare} Fare */
/** @typedef {import('./price-rules.js').PriceState} PriceState */
/** @typedef {import('./data.js').Line} Line */

/**
 * One line on the Prices list.
 * @typedef {object} PriceLine
 * @property {string} id
 * @property {string} name
 * @property {'permit' | 'riders' | 'estimated' | 'gone'} kind
 * @property {string[]} words what the search looks in
 * @property {string} [replacedBy] estimated lines only: the published route riders see in its place
 */

/**
 * What Prices tells the rest of the page.
 * @typedef {object} PriceEvents
 * @property {() => void} onChange the numbers changed (the overview shows them)
 */

/** How each kind of line is named, and its icon. */
const KIND = {
  permit: { icon: 'doc', words: 'Permit route' },
  riders: { icon: 'users', words: 'Riders’ way, published' },
  estimated: { icon: 'road', words: 'Estimated line' },
  gone: { icon: 'warn', words: 'Not in the app now' },
};

/** How a price stands, in words with an icon (never colour alone). */
const STATE = {
  confirmed: { icon: 'check', words: 'Confirmed' },
  placeholder: { icon: 'edit', words: 'Placeholder' },
  none: { icon: 'coin', words: 'No price' },
};

/** The filter: its value, and the words before the count. */
const FILTERS = /** @type {const} */ ([
  { value: '', words: 'All lines' },
  { value: 'placeholder', words: 'Placeholders' },
  { value: 'confirmed', words: 'Confirmed' },
  { value: 'none', words: 'No price' },
]);

/** @type {'locked' | 'loading' | 'ok' | 'error' | 'local'} */
let listState = 'locked';
/** @type {Map<string, Fare>} by line */
let fares = new Map();
/** @type {Line[]} the estimated lines (none until data/network.json loaded) */
let estimated = [];
/** 'no': not loaded, 'yes', 'failed' (said once on the page) */
let haveEstimated = 'no';
/** Counts loads, so a slow answer never replaces a newer one. */
let asked = 0;
/** @type {PriceEvents} */
let events;

/**
 * Wire up the Prices view. Call once when the page starts; prices load once the page can act as the owner.
 * @param {PriceEvents} handlers
 */
export function startPrices(handlers) {
  events = handlers;
  $('pricesRefresh').addEventListener('click', () => loadPrices());
  // "Try again" under a load error: the same as the refresh button (which takes keyboard focus, as this one hides)
  $('pricesRetry').addEventListener('click', () => {
    $('pricesRefresh').focus();
    loadPrices();
  });
  $('priceSearch').addEventListener('input', () => renderList());
  $('priceFilter').addEventListener('change', () => renderList());
  const list = $('priceList');
  list.addEventListener('submit', event => {
    event.preventDefault();
    save(/** @type {HTMLFormElement} */ (event.target));
  });
  // typing in a price box the page refused takes the refusal away
  list.addEventListener('input', event => {
    const input = /** @type {HTMLInputElement} */ (event.target);
    if (input.name === 'price' && input.getAttribute('aria-invalid') === 'true')
      priceOk(/** @type {HTMLFormElement} */ (input.form));
  });
  delegate(list, 'click', {
    'clear-fare': (_data, el) => clear(/** @type {HTMLFormElement} */ (el.closest('form'))),
  });
  renderAll();
}

/**
 * The page has no owner access any more (the key was forgotten, or the server refused it): show the same calm
 * sentence as a page that never had access, ask the server for nothing, and keep no price, note or association on
 * the page.
 */
export function lockPrices() {
  asked += 1; // a load still on its way is not shown
  listState = 'locked';
  fares = new Map();
  $('pricesRefresh').hidden = true;
  setHTML($('priceList'), nothing);
  setHTML($('priceCounts'), nothing);
  setHTML($('priceAssociations'), nothing);
  /** @type {HTMLInputElement} */ ($('priceSearch')).value = '';
  renderAll();
  events.onChange();
}

/**
 * For the overview: how many lines have a confirmed price, of all lines.
 * @returns {{ state: typeof listState, count: number, total: number }}
 */
export function pricesSummary() {
  if (listState !== 'ok') return { state: listState, count: 0, total: 0 };
  const lines = allLines();
  const counts = countStates(
    lines.map(line => line.id),
    fares,
  );
  return { state: 'ok', count: counts.confirmed, total: lines.length };
}

/* ---------- loading ---------- */

/** Load (or load again) the prices, and the estimated lines once. */
export async function loadPrices() {
  const mine = ++asked;
  $('pricesRefresh').hidden = false;
  if (listState !== 'ok') {
    listState = 'loading';
    renderAll();
  }
  const network = haveEstimated === 'yes' ? null : loadNetwork();
  /** @type {Map<string, Fare>} */
  let loaded;
  try {
    loaded = await loadFares();
  } catch (error) {
    if (mine !== asked) return;
    fares = new Map();
    listState = isNotLiveSite(error) ? 'local' : 'error';
    renderAll(isNotLiveSite(error) ? '' : explainError(error));
    events.onChange();
    if (!(error instanceof FetchError)) throw error; // a bug, not the network: let the error log keep it
    return;
  }
  if (network) {
    try {
      estimated = (await network).lines ?? [];
      haveEstimated = 'yes';
    } catch {
      haveEstimated = 'failed'; // said on the page; asked again with the next load
    }
  }
  if (mine !== asked) return;
  fares = loaded;
  listState = 'ok';
  renderAll();
  events.onChange();
}

/** The published routes changed (publish.js loaded its list again): show them. */
export function publishedChanged() {
  if (listState === 'ok') renderAll();
}

/* ---------- the lines ---------- */

/** @returns {PriceLine[]} the published routes, then the estimated lines, then prices for lines the app lost */
function allLines() {
  const { published } = publishedView();
  /** @type {Map<string, string>} estimated line -> the published route that replaces it */
  const replacedBy = new Map();
  for (const line of published) for (const id of line.replaces ?? []) replacedBy.set(id, line.name);
  /** @type {PriceLine[]} */
  const lines = [];
  const seen = new Set();
  /** @param {Line} line */
  const wordsOf = line => [line.name, line.toward, ...(line.via ?? []), line.id].filter(Boolean);
  for (const line of published) {
    if (seen.has(line.id)) continue;
    seen.add(line.id);
    const kind = line.status === 'confirmed' || line.source === 'riders' ? 'riders' : 'permit';
    lines.push({ id: line.id, name: line.name || line.id, kind, words: wordsOf(line) });
  }
  for (const line of estimated) {
    if (seen.has(line.id)) continue;
    seen.add(line.id);
    lines.push({
      id: line.id,
      name: line.name || line.id,
      kind: 'estimated',
      words: wordsOf(line),
      replacedBy: replacedBy.get(line.id),
    });
  }
  // a price for a line neither list has (taken down, or a new map build): listed, so it can be cleared. Only once
  // both lists are in, or a line still loading would look lost
  const complete = haveEstimated === 'yes' && publishedCount().state === 'ok';
  for (const id of complete ? fares.keys() : []) {
    if (seen.has(id)) continue;
    seen.add(id);
    lines.push({ id, name: id, kind: 'gone', words: [id] });
  }
  return lines;
}

/* ---------- showing them ---------- */

/**
 * Show everything as it is now. Until the prices are loaded, one sentence says why.
 * @param {string} [why] why they could not load
 */
function renderAll(why = '') {
  if (listState !== 'ok') {
    const text = {
      locked: 'Prices show here once this page has owner access.',
      loading: 'Loading the prices…',
      local: 'Prices show here on the live site.',
      error: `Could not load the prices. ${why}`,
      ok: '',
    }[listState];
    showMessage($('pricesMsg'), text, listState === 'error' ? 'bad' : 'info');
    $('pricesRetry').hidden = listState !== 'error';
    $('pricesBody').hidden = true;
    return;
  }
  if (haveEstimated === 'failed') {
    showMessage(
      $('pricesMsg'),
      'The estimated lines could not load, so only published routes show. Load the prices again to try.',
      'bad',
    );
  } else clearMessage($('pricesMsg'));
  // the estimated lines failed: the same "Try again" loads them again
  $('pricesRetry').hidden = haveEstimated !== 'failed';
  $('pricesBody').hidden = false;
  renderCounts();
  renderList();
}

/** The counts at the top, and in the filter. */
function renderCounts() {
  const lines = allLines();
  const counts = countStates(
    lines.map(line => line.id),
    fares,
  );
  setHTML(
    $('priceCounts'),
    html`${icon('coin', 'inline')}<span><b>${countsInWords(counts)}</b> (${lines.length} lines)</span>`,
  );
  const select = /** @type {HTMLSelectElement} */ ($('priceFilter'));
  const chosen = select.value;
  /** @type {Record<string, number>} */
  const per = { '': lines.length, ...counts };
  setHTML(select, html`${FILTERS.map(f => html`<option value="${f.value}">${f.words} (${per[f.value]})</option>`)}`);
  select.value = chosen;
}

/**
 * What a row's summary says: the line, what kind it is, and its price now.
 * @param {PriceLine} line
 */
function summaryOf(line) {
  const fare = fares.get(line.id);
  const state = priceState(fare);
  const kind = KIND[line.kind];
  const price = state === 'none' ? '' : `${formatRand(fare?.cents)} · `;
  return html`${icon(kind.icon, 'price-kind-icon')}
    <span class="price-name"
      >${line.name}<small
        >${kind.words}${line.replacedBy ? ` · riders see “${line.replacedBy}” in its place` : ''}</small
      ></span
    >
    <span class="price-now ${state}">${icon(STATE[state].icon)}${price}${STATE[state].words}</span>
    ${icon('chevron', 'price-chev')}`;
}

/**
 * One line's row: the summary, and the form under it.
 * @param {PriceLine} line
 * @param {number} i its place in the list, for the fields' ids
 */
function rowOf(line, i) {
  const fare = fares.get(line.id);
  const state = priceState(fare);
  return html`<li class="price-row" data-line="${line.id}" data-state="${state}">
    <details>
      <summary class="price-sum">${summaryOf(line)}</summary>
      <form class="price-form" data-line="${line.id}" novalidate>
        <div class="price-field">
          <label for="pc-${i}">Price in rand</label>
          <div class="rand">
            <span class="rand-sign" aria-hidden="true">R</span>
            <input
              id="pc-${i}"
              name="price"
              inputmode="decimal"
              autocomplete="off"
              aria-describedby="ph-${i}"
              value="${randInput(fare?.cents)}"
            />
          </div>
          <p id="pe-${i}" class="msg" data-msg="price" role="status"></p>
          <p id="ph-${i}" class="fine">One rider, one way. Like 18 or 18.50.</p>
        </div>
        <label class="chk tick"
          ><input type="checkbox" name="confirmed" ${fare?.confirmed ? html`checked` : nothing} /> Confirmed with the
          association</label
        >
        <label for="pa-${i}">Taxi association <span class="label-opt">(optional)</span></label>
        <input
          id="pa-${i}"
          name="association"
          maxlength="80"
          autocomplete="off"
          list="priceAssociations"
          value="${fare?.association ?? ''}"
        />
        <label for="pn-${i}">Note <span class="label-opt">(only you see it)</span></label>
        <input id="pn-${i}" name="note" maxlength="120" autocomplete="off" value="${fare?.note ?? ''}" />
        <div class="rv-actions">
          <button type="submit" class="btn solid small">${icon('check')}Save</button>
          <button type="button" class="btn ghost small" data-action="clear-fare">${icon('trash')}Clear</button>
        </div>
        <p class="msg" data-msg="form" role="status"></p>
      </form>
    </details>
  </li>`;
}

/** The list, as the search and the filter ask. Rows the owner opened stay open, with what they typed. */
function renderList() {
  if (listState !== 'ok') return;
  const query = /** @type {HTMLInputElement} */ ($('priceSearch')).value.trim();
  const filter = /** @type {HTMLSelectElement} */ ($('priceFilter')).value;
  const lines = allLines();
  const shown = lines.filter(line => {
    const fare = fares.get(line.id);
    const words = [...line.words, fare?.association ?? ''];
    return (!filter || priceState(fare) === filter) && matchesSearch(words, query);
  });
  const kept = keepOpen();
  setHTML(
    $('priceList'),
    shown.length
      ? html`${shown.map(rowOf)}`
      : html`<li class="empty">
          ${icon('coin', 'empty-icon')}<span
            >${
              lines.length
                ? html`<b>No line matches.</b> Clear the search, or show all lines.`
                : html`<b>No taxi lines yet.</b> Publish a route from a taxi permit to price it.`
            }</span
          >
        </li>`,
  );
  kept();
  setHTML(
    $('priceAssociations'),
    html`${[...new Set([...knownAssociations(), ...[...fares.values()].map(f => f.association)])]
      .filter(Boolean)
      .map(name => html`<option value="${name}"></option>`)}`,
  );
  $('priceShown').textContent =
    shown.length === lines.length ? `${lines.length} lines.` : `Showing ${shown.length} of ${lines.length} lines.`;
}

/**
 * Remember the rows that are open (with what was typed in them, and where keyboard focus is), to open them again
 * after the list is drawn again.
 * @returns {() => void} puts them back
 */
function keepOpen() {
  const list = $('priceList');
  const active = /** @type {HTMLElement | null} */ (document.activeElement);
  const focusLine = list.contains(active) ? active?.closest('.price-row')?.getAttribute('data-line') : null;
  const focusName = active?.getAttribute('name') ?? (active?.tagName === 'SUMMARY' ? 'summary' : null);
  /** @type {Map<string, Record<string, string | boolean>>} */
  const open = new Map();
  for (const details of list.querySelectorAll('details[open]')) {
    const form = /** @type {HTMLFormElement} */ (details.querySelector('form'));
    open.set(form.dataset.line ?? '', {
      price: form.price.value,
      confirmed: form.confirmed.checked,
      association: form.association.value,
      note: form.note.value,
    });
  }
  return () => {
    for (const row of list.querySelectorAll('.price-row')) {
      const id = row.getAttribute('data-line') ?? '';
      const typed = open.get(id);
      const form = /** @type {HTMLFormElement} */ (row.querySelector('form'));
      if (typed) {
        /** @type {HTMLDetailsElement} */ (row.querySelector('details')).open = true;
        form.price.value = typed.price;
        form.confirmed.checked = typed.confirmed;
        form.association.value = typed.association;
        form.note.value = typed.note;
      }
      if (id === focusLine && focusName) {
        const target = focusName === 'summary' ? row.querySelector('summary') : form.elements.namedItem(focusName);
        /** @type {HTMLElement | null} */ (target)?.focus({ preventScroll: true });
      }
    }
  };
}

/**
 * Show one row as it is now (after a save or a clear), without drawing the list again.
 * @param {HTMLFormElement} form
 */
function refreshRow(form) {
  const id = form.dataset.line ?? '';
  const line = allLines().find(l => l.id === id);
  const row = /** @type {HTMLElement} */ (form.closest('.price-row'));
  const fare = fares.get(id);
  row.dataset.state = priceState(fare);
  if (line) setHTML(/** @type {HTMLElement} */ (row.querySelector('summary')), summaryOf(line));
  form.price.value = randInput(fare?.cents);
  form.confirmed.checked = fare?.confirmed === true;
  form.association.value = fare?.association ?? '';
  form.note.value = fare?.note ?? '';
  priceOk(form);
  renderCounts();
  events.onChange();
}

/**
 * Why the server said no, in plain words. A 404 with the server's own words is about the line (our server answered),
 * not "this is not the live site".
 * @param {unknown} error
 */
const why = error => (isGone(error) ? /** @type {FetchError} */ (error).body.error : explainError(error));

/* ---------- save and clear ---------- */

/**
 * Bring a message into view (on a phone the form can reach below the screen).
 * @param {HTMLElement} el
 */
const inView = el => el.scrollIntoView({ block: 'center', behavior: reducedMotion() ? 'auto' : 'smooth' });

/**
 * The price box was refused: say why right under it, mark the box (a red edge, and for screen readers "invalid"
 * with the reason), and bring it into view with keyboard focus in it.
 * @param {HTMLFormElement} form
 * @param {string} text
 */
function priceProblem(form, text) {
  const input = /** @type {HTMLInputElement} */ (form.price);
  const slot = /** @type {HTMLElement} */ (form.querySelector('[data-msg="price"]'));
  clearMessage(/** @type {HTMLElement} */ (form.querySelector('[data-msg="form"]')));
  showMessage(slot, text, 'bad');
  input.setAttribute('aria-invalid', 'true');
  input.setAttribute('aria-describedby', `${slot.id} ${input.id.replace('pc-', 'ph-')}`);
  input.focus({ preventScroll: true });
  inView(input);
}

/**
 * The price box is fine (again): no refusal under it.
 * @param {HTMLFormElement} form
 */
function priceOk(form) {
  const input = /** @type {HTMLInputElement} */ (form.price);
  input.removeAttribute('aria-invalid');
  input.setAttribute('aria-describedby', input.id.replace('pc-', 'ph-'));
  clearMessage(/** @type {HTMLElement} */ (form.querySelector('[data-msg="price"]')));
}

/** @param {HTMLFormElement} form */
async function save(form) {
  const id = form.dataset.line ?? '';
  const slot = /** @type {HTMLElement} */ (form.querySelector('[data-msg="form"]'));
  const button = /** @type {HTMLElement} */ (form.querySelector('button[type="submit"]'));
  if (isBusy(button)) return;
  const price = parseRand(form.price.value);
  if ('error' in price) {
    priceProblem(form, price.error);
    return;
  }
  const confirmed = form.confirmed.checked;
  const association = form.association.value.trim();
  const note = form.note.value.trim();
  if (price.cents === null && (confirmed || (!association && !note))) {
    priceProblem(
      form,
      confirmed
        ? 'Type the price before you tick “Confirmed with the association”.'
        : 'Type a price first. To take a price away, press Clear.',
    );
    return;
  }
  priceOk(form);
  clearMessage(slot);
  setBusy(button, true);
  showMessage(slot, 'Saving…');
  /** @type {Fare} */
  let kept;
  try {
    kept = await saveFare(id, { cents: price.cents, confirmed, association, note });
  } catch (error) {
    showMessage(slot, `Could not save it. ${why(error)}`, 'bad');
    inView(slot);
    if (!(error instanceof FetchError)) throw error;
    return;
  } finally {
    setBusy(button, false);
  }
  fares.set(id, kept);
  refreshRow(form);
  const state = priceState(kept);
  showMessage(
    slot,
    state === 'confirmed'
      ? `Saved. Riders see ${formatRand(kept.cents)}.`
      : state === 'placeholder'
        ? 'Saved as a placeholder. Riders see “Price: coming soon” until you tick Confirmed.'
        : 'Saved. This line has no price yet: riders see “Price: coming soon”.',
    'good',
  );
}

/** @param {HTMLFormElement} form */
async function clear(form) {
  const id = form.dataset.line ?? '';
  const slot = /** @type {HTMLElement} */ (form.querySelector('[data-msg="form"]'));
  const button = /** @type {HTMLElement} */ (form.querySelector('[data-action="clear-fare"]'));
  if (isBusy(button)) return;
  const stored = fares.get(id);
  if (!stored) {
    refreshRow(form);
    showMessage(slot, 'Nothing is saved for this line.');
    return;
  }
  const name = allLines().find(l => l.id === id)?.name ?? id;
  const answer = await openDialog({
    title: 'Clear this price?',
    body: html`<p><b>${name}</b></p>
      <p>
        ${
          stored.confirmed
            ? 'Riders see “Price: coming soon” again in place of the price.'
            : 'The placeholder, the association and your note are removed.'
        }
      </p>`,
    buttons: [
      { label: 'Clear', value: 'clear', danger: true },
      { label: 'Keep it', value: 'keep', primary: true },
    ],
  });
  if (answer !== 'clear') return;
  setBusy(button, true);
  showMessage(slot, 'Clearing…');
  try {
    await clearFare(id);
  } catch (error) {
    // gone already (cleared from another phone): that is what the owner wanted
    if (!isGone(error)) {
      showMessage(slot, `Could not clear it. ${why(error)}`, 'bad');
      if (!(error instanceof FetchError)) throw error;
      return;
    }
  } finally {
    setBusy(button, false);
  }
  fares.delete(id);
  refreshRow(form);
  showMessage(slot, 'Cleared. Riders see “Price: coming soon”.', 'good');
}
