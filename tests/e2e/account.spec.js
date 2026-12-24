// Accounts, the menu and the profile: a passkey made and used with Chrome's virtual authenticator (a pretend
// fingerprint reader), the server's side answered by a small fake that follows the v0.15 contract's shapes.
// Passkeys need a real host name: an IP address cannot be a passkey's site, so these pages open on localhost.
import { randomBytes } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { test, expect } from './fixtures.js';

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const B64URL = /^[A-Za-z0-9_-]+$/;

/** axe findings as short lines, so a failure says what and where. */
async function axe(page) {
  const result = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  return result.violations.map(v => `${v.id}: ${v.nodes.map(n => n.target.join(' ')).join(', ')}`);
}

/** A signed-in rider as GET /api/me describes one. */
const rider = (changes = {}) => ({
  name: 'Thandi',
  since: '2026-11',
  role: 'rider',
  backup: true,
  votes: 12,
  agreed: 5,
  level: 'helper',
  ...changes,
});

const b64url = bytes => Buffer.from(bytes).toString('base64url');
const fromB64url = text => Buffer.from(text, 'base64url');

/**
 * The server, faked: answers /api/ like worker/index.js would, and keeps every request it got.
 * @param {import('@playwright/test').Page} page
 * @param {object | null} me who is signed in at the start
 */
async function fakeServer(page, me = null) {
  const server = { me, calls: [], challenges: {}, userId: '' };
  await page.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/^\/api\//, '');
    const method = request.method();
    const body = request.postData() ? JSON.parse(request.postData()) : undefined;
    server.calls.push({ method, path, body, origin: request.headers().origin });
    const reply = (json, status = 200) => route.fulfill({ status, json });

    if (path === 'lines') return route.fallback(); // the local server's empty list
    if (path === 'me' && method === 'GET') return reply({ me: server.me });
    if (path === 'auth/register/options') {
      server.challenges.reg = b64url(randomBytes(32));
      server.userId = b64url(randomBytes(16));
      return reply({
        publicKey: {
          challenge: server.challenges.reg,
          rp: { id: 'localhost', name: 'Hamba nami' },
          user: { id: server.userId, name: body.name, displayName: body.name },
          pubKeyCredParams: [
            { type: 'public-key', alg: -7 },
            { type: 'public-key', alg: -257 },
          ],
          authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'preferred' },
          attestation: 'none',
          timeout: 120000,
          excludeCredentials: [],
        },
      });
    }
    if (path === 'auth/register/verify') {
      const { name, backup } = server.calls.find(c => c.path === 'auth/register/options').body;
      server.me = { name, since: '2026-12', role: 'rider', backup, votes: 0, agreed: 0, level: 'new' };
      return reply({ me: server.me });
    }
    if (path === 'auth/login/options') {
      server.challenges.login = b64url(randomBytes(32));
      return reply({
        publicKey: {
          challenge: server.challenges.login,
          rpId: 'localhost',
          timeout: 120000,
          userVerification: 'preferred',
          allowCredentials: [],
        },
      });
    }
    if (path === 'auth/login/verify') {
      server.me = { ...rider(), name: 'Thandi', since: '2026-12', votes: 0, agreed: 0, level: 'new' };
      return reply({ me: server.me });
    }
    if (path === 'auth/logout' && method === 'POST') {
      server.me = null;
      return reply({ ok: true });
    }
    if (path === 'me' && method === 'PATCH') {
      if (body.name !== undefined && body.name.length < 2)
        return reply({ error: 'A nickname has 2 to 24 letters.' }, 400);
      server.me = { ...server.me, ...body };
      return reply({ me: server.me });
    }
    if (path === 'me' && method === 'DELETE') {
      server.me = null;
      return reply({ ok: true });
    }
    // trip backup (tripsui.js): nothing stored yet
    if (path === 'me/trips' && method === 'GET') return reply({ trips: [], places: {}, updated: 0 });
    if (path === 'me/trips' && method === 'PUT') return reply({ ok: true, updated: body.updated });
    return reply({ error: 'Not here.' }, 404);
  });
  return server;
}

