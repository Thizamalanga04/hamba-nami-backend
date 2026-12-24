/* "Add a taxi route I ride": anywhere in South Africa, a rider records the road their taxi takes and sends it to the
   Hamba nami team (POST /api/routes), who add the route to the app. The owner page's Coverage lists what riders sent.
     1. One short screen says what is recorded, and starting is the rider's yes (the same promise as ride recording:
        only the ride, both ends cut off, nothing sent until they press Send).
     2. Recording: a big "Recording" sign, the line drawn on the map as the taxi goes, the screen kept on, and a big
        Stop button for when they get out.
     3. After Stop the first and last 200 m are cut off (recorder.js trimEnds) and the rider types where the taxi
        starts and goes, and the words on its sign if they like. Send, Keep on this phone (for a week, to send later
        from the same menu row) or Delete.
   A guest gets an anonymous guest pass when they press Send (account.js sendAsRider): pressing Send is their choice. */
import { ApiError } from '../../shared/api.js';
import { inBox } from '../../geo.js';
import { checkNewRoute, checkTrack, LIMITS, SA_BOX, SERVICE_BOX } from '../../shared/community-rules.js';
import { openDialog } from '../../shared/dialog.js';
import { $ } from '../../shared/dom.js';
import { html, icon, nothing, setHTML } from '../../shared/html.js';
import { PROVINCE_NAMES, provinceAt } from '../../shared/provinces.js';
import { toast } from '../../shared/toast.js';
import { fieldError, sendAsRider } from '../account.js';
import { fitTo } from '../camera.js';
import { RECORDING } from '../config.js';
import { onFix, startGPS } from '../gps.js';
import { letMapRoam, showRecordedLine } from '../mapview.js';
import { back, focusOnOpen, go, onLeave } from '../nav.js';
import { addFix, isFresh, thinTrack, trimEnds } from '../recorder.js';
import { invalidate, registerView } from '../render.js';
import { keepScreenOn } from '../screenon.js';
import { S, storage } from '../state.js';
import { wordsFor } from './review.js';

/** @typedef {import('../../shared/community-rules.js').LngLat} LngLat */

/**
 * A route kept on the phone to send later: already without its first and last 200 m.
 * @typedef {{ pts: LngLat[], from: string, to: string, board: string, savedAt: number }} KeptRoute
 */

/** How many letters the words on a taxi's sign may have (the server keeps as many). */
const BOARD_MAX = 40;

export const ADD_ROUTE = 'Add a taxi route I ride';

/**
 * What the screen shows.
 * @typedef {object} Recorder
 * @property {'recording' | 'form' | 'sent'} phase
 * @property {import('../recorder.js').Recording | null} rec the ride so far (only while recording)
 * @property {LngLat[]} pts the trimmed, checked track (the form)
 * @property {string} error why this ride cannot be sent (checkTrack's words), or ''
 * @property {string} province its code (provinces.js)
 * @property {string} from
 * @property {string} to
 * @property {string} board
 * @property {boolean} sending
 * @property {string} msg words under the form's buttons
 * @property {boolean} done sent, kept or deleted: leaving the screen keeps nothing more
 */

/** @returns {Recorder} */
const fresh = () => ({
  phase: 'recording',
  rec: null,
  pts: [],
  error: '',
  province: '',
  from: '',
  to: '',
  board: '',
  sending: false,
  msg: '',
  done: false,
});

/** @type {Recorder} */
let R = fresh();
/** New points since the ride so far was last kept on the phone. */
let unsaved = 0;

/* ---------- kept on the phone ---------- */

/** The route kept on this phone, if it is still fresh and looks right. @returns {KeptRoute | null} */
export function keptRoute() {
  const kept = storage.get('keptRoute', null);
  const ok =
    kept &&
    typeof kept === 'object' &&
    Array.isArray(kept.pts) &&
    kept.pts.length > 1 &&
    typeof kept.from === 'string' &&
    typeof kept.to === 'string' &&
    typeof kept.board === 'string' &&
    isFresh(kept, Date.now());
  return ok ? /** @type {KeptRoute} */ (kept) : null;
}

/** Keep a checked track (and what was typed) on this phone for a week. @param {LngLat[]} pts */
function keep(pts) {
  /** @type {KeptRoute} */
  const kept = { pts, from: R.from, to: R.to, board: R.board, savedAt: Date.now() };
  storage.set('keptRoute', kept);
}

/** The ride so far, without its ends, checked: the points, or null when it is not a route yet. */
function soFar() {
  if (!R.rec) return null;
  const pts = trimEnds(R.rec.pts).map(q => /** @type {LngLat} */ ([q[0], q[1]]));
  const track = checkTrack(thinTrack(pts, LIMITS.trackMaxPoints), SA_BOX);
  return 'pts' in track ? track.pts : null;
}

