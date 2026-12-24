// Bugs found in review, kept fixed. Each test replays the steps that once went wrong.
import { test, expect, view, openApp, WOODLANDS } from './fixtures.js';

const WARWICK = { name: 'Warwick', p: [31.0115, -29.8545], kind: 'place' };

/** What the app keeps on this phone under a key (every key starts with "hn-"). */
const stored = (page, key) => page.evaluate(k => JSON.parse(localStorage.getItem('hn-' + k) || 'null'), key);

async function toPreview(page) {
  await page.locator('#pill').click();
  await page.locator('#q').fill('warwick');
  await page.locator('#s-list .li').first().click();
  await expect(page.locator('#best')).toBeVisible();
}

/** The step Go mode shows (1, 2, …). */
const stepNumber = async page => Number((await page.locator('#nav-step').textContent()).match(/^Step (\d+)/)[1]);

/** Step forward in Go mode until a taxi step shows (waiting for each new step to be drawn). */
async function toTaxiStep(page) {
  await expect(page.locator('#nav-step')).toHaveText(/^Step \d+ of \d+$/);
  for (let i = 0; i < 8; i++) {
    if ((await page.locator('#instr-big').textContent()).startsWith('Taxi toward')) return;
    const n = await stepNumber(page);
    await page.locator('#next').click();
    await expect(page.locator('#nav-step')).toHaveText(new RegExp(`^Step ${n + 1} of`));
  }
  throw new Error('no taxi step');
}

test('a ride recording never holds where the ride started or ended, and survives closing the app', async ({
  page,
  context,
}) => {
  await page.addInitScript(() => localStorage.setItem('hn-rec', 'true')); // said yes to recording before
  await openApp(page);
  await toPreview(page);
  await page.locator('#go').click();
  await expect.poll(() => view(page)).toBe('ride');
  await toTaxiStep(page);
  await expect(page.locator('#recdot')).toBeVisible();

  // ride north, a fix every 30 m, until the app has stored the ride so far (at least 1.2 km; a busy test machine can
  // drop some fixes, so keep going a little further if it needs more)
  const at = m => ({ latitude: WOODLANDS.latitude + m / 110540, longitude: WOODLANDS.longitude, accuracy: 10 });
  const pointsStored = async () => (await stored(page, 'lastRide'))?.pts.length || 0;
  let end = 0;
  for (let m = 0; m <= 3000; m += 30) {
    await context.setGeolocation(at(m));
    await page.waitForTimeout(250); // phones send about one a second; much faster and Chromium drops some
    end = m;
    if (m === 600) {
      await page.locator('#report').click();
      await page.locator('#reports [data-kind=queue]').click(); // mid-ride: kept, on the track
    }
    if (m >= 1200 && (await pointsStored()) > 10) break;
  }
  // stored while riding, already trimmed: closing the browser now would not lose it
  expect(await pointsStored()).toBeGreaterThan(10);

  // finish, and say the route was wrong, standing at the end of the ride
  while ((await page.locator('#next').getAttribute('aria-label')) !== 'Finish') {
    const n = await stepNumber(page);
    await page.locator('#next').click();
    await expect(page.locator('#nav-step')).toHaveText(new RegExp(`^Step ${n + 1} of`));
  }
  await page.locator('#next').click();
  await page.locator('#rate-sign-0-0').click(); // several lines pass toward town: the sign of the one ridden
  await page.locator('#rate-bad-0').click(); // How was the route? Bad
  await page.locator('#rate-skip').click();
  await page.getByRole('button', { name: 'Not now' }).click(); // do not send it now
  await expect.poll(() => view(page)).toBe('preview');

  const ride = await stored(page, 'lastRide');
  expect(ride.wrong).toBe(true);
  expect(ride.reports.map(r => r.kind)).toEqual(['queue']);
  const metresFrom = (p, m) => Math.hypot((p[1] - at(m).latitude) * 110540, (p[0] - at(m).longitude) * 96440);
  for (const p of [...ride.pts, ...ride.reports.map(r => r.p)]) {
    expect(metresFrom(p, 0)).toBeGreaterThan(190); // the start is cut off
    expect(metresFrom(p, end)).toBeGreaterThan(190); // and the end (where the rider was when saying "wrong")
  }
  for (const r of ride.reports) expect(ride.pts.some(q => q[0] === r.p[0] && q[1] === r.p[1])).toBe(true);
});

