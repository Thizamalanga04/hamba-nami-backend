/* The menu: a panel that slides in from the left (the modal <dialog id="menu" class="drawer">), opened by the menu
   button on home. Escape, a tap beside it and the phone's Back button close it; focus goes back to the menu button.

   Main page: who you are (or Guest), the owner's own group (Scan a permit, Owner dashboard: the owner only), your
   trips, the "Help map the taxi routes" group (check routes, add a taxi route I ride, route feedback, ride
   recording), then install, about, version and updates. A guest with a guest pass (they rated a route or sent one)
   is still shown as a guest: S.me is null for them.
   Profile & settings page (inside the panel, with a back arrow): nickname, when you joined, level and votes, backup,
   log out, delete the account, delete the data on this phone.

   Items that belong to other screens only carry their data-action; main.js runs them. The panel closes first and
   its Back-button entry goes, then the tap carries on to main.js: the browser history holds one open panel or dialog
   at a time (nav.js dialogHistory), like a single coat hook. */
import { ApiError } from '../shared/api.js';
import { checkName, LIMITS } from '../shared/community-rules.js';
import { $ } from '../shared/dom.js';
import { html, icon, nothing, setHTML } from '../shared/html.js';
import { installState } from '../shared/install.js';
import { toast } from '../shared/toast.js';
import { appVersion, deleteMyData } from './about.js';
import { ADD_ROUTE } from './views/record.js';
import { fieldError, onAccountChange, signOut, updateMe } from './account.js';
import { dialogHistory } from './nav.js';
import { initialOf, levelWords, sinceWords, votesWords } from './profile.js';
import { S, ownerNoteOnPhone, storage } from './state.js';

/** @typedef {import('./state.js').Me} Me */
/** @typedef {'main' | 'profile'} Page */

/** Actions that work inside the panel. Any other action closes the panel before it runs. */
const IN_PANEL = new Set(['menu', 'profile', 'menu-main', 'menu-close', 'record-toggle', 'backup-toggle', 'sign-out']);

/** @type {Page} */
let page = 'main';
let wired = false;
let inHistory = false;
let closingFromHistory = false;
let backupBusy = false;
/** @type {HTMLElement | null} where focus was before the panel opened (the menu button) */
let returnFocus = null;
/** @type {Element | null} a tap passed on to main.js once the panel has closed */
let passing = null;
/** @type {Array<() => void>} */
const whenClosed = [];

const drawer = () => /** @type {HTMLDialogElement} */ ($('menu'));

/* ---------- the pages ---------- */

/**
 * One row: icon, then words (and a second line).
 * @param {string} action
 * @param {string} ic
 * @param {string} title
 * @param {string} [sub]
 */
const row = (action, ic, title, sub = '') =>
  html`<button type="button" id="m-${action}" class="mrow" data-action="${action}">
    ${icon(ic)}<span class="mt">${title}${sub ? html`<small>${sub}</small>` : nothing}</span>
  </button>`;

/**
 * A row that is an on/off switch.
 * @param {string} id
 * @param {string} action
 * @param {boolean} on
 * @param {string} ic
 * @param {string} title
 * @param {string} sub
 */
const switchRow = (id, action, on, ic, title, sub) =>
  html`<button
    type="button"
    id="${id}"
    class="mrow"
    role="switch"
    aria-checked="${on ? 'true' : 'false'}"
    data-action="${action}"
  >
    ${icon(ic)}<span class="mt">${title}<small>${sub}</small></span><span class="switch-ui" aria-hidden="true"></span>
  </button>`;

const closeButton = () =>
  html`<button type="button" id="m-close" class="icon-btn mclose" data-action="menu-close" aria-label="Close menu">
    ${icon('close')}
  </button>`;

/**
 * Is this the owner's phone? Signed in as the owner, or the owner page has had owner access on this phone (it sets
 * 'hn.ownerDevice', which holds no secret: a rider who sets it by hand only gets links to a page that asks for the key).
 * @param {Me | null} me
 */
function isOwner(me) {
  return (me && me.role === 'owner') || ownerNoteOnPhone();
}

/**
 * A row that opens a page of the owner dashboard (owner.html and its hash routes).
 * @param {string} id
 * @param {string} href
 * @param {string} ic
 * @param {string} title
 * @param {string} sub
 */