/** Keep the ride so far on the phone, so a closed browser or a dropped tab does not lose it. */
function saveSoFar() {
  unsaved = 0;
  const pts = S.view === 'record' && R.phase === 'recording' ? soFar() : null;
  if (pts) keep(pts);
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') saveSoFar();
});
window.addEventListener('pagehide', saveSoFar);

/* ---------- starting, recording, stopping ---------- */

/** The menu row and the outside-the-area card: explain, ask, then record (or send the route kept before). */
async function openAddRoute() {
  if (S.view === 'record') return;
  const kept = keptRoute();
  const answer = await openDialog({
    title: ADD_ROUTE,
    body: html`<p>${icon('record', 'inline')} <b>Record the road your taxi takes</b>, anywhere in South Africa. The
        Hamba nami team uses it to add the taxi route to the app.</p>
      <ol class="rec-how">
        <li>Get in the taxi, then tap <b>Start</b>.</li>
        <li>Keep this screen open while you ride.</li>
        <li>Tap <b>Stop</b> when you get out.</li>
      </ol>
      <p class="fine">Only the part in the taxi is recorded, never your walk. The start and end of the ride
        (${RECORDING.trimEnds} m each) are cut off. Nothing is sent until you press Send.</p>
      ${kept ? html`<p class="fine">You kept a route on this phone. You can send it now.</p>` : nothing}`,
    buttons: [
      ...(kept ? [{ label: 'Send the route I kept', value: 'kept' }] : []),
      { label: 'Not now', value: 'no' },
      { label: 'Start', value: 'start', primary: true },
    ],
  });
  if (answer === 'kept' && kept) {
    R = fresh();
    Object.assign(R, { from: kept.from, to: kept.to, board: kept.board });
    toForm(kept.pts);
    go('record');
  } else if (answer === 'start') {
    startRecording(true);
  }
}

/** Start recording (`ahead`: open the screen; else the screen shows already: Record again). */
function startRecording(/** @type {boolean} */ ahead) {
  startGPS(true);
  if (S.gps === 'denied' || S.gps === 'unsupported') {
    toast('Turn on location to record a taxi route.');
    return;
  }
  R = fresh();
  R.rec = { line: '', lineName: '', board: '', started: new Date().toISOString(), pts: [], reports: [] };
  unsaved = 0;
  showRecordedLine([]);
  letMapRoam(true);
  keepScreenOn(true);
  if (ahead) go('record');
  else invalidate();
}

/** On every GPS fix while recording: keep it (if good), draw the line so far, follow the rider. */
onFix(coords => {
  if (S.view !== 'record' || R.phase !== 'recording' || !R.rec) return;
  if (addFix(R.rec, coords, Date.now())) {
    showRecordedLine(R.rec.pts.map(q => /** @type {LngLat} */ ([q[0], q[1]])));
    if (++unsaved >= RECORDING.saveEvery) saveSoFar();
  }
  fitTo([[coords.longitude, coords.latitude]], { maxZoom: 15 });
  invalidate();
});

/** "Stop: I got out": cut off both ends, check the track, then the form. */
function stopRecording() {
  if (R.phase !== 'recording' || !R.rec) return;
  const pts = trimEnds(R.rec.pts).map(q => /** @type {LngLat} */ ([q[0], q[1]]));
  R.rec = null;
  keepScreenOn(false);
  toForm(pts);
  invalidate();
}

/** The form for a track without its ends (or the words why it cannot be sent). @param {LngLat[]} pts */
function toForm(pts) {
  const track = checkTrack(thinTrack(pts, LIMITS.trackMaxPoints), SA_BOX);
  R.phase = 'form';
  R.pts = 'pts' in track ? track.pts : [];
  R.error = 'error' in track ? track.error : '';
  R.province = R.pts.length ? provinceAt(R.pts[0]) || '' : '';
  if (!R.error && !R.province) R.error = 'That ride is not in South Africa.';
  R.msg = '';
  letMapRoam(true);
  showRecordedLine(R.pts.length ? R.pts : pts);
  frameAfterDrawing = pts.length ? pts : null;
}

/** The line to show on the map once the form is drawn (the panel is taller then), or null. @type {LngLat[] | null} */
let frameAfterDrawing = null;
/** Counts framings: a newer one wins over one still waiting for the panel to settle. */
let frameSeq = 0;

/**
 * Show the recorded line in the part of the map the panel does not cover. The panel grows when the form appears
 * (style.css lets its height glide), so wait until its size has settled, then frame (camera.js leaves room for it).
 * @param {LngLat[]} pts
 */
