/* The first-run intro: a bright yellow screen with Hamba nami in the middle, then Log in or Continue as guest, then
   the page that lets the app use its features (location, ride recording, install, backup), then the app.
   js/boot.js marks the page (html.intro) before it is first drawn when the intro is due, so a new rider sees yellow
   straight away and a returning rider never sees it flash. While it shows, the app behind it keeps loading (map,
   taxi lines, account) but cannot be reached, and nothing asks the rider anything until they tap.

   Steps: hello -> login -> access, or hello -> access (guest). Each step is a Back-button entry, like the app's
   screens (nav.js), so the phone's Back moves between steps; when the intro ends its entries are removed, so Back
   on home leaves the app as usual. */
import { $, reducedMotion } from '../shared/dom.js';
import { html, icon, nothing, setHTML } from '../shared/html.js';
import { installState, onInstallChange, promptInstall } from '../shared/install.js';
import { loginPanel, onAccountChange, updateMe, wireLoginPanel } from './account.js';
import { startGPS } from './gps.js';
import { invalidate, onRender } from './render.js';
import { S, storage } from './state.js';

/** @typedef {'hello' | 'login' | 'access'} Step */
/** @typedef {import('../shared/html.js').SafeHTML} SafeHTML */

/** The app's name in a heading: a no-break space keeps "Hamba nami" on one line. */
const NAME = 'Hamba\u00a0nami';

/**
 * The hello step's buttons appear a moment after the name has risen into place: when its rise has ended, however late
 * a busy phone started it (at once with reduced motion).
 */
const REVEAL_PAUSE_MS = 500;
/** A safety net: if the rise never says it has ended, the buttons still come this long after the step is drawn. */
const REVEAL_LATEST_MS = 2500;

/** Page parts that stay reachable while the intro shows: messages, and dialogs (they open above everything). */
const STAYS_REACHABLE = new Set(['intro', 'toast', 'sr-polite', 'sr-alert']);

/** @type {Step | null} the step on screen; null when the intro is not showing */
let step = null;
let revealed = false;
/** @type {ReturnType<typeof setTimeout> | undefined} */
let revealTimer;
/** the rider tapped Allow (until then "asking" only means a location allowed on an earlier visit is starting) */
let askedForLocation = false;
let installedHere = false;
let backupBusy = false;

/** Is the intro on screen? (While it is, the app behind it waits: no location question, no update offer.) */
export const introShowing = () => document.documentElement.classList.contains('intro');

/* ---------- the steps ---------- */

/** The buttons under the name: Log in or Continue as guest, or Continue for a rider who is logged in already. */
function helloButtons() {
  if (S.me) {
    return html`<p class="intro-who">${icon('user')}<span>Logged in as <b>${S.me.name}</b></span></p>
      <button type="button" id="intro-main" class="btn ink" data-action="intro-next">${icon('go')}Continue</button>`;
  }
  return html`<button type="button" id="intro-main" class="btn ink" data-action="intro-login">
      ${icon('key')}Log in</button
    ><button type="button" id="intro-guest" class="btn outline" data-action="intro-guest">
      ${icon('user')}Continue as guest
    </button>`;
}

const helloStep = () =>
  html`<div class="intro-hello">
    <div class="intro-mark">
      <span class="intro-taxi">${icon('taxi')}</span>
      <h1 id="intro-title" class="intro-word" tabindex="-1"><span>Hamba</span> <span>nami</span></h1>
      <p class="intro-line">Find your taxi without asking anyone.</p>
    </div>
    <div id="intro-act" class="intro-act" ${revealed ? nothing : html`hidden`}>${helloButtons()}</div>
  </div>`;

const backBar = () =>
  html`<div class="intro-bar">
    <button type="button" id="intro-back" class="intro-back" data-action="intro-back" aria-label="Back">
      ${icon('back')}
    </button>
  </div>`;

const loginStep = () =>
  html`<div class="intro-page">
    ${backBar()}
    <h1 id="intro-title" tabindex="-1">Log in or create an account</h1>
    ${loginPanel('intro', 2)}
    <button type="button" id="intro-guest" class="btn outline intro-wide" data-action="intro-guest">
      ${icon('user')}Continue as guest
    </button>
  </div>`;

/**
 * One row of the access page: icon, what it is, why, and its control.
 * @param {string} id
 * @param {string} ic icon
 * @param {string} title
 * @param {string} why
 * @param {SafeHTML} control
 */
const row = (id, ic, title, why, control) =>
  html`<li class="perm">
    <span class="perm-ic">${icon(ic)}</span>
    <div class="perm-t">
      <h2 id="perm-${id}" class="perm-title">${title}</h2>
      <p id="perm-${id}-why" class="perm-why">${why}</p>
    </div>
    <div class="perm-ctl">${control}</div>
  </li>`;

/**
 * A result in place of a button. Same id as the button it replaces, and focusable from code, so keyboard focus is not
 * lost when the button goes.
 * @param {string} id
 * @param {'ok' | 'no' | 'wait'} kind
 * @param {string} words
 */
