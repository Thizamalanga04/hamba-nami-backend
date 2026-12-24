/* Hamba nami owner page: the owner's dashboard. Two ways to make taxi routes more certain for riders:
     - a taxi permit -> photo -> three-step checklist -> the roads it lists -> a route on the real roads -> published
       or updated (FROM A TAXI PERMIT);
     - a way riders suggested and voted for -> drawn along the real roads -> checked and published (CONFIRMED BY RIDERS).
   This file starts the page and joins the parts together. The parts:
     shell.js     the left menu, the views (#overview, #scan...), the owner-access chip, where the map goes
     overview.js  Overview                access.js   Owner access: the owner's passkey or the owner key
     coverage.js  Coverage: where riders ask for routes and send them, by province
     prices.js    Prices: each taxi line's price, a placeholder until confirmed with the association
                  (price-rules.js: reading "R 18.50", and counting)
     scan.js      Scan a permit, step by step: photo.js (1, with camera.js and ocr.js), checklist.js (2),
                  editor.js (3, the route), publish.js (4, and Published routes) with evidence.js (the checks)
     reviews.js   Rider reviews           inbox.js    Feedback from riders
     ownermap.js  the map                 tapmode.js  choosing a place by tapping the map
     api.js       the server              data.js     the map data files
   It also tells the owner when a new version of this page is ready (the offline helper, sw.js, keeps the page on
   the phone and only switches to a new version when asked). */
import { openDialog } from '../shared/dialog.js';
import { $ } from '../shared/dom.js';
import { installErrorHandlers } from '../shared/errors.js';
import { fetchJSON } from '../shared/fetch.js';
import { html } from '../shared/html.js';
import { registerServiceWorker } from '../shared/sw-client.js';
import { onAccess, onLocked, startAccess } from './access.js';
import { matchAgain, setKnownAssociations, startChecklist } from './checklist.js';
import { coverageView, loadCoverage, lockCoverage, startCoverage } from './coverage.js';
import { loadPrices, lockPrices, publishedChanged, startPrices } from './prices.js';
import { loadNetwork, loadRoadMap } from './data.js';
import { getDraft, startEditor } from './editor.js';
import { inboxSpot, loadInbox, startInbox } from './inbox.js';
import { renderOverview } from './overview.js';
import { drawMap, fitTo } from './ownermap.js';
import { startPhotoStep } from './photo.js';
import {
  applyMatch,
  endNamed,
  isPublishing,
  knownAssociations,
  offerPublishing,
  publishedView,
  refreshPublished,
  startPublishing,
  whenNotPublishing,
  withdrawPublishing,
} from './publish.js';
import { loadReviews, reviewView, startReviews } from './reviews.js';
import { hasUnsavedWork, refreshScan, riderWayClosed, riderWayOpened, scanId, showDone, startScan } from './scan.js';
import { hideMapIn, showMapIn, startShell } from './shell.js';

/** @typedef {import('./data.js').Line} Line */
/** @typedef {import('./data.js').RouteItem} RouteItem */

/** The app version for error reports: "dev" until version.json has been read (or when it cannot be). */
let appVersion = 'dev';
/** @type {Line[]} the estimated lines, drawn faintly under everything else */
let estimated = [];
/** 'no': not loaded (asked again on the next change), 'asking': on the way, 'yes': loaded */
let haveEstimated = 'no';

function start() {
  installErrorHandlers({ version: () => appVersion, context: () => 'owner' });
  readVersion();
  startPhotoStep({ onChange: refreshScan, version: () => appVersion });
  startChecklist({ onChange: refreshScan, onMatch: () => applyMatch() });
  startEditor({
    onChange: redrawMap,
    onDrawn: draft => {
      offerPublishing(draft);
      refreshScan();
    },
    onCleared: () => {
      withdrawPublishing();
      refreshScan();
    },
    fit: fitTo,
    onEndNamed: endNamed,
    onRiderWay: riderWayOpened,
    onRiderWayClosed: riderWayClosed,
  });
  startPublishing({
    onChange: redrawMap,
    fit: fitTo,
    showMap: () => showMapIn('routes'),
    onReady: refreshScan,
    onPublished: showDone,
    onList: () => {
      setKnownAssociations(knownAssociations());
      publishedChanged();
      renderOverview();
    },
    onWording: refreshScan,
    scanId,
  });
  startReviews({
    onChange: redrawMap,
    fit: fitTo,
    showMap: shown => (shown ? showMapIn('review') : hideMapIn('review')),
  });
  startInbox({ onChange: redrawMap, fit: fitTo, showMap: () => showMapIn('feedback') });
  startCoverage({
    onChange: redrawMap,
    onSummary: renderOverview,
    fit: fitTo,
    showMap: shown => (shown ? showMapIn('coverage') : hideMapIn('coverage')),
  });
  startPrices({ onChange: renderOverview });
  startScan({ onChange: renderOverview });
  startShell();
  // rider reviews and feedback are the owner's only: they load once the page can act as the owner; the published
  // routes load again as the owner's list (it has each permit's last 4 characters), and a permit number confirmed
  // while the page was locked is checked against the published routes now
  onAccess(() => {
    loadReviews().finally(renderOverview);
    loadInbox().finally(renderOverview);
    loadCoverage();
    loadPrices().finally(renderOverview);
    refreshPublished();
    matchAgain();
    renderOverview();
  });
  onLocked(() => {
    refreshPublished();
    // nothing the key showed stays on screen (rider routes, asks, placeholder prices and notes), and nothing is asked
    // of the server without access: the same calm "shows here once this page has owner access" as a fresh page
    lockCoverage();
    lockPrices();
    renderOverview();
  });
  startAccess();
  renderOverview();
  askForEstimated();
  window.addEventListener('online', askForEstimated);
  // the road map is the biggest download: start it now, so the route step is quick. A failure is reported there.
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
        body: html`<p>Updating reloads this page. The permit scan you have not published is lost.</p>`,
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
    sent: coverageView(),
  });
}

start();