test('search says when the place list cannot load, and does not keep trying in a loop', async ({ page, problems }) => {
  let asked = 0;
  await page.route('**/data/places.json', route => {
    asked++;
    return route.abort('aborted');
  });
  await openApp(page);
  // the app also tries once by itself, 2.5 s after it starts (TIMING.searchPreloadMs): let that pass first
  await expect.poll(() => asked, { timeout: 6000 }).toBe(1);
  await page.locator('#pill').click();
  await page.locator('#q').fill('warw');
  await expect(page.locator('#s-list')).toContainText('Could not load the place list');
  const before = asked;
  await page.waitForTimeout(1500);
  expect(asked).toBe(before); // nothing more while you wait
  await page.locator('#q').fill('warwi'); // typing again tries again, once
  await expect.poll(() => asked).toBe(before + 1);
  await expect(page.locator('#s-list')).toContainText('Could not load the place list');
  await page.waitForTimeout(1000);
  expect(asked).toBe(before + 1);
  problems.splice(0); // the failed loads above are the point of this test
});

test('a saved place tapped before the taxi lines arrive shows "finding the way", never "no route"', async ({
  page,
}) => {
  await page.addInitScript(w => localStorage.setItem('hn-saved', JSON.stringify({ work: w })), WARWICK);
  await page.route('**/data/network.json', async route => {
    await new Promise(r => setTimeout(r, 2500));
    return route.continue();
  });
  await page.goto('');
  await page.locator('[data-key=work]').click();
  await expect.poll(() => view(page)).toBe('preview');
  await expect(page.locator('#noroute')).not.toContainText('No taxi route');
  await expect(page.locator('#noroute .planning')).toBeVisible();
  await expect(page.locator('#best')).toBeVisible({ timeout: 15_000 });
});

test('in Go mode the buttons and the recording sign sit below the instruction card, which is never cut short', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem('hn-rec', 'true'));
  await openApp(page);
  await toPreview(page);
  await page.locator('#go').click();
  await toTaxiStep(page);
  const card = await page.locator('#instr').boundingBox();
  for (const id of ['#fabs', '#recdot']) {
    await expect(page.locator(id)).toBeVisible();
    expect((await page.locator(id).boundingBox()).y, id).toBeGreaterThanOrEqual(card.y + card.height);
  }
  for (const id of ['#instr-big', '#instr-sub']) {
    const cut = await page.locator(id).evaluate(el => el.scrollHeight > el.clientHeight + 1);
    expect(cut, `${id} is cut short`).toBe(false);
  }
});

test('the panel folds down and opens again from its handle', async ({ page }) => {
  await openApp(page);
  await toPreview(page);
  const height = () => page.locator('#sheet').evaluate(el => el.getBoundingClientRect().height);
  const open = await height();
  await page.locator('#grip').click();
  await expect(page.locator('#grip')).toHaveAttribute('aria-expanded', 'false');
  await expect.poll(height).toBeLessThan(open - 40);
  await expect.poll(height).toBeLessThanOrEqual(844 * 0.34 + 1);
  await page.locator('#grip').click();
  await expect(page.locator('#grip')).toHaveAttribute('aria-expanded', 'true');
  await expect.poll(height).toBeGreaterThan(open - 2);
});

test.describe('without location', () => {
  test.use({ permissions: [] });

  test('Go mode still offers to show the whole step', async ({ page }) => {
    await page.goto('');
    await page.locator('#pill').click();
    await page.locator('#q').fill('warwick');
    await page.locator('#s-list .li').first().click();
    await page.locator('[data-action=search-from]').first().click();
    await page.locator('#q').fill('woodlands');
    await page.locator('#s-list .li').first().click();
    await expect(page.locator('#best')).toBeVisible();
    await page.locator('#go').click();
    await expect.poll(() => view(page)).toBe('ride');
    await expect(page.locator('#recenter')).toBeVisible();
    await page.locator('#recenter').click();
    await expect(page.locator('#recenter')).toBeVisible();
  });
});
