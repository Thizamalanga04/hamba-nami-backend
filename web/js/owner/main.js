/* Hamba nami owner page. Two ways to make taxi routes more certain for riders:
     - a taxi permit -> the roads it lists -> a route on the real roads -> checked and published (FROM A TAXI PERMIT);
     - a way riders suggested and voted for -> drawn along the real roads -> checked and published (CONFIRMED BY RIDERS).
   This file starts the page and runs step 2 (the permit photo and text). The other parts:
     access.js    step 1: the owner's passkey or the owner key
     editor.js    step 3: the road list, the start and end, drawing the route
     publish.js   step 4 and the list of published routes   evidence.js  step 4's permit checks and the owner's tick
     reviews.js   Rider reviews          inbox.js  Feedback from riders
     ownermap.js  the map                tapmode.js  choosing a place by tapping the map
     ocr.js       reading the permit photo on this phone
     api.js       the server             data.js   the map data files
   It also tells the owner when a new version of this page is ready (the offline helper, sw.js, keeps the page on
   the phone and only switches to a new version when asked). */
import { openDialog } from '../shared/dialog.js';
import { $ } from '../shared/dom.js';
import { installErrorHandlers, logError } from '../shared/errors.js';
import { fetchJSON } from '../shared/fetch.js';
import { html } from '../shared/html.js';
import { registerServiceWorker } from '../shared/sw-client.js';
import { parse, redact } from '../permit.js';
import { onAccess, startAccess } from './access.js';
import { loadNetwork, loadRoadMap } from './data.js';
import { getDraft, openPermit, startEditor } from './editor.js';
import { clearMessage, isBusy, setBusy, showMessage } from './feedback.js';
import { inboxSpot, loadInbox, startInbox } from './inbox.js';
import { ReaderNotReady, canReadPhotos, readPermitPhoto } from './ocr.js';
import { drawMap, fitTo, startMap } from './ownermap.js';
import {
  endNamed,
  isPublishing,
  offerPublishing,
  publishedView,
  startPublishing,
  whenNotPublishing,
  withdrawPublishing,
} from './publish.js';
import { loadReviews, reviewView, startReviews } from './reviews.js';
import { handleMapTap } from './tapmode.js';

/** @typedef {import('./data.js').Line} Line */
/** @typedef {import('./data.js').RouteItem} RouteItem */

/** The app version for error reports: "dev" until version.json has been read (or when it cannot be). */
let appVersion = 'dev';
/** @type {Line[]} the estimated lines, drawn faintly under everything else */
let estimated = [];
/** 'no': not loaded (asked again on the next change), 'asking': on the way, 'yes': loaded */
let haveEstimated = 'no';

/** A form field by id (the type note lets the type checker know it has a .value). */
const field = (/** @type {string} */ id) => /** @type {HTMLInputElement} */ ($(id));
/** The two ways to give the permit photo: the camera, or a photo already taken. */
const PHOTO_INPUTS = ['photoCamera', 'photoFile'];

function start() {
  installErrorHandlers({ version: () => appVersion, context: () => 'owner' });
  readVersion();
  if (!startMap({ onTap: handleMapTap })) {
    // no WebGL: everything still works by typing places; the "choose on the map" buttons are hidden
    document.documentElement.classList.add('no-map');
    $('mapNote').hidden = false;
  }
  startPermitStep();
  startEditor({
    onChange: redrawMap,
    onDrawn: offerPublishing,
    onCleared: withdrawPublishing,
    fit: fitTo,
    onEndNamed: endNamed,
  });
  startPublishing({ onChange: redrawMap, fit: fitTo });
  startReviews({ onChange: redrawMap, fit: fitTo });
  startInbox({ onChange: redrawMap, fit: fitTo });
  // rider reviews and feedback are the owner's only: they load once the page can act as the owner
  onAccess(() => {
    loadReviews();
    loadInbox();
  });
  startAccess();
  askForEstimated();
  window.addEventListener('online', askForEstimated);
  // the road map is the biggest download: start it now, so "Find the roads" is quick. A failure is reported there.
  loadRoadMap().catch(() => {});
  registerServiceWorker({
    onUpdate: offerUpdate,
    // Update tapped in the rider app (another tab, or the installed app) reaches this page too: never reload it under
    // the owner's work. It reloads once that work is gone, or with this page's own Update button (which asks first).
    busy: () => isPublishing() || hasUnsavedWork(),
  });
}

/** Load the estimated lines for the map. Without signal the map shows none, and they are asked for again later. */
function askForEstimated() {
  if (haveEstimated !== 'no') return;
  haveEstimated = 'asking';
  loadNetwork()
    .then(network => {
      estimated = network.lines;
      haveEstimated = 'yes';
      redrawMap();
    })
    .catch(() => {
      haveEstimated = 'no'; // asked again on the next change on the page, or when the phone is back online
    });
}

/* ---------- a new version of this page ---------- */

