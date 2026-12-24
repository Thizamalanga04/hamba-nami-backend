/* Accounts: a nickname and a passkey (the phone's fingerprint, face or screen lock). No password, e-mail or phone
   number, ever. Accounts are optional: guests can do everything except back up their trips.
   S.me holds the signed-in rider (null for a guest). The session itself is a cookie the page cannot read (see
   shared/api.js), so only the server can end it: signing out asks the server.
   A guest who rates a route after a trip, sends a route or asks for routes gets an anonymous guest pass first
   (POST /api/guest: no name, nothing typed). The app still treats them as not signed in (S.me stays null) and only
   notes that the pass exists (S.guest), so "Delete my data" can delete what it sent. Logging in or creating an account
   later joins the guest's votes to the account (the server does it).

   Here: who is signed in (setMe, onAccountChange), creating an account and logging in with a passkey (passkey.js
   translates for the browser), the log-in panel used by both the intro and the sign-in sheet, the sign-in sheet
   itself (requireSignIn), and deleting the account. The menu's profile page (menu.js) uses updateMe and signOut. */
import { api, ApiError } from '../shared/api.js';
import { checkName, LIMITS } from '../shared/community-rules.js';
import { openDialog } from '../shared/dialog.js';
import { $ } from '../shared/dom.js';
import { html, icon, nothing, setHTML } from '../shared/html.js';
import { toast } from '../shared/toast.js';
import { dialogHistory } from './nav.js';
import {
  assertionJSON,
  creationOptions,
  passkeyWords,
  PasskeyError,
  registrationJSON,
  requestOptions,
} from './passkey.js';
import { asMe } from './profile.js';
import { invalidate } from './render.js';
import { S, storage } from './state.js';

/** @typedef {import('./state.js').Me} Me */
/** @typedef {import('../shared/html.js').SafeHTML} SafeHTML */

/* ---------- who is signed in ---------- */

/** @type {Array<(me: Me | null) => void>} */
const listeners = [];

/** The key of the phone's note that this phone has a guest pass (state.js storage: "hn-guestPass"). */
const GUEST_NOTE = 'guestPass';
/** The server said who is on this phone (GET /api/me answered). False while it could not be asked. */
let known = false;

/** Has this phone had a guest pass that may still hold votes, routes or asks? */
export const guestPassNoted = () => S.guest || storage.get(GUEST_NOTE, /** @type {unknown} */ (false)) === true;

/** Call `fn` whenever the signed-in rider changes (sign in, sign out, profile change), and once at start-up. */
export function onAccountChange(/** @type {(me: Me | null) => void} */ fn) {
  listeners.push(fn);
}

/**
 * Set the signed-in rider and tell everyone who listens. A guest pass is not a signed-in rider: S.me stays null and
 * S.guest says the pass exists.
 */
export function setMe(/** @type {Me | null} */ me) {
  const guest = !!me && me.role === 'guest';
  S.guest = guest;
  S.me = guest ? null : me;
  // the phone's note that a guest pass exists (made or seen): Delete my data deletes what it sent even when the
  // server could not be asked at start. A rider's account took the guest's votes over: no guest pass is left.
  if (guest) storage.set(GUEST_NOTE, true);
  else if (me) storage.remove(GUEST_NOTE);
  for (const fn of listeners) fn(S.me);
  invalidate();
}

export const isSignedIn = () => !!S.me;

/** Can this browser use passkeys at all? (Old browsers and some in-app browsers cannot.) */
export const passkeysWork = () => typeof window.PublicKeyCredential === 'function' && !!navigator.credentials;

/**
 * Ask the server. A 401 means the session ended (expired, or signed out on another phone): the app then shows the
 * rider as a guest, so it never claims they are signed in when they are not.
 * @param {string} path
 * @param {Parameters<typeof api>[1]} [options]
 */
async function call(path, options) {
  try {
    return await api(path, options);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401 && (S.me || S.guest)) setMe(null);
    throw err;
  }
}

