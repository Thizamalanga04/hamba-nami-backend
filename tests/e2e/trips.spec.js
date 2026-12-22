// Your trips: the Save star, trips that repeat on different days, the list of your trips (plan, rename, delete) and
// the backup to the rider's account. The phone's clock is set with page.clock to move from one day to the next.
import AxeBuilder from '@axe-core/playwright';
import { tripId } from '../../web/js/app/trips.js';
import { test, expect, view, openApp, TIME_WORDS, WOODLANDS } from './fixtures.js';

test.use({ timezoneId: 'Africa/Johannesburg' });

const MONDAY = new Date('2026-12-21T07:10:00+02:00');
const TUESDAY = new Date('2026-12-22T07:05:00+02:00');

const ME = { name: 'Thandi', since: '2026-12', role: 'rider', backup: true, votes: 0, agreed: 0, level: 'new' };
const WARWICK = { name: 'Warwick Junction', p: [31.0136, -29.8588], kind: 'rank' };
const CHATSWORTH = { name: 'Chatsworth Centre', p: [30.9, -29.9], kind: 'shop' };
const WORK = { name: 'Durban CBD', p: [31.03, -29.857], kind: 'suburb' };
const trip = (id, to, more = {}) => ({ id, from: null, to, saved: true, n: 0, d: 0, last: 0, ...more });

/** A guest (unless a test signs in), who said "Not now" to ride recording before: Go now goes straight to Go mode. */
test.beforeEach(async ({ page }) => {
  await page.route('**/api/me', route => route.fulfill({ json: { me: null } }));
  await page.addInitScript(() => localStorage.setItem('hn-rec', 'false'));
});

/** Put trips (and their start hours) on the phone before the app starts. */
async function seed(page, trips, times = {}) {
  await page.addInitScript(
    ([t, h]) => {
      localStorage.setItem('hn-trips', JSON.stringify(t));
      localStorage.setItem('hn-tripTimes', JSON.stringify(h));
    },
    [trips, times],
  );
}

async function toPreview(page, place = 'warwick') {
  await page.locator('#pill').click();
  await page.locator('#q').fill(place);
  await page.locator('#s-list .li').first().click();
  await expect(page.locator('#best')).toBeVisible();
}

/** Go now, then end the trip and go back home. */
async function rideThere(page) {
  await page.locator('#go').click();
  await expect.poll(() => view(page)).toBe('ride');
  await page.locator('#end').click();
  await expect.poll(() => view(page)).toBe('preview');
  await page.keyboard.press('Escape');
  await expect.poll(() => view(page)).toBe('home');
}

const tripChips = page => page.locator('#trips [data-action=trip]');

test('a trip taken on two different days comes back by itself, and one tap plans it', async ({ page }) => {
  await page.clock.setFixedTime(MONDAY);
  await openApp(page);
  await expect(page.locator('#trips')).toBeHidden();
  await toPreview(page);
  await rideThere(page);
  await toPreview(page); // the same day again: still one day
  await rideThere(page);
  await expect(page.locator('#trips')).toBeHidden();

  await page.clock.setFixedTime(TUESDAY);
  await openApp(page);
  await toPreview(page);
  await rideThere(page);
  await expect(tripChips(page)).toHaveCount(1);
  await expect(tripChips(page)).toContainText('Warwick');
  await expect(tripChips(page).locator('use')).toHaveAttribute('href', '#i-hist');
  // the usual trip at about this time of day, from about here
  await expect(page.locator('#suggest')).toBeVisible();
  await expect(page.locator('#suggest .card-title')).toHaveText(/^Going to Warwick/);
  await expect(page.locator('body')).not.toContainText(TIME_WORDS);

  await tripChips(page).click();
  await expect.poll(() => view(page)).toBe('preview');
  await expect(page.locator('#toName')).toContainText('Warwick');
  await expect(page.locator('#fromName')).toHaveText('Your location');
  await expect(page.locator('#best')).toBeVisible();
});

test('the usual trip about now: "Take a taxi" plans it, "No" puts the card away', async ({ page }) => {
  const id = tripId({ from: null, to: WARWICK, here: [WOODLANDS.longitude, WOODLANDS.latitude] });
  const hours = new Array(24).fill(0);
  hours[7] = 2; // started at about this time on two days
  await seed(page, [trip(id, WARWICK, { saved: false, n: 2, d: 2, last: 20808 })], { [id]: hours });
  await page.clock.setFixedTime(TUESDAY);
  await openApp(page);
  const card = page.locator('#suggest');
  await expect(card).toBeVisible();
  await expect(card.locator('.card-title')).toHaveText('Going to Warwick Junction?');
  await expect(card.locator('#sg-route')).not.toBeEmpty();
  await expect(card.locator('.sg-sure')).toHaveText(/ESTIMATED|CONFIRMED|PERMIT|CHECK/); // always says how sure
  await expect(card.locator('.sgi use')).toHaveAttribute('href', '#i-hist');
  await expect(page.locator('body')).not.toContainText(TIME_WORDS);
  await page.locator('#sg-no').click();
  await expect(card).toBeHidden();

  await openApp(page);
  await page.locator('#sg-go').click();
  await expect.poll(() => view(page)).toBe('preview');
  await expect(page.locator('#toName')).toHaveText('Warwick Junction');
  await expect(page.locator('#fromName')).toHaveText('Your location');

  // at another time of day, the card is not about this trip
  await page.clock.setFixedTime(new Date('2026-12-22T13:00:00+02:00'));
  await openApp(page);
  await expect(card).toBeHidden();
});

