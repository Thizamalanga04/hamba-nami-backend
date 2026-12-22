/* New versions of the app, What's new, and installing the app on the home screen.
   The offline helper (sw.js) gets a new version ready in the background, and sw-client.js looks for one often: at
   start, when the app comes back to the screen, when the phone has signal again, every hour, and on "Check for
   updates". The rider is offered it with an Update button: never in the middle of a trip, never over another
   message, never while the intro is showing. After an update the app says so once ("Updated to v0.15.0") with a
   What's new button (the notes in web/whats-new.json; whatsnew.js picks them).
   The menu (menu.js) uses the actions at the bottom: check-update, install, whats-new. */
import { openDialog } from '../shared/dialog.js';
import { $ } from '../shared/dom.js';
import { fetchJSON } from '../shared/fetch.js';
import { html, icon } from '../shared/html.js';
import { installState, onInstallChange, promptInstall, watchInstall } from '../shared/install.js';
import { is } from '../shared/storage.js';
import { checkForUpdate as lookForUpdate, registerServiceWorker } from '../shared/sw-client.js';
import { hideToast, isToastShown, toast } from '../shared/toast.js';
import { appVersion, loadVersion } from './about.js';
import { introShowing } from './intro.js';
import { invalidate } from './render.js';
import { S, storage } from './state.js';
import { notesFor, parseVersion, updateNotice } from './whatsnew.js';

/** @typedef {import('../shared/sw-client.js').CheckResult} CheckResult */

/** "Updated to v…" has a button, so it would stay until replaced: it goes after this long (What's new is in the menu). */
const UPDATED_MS = 12000;
/** "Checking for updates…" stays while sw-client.js waits for a new version to download (up to 20 s). */
const CHECKING_MS = 25000;
/** Longer messages stay a little longer than the usual 3.5 s. */
const LONG_MS = 6000;

/** @type {(() => void) | null} a new version, ready to switch to */
let pendingUpdate = null;

/** @type {(() => void) | null} the Update offer on screen (or replaced by a later message) */
let shownUpdate = null;

/** "Updated to v…" is still to be said: the version changed since this phone last ran the app */
let updatedDue = false;
/** How often "Updated to v…" was said: a second time only when another message pushed it off unread */
let updatedSaid = 0;

/** Not now: a trip is on, or the intro is showing. */
const notNow = () => S.view === 'ride' || introShowing();

function offerUpdate() {
  const apply = pendingUpdate;
  if (!apply) return;
  pendingUpdate = null;
  shownUpdate = apply;
  const run = () => {
    shownUpdate = null;
    if (notNow())
      pendingUpdate = apply; // never mid-trip (the page reloads): offered again after it
    else apply();
  };
  toast('A new version of Hamba nami is ready.', { action: { label: 'Update', run }, tag: 'update' });
}

/** Say once that the app was updated, with a way to read what changed. */
function sayUpdated() {
  updatedDue = false;
  updatedSaid++;
  const version = appVersion();
  storage.set('seenVersion', version);
  let read = false;
  const run = () => {
    read = true;
    showWhatsNew();
  };
  toast(`Updated to v${version}.`, { action: { label: "What's new", run }, tag: 'updated' });
  setTimeout(() => {
    if (isToastShown('updated')) hideToast('updated');
    else if (!read && !notNow() && updatedSaid < 2) {
      // pushed off by a message that came just after it (e.g. the first-visit map tip): say it once more after that
      updatedDue = true;
      invalidate();
    }
  }, UPDATED_MS);
}

let toastWait = 0;
/** Look again shortly: plain messages go by themselves after a few seconds. */
function offerWhenToastGone() {
  if (toastWait) return;
  toastWait = window.setTimeout(() => {
    toastWait = 0;
    invalidate();
  }, 1000);
}

/** Called on every redraw (main.js renderChrome): offer a waiting update, or say "Updated", when the moment is right. */
export function renderUpdateOffer() {
  if (shownUpdate && (notNow() || !isToastShown('update'))) {
    // the Update offer was put away (a trip started: tapping it would reload mid-trip) or pushed off by another
    // message: offer it again later
    pendingUpdate = shownUpdate;
    shownUpdate = null;
    hideToast('update');
  }
  if (notNow()) {
    hideToast('updated'); // a trip started: What's new can wait (it is in the menu)
    return;
  }
  // the Update offer is on screen: the next start says "Updated" for the version after it
  if (shownUpdate || (!pendingUpdate && !updatedDue)) return;
  if (isToastShown())
    offerWhenToastGone(); // never over another message, e.g. "Thanks. We will check this route."
  else if (pendingUpdate) offerUpdate();
  else sayUpdated();
}