const linkRow = (id, href, ic, title, sub) =>
  html`<a id="${id}" class="mrow" href="${href}">${icon(ic)}<span class="mt">${title}<small>${sub}</small></span></a>`;

/** The owner's own group, before the rider's rows: scan a permit (straight to the camera step) and the dashboard. */
const ownerGroup = () =>
  html`<section class="mgroup" aria-labelledby="m-owner-cap">
    <h3 id="m-owner-cap" class="eyebrow">Owner</h3>
    <ul class="mlist">
      <li>
        ${linkRow('m-scan', 'owner.html#scan', 'camera', 'Scan a permit', 'Take a photo, check it, update the route')}
      </li>
      <li>
        ${linkRow('m-owner', 'owner.html#overview', 'shield', 'Owner dashboard', 'Published routes, reviews and feedback')}
      </li>
    </ul>
  </section>`;

/** The round picture: the nickname's first letter, or a person for a guest. @param {Me | null} me */
const avatar = me => html`<span class="avatar" aria-hidden="true">${me ? initialOf(me.name) : icon('user')}</span>`;

/** @param {Me | null} me */
function mainPage(me) {
  const install = installState();
  return html`<div class="mtop">
      <h2 id="menu-title" class="sr-only" tabindex="-1">Menu</h2>
      <div class="mwho">
        ${avatar(me)}
        <div class="mwho-t">
          <b>${me ? me.name : 'Guest'}</b>
          <small>${me ? levelWords(me.level) : 'Log in to back up your trips'}</small>
        </div>
      </div>
      ${closeButton()}
    </div>
    ${
      me
        ? html`<button type="button" id="m-profile" class="btn ghost mwide" data-action="profile">
          ${icon('settings')}Profile & settings
        </button>`
        : html`<button type="button" id="m-login" class="btn solid mwide" data-action="sign-in">
          ${icon('key')}Log in
        </button>`
    }
    ${isOwner(me) ? ownerGroup() : nothing}
    <ul class="mlist">
      <li>${row('trips', 'star', 'Your trips', 'Saved and regular trips')}</li>
    </ul>
    <section class="mhelp" aria-labelledby="m-help-cap">
      <h3 id="m-help-cap" class="eyebrow">Help map the taxi routes</h3>
      <ul class="mlist">
        <li>${row('review', 'vote', 'Check routes', 'Vote on the right taxi routes')}</li>
        <li>${row('add-route', 'taxi', ADD_ROUTE, 'Anywhere in South Africa')}</li>
        <li>${row('feedback', 'chat', 'Route feedback', 'Tell us a route is wrong or missing')}</li>
        <li>
          ${switchRow(
            'm-rec',
            'record-toggle',
            storage.get('rec', null) === true,
            'record',
            'Ride recording',
            'Helps fix the taxi routes',
          )}
        </li>
      </ul>
    </section>
    <ul class="mlist">
      ${
        install === 'prompt' || install === 'ios' || install === 'manual'
          ? html`<li>${row('install', 'install', 'Install the app', 'Open it from your home screen')}</li>`
          : nothing
      }
      <li>${row('about', 'info', 'About & privacy')}</li>
    </ul>
    <div class="mfoot">
      <p class="mver">Version ${appVersion()}</p>
      ${row('check-update', 'update', 'Check for updates')} ${row('whats-new', 'star', "What's new")}
    </div>`;
}

