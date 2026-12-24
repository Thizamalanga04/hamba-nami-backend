// Prices (owner decision v0.17), like a shelf label: a taxi line shows its price only once the owner confirmed it with
// the association ("R 18"); until then "Price: coming soon". A trip shows "R 36 in all" only when every taxi in it has
// a confirmed price. GET /api/lines brings the confirmed prices only ({ fares: { lineId: cents } }); placeholders never
// reach the app. The local test server has no /api/: tests/e2e/fake-api.js answers like the real one.
import AxeBuilder from '@axe-core/playwright';
import { test, expect, view, openApp, TIME_WORDS } from './fixtures.js';
import { fakeApi } from './fake-api.js';

/** Chatsworth, where the trip to Warwick takes two taxis (change on Alamein Avenue). */
const CHATSWORTH = { latitude: -29.9119, longitude: 30.8829, accuracy: 20 };

const SOON = 'Price: coming soon';

async function toPreview(page, place = 'warwick') {
  await page.locator('#pill').click();
  await page.locator('#q').fill(place);
  await page.locator('#s-list .li').first().click();
  await expect(page.locator('#best')).toBeVisible();
}

/** The taxi lines of each taxi step of the chosen route (every line a rider could get into there), from the app. */
const taxiSteps = page =>
  page.evaluate(async () => {
    const { S } = await import('/js/app/state.js');
    return S.opts[S.sel].legs.filter(l => l.t === 'ride').map(l => (l.lines && l.lines.length ? l.lines : [l.line]));
  });

/** Plan the trip once with no prices, to learn its taxi lines; then give prices and load the app again. */
async function withPrices(page, fares, pricesFor) {
  await openApp(page);
  await toPreview(page);
  const steps = await taxiSteps(page);
  Object.assign(fares, pricesFor(steps));
  await page.goto('');
  await expect(page.locator('#near .li').first()).toBeVisible();
  await toPreview(page);
  return steps;
}

/** Start Go mode (no ride recording) and step to the first taxi step. */
async function goToTaxi(page) {
  await page.locator('#go').click();
  const notNow = page.getByRole('button', { name: 'Not now' });
  if (await notNow.isVisible().catch(() => false)) await notNow.click();
  await expect.poll(() => view(page)).toBe('ride');
  while (!(await page.locator('#instr-big').textContent()).startsWith('Taxi toward'))
    await page.locator('#next').click();
}

/** WCAG 2.2 AA findings (axe) and anything wider than the screen. */
async function accessibilityProblems(page) {
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  const found = result.violations.map(v => `${v.id}: ${v.nodes.map(n => n.target.join(' ')).join(', ')}`);
  const wide = await page.evaluate(() =>
    [document.documentElement, document.getElementById('sheet')]
      .filter(el => el.scrollWidth > el.clientWidth + 1)
      .map(el => `${el.id || el.tagName} is wider than the screen`),
  );
  return found.concat(wide);
}

/** Every line of each step gets this price. */
const priced = (steps, cents) => Object.fromEntries(steps.flatMap((lines, i) => lines.map(l => [l, cents[i]])));

test('a confirmed price shows on the route, in Go mode ("Pay R 18") and in Check routes; icon first', async ({
  page,
}) => {
  const fares = {};
  await fakeApi(page, { fares });
  const steps = await withPrices(page, fares, s => priced(s, [1800]));
  expect(steps).toHaveLength(1);
  const fare = page.locator('#fares li');
  await expect(fare).toHaveCount(1);
  await expect(fare).toHaveText('R 18');
  expect(await fare.evaluate(li => li.firstElementChild.tagName.toLowerCase())).toBe('svg'); // the coin, then words
  await expect(page.locator('#fares')).not.toContainText('in all'); // one taxi: its price is the trip's price
  await expect(page.locator('#best')).not.toContainText(TIME_WORDS);
  expect(await accessibilityProblems(page), 'preview').toEqual([]);

  await goToTaxi(page);
  await expect(page.locator('#instr-pay')).toHaveText('Pay R 18');
  await expect(page.locator('#sr-polite')).toContainText('Pay R 18.'); // said too, for screen readers
  expect(await accessibilityProblems(page), 'Go mode').toEqual([]);
  await page.locator('#end').click(); // still before the taxi: no rating card
  await expect.poll(() => view(page)).toBe('preview');

  await page.locator('#also [data-action=review-line]').click();
  await expect.poll(() => view(page)).toBe('review');
  await expect(page.locator('.rv-price')).toHaveText('R 18One rider, one way');
  expect(await accessibilityProblems(page), 'Check routes').toEqual([]);
});