const result = (id, kind, words) =>
  html`<span id="${id}" class="perm-state ${kind}" tabindex="-1"
    >${kind === 'wait' ? nothing : icon(kind === 'ok' ? 'check' : 'close')}${words}</span
  >`;

/**
 * An on/off switch.
 * @param {string} id
 * @param {string} rowId the row it belongs to (its title names the switch)
 * @param {boolean} on
 * @param {string} action
 */
const toggle = (id, rowId, on, action) =>
  html`<button
    type="button"
    id="${id}"
    class="switch"
    role="switch"
    aria-checked="${on ? 'true' : 'false'}"
    aria-labelledby="perm-${rowId}"
    aria-describedby="perm-${rowId}-why"
    data-action="${action}"
  >
    <span class="switch-ui" aria-hidden="true"></span>
  </button>`;

function locationControl() {
  if (S.gps === 'on' || S.gps === 'outside' || (S.gps === 'asking' && !askedForLocation)) {
    return result('intro-loc', 'ok', 'Allowed');
  }
  if (S.gps === 'denied') return result('intro-loc', 'no', 'Not allowed');
  if (S.gps === 'unsupported') return result('intro-loc', 'no', 'Not on this phone');
  if (S.gps === 'asking') return result('intro-loc', 'wait', 'Asking…');
  return html`<button
    type="button"
    id="intro-loc"
    class="btn ink small"
    data-action="intro-location"
    aria-label="Allow location"
    aria-describedby="perm-loc-why"
  >
    Allow
  </button>`;
}

function installRow() {
  const state = installState();
  if (!installedHere && (state === 'installed' || state === 'unsupported')) return nothing;
  const control = installedHere
    ? result('intro-install', 'ok', 'Installed')
    : html`<button
        type="button"
        id="intro-install"
        class="btn ink small"
        data-action="intro-install"
        aria-label="Install the app"
        aria-describedby="perm-install-why"
      >
        Install
      </button>`;
  return row(
    'install',
    'install',
    'Install the app',
    'Opens from your home screen, and works with no signal.',
    control,
  );
}

const accessStep = () =>
  html`<div class="intro-page">
    ${backBar()}
    ${S.me ? html`<p class="intro-who">${icon('user')}<span>Logged in as <b>${S.me.name}</b></span></p>` : nothing}
    <h1 id="intro-title" tabindex="-1">Let ${NAME} help you</h1>
    <p class="intro-lead">Nothing is asked until you tap. You can change ride recording and backup later in the menu.</p>
    <ul class="perms">
      ${row(
        'loc',
        'locate',
        'Your location',
        'Shows the taxi roads you can walk to. It stays on your phone.',
        locationControl(),
      )}
      ${row(
        'rec',
        'record',
        'Ride recording',
        'Helps fix the taxi routes. The start and end of each ride are cut off, and nothing is sent unless you send it.',
        toggle('intro-rec', 'rec', storage.get('rec', null) === true, 'intro-rec'),
      )}
      ${installRow()}
      ${
        S.me
          ? row(
              'backup',
              'update',
              'Back up my trips and Home/Work',
              'Kept with your account, so a new phone gets them back. Off: they stay on this phone only.',
              toggle('intro-backup', 'backup', S.me.backup, 'intro-backup'),
            )
          : nothing
      }
    </ul>
    <button type="button" id="intro-start" class="btn ink intro-wide" data-action="intro-start">
      ${icon('go')}Start
    </button>
  </div>`;

/** @type {Record<Step, () => SafeHTML>} */
const STEPS = { hello: helloStep, login: loginStep, access: accessStep };

/* ---------- showing a step ---------- */

/** Words for screen readers and everyone, in the intro's live message slot. @param {string} words */
const tell = words => {
  $('intro-msg').textContent = words;
};

/** Show the hello step's buttons. */
function reveal() {
  clearTimeout(revealTimer);
  revealed = true;
  const act = document.getElementById('intro-act');
  if (act) act.hidden = false;
}

/**
 * Show the hello step's buttons once the name has risen into place. The rise starts with the first frame drawn, which
 * on a busy phone can be well after this code ran: so wait for its end, not a fixed time.
 */
function revealAfterRise() {
  const mark = $('intro-step').querySelector('.intro-mark');
  if (!(mark instanceof HTMLElement)) return reveal();
  const soon = () => {
    clearTimeout(revealTimer);
    revealTimer = setTimeout(reveal, REVEAL_PAUSE_MS);
  };
  /** @param {Event} e */
  const ended = e => {
    if (e.target === mark) soon();
  };
  mark.addEventListener('animationend', ended);
  mark.addEventListener('animationcancel', ended);
  revealTimer = setTimeout(() => {
    // still rising (it started very late): its end is still to come, and brings the buttons
    if (mark.isConnected && mark.getAnimations().some(a => a.playState === 'running')) return;
    soon();
  }, REVEAL_LATEST_MS);
}

/** @param {Step} next */
function show(next) {
  step = next;
  clearTimeout(revealTimer);
  setHTML($('intro-step'), STEPS[next]());
  if (next === 'hello' && !revealed) revealAfterRise();
  $('intro').scrollTop = 0; // each step opens at its top (the last one may have been scrolled down to its buttons)
  tell('');
  $('intro-title').focus({ preventScroll: true });
}

