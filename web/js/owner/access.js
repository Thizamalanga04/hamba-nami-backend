/* Owner access: how this page acts as the owner. Two ways in, like a door that opens with a key or a fingerprint:
     - the owner's own Hamba nami account: signed in with a passkey in the rider app, and linked to the owner once.
       Then the page opens ready, with no key to type;
     - the owner key, typed here (kept for this tab, or on this phone when "Remember on this phone" is ticked). A key
       kept from before is checked once when the page opens, so the dashboard opens ready too.
   After a right key, an owner who is signed in to Hamba nami with an ordinary rider account is offered to link it
   ("Use my passkey next time"), so the key can stay in a drawer from then on.
   The chip in the menu says which way in is used (shell.js); without one, the owner-key card shows at the top of the
   view on screen. Rider reviews and feedback wait for a way in with onAccess(). The account way in goes by the
   account's role, so another role could use this page later; nothing about other roles is shown. */
import { $ } from '../shared/dom.js';
import { FetchError } from '../shared/fetch.js';
import { say } from '../shared/announce.js';
import {
  checkKey,
  explainError,
  forgetOwnerKey,
  hasOwnerKey,
  linkPasskey,
  loadSavedKey,
  markOwnerDevice,
  onAccessLost,
  sessionIsOwner,
  setAccess,
  setOwnerKey,
  signedInRider,
} from './api.js';
import { clearMessage, isBusy, setBusy, showMessage } from './feedback.js';
import { setAccessStatus } from './shell.js';

/** @typedef {import('./api.js').Access} Access */
/** @typedef {import('./shell.js').AccessStatus} AccessStatus */

/** @type {Array<(how: Access) => void>} */
const grantedListeners = [];
/** @type {Array<() => void>} */
const lostListeners = [];
/** @type {AccessStatus} */
let status = 'checking';

/** A form field by id (the type note lets the type checker know it has a .value). */
const field = (/** @type {string} */ id) => /** @type {HTMLInputElement} */ ($(id));

/** How the page acts as the owner now. */
export const accessStatus = () => status;

/**
 * Be told when the page can act as the owner (and again after another right key).
 * @param {(how: Access) => void} listener
 */
export function onAccess(listener) {
  grantedListeners.push(listener);
}

/**
 * Something needs owner access the page does not have: take the owner to the key box on this screen (the key card is
 * at the top of the view while the page is locked), with these words next to it.
 * @param {string} text
 * @returns {boolean} false when the key box is not on this screen (the page is still checking its way in)
 */
export function askForKey(text) {
  const input = field('key');
  const view = input.closest('.view');
  if (status !== 'locked' || !view || /** @type {HTMLElement} */ (view).hidden) return false;
  showMessage($('keyMsg'), text, 'bad');
  input.scrollIntoView({ block: 'center' });
  input.focus({ preventScroll: true });
  return true;
}

/**
 * Be told when the page can no longer act as the owner (the key was forgotten, or the server refused it).
 * @param {() => void} listener
 */
export function onLocked(listener) {
  lostListeners.push(listener);
}

/** @param {AccessStatus} next */
function show(next) {
  status = next;
  $('keyHeld').hidden = next !== 'key';
  setAccessStatus(next);
}

/** @param {Access} how */
function granted(how) {
  setAccess(how);
  markOwnerDevice(true);
  show(how === 'account' ? 'account' : 'key');
  for (const listener of grantedListeners) listener(how);
}

/**
 * No way in (yet, or any more): say so everywhere.
 * @param {{ refused?: boolean }} [options] refused: the key was forgotten or the server refused this page (401), so
 *   the note for the rider app's menu goes too (a phone that is only offline, or opened without the key typed, keeps it)
 */
function locked({ refused = false } = {}) {
  const had = status === 'key' || status === 'account';
  setAccess('none');
  if (refused) markOwnerDevice(false);
  show('locked');
  if (had) for (const listener of lostListeners) listener();
}

