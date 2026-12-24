// The owner dashboard: the left menu and its views (#overview, #coverage, #scan, #routes, #reviews, #feedback,
// #access); Coverage (by province, the most asked areas, routes riders sent: open, GPX, delete); Scan a permit (the camera or an uploaded photo -> the three-step checklist -> the route on the real roads -> published or
// updated); rider reviews (votes, other ways riders rode, "Use this way") and feedback from riders.
// The local server has no /api, so the API is answered here by a small fake server (fakeServer below); the real API
// is tested in tests/web/worker.test.js and tests/web/community.test.js. The photo reader (Tesseract) is replaced by
// a stand-in that "reads" a made-up permit (fakeReader below); the real reader is tested in tests/web/ocr.test.js.
import { readFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { test, expect } from './fixtures.js';

// made-up permit; the personal details must never reach the route
const PERMIT = `OPERATING LICENCE NO: LKNKZN0146714
HOLDER: TEST PERSON   ID NO 7206125216081
TEL 031 555 1234
PROVINCE: KWAZULU-NATAL   AREA: ETHEKWINI
ASSOCIATION: MONTCLAIR TAXI ASSOCIATION
ROUTE 1
FROM (ORIGIN): MONTCLAIR TAXI RANK TO (DESTINATION): DURBAN CBD RANK
ROUTE: KENYON HOWDEN RD, SOUTH COAST RD, INKOSI ALBERT LUTHULI FWY. RETURN ON SAME ROUTE`;
const NUMBER = 'LKNKZN0146714';
const PERSONAL = /7206125216081|555 1234|TEST PERSON/;

const KEY = 'a-test-owner-key';
const network = JSON.parse(readFileSync(new URL('../../web/data/network.json', import.meta.url), 'utf8'));
const MONTCLAIR_CBD = network.lines.find(line => line.id === 'montclair-cbd');
const CBD_MONTCLAIR = network.lines.find(
  line => line.corridor === MONTCLAIR_CBD.corridor && line.id !== MONTCLAIR_CBD.id,
);

/** A way a rider "rode": the estimated line's own path, every third point (what a phone records is sparser). */
const RIDDEN = MONTCLAIR_CBD.coords.filter((_, i, all) => i % 3 === 0 || i === all.length - 1);

/** The route of this permit, published before (both directions), as the owner's list has it: in place of the
    estimated lines on the same corridor, with the permit's fingerprint (ref) and last 4 characters. */
const OLD_OUT = {
  ...MONTCLAIR_CBD,
  id: 'permit-montclair-to-durban-cbd-old111',
  corridor: MONTCLAIR_CBD.corridor,
  replaces: [MONTCLAIR_CBD.id],
  status: 'verified',
  name: 'Montclair → Durban CBD (old)',
  toward: 'Durban CBD (Warwick ranks)',
  permit: {
    listed: ['Kenyon Howden Road'],
    published: '2026-11-02',
    validUntil: '2027-03',
    ref: 'fp-this-permit',
    ending: '6714',
    region: { province: 'KZN', area: 'eThekwini' },
    association: 'Montclair Taxi Association',
  },
};
const OLD_BACK = {
  ...CBD_MONTCLAIR,
  id: 'permit-durban-cbd-to-montclair-old222',
  corridor: MONTCLAIR_CBD.corridor,
  replaces: [CBD_MONTCLAIR.id],
  status: 'verified',
  name: 'Durban CBD → Montclair (old)',
  toward: 'Montclair',
  permit: OLD_OUT.permit,
};
/** Another permit's route on the same roads (another association's): this permit's update never replaces it. */
const RIVAL_PERMIT = {
  ...OLD_OUT.permit,
  ref: 'fp-another-permit',
  ending: '9031',
  association: 'Woodlands Taxi Association',
};
const RIVAL_OUT = {
  ...OLD_OUT,
  id: 'permit-montclair-to-durban-cbd-riv333',
  name: 'Montclair → Durban CBD (Woodlands)',
  permit: RIVAL_PERMIT,
};
const RIVAL_BACK = {
  ...OLD_BACK,
  id: 'permit-durban-cbd-to-montclair-riv444',
  name: 'Durban CBD → Montclair (Woodlands)',
  permit: RIVAL_PERMIT,
};
/** What /api/owner/permit-match says about a line (in the server's order: by id). */
const matchOf = line => ({ id: line.id, name: line.name, toward: line.toward });
/** Every published line, in the server's order (by id), as the owner's list has it. */
const byId = lines => [...lines].sort((a, b) => (a.id < b.id ? -1 : 1));

/** Something riders said about Montclair -> Durban CBD: two other ways, three votes. */
const reviewOf = () => ({
  review: { s: 'open', y: 1, n: 2, top: 'way1aaaaaaa', wy: 1, wn: 2.5, g: 1 },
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

/** A taxi route a rider sent from Johannesburg (no street map there), with a place name that looks like markup. */
const JHB_PTS = [
  [28.05, -26.2],
  [28.0, -26.22],
  [27.95, -26.25],
  [27.9, -26.26],
];
const JHB_ROUTE = {
  id: 'rt-jhb-1',
  province: 'GP',
  from: 'Bree rank',
  to: 'Soweto <b>Bara</b>',
  board: 'BARA',
  length_m: 18300,
  created: Date.UTC(2026, 11, 23),
  by: 'guest',
  a: JHB_PTS[0],
  b: JHB_PTS[JHB_PTS.length - 1],
};
/** One in Durban (on our street map), sent by a signed-in rider. */
const DBN_ROUTE = {
  id: 'rt-dbn-2',
  province: 'KZN',
  from: 'Montclair',
  to: 'Durban CBD',
  length_m: 14100,
  created: Date.UTC(2026, 11, 22),
  by: 'rider',
  a: RIDDEN[0],
  b: RIDDEN[RIDDEN.length - 1],
};
const CPT_PTS = [
  [18.42, -33.92],
  [18.5, -33.95],
];
const CPT_ROUTE = {
  id: 'rt-cpt-3',
  province: 'WC',
  from: 'Cape Town station',
  to: 'Bellville',
  length_m: 20200,
  created: Date.UTC(2026, 11, 21),
  by: 'rider',
  a: CPT_PTS[0],
  b: CPT_PTS[1],
};
const TRACKS = { [JHB_ROUTE.id]: JHB_PTS, [DBN_ROUTE.id]: RIDDEN, [CPT_ROUTE.id]: CPT_PTS };
/** What GET /api/owner/coverage answers: Gauteng needs the owner most, KwaZulu-Natal has permit routes. */
const coverageOf = () => ({
  provinces: {
    GP: { asks: 9, routes: 2, published: 0, confirmed: 0, disputed: 0, open: 0 },
    KZN: { asks: 3, routes: 1, published: 4, confirmed: 2, disputed: 1, open: 3 },
    WC: { asks: 0, routes: 1, published: 0, confirmed: 0, disputed: 0, open: 0 },
  },
  cells: [
    { c: [28.05, -26.2], province: 'GP', asks: 6 },
    { c: [30.95, -29.9], province: 'KZN', asks: 1 },
  ],
  routes: [JHB_ROUTE, DBN_ROUTE, CPT_ROUTE],
});

/**
 * Answer /api/ like the live server would, from memory, and note what the page sent.
 * @param {import('@playwright/test').Page} page
 * @param {{ me?: object | null, sessionOwner?: boolean, feedback?: object[], published?: object[],
 *   matches?: object[] | ((number: string) => object[]), publishError?: object, publishWait?: Promise<void> }} [options]
 *   me: the rider signed in on this phone; sessionOwner: that rider's session opens the owner actions;
 *   published: the owner's list of published routes; matches: what /api/owner/permit-match answers (for the number
 *   sent); publishError: POST /api/lines answers 400 with this body; publishWait: POST /api/lines answers once it is
 *   done
 */
async function fakeServer(
  page,
  {
    me = null,
    sessionOwner = false,
    feedback = [],
    published = [],
    matches = [],
    publishError,
    publishWait,
    coverage = coverageOf(),
    fares = {},
  } = {},
) {
  const state = { me, review: reviewOf(), feedback: [...feedback], coverage, fares: { ...fares } };
  // state: what the "server" holds now (a test may change it behind the page's back, as another phone would)
  const sent = { posted: [], calls: [], state };
  const ok = json => ({ json, headers: { 'Cache-Control': 'no-store' } });
  await page.route('**/api/**', async route => {
    const request = route.request();
    const method = request.method();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^\/api\//, '');
    const auth = request.headers().authorization || '';
    const body = request.postData() ? request.postDataJSON() : null;
    sent.calls.push({ method, path, url: url.href, auth, body });
    const isOwner = auth === `Bearer ${KEY}` || (!auth && sessionOwner);
    if (path === 'me' && method === 'GET') return route.fulfill(ok({ me: state.me }));
    if (path === 'lines' && method === 'GET') {
      // riders' list: no permit endings or fingerprints
      const lines = published.map(line => ({
        ...line,
        permit: line.permit && { ...line.permit, ending: undefined, ref: undefined },
      }));
      return route.fulfill(ok({ lines, reviews: {} }));
    }
    if (!isOwner) return route.fulfill({ status: 401, json: { error: 'That owner key is not right.' } });
    if (path === 'owner') return route.fulfill(ok({ ok: true, via: auth ? 'key' : 'account' }));
    if (path === 'owner/lines') return route.fulfill(ok({ lines: published }));
    if (path === 'owner/permit-match' && method === 'POST') {
      return route.fulfill(ok({ lines: typeof matches === 'function' ? matches(body.number) : matches }));
    }
    if (path === 'me/owner' && method === 'POST') {
      state.me = { ...state.me, role: 'owner' };
      return route.fulfill(ok({ me: state.me }));
    }
    if (path === 'lines' && method === 'POST') {
      if (publishWait) await publishWait;
      if (publishError) return route.fulfill({ status: 400, json: publishError });
      sent.posted.push(body);
      return route.fulfill(ok({ ok: true, id: body.id, length_m: body.length_m, replaced: body.replaces || [] }));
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
    if (path === 'owner/coverage') return route.fulfill(ok(state.coverage));
    const sentRoute = /^owner\/routes\/([^/]+)$/.exec(path);
    if (sentRoute && method === 'GET') {
      const found = state.coverage.routes.find(r => r.id === sentRoute[1]);
      if (!found) return route.fulfill({ status: 404, json: { error: 'That route is gone.' } });
      return route.fulfill(ok({ route: { ...found, pts: TRACKS[found.id] } }));
    }
    if (sentRoute && method === 'DELETE') {
      if (!state.coverage.routes.some(r => r.id === sentRoute[1])) {
        return route.fulfill({ status: 404, json: { error: 'That route is gone.' } });
      }
      state.coverage = { ...state.coverage, routes: state.coverage.routes.filter(r => r.id !== sentRoute[1]) };
      return route.fulfill(ok({ ok: true }));
    }
    if (path === 'owner/fares' && method === 'GET') return route.fulfill(ok({ fares: state.fares }));
    const fare = /^owner\/fares\/([^/]+)$/.exec(path);
    if (fare && method === 'PUT') {
      const kept = { ...body, line: fare[1], updated: Date.UTC(2026, 11, 24) };
      state.fares[fare[1]] = kept;
      return route.fulfill(ok({ ok: true, fare: kept }));
    }
    if (fare && method === 'DELETE') {
      delete state.fares[fare[1]];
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

/**
 * A stand-in for the photo reader: it "reads" this text from any photo, at 45% halfway through.
 * @param {import('@playwright/test').Page} page
 * @param {string} [text]
 */
async function fakeReader(page, text = PERMIT) {
  await page.addInitScript(words => {
    window.Tesseract = {
      createWorker: async (_lang, _mode, options) => ({
        recognize: async () => {
          options?.logger?.({ status: 'recognizing text', progress: 0.45 });
          await new Promise(resolve => setTimeout(resolve, 150));
          return { data: { text: words } };
        },
        terminate() {},
      }),
    };
  }, text);
}

/** Type the owner key in Owner access and check it. */
async function useKey(page) {
  await page.goto('owner#access');
  await page.locator('#key').fill(KEY);
  await page.locator('#keyBtn').click();
  await expect(page.locator('#keyMsg')).toHaveText('Key OK. You can publish.');
}

/** Scan a permit, step 1: type the permit's words, and go on to the checklist. */
async function typePermit(page, text = PERMIT) {
  if (!page.url().endsWith('#scan')) await page.goto('owner#scan');
  await page.getByRole('button', { name: 'Type the words' }).click();
  await page.locator('#text').fill(text);
  await page.getByRole('button', { name: 'Next: the checklist' }).click();
  await expect(page.locator('#step-check')).toBeVisible();
}

/** Step 2: confirm the three, as they were read. */
async function confirmChecklist(page) {
  for (const step of ['number', 'region', 'association']) await page.locator(`#${step}Ok`).click();
  await expect(page.locator('#checkCount')).toHaveText('3 of 3 checked');
}

/** Steps 1 to 3: permit text in, checklist confirmed, roads found, route drawn, on to step 4. */
async function drawPermit(page, text = PERMIT) {
  await typePermit(page, text);
  await confirmChecklist(page);
  await page.getByRole('button', { name: 'Next: the route' }).click();
  await expect(page.locator('#items li')).toHaveCount(3);
  await expect(page.locator('#from')).toHaveValue(/Montclair/i);
  await page.locator('#drawBtn').click();
  await expect(page.locator('#drawMsg')).toContainText(/\d+\.\d km, along 3 roads/);
  await page.locator('#routeNext').click();
  await expect(page.locator('#step-update')).toBeVisible();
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

// a fake camera (a moving test picture) that the browser allows without asking; software WebGL for the map, as in
// playwright.config.js (these launch options replace the config's)
test.use({
  launchOptions: {
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
    ],
  },
});

/**
 * The done screen is showing, with this heading (it is in the page all along, hidden until a route is live).
 * @param {import('@playwright/test').Page} page
 * @param {string} heading
 */
async function expectDone(page, heading) {
  await expect(page.locator('#step-done')).toBeVisible();
  await expect(page.locator('#h-done')).toHaveText(heading);
}

/** The "owner phone" note the rider app reads for its menu. */
const ownerDevice = page => page.evaluate(() => localStorage.getItem('hn.ownerDevice'));

test('without the API the page says publishing works only on the live site', async ({ page, problems }) => {
  await page.route('**/api/lines', r => r.fulfill({ json: { lines: [] } }));
  await page.goto('owner#access');
  await expect(page.locator('.chip.compact')).toHaveAttribute('data-state', 'locked');
  await page.locator('#key').fill(KEY);
  await page.locator('#keyBtn').click();
  await expect(page.locator('#keyMsg')).toHaveText('Publishing only works on the live site.');
  // no way in, so rider reviews and feedback wait for one
  await expect(page.locator('#reviews')).toContainText('Rider reviews show here once this page has owner access.');
  await expect(page.locator('#inbox')).toContainText('Feedback shows here once this page has owner access.');
  await page.goto('owner#overview');
  await expect(page.locator('#statReviewsNote')).toHaveText('Needs owner access');
  expect(await ownerDevice(page)).toBeNull();

  // the local server's "404" for each API call is what this test is about, not a problem: it shows up as failed
  // responses and the browser's console lines for them. Anything else still fails the test.
  const expected = [/^HTTP 404 \S+\/api\//, /^console: Failed to load resource: .* 404 /];
  const unexpected = problems.filter(p => !expected.some(re => re.test(p)));
  problems.splice(0, problems.length, ...unexpected);
});

test('the menu is on the left: a drawer on phones, a rail on wide screens, and each view has its own address', async ({
  page,
}) => {
  await fakeServer(page);
  await page.goto('owner');
  await expect(page.locator('#v-overview')).toBeVisible();
  await expect(page.locator('#h-overview')).toHaveText('Taxi routes');
  await expect(page.locator('#scanCard')).toContainText('Scan a taxi permit');

  // phone: the menu button is at the top left; the menu opens from the left and holds keyboard focus
  const button = page.getByRole('button', { name: 'Menu', exact: true });
  const box = await button.boundingBox();
  expect(box.x).toBeLessThan(24);
  expect(box.y).toBeLessThan(80);
  expect(box.width).toBeGreaterThanOrEqual(48);
  await expect(page.locator('#rail')).toBeHidden();
  await button.click();
  const drawer = page.locator('#drawer');
  await expect(drawer).toBeVisible();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await expect.poll(async () => (await drawer.boundingBox()).x).toBe(0); // it slides in from the left edge
  await expect(drawer.locator('[aria-current="page"]')).toBeFocused();
  for (let i = 0; i < 12; i++) await page.keyboard.press('Tab');
  expect(await page.evaluate(() => document.getElementById('drawer').contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();
  await expect(button).toBeFocused();
  await expect(button).toHaveAttribute('aria-expanded', 'false');

  // every view is in the menu, with "Back to the app"
  await button.click();
  for (const name of [
    'Overview',
    'Coverage',
    'Scan a permit',
    'Published routes',
    'Prices',
    'Rider reviews',
    'Feedback',
    'Owner access',
  ]) {
    await expect(drawer.getByRole('link', { name: new RegExp(`^${name}`) })).toBeVisible();
  }
  await expect(drawer.getByRole('link', { name: 'Back to the app' })).toHaveAttribute('href', './');
  await drawer.getByRole('link', { name: /^Published routes/ }).click();
  await expect(drawer).toBeHidden();
  await expect(page).toHaveURL(/#routes$/);
  await expect(page.locator('#v-routes')).toBeVisible();
  await expect(page.locator('#v-overview')).toBeHidden();
  await expect(page.locator('#h-routes')).toBeFocused();
  await expect(page).toHaveTitle(/Published routes/);

  // Back moves between views
  await page.goBack();
  await expect(page.locator('#v-overview')).toBeVisible();
  await page.goForward();
  await expect(page.locator('#v-routes')).toBeVisible();

  // #scan opens the scan at step 1
  await page.goto('owner#scan');
  await expect(page.locator('#step-photo')).toBeVisible();
  await expect(page.locator('#stepper [aria-current="step"]')).toContainText('Photo');
  await expect(page.locator('#stepper li')).toHaveCount(4);

  // wide screen: the same menu stays on the left, and the phone's bar goes
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.locator('#rail')).toBeVisible();
  await expect(button).toBeHidden();
  expect((await page.locator('#rail').boundingBox()).x).toBe(0);
  await expect(page.locator('#rail [data-nav="scan"]')).toHaveAttribute('aria-current', 'page');
  await page
    .locator('#rail')
    .getByRole('link', { name: /^Feedback/ })
    .click();
  await expect(page.locator('#v-feedback')).toBeVisible();
});

test('the camera is asked for only on a tap, shows a viewfinder, takes the photo and is switched off', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['camera']);
  await fakeServer(page);
  await fakeReader(page);
  // note every camera the page gets, to see that each one is switched off again
  await page.addInitScript(() => {
    const seen = { asked: 0, request: null, tracks: [] };
    window.cameraSeen = seen;
    const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async request => {
      seen.asked += 1;
      seen.request = request;
      const stream = await real(request);
      seen.tracks.push(...stream.getTracks());
      return stream;
    };
  });
  const live = () => page.evaluate(() => window.cameraSeen.tracks.filter(t => t.readyState === 'live').length);
  await page.goto('owner#scan');
  await expect(page.locator('#photoStart')).toContainText(
    'We will ask to use your camera. The photo stays on this phone; only the route is published.',
  );
  expect(await page.evaluate(() => window.cameraSeen.asked)).toBe(0);

  // Cancel switches it off
  await page.getByRole('button', { name: 'Use the camera' }).click();
  const camera = page.locator('#camera');
  await expect(camera).toBeVisible();
  expect(await page.evaluate(() => window.cameraSeen.request)).toEqual({
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
    audio: false,
  });
  await expect(camera).toContainText('Fit the whole permit in the frame. Good light, hold still.');
  await camera.getByRole('button', { name: 'Cancel' }).click();
  await expect(camera).toBeHidden();
  expect(await live()).toBe(0);

  // leaving the view switches it off too
  await page.getByRole('button', { name: 'Use the camera' }).click();
  await expect(camera).toBeVisible();
  await page.evaluate(() => (location.hash = 'overview'));
  await expect(camera).toBeHidden();
  expect(await live()).toBe(0);

  // the photo: the round button takes it, the camera goes off, and the photo is read on the phone
  await page.goto('owner#scan');
  await page.getByRole('button', { name: 'Use the camera' }).click();
  await expect(page.locator('video#camVideo')).toHaveJSProperty('readyState', 4);
  await expect(camera).toHaveClass(/is-live/);
  const shutter = camera.getByRole('button', { name: 'Take the photo' });
  const size = await shutter.boundingBox();
  expect(size.width).toBeGreaterThanOrEqual(72);
  await shutter.click();
  await expect(camera).toBeHidden();
  expect(await live()).toBe(0);
  expect(await page.evaluate(() => window.cameraSeen.tracks.length)).toBe(3);
  await expect(page.locator('#thumb')).toHaveAttribute('src', /^blob:/);
  await expect(page.locator('#ocrMsg')).toHaveText('Read. Check the words below, then go on to the checklist.');
  await expect(page.locator('#text')).toHaveValue(/MONTCLAIR TAXI RANK/);
  await expect(page.locator('#text')).not.toHaveValue(PERSONAL);

  // the checklist is filled in from the photo
  await page.getByRole('button', { name: 'Next: the checklist' }).click();
  await expect(page.locator('#permitNo')).toHaveValue(NUMBER);
  await expect(page.locator('#numberTag')).toHaveText('Read from the photo');
  await expect(page.locator('#province')).toHaveValue('KZN');
  await expect(page.locator('#area')).toHaveValue('eThekwini');
  await page.locator('#numberOk').click();
  await expect(page.locator('#regionTag')).toHaveText('Read from the photo');
  await page.locator('#regionOk').click();
  await expect(page.locator('#association')).toHaveValue('Montclair Taxi Association');
  await expect(page.locator('#associationTag')).toHaveText('Read from the photo');
  await expect(page.locator('#associationNone')).toBeHidden(); // the permit names one
});

test('the camera is switched off when the phone is put away while it is still being asked for', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['camera']);
  await fakeServer(page);
  // the phone's question stays open until the test lets it answer
  await page.addInitScript(() => {
    const seen = { tracks: [], answer: null };
    window.cameraSeen = seen;
    const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = request =>
      new Promise((resolve, reject) => {
        seen.answer = () =>
          real(request).then(stream => {
            seen.tracks.push(...stream.getTracks());
            resolve(stream);
          }, reject);
      });
  });
  const putAway = hidden =>
    page.evaluate(value => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => value });
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);
  await page.goto('owner#scan');
  await page.getByRole('button', { name: 'Use the camera' }).click();
  await expect(page.locator('#camMsg')).toHaveText('Asking to use the camera…');
  await putAway(true);
  await page.evaluate(() => window.cameraSeen.answer());
  await expect.poll(() => page.evaluate(() => window.cameraSeen.tracks.length)).toBeGreaterThan(0);
  await expect
    .poll(() => page.evaluate(() => window.cameraSeen.tracks.filter(t => t.readyState === 'live').length))
    .toBe(0);
  await expect(page.locator('#camera')).toBeHidden();
  await expect(page.locator('#camMsg')).toHaveText(
    'The camera was switched off when you left the page. Press Use the camera again.',
  );
  await putAway(false);
  await expect(page.getByRole('button', { name: 'Use the camera' })).toBeEnabled();
});

test('a blocked or busy camera is explained in plain words, with a way forward', async ({ page }) => {
  await fakeServer(page);
  await fakeReader(page);
  await page.addInitScript(() => {
    window.cameraError = 'NotAllowedError';
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('no', window.cameraError));
  });
  await page.goto('owner#scan');
  await page.getByRole('button', { name: 'Use the camera' }).click();
  const problem = page.locator('#camProblem');
  await expect(problem).toBeVisible();
  await expect(page.locator('#camProblemTitle')).toHaveText('The camera is blocked');
  await expect(page.locator('#camProblemTitle')).toBeFocused();
  const steps = page.locator('#camProblemSteps');
  // Chrome on Android has an icon (not always a lock) to the left of the address; the arrows between the taps are
  // read as "then"
  await expect(steps.locator('dd').first()).toHaveText(
    /Tap the icon to the left of the web address\s*, then Permissions, and turn Camera on\./,
  );
  await expect(steps.locator('dd').last()).toHaveText(
    /Tap aA next to the web address\s*, then Website Settings\s*, Camera\s*, Allow\./,
  );
  await expect(steps).toContainText('Then come back and press Try again.');
  await expect(problem.getByRole('button', { name: 'Try again' })).toBeVisible();
  await expect(problem.getByRole('button', { name: 'Use the phone’s camera app' })).toBeVisible();
  await expect(problem.getByRole('button', { name: 'Upload a photo' })).toBeVisible();
  // one main (green) button: the way forward that fits, first
  const main = problem.locator('.problem-btns .btn.solid:visible');
  await expect(main).toHaveCount(1);
  await expect(main).toHaveText('Try again');
  await expect(page.locator('#camera')).toBeHidden();

  // no camera at all: uploading a photo is the way forward
  await page.evaluate(() => (window.cameraError = 'NotFoundError'));
  await problem.getByRole('button', { name: 'Try again' }).click();
  await expect(page.locator('#camProblemTitle')).toHaveText('No camera found');
  await expect(main).toHaveCount(1);
  await expect(main).toHaveText('Upload a photo');
  await expect(problem.getByRole('button', { name: 'Try again' })).toHaveClass(/\bghost\b/);
  const order = await problem
    .locator('.problem-btns .btn:visible')
    .evaluateAll(buttons =>
      buttons.map(b => [b.textContent.trim(), b.getBoundingClientRect().top, b.getBoundingClientRect().left]),
    );
  const first = [...order].sort((a, b) => a[1] - b[1] || a[2] - b[2])[0][0];
  expect(first).toBe('Upload a photo');

  // another app has the camera
  await page.evaluate(() => (window.cameraError = 'NotReadableError'));
  await problem.getByRole('button', { name: 'Try again' }).click();
  await expect(page.locator('#camProblemTitle')).toHaveText('The camera is busy');
  await expect(page.locator('#camProblemSteps')).toBeHidden();
  await expect(main).toHaveCount(1);
  await expect(main).toHaveText('Try again');

  // uploading a photo goes the same way as the camera's
  await page.locator('#photoFile').setInputFiles({
    name: 'permit.jpg',
    mimeType: 'image/jpeg',
    buffer: readFileSync(new URL('../../web/icons/icon-192.png', import.meta.url)),
  });
  await expect(page.locator('#ocrMsg')).toHaveText('Read. Check the words below, then go on to the checklist.');
  await expect(problem).toBeHidden();
  await expect(page.locator('#text')).toHaveValue(/DURBAN CBD RANK/);

  // the owner fixes the association in the box: the checklist takes the fix, and the rest from the photo
  const box = page.locator('#text');
  await box.fill((await box.inputValue()).replace('MONTCLAIR TAXI ASSOCIATION', 'WOODLANDS TAXI ASSOCIATION'));
  await page.getByRole('button', { name: 'Next: the checklist' }).click();
  await expect(page.locator('#numberTag')).toHaveText('Read from the photo');
  await page.locator('#numberOk').click();
  await page.locator('#regionOk').click();
  await expect(page.locator('#association')).toHaveValue('Woodlands Taxi Association');
  await expect(page.locator('#associationTag')).toHaveText('Read from the text box');
});

test('the three-step checklist opens in order, says what was read, and needs all three confirmed', async ({ page }) => {
  const sent = await fakeServer(page);
  // no association on this permit: the third step has to be typed
  await typePermit(page, PERMIT.replace('ASSOCIATION: MONTCLAIR TAXI ASSOCIATION\n', ''));
  await expect(page.locator('#h-check')).toHaveText('Checklist');
  await expect(page.locator('#checkCount')).toHaveText('0 of 3 checked');
  const [number, region, association] = ['number', 'region', 'association'].map(s => page.locator(`#ck-${s}`));
  await expect(number).toHaveAttribute('data-state', 'open');
  await expect(region).toHaveAttribute('data-state', 'locked');
  await expect(association).toHaveAttribute('data-state', 'locked');
  await expect(page.locator('#permitNo')).toBeFocused();
  await expect(page.locator('#permitNo')).toHaveValue(NUMBER);
  await expect(page.locator('#numberTag')).toHaveText('Read from the text box');
  await expect(page.locator('#numberHelp')).toHaveText('Only the last 4 characters are kept. Riders never see it.');
  // the permit number in the app's own text face (I, l, 1, O and 0 told apart), with figures of one width
  for (const box of ['#permitNo', '#text']) {
    const font = await page
      .locator(box)
      .evaluate(el => [getComputedStyle(el).fontFamily, getComputedStyle(el).fontVariantNumeric]);
    expect(font[0]).toMatch(/^"?Hamba Text"?,/);
    expect(font[1]).toBe('tabular-nums');
  }

  // Next waits for all three, and says why
  const next = page.locator('#checkNext');
  await expect(next).toHaveAttribute('aria-disabled', 'true');
  await expect(next).toHaveAccessibleDescription('Check all three against the permit to go on: 3 still to check.');
  await pressBlocked(next);
  await expect(page.locator('#checkWhy')).toHaveClass(/bad/);
  await expect(page.locator('#permitNo')).toBeFocused();

  // a wrong number is refused in plain words
  await page.locator('#permitNo').fill('7206125216081');
  // changed by the owner: the tag says so at once
  await expect(page.locator('#numberTag')).toHaveText('Typed by you');
  await page.locator('#numberOk').click();
  await expect(page.locator('#numberMsg')).toHaveText('That looks like an ID or phone number. Type the permit number.');
  await page.locator('#permitNo').fill('');
  await page.locator('#numberOk').click();
  await expect(page.locator('#numberMsg')).toHaveText('Type the permit number.');
  await expect(number).toHaveAttribute('data-state', 'open');
  await page.locator('#permitNo').fill('lkn kzn 0146714');
  await page.locator('#permitNo').press('Enter');
  await expect(number).toHaveAttribute('data-state', 'done');
  await expect(page.locator('#numberValue')).toHaveText('LKN KZN 0146714');
  await expect(page.locator('#checkCount')).toHaveText('1 of 3 checked');

  // step 2 opens: province from the permit, the area as read
  await expect(region).toHaveAttribute('data-state', 'open');
  await expect(page.locator('#province')).toBeFocused();
  await expect(page.locator('#province option')).toHaveCount(9);
  await expect(page.locator('#province')).toHaveValue('KZN');
  await expect(page.locator('#area')).toHaveValue('eThekwini');
  await expect(page.locator('#regionTag')).toHaveText('Read from the text box');
  await page.locator('#area').fill('eThekwini ');
  await expect(page.locator('#regionTag')).toHaveText('Typed by you');
  await page.locator('#regionOk').click();
  await expect(page.locator('#regionValue')).toHaveText('KwaZulu-Natal · eThekwini');

  // step 3: not on the permit, so it is typed, and the owner is told where to find it out
  await expect(association).toHaveAttribute('data-state', 'open');
  await expect(page.locator('#associationTag')).toHaveText('Not found: type it from the permit');
  await expect(page.locator('#association')).toHaveAccessibleDescription(
    /If the permit names none, ask at the rank which association runs this route, and type its name\./,
  );
  await page.locator('#associationOk').click();
  await expect(page.locator('#associationMsg')).toHaveText('Type the taxi association.');
  // a person's name is not an association, and is never kept
  await page.locator('#association').fill('Sipho Dlamini');
  await expect(page.locator('#associationTag')).toHaveText('Typed by you');
  await page.locator('#associationOk').click();
  await expect(page.locator('#associationMsg')).toHaveText(
    'That looks like a person’s name. Type the association’s name as the permit says it (it says Association, Taxi or Forum).',
  );
  await expect(association).toHaveAttribute('data-state', 'open');
  await expect(page.locator('#checkCount')).toHaveText('2 of 3 checked');
  await page.locator('#association').fill('Montclair Taxi Association');
  await page.locator('#associationOk').click();
  await expect(page.locator('#checkCount')).toHaveText('3 of 3 checked');
  await expect(next).not.toHaveAttribute('aria-disabled', /.*/);
  await expect(next).toBeFocused();

  // "Change" opens that one step again, and Next waits for it
  await number.getByRole('button', { name: 'Change the permit number' }).click();
  await expect(number).toHaveAttribute('data-state', 'open');
  await expect(region).toHaveAttribute('data-state', 'done');
  await expect(page.locator('#checkCount')).toHaveText('2 of 3 checked');
  await expect(next).toHaveAttribute('aria-disabled', 'true');
  await page.locator('#numberOk').click();
  await expect(page.locator('#checkCount')).toHaveText('3 of 3 checked');

  // the number is never in the address, the phone's storage, or sent before publishing
  expect(page.url()).not.toContain('0146714');
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
  expect(stored).not.toContain('0146714');
  expect(sent.calls.filter(c => JSON.stringify(c).includes('0146714'))).toEqual([]);
});

test('a typed permit becomes a route along the listed roads and is published with the permit checklist', async ({
  page,
}) => {
  const sent = await fakeServer(page);
  await useKey(page);
  await typePermit(page);
  // the permit's words are not offered back by the phone's keyboard or autofill
  await expect(page.locator('#text')).toHaveAttribute('autocomplete', 'off');
  // honest about what is taken out of them
  await expect(page.locator('#textHelp')).toHaveText(
    'Fix any words read wrong. Names, ID and phone numbers we recognise are taken out. Delete any you still see.',
  );
  await confirmChecklist(page);
  await page.getByRole('button', { name: 'Next: the route' }).click();
  await page.locator('#drawBtn').click();
  await expect(page.locator('#drawMsg')).toContainText(/\d+\.\d km, along 3 roads/);
  // a new permit: the last step publishes (it updates only a permit that has a route)
  await expect(page.locator('#routeNext')).toHaveText('Next: publish');
  await expect(page.locator('#stepper li').last()).toContainText('Publish');
  // the roads the permit does not list: one line for each direction, and where they are when the owner asks
  const warn = page.locator('#warn > li');
  await expect(warn).toHaveCount(2);
  await expect(warn.first().locator(':scope > span')).toHaveText(
    /^\d+\.\d km on roads the permit does not list, shown in gold on the map\.$/,
  );
  await expect(warn.last().locator(':scope > span')).toHaveText(
    /^Way back: \d+\.\d km on roads the permit does not list/,
  );
  const where = warn.first().locator('details.gaps');
  await expect(where.locator('summary')).toHaveText(/^Where \(\d\)$/);
  await expect(where.locator('li').first()).toBeHidden();
  await where.locator('summary').click();
  await expect(where.locator('li').first()).toContainText(/Between .+ and .+: \d+\.\d km/);
  await expect(where).not.toContainText(/\b\d{5,}\b/); // no number-only road names
  await page.locator('#routeNext').click();
  await expect(page.locator('#step-update')).toBeVisible();
  await expect(page.locator('#text')).not.toHaveValue(PERSONAL);
  await expect(page.locator('#items')).toContainText('Kenyon Howden Road');

  // the sign riders look for on the taxi, in the names as they are typed
  const sign = page.locator('#signHelp');
  const endName = page.locator('#endName');
  const goesTo = await endName.inputValue();
  expect(goesTo).toBe('Durban CBD (Warwick ranks)');
  await expect(page.locator('#startName')).toHaveValue('Montclair');
  // as the rider app shows it: without "(Warwick ranks)"
  await expect(sign).toHaveText(
    'Riders look for this on the taxi: “Toward Durban CBD”. The way back shows “Toward Montclair”.',
  );
  await endName.fill('Clairwood');
  await expect(sign).toHaveText(
    'Riders look for this on the taxi: “Toward Clairwood”. The way back shows “Toward Montclair”.',
  );
  await endName.fill('');
  await expect(sign).toHaveText(
    'Riders look for where the route goes on the taxi. The way back shows where it starts.',
  );
  await endName.fill(goesTo);
  await expect(page.locator('#replaces')).toHaveAccessibleDescription(
    'Riders see this route in place of the one you choose here, such as the estimated one.',
  );

  // the permit checks: icon and words for each, honest about what they cannot do
  const checks = page.locator('#checks li');
  await expect(checks).toHaveCount(5);
  await expect(page.locator('#checks .check.pass')).toHaveCount(4);
  await expect(page.locator('#checks .check.warn')).toContainText('No expiry date was found');
  await expect(page.locator('#checksNote')).toContainText('cannot look a permit up in the government’s register');
  await expect(page.locator('#statusNote')).toContainText('FROM A TAXI PERMIT');
  await expect(page.locator('#pubBtn')).toHaveText('Publish route');

  await page.locator('#seen').check();
  await page.locator('#pubBtn').click();

  // the done screen says what riders will see, and when
  await expectDone(page, 'Route published');
  await expect(page.locator('#h-done')).toBeFocused();
  await expect(page.locator('#doneLede')).toHaveText('Riders get it the next time they open Hamba nami.');
  const summary = page.locator('#doneCard');
  await expect(summary).toContainText('FROM A TAXI PERMIT');
  await expect(summary).toContainText('Montclair → Durban CBD');
  await expect(summary).toContainText('Montclair Taxi Association');
  await expect(summary).toContainText('KwaZulu-Natal · eThekwini');
  await expect(summary).toContainText('Permit ending 6714');
  await expect(summary).toContainText('Both directions');
  await expect(summary).not.toContainText(NUMBER);
  await expect(page.locator('#stepper .seg[data-state="done"]')).toHaveCount(4);

  // both directions, each with the checklist; nothing personal
  expect(sent.posted.length).toBe(2);
  expect(JSON.stringify(sent.posted)).not.toMatch(PERSONAL);
  for (const line of sent.posted) {
    expect(line.status).toBe('verified');
    expect(line.permit).toEqual({
      listed: expect.any(Array),
      checks: { document: 'pass', valid: 'warn', route: 'pass', connected: 'pass' },
      seen: true,
      validUntil: '',
      number: NUMBER,
      region: { province: 'KZN', area: 'eThekwini' },
      association: 'Montclair Taxi Association',
      confirmed: { number: true, region: true, association: true },
    });
  }
  // the key goes with every owner request, and the number only in the body of the publish requests
  const owned = sent.calls.filter(c => c.path === 'lines' && c.method === 'POST');
  expect(owned.every(c => c.auth === `Bearer ${KEY}`)).toBe(true);
  expect(sent.calls.filter(c => c.url.includes('0146714'))).toEqual([]);

  // on to another permit, or the published routes
  await page.getByRole('link', { name: 'See published routes' }).click();
  await expect(page.locator('#v-routes')).toBeVisible();
  await page.goto('owner#scan');
  await expect(page.locator('#step-photo')).toBeVisible();
  await expect(page.locator('#text')).toHaveValue('');
});

test('a permit that already has a route updates it: each direction replaces its old one', async ({ page }) => {
  // another permit's route on the same roads is published too; the server names this permit's lines by id (the way
  // back first)
  const sent = await fakeServer(page, {
    published: byId([OLD_OUT, OLD_BACK, RIVAL_OUT, RIVAL_BACK]),
    matches: byId([OLD_OUT, OLD_BACK]).map(matchOf),
  });
  await useKey(page);
  await typePermit(page);
  await page.locator('#numberOk').click();
  // the note names the old route that runs the same way, and is said aloud
  await expect(page.locator('#matchNote')).toHaveText(
    'This permit already has a route: Montclair → Durban CBD (old). Publishing updates it.',
  );
  await expect(page.locator('#sr-polite')).toHaveText(
    'This permit already has a route: Montclair → Durban CBD (old). Publishing updates it.',
  );
  const match = sent.calls.find(c => c.path === 'owner/permit-match');
  expect(match.method).toBe('POST');
  expect(match.body).toEqual({ number: NUMBER });
  expect(match.url).not.toContain('0146714');

  await page.locator('#regionOk').click();
  await page.locator('#associationOk').click();
  await page.getByRole('button', { name: 'Next: the route' }).click();
  await expect(page.locator('#stepper li').last()).toContainText('Update');
  await page.locator('#drawBtn').click();
  await expect(page.locator('#drawMsg')).toContainText(/\d+\.\d km/);
  await expect(page.locator('#routeNext')).toHaveText('Next: update');
  await page.locator('#routeNext').click();
  await expect(page.locator('#replaces')).toHaveValue(OLD_OUT.id);
  await expect(page.locator('#h-update')).toHaveText('Update the route');
  await expect(page.locator('#pubBtn')).toHaveText('Update route');
  await page.locator('#seen').check();
  await page.locator('#pubBtn').click();
  await expectDone(page, 'Route updated');
  await expect(page.locator('#doneLede')).toContainText('It takes the place of the old route.');
  expect(sent.posted.map(line => line.replaces)).toEqual([[OLD_OUT.id], [OLD_BACK.id]]);
  expect(sent.posted.every(line => line.permit.number === NUMBER)).toBe(true);
  // the other permit's lines are never replaced or taken down
  const rivals = [RIVAL_OUT.id, RIVAL_BACK.id];
  expect(sent.posted.flatMap(line => line.replaces).filter(id => rivals.includes(id))).toEqual([]);
  expect(sent.calls.filter(c => c.method === 'DELETE' && rivals.some(id => c.path.includes(id)))).toEqual([]);

  // the owner's list shows each route's permit ending (riders' list never has it)
  await page.getByRole('link', { name: 'See published routes' }).click();
  const card = page.locator('#live .route-card').first();
  await expect(card).toContainText('Permit ending 6714');
  await expect(card).toContainText('Montclair Taxi Association');
  await expect(card).toContainText('KwaZulu-Natal · eThekwini');
  await expect(card).toContainText('Valid until March 2027');
  await expect(card.getByRole('button', { name: /Take down/ })).toBeVisible();
  await page.goto('owner#overview');
  await expect(page.locator('#statRoutes')).toHaveText('4');
});

test('on a locked page the key comes first: the permit is matched once it is typed, and its own way back replaced', async ({
  page,
}) => {
  // the server matched only the outward line; the way back is found by the permit's fingerprint in the owner's list,
  // never another permit's line that runs the same way
  const sent = await fakeServer(page, {
    published: byId([OLD_OUT, OLD_BACK, RIVAL_BACK]),
    matches: [matchOf(OLD_OUT)],
  });
  const matchCalls = () => sent.calls.filter(c => c.path === 'owner/permit-match').length;
  await page.goto('owner#scan');
  await expect(page.locator('#v-scan .access-slot #accessCard')).toBeVisible();
  await drawPermit(page);
  expect(matchCalls()).toBe(0);
  await expect(page.locator('#matchNote')).toBeHidden();
  await expect(page.locator('#pubBtn')).toHaveText('Publish route');
  await page.locator('#seen').check();

  // Publish while locked: the key box, with what to do
  await page.locator('#pubBtn').click();
  await expect(page.locator('#key')).toBeFocused();
  await expect(page.locator('#keyMsg')).toHaveText('Type the owner key here first, then press Publish route again.');
  expect(sent.posted).toEqual([]);
  await page.locator('#key').fill(KEY);
  await page.locator('#keyBtn').click();
  await expect(page.locator('#keyMsg')).toHaveText('Key OK. You can publish.');

  // with access, the server is asked about the permit, and its route goes in "It replaces"
  await expect.poll(matchCalls).toBe(1);
  await expect(page.locator('#replaces')).toHaveValue(OLD_OUT.id);
  await expect(page.locator('#pubBtn')).toHaveText('Update route');
  await page.locator('#pubBtn').click();
  await expectDone(page, 'Route updated');
  expect(sent.posted.map(line => line.replaces)).toEqual([[OLD_OUT.id], [OLD_BACK.id]]);
  expect(matchCalls()).toBe(1);
});

test('a permit with no way back of its own replaces no other permit’s line', async ({ page }) => {
  const sent = await fakeServer(page, {
    published: byId([OLD_OUT, RIVAL_BACK]),
    matches: [matchOf(OLD_OUT)],
  });
  await useKey(page);
  await drawPermit(page);
  await expect(page.locator('#replaces')).toHaveValue(OLD_OUT.id);
  await page.locator('#seen').check();
  await page.locator('#pubBtn').click();
  await expectDone(page, 'Route updated');
  // the way back stands in for the estimated line the old route left standing, not for the other permit's line
  expect(sent.posted.map(line => line.replaces)).toEqual([[OLD_OUT.id], [CBD_MONTCLAIR.id]]);
});

test('a matched route the owner’s list does not show yet is still offered in “It replaces”', async ({ page }) => {
  // the list was loaded before the route was published from another phone: the server's match names it all the same
  await fakeServer(page, { matches: [matchOf(OLD_OUT)] });
  await useKey(page);
  await drawPermit(page);
  await expect(page.locator('#replaces')).toHaveValue(OLD_OUT.id);
  await expect(page.locator('#replaces option:checked')).toHaveText(OLD_OUT.name);
  await expect(page.locator('#pubBtn')).toHaveText('Update route');
});

test('another permit number puts away what the last number’s match put in “It replaces”', async ({ page }) => {
  const sent = await fakeServer(page, {
    published: byId([OLD_OUT, OLD_BACK]),
    matches: number => (number === NUMBER ? byId([OLD_OUT, OLD_BACK]).map(matchOf) : []),
  });
  await useKey(page);
  await drawPermit(page);
  await expect(page.locator('#replaces')).toHaveValue(OLD_OUT.id);
  await expect(page.locator('#pubBtn')).toHaveText('Update route');

  // back to the checklist: the number was misread
  await page.locator('#updateBack').click();
  await page.locator('#routeBack').click();
  await page.getByRole('button', { name: 'Change the permit number' }).click();
  await page.locator('#permitNo').fill('LKNKZN0999999');
  await page.locator('#numberOk').click();
  await expect(page.locator('#matchNote')).toBeHidden();
  await expect(page.locator('#checkCount')).toHaveText('3 of 3 checked');
  await page.getByRole('button', { name: 'Next: the route' }).click();
  await expect(page.locator('#routeNext')).toHaveText('Next: publish');
  await page.locator('#routeNext').click();
  // the guess for a new route: the estimated line between the same ranks
  await expect(page.locator('#replaces')).toHaveValue(MONTCLAIR_CBD.id);
  await expect(page.locator('#pubBtn')).toHaveText('Publish route');
  await page.locator('#seen').check();
  await page.locator('#pubBtn').click();
  await expectDone(page, 'Route published');
  expect(sent.posted.map(line => line.replaces)).toEqual([[MONTCLAIR_CBD.id], [CBD_MONTCLAIR.id]]);
});

test('while a route is being sent the scan cannot be started again, and a published scan has nothing to lose', async ({
  page,
}) => {
  let answer;
  const sent = await fakeServer(page, { publishWait: new Promise(resolve => (answer = resolve)) });
  await useKey(page);
  await drawPermit(page);
  const unsaved = () => page.evaluate(async () => (await import('./js/owner/scan.js')).hasUnsavedWork());
  expect(await unsaved()).toBe(true);
  await expect(page.locator('#scanRestart')).toBeVisible();
  await page.locator('#seen').check();
  await page.locator('#pubBtn').click();
  await expect(page.locator('#pubMsg')).toHaveText('Publishing…');
  await expect(page.locator('#scanRestart')).toBeHidden();
  answer();
  await expectDone(page, 'Route published');
  expect(sent.posted.length).toBe(2);
  await expect(page.locator('#scanRestart')).toBeHidden();
  expect(await unsaved()).toBe(false);
});

test('the phone’s Back and Forward move between the steps of a scan', async ({ page }) => {
  await fakeServer(page);
  await useKey(page);
  await typePermit(page);
  await page.goBack();
  await expect(page.locator('#step-photo')).toBeVisible();
  await expect(page).toHaveURL(/#scan$/);
  await expect(page.locator('#text')).toHaveValue(/MONTCLAIR TAXI RANK/);
  await page.goForward();
  await expect(page.locator('#step-check')).toBeVisible();
  await confirmChecklist(page);
  await page.getByRole('button', { name: 'Next: the route' }).click();
  await expect(page.locator('#step-route')).toBeVisible();

  // the page's own Back goes back in the history too, so Forward comes back to the route
  await page.locator('#routeBack').click();
  await expect(page.locator('#step-check')).toBeVisible();
  await page.goForward();
  await expect(page.locator('#step-route')).toBeVisible();
  await page.goBack();
  await page.goBack();
  await expect(page.locator('#step-photo')).toBeVisible();

  // another view and back: the scan is still at its step; the overview offers to carry on
  await page.goto('owner#overview');
  await expect(page.locator('#scanResume a[href="#scan"]')).toHaveClass(/\bsolid\b/);
  await page.goBack();
  await expect(page.locator('#step-photo')).toBeVisible();
});

test('the region says what it rests on: a label on the permit, a place on the route, or nothing', async ({ page }) => {
  await fakeServer(page);
  await typePermit(page, PERMIT.replace('PROVINCE: KWAZULU-NATAL   AREA: ETHEKWINI\n', ''));
  await page.locator('#numberOk').click();
  await expect(page.locator('#regionTag')).toHaveText('Guessed from a place on the route: check it');
  await expect(page.locator('#ck-region')).not.toHaveClass(/is-found/);
  // the owner chose the province: their word now, not a guess
  await page.locator('#province').selectOption('GP');
  await expect(page.locator('#regionTag')).toHaveText('Typed by you');
  await page.locator('#checkBack').click();
  await page.locator('#text').fill('OPERATING LICENCE NO: LKNKZN0146714\nROUTE 1\nFROM A TOWN TO ANOTHER TOWN');
  await page.getByRole('button', { name: 'Next: the checklist' }).click();
  await page.locator('#numberOk').click();
  await expect(page.locator('#regionTag')).toHaveText('Not found: choose it');
});

test('publishing waits for every check and the owner’s tick, and shows the server’s own words', async ({ page }) => {
  const sent = await fakeServer(page);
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

  // an in-date permit, after "Start again": the tick is about a permit, so it is asked for again
  await page.getByRole('button', { name: 'Start again' }).click();
  await expect(page.locator('#dialog')).toContainText('Nothing has been published.');
  await page.locator('#dlg-btns button', { hasText: 'Start again' }).click();
  await expect(page.locator('#step-photo')).toBeVisible();
  await expect(page.locator('#text')).toHaveValue('');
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
  await expectDone(page, 'Route published');
  await expect(page.locator('#doneCard')).toContainText('Valid until December 2099');
  expect(sent.posted[0].permit.validUntil).toBe('2099-12');
  expect(sent.posted[0].permit.checks.valid).toBe('pass');
});

test('a listed road the drawn route does not use is named, and the route check says Look again', async ({ page }) => {
  const sent = await fakeServer(page);
  await useKey(page);
  // Bluff Road only crosses the way from Kenyon Howden Road to South Coast Road
  await typePermit(
    page,
    PERMIT.replace('KENYON HOWDEN RD, SOUTH COAST RD', 'KENYON HOWDEN RD, BLUFF RD, SOUTH COAST RD'),
  );
  await confirmChecklist(page);
  await page.getByRole('button', { name: 'Next: the route' }).click();
  await expect(page.locator('#items li')).toHaveCount(4);
  await expect(page.locator('#from')).toHaveValue(/Montclair/i);
  await page.locator('#drawBtn').click();
  await expect(page.locator('#drawMsg')).toContainText(/\d+\.\d km, along 3 of the 4 roads from the permit/);
  const bluff = page.locator('#items .item', { hasText: 'Bluff Road' });
  await expect(bluff).toHaveClass(/\bunused\b/);
  await expect(bluff).toContainText('The drawn route does not use it: check the order, or remove it');
  await expect(bluff).not.toContainText('0.0 km');
  await expect(page.locator('#warn > li').first()).toHaveText(
    'The drawn route does not use Bluff Road. Check the order of the roads, or remove it.',
  );

  // the checks agree with the list: Look again, naming the road, never OK
  await page.locator('#routeNext').click();
  const onMap = page.locator('#checks .check', { hasText: 'Its route is on the map' });
  await expect(onMap).toHaveClass(/\bwarn\b/);
  await expect(onMap).toContainText('Look again');
  await expect(onMap).toContainText('The drawn route does not use Bluff Road.');
  await expect(onMap).not.toContainText(/\bOK\b/);
  await page.locator('#seen').check();
  await page.locator('#pubBtn').click();
  await expectDone(page, 'Route published');
  expect(sent.posted[0].permit.checks.route).toBe('warn');
});

test('a phone held sideways: the viewfinder frame fills the height, and the map sits beside the road list', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['camera']);
  await fakeServer(page);
  await useKey(page);

  // the viewfinder: the frame as tall as the room under the words, the buttons on the right, the corners apart
  await page.setViewportSize({ width: 568, height: 320 });
  await page.goto('owner#scan');
  await page.getByRole('button', { name: 'Use the camera' }).click();
  await expect(page.locator('#camera')).toHaveClass(/is-live/);
  const frame = await page.locator('.cam-frame').boundingBox();
  const corner = await page.locator('.cam-frame .tl').boundingBox();
  const hint = await page.locator('.cam-hint').boundingBox();
  const shutter = await page.locator('#shutter').boundingBox();
  expect(frame.height).toBeGreaterThan(200);
  expect(frame.y).toBeGreaterThanOrEqual(hint.y + hint.height);
  expect(frame.y + frame.height).toBeLessThanOrEqual(320);
  expect(corner.width).toBeLessThanOrEqual(frame.width / 4);
  expect(shutter.x).toBeGreaterThanOrEqual(frame.x + frame.width);
  await page.locator('#camCancel').click();
  await expect(page.locator('#camera')).toBeHidden();

  // the route step: the map beside the form, and nothing held at the top of the screen
  await page.setViewportSize({ width: 667, height: 375 });
  await typePermit(page);
  await confirmChecklist(page);
  await page.getByRole('button', { name: 'Next: the route' }).click();
  await expect(page.locator('#items li')).toHaveCount(3);
  const map = await page.locator('#slot-route').boundingBox();
  const panel = await page.locator('.route-panel').boundingBox();
  expect(map.x + map.width).toBeLessThanOrEqual(panel.x);
  expect(await page.locator('.topbar').evaluate(el => getComputedStyle(el).position)).not.toBe('sticky');
  // with the keyboard up only a strip of the screen is left: a road box typed in stays in view, uncovered
  await page.setViewportSize({ width: 667, height: 170 });
  await page.locator('#addRoad').focus();
  const hit = await page.evaluate(() => {
    const box = document.getElementById('addRoad').getBoundingClientRect();
    return document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)?.id;
  });
  expect(hit).toBe('addRoad');
});

test('on a wide screen every step of a scan keeps one column: the title, the steps and Start again stay put', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await fakeServer(page);
  // locked: "Locked" is said once (the menu's chip)
  await page.goto('owner#overview');
  await expect(page.locator('#v-overview #accessCard')).toBeVisible();
  await expect(page.locator('.chip-text:visible', { hasText: /^Locked$/ })).toHaveCount(1);

  await useKey(page);
  await page.goto('owner#scan');
  const column = async () => {
    const title = await page.locator('#h-scan').boundingBox();
    const steps = await page.locator('#stepper').boundingBox();
    return { title: title.x, steps: [steps.x, steps.width] };
  };
  const photo = await column();
  await typePermit(page);
  const restart = await page.locator('#scanRestart').boundingBox();
  expect(await column()).toEqual(photo);
  await confirmChecklist(page);
  await page.getByRole('button', { name: 'Next: the route' }).click();
  await expect(page.locator('#step-route')).toBeVisible();
  expect(await column()).toEqual(photo);
  expect((await page.locator('#scanRestart').boundingBox()).x).toBe(restart.x);
});

test('the server’s reason for refusing a route is shown as it said it', async ({ page }) => {
  await fakeServer(page, { publishError: { error: 'Check the permit number: it is too short.' } });
  await useKey(page);
  await drawPermit(page);
  await page.locator('#seen').check();
  await page.locator('#pubBtn').click();
  await expect(page.locator('#pubMsg')).toHaveText('Nothing was published. Check the permit number: it is too short.');
  await expect(page.locator('#step-update')).toBeVisible();
});

test('the owner signed in with their passkey needs no key, and the phone is marked as the owner’s', async ({
  page,
}) => {
  const sent = await fakeServer(page, { me: { name: 'Thabo', role: 'owner' }, sessionOwner: true });
  await page.goto('owner');
  await expect(page.locator('#rail .chip')).toHaveText(/Signed in as the owner/);
  await expect(page.locator('.chip.compact')).toHaveAttribute('data-state', 'account');
  await expect.poll(() => ownerDevice(page)).toBe('1');
  await expect(page.locator('#accessCard')).toBeHidden(); // in Owner access, not on the overview
  await expect(page.locator('#statReviews')).toHaveText('1');
  await page.goto('owner#access');
  await expect(page.locator('#accountNote')).toContainText('Signed in as the owner (Thabo)');
  await expect(page.locator('#keyForm')).toBeHidden();
  // rider reviews load at once, and no key leaves the phone
  await expect(page.locator('#reviews')).toContainText('Montclair → Durban CBD');
  await drawPermit(page);
  await page.locator('#seen').check();
  await page.locator('#pubBtn').click();
  await expectDone(page, 'Route published');
  expect(sent.posted.length).toBe(2);
  expect(sent.calls.filter(c => c.path !== 'me').every(c => c.auth === '')).toBe(true);
});

test('without owner access the key card comes first; a kept key opens the page, and can be forgotten', async ({
  page,
}) => {
  await fakeServer(page);
  await page.goto('owner#reviews');
  // locked: the key card is at the top of the view on screen
  await expect(page.locator('.chip.compact')).toHaveAttribute('data-state', 'locked');
  await expect(page.locator('#v-reviews #accessCard')).toBeVisible();
  await page.locator('#key').fill(KEY);
  await page.locator('#keyKeep').check();
  await page.locator('#keyBtn').click();
  await expect(page.locator('#keyMsg')).toHaveText('Key OK. You can publish.');
  await expect(page.locator('.chip.compact')).toHaveAttribute('data-state', 'key');
  await expect(page.locator('#reviews')).toContainText('Montclair → Durban CBD');
  expect(await ownerDevice(page)).toBe('1');

  // the key kept on this phone is checked when the page opens: no typing
  await page.goto('owner');
  await expect(page.locator('.chip.compact')).toHaveAttribute('data-state', 'key');
  await expect(page.locator('#accessCard')).toBeHidden();
  await expect(page.locator('#statReviews')).toHaveText('1');

  // forgetting it locks the page, and takes the owner note off the phone
  await page.goto('owner#access');
  await page.getByRole('button', { name: 'Forget the key on this phone' }).click();
  await expect(page.locator('.chip.compact')).toHaveAttribute('data-state', 'locked');
  await expect(page.locator('#key')).toHaveValue('');
  expect(await ownerDevice(page)).toBeNull();
  expect(await page.evaluate(() => localStorage.getItem('hn-owner-key'))).toBeNull();
  await page.goto('owner#overview');
  await expect(page.locator('#v-overview #accessCard')).toBeVisible();
  // "Locked" is said once (the bar's chip), not again under the heading
  await expect(page.locator('.chip-text:visible', { hasText: /^Locked$/ })).toHaveCount(1);
});

test('a wrong key is refused, and the page stays locked', async ({ page }) => {
  await fakeServer(page);
  await page.goto('owner#access');
  await page.locator('#key').fill('not-the-key');
  await page.locator('#keyBtn').click();
  await expect(page.locator('#keyMsg')).toHaveText('That owner key is not right. Check it in Owner access.');
  await expect(page.locator('.chip.compact')).toHaveAttribute('data-state', 'locked');
  expect(await ownerDevice(page)).toBeNull();
});

test('a rider who is not the owner is never asked about the owner, and a right key offers to link the passkey', async ({
  page,
}) => {
  const sent = await fakeServer(page, { me: { name: 'Thabo', role: 'rider' } });
  await page.goto('owner#access');
  await expect(page.locator('#keyForm')).toBeVisible();
  await expect(page.locator('#linkOffer')).toBeHidden();
  await page.locator('#key').fill(KEY);
  await page.locator('#keyBtn').click();
  await expect(page.locator('#keyMsg')).toHaveText('Key OK. You can publish.');
  // no owner request went out without the key (it could count as a wrong key)
  expect(sent.calls.filter(c => c.path.startsWith('owner') && c.auth !== `Bearer ${KEY}`)).toEqual([]);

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
  await useKey(page);
  await page.goto('owner#reviews');
  const row = page.locator('#reviews button[data-action="open"]');
  await expect(row).toContainText('Montclair → Durban CBD (Warwick ranks)');
  await expect(row).toContainText('Riders have not decided yet · 1 said yes · 2 said not this way · 2 other ways');
  // guests (a guest pass, no account) are counted apart from riders
  await expect(row).toContainText('2 other ways · 2 riders, 1 guest');
  await row.click();
  const detail = page.locator('#review');
  await expect(page.locator('#h-review')).toBeFocused();
  await expect(page.locator('#reviewPane')).toBeVisible();
  await expect(page.locator('#slot-review #map')).toBeAttached();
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
  await expect(page.locator('#reviewPane')).toBeHidden();
  await expect(row).toBeFocused();
});

test('“Use this way” draws the riders’ way on the real roads and publishes it as confirmed by riders', async ({
  page,
}) => {
  const sent = await fakeServer(page);
  await useKey(page);
  // a scan at the checklist (no route drawn yet): the owner is asked before the riders' way puts it away
  await typePermit(page);
  await page.goto('owner#reviews');
  await page.locator('#reviews button[data-action="open"]').click();
  await page.getByRole('button', { name: 'Use this way (way 1)' }).click();
  await expect(page.locator('#dialog')).toContainText('Use way 1 for the route?');
  await expect(page.locator('#dialog')).toContainText('its photo, checklist and route are put away');
  await page.locator('#dlg-btns button', { hasText: 'Keep my scan' }).click();
  await expect(page.locator('#v-reviews')).toBeVisible();
  await page.getByRole('button', { name: 'Use this way (way 1)' }).click();
  await page.locator('#dlg-btns button', { hasText: 'Use this way' }).click();

  // the route step: two steps for a riders' way; the way as map points, drawn along the roads; no way back
  await expect(page).toHaveURL(/#scan$/);
  await expect(page.locator('#h-route')).toBeFocused();
  await expect(page.locator('#h-route')).toBeInViewport();
  await expect(page.locator('#stepper li')).toHaveCount(2);
  await expect(page.locator('#h-scan')).toHaveText('Publish a riders’ way');
  await expect(page.locator('#wayNote')).toContainText('Way 1 that riders suggested for Montclair → Durban CBD');
  await expect(page.locator('#backField')).toBeHidden();
  await expect(page.locator('#drawMsg')).toHaveText(/^\d+\.\d km, through the \d+ points where riders rode\.$/);
  await expect(page.locator('#warn li')).toHaveCount(0);
  await page.getByRole('button', { name: 'Next: publish' }).click();

  // no permit checks, but the owner must say they checked it on the map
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
  await expectDone(page, 'Route published');
  await expect(page.locator('#doneCard')).toContainText('CONFIRMED BY RIDERS');
  await expect(page.locator('#doneCard')).toContainText('One direction');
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
  await page.getByRole('button', { name: 'Back to rider reviews' }).click();
  await expect(page.locator('#v-reviews')).toBeVisible();
  // published: using another way asks nothing; the permit scan that was put away is gone
  await page.getByRole('button', { name: 'Use this way (way 1)' }).click();
  await expect(page.locator('#h-route')).toBeFocused();
  await expect(page.locator('#dialog')).toBeHidden();
  await page.getByRole('button', { name: 'Stop using this way' }).click();
  await page.goto('owner#scan');
  await expect(page.locator('#step-photo')).toBeVisible();
  await expect(page.locator('#text')).toHaveValue('');
});

test('“Stop using this way” puts the riders’ way away and goes back to the reviews', async ({ page }) => {
  await fakeServer(page);
  await useKey(page);
  await page.goto('owner#reviews');
  await page.locator('#reviews button[data-action="open"]').click();
  await page.getByRole('button', { name: 'Use this way (way 1)' }).click();
  await expect(page.locator('#h-route')).toBeFocused();
  await page.getByRole('button', { name: 'Stop using this way' }).click();
  await expect(page.locator('#v-reviews')).toBeVisible();
  await expect(page.locator('#h-reviews')).toBeFocused();
  await page.goto('owner#scan');
  await expect(page.locator('#step-photo')).toBeVisible();
  await expect(page.locator('#stepper li')).toHaveCount(4);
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
  await useKey(page);
  await page.goto('owner#feedback');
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
  await expect(page.locator('#slot-feedback')).toBeHidden();
  await first.getByRole('button', { name: /Show on map/ }).click();
  await expect(page.locator('#slot-feedback')).toBeVisible();

  await first.getByRole('button', { name: /Delete/ }).click();
  await page.locator('#dlg-btns button', { hasText: 'Delete' }).click();
  await expect(items).toHaveCount(1);
  await expect(items.first().locator('.fb-kind')).toHaveText('Idea');
  expect(sent.calls.some(c => c.method === 'DELETE' && c.path === 'owner/feedback/fb1')).toBe(false);
  expect(sent.calls.some(c => c.method === 'DELETE' && c.path === 'owner/feedback/fb2')).toBe(true);
  await expect(items.first().getByRole('button', { name: /Delete/ })).toBeFocused();
});

test('coverage: provinces sorted by need, asked areas link to OpenStreetMap, a rider’s route opens, GPX, delete', async ({
  page,
}) => {
  const sent = await fakeServer(page);
  await useKey(page);
  await page.goto('owner');
  // the overview names the province that needs the owner most
  await expect(page.locator('#statCoverage')).toHaveText('Gauteng');
  await expect(page.locator('#statCoverageNote')).toHaveText('9 asks, 2 routes from riders: start here');
  await expect(page.locator('[data-stat="coverage"]')).toHaveClass(/stat-word/);
  await page.locator('[data-stat="coverage"]').click();
  await expect(page).toHaveURL(/#coverage$/);
  await expect(page.locator('#h-coverage')).toBeFocused();
  await expect(page).toHaveTitle(/Coverage/);

  // by province: every province, the one that needs the owner most on top (asks + routes sent - permit routes)
  const rows = page.locator('#covProvinces tbody tr');
  await expect(rows).toHaveCount(9);
  expect(await rows.evaluateAll(trs => trs.map(tr => tr.dataset.province))).toEqual([
    'GP',
    'WC',
    'KZN',
    'EC',
    'FS',
    'LP',
    'MP',
    'NW',
    'NC',
  ]);
  const head = page.locator('#covProvinces thead th');
  await expect(head).toHaveText(['Province', 'Asked', 'Sent by riders', 'Permit routes', 'Confirmed', 'Check', 'Open']);
  await expect(rows.nth(2).locator('th, td')).toHaveText(['KwaZulu-Natal', '3', '1', '4', '2', '1', '3']);
  await expect(page.locator('.cov-key li')).toHaveCount(7);
  // the key says what the gold edge means, and the rule behind it: permit routes count against asks and routes sent
  await expect(page.locator('.cov-key li').last()).toHaveText(
    'Gold edge: riders asked for or sent more routes there than you have permit routes. Each permit route counts against one ask or one route sent.',
  );
  // a gold edge exactly where asks + routes sent are more than the permit routes
  const edges = await rows.evaluateAll(trs =>
    trs.map(tr => {
      const [asks, routes, published] = [...tr.querySelectorAll('td')].map(td => Number(td.textContent));
      return { edge: tr.classList.contains('needs'), more: asks + routes > published };
    }),
  );
  expect(edges.some(e => e.edge)).toBe(true);
  for (const e of edges) expect(e.edge).toBe(e.more);

  // the most asked areas: only a rough place, and a link to see it on OpenStreetMap in a new tab
  const cells = page.locator('#covCells .cov-cell');
  await expect(cells).toHaveCount(2);
  await expect(cells.first()).toContainText('Gauteng');
  await expect(cells.first()).toContainText('near -26.20, 28.05 · 6 asks');
  const osm = cells.first().getByRole('link', { name: /Open in OpenStreetMap/ });
  await expect(osm).toHaveAttribute(
    'href',
    'https://www.openstreetmap.org/?mlat=-26.2&mlon=28.05#map=12/-26.2000/28.0500',
  );
  await expect(osm).toHaveAttribute('target', '_blank');
  await expect(osm).toHaveAttribute('rel', 'noopener');
  await expect(cells.nth(1)).toContainText('near -29.90, 30.95 · 1 ask');

  // routes riders sent: newest first; a rider's words are plain text, never markup; the filter by province
  const routes = page.locator('#covRoutes button[data-action="open-route"]');
  await expect(routes).toHaveCount(3);
  await expect(routes.first()).toContainText('Bree rank → Soweto <b>Bara</b>');
  await expect(routes.first()).toContainText('Sign: BARA · Gauteng · 18.3 km · 23 Dec 2026 · From a guest');
  await expect(routes.nth(1)).toContainText('From a rider');
  await expect(page.locator('#covProvince option')).toHaveText([
    'All provinces (3)',
    'Gauteng (1)',
    'KwaZulu-Natal (1)',
    'Western Cape (1)',
  ]);
  await page.locator('#covProvince').selectOption('WC');
  await expect(routes).toHaveCount(1);
  await expect(routes.first()).toContainText('Cape Town station → Bellville');
  await page.locator('#covProvince').selectOption('GP');
  await expect(routes).toHaveCount(1);

  // open one: its track on the map, on the plain background outside Durban
  await routes.first().click();
  await expect(page.locator('#h-cov-route')).toBeFocused();
  await expect(page.locator('#h-cov-route')).toHaveText('Bree rank → Soweto <b>Bara</b>');
  await expect(page.locator('#covPane')).toBeVisible();
  await expect(page.locator('#slot-coverage #map')).toBeAttached();
  await expect(page.locator('#covRoute')).toContainText('No street map here yet.');
  await expect(page.locator('#covRoute')).toContainText('Words on the taxi’s sign: BARA');
  await expect(routes.first()).toHaveAttribute('aria-current', 'true');
  expect(sent.calls.some(c => c.method === 'GET' && c.path === 'owner/routes/rt-jhb-1')).toBe(true);

  // GPX: made on the page, the track and the names (escaped), no times
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download GPX' }).click(),
  ]);
  expect(file.suggestedFilename()).toBe('hamba-nami-route-rt-jhb-1.gpx');
  const gpx = readFileSync(await file.path(), 'utf8');
  expect(gpx).toContain('<gpx version="1.1"');
  expect(gpx).toContain('<name>Bree rank → Soweto &lt;b&gt;Bara&lt;/b&gt;</name>');
  expect(gpx).toContain('<trkpt lat="-26.2" lon="28.05"></trkpt>');
  expect(gpx.match(/<trkpt /g)).toHaveLength(JHB_PTS.length);
  expect(gpx).not.toMatch(/<time/);

  // delete: asked first, and nothing happens when the owner keeps it
  await page.locator('#covRoute').getByRole('button', { name: 'Delete' }).click();
  await expect(page.locator('#dialog')).toContainText('removed for good');
  // the button that deletes is red, the one that keeps it is the main (green) one
  await expect(page.locator('#dlg-btns button', { hasText: 'Delete' })).toHaveClass(/\bdanger\b/);
  await expect(page.locator('#dlg-btns button', { hasText: 'Keep it' })).toHaveClass(/\bsolid\b/);
  await page.locator('#dlg-btns button', { hasText: 'Keep it' }).click();
  expect(sent.calls.some(c => c.method === 'DELETE')).toBe(false);
  await expect(page.locator('#covPane')).toBeVisible();
  await page.locator('#covRoute').getByRole('button', { name: 'Delete' }).click();
  await page.locator('#dlg-btns button', { hasText: 'Delete' }).click();
  await expect(page.locator('#covPane')).toBeHidden();
  expect(sent.calls.some(c => c.method === 'DELETE' && c.path === 'owner/routes/rt-jhb-1')).toBe(true);
  // no more routes from Gauteng: the filter goes back to all provinces
  await expect(routes).toHaveCount(2);
  await expect(page.locator('#covProvince')).toHaveValue('');
  await expect(routes.first()).toBeFocused();

  // a route in Durban is drawn on the street map
  await routes.first().click();
  await expect(page.locator('#h-cov-route')).toHaveText('Montclair → Durban CBD');
  await expect(page.locator('#covRoute')).not.toContainText('No street map here yet.');
  await page.locator('#covRoute').getByRole('button', { name: 'Close' }).click();
  await expect(page.locator('#covPane')).toBeHidden();
  await expect(routes.first()).toBeFocused();

  // phones: "Back to the list" puts the route away and goes back to its row
  await routes.first().click();
  await expect(page.locator('#covPane')).toBeVisible();
  await page.getByRole('button', { name: 'Back to the list' }).click();
  await expect(page.locator('#covPane')).toBeHidden();
  await expect(routes.first()).toBeFocused();

  // leaving Coverage puts an open route away (its line leaves the map too)
  await routes.first().click();
  await expect(page.locator('#covPane')).toBeVisible();
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page
    .locator('#drawer')
    .getByRole('link', { name: /^Overview/ })
    .click();
  await expect(page.locator('#v-overview')).toBeVisible();
  await page.goBack();
  await expect(page.locator('#v-coverage')).toBeVisible();
  await expect(page.locator('#covPane')).toBeHidden();
  await expect(page.locator('#covRoutes [aria-current="true"]')).toHaveCount(0);
  expect(await page.evaluate(() => document.querySelector('#slot-coverage #map') !== null)).toBe(false);

  // on a wide screen the list is beside the route: no "Back to the list"
  await page.setViewportSize({ width: 1280, height: 800 });
  await routes.first().click();
  await expect(page.locator('#covPane')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Back to the list' })).toBeHidden();
});

test('coverage: a province with asks and permit routes is still named; provinces riders left alone go last', async ({
  page,
}) => {
  await fakeServer(page, {
    coverage: {
      provinces: {
        KZN: { asks: 2, routes: 1, published: 6, confirmed: 3, disputed: 0, open: 1 },
        GP: { asks: 0, routes: 0, published: 3, confirmed: 0, disputed: 0, open: 0 },
      },
      cells: [{ c: [30.95, -29.9], province: 'KZN', asks: 2 }],
      routes: [DBN_ROUTE],
    },
  });
  await useKey(page);
  await page.goto('owner');
  // KwaZulu-Natal has more permit routes than asks, but riders asked there: the tile names it
  await expect(page.locator('#statCoverage')).toHaveText('KwaZulu-Natal');
  await expect(page.locator('#statCoverageNote')).toHaveText('2 asks, 1 route from riders: start here');
  await page.goto('owner#coverage');
  const rows = page.locator('#covProvinces tbody tr');
  await expect(rows).toHaveCount(9);
  const order = await rows.evaluateAll(trs => trs.map(tr => tr.dataset.province));
  expect(order[0]).toBe('KZN'); // the only province riders asked about, though it has 6 permit routes
  expect(order[order.length - 1]).toBe('GP'); // no asks and no routes from riders: last, permit routes and all
  await expect(rows.first().locator('th, td')).toHaveText(['KwaZulu-Natal', '2', '1', '6', '3', '0', '1']);
});

test('coverage: a route gone from the server is put away, and the list loads again', async ({ page }) => {
  const sent = await fakeServer(page);
  await useKey(page);
  await page.goto('owner#coverage');
  const routes = page.locator('#covRoutes button[data-action="open-route"]');
  await expect(routes).toHaveCount(3);

  // another phone deleted it: opening it says so, and the list loads again without it
  sent.state.coverage = { ...sent.state.coverage, routes: [DBN_ROUTE, CPT_ROUTE] };
  await routes.first().click();
  await expect(page.locator('#covRoutesMsg')).toHaveText(
    'That route is not here any more: it was deleted, perhaps on another phone.',
  );
  await expect(page.locator('#covRoutesMsg')).not.toContainText('live site');
  await expect(routes).toHaveCount(2);
  await expect(page.locator('#covPane')).toBeHidden();
  await expect(page.locator('#h-cov-routes')).toBeFocused();

  // open one, and it is deleted elsewhere before the owner deletes it here: that counts as deleted
  await routes.first().click();
  await expect(page.locator('#h-cov-route')).toHaveText('Montclair → Durban CBD');
  sent.state.coverage = { ...sent.state.coverage, routes: [CPT_ROUTE] };
  await page.locator('#covRoute').getByRole('button', { name: 'Delete' }).click();
  await page.locator('#dlg-btns button', { hasText: 'Delete' }).click();
  await expect(page.locator('#covPane')).toBeHidden();
  await expect(page.locator('#covRouteMsg')).toHaveText('');
  await expect(routes).toHaveCount(1);
  await expect(routes.first()).toContainText('Cape Town station');
});

test('coverage: the province table fits a phone without swiping, every number in view', async ({ page }) => {
  await fakeServer(page);
  await useKey(page);
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('owner#coverage');
    const wrap = page.locator('.cov-table-wrap');
    await expect(page.locator('#covProvinces tbody tr')).toHaveCount(9);
    const fits = await wrap.evaluate(el => el.scrollWidth <= el.clientWidth + 1);
    expect(fits, `${width} px`).toBe(true);
    // the last column ("Open") is on screen, and the headings still name each column for screen readers
    const last = await page.locator('#covProvinces thead th').last().boundingBox();
    expect(last.x + last.width).toBeLessThanOrEqual(width);
    await expect(page.locator('#covProvinces thead th').last()).toHaveText('Open');
    await expect(page.locator('.cov-swipe')).toBeHidden();
  }
});

test('coverage without owner access says so once, not in each part', async ({ page }) => {
  await fakeServer(page);
  await page.goto('owner#coverage');
  await expect(page.locator('.chip.compact')).toHaveAttribute('data-state', 'locked');
  await expect(page.locator('#coverageMsg')).toHaveText('Coverage shows here once this page has owner access.');
  await expect(page.locator('#covBody')).toBeHidden();
  await expect(page.getByText('Coverage shows here once this page has owner access.')).toHaveCount(1);
});

test('coverage with nothing from riders yet says what to do', async ({ page }) => {
  await fakeServer(page, { coverage: { provinces: {}, cells: [], routes: [] } });
  await useKey(page);
  await page.goto('owner');
  await expect(page.locator('#statCoverage')).toHaveText('0');
  await expect(page.locator('#statCoverageNote')).toHaveText('No asks or routes from riders yet');
  await expect(page.locator('[data-stat="coverage"]')).not.toHaveClass(/stat-word/);
  await page.goto('owner#coverage');
  await expect(page.locator('#covProvinces tbody tr')).toHaveCount(9);
  await expect(page.locator('#covCells')).toContainText(
    'No rider has asked yet. Share the app in a new area to start.',
  );
  await expect(page.locator('#covRoutes')).toContainText(
    'No rider has sent a route yet. Riders send one with “Add a taxi route I ride” in the app.',
  );
  await expect(page.locator('#covProvince')).toBeDisabled();
});

/* ---------- Prices ---------- */

/** The estimated lines of network.json, and one published permit route (in place of montclair-cbd). */
const LINE_COUNT = network.lines.length + 1;
const pricesOf = () => ({
  [CBD_MONTCLAIR.id]: {
    line: CBD_MONTCLAIR.id,
    cents: 1800,
    confirmed: true,
    association: 'Montclair Taxi Association',
    note: '',
    updated: 1,
  },
  [OLD_OUT.id]: { line: OLD_OUT.id, cents: 1650, confirmed: false, association: '', note: 'Ask Sipho', updated: 2 },
});

test('prices: save a placeholder, confirm it, clear it; the counts, the search and the filter', async ({ page }) => {
  const sent = await fakeServer(page, { published: [OLD_OUT], fares: pricesOf() });
  await useKey(page);
  await page.goto('owner');
  // the overview: confirmed prices, of all lines
  await expect(page.locator('#statPrices')).toHaveText('1');
  await expect(page.locator('#statPricesNote')).toHaveText(`Of ${LINE_COUNT} lines: riders see these prices`);
  await page.locator('[data-stat="prices"]').click();
  await expect(page).toHaveURL(/#prices$/);
  await expect(page.locator('#h-prices')).toBeFocused();
  await expect(page).toHaveTitle(/Prices/);
  await expect(page.locator('#v-prices')).toContainText(
    'Riders see only confirmed prices. Until you confirm a price, riders see “Price: coming soon”.',
  );
  const counts = page.locator('#priceCounts');
  await expect(counts).toContainText(`1 confirmed, 1 placeholder, ${LINE_COUNT - 2} with no price`);
  // a first step for a beginner, and an arrow on each line that turns down when it opens
  await expect(page.locator('#pricesBody')).toContainText('Tap a line to type its price.');
  const rows = page.locator('#priceList .price-row');
  await expect(rows).toHaveCount(LINE_COUNT);
  await expect(rows.first().locator('summary .price-chev')).toBeVisible();

  // every line: the published route first, the estimated ones after; what each price is now, in words
  await expect(rows.first()).toHaveAttribute('data-line', OLD_OUT.id);
  const permit = page.locator(`#priceList .price-row[data-line="${OLD_OUT.id}"]`);
  await expect(permit.locator('summary')).toContainText('Permit route');
  await expect(permit.locator('summary')).toContainText('R 16.50 · Placeholder');
  const back = page.locator(`#priceList .price-row[data-line="${CBD_MONTCLAIR.id}"]`);
  await expect(back.locator('summary')).toContainText('R 18 · Confirmed');
  // the estimated line the permit route replaces says riders see the permit route
  const replaced = page.locator(`#priceList .price-row[data-line="${MONTCLAIR_CBD.id}"]`);
  await expect(replaced.locator('summary')).toContainText('riders see “Montclair → Durban CBD (old)” in its place');
  await expect(replaced.locator('summary')).toContainText('No price');

  // a placeholder on a line with no price: "18,50" is read as R 18.50
  const row = page.locator('#priceList .price-row[data-line="montclair-chatsworth"]');
  await row.locator('summary').click();
  const form = row.locator('form');
  const box = form.getByLabel('Price in rand');
  const refusal = form.locator('[data-msg="price"]');
  await box.fill('abc');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(refusal).toHaveText('Type the price in rand, like 18 or 18.50.');
  // said right under the box, which is marked (screen readers hear the reason with the box)
  await expect(box).toHaveAttribute('aria-invalid', 'true');
  await expect(box).toBeFocused();
  const refusalId = await refusal.getAttribute('id');
  expect((await box.getAttribute('aria-describedby')).split(' ')).toContain(refusalId);
  expect(sent.calls.some(c => c.method === 'PUT')).toBe(false);
  // a space in place of the dot: it says what to type
  await box.fill('5 50');
  await expect(box).not.toHaveAttribute('aria-invalid'); // typing again takes the refusal away
  await expect(refusal).toHaveText('');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(refusal).toHaveText('Use a dot, not a space: 5.50.');
  await box.fill('');
  await form.getByLabel('Confirmed with the association').check();
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(refusal).toHaveText('Type the price before you tick “Confirmed with the association”.');
  await form.getByLabel('Confirmed with the association').uncheck();
  await form.getByLabel('Price in rand').fill('18,50');
  await form.getByLabel('Note').fill('Rank marshal said so');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(box).not.toHaveAttribute('aria-invalid');
  await expect(refusal).toHaveText('');
  await expect(form.locator('[data-msg="form"]')).toHaveText(
    'Saved as a placeholder. Riders see “Price: coming soon” until you tick Confirmed.',
  );
  let put = sent.calls.filter(c => c.method === 'PUT').pop();
  expect(put.path).toBe('owner/fares/montclair-chatsworth');
  expect(put.body).toEqual({
    line: 'montclair-chatsworth',
    cents: 1850,
    confirmed: false,
    association: '',
    note: 'Rank marshal said so',
  });
  await expect(form.getByLabel('Price in rand')).toHaveValue('18.50');
  await expect(row.locator('summary')).toContainText('R 18.50 · Placeholder');
  await expect(counts).toContainText(`1 confirmed, 2 placeholders, ${LINE_COUNT - 3} with no price`);

  // confirm it with the association: riders see it now
  await form.getByLabel('Confirmed with the association').check();
  await form.getByLabel('Taxi association').fill('Chatsworth Taxi Association');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form.locator('[data-msg="form"]')).toHaveText('Saved. Riders see R 18.50.');
  put = sent.calls.filter(c => c.method === 'PUT').pop();
  expect(put.body).toMatchObject({ cents: 1850, confirmed: true, association: 'Chatsworth Taxi Association' });
  await expect(row.locator('summary')).toContainText('R 18.50 · Confirmed');
  await expect(counts).toContainText(`2 confirmed, 1 placeholder, ${LINE_COUNT - 3} with no price`);
  await page.goto('owner#overview');
  await expect(page.locator('#statPrices')).toHaveText('2');
  await page.goBack();
  await expect(page.locator('#v-prices')).toBeVisible();

  // the filter and the search
  const filter = page.locator('#priceFilter');
  await expect(filter.locator('option')).toHaveText([
    `All lines (${LINE_COUNT})`,
    'Placeholders (1)',
    'Confirmed (2)',
    `No price (${LINE_COUNT - 3})`,
  ]);
  await filter.selectOption('confirmed');
  await expect(rows).toHaveCount(2);
  await expect(page.locator('#priceShown')).toHaveText(`Showing 2 of ${LINE_COUNT} lines.`);
  await filter.selectOption('placeholder');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Montclair → Durban CBD (old)');
  await filter.selectOption('none');
  await expect(rows).toHaveCount(LINE_COUNT - 3);
  await filter.selectOption('');
  await page.locator('#priceSearch').fill('chatsworth association');
  await expect(rows).toHaveCount(1); // the association is searched too
  await page.locator('#priceSearch').fill('nowhere at all');
  await expect(page.locator('#priceList')).toContainText('No line matches.');
  await page.locator('#priceSearch').fill('chatsworth');
  const found = page.locator('#priceList .price-row[data-line="montclair-chatsworth"]');

  // clear: asked first; Keep it changes nothing
  await found.locator('summary').click();
  await found.getByRole('button', { name: 'Clear' }).click();
  await expect(page.locator('#dialog')).toContainText('Riders see “Price: coming soon” again');
  await expect(page.locator('#dlg-btns button', { hasText: 'Clear' })).toHaveClass(/\bdanger\b/);
  await page.locator('#dlg-btns button', { hasText: 'Keep it' }).click();
  expect(sent.calls.some(c => c.method === 'DELETE')).toBe(false);
  await found.getByRole('button', { name: 'Clear' }).click();
  await page.locator('#dlg-btns button', { hasText: 'Clear' }).click();
  await expect(found.locator('[data-msg="form"]')).toHaveText('Cleared. Riders see “Price: coming soon”.');
  expect(sent.calls.some(c => c.method === 'DELETE' && c.path === 'owner/fares/montclair-chatsworth')).toBe(true);
  expect(sent.state.fares['montclair-chatsworth']).toBeUndefined();
  await expect(found.locator('summary')).toContainText('No price');
  await expect(found.getByLabel('Price in rand')).toHaveValue('');
  await expect(counts).toContainText(`1 confirmed, 1 placeholder, ${LINE_COUNT - 2} with no price`);
});

test('prices fit a 320 px phone and a wide screen, and are said once without owner access', async ({ page }) => {
  await fakeServer(page, { published: [OLD_OUT], fares: pricesOf() });
  await page.goto('owner#prices');
  await expect(page.locator('.chip.compact')).toHaveAttribute('data-state', 'locked');
  await expect(page.locator('#pricesMsg')).toHaveText('Prices show here once this page has owner access.');
  await expect(page.locator('#pricesBody')).toBeHidden();
  await page.goto('owner#overview');
  await expect(page.locator('#statPricesNote')).toHaveText('Needs owner access');

  await useKey(page);
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('owner#prices');
    const row = page.locator('#priceList .price-row').first();
    await expect(row).toBeVisible();
    if (!(await row.locator('details').evaluate(d => d.open))) await row.locator('summary').click();
    await expect(row.getByLabel('Price in rand')).toBeVisible();
    // nothing is wider than the screen
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    for (const box of [
      await row.getByRole('button', { name: 'Save' }).boundingBox(),
      await row.getByLabel('Price in rand').boundingBox(),
    ]) {
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(box.height).toBeGreaterThanOrEqual(44);
    }
  }

  // a short phone (and one on its side): a refused price is said on screen, right under the box
  for (const size of [
    { width: 320, height: 640 },
    { width: 667, height: 375 },
  ]) {
    await page.setViewportSize(size);
    await page.goto('owner#prices');
    const row = page.locator('#priceList .price-row').nth(1);
    if (!(await row.locator('details').evaluate(d => d.open))) await row.locator('summary').click();
    await row.getByLabel('Price in rand').fill('5 50');
    await row.getByRole('button', { name: 'Save' }).click();
    const refusal = row.locator('[data-msg="price"]');
    await expect(refusal).toHaveText('Use a dot, not a space: 5.50.');
    await expect(refusal).toBeInViewport({ ratio: 1 });
    await expect(row.getByLabel('Price in rand')).toBeInViewport({ ratio: 1 });
  }
});

