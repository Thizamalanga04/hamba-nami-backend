/* Route preview: the best way to go (number of taxis, where to stand, which taxi), the other options, Share and Go. */
import { $ } from '../../shared/dom.js';
import { html, icon, nothing, setHTML } from '../../shared/html.js';
import { openPick, openSearch, selectOption, swap } from '../actions.js';
import { fitTrip } from '../camera.js';
import { startGPS } from '../gps.js';
import { isMapReady } from '../mapview.js';
import { focusOnOpen } from '../nav.js';
import { origin, plan, planIsStale, planVersion, routeStatus } from '../planning.js';
import { registerView } from '../render.js';
import { S } from '../state.js';
import { statusBadge } from '../status.js';
import { changesText, PREFERENCES, rides, summary, towardText, tripIcons } from '../trip.js';
import { fareWords, legLines, PRICE_SOON, rand, stepFare, tripFare } from '../fares.js';

/** @typedef {import('../../planner.js').Option} Option */

/** Said when location is on but outside the area, and no start is chosen. */
export const OUTSIDE_START =
  'You are outside the area Hamba nami knows. Pick where you start on the map, or search a start place.';

/** The trip as a row of icons. `mini` is the small version in the list of other routes. */
function strip(/** @type {Option} */ o, mini = false) {
  const nodes = tripIcons(o).map(n => {
    if (n.type === 'link') {
      return n.style === 'change'
        ? html`<span class="k chg">${icon('change')}</span>`
        : html`<span class="k ${n.style === 'walk' ? 'walk' : ''}"></span>`;
    }
    const label = n.type === 'taxi' && n.label ? n.label : '';
    return html`<span class="n ${n.type}"><span class="c">${icon(n.type)}</span><span class="l">${label}</span></span>`;
  });
  return html`<span class="strip ${mini ? 'mini' : ''}" aria-hidden="true">${nodes}</span>`;
}

/** "Stand on Kenyon Howden Road, take a taxi toward Durban CBD." with the road and the sign in bold. */
function viaHTML(/** @type {Option} */ o) {
  if (o.walkOnly) return html`It is close enough to walk.`;
  const parts = rides(o).map(
    (l, i) =>
      html`${i === 0 ? 'Stand on' : 'Change on'} <b>${l.boardRoad || 'the main road'}</b>, take a taxi toward
        <b>${towardText(l)}</b>`,
  );
  return html`${parts.map((p, i) => html`${i ? '. ' : ''}${p}`)}.`;
}

/**
 * What each taxi costs, icon first: "R 18" once the owner confirmed the price with the association, else "Price: coming
 * soon"; with two taxis or more, "R 36 in all" only when every one of them has a confirmed price.
 */
function faresList(/** @type {Option} */ o) {
  if (o.walkOnly) return nothing;
  const r = rides(o);
  const rows = r.map((leg, i) => {
    const fare = stepFare(legLines(leg));
    return html`<li class="fare ${fare ? 'known' : 'soon'}">
      ${icon('coin')}<span
        >${r.length > 1 ? html`<span class="fare-who">Taxi ${i + 1} ·</span> ` : nothing}${
          fare ? html`<b>${fareWords(fare)}</b>` : PRICE_SOON
        }</span
      >
    </li>`;
  });
  const total = r.length > 1 ? tripFare(o) : null;
  return html`${rows}${
    total === null
      ? nothing
      : html`<li class="fare total">${icon('coin')}<span><b>${rand(total)} in all</b></span></li>`
  }`;
}

function renderBest(/** @type {Option} */ o) {
  const r = rides(o);
  $('total').textContent = o.walkOnly ? '' : String(r.length);
  $('total-unit').textContent = o.walkOnly ? 'Walk there' : r.length === 1 ? 'taxi' : 'taxis';
  $('count').textContent = o.walkOnly ? '' : changesText(o);
  setHTML($('via'), viaHTML(o));
  $('fares').hidden = !!o.walkOnly;
  setHTML($('fares'), faresList(o));
  // How sure the route is: as sure as its least sure taxi (a CHECK warning wins), always said (owner rule). It sits on
  // the first line, beside "1 taxi", so it shows on every screen without scrolling, above Save, Share and Go now.
  const sure = routeStatus(o);
  setHTML($('sure'), sure ? statusBadge(sure) : nothing);
  $('tag').hidden = S.sel !== 0;
  setHTML($('tag'), S.sel === 0 ? html`<span class="best">Best</span> ${PREFERENCES[S.pref]}` : nothing);
  setHTML($('strip'), strip(o));
  const notes = [];
  if (r[0] && r[0].lines && r[0].lines.length > 1) notes.push(`${r[0].lines.length} taxi lines pass where you stand`);
  // riders check the routes: one tap from a route to saying whether taxis really go this way (views/review.js)
  const check = r[0]
    ? html`<button type="button" class="link" data-action="review-line" data-line="${r[0].line}">
        Is this route right?
      </button>`
    : nothing;
  setHTML($('also'), html`${notes.join(' · ')}${notes.length && r[0] ? ' · ' : ''}${check}`);
}

