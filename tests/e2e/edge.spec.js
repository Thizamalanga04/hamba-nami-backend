// Harder conditions: no GPS, outside the area, no signal, a small phone, a desktop screen.
import { test, expect, view } from './fixtures.js';

test.describe('without location', () => {
  test.use({ permissions: [], geolocation: undefined });

  test('asks to turn on location and still lists the mapped routes', async ({ page }) => {
    await page.goto('');
    await expect(page.locator('#locCard')).toContainText('Find taxis near you');
    await expect(page.locator('#nearCap')).toHaveText('Taxi routes mapped so far');
    await expect(page.locator('#near .li').first()).toBeVisible();
    // a line and the one back the other way are one row, each saying how sure it is
    const rows = await page.locator('#near .li b').allTextContents();
    const pairs = rows.map(r => r.split(' ↔ ').sort().join('|'));
    expect(new Set(pairs).size).toBe(rows.length);
    await expect(page.locator('#near .li .tagx')).toHaveCount(rows.length);
  });

  test('a trip still plans once you search where you start', async ({ page }) => {
    await page.goto('');
    await page.locator('#pill').click();
    await page.locator('#q').fill('warwick');
    await page.locator('#s-list .li').first().click();
    await expect(page.locator('#noroute')).toContainText('Where are you starting?');
    await page.locator('#nrSearch').click();
    await page.locator('#q').fill('woodlands');
    await page.locator('#s-list .li').first().click();
    await expect(page.locator('#best')).toBeVisible();
  });
});

// (elsewhere in South Africa home offers to ask for routes there: addroute.spec.js)
test.describe('outside Durban south, near it (Pinetown)', () => {
  test.use({ geolocation: { latitude: -29.81, longitude: 30.86, accuracy: 20 } });

  test('says the area is not covered yet', async ({ page }) => {
    await page.goto('');
    await expect(page.locator('#locCard')).toContainText('You are outside Durban south');
  });
});

test.describe('small phone', () => {
  test.use({ viewport: { width: 320, height: 568 } });

  test('the route preview fits and the Go button is reachable', async ({ page }) => {
    await page.goto('');
    await page.locator('#pill').click();
    await page.locator('#q').fill('warwick');
    await page.locator('#s-list .li').first().click();
    await expect(page.locator('#go')).toBeInViewport();
  });
});

// A phone held sideways: the panel at the side is narrow there. "Step 2 of 3" once ran under Go mode's report button,
// and the route preview's Go now ran past the panel's edge, with the route bubbles under the panel.
for (const [width, height] of [
  [667, 375],
  [568, 320],
]) {
  test.describe(`phone held sideways, ${width}x${height}`, () => {
    test.use({ viewport: { width, height } });

    test('the route preview: Save, Share and Go now fit inside the panel, the bubbles beside it', async ({ page }) => {
      await page.goto('');
      await expect(page.locator('#near .li').first()).toBeVisible();
      await page.locator('#pill').click();
      await page.locator('#q').fill('chatsworth centre');
      await page.locator('#s-list .li').first().click();
      await expect(page.locator('#go')).toBeVisible();
      const panel = await page.locator('#sheet').boundingBox();
      for (const id of ['#saveTrip', '#share', '#go']) {
        const box = await page.locator(id).boundingBox();
        const inside =
          box.x >= panel.x &&
          box.x + box.width <= panel.x + panel.width &&
          box.y >= panel.y &&
          box.y + box.height <= panel.y + panel.height;
        expect(inside, `${id} is inside the panel`).toBe(true);
        expect(box.width, `${id} is a thumb's size`).toBeGreaterThanOrEqual(48);
      }
      // the words of Save and Share stay for screen readers, and Go now keeps its own
      await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Share', exact: true })).toBeVisible();
      await expect(page.locator('#go')).toHaveText('Go now');
      expect(await page.locator('#planBtns').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      // two ways to go, a bubble each: once the map has framed the trip, they and the destination's name tag are on the
      // map beside the panel, not under it
      await expect(page.locator('.bubble')).toHaveCount(2);
      const tags = page.locator('.bubble, .chip.dest');
      const edges = () =>
        tags.evaluateAll(els => {
          const boxes = els.map(el => el.getBoundingClientRect());
          return [Math.min(...boxes.map(b => b.left)), Math.max(...boxes.map(b => b.right))];
        });
      await expect.poll(async () => (await edges())[0]).toBeGreaterThanOrEqual(panel.x + panel.width);
      expect((await edges())[1]).toBeLessThanOrEqual(width);
    });

    // The badge saying how sure the route is once wrapped under the Save / Share / Go now bar here, out of sight.
    test('the route preview says how sure the route is on its first line, in sight above Go now', async ({ page }) => {
      await page.goto('');
      await expect(page.locator('#near .li').first()).toBeVisible();
      await page.locator('#pill').click();
      await page.locator('#q').fill('chatsworth centre');
      await page.locator('#s-list .li').first().click();
      const badge = page.locator('#sure .sure');
      await expect(badge).toHaveText('ESTIMATED');
      await expect(badge).toBeInViewport({ ratio: 1 });
      const sure = await badge.boundingBox();
      const taxis = await page.locator('#total').boundingBox();
      const buttons = await page.locator('#planBtns').boundingBox();
      expect(Math.abs(sure.y + sure.height / 2 - (taxis.y + taxis.height / 2)), 'beside "1 taxi"').toBeLessThan(20);
      expect(sure.y + sure.height, 'above Save, Share and Go now').toBeLessThanOrEqual(buttons.y);
      // nothing lies over it
      expect(
        await badge.evaluate(el => {
          const r = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
        }),
      ).toBe(true);
    });

    test('Go mode shows the whole step count between the round buttons', async ({ page }) => {
      await page.addInitScript(() => localStorage.setItem('hn-rec', 'false')); // said no to recording before
      await page.goto('');
      await expect(page.locator('#near .li').first()).toBeVisible();
      await page.locator('#pill').click();
      await page.locator('#q').fill('warwick');
      await page.locator('#s-list .li').first().click();
      await page.locator('#go').click();
      await expect.poll(() => view(page)).toBe('ride');
      const step = page.locator('#nav-step');
      await expect(step).toHaveText(/^Step 1 of \d+$/);
      await page.locator('#next').click();
      await expect(step).toHaveText(/^Step 2 of \d+$/);
      const fit = await step.evaluate(el => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const text = range.getBoundingClientRect();
        const end = document.getElementById('end').getBoundingClientRect();
        const report = document.getElementById('report').getBoundingClientRect();
        const bar = document.getElementById('sheet').getBoundingClientRect();
        return {
          afterEnd: text.left >= end.right,
          beforeReport: text.right <= report.left,
          inBar: text.top >= bar.top && text.bottom <= bar.bottom,
          notCut: el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight,
        };
      });
      expect(fit).toEqual({ afterEnd: true, beforeReport: true, inBar: true, notCut: true });
      // the round buttons are still a thumb's size
      for (const id of ['#end', '#report', '#next']) {
        expect((await page.locator(id).boundingBox()).width, id).toBeGreaterThanOrEqual(48);
      }
    });
  });
}

