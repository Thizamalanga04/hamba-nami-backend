/* After a trip, Waze-style: "How was the route?", one row per taxi the rider rode in, each with two big buttons,
   Good and Bad. A tap sends the vote at once (views/review.js castVote): it is the rider choosing to send. A guest gets
   an anonymous guest pass first, without being asked to log in (account.js ensureSender); their vote weighs half
   until they log in. Bad opens one-tap reasons (Different road, Got in somewhere else, ...). Skip closes the card.
   A row says the same words as the Go mode step ("Taxi toward Montclair, Woodlands or Yellowwood Park"). Whenever the
   step offered more than one taxi line, the row asks which sign was on the taxi (one tap) and the vote goes to that
   line only: a vote never counts for a taxi the rider did not take. "Not sure" sends nothing for that row and says so.
   Good / Bad look chosen-but-waiting (outline) until the vote has really been sent (solid). Closing the card while a
   row still waits for its sign says so in one toast.
   With each vote goes one number the phone worked out: the share of the ride's GPS fixes that were on the taxi line
   (recorder.js onLineShare). Where the rider was never leaves the phone.
   Its own modal <dialog id="rate">, so taps inside it do not close it (shared/dialog.js closes on any button). */
import { say } from '../shared/announce.js';
import { $ } from '../shared/dom.js';
import { html, icon, nothing, setHTML } from '../shared/html.js';
import { toast } from '../shared/toast.js';
import { dialogHistory } from './nav.js';
import { lineById } from './planning.js';
import { S } from './state.js';
import { orList, shortName } from './trip.js';
import { castVote, REASONS, reasonList, takeBackVote, wordsFor } from './views/review.js';

/**
 * A taxi step the rider rode: its line (the one the phone measured the ride against), every line the step offered
 * (any of those taxis would do) and, when the phone could tell, how much of the ride was on `line`.
 * @typedef {{ line: string, lines?: string[], gps?: number }} RiddenTaxi
 */

/** One sign a rider could have seen on the taxi of a step, and the line it stands for (the words name the line's two
    ends when two lines of the step go toward the same place). */
/** @typedef {{ line: string, name: string }} Sign */

/**
 * One row of the card.
 * @typedef {object} Row
 * @property {string} step the step's own line: the key of its answer, and the line the GPS share was measured on
 * @property {Sign[]} signs the taxi lines the step offered, as signs (one when there is nothing to ask)
 * @property {string} line the line the vote goes to: '' until the rider says which sign was on the taxi
 * @property {string[]} towards where the step's taxis go, as Go mode said it (the row's own words)
 * @property {boolean} unsure the rider tapped "Not sure": no vote goes for this row
 * @property {string} sent the line this phone's vote for the row last reached ('' for none yet)
 * @property {number} taxi the row's taxi number, from 1 (0 when the card has one taxi only)
 * @property {number} [gps]
 * @property {'' | 'yes' | 'no'} choice
 * @property {string | null} reason
 * @property {'idle' | 'sending' | 'done' | 'failed'} state
 * @property {string} error words for the rider when sending failed
 * @property {boolean} again the rider changed their answer while it was being sent: send the new one next
 * @property {ReturnType<typeof setTimeout> | undefined} wait a tap waits a moment before it is sent (fast taps
 *   on Good, Bad and the reasons send one vote: the last choice)
 */

/**
 * What the card answers once it is closed: each ridden taxi's Good ('yes') or Bad ('no') that went to a line (none for a
 * row still waiting for its sign or answered "Not sure"), keyed by the step's line (RiddenTaxi.line); the line each
 * vote went to (differs when the rider chose another sign of the step); whether
 * they chose Log in, and whether a signed-in rider turned out to be logged out (their vote went with a guest pass).
 * @typedef {{ answers: Record<string, 'yes' | 'no'>, votedFor: Record<string, string>, logIn: boolean,
 *   loggedOut: boolean }} Rating
 */

