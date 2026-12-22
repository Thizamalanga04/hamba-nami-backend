/* Go mode: one big instruction at a time. Steps move on by themselves when GPS shows you got there, or with the
   arrow button. "Get off soon" is shown, buzzed, chimed and read out before your stop.
   While you ride: the screen stays on, one short ad may show once, and the ride is recorded only if you said yes. */
import { dist } from '../../geo.js';
import { say } from '../../shared/announce.js';
import { $, download, vibrate } from '../../shared/dom.js';
import { openDialog } from '../../shared/dialog.js';
import { fetchJSON } from '../../shared/fetch.js';
import { html, icon, setHTML } from '../../shared/html.js';
import { toast } from '../../shared/toast.js';
import { followRider, fitTo, levelCamera } from '../camera.js';
import { DISTANCE, RECORDING, TIMING } from '../config.js';
import { rankName } from '../mapview.js';
import { closest } from '../../search.js';
import { back, focusOnOpen, go, onLeave } from '../nav.js';
import { isEstimated } from '../planning.js';
import { flushRender, invalidate, registerView } from '../render.js';
import { addFix, addReport, finishRecording, newRecording, toGPX } from '../recorder.js';
import { is } from '../../shared/storage.js';
import { S, storage } from '../state.js';
import { buildSteps, rides, shortName } from '../trip.js';
import { reframe } from './preview.js';

/** @typedef {import('../trip.js').Step} Step */

/* ---------- starting and ending ---------- */

/** A named place near a point, to say where to get off ("near Spar"), or ''. */
function landmark(/** @type {import('../../geo.js').LngLat} */ p) {
  const e = S.places ? closest(S.places, p, 'rbp', 160) : null;
  return e ? e.name : '';
}

/** The steps for the chosen route. */
export function stepsFor(/** @type {import('../../planner.js').Option} */ o) {
  return buildSteps(o, /** @type {import('../state.js').Place} */ (S.to), { rankName, landmark, isEstimated });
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
          send it at the end, and the start and end of the ride are cut off. You can change this in About.</p>`,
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
  go('ride');
  flushRender(); // draw the instruction card first: the camera leaves room for it
  keepScreenOn(true);
  if (S.ride.follow) followRider(true);
  else showStep();
}

/** Leaving Go mode (Back, End, or arriving). */
function finishRide() {
  const rec = S.ride.rec;
  S.ride.rec = null;
  S.ride.step = -1;
  S.ride.follow = false;
  hideAd();
  keepScreenOn(false);
  $('reports').hidden = true;
  levelCamera();
  reframe();
  if (!rec) return;
  const kept = finishRecording(rec, Date.now());
  if (kept) {
    storage.set('lastRide', kept);
    offerSend(kept);
  }
}
onLeave('ride', finishRide);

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
  say(`${s.big}. ${s.sub}${s.kind === 'ride' && s.estimated ? '. Estimated route.' : ''}`);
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
  $('instr-est').hidden = !(s.kind === 'ride' && s.estimated);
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

async function arrived() {
  const answer = await openDialog({
    title: 'You have arrived',
    body: html`<p>Was the taxi route right?</p>
      <p class="fine">If the taxi went another way, tell us: the route is an estimate and riders fix it.</p>`,
    buttons: [
      { label: 'Route was wrong', value: 'wrong' },
      { label: 'Done', value: 'done', primary: true },
    ],
  });
  if (answer === 'wrong') {
    count('wrong');
    if (S.ride.rec) S.ride.rec.wrong = true; // a yes/no on the file, never where you are now (your destination)
    toast('Thanks. We will check this route.');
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

/** After a recorded ride: offer to send it. */
async function offerSend(/** @type {import('../recorder.js').Recording} */ rec) {
  const toward = shortName(rec.lineName.split(' → ')[1] || '');
  const answer = await openDialog({
    title: 'Send this ride?',
    body: html`<p>You recorded the path of your taxi${toward ? html` toward <b>${toward}</b>` : ''}. Sending it helps
        confirm the route for everyone.</p>
      <p class="fine">It goes wherever you choose, for example WhatsApp to the Hamba nami team. The start and end are
        cut off. Unsent rides are deleted from this phone after a week.</p>`,
    buttons: [
      { label: 'Not now', value: 'no' },
      { label: 'Send ride', value: 'send', primary: true },
    ],
  });
  if (answer === 'send') sendRide(rec);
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