/**
 * Make sure the server knows who sends: a signed-in rider, or else an anonymous guest pass, made now without asking
 * (POST /api/guest). Only called when the rider taps something that sends (Good/Bad, Send, Ask), which is their choice.
 * @throws {ApiError} with words for the rider (no signal, too many guest passes from here today)
 */
export async function ensureSender() {
  if (S.me || S.guest) return;
  const me = asMe((await api('guest', { method: 'POST', body: {} })).me);
  // a phone that already had a session gets it back: maybe a rider after all
  setMe(me || { name: 'Guest', since: '', role: 'guest', backup: false, votes: 0, agreed: 0, level: 'new' });
}

/**
 * Send something for the rider or guest: with a guest pass made first if needed, and made again once if the server
 * says the session has ended (a guest pass or a log-in that expired).
 * @param {string} path
 * @param {Parameters<typeof api>[1]} [options]
 * @param {{ onLoggedOut?: () => void }} [after] onLoggedOut: a signed-in rider's session had ended, so it was sent
 *   with a guest pass
 */
export async function sendAsRider(path, options, { onLoggedOut } = {}) {
  await ensureSender();
  const wasRider = !!S.me;
  try {
    return await api(path, options);
  } catch (err) {
    if (!(err instanceof ApiError && err.status === 401)) throw err;
    setMe(null);
    await ensureSender();
    const answer = await api(path, options);
    // a rider whose log-in ran out: it was sent with a guest pass instead, which weighs less (they are told)
    if (wasRider && !S.me && onLoggedOut) onLoggedOut();
    return answer;
  }
}

/** Who is on this phone, asked again when the server could not be asked at start. Throws ApiError (no signal). */
async function askWho() {
  if (known) return;
  const me = asMe((await api('me', { timeout: 8000 })).me);
  known = true;
  if (!me) storage.remove(GUEST_NOTE); // no session: a guest pass that ended cannot be reached any more
  setMe(me);
}

/** The guest pass and what it sent are gone from Hamba nami (or had already gone). */
function guestPassGone() {
  storage.remove(GUEST_NOTE);
  if (S.guest) setMe(null);
}

/**
 * Hamba nami could not be reached to delete what a guest pass sent: ask before deleting on this phone only, and say
 * that the copy on Hamba nami stays until next time (the phone keeps its note, so the next Delete my data tries again).
 * @param {string} why
 * @param {boolean} sure the phone knows it has a guest pass (else one may exist)
 * @returns {Promise<'phone' | 'cancel'>}
 */
async function offerPhoneOnly(why, sure) {
  const answer = await openDialog({
    title: 'Could not reach Hamba nami',
    body: html`<p>${why}</p>
      <p>
        ${sure ? 'The route votes, taxi routes and asks for routes you sent without an account' : 'Anything you sent without an account (route votes, taxi routes, asks for routes)'}
        stay on Hamba nami until you delete your data again with internet.
      </p>`,
    buttons: [
      { label: 'Delete on this phone only', value: 'phone' },
      { label: 'Cancel', value: 'cancel', primary: true },
    ],
  });
  return answer === 'phone' ? 'phone' : 'cancel';
}

/**
 * "Delete my data on this phone" without an account: delete everything a guest pass sent (DELETE /api/me) first.
 * The phone's note (hn-guestPass) says a pass exists even when the server could not be asked at start; then the
 * phone asks again who it is (never deleting a rider's account: that has its own Delete my account).
 * @returns {Promise<'done' | 'phone' | 'cancel'>} done: deleted on Hamba nami (or nothing there); phone: the rider
 *   chose to delete on this phone only; cancel: nothing deleted
 */
export async function deleteGuestPass() {
  if (S.me) return 'done';
  const noted = guestPassNoted();
  if (!S.guest && (noted || !known)) {
    try {
      await askWho();
    } catch (err) {
      const why = err instanceof ApiError ? err.message : 'Something went wrong. Try again later.';
      return offerPhoneOnly(why, noted);
    }
  }
  if (S.me) return 'done'; // a rider after all: their account is kept
  if (!S.guest) {
    storage.remove(GUEST_NOTE);
    return 'done';
  }
  try {
    await api('me', { method: 'DELETE' });
  } catch (err) {
    // 401: the pass had already ended, and the server deleted it with everything it sent
    if (!(err instanceof ApiError && err.status === 401)) {
      return offerPhoneOnly(err instanceof ApiError ? err.message : 'Something went wrong. Try again later.', true);
    }
  }
  guestPassGone();
  return 'done';
}

