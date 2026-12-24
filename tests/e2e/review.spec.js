// Peer review in the rider app: Check routes (a list of lines near you, one line with the ways riders suggested),
// votes (change, reason, suggested way, remove), guests asked to log in, how sure each line is on every screen, route
// feedback, and "Did the taxi go this way?" at the end of a ride. The local test server has no /api/: a pretend
// server below answers as the real one does (worker/community.js, contract v0.15).
import { readFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { test, expect, view, openApp, TIME_WORDS, WOODLANDS } from './fixtures.js';

const NET = JSON.parse(readFileSync(new URL('../../web/data/network.json', import.meta.url), 'utf8'));
const LINE_IDS = NET.lines.map(l => l.id);

const ME = { name: 'Thandi', since: '2026-12', role: 'rider', backup: false, votes: 0, agreed: 0, level: 'new' };
const SIGN_IN_TO_VOTE = 'Log in to vote on routes. Your vote counts once and you can change it.';

/** Riders' decisions near Woodlands: one line they say may be wrong, one still open, one confirmed. */
const REVIEWS = {
  'woodlands-cbd': { s: 'disputed', y: 1, n: 4 },
  'woodlands-chatsworth': { s: 'open', y: 1, n: 1 },
  'cbd-woodlands': { s: 'confirmed', y: 6, n: 0 },
};

/** Two ways riders suggested for woodlands-cbd (their rides without the first and last 200 m). */
const WAYS = [
  {
    id: 'way2aaaaaaa',
    pts: [
      [30.964, -29.9205],
      [30.97, -29.915],
      [30.985, -29.885],
      [31.02, -29.858],
    ],
    votes: 3,
  },
  {
    id: 'way3bbbbbbb',
    pts: [
      [30.964, -29.9205],
      [30.955, -29.905],
      [30.99, -29.875],
      [31.02, -29.858],
    ],
    votes: 1,
  },
];

/** What riders decide after a vote, as the pretend server counts it. */
const AFTER = {
  yes: { s: 'confirmed', y: 6, n: 1 },
  no: { s: 'disputed', y: 1, n: 5 },
  way: { s: 'open', y: 1, n: 4 },
  removed: { s: 'disputed', y: 1, n: 4 },
};

/**
 * Answer /api/ like the real server. Returns what the app sent (everything but GET /api/lines and /api/me).
 * @param {import('@playwright/test').Page} page
 * @param {{ me?: object | null, reviews?: object, ways?: object[], fail?: (path: string) => string | null }} [options]
 *   fail: 'offline' (no connection) or 'server' (500) for the paths it names
 */
async function fakeServer(page, { me = null, reviews = REVIEWS, ways = WAYS, fail = () => null } = {}) {
  const sent = [];
  /** this rider's vote on each line */
  const mine = {};
  await page.route('**/api/**', async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const body = req.postData() ? JSON.parse(req.postData()) : null;
    const json = (status, answer) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(answer) });
    if (path === '/api/lines') return json(200, { lines: [], reviews });
    if (path === '/api/me' && req.method() === 'GET') return json(200, { me }); // a guest: { me: null }
    sent.push({ method: req.method(), path, body });
    const failure = fail(path);
    if (failure === 'offline') return route.abort('internetdisconnected');
    if (failure === 'server') return json(500, { error: 'Something went wrong on our side. Try again later.' });
    const id = decodeURIComponent(path.split('/').pop());
    if (path.startsWith('/api/review/')) {
      return json(200, {
        review: reviews[id] || null,
        suggestions: id === 'woodlands-cbd' ? ways : [],
        mine: mine[id] || null,
      });
    }
    if (!me && /^\/api\/(votes|suggestions)/.test(path)) return json(401, { error: 'Sign in first.', signIn: true });
    if (path === '/api/votes') {
      mine[body.line] = { choice: body.choice, reason: body.reason || null, rode: !!body.rode };
      const after = body.choice.startsWith('s:') ? AFTER.way : AFTER[body.choice];
      return json(200, { review: { ...after, top: body.choice, wy: after.y, wn: after.n } });
    }
    if (path.startsWith('/api/votes/') && req.method() === 'DELETE') {
      delete mine[id];
      return json(200, { review: AFTER.removed });
    }
    if (path === '/api/suggestions') return json(200, { id: 'newway12345', review: AFTER.no });
    if (path === '/api/feedback') return json(200, { ok: true });
    return json(404, { error: 'Not found.' });
  });
  return sent;
}

