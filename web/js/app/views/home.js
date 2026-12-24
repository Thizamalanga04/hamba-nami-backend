/* Home: "Where to?", your saved places, your trips, where you are, the trip you probably take now ("Going to
   Warwick?", else "Heading to work?") and the taxis you can walk to. Elsewhere in South Africa: "Hamba nami does not
   know the taxi routes here yet", with Ask for routes here (only a ~5 km area is sent) and Add a taxi route I ride. */
import { dist, inBox } from '../../geo.js';
import { nearby, plan as planRoutes } from '../../planner.js';
import { say } from '../../shared/announce.js';
import { cellOf, SERVICE_BOX } from '../../shared/community-rules.js';
import { $ } from '../../shared/dom.js';
import { PROVINCE_NAMES, provinceAt } from '../../shared/provinces.js';
import { html, icon, nothing, setHTML } from '../../shared/html.js';
import { hideToast, isToastShown, toast } from '../../shared/toast.js';
import { chooseDestination, openPick, openSearch } from '../actions.js';
import { sendAsRider } from '../account.js';
import { fitTo } from '../camera.js';
import { DISTANCE } from '../config.js';
import { startGPS } from '../gps.js';
import { isMapReady } from '../mapview.js';
import { lineById, origin, routeStatus } from '../planning.js';
import { invalidate, onRender, registerView } from '../render.js';
import { S, storage } from '../state.js';
import { introShowing } from '../intro.js';
import { ADD_ROUTE } from './record.js';
import { wordsFor } from './review.js';
import { leastSureLine, statusBadge, statusTag } from '../status.js';
import { summary, shortName } from '../trip.js';
import { homeTrips, likelyTrip, planTrip, renderTripsRow, tripName } from '../tripsui.js';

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

/** @typedef {import('../../planner.js').Option} Option */
/** @typedef {import('../../shared/community-rules.js').Trip} Trip */

/** Best taxi routes for the home card, worked out again only when the start, the destination or the preference
    changes (a few are kept: the card may try your usual trip, then Work). */
const plans = new Map();

/** The best way by taxi from `from` to `to`, or null when there is none (or it is close enough to walk). */
function bestByTaxi(
  /** @type {import('../../geo.js').LngLat} */ from,
  /** @type {import('../../geo.js').LngLat} */ to,
) {
  const key = [from.map(n => n.toFixed(4)), to, S.pref].join('|');
  if (!plans.has(key)) {
    if (plans.size >= 4) plans.clear();
    const best = planRoutes(S.graph, from, to, S.pref)[0];
    plans.set(key, best && !best.walkOnly ? best : null);
  }
  return /** @type {Option | null} */ (plans.get(key));
}

/**
 * The card on home: the trip the rider usually takes about now ("Going to Warwick?"), else "Heading to work?".
 * "No" puts it away until the app is opened again.
 * @returns {{ trip: Trip | null, option: Option } | null}
 */
function homeSuggestion() {
  if (S.home.suggestionDismissed || !S.graph) return null;
  const O = origin();
  const trip = likelyTrip();
  const tripStart = trip && (trip.from || O);
  const tripOption = trip && tripStart && bestByTaxi(tripStart.p, trip.to.p);
  if (trip && tripOption) return { trip, option: tripOption };
  const work = S.saved.work;
  if (!O || !work || dist(O.p, work.p) < DISTANCE.atPlace) return null; // you are at work already
  const option = bestByTaxi(O.p, work.p);
  return option ? { trip: null, option } : null;
}