export const THANKS = 'Thanks: your vote counts';
export const COUNT_MORE = 'Log in with your fingerprint to make it count more';
export const LOGGED_OUT = 'You were logged out. Log in to make your vote count more.';
export const WHICH_SIGN = 'Which sign was on your taxi?';
export const PICK_SIGN = 'Tap the sign that was on your taxi to send your vote.';
export const NOT_SURE = 'Not sure';
export const NO_VOTE = 'No vote for this taxi: we need the sign to know which one.';
/**
 * Said when a vote did not reach the server once the card is closed: it waited for its sign, or sending failed
 * (taxi numbers count from 1; 0 = the card had one taxi only).
 */
export const notSent = (/** @type {number[]} */ taxis) =>
  taxis.length === 1
    ? taxis[0]
      ? `Your vote for taxi ${taxis[0]} was not sent.`
      : 'Your vote was not sent.'
    : `Your votes for taxis ${taxis.slice(0, -1).join(', ')} and ${taxis[taxis.length - 1]} were not sent.`;
/** Said when changing a vote failed after the card closed: the earlier vote is still on the line it was sent to. */
export const notChanged = (/** @type {number} */ taxi) =>
  taxi ? `Your vote for taxi ${taxi} could not be changed.` : 'Your vote could not be changed.';

/** How long a tap waits before it is sent, so quick changes of mind send one vote (milliseconds). */
const SETTLE_MS = 700;

/** @type {Row[]} */
let rows = [];
let atTheEnd = true;
let logIn = false;
let loggedOut = false;
let wired = false;
let inHistory = false;
let closingFromHistory = false;
/** @type {HTMLElement | null} */
let returnFocus = null;
/** @type {((rating: Rating) => void) | null} */
let settle = null;
/** @type {Promise<Rating> | null} */
let open = null;

const dialog = () => /** @type {HTMLDialogElement} */ ($('rate'));

/* ---------- drawing ---------- */

/** @param {Row} row @param {number} i */
function renderRow(row, i) {
  const L = row.line ? lineById(row.line) : null;
  const words = row.towards.length ? `Taxi toward ${orList(row.towards)}` : 'Your taxi';
  const via = L && L.via && L.via.length ? html`<small>Via ${L.via.slice(0, 3).join(', ')}</small>` : nothing;
  const which =
    row.signs.length > 1
      ? html`<p class="rate-why" id="rate-sign-q-${i}">${WHICH_SIGN}</p>
          <div class="rate-reasons rate-signs" role="group" aria-labelledby="rate-sign-q-${i}">
            ${row.signs.map(
              (g, k) =>
                html`<button
                  type="button"
                  class="cc"
                  id="rate-sign-${k}-${i}"
                  data-rate="sign"
                  data-line="${g.line}"
                  data-i="${i}"
                  aria-pressed="${String(!row.unsure && row.line === g.line)}"
                >
                  ${icon('taxi')}${g.name}
                </button>`,
            )}
            <button
              type="button"
              class="cc rate-unsure"
              id="rate-unsure-${i}"
              data-rate="unsure"
              data-i="${i}"
              aria-pressed="${String(row.unsure)}"
            >
              ${icon('info')}${NOT_SURE}
            </button>
          </div>`
      : nothing;
  // chosen, but not sent yet (waiting a moment, on its way, waiting for the sign, or "Not sure"): an outline only
  const waiting = row.state !== 'done';
  const button = (/** @type {'yes' | 'no'} */ choice) =>
    html`<button
      type="button"
      class="rate-btn ${choice === 'yes' ? 'good' : 'bad'}${row.choice === choice && waiting ? ' waiting' : ''}"
      id="rate-${choice === 'yes' ? 'good' : 'bad'}-${i}"
      data-rate="${choice}"
      data-i="${i}"
      aria-pressed="${String(row.choice === choice)}"
    >
      ${icon(choice === 'yes' ? 'good' : 'bad')}<span>${choice === 'yes' ? 'Good' : 'Bad'}</span>
    </button>`;
  const reasons =
    row.choice === 'no'
      ? html`<p class="rate-why" id="rate-why-${i}">What was wrong? You can skip this.</p>
          <div class="rate-reasons" role="group" aria-labelledby="rate-why-${i}">
            ${reasonList().map(
              r =>
                html`<button
                  type="button"
                  class="cc"
                  id="rate-reason-${r}-${i}"
                  data-rate="reason"
                  data-reason="${r}"
                  data-i="${i}"
                  aria-pressed="${String(row.reason === r)}"
                >
                  ${icon(REASONS[r].icon)}${REASONS[r].label}
                </button>`,
            )}
          </div>`
      : nothing;
  let msg = nothing;
  if (row.state === 'sending') msg = html`<span class="spinner" aria-hidden="true"></span>Sending…`;
  else if (row.state === 'done') msg = html`${icon('check')}${THANKS}`;
  else if (row.state === 'failed') msg = html`${icon('report')}${row.error}`;
  else if (row.unsure) msg = html`${icon('info')}${NO_VOTE}`;
  else if (row.choice && !row.line) msg = html`${icon('taxi')}${PICK_SIGN}`;
  const pick = row.state === 'idle' && (row.unsure || (row.choice && !row.line));
  const msgClass = `rate-msg ${row.state}${pick ? ' pick' : ''}`;
  return html`<li class="rate-row">
    <p class="rate-line" id="rate-line-${i}">
      <span class="lic taxi">${icon('taxi')}</span><span class="lt"><b>${words}</b>${via}</span>
    </p>
    ${which}
    <div class="rate-btns" role="group" aria-labelledby="rate-line-${i}">${button('yes')}${button('no')}</div>
    ${reasons}
    <p class="${msgClass}" id="rate-msg-${i}" role="status">${msg}</p>
    ${
      row.state === 'failed'
        ? html`<button type="button" class="btn ghost rate-again" id="rate-again-${i}" data-rate="again" data-i="${i}">
            ${icon('update')}Try again
          </button>`
        : nothing
    }
  </li>`;
}