/** Forget the failed loads a test caused on purpose (the browser logs each one), and nothing else. */
function expectFailedLoads(problems) {
  const caused = /Failed to load resource: (net::ERR_INTERNET_DISCONNECTED|.*status of 500)/;
  for (let i = problems.length - 1; i >= 0; i--) if (caused.test(problems[i])) problems.splice(i, 1);
}

const posted = (sent, path) => sent.filter(r => r.method === 'POST' && r.path === path).map(r => r.body);

async function openCheckRoutes(page) {
  await page.locator('#menuBtn').click();
  await page.locator('#m-review').click();
  await expect(page.locator('#review-title')).toHaveText('Check routes');
}

async function openLine(page, id = 'woodlands-cbd') {
  await openCheckRoutes(page);
  await page.locator(`#rv-row-${id}`).click();
  await expect(page.locator('#review-title')).toHaveText('Do taxis go this way?');
  await expect(page.locator('.rv-decided')).toBeVisible();
}

async function toPreview(page, place = 'warwick') {
  await page.locator('#pill').click();
  await page.locator('#q').fill(place);
  await page.locator('#s-list .li').first().click();
  await expect(page.locator('#best')).toBeVisible();
}

test('Check routes lists the lines near you that need votes most; one line shows the ways riders suggested', async ({
  page,
}) => {
  await fakeServer(page);
  await openApp(page);
  await openCheckRoutes(page);
  await expect(page.locator('#review')).toContainText(
    'Riders vote on the real taxi routes. When enough riders agree, a route is confirmed for everyone.',
  );
  const rows = page.locator('#review .rv-row');
  // riders say it may be wrong: first; riders still deciding: next; never shares or chances, only people
  await expect(rows.nth(0)).toHaveAttribute('data-line', 'woodlands-cbd');
  await expect(rows.nth(0)).toContainText('CHECK');
  await expect(rows.nth(0)).toContainText('1 says yes, 4 say no');
  await expect(rows.nth(0).locator('.sr-only').last()).toHaveText(', riders say this may be wrong');
  await expect(rows.nth(1)).toHaveAttribute('data-line', 'woodlands-chatsworth');
  await expect(rows.nth(1)).toContainText('1 says yes, 1 says no');
  const list = await page.locator('#review').innerText();
  expect(list).not.toMatch(TIME_WORDS);
  expect(list).not.toContain('%');

  await rows.nth(0).click();
  await expect(page.locator('#review-title')).toHaveText('Do taxis go this way?');
  await expect(page.locator('#review-title')).toBeFocused();
  await expect(page.locator('.rv-line')).toContainText('Woodlands');
  await expect(page.locator('.rv-decided')).toHaveText('Riders say this route may be wrong. 1 says yes, 4 say no.');
  await expect(page.locator('#rv-yes')).toContainText('Yes, this way');
  await expect(page.locator('#rv-no')).toContainText('No');
  await expect(page.locator('#rv-way-way2aaaaaaa')).toContainText('Way 2: this one');
  await expect(page.locator('#rv-way-way2aaaaaaa')).toContainText('3 riders chose it');
  await expect(page.locator('#rv-way-way3bbbbbbb')).toContainText('Way 3: this one');
  await expect(page.locator('#rv-login')).toBeVisible(); // a guest: Log in, not forced

  // Back: to the list, on the row you opened; Back again: out to home
  await page.locator('#rv-back').click();
  await expect(page.locator('#review-title')).toHaveText('Check routes');
  await expect(page.locator('#rv-row-woodlands-cbd')).toBeFocused();
  await page.goBack();
  await expect.poll(() => view(page)).toBe('home');
});

