// Accessibility and layout on every rider screen: WCAG 2.2 AA rules checked by axe, and nothing wider than the phone.
import AxeBuilder from '@axe-core/playwright';
import { test, expect, view, openApp } from './fixtures.js';

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/** axe findings as short lines, so a failure says what and where. */
async function axe(page) {
  const result = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  return result.violations.map(v => `${v.id}: ${v.nodes.map(n => n.target.join(' ')).join(', ')}`);
}

/** Nothing on the page, or inside the panel, is wider than the screen. */
async function sideways(page) {
  return page.evaluate(() => {
    const wide = [document.documentElement, document.getElementById('sheet')].filter(
      el => el && el.scrollWidth > el.clientWidth + 1,
    );
    return wide.map(el => `${el.id || el.tagName}: ${el.scrollWidth} > ${el.clientWidth}`);
  });
}

async function toPreview(page, place = 'warwick') {
  await page.locator('#pill').click();
  await page.locator('#q').fill(place);
  await page.locator('#s-list .li').first().click();
  await expect(page.locator('#best')).toBeVisible();
}

for (const width of [320, 390]) {
  test.describe(`${width} px wide phone`, () => {
    test.use({ viewport: { width, height: width === 320 ? 568 : 844 } });

    test('home, search, route preview, Go mode and About pass axe and fit the screen', async ({ page }) => {
      await openApp(page);
      expect(await axe(page), 'home').toEqual([]);
      expect(await sideways(page), 'home').toEqual([]);

      await page.locator('#pill').click();
      await page.locator('#q').fill('warwick');
      await expect(page.locator('#s-list .li').first()).toBeVisible();
      expect(await axe(page), 'search').toEqual([]);
      await page.locator('#s-list .li').first().click();

      await expect(page.locator('#best')).toBeVisible();
      expect(await view(page)).toBe('preview');
      expect(await axe(page), 'preview').toEqual([]);
      expect(await sideways(page), 'preview').toEqual([]);

      await page.locator('#go').click();
      await page.getByRole('button', { name: 'Not now' }).click();
      await expect.poll(() => view(page)).toBe('ride');
      expect(await axe(page), 'ride').toEqual([]);
      expect(await sideways(page), 'ride').toEqual([]);
      await page.locator('#end').click();
      await expect.poll(() => view(page)).toBe('preview');

      await page.keyboard.press('Escape');
      await expect.poll(() => view(page)).toBe('home');
      await page.locator('#menuBtn').click();
      await page.getByRole('button', { name: 'About & privacy' }).click(); // About is in the menu
      await expect(page.locator('#dialog')).toBeVisible();
      expect(await axe(page), 'about').toEqual([]);
    });
  });
}

test('keyboard: focus moves to each new screen and comes back on Back', async ({ page }) => {
  await openApp(page);
  await page.locator('#pill').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#q')).toBeFocused();
  await page.keyboard.type('warwick');
  await expect(page.locator('#s-list .li').first()).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('#search .li').first()).toBeFocused();
  await page.keyboard.press('Escape'); // focus is on a row, not in the box: Escape goes back
  await expect.poll(() => view(page)).toBe('home');
  await expect(page.locator('#pill')).toBeFocused();
});

test('the search screen hides the page behind it from screen readers and the Tab key', async ({ page }) => {
  await openApp(page);
  await page.locator('#pill').click();
  for (const id of ['sheet', 'map', 'fabs']) {
    expect(await page.locator(`#${id}`).evaluate(el => el.inert), id).toBe(true);
  }
  await page.goBack();
  await expect.poll(() => view(page)).toBe('home');
  expect(await page.locator('#sheet').evaluate(el => el.inert)).toBe(false);
});

test('route options are real buttons that say which one is chosen', async ({ page }) => {
  await openApp(page);
  await toPreview(page, 'chatsworth'); // three ways to go from Woodlands
  const alts = page.locator('#alts .alt');
  test.skip((await alts.count()) < 2, 'this trip has one way to go');
  await expect(alts.first()).toHaveAttribute('aria-pressed', 'true');
  await alts.nth(1).focus();
  await page.keyboard.press('Enter');
  await expect(alts.nth(1)).toHaveAttribute('aria-pressed', 'true');
  await expect(alts.first()).toHaveAttribute('aria-pressed', 'false');
  await expect(alts.nth(1)).toBeFocused(); // the list is not rebuilt, so the keyboard stays where it was
  await expect(page.locator('#sr-polite')).toContainText('Route 2 of');
});

test('map markers are hidden from screen readers (the panel says the same in words)', async ({ page }) => {
  await openApp(page);
  await toPreview(page);
  const exposed = await page.evaluate(() =>
    [...document.querySelectorAll('.maplibregl-marker')]
      .filter(m => m.getAttribute('aria-hidden') !== 'true' || m.tabIndex >= 0)
      .map(m => m.className),
  );
  expect(exposed).toEqual([]);
});

// ---------- the owner page (owner.spec.js checks it with owner access; this is what anyone opening it sees) ----------

for (const width of [320, 390, 1280]) {
  test(`owner page at ${width}px: WCAG 2.2 AA, nothing wider than the screen, the menu on the left`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: width < 900 ? 740 : 800 });
    // no owner access: the page is locked, and the owner-key card comes first in each view
    await page.route('**/api/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/me') return route.fulfill({ json: { me: null } });
      if (path === '/api/lines') return route.fulfill({ json: { lines: [], reviews: {} } });
      return route.fulfill({ status: 401, json: { error: 'That owner key is not right.' } });
    });
    for (const where of ['overview', 'coverage', 'scan', 'routes', 'prices', 'reviews', 'feedback', 'access']) {
      await page.goto(`owner#${where}`);
      await expect(page.locator(`#v-${where}`)).toBeVisible();
      await expect(page.locator('#accessCard')).toBeVisible();
      expect(await axe(page), where).toEqual([]);
      expect(await sideways(page), where).toEqual([]);
    }
    const menu = width < 900 ? page.locator('#menuBtn') : page.locator('#rail');
    await expect(menu).toBeVisible();
    expect((await menu.boundingBox()).x).toBeLessThan(24);
    if (width < 900) {
      await menu.click();
      await expect(page.locator('#drawer')).toBeVisible();
      expect(await axe(page), 'menu').toEqual([]);
    }
  });
}
