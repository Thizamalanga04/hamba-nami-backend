// Shared test setup: every test fails if the page logs an error, throws, or loads something that is missing.
import { test as base, expect } from '@playwright/test';

/** Words the app must never show (owner rule: routes, not time). */
export const TIME_WORDS = /\b(mins?|minutes?|hours?|hrs?|arrive by|leave at|fastest|ETA)\b|\b\d{1,2}:\d{2}\b/i;

export const WOODLANDS = { latitude: -29.9205, longitude: 30.964, accuracy: 20 };

export const test = base.extend({
  /** A first visit (the yellow intro shows). Off by default: the other tests start in the app, like a returning rider. */
  freshVisitor: [false, { option: true }],
  page: async ({ page, freshVisitor }, use) => {
    if (!freshVisitor) {
      await page.addInitScript(() => {
        try {
          if (!localStorage.getItem('hn-intro')) localStorage.setItem('hn-intro', '1');
        } catch {
          /* storage blocked: there is no intro then */
        }
      });
    }
    await use(page);
  },
  /** Problems seen while the test ran: console errors, uncaught exceptions, failed or 4xx/5xx requests. */
  problems: [
    async ({ page }, use) => {
      const seen = [];
      // there is no server API on the local test server (tests that need it answer with page.route)
      const ignorable = url => /^\/api\//.test(url);
      page.on('console', m => {
        // Chrome's "Failed to load resource" message has no address in its text: its location says which file
        const where = (m.location() && m.location().url) || '';
        if (m.type() === 'error' && !/\/api\//.test(m.text() + ' ' + where)) seen.push('console: ' + m.text());
      });
      page.on('pageerror', e => seen.push('exception: ' + e.message));
      page.on('response', r => {
        if (r.status() >= 400 && !ignorable(new URL(r.url()).pathname)) seen.push(`HTTP ${r.status()} ${r.url()}`);
      });
      page.on('requestfailed', r => {
        const why = (r.failure() || {}).errorText || '';
        if (!/ERR_ABORTED/.test(why) && !ignorable(new URL(r.url()).pathname)) seen.push(`failed ${r.url()} ${why}`);
      });
      await use(seen);
    },
    { auto: true },
  ],
});

test.afterEach(async ({ problems }, testInfo) => {
  if (testInfo.status === testInfo.expectedStatus) expect(problems, 'errors while the test ran').toEqual([]);
});

/** Which screen the app shows: home, search, pick, preview or ride. */
export const view = page => page.locator('body').getAttribute('data-view');

/** Open the app and wait until the taxi routes are loaded and the map has drawn. */
export async function openApp(page, path = '') {
  await page.goto(path);
  await expect(page.locator('#near .li').first()).toBeVisible();
}

export { expect };