test('a signed-in rider votes, says why not, picks a suggested way, says they rode it and removes the vote', async ({
  page,
}) => {
  const sent = await fakeServer(page, { me: ME });
  await openApp(page);
  await openLine(page);
  const votes = () => posted(sent, '/api/votes');

  await page.locator('#rv-yes').click();
  await expect(page.locator('#toast')).toContainText('Riders have now confirmed this route.');
  expect(votes().at(-1)).toEqual({ line: 'woodlands-cbd', choice: 'yes', rode: false });
  await expect(page.locator('#rv-yes')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.rv-mine')).toContainText('Your vote: Yes, this way.');
  // what riders decided shows everywhere at once: the line's tag is now the confirmed one
  await expect(page.locator('.rv-line .sr-only').last()).toHaveText(', confirmed by riders');

  await page.locator('#rv-no').click();
  await expect(page.locator('#rv-reason-other-road')).toBeVisible();
  await expect.poll(() => votes().length).toBe(2);
  expect(votes().at(-1)).toEqual({ line: 'woodlands-cbd', choice: 'no', rode: false });
  await page.locator('#rv-reason-other-road').click();
  await expect(page.locator('#rv-reason-other-road')).toHaveAttribute('aria-pressed', 'true');
  expect(votes().at(-1)).toEqual({ line: 'woodlands-cbd', choice: 'no', reason: 'other-road', rode: false });
  await expect(page.locator('.rv-mine')).toContainText('No: another road');

  await page.locator('#rv-rode').check();
  await expect.poll(() => votes().length).toBe(4);
  expect(votes().at(-1)).toEqual({ line: 'woodlands-cbd', choice: 'no', reason: 'other-road', rode: true });

  await page.locator('#rv-way-way2aaaaaaa').click();
  await expect(page.locator('#rv-way-way2aaaaaaa')).toHaveAttribute('aria-pressed', 'true');
  expect(votes().at(-1)).toEqual({ line: 'woodlands-cbd', choice: 's:way2aaaaaaa', rode: true });
  await expect(page.locator('.rv-mine')).toContainText('Your vote: Way 2.');

  await page.locator('#rv-remove').click();
  await expect(page.locator('#toast')).toContainText('Your vote is removed.');
  expect(sent.filter(r => r.method === 'DELETE').map(r => r.path)).toEqual(['/api/votes/woodlands-cbd']);
  await expect(page.locator('.rv-mine')).toHaveCount(0);
  await expect(page.locator('#review [aria-pressed=true]')).toHaveCount(0);
});

test('a guest who chooses is asked to log in, and no vote is sent', async ({ page }) => {
  const sent = await fakeServer(page);
  await openApp(page);
  await openLine(page);
  await page.locator('#rv-yes').click();
  await expect(page.locator('#signin')).toBeVisible();
  await expect(page.locator('#signin')).toContainText(SIGN_IN_TO_VOTE);
  await page.locator('#signin .signin-later').click();
  await expect(page.locator('#signin')).toBeHidden();
  await expect(page.locator('#rv-yes')).toHaveAttribute('aria-pressed', 'false');
  expect(posted(sent, '/api/votes')).toEqual([]);
});

test('what riders decided shows on home and on the route preview; a route links to checking it', async ({ page }) => {
  // riders confirmed every line: nothing says ESTIMATED any more
  await fakeServer(page, { reviews: Object.fromEntries(LINE_IDS.map(id => [id, { s: 'confirmed', y: 5, n: 0 }])) });
  await openApp(page);
  await expect(page.locator('#near .tagx.ok').first()).toBeVisible();
  await expect(page.locator('#near .tagx.est')).toHaveCount(0);
  await toPreview(page);
  await expect(page.locator('#sure')).toContainText('CONFIRMED BY RIDERS');
  await expect(page.locator('#sure')).not.toContainText('ESTIMATED');
  // "Is this route right?" opens the first taxi of the route; Back returns to the route
  const first = await page.locator('#also [data-action=review-line]').getAttribute('data-line');
  await page.locator('#also').getByRole('button', { name: 'Is this route right?' }).click();
  await expect(page.locator('#review-title')).toHaveText('Do taxis go this way?');
  await expect(page.locator('.rv-decided')).toHaveText('Riders confirmed this route. 5 say yes.');
  expect(LINE_IDS).toContain(first);
  await page.locator('#rv-back').click();
  await expect.poll(() => view(page)).toBe('preview');
});

test('a line riders say is wrong shows the CHECK warning on home, on the route and in Go mode', async ({ page }) => {
  await fakeServer(page, { reviews: Object.fromEntries(LINE_IDS.map(id => [id, { s: 'disputed', y: 0, n: 4 }])) });
  await openApp(page);
  await expect(page.locator('#near .tagx.check').first()).toHaveText('CHECK');
  await toPreview(page);
  await expect(page.locator('#sure')).toContainText('CHECK: riders say this may be wrong');
  await page.locator('#go').click();
  await page.getByRole('button', { name: 'Not now' }).click(); // no ride recording
  for (let i = 0; i < 6 && !(await page.locator('#instr-big').textContent()).startsWith('Taxi toward'); i++) {
    await page.locator('#next').click();
  }
  await expect(page.locator('#instr-est')).toHaveText('CHECK: riders say this may be wrong');
});

test.describe('320 px wide', () => {
  test.use({ viewport: { width: 320, height: 640 } });

  test('the CHECK warning is at least 12 px everywhere, and fits on the Go-mode card', async ({ page }) => {
    await fakeServer(page, { reviews: Object.fromEntries(LINE_IDS.map(id => [id, { s: 'disputed', y: 0, n: 4 }])) });
    await openApp(page);
    const px = locator => locator.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
    expect(await px(page.locator('#near .tagx.check').first()), 'home tag').toBeGreaterThanOrEqual(12);
    await toPreview(page);
    expect(await px(page.locator('#sure .sure.check')), 'preview badge').toBeGreaterThanOrEqual(12);
    await page.locator('#go').click();
    await page.getByRole('button', { name: 'Not now' }).click(); // no ride recording
    for (let i = 0; i < 6 && !(await page.locator('#instr-big').textContent()).startsWith('Taxi toward'); i++) {
      await page.locator('#next').click();
    }
    const badge = page.locator('#instr-est .sure.check');
    await expect(badge).toHaveText('CHECK: riders say this may be wrong');
    expect(await px(badge), 'Go-mode badge').toBeGreaterThanOrEqual(12);
    const card = await page.locator('#instr').boundingBox();
    const box = await badge.boundingBox();
    expect(box.x + box.width, 'inside the card').toBeLessThanOrEqual(card.x + card.width);
    expect(box.y + box.height, 'inside the card').toBeLessThanOrEqual(card.y + card.height);
    expect(await badge.evaluate(el => el.scrollWidth <= el.clientWidth), 'nothing cut off').toBe(true);
  });
});

test('route feedback: choose what it is about, a few words, and the map spot only when ticked', async ({ page }) => {
  const sent = await fakeServer(page);
  await openApp(page);
  const version = (await (await page.request.get('/version.json')).json()).version;

  // from the menu: nothing chosen yet, so Send asks what it is about and keeps the dialog open
  await page.locator('#menuBtn').click();
  await page.locator('#m-feedback').click();
  await expect(page.locator('#dlg-title')).toHaveText('Route feedback');
  await page.locator('#dlg-btns').getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('#fb-error')).toHaveText('Choose what it is about.');
  await expect(page.locator('#dialog')).toBeVisible();
  await page.getByText('Route is missing').click();
  await expect(page.locator('#fb-error')).toBeHidden();
  // a kind alone says nothing we can find (no words, no line, no spot): the server refuses that, so the app asks first
  await page.locator('#dlg-btns').getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('#fb-error')).toHaveText('Write a few words, or tick "Include this map spot".');
  await expect(page.locator('#fb-text')).toBeFocused();
  expect(posted(sent, '/api/feedback')).toEqual([]);
  const words = 'A taxi goes from Woodlands to Clairwood. Call me on 082 555 1234';
  await page.locator('#fb-text').fill(words);
  await expect(page.locator('#fb-count')).toHaveText(`${words.length} of 300`);
  await page.locator('#dlg-btns').getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('#toast')).toContainText('Thanks');
  expect(posted(sent, '/api/feedback')).toEqual([
    { kind: 'missing-route', v: version, text: 'A taxi goes from Woodlands to Clairwood. Call me on [number removed]' },
  ]);

  // about one line: it says which, and the map spot goes only because the box is ticked
  await openLine(page);
  await page.getByRole('button', { name: 'Tell us more about this route' }).click();
  await expect(page.locator('#dlg-body')).toContainText('About the taxi route');
  await expect(page.locator('input[name=fb-kind][value=wrong-route]')).toBeChecked();
  await expect(page.locator('#fb-spot')).not.toBeChecked();
  await page.locator('#fb-spot').check();
  await page.locator('#dlg-btns').getByRole('button', { name: 'Send' }).click();
  await expect.poll(() => posted(sent, '/api/feedback').length).toBe(2);
  const sentAbout = posted(sent, '/api/feedback')[1];
  expect(sentAbout).toMatchObject({ kind: 'wrong-route', line: 'woodlands-cbd', v: version });
  expect(sentAbout.text).toBeUndefined();
  expect(sentAbout.p).toHaveLength(2);
  expect(Math.abs(sentAbout.p[0] - 31)).toBeLessThan(0.3); // a spot in Durban, rounded
});

