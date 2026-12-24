// After a trip, Waze-style: "How was the route?", one row per taxi ridden, Good / Bad sent at once (guests get an
// anonymous guest pass first), Bad with one-tap reasons, and the one number the phone works out (how much of the ride
// was on the taxi line). The local test server has no /api/: tests/e2e/fake-api.js answers like the real one.
import { readFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { test, expect, view, openApp, TIME_WORDS, WOODLANDS } from './fixtures.js';
import { fakeApi, RIDER } from './fake-api.js';

const NET = JSON.parse(readFileSync(new URL('../../web/data/network.json', import.meta.url), 'utf8'));
const LINES = Object.fromEntries(NET.lines.map(l => [l.id, l]));

/** Chatsworth, where the trip to Warwick takes two taxis (change on Alamein Avenue). */
const CHATSWORTH = { latitude: -29.9119, longitude: 30.8829, accuracy: 20 };

const NO_VOTE = 'No vote for this taxi: we need the sign to know which one.';
const PICK_SIGN = 'Tap the sign that was on your taxi to send your vote.';

const card = page => page.locator('#rate');
const rows = page => page.locator('#rate .rate-row');

async function toPreview(page, place = 'warwick') {
  await page.locator('#pill').click();
  await page.locator('#q').fill(place);
  await page.locator('#s-list .li').first().click();
  await expect(page.locator('#best')).toBeVisible();
}

/** The row's first sign: the step's own line (the one Go mode measured the ride on). */
const ownSign = (page, i = 0) => page.locator(`#rate-sign-0-${i}`).click();

/** A place name as the app shows it ("Chatsworth Centre", "Durban CBD"). */
const short = name => name.replace(/ \(Warwick ranks\)$/, '').replace(/ Taxi Rank$/, '');

/** The taxi lines of the chosen route, in order (the route's "Is this route right?" links). */
const taxisOfRoute = page =>
  page.locator('#also [data-action=review-line]').evaluateAll(els => els.map(e => e.getAttribute('data-line')));

/** Start Go mode (no ride recording) and step to the first taxi step. */
async function goToTaxi(page) {
  await page.locator('#go').click();
  const notNow = page.getByRole('button', { name: 'Not now' });
  if (await notNow.isVisible().catch(() => false)) await notNow.click();
  await expect.poll(() => view(page)).toBe('ride');
  while (!(await page.locator('#instr-big').textContent()).startsWith('Taxi toward'))
    await page.locator('#next').click();
}

/** Step through to "Finish" and press it: the card opens while Go mode still shows. */
async function finish(page) {
  while ((await page.locator('#next').getAttribute('aria-label')) !== 'Finish') {
    const n = Number((await page.locator('#nav-step').textContent()).match(/^Step (\d+)/)[1]);
    await page.locator('#next').click();
    await expect(page.locator('#nav-step')).toHaveText(new RegExp(`^Step ${n + 1} of`));
  }
  await page.locator('#next').click();
  await expect(card(page)).toBeVisible();
  await expect(page.locator('#rate-title')).toHaveText('How was the route?');
}

/** WCAG 2.2 AA findings (axe) and anything wider than the screen. */
async function accessibilityProblems(page) {
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  const found = result.violations.map(v => `${v.id}: ${v.nodes.map(n => n.target.join(' ')).join(', ')}`);
  const wide = await page.evaluate(() =>
    [document.documentElement, document.getElementById('rate')]
      .filter(el => el.scrollWidth > el.clientWidth + 1)
      .map(el => `${el.id || el.tagName} is wider than the screen`),
  );
  return found.concat(wide);
}

test('after a one-taxi trip: one row, Good is sent at once as a rider who rode it, then Done', async ({ page }) => {
  const api = await fakeApi(page, { me: RIDER });
  await openApp(page);
  await toPreview(page, 'chatsworth centre'); // one taxi line goes there from Woodlands: nothing to ask
  const [taxi] = await taxisOfRoute(page);
  await goToTaxi(page);
  const said = await page.locator('#instr-big').textContent(); // the Go mode step's own words
  await finish(page);
  await expect(card(page)).toContainText('You have arrived');
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText(said); // the row repeats them
  await expect(rows(page).first()).toContainText(`Taxi toward ${short(LINES[taxi].toward)}`);
  await expect(card(page)).not.toContainText('Which sign'); // one line: nothing to ask
  await expect(card(page)).not.toContainText('Not sure');
  await expect(rows(page).first()).toContainText('Via ');
  await expect(card(page)).toContainText("Anonymous. Riders' votes confirm the real taxi routes for everyone.");
  // icons before words, big buttons
  const good = page.locator('#rate-good-0');
  await expect(good).toHaveText('Good');
  expect(await good.evaluate(b => b.firstElementChild && b.firstElementChild.tagName.toLowerCase())).toBe('svg');
  const box = await good.boundingBox();
  expect(box.height).toBeGreaterThanOrEqual(48);
  expect(box.width).toBeGreaterThanOrEqual(48);
  await expect(card(page)).not.toContainText(TIME_WORDS);
  await expect(card(page)).not.toContainText(/\bR\s?\d|fare|price/i);

  await good.click();
  await expect(good).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#rate-msg-0')).toHaveText('Thanks: your vote counts');
  await expect(good).not.toHaveClass(/waiting/); // sent: the solid look
  expect(api.posted('/api/votes')).toEqual([{ line: taxi, choice: 'yes', rode: true }]);
  expect(api.posted('/api/guest')).toEqual([]); // signed in: no guest pass
  await expect(card(page)).not.toContainText('Log in with your fingerprint');
  await good.click(); // the same answer again sends nothing
  await page.locator('#rate-skip').click();
  await expect(card(page)).toBeHidden();
  await expect.poll(() => view(page)).toBe('preview');
  expect(api.posted('/api/votes')).toHaveLength(1);
});

test.describe('from Chatsworth (two taxis to Warwick)', () => {
  test.use({ geolocation: CHATSWORTH });

  test('a guest rates both taxis: one guest pass, Good on one, Bad with a reason on the other', async ({ page }) => {
    const api = await fakeApi(page);
    await openApp(page);
    await toPreview(page);
    await expect(page.locator('#total')).toHaveText('2');
    await goToTaxi(page);
    await finish(page);
    await expect(rows(page)).toHaveCount(2);

    // the first taxi step offered taxis with different signs: say which one it was, then Good
    await page.locator('#rate-sign-0-0').click();
    await page.locator('#rate-good-0').click();
    await expect(page.locator('#rate-msg-0')).toHaveText('Thanks: your vote counts');
    await page.locator('#rate-bad-1').click();
    await expect(page.locator('#rate-msg-1')).toHaveText('Thanks: your vote counts');
    // one-tap reasons after Bad, in plain words, icon first
    const reasons = page.locator('#rate .rate-row').nth(1).locator('.rate-reasons button');
    await expect(reasons).toHaveText([
      'Different road',
      'Got in somewhere else',
      'Taxi ends somewhere else',
      'No taxis here',
    ]);
    await page.locator('#rate-reason-other-start-1').click();
    await expect(page.locator('#rate-reason-other-start-1')).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => api.posted('/api/votes').length).toBe(3);
    const [first, second] = api.posted('/api/votes').map(v => v.line);
    expect(first).toMatch(/^chatsworth-/); // the taxi out of Chatsworth, then the one to town
    expect(second).toMatch(/-cbd$/);
    expect(api.posted('/api/votes')).toEqual([
      { line: first, choice: 'yes', rode: true },
      { line: second, choice: 'no', rode: true },
      { line: second, choice: 'no', reason: 'other-start', rode: true },
    ]);
    expect(api.posted('/api/guest')).toEqual([{}]); // one anonymous guest pass, made on the first tap

    // a guest is still a guest (no name, Log in offered), and can log in to make it count more
    await expect(card(page)).toContainText('Log in with your fingerprint to make it count more');
    await page.locator('#rate-login').click();
    await expect(card(page)).toBeHidden();
    await expect(page.locator('#signin')).toBeVisible();
    await expect(page.locator('#signin')).toContainText('make your votes count more');
    await page.locator('#signin .signin-later').click();
    await expect.poll(() => view(page)).toBe('preview');
    await page.locator('#back').click();
    await expect.poll(() => view(page)).toBe('home');
    await page.locator('#menuBtn').click();
    await expect(page.locator('#menu .mwho')).toContainText('Guest');
    await expect(page.locator('#m-login')).toBeVisible();
  });

  test('ending Go mode after the first taxi asks about that taxi only', async ({ page }) => {
    const api = await fakeApi(page, { me: RIDER });
    await openApp(page);
    await toPreview(page);
    await goToTaxi(page);
    await page.locator('#next').click(); // out of the first taxi
    await page.locator('#end').click();
    await expect(card(page)).toBeVisible();
    await expect(card(page)).toContainText('Your taxi ride');
    await expect(rows(page)).toHaveCount(1);
    await page.locator('#rate-sign-0-0').click();
    await page.locator('#rate-bad-0').click();
    await expect
      .poll(() => api.posted('/api/votes'))
      .toEqual([{ line: expect.stringMatching(/^chatsworth-/), choice: 'no', rode: true }]);
    await page.keyboard.press('Escape');
    await expect(card(page)).toBeHidden();
    await expect.poll(() => view(page)).toBe('preview');
  });

  test('a step with taxis of different signs: the row repeats the step, asks which sign, and votes on that line only', async ({
    page,
  }) => {
    const api = await fakeApi(page, { me: RIDER });
    await openApp(page);
    await toPreview(page);
    await goToTaxi(page);
    const said = await page.locator('#instr-big').textContent(); // "Taxi toward Montclair, Woodlands or ..."
    expect(said).toMatch(/ or /);
    await page.locator('#next').click(); // out of the first taxi
    await page.locator('#end').click();
    const row = rows(page).first();
    await expect(row).toContainText(said);
    await expect(row).toContainText('Which sign was on your taxi?');
    const signs = row.locator('[data-rate=sign]');
    // one tap per sign, starting with the step's own words (Go mode names at most three; every sign is offered)
    const names = said.replace(/^Taxi toward /, '').split(/, | or /);
    const shown = (await signs.allTextContents()).map(t => t.trim());
    expect(shown.slice(0, names.length)).toEqual(names);
    expect(new Set(shown).size).toBe(shown.length);
    expect(await signs.first().evaluate(b => b.firstElementChild.tagName.toLowerCase())).toBe('svg'); // icon first
    const lines = await signs.evaluateAll(els => els.map(e => e.getAttribute('data-line')));

    // Good before saying which sign: nothing is sent yet, the rider is told what is missing
    await page.locator('#rate-good-0').click();
    await expect(page.locator('#rate-msg-0')).toHaveText('Tap the sign that was on your taxi to send your vote.');
    await page.waitForTimeout(1000);
    expect(api.posted('/api/votes')).toEqual([]);

    // the last sign: the vote goes to that line, not to the first one of the step
    const last = lines.length - 1;
    await page.locator(`#rate-sign-${last}-0`).click();
    await expect(page.locator(`#rate-sign-${last}-0`)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#rate-msg-0')).toHaveText('Thanks: your vote counts');
    expect(api.posted('/api/votes')).toEqual([{ line: lines[last], choice: 'yes', rode: true }]);

    // a wrong tap on the sign is put right: the vote leaves that line and goes to the other
    await page.locator('#rate-sign-0-0').click();
    await expect.poll(() => api.posted('/api/votes').length).toBe(2);
    await expect(page.locator('#rate-msg-0')).toHaveText('Thanks: your vote counts');
    expect(api.posted('/api/votes')[1]).toEqual({ line: lines[0], choice: 'yes', rode: true });
    const taken = api.sent.filter(r => r.method === 'DELETE').map(r => r.path);
    expect(taken).toEqual([`/api/votes/${encodeURIComponent(lines[last])}`]);
    await page.locator('#rate-skip').click();
    await expect(card(page)).toBeHidden();
  });

  test('"Not sure" of the sign: nothing is sent for that taxi, the row says so, and Good stays an outline', async ({
    page,
  }) => {
    const api = await fakeApi(page);
    await openApp(page);
    await toPreview(page);
    await goToTaxi(page);
    await finish(page);
    const good = page.locator('#rate-good-0');
    const unsure = page.locator('#rate-unsure-0');
    // "Not sure" comes after the signs, icon first
    await expect(unsure).toHaveText('Not sure');
    expect(await unsure.evaluate(b => b.firstElementChild.tagName.toLowerCase())).toBe('svg');
    const chips = await rows(page)
      .first()
      .locator('.rate-signs button')
      .evaluateAll(els => els.map(e => e.id));
    expect(chips.at(-1)).toBe('rate-unsure-0');

    // Good without the sign: chosen, but waiting (an outline, not the solid "sent" look)
    await good.click();
    await expect(good).toHaveAttribute('aria-pressed', 'true');
    await expect(good).toHaveClass(/waiting/);
    await expect(page.locator('#rate-msg-0')).toHaveText(PICK_SIGN);
    const look = await good.evaluate(b => getComputedStyle(b).backgroundColor);
    const bad = await page.locator('#rate-bad-0').evaluate(b => getComputedStyle(b).backgroundColor);
    expect(look).toBe(bad); // the card colour, like a button not chosen

    // Not sure: nothing goes, and the row says why
    await unsure.click();
    await expect(unsure).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#rate-msg-0')).toHaveText(NO_VOTE);
    await expect(good).toHaveClass(/waiting/);
    await page.waitForTimeout(1000);
    expect(api.posted('/api/votes')).toEqual([]);
    expect(api.posted('/api/guest')).toEqual([]); // nothing to send: no guest pass either

    // the rider remembers the sign after all: the vote goes, and Good turns solid
    await ownSign(page);
    await expect(unsure).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('#rate-msg-0')).toHaveText('Thanks: your vote counts');
    await expect(good).not.toHaveClass(/waiting/);
    expect(await good.evaluate(b => getComputedStyle(b).backgroundColor)).not.toBe(look);
    const [sent] = api.posted('/api/votes');
    expect(sent).toEqual({ line: expect.stringMatching(/^chatsworth-/), choice: 'yes', rode: true });

    // and Not sure again takes that vote back (a guest pass may: checked against the real Worker in
    // tests/web/rate-guest.test.js)
    await unsure.click();
    await expect(page.locator('#rate-msg-0')).toHaveText(NO_VOTE);
    const taken = api.sent.filter(r => r.method === 'DELETE').map(r => r.path);
    expect(taken).toEqual([`/api/votes/${encodeURIComponent(sent.line)}`]);
    await expect(good).toHaveClass(/waiting/);

    // closing with "Not sure" chosen warns of nothing: the rider said so already
    await page.locator('#rate-close').click();
    await expect(card(page)).toBeHidden();
    await expect(page.locator('#toast')).not.toContainText('was not sent');
    expect(api.posted('/api/votes')).toHaveLength(1);
  });

  test('closing the card while a vote waits for its sign says so in one toast', async ({ page }) => {
    const api = await fakeApi(page, { me: RIDER });
    await openApp(page);
    await toPreview(page);
    await goToTaxi(page);
    await finish(page);
    await page.locator('#rate-good-0').click(); // taxi 1: no sign said
    await page.locator('#rate-bad-1').click(); // taxi 2: one line, sent
    await expect(page.locator('#rate-msg-1')).toHaveText('Thanks: your vote counts');
    await expect(page.locator('#rate-skip')).toHaveText('Done');
    await page.locator('#rate-skip').click();
    await expect(card(page)).toBeHidden();
    await expect(page.locator('#toast')).toContainText('Your vote for taxi 1 was not sent.');
    await expect(page.locator('#dialog')).toBeHidden(); // a toast, not a dialog in the way
    expect(api.posted('/api/votes')).toEqual([{ line: expect.stringMatching(/-cbd$/), choice: 'no', rode: true }]);
  });

  test('the X closes with the same toast when nothing was sent', async ({ page }) => {
    const api = await fakeApi(page, { me: RIDER });
    await openApp(page);
    await toPreview(page);
    await goToTaxi(page);
    await finish(page);
    await page.locator('#rate-bad-0').click();
    await page.locator('#rate-close').click();
    await expect(card(page)).toBeHidden();
    await expect(page.locator('#toast')).toContainText('Your vote for taxi 1 was not sent.');
    expect(api.posted('/api/votes')).toEqual([]);
  });

  test('a vote that fails after the card closed is still said, and is not counted as answered', async ({ page }) => {
    await fakeApi(page, { me: RIDER, fail: path => (path === '/api/votes' ? 500 : null) });
    await openApp(page);
    await toPreview(page);
    await goToTaxi(page);
    await finish(page);
    await ownSign(page);
    await page.locator('#rate-good-0').click();
    await page.locator('#rate-skip').click(); // at once: the vote is sent as the card closes, and fails
    await expect(card(page)).toBeHidden();
    await expect(page.locator('#toast')).toContainText('Your vote for taxi 1 was not sent.');
  });

  test('changing the sign when the old vote cannot be taken back says the vote was not changed', async ({ page }) => {
    await fakeApi(page, { me: RIDER, fail: path => (/^\/api\/votes\/.+/.test(path) ? 500 : null) });
    await openApp(page);
    await toPreview(page);
    await goToTaxi(page);
    await finish(page);
    await ownSign(page);
    await page.locator('#rate-good-0').click();
    await expect(page.locator('#rate-msg-0')).toHaveText('Thanks: your vote counts');
    await page.locator('#rate-sign-1-0').click(); // another sign: the old vote must leave its line, and that fails
    await expect(page.locator('#rate-msg-0')).not.toHaveText('Thanks: your vote counts');
    await page.locator('#rate-skip').click();
    await expect(card(page)).toBeHidden();
    await expect(page.locator('#toast')).toContainText('Your vote for taxi 1 could not be changed.');
  });
});