/** The `me` of a server answer, or an error in words when it cannot be read. @param {unknown} answer */
function meFrom(answer) {
  const me = asMe(answer && typeof answer === 'object' ? /** @type {{ me?: unknown }} */ (answer).me : null);
  if (!me) throw new PasskeyError('Something went wrong on our side. Try again later.');
  return me;
}

/** Start-up: ask the server who is signed in (GET /api/me). Any problem means a guest, for now. */
export async function startAccount() {
  /** @type {Me | null} */
  let me = null;
  try {
    me = asMe((await api('me', { timeout: 8000 })).me);
    known = true;
    if (!me) storage.remove(GUEST_NOTE); // no session on this phone: no guest pass to reach
  } catch (err) {
    // no signal on start: look again once the phone is back online, so a signed-in rider is not left a guest
    if (err instanceof ApiError && err.status === 0) addEventListener('online', startAccount, { once: true });
  }
  setMe(me);
}

/**
 * Change the nickname or the backup choice (PATCH /api/me). Turning backup off deletes the copy kept with the account.
 * @param {{ name?: string, backup?: boolean }} changes
 * @returns {Promise<Me>}
 */
export async function updateMe(changes) {
  const me = meFrom(await call('me', { method: 'PATCH', body: changes }));
  setMe(me);
  return me;
}

/** Log out on this phone (the server ends the session and clears its cookie). Throws ApiError with words. */
export async function signOut() {
  try {
    await call('auth/logout', { method: 'POST' });
  } catch (err) {
    // already signed out on the server (call() made us a guest): that is what was asked for
    if (!(err instanceof ApiError && err.status === 401)) throw err;
  }
  setMe(null);
}

/* ---------- passkeys ---------- */

/** The server refused the nickname (its words go under the nickname field). */
class NameRefused extends PasskeyError {}

/**
 * Create an account: the server gives a challenge, the phone makes a passkey for it, the server checks it.
 * @param {string} name
 * @param {boolean} backup
 * @returns {Promise<Me>}
 */
async function createAccount(name, backup) {
  let options;
  try {
    options = await api('auth/register/options', { method: 'POST', body: { name, backup } });
  } catch (err) {
    if (err instanceof ApiError && err.status === 400) throw new NameRefused(err.message);
    throw err;
  }
  const credential = await navigator.credentials.create({ publicKey: creationOptions(options.publicKey) });
  if (!credential) throw new PasskeyError('No passkey was made. Try again.');
  const body = registrationJSON(/** @type {PublicKeyCredential} */ (credential));
  return meFrom(await api('auth/register/verify', { method: 'POST', body }));
}

/**
 * Log in: the phone lists its passkeys for Hamba nami (no name needed) and signs the server's challenge.
 * @returns {Promise<Me>}
 */
async function logIn() {
  const options = await api('auth/login/options', { method: 'POST', body: {} });
  const credential = await navigator.credentials.get({ publicKey: requestOptions(options.publicKey) });
  if (!credential) throw new PasskeyError('No passkey was used. Try again.');
  const body = assertionJSON(/** @type {PublicKeyCredential} */ (credential));
  return meFrom(await api('auth/login/verify', { method: 'POST', body }));
}

/* ---------- the log-in panel (the intro's log-in step and the sign-in sheet) ---------- */

/**
 * Show or clear the words under a field: `<p id="<field id>-err">`, which the field names in aria-describedby.
 * @param {HTMLInputElement} input
 * @param {string} words empty to clear
 */
export function fieldError(input, words) {
  const slot = document.getElementById(`${input.id}-err`);
  if (slot) slot.textContent = words;
  if (words) input.setAttribute('aria-invalid', 'true');
  else input.removeAttribute('aria-invalid');
}