test('feedback that cannot be sent says why, and Try again keeps what was typed', async ({ page, problems }) => {
  let offline = true;
  const sent = await fakeServer(page, { fail: path => (path === '/api/feedback' && offline ? 'offline' : null) });
  await openApp(page);
  await page.locator('#menuBtn').click();
  await page.locator('#m-feedback').click();
  await page.getByText('Idea').click();
  await page.locator('#fb-text').fill('Show the rank names in isiZulu too');
  await page.locator('#dlg-btns').getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('#toast')).toContainText('No internet connection');
  offline = false;
  await page.locator('#toast').getByRole('button', { name: 'Try again' }).click();
  await expect(page.locator('#fb-text')).toHaveValue('Show the rank names in isiZulu too');
  await expect(page.locator('input[name=fb-kind][value=idea]')).toBeChecked();
  await page.locator('#dlg-btns').getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('#toast')).toContainText('Thanks');
  expect(posted(sent, '/api/feedback').map(b => b.kind)).toEqual(['idea', 'idea']);
  expectFailedLoads(problems);
});

test('a line that cannot load says why in plain words, and Try again loads it', async ({ page, problems }) => {
  let failing = 'offline';
  const sent = await fakeServer(page, { fail: path => (path.startsWith('/api/review/') ? failing : null) });
  await openApp(page);
  await openCheckRoutes(page);
  await page.locator('#rv-row-woodlands-cbd').click();
  await expect(page.locator('.rv-error')).toHaveText('No internet connection. Try again when you have signal.');
  failing = 'server';
  await page.locator('#rv-retry').click();
  await expect(page.locator('.rv-error')).toHaveText('Something went wrong on our side. Try again later.');
  failing = null;
  await page.locator('#rv-retry').click();
  await expect(page.locator('#rv-yes')).toBeVisible();
  expect(sent.filter(r => r.path === '/api/review/woodlands-cbd')).toHaveLength(3);
  expectFailedLoads(problems);
});