function draw() {
  const dlg = dialog();
  const active = /** @type {HTMLElement | null} */ (document.activeElement);
  const focusId = active && dlg.contains(active) && active.id ? active.id : '';
  const voted = rows.some(r => r.state === 'done');
  const changed = setHTML(
    dlg,
    html`<div class="rate-in">
      <div class="rate-top">
        <div>
          <p class="rate-when">${icon(atTheEnd ? 'flag' : 'taxi')}${atTheEnd ? 'You have arrived' : 'Your taxi ride'}</p>
          <h2 id="rate-title" tabindex="-1">How was the route?</h2>
          <p class="rate-ask">Did the taxi go this way?</p>
        </div>
        <button type="button" class="icon-btn" id="rate-close" data-rate="close" aria-label="Close">
          ${icon('close')}
        </button>
      </div>
      <ul class="rate-list">
        ${rows.map(renderRow)}
      </ul>
      <p class="rate-anon">${icon('shield')}<span>Anonymous. Riders' votes confirm the real taxi routes for everyone.</span></p>
      ${
        voted && S.guest && !S.me
          ? html`<p class="rate-more">
              ${icon('key')}<span>${loggedOut ? LOGGED_OUT : COUNT_MORE}</span>
              <button type="button" class="btn ghost" id="rate-login" data-rate="login">Log in</button>
            </p>`
          : nothing
      }
      <div class="btn-row one">
        <button type="button" class="btn ${voted ? 'solid' : 'ghost'}" id="rate-skip" data-rate="close">
          ${voted ? 'Done' : 'Skip'}
        </button>
      </div>
    </div>`,
  );
  if (changed && focusId) (document.getElementById(focusId) || $('rate-title')).focus({ preventScroll: true });
}

/* ---------- sending ---------- */

/**
 * Send the row's answer now (and again when the rider changed it while it was on its way). With "Not sure", a vote
 * this phone already sent for the row is taken back and nothing new is sent.
 */