/** @param {Me} me */
const accountPart = me =>
  html`<div class="mwho big">
      ${avatar(me)}
      <div class="mwho-t"><b>${me.name}</b></div>
    </div>
    <form class="pname" data-form="rename" novalidate>
      <label class="login-label" for="p-name">Nickname</label>
      <div class="pname-row">
        <input
          id="p-name"
          class="login-input"
          name="name"
          type="text"
          value="${me.name}"
          required
          maxlength="${LIMITS.nameMax}"
          autocomplete="nickname"
          autocapitalize="words"
          spellcheck="false"
          enterkeyhint="done"
          aria-describedby="p-name-hint p-name-err"
        />
        <button type="submit" id="p-save" class="btn ghost">Save</button>
      </div>
      <p id="p-name-hint" class="login-hint">Other riders see this name.</p>
      <p id="p-name-err" class="field-err"></p>
    </form>
    <dl class="pfacts">
      ${me.since ? html`<div><dt>Member since</dt><dd>${sinceWords(me.since)}</dd></div>` : nothing}
      <div><dt>Level</dt><dd>${levelWords(me.level)}</dd></div>
      <div><dt>Route votes</dt><dd>${votesWords(me.votes, me.agreed)}</dd></div>
    </dl>
    ${switchRow(
      'p-backup',
      'backup-toggle',
      me.backup,
      'update',
      'Back up my trips and Home/Work',
      me.backup ? 'Kept with your account, so a new phone gets them back' : 'Off: they stay on this phone only',
    )}
    <div class="pbtns">
      <button type="button" id="p-logout" class="btn ghost" data-action="sign-out">Log out</button>
      <button type="button" id="p-delete" class="btn danger" data-action="delete-account">Delete my account</button>
      <button type="button" id="p-forget" class="btn danger" data-action="forget-phone">
        Delete my data on this phone
      </button>
    </div>
    <p class="fine">
      Hamba nami keeps your nickname, your passkey's public key (your fingerprint never leaves your phone), your route
      votes, the ways and feedback you send, and, only with backup on, your trips and Home/Work. No e-mail, phone
      number or password. Delete my account removes all of it.
    </p>`;

const guestPart = () =>
  html`<div class="mwho big">
      ${avatar(null)}
      <div class="mwho-t"><b>Guest</b><small>You are using Hamba nami without an account.</small></div>
    </div>
    <p class="pgives-lead">With a free account you can:</p>
    <ul class="pgives">
      <li>${icon('vote')}<span>Vote in Check routes, and make your votes count more</span></li>
      <li>${icon('update')}<span>Back up your trips, so a new phone gets them back</span></li>
    </ul>
    <p class="fine">Only a nickname and a passkey. No e-mail, phone number or password.</p>
    <div class="pbtns">
      <button type="button" id="p-login" class="btn solid" data-action="sign-in">${icon('key')}Log in</button>
      <button type="button" id="p-create" class="btn ghost" data-action="sign-in" data-mode="create">
        Create account
      </button>
      <button type="button" id="p-forget" class="btn danger" data-action="forget-phone">
        Delete my data on this phone
      </button>
    </div>`;

/** @param {Me | null} me */
const profilePage = me =>
  html`<div class="mtop">
      <button type="button" id="p-back" class="icon-btn" data-action="menu-main" aria-label="Back to the menu">
        ${icon('back')}
      </button>
      <h2 id="menu-title" tabindex="-1">Profile & settings</h2>
      ${closeButton()}
    </div>
    ${me ? accountPart(me) : guestPart()}`;

/* ---------- drawing and focus ---------- */

/** Where focus goes when a page opens: the main page's first button, or the profile page's heading. */
function focusPage() {
  const target = page === 'profile' ? $('menu-title') : $(S.me ? 'm-profile' : 'm-login');
  target.focus({ preventScroll: true });
}

/** Draw the page from the state, keeping keyboard focus on the same control when it is still there. */
function draw() {
  const root = $('menu-page');
  const active = document.activeElement;
  const focusedId = active && root.contains(active) ? active.id : '';
  if (!setHTML(root, page === 'profile' ? profilePage(S.me) : mainPage(S.me)) || !focusedId) return;
  const again = document.getElementById(focusedId);
  if (again) again.focus({ preventScroll: true });
  else focusPage();
}

/** Words in the panel's own live message slot (the page behind a modal panel is hidden from screen readers). */
function note(/** @type {string} */ words) {
  if (drawer().open) $('menu-msg').textContent = words;
  else if (words) toast(words);
}

/* ---------- opening and closing ---------- */

function wire() {
  if (wired) return;
  wired = true;
  const dlg = drawer();
  dlg.addEventListener('click', onClick);
  dlg.addEventListener('submit', onRename);
  dlg.addEventListener('close', () => {
    // closed by itself (Escape, a tap beside it, an item): remove its Back-button entry first, as shared/dialog.js does
    const popped = inHistory && !closingFromHistory ? dialogHistory.pop() : undefined;
    inHistory = false;
    closingFromHistory = false;
    $('menu-msg').textContent = '';
    const back = returnFocus && returnFocus.isConnected && returnFocus !== document.body ? returnFocus : $('menuBtn');
    returnFocus = null;
    back.focus({ preventScroll: true });
    Promise.resolve(popped).then(() => {
      for (const fn of whenClosed.splice(0)) fn();
    });
  });
}

