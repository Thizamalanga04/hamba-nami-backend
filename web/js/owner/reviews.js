/* Rider reviews: the taxi lines riders voted on, newest first. Opening one shows the line they voted on (gold on the
   map) and the other ways riders rode for it (one colour each, "Way 1", "Way 2"...), and every vote with the rider's
   nickname. Like a referee's desk for peer review, the owner can:
     - Hide a way riders suggested (riders stop seeing it and its votes stop counting), Block a rider (their votes
       weigh nothing), or Reset votes (start the line's review again);
     - "Use this way": the way goes into the route step of "Scan a permit" as map points about every 400 m, is drawn
       along the real roads, and once the owner has checked it on the map it is published as CONFIRMED BY RIDERS in
       place of the line voted on.
   Votes and ways come from the server as riders sent them; nicknames are shown as plain text, never as markup. */
import { $, delegate, reducedMotion } from '../shared/dom.js';
import { html, icon, nothing, setHTML } from '../shared/html.js';
import { openDialog } from '../shared/dialog.js';
import { FetchError } from '../shared/fetch.js';
import { toast } from '../shared/toast.js';
import { say } from '../shared/announce.js';
import { dist } from '../permit.js';
import { blockRider, explainError, getReview, hideSuggestion, isNotLiveSite, listReviews, resetVotes } from './api.js';
import { findLine, loadRoadMap } from './data.js';
import { openRiderWay } from './editor.js';
import { clearMessage, formatDate, formatKm, showMessage } from './feedback.js';
import { isPublishing, publishedView } from './publish.js';
import { scanProgress } from './scan.js';

/** @typedef {import('../geo.js').LngLat} LngLat */
/** @typedef {import('./data.js').Line} Line */
/** @typedef {import('./api.js').ReviewSummary} ReviewSummary */
/** @typedef {import('./api.js').ReviewDetail} ReviewDetail */
/** @typedef {import('./ownermap.js').ReviewView} ReviewView */
/** @typedef {import('../shared/community-rules.js').Review} Review */

/**
 * What the review list tells the rest of the page.
 * @typedef {object} ReviewEvents
 * @property {() => void} onChange what the map shows changed
 * @property {(points: number[][]) => void} fit show these points on the map
 * @property {(shown: boolean) => void} showMap a review was opened (true: the map is needed) or closed (false)
 */

/**
 * The line open in the review, with everything riders said about it.
 * @typedef {object} OpenReview
 * @property {string} id
 * @property {Line | null} line null when the line is no longer on the map (a route taken down)
 * @property {boolean} published
 * @property {string} name
 * @property {ReviewDetail} detail
 */

/** What riders decided, in words for the owner, with an icon of its own shape. */
const STATE = {
  none: { icon: 'vote', words: 'No votes' },
  open: { icon: 'vote', words: 'Riders have not decided yet' },
  confirmed: { icon: 'check', words: 'Confirmed by riders' },
  disputed: { icon: 'warn', words: 'Riders say this may be wrong' },
};

/** Why a rider said "not this way" (community-rules.js NO_REASONS). */
const REASONS = {
  'other-road': 'taxis take another road',
  'no-taxis': 'no taxis go this way',
  'other-end': 'it ends somewhere else',
  'other-start': 'they got in somewhere else',
};

/** @type {ReviewSummary[]} */
let summaries = [];
/** @type {'locked' | 'loading' | 'ok' | 'error' | 'local'} */
let listState = 'locked';
/** @type {OpenReview | null} */
let open = null;
/** @type {string | null} the way picked with Show: drawn bold */
let shownWay = null;
/** Counts list loads, so a slow answer never replaces a newer one. */
let listAsked = 0;
/** @type {ReviewEvents} */
let events;

/**
 * Wire up the Rider reviews view. Call once when the page starts; the list loads once the page can act as the owner.
 * @param {ReviewEvents} handlers
 */
export function startReviews(handlers) {
  events = handlers;
  $('reviewsRefresh').addEventListener('click', () => loadReviews());
  delegate($('v-reviews'), 'click', {
    open: data => openReview(data.id),
    close: () => closeReview(),
    'show-way': data => showWay(data.id),
    'use-way': data => useWay(data.id),
    'hide-way': data => confirmHide(data.id),
    block: data => setBlocked(data.acct, true),
    unblock: data => setBlocked(data.acct, false),
    reset: () => confirmReset(),
  });
}

