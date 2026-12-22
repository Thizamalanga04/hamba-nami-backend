/* Go mode: one big instruction at a time. Steps move on by themselves when GPS shows you got there, or with the
   arrow button. "Get off soon" is shown, buzzed, chimed and read out before your stop. Each taxi step says how sure
   its line is (ESTIMATED ROUTE, CONFIRMED BY RIDERS, FROM A TAXI PERMIT, or CHECK).
   While you ride: the screen stays on, one short ad may show once, and the ride is recorded only if you said yes.
   At the end: "Did the taxi go this way?" counts as a rider's vote (peer review, views/review.js); a recorded ride
   can be sent as the right way for riders to vote on. */
import { dist } from '../../geo.js';
import { say } from '../../shared/announce.js';
import { $, download, vibrate } from '../../shared/dom.js';
import { openDialog } from '../../shared/dialog.js';
import { fetchJSON } from '../../shared/fetch.js';
import { checkTrack } from '../../shared/community-rules.js';
import { api } from '../../shared/api.js';
import { html, icon, nothing, setHTML } from '../../shared/html.js';
import { toast } from '../../shared/toast.js';
import { isSignedIn, requireSignIn } from '../account.js';
import { followRider, fitTo, levelCamera } from '../camera.js';
import { DISTANCE, RECORDING, TIMING } from '../config.js';
import { rankName } from '../mapview.js';
import { closest } from '../../search.js';
import { back, focusOnOpen, go, onLeave } from '../nav.js';
import { lineById, setLineReview, stepStatus } from '../planning.js';
import { flushRender, invalidate, registerView } from '../render.js';
import { addFix, addReport, finishRecording, newRecording, toGPX } from '../recorder.js';
import { is } from '../../shared/storage.js';
import { S, storage } from '../state.js';
import { noteTripStarted } from '../tripsui.js';
import { spokenStatus, statusBadge } from '../status.js';
import { buildSteps, rides, shortName } from '../trip.js';
import { reframe } from './preview.js';
import { castVote, fromTo, openReviewLine, SIGN_IN_TO_VOTE, wordsFor } from './review.js';

/** @typedef {import('../trip.js').Step} Step */

/* ---------- starting and ending ---------- */

/** A named place near a point, to say where to get off ("near Spar"), or ''. */
function landmark(/** @type {import('../../geo.js').LngLat} */ p) {
  const e = S.places ? closest(S.places, p, 'rbp', 160) : null;
  return e ? e.name : '';
}

/** The steps for the chosen route. */
export function stepsFor(/** @type {import('../../planner.js').Option} */ o) {
  return buildSteps(o, /** @type {import('../state.js').Place} */ (S.to), { rankName, landmark, statusOf: stepStatus });
}

/** "Go now": ask about recording once, then start. */
async function startRide() {
  const o = S.opts[S.sel];
  if (!o || !S.to) return;
  unlockSound(); // must happen during the tap
  const canRecord = S.gps === 'on' && !o.walkOnly;
  let consent = storage.get('rec', /** @type {boolean | null} */ (null), v => typeof v === 'boolean');
  if (consent === null && canRecord) {
    const answer = await openDialog({
      title: 'Help map taxi routes?',
      body: html`<p>Hamba nami can <b>record the path of your taxi ride</b> on your phone. It shows us the real roads
          taxis use, so the routes stop being estimates.</p>
        <p class="fine">Only the part in the taxi is recorded, never your walk. Nothing is sent unless you choose to
          send it at the end, and the start and end of the ride are cut off. You can change this in the menu.</p>`,
      buttons: [
        { label: 'Not now', value: 'no' },
        { label: 'Yes, record', value: 'yes', primary: true },
      ],
    });
    if (answer === null) return; // closed without choosing: stay on the preview
    consent = answer === 'yes';
    storage.set('rec', consent);
  }
  S.ride.steps = stepsFor(o);
  S.ride.step = 0;
  S.ride.follow = !!(S.here && S.gps === 'on');
  S.ride.adShown = false;
  S.ride.rec = consent && canRecord ? newRecording(rides(o)[0], Date.now()) : null;
  unsaved = 0;
  noteTripStarted(); // for "Your trips": trips that repeat come back by themselves
  go('ride');
  flushRender(); // draw the instruction card first: the camera leaves room for it
  keepScreenOn(true);
  if (S.ride.follow) followRider(true);
  else showStep();
}

/**
 * The rider's answer to "Did the taxi go this way?" when Go mode asked it on arriving (null: not sure), used once Go
 * mode is left; undefined when it was not asked.
 * @type {'yes' | 'no' | null | undefined}
 */
