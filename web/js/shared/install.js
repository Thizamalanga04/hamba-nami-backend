/* Installing Hamba nami on the home screen, on every platform. Installed, it opens from its own icon, full screen,
   like any other app.
     - Android and computers with Chrome, Edge or Samsung Internet: the browser offers its own install question
       (the beforeinstallprompt event). It is kept here, and asked when the rider taps Install.
     - iPhone and iPad: there is no install question; the rider uses Share, then Add to Home Screen. iPads say they
       are a Mac ("Macintosh") but have a touch screen, which no Mac has.
     - Safari on a Mac: Share (or the File menu), then Add to Dock.
     - Other browsers (Firefox, or Chrome before it offers the question): the browser menu, then Install app or Add
       to Home screen.
     - A browser inside another app (Facebook, Instagram, TikTok…) cannot install: open the page in the phone's own
       browser first.
   promptInstall() asks the browser's question when it can, else shows these steps in plain words, with pictures of
   the buttons to look for. Pure parts (readPlatform, stateOf, howTo) are tested in tests/web/install.test.js. */
import { openDialog } from './dialog.js';
import { html } from './html.js';

/**
 * 'installed'   running from the home screen, or just installed from this page
 * 'prompt'      the browser's own install question is ready
 * 'ios'         iPhone or iPad: Share, then Add to Home Screen
 * 'manual'      other browsers: the browser menu, then Install app or Add to Home screen
 * 'unsupported' this browser cannot install (a browser inside another app, or a page that is not secure)
 * @typedef {'installed' | 'prompt' | 'ios' | 'manual' | 'unsupported'} InstallState
 */

/**
 * The browser's install question (Chrome, Edge, Samsung Internet). Not in TypeScript's own list of events.
 * @typedef {Event & { prompt: () => Promise<unknown>, userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> }}
 *   InstallPromptEvent
 */

/**
 * What the page can tell about the browser it runs in.
 * @typedef {object} Platform
 * @property {boolean} standalone opened as an installed app (from the home screen, the Dock or an app window)
 * @property {boolean} ios an iPhone or iPad
 * @property {boolean} macSafari Safari on a Mac (installs with Add to Dock)
 * @property {boolean} inApp a browser inside another app, which cannot install
 * @property {boolean} secure a secure page (https): browsers install only those
 */

/** Browsers inside other apps: Facebook, Instagram, Line, Snapchat, TikTok, and Android's built-in web view. */
const IN_APP = /\bFBA[NV]\/|\bFB_IAB\b|\bInstagram\b|\bLine\/|\bSnapchat\b|\bmusical_ly\b|\bBytedanceWebview\b|; wv\)/i;
/** Other browsers on a Mac that also say "Safari" in their name. */
const NOT_SAFARI = /Chrome|Chromium|CriOS|FxiOS|Firefox|Edg|OPR/;

/**
 * @param {{ userAgent?: string, maxTouchPoints?: number, standalone?: boolean }} nav  the page's navigator
 * @param {{ matchMedia?: (query: string) => { matches: boolean }, isSecureContext?: boolean }} win  the window
 * @returns {Platform}
 */
export function readPlatform(nav, win) {
  const ua = nav.userAgent || '';
  const touch = (nav.maxTouchPoints || 0) > 1;
  const mac = /Macintosh/.test(ua);
  const media = (/** @type {string} */ query) => Boolean(win.matchMedia && win.matchMedia(query).matches);
  return {
    // navigator.standalone: iPhones and iPads, which do not report display-mode on older versions
    standalone: nav.standalone === true || media('(display-mode: standalone)'),
    ios: /iPhone|iPad|iPod/.test(ua) || (mac && touch),
    macSafari: mac && !touch && /Version\/[\d.]+.*Safari\//.test(ua) && !NOT_SAFARI.test(ua),
    inApp: IN_APP.test(ua),
    secure: win.isSecureContext !== false,
  };
}