test('a line with no confirmed price says "Price: coming soon" everywhere, never a number', async ({ page }) => {
  // what the server sends is only ever confirmed prices; anything else that is not a price in rand is not shown
  await fakeApi(page, { fares: {} });
  await openApp(page);
  await toPreview(page);
  const [lines] = await taxiSteps(page);
  await expect(page.locator('#fares li')).toHaveText([SOON]);
  await expect(page.locator('#fares')).not.toContainText(/R\s?\d/);
  await goToTaxi(page);
  await expect(page.locator('#instr-pay')).toHaveText(SOON);
  await page.locator('#end').click();
  await expect.poll(() => view(page)).toBe('preview');
  await page.locator(`#also [data-line="${lines[0]}"]`).click();
  await expect(page.locator('.rv-price')).toHaveText(SOON);
});

test('nothing that is not a confirmed price in rand ever shows', async ({ page }) => {
  const fares = {};
  await fakeApi(page, { fares });
  // 0, half a rand, a word, a fraction of a cent, a placeholder object, more than R 1 000: none is a price
  const odd = [0, 50, 'R18', 18.5, { cents: 1800, confirmed: false }, 100001];
  let k = 0;
  await withPrices(page, fares, s => Object.fromEntries(s.flat().map(l => [l, odd[k++ % odd.length]])));
  await expect(page.locator('#fares li')).toHaveText([SOON]);
  await expect(page.locator('#fares')).not.toContainText(/R\s?\d/);
});

test.describe('from Chatsworth (two taxis to Warwick)', () => {
  test.use({ geolocation: CHATSWORTH });

  test('"R 30.50 in all" only when every taxi has a confirmed price', async ({ page }) => {
    const fares = {};
    await fakeApi(page, { fares });
    const steps = await withPrices(page, fares, s => priced(s, [1800, 1250]));
    expect(steps).toHaveLength(2);
    await expect(page.locator('#fares li')).toHaveText(['Taxi 1 · R 18', 'Taxi 2 · R 12.50', 'R 30.50 in all']);
    expect(await accessibilityProblems(page), 'preview with a total').toEqual([]);

    // the second taxi's price is not confirmed any more: no total, and that taxi says so
    for (const l of steps[1]) delete fares[l];
    await page.goto('');
    await expect(page.locator('#near .li').first()).toBeVisible();
    await toPreview(page);
    await expect(page.locator('#fares li')).toHaveText(['Taxi 1 · R 18', `Taxi 2 · ${SOON}`]);
    await expect(page.locator('#fares')).not.toContainText('in all');
    await goToTaxi(page);
    await expect(page.locator('#instr-pay')).toHaveText('Pay R 18');
    await page.locator('#next').click(); // change taxi
    await page.locator('#next').click(); // the second taxi
    await expect(page.locator('#instr-big')).toHaveText(/^Taxi toward/);
    await expect(page.locator('#instr-pay')).toHaveText(SOON);
  });

  for (const size of [
    { width: 320, height: 640 },
    { width: 667, height: 375 },
  ]) {
    test(`the prices fit at ${size.width}x${size.height}: Go now still shows, nothing wider than the screen`, async ({
      page,
    }) => {
      await page.setViewportSize(size);
      const fares = {};
      await fakeApi(page, { fares });
      await withPrices(page, fares, s => priced(s, [1800, 1250]));
      await expect(page.locator('#fares li')).toHaveCount(3);
      await expect(page.locator('#go')).toBeInViewport({ ratio: 1 });
      for (const li of await page.locator('#fares li').all()) {
        const box = await li.boundingBox();
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(size.width);
      }
      expect(await accessibilityProblems(page), 'preview').toEqual([]);
      await goToTaxi(page);
      await expect(page.locator('#instr-pay')).toBeInViewport({ ratio: 1 });
      expect(await accessibilityProblems(page), 'Go mode').toEqual([]);
    });
  }
});