test('Woodlands to Warwick: Go mode offered several taxi lines toward town, so the card asks which one', async ({
  page,
}) => {
  const api = await fakeApi(page, { me: RIDER });
  await openApp(page);
  await toPreview(page);
  await expect(page.locator('#total')).toHaveText('1');
  await goToTaxi(page);
  const said = await page.locator('#instr-big').textContent();
  await finish(page);
  const row = rows(page).first();
  await expect(row).toContainText(said); // "Taxi toward Durban CBD"
  await expect(row).toContainText('Which sign was on your taxi?');
  const signs = row.locator('[data-rate=sign]');
  const lines = await signs.evaluateAll(els => els.map(e => e.getAttribute('data-line')));
  expect(lines.length).toBeGreaterThan(1);
  expect(lines.every(l => /-cbd$/.test(l))).toBe(true);
  // they all go toward town, so each sign names both ends of its line
  const shown = (await signs.allTextContents()).map(t => t.trim());
  expect(shown).toEqual(lines.map(l => `${short(LINES[l].name.split(' \u2192 ')[0])} to Durban CBD`));
  await expect(page.locator('#rate-unsure-0')).toBeVisible();

  // Good waits for the sign; nothing goes to a line the rider may not have ridden
  await page.locator('#rate-good-0').click();
  await page.waitForTimeout(1000);
  expect(api.posted('/api/votes')).toEqual([]);
  const woodlands = lines.indexOf('woodlands-cbd');
  expect(woodlands).toBeGreaterThanOrEqual(0);
  await page.locator(`#rate-sign-${woodlands}-0`).click();
  await expect(page.locator('#rate-msg-0')).toHaveText('Thanks: your vote counts');
  expect(api.posted('/api/votes')).toEqual([{ line: 'woodlands-cbd', choice: 'yes', rode: true }]);
});