/** @param {2 | 3} level @param {string} id @param {string} text */
const heading = (level, id, text) =>
  level === 2 ? html`<h2 id="${id}" class="login-h">${text}</h2>` : html`<h3 id="${id}" class="login-h">${text}</h3>`;

/**
 * Log in with a passkey, or create an account with a nickname. Ids start with `prefix`, so two panels never clash.
 * @param {string} prefix
 * @param {2 | 3} level the heading level of "New here?" (one below the heading the panel sits under)
 * @returns {SafeHTML}
 */
export function loginPanel(prefix, level) {
  if (!passkeysWork()) {
    return html`<div class="login" data-login-panel>
      <p class="login-none">
        ${icon('info')}<span>This browser cannot use passkeys, so you cannot log in here. Everything else in Hamba
          nami works without an account.</span>
      </p>
    </div>`;
  }
  // new riders first (nobody has a passkey for Hamba nami yet on the first day), then "made one before?"
  return html`<div class="login" data-login-panel>
    <p class="login-what">
      Your account uses a passkey: your phone's fingerprint, face or screen lock. No password, no e-mail, no phone
      number.
    </p>
    ${heading(level, `${prefix}-new`, 'New here? Create an account')}
    <form class="login-new" data-login="create" novalidate aria-labelledby="${prefix}-new">
      <label class="login-label" for="${prefix}-name">Nickname</label>
      <input
        id="${prefix}-name"
        class="login-input"
        name="name"
        type="text"
        required
        maxlength="${LIMITS.nameMax}"
        autocomplete="nickname"
        autocapitalize="words"
        spellcheck="false"
        enterkeyhint="done"
        aria-describedby="${prefix}-name-hint ${prefix}-name-err"
      />
      <p id="${prefix}-name-hint" class="login-hint">Other riders see this name. Use a nickname, not your real name.</p>
      <p id="${prefix}-name-err" class="field-err"></p>
      <label class="login-check">
        <input type="checkbox" name="backup" aria-describedby="${prefix}-backup-why" />
        <span>Back up my trips and Home/Work</span>
      </label>
      <p id="${prefix}-backup-why" class="login-hint">
        Ticked: kept with your account, so a new phone gets them back. Not ticked: they stay on this phone only.
      </p>
      <button type="submit" class="btn login-create">Create account</button>
    </form>
    ${heading(level, `${prefix}-old`, 'Made an account before?')}
    <button type="button" class="btn login-key" data-login="passkey">${icon('key')}Log in with your passkey</button>
    <p class="login-msg" role="status"></p>
  </div>`;
}

/** @param {Element} panel @param {string} words @param {boolean} [isError] */
function panelSays(panel, words, isError = false) {
  const msg = panel.querySelector('.login-msg');
  if (!msg) return;
  msg.textContent = words;
  msg.classList.toggle('err', isError);
}

/**
 * While the phone shows its passkey prompt the panel's buttons do nothing. aria-disabled rather than disabled, so
 * keyboard focus stays on the button that was pressed.
 * @param {Element} panel
 * @param {boolean} busy
 */
function setBusy(panel, busy) {
  panel.setAttribute('aria-busy', String(busy));
  for (const button of panel.querySelectorAll('button')) {
    if (busy) button.setAttribute('aria-disabled', 'true');
    else button.removeAttribute('aria-disabled');
  }
}

/**
 * @param {Element} panel
 * @param {'login' | 'create'} kind
 * @param {(me: Me, created: boolean) => void} done
 */
async function runPanel(panel, kind, done) {
  if (panel.getAttribute('aria-busy') === 'true') return;
  const input = /** @type {HTMLInputElement} */ (panel.querySelector('input[name="name"]'));
  const backup = /** @type {HTMLInputElement} */ (panel.querySelector('input[name="backup"]'));
  let name = '';
  if (kind === 'create') {
    const checked = checkName(input.value);
    fieldError(input, 'error' in checked ? checked.error : '');
    if ('error' in checked) {
      input.focus();
      return;
    }
    name = checked.name;
  }
  setBusy(panel, true);
  panelSays(panel, 'Waiting for your passkey…');
  try {
    const me = kind === 'create' ? await createAccount(name, backup.checked) : await logIn();
    panelSays(panel, '');
    setMe(me);
    done(me, kind === 'create');
  } catch (err) {
    if (err instanceof NameRefused) {
      panelSays(panel, '');
      fieldError(input, err.message);
      input.focus();
    } else {
      panelSays(panel, passkeyWords(err, kind), true);
    }
  } finally {
    setBusy(panel, false);
  }
}