/** How many lines riders voted on, and whether the list could be loaded (for the overview). */
export const reviewsCount = () => ({ state: listState, count: summaries.length });

/** What the map shows for the open review, or null when none is open. Hidden ways are not drawn. */
export function reviewView() {
  if (!open) return null;
  /** @type {ReviewView} */
  const view = { line: open.line ? open.line.coords : null, ways: [] };
  open.detail.suggestions.forEach((way, i) => {
    if (!way.hidden) view.ways.push({ n: i + 1, coords: way.pts, shown: way.id === shownWay });
  });
  return view;
}

/* ---------- the list ---------- */

/** Load (or load again) the lines riders voted on. */
export async function loadReviews() {
  const list = $('reviews');
  const asked = ++listAsked;
  $('reviewsRefresh').hidden = false;
  if (listState !== 'ok') listState = 'loading';
  if (!summaries.length) setHTML(list, html`<li class="empty">Loading…</li>`);
  /** @type {ReviewSummary[]} */
  let loaded;
  try {
    loaded = await listReviews();
  } catch (error) {
    if (asked !== listAsked) return;
    summaries = [];
    listState = isNotLiveSite(error) ? 'local' : 'error';
    const text = isNotLiveSite(error)
      ? 'Rider reviews show here on the live site.'
      : `Could not load the rider reviews. ${explainError(error)}`;
    setHTML(list, html`<li class="empty">${text}</li>`);
    if (!(error instanceof FetchError)) throw error; // a bug, not the network: let the error log keep it
    return;
  }
  const names = await Promise.all(loaded.map(summary => lineName(summary.line)));
  if (asked !== listAsked) return;
  summaries = loaded;
  listState = 'ok';
  setHTML(
    list,
    summaries.length
      ? html`${summaries.map((summary, i) => summaryRow(summary, names[i]))}`
      : html`<li class="empty">${icon('vote', 'empty-icon')}<span><b>No votes yet.</b> Lines riders vote on show here.</span></li>`,
  );
}

/**
 * A line's name for the owner, from the published routes or the estimated lines.
 * @param {string} id
 */
async function lineName(id) {
  const found = await findLine(id, publishedView().published);
  return found ? found.line.name : `A line no longer on the map (${id})`;
}

/**
 * How many riders said what, in words: "3 said yes · 1 said not this way · 2 other ways · 3 riders, 1 guest".
 * Guests (no account, a guest pass) weigh half, and their votes alone never decide a line: the owner sees how many.
 * @param {Review | null} review
 * @param {number} ways
 */
function counts(review, ways) {
  const parts = [`${review?.y ?? 0} said yes`, `${review?.n ?? 0} said not this way`];
  if (ways) parts.push(`${ways} other way${ways === 1 ? '' : 's'}`);
  const guests = guestsOf(review);
  if (guests) {
    const riders = Math.max(0, (review?.y ?? 0) + (review?.n ?? 0) - guests);
    parts.push(`${riders} rider${riders === 1 ? '' : 's'}, ${guests} guest${guests === 1 ? '' : 's'}`);
  }
  return parts.join(' · ');
}

/**
 * How many of the voters were guests (Review g, from v0.17 servers; 0 from older ones).
 * @param {Review | null} review
 */
const guestsOf = review => {
  const g = /** @type {{ g?: unknown } | null} */ (review)?.g;
  return typeof g === 'number' && g > 0 ? Math.round(g) : 0;
};

/** @param {Review | null} review */
const stateOf = review => STATE[review?.s] ?? STATE.none;

/**
 * @param {ReviewSummary} summary
 * @param {string} name
 */
function summaryRow(summary, name) {
  const state = stateOf(summary.review);
  const when = formatDate(summary.at);
  return html`<li>
    <button
      type="button"
      class="rv-open"
      data-action="open"
      data-id="${summary.line}"
      ${open?.id === summary.line ? html`aria-current="true"` : nothing}
    >
      ${icon(state.icon, `rv-icon ${summary.review?.s ?? 'none'}`)}
      <span class="rv-name"
        >${name}<small>${state.words} · ${counts(summary.review, summary.suggestions)}${when ? ` · ${when}` : ''}</small></span
      >
    </button>
  </li>`;
}

