// Riders anywhere in South Africa: "Hamba nami does not know the taxi routes here yet" on home (Ask for routes here,
// sending only a ~5 km area), "Add a taxi route I ride" (explain, record with the line drawn, Stop, both ends cut off,
// From/To/sign words, Send / Keep / Delete), and Delete my data deleting what a guest pass sent. The local test server
// has no /api/: tests/e2e/fake-api.js answers like the real one.
import AxeBuilder from '@axe-core/playwright';
import { cellOf } from '../../web/js/shared/community-rules.js';
import { test, expect, view, TIME_WORDS } from './fixtures.js';
import { fakeApi, GUEST } from './fake-api.js';

/** Johannesburg CBD: in South Africa (Gauteng), far outside the area Hamba nami covers. */
const JOBURG = { latitude: -26.2041, longitude: 28.0473, accuracy: 20 };
/** Polokwane: Limpopo, another ~5 km area. */
const POLOKWANE = { latitude: -23.9045, longitude: 29.4689, accuracy: 20 };

/** Open the app outside the covered area: home shows the location card instead of taxis near you. */
async function openOutside(page) {
  await page.goto('');
  await expect(page.locator('#near .li').first()).toBeVisible();
  await expect(page.locator('#locCard')).toBeVisible();
}

/** WCAG 2.2 AA findings (axe) and anything wider than the phone. */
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

/** Open Add a taxi route I ride from the menu and press Start. */
async function startRecording(page) {
  await page.locator('#menuBtn').click();
  await expect(page.locator('#menu')).toContainText('Help map the taxi routes');
  await page.locator('#m-add-route').click();
  await expect(page.locator('#dlg-title')).toHaveText('Add a taxi route I ride');
  await expect(page.locator('#dlg-body')).toContainText('Nothing is sent until you press Send.');
  await expect(page.locator('#dlg-body')).toContainText('(200 m each) are cut off');
  await page.locator('#dlg-btns').getByRole('button', { name: 'Start' }).click();
  await expect.poll(() => view(page)).toBe('record');
  await expect(page.locator('.rec-live')).toHaveText('Recording');
  await expect(page.locator('#rec-stop')).toHaveText('Stop: I got out');
}

/** A taxi ride north from Johannesburg CBD: a fix every 30 m. */
async function rideNorth(page, context, metres = 2000) {
  for (let m = 0; m <= metres; m += 30) {
    await context.setGeolocation({ latitude: JOBURG.latitude + m / 110540, longitude: JOBURG.longitude, accuracy: 10 });
    await page.waitForTimeout(100);
  }
  await expect(page.locator('.rec-say')).toHaveText('The green line on the map shows the road so far.');
}

