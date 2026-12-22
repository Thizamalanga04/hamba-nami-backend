// Run: npm test     Installing the app on every platform (web/js/shared/install.js): which phone or browser this is,
// what the Install button should do there, and the steps it shows in plain words.
import test from 'node:test';
import assert from 'node:assert/strict';
import { GLYPHS, howTo, readPlatform, stateOf } from '../../web/js/shared/install.js';

const UA = {
  iPhoneSafari:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1',
  iPhoneChrome:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1',
  // iPads (iPadOS 13 and later) say they are a Mac, word for word like Safari on a Mac
  macSafari:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15',
  macChrome:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  androidChrome:
    'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  samsung:
    'Mozilla/5.0 (Linux; Android 14; SM-A146P) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36',
  androidFirefox: 'Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0',
  windowsEdge:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  facebookAndroid:
    'Mozilla/5.0 (Linux; Android 14; SM-A146P Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.39 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/490.0.0.50.82;]',
  instagramIPhone:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 357.0.0.25.101 (iPhone15,3; iOS 18_1; en_ZA)',
};

/**
 * A pretend browser: its navigator and window, as far as install.js reads them.
 * @param {string} userAgent
 * @param {{ touch?: number, standalone?: boolean, displayStandalone?: boolean, secure?: boolean }} [more]
 */
function browser(userAgent, { touch = 0, standalone, displayStandalone = false, secure = true } = {}) {
  const nav = { userAgent, maxTouchPoints: touch, ...(standalone === undefined ? {} : { standalone }) };
  const win = {
    matchMedia: (/** @type {string} */ query) => ({
      matches: query === '(display-mode: standalone)' && displayStandalone,
    }),
    isSecureContext: secure,
  };
  return readPlatform(nav, win);
}

const NOTHING_KEPT = { prompt: false, installed: false };

test('iPhones and iPads are found, also iPads that say they are a Mac (only they have a touch screen)', () => {
  assert.equal(browser(UA.iPhoneSafari, { touch: 5 }).ios, true);
  assert.equal(browser(UA.iPhoneChrome, { touch: 5 }).ios, true, 'Chrome on an iPhone installs the same way');
  assert.equal(browser(UA.macSafari, { touch: 5 }).ios, true, 'an iPad');
  assert.equal(browser(UA.macSafari, { touch: 0 }).ios, false, 'a Mac');
  assert.equal(browser(UA.androidChrome, { touch: 5 }).ios, false);
  assert.equal(browser(UA.windowsEdge).ios, false);
});

test('Safari on a Mac is told apart from Chrome on a Mac and from an iPad', () => {
  assert.equal(browser(UA.macSafari).macSafari, true);
  assert.equal(browser(UA.macChrome).macSafari, false);
  assert.equal(browser(UA.macSafari, { touch: 5 }).macSafari, false, 'an iPad');
  assert.equal(browser(UA.iPhoneSafari, { touch: 5 }).macSafari, false);
});

test('browsers inside other apps are found: they cannot install', () => {
  assert.equal(browser(UA.facebookAndroid, { touch: 5 }).inApp, true);
  assert.equal(browser(UA.instagramIPhone, { touch: 5 }).inApp, true);
  for (const ua of [UA.androidChrome, UA.samsung, UA.androidFirefox, UA.iPhoneSafari, UA.windowsEdge]) {
    assert.equal(browser(ua).inApp, false, ua);
  }
});

test('the app counts as installed when it runs from the home screen', () => {
  assert.equal(browser(UA.androidChrome, { displayStandalone: true }).standalone, true);
  assert.equal(browser(UA.iPhoneSafari, { standalone: true }).standalone, true, 'older iPhones: navigator.standalone');
  assert.equal(browser(UA.iPhoneSafari, { standalone: false }).standalone, false);
  assert.equal(browser(UA.androidChrome).standalone, false, 'a browser tab');
  // nothing to read (a very old browser): not installed, and not refused either
  const bare = readPlatform({}, {});
  assert.deepEqual(bare, { standalone: false, ios: false, macSafari: false, inApp: false, secure: true });
});

