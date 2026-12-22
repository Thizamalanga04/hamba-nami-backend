/* About: what Hamba nami is, how the routes are made, privacy, and the rider's own data on this phone
   (ride recording on/off, send the last ride, send a problem report, delete everything). */
import { openDialog } from '../shared/dialog.js';
import { clearErrors, recentErrors } from '../shared/errors.js';
import { fetchJSON } from '../shared/fetch.js';
import { html, nothing } from '../shared/html.js';
import { toast } from '../shared/toast.js';
import { isRecording } from './recorder.js';
import { RIDER_KEYS, S, storage } from './state.js';
import { sendRide } from './views/ride.js';

/** The app version (from version.json, stamped by scripts/release.sh). */
let version = 'dev';
export const appVersion = () => version;
export function loadVersion() {
  return fetchJSON('version.json', { timeout: 5000 })
    .then(v => {
      if (v && typeof v.version === 'string') version = v.version;
    })
    .catch(() => {});
}

export async function showAbout() {
  const recording = storage.get('rec', /** @type {boolean | null} */ (null)) === true;
  const lastRide = storage.get('lastRide', null, isRecording);
  const errors = recentErrors();
  const answer = await openDialog({
    title: 'About Hamba nami',
    body: html`<p><b>Find the taxi you need, without asking anyone.</b> Search where you want to go and Hamba nami shows
        which road to stand on, which taxi to take, where to change and where to get off.</p>
      <p><b>The routes are estimates.</b> Minibus taxi routes in Durban south are not published anywhere, so we worked
        them out from road maps: taxis keep to main roads like Kenyon Howden Road and South Coast Road. Real rides fix
        the mistakes. If a route is wrong, tap the warning button while riding, or record your ride.</p>
      <p><b>Your privacy.</b> Your location stays on your phone. Rides are only recorded if you say yes, only the part
        in the taxi, and only sent if you send them. Recording is <b>${recording ? 'on' : 'off'}</b>.</p>
      <p class="fine">Taxi owner or association? <a href="owner.html">Update a route from a permit</a>.</p>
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

async function deleteMyData() {
  const answer = await openDialog({
    title: 'Delete your data?',
    body: html`<p>This deletes your Home and Work, recent places, settings, your last ride recording and your reports
      from this phone. ${S.ride.rec ? html`<b>The ride you are recording now is deleted too.</b>` : nothing}</p>`,
    buttons: [
      { label: 'Keep', value: 'keep' },
      { label: 'Delete', value: 'delete', primary: true },
    ],
  });
  if (answer !== 'delete') return;
  for (const key of RIDER_KEYS) storage.remove(key);
  clearErrors();
  S.saved = {};
  S.recent = [];
  S.ride.rec = null;
  toast('Deleted. Hamba nami keeps nothing else about you.');
  setTimeout(() => location.reload(), 1200);
}