test.describe('in Johannesburg', () => {
  test.use({ geolocation: JOBURG });

  test('home says Hamba nami does not know the routes here; Ask for routes here sends only the area, once', async ({
    page,
  }) => {
    const api = await fakeApi(page);
    await openOutside(page);
    const card = page.locator('#locCard');
    await expect(card).toContainText('Hamba nami does not know the taxi routes here yet');
    await expect(card).toContainText('You are in Gauteng');
    await expect(card).toContainText('Sends only a rough area, about 5 km.');
    await expect(page.locator('#ask-add')).toHaveText('Add a taxi route I ride');
    expect(await accessibilityProblems(page), 'the card').toEqual([]);

    await page.locator('#ask-here').click();
    await expect(card).toContainText('Asked. The more riders ask, the sooner routes come here.');
    const cell = cellOf([JOBURG.longitude, JOBURG.latitude]);
    expect(api.posted('/api/asks')).toEqual([{ p: cell }]); // the middle of the ~5 km cell, never the exact point
    expect(cell).not.toEqual([JOBURG.longitude, JOBURG.latitude]);
    expect(api.posted('/api/guest')).toEqual([{}]); // a guest gets an anonymous pass first

    await page.locator('#ask-here').click();
    await expect(card).toContainText('You asked for this area already.');
    expect(api.posted('/api/asks')).toHaveLength(1);
    expect(api.posted('/api/guest')).toHaveLength(1);
    await expect(card).not.toContainText(TIME_WORDS);
  });

  test('add a taxi route: record with the line drawn, Stop, both ends cut off, then Send', async ({
    page,
    context,
  }) => {
    const api = await fakeApi(page);
    await openOutside(page);
    await startRecording(page);
    await expect(page.locator('.rec-say')).toHaveText('Waiting for your location…');
    expect(await accessibilityProblems(page), 'the recording screen').toEqual([]);
    await rideNorth(page, context);
    await page.locator('#rec-stop').click();
    await expect(page.locator('#record-title')).toHaveText('Your taxi route');
    await expect(page.locator('.rec-prov')).toHaveText('Recorded in Gauteng');
    expect(await accessibilityProblems(page), 'the form').toEqual([]);

    // From and To are needed
    await page.locator('#rt-send').click();
    await expect(page.locator('#rt-from-err')).toHaveText('Type where the taxi starts.');
    await expect(page.locator('#rt-from')).toBeFocused();
    await page.locator('#rt-from').fill('Bree Street rank');
    await page.locator('#rt-send').click();
    await expect(page.locator('#rt-to-err')).toHaveText('Type where the taxi goes.');
    await page.locator('#rt-to').fill('Soweto');
    await page.locator('#rt-board').fill('Bara');
    expect(api.posted('/api/routes')).toEqual([]); // nothing sent until Send works
    await page.locator('#rt-send').click();
    await expect(page.locator('.rec-sent')).toContainText('Sent.');
    expect(api.posted('/api/guest')).toEqual([{}]);
    const [route] = api.posted('/api/routes');
    expect(Object.keys(route).sort()).toEqual(['board', 'from', 'pts', 'to']); // no times, no accuracy, no name
    expect(route).toMatchObject({ from: 'Bree Street rank', to: 'Soweto', board: 'Bara' });
    expect(route.pts.length).toBeGreaterThanOrEqual(20);
    for (const p of route.pts) {
      expect(p).toHaveLength(2);
      const fromStart = (p[1] - JOBURG.latitude) * 110540;
      expect(fromStart).toBeGreaterThan(190); // the start is cut off
      expect(2000 - fromStart).toBeGreaterThan(190); // and the end
    }
    await expect(page.locator('#record')).not.toContainText(TIME_WORDS);
    await page.locator('#rt-done').click();
    await expect.poll(() => view(page)).toBe('home');
    expect(await page.evaluate(() => localStorage.getItem('hn-keptRoute'))).toBeNull();
  });

  test('keep a route on this phone, send it later from the menu, or delete it', async ({ page, context }) => {
    const api = await fakeApi(page);
    await openOutside(page);
    await page.locator('#ask-add').click(); // from the card on home this time
    await page.locator('#dlg-btns').getByRole('button', { name: 'Start' }).click();
    await expect.poll(() => view(page)).toBe('record');
    await rideNorth(page, context, 1500);
    await page.locator('#rec-stop').click();
    await page.locator('#rt-from').fill('Bree Street rank');
    await page.locator('#rt-keep').click();
    await expect.poll(() => view(page)).toBe('home');
    await expect(page.locator('#toast')).toContainText('Kept on this phone for 7 days.');
    const kept = await page.evaluate(() => JSON.parse(localStorage.getItem('hn-keptRoute')));
    expect(kept.from).toBe('Bree Street rank');
    expect(kept.pts.length).toBeGreaterThanOrEqual(20);
    expect(api.posted('/api/routes')).toEqual([]);

    await page.locator('#menuBtn').click();
    await page.locator('#m-add-route').click();
    await page.locator('#dlg-btns').getByRole('button', { name: 'Send the route I kept' }).click();
    await expect(page.locator('#rt-from')).toHaveValue('Bree Street rank');
    // Delete asks first, in the red danger style; Keep keeps the ride
    await page.locator('#rt-delete').click();
    await expect(page.locator('#dlg-title')).toHaveText('Delete this ride?');
    await expect(page.locator('#dlg-body')).toHaveText('It cannot be brought back.');
    const del = page.locator('#dlg-btns').getByRole('button', { name: 'Delete', exact: true });
    await expect(del).toHaveClass(/\bdanger\b/);
    await expect(del).not.toHaveClass(/\bsolid\b/);
    await page.locator('#dlg-btns').getByRole('button', { name: 'Keep', exact: true }).click();
    await expect(page.locator('#rt-from')).toHaveValue('Bree Street rank');
    expect(await page.evaluate(() => localStorage.getItem('hn-keptRoute'))).not.toBeNull();
    await page.locator('#rt-delete').click();
    await del.click();
    await expect.poll(() => view(page)).toBe('home');
    await expect(page.locator('#toast')).toContainText('Deleted from this phone.');
    expect(await page.evaluate(() => localStorage.getItem('hn-keptRoute'))).toBeNull();
    expect(api.posted('/api/routes')).toEqual([]);
    expect(api.posted('/api/guest')).toEqual([]); // nothing was sent, so no guest pass either
  });

  test('a ride too short to show the way says so, with Record again', async ({ page }) => {
    await fakeApi(page);
    await openOutside(page);
    await startRecording(page);
    await page.locator('#rec-stop').click();
    await expect(page.locator('.rv-error')).toHaveText('That ride is too short to show the way.');
    await page.locator('#rt-again').click();
    await expect(page.locator('.rec-live')).toHaveText('Recording');
    await page.locator('#rec-back').click();
    await expect.poll(() => view(page)).toBe('home');
    await expect(page.locator('#toast')).toContainText('It was too short to keep.');
  });
});

