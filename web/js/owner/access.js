/* Step 1: how this page acts as the owner. Two ways in, like a door that opens with a key or a fingerprint:
     - the owner's own Hamba nami account: signed in with a passkey in the rider app, and linked to the owner once.
       Then the page opens ready, with no key to type;
     - the owner key, typed here (kept for this tab, or on this phone when "Remember on this phone" is ticked).
   After a right key, an owner who is signed in to Hamba nami with an ordinary rider account is offered to link it
   ("Use my passkey next time"), so the key can stay in a drawer from then on.
   The rest of the page (rider reviews, feedback) waits for a way in with onAccess(). The account way in goes by the
   account's role, so another role could use this page later; nothing about other roles is shown. */
import { $ } from '../shared/dom.js';
import { FetchError } from '../shared/fetch.js';
import {
  checkKey,
  explainError,
  hasOwnerKey,
  linkPasskey,
  loadSavedKey,
  sessionIsOwner,
  setAccess,
  setOwnerKey,
  signedInRider,
} from './api.js';
import { clearMessage, isBusy, setBusy, showMessage } from './feedback.js';

/** @typedef {import('./api.js').Access} Access */

/** @type {Array<(how: Access) => void>} */
const listeners = [];

/** A form field by id (the type note lets the type checker know it has a .value). */
const field = (/** @type {string} */ id) => /** @type {HTMLInputElement} */ ($(id));

/**
 * Be told when the page can act as the owner (at once when it already can, and again after another right key).
 * @param {(how: Access) => void} listener
 */
export function onAccess(listener) {
  listeners.push(listener);
}

/** @param {Access} how */
function granted(how) {
  setAccess(how);
  for (const listener of listeners) listener(how);
}

/** Wire up step 1, and open the page without a key when the owner is signed in with their passkey. */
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
  openWithPasskey();
}

/**
 * Signed in as the owner already? Only an account whose role is owner is asked about, so a rider's phone (or one
 * signed out) never sends an owner request it would be refused.
 */
async function openWithPasskey() {
  const me = await signedInRider();
  if (me?.role !== 'owner' || !(await sessionIsOwner())) return;
  $('keyForm').hidden = true;
  clearMessage($('keyMsg'));
  $('accountText').textContent = `Signed in as the owner (${me.name}). No key needed on this phone.`;
  $('accountNote').hidden = false;
  granted('account');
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
    return;
  } finally {
    setBusy(button, false);
  }
  granted('key');
  offerLink();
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
  $('h-key').focus({ preventScroll: true }); // the button pressed is gone: keyboard focus stays in this step
  showMessage(message, 'Linked. Next time this page opens with your passkey: no key needed.', 'good');
}
