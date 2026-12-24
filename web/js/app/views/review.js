/* Check routes: peer review of the taxi lines, as riders see it.
     The list: the lines near you that need riders' votes most (riders say may be wrong, or have not decided yet, then
     estimates), each with how sure it is and how many riders voted.
     One line: the map shows it in green (way 1) and the ways riders suggested as numbered white dashes; the panel asks
     "Do taxis go this way?": Yes, No (and why, if they like), or one of the suggested ways; "I rode this taxi"; and
     the rider's own vote, to change or remove.
   Like a jury: each signed-in rider has one vote per line, which the server weighs and counts (community-rules.js);
   when enough riders agree, the line is confirmed (or flagged) for everyone. Guests are asked to log in when they
   choose here (only the rating after a trip, views/rate.js, gives guests an anonymous guest pass). After a vote the line's new status shows everywhere at once (planning.js setLineReview). */
import { cleanReview, nearest } from '../../planner.js';
import { say } from '../../shared/announce.js';
import { api, ApiError } from '../../shared/api.js';
import { isLngLat, LIMITS, NO_REASONS, SUGGESTION_ID } from '../../shared/community-rules.js';
import { $ } from '../../shared/dom.js';
import { html, icon, nothing, setHTML } from '../../shared/html.js';
import { toast } from '../../shared/toast.js';
import { isSignedIn, onAccountChange, requireSignIn, sendAsRider } from '../account.js';
import { fitTo } from '../camera.js';
import { priceTag, stepFare } from '../fares.js';
import { DEFAULT_START } from '../config.js';
import { getMap, showReviewLine } from '../mapview.js';
import { focusOnOpen, go, onLeave } from '../nav.js';
import { lineById, setLineReview } from '../planning.js';
import { invalidate, registerView } from '../render.js';
import { S } from '../state.js';
import { countWords, decisionWords, linesToCheck, lineStatus, statusTag } from '../status.js';
import { shortName } from '../trip.js';
import { reframe } from './preview.js';

/** @typedef {import('../../planner.js').PreparedLine} PreparedLine */
/** @typedef {import('../../planner.js').LineReview} LineReview */
/** @typedef {import('../../shared/community-rules.js').LngLat} LngLat */

/** A way a rider suggested for a line: their recorded ride without its first and last 200 m, and its votes (people). */
/** @typedef {{ id: string, pts: LngLat[], votes: number }} Suggestion */

/** This rider's vote on a line. @typedef {{ choice: string, reason: string | null, rode: boolean }} Vote */

/**
 * What the screen knows about the line being checked.
 * @typedef {object} Detail
 * @property {string} line its id
 * @property {'loading' | 'ready' | 'failed'} state
 * @property {string} error words for the rider when loading failed
 * @property {LineReview | null} review what riders decided so far
 * @property {Suggestion[]} suggestions
 * @property {Vote | null} mine this rider's vote, if any
 * @property {boolean} rode the "I rode this taxi" box
 * @property {boolean} sending a vote is on its way: taps wait for it
 */

/** Said to a guest who chooses: the sign-in sheet shows it (account.js). */
export const SIGN_IN_TO_VOTE =
  'Vote after a trip, or log in to vote here. Your vote counts once and you can change it.';

const INTRO = 'Riders vote on the real taxi routes. When enough riders agree, a route is confirmed for everyone.';

/** Why a rider says "not this way" (the server's NO_REASONS), with an icon and words. */
export const REASONS = /** @type {Record<string, { icon: string, label: string }>} */ ({
  'other-road': { icon: 'swap', label: 'Different road' },
  'other-start': { icon: 'pin', label: 'Got in somewhere else' },
  'other-end': { icon: 'flag', label: 'Taxi ends somewhere else' },
  'no-taxis': { icon: 'taxi', label: 'No taxis here' },
});

/** The reasons the server takes, in the order riders see them. */
export const reasonList = () => Object.keys(REASONS).filter(r => NO_REASONS.includes(r));

/* ---------- votes (also used at the end of a ride: views/ride.js) ---------- */

