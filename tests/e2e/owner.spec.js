// The owner page: permit text -> roads in order -> a route on the real roads -> publish.
// The local server has no /api, so publishing is mocked here; the real API is tested in tests/web/worker.test.js.
import AxeBuilder from '@axe-core/playwright';
import { test, expect } from './fixtures.js';

// made-up permit; the personal details must never reach the route
const PERMIT = `OPERATING LICENCE LKNKZN0146714
HOLDER: TEST PERSON   ID NO 7206125216081
TEL 031 555 1234
ROUTE 1
FROM (ORIGIN): MONTCLAIR TAXI RANK TO (DESTINATION): DURBAN CBD RANK
ROUTE: KENYON HOWDEN RD, SOUTH COAST RD, INKOSI ALBERT LUTHULI FWY. RETURN ON SAME ROUTE`;

/** No published routes yet (the local server has no /api/lines). */
const noPublishedRoutes = page => page.route('**/api/lines', r => r.fulfill({ json: { lines: [] } }));

test('without the API the page says publishing works only on the live site', async ({ page, problems }) => {
  await noPublishedRoutes(page);
  await page.goto('owner');
  await page.locator('#key').fill('a-test-owner-key');
  await page.locator('#keyBtn').click();
  await expect(page.locator('#keyMsg')).toHaveText('Publishing only works on the live site.');

  // the local server's "404" for the key check is what this test is about, not a problem: it shows up as one
  // failed response and the browser's console line for it. Anything else still fails the test.
  const expected = [/^HTTP 404 \S+\/api\/owner$/, /^console: Failed to load resource: .* 404 /];
  const unexpected = problems.filter(p => !expected.some(re => re.test(p)));
  problems.splice(0, problems.length, ...unexpected);
});

test('typed permit text becomes a route along the listed roads, and publishes', async ({ page }) => {
  const posted = [];
  await page.route('**/api/owner', r => r.fulfill({ json: { ok: true } }));
  await page.route('**/api/lines', async r => {
    if (r.request().method() === 'POST') {
      posted.push(r.request().postDataJSON());
      return r.fulfill({ json: { ok: true } });
    }
    return r.fulfill({ json: { lines: [] } });
  });
  await page.goto('owner');
  await page.locator('#key').fill('a-test-owner-key');
  await page.locator('#keyBtn').click();
  await expect(page.locator('#keyMsg')).toHaveText('Key OK. You can publish.');

  await page.locator('#text').fill(PERMIT);
  await page.locator('#readBtn').click();
  await expect(page.locator('#text')).not.toHaveValue(/7206125216081|555 1234|TEST PERSON/);
  await expect(page.locator('#items li')).toHaveCount(3);
  await expect(page.locator('#items')).toContainText('Kenyon Howden Road');
  await expect(page.locator('#from')).toHaveValue(/Montclair/i);

  await page.locator('#drawBtn').click();
  await expect(page.locator('#drawMsg')).toContainText(/\d+\.\d km, along 3 roads/);
  await expect(page.locator('#s-publish')).toBeVisible();

  await page.locator('#pubBtn').click();
  await expect(page.locator('#pubMsg')).toContainText('live');
  expect(posted.length).toBe(2);
  expect(JSON.stringify(posted)).not.toMatch(/7206125216081|555 1234|TEST PERSON/);
  expect(posted[0].status).toBe('permit');
});

test('the owner page meets WCAG 2.2 AA (axe), before and after Find the roads', async ({ page }) => {
  await noPublishedRoutes(page);
  await page.goto('owner');
  await expect(page.locator('#live')).toContainText('None yet');

  /** Each problem as "rule: where", so a failure says what to fix. */
  const accessibilityProblems = async () => {
    const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
    return result.violations.map(v => `${v.id}: ${v.nodes.map(n => n.target.join(' ')).join(', ')}`);
  };
  expect(await accessibilityProblems()).toEqual([]);

  await page.locator('#text').fill(PERMIT);
  await page.locator('#readBtn').click();
  await expect(page.locator('#items li')).toHaveCount(3);
  await expect(page.locator('#from')).toHaveValue(/Montclair/i);
  expect(await accessibilityProblems()).toEqual([]);
});