/** Open the app on localhost (a passkey's site must be a name, not 127.0.0.1) and wait for the taxi lines. */
async function openOnLocalhost(page, baseURL) {
  const url = new URL(baseURL);
  url.hostname = 'localhost';
  await page.goto(url.href);
  await expect(page.locator('#near .li').first()).toBeVisible();
  return url.origin;
}

/** Chrome's pretend fingerprint reader: it makes and uses passkeys without anyone touching anything. */
async function addAuthenticator(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
    },
  });
}

const menu = page => page.locator('#menu');
const sheet = page => page.locator('#signin');

test('create an account with a passkey, log out, then log in with the same passkey', async ({ page, baseURL }) => {
  const server = await fakeServer(page);
  await addAuthenticator(page);
  const origin = await openOnLocalhost(page, baseURL);

  await page.locator('#menuBtn').click();
  await expect(menu(page)).toContainText('Guest');
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(menu(page)).toBeHidden(); // the menu closes before the sign-in sheet opens
  await expect(sheet(page)).toBeVisible();
  await expect(page.locator('#signin-title')).toBeFocused();

  await sheet(page).getByLabel('Nickname').fill('Thandi');
  const backupBox = sheet(page).getByRole('checkbox', { name: 'Back up my trips and Home/Work' });
  await expect(backupBox).not.toBeChecked(); // nothing is backed up unless the rider ticks it
  await backupBox.check();
  await sheet(page).getByRole('button', { name: 'Create account' }).click();
  await expect(sheet(page)).toBeHidden();
  await expect(page.locator('#toast')).toContainText('Welcome, Thandi. Your account is ready.');

  const options = server.calls.find(c => c.path === 'auth/register/options');
  expect(options.body).toEqual({ name: 'Thandi', backup: true });
  const made = server.calls.find(c => c.path === 'auth/register/verify');
  expect(made.method).toBe('POST');
  expect(made.origin).toBe(origin); // the server refuses cookie requests from other sites
  expect(made.body.credential).toEqual({
    id: expect.stringMatching(B64URL),
    rawId: made.body.credential.id,
    type: 'public-key',
    response: {
      clientDataJSON: expect.stringMatching(B64URL),
      authenticatorData: expect.stringMatching(B64URL),
      publicKey: expect.stringMatching(B64URL),
      publicKeyAlgorithm: -7,
      transports: expect.arrayContaining(['internal']),
    },
  });
  const created = JSON.parse(fromB64url(made.body.credential.response.clientDataJSON));
  expect(created).toMatchObject({ type: 'webauthn.create', challenge: server.challenges.reg, origin });
  // the public key is the SPKI form WebCrypto imports (an EC P-256 key starts with these bytes)
  expect(fromB64url(made.body.credential.response.publicKey).subarray(0, 2).toString('hex')).toBe('3059');

  // the menu shows who is signed in
  await page.locator('#menuBtn').click();
  await expect(menu(page).locator('.mwho')).toContainText('Thandi');
  await expect(menu(page).locator('.mwho')).toContainText('New route checker');
  await expect(menu(page).locator('.avatar')).toHaveText('T');

  await page.getByRole('button', { name: 'Profile & settings' }).click();
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page.locator('#menu-msg')).toHaveText('You are logged out. Your trips stay on this phone.');
  await expect(menu(page)).toContainText('Guest');
  expect(server.calls.filter(c => c.path === 'auth/logout').map(c => [c.method, c.origin])).toEqual([['POST', origin]]);

  // log in again: the phone offers the passkey it keeps for this site, no name needed
  await menu(page).getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(sheet(page)).toBeVisible();
  await sheet(page).getByRole('button', { name: 'Log in with your passkey' }).click();
  await expect(sheet(page)).toBeHidden();
  await expect(page.locator('#toast')).toContainText('Logged in as Thandi.');

  const used = server.calls.find(c => c.path === 'auth/login/verify');
  expect(used.origin).toBe(origin);
  expect(used.body.credential).toEqual({
    id: made.body.credential.id,
    rawId: made.body.credential.id,
    type: 'public-key',
    response: {
      clientDataJSON: expect.stringMatching(B64URL),
      authenticatorData: expect.stringMatching(B64URL),
      signature: expect.stringMatching(B64URL),
      userHandle: server.userId, // the account's id, kept inside the passkey
    },
  });
  const signed = JSON.parse(fromB64url(used.body.credential.response.clientDataJSON));
  expect(signed).toMatchObject({ type: 'webauthn.get', challenge: server.challenges.login, origin });
  expect(server.calls.find(c => c.path === 'auth/login/options').body).toEqual({});
});

