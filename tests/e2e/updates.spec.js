// New versions, What's new and installing the app, in a real browser.
// Most tests run with the offline helper blocked (playwright.config.js), like this computer during development; the
// last ones allow it, like a phone, and find a real new version.
// The menu (js/app/menu.js) runs these features through data-actions (check-update, whats-new, install); a stand-in
// button runs the same actions here, so these tests do not depend on how the menu looks.
import { spawn } from 'node:child_process';
import { appendFileSync, copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import AxeBuilder from '@axe-core/playwright';
import { test, expect, openApp, TIME_WORDS } from './fixtures.js';

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const NOTES = JSON.parse(readFileSync(new URL('../../web/whats-new.json', import.meta.url), 'utf8'));
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1';

/** Run a data-action, as a menu item would. */
async function tapAction(page, action) {
  await page.evaluate(name => {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.action = name;
    document.body.append(button);
    button.click();
    button.remove();
  }, action);
}

/** What the app keeps on this phone under a key (every key starts with "hn-"). */
const stored = (page, key) => page.evaluate(k => JSON.parse(localStorage.getItem('hn-' + k) || 'null'), key);

/** The site says it is this version (web/version.json). */
const siteVersion = (page, version) => page.route('**/version.json', route => route.fulfill({ json: { version } }));

/**
 * This phone last ran this version (only on the first load: a reload keeps what the app stored). A returning rider
 * has seen the first-visit map tip too, unless `tipSeen` is false.
 */
const lastRan = (page, version, { tipSeen = true } = {}) =>
  page.addInitScript(
    ({ v, tip }) => {
      if (!localStorage.getItem('hn-seenVersion')) localStorage.setItem('hn-seenVersion', JSON.stringify(v));
      if (tip) localStorage.setItem('hn-tip', 'true');
    },
    { v: version, tip: tipSeen },
  );

/** axe findings inside the open dialog, as short lines. */
async function axeDialog(page) {
  const result = await new AxeBuilder({ page }).include('#dialog').withTags(WCAG).analyze();
  return result.violations.map(v => `${v.id}: ${v.nodes.map(n => n.target.join(' ')).join(', ')}`);
}

const toastText = page => page.locator('#toast-text');

// the local test server has no API: answer "who is signed in?" like the live site does for a guest
test.beforeEach(({ page }) => page.route('**/api/me', route => route.fulfill({ json: { me: null } })));

test('Check for updates says plainly that this browser cannot check, without errors', async ({ page }) => {
  await openApp(page);
  await tapAction(page, 'check-update');
  await expect(toastText(page)).toHaveText(
    'This browser cannot check for updates, but it gets the newest version each time you open Hamba nami.',
  );
});

test("after an update: 'Updated to' once, with What's new", async ({ page }) => {
  await siteVersion(page, '0.15.0');
  await lastRan(page, '0.14.4');
  await openApp(page);
  await expect(toastText(page)).toHaveText('Updated to v0.15.0.');
  const whatsNew = page.locator('#toast-btn');
  await expect(whatsNew).toHaveText("What's new");
  expect(await stored(page, 'seenVersion')).toBe('0.15.0');

  await whatsNew.click();
  const dialog = page.locator('#dialog');
  await expect(dialog.locator('#dlg-title')).toHaveText("What's new");
  await expect(dialog.locator('.news li')).toHaveCount(NOTES['0.15.0'].length);
  await expect(dialog.locator('.news li').first()).toHaveText(NOTES['0.15.0'][0]);
  expect(await dialog.textContent()).not.toMatch(TIME_WORDS);
  expect(await axeDialog(page)).toEqual([]);
  await dialog.getByRole('button', { name: 'OK' }).click();
  await expect(dialog).not.toBeVisible();
  // the dialog's Back-button entry goes a moment later (history.back): a reload during that step is cut off
  await expect.poll(() => page.evaluate(() => !!(history.state && history.state.overlay))).toBe(false);

  // said once: not again on the next visit
  await page.reload();
  await expect(page.locator('#near .li').first()).toBeVisible();
  await page.waitForTimeout(1500);
  await expect(toastText(page)).not.toHaveText(/Updated/);
});

test("'Updated to' pushed off by a message just after it comes back once", async ({ page }) => {
  await siteVersion(page, '0.15.0');
  await lastRan(page, '0.14.4');
  await openApp(page);
  await expect(toastText(page)).toHaveText('Updated to v0.15.0.');
  await tapAction(page, 'check-update'); // its answer takes the message's place
  await expect(toastText(page)).toHaveText(/^This browser cannot check for updates/);
  await expect(toastText(page)).toHaveText('Updated to v0.15.0.', { timeout: 15000 });
  await expect(page.locator('#toast-btn')).toHaveText("What's new");
});

test("the first-visit map tip waits until 'Updated to' has gone, and goes when the map does", async ({ page }) => {
  await siteVersion(page, '0.15.0');
  await lastRan(page, '0.14.4', { tipSeen: false });
  await openApp(page);
  await expect(toastText(page)).toHaveText('Updated to v0.15.0.');
  await page.waitForTimeout(2500); // the tip would have come by now: it does not push "What's new" away
  await expect(toastText(page)).toHaveText('Updated to v0.15.0.');
  await expect(toastText(page)).toHaveText(/^Tip: press and hold the map/, { timeout: 20000 });
  expect(await stored(page, 'tip')).toBe(true);

  // the search screen covers the map: the tip goes with it at once (not 5 s later, when it would go by itself), and
  // does not come back
  await page.locator('#pill').click();
  await expect(page.locator('#toast')).not.toHaveClass(/show/, { timeout: 1000 });
  await page.goBack();
  await expect(page.locator('#pill')).toBeVisible();
  await page.waitForTimeout(2000);
  await expect(page.locator('#toast')).not.toHaveClass(/show/);
});

test("What's new from the menu shows the notes of the version running", async ({ page }) => {
  await siteVersion(page, '0.15.0');
  await openApp(page);
  await tapAction(page, 'whats-new');
  const dialog = page.locator('#dialog');
  await expect(dialog.locator('#dlg-title')).toHaveText("What's new");
  await expect(dialog.getByText('Hamba nami v0.15.0')).toBeVisible();
  await expect(dialog.locator('.news li')).toHaveCount(NOTES['0.15.0'].length);
});

test('a first visit remembers the version without a word', async ({ page }) => {
  await siteVersion(page, '0.15.0');
  await openApp(page);
  await expect.poll(() => stored(page, 'seenVersion')).toBe('0.15.0');
  await page.waitForTimeout(1500);
  await expect(toastText(page)).not.toHaveText(/Updated/);
});

test.describe('while the intro shows', () => {
  test.use({ freshVisitor: true });

  test("'Updated to' waits until the intro is done", async ({ page }) => {
    await siteVersion(page, '0.15.0');
    await lastRan(page, '0.14.4');
    const versionRead = page.waitForResponse('**/version.json');
    await page.goto('');
    await expect(page.locator('html')).toHaveClass(/\bintro\b/);
    await versionRead;
    await page.waitForTimeout(1500);
    await expect(toastText(page)).not.toHaveText(/Updated/);
    expect(await stored(page, 'seenVersion')).toBe('0.14.4');

    // the intro is done (intro.js stores this): the next visit says it
    await page.evaluate(() => localStorage.setItem('hn-intro', '1'));
    await page.reload();
    await expect(toastText(page)).toHaveText('Updated to v0.15.0.');
  });
});

test.describe('on an iPhone', () => {
  test.use({ userAgent: IPHONE });

  test('Install shows the steps for Safari: Share, then Add to Home Screen', async ({ page }) => {
    await openApp(page);
    await tapAction(page, 'install');
    const dialog = page.locator('#dialog');
    await expect(dialog.locator('#dlg-title')).toHaveText('Install Hamba nami');
    // a no-break space keeps the name on one line, as in every heading (toHaveText counts it as a plain space)
    expect(await dialog.locator('#dlg-title').textContent()).toBe('Install Hamba\u00a0nami');
    const steps = dialog.locator('.howto li');
    await expect(steps).toHaveCount(3);
    await expect(steps.nth(0)).toContainText('Tap Share.');
    await expect(steps.nth(1)).toContainText('Add to Home Screen');
    await expect(steps.nth(2)).toContainText('Tap Add.');
    await expect(steps.locator('svg')).toHaveCount(3); // a picture of each button to look for
    expect(await axeDialog(page)).toEqual([]);
    await dialog.getByRole('button', { name: 'OK' }).click();
    await expect(dialog).not.toBeVisible();
  });
});

test("Install asks the browser's own question when it has one (Android, computers)", async ({ page }) => {
  await openApp(page);
  // Chrome sends its install question when the app can be installed; this test sends a stand-in
  const kept = await page.evaluate(() => {
    const question = new Event('beforeinstallprompt', { cancelable: true });
    window.asked = 0;
    question.prompt = async () => {
      window.asked++;
    };
    question.userChoice = Promise.resolve({ outcome: 'accepted' });
    dispatchEvent(question);
    return question.defaultPrevented; // kept for the Install button, not shown at a moment the browser picks
  });
  expect(kept).toBe(true);
  await tapAction(page, 'install');
  await expect.poll(() => page.evaluate(() => window.asked)).toBe(1);
  await expect(page.locator('#dialog')).not.toBeVisible(); // no steps by hand: the browser asked

  await page.evaluate(() => dispatchEvent(new Event('appinstalled')));
  await expect(toastText(page)).toHaveText('Installed. Open Hamba nami from your home screen.');
  await tapAction(page, 'install');
  await expect(toastText(page)).toHaveText('Hamba nami is already installed on this phone.');
});

/**
 * A private copy of the site on its own port: links to every file in web/, except its own sw.js, so a test can put a
 * new version live without touching the files other tests use.
 */
async function startPrivateSite() {
  const web = fileURLToPath(new URL('../../web/', import.meta.url));
  const root = mkdtempSync(join(tmpdir(), 'hn-site-'));
  for (const name of readdirSync(web)) {
    if (name === 'sw.js') copyFileSync(join(web, name), join(root, name));
    else symlinkSync(join(web, name), join(root, name));
  }
  const port = Number(process.env.E2E_PORT || 4173) + 100;
  const serve = fileURLToPath(new URL('../../scripts/serve.mjs', import.meta.url));
  const server = spawn(process.execPath, [serve, '--port', String(port), '--root', root], { stdio: 'ignore' });
  const url = `http://127.0.0.1:${port}/`;
  await expect
    .poll(() =>
      fetch(url + 'version.json').then(
        r => r.ok,
        () => false,
      ),
    )
    .toBe(true);
  return {
    url,
    /** The site's sw.js changes, as when a new version goes live. */
    publishNewVersion: () => appendFileSync(join(root, 'sw.js'), '\n// a new version\n'),
    stop() {
      server.kill();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test.describe('with the offline helper, like a phone', () => {
  test.use({ serviceWorkers: 'allow' });

  test('Check for updates: newest version; then a new one on the site is offered, and Update switches to it', async ({
    page,
  }) => {
    const site = await startPrivateSite();
    try {
      await openApp(page, site.url + '?sw'); // the offline helper is off on this computer unless asked for
      await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
      const version = await stored(page, 'seenVersion');

      await tapAction(page, 'check-update');
      await expect(toastText(page)).toHaveText(`You have the newest version (v${version}).`);

      site.publishNewVersion();
      await tapAction(page, 'check-update');
      await expect(toastText(page)).toHaveText('Checking for updates…');
      await expect(toastText(page)).toHaveText('A new version of Hamba nami is ready.');
      const update = page.locator('#toast-btn');
      await expect(update).toHaveText('Update');

      const reloaded = page.waitForEvent('load');
      await update.click();
      await reloaded;
      await expect(page.locator('#near .li').first()).toBeVisible();
      await tapAction(page, 'check-update');
      await expect(toastText(page)).toHaveText(`You have the newest version (v${version}).`);
    } finally {
      site.stop();
    }
  });
});
