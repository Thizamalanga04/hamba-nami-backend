/* Home: "Where to?", your saved places, where you are, "Heading to work?" and the taxis you can walk to. */
import { dist } from '../../geo.js';
import { nearby, plan as planTrip } from '../../planner.js';
import { $ } from '../../shared/dom.js';
import { html, icon, nothing, setHTML } from '../../shared/html.js';
import { toast } from '../../shared/toast.js';
import { chooseDestination, openPick, openSearch } from '../actions.js';
import { fitTo } from '../camera.js';
import { DISTANCE } from '../config.js';
import { startGPS } from '../gps.js';
import { isMapReady } from '../mapview.js';
import { origin } from '../planning.js';
import { invalidate, registerView } from '../render.js';
import { S, storage } from '../state.js';
import { summary, shortName } from '../trip.js';

/** @typedef {import('../../planner.js').NearbyLine} NearbyLine */

/** "Taxis near you", worked out again only when you have moved a little. */
const near = {
  /** @type {import('../../geo.js').LngLat | null} */ from: null,
  /** @type {unknown} */ graph: null,
  /** @type {NearbyLine[]} */ list: [],
};

function nearYou(/** @type {import('../../geo.js').LngLat} */ p) {
  if (near.graph !== S.graph || !near.from || dist(near.from, p) > DISTANCE.nearRefresh) {
    near.from = p;
    near.graph = S.graph;
    near.list = nearby(S.graph, p);
  }
  return near.list;
}

/** "Heading to work?": planned only when the start, Work or the preference changes. */
const suggestion = { key: '', /** @type {import('../../planner.js').Option | null} */ option: null };

function workSuggestion() {
  const O = origin();
  const work = S.saved.work;
  if (!O || !work || S.home.suggestionDismissed || !S.graph) return null;
  if (dist(O.p, work.p) < DISTANCE.atPlace) return null; // you are at work already
  const key = [O.p.map(n => n.toFixed(4)), work.p, S.pref].join('|');
  if (key !== suggestion.key) {
    suggestion.key = key;
    const best = planTrip(S.graph, O.p, work.p, S.pref)[0];
    suggestion.option = best && !best.walkOnly ? best : null;
  }
  return suggestion.option;
}

const LOCATION_CARD = {
  off: {
    title: 'Find taxis near you',
    text: 'Turn on location to see the taxi roads you can walk to.',
    button: 'Turn on location',
  },
  asking: { title: 'Finding you…', text: 'Allow location when your phone asks.', button: '' },
  denied: {
    title: 'Location is off',
    text: 'Search your street or suburb instead, or allow location in your browser settings.',
    button: 'Search my start',
  },
  outside: {
    title: 'You are outside Durban south',
    text: 'Hamba nami is being tested in Montclair, Woodlands, Yellowwood Park and Woodhaven. Search a start point there to try it.',
    button: 'Search a start',
  },
  unsupported: {
    title: 'Location not available',
    text: 'Search your street or suburb instead.',
    button: 'Search my start',
  },
};

function renderChips() {
  const saved = /** @type {const} */ (['home', 'work']).map(
    key =>
      html`<button type="button" class="cc" data-action="saved" data-key="${key}">
        ${icon(key)}${S.saved[key] ? (key === 'home' ? 'Home' : 'Work') : key === 'home' ? 'Set home' : 'Set work'}
      </button>`,
  );
  const recent = S.recent.slice(0, 4).map(
    (r, i) =>
      html`<button type="button" class="cc" data-action="recent" data-i="${i}">
          ${icon('hist')}<span class="clip">${shortName(r.name)}</span>
        </button>`,
  );
  setHTML(
    $('chips'),
    html`${saved}${recent}<button type="button" class="cc" data-action="pick-map">
        ${icon('pin')}Choose on map
      </button>`,
  );
}

function renderLocationCard() {
  const card = $('locCard');
  const msg = S.gps === 'on' ? null : LOCATION_CARD[S.gps];
  card.hidden = !msg;
  if (!msg) return;
  setHTML(
    card,
    html`<h2 class="card-title">${msg.title}</h2>
      <p>${msg.text}</p>
      ${
        msg.button
          ? html`<div class="btn-row one"><button type="button" class="btn solid" data-action="location-card">${msg.button}</button></div>`
          : nothing
      }`,
  );
}

function renderSuggestion() {
  const o = workSuggestion();
  $('suggest').hidden = !o;
  if (o) $('sg-route').textContent = summary(o);
}

/** An "estimated" tag: the short visible word, the whole word for screen readers. */
const estimatedTag = html`<span class="tagx" aria-hidden="true">EST.</span><span class="sr-only">, estimated</span>`;