/**
 * Count this rider's vote on a line and show riders' new decision everywhere. The server keeps one vote per rider per
 * line: a new one replaces the old. The rider must be signed in (ask with requireSignIn first), unless `guestPass`:
 * then a guest gets an anonymous guest pass first (the rating after a trip, views/rate.js).
 * @param {string} lineId
 * @param {{ choice: string, reason?: string | null, rode?: boolean, gps?: number }} vote gps: the share of the ride's
 *   GPS fixes that were on the line (0 to 1), worked out on the phone
 * @param {{ guestPass?: boolean, onLoggedOut?: () => void }} [options] onLoggedOut: a signed-in rider's session had
 *   ended, so the vote went with a guest pass
 * @returns {Promise<LineReview | null>} what riders decided, now
 * @throws {ApiError} with words for the rider
 */
export async function castVote(
  lineId,
  { choice, reason = null, rode = false, gps },
  { guestPass = false, onLoggedOut } = {},
) {
  /** @type {Record<string, unknown>} */
  const body = { line: lineId, choice, rode };
  if (reason && choice !== 'yes') body.reason = reason;
  if (typeof gps === 'number' && gps >= 0 && gps <= 1) body.gps = gps;
  const request = { method: 'POST', body };
  const answer = await (guestPass ? sendAsRider('votes', request, { onLoggedOut }) : api('votes', request));
  return keepReview(lineId, answer && answer.review);
}

/**
 * Take back the vote this phone sent for a line (DELETE /api/votes/<line>), as a rider or with the guest pass: the
 * after-trip card does it when the rider says they rode a different taxi of the step than the one they voted on.
 * @param {string} lineId
 */
export async function takeBackVote(lineId) {
  const answer = await sendAsRider(`votes/${encodeURIComponent(lineId)}`, { method: 'DELETE' });
  return keepReview(lineId, answer && answer.review);
}

/** Riders' decision as the server sent it, kept for every screen; returns it checked (or null when it is not one). */
function keepReview(/** @type {string} */ lineId, /** @type {unknown} */ review) {
  const clean = cleanReview(review);
  if (clean) setLineReview(lineId, clean);
  return clean;
}

/** Words for the rider when a request failed (the server's own words, or a plain message for a bug). */
export const wordsFor = (/** @type {unknown} */ err) =>
  err instanceof ApiError ? err.message : 'Something went wrong. Try again later.';

/** Thanks, and what changed for everyone when this vote decided the line. */
function thanks(/** @type {string} */ before, /** @type {string} */ after) {
  if (after !== before && after === 'confirmed') return 'Thanks. Riders have now confirmed this route.';
  if (after !== before && after === 'disputed') return 'Thanks. Riders now say this route may be wrong.';
  return 'Thanks. Your vote counts.';
}

/* ---------- opening and leaving ---------- */

/** @type {Detail | null} */
let detail = null;
/** Counts loads and votes: an answer that arrives after a newer one started is dropped. */
let seq = 0;
/** The list's own way back while a line opened from the list shows (Back then returns to the list first). */
/** @type {import('../state.js').View | null} */
let listReturnTo = null;
/** Back from a line to the list: the keyboard goes back to that line's row (the row itself was drawn again). */
let rowToFocus = '';

/** Open Check routes: the list of lines near you that need votes. */
function openList() {
  if (S.view === 'review') return;
  S.review.line = null;
  S.review.returnTo = S.view;
  listReturnTo = null;
  go('review');
}

/** Open one line: from the list, from a route ("Is this route right?"), or after a ride. */
export function openReviewLine(/** @type {string | undefined} */ lineId) {
  if (!lineId || !lineById(lineId)) return;
  if (S.view === 'review' && !S.review.line) {
    // from the list: Back returns to the list, and from there to where the list came from
    if (listReturnTo === null) listReturnTo = S.review.returnTo;
    S.review.returnTo = 'review';
  } else if (S.view !== 'review') {
    listReturnTo = null;
    S.review.returnTo = S.view;
  }
  S.review.line = lineId;
  detail = null; // loaded by the first render
  go('review');
}