/* ---------- one line's review ---------- */

/**
 * Open a line's review: its votes and ways in the list, and on the map.
 * @param {string} id
 */
async function openReview(id) {
  const message = $('reviewMsg');
  showMessage(message, 'Loading the votes…');
  const detail = await fetchDetail(id);
  if (!detail) return;
  clearMessage(message);
  const found = await findLine(id, publishedView().published);
  open = {
    id,
    line: found?.line ?? null,
    published: !!found?.published,
    name: found ? found.line.name : `A line no longer on the map (${id})`,
    detail,
  };
  shownWay = null;
  renderDetail();
  markOpenRow();
  events.onChange();
  fitToReview();
  $('h-review').focus({ preventScroll: true });
  $('reviewPane').scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
}

/**
 * @param {string} id
 * @returns {Promise<ReviewDetail | null>} null when it could not load (the owner is told)
 */
async function fetchDetail(id) {
  try {
    return await getReview(id);
  } catch (error) {
    showMessage($('reviewMsg'), `Could not load the votes. ${explainError(error)}`, 'bad');
    if (!(error instanceof FetchError)) throw error;
    return null;
  }
}

/**
 * After a change (hide, block, reset): load the open review and the list again, and put keyboard focus back on the
 * matching button, which the new list replaced.
 * @param {string} [focusSelector] a button inside the review to focus afterwards
 */
async function reloadOpen(focusSelector) {
  if (!open) return;
  const detail = await fetchDetail(open.id);
  if (!detail || !open) return;
  open.detail = detail;
  if (shownWay && !detail.suggestions.some(way => way.id === shownWay && !way.hidden)) shownWay = null;
  renderDetail();
  events.onChange();
  const target = /** @type {HTMLElement | null} */ (focusSelector && $('review').querySelector(focusSelector));
  (target ?? $('h-review')).focus({ preventScroll: true });
  loadReviews();
}

function markOpenRow() {
  for (const button of $('reviews').querySelectorAll('button[data-action="open"]')) {
    if (/** @type {HTMLElement} */ (button).dataset.id === open?.id) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
  }
}

function renderDetail() {
  const box = $('review');
  const { detail, name } = open;
  const state = stateOf(detail.review);
  const visibleWays = detail.suggestions.filter(way => !way.hidden).length;
  setHTML(
    box,
    html`<h2 id="h-review" tabindex="-1">${name}</h2>
      <p class="rv-state">
        ${icon(state.icon, `rv-icon ${detail.review?.s ?? 'none'}`)}
        <span>${state.words}<small>${counts(detail.review, visibleWays)}</small></span>
      </p>
      <p class="fine">
        On the map: the line riders voted on is gold${visibleWays ? ', and each other way has its own colour' : ''}.
      </p>
      <h3 id="h-ways">Other ways riders rode</h3>
      ${
        detail.suggestions.length
          ? html`<ul class="ways" aria-labelledby="h-ways">
            ${detail.suggestions.map((way, i) => wayRow(way, i + 1))}
          </ul>`
          : html`<p class="fine">None yet.</p>`
      }
      <h3 id="h-votes">Votes</h3>
      ${
        detail.votes.length
          ? html`<ul class="votes" aria-labelledby="h-votes">
            ${detail.votes.map(voteRow)}
          </ul>`
          : html`<p class="fine">No votes.</p>`
      }
      <div class="rv-actions">
        <button type="button" class="btn danger small" data-action="reset">
          ${icon('trash')}Reset votes
        </button>
        <button type="button" class="btn ghost small" data-action="close">${icon('close')}Close</button>
      </div>`,
  );
  if ($('reviewPane').hidden) {
    $('reviewPane').hidden = false;
    events.showMap(true);
  }
}

/**
 * @param {ReviewDetail['suggestions'][number]} way
 * @param {number} n its number: "Way 2"
 */
