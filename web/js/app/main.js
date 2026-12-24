/* Hamba nami rider app: start-up. Connects the screens, the map, GPS and the data.
   Each start-up step is guarded on its own: if one fails (no WebGL, storage blocked, a slow network),
   the rest of the app still works, and the error is kept for "Send a problem report". */
import { prepare, withPublished } from '../planner.js';
import { setDialogHistory, openDialog } from '../shared/dialog.js';
import { $, delegate } from '../shared/dom.js';
import { installErrorHandlers, logError } from '../shared/errors.js';
import { fetchJSON, within } from '../shared/fetch.js';
import { html } from '../shared/html.js';
import { toast } from '../shared/toast.js';
import { appVersion, loadVersion, showAbout } from './about.js';
import { accountActions, startAccount } from './account.js';
import { dropPin, openSearch, selectOption, setPreference } from './actions.js';
import { feedbackActions } from './feedback.js';
import { introActions, introShowing, startIntro } from './intro.js';
import { menuActions } from './menu.js';
import { centreOn, fitTrip, sheetHeight, visibleArea } from './camera.js';
import { TIMING } from './config.js';
import { cleanFares } from './fares.js';
import { onFix, resumeGPSIfAllowed, startGPS } from './gps.js';
import { addOverlays, drawOverlays, drawYou, initMap } from './mapview.js';
import { back, dialogHistory, startNav } from './nav.js';
import { invalidate, onRender } from './render.js';
import { shareRoute } from './share.js';
import { S } from './state.js';
import { startTrips, tripActions } from './tripsui.js';
import { renderUpdateOffer, startUpdates, updateActions } from './updates.js';
import { homeActions } from './views/home.js';
import { namePickedSpot, pickActions } from './views/pick.js';
import { previewActions } from './views/preview.js';
import { bindRecord, recordActions } from './views/record.js';
import { reviewActions } from './views/review.js';
import { closeReports, followAgain, onRideFix, rideActions, stopFollowing } from './views/ride.js';
import { bindSearch, loadPlaces, searchActions } from './views/search.js';

/** Run one start-up step; a failure is logged and the next step still runs. */
function step(/** @type {string} */ name, /** @type {() => void} */ fn) {
  try {
    fn();
  } catch (err) {
    logError(err, { version: appVersion(), context: `start: ${name}` });
  }
}

/* ---------- taps and keys ---------- */

const ACTIONS = {
  ...homeActions,
  ...searchActions,
  ...pickActions,
  ...previewActions,
  ...rideActions,
  ...reviewActions,
  ...recordActions,
  ...accountActions,
  ...introActions,
  ...menuActions,
  ...tripActions,
  ...feedbackActions,
  ...updateActions,
  'search-to'() {
    openSearch('to');
  },
  /** "Try again" after the taxi routes could not load */
  reload() {
    location.reload();
  },
  back() {
    back();
  },
  about: showAbout,
  share: shareRoute,
  locate() {
    if (S.view === 'ride') return followAgain();
    const alreadyOn = startGPS(true);
    if (!alreadyOn || !S.here) return;
    if (S.gps === 'on') centreOn(S.here.p, 15);
    else toast('You are outside the area Hamba nami covers (Durban south).');
  },
  recenter() {
    if (S.view === 'ride') followAgain();
    else fitTrip();
  },
  grip() {
    setSheetOpen($('sheet').classList.contains('peek'));
  },
};

/** Fold the panel down to see more map, or open it again. */
function setSheetOpen(/** @type {boolean} */ open) {
  $('sheet').classList.toggle('peek', !open);
  $('grip').setAttribute('aria-expanded', String(open));
  $('grip').setAttribute('aria-label', open ? 'Show less' : 'Show more');
}