onLeave('review', () => {
  seq++; // answers still on their way are not wanted any more
  detail = null;
  showReviewLine(null);
  if (S.review.line && listReturnTo !== null) {
    rowToFocus = S.review.line;
    S.review.line = null; // back to the list (S.review.returnTo is 'review')
    return;
  }
  S.review.line = null;
  if (listReturnTo !== null) S.review.returnTo = listReturnTo;
  listReturnTo = null;
  reframe(); // the route preview shows the whole trip again
  S.home.fitted = false; // and home frames the map around you again
});

focusOnOpen('review', () => {
  const row = rowToFocus && document.getElementById(`rv-row-${rowToFocus}`);
  rowToFocus = '';
  return row || $('review-title');
});

// signed in or out: this rider's own vote on the line on screen is different (no vote is lost: a newer vote wins)
onAccountChange(() => {
  if (detail && S.view === 'review') load(detail.line, true);
});

/* ---------- loading one line ---------- */

/** @param {unknown} v @returns {Suggestion | null} */
function cleanSuggestion(v) {
  const s = /** @type {any} */ (v);
  if (!s || typeof s.id !== 'string' || !SUGGESTION_ID.test(s.id) || !Array.isArray(s.pts)) return null;
  const pts = s.pts.filter(isLngLat).map((/** @type {number[]} */ p) => /** @type {LngLat} */ ([p[0], p[1]]));
  if (pts.length < 2) return null;
  return { id: s.id, pts, votes: Number.isInteger(s.votes) && s.votes > 0 ? s.votes : 0 };
}

/** @param {unknown} v @returns {Vote | null} */
function cleanVote(v) {
  const m = /** @type {any} */ (v);
  if (!m || typeof m.choice !== 'string') return null;
  return { choice: m.choice, reason: NO_REASONS.includes(m.reason) ? m.reason : null, rode: m.rode === true };
}

/**
 * What riders said about a line, the ways they suggested and this rider's vote (GET /api/review/<id>).
 * @param {string} lineId
 * @param {boolean} [quiet] keep showing what is on screen while it loads again
 */
async function load(lineId, quiet = false) {
  const mine = ++seq;
  if (!quiet || !detail) {
    detail = {
      line: lineId,
      state: 'loading',
      error: '',
      review: null,
      suggestions: [],
      mine: null,
      rode: false,
      sending: false,
    };
    showOnMap(true);
    invalidate();
  }
  try {
    const answer = await api(`review/${encodeURIComponent(lineId)}`);
    if (mine !== seq || !detail || detail.line !== lineId) return;
    const vote = cleanVote(answer && answer.mine);
    const raw = answer && Array.isArray(answer.suggestions) ? answer.suggestions : [];
    detail.suggestions = raw.map(cleanSuggestion).filter(Boolean).slice(0, LIMITS.suggestionsPerLine);
    detail.review = keepReview(lineId, answer && answer.review);
    detail.mine = vote;
    detail.rode = vote ? vote.rode : detail.rode;
    detail.state = 'ready';
    showOnMap(detail.suggestions.length > 0); // frame again only when the suggested ways reach further
  } catch (err) {
    if (mine !== seq || !detail || detail.line !== lineId) return;
    if (detail.state !== 'ready') {
      detail.state = 'failed';
      detail.error = wordsFor(err);
    }
    if (!(err instanceof ApiError)) throw err; // a bug: the page's error log keeps it
  } finally {
    invalidate();
  }
}

/** The line and the ways riders suggested, on the map (`frame`: move the map to show them all). */
function showOnMap(/** @type {boolean} */ frame) {
  const line = detail && lineById(detail.line);
  if (!line) return;
  const ways = detail.suggestions.map(s => s.pts);
  showReviewLine({ line: line.coords, ways });
  if (frame) fitTo(line.coords.concat(...ways), { maxZoom: 15 });
}

/* ---------- voting ---------- */

/**
 * Send a vote from this screen (it replaces the rider's earlier one) and say what it changed.
 * @param {Detail} d
 * @param {Vote} vote
 */
async function send(d, vote) {
  d.sending = true;
  seq++; // a load still on its way would show the vote from before this one
  invalidate();
  const before = lineStatus(lineById(d.line));
  try {
    const review = await castVote(d.line, vote);
    if (detail !== d) return;
    d.review = review || d.review;
    d.mine = vote;
    d.state = 'ready';
    toast(thanks(before, lineStatus(lineById(d.line))));
  } catch (err) {
    toast(wordsFor(err));
    if (!(err instanceof ApiError)) throw err;
  } finally {
    d.sending = false;
    invalidate();
  }
}