function wayRow(way, n) {
  let metres = 0;
  for (let i = 1; i < way.pts.length; i++) metres += dist(way.pts[i - 1], way.pts[i]);
  const details = [`${way.votes} vote${way.votes === 1 ? '' : 's'}`, formatKm(metres), formatDate(way.at)];
  if (way.hidden) {
    return html`<li class="way is-hidden">
      ${icon('hide', 'way-icon')}
      <p class="way-name">Way ${n}<small>Hidden: riders do not see it · ${details.filter(Boolean).join(' · ')}</small></p>
    </li>`;
  }
  return html`<li class="way">
    <span class="swatch way-${((n - 1) % 5) + 1}" aria-hidden="true"></span>
    <p class="way-name">Way ${n}<small>${details.filter(Boolean).join(' · ')}</small></p>
    <div class="way-actions">
      <button type="button" class="btn ghost small" data-action="show-way" data-id="${way.id}">
        Show<span class="sr-only"> way ${n} on the map</span>
      </button>
      <button type="button" class="btn solid small" data-action="use-way" data-id="${way.id}">
        Use this way<span class="sr-only"> (way ${n})</span>
      </button>
      <button type="button" class="btn danger small" data-action="hide-way" data-id="${way.id}">
        ${icon('hide')}Hide<span class="sr-only"> way ${n}</span>
      </button>
    </div>
  </li>`;
}

/**
 * What a vote chose, in words, with an icon.
 * @param {string} choice 'yes', 'no' or 's:<way id>'
 * @returns {{ icon: string, words: string }}
 */
function choiceOf(choice) {
  if (choice === 'yes') return { icon: 'check', words: 'Yes, taxis go this way' };
  if (choice === 'no') return { icon: 'cross', words: 'Not this way' };
  const at = open.detail.suggestions.findIndex(way => `s:${way.id}` === choice);
  if (at < 0) return { icon: 'vote', words: 'Another way (no longer kept)' };
  const way = open.detail.suggestions[at];
  return { icon: 'vote', words: `Way ${at + 1}${way.hidden ? ' (hidden)' : ''}` };
}

/** @param {ReviewDetail['votes'][number]} vote */
function voteRow(vote) {
  const choice = choiceOf(vote.choice);
  const details = [
    vote.reason && REASONS[vote.reason] ? `Why: ${REASONS[vote.reason]}` : '',
    vote.rode ? 'Rode this taxi' : '',
    formatDate(vote.at),
    vote.blocked ? 'Blocked: this vote counts for nothing' : '',
  ].filter(Boolean);
  const action = vote.blocked ? 'unblock' : 'block';
  return html`<li class="vote ${vote.blocked ? 'is-blocked' : ''}">
    ${icon(choice.icon, 'vote-icon')}
    <p class="vote-text"><b>${vote.name}</b>: <span class="vote-choice">${choice.words}</span><small>${details.join(' · ')}</small></p>
    <button type="button" class="btn ghost small" data-action="${action}" data-acct="${vote.acct}">
      ${icon('block')}${vote.blocked ? 'Unblock' : 'Block'}<span class="sr-only"> ${vote.name}</span>
    </button>
  </li>`;
}

function fitToReview() {
  const view = reviewView();
  if (!view) return;
  const points = [...(view.line ?? []), ...view.ways.flatMap(way => way.coords)];
  if (points.length) events.fit(points);
}

function closeReview() {
  const id = open?.id;
  open = null;
  shownWay = null;
  setHTML($('review'), nothing);
  $('reviewPane').hidden = true;
  events.showMap(false);
  clearMessage($('reviewMsg'));
  markOpenRow();
  events.onChange();
  const row = /** @type {HTMLElement | null} */ (
    [...$('reviews').querySelectorAll('button[data-action="open"]')].find(
      button => /** @type {HTMLElement} */ (button).dataset.id === id,
    )
  );
  (row ?? $('h-reviews')).focus();
}

/* ---------- what the owner can do ---------- */

/** @param {string} id @returns {{ way: ReviewDetail['suggestions'][number], n: number } | null} */
function findWay(id) {
  const at = open ? open.detail.suggestions.findIndex(way => way.id === id) : -1;
  return at < 0 ? null : { way: open.detail.suggestions[at], n: at + 1 };
}