/** Wire up the owner-key card, and open the page without a key when the owner is signed in or a key is kept. */
export function startAccess() {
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
  $('linkBtn').addEventListener('click', linkAccount);
  $('forgetBtn').addEventListener('click', forgetKey);
  onAccessLost(() => {
    if (status === 'key' || status === 'account') {
      showMessage($('keyMsg'), 'The server did not accept this page as the owner. Type the owner key again.', 'bad');
      locked({ refused: true });
    }
  });
  openReady();
}

/**
 * Signed in as the owner already? Only an account whose role is owner is asked about, so a rider's phone (or one
 * signed out) never sends an owner request it would be refused. Otherwise a key kept from before is checked.
 */
async function openReady() {
  const me = await signedInRider();
  if (me?.role === 'owner' && (await sessionIsOwner())) {
    $('keyForm').hidden = true;
    clearMessage($('keyMsg'));
    $('accountText').textContent = `Signed in as the owner (${me.name}). No key needed on this phone.`;
    $('accountNote').hidden = false;
    $('accessIntro').hidden = true;
    granted('account');
    return;
  }
  if (hasOwnerKey()) {
    checkOwnerKey({ quiet: true });
    return;
  }
  locked();
}

/**
 * @param {{ quiet?: boolean }} [options] quiet: the key kept from before, checked when the page opens (no "Checking…")
 */
async function checkOwnerKey({ quiet = false } = {}) {
  const button = $('keyBtn');
  const message = $('keyMsg');
  if (isBusy(button)) return;
  if (!hasOwnerKey()) {
    showMessage(message, 'Type the owner key first.', 'bad');
    return;
  }
  setBusy(button, true);
  if (!quiet) showMessage(message, 'Checking…');
  try {
    await checkKey();
    showMessage(message, quiet ? 'The key kept on this phone is right.' : 'Key OK. You can publish.', 'good');
  } catch (error) {
    const unknown = error instanceof FetchError && (error.status === 0 || error.status >= 500);
    showMessage(
      message,
      quiet && unknown ? `Could not check the key kept on this phone. ${explainError(error)}` : explainError(error),
      'bad',
    );
    locked({ refused: error instanceof FetchError && error.status === 401 });
    if (!(error instanceof FetchError)) throw error; // a bug, not the network: let the error log keep it
    return;
  } finally {
    setBusy(button, false);
  }
  granted('key');
  offerLink();
}

/** "Forget the key on this phone": the key goes from this phone and this tab, and the page is locked. */
function forgetKey() {
  forgetOwnerKey();
  field('key').value = '';
  field('keyKeep').checked = false;
  $('linkOffer').hidden = true;
  clearMessage($('linkMsg'));
  showMessage($('keyMsg'), 'The key is forgotten on this phone.', 'good');
  locked({ refused: true });
  field('key').focus();
  say('The key is forgotten on this phone. The page is locked.');
}

/** After a right key: a rider signed in on this phone whose account is not the owner's yet can link it. */
async function offerLink() {
  const me = await signedInRider();
  const offer = $('linkOffer');
  if (!me || me.role === 'owner') {
    offer.hidden = true;
    return;
  }
  $('linkText').textContent =
    `You are signed in to Hamba nami as ${me.name}. Link that account to the owner, and next time this page ` +
    'opens with your passkey, without the key.';
  clearMessage($('linkMsg'));
  offer.hidden = false;
}

async function linkAccount() {
  const button = $('linkBtn');
  const message = $('linkMsg');
  if (isBusy(button)) return;
  setBusy(button, true);
  showMessage(message, 'Linking…');
  try {
    await linkPasskey();
  } catch (error) {
    const signedOut = error instanceof FetchError && error.status === 401 && error.body?.signIn === true;
    showMessage(
      message,
      signedOut ? 'Sign in to Hamba nami first (menu, Sign in), then try again.' : explainError(error),
      'bad',
    );
    if (!(error instanceof FetchError)) throw error;
    return;
  } finally {
    setBusy(button, false);
  }
  $('linkOffer').hidden = true;
  $('h-key').focus({ preventScroll: true }); // the button pressed is gone: keyboard focus stays on this card
  showMessage(message, 'Linked. Next time this page opens with your passkey: no key needed.', 'good');
}