/** A choice was tapped: Yes, No, or a way a rider suggested. */
async function choose(/** @type {string | undefined} */ choice) {
  if (!detail || detail.state !== 'ready' || detail.sending || !choice) return;
  if (!(await requireSignIn(SIGN_IN_TO_VOTE))) return;
  const d = detail;
  if (!d || d.sending) return;
  // tapping "No" again keeps the reason given; any other choice has none
  const reason = choice === 'no' && d.mine && d.mine.choice === 'no' ? d.mine.reason : null;
  await send(d, { choice, reason, rode: d.rode });
}

/** Why not this way: a reason chip after "No". Tapping the chosen one again takes the reason back. */
async function chooseReason(/** @type {string | undefined} */ reason) {
  const d = detail;
  if (!d || !d.mine || d.mine.choice !== 'no' || d.sending || !reason || !NO_REASONS.includes(reason)) return;
  await send(d, { ...d.mine, reason: d.mine.reason === reason ? null : reason });
}

/** Take this rider's vote back (DELETE /api/votes/<id>). */
async function removeVote() {
  const d = detail;
  if (!d || !d.mine || d.sending) return;
  d.sending = true;
  seq++;
  invalidate();
  try {
    const answer = await api(`votes/${encodeURIComponent(d.line)}`, { method: 'DELETE' });
    if (detail !== d) return;
    d.review = keepReview(d.line, answer && answer.review) || d.review;
    d.mine = null;
    toast('Your vote is removed.');
  } catch (err) {
    toast(wordsFor(err));
    if (!(err instanceof ApiError)) throw err;
  } finally {
    d.sending = false;
    invalidate();
  }
}

/* ---------- drawing ---------- */

/** "Montclair → Durban CBD", read out as "Montclair to Durban CBD". */
export const fromTo = (/** @type {{ fromName?: string, toName?: string }} */ L) =>
  html`${shortName(L.fromName)}<span aria-hidden="true"> → </span><span class="sr-only"> to </span>${shortName(
    L.toName,
  )}`;

const header = (/** @type {string} */ title) =>
  html`<div class="rv-head">
    <button type="button" class="icon-btn" id="rv-back" data-action="back" aria-label="Back">${icon('back')}</button>
    <h2 id="review-title" tabindex="-1">${title}</h2>
  </div>`;

/** Where "near you" is: you (with location on), else the middle of the map. */
function aroundHere() {
  if (S.here && S.gps === 'on') return { p: S.here.p, you: true };
  const m = getMap();
  const c = m ? m.getCenter() : null;
  return { p: /** @type {LngLat} */ (c ? [c.lng, c.lat] : DEFAULT_START.p), you: false };
}

/** The list, worked out again only when you moved ~100 m, the lines loaded again or riders' decisions changed. */
const listed = {
  key: '',
  /** @type {unknown} */ graph: null,
  /** @type {unknown} */ reviews: null,
  /** @type {PreparedLine[]} */ lines: [],
};

function linesNear(/** @type {LngLat} */ p) {
  const key = p.map(n => n.toFixed(3)).join();
  if (listed.key !== key || listed.graph !== S.graph || listed.reviews !== S.reviews) {
    Object.assign(listed, { key, graph: S.graph, reviews: S.reviews });
    listed.lines = linesToCheck(/** @type {PreparedLine[]} */ (S.graph.lines), L => nearest(L, p).d);
  }
  return listed.lines;
}