let answeredOnArrival;

/** Leaving Go mode (Back, End, or arriving). */
function finishRide() {
  const rec = S.ride.rec;
  // the taxi this ride was on, if the rider got as far as sitting in it, and whether they were asked about it yet
  const taxi = riddenTaxi();
  const answered = answeredOnArrival;
  answeredOnArrival = undefined;
  S.ride.rec = null;
  S.ride.step = -1;
  S.ride.follow = false;
  hideAd();
  keepScreenOn(false);
  $('reports').hidden = true;
  levelCamera();
  reframe();
  const kept = rec ? finishRecording(rec, Date.now()) : null;
  if (kept) storage.set('lastRide', kept);
  afterRide(taxi, answered, kept);
}
onLeave('ride', finishRide);

/**
 * The first taxi of the trip, once the rider has been in it (Go mode has moved past its step), with whether it was the
 * only taxi: only then is a recording of the ride the path of that one line.
 * @returns {{ line: string, only: boolean } | null}
 */
function riddenTaxi() {
  const taxis = S.ride.steps.filter(s => s.kind === 'ride');
  const first = S.ride.steps.findIndex(s => s.kind === 'ride');
  if (first < 0 || S.ride.step <= first) return null;
  const line = /** @type {string} */ (taxis[0].line);
  return { line, only: taxis.length === 1 };
}

/**
 * After the ride: ask about the taxi (unless asked on arriving), count the answer as the rider's vote, then offer to
 * send a recorded ride.
 * @param {{ line: string, only: boolean } | null} taxi
 * @param {'yes' | 'no' | null | undefined} answered the answer given on arriving, if it was asked then
 * @param {import('../recorder.js').Recording | null} kept the recorded ride, trimmed
 */
async function afterRide(taxi, answered, kept) {
  const answer = answered !== undefined ? answered : taxi ? await askAboutTaxi(taxi.line, false) : null;
  if (answer === 'no' && kept) {
    kept.wrong = true; // a yes/no on the file, never where you are now (your destination)
    storage.set('lastRide', kept);
  }
  if (!kept) return;
  // the recording is the path of the line voted on only when the trip had that one taxi
  const asWay = answer === 'no' && !!taxi && taxi.only && kept.line === taxi.line ? taxi.line : null;
  offerSend(kept, asWay);
}

/**
 * "Did the taxi go this way?": the rider's vote on the line (rode: they were in it). Guests are not asked to log in
 * here (they just arrived); their answer stays on the phone and a Log in button can make it count.
 * @param {string} lineId
 * @param {boolean} atTheEnd the trip is done (else the rider ended Go mode after the taxi, before the end)
 * @returns {Promise<'yes' | 'no' | null>} null: not sure, or put away
 */
async function askAboutTaxi(lineId, atTheEnd) {
  const L = lineById(lineId);
  const answer = await openDialog({
    title: atTheEnd ? 'You have arrived' : 'Your taxi ride',
    body: html`<p class="ask">Did the taxi go this way?</p>
      ${
        L
          ? html`<p class="ask-line">
            ${icon('taxi')}<span>${fromTo(L)}${
              L.via && L.via.length ? html`<small>Via ${L.via.slice(0, 3).join(', ')}</small>` : nothing
            }</span>
          </p>`
          : nothing
      }
      <p class="fine">Riders vote on the real taxi routes. When enough riders agree, a route is confirmed for
        everyone.</p>`,
    buttons: [
      { label: 'Yes, this way', value: 'yes', primary: true },
      { label: 'No, the route was wrong', value: 'no' },
      { label: 'Not sure', value: 'unsure' },
    ],
  });
  if (answer !== 'yes' && answer !== 'no') return null;
  if (answer === 'no') count('wrong');
  if (isSignedIn()) {
    voteFromRide(lineId, answer);
  } else {
    toast('Thanks. Log in to make your answer count as a vote.', {
      action: {
        label: 'Log in',
        run: async () => {
          if (await requireSignIn(SIGN_IN_TO_VOTE)) voteFromRide(lineId, answer);
        },
      },
    });
  }
  return answer;
}

/** Count the answer at the end of a ride as this rider's vote on the line. */
async function voteFromRide(/** @type {string} */ lineId, /** @type {'yes' | 'no'} */ choice) {
  try {
    await castVote(lineId, { choice, rode: true });
    toast('Thanks. Your vote counts.');
  } catch (err) {
    toast(wordsFor(err));
  }
}