test.describe('moving between areas', () => {
  test.use({ geolocation: JOBURG });

  test('"Asked" is for one ~5 km area: Johannesburg, then Polokwane starts fresh; the server knows an area asked before', async ({
    page,
    context,
  }) => {
    const api = await fakeApi(page);
    await openOutside(page);
    const card = page.locator('#locCard');
    await page.locator('#ask-here').click();
    await expect(card).toContainText('Asked. The more riders ask, the sooner routes come here.');

    await context.setGeolocation(POLOKWANE);
    await expect(card).toContainText('You are in Limpopo');
    await expect(card).not.toContainText('Asked.');
    await expect(card).not.toContainText('asked for this area');

    await context.setGeolocation(JOBURG); // back: this phone asked here
    await expect(card).toContainText('You are in Gauteng');
    await expect(card).toContainText('Asked. The more riders ask, the sooner routes come here.');

    // the phone forgot (say, its storage was cleared), the server did not: it says so, and the phone notes it again
    await page.evaluate(() => localStorage.removeItem('hn-asked'));
    await context.setGeolocation(POLOKWANE);
    await expect(card).toContainText('You are in Limpopo');
    await context.setGeolocation(JOBURG);
    await expect(card).toContainText('You are in Gauteng');
    await expect(card).not.toContainText('Asked.');
    await page.locator('#ask-here').click();
    await expect(card).toContainText('You asked for this area already. The more riders ask');
    expect(api.posted('/api/asks')).toHaveLength(2);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('hn-asked')))).toEqual([
      cellOf([JOBURG.longitude, JOBURG.latitude]).join(','),
    ]);
  });
});

for (const size of [
  { width: 667, height: 375 },
  { width: 568, height: 320 },
]) {
  test.describe(`a phone turned sideways (${size.width}x${size.height})`, () => {
    test.use({ geolocation: JOBURG, viewport: size });

    test('the Stop button stays on screen while recording', async ({ page, context }) => {
      await fakeApi(page);
      await openOutside(page);
      await startRecording(page);
      await rideNorth(page, context, 600);
      const stop = page.locator('#rec-stop');
      for (const where of ['top', 'bottom']) {
        await page.locator('#sheet').evaluate((el, w) => el.scrollTo(0, w === 'top' ? 0 : el.scrollHeight), where);
        await expect(stop).toBeInViewport({ ratio: 1 });
        // nothing covers it: a tap in its middle lands on it
        const onTop = await stop.evaluate(b => {
          const r = b.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return !!hit && b.contains(hit);
        });
        expect(onTop, `scrolled to the ${where}`).toBe(true);
        // no words show around it: below the top of its strip, every point of the words is covered
        const peeking = await page.evaluate(() => {
          const top = document.querySelector('.rec-stop-bar').getBoundingClientRect().top;
          const seen = [];
          for (const el of document.querySelectorAll('#record p, #record .rec-live'))
            for (const r of el.getClientRects())
              for (const x of [r.left + 2, r.left + r.width / 2, r.right - 2])
                for (const y of [r.top + 2, r.bottom - 2]) {
                  const hit = y > top && y < innerHeight ? document.elementFromPoint(x, y) : null;
                  if (hit && el.contains(hit)) seen.push(el.textContent.trim().slice(0, 30));
                }
          return seen;
        });
        expect(peeking, `scrolled to the ${where}`).toEqual([]);
      }
      expect(await accessibilityProblems(page), 'recording, sideways').toEqual([]);
      await stop.click();
      await expect(page.locator('#record-title')).toHaveText('Your taxi route');
    });
  });
}