/** Go mode from Woodlands to Warwick (no recording), through every step to "Finish". */
async function rideToTheEnd(page) {
  await toPreview(page);
  const taxi = await page.locator('#also [data-action=review-line]').getAttribute('data-line');
  await page.locator('#go').click();
  await page.getByRole('button', { name: 'Not now' }).click(); // no ride recording
  await expect.poll(() => view(page)).toBe('ride');
  while ((await page.locator('#next').getAttribute('aria-label')) !== 'Finish') {
    const n = Number((await page.locator('#nav-step').textContent()).match(/^Step (\d+)/)[1]);
    await page.locator('#next').click();
    await expect(page.locator('#nav-step')).toHaveText(new RegExp(`^Step ${n + 1} of`));
  }
  await page.locator('#next').click();
  await expect(page.locator('#dlg-title')).toHaveText('You have arrived');
  await expect(page.locator('#dlg-body')).toContainText('Did the taxi go this way?');
  return taxi;
}

test('at the end of a ride, "Did the taxi go this way?" counts as the rider\'s vote, as someone who rode it', async ({
  page,
}) => {
  const sent = await fakeServer(page, { me: ME });
  await openApp(page);
  const taxi = await rideToTheEnd(page);
  await page.getByRole('button', { name: 'Yes, this way' }).click();
  await expect.poll(() => view(page)).toBe('preview');
  await expect.poll(() => posted(sent, '/api/votes')).toEqual([{ line: taxi, choice: 'yes', rode: true }]);
  await expect(page.locator('#toast')).toContainText('Your vote counts');
});

test('ending Go mode after the taxi, before the end, still asks about the taxi; before the taxi it does not', async ({
  page,
}) => {
  const sent = await fakeServer(page, { me: ME });
  await openApp(page);
  await toPreview(page);
  const taxi = await page.locator('#also [data-action=review-line]').getAttribute('data-line');
  // End while still walking to the taxi: nothing to ask
  await page.locator('#go').click();
  await page.getByRole('button', { name: 'Not now' }).click();
  await page.locator('#end').click();
  await expect.poll(() => view(page)).toBe('preview');
  await expect(page.locator('#dialog')).toBeHidden();
  // End after the taxi step
  await page.locator('#go').click();
  await expect.poll(() => view(page)).toBe('ride');
  while (!(await page.locator('#instr-big').textContent()).startsWith('Taxi toward'))
    await page.locator('#next').click();
  await page.locator('#next').click();
  await page.locator('#end').click();
  await expect(page.locator('#dlg-title')).toHaveText('Your taxi ride');
  await page.getByRole('button', { name: 'No, the route was wrong' }).click();
  await expect.poll(() => posted(sent, '/api/votes')).toEqual([{ line: taxi, choice: 'no', rode: true }]);
  await expect.poll(() => view(page)).toBe('preview');
});