test('Save a trip with the star; it shows on home, and unsaving forgets a trip never taken', async ({ page }) => {
  await openApp(page);
  await toPreview(page);
  const save = page.locator('#saveTrip');
  await expect(save).toHaveAttribute('aria-pressed', 'false');
  await expect(save).toHaveText('Save');
  await save.click();
  await expect(save).toHaveAttribute('aria-pressed', 'true');
  await expect(save).toHaveText('Saved');
  await expect(page.locator('#toast')).toContainText('Trip saved');

  await page.keyboard.press('Escape');
  await expect.poll(() => view(page)).toBe('home');
  await expect(tripChips(page)).toHaveCount(1);
  await expect(tripChips(page)).toContainText('Warwick');
  await expect(tripChips(page).locator('use')).toHaveAttribute('href', '#i-star-on');
  await expect(page.locator('#chips [data-action=recent]')).toHaveCount(0); // not shown twice

  await openApp(page); // still there after the app is opened again
  await tripChips(page).click();
  await expect.poll(() => view(page)).toBe('preview');
  await expect(save).toHaveAttribute('aria-pressed', 'true');
  await save.click();
  await expect(save).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('Escape');
  await expect.poll(() => view(page)).toBe('home');
  await expect(page.locator('#trips')).toBeHidden();
  await expect(page.locator('#chips [data-action=recent]')).toContainText('Warwick');
});

test('the list of your trips: plan, rename, delete, and an empty list that says how trips appear', async ({ page }) => {
  await seed(page, [
    trip('trip-test-warwick', WARWICK, { n: 3, d: 3, last: 20800 }),
    trip('trip-test-chats', CHATSWORTH),
  ]);
  await openApp(page);
  await expect(tripChips(page)).toHaveCount(2);
  const allTrips = page.locator('#trips [data-action=trips]');
  await allTrips.click();
  const list = page.getByRole('dialog', { name: 'Your trips' });
  await expect(list).toBeVisible();
  await expect(page.locator('#tripsDlg-title')).toBeFocused();
  await expect(list).toContainText('Your trips are kept on this phone');
  await expect(list.getByRole('heading', { name: 'Saved' })).toBeVisible();

  // rename: the name shows in the list and on home
  await list.getByRole('button', { name: 'Rename Warwick Junction' }).click();
  const name = list.getByLabel('Name for this trip');
  await expect(name).toBeFocused();
  await name.fill('To work');
  await name.press('Enter');
  await expect(list.getByRole('button', { name: 'Rename To work' })).toBeFocused();
  await expect(list).toContainText('To Warwick Junction, from your location');

  // Escape while renaming ends the renaming, not the list
  await list.getByRole('button', { name: 'Rename To work' }).click();
  await page.keyboard.press('Escape');
  await expect(list).toBeVisible();
  await expect(list.getByRole('button', { name: 'Rename To work' })).toBeFocused();

  // delete asks first; Keep keeps it
  await list.getByRole('button', { name: 'Delete Chatsworth Centre' }).click();
  await expect(list).toContainText('Delete Chatsworth Centre?');
  await list.getByRole('button', { name: 'Keep' }).click();
  await list.getByRole('button', { name: 'Delete Chatsworth Centre' }).click();
  await list.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(list.getByRole('button', { name: /Chatsworth/ })).toHaveCount(0);
  await expect(list.getByRole('button', { name: 'Plan To work' })).toBeFocused();

  // the phone's Back button closes the list and stays on home
  await page.goBack();
  await expect(list).toBeHidden();
  expect(await view(page)).toBe('home');
  await expect(tripChips(page).locator('.clip')).toHaveText(['To work']);

  // Plan opens the route preview; Back from there comes home
  await allTrips.click();
  await list.getByRole('button', { name: 'Plan To work' }).click();
  await expect.poll(() => view(page)).toBe('preview');
  await expect(page.locator('#toName')).toContainText('Warwick');
  await page.goBack();
  await expect.poll(() => view(page)).toBe('home');

  // delete the last one: the list explains how trips appear
  await allTrips.click();
  await list.getByRole('button', { name: 'Delete To work' }).click();
  await list.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(list).toContainText('No trips yet');
  await expect(page.locator('#tripsDlg-title')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(list).toBeHidden();
  await expect(page.locator('#trips')).toBeHidden();
  await expect(page.locator('#pill')).toBeVisible();
  await expect(page.locator('body')).not.toContainText(TIME_WORDS);
});

test('backup: signed in with backup on, the phone and the account are joined and the result is sent', async ({
  page,
}) => {
  const local = trip('trip-test-local', CHATSWORTH);
  const remote = trip('trip-test-remote', WARWICK, { saved: false, n: 4, d: 3, last: 20807 });
  /** @type {any[]} */
  const sent = [];
  await page.route('**/api/me', route => route.fulfill({ json: { me: ME } }));
  await page.route('**/api/me/trips', route => {
    if (route.request().method() === 'GET') {
      return route.fulfill({ json: { trips: [remote], places: { work: WORK }, updated: 1000 } });
    }
    sent.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true, updated: 2000 + sent.length } });
  });
  await seed(page, [local]);
  await page.clock.install({ time: TUESDAY });
  await openApp(page);

  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0].trips.map(t => t.id).sort()).toEqual(['trip-test-local', 'trip-test-remote']);
  expect(sent[0].places).toEqual({ work: WORK });
  expect(JSON.stringify(sent[0])).not.toContain('tripTimes');
  await expect(tripChips(page)).toHaveCount(2); // the account's repeating trip is on this phone too
  await expect(page.locator('#chips [data-key=work]')).toHaveText('Work'); // Work came from the backup

  // a change is sent a few seconds later, once
  await page.locator('#trips [data-action=trips]').click();
  const list = page.getByRole('dialog', { name: 'Your trips' });
  await expect(list).toContainText('Backed up to your account');
  await list.getByRole('button', { name: 'Delete Chatsworth Centre' }).click();
  await list.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.clock.fastForward(5000);
  await expect.poll(() => sent.length).toBe(2);
  expect(sent[1].trips.map(t => t.id)).toEqual(['trip-test-remote']);
});

