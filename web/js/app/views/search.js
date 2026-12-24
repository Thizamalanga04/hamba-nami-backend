/* Search: a place, street, suburb or rank, for the destination, the start, or your Home / Work.
   The place list (~1 MB) is loaded once, in the background a few seconds after start or when you first search. */
import { index, search } from '../../search.js';
import { say } from '../../shared/announce.js';
import { $ } from '../../shared/dom.js';
import { fetchJSON } from '../../shared/fetch.js';
import { html, icon, nothing, setHTML } from '../../shared/html.js';
import { choose, openPick, useMyLocation } from '../actions.js';
import { DEFAULT_START } from '../config.js';
import { startGPS } from '../gps.js';
import { back, focusOnOpen } from '../nav.js';
import { origin } from '../planning.js';
import { invalidate, registerView } from '../render.js';
import { S } from '../state.js';

/** @type {Promise<unknown> | null} */
let loading = null;

/** Load the place list once. Resolves with null if it cannot load (it is tried again next time). */
export function loadPlaces() {
  if (S.places) return Promise.resolve(S.places);
  if (!loading) {
    loading = fetchJSON('data/places.json', { timeout: 20000 })
      .then(data => {
        S.places = index(data);
        invalidate();
        return S.places;
      })
      .catch(() => {
        loading = null;
        if (S.view === 'search') invalidate();
        return null;
      });
  }
  return loading;
}

/** Shown above the search results. */
export const PLACES_AREA = 'Places in Durban south only for now.';

const PLACEHOLDER = {
  to: 'Where to?',
  from: 'Where are you starting?',
  home: 'Search your home street or suburb',
  work: 'Search where you work',
};

/** How each kind of place looks in the list: icon, icon colour, label. */
const KIND = {
  s: ['pin', 'hot', 'Suburb'],
  r: ['taxi', 'taxi', 'Taxi rank'],
  t: ['pin', '', 'Street'],
  b: ['taxi', 'blue', 'Station'],
  p: ['pin', '', ''],
};

/**
 * One row of the list.
 * @param {string} iconId
 * @param {string} iconClass
 * @param {string} name
 * @param {string} sub
 * @param {Record<string, string | number>} data the row's data-* attributes (data-action first)
 */
function row(iconId, iconClass, name, sub, data) {
  const attrs = Object.entries(data).map(([k, v]) => html` data-${k}="${v}"`);
  return html`<button type="button" class="li"${attrs}>
    <span class="lic ${iconClass}">${icon(iconId)}</span>
    <span class="lt"><b>${name}</b><small>${sub}</small></span>
  </button>`;
}

let session = -1;
let lastQuery = '';
/** @type {ReturnType<typeof setTimeout> | undefined} */
let countTimer;

function renderSearch() {
  const input = /** @type {HTMLInputElement} */ ($('q'));
  if (session !== S.search.session) {
    // a fresh search each time the screen opens
    session = S.search.session;
    input.value = '';
    lastQuery = '';
    input.placeholder = PLACEHOLDER[S.search.for];
    loadPlaces();
  }
  const q = input.value.trim();
  $('s-clear').hidden = !q;
  const purpose = S.search.for;

  // no words yet: quick choices
  const quick = [];
  if (!q) {
    if (purpose === 'from') {
      quick.push(
        S.here
          ? row('locate', 'blue', 'Your location', S.gps === 'on' ? 'Use GPS' : 'Outside the area', {
              action: 'search-gps',
            })
          : row('locate', 'blue', 'Use my location', 'Turn on GPS', { action: 'search-gps' }),
      );
    }
    quick.push(row('pin', 'hot', 'Choose on map', 'Move the map to the exact spot', { action: 'search-map' }));
    if (purpose === 'to' || purpose === 'from') {
      for (const key of /** @type {const} */ (['home', 'work'])) {
        const place = S.saved[key];
        if (place)
          quick.push(row(key, 'hot', key === 'home' ? 'Home' : 'Work', place.name, { action: 'search-saved', key }));
      }
      S.recent
        .slice(0, 5)
        .forEach((r, i) => quick.push(row('hist', '', r.name, r.sub || 'Recent', { action: 'search-recent', i })));
    }
  }
  setHTML($('s-quick'), html`${quick}`);

  let results = nothing;
  if (q) {
    if (!S.places) {
      // it failed before: try again when you change what you typed (not on every redraw, or it would never stop)
      if (!loading && q !== lastQuery) loadPlaces();
      results = loading
        ? html`<p class="fine" role="status">Loading places…</p>`
        : html`<p class="fine">Could not load the place list. Check your connection, or choose the spot on the map.</p>`;
    } else {
      const near = (origin() || DEFAULT_START).p;
      const found = search(S.places, q, near, 25);
      S.search.results = found;
      // the place list holds Durban south only (true wherever the rider is, for now)
      const area = html`<p class="s-area" id="s-area">${icon('info')}<span>${PLACES_AREA}</span></p>`;
      results = found.length
        ? html`${area}${found.map((e, i) => {
            const [ic, cls, label] = KIND[e.kind] || KIND.p;
            return row(ic, cls, e.name, [label || e.cat, e.area].filter(Boolean).join(' · '), {
              action: 'search-result',
              i,
            });
          })}`
        : html`${area}<p class="fine">Nothing found for “${q}”. Try a street or suburb name, or choose the spot on the map.</p>`;
      if (q !== lastQuery) announceCount(found.length);
    }
  }
  lastQuery = q;
  setHTML($('s-list'), results);
}

/** Screen readers hear how many places were found once typing pauses. */
function announceCount(/** @type {number} */ n) {
  clearTimeout(countTimer);
  countTimer = setTimeout(() => say(n ? `${n === 25 ? 'Many' : n} places found` : 'Nothing found'), 700);
}

registerView('search', renderSearch);
focusOnOpen('search', () => $('q'));

/** The search box and the arrow keys. */
export function bindSearch() {
  const input = /** @type {HTMLInputElement} */ ($('q'));
  input.addEventListener('input', invalidate);
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const first = /** @type {HTMLElement | null} */ ($('s-list').querySelector('[data-action="search-result"]'));
      if (first) first.click();
    }
  });
  // up and down arrows move between the search box and the rows
  $('search').addEventListener('keydown', e => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const items = [input, ...$('search').querySelectorAll('.li')];
    const at = items.indexOf(/** @type {any} */ (document.activeElement));
    if (at < 0) return;
    const next = items[Math.max(0, Math.min(items.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))];
    if (next !== items[at]) {
      e.preventDefault();
      /** @type {HTMLElement} */ (next).focus();
    }
  });
}

/** Taps on the search screen. */
export const searchActions = {
  'search-clear'() {
    const input = /** @type {HTMLInputElement} */ ($('q'));
    input.value = '';
    invalidate();
    input.focus();
  },
  'search-gps'() {
    if (!S.here) startGPS(true);
    back(useMyLocation);
  },
  'search-map'() {
    openPick(S.search.for, S.search.returnTo, true);
  },
  'search-saved'(/** @type {DOMStringMap} */ d) {
    choose(d.key === 'work' ? S.saved.work : S.saved.home);
  },
  'search-recent'(/** @type {DOMStringMap} */ d) {
    choose(S.recent[Number(d.i)]);
  },
  'search-result'(/** @type {DOMStringMap} */ d) {
    const e = S.search.results[Number(d.i)];
    if (!e) return;
    const label = (KIND[e.kind] || KIND.p)[2];
    choose({ name: e.name, p: [e.lon, e.lat], kind: e.kind, sub: [label, e.area].filter(Boolean).join(' · ') });
  },
};