test('forgetting the key puts Coverage and Prices back to the calm locked words, and keeps nothing on the page', async ({
  page,
}) => {
  const sent = await fakeServer(page, { published: [OLD_OUT], fares: pricesOf() });
  await useKey(page);
  await page.goto('owner#coverage');
  await expect(page.locator('#covRoutes button[data-action="open-route"]')).toHaveCount(3);
  await page.goto('owner#prices');
  await expect(page.locator('#priceList .price-row').first()).toBeVisible();
  await page.goto('owner#access');
  const before = sent.calls.length;
  await page.getByRole('button', { name: 'Forget the key on this phone' }).click();
  await expect(page.locator('.chip.compact')).toHaveAttribute('data-state', 'locked');
  await expect(page.locator('#keyMsg')).toHaveText('The key is forgotten on this phone.');

  await page.goto('owner#coverage');
  await expect(page.locator('#coverageMsg')).toHaveText('Coverage shows here once this page has owner access.');
  await expect(page.locator('#coverageMsg')).toHaveClass(/info/);
  await expect(page.locator('#coverageRefresh')).toBeHidden();
  await expect(page.locator('#covBody')).toBeHidden();
  await page.goto('owner#prices');
  await expect(page.locator('#pricesMsg')).toHaveText('Prices show here once this page has owner access.');
  await expect(page.locator('#pricesMsg')).toHaveClass(/info/);
  await expect(page.locator('#pricesRefresh')).toBeHidden();
  await expect(page.locator('#pricesBody')).toBeHidden();
  // nothing the key showed stays in the page, even hidden, and the server was not asked for it again
  for (const words of ['Bree rank', '-26.20', 'R 16.50', 'Montclair Taxi Association']) {
    expect(
      await page.locator('#covBody, #pricesBody').evaluateAll(els => els.map(e => e.textContent).join(' ')),
    ).not.toContain(words);
  }
  expect(await page.locator('#pricesBody input[name="note"]').count()).toBe(0);
  expect(sent.calls.slice(before).some(c => c.path === 'owner/coverage' || c.path === 'owner/fares')).toBe(false);
  await page.goto('owner#overview');
  await expect(page.locator('#statPricesNote')).toHaveText('Needs owner access');
  await expect(page.locator('#statCoverageNote')).toHaveText('Needs owner access');
});