/** New points since the ride was last stored. */
let unsaved = 0;

/**
 * Store the ride so far (trimmed, like a finished one), so closing the browser or the phone dropping the tab
 * does not lose it: About > Send last ride still has it. Finishing the ride replaces it with the whole ride.
 */
function saveSoFar() {
  if (S.view !== 'ride' || !S.ride.rec) return;
  unsaved = 0;
  const kept = finishRecording(S.ride.rec, Date.now());
  if (kept) storage.set('lastRide', kept);
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') saveSoFar();
});
window.addEventListener('pagehide', saveSoFar);

/* ---------- the instruction card ---------- */

/** Show the current step on the card and on the map. */
function showStep() {
  const s = S.ride.steps[S.ride.step];
  if (!s) return;
  flushRender(); // the card for this step first: the camera leaves room for it
  if (S.ride.follow && S.here) followRider();
  else frameStep();
  if (s.kind === 'ride' && !S.ride.adShown) {
    S.ride.adShown = true; // one short ad, only once seated in the taxi
    setTimeout(showAd, TIMING.adDelayMs);
  }
  say(`${s.big}. ${s.sub}${s.kind === 'ride' && s.status ? `. ${spokenStatus(s.status)}.` : ''}`);
  invalidate();
}

/** Fit the map to the current step (and you, when the phone knows where you are). */
function frameStep() {
  const s = S.ride.steps[S.ride.step];
  if (s) fitTo(s.geom.concat(S.here && S.gps === 'on' ? [S.here.p] : []), { maxZoom: 16.5 });
}

registerView('ride', () => {
  const steps = S.ride.steps;
  const s = steps[S.ride.step];
  if (!s) return;
  const soon = s.kind === 'ride' && !!s.warned;
  $('instr').classList.toggle('soon', soon);
  setHTML($('instr-ic'), icon(soon ? 'report' : s.icon));
  $('instr-big').textContent = soon ? 'Get off soon' : s.big;
  $('instr-sub').textContent = soon ? `At ${s.off}` : s.sub;
  const sure = $('instr-est');
  sure.hidden = !(s.kind === 'ride' && s.status);
  if (s.kind === 'ride' && s.status) {
    sure.className = ''; // the badge inside carries the look (index.html starts it as the gold ESTIMATED one)
    setHTML(sure, statusBadge(s.status, { route: true }));
  }
  setHTML(
    $('instr-dots'),
    html`${steps.map((_, i) => html`<i class="${i === S.ride.step ? 'on' : i < S.ride.step ? 'done' : ''}"></i>`)}`,
  );
  $('nav-step').textContent = `Step ${S.ride.step + 1} of ${steps.length}`;
  const next = steps[S.ride.step + 1];
  $('nav-rem').textContent = next ? `Next: ${next.big}` : 'Last step';
  const last = S.ride.step === steps.length - 1;
  setHTML($('next'), icon(last ? 'flag' : 'go'));
  $('next').setAttribute('aria-label', last ? 'Finish' : 'Next step');
  $('recdot').hidden = !(S.ride.rec && s.kind === 'ride');
  $('recenter').hidden = S.ride.follow;
});

focusOnOpen('ride', () => $('instr-big'));

/** Move to the next step. At the end: "You have arrived". */
function nextStep(/** @type {boolean} */ auto) {
  if (S.ride.step >= S.ride.steps.length - 1) {
    arrived();
    return;
  }
  S.ride.step++;
  if (auto) {
    vibrate(80);
    chime(false);
  }
  showStep();
}

/** The last step is done: ask about the taxi (a trip with one) while Go mode still shows, then leave it. */
async function arrived() {
  const taxi = riddenTaxi();
  if (taxi) {
    const answer = await askAboutTaxi(taxi.line, true);
    if (S.view !== 'ride') return; // Back was pressed meanwhile: the ride is already over
    answeredOnArrival = answer;
  }
  if (S.view === 'ride') back();
}

/* ---------- following you ---------- */