/**
 * Make the log-in panels inside `root` work. `root` stays in the page; the panel inside it can be drawn again.
 * @param {HTMLElement} root
 * @param {(me: Me, created: boolean) => void} done after logging in or creating the account
 */
export function wireLoginPanel(root, done) {
  root.addEventListener('click', e => {
    const button = /** @type {Element} */ (e.target).closest('[data-login="passkey"]');
    const panel = button && button.closest('[data-login-panel]');
    if (panel && root.contains(panel)) runPanel(panel, 'login', done);
  });
  root.addEventListener('submit', e => {
    const form = /** @type {Element} */ (e.target).closest('form[data-login="create"]');
    const panel = form && form.closest('[data-login-panel]');
    if (!panel || !root.contains(panel)) return;
    e.preventDefault(); // stay on the page: the account is made with fetch, not by sending the form
    runPanel(panel, 'create', done);
  });
}

/** Clear what an earlier visit left in a panel: typed name, errors, messages. @param {Element} root */
function resetPanels(root) {
  for (const form of root.querySelectorAll('form')) form.reset();
  for (const input of root.querySelectorAll('input[name="name"]'))
    fieldError(/** @type {HTMLInputElement} */ (input), '');
  for (const panel of root.querySelectorAll('[data-login-panel]')) panelSays(panel, '');
}

/* ---------- the sign-in sheet: when something needs an account ---------- */

/** @type {((signedIn: boolean) => void) | null} */
let settleSheet = null;
/** @type {Promise<boolean> | null} */
let pending = null;
let signedInHere = false;
let sheetInHistory = false;
let sheetClosingFromHistory = false;
/** @type {HTMLElement | null} */
let sheetReturnFocus = null;
let sheetWired = false;

const sheet = () => /** @type {HTMLDialogElement} */ ($('signin'));

function wireSheet() {
  if (sheetWired) return;
  sheetWired = true;
  const dlg = sheet();
  wireLoginPanel(dlg, (me, created) => {
    signedInHere = true;
    dlg.close();
    toast(created ? `Welcome, ${me.name}. Your account is ready.` : `Logged in as ${me.name}.`);
  });
  dlg.addEventListener('click', e => {
    // the sheet's content fills the <dialog>, so a click on the dialog itself is a tap on the dimmed backdrop
    if (e.target === dlg || /** @type {Element} */ (e.target).closest('[data-signin="close"]')) dlg.close();
  });
  dlg.addEventListener('close', () => {
    // closed by itself (button, Escape, backdrop): remove its Back-button entry, then answer (as shared/dialog.js does)
    const popped = sheetInHistory && !sheetClosingFromHistory ? dialogHistory.pop() : undefined;
    sheetInHistory = false;
    sheetClosingFromHistory = false;
    const back = sheetReturnFocus;
    sheetReturnFocus = null;
    if (back && back.isConnected && back !== document.body) back.focus({ preventScroll: true });
    const settle = settleSheet;
    settleSheet = null;
    const result = signedInHere;
    Promise.resolve(popped).then(() => settle && settle(result));
  });
}

/**
 * Close any other open dialog first and wait until its Back-button entry is gone: the app keeps one dialog at a time
 * in the browser's history (nav.js dialogHistory), like a single coat hook.
 */
function closeOtherDialogs() {
  const open = [...document.querySelectorAll('dialog[open]')].filter(d => d.id !== 'signin');
  if (!open.length) return Promise.resolve();
  return new Promise(resolve => {
    const done = () => {
      clearTimeout(timer);
      removeEventListener('popstate', done);
      resolve(undefined);
    };
    const timer = setTimeout(done, 600); // a dialog that had no history entry sends no popstate
    addEventListener('popstate', done);
    for (const d of open) /** @type {HTMLDialogElement} */ (d).close('');
  });
}