test('backup with no signal: the list says so, and the trips are sent once the phone is online again', async ({
  page,
  problems,
}) => {
  let offline = true;
  /** @type {any[]} */
  const sent = [];
  await page.route('**/api/me', route => route.fulfill({ json: { me: ME } }));
  await page.route('**/api/me/trips', route => {
    if (offline) return route.abort('internetdisconnected');
    if (route.request().method() === 'GET') return route.fulfill({ json: { trips: [], places: {}, updated: 0 } });
    sent.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true, updated: 3000 } });
  });
  await seed(page, [trip('trip-test-local', CHATSWORTH)]);
  await openApp(page);
  await page.locator('#trips [data-action=trips]').click();
  const list = page.getByRole('dialog', { name: 'Your trips' });
  await expect(list).toContainText('Not backed up yet. No signal.');

  offline = false;
  await page.evaluate(() => dispatchEvent(new Event('online')));
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0].trips.map(t => t.id)).toEqual(['trip-test-local']);
  await expect(list).toContainText('Backed up to your account');
  // the browser reports the requests it could not make while offline; that is the point of this test
  for (let i = problems.length - 1; i >= 0; i--)
    if (/ERR_INTERNET_DISCONNECTED/.test(problems[i])) problems.splice(i, 1);
});

test('guests never send their trips anywhere', async ({ page }) => {
  const calls = [];
  await page.route('**/api/me', route => route.fulfill({ json: { me: null } }));
  await page.route('**/api/me/trips', route => {
    calls.push(route.request().method());
    return route.fulfill({ status: 401, json: { error: 'Sign in first.', signIn: true } });
  });
  await page.clock.install({ time: TUESDAY });
  await openApp(page);
  await toPreview(page);
  await page.locator('#saveTrip').click();
  await page.locator('#go').click();
  await expect.poll(() => view(page)).toBe('ride');
  await page.clock.fastForward(10000);
  expect(calls).toEqual([]);
});

for (const width of [320, 390]) {
  test(`${width} px wide: Your trips, the Save star and the list pass axe and fit the screen`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 });
    await seed(page, [
      trip('trip-test-warwick', WARWICK, { n: 3, d: 3, last: 20800, name: 'A long name for the trip to work' }),
      trip('trip-test-chats', CHATSWORTH),
    ]);
    await openApp(page);
    const axe = async () => {
      const result = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      return result.violations.map(v => `${v.id}: ${v.nodes.map(n => n.target.join(' ')).join(', ')}`);
    };
    const fits = () =>
      page.evaluate(() =>
        [document.documentElement, document.getElementById('sheet'), document.getElementById('tripsDlg')]
          .filter(el => el && el.scrollWidth > el.clientWidth + 1)
          .map(el => el.id || el.tagName),
      );
    expect(await axe(), 'home').toEqual([]);
    await page.locator('#trips [data-action=trips]').click();
    await expect(page.locator('#tripsDlg')).toBeVisible();
    expect(await axe(), 'list').toEqual([]);
    expect(await fits(), 'list').toEqual([]);
    await page.getByRole('button', { name: /^Rename A long name/ }).click();
    expect(await axe(), 'rename').toEqual([]);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await toPreview(page, 'chatsworth centre');
    await expect(page.locator('#saveTrip')).toBeInViewport();
    await expect(page.locator('#go')).toBeInViewport();
    const heights = await page.locator('#planBtns .btn').evaluateAll(els => els.map(el => el.offsetHeight));
    expect(new Set(heights).size, 'Save, Share and Go now on one line each').toBe(1);
    expect(await axe(), 'preview').toEqual([]);
    expect(await fits(), 'preview').toEqual([]);
  });
}