/** On every GPS fix in Go mode: follow, warn before your stop, step forward, record. */
export function onRideFix(/** @type {GeolocationCoordinates} */ coords) {
  if (S.view !== 'ride' || !S.here) return;
  const s = S.ride.steps[S.ride.step];
  if (!s) return;
  if (S.ride.rec && s.kind === 'ride' && addFix(S.ride.rec, coords, Date.now()) && ++unsaved >= RECORDING.saveEvery) {
    saveSoFar(); // only the taxi part is recorded
  }
  if (S.ride.follow) followRider();
  const d = dist(S.here.p, s.target);
  if (s.kind === 'ride') {
    if (d < DISTANCE.getOffSoon && !s.warned) {
      s.warned = true;
      vibrate([250, 120, 250]);
      chime(true);
      say(`Get off soon, at ${s.off}`, { urgent: true });
      invalidate();
    }
    if (d < DISTANCE.arriveRide) nextStep(true);
  } else if (s.kind !== 'arrive' && d < (s.kind === 'final' ? DISTANCE.arriveFinal : DISTANCE.arriveWalk)) {
    nextStep(true);
  }
}

/** You moved the map yourself: stop following until you tap the button. */
export function stopFollowing() {
  if (S.view !== 'ride' || !S.ride.follow) return;
  S.ride.follow = false;
  invalidate();
}

/* ---------- screen on, sound ---------- */

/** @type {WakeLockSentinel | null} */
let wakeLock = null;

/** Keep the screen on while riding (where the browser allows it; it is released when the tab is hidden). */
async function keepScreenOn(/** @type {boolean} */ on) {
  try {
    if (on && !wakeLock && 'wakeLock' in navigator && document.visibilityState === 'visible') {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => {
        wakeLock = null;
      });
    } else if (!on && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch {
    // low battery mode or not allowed: the screen may turn off, steps still move on
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && S.view === 'ride') keepScreenOn(true);
});

/** @type {AudioContext | null} */
let audio = null;

/** Browsers only allow sound after a tap: prepare it when you tap Go. */
function unlockSound() {
  try {
    const Ctx = window.AudioContext || /** @type {any} */ (window).webkitAudioContext;
    if (!audio && Ctx) audio = new Ctx();
    if (audio && audio.state === 'suspended') audio.resume();
  } catch {
    audio = null;
  }
}

/** A short two-note chime (a double one before your stop). */
function chime(/** @type {boolean} */ urgent) {
  if (!audio) return;
  const now = audio.currentTime;
  const notes = urgent ? [880, 660, 880, 660] : [660, 880];
  notes.forEach((f, i) => {
    const osc = /** @type {AudioContext} */ (audio).createOscillator();
    const gain = /** @type {AudioContext} */ (audio).createGain();
    const t = now + i * 0.18;
    osc.frequency.value = f;
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.25, t + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
    osc.connect(gain).connect(/** @type {AudioContext} */ (audio).destination);
    osc.start(t);
    osc.stop(t + 0.17);
  });
}

/* ---------- the ad (only while riding, from web/data/ads.json; none there = no ad) ---------- */

/** @type {Promise<string[]> | null} */
let adsLoading = null;
/** @type {ReturnType<typeof setTimeout> | undefined} */
let adTimer;

function loadAds() {
  if (!adsLoading) {
    adsLoading = fetchJSON('data/ads.json', { timeout: 5000 })
      .then(d =>
        d && Array.isArray(d.ads)
          ? d.ads.map(a => (a && typeof a.text === 'string' ? a.text.trim() : '')).filter(Boolean)
          : [],
      )
      .catch(() => []);
  }
  return adsLoading;
}

async function showAd() {
  const ads = await loadAds();
  const s = S.ride.steps[S.ride.step];
  if (!ads.length || S.view !== 'ride' || !s || s.kind !== 'ride') return;
  $('adtext').textContent = ads[Math.floor(Math.random() * ads.length)];
  $('banner').classList.add('show');
  clearTimeout(adTimer);
  adTimer = setTimeout(hideAd, TIMING.adShowMs);
}

function hideAd() {
  clearTimeout(adTimer);
  $('banner').classList.remove('show');
}

/* ---------- reports and recordings ---------- */

const REPORT_KINDS = ['queue', 'full', 'blocked', 'none', 'wrong'];

/** Count a report on this phone (no place, no time: just how many of each kind). */
function count(/** @type {string} */ kind) {
  const counts = /** @type {Record<string, number>} */ (storage.get('reports', {}, is.object));
  counts[kind] = (counts[kind] || 0) + 1;
  storage.set('reports', counts);
}

function report(/** @type {string} */ kind) {
  if (!REPORT_KINDS.includes(kind)) return;
  count(kind);
  const s = S.ride.steps[S.ride.step];
  // a place goes into the recording only while you sit in the taxi, like the track itself (never on the walk)
  const pinned = !!(S.ride.rec && S.here && s && s.kind === 'ride');
  if (pinned) addReport(/** @type {import('../recorder.js').Recording} */ (S.ride.rec), kind, S.here.p);
  toggleReports(false);
  toast(pinned ? 'Thanks. Added to your ride recording.' : 'Thanks. Saved on this phone.');
}