test('ending Go mode before the taxi asks nothing; Skip sends nothing', async ({ page }) => {
  const api = await fakeApi(page, { me: RIDER });
  await openApp(page);
  await toPreview(page);
  await page.locator('#go').click();
  await page.getByRole('button', { name: 'Not now' }).click();
  await page.locator('#end').click();
  await expect.poll(() => view(page)).toBe('preview');
  await expect(card(page)).toBeHidden();
  await goToTaxi(page);
  await finish(page);
  await expect(page.locator('#rate-skip')).toHaveText('Skip');
  await page.locator('#rate-skip').click();
  await expect.poll(() => view(page)).toBe('preview');
  expect(api.posted('/api/votes')).toEqual([]);
  expect(api.posted('/api/guest')).toEqual([]);
});

test('the phone sends one number with the vote: how much of the ride was on the taxi line (0 to 1)', async ({
  page,
  context,
}) => {
  const api = await fakeApi(page);
  await openApp(page);
  await toPreview(page);
  const [taxi] = await taxisOfRoute(page);
  await goToTaxi(page);
  // ride along the taxi line for a while: a fix every few points of the line, as a phone gives them
  const path = LINES[taxi].coords;
  const start = path.findIndex(p => Math.hypot(p[0] - WOODLANDS.longitude, p[1] - WOODLANDS.latitude) < 0.01);
  for (let i = Math.max(0, start); i < Math.max(0, start) + 40 && i < path.length; i += 4) {
    await context.setGeolocation({ longitude: path[i][0], latitude: path[i][1], accuracy: 10 });
    await page.waitForTimeout(250); // (a busy test machine needs the time to take each fix in)
  }
  await expect.poll(() => view(page)).toBe('ride');
  await finish(page);
  await ownSign(page); // several lines pass Woodlands toward town: say which sign (the line the ride was measured on)
  await page.locator('#rate-good-0').click();
  await expect.poll(() => api.posted('/api/votes').length).toBe(1);
  const [vote] = api.posted('/api/votes');
  expect(Object.keys(vote).sort()).toEqual(['choice', 'gps', 'line', 'rode']); // nothing about where you were
  expect(typeof vote.gps).toBe('number');
  expect(vote.gps).toBeGreaterThanOrEqual(0.7);
  expect(vote.gps).toBeLessThanOrEqual(1);
});