function renderAlternatives() {
  const box = $('alts');
  box.hidden = S.opts.length < 2;
  if (box.hidden) return;
  // The list is only rebuilt when the routes change. Choosing one just marks it, so the button you pressed keeps
  // the keyboard focus (and a screen reader stays where it was).
  setHTML(
    box,
    html`<h2 class="cap eyebrow">Ways to go</h2>
      ${S.opts.map((x, i) => {
        const rr = rides(x);
        const sure = routeStatus(x);
        // where you stand tells two ways apart that go toward the same place
        const stand = rr[0] && rr[0].boardRoad ? `Stand on ${rr[0].boardRoad} · ` : '';
        // "Toward Chatsworth Centre · via Glen Road": the roads it goes via tell the ways apart, so a part that does
        // not fit moves to the next line whole, never cut short
        const parts = summary(x).split(' · ');
        return html`<button type="button" class="alt" data-action="select" data-i="${i}" aria-pressed="false">
          <span class="t">${x.walkOnly ? 'Walk' : html`${rr.length}<small>${rr.length === 1 ? 'taxi' : 'taxis'}</small>`}</span>
          <span class="d">
            <span class="v"
              ><span class="parts">${parts.map(part => html`<span>${part}</span>`)}</span></span
            >
            <span class="g"
              >${i === 0 ? html`<span class="best">Best</span> ` : nothing}${stand}${changesText(x)}${
                sure ? html` ${statusBadge(sure)}` : nothing
              }</span
            >
            ${strip(x, true)}
          </span>
        </button>`;
      })}`,
  );
  box.querySelectorAll('.alt').forEach((b, i) => {
    b.classList.toggle('sel', i === S.sel);
    b.setAttribute('aria-pressed', String(i === S.sel));
  });
}

function renderNoRoute() {
  const card = $('noroute');
  const O = origin();
  if (!O && S.gps === 'outside') {
    // location is on, but the rider is outside the area: "turn on location" would not help
    setHTML(
      card,
      html`<h2 class="card-title">Where are you starting?</h2>
        <p>${OUTSIDE_START}</p>
        <div class="btn-row stack">
          <button type="button" class="btn ghost" id="nrPick" data-action="pick-from">${icon('pin')}Choose on map</button>
          <button type="button" class="btn solid" id="nrSearch" data-action="search-from">${icon('search')}Search start</button>
        </div>`,
    );
    return;
  }
  if (!O) {
    setHTML(
      card,
      html`<h2 class="card-title">Where are you starting?</h2>
        <p>Turn on location, search your street, or choose the spot on the map.</p>
        <div class="btn-row">
          <button type="button" class="btn ghost" data-action="no-route-gps">Use my location</button>
          <button type="button" class="btn solid" id="nrSearch" data-action="search-from">Search start</button>
        </div>`,
    );
    return;
  }
  if (S.netFailed && !S.graph) {
    setHTML(
      card,
      html`<h2 class="card-title">Could not load taxi routes</h2>
        <p>Check your internet connection and try again.</p>
        <div class="btn-row one">
          <button type="button" class="btn solid" data-action="reload">Try again</button>
        </div>`,
    );
    return;
  }
  if (S.planning) {
    setHTML(
      card,
      html`<div class="planning" role="status">
        <span class="spinner" aria-hidden="true"></span>
        <span class="later">Finding the way…</span>
      </div>`,
    );
    return;
  }
  setHTML(
    card,
    html`<h2 class="card-title">No taxi route we know of yet</h2>
      <p>
        The taxi lines mapped so far run along Kenyon Howden Road, South Coast Road and toward the CBD and Chatsworth. Try
        a place near one of those roads. If you ride a taxi there, record your ride so we can add it.
      </p>
      <div class="btn-row">
        <button type="button" class="btn ghost" data-action="search-from">Change start</button>
        <button type="button" class="btn solid" data-action="search-to">Change destination</button>
      </div>`,
  );
}

/** The map shows the whole chosen trip each time new routes arrive or you choose another one. */
let framed = '';

registerView('preview', () => {
  if (planIsStale()) plan(); // e.g. the first GPS fix or the taxi lines arrived while another screen was open
  const O = origin();
  $('fromName').textContent = O ? (O.kind === 'gps' ? 'Your location' : O.name) : 'Choose start';
  $('toName').textContent = S.to ? S.to.name : '';
  /** @type {HTMLSelectElement} */ ($('pref')).value = S.pref;
  const o = S.opts[S.sel];
  $('best').hidden = !o;
  $('planBtns').hidden = !o;
  $('noroute').hidden = !!o;
  $('plan').setAttribute('aria-busy', String(S.planning));
  if (o) {
    renderBest(o);
    renderAlternatives();
  } else {
    $('alts').hidden = true;
    renderNoRoute();
  }
  const key = `${planVersion()}:${S.sel}`;
  if (key !== framed && isMapReady()) {
    framed = key;
    fitTrip();
  }
});

focusOnOpen('preview', () => $('back'));

/** Taps on the route preview. */
export const previewActions = {
  'search-from'() {
    openSearch('from');
  },
  swap,
  select(/** @type {DOMStringMap} */ d) {
    selectOption(Number(d.i));
  },
  'no-route-gps'() {
    startGPS(true);
  },
  'pick-from'() {
    openPick('from', 'preview');
  },
  /** Show the whole trip again after moving the map. */
  'fit-trip'() {
    fitTrip();
  },
};

/** For other screens: forget which trip the map last showed, so it frames it again. */
export const reframe = () => {
  framed = '';
};