/** @param {string} id */
function showWay(id) {
  const found = findWay(id);
  if (!found) return;
  shownWay = id;
  events.onChange();
  events.fit(found.way.pts);
  say(`Way ${found.n} is shown on the map.`);
}

/**
 * "Use this way": into the route step as map points, drawn along the real roads, ready to check and publish.
 * @param {string} id
 */
async function useWay(id) {
  const found = findWay(id);
  if (!found || found.way.hidden) return;
  if (!open.line) {
    showMessage(
      $('reviewMsg'),
      'This line is no longer on the map, so there is nothing for this way to replace.',
      'bad',
    );
    return;
  }
  if (isPublishing()) {
    showMessage($('reviewMsg'), 'A route is being published. Try again once it is done.', 'bad');
    return;
  }
  // any scan with work that is not published (from a photo with words to a drawn route) is asked about first; a
  // finished one is not (it is published)
  const scan = scanProgress();
  if (scan.busy) {
    const answer = await openDialog({
      title: `Use way ${found.n} for the route?`,
      body: scan.riders
        ? html`<p>It takes the place of the riders’ way you are working on in Scan a permit. That way is not published.</p>`
        : html`<p>
            It takes the place of the permit scan you are working on: its photo, checklist and route are put away.
            Nothing of it has been published.
          </p>`,
      buttons: [
        { label: 'Keep my scan', value: 'keep' },
        { label: 'Use this way', value: 'use', primary: true },
      ],
    });
    if (answer !== 'use' || isPublishing()) return;
  }
  showMessage($('reviewMsg'), 'Getting the road map…');
  const roads = await loadRoadMap().catch(() => null);
  if (!roads) {
    showMessage($('reviewMsg'), 'Could not load the road map. Check the connection and try again.', 'bad');
    return;
  }
  clearMessage($('reviewMsg'));
  await openRiderWay({ line: open.line, published: open.published, way: found.n, pts: found.way.pts }, roads);
}

/** @param {string} id */
async function confirmHide(id) {
  const found = findWay(id);
  if (!found) return;
  const answer = await openDialog({
    title: `Hide way ${found.n}?`,
    body: html`<p>Riders no longer see it, and its votes stop counting. It cannot be shown again.</p>`,
    buttons: [
      { label: 'Hide it', value: 'hide' },
      { label: 'Keep it', value: 'keep', primary: true },
    ],
  });
  if (answer !== 'hide') return;
  try {
    await hideSuggestion(id);
  } catch (error) {
    showMessage($('reviewMsg'), `Could not hide it. ${explainError(error)}`, 'bad');
    if (!(error instanceof FetchError)) throw error;
    return;
  }
  toast(`Way ${found.n} is hidden.`);
  await reloadOpen();
}

/**
 * @param {string} acct
 * @param {boolean} blocked
 */
async function setBlocked(acct, blocked) {
  const vote = open?.detail.votes.find(v => v.acct === acct);
  if (!vote) return;
  try {
    await blockRider(acct, blocked);
  } catch (error) {
    showMessage(
      $('reviewMsg'),
      `Could not ${blocked ? 'block' : 'unblock'} ${vote.name}. ${explainError(error)}`,
      'bad',
    );
    if (!(error instanceof FetchError)) throw error;
    return;
  }
  toast(blocked ? `${vote.name} is blocked: their votes count for nothing.` : `${vote.name} is unblocked.`);
  await reloadOpen(`button[data-acct="${CSS.escape(acct)}"]`);
}

async function confirmReset() {
  if (!open) return;
  const answer = await openDialog({
    title: 'Reset the votes?',
    body: html`<p><b>${open.name}</b></p>
      <p>
        Every vote and every other way riders suggested for this line is removed, and what riders earned from those
        votes is taken back. This cannot be undone.
      </p>`,
    buttons: [
      { label: 'Reset votes', value: 'reset' },
      { label: 'Keep them', value: 'keep', primary: true },
    ],
  });
  if (answer !== 'reset') return;
  try {
    await resetVotes(open.id);
  } catch (error) {
    showMessage($('reviewMsg'), `Could not reset the votes. ${explainError(error)}`, 'bad');
    if (!(error instanceof FetchError)) throw error;
    return;
  }
  toast('The votes are reset.');
  await reloadOpen();
}