async function send(/** @type {Row} */ row) {
  if (row.state === 'sending') {
    row.again = true;
    return;
  }
  row.state = 'sending';
  row.error = '';
  draw();
  do {
    row.again = false;
    const choice = row.choice;
    const line = row.unsure ? '' : row.line;
    const onLoggedOut = () => (loggedOut = true);
    try {
      // the rider changed which sign was on the taxi after voting (or is not sure any more): the vote leaves that line
      if (row.sent && row.sent !== line) {
        await takeBackVote(row.sent);
        row.sent = '';
      }
      if (line && choice) {
        // the share of GPS fixes on the line goes only with the line it was measured on
        const gps = line === row.step ? row.gps : undefined;
        await castVote(
          line,
          { choice, reason: choice === 'no' ? row.reason : null, rode: true, gps },
          { guestPass: true, onLoggedOut },
        );
        row.sent = line;
        row.state = 'done';
      } else {
        row.state = 'idle';
      }
    } catch (err) {
      row.state = 'failed';
      row.error = wordsFor(err);
    }
  } while (row.again);
  if (rows.includes(row)) {
    draw();
    say(row.state === 'done' ? THANKS : row.state === 'failed' ? row.error : row.unsure ? NO_VOTE : PICK_SIGN);
  } else if (row.state === 'failed') {
    // the card closed while this was on its way: the rider still hears that it did not work
    toast(failedWords(row), { ms: 6000 });
  }
}

/** A failed row in words: an earlier vote still on a line (it could not be taken back), or a vote not sent. */
const failedWords = (/** @type {Row} */ row) => (row.sent ? notChanged(row.taxi) : notSent([row.taxi]));

/** @param {MouseEvent} e */
function onClick(e) {
  const dlg = dialog();
  // the card's content fills the <dialog>, so a click on the dialog itself is a tap on the dimmed backdrop
  if (e.target === dlg) {
    dlg.close();
    return;
  }
  const el = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('[data-rate]'));
  if (!el) return;
  const what = el.dataset.rate;
  if (what === 'close' || what === 'login') {
    logIn = what === 'login';
    dlg.close();
    return;
  }
  const row = rows[Number(el.dataset.i)];
  if (!row) return;
  if (what === 'again') {
    if (row.state === 'failed' && (row.unsure ? row.sent : row.choice && row.line)) send(row);
  } else if (what === 'yes' || what === 'no') {
    if (row.choice === what && row.state !== 'failed') return; // already chosen
    row.choice = what;
    row.reason = null;
    sendSoon(row);
  } else if (what === 'reason' && row.choice === 'no' && el.dataset.reason) {
    row.reason = row.reason === el.dataset.reason ? null : el.dataset.reason;
    sendSoon(row);
  } else if (what === 'sign' && el.dataset.line && row.signs.some(g => g.line === el.dataset.line)) {
    if (row.line === el.dataset.line && !row.unsure && row.state !== 'failed') return; // already chosen
    row.line = el.dataset.line;
    row.unsure = false;
    if (row.choice) sendSoon(row);
    else draw();
  } else if (what === 'unsure' && row.signs.length > 1) {
    if (row.unsure && row.state !== 'failed') return; // already chosen
    // no vote can go without the sign: nothing is sent, and a vote sent before for this row is taken back
    row.unsure = true;
    row.line = '';
    clearTimeout(row.wait);
    row.wait = undefined;
    if (row.sent || row.state === 'sending') send(row);
    else {
      row.state = 'idle';
      draw();
    }
  }
}

/**
 * Show the choice at once and send it a moment later: tapping Good, Bad, Good quickly sends one vote, the last one.
 * @param {Row} row
 */
function sendSoon(row) {
  clearTimeout(row.wait);
  row.wait = undefined;
  if (row.state !== 'sending') row.state = 'idle'; // the thanks was for the answer before
  draw();
  if (!row.line) return; // sent once the rider says which sign was on the taxi
  row.wait = setTimeout(() => {
    row.wait = undefined;
    send(row);
  }, SETTLE_MS);
}

/** The card is closing: send what still waits now, so no choice is lost. */
function sendWaiting() {
  for (const row of rows) {
    if (row.wait === undefined) continue;
    clearTimeout(row.wait);
    row.wait = undefined;
    send(row);
  }
}