test('what Install does: installed first, then the browser question, then by hand', () => {
  const android = browser(UA.androidChrome, { touch: 5 });
  assert.equal(stateOf(android, NOTHING_KEPT), 'manual', 'Chrome before it offers its question');
  assert.equal(stateOf(android, { prompt: true, installed: false }), 'prompt');
  assert.equal(stateOf(android, { prompt: true, installed: true }), 'installed', 'just installed from this page');
  assert.equal(
    stateOf(browser(UA.androidChrome, { displayStandalone: true }), { ...NOTHING_KEPT, prompt: true }),
    'installed',
  );
  assert.equal(stateOf(browser(UA.iPhoneSafari, { touch: 5 }), NOTHING_KEPT), 'ios');
  assert.equal(stateOf(browser(UA.macSafari, { touch: 5 }), NOTHING_KEPT), 'ios', 'an iPad');
  assert.equal(stateOf(browser(UA.iPhoneSafari, { standalone: true }), NOTHING_KEPT), 'installed');
  assert.equal(stateOf(browser(UA.macSafari), NOTHING_KEPT), 'manual', 'Safari on a Mac: Add to Dock, by hand');
  assert.equal(stateOf(browser(UA.androidFirefox), NOTHING_KEPT), 'manual');
  assert.equal(stateOf(browser(UA.facebookAndroid), NOTHING_KEPT), 'unsupported');
  assert.equal(stateOf(browser(UA.instagramIPhone, { touch: 5 }), NOTHING_KEPT), 'unsupported');
  assert.equal(stateOf(browser(UA.androidChrome, { secure: false }), NOTHING_KEPT), 'unsupported', 'not https');
});

/** The words of a how-to, without markup, one line per step. */
const words = how => (how ? [how.lead, ...how.steps.map(step => String(step.text).replace(/<[^>]+>/g, ''))] : null);

test('the steps by hand, in plain words, for each kind of phone', () => {
  const iphone = browser(UA.iPhoneSafari, { touch: 5 });
  const ios = words(howTo('ios', iphone));
  assert.match(ios[1], /^Tap Share\./);
  assert.match(ios[2], /Add to Home Screen/);
  assert.match(ios[3], /^Tap Add\./);

  const manual = words(howTo('manual', browser(UA.androidFirefox)));
  assert.match(manual[1], /browser menu/);
  assert.match(manual[2], /Install app.*Add to Home screen/);

  const mac = words(howTo('manual', browser(UA.macSafari)));
  assert.match(mac[0], /Dock/);
  assert.match(mac[2], /Add to Dock/);

  const inApp = words(howTo('unsupported', browser(UA.facebookAndroid)));
  assert.match(inApp[0], /cannot install/);
  assert.match(inApp[2], /Open in browser/);

  assert.equal(howTo('installed', iphone), null, 'nothing to do');
  assert.equal(howTo('prompt', browser(UA.androidChrome)), null, 'the browser asks its own question');
});

test('every step starts with a picture of the button to look for, hidden from screen readers', () => {
  const kinds = [
    howTo('ios', browser(UA.iPhoneSafari)),
    howTo('manual', browser(UA.androidFirefox)),
    howTo('manual', browser(UA.macSafari)),
    howTo('unsupported', browser(UA.facebookAndroid)),
  ];
  for (const how of kinds) {
    assert.ok(how && how.steps.length >= 2);
    for (const step of how.steps) assert.ok(step.glyph in GLYPHS, step.glyph);
  }
  for (const [name, glyph] of Object.entries(GLYPHS)) {
    assert.match(String(glyph), /^<svg class="ic"[^>]* aria-hidden="true" focusable="false">/, name);
  }
});