// The menu button sits at the top left inside the panel wherever the panel is at the side (owner: the menu on the
// left), and the open menu covers all of the panel: nothing of it, nor the button, shows beside the menu.
for (const [width, height] of [
  [667, 375],
  [1280, 800],
]) {
  test.describe(`menu with the panel at the side, ${width}x${height}`, () => {
    const desktop = width > 1000;
    test.use({ viewport: { width, height }, isMobile: !desktop, hasTouch: !desktop });

    test('the menu button is at the top left of the panel, and the open menu covers the panel', async ({ page }) => {
      await page.goto('');
      await expect(page.locator('#near .li').first()).toBeVisible();
      const panel = await page.locator('#sheet').boundingBox();
      const button = await page.locator('#menuBtn').boundingBox();
      expect(button.x, 'inside the panel').toBeGreaterThanOrEqual(panel.x);
      expect(button.x + button.width, 'at its left').toBeLessThanOrEqual(panel.x + 90);
      expect(button.y, 'inside the panel').toBeGreaterThanOrEqual(panel.y);
      expect(button.y + button.height, 'at its top').toBeLessThanOrEqual(panel.y + 90);
      await page.locator('#menuBtn').click();
      await expect.poll(async () => (await page.locator('#menu').boundingBox()).x).toBe(0); // slid in from the left
      const menu = await page.locator('#menu').boundingBox();
      expect(menu.x + menu.width, 'covers the whole panel').toBeGreaterThanOrEqual(panel.x + panel.width);
      expect(menu.height).toBeGreaterThanOrEqual(height - 1);
    });
  });
}

// Words a rider needs are never cut short with "…": the destination in the route preview's header, the roads that
// tell two ways to go apart, and where the next step of Go mode goes.
for (const [width, height] of [
  [320, 640],
  [390, 844],
  [667, 375],
]) {
  test.describe(`nothing cut short, ${width}x${height}`, () => {
    test.use({ viewport: { width, height } });
    /** The whole text shows: nothing cut off at its end or hidden below it. */
    const whole = locator =>
      locator.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight);

    test('the destination, the ways to go and the next step are shown whole', async ({ page }) => {
      await page.addInitScript(() => localStorage.setItem('hn-rec', 'false')); // said no to recording before
      await page.goto('');
      await expect(page.locator('#near .li').first()).toBeVisible();
      await page.locator('#pill').click();
      await page.locator('#q').fill('chatsworth centre');
      await page.locator('#s-list .li').first().click();
      await expect(page.locator('#toName')).toHaveText('Chatsworth Centre');
      expect(await whole(page.locator('#toName')), 'the destination').toBe(true);
      const ways = page.locator('#alts .alt .v');
      await expect(ways).toHaveCount(2);
      for (const way of await ways.all()) {
        await expect(way).toContainText('via ');
        expect(await whole(way), 'the roads it goes via').toBe(true);
      }
      await page.goto('');
      await expect(page.locator('#near .li').first()).toBeVisible();
      await page.locator('#pill').click();
      await page.locator('#q').fill('warwick');
      await page.locator('#s-list .li').first().click();
      await expect(page.locator('#toName')).toHaveText('Warwick Junction taxi ranks');
      expect(await whole(page.locator('#toName')), 'the destination').toBe(true);
      await page.locator('#go').click();
      await expect.poll(() => view(page)).toBe('ride');
      const next = page.locator('#nav-rem');
      await expect(next).toHaveText('Next: Taxi toward Durban CBD');
      expect(await whole(next), 'where the next step goes').toBe(true);
      await expect(next).toBeInViewport({ ratio: 1 });
    });
  });
}

