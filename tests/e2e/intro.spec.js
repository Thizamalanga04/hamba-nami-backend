// The first-run intro: a yellow screen with Hamba nami in the middle, Log in or Continue as guest, the page that
// lets the app use its features, then the app. Only a first visit sees it.
import AxeBuilder from '@axe-core/playwright';
import { test, expect } from './fixtures.js';

test.use({ freshVisitor: true });

// The live site's answer for a guest (the local test server has no /api/).
test.beforeEach(async ({ page }) => {
  await page.route('**/api/me', route => route.fulfill({ json: { me: null } }));
});

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/** axe findings as short lines, so a failure says what and where. */
async function axe(page) {
  const result = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  return result.violations.map(v => `${v.id}: ${v.nodes.map(n => n.target.join(' ')).join(', ')}`);
}

const title = page => page.locator('#intro-title');
/** The app's own parts behind the intro, which must be unreachable while it shows. */
const BEHIND = ['sheet', 'fabs', 'map', 'top'];
const inert = (page, id) => page.locator(`#${id}`).evaluate(el => el.inert);

test('a first visit: yellow intro, continue as guest, the access page, Start, then home on "Where to?"', async ({
  page,
}) => {
  await page.goto('');
  await expect(title(page)).toHaveText('Hamba nami');
  // the buttons come after the name has risen into place
  expect(await page.locator('#intro-act').evaluate(el => el.hidden)).toBe(true);
  await expect(page.locator('#intro')).toHaveCSS('background-color', 'rgb(255, 206, 0)');
  await expect(page.locator('#intro')).toContainText('Find your taxi without asking anyone.');
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#ffce00');
  await expect(title(page)).toBeFocused();
  for (const id of BEHIND) expect(await inert(page, id), id).toBe(true);

  const guest = page.getByRole('button', { name: 'Continue as guest' });
  await expect(page.getByRole('button', { name: 'Log in' })).toBeVisible();
  await expect(guest).toBeVisible();
  expect(await axe(page), 'first step').toEqual([]);

  await page.keyboard.press('Escape'); // does nothing harmful
  await expect(title(page)).toHaveText('Hamba nami');

  await guest.click();
  await expect(title(page)).toHaveText('Let Hamba nami help you');
  await expect(title(page)).toBeFocused();
  // location was allowed on an earlier visit (the test browser allows it): nothing is asked, it says so
  await expect(page.locator('#intro-loc')).toHaveText('Allowed');
  await expect(page.getByRole('button', { name: 'Install the app' })).toBeVisible();
  await expect(page.getByRole('switch', { name: 'Back up my trips' })).toHaveCount(0); // a guest has no backup
  expect(await axe(page), 'access step').toEqual([]);

  // the phone's Back button moves between the steps
  await page.goBack();
  await expect(title(page)).toHaveText('Hamba nami');
  await page.goForward();
  await expect(title(page)).toHaveText('Let Hamba nami help you');

  const recording = page.getByRole('switch', { name: 'Ride recording' });
  await expect(recording).toHaveAttribute('aria-checked', 'false');
  await recording.click();
  await expect(recording).toHaveAttribute('aria-checked', 'true');
  await expect(recording).toBeFocused();
  await expect(page.locator('#intro-msg')).toHaveText('Ride recording is on.');
  expect(await page.evaluate(() => localStorage.getItem('hn-rec'))).toBe('true'); // the same setting as before

  await page.getByRole('button', { name: 'Start' }).click();
  await expect(page.locator('#intro')).toBeHidden();
  await expect(page.locator('#pill')).toBeFocused();
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#0b0e12');
  for (const id of BEHIND) expect(await inert(page, id), id).toBe(false);
  await expect(page.locator('#near .li').first()).toBeVisible(); // the taxi lines loaded behind the intro
  // the intro's Back-button entries are gone: Back on home leaves the app, as always
  await expect
    .poll(() => page.evaluate(() => history.length > 0 && !(history.state && history.state.intro)))
    .toBe(true);

  await page.reload();
  await expect(page.locator('#near .li').first()).toBeVisible();
  await expect(page.locator('#intro')).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.classList.contains('intro'))).toBe(false);
});

test.describe('with reduced motion', () => {
  test.use({ reducedMotion: 'reduce' });

  test('the buttons are there at once and nothing moves', async ({ page }) => {
    await page.goto('');
    await expect(title(page)).toHaveText('Hamba nami');
    expect(await page.locator('#intro-act').evaluate(el => el.hidden)).toBe(false);
    expect(await page.locator('.intro-mark').evaluate(el => getComputedStyle(el).animationName)).toBe('none');
  });
});

test.describe('location not allowed yet', () => {
  test.use({ permissions: [] });

  test('location is asked for only after tapping Allow', async ({ page, context }) => {
    await page.addInitScript(() => {
      const geo = navigator.geolocation;
      const watch = geo.watchPosition.bind(geo);
      window.__asked = 0;
      geo.watchPosition = (...args) => {
        window.__asked++;
        return watch(...args);
      };
    });
    await page.goto('');
    await page.getByRole('button', { name: 'Continue as guest' }).click();
    const allow = page.getByRole('button', { name: 'Allow location' });
    await expect(allow).toBeVisible();
    expect(await page.evaluate(() => window.__asked)).toBe(0);

    await context.grantPermissions(['geolocation']); // the rider says yes to the browser's question
    await allow.click();
    await expect(page.locator('#intro-loc')).toHaveText('Allowed');
    await expect(page.locator('#intro-loc')).toBeFocused(); // keyboard focus is not lost when the button goes
    expect(await page.evaluate(() => window.__asked)).toBe(1);
  });
});

test('the log-in step checks the nickname, and Back returns to the first step', async ({ page }) => {
  await page.goto('');
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(title(page)).toHaveText('Log in or create an account');
  await expect(title(page)).toBeFocused();
  await expect(page.getByRole('button', { name: 'Log in with your passkey' })).toBeVisible();
  await expect(page.locator('#intro')).toContainText('No password, no e-mail, no phone number.');
  // backing up is the rider's choice: off until they tick it, and it says what it sends
  await expect(page.getByRole('checkbox', { name: 'Back up my trips and Home/Work' })).not.toBeChecked();

  const name = page.getByLabel('Nickname');
  await name.fill('082 123 4567'); // a phone number is never a nickname
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.locator('#intro-name-err')).toHaveText(
    'Use a nickname without numbers, links or e-mail addresses.',
  );
  await expect(name).toHaveAttribute('aria-invalid', 'true');
  await expect(name).toBeFocused();
  expect(await axe(page), 'log-in step').toEqual([]);

  await page.getByRole('button', { name: 'Back' }).click();
  await expect(title(page)).toHaveText('Hamba nami');
  await expect(page.getByRole('button', { name: 'Continue as guest' })).toBeVisible();
});

test('without passkeys the log-in step says so plainly and offers to continue as a guest', async ({ page }) => {
  await page.addInitScript(() => {
    delete window.PublicKeyCredential;
  });
  await page.goto('');
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.locator('#intro')).toContainText('This browser cannot use passkeys');
  await expect(page.getByRole('button', { name: 'Log in with your passkey' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Continue as guest' }).click();
  await expect(title(page)).toHaveText('Let Hamba nami help you');
});