/** Drag the panel's handle down to fold it, up to open it. A tap (or Enter) toggles it. */
function bindGrip() {
  const grip = $('grip');
  /** @type {number | null} */
  let startY = null;
  // When a drag ends, a mouse sends a click straight after it, but a finger often does not. So a click counts as part
  // of the drag only if it comes right after it; a later tap is a real tap.
  let draggedAt = -Infinity;
  grip.addEventListener('pointerdown', e => {
    startY = e.clientY;
    draggedAt = -Infinity;
    grip.setPointerCapture(e.pointerId);
  });
  grip.addEventListener('pointercancel', () => {
    startY = null;
  });
  grip.addEventListener('pointerup', e => {
    if (startY == null) return;
    const moved = e.clientY - startY;
    startY = null;
    if (Math.abs(moved) > 30) {
      setSheetOpen(moved < 0);
      draggedAt = e.timeStamp;
    }
  });
  grip.addEventListener(
    'click',
    e => {
      if (e.timeStamp - draggedAt < 400) e.stopImmediatePropagation();
      draggedAt = -Infinity;
    },
    true,
  );
}

function bindKeys() {
  addEventListener('keydown', e => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    if (document.querySelector('dialog[open]')) return; // the dialog closes itself
    if (closeReports()) return;
    if (S.view === 'search') {
      // in the search box, Escape first clears the words
      const q = /** @type {HTMLInputElement} */ ($('q'));
      if (document.activeElement === q && q.value) {
        q.value = '';
        invalidate();
        return;
      }
    }
    if (S.view !== 'home') back();
  });
}

/* ---------- things on screen outside the panel ---------- */

function renderChrome() {
  const locate = $('locate');
  locate.classList.toggle('wait', S.gps === 'asking');
  locate.classList.toggle('on', S.gps === 'on');
  const s = S.ride.steps[S.ride.step];
  $('recenter').hidden = !((S.view === 'preview' && S.opts.length) || (S.view === 'ride' && !S.ride.follow));
  $('recdot').hidden = !(S.view === 'ride' && S.ride.rec && s && s.kind === 'ride');
  if (S.view !== 'ride') $('reports').hidden = true;
  renderUpdateOffer();
}

/**
 * Sizes that buttons over the map follow (style.css): --sheet-h, the height of the panel (buttons sit above it),
 * --instr-end, where the Go-mode instruction card ends, and --top-end, where the route preview's header ends (buttons
 * sit below them, however many lines they have).
 */
function watchSheet() {
  const root = document.documentElement.style;
  const set = () => {
    const sizes = {
      '--sheet-h': `${sheetHeight()}px`,
      '--instr-end': `${Math.round($('instr').getBoundingClientRect().bottom)}px`,
      '--top-end': `${Math.round($('top').getBoundingClientRect().bottom)}px`,
    };
    let moved = false;
    for (const [name, value] of Object.entries(sizes)) {
      if (root.getPropertyValue(name) === value) continue;
      root.setProperty(name, value);
      moved = true;
    }
    // the map credit and the round buttons moved with them: the map's labels are placed again, clear of them
    if (moved) invalidate();
  };
  // (measured just before the next frame, not while the watcher reports: what these sizes move, such as the panel
  // under a taller header, would otherwise be reported again in the same frame)
  const watcher = new ResizeObserver(() => requestAnimationFrame(set));
  watcher.observe($('sheet'));
  watcher.observe($('instr'));
  watcher.observe($('top'));
  addEventListener('resize', set);
  // a label measured before its letters arrived has the wrong size: place them again once they have
  if (document.fonts) document.fonts.addEventListener('loadingdone', () => invalidate());
}

/* ---------- data ---------- */

