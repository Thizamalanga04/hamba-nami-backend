/* Hamba nami owner page: a taxi permit -> the roads it lists -> a route on the real roads -> published for riders.
   This file starts the page and runs steps 1 (the owner key) and 2 (the permit text). The other parts:
     editor.js    step 3: the road list, the start and end, drawing the route
     publish.js   step 4 and the list of published routes
     ownermap.js  the map            tapmode.js  choosing a place by tapping the map
     ocr.js       reading the permit photo on this phone
     api.js       the server         data.js     the map data files
   It also tells the owner when a new version of this page is ready (the offline helper, sw.js, keeps the page on
   the phone and only switches to a new version when asked). */
import { openDialog } from '../shared/dialog.js';
import { $ } from '../shared/dom.js';
import { installErrorHandlers, logError } from '../shared/errors.js';
import { FetchError, fetchJSON } from '../shared/fetch.js';
import { html } from '../shared/html.js';
import { registerServiceWorker } from '../shared/sw-client.js';
import { parse, redact } from '../permit.js';
import { checkKey, explainError, hasOwnerKey, loadSavedKey, setOwnerKey } from './api.js';
import { loadNetwork, loadRoadMap } from './data.js';
import { getDraft, openPermit, startEditor } from './editor.js';
import { clearMessage, isBusy, setBusy, showMessage } from './feedback.js';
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

function start() {
  installErrorHandlers({ version: () => appVersion, context: () => 'owner' });
  readVersion();
  if (!startMap({ onTap: handleMapTap })) {
    // no WebGL: everything still works by typing places; the "choose on the map" buttons are hidden
    document.documentElement.classList.add('no-map');
    $('mapNote').hidden = false;
  }
  startKeyStep();
  startPermitStep();
  startEditor({
    onChange: redrawMap,
    onDrawn: offerPublishing,
    onCleared: withdrawPublishing,
    fit: fitTo,
    onEndNamed: endNamed,
  });
  startPublishing({ onChange: redrawMap, fit: fitTo });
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
  });
}

/* ---------- step 1: the owner key ---------- */

function startKeyStep() {
  const { key, remembered } = loadSavedKey();
  const input = field('key');
  const keep = field('keyKeep');
  input.value = key;
  keep.checked = remembered;
  const remember = () => setOwnerKey(input.value, keep.checked);
  input.addEventListener('input', remember);
  keep.addEventListener('change', remember);
  $('keyForm').addEventListener('submit', event => {
    event.preventDefault();
    checkOwnerKey();
  });
}

async function checkOwnerKey() {
  const button = $('keyBtn');
  const message = $('keyMsg');
  if (isBusy(button)) return;
  if (!hasOwnerKey()) {
    showMessage(message, 'Type the owner key first.', 'bad');
    return;
  }
  setBusy(button, true);
  showMessage(message, 'Checking…');
  try {
    await checkKey();
    showMessage(message, 'Key OK. You can publish.', 'good');
  } catch (error) {
    showMessage(message, explainError(error), 'bad');
    if (!(error instanceof FetchError)) throw error; // a bug, not the network: let the error log keep it
  } finally {
    setBusy(button, false);
  }
}

/* ---------- step 2: the permit ---------- */

function startPermitStep() {
  const photo = field('photo');
  photo.addEventListener('change', () => {
    const file = photo.files?.[0];
    photo.value = ''; // so choosing the same photo again still counts as a change
    if (file) readPhoto(file);
  });
  $('readBtn').addEventListener('click', findRoads);
}

/** @param {File} file */
async function readPhoto(file) {
  const message = $('ocrMsg');
  const photo = field('photo');
  const bar = /** @type {HTMLProgressElement} */ ($('ocrBar'));
  if (!canReadPhotos()) {
    showMessage(message, 'This phone cannot read photos here. Type the route instead.', 'bad');
    return;
  }
  photo.disabled = true; // one photo at a time: reading takes all the phone's attention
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
    photo.disabled = false;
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