/**
 * @param {string} reason
 * @param {'login' | 'create'} mode create: the nickname field gets the focus
 * @returns {Promise<boolean>}
 */
async function openSheet(reason, mode) {
  await closeOtherDialogs();
  wireSheet();
  const dlg = sheet();
  setHTML(
    dlg,
    html`<div class="signin-in">
      <div class="signin-top">
        <h2 id="signin-title" tabindex="-1">Log in or create an account</h2>
        <button type="button" class="icon-btn" data-signin="close" aria-label="Close">${icon('close')}</button>
      </div>
      ${reason ? html`<p class="signin-why">${reason}</p>` : nothing} ${loginPanel('signin', 3)}
      <button type="button" class="btn ghost signin-later" data-signin="close">Not now</button>
    </div>`,
  );
  resetPanels(dlg);
  signedInHere = false;
  sheetReturnFocus = /** @type {HTMLElement | null} */ (document.activeElement);
  return new Promise(resolve => {
    settleSheet = resolve;
    dlg.showModal();
    sheetInHistory = true;
    dialogHistory.push(() => {
      sheetClosingFromHistory = true;
      dlg.close();
    });
    const name = /** @type {HTMLElement | null} */ (dlg.querySelector('input[name="name"]'));
    (mode === 'create' && name ? name : $('signin-title')).focus();
  });
}

/**
 * Open the sign-in sheet once, however many times it is asked for while it is open.
 * @param {string} reason
 * @param {'login' | 'create'} mode
 */
function signInSheet(reason, mode) {
  if (!pending) pending = openSheet(reason, mode).finally(() => (pending = null));
  return pending;
}

/**
 * Ask a guest to sign in for something that needs an account (voting, suggesting a way, backing up trips).
 * Resolves true once signed in (straight away if they already are), false if they chose not to.
 * @param {string} reason e.g. 'Log in to vote on routes.'
 * @returns {Promise<boolean>}
 */
export function requireSignIn(reason) {
  if (S.me) return Promise.resolve(true);
  return signInSheet(reason, 'login');
}

/* ---------- deleting the account ---------- */

/** Ask, delete everything the account sent (DELETE /api/me), then say what was deleted. */
async function deleteAccount() {
  const me = S.me;
  if (!me) return;
  const votes =
    me.votes === 1 ? 'your vote on a taxi route' : me.votes > 1 ? `your ${me.votes} votes on taxi routes` : '';
  const answer = await openDialog({
    title: 'Delete your account?',
    body: html`<p>This deletes <b>${me.name}</b> from Hamba nami for good. It cannot be undone.</p>
      <p class="fine">Trips and settings on this phone stay until you delete them too (Delete my data on this phone).</p>`,
    buttons: [
      { label: 'Delete account', value: 'delete' },
      // keeping is the safe answer, so it is the one the keyboard starts on
      { label: 'Keep my account', value: 'keep', primary: true },
    ],
  });
  if (answer !== 'delete') return;
  try {
    await call('me', { method: 'DELETE' });
  } catch (err) {
    toast(err instanceof ApiError && err.status === 401 ? 'Log in again, then delete your account.' : err.message);
    return;
  }
  setMe(null);
  await openDialog({
    title: 'Your account is deleted',
    body: html`<p>
        We deleted your nickname, your passkey's public key, ${votes ? html`${votes}, ` : nothing}the ways and taxi
        routes you sent, where you asked for routes, and the trips backed up to your account. Hamba nami keeps nothing
        else about your account.
      </p>
      <p class="fine">
        Your phone may still keep the passkey itself. You can remove it in your phone's settings, under passwords or
        passkeys.
      </p>`,
    buttons: [{ label: 'OK', value: 'ok', primary: true }],
  });
}

export const accountActions = {
  /** Log in or create an account (menu, profile page). data-mode="create" starts in the nickname field. */
  'sign-in'(/** @type {DOMStringMap} */ data) {
    if (!S.me) signInSheet('', data.mode === 'create' ? 'create' : 'login');
  },
  'delete-account'() {
    deleteAccount();
  },
};