/**
 * Draw the step again after something changed (location answer, account, install), keeping keyboard focus on the
 * same control. The hello step only redraws its buttons (redrawing the name would replay its animation); the log-in
 * step is never redrawn (it would lose what the rider typed).
 */
function refresh() {
  const focusedId = document.activeElement ? document.activeElement.id : '';
  let changed = false;
  if (step === 'hello') {
    const act = document.getElementById('intro-act');
    if (act) changed = setHTML(act, helloButtons());
  } else if (step === 'access') {
    changed = setHTML($('intro-step'), accessStep());
  }
  const again = changed && focusedId ? document.getElementById(focusedId) : null;
  if (again) again.focus({ preventScroll: true });
}

/** The intro's place in the browser history: 0 on the first step, one more for each step gone forward. */
const depth = () => (history.state && Number(history.state.introDepth)) || 0;

/** Go forward to a step: Back returns from it. @param {Step} next */
function forward(next) {
  history.pushState({ intro: next, introDepth: depth() + 1 }, '');
  show(next);
}

/** Swap the step for another: Back skips the one left (the log-in step, once logged in). @param {Step} next */
function swap(next) {
  history.replaceState({ intro: next, introDepth: depth() }, '');
  show(next);
}

/** @param {unknown} state @returns {Step} */
const stepOf = state => {
  const named = state && typeof state === 'object' ? /** @type {{ intro?: unknown }} */ (state).intro : null;
  return named === 'login' || named === 'access' ? named : 'hello';
};

/**
 * Everything but the intro (and messages and dialogs) is inert while it shows: no taps, no keyboard focus, hidden
 * from screen readers. account.css also hides it from the first paint, before this code has loaded.
 * @param {boolean} on
 */
function setPageInert(on) {
  for (const el of document.body.children) {
    if (el instanceof HTMLElement && !(el instanceof HTMLDialogElement) && !STAYS_REACHABLE.has(el.id)) el.inert = on;
  }
}

/** The intro is done: remember it, give the page back, and put the rider on home's "Where to?". */
function finish() {
  const back = depth();
  storage.set('intro', 1);
  clearTimeout(revealTimer);
  step = null;
  document.documentElement.classList.remove('intro');
  setPageInert(false);
  const theme = document.querySelector('meta[name="theme-color"]');
  if (theme instanceof HTMLMetaElement && theme.dataset.appColor) theme.content = theme.dataset.appColor;
  setHTML($('intro-step'), nothing);
  tell('');
  if (back > 0) history.go(-back); // the intro's own Back entries go: Back on home leaves the app, as always
  invalidate();
  $('pill').focus();
}

/* ---------- start ---------- */

/** Start-up: shows the intro when boot.js marked the page (html.intro). */
export function startIntro() {
  if (!introShowing()) return;
  revealed = reducedMotion();
  wireLoginPanel($('intro'), (me, created) => {
    swap('access');
    tell(created ? `Welcome, ${me.name}. Your account is ready.` : `Welcome back, ${me.name}.`);
  });
  addEventListener('popstate', () => {
    // a dialog's own entry (install steps) is not a step; moving to the step already showing changes nothing
    if (!introShowing() || (history.state && history.state.overlay)) return;
    const next = stepOf(history.state);
    if (next !== step) show(next);
  });
  onRender(() => {
    if (!introShowing()) return;
    // nav.js sets `inert` on the screens itself whenever it shows one (at start-up too): the intro has the last word
    setPageInert(true);
    refresh(); // the location answer
  });
  onAccountChange(() => {
    if (introShowing()) refresh();
  });
  onInstallChange(() => {
    if (introShowing()) refresh();
  });
  setPageInert(true);
  show('hello');
}

export const introActions = {
  'intro-login'() {
    forward('login');
  },
  'intro-guest'() {
    forward('access');
  },
  /** a rider who is logged in already (they came back to the first step) */
  'intro-next'() {
    forward('access');
  },
  'intro-back'() {
    history.back();
  },
  'intro-location'() {
    askedForLocation = true;
    startGPS(true); // the browser asks now, after the tap, never before
    refresh();
  },
  async 'intro-install'() {
    if ((await promptInstall()) === 'accepted') {
      installedHere = true;
      tell('Hamba nami is installed. Open it from your home screen.');
    }
    refresh();
  },
  'intro-rec'() {
    const on = storage.get('rec', null) !== true;
    storage.set('rec', on);
    refresh();
    tell(on ? 'Ride recording is on.' : 'Ride recording is off.');
  },
  async 'intro-backup'() {
    if (!S.me || backupBusy) return;
    backupBusy = true;
    try {
      const me = await updateMe({ backup: !S.me.backup });
      tell(
        me.backup ? 'Your trips will be backed up to your account.' : 'Backup is off. Your trips stay on this phone.',
      );
    } catch (err) {
      tell(err.message);
    } finally {
      backupBusy = false;
      refresh();
    }
  },
  'intro-start'() {
    finish();
  },
};