/** The card's trip when it shows one ("Take a taxi" plans it), else null (it plans the trip to Work). */
let suggestedTrip = /** @type {Trip | null} */ (null);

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
  // a destination already in "Your trips" (from your location) is not shown twice
  const inTrips = new Set(homeTrips().flatMap(t => (t.from ? [] : [t.to.name])));
  const recent = S.recent.slice(0, 4).map((r, i) =>
    inTrips.has(r.name)
      ? nothing
      : html`<button type="button" class="cc" data-action="recent" data-i="${i}">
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

/* ---------- elsewhere in South Africa: ask for routes here ---------- */

/** The province the rider is in when that is in South Africa but outside the area Hamba nami covers, else ''. */
function elsewhereInSA() {
  if (S.gps !== 'outside' || !S.here || inBox(S.here.p, SERVICE_BOX)) return '';
  return provinceAt(S.here.p) || '';
}

/**
 * The ask card's state, for one ~5 km cell only (cell: its "lng,lat"): words after asking (or while sending), and
 * whether they are an error. When the rider moves into another cell the card starts fresh.
 */
const ask = { cell: '', sending: false, said: '', err: false };

/** The ~5 km cells this phone asked for already, as "lng,lat" (kept on the phone; Delete my data clears them). */
const askedCells = () => /** @type {string[]} */ (storage.get('asked', [], Array.isArray));

const SOONER = 'The more riders ask, the sooner routes come here.';
const ASKED = `Asked. ${SOONER}`;
const ASKED_BEFORE = `You asked for this area already. ${SOONER}`;

/** The card follows the cell the rider is in now: "Asked" only for a cell this phone asked for. */
function askFor(/** @type {string} */ cell) {
  if (ask.cell === cell) return;
  Object.assign(ask, { cell, sending: false, said: askedCells().includes(cell) ? ASKED : '', err: false });
}

/** Note on the phone that this cell was asked for. @param {string} key */
const noteAsked = key => storage.set('asked', [key, ...askedCells().filter(k => k !== key)].slice(0, 50));

/** "Ask for routes here": sends only the middle of the ~5 km cell the rider is in (POST /api/asks). */
async function askForRoutes() {
  if (!S.here) return;
  const cell = cellOf(S.here.p);
  const key = cell.join(',');
  askFor(key);
  if (ask.sending) return;
  if (askedCells().includes(key)) {
    Object.assign(ask, { said: ASKED_BEFORE, err: false });
    say(ask.said);
    invalidate();
    return;
  }
  Object.assign(ask, { sending: true, said: 'Sending…', err: false });
  invalidate();
  /** @type {{ said: string, err: boolean }} */
  let result;
  try {
    const answer = await sendAsRider('asks', { method: 'POST', body: { p: cell } });
    noteAsked(key);
    // the server counts one ask per rider per area: it says so when this one was asked for before
    result = { said: answer && answer.already === true ? ASKED_BEFORE : ASKED, err: false };
  } catch (err) {
    result = { said: wordsFor(err), err: true };
  }
  if (ask.cell !== key) return; // the rider moved on to another area meanwhile: that card starts fresh
  Object.assign(ask, result, { sending: false });
  say(ask.said);
  invalidate();
}

/** The card for a rider elsewhere in South Africa. @param {string} province its code */
function renderElsewhereCard(province) {
  const name = /** @type {Record<string, string>} */ (PROVINCE_NAMES)[province] || '';
  setHTML(
    $('locCard'),
    html`<h2 class="card-title">Hamba nami does not know the taxi routes here yet</h2>
      <p>Hamba nami started in Durban${name ? html`. You are in <b>${name}</b>` : ''}. Help bring the taxi routes here.</p>
      <div class="ask-btns">
        <button type="button" class="btn solid" id="ask-here" data-action="ask-routes" aria-describedby="ask-what">
          ${icon('pin')}Ask for routes here
        </button>
        <p class="fine" id="ask-what">Sends only a rough area, about 5 km.</p>
        <p class="ask-said ${ask.err ? 'err' : ''}">
          ${ask.said && !ask.sending ? icon(ask.err ? 'report' : 'check') : nothing}${ask.said}
        </p>
        <button type="button" class="btn ghost" id="ask-add" data-action="add-route">${icon('record')}${ADD_ROUTE}</button>
      </div>`,
  );
}

function renderLocationCard() {
  const card = $('locCard');
  const province = elsewhereInSA();
  card.classList.toggle('ask-card', !!province);
  if (province && S.here) {
    askFor(cellOf(S.here.p).join(','));
    card.hidden = false;
    renderElsewhereCard(province);
    return;
  }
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

/** How sure a suggested route is (owner rule: every taxi line says so): as sure as its least sure taxi. */
function sureOf(/** @type {import('../../planner.js').Option} */ option) {
  const kind = routeStatus(option);
  return kind ? html`<p class="sg-sure">${statusBadge(kind)}</p>` : nothing;
}

function renderSuggestion() {
  const shown = homeSuggestion();
  const card = $('suggest');
  suggestedTrip = shown && shown.trip;
  card.hidden = !shown;
  if (!shown) return;
  const trip = shown.trip;
  setHTML(
    card,
    html`<div class="sg">
        <span class="sgi" aria-hidden="true">${icon(trip ? (trip.saved ? 'star-on' : 'hist') : 'work')}</span>
        <div>
          <h2 class="card-title">${trip ? `Going to ${tripName(trip)}?` : 'Heading to work?'}</h2>
          <p class="sub" id="sg-route">${summary(shown.option)}</p>
          ${sureOf(shown.option)}
        </div>
      </div>
      <div class="btn-row">
        <button type="button" class="btn ghost" id="sg-no" data-action="suggest-no">No</button
        ><button type="button" class="btn solid" id="sg-go" data-action="suggest-go">Take a taxi</button>
      </div>`,
  );
}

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
          ><small
            ><span class="parts"
              ><span>Stand on ${n.road || 'the main road'}</span>${
                n.lines.length > 1
                  ? html`<span><span class="sr-only">, </span>${n.lines.length} taxi lines</span>`
                  : nothing
              }</span
            ></small
          ></span
        >${statusTag(leastSureLine(n.lines.map(lineById)))}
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
    const net = /** @type {import('../../planner.js').Network} */ (S.net);
    all = html`${pairs(net.lines).map(({ first: L, both }) => {
      // the row stands for both directions: it shows the less sure of the two (a CHECK on either one warns)
      const shown = leastSureLine(both) || L;
      return html`<button type="button" class="li" data-action="line" data-id="${L.id}">
        <span class="lic taxi">${icon('taxi')}</span>
        <span class="lt"><b>${shortName(L.fromName || 'Pick-up')} ↔ ${shortName(L.toward)}</b
          ><small class="two"
            >${L.via && L.via.length ? `Via ${L.via.slice(0, 3).join(', ')}` : 'Route from a taxi permit'}</small
          ></span
        >${statusTag(shown)}
      </button>`;
    })}`;
  }
  setHTML(list, html`${rows}${note}${all}`);
}

/**
 * The lines in pairs of places: a line and the one back the other way are one row ("Montclair ↔ Durban CBD"). The
 * ends are matched by their short names, as the rider reads them ("Durban CBD (Warwick ranks)" is "Durban CBD").
 * @template {{ fromName?: string, from?: string, toward: string }} L
 * @param {L[]} lines
 * @returns {Array<{ first: L, both: L[] }>}
 */
export function pairs(lines) {
  /** @type {Map<string, { first: L, both: L[] }>} */
  const byPlaces = new Map();
  for (const L of lines) {
    const key = [shortName(L.fromName || L.from), shortName(L.toward)]
      .map(name => name.toLowerCase())
      .sort()
      .join('|');
    const pair = byPlaces.get(key);
    if (pair) pair.both.push(L);
    else byPlaces.set(key, { first: L, both: [L] });
  }
  return [...byPlaces.values()];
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

/** The screens where pressing and holding the map does something (actions.js dropPin): the tip belongs there. */
const TIP_VIEWS = new Set(['home', 'preview']);
/** a tip is on its way (it waits for a free moment) */
let tipWaiting = false;

/**
 * Touch phones, first visit: one tip about pressing and holding the map, shown only while the map is in view, and
 * never over a question or another message (it would push away a "Try again" or "What's new" button).
 */
function firstVisitTip() {
  // not behind the first-run intro: the tip waits until the rider is in the app (the intro redraws when it ends)
  if (tipWaiting || !S.net || introShowing() || storage.get('tip', false) || !matchMedia('(pointer: coarse)').matches)
    return;
  tipWaiting = true;
  const tryTip = () => {
    if (S.view !== 'home') {
      tipWaiting = false; // asked again when home is back
      return;
    }
    if (isToastShown() || document.querySelector('dialog[open]')) {
      setTimeout(tryTip, 1000);
      return;
    }
    tipWaiting = false;
    storage.set('tip', true);
    toast('Tip: press and hold the map to choose an exact spot.', { ms: 5000, tag: 'map-tip' });
  };
  setTimeout(tryTip, 1500);
}

// the tip goes when the map is covered (search, Check routes) or pressing it does nothing there (pick, Go mode)
onRender(() => {
  if (!TIP_VIEWS.has(S.view)) hideToast('map-tip');
});

registerView('home', () => {
  renderChips();
  renderTripsRow();
  renderLocationCard();
  renderSuggestion();
  renderNear();
  frameHome();
  firstVisitTip();
});

/** Taps on the home screen. */
export const homeActions = {
  'ask-routes'() {
    askForRoutes();
  },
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
    if (suggestedTrip) planTrip(suggestedTrip);
    else chooseDestination(S.saved.work);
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