/** Where a point is on screen, from the map itself (the same module the app uses). */
const onScreen = (page, p) =>
  page.evaluate(async q => {
    const { getMap } = await import('/js/app/mapview.js');
    const m = getMap();
    const { x, y } = m.project(q);
    return { x, y, moving: m.isMoving() };
  }, p);

for (const size of [
  { width: 390, height: 844 },
  { width: 667, height: 375 },
]) {
  test.describe(`the form at ${size.width}x${size.height}`, () => {
    test.use({ geolocation: JOBURG, viewport: size });

    test('shows the recorded line in the part of the map the panel does not cover', async ({ page, context }) => {
      await fakeApi(page);
      await openOutside(page);
      await startRecording(page);
      await rideNorth(page, context);
      await page.locator('#rec-stop').click();
      await expect(page.locator('#rt-from')).toBeVisible();
      // the ends of the line without its first and last 200 m
      const ends = [250, 1750].map(m => [JOBURG.longitude, JOBURG.latitude + m / 110540]);
      await expect.poll(async () => (await onScreen(page, ends[0])).moving, { timeout: 5000 }).toBe(false);
      await page.waitForTimeout(300);
      const sheet = await page.locator('#sheet').boundingBox();
      const side = size.width > size.height;
      for (const end of ends) {
        const at = await onScreen(page, end);
        expect(at.x).toBeGreaterThan(side ? sheet.x + sheet.width : 0);
        expect(at.x).toBeLessThan(size.width);
        expect(at.y).toBeGreaterThan(0);
        expect(at.y).toBeLessThan(side ? size.height : sheet.y); // above the panel, not under it
      }
    });
  });
}

test.describe('outside South Africa (Maputo)', () => {
  test.use({ geolocation: { latitude: -25.9692, longitude: 32.5732, accuracy: 20 } });

  test('no card to ask for routes', async ({ page }) => {
    await fakeApi(page);
    await openOutside(page);
    await expect(page.locator('#locCard')).toContainText('You are outside Durban south');
    await expect(page.locator('#ask-here')).toHaveCount(0);
  });
});

test('Delete my data on this phone deletes what a guest pass sent first, then the phone', async ({ page }) => {
  const api = await fakeApi(page, { me: GUEST });
  await page.addInitScript(() => {
    if (sessionStorage.getItem('test-seeded')) return;
    sessionStorage.setItem('test-seeded', '1');
    localStorage.setItem('hn-asked', JSON.stringify(['28.075,-26.225']));
  });
  await page.goto('');
  await expect(page.locator('#near .li').first()).toBeVisible();
  // a guest pass is not an account: the menu still says Guest and offers Log in
  await page.locator('#menuBtn').click();
  await expect(page.locator('#menu .mwho')).toContainText('Guest');
  await page.locator('#m-login').waitFor();
  await page.locator('#menu').getByRole('button', { name: 'About & privacy' }).click();
  await page.getByRole('button', { name: 'Delete my data on this phone' }).click();
  await expect(page.locator('#dlg-body')).toContainText('you sent without an account are deleted from');
  const reloaded = page.waitForEvent('load');
  await page.locator('#dlg-btns').getByRole('button', { name: 'Delete', exact: true }).click();
  await reloaded;
  expect(api.sent.filter(r => r.method === 'DELETE').map(r => r.path)).toEqual(['/api/me']);
  expect(api.me()).toBeNull();
  expect(await page.evaluate(() => localStorage.getItem('hn-asked'))).toBeNull();
});