test('Coverage and Prices that could not load offer “Try again”, which loads them again', async ({ page }) => {
  await fakeServer(page);
  // the first load of each fails; the next one reaches the (fake) server
  const failed = { coverage: 0, fares: 0 };
  for (const [kind, path] of [
    ['coverage', '**/api/owner/coverage'],
    ['fares', '**/api/owner/fares'],
  ]) {
    await page.route(path, route => {
      if (failed[kind]++ === 0) return route.fulfill({ status: 500, json: { error: 'The server is busy.' } });
      return route.fallback();
    });
  }
  await useKey(page);
  await page.goto('owner#coverage');
  await expect(page.locator('#coverageMsg')).toContainText('Could not load the coverage.');
  const retry = page.locator('#coverageRetry');
  await expect(retry).toBeVisible();
  await expect(retry).toHaveText('Try again');
  // the icon comes before the words
  expect(await retry.evaluate(b => b.firstElementChild?.tagName.toLowerCase())).toBe('svg');
  await retry.click();
  await expect(page.locator('#covBody')).toBeVisible();
  await expect(retry).toBeHidden();
  await expect(page.locator('#coverageRefresh')).toBeFocused();
  // the overview tile follows: it no longer says the coverage could not load
  await page.goto('owner#overview');
  await expect(page.locator('#statCoverage')).toHaveText('Gauteng');

  await page.goto('owner#prices');
  await expect(page.locator('#pricesMsg')).toContainText('Could not load the prices.');
  await page.locator('#pricesRetry').click();
  await expect(page.locator('#pricesBody')).toBeVisible();
  await expect(page.locator('#pricesRetry')).toBeHidden();
  expect(failed).toEqual({ coverage: 2, fares: 2 });
});