test('a cancelled passkey is explained in plain words', async ({ page, baseURL }) => {
  await fakeServer(page);
  await openOnLocalhost(page, baseURL);
  // what the browser says when the rider closes its passkey question, or the phone has no passkey for the site
  await page.evaluate(() => {
    navigator.credentials.get = () =>
      Promise.reject(new DOMException('The operation either timed out or was not allowed.', 'NotAllowedError'));
  });
  await page.locator('#menuBtn').click();
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await sheet(page).getByRole('button', { name: 'Log in with your passkey' }).click();
  await expect(sheet(page).locator('.login-msg')).toHaveText(
    'No passkey was used: it was cancelled, or this phone has no passkey for Hamba nami. Try again, or create an account.',
  );
  await expect(sheet(page).getByRole('button', { name: 'Log in with your passkey' })).toBeFocused();
  expect(await axe(page), 'sign-in sheet').toEqual([]);

  await sheet(page).getByRole('button', { name: 'Not now' }).click();
  await expect(sheet(page)).toBeHidden();
  await expect(page.locator('#menuBtn')).toBeFocused();
});

test('profile: who you are, rename, backup off, and the menu items', async ({ page, baseURL }) => {
  const server = await fakeServer(page, rider());
  const origin = await openOnLocalhost(page, baseURL);

  await page.locator('#menuBtn').click();
  await expect(menu(page).locator('.mwho')).toContainText('Thandi');
  await expect(menu(page).locator('.mwho')).toContainText('Route helper');
  for (const item of ['Your trips', 'Check routes', 'Route feedback', 'About & privacy', 'Check for updates']) {
    await expect(menu(page).getByRole('button', { name: item })).toBeVisible();
  }
  await expect(menu(page).getByRole('switch', { name: /Ride recording/ })).toHaveAttribute('aria-checked', 'false');
  await expect(menu(page).locator('.mgroup')).toHaveCount(0); // riders do not publish: no owner rows
  expect(await axe(page), 'menu').toEqual([]);

  await page.getByRole('button', { name: 'Profile & settings' }).click();
  await expect(page.locator('#menu-title')).toHaveText('Profile & settings');
  await expect(page.locator('#menu-title')).toBeFocused();
  await expect(menu(page).locator('.pfacts dt')).toHaveText(['Member since', 'Level', 'Route votes']);
  await expect(menu(page).locator('.pfacts dd')).toHaveText([
    'November 2026',
    'Route helper',
    '12 votes, 5 agreed with other riders',
  ]);
  expect(await axe(page), 'profile').toEqual([]);

  const nickname = menu(page).getByLabel('Nickname');
  await expect(nickname).toHaveValue('Thandi');
  await nickname.fill('T');
  await nickname.press('Enter');
  await expect(page.locator('#p-name-err')).toHaveText('A nickname has 2 to 24 letters.');
  await expect(nickname).toHaveAttribute('aria-invalid', 'true');
  await nickname.fill('Thandi M');
  await menu(page).getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('#menu-msg')).toHaveText('Saved. Other riders now see you as Thandi M.');
  const renamed = server.calls.find(c => c.method === 'PATCH');
  expect([renamed.body, renamed.origin]).toEqual([{ name: 'Thandi M' }, origin]);
  await expect(nickname).toHaveValue('Thandi M');

  const backup = menu(page).getByRole('switch', { name: /Back up my trips/ });
  await expect(backup).toHaveAttribute('aria-checked', 'true');
  await backup.click();
  await expect(backup).toHaveAttribute('aria-checked', 'false');
  await expect(backup).toBeFocused();
  expect(server.calls.filter(c => c.method === 'PATCH').map(c => c.body)).toEqual([
    { name: 'Thandi M' },
    { backup: false },
  ]);
  await expect(page.locator('#menu-msg')).toContainText('Backup is off.');

  // back to the menu, then ride recording on (the same setting as before: storage 'rec')
  await page.getByRole('button', { name: 'Back to the menu' }).click();
  await expect(page.getByRole('button', { name: 'Profile & settings' })).toBeFocused();
  const recording = menu(page).getByRole('switch', { name: /Ride recording/ });
  await recording.click();
  await expect(recording).toHaveAttribute('aria-checked', 'true');
  expect(await page.evaluate(() => localStorage.getItem('hn-rec'))).toBe('true');

  // another screen's item: the menu closes first, then it opens (About)
  await menu(page).getByRole('button', { name: 'About & privacy' }).click();
  await expect(menu(page)).toBeHidden();
  await expect(page.locator('#dlg-title')).toHaveText('About Hamba nami');
  // says everything an account keeps, not less
  await expect(page.locator('#dlg-body')).toContainText(
    "a nickname, your passkey's public key, your votes and what you send",
  );
  await expect(page.locator('#dlg-body')).toContainText('your trips and Home/Work only with backup on');
  await expect(page.locator('#dlg-body')).not.toContainText('Update a route from a permit');
});

