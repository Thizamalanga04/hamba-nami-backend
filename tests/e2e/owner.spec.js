// The owner page: permit text -> roads in order -> a route on the real roads -> checked -> published; rider reviews
// (votes, other ways riders rode, "Use this way") and feedback from riders.
// The local server has no /api, so the API is answered here by a small fake server (fakeServer below); the real API
// is tested in tests/web/worker.test.js and tests/web/community.test.js.
import { readFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { test, expect } from './fixtures.js';

// made-up permit; the personal details must never reach the route
const PERMIT = `OPERATING LICENCE LKNKZN0146714
HOLDER: TEST PERSON   ID NO 7206125216081
TEL 031 555 1234
ROUTE 1
FROM (ORIGIN): MONTCLAIR TAXI RANK TO (DESTINATION): DURBAN CBD RANK
ROUTE: KENYON HOWDEN RD, SOUTH COAST RD, INKOSI ALBERT LUTHULI FWY. RETURN ON SAME ROUTE`;

const KEY = 'a-test-owner-key';
const network = JSON.parse(readFileSync(new URL('../../web/data/network.json', import.meta.url), 'utf8'));
const MONTCLAIR_CBD = network.lines.find(line => line.id === 'montclair-cbd');

/** A way a rider "rode": the estimated line's own path, every third point (what a phone records is sparser). */
const RIDDEN = MONTCLAIR_CBD.coords.filter((_, i, all) => i % 3 === 0 || i === all.length - 1);

/** Something riders said about Montclair -> Durban CBD: two other ways, three votes. */
const reviewOf = () => ({
  review: { s: 'open', y: 1, n: 2, top: 'way1aaaaaaa', wy: 1, wn: 2.5 },
  suggestions: [
    { id: 'way1aaaaaaa', pts: RIDDEN, votes: 2, at: Date.UTC(2026, 11, 20), hidden: false },
    { id: 'way2bbbbbbb', pts: RIDDEN.slice(0, 40), votes: 0, at: Date.UTC(2026, 11, 21), hidden: false },
  ],
  votes: [
    {
      acct: 'acct-sipho',
      name: 'Sipho',
      choice: 's:way1aaaaaaa',
      reason: 'other-road',
      rode: true,
      at: 1,
      blocked: false,
    },
    { acct: 'acct-thandi', name: 'Thandi', choice: 'yes', reason: null, rode: false, at: 2, blocked: false },
    { acct: 'acct-spam', name: 'Spammer', choice: 'no', reason: 'no-taxis', rode: false, at: 3, blocked: false },
  ],
});

/**
 * Answer /api/ like the live server would, from memory, and note what the page sent.
 * @param {import('@playwright/test').Page} page
 * @param {{ me?: object | null, sessionOwner?: boolean, feedback?: object[] }} [options]
 *   me: the rider signed in on this phone; sessionOwner: that rider's session opens the owner actions
 */
async function fakeServer(page, { me = null, sessionOwner = false, feedback = [] } = {}) {
  const sent = { posted: [], calls: [] };
  const state = { me, review: reviewOf(), feedback: [...feedback] };
  const ok = json => ({ json, headers: { 'Cache-Control': 'no-store' } });
  await page.route('**/api/**', async route => {
    const request = route.request();
    const method = request.method();
    const path = new URL(request.url()).pathname.replace(/^\/api\//, '');
    const auth = request.headers().authorization || '';
    const body = request.postData() ? request.postDataJSON() : null;
    sent.calls.push({ method, path, auth, body });
    const isOwner = auth === `Bearer ${KEY}` || (!auth && sessionOwner);
    if (path === 'me' && method === 'GET') return route.fulfill(ok({ me: state.me }));
    if (path === 'lines' && method === 'GET') return route.fulfill(ok({ lines: [], reviews: {} }));
    if (!isOwner) return route.fulfill({ status: 401, json: { error: 'That owner key is not right.' } });
    if (path === 'owner') return route.fulfill(ok({ ok: true, via: auth ? 'key' : 'account' }));
    if (path === 'me/owner' && method === 'POST') {
      state.me = { ...state.me, role: 'owner' };
      return route.fulfill(ok({ me: state.me }));
    }
    if (path === 'lines' && method === 'POST') {
      sent.posted.push(body);
      return route.fulfill(ok({ ok: true }));
    }
    if (path === 'owner/reviews') {
      return route.fulfill(
        ok({
          lines: [{ line: 'montclair-cbd', review: state.review.review, suggestions: 2, at: Date.UTC(2026, 11, 21) }],
        }),
      );
    }
    if (path === 'owner/review/montclair-cbd') return route.fulfill(ok(state.review));
    if (path.startsWith('owner/suggestions/') && method === 'DELETE') {
      const way = state.review.suggestions.find(s => s.id === path.split('/').pop());
      way.hidden = true;
      return route.fulfill(ok({ ok: true }));
    }
    if (path === 'owner/review/montclair-cbd/reset' && method === 'POST') {
      state.review = { review: { s: 'none', y: 0, n: 0, top: null, wy: 0, wn: 0 }, suggestions: [], votes: [] };
      return route.fulfill(ok({ ok: true }));
    }
    const block = /^owner\/accounts\/([^/]+)\/block$/.exec(path);
    if (block && method === 'POST') {
      for (const vote of state.review.votes) if (vote.acct === block[1]) vote.blocked = body.blocked;
      return route.fulfill(ok({ ok: true }));
    }
    if (path === 'owner/feedback') return route.fulfill(ok({ items: state.feedback }));
    if (path.startsWith('owner/feedback/') && method === 'DELETE') {
      state.feedback = state.feedback.filter(item => item.id !== path.split('/').pop());
      return route.fulfill(ok({ ok: true }));
    }
    return route.fulfill({ status: 404, json: { error: 'Not here.' } });
  });
  return sent;
}

/** Type the owner key in step 1 and check it. */
async function useKey(page) {
  await page.locator('#key').fill(KEY);
  await page.locator('#keyBtn').click();
  await expect(page.locator('#keyMsg')).toHaveText('Key OK. You can publish.');
}

/** Steps 2 and 3: permit text in, roads found, route drawn. */
async function drawPermit(page, text = PERMIT) {
  await page.locator('#text').fill(text);
  await page.locator('#readBtn').click();
  await expect(page.locator('#items li')).toHaveCount(3);
  await expect(page.locator('#from')).toHaveValue(/Montclair/i);
  await page.locator('#drawBtn').click();
  await expect(page.locator('#drawMsg')).toContainText(/\d+\.\d km, along 3 roads/);
  await expect(page.locator('#s-publish')).toBeVisible();
}

/**
 * Press a button that is aria-disabled, as a person can (a tap, or Enter): it stays pressable on purpose, to say why
 * it is blocked. Playwright's click() waits for such buttons to be enabled, so the press is made with the keyboard.
 */
async function pressBlocked(button) {
  await button.focus();
  await button.press('Enter');
}

/** Each accessibility problem as "rule: where", so a failure says what to fix. */
async function accessibilityProblems(page) {
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
  return result.violations.map(v => `${v.id}: ${v.nodes.map(n => n.target.join(' ')).join(', ')}`);
}

test('without the API the page says publishing works only on the live site', async ({ page, problems }) => {
  await page.route('**/api/lines', r => r.fulfill({ json: { lines: [] } }));
  await page.goto('owner');
  await page.locator('#key').fill(KEY);
  await page.locator('#keyBtn').click();
  await expect(page.locator('#keyMsg')).toHaveText('Publishing only works on the live site.');
  // no way in, so rider reviews and feedback wait for one
  await expect(page.locator('#reviews')).toContainText('Shows here once the owner key is checked in step 1.');
  await expect(page.locator('#inbox')).toContainText('Shows here once the owner key is checked in step 1.');

  // the local server's "404" for each API call is what this test is about, not a problem: it shows up as failed
  // responses and the browser's console lines for them. Anything else still fails the test.
  const expected = [/^HTTP 404 \S+\/api\//, /^console: Failed to load resource: .* 404 /];
  const unexpected = problems.filter(p => !expected.some(re => re.test(p)));
  problems.splice(0, problems.length, ...unexpected);
});

test('the photo of the permit can be taken with the camera or uploaded', async ({ page }) => {
  await fakeServer(page);
  await page.goto('owner');
  const camera = page.locator('#photoCamera');
  const upload = page.locator('#photoFile');
  await expect(camera).toHaveAttribute('type', 'file');
  await expect(camera).toHaveAttribute('accept', 'image/*');
  await expect(camera).toHaveAttribute('capture', 'environment');
  await expect(upload).toHaveAttribute('type', 'file');
  await expect(upload).toHaveAttribute('accept', 'image/*');
  await expect(upload).not.toHaveAttribute('capture', /.*/);
  // what people see and press: two labelled buttons, each a big enough target
  for (const [input, words] of [
    [camera, 'Take a photo'],
    [upload, 'Upload a photo'],
  ]) {
    const label = page.locator(`label[for="${await input.getAttribute('id')}"]`);
    await expect(label).toHaveText(words);
    const box = await label.boundingBox();
    expect(box.height).toBeGreaterThanOrEqual(48);
    await expect(page.getByLabel(words)).toHaveCount(1);
  }
});

test('typed permit text becomes a route along the listed roads, is checked, and publishes as verified', async ({
  page,
}) => {
  const sent = await fakeServer(page);
  await page.goto('owner');
  await useKey(page);
  await drawPermit(page);
  await expect(page.locator('#text')).not.toHaveValue(/7206125216081|555 1234|TEST PERSON/);
  await expect(page.locator('#items')).toContainText('Kenyon Howden Road');

  // the checklist: icon and words for each check, honest about what it cannot do
  const checks = page.locator('#checks li');
  await expect(checks).toHaveCount(5);
  await expect(page.locator('#checks .check.pass')).toHaveCount(4);
  await expect(page.locator('#checks .check.warn')).toContainText('No expiry date was found');
  await expect(page.locator('#checksNote')).toContainText('cannot look a permit up in the government’s register');
  await expect(page.locator('#statusNote')).toContainText('FROM A TAXI PERMIT');

  await page.locator('#seen').check();
  await page.locator('#pubBtn').click();
  await expect(page.locator('#pubMsg')).toContainText('live');
  expect(sent.posted.length).toBe(2);
  expect(JSON.stringify(sent.posted)).not.toMatch(/7206125216081|555 1234|TEST PERSON|LKNKZN/);
  for (const line of sent.posted) {
    expect(line.status).toBe('verified');
    expect(line.permit).toEqual({
      listed: expect.any(Array),
      checks: { document: 'pass', valid: 'warn', route: 'pass', connected: 'pass' },
      seen: true,
      validUntil: '',
    });
  }
  // the key goes with every owner request
  expect(sent.calls.filter(c => c.path === 'lines' && c.method === 'POST').every(c => c.auth === `Bearer ${KEY}`)).toBe(
    true,
  );
});

test('publishing waits for every check and the owner’s tick, and says why', async ({ page }) => {
  const sent = await fakeServer(page);
  await page.goto('owner');
  await useKey(page);
  const publish = page.locator('#pubBtn');

  // an expired permit: blocked even with the tick
  await drawPermit(page, `${PERMIT}\nVALID UNTIL 31/01/2020`);
  await expect(page.locator('#checks .check.fail')).toContainText('expired on 31 January 2020');
  await page.locator('#seen').check();
  await expect(publish).toHaveAttribute('aria-disabled', 'true');
  await expect(publish).toHaveAccessibleDescription(/Cannot publish yet\. It expired on 31 January 2020/);
  await pressBlocked(publish);
  await expect(page.locator('#h-checks')).toBeFocused();
  await expect(page.locator('#pubWhy')).toHaveClass(/bad/);
  expect(sent.posted).toEqual([]);

  // an in-date permit read again: the tick is about a permit, so it is asked for again
  await drawPermit(page, `${PERMIT}\nVALID UNTIL 31/12/2099`);
  await expect(page.locator('#checks .check.fail')).toHaveCount(0);
  await expect(page.locator('#seen')).not.toBeChecked();
  await expect(publish).toHaveAttribute('aria-disabled', 'true');
  await expect(page.locator('#pubWhy')).toHaveText(
    'Tick that you have seen the original permit, not only a photo of it.',
  );
  await pressBlocked(publish);
  await expect(page.locator('#seen')).toBeFocused();
  expect(sent.posted).toEqual([]);

  await page.locator('#seen').check();
  await expect(publish).not.toHaveAttribute('aria-disabled', /.*/);
  await expect(page.locator('#pubWhy')).toBeHidden();
  await publish.click();
  await expect(page.locator('#pubMsg')).toContainText('live');
  expect(sent.posted[0].permit.validUntil).toBe('2099-12');
  expect(sent.posted[0].permit.checks.valid).toBe('pass');
});

test('the owner signed in with their passkey needs no key', async ({ page }) => {
  const sent = await fakeServer(page, { me: { name: 'Thabo', role: 'owner' }, sessionOwner: true });
  await page.goto('owner');
  await expect(page.locator('#accountNote')).toContainText('Signed in as the owner (Thabo)');
  await expect(page.locator('#keyForm')).toBeHidden();
  // rider reviews load at once, and no key leaves the phone
  await expect(page.locator('#reviews')).toContainText('Montclair → Durban CBD');
  await drawPermit(page);
  await page.locator('#seen').check();
  await page.locator('#pubBtn').click();
  await expect(page.locator('#pubMsg')).toContainText('live');
  expect(sent.posted.length).toBe(2);
  expect(sent.calls.filter(c => c.path !== 'me').every(c => c.auth === '')).toBe(true);
});

test('a rider who is not the owner is never asked about the owner, and a right key offers to link the passkey', async ({
  page,
}) => {
  const sent = await fakeServer(page, { me: { name: 'Thabo', role: 'rider' } });
  await page.goto('owner');
  await expect(page.locator('#keyForm')).toBeVisible();
  await expect(page.locator('#linkOffer')).toBeHidden();
  await useKey(page);
  // no owner request went out without the key (it could count as a wrong key)
  expect(sent.calls.filter(c => c.path === 'owner' && c.auth !== `Bearer ${KEY}`)).toEqual([]);

  await expect(page.locator('#linkOffer')).toContainText('signed in to Hamba nami as Thabo');
  await page.getByRole('button', { name: 'Use my passkey next time' }).click();
  await expect(page.locator('#linkMsg')).toHaveText(
    'Linked. Next time this page opens with your passkey: no key needed.',
  );
  await expect(page.locator('#linkOffer')).toBeHidden();
  await expect(page.locator('#h-key')).toBeFocused();
  const link = sent.calls.find(c => c.path === 'me/owner');
  expect(link.method).toBe('POST');
  expect(link.auth).toBe(`Bearer ${KEY}`);
});

test('rider reviews: open a line, hide a way, block a rider, reset the votes', async ({ page }) => {
  const sent = await fakeServer(page);
  await page.goto('owner');
  await useKey(page);
  const row = page.locator('#reviews button[data-action="open"]');
  await expect(row).toContainText('Montclair → Durban CBD (Warwick ranks)');
  await expect(row).toContainText('Riders have not decided yet · 1 said yes · 2 said not this way · 2 other ways');
  await row.click();
  const detail = page.locator('#review');
  await expect(page.locator('#h-review')).toBeFocused();
  await expect(row).toHaveAttribute('aria-current', 'true');
  await expect(detail.locator('.way')).toHaveCount(2);
  await expect(detail.locator('.vote').first()).toContainText('Sipho: Way 1');
  await expect(detail.locator('.vote').first()).toContainText('Why: taxis take another road · Rode this taxi');

  // hide way 2, after saying what that does
  await detail.getByRole('button', { name: 'Hide way 2' }).click();
  await expect(page.locator('#dialog')).toContainText('its votes stop counting');
  await page.locator('#dlg-btns button', { hasText: 'Hide it' }).click();
  await expect(detail.locator('.way.is-hidden')).toContainText('Way 2');
  expect(sent.calls.some(c => c.method === 'DELETE' && c.path === 'owner/suggestions/way2bbbbbbb')).toBe(true);

  // block a rider, then unblock: focus stays on that rider's button
  await detail.getByRole('button', { name: 'Block Spammer' }).click();
  await expect(detail.getByRole('button', { name: 'Unblock Spammer' })).toBeFocused();
  await expect(detail.locator('.vote.is-blocked')).toContainText('Blocked: this vote counts for nothing');
  expect(sent.calls.find(c => c.path === 'owner/accounts/acct-spam/block').body).toEqual({ blocked: true });
  await detail.getByRole('button', { name: 'Unblock Spammer' }).click();
  await expect(detail.getByRole('button', { name: 'Block Spammer' })).toBeFocused();

  // reset: asked first, and nothing happens when the owner keeps the votes
  await detail.getByRole('button', { name: 'Reset votes' }).click();
  await page.locator('#dlg-btns button', { hasText: 'Keep them' }).click();
  expect(sent.calls.some(c => c.path.endsWith('/reset'))).toBe(false);
  await detail.getByRole('button', { name: 'Reset votes' }).click();
  await page.locator('#dlg-btns button', { hasText: 'Reset votes' }).click();
  await expect(detail).toContainText('No votes.');
  expect(sent.calls.some(c => c.method === 'POST' && c.path === 'owner/review/montclair-cbd/reset')).toBe(true);

  await detail.getByRole('button', { name: 'Close' }).click();
  await expect(detail).toBeHidden();
  await expect(row).toBeFocused();
});

test('“Use this way” draws the riders’ way on the real roads and publishes it as confirmed by riders', async ({
  page,
}) => {
  const sent = await fakeServer(page);
  await page.goto('owner');
  await useKey(page);
  await drawPermit(page); // a permit already in step 3: the owner is asked before the riders' way replaces it
  await page.locator('#reviews button[data-action="open"]').click();
  await page.getByRole('button', { name: 'Use this way (way 1)' }).click();
  await page.locator('#dlg-btns button', { hasText: 'Keep step 3' }).click();
  await expect(page.locator('#wayNote')).toBeHidden();
  await expect(page.locator('#items')).toContainText('Kenyon Howden Road');
  await page.getByRole('button', { name: 'Use this way (way 1)' }).click();
  await page.locator('#dlg-btns button', { hasText: 'Use this way' }).click();

  // step 3: the riders' way as map points, drawn along the roads; no way back (riders rode one direction)
  await expect(page.locator('#h-route')).toBeFocused();
  await expect(page.locator('#h-route')).toBeInViewport();
  await expect(page.locator('#wayNote')).toContainText('Way 1 that riders suggested for Montclair → Durban CBD');
  await expect(page.locator('#backField')).toBeHidden();
  await expect(page.locator('#drawMsg')).toHaveText(/^\d+\.\d km, through the \d+ points where riders rode\.$/);
  await expect(page.locator('#warn li')).toHaveCount(0);

  // step 4: no permit checks, but the owner must say they checked it on the map
  await expect(page.locator('#permitChecks')).toBeHidden();
  await expect(page.locator('#replacesFixed')).toHaveText(
    'It replaces the estimated route Montclair → Durban CBD (Warwick ranks).',
  );
  await expect(page.locator('#statusNote')).toContainText('CONFIRMED BY RIDERS');
  await expect(page.locator('#startName')).toHaveValue('Montclair');
  await expect(page.locator('#endName')).not.toHaveValue('');
  const publish = page.locator('#pubBtn');
  await expect(publish).toHaveAttribute('aria-disabled', 'true');
  await expect(page.locator('#pubWhy')).toHaveText('Tick that you checked this way on the map first.');
  await pressBlocked(publish);
  await expect(page.locator('#mapChecked')).toBeFocused();
  expect(sent.posted).toEqual([]);

  await page.locator('#mapChecked').check();
  await publish.click();
  await expect(page.locator('#pubMsg')).toContainText('The riders’ way is live.');
  expect(sent.posted.length).toBe(1);
  const [line] = sent.posted;
  expect(line.status).toBe('confirmed');
  expect(line.source).toBe('riders');
  expect(line.replaces).toEqual(['montclair-cbd']);
  expect(line.corridor).toBe('montclair-cbd');
  expect(line).not.toHaveProperty('permit');
  // the line follows the way the riders rode: about as long as it, not a detour
  expect(line.length_m / MONTCLAIR_CBD.length_m).toBeGreaterThan(0.95);
  expect(line.length_m / MONTCLAIR_CBD.length_m).toBeLessThan(1.07);

  // "Stop using this way" puts it away and goes back to the reviews
  await page.getByRole('button', { name: 'Stop using this way' }).click();
  await expect(page.locator('#s-route')).toBeHidden();
  await expect(page.locator('#s-publish')).toBeHidden();
  await expect(page.locator('#h-reviews')).toBeFocused();
});

test('feedback from riders: kind, words, line, spot on the map, and delete', async ({ page }) => {
  const feedback = [
    {
      id: 'fb2',
      kind: 'wrong-stop',
      line: 'montclair-cbd',
      text: 'The taxi stops at the garage, <b>not</b> the corner',
      p: [30.961, -29.924],
      v: '0.15.0',
      at: Date.UTC(2026, 11, 21, 12),
      name: 'Sipho',
    },
    { id: 'fb1', kind: 'idea', line: null, text: '', p: null, v: '0.15.0', at: Date.UTC(2026, 11, 20, 12), name: null },
  ];
  const sent = await fakeServer(page, { feedback });
  await page.goto('owner');
  await useKey(page);
  const items = page.locator('#inbox .fb');
  await expect(items).toHaveCount(2);
  const first = items.first();
  await expect(first.locator('.fb-kind')).toHaveText('Wrong stop');
  // the rider's words are shown as they wrote them, never as markup
  await expect(first.locator('.fb-text')).toHaveText('The taxi stops at the garage, <b>not</b> the corner');
  await expect(first.locator('.fb-meta')).toHaveText(
    'About Montclair → Durban CBD (Warwick ranks) · 21 Dec 2026 · App 0.15.0 · From Sipho',
  );
  await expect(first.getByRole('button', { name: /Show on map/ })).toBeVisible();
  await expect(items.nth(1).getByRole('button', { name: /Show on map/ })).toHaveCount(0);
  await first.getByRole('button', { name: /Show on map/ }).click();

  await first.getByRole('button', { name: /Delete/ }).click();
  await page.locator('#dlg-btns button', { hasText: 'Delete' }).click();
  await expect(items).toHaveCount(1);
  await expect(items.first().locator('.fb-kind')).toHaveText('Idea');
  expect(sent.calls.some(c => c.method === 'DELETE' && c.path === 'owner/feedback/fb2')).toBe(true);
  await expect(items.first().getByRole('button', { name: /Delete/ })).toBeFocused();
});

test('the owner page meets WCAG 2.2 AA (axe): the steps, the checklist, rider reviews and feedback', async ({
  page,
}) => {
  await fakeServer(page, {
    me: { name: 'Thabo', role: 'owner' },
    sessionOwner: true,
    feedback: [
      {
        id: 'fb1',
        kind: 'wrong-route',
        line: 'montclair-cbd',
        text: 'Goes via Bluff',
        p: null,
        v: '0.15.0',
        at: 1,
        name: null,
      },
    ],
  });
  await page.goto('owner');
  await expect(page.locator('#inbox .fb')).toHaveCount(1);
  expect(await accessibilityProblems(page)).toEqual([]);

  await page.locator('#reviews button[data-action="open"]').click();
  await expect(page.locator('#review .vote')).toHaveCount(3);
  await drawPermit(page);
  await expect(page.locator('#checks li')).toHaveCount(5);
  expect(await accessibilityProblems(page)).toEqual([]);
});
