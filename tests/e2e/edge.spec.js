// Harder conditions: no GPS, outside the area, no signal, a small phone, a desktop screen.
import { test, expect, view } from './fixtures.js';

test.describe('without location', () => {
  test.use({ permissions: [], geolocation: undefined });

  test('asks to turn on location and still lists the mapped routes', async ({ page }) => {
    await page.goto('');
    await expect(page.locator('#locCard')).toContainText('Find taxis near you');
    await expect(page.locator('#nearCap')).toHaveText('Taxi routes mapped so far');
    await expect(page.locator('#near .li').first()).toBeVisible();
    // a line and the one back the other way are one row, each saying how sure it is
    const rows = await page.locator('#near .li b').allTextContents();
    const pairs = rows.map(r => r.split(' ↔ ').sort().join('|'));
    expect(new Set(pairs).size).toBe(rows.length);
    await expect(page.locator('#near .li .tagx')).toHaveCount(rows.length);
  });

  test('a trip still plans once you search where you start', async ({ page }) => {
    await page.goto('');
    await page.locator('#pill').click();
    await page.locator('#q').fill('warwick');
    await page.locator('#s-list .li').first().click();
    await expect(page.locator('#noroute')).toContainText('Where are you starting?');
    await page.locator('#nrSearch').click();
    await page.locator('#q').fill('woodlands');
    await page.locator('#s-list .li').first().click();
    await expect(page.locator('#best')).toBeVisible();
  });
});

test.describe('outside Durban south', () => {
  test.use({ geolocation: { latitude: -26.2041, longitude: 28.0473, accuracy: 20 } });

  test('says the area is not covered yet', async ({ page }) => {
    await page.goto('');
    await expect(page.locator('#locCard')).toContainText('You are outside Durban south');
  });
});

test.describe('small phone', () => {
  test.use({ viewport: { width: 320, height: 568 } });

  test('the route preview fits and the Go button is reachable', async ({ page }) => {
    await page.goto('');
    await page.locator('#pill').click();
    await page.locator('#q').fill('warwick');
    await page.locator('#s-list .li').first().click();
    await expect(page.locator('#go')).toBeInViewport();
  });
});

test.describe('desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false });

  test('the panel sits beside the map', async ({ page }) => {
    await page.goto('');
    await expect(page.locator('#near .li').first()).toBeVisible();
    const box = await page.locator('#sheet').boundingBox();
    expect(box && box.width).toBeLessThan(500);
    expect(await view(page)).toBe('home');
  });
});

test.describe('offline', () => {
  test.use({ serviceWorkers: 'allow' });

  test('opens again with no signal after one visit', async ({ page, context, problems }) => {
    await page.goto('?sw'); // the offline helper is off on this computer unless asked for
    await expect(page.locator('#near .li').first()).toBeVisible();
    await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.ready;
      return reg.active && reg.active.state;
    });
    await page.reload();
    await expect(page.locator('#near .li').first()).toBeVisible();
    await context.setOffline(true);
    await page.reload();
    await expect(page.locator('#near .li').first()).toBeVisible();
    await context.setOffline(false);
    // with no signal the browser reports the requests it could not make; that is the point of this test
    const offline = /ERR_INTERNET_DISCONNECTED|ERR_FAILED/;
    for (let i = problems.length - 1; i >= 0; i--) if (offline.test(problems[i])) problems.splice(i, 1);
  });
});