/**
 * @param {Platform} platform
 * @param {{ prompt: boolean, installed: boolean }} seen  the browser's question is kept; the app was just installed
 * @returns {InstallState}
 */
export function stateOf(platform, { prompt, installed }) {
  if (platform.standalone || installed) return 'installed';
  if (prompt) return 'prompt';
  if (platform.inApp || !platform.secure) return 'unsupported';
  return platform.ios ? 'ios' : 'manual';
}

/* Pictures of the buttons to look for, drawn here (not in a page's icon sprite) so both pages can show them.
   Each is a few lines on a 24 x 24 grid, like the icons in index.html. */

/**
 * @param {...string} parts path data, one piece per line or shape
 * @returns {import('./html.js').SafeHTML} an icon drawn with 2-unit round lines
 */
const lines = (...parts) =>
  html`<svg class="ic" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <path d="${parts.join(' ')}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"
      stroke-linejoin="round" />
  </svg>`;

export const GLYPHS = Object.freeze({
  /** Apple's Share button: a box with an arrow going up out of it */
  share: lines(
    'M8.5 9.5H7A1.5 1.5 0 0 0 5.5 11v8A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5v-8',
    'A1.5 1.5 0 0 0 17 9.5h-1.5',
    'M12 3.5v10',
    'M8.5 7 12 3.5 15.5 7',
  ),
  /** Add to Home Screen / Add to Dock: a plus in a rounded square */
  add: lines('M8 4h8a4 4 0 0 1 4 4v8a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4V8a4 4 0 0 1 4-4z', 'M12 8.5v7', 'M8.5 12h7'),
  /** A browser menu: three dots (small rings, which the 2-unit line fills in) */
  menu: lines(
    'M12 4.5a1 1 0 1 0 0 2a1 1 0 1 0 0-2z',
    'M12 11a1 1 0 1 0 0 2a1 1 0 1 0 0-2z',
    'M12 17.5a1 1 0 1 0 0 2a1 1 0 1 0 0-2z',
  ),
  /** Install: an arrow down into a tray */
  install: lines('M12 4v11', 'M7.5 10.5 12 15l4.5-4.5', 'M5 19.5h14'),
  /** Open in the phone's browser: an arrow out of a box */
  open: lines(
    'M13.5 4.5h6v6',
    'M19.5 4.5l-8 8',
    'M17.5 13.5v5a1.5 1.5 0 0 1-1.5 1.5H6a1.5 1.5 0 0 1-1.5-1.5V8',
    'A1.5 1.5 0 0 1 6 6.5h5',
  ),
  /** Done */
  done: lines('M5 12.5l4.5 4.5L19 7.5'),
});

/**
 * @typedef {object} HowTo
 * @property {string} lead one sentence above the steps
 * @property {{ glyph: keyof typeof GLYPHS, text: import('./html.js').SafeHTML }[]} steps in order
 */

/**
 * The steps to install by hand, in plain words.
 * @param {InstallState} state
 * @param {Platform} platform
 * @returns {HowTo | null} null when there is nothing to do by hand ('installed', or 'prompt': the browser asks)
 */