// The route preview's labels (the route bubbles and the destination's red flag) stay on the part of the map you can
// see: on the screen, clear of the round buttons and the map credit, off the dots for you and where to stand, and off
// each other. They once ran under the locate button, off the screen's edge and over the credit and the dots.
for (const [width, height] of [
  [320, 640],
  [390, 844],
  [568, 320],
]) {
  for (const place of ['chatsworth centre', 'warwick']) {
    test.describe(`the map's labels, ${width}x${height}`, () => {
      test.use({ viewport: { width, height } });

      test(`${place}: clear of the buttons, the map credit, the dots and each other`, async ({ page }) => {
        await page.goto('');
        await expect(page.locator('#near .li').first()).toBeVisible();
        await page.locator('#pill').click();
        await page.locator('#q').fill(place);
        await page.locator('#s-list .li').first().click();
        await expect(page.locator('#go')).toBeVisible();
        await expect(page.locator('.chip.dest')).toBeVisible();
        const layout = () =>
          page.evaluate(() => {
            const shown = el => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
            const boxes = selector =>
              [...document.querySelectorAll(selector)].filter(shown).map(el => {
                const b = el.getBoundingClientRect();
                return { what: el.id || el.className, l: b.left, t: b.top, r: b.right, b: b.bottom };
              });
            const sheet = document.getElementById('sheet').getBoundingClientRect();
            return {
              labels: boxes('.bubble, .chip.dest'),
              others: boxes('#locate, #recenter, .maplibregl-ctrl-attrib, .me, .mk.on'),
              sheet: { l: sheet.left, t: sheet.top, r: sheet.right, b: sheet.bottom },
            };
          });
        // the camera moves to show the whole trip, and the labels are placed again where it stops
        let before = '';
        await expect
          .poll(
            async () => {
              const now = JSON.stringify(await layout());
              const still = now === before;
              before = now;
              return still;
            },
            { intervals: [400] },
          )
          .toBe(true);
        const { labels, others, sheet } = await layout();
        const meet = (a, b) =>
          Math.min(a.r, b.r) - Math.max(a.l, b.l) > 0 && Math.min(a.b, b.b) - Math.max(a.t, b.t) > 0;
        const side = sheet.r < width * 0.8; // the panel is at the side: labels beside it; else above it
        for (const label of labels) {
          expect(label.l >= 0 && label.r <= width && label.t >= 0, `${label.what} on the screen`).toBe(true);
          expect(side ? label.l >= sheet.r : label.b <= sheet.t, `${label.what} off the panel`).toBe(true);
          for (const other of others) expect(meet(label, other), `${label.what} over ${other.what}`).toBe(false);
        }
        labels.forEach((a, i) =>
          labels.slice(i + 1).forEach(b => expect(meet(a, b), `${a.what} over ${b.what}`).toBe(false)),
        );
        // with two ways to go, the chosen one always has its bubble
        if (place.startsWith('chatsworth')) await expect(page.locator('.bubble.sel')).toHaveCount(1);
      });
    });
  }
}

test.describe('desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false });

  test('the panel sits beside the map', async ({ page }) => {
    await page.goto('');
    await expect(page.locator('#near .li').first()).toBeVisible();
    const box = await page.locator('#sheet').boundingBox();
    expect(box && box.width).toBeLessThan(500);
    expect(await view(page)).toBe('home');
  });
});

test.describe('offline', () => {
  test.use({ serviceWorkers: 'allow' });

  test('opens again with no signal after one visit', async ({ page, context, problems }) => {
    await page.goto('?sw'); // the offline helper is off on this computer unless asked for
    await expect(page.locator('#near .li').first()).toBeVisible();
    await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.ready;
      return reg.active && reg.active.state;
    });
    await page.reload();
    await expect(page.locator('#near .li').first()).toBeVisible();
    await context.setOffline(true);
    await page.reload();
    await expect(page.locator('#near .li').first()).toBeVisible();
    await context.setOffline(false);
    // with no signal the browser reports the requests it could not make; that is the point of this test
    const offline = /ERR_INTERNET_DISCONNECTED|ERR_FAILED/;
    for (let i = problems.length - 1; i >= 0; i--) if (offline.test(problems[i])) problems.splice(i, 1);
  });
});