/** The taxi lines (with any routes the owner published from permits), then the map's layers. */
async function loadNetwork() {
  // published routes are fetched at the same time; if slow or missing, the mapped routes are used
  const published = within(
    fetchJSON('api/lines', { cache: 'no-store', timeout: TIMING.publishedMs }),
    TIMING.publishedMs,
    null,
  );
  let net;
  try {
    net = await fetchJSON('data/network.json', { timeout: 20000 });
  } catch (err) {
    logError(err, { version: appVersion(), context: 'network.json' });
    S.netFailed = true; // the screens say so too, in case this message is closed
    invalidate();
    const again = await openDialog({
      title: 'Could not load taxi routes',
      body: html`<p>Check your internet connection and try again.</p>`,
      buttons: [{ label: 'Try again', value: 'retry', primary: true }],
    });
    if (again === 'retry') location.reload();
    return;
  }
  const pub = await published;
  // what riders decided about each line (peer review): { lineId: { s, y, n } }
  S.reviews = pub && pub.reviews && typeof pub.reviews === 'object' ? pub.reviews : {};
  // the prices the owner confirmed with the taxi associations (only those): { lineId: cents }
  S.fares = cleanFares(pub && pub.fares);
  S.net = withPublished(net, pub && Array.isArray(pub.lines) ? pub.lines : [], S.reviews);
  S.graph = prepare(S.net);
  showOverlays();
  openShortcutWhenLoaded();
  invalidate(); // the preview plans again by itself (planIsStale)
}

/* ---------- shortcuts on the installed app's icon (manifest.webmanifest): ?go=search, ?go=review ---------- */

/** The shortcut this page was opened with, used once (a reload or Back starts normally). */
let shortcut = '';

function readShortcut() {
  shortcut = new URLSearchParams(location.search).get('go') || '';
  if (shortcut) history.replaceState(history.state, '', location.pathname + location.hash);
  if (introShowing()) shortcut = ''; // a first visit starts with the intro, never a shortcut
  if (shortcut === 'search') {
    shortcut = '';
    openSearch('to');
  }
}

/** Check routes lists the taxi lines near you, so it opens once they are loaded. */
function openShortcutWhenLoaded() {
  if (shortcut !== 'review') return;
  shortcut = '';
  const open = /** @type {Record<string, any>} */ (ACTIONS).review;
  if (typeof open === 'function') open({}, document.body, new Event('click'));
}

function showOverlays() {
  if (S.net && addOverlays(S.net)) {
    drawYou();
    invalidate();
  }
}

/* ---------- start ---------- */

step('error log', () => installErrorHandlers({ version: appVersion, context: () => S.view }));
step('intro', startIntro); // first, so a new rider sees it before anything else asks them something
step('dialogs', () => setDialogHistory(dialogHistory));
step('taps', () => {
  delegate(document.body, 'click', ACTIONS);
  $('pref').addEventListener('change', e => setPreference(/** @type {HTMLSelectElement} */ (e.target).value));
  bindSearch();
  bindRecord();
  bindGrip();
  bindKeys();
  watchSheet();
});
step('screens', () => {
  onRender(renderChrome); // first: the round buttons it shows or hides are what the map's labels keep clear of
  onRender(drawOverlays);
  startNav();
});
step('map', () => {
  const ok = initMap({
    selectOption,
    longPress: dropPin,
    pickMoved: namePickedSpot,
    userPanned: stopFollowing,
    loaded: showOverlays,
    visibleArea,
  });
  if (!ok) document.body.classList.add('no-map');
});
step('location', () => {
  onFix((coords, first) => {
    drawYou();
    if (first && S.gps === 'on' && S.view === 'pick') centreOn(/** @type {any} */ (S.here).p, 16);
    if (first && S.gps === 'on') {
      S.home.fitted = false; // home frames the map around you once it knows where you are
      invalidate(); // and the preview plans from here (planIsStale)
    }
    onRideFix(coords);
  });
  resumeGPSIfAllowed();
});
step('account', startAccount);
step('trips', startTrips);
step('data', () => {
  loadNetwork();
  loadVersion();
  setTimeout(loadPlaces, TIMING.searchPreloadMs);
});
step('offline', startUpdates);
step('shortcut', readShortcut);