function renderList() {
  if (!S.graph) {
    const failed = S.netFailed;
    return html`${header('Check routes')}
      <p class="rv-intro">${INTRO}</p>
      ${
        failed
          ? html`<p class="fine">Could not load the taxi routes. Check your internet connection.</p>
            <div class="btn-row one"><button type="button" class="btn solid" data-action="reload">Try again</button></div>`
          : html`<div class="list" aria-busy="true">
            ${[0, 1, 2].map(() => html`<div class="skel" aria-hidden="true"></div>`)}
          </div>`
      }`;
  }
  const here = aroundHere();
  const rows = linesNear(here.p).map(
    L => html`<button type="button" class="li rv-row" id="rv-row-${L.id}" data-action="review-line" data-line="${L.id}">
      <span class="lic taxi">${icon('taxi')}</span>
      <span class="lt"
        ><b>${fromTo(L)}</b>${L.via && L.via.length ? html`<small>Via ${L.via.slice(0, 3).join(', ')}</small>` : nothing}<small
          class="rv-count"
          >${icon('vote')}${countWords(L.review)}</small
        ></span
      >${statusTag(L)}
    </button>`,
  );
  return html`${header('Check routes')}
    <p class="rv-intro">${INTRO}</p>
    <h3 class="cap eyebrow" id="rv-cap">${here.you ? 'Routes near you' : 'Routes near the middle of the map'}</h3>
    <div class="list" role="group" aria-labelledby="rv-cap">${rows}</div>
    <p class="fine">
      Is a taxi route missing?
      <button type="button" class="link" data-action="feedback" data-kind="missing-route">Tell us</button>
    </p>`;
}

/** What riders decided so far and how many voted: "Riders have not decided yet. 1 says yes, 1 says no." */
const decided = (/** @type {LineReview | null} */ review) =>
  review && review.y + review.n > 0 ? `${decisionWords(review)} ${countWords(review)}.` : decisionWords(review);

/** What this rider voted, in words. */
function voteWords(/** @type {Vote} */ vote, /** @type {Suggestion[]} */ ways) {
  if (vote.choice === 'yes') return 'Yes, this way';
  if (vote.choice === 'no')
    return vote.reason && REASONS[vote.reason] ? `No: ${REASONS[vote.reason].label.toLowerCase()}` : 'No';
  const k = ways.findIndex(w => `s:${w.id}` === vote.choice);
  return k < 0 ? 'Another way a rider suggested' : `Way ${k + 2}`;
}

/** "1 rider chose it" (people only). */
const choseWords = (/** @type {number} */ n) => (n ? `${n} ${n === 1 ? 'rider' : 'riders'} chose it` : 'No votes yet');