/** Anything typed, found or drawn that a reload would lose (nothing of a draft is kept on the phone). */
function hasUnsavedWork() {
  const d = getDraft();
  return !!(/** @type {HTMLTextAreaElement} */ ($('text')).value.trim() || d.items.length || d.route || d.from || d.to);
}

/**
 * A new version is ready: offer it with an Update button. Never while a route is being published (updating reloads
 * the page), and the button waits for any publish still running before it switches.
 * @param {() => void} apply switches to the new version (the page reloads)
 */
async function offerUpdate(apply) {
  await whenNotPublishing();
  const bar = $('updateBar');
  const button = /** @type {HTMLButtonElement} */ ($('updateBtn'));
  button.onclick = async () => {
    if (hasUnsavedWork()) {
      const answer = await openDialog({
        title: 'Update now?',
        body: html`<p>Updating reloads this page. The permit text, roads and route you have not published are lost.</p>`,
        buttons: [
          { label: 'Not now', value: 'no' },
          { label: 'Update', value: 'yes', primary: true },
        ],
      });
      if (answer !== 'yes') return; // keep working: the Update button stays
    }
    button.disabled = true;
    $('updateText').textContent = 'Updating…';
    await whenNotPublishing();
    apply();
  };
  bar.hidden = false;
  document.documentElement.classList.add('has-update');
}

async function readVersion() {
  try {
    const info = await fetchJSON('version.json', { timeout: 10000 });
    if (typeof info?.version === 'string') appVersion = info.version;
  } catch {
    /* keep "dev" */
  }
}

/** Show everything on the map as it is now. Called after every change. */
function redrawMap() {
  askForEstimated();
  const draft = getDraft();
  const { published, shownId } = publishedView();
  drawMap({
    estimated,
    published,
    shownId,
    route: draft.route,
    back: draft.back?.ok ? draft.back : null,
    from: draft.from,
    to: draft.to,
    points: /** @type {RouteItem[]} */ (draft.items.filter(item => item.kind === 'point')),
    review: reviewView(),
    spot: inboxSpot(),
  });
}

/* ---------- step 2: the permit ---------- */

function startPermitStep() {
  for (const id of PHOTO_INPUTS) {
    const photo = field(id);
    photo.addEventListener('change', () => {
      const file = photo.files?.[0];
      photo.value = ''; // so choosing the same photo again still counts as a change
      if (file) readPhoto(file);
    });
  }
  $('readBtn').addEventListener('click', findRoads);
}

/** @param {boolean} disabled */
const setPhotoInputs = disabled => {
  for (const id of PHOTO_INPUTS) field(id).disabled = disabled;
};

/** @param {File} file */
async function readPhoto(file) {
  const message = $('ocrMsg');
  const bar = /** @type {HTMLProgressElement} */ ($('ocrBar'));
  if (!canReadPhotos()) {
    showMessage(message, 'This phone cannot read photos here. Type the route instead.', 'bad');
    return;
  }
  setPhotoInputs(true); // one photo at a time: reading takes all the phone's attention
  showMessage(message, 'Getting the photo reader ready (about 7 MB the first time)…');
  bar.value = 0;
  bar.hidden = false;
  let reading = false;
  try {
    const text = await readPermitPhoto(file, progress => {
      if (!reading) {
        reading = true;
        showMessage(message, 'Reading the permit on this phone…');
      }
      bar.value = progress;
    });
    if (text.length < 10) {
      showMessage(
        message,
        'Could not read words in that photo. Try again in good light, flat and straight on, or type the route.',
        'bad',
      );
      return;
    }
    field('text').value = text;
    showMessage(message, 'Read. Check the text below and fix any mistakes, then press Find the roads.', 'good');
  } catch (error) {
    if (error instanceof ReaderNotReady) {
      // no signal or a cut-off download: not a bug, so nothing goes in the error log
      showMessage(
        message,
        'The photo reader could not download. Check the connection and choose the photo again, or type the route.',
        'bad',
      );
      return;
    }
    logError(error, { version: appVersion, context: 'owner: reading a permit photo' });
    const why = error instanceof Error ? error.message : String(error);
    showMessage(
      message,
      `Could not read the photo on this phone (${why}). Type the route instead, or copy the text with your phone camera’s text tool and paste it.`,
      'bad',
    );
  } finally {
    setPhotoInputs(false);
    bar.hidden = true;
  }
}

async function findRoads() {
  const button = $('readBtn');
  const message = $('readMsg');
  const box = field('text');
  if (isBusy(button)) return;
  // names, ID and phone numbers go before anything else reads the text (typed or pasted text too)
  const text = redact(box.value);
  box.value = text;
  if (text.trim().length < 5) {
    showMessage(message, 'Add a photo or type the route first.', 'bad');
    return;
  }
  setBusy(button, true);
  showMessage(message, 'Looking for the roads…');
  try {
    const roads = await loadRoadMap().catch(() => null);
    if (!roads) {
      showMessage(message, 'Could not load the road map. Check the connection and try again.', 'bad');
      return;
    }
    await openPermit(parse(text), roads);
    clearMessage(message);
  } finally {
    setBusy(button, false);
  }
}

start();
