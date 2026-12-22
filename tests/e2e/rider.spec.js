// The rider's journeys through the app, as a commuter in Woodlands with GPS on.
import { test, expect, view, openApp, TIME_WORDS } from './fixtures.js';

async function searchAndPick(page, text) {
  await page.locator('#q').fill(text);
  const first = page.locator('#s-list .li').first();
  await expect(first).toBeVisible();
  await first.click();
}

test('home shows the taxis you can walk to, marked as estimated', async ({ page }) => {
  await openApp(page);
  expect(await view(page)).toBe('home');
  await expect(page.locator('#nearCap')).toHaveText('Taxis near you');
  await expect(page.locator('#near .li').first()).toContainText('Toward');
  await expect(page.locator('#near .tagx').first()).toHaveText('EST.');
  await expect(page.locator('body')).not.toContainText(TIME_WORDS);
});

test('search a destination, compare routes, and pick another one', async ({ page }) => {
  await openApp(page);
  await page.locator('#pill').click();
  expect(await view(page)).toBe('search');
  await expect(page.locator('#q')).toBeFocused();
  await searchAndPick(page, 'warwick');
  expect(await view(page)).toBe('preview');
  await expect(page.locator('#toName')).toContainText(/Warwick/i);
  await expect(page.locator('#best')).toBeVisible();
  await expect(page.locator('#tag .est')).toHaveText('ESTIMATED');
  await expect(page.locator('#via')).toContainText('Stand on');
  const alts = page.locator('#alts .alt');
  if ((await alts.count()) > 1) {
    await alts.nth(1).click();
    await expect(page.locator('#alts .alt').nth(1)).toHaveClass(/sel/);
  }
  await expect(page.locator('body')).not.toContainText(TIME_WORDS);
});

test('change what to show first, and swap start and destination', async ({ page }) => {
  await openApp(page);
  await page.locator('#pill').click();
  await searchAndPick(page, 'chatsworth centre');
  await expect(page.locator('#best')).toBeVisible();
  await page.locator('#pref').selectOption('walk');
  await expect(page.locator('#tag')).toContainText('Least walking');
  await page.locator('#swap').click();
  await expect(page.locator('#fromName')).toContainText(/Chatsworth/i);
  await expect(page.locator('#toName')).toHaveText('Where I am now');
});

test('back and Escape walk back through the screens', async ({ page }) => {
  await openApp(page);
  await page.locator('#pill').click();
  await page.goBack();
  await expect.poll(() => view(page)).toBe('home');
  await page.locator('#pill').click();
  await searchAndPick(page, 'warwick');
  await expect.poll(() => view(page)).toBe('preview');
  await page.keyboard.press('Escape');
  await expect.poll(() => view(page)).toBe('home');
});

test('choose the destination on the map', async ({ page }) => {
  await openApp(page);
  await page.locator('#chips [data-action=pick-map]').click();
  await expect.poll(() => view(page)).toBe('pick');
  await expect(page.locator('#pickYes')).toHaveText('Set destination');
  await page.locator('#pickYes').click();
  await expect.poll(() => view(page)).toBe('preview');
});

test('save Work, then the home screen offers the trip to work', async ({ page }) => {
  await openApp(page);
  await page.locator('#chips [data-key=work]').click();
  await searchAndPick(page, 'warwick');
  await expect.poll(() => view(page)).toBe('home');
  await expect(page.locator('#suggest')).toBeVisible();
  await expect(page.locator('#chips')).toContainText('Work');
  await page.locator('#sg-go').click();
  await expect.poll(() => view(page)).toBe('preview');
  await expect(page.locator('#toName')).toContainText(/Warwick/i);
});

test('Go mode: asks before recording, steps through the trip, and ends it', async ({ page }) => {
  await openApp(page);
  await page.locator('#pill').click();
  await searchAndPick(page, 'warwick');
  await page.locator('#go').click();
  await expect(page.locator('#dlg-title')).toHaveText('Help map taxi routes?');
  await page.getByRole('button', { name: 'Not now' }).click();
  await expect.poll(() => view(page)).toBe('ride');
  await expect(page.locator('#instr-big')).not.toBeEmpty();
  await expect(page.locator('#nav-step')).toHaveText(/^Step 1 of \d+$/);
  // every taxi step says the line is an estimate (owner rule)
  const steps = Number((await page.locator('#nav-step').textContent()).match(/of (\d+)/)[1]);
  let sawTaxi = false;
  for (let i = 1; i < steps; i++) {
    if ((await page.locator('#instr-big').textContent()).startsWith('Taxi toward')) {
      await expect(page.locator('#instr-est')).toBeVisible();
      sawTaxi = true;
      break;
    }
    await page.locator('#next').click();
    await expect(page.locator('#nav-step')).toHaveText(new RegExp(`^Step ${i + 1} of`));
  }
  expect(sawTaxi).toBe(true);
  await page.locator('#report').click();
  await expect(page.locator('#reports')).toBeVisible();
  await page.locator('#reports [data-kind=queue]').click();
  await expect(page.locator('#toast')).toContainText('Thanks');
  await page.locator('#end').click();
  await expect.poll(() => view(page)).toBe('preview');
  await expect(page.locator('body')).not.toContainText(TIME_WORDS);
});

test('About explains how sure each route is and shows the version', async ({ page }) => {
  await openApp(page);
  await page.locator('#menuBtn').click();
  await page.getByRole('button', { name: 'About & privacy' }).click(); // About is in the menu
  await expect(page.locator('#dlg-title')).toHaveText('About Hamba nami');
  for (const words of ['ESTIMATED', 'CONFIRMED BY RIDERS', 'FROM A TAXI PERMIT', 'CHECK']) {
    await expect(page.locator('#dlg-body .sure-key')).toContainText(words);
  }
  await expect(page.locator('#ver')).toHaveText(/^\d+\.\d+\.\d+$/);
  await page.keyboard.press('Escape');
  await expect(page.locator('#dialog')).toBeHidden();
});