test('Delete my data with no guest pass deletes nothing on the server', async ({ page }) => {
  const api = await fakeApi(page);
  await page.goto('');
  await expect(page.locator('#near .li').first()).toBeVisible();
  await page.locator('#menuBtn').click();
  await page.locator('#menu').getByRole('button', { name: 'About & privacy' }).click();
  await page.getByRole('button', { name: 'Delete my data on this phone' }).click();
  await expect(page.locator('#dlg-body')).not.toContainText('without an account');
  // a destructive confirm: the red danger style, not the green main-action style
  const del = page.locator('#dlg-btns').getByRole('button', { name: 'Delete', exact: true });
  await expect(del).toHaveClass(/\bdanger\b/);
  await expect(del).not.toHaveClass(/\bsolid\b/);
  const reloaded = page.waitForEvent('load');
  await del.click();
  await reloaded;
  expect(api.sent.filter(r => r.method === 'DELETE')).toEqual([]);
});

test.describe('Delete my data when the phone could not ask Hamba nami at start', () => {
  /** A guest pass made on an earlier visit: the phone noted it. */
  const noted = async page =>
    page.addInitScript(() => {
      if (sessionStorage.getItem('test-seeded')) return;
      sessionStorage.setItem('test-seeded', '1');
      localStorage.setItem('hn-guestPass', 'true');
      localStorage.setItem('hn-asked', JSON.stringify(['28.075,-26.225']));
    });

  async function deleteMyData(page) {
    await page.locator('#menuBtn').click();
    await page.locator('#menu').getByRole('button', { name: 'About & privacy' }).click();
    await page.getByRole('button', { name: 'Delete my data on this phone' }).click();
    await expect(page.locator('#dlg-body')).toContainText('you sent without an account are deleted from');
    await page.locator('#dlg-btns').getByRole('button', { name: 'Delete', exact: true }).click();
  }

  test('the guest pass is still deleted on Hamba nami first (the phone asks again who it is)', async ({ page }) => {
    // the first GET /api/me gets no answer (no signal at start); the guest pass is on the server
    const api = await fakeApi(page, {
      me: GUEST,
      offline: (path, method, n) => path === '/api/me' && method === 'GET' && n === 1,
    });
    await noted(page);
    await page.goto('');
    await expect(page.locator('#near .li').first()).toBeVisible();
    const reloaded = page.waitForEvent('load');
    await deleteMyData(page);
    await reloaded;
    expect(api.sent.filter(r => r.method === 'DELETE').map(r => r.path)).toEqual(['/api/me']);
    expect(api.me()).toBeNull();
    expect(await page.evaluate(() => localStorage.getItem('hn-guestPass'))).toBeNull();
    expect(await page.evaluate(() => localStorage.getItem('hn-asked'))).toBeNull();
  });

  test('no signal at all: nothing is cleared silently; "Delete on this phone only" says the copy on Hamba nami stays', async ({
    page,
  }) => {
    const api = await fakeApi(page, { me: GUEST, offline: path => path === '/api/me' });
    await noted(page);
    await page.goto('');
    await expect(page.locator('#near .li').first()).toBeVisible();
    await deleteMyData(page);
    await expect(page.locator('#dlg-title')).toHaveText('Could not reach Hamba nami');
    await expect(page.locator('#dlg-body')).toContainText(
      'stay on Hamba nami until you delete your data again with internet',
    );
    expect(await accessibilityProblems(page), 'the choice').toEqual([]);
    // Cancel: nothing is deleted
    await page.locator('#dlg-btns').getByRole('button', { name: 'Cancel' }).click();
    await expect(page.locator('#dialog')).toBeHidden();
    expect(await page.evaluate(() => localStorage.getItem('hn-asked'))).not.toBeNull();

    await deleteMyData(page);
    await expect(page.locator('#dlg-title')).toHaveText('Could not reach Hamba nami');
    const reloaded = page.waitForEvent('load');
    await page.locator('#dlg-btns').getByRole('button', { name: 'Delete on this phone only' }).click();
    await expect(page.locator('#toast')).toContainText(
      'What you sent stays on Hamba nami until you delete your data again',
    );
    await reloaded;
    expect(api.me()).toEqual(GUEST); // still on the server: the next Delete my data deletes it
    expect(await page.evaluate(() => localStorage.getItem('hn-guestPass'))).toBe('true');
    expect(await page.evaluate(() => localStorage.getItem('hn-asked'))).toBeNull();
  });
});