test('prices without the API say they show on the live site', async ({ page }) => {
  await page.route('**/api/**', r => {
    const path = new URL(r.request().url()).pathname;
    if (path === '/api/owner') return r.fulfill({ json: { ok: true, via: 'key' } });
    if (path === '/api/me') return r.fulfill({ json: { me: null } });
    if (path === '/api/lines' || path === '/api/owner/lines') return r.fulfill({ json: { lines: [] } });
    return r.fulfill({ status: 404, json: { error: 'Not found.' } });
  });
  await useKey(page);
  await page.goto('owner#prices');
  await expect(page.locator('#pricesMsg')).toHaveText('Prices show here on the live site.');
  await expect(page.locator('#pricesBody')).toBeHidden();
});

test('the owner page meets WCAG 2.2 AA (axe): each view and each step of a scan', async ({ page }) => {
  // steps scroll to the top smoothly; axe must measure buttons where they come to rest, not under the sticky bar
  // half-way through the scroll
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await fakeServer(page, {
    me: { name: 'Thabo', role: 'owner' },
    sessionOwner: true,
    published: [OLD_OUT],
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
  await expect(page.locator('#statFeedback')).toHaveText('1');
  expect(await accessibilityProblems(page)).toEqual([]);
  for (const view of ['coverage', 'routes', 'prices', 'feedback', 'access']) {
    await page.goto(`owner#${view}`);
    await expect(page.locator(`#v-${view}`)).toBeVisible();
    expect(await accessibilityProblems(page), view).toEqual([]);
  }
  await page.goto('owner#coverage');
  await page.locator('#covRoutes button[data-action="open-route"]').first().click();
  await expect(page.locator('#covPane')).toBeVisible();
  expect(await accessibilityProblems(page), 'coverage route').toEqual([]);
  await page.goto('owner#prices');
  const priced = page.locator('#priceList .price-row').first();
  await priced.locator('summary').click();
  await priced.getByRole('button', { name: 'Save' }).click(); // nothing typed: the message shows
  await expect(priced.locator('.msg:not(:empty)')).toHaveCount(1);
  expect(await accessibilityProblems(page), 'prices').toEqual([]);
  await page.goto('owner#reviews');
  await page.locator('#reviews button[data-action="open"]').click();
  await expect(page.locator('#review .vote')).toHaveCount(3);
  expect(await accessibilityProblems(page), 'review').toEqual([]);

  await typePermit(page);
  expect(await accessibilityProblems(page), 'checklist').toEqual([]);
  await confirmChecklist(page);
  await page.getByRole('button', { name: 'Next: the route' }).click();
  await page.locator('#drawBtn').click();
  await expect(page.locator('#drawMsg')).toContainText(/\d+\.\d km/);
  await page.locator('#warn summary').first().click();
  expect(await accessibilityProblems(page), 'route').toEqual([]);
  await page.locator('#routeNext').click();
  await expect(page.locator('#checks li')).toHaveCount(5);
  expect(await accessibilityProblems(page), 'update').toEqual([]);
  await page.locator('#seen').check();
  await page.locator('#pubBtn').click();
  await expect(page.locator('#step-done')).toBeVisible();
  expect(await accessibilityProblems(page), 'done').toEqual([]);

  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await expect(page.locator('#drawer')).toBeVisible();
  expect(await accessibilityProblems(page), 'menu').toEqual([]);
});