function wire() {
  if (wired) return;
  wired = true;
  const dlg = dialog();
  dlg.addEventListener('click', onClick);
  dlg.addEventListener('close', () => {
    // closed by itself (Skip, Escape, backdrop): remove its Back-button entry first, as shared/dialog.js does
    const popped = inHistory && !closingFromHistory ? dialogHistory.pop() : undefined;
    inHistory = false;
    closingFromHistory = false;
    const back = returnFocus;
    returnFocus = null;
    if (back && back.isConnected && back !== document.body) back.focus({ preventScroll: true });
    sendWaiting();
    /** @type {Rating} */
    const rating = { answers: {}, votedFor: {}, logIn, loggedOut };
    /** @type {number[]} */
    const notSentYet = [];
    /** @type {string[]} */
    const said = [];
    for (const r of rows) {
      if (r.state === 'done' && r.sent && r.choice && !r.unsure) {
        // the vote reached the line the rider chose
        rating.answers[r.step] = r.choice;
        rating.votedFor[r.step] = r.sent;
      } else if (r.state === 'sending' && r.line && r.choice && !r.unsure) {
        // still on its way (send() says so if it fails)
        rating.answers[r.step] = r.choice;
        rating.votedFor[r.step] = r.line;
      } else if (r.state === 'failed') said.push(failedWords(r));
      else if (r.choice && !r.unsure) notSentYet.push(r.taxi); // waited for its sign: no vote was sent
    }
    if (notSentYet.length) said.unshift(notSent(notSentYet));
    if (said.length) toast(said.join(' '), { ms: 6000 });
    rows = [];
    const done = settle;
    settle = null;
    open = null;
    Promise.resolve(popped).then(() => done && done(rating));
  });
}

/**
 * Every taxi line the step offered, as the sign a rider would see, the step's own line first. Lines that go toward
 * the same place are told apart by both their ends ("Montclair to Durban CBD"): a vote must reach the line ridden.
 * @param {RiddenTaxi} t
 * @returns {Sign[]}
 */
function signsOf(t) {
  /** @type {import('../planner.js').Line[]} */
  const known = [];
  for (const id of [t.line].concat(t.lines || [])) {
    const L = lineById(id);
    if (L && !known.includes(L)) known.push(L);
  }
  const toward = (/** @type {import('../planner.js').Line} */ L) => shortName(L.toward || L.toName);
  return known.map(L => {
    const shared = known.some(o => o !== L && toward(o) === toward(L));
    return { line: L.id, name: shared ? `${shortName(L.fromName) || 'Start'} to ${toward(L)}` : toward(L) };
  });
}

/** The places the step's taxis go toward, as Go mode said them ("Montclair, Woodlands or Yellowwood Park"). */
function towardsOf(/** @type {RiddenTaxi} */ t) {
  /** @type {string[]} */
  const names = [];
  for (const id of [t.line].concat(t.lines || [])) {
    const L = lineById(id);
    const name = L ? shortName(L.toward || L.toName) : '';
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

/**
 * Show "How was the route?" for the taxis the rider rode in; resolves when it is closed.
 * @param {RiddenTaxi[]} taxis
 * @param {boolean} arrived the trip is done (else the rider ended Go mode after a taxi, before the end)
 * @returns {Promise<Rating>}
 */
export function rateTaxis(taxis, arrived) {
  if (open) return open;
  wire();
  rows = taxis.map((t, i) => {
    const signs = signsOf(t);
    return {
      step: t.line,
      signs,
      towards: towardsOf(t),
      unsure: false,
      line: signs.length > 1 ? '' : t.line,
      sent: '',
      taxi: taxis.length > 1 ? i + 1 : 0,
      gps: t.gps,
      choice: /** @type {''} */ (''),
      reason: null,
      state: /** @type {'idle'} */ ('idle'),
      error: '',
      again: false,
      wait: undefined,
    };
  });
  atTheEnd = arrived;
  logIn = false;
  loggedOut = false;
  const dlg = dialog();
  draw();
  returnFocus = /** @type {HTMLElement | null} */ (document.activeElement);
  open = new Promise(resolve => {
    settle = resolve;
    dlg.showModal();
    inHistory = true;
    dialogHistory.push(() => {
      closingFromHistory = true;
      dlg.close();
    });
    $('rate-title').focus();
  });
  return open;
}