export function howTo(state, platform) {
  if (state === 'ios') {
    return {
      lead: 'Put Hamba nami on your home screen. It opens like an app.',
      steps: [
        { glyph: 'share', text: html`Tap <b>Share</b>. If you do not see it, tap <b>⋯</b> first.` },
        { glyph: 'add', text: html`Scroll down and tap <b>Add to Home Screen</b>.` },
        { glyph: 'done', text: html`Tap <b>Add</b>. Hamba nami is now on your home screen.` },
      ],
    };
  }
  if (state === 'manual' && platform.macSafari) {
    return {
      lead: 'Put Hamba nami in your Dock. It opens like an app.',
      steps: [
        { glyph: 'share', text: html`Click <b>Share</b> in Safari's toolbar, or open the <b>File</b> menu.` },
        { glyph: 'add', text: html`Choose <b>Add to Dock</b>.` },
        { glyph: 'done', text: html`Click <b>Add</b>.` },
      ],
    };
  }
  if (state === 'manual') {
    return {
      lead: 'Put Hamba nami on your home screen. It opens like an app.',
      steps: [
        { glyph: 'menu', text: html`Open the browser menu: tap <b>⋮</b> or <b>☰</b> at the top or bottom.` },
        { glyph: 'install', text: html`Tap <b>Install app</b> or <b>Add to Home screen</b>.` },
        { glyph: 'done', text: html`Tap <b>Install</b> or <b>Add</b>.` },
      ],
    };
  }
  if (state === 'unsupported') {
    return {
      lead: "This browser cannot install Hamba nami. Open it in your phone's own browser first.",
      steps: [
        { glyph: 'menu', text: html`Tap the menu: <b>⋮</b> or <b>⋯</b>.` },
        { glyph: 'open', text: html`Choose <b>Open in browser</b> (or Open in Chrome, Open in Safari).` },
        { glyph: 'install', text: html`There, tap <b>Install app</b> or <b>Add to Home Screen</b>.` },
      ],
    };
  }
  return null;
}

/* ---------- the page side ---------- */

/** @type {InstallPromptEvent | null} the browser's install question, kept until the rider taps Install */
let question = null;
let justInstalled = false;
let watching = false;
/** @type {Set<(state: InstallState) => void>} */
const listeners = new Set();

const platform = () => readPlatform(navigator, window);

/** @returns {InstallState} */
export function installState() {
  return stateOf(platform(), { prompt: question !== null, installed: justInstalled });
}

function changed() {
  const state = installState();
  for (const fn of listeners) fn(state);
}

/**
 * Be told when the install state changes (the browser's question arrived, the app was installed, the page moved
 * into an app window).
 * @param {(state: InstallState) => void} fn
 * @returns {() => void} stops telling
 */
export function onInstallChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Start listening for the browser's install question. Call once, early (it is safe to call again). */
export function watchInstall() {
  if (watching) return;
  watching = true;
  addEventListener('beforeinstallprompt', event => {
    event.preventDefault(); // the browser would show its own bar at a moment it picks: asked on Install instead
    question = /** @type {InstallPromptEvent} */ (event);
    changed();
  });
  addEventListener('appinstalled', () => {
    question = null;
    justInstalled = true;
    changed();
  });
  if (window.matchMedia) window.matchMedia('(display-mode: standalone)').addEventListener('change', changed);
}

/**
 * Install the app: the browser's own question when it has one, otherwise the steps to do it by hand.
 * @returns {Promise<'accepted' | 'dismissed' | 'unavailable'>} 'unavailable' when the browser has no question to ask
 *   (the steps were shown instead, or the app is already installed)
 */
export async function promptInstall() {
  const state = installState();
  if (state === 'prompt' && question) {
    const asked = question;
    question = null; // the browser answers each question once; it may send a new one later
    changed();
    try {
      await asked.prompt();
      const { outcome } = await asked.userChoice;
      return outcome === 'accepted' ? 'accepted' : 'dismissed';
    } catch {
      return 'unavailable'; // the browser refused to ask after all
    }
  }
  const steps = howTo(state, platform());
  if (steps) await showSteps(steps);
  return 'unavailable';
}

/** @param {HowTo} how */
function showSteps({ lead, steps }) {
  return openDialog({
    title: 'Install Hamba\u00a0nami', // a no-break space: the name stays on one line
    body: html`<p>${lead}</p>
      <ol class="howto" role="list">
        ${steps.map(step => html`<li><span class="howto-ic">${GLYPHS[step.glyph]}</span><span>${step.text}</span></li>`)}
      </ol>`,
    buttons: [{ label: 'OK', value: 'ok', primary: true }],
  });
}