function frameLine(pts) {
  const mine = ++frameSeq;
  const sheet = $('sheet');
  let last = -1;
  let still = 0;
  let frames = 0;
  const look = () => {
    if (mine !== frameSeq || S.view !== 'record') return;
    const h = sheet.getBoundingClientRect().height;
    still = Math.abs(h - last) < 1 ? still + 1 : 0;
    last = h;
    // settled for a few frames in a row, or about a second has gone by
    if (still >= 3 || ++frames > 60) fitTo(pts, { maxZoom: 15 });
    else requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}

/* ---------- the form ---------- */

/** Read what was typed into R (the screen is drawn again from R). */
function readForm() {
  for (const name of /** @type {const} */ (['from', 'to', 'board'])) {
    const input = /** @type {HTMLInputElement | null} */ (document.getElementById(`rt-${name}`));
    if (input) R[name] = input.value;
  }
}

async function sendRoute() {
  if (R.phase !== 'form' || R.error || R.sending) return;
  readForm();
  const from = /** @type {HTMLInputElement} */ ($('rt-from'));
  const to = /** @type {HTMLInputElement} */ ($('rt-to'));
  fieldError(from, R.from.trim() ? '' : 'Type where the taxi starts.');
  fieldError(to, R.to.trim() ? '' : 'Type where the taxi goes.');
  if (!R.from.trim() || !R.to.trim()) {
    (R.from.trim() ? to : from).focus();
    return;
  }
  /** @type {Record<string, unknown>} */
  const body = { pts: R.pts, from: R.from.trim(), to: R.to.trim() };
  if (R.board.trim()) body.board = R.board.trim();
  const checked = checkNewRoute(body);
  if ('error' in checked) {
    R.msg = checked.error;
    invalidate();
    return;
  }
  R.sending = true;
  R.msg = 'Sending…';
  invalidate();
  try {
    await sendAsRider('routes', { method: 'POST', body });
    storage.remove('keptRoute');
    R.phase = 'sent';
    R.done = true;
    R.msg = '';
  } catch (err) {
    R.msg = wordsFor(err);
    if (!(err instanceof ApiError)) throw err;
  } finally {
    R.sending = false;
    invalidate();
  }
}

function keepRoute() {
  readForm();
  if (R.pts.length) keep(R.pts);
  R.done = true;
  back();
  toast('Kept on this phone for 7 days. To send it, open the menu: Add a taxi route I ride.', { ms: 6000 });
}

/** Delete the recorded or kept ride, after asking (it cannot be brought back). A ride that failed its checks has
    nothing worth keeping: it goes without asking. */
async function deleteRoute() {
  if (!R.error || keptRoute()) {
    const answer = await openDialog({
      title: 'Delete this ride?',
      body: html`<p>It cannot be brought back.</p>`,
      buttons: [
        { label: 'Keep', value: 'keep', primary: true },
        { label: 'Delete', value: 'delete', danger: true },
      ],
    });
    if (answer !== 'delete' || S.view !== 'record') return;
  }
  storage.remove('keptRoute');
  R.done = true;
  back();
  toast('Deleted from this phone.');
}

/* ---------- leaving ---------- */

onLeave('record', () => {
  frameAfterDrawing = null;
  frameSeq++;
  keepScreenOn(false);
  showRecordedLine(null);
  letMapRoam(false);
  S.home.fitted = false; // home frames the map again
  if (!R.done && R.phase === 'recording') {
    // Back while recording: stop, and keep what there is to send later
    const pts = soFar();
    if (pts) {
      keep(pts);
      toast('Recording stopped. Kept on this phone: open the menu, Add a taxi route I ride, to send it.', { ms: 6000 });
    } else {
      toast('Recording stopped. It was too short to keep.');
    }
  } else if (!R.done && R.phase === 'form' && !R.error) {
    readForm();
    keep(R.pts);
    toast('Kept on this phone for 7 days. To send it, open the menu: Add a taxi route I ride.', { ms: 6000 });
  }
  R = fresh();
});

focusOnOpen('record', () => $('record-title'));

/* ---------- drawing ---------- */

const header = (/** @type {string} */ title) =>
  html`<div class="rv-head">
    <button type="button" class="icon-btn" id="rec-back" data-action="back" aria-label="Back">${icon('back')}</button>
    <h2 id="record-title" tabindex="-1">${title}</h2>
  </div>`;

function renderRecording() {
  const n = R.rec ? R.rec.pts.length : 0;
  return html`${header(ADD_ROUTE)}
    <div class="rec-live"><span class="rec-dot" aria-hidden="true"></span><b>Recording</b></div>
    <p class="rec-say" role="status">
      ${n ? 'The green line on the map shows the road so far.' : 'Waiting for your location…'}
    </p>
    <p class="fine">Keep this screen open while you ride. Nothing is sent until you press Send.</p>
    ${
      S.here && !inBox(S.here.p, SERVICE_BOX)
        ? html`<p class="fine">No street map here yet: your line shows on a plain background.</p>`
        : nothing
    }
    <div class="rec-stop-bar">
      <button type="button" class="btn danger rec-stop" id="rec-stop" data-action="record-stop">
        ${icon('stop')}Stop: I got out
      </button>
    </div>`;
}

/**
 * One typed field.
 * @param {'from' | 'to' | 'board'} name
 * @param {string} label
 * @param {{ required?: boolean, max: number, hint?: string }} options
 */
const field = (name, label, { required = false, max, hint = '' }) =>
  html`<label class="login-label" for="rt-${name}">${label}</label>
    <input
      id="rt-${name}"
      class="login-input"
      name="${name}"
      type="text"
      ${required ? html`required` : nothing}
      maxlength="${max}"
      value="${R[name]}"
      autocomplete="off"
      autocapitalize="words"
      spellcheck="false"
      aria-describedby="${hint ? `rt-${name}-hint ` : ''}rt-${name}-err"
    />
    ${hint ? html`<p id="rt-${name}-hint" class="login-hint">${hint}</p>` : nothing}
    <p id="rt-${name}-err" class="field-err"></p>`;

function renderForm() {
  if (R.error) {
    return html`${header('Your taxi route')}
      <p class="rv-error" role="alert">${icon('report')}${R.error}</p>
      <p class="fine">Try again on your next taxi ride: tap Start once you sit in the taxi.</p>
      <div class="btn-row">
        <button type="button" class="btn ghost" id="rt-delete" data-action="record-delete">Delete</button
        ><button type="button" class="btn solid" id="rt-again" data-action="record-again">Record again</button>
      </div>`;
  }
  const province = /** @type {Record<string, string>} */ (PROVINCE_NAMES)[R.province] || R.province;
  return html`${header('Your taxi route')}
    <p class="rec-prov">${icon('pin')}<span>Recorded in <b>${province}</b></span></p>
    <form class="rec-form" data-form="route" novalidate aria-busy="${String(R.sending)}">
      ${field('from', 'From: where the taxi starts', { required: true, max: LIMITS.placeName })}
      ${field('to', 'To: where the taxi goes', { required: true, max: LIMITS.placeName })}
      ${field('board', "Words on the taxi's sign (if any)", {
        max: BOARD_MAX,
        hint: 'For example the place written on the card in the front window.',
      })}
      <p class="rec-msg" role="status">${R.msg}</p>
      <div class="rec-btns">
        <button type="submit" class="btn solid" id="rt-send">${icon('go')}Send</button>
        <button type="button" class="btn ghost" id="rt-keep" data-action="record-keep">
          ${icon('star')}Keep on this phone
        </button>
        <button type="button" class="btn danger" id="rt-delete" data-action="record-delete">
          ${icon('close')}Delete
        </button>
      </div>
      <p class="fine">Sent without your name. The first and last ${RECORDING.trimEnds} m of the ride are already cut
        off.</p>
    </form>`;
}

function renderSent() {
  return html`${header('Thank you')}
    <p class="rec-sent" role="status">${icon('check')}<span><b>Sent.</b> The Hamba nami team looks at every taxi
        route riders send.</span></p>
    <p class="fine">Ask other riders to add the taxi routes they ride too.</p>
    <div class="btn-row one">
      <button type="button" class="btn solid" id="rt-done" data-action="back">Done</button>
    </div>`;
}

registerView('record', () => {
  const box = $('record');
  const active = /** @type {HTMLElement | null} */ (document.activeElement);
  const focusId = active && box.contains(active) && active.id ? active.id : '';
  const view = R.phase === 'recording' ? renderRecording() : R.phase === 'form' ? renderForm() : renderSent();
  const changed = setHTML(box, view);
  if (changed && focusId) (document.getElementById(focusId) || $('record-title')).focus({ preventScroll: true });
  if (frameAfterDrawing) {
    frameLine(frameAfterDrawing);
    frameAfterDrawing = null;
  }
});

/** The form's own events: typing is kept in R, Enter or Send sends. */
export function bindRecord() {
  const box = $('record');
  box.addEventListener('input', e => {
    const input = /** @type {HTMLInputElement} */ (e.target);
    if (input.name === 'from' || input.name === 'to' || input.name === 'board') {
      R[input.name] = input.value;
      if (input.getAttribute('aria-invalid')) fieldError(input, '');
    }
  });
  box.addEventListener('submit', e => {
    e.preventDefault(); // stay on the page: the route is sent with fetch
    sendRoute();
  });
}

/* ---------- taps ---------- */

export const recordActions = {
  'add-route'() {
    openAddRoute();
  },
  'record-stop'() {
    stopRecording();
  },
  'record-again'() {
    startRecording(false);
  },
  'record-keep'() {
    keepRoute();
  },
  'record-delete'() {
    deleteRoute();
  },
};