function renderChoices(/** @type {Detail} */ d) {
  const chosen = d.mine ? d.mine.choice : '';
  /** One choice: an icon (or the way's number, as on the map) before the words. */
  const choice = (
    /** @type {string} */ id,
    /** @type {string} */ value,
    /** @type {import('../../shared/html.js').SafeHTML} */ mark,
    /** @type {string} */ words,
    /** @type {string} */ detailWords,
  ) =>
    html`<button type="button" class="rv-choice" id="${id}" data-action="vote" data-choice="${value}" aria-pressed="${String(
      chosen === value,
    )}">
      ${mark}<span class="rv-what"><b>${words}</b><small>${detailWords}</small></span>
    </button>`;
  const reasons =
    chosen === 'no'
      ? html`<p class="rv-why" id="rv-why">Why not? You can skip this.</p>
          <div class="rv-reasons" role="group" aria-labelledby="rv-why">
            ${reasonList().map(
              r =>
                html`<button type="button" class="cc" id="rv-reason-${r}" data-action="vote-reason" data-reason="${r}"
                  aria-pressed="${String(!!d.mine && d.mine.reason === r)}">
                  ${icon(REASONS[r].icon)}${REASONS[r].label}
                </button>`,
            )}
          </div>`
      : nothing;
  return html`<div class="rv-choices" role="group" aria-labelledby="review-title" aria-busy="${String(d.sending)}">
      ${choice('rv-yes', 'yes', html`<span class="rv-mark yes">${icon('check')}</span>`, 'Yes, this way', 'Way 1, the green line on the map')}
      ${choice('rv-no', 'no', html`<span class="rv-mark no">${icon('close')}</span>`, 'No', 'Taxis do not go this way')}
      ${reasons}
      ${d.suggestions.map((w, i) =>
        choice(
          `rv-way-${w.id}`,
          `s:${w.id}`,
          html`<span class="rv-mark way" aria-hidden="true">${i + 2}</span>`,
          `Way ${i + 2}: this one`,
          `A rider's ride, dashed on the map · ${choseWords(w.votes)}`,
        ),
      )}
    </div>
    <label class="rv-rode"
      ><input type="checkbox" id="rv-rode" data-action="vote-rode" ${d.rode ? html`checked` : nothing} /> I rode this
      taxi</label
    >
    ${
      d.mine
        ? html`<p class="rv-mine">
          Your vote: <b>${voteWords(d.mine, d.suggestions)}</b>.
          <button type="button" class="link" id="rv-remove" data-action="vote-remove">Remove my vote</button>
        </p>`
        : nothing
    }`;
}

function renderDetail(/** @type {Detail} */ d) {
  const L = /** @type {PreparedLine | null} */ (lineById(d.line));
  if (!L) {
    return html`${header('Do taxis go this way?')}
      <p class="fine">This taxi route is not on the map any more.</p>`;
  }
  // the price only once the owner confirmed it with the association (fares.js)
  const fare = stepFare([L.id]);
  let body = nothing;
  if (d.state === 'loading') {
    body = html`<p class="fine" role="status"><span class="spinner" aria-hidden="true"></span> Loading what riders said…</p>`;
  } else if (d.state === 'failed') {
    body = html`<p class="rv-error" role="alert">${icon('report')}${d.error}</p>
      <div class="btn-row one">
        <button type="button" class="btn solid" id="rv-retry" data-action="review-retry">Try again</button>
      </div>`;
  } else {
    body = html`${
      isSignedIn()
        ? nothing
        : html`<p class="rv-guest">
            ${icon('user')}<span>Vote after a trip, or log in to vote here.</span>
            <button type="button" class="btn ghost" id="rv-login" data-action="review-sign-in">Log in</button>
          </p>`
    }
      ${renderChoices(d)}`;
  }
  return html`${header('Do taxis go this way?')}
    <div class="li rv-line">
      <span class="lic taxi">${icon('taxi')}</span>
      <span class="lt"
        ><b>${fromTo(L)}</b>${L.via && L.via.length ? html`<small>Via ${L.via.join(', ')}</small>` : nothing}</span
      >${statusTag(L)}
    </div>
    <p class="rv-price">${priceTag(fare)}${fare ? html`<small>One rider, one way</small>` : nothing}</p>
    ${d.state === 'ready' ? html`<p class="rv-decided">${decided(d.review)}</p>` : nothing}
    ${body}
    <p class="fine">
      <button type="button" class="link" data-action="feedback" data-line="${L.id}">Tell us more about this route</button>
    </p>`;
}

registerView('review', () => {
  if (S.review.line && (!detail || detail.line !== S.review.line)) load(S.review.line);
  const box = $('review');
  // the panel is drawn again after every change: keep the keyboard on the control that was in use
  const active = /** @type {HTMLElement | null} */ (document.activeElement);
  const focusId = active && box.contains(active) && active.id ? active.id : '';
  const changed = setHTML(box, S.review.line && detail ? renderDetail(detail) : renderList());
  if (changed && focusId) {
    const again = document.getElementById(focusId) || $('review-title');
    again.focus({ preventScroll: true });
  }
});

/* ---------- taps ---------- */

export const reviewActions = {
  /** the menu's "Check routes" */
  review() {
    openList();
  },
  'review-line'(/** @type {DOMStringMap} */ d) {
    openReviewLine(d.line);
  },
  'review-retry'() {
    if (detail) load(detail.line);
  },
  async 'review-sign-in'() {
    if (await requireSignIn(SIGN_IN_TO_VOTE)) say('Logged in. Choose your answer.');
  },
  vote(/** @type {DOMStringMap} */ d) {
    choose(d.choice);
  },
  'vote-reason'(/** @type {DOMStringMap} */ d) {
    chooseReason(d.reason);
  },
  'vote-remove'() {
    removeVote();
  },
  /** "I rode this taxi": a vote already given says so from now on */
  'vote-rode'(/** @type {DOMStringMap} */ _d, /** @type {HTMLElement} */ el) {
    const box = /** @type {HTMLInputElement} */ (el);
    if (!detail || detail.sending) {
      box.checked = !!(detail && detail.rode); // wait for the vote on its way
      return;
    }
    detail.rode = box.checked;
    if (detail.mine) send(detail, { ...detail.mine, rode: detail.rode });
  },
};