/** @param {MouseEvent} e */
function onClick(e) {
  const dlg = drawer();
  // the panel's content fills the <dialog>, so a click on the dialog itself is a tap on the dimmed area beside it
  if (e.target === dlg) {
    dlg.close();
    return;
  }
  const el = /** @type {Element} */ (e.target).closest('[data-action]');
  if (!el || el === passing || IN_PANEL.has(/** @type {HTMLElement} */ (el).dataset.action || '')) return;
  // another screen's action: hold the tap, close the panel, then let the tap carry on to main.js
  e.stopPropagation();
  closeMenu().then(() => {
    passing = el;
    try {
      /** @type {HTMLElement} */ (el).click();
    } finally {
      passing = null;
    }
  });
}

/** @param {Page} next */
function openMenu(next) {
  wire();
  const dlg = drawer();
  page = next;
  draw();
  if (!dlg.open) {
    returnFocus = /** @type {HTMLElement | null} */ (document.activeElement);
    $('menu-msg').textContent = '';
    dlg.showModal();
    inHistory = true;
    dialogHistory.push(() => {
      closingFromHistory = true;
      dlg.close();
    });
  }
  focusPage();
}

/** Close the panel; resolves once its Back-button entry is gone. */
function closeMenu() {
  const dlg = drawer();
  if (!dlg.open) return Promise.resolve();
  return new Promise(resolve => {
    whenClosed.push(() => resolve(undefined));
    dlg.close();
  });
}

onAccountChange(() => {
  if (wired && drawer().open) draw();
});

/* ---------- profile ---------- */

/** Save a new nickname. @param {SubmitEvent} e */
async function onRename(e) {
  const form = e.target;
  if (!(form instanceof HTMLFormElement) || form.dataset.form !== 'rename') return;
  e.preventDefault();
  const input = /** @type {HTMLInputElement} */ (form.elements.namedItem('name'));
  const checked = checkName(input.value);
  fieldError(input, 'error' in checked ? checked.error : '');
  if ('error' in checked) {
    input.focus();
    return;
  }
  if (!S.me || checked.name === S.me.name) {
    note('That is your nickname already.');
    return;
  }
  note('Saving…');
  try {
    const me = await updateMe({ name: checked.name });
    note(`Saved. Other riders now see you as ${me.name}.`);
  } catch (err) {
    if (err instanceof ApiError && err.status === 400) {
      note('');
      fieldError(input, err.message);
      input.focus();
    } else {
      note(err.message);
    }
  }
}

export const menuActions = {
  menu() {
    openMenu('main');
  },
  /** Profile & settings: opens the menu on that page, or turns to it */
  profile() {
    openMenu('profile');
  },
  'menu-main'() {
    page = 'main';
    draw();
    focusPage();
  },
  'menu-close'() {
    closeMenu();
  },
  /** Ride recording on or off: the same setting the Go-mode question and About use (storage 'rec') */
  'record-toggle'() {
    const on = storage.get('rec', null) !== true;
    storage.set('rec', on);
    if (drawer().open) draw();
    note(on ? 'Ride recording is on. You choose whether to send each ride.' : 'Ride recording is off.');
  },
  async 'backup-toggle'() {
    if (!S.me || backupBusy) return;
    backupBusy = true;
    const on = !S.me.backup;
    try {
      await updateMe({ backup: on });
      note(
        on
          ? 'Backup is on. Your trips are kept with your account.'
          : 'Backup is off. The copy kept with your account is deleted. Your trips stay on this phone.',
      );
    } catch (err) {
      note(err.message);
    } finally {
      backupBusy = false;
    }
  },
  async 'sign-out'() {
    try {
      await signOut();
      note('You are logged out. Your trips stay on this phone.');
    } catch (err) {
      note(err.message);
    }
  },
  'forget-phone'() {
    deleteMyData();
  },
};