test('delete the account: asked first, then told what was deleted', async ({ page, baseURL }) => {
  const server = await fakeServer(page, rider());
  await openOnLocalhost(page, baseURL);
  await page.locator('#menuBtn').click();
  await page.getByRole('button', { name: 'Profile & settings' }).click();
  await page.getByRole('button', { name: 'Delete my account' }).click();
  await expect(menu(page)).toBeHidden();
  await expect(page.locator('#dlg-title')).toHaveText('Delete your account?');
  await expect(page.getByRole('button', { name: 'Keep my account' })).toBeFocused(); // the safe answer first

  await page.getByRole('button', { name: 'Keep my account' }).click();
  expect(server.calls.some(c => c.method === 'DELETE')).toBe(false);

  await page.locator('#menuBtn').click();
  await page.getByRole('button', { name: 'Profile & settings' }).click();
  await page.getByRole('button', { name: 'Delete my account' }).click();
  await page.getByRole('button', { name: 'Delete account' }).click();
  await expect(page.locator('#dlg-title')).toHaveText('Your account is deleted');
  await expect(page.locator('#dlg-body')).toContainText('your 12 votes on taxi routes');
  await expect(page.locator('#dlg-body')).toContainText('the trips backed up to your account');
  expect(server.calls.filter(c => c.method === 'DELETE').map(c => c.path)).toEqual(['me']);
  await page.getByRole('button', { name: 'OK' }).click();

  await page.locator('#menuBtn').click();
  await expect(menu(page)).toContainText('Guest');
});

test('guest menu: what an account gives; Escape, a tap beside it and Back close it', async ({ page }) => {
  await page.route('**/api/me', route => route.fulfill({ json: { me: null } }));
  await page.goto('');
  await expect(page.locator('#near .li').first()).toBeVisible();

  const open = async () => {
    await page.locator('#menuBtn').click();
    await expect(menu(page)).toBeVisible();
  };
  await open();
  await expect(menu(page)).toContainText('Log in to vote on routes and back up your trips');
  await expect(page.getByRole('button', { name: 'Log in', exact: true })).toBeFocused();
  await expect(menu(page).getByRole('button', { name: 'Profile & settings' })).toHaveCount(0);
  expect(await axe(page), 'guest menu').toEqual([]);

  await page.keyboard.press('Escape');
  await expect(menu(page)).toBeHidden();
  await expect(page.locator('#menuBtn')).toBeFocused();

  await open();
  await page.mouse.click(380, 420); // the dimmed map beside the panel
  await expect(menu(page)).toBeHidden();

  await open();
  await page.goBack(); // the phone's Back button
  await expect(menu(page)).toBeHidden();
  await expect(page.locator('body')).toHaveAttribute('data-view', 'home');
  await expect(page.locator('#menuBtn')).toBeFocused();
});