/** Start-up: install the offline helper, listen for new versions and for the browser's install question. */
export function startUpdates() {
  watchInstall();
  let wasInstalled = installState() === 'installed';
  onInstallChange(state => {
    const installed = state === 'installed';
    if (installed && !wasInstalled) toast('Installed. Open Hamba nami from your home screen.', { ms: LONG_MS });
    wasInstalled = installed;
  });

  registerServiceWorker({
    onUpdate(apply) {
      pendingUpdate = apply;
      invalidate(); // offered at the next redraw, if the moment is right
    },
    // never reload during a trip, nor under an open question (e.g. "Send this ride?" after it)
    busy: () => S.view === 'ride' || !!document.querySelector('dialog[open]'),
  });

  loadVersion().then(() => {
    const notice = updateNotice(storage.get('seenVersion', null, is.string), appVersion());
    if (notice === 'record') storage.set('seenVersion', appVersion()); // a first visit: nothing to say
    if (notice === 'announce') {
      updatedDue = true;
      invalidate();
    }
  });
}

/** The version for messages: " (v0.15.0)", or nothing while it is not known. */
const versionWords = () => (parseVersion(appVersion()) ? ` (v${appVersion()})` : '');

/** @type {Record<Exclude<CheckResult, 'ready'>, () => string>} */
const CHECK_WORDS = {
  latest: () => `You have the newest version${versionWords()}.`,
  offline: () => 'No internet connection. Try again when you have signal.',
  unsupported: () =>
    'This browser cannot check for updates, but it gets the newest version each time you open Hamba nami.',
};

/**
 * "Check for updates": look now and say what was found. A new version is offered straight away (the rider asked),
 * except during a trip.
 * @returns {Promise<CheckResult>}
 */
export async function checkForUpdate() {
  toast('Checking for updates…', { ms: CHECKING_MS, tag: 'checking' });
  const result = await lookForUpdate();
  if (result !== 'ready') {
    toast(CHECK_WORDS[result](), { ms: LONG_MS });
    return result;
  }
  // sw-client.js told onUpdate before answering 'ready': the offer is waiting, or on screen already
  pendingUpdate = pendingUpdate || shownUpdate;
  shownUpdate = null;
  if (notNow()) toast('A new version is ready. You can update after your trip.', { ms: LONG_MS });
  else if (pendingUpdate) offerUpdate();
  else hideToast('checking'); // Update was tapped already: the page is reloading
  return result;
}

/** "What's new": the notes for the version running now. */
export async function showWhatsNew() {
  /** @type {unknown} */
  let all = null;
  try {
    all = await fetchJSON('whats-new.json', { timeout: 8000 });
  } catch {
    // said in the dialog below
  }
  const notes = notesFor(all, appVersion());
  const closed = openDialog({
    title: "What's new",
    body: notes
      ? html`<p class="fine">Hamba nami v${notes.version}</p>
          <ul class="news" role="list">
            ${notes.items.map(item => html`<li>${icon('star-on')}<span>${item}</span></li>`)}
          </ul>`
      : html`<p>Could not load the news. Check your internet connection and try again.</p>`,
    buttons: [{ label: 'OK', value: 'ok', primary: true }],
  });
  // a list to read starts at its top, even on a small screen where the OK button (focused first) is further down
  $('dialog').scrollTop = 0;
  await closed;
}

/** "Install the app": the browser's own question, or the steps for this phone. */
async function installApp() {
  if (installState() === 'installed') {
    toast('Hamba nami is already installed on this phone.', { ms: LONG_MS });
    return;
  }
  await promptInstall(); // once installed, the browser says so (appinstalled) and startUpdates() tells the rider
}

export const updateActions = {
  'check-update'() {
    checkForUpdate();
  },
  install() {
    installApp();
  },
  'whats-new'() {
    showWhatsNew();
  },
};