test('a guest who says the route was wrong is not made to log in, but can, to make it count', async ({ page }) => {
  const sent = await fakeServer(page);
  await openApp(page);
  const taxi = await rideToTheEnd(page);
  await page.getByRole('button', { name: 'No, the route was wrong' }).click();
  await expect.poll(() => view(page)).toBe('preview');
  await expect(page.locator('#toast')).toContainText('Log in to make your answer count as a vote.');
  expect(posted(sent, '/api/votes')).toEqual([]);
  await page.locator('#toast').getByRole('button', { name: 'Log in' }).click();
  await expect(page.locator('#signin')).toContainText(SIGN_IN_TO_VOTE);
  await page.locator('#signin .signin-later').click();
  expect(posted(sent, '/api/votes')).toEqual([]);
  expect(LINE_IDS).toContain(taxi);
});

test('a recorded ride on the wrong route can be sent as the right way: points only, without its ends', async ({
  page,
  context,
}) => {
  await page.addInitScript(() => localStorage.setItem('hn-rec', 'true')); // said yes to recording before
  const sent = await fakeServer(page, { me: ME });
  await openApp(page);
  await toPreview(page, 'chatsworth centre');
  await expect(page.locator('#total')).toHaveText('1'); // one taxi: the recording is the path of that one line
  const taxi = await page.locator('#also [data-action=review-line]').getAttribute('data-line');
  await page.locator('#go').click();
  await expect.poll(() => view(page)).toBe('ride');
  // to the taxi step, then ride north 1.5 km (a fix every 30 m, about one a second like a phone)
  for (let i = 0; i < 6 && !(await page.locator('#instr-big').textContent()).startsWith('Taxi toward'); i++) {
    await page.locator('#next').click();
  }
  const at = m => ({ latitude: WOODLANDS.latitude + m / 110540, longitude: WOODLANDS.longitude, accuracy: 10 });
  for (let m = 0; m <= 1500; m += 30) {
    await context.setGeolocation(at(m));
    await page.waitForTimeout(250);
  }
  while ((await page.locator('#next').getAttribute('aria-label')) !== 'Finish') await page.locator('#next').click();
  await page.locator('#next').click();
  await page.getByRole('button', { name: 'No, the route was wrong' }).click();
  await expect(page.locator('#dlg-title')).toHaveText('Send this ride?');
  await expect(page.locator('#dlg-body')).toContainText(
    'Your ride without its first and last 200 m is shown to other riders as a suggested way, without your name.',
  );
  await page.getByRole('button', { name: 'Send my ride as the right way' }).click();
  await expect(page.locator('#toast')).toContainText('Riders can now vote on your way.');
  expect(posted(sent, '/api/votes')).toEqual([{ line: taxi, choice: 'no', rode: true }]);
  const [way] = posted(sent, '/api/suggestions');
  expect(Object.keys(way).sort()).toEqual(['line', 'pts']); // no times, accuracy or boarding place
  expect(way.line).toBe(taxi);
  expect(way.pts.length).toBeGreaterThanOrEqual(20);
  for (const p of way.pts) {
    expect(p).toHaveLength(2);
    const fromStart = (p[1] - WOODLANDS.latitude) * 110540;
    expect(fromStart).toBeGreaterThan(190); // the start is cut off
    expect(1500 - fromStart).toBeGreaterThan(190); // and the end
  }
  // and the ride file can still be shared from About, marked as "the taxi went another way"
  const ride = await page.evaluate(() => JSON.parse(localStorage.getItem('hn-lastRide')));
  expect(ride.wrong).toBe(true);
});

/** WCAG 2.2 AA findings (axe) and anything wider than the phone, as short lines that say what and where. */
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

for (const width of [320, 390]) {
  test(`Check routes and route feedback pass the accessibility checks at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 320 ? 640 : 844 });
    await fakeServer(page, { me: ME });
    await openApp(page);
    await openCheckRoutes(page);
    expect(await accessibilityProblems(page), 'the list').toEqual([]);
    await page.locator('#rv-row-woodlands-cbd').click();
    await page.locator('#rv-no').click();
    await expect(page.locator('#rv-reason-other-road')).toBeVisible();
    expect(await accessibilityProblems(page), 'one line, with the reasons').toEqual([]);
    await page.getByRole('button', { name: 'Tell us more about this route' }).click();
    await expect(page.locator('#fb-text')).toBeVisible();
    expect(await accessibilityProblems(page), 'the feedback dialog').toEqual([]);
  });
}
