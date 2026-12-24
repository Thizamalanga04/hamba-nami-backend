/* About: what Hamba nami is, how the routes are made, privacy, and the rider's own data on this phone
   (ride recording on/off, send the last ride, send a problem report, delete everything). Opened from the menu
   (About & privacy) and from home's "How it works". The profile page (menu.js) uses deleteMyData too. */
import { openDialog } from '../shared/dialog.js';
import { clearErrors, recentErrors } from '../shared/errors.js';
import { fetchJSON } from '../shared/fetch.js';
import { html, nothing } from '../shared/html.js';
import { toast } from '../shared/toast.js';
import { deleteGuestPass, guestPassNoted } from './account.js';
import { isRecording } from './recorder.js';
import { statusBadge } from './status.js';
import { RIDER_KEYS, S, forgetOwnerOnPhone, ownerKeyOnPhone, storage } from './state.js';
import { sendRide } from './views/ride.js';

/** The app version (from version.json, stamped by scripts/release.sh). */
let version = 'dev';
export const appVersion = () => version;
/** @type {Promise<void> | null} one request for version.json, however many parts of the app ask */
let loading = null;
export function loadVersion() {
  loading =
    loading ||
    fetchJSON('version.json', { timeout: 5000 })
      .then(v => {
        if (v && typeof v.version === 'string') version = v.version;
      })
      .catch(() => {});
  return loading;
}

export async function showAbout() {
  const recording = storage.get('rec', /** @type {boolean | null} */ (null)) === true;
  const lastRide = storage.get('lastRide', null, isRecording);
  const errors = recentErrors();
  const answer = await openDialog({
    title: 'About Hamba\u00a0nami', // a no-break space: the name stays on one line
    body: html`<p><b>Find the taxi you need, without asking anyone.</b> Search where you want to go and Hamba nami shows
        which road to stand on, which taxi to take, where to change and where to get off.</p>
      <p><b>How sure each route is.</b> Every taxi route says so:</p>
      <ul class="sure-key">
        <li>${statusBadge('estimated')} worked out from road maps: taxis keep to main roads like Kenyon Howden Road.</li>
        <li>${statusBadge('confirmed')} riders agree taxis really go this way.</li>
        <li>${statusBadge('verified')} drawn from a taxi operating permit the Hamba nami team checked.</li>
        <li>${statusBadge('disputed')} ask before you get in, and tell us if you know the real way.</li>
      </ul>
      <p>If a route is wrong, say so in Check routes or Route feedback in the menu, tap the warning button while riding,
        or record your ride.</p>
      <p><b>Your privacy.</b> Your location stays on your phone unless you send it: a recorded ride, a map spot with
        feedback, or Home/Work with backup on. Rides are only recorded if you say yes, only the part in the taxi, and
        only sent if you send them. Recording is <b>${recording ? 'on' : 'off'}</b>. An account is optional: it keeps
        a nickname, your passkey's public key, your votes and what you send, and your trips and Home/Work only with
        backup on. Never an e-mail address, phone number or password. Without an account, rating a route, sending a
        taxi route or asking for routes uses an anonymous guest pass (no name); Delete my data on this phone deletes
        what it sent.</p>
      <p class="fine">Map data: Overture Maps and © OpenStreetMap contributors (ODbL). Map engine: MapLibre. Ranks shown
        are from public map data and are not yet checked. Version <span id="ver">${version}</span>.</p>`,
    buttons: [
      { label: recording ? 'Turn recording off' : 'Turn recording on', value: 'rec' },
      ...(lastRide ? [{ label: 'Send last ride', value: 'ride' }] : []),
      ...(errors.length ? [{ label: 'Send a problem report', value: 'errors' }] : []),
      { label: 'Delete my data on this phone', value: 'delete' },
      { label: 'Close', value: 'close', primary: true },
    ],
  });
  if (answer === 'rec') {
    storage.set('rec', !recording);
    toast(`Ride recording ${recording ? 'off' : 'on'}`);
  } else if (answer === 'ride' && lastRide) {
    sendRide(lastRide);
  } else if (answer === 'errors') {
    sendProblemReport();
  } else if (answer === 'delete') {
    deleteMyData();
  }
}

/** Errors this phone saw (messages and file positions only, never places), for the team to fix. */
function sendProblemReport() {
  const lines = recentErrors().map(e => `${e.t} v${e.v} ${e.m}${e.s ? ` @ ${e.s}` : ''}${e.c ? ` [${e.c}]` : ''}`);
  const text = `Hamba nami problem report (version ${version}, ${navigator.userAgent}):\n${lines.join('\n')}`;
  if (navigator.share) navigator.share({ title: 'Hamba nami problem report', text }).catch(() => {});
  else window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
}

/** Delete everything Hamba nami keeps on this phone (after asking). An account, if any, is kept: it has its own
    Delete my account in the profile page. A guest pass is not an account: what the guest sent with it (votes, routes,
    asks for routes) is deleted from the server first. The owner page's note and key go too (the owner types the key
    again). */
export async function deleteMyData() {
  const ownerKey = ownerKeyOnPhone();
  const answer = await openDialog({
    title: 'Delete your data?',
    body: html`<p>This deletes your Home and Work, your trips, recent places, settings, your last ride recording and
        your reports from this phone.
        ${S.ride.rec ? html`<b>The ride you are recording now is deleted too.</b>` : nothing}</p>
      ${
        guestPassNoted() && !S.me
          ? html`<p>The route votes, taxi routes and asks for routes you sent without an account are deleted from
              Hamba nami too.</p>`
          : nothing
      }
      ${ownerKey ? html`<p>The owner key kept on this phone goes too.</p>` : nothing}
      ${S.me ? html`<p class="fine">Your account is kept, with the trips it backed up.</p>` : nothing}`,
    buttons: [
      { label: 'Keep', value: 'keep' },
      { label: 'Delete', value: 'delete', primary: true, danger: true },
    ],
  });
  if (answer !== 'delete') return;
  // what a guest pass sent goes first; if Hamba nami cannot be reached the rider chooses (nothing deleted yet)
  const sent = await deleteGuestPass();
  if (sent === 'cancel') return;
  for (const key of RIDER_KEYS) storage.remove(key);
  forgetOwnerOnPhone();
  clearErrors();
  S.saved = {};
  S.recent = [];
  S.ride.rec = null;
  toast(
    S.me
      ? 'Deleted from this phone. Your account is kept: Profile & settings can delete it.'
      : sent === 'phone'
        ? 'Deleted from this phone. What you sent stays on Hamba nami until you delete your data again with internet.'
        : 'Deleted. Hamba nami keeps nothing else about you.',
    sent === 'phone' ? { ms: 6000 } : {},
  );
  setTimeout(() => location.reload(), 1200);
}