test('a guest whose pass cannot be made is told why, and the card stays to try again', async ({ page, problems }) => {
  let busy = true;
  const api = await fakeApi(page, { fail: path => (busy && path === '/api/guest' ? 429 : null) });
  await openApp(page);
  await toPreview(page);
  await goToTaxi(page);
  await finish(page);
  await ownSign(page);
  await page.locator('#rate-good-0').click();
  await expect(page.locator('#rate-msg-0')).toHaveText('Too many tries. Wait a while and try again.');
  await expect(page.locator('#rate-good-0')).toHaveClass(/waiting/); // not sent: an outline only
  await expect(page.locator('#rate-good-0')).toHaveAttribute('aria-pressed', 'true');
  expect(api.posted('/api/votes')).toEqual([]);
  // Try again, once the server can take it: the same answer is sent
  busy = false;
  await page.locator('#rate-again-0').click();
  await expect(page.locator('#rate-msg-0')).toHaveText('Thanks: your vote counts');
  await expect(page.locator('#rate-again-0')).toHaveCount(0);
  expect(api.posted('/api/votes')).toHaveLength(1);
  for (let i = problems.length - 1; i >= 0; i--) if (/status of 429/.test(problems[i])) problems.splice(i, 1);
});

test('a recorded ride on the wrong route can be sent as the right way: points only, without its ends', async ({
  page,
  context,
}) => {
  await page.addInitScript(() => localStorage.setItem('hn-rec', 'true')); // said yes to recording before
  const api = await fakeApi(page, { me: RIDER });
  await openApp(page);
  await toPreview(page, 'chatsworth centre');
  await expect(page.locator('#total')).toHaveText('1'); // one taxi: the recording is the path of that one line
  const [taxi] = await taxisOfRoute(page);
  await page.locator('#go').click();
  await expect.poll(() => view(page)).toBe('ride');
  for (let i = 0; i < 6 && !(await page.locator('#instr-big').textContent()).startsWith('Taxi toward'); i++) {
    await page.locator('#next').click();
  }
  // ride north 1.5 km (a fix every 30 m, about one a second like a phone)
  const at = m => ({ latitude: WOODLANDS.latitude + m / 110540, longitude: WOODLANDS.longitude, accuracy: 10 });
  for (let m = 0; m <= 1500; m += 30) {
    await context.setGeolocation(at(m));
    await page.waitForTimeout(250);
  }
  await finish(page);
  await page.locator('#rate-bad-0').click();
  await expect(page.locator('#rate-msg-0')).toHaveText('Thanks: your vote counts');
  await page.locator('#rate-skip').click();
  await expect(page.locator('#dlg-title')).toHaveText('Send this ride?');
  await expect(page.locator('#dlg-body')).toContainText(
    'Your ride without its first and last 200 m is shown to other riders as a suggested way, without your name.',
  );
  await page.getByRole('button', { name: 'Send my ride as the right way' }).click();
  await expect(page.locator('#toast')).toContainText('Riders can now vote on your way.');
  const [vote] = api.posted('/api/votes');
  expect(vote.line).toBe(taxi);
  expect(vote.choice).toBe('no');
  const [way] = api.posted('/api/suggestions');
  expect(Object.keys(way).sort()).toEqual(['line', 'pts']); // no times, accuracy or boarding place
  expect(way.line).toBe(taxi);
  expect(way.pts.length).toBeGreaterThanOrEqual(20);
  for (const p of way.pts) {
    expect(p).toHaveLength(2);
    const fromStart = (p[1] - WOODLANDS.latitude) * 110540;
    expect(fromStart).toBeGreaterThan(190); // the start is cut off
    expect(1500 - fromStart).toBeGreaterThan(190); // and the end
  }
  const ride = await page.evaluate(() => JSON.parse(localStorage.getItem('hn-lastRide')));
  expect(ride.wrong).toBe(true);
});