function renderNear() {
  const list = $('near');
  const O = origin();
  if (S.netFailed && !S.graph) {
    list.removeAttribute('aria-busy');
    setHTML(
      list,
      html`<p class="fine">Could not load the taxi routes. Check your internet connection.</p>
        <div class="btn-row one">
          <button type="button" class="btn solid" data-action="reload">Try again</button>
        </div>`,
    );
    return;
  }
  if (!S.net || !S.graph) {
    // still loading: grey rows where the list will be, so the screen does not jump
    list.setAttribute('aria-busy', 'true');
    setHTML(list, html`${[0, 1, 2].map(() => html`<div class="skel" aria-hidden="true"></div>`)}`);
    $('nearCap').textContent = 'Taxi routes';
    return;
  }
  list.removeAttribute('aria-busy');
  const lines = O ? nearYou(O.p).slice(0, 5) : [];
  $('nearCap').textContent = O
    ? O.kind === 'gps'
      ? 'Taxis near you'
      : `Taxis near ${shortName(O.name)}`
    : 'Taxi routes mapped so far';
  const rows = lines.map(
    (n, i) =>
      html`<button type="button" class="li" data-action="near" data-i="${i}">
        <span class="lic taxi">${icon('taxi')}</span>
        <span class="lt"><b>Toward ${shortName(n.toward)}</b
          ><small>Stand on ${n.road || 'the main road'}${n.lines.length > 1 ? ` · ${n.lines.length} taxi lines` : ''}</small></span
        >${n.status === 'confirmed' ? nothing : estimatedTag}
      </button>`,
  );
  let note = nothing;
  let all = nothing;
  if (O && !lines.length) {
    note = html`<p class="fine">
      No taxi road we know of is within walking distance of ${O.kind === 'gps' ? 'you' : shortName(O.name)} yet. These are
      the routes mapped so far.
    </p>`;
  }
  if (!lines.length) {
    const seen = new Set();
    const net = /** @type {import('../../planner.js').Network} */ (S.net);
    all = html`${net.lines
      .filter(L => {
        const key = [L.fromName || L.from, L.toward].sort().join('|');
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .map(
        L =>
          html`<button type="button" class="li" data-action="line" data-id="${L.id}">
            <span class="lic taxi">${icon('taxi')}</span>
            <span class="lt"><b>${shortName(L.fromName || 'Pick-up')} ↔ ${shortName(L.toward)}</b
              ><small>${L.via && L.via.length ? `Via ${L.via.slice(0, 3).join(', ')}` : 'Route from a taxi permit'}</small></span
            >${L.status === 'confirmed' ? nothing : estimatedTag}
          </button>`,
      )}`;
  }
  setHTML(list, html`${rows}${note}${all}`);
}

/** Frame the map once: you and the taxi roads you can walk to, or every taxi line when we don't know where you are. */
function frameHome() {
  if (S.home.fitted || !isMapReady() || !S.net || !S.graph) return;
  if (S.gps === 'asking') return; // wait for the first fix, then frame around it
  S.home.fitted = true;
  const O = origin();
  if (O)
    fitTo(
      [
        O.p,
        ...nearYou(O.p)
          .slice(0, 3)
          .map(n => n.at),
      ],
      { maxZoom: 16 },
    );
  else
    fitTo(
      S.net.lines.flatMap(L => L.coords),
      { maxZoom: 13 },
    );
}

/** Touch phones, first visit: one tip about pressing and holding the map. */
function firstVisitTip() {
  if (!S.net || storage.get('tip', false) || !matchMedia('(pointer: coarse)').matches) return;
  storage.set('tip', true);
  setTimeout(() => {
    if (S.view === 'home') toast('Tip: press and hold the map to choose an exact spot.', { ms: 5000 });
  }, 1500);
}

registerView('home', () => {
  renderChips();
  renderLocationCard();
  renderSuggestion();
  renderNear();
  frameHome();
  firstVisitTip();
});

/** Taps on the home screen. */
export const homeActions = {
  saved(/** @type {DOMStringMap} */ d) {
    const key = d.key === 'work' ? 'work' : 'home';
    if (S.saved[key]) chooseDestination(S.saved[key]);
    else openSearch(key);
  },
  recent(/** @type {DOMStringMap} */ d) {
    chooseDestination(S.recent[Number(d.i)]);
  },
  'pick-map'() {
    openPick('to', 'home');
  },
  'location-card'() {
    if (S.gps === 'off') startGPS(true);
    else openSearch('from');
  },
  'suggest-no'() {
    S.home.suggestionDismissed = true;
    invalidate();
  },
  'suggest-go'() {
    chooseDestination(S.saved.work);
  },
  near(/** @type {DOMStringMap} */ d) {
    const n = near.list[Number(d.i)];
    const line = n && S.graph.byId[n.line];
    if (!line) return;
    const end = line.coords[line.coords.length - 1];
    chooseDestination({ name: line.toward, p: end, kind: 'stop' });
  },
  line(/** @type {DOMStringMap} */ d) {
    const line = d.id && S.graph.byId[d.id];
    if (!line) return;
    S.home.focusLine = line.id;
    invalidate();
    fitTo(line.coords, { maxZoom: 15 });
    toast(
      origin()
        ? 'This taxi line is not within walking distance. Search a place on it to plan a trip.'
        : 'Turn on location or search your start to see where to stand.',
    );
  },
};
