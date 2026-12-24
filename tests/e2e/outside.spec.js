// Searching from outside the area Hamba nami knows: the place list says it holds Durban south only, and a trip asks
// where the rider starts without telling them to turn on location (it is on: they are just elsewhere).
import AxeBuilder from '@axe-core/playwright';
import { test, expect, view, TIME_WORDS } from './fixtures.js';

/** Johannesburg CBD: in South Africa, far outside the area Hamba nami covers. */
const JOBURG = { latitude: -26.2041, longitude: 28.0473, accuracy: 20 };
const AREA = 'Places in Durban south only for now.';
const OUTSIDE = 'You are outside the area Hamba nami knows. Pick where you start on the map, or search a start place.';

test('the search list always says it holds Durban south places only, icon first', async ({ page }) => {
  await page.goto('');
  await expect(page.locator('#near .li').first()).toBeVisible();
  await page.locator('#pill').click();
  await expect(page.locator('#s-area')).toHaveCount(0); // no words typed yet: no list
  await page.locator('#q').fill('warwick');
  await expect(page.locator('#s-list .li').first()).toBeVisible();
  await expect(page.locator('#s-area')).toHaveText(AREA);
  expect(await page.locator('#s-area').evaluate(p => p.firstElementChild.tagName.toLowerCase())).toBe('svg');
  // above the places, and not a row you can choose
  expect(await page.locator('#s-list > *').first().getAttribute('id')).toBe('s-area');
  await page.locator('#q').fill('zzqqxx');
  await expect(page.locator('#s-list')).toContainText('Nothing found');
  await expect(page.locator('#s-area')).toHaveText(AREA);
});

test.describe('in Johannesburg', () => {
  test.use({ geolocation: JOBURG });

  test('Soweto: the list says Durban south only; choosing a place asks for the start without "turn on location"', async ({
    page,
  }) => {
    await page.goto('');
    await expect(page.locator('#near .li').first()).toBeVisible();
    await expect(page.locator('#locCard')).toBeVisible();
    await page.locator('#pill').click();
    await page.locator('#q').fill('Soweto');
    await expect(page.locator('#s-area')).toHaveText(AREA);
    const first = page.locator('#s-list .li').first();
    if (await first.count()) await first.click();
    else {
      await page.locator('#q').fill('warwick'); // nothing called that here: choose a Durban place instead
      await page.locator('#s-list .li').first().click();
    }
    await expect.poll(() => view(page)).toBe('preview');
    const card = page.locator('#noroute');
    await expect(card).toContainText('Where are you starting?');
    await expect(card).toContainText(OUTSIDE);
    await expect(card).not.toContainText(/turn on location/i);
    await expect(card).not.toContainText(TIME_WORDS);
    // icons before words on both choices
    for (const id of ['#nrPick', '#nrSearch'])
      expect(await page.locator(id).evaluate(b => b.firstElementChild.tagName.toLowerCase())).toBe('svg');
    await expect(page.locator('#nrPick')).toHaveText('Choose on map');
    await expect(page.locator('#nrSearch')).toHaveText('Search start');
    const axe = await new AxeBuilder({ page })
      .include('#noroute')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(axe.violations.map(v => v.id)).toEqual([]);

    // Choose on map opens the map to pick the start
    await page.locator('#nrPick').click();
    await expect.poll(() => view(page)).toBe('pick');
    await page.goBack();
    await expect.poll(() => view(page)).toBe('preview');

    // or search a start place: the trip plans from there
    await page.locator('#nrSearch').click();
    await page.locator('#q').fill('woodlands');
    await page.locator('#s-list .li').first().click();
    await expect(page.locator('#best')).toBeVisible();
  });
});