function toggleReports(/** @type {boolean} */ open) {
  $('reports').hidden = !open;
  $('report').setAttribute('aria-expanded', String(open));
  if (open) /** @type {HTMLElement} */ ($('reports').querySelector('button')).focus();
}

/**
 * After a recorded ride: offer to send it. When the rider said the taxi went another way, the ride itself can be
 * that way: sent to Hamba nami, other riders see it as a suggested way and vote on it.
 * @param {import('../recorder.js').Recording} rec
 * @param {string | null} asWayFor the line the ride can be a suggested way for
 */
async function offerSend(rec, asWayFor) {
  const toward = shortName(rec.lineName.split(' → ')[1] || '');
  const track = asWayFor ? checkTrack(rec.pts.map(q => [q[0], q[1]])) : null;
  const asWay = track && 'pts' in track ? track.pts : null;
  const answer = await openDialog({
    title: 'Send this ride?',
    body: html`<p>You recorded the path of your taxi${toward ? html` toward <b>${toward}</b>` : ''}. Sending it helps
        confirm the route for everyone.</p>
      ${
        asWay
          ? html`<p class="fine">Your ride without its first and last ${RECORDING.trimEnds} m is shown to other riders
            as a suggested way, without your name.</p>`
          : nothing
      }
      <p class="fine">A ride file goes wherever you choose, for example WhatsApp to the Hamba nami team. Unsent rides
        are deleted from this phone after a week.</p>`,
    buttons: asWay
      ? [
          { label: 'Send my ride as the right way', value: 'way', primary: true },
          { label: 'Send ride file', value: 'send' },
          { label: 'Not now', value: 'no' },
        ]
      : [
          { label: 'Not now', value: 'no' },
          { label: 'Send ride', value: 'send', primary: true },
        ],
  });
  if (answer === 'send') sendRide(rec);
  if (answer === 'way' && asWay && asWayFor) suggestWay(asWayFor, asWay);
}

/**
 * Send a ride as a suggested way for a line (POST /api/suggestions): only its points, no times, no accuracy, no
 * place it was boarded. The server counts it as the sender's vote for that way.
 * @param {string} lineId
 * @param {import('../../shared/community-rules.js').LngLat[]} pts already checked (checkTrack)
 */
async function suggestWay(lineId, pts) {
  if (!(await requireSignIn('Log in to send your ride as a suggested way. It is shown without your name.'))) return;
  try {
    const answer = await api('suggestions', { method: 'POST', body: { line: lineId, pts } });
    setLineReview(lineId, answer && answer.review);
    toast('Thanks. Riders can now vote on your way.', {
      action: { label: 'See it', run: () => openReviewLine(lineId) },
    });
  } catch (err) {
    toast(wordsFor(err));
  }
}

/** Share the ride file (WhatsApp, email…), or save it where sharing files is not possible. */
export function sendRide(/** @type {import('../recorder.js').Recording} */ rec) {
  const name = `hamba-nami-ride-${rec.started.slice(0, 10)}.gpx`;
  const blob = new Blob([toGPX(rec)], { type: 'application/gpx+xml' });
  const file = typeof File === 'function' ? new File([blob], name, { type: 'application/gpx+xml' }) : null;
  if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
    navigator
      .share({ files: [file], title: 'Hamba nami ride', text: `Taxi ride recording for Hamba nami: ${rec.lineName}` })
      .catch(() => {});
    return;
  }
  download(blob, name);
  toast('Saved the ride file. Send it to the Hamba nami team.');
}

/* ---------- taps ---------- */

export const rideActions = {
  go: startRide,
  next() {
    nextStep(false);
  },
  end() {
    back();
  },
  reports() {
    toggleReports($('reports').hidden);
  },
  report(/** @type {DOMStringMap} */ d) {
    report(d.kind || '');
  },
  'ad-close': hideAd,
};

/** The round button in Go mode: follow you again, or show the whole step when the phone does not know where you are. */
export function followAgain() {
  if (!S.here || S.gps !== 'on') {
    frameStep();
    return;
  }
  S.ride.follow = true;
  followRider(true);
  invalidate();
}

/** Escape closes the report panel first. Returns true if it did. */
export function closeReports() {
  if ($('reports').hidden) return false;
  toggleReports(false);
  $('report').focus();
  return true;
}