test('the owner account sees its own group in the menu: Scan a permit and Owner dashboard', async ({
  page,
  baseURL,
}) => {
  await fakeServer(page, rider({ name: 'Owner', role: 'owner', level: 'expert' }));
  await openOnLocalhost(page, baseURL);
  await page.locator('#menuBtn').click();
  const group = menu(page).getByRole('region', { name: 'Owner' });
  await expect(group.getByRole('link', { name: /Scan a permit/ })).toHaveAttribute('href', 'owner.html#scan');
  await expect(group.getByRole('link', { name: /Owner dashboard/ })).toHaveAttribute('href', 'owner.html#overview');
  expect(await axe(page), 'owner menu').toEqual([]);
});

test("owner rows: hidden for a guest, shown on a phone the owner page marked as the owner's", async ({ page }) => {
  await page.route('**/api/me', route => route.fulfill({ json: { me: null } }));
  const openMenu = async () => {
    await expect(page.locator('#near .li').first()).toBeVisible();
    await page.locator('#menuBtn').click();
    await expect(menu(page)).toContainText('Guest');
  };
  const scan = menu(page).getByRole('link', { name: /Scan a permit/ });
  const dashboard = menu(page).getByRole('link', { name: /Owner dashboard/ });

  await page.goto('');
  await openMenu();
  await expect(scan).toHaveCount(0);
  await expect(dashboard).toHaveCount(0);
  await expect(menu(page).getByRole('region', { name: 'Owner' })).toHaveCount(0);

  await page.keyboard.press('Escape');
  await expect(menu(page)).toBeHidden();

  // what owner.html sets once it has owner access on this phone (it holds no secret)
  await page.addInitScript(() => localStorage.setItem('hn.ownerDevice', '1'));
  await page.reload();
  await openMenu();
  await expect(scan).toBeVisible();
  await expect(scan).toHaveAttribute('href', 'owner.html#scan');
  await expect(scan).toContainText('Take a photo, check it, update the route');
  await expect(menu(page).locator('#m-scan .ic use')).toHaveAttribute('href', '#i-camera');
  await expect(dashboard).toBeVisible();
  await expect(dashboard).toHaveAttribute('href', 'owner.html#overview');
  await expect(dashboard).toContainText('Published routes, reviews and feedback');
  expect(await axe(page), "menu on the owner's phone").toEqual([]);
});

test('Delete my data also forgets the owner key and the Owner rows on this phone', async ({ page }) => {
  await page.route('**/api/me', route => route.fulfill({ json: { me: null } }));
  // what owner.html leaves on the owner's phone: its note, and the key when "Remember on this phone" was ticked (or
  // for this tab only). Set once: the page reloads after the delete.
  await page.addInitScript(() => {
    if (sessionStorage.getItem('test-seeded')) return;
    sessionStorage.setItem('test-seeded', '1');
    localStorage.setItem('hn.ownerDevice', '1');
    localStorage.setItem('hn-owner-key', 'kept-owner-key');
    sessionStorage.setItem('hn-owner-key', 'tab-owner-key');
  });
  await page.goto('');
  await expect(page.locator('#near .li').first()).toBeVisible();
  await page.locator('#menuBtn').click();
  await expect(menu(page).getByRole('region', { name: 'Owner' })).toBeVisible();

  await menu(page).getByRole('button', { name: 'About & privacy' }).click();
  await page.getByRole('button', { name: 'Delete my data on this phone' }).click();
  await expect(page.locator('#dlg-title')).toHaveText('Delete your data?');
  await expect(page.locator('#dlg-body')).toContainText('The owner key kept on this phone goes too.');
  const reloaded = page.waitForEvent('load');
  await page.locator('#dlg-btns').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.locator('#toast')).toContainText('Hamba nami keeps nothing else about you.');
  await reloaded;

  await expect(page.locator('#near .li').first()).toBeVisible();
  const left = await page.evaluate(() => [
    localStorage.getItem('hn.ownerDevice'),
    localStorage.getItem('hn-owner-key'),
    sessionStorage.getItem('hn-owner-key'),
  ]);
  expect(left).toEqual([null, null, null]);
  await page.locator('#menuBtn').click();
  await expect(menu(page)).toContainText('Guest');
  await expect(menu(page).getByRole('region', { name: 'Owner' })).toHaveCount(0);
  await expect(menu(page).locator('.mgroup')).toHaveCount(0);
});