for (const width of [320, 390]) {
  test(`the rating card passes the accessibility checks at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 320 ? 640 : 844 });
    await fakeApi(page);
    await openApp(page);
    await toPreview(page);
    await goToTaxi(page);
    await finish(page);
    await expect(page.locator('#rate-title')).toBeFocused();
    expect(await accessibilityProblems(page), 'the card, asking which sign').toEqual([]);
    await page.locator('#rate-bad-0').click();
    await page.locator('#rate-unsure-0').click();
    await expect(page.locator('#rate-msg-0')).toHaveText(NO_VOTE);
    expect(await accessibilityProblems(page), 'Bad waiting, with Not sure').toEqual([]);
    await ownSign(page);
    await expect(page.locator('#rate-msg-0')).toHaveText('Thanks: your vote counts');
    await expect(page.locator('#rate-login')).toBeVisible();
    expect(await accessibilityProblems(page), 'after Bad, with the reasons and Log in').toEqual([]);
  });
}

test('fast taps on Good and Bad send one vote for the line: the last choice', async ({ page }) => {
  const api = await fakeApi(page, { me: RIDER });
  await openApp(page);
  await toPreview(page);
  const [taxi] = await taxisOfRoute(page);
  await goToTaxi(page);
  await finish(page);
  await ownSign(page);
  for (const id of ['#rate-good-0', '#rate-bad-0', '#rate-good-0', '#rate-bad-0']) await page.locator(id).click();
  await expect(page.locator('#rate-bad-0')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#rate-msg-0')).toHaveText('Thanks: your vote counts');
  await page.waitForTimeout(1200); // nothing more comes later
  expect(api.posted('/api/votes')).toEqual([{ line: taxi, choice: 'no', rode: true }]);
  // a choice made just before closing the card is still sent
  await page.locator('#rate-good-0').click();
  await page.locator('#rate-skip').click();
  await expect(card(page)).toBeHidden();
  await expect.poll(() => api.posted('/api/votes').length).toBe(2);
  expect(api.posted('/api/votes')[1]).toEqual({ line: taxi, choice: 'yes', rode: true });
});

test('a rider whose log-in ran out: the vote goes with a guest pass, and they are asked to log in again', async ({
  page,
}) => {
  const api = await fakeApi(page, { me: RIDER, sessionEnds: true });
  await openApp(page);
  await page.locator('#menuBtn').click();
  await expect(page.locator('#menu .mwho')).toContainText('Thandi'); // signed in when the app started
  await page.keyboard.press('Escape');
  await toPreview(page);
  await goToTaxi(page);
  await finish(page);
  await ownSign(page);
  await page.locator('#rate-good-0').click();
  await expect(page.locator('#rate-msg-0')).toHaveText('Thanks: your vote counts');
  expect(api.posted('/api/guest')).toEqual([{}]); // the session had ended: a guest pass, made once
  expect(api.posted('/api/votes')).toHaveLength(2); // refused (logged out), then sent with the guest pass
  await expect(card(page)).toContainText('You were logged out. Log in to make your vote count more.');
  await page.locator('#rate-skip').click();
  await expect(card(page)).toBeHidden();
  await expect(page.locator('#toast')).toContainText('You were logged out. Log in to make your vote count more.');
  await expect(page.locator('#toast-btn')).toHaveText('Log in');
  await page.locator('#toast-btn').click();
  await expect(page.locator('#signin')).toBeVisible();
});
