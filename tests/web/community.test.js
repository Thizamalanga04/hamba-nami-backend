// Run: npm test     The rider community on the server (worker/community.js, accounts.js, review.js, feedback.js,
// router.js): accounts and sessions, trip backups, votes and reputation, suggested ways, feedback, the owner's tools,
// rate limits and the alarm, all through real HTTP requests to the router over a faithful fake of the Durable Object
// storage (tests/web/helpers/).
import test from 'node:test';
import assert from 'node:assert/strict';
import { LIMITS } from '../../web/js/shared/community-rules.js';
import { hashToken } from '../../worker/auth.js';
import { recount } from '../../worker/review.js';
import { createWorld, DAY, LINE, ORIGIN, OTHER_LINE } from './helpers/world.js';

/** @typedef {ReturnType<typeof createWorld>} World */
/** @typedef {ReturnType<World['phone']>} Phone */

const SIGN_IN = { error: 'Sign in first.', signIn: true };

/**
 * Riders with accounts older than a day (a new account's vote weighs half), each on its own connection.
 * @param {World} world
 * @param {string[]} names
 * @returns {Promise<Phone[]>}
 */
async function riders(world, names) {
  const phones = names.map((_, i) => world.phone({ ip: `10.0.${Math.floor(Math.random() * 250)}.${i + 1}` }));
  for (const [i, phone] of phones.entries()) await phone.signUp(names[i]);
  world.clock.now += 2 * DAY;
  return phones;
}

/** @param {Phone} phone */
const idOf = phone => /** @type {string} */ (/** @type {any} */ (phone.passkey).userHandle);
/** @param {Phone} phone */
const me = async phone => (await phone.send('GET', '/api/me')).body.me;
/** @param {Phone} phone @param {string} line @param {string} choice @param {object} [extra] */
const vote = (phone, line, choice, extra = {}) =>
  phone.send('POST', '/api/votes', { body: { line, choice, ...extra } });
/** @param {World} world @param {Phone} phone */
const account = (world, phone) => world.storage.peek(`acct:${idOf(phone)}`);

/** A recorded ride of `n` points about 48 m apart, inside the service area. */
const ride = (n = 30, lat = -29.93) => Array.from({ length: n }, (_, i) => [30.95 + i * 0.0005, lat]);

/** A route line as the owner page publishes it (see tests/web/worker.test.js). */
const publishedLine = (extra = {}) => ({
  id: 'permit-montclair-to-cbd',
  name: 'Montclair \u2192 CBD',
  toward: 'Durban CBD',
  coords: [
    [30.961, -29.924],
    [30.97, -29.92],
    [30.98, -29.91],
  ],
  names: [0, 1, 1],
  roads: ['Kenyon Howden Road', 'South Coast Road'],
  nostop: [],
  replaces: ['montclair-cbd'],
  permit: { listed: ['Kenyon Howden Road'] },
  ...extra,
});

/** The permit of a checked ('verified') route, with the owner page's three-step checklist. */
const checkedPermit = (extra = {}) => ({
  listed: ['Kenyon Howden Road'],
  checks: { document: 'pass', valid: 'pass', route: 'warn', connected: 'pass' },
  seen: true,
  validUntil: '2027-06',
  number: 'LB 0457/2019-KZN',
  region: { province: 'KZN', area: 'eThekwini' },
  association: 'Durban South Taxi Association',
  confirmed: { number: true, region: true, association: true },
  ...extra,
});

/* ---------- accounts and sessions ---------- */

test('accounts: a nickname and a passkey only; 10 new accounts an hour per connection; at most 50 000', async () => {
  const world = createWorld();
  const options = (/** @type {string} */ name, ip = '41.1.1.1') =>
    world.send('POST', '/api/auth/register/options', { body: { name }, ip });
  const bad = await options('a@b.co');
  assert.deepEqual([bad.status, bad.body.error], [400, 'Use a nickname without numbers, links or e-mail addresses.']);
  for (let i = 0; i < 10; i++) assert.equal((await options('Rider')).status, 200);
  const eleventh = await options('Rider');
  assert.deepEqual(
    [eleventh.status, eleventh.body.error],
    [429, 'Too many new accounts from this connection. Try again in an hour.'],
  );
  assert.equal((await options('Rider', '41.1.1.2')).status, 200);
  world.clock.now += 60 * 60 * 1000;
  assert.equal((await options('Rider')).status, 200);

  const phone = world.phone({ ip: '41.9.9.9' });
  await phone.signUp('Zodwa');
  // nothing but the nickname and what the community needs
  assert.deepEqual(Object.keys(account(world, phone)).sort(), [
    'agreed',
    'backup',
    'blocked',
    'created',
    'creds',
    'disagreed',
    'id',
    'name',
    'role',
    'sessions',
    'sugs',
    'voted',
  ]);
  assert.equal(world.storage.peek('meta:accounts'), 1);

  await world.storage.put('meta:accounts', 50000);
  const full = await options('Late', '41.1.1.3');
  assert.equal(full.status, 503);
});

test('sessions last 180 days, are renewed when less than 90 are left, then run out', async () => {
  const world = createWorld();
  const phone = world.phone();
  await phone.signUp('Bongani');
  const token = phone.token;
  const key = `sess:${await hashToken(token)}`;
  assert.equal(world.storage.peek(key).exp, world.clock.now + 180 * DAY);

  world.clock.now += 89 * DAY;
  assert.deepEqual((await phone.send('GET', '/api/me')).cookies, []);
  world.clock.now += 2 * DAY;
  const renewed = await phone.send('GET', '/api/me');
  assert.deepEqual(renewed.cookies, [`hn_s=${token}; Path=/api/; HttpOnly; Secure; SameSite=Strict; Max-Age=15552000`]);
  assert.equal(world.storage.peek(key).exp, world.clock.now + 180 * DAY);

  world.clock.now += 180 * DAY;
  const expired = await phone.send('GET', '/api/me');
  assert.deepEqual(expired.body, { me: null });
  assert.deepEqual(expired.cookies, ['hn_s=; Path=/api/; HttpOnly; Secure; SameSite=Strict; Max-Age=0']);
  assert.equal(world.storage.peek(key), undefined);
});

test('everything that needs an account answers 401 { error, signIn: true } to a guest', async () => {
  const world = createWorld();
  const guest = world.phone();
  const asks = [
    ['PATCH', '/api/me', { name: 'X' }],
    ['DELETE', '/api/me'],
    ['GET', '/api/me/trips'],
    ['PUT', '/api/me/trips', { trips: [], updated: 1 }],
    ['POST', '/api/votes', { line: LINE, choice: 'yes' }],
    ['DELETE', `/api/votes/${LINE}`],
    ['POST', '/api/suggestions', { line: LINE, pts: ride() }],
  ];
  for (const [method, path, body] of asks) {
    const answer = await guest.send(/** @type {string} */ (method), /** @type {string} */ (path), { body });
    assert.deepEqual([answer.status, answer.body], [401, SIGN_IN], `${method} ${path}`);
  }
  assert.deepEqual((await guest.send('GET', '/api/me')).body, { me: null });
  // a cookie for a session that is gone is cleared
  guest.token = 'A'.repeat(43);
  const stale = await guest.send('GET', '/api/me/trips');
  assert.deepEqual([stale.status, stale.body], [401, SIGN_IN]);
  assert.equal(guest.token, '');
});

test('one account keeps at most 10 sessions: signing in on an 11th phone signs out the oldest', async () => {
  const world = createWorld();
  const first = world.phone();
  await first.signUp('Precious');
  const others = [];
  for (let i = 0; i < 10; i++) {
    const phone = world.phone();
    phone.passkey = first.passkey;
    assert.equal((await phone.signIn()).status, 200);
    others.push(phone);
  }
  assert.equal(account(world, first).sessions.length, 10);
  assert.equal(await me(first), null);
  for (const phone of others) assert.equal((await me(phone)).name, 'Precious');
});

test('me: change the nickname and backup; signing out ends only this session', async () => {
  const world = createWorld();
  const phone = world.phone();
  await phone.signUp('Mpho');
  const renamed = await phone.send('PATCH', '/api/me', { body: { name: '  Mpho  K ' } });
  assert.equal(renamed.body.me.name, 'Mpho K');
  const bad = await phone.send('PATCH', '/api/me', { body: { name: 'x' } });
  assert.deepEqual([bad.status, bad.body.error], [400, 'A nickname has 2 to 24 letters.']);
  assert.equal((await phone.send('PATCH', '/api/me', { body: { backup: 'yes' } })).status, 400);
  assert.equal((await phone.send('PATCH', '/api/me', { body: { backup: true } })).body.me.backup, true);

  const laptop = world.phone();
  laptop.passkey = phone.passkey;
  await laptop.signIn();
  await phone.send('POST', '/api/auth/logout');
  assert.equal(await me(phone), null);
  assert.equal((await me(laptop)).name, 'Mpho K');
});

/* ---------- trips ---------- */

test('trips: kept only while backup is on, checked and cleaned, deleted when backup goes off', async () => {
  const world = createWorld();
  const phone = world.phone();
  await phone.signUp('Lerato');
  assert.deepEqual((await phone.send('GET', '/api/me/trips')).body, { trips: [], places: {}, updated: 0 });

  const home = { name: 'Home', p: [30.9612345, -29.9239], kind: 'pin' };
  const body = {
    trips: [
      { id: 'trip-1', from: null, to: home, saved: true, n: 3, d: 2, last: 20444, secret: 'dropped' },
      { id: 'BAD ID', to: home },
    ],
    places: { home, work: { name: 'Far away', p: [151.2, -33.8], kind: 'pin' } },
    updated: 1766390400000,
  };
  const off = await phone.send('PUT', '/api/me/trips', { body });
  assert.deepEqual([off.status, off.body], [409, { error: 'Backup is off.' }]);

  await phone.send('PATCH', '/api/me', { body: { backup: true } });
  assert.deepEqual((await phone.send('PUT', '/api/me/trips', { body })).body, { ok: true, updated: 1766390400000 });
  const kept = (await phone.send('GET', '/api/me/trips')).body;
  assert.deepEqual(kept.trips, [
    {
      id: 'trip-1',
      from: null,
      to: { name: 'Home', p: [30.96123, -29.9239], kind: 'pin' },
      saved: true,
      n: 3,
      d: 2,
      last: 20444,
    },
  ]);
  assert.deepEqual(Object.keys(kept.places), ['home']);

  assert.equal((await phone.send('PUT', '/api/me/trips', { body: { trips: 'no', updated: 1 } })).status, 400);
  const huge = JSON.stringify({ ...body, filler: 'x'.repeat(LIMITS.tripsBodyChars) });
  assert.equal((await phone.send('PUT', '/api/me/trips', { raw: huge })).status, 413);

  await phone.send('PATCH', '/api/me', { body: { backup: false } });
  assert.equal(world.storage.peek(`trips:${idOf(phone)}`), undefined);
  assert.deepEqual((await phone.send('GET', '/api/me/trips')).body.trips, []);
});

/* ---------- votes and reputation ---------- */

test('votes: one per rider per line (a new vote replaces the old), checked before it is kept', async () => {
  const world = createWorld();
  const [rider] = await riders(world, ['Sbu']);
  const first = await vote(rider, LINE, 'yes', { rode: true });
  assert.deepEqual(first.body.review, { s: 'open', y: 1, n: 0, top: null, wy: 1.5, wn: 0, g: 0 });
  const second = await vote(rider, LINE, 'no', { reason: 'other-road' });
  assert.deepEqual(second.body.review, { s: 'open', y: 0, n: 1, top: null, wy: 0, wn: 1, g: 0 });
  assert.deepEqual(world.storage.keys(`vote:${LINE}:`), [`vote:${LINE}:${idOf(rider)}`]);
  assert.equal((await me(rider)).votes, 1);
  const mine = (await rider.send('GET', `/api/review/${LINE}`)).body.mine;
  assert.deepEqual(mine, { choice: 'no', reason: 'other-road', rode: false });

  const refused = [
    [{ line: LINE, choice: 'maybe' }, 400],
    [{ line: LINE, choice: 'yes', reason: 'other-road' }, 400],
    [{ line: LINE, choice: 'no', reason: 'too slow' }, 400],
    [{ line: 'no-such-line', choice: 'yes' }, 400],
    [{ line: LINE, choice: 's:abcdefghij12' }, 409],
  ];
  for (const [body, status] of refused) {
    assert.equal((await rider.send('POST', '/api/votes', { body })).status, status, JSON.stringify(body));
  }

  const dropped = await rider.send('DELETE', `/api/votes/${LINE}`);
  assert.deepEqual(dropped.body, { review: null });
  assert.equal((await me(rider)).votes, 0);
});

test('a published line can be reviewed too; an unknown line cannot', async () => {
  const world = createWorld();
  const [rider] = await riders(world, ['Khanyi']);
  assert.equal((await rider.send('GET', '/api/review/permit-montclair-to-cbd')).status, 404);
  await world.send('POST', '/api/lines', { body: publishedLine(), headers: world.ownerHeaders, origin: null });
  assert.equal((await vote(rider, 'permit-montclair-to-cbd', 'yes')).status, 200);
  const answer = await rider.send('GET', '/api/review/permit-montclair-to-cbd');
  assert.equal(answer.body.review.y, 1);
});

test('300 votes a day per account', async () => {
  const world = createWorld();
  const [rider] = await riders(world, ['Busy']);
  for (let i = 0; i < 300; i++) await vote(rider, i % 2 ? LINE : OTHER_LINE, i % 3 ? 'yes' : 'no');
  const tooMany = await vote(rider, LINE, 'yes');
  assert.deepEqual([tooMany.status, tooMany.body.error], [429, 'You voted a lot today. Try again tomorrow.']);
  world.clock.now += DAY;
  assert.equal((await vote(rider, LINE, 'yes')).status, 200);
});

test('riders confirm a line; votes that agreed earn reputation once, and lose it when riders change their minds', async () => {
  const world = createWorld();
  const [a, b, c, d] = await riders(world, ['Anele', 'Bheki', 'Cebo', 'Dudu']);
  await vote(a, LINE, 'yes');
  await vote(b, LINE, 'yes');
  const third = await vote(c, LINE, 'yes');
  assert.equal(third.body.review.s, 'confirmed');
  for (const phone of [a, b, c]) assert.equal((await me(phone)).agreed, 1);

  const against = await vote(d, LINE, 'no', { reason: 'no-taxis' });
  assert.equal(against.body.review.s, 'confirmed');
  assert.deepEqual([account(world, d).agreed, account(world, d).disagreed], [0, 1]);
  assert.equal(world.storage.peek(`vote:${LINE}:${idOf(d)}`).credit, -1);
  assert.deepEqual((await world.send('GET', '/api/lines')).body.reviews, { [LINE]: { s: 'confirmed', y: 3, n: 1 } });

  // counting again changes nothing
  await recount(world.storage, LINE, world.clock.now);
  await recount(world.storage, LINE, world.clock.now);
  assert.equal(account(world, a).agreed, 1);
  assert.equal(account(world, d).disagreed, 1);

  // one rider changes their mind: riders have not decided any more, so nobody keeps reputation from this line
  const changed = await vote(a, LINE, 'no', { reason: 'other-road' });
  assert.equal(changed.body.review.s, 'open');
  for (const phone of [a, b, c, d])
    assert.deepEqual([account(world, phone).agreed, account(world, phone).disagreed], [0, 0]);
});

test('riders dispute a line: three say not this way', async () => {
  const world = createWorld();
  const phones = await riders(world, ['Eli', 'Fezi', 'Gugu']);
  for (const phone of phones) await vote(phone, LINE, 'no', { reason: 'other-end' });
  assert.deepEqual((await world.send('GET', '/api/lines')).body.reviews[LINE], { s: 'disputed', y: 0, n: 3 });
  for (const phone of phones) assert.equal((await me(phone)).agreed, 1);
});

test('blocking, deleting an account and resetting a line give back exactly the reputation votes earned', async () => {
  const world = createWorld();
  const [a, b, c] = await riders(world, ['Hle', 'Ibo', 'Jabu']);
  for (const phone of [a, b, c]) await vote(phone, LINE, 'yes');
  const block = (/** @type {Phone} */ phone, blocked = true) =>
    world.send('POST', `/api/owner/accounts/${idOf(phone)}/block`, {
      body: { blocked },
      headers: world.ownerHeaders,
      origin: null,
    });

  assert.deepEqual((await block(a)).body, { ok: true });
  assert.deepEqual((await world.send('GET', '/api/lines')).body.reviews[LINE], { s: 'open', y: 2, n: 0 });
  for (const phone of [a, b, c]) assert.equal((await me(phone)).agreed, 0);
  const blockedVote = await vote(a, LINE, 'no');
  assert.deepEqual(
    [blockedVote.status, blockedVote.body.error],
    [403, 'This account may not vote or suggest ways any more.'],
  );
  // a blocked rider can still sign in and see their account (to delete it)
  assert.equal((await me(a)).name, 'Hle');

  await block(a, false);
  for (const phone of [a, b, c]) assert.equal((await me(phone)).agreed, 1);

  assert.deepEqual((await c.send('DELETE', '/api/me')).body, { ok: true });
  assert.equal(c.token, '');
  assert.deepEqual((await world.send('GET', '/api/lines')).body.reviews[LINE], { s: 'open', y: 2, n: 0 });
  for (const phone of [a, b]) assert.equal((await me(phone)).agreed, 0);

  const [d, e] = await riders(world, ['Kwanele', 'Lungi']);
  for (const phone of [d, e]) await vote(phone, LINE, 'yes');
  for (const phone of [a, b, d, e]) assert.equal((await me(phone)).agreed, 1);
  const reset = await world.send('POST', `/api/owner/review/${LINE}/reset`, {
    headers: world.ownerHeaders,
    origin: null,
  });
  assert.deepEqual(reset.body, { ok: true });
  for (const phone of [a, b, d, e]) assert.deepEqual([(await me(phone)).agreed, (await me(phone)).votes], [0, 0]);
  assert.deepEqual((await a.send('GET', `/api/review/${LINE}`)).body, { review: null, suggestions: [], mine: null });
  assert.deepEqual((await world.send('GET', '/api/lines')).body.reviews, {});
});

test('the owner account cannot be blocked, and an unknown account is 404', async () => {
  const world = createWorld();
  const [owner] = await riders(world, ['Boss']);
  await owner.send('POST', '/api/me/owner', { headers: world.ownerHeaders });
  const answer = await world.send('POST', `/api/owner/accounts/${idOf(owner)}/block`, {
    body: { blocked: true },
    headers: world.ownerHeaders,
    origin: null,
  });
  assert.equal(answer.status, 400);
  const unknown = await world.send('POST', `/api/owner/accounts/${'A'.repeat(22)}/block`, {
    body: { blocked: true },
    headers: world.ownerHeaders,
    origin: null,
  });
  assert.equal(unknown.status, 404);
});

/* ---------- suggested ways ---------- */

test('a suggested way: its author votes for it, others can too, and the owner can hide it', async () => {
  const world = createWorld();
  const [a, b, c] = await riders(world, ['Mandla', 'Nandi', 'Olwethu']);
  const sent = await a.send('POST', '/api/suggestions', {
    body: { line: LINE, pts: ride(), board: 'Kenyon Howden Road' },
  });
  assert.equal(sent.status, 200, sent.body.error);
  const { id } = sent.body;
  assert.match(id, /^[a-z0-9]{12}$/);
  assert.deepEqual(sent.body.review, { s: 'open', y: 0, n: 1, top: id, wy: 0, wn: 1.5, g: 0 });

  const seen = (await a.send('GET', `/api/review/${LINE}`)).body;
  assert.equal(seen.suggestions.length, 1);
  assert.deepEqual(
    { ...seen.suggestions[0], pts: seen.suggestions[0].pts.length },
    {
      id,
      pts: 30,
      votes: 1,
      board: 'Kenyon Howden Road',
    },
  );
  assert.deepEqual(seen.mine, { choice: `s:${id}`, reason: null, rode: true });

  await vote(b, LINE, `s:${id}`);
  const third = await vote(c, LINE, `s:${id}`);
  assert.deepEqual(third.body.review, { s: 'disputed', y: 0, n: 3, top: id, wy: 0, wn: 3.5, g: 0 });
  for (const phone of [a, b, c]) assert.equal((await me(phone)).agreed, 1);

  const hidden = await world.send('DELETE', `/api/owner/suggestions/${id}`, {
    headers: world.ownerHeaders,
    origin: null,
  });
  assert.deepEqual(hidden.body, { ok: true });
  const after = (await b.send('GET', `/api/review/${LINE}`)).body;
  assert.deepEqual(after.suggestions, []);
  assert.equal(after.review.s, 'none');
  for (const phone of [a, b, c]) assert.equal((await me(phone)).agreed, 0);
  assert.equal((await vote(b, LINE, `s:${id}`)).status, 409);
  assert.equal(
    (await world.send('DELETE', `/api/owner/suggestions/zzzzzzzzzzzz`, { headers: world.ownerHeaders, origin: null }))
      .status,
    404,
  );
});

test('suggested ways: at most 5 shown per line, 10 a day per rider, and only real rides', async () => {
  const world = createWorld();
  const [rider] = await riders(world, ['Phila']);
  const send = (/** @type {string} */ line, /** @type {unknown} */ pts = ride()) =>
    rider.send('POST', '/api/suggestions', { body: { line, pts } });
  for (let i = 0; i < 5; i++) assert.equal((await send(LINE)).status, 200);
  const full = await send(LINE);
  assert.deepEqual(
    [full.status, full.body.error],
    [409, 'This line already has 5 ways riders suggested. Vote for one of them instead.'],
  );
  for (let i = 0; i < 5; i++) assert.equal((await send(OTHER_LINE)).status, 200);
  const tooMany = await send(OTHER_LINE);
  assert.deepEqual([tooMany.status, tooMany.body.error], [429, 'You sent many ways today. Try again tomorrow.']);

  world.clock.now += DAY;
  const short = await send(OTHER_LINE, ride(5));
  assert.deepEqual([short.status, short.body.error], [400, 'That ride is too short to show the way.']);
  const away = await send(OTHER_LINE, ride(30, -33.9));
  assert.deepEqual([away.status, away.body.error], [400, 'That ride leaves the area Hamba nami covers.']);
  assert.equal(
    (await rider.send('POST', '/api/suggestions', { body: { line: 'nope-line', pts: ride() } })).status,
    400,
  );
});

test('deleting an account deletes everything it sent: votes, suggested ways (and votes for them), feedback, trips', async () => {
  const world = createWorld();
  const [a, b] = await riders(world, ['Qiniso', 'Rethabile']);
  await a.send('PATCH', '/api/me', { body: { backup: true } });
  await a.send('PUT', '/api/me/trips', {
    body: { trips: [{ id: 'trip-1', to: { name: 'Work', p: [31.02, -29.86], kind: 'pin' } }], updated: 5 },
  });
  const { id } = (await a.send('POST', '/api/suggestions', { body: { line: LINE, pts: ride() } })).body;
  await vote(a, OTHER_LINE, 'yes');
  await vote(b, LINE, `s:${id}`);
  await a.send('POST', '/api/feedback', { body: { kind: 'idea', text: 'More lines to Umlazi' } });
  const accountId = idOf(a);

  assert.deepEqual((await a.send('DELETE', '/api/me')).body, { ok: true });
  assert.deepEqual(
    world.storage.keys().filter(key => key.includes(accountId) || key.includes(id)),
    [],
  );
  assert.equal(world.storage.keys('fb:').length, 0);
  assert.equal(world.storage.peek('meta:accounts'), 1);
  // the other rider's vote went with the way it was for
  assert.equal((await me(b)).votes, 0);
  assert.deepEqual((await b.send('GET', `/api/review/${LINE}`)).body, { review: null, suggestions: [], mine: null });
  // the passkey is not known any more
  const again = await a.signIn();
  assert.equal(again.status, 401);
});

/* ---------- feedback ---------- */

test('feedback: from guests too, scrubbed, checked, 20 a day per connection', async () => {
  const world = createWorld();
  const guest = world.phone({ ip: '41.0.0.7' });
  const sent = await guest.send('POST', '/api/feedback', {
    body: {
      kind: 'wrong-stop',
      line: LINE,
      text: 'Call 082 555 1234 or mail me@x.co <b>',
      p: [30.9612345, -29.92],
      v: '0.15.0',
    },
  });
  assert.deepEqual(sent.body, { ok: true });
  const [item] = [...(await world.storage.list({ prefix: 'fb:' })).values()];
  assert.deepEqual(item, {
    kind: 'wrong-stop',
    line: LINE,
    text: 'Call [number removed] or mail [email removed] b',
    p: [30.96123, -29.92],
    v: '0.15.0',
    at: world.clock.now,
    acct: null,
  });

  const refused = [
    { kind: 'rant', text: 'x' },
    { kind: 'idea', line: 'no-such-line' },
    { kind: 'idea', p: [18.4, -33.9] },
    { kind: 'idea', p: 'here' },
    { kind: 'idea', text: '   ' },
  ];
  for (const body of refused) assert.equal((await guest.send('POST', '/api/feedback', { body })).status, 400);

  for (let i = 1; i < 20; i++)
    assert.equal(
      (await guest.send('POST', '/api/feedback', { body: { kind: 'idea', text: `idea ${i}` } })).status,
      200,
    );
  const tooMany = await guest.send('POST', '/api/feedback', { body: { kind: 'idea', text: 'one more' } });
  assert.equal(tooMany.status, 429);
  assert.equal(
    (await world.send('POST', '/api/feedback', { body: { kind: 'idea', text: 'hi' }, ip: '41.0.0.8' })).status,
    200,
  );
});

test('feedback: at most 1000 kept (the oldest go), the owner reads the newest with nicknames and deletes', async () => {
  const world = createWorld();
  const [rider] = await riders(world, ['Sizwe']);
  /** @type {Record<string, unknown>} */
  const old = {};
  for (let i = 0; i < 1000; i++) {
    old[`fb:${i.toString(36).padStart(9, '0')}-aaaaaa`] = {
      kind: 'idea',
      line: null,
      text: `old ${i}`,
      p: null,
      v: '',
      at: i,
      acct: null,
    };
  }
  for (let i = 0; i < 1000; i += 100) {
    await world.storage.put(Object.fromEntries(Object.entries(old).slice(i, i + 100)));
  }
  await world.storage.put('meta:feedback', 1000);
  await rider.send('POST', '/api/feedback', { body: { kind: 'missing-route', text: 'No taxi to Isipingo' } });
  assert.equal(world.storage.keys('fb:').length, 1000);
  assert.equal(world.storage.peek('fb:000000000-aaaaaa'), undefined);
  assert.equal(world.storage.peek('meta:feedback'), 1000);

  const list = await world.send('GET', '/api/owner/feedback', { headers: world.ownerHeaders, origin: null });
  assert.equal(list.body.items.length, 200);
  const [newest, next] = list.body.items;
  assert.deepEqual(
    { ...newest, id: '' },
    {
      id: '',
      kind: 'missing-route',
      line: null,
      text: 'No taxi to Isipingo',
      p: null,
      v: '',
      at: world.clock.now,
      name: 'Sizwe',
    },
  );
  assert.equal(next.name, null);
  const gone = await world.send('DELETE', `/api/owner/feedback/${newest.id}`, {
    headers: world.ownerHeaders,
    origin: null,
  });
  assert.deepEqual(gone.body, { ok: true });
  assert.equal(world.storage.peek('meta:feedback'), 999);
  assert.equal(
    (await world.send('DELETE', `/api/owner/feedback/${newest.id}`, { headers: world.ownerHeaders, origin: null }))
      .status,
    404,
  );
});

/* ---------- the owner ---------- */

test('owner: the key as before, or the owner account once the key linked it', async () => {
  const world = createWorld();
  const byKey = await world.send('GET', '/api/owner', { headers: world.ownerHeaders, origin: null });
  assert.deepEqual(byKey.body, { ok: true, via: 'key' });
  assert.match(byKey.cookies.join(), /^hn_owner=/);

  const [owner, rider] = await riders(world, ['Themba', 'Unathi']);
  assert.deepEqual((await world.send('GET', '/api/owner')).body, SIGN_IN);
  const notYet = await owner.send('GET', '/api/owner');
  assert.deepEqual([notYet.status, notYet.body.error], [403, 'Only the owner can do this.']);

  const wrong = await owner.send('POST', '/api/me/owner', { headers: { Authorization: 'Bearer not-the-key-at-all' } });
  assert.deepEqual([wrong.status, wrong.body.error], [401, 'That owner key is not right.']);
  const counted = [...(await world.storage.list({ prefix: 'fail:' })).values()];
  assert.deepEqual(
    counted.map(r => r.count),
    [1, 1],
  );
  // linking needs the session, so it must come from our own page
  assert.equal((await owner.send('POST', '/api/me/owner', { headers: world.ownerHeaders, origin: null })).status, 403);

  const linked = await owner.send('POST', '/api/me/owner', { headers: world.ownerHeaders });
  assert.equal(linked.body.me.role, 'owner');
  assert.deepEqual((await owner.send('GET', '/api/owner')).body, { ok: true, via: 'account' });
  assert.equal((await rider.send('GET', '/api/owner/reviews')).status, 403);

  // publishing a checked permit route with the account
  const verified = publishedLine({ status: 'verified', permit: checkedPermit() });
  assert.equal((await owner.send('POST', '/api/lines', { body: verified, origin: null })).status, 403);
  const published = await owner.send('POST', '/api/lines', { body: verified });
  assert.deepEqual(published.body, { ok: true, id: 'permit-montclair-to-cbd', length_m: 2442, replaced: [] });
  const [line] = (await world.send('GET', '/api/lines')).body.lines;
  assert.deepEqual(
    [line.status, line.source, line.permit.validUntil, line.permit.region, line.permit.association],
    ['verified', 'permit', '2027-06', { province: 'KZN', area: 'eThekwini' }, 'Durban South Taxi Association'],
  );
  assert.equal((await rider.send('POST', '/api/lines', { body: verified })).status, 403);
  // the owner's account finds the route by its permit number, and sees the owner-only parts of the permit
  const match = await owner.send('POST', '/api/owner/permit-match', { body: { number: 'lb-0457 2019/kzn' } });
  assert.deepEqual(match.body, {
    lines: [{ id: 'permit-montclair-to-cbd', name: 'Montclair \u2192 CBD', toward: 'Durban CBD' }],
  });
  assert.equal((await owner.send('GET', '/api/owner/lines')).body.lines[0].permit.ending, '9KZN');
  assert.equal((await rider.send('POST', '/api/owner/permit-match', { body: { number: 'LB 0457' } })).status, 403);
  assert.equal((await rider.send('GET', '/api/owner/lines')).status, 403);

  assert.deepEqual((await owner.send('DELETE', '/api/lines/permit-montclair-to-cbd')).body, { ok: true });
  assert.deepEqual((await world.send('GET', '/api/lines')).body.lines, []);
});

test('owner: the review list (newest first) and one line in full', async () => {
  const world = createWorld();
  const [a, b] = await riders(world, ['Vusi', 'Wandile']);
  await vote(a, LINE, 'yes');
  world.clock.now += 1000;
  const { id } = (await b.send('POST', '/api/suggestions', { body: { line: OTHER_LINE, pts: ride() } })).body;
  await world.send('POST', `/api/owner/accounts/${idOf(a)}/block`, {
    body: { blocked: true },
    headers: world.ownerHeaders,
    origin: null,
  });
  // blocking recounts, but is not rider activity: the list order stays
  const list = (await world.send('GET', '/api/owner/reviews', { headers: world.ownerHeaders, origin: null })).body;
  assert.deepEqual(
    list.lines.map((/** @type {any} */ l) => [l.line, l.suggestions]),
    [
      [OTHER_LINE, 1],
      [LINE, 0],
    ],
  );
  assert.deepEqual(list.lines[1].review, { s: 'none', y: 0, n: 0, top: null, wy: 0, wn: 0, g: 0 });

  const detail = (
    await world.send('GET', `/api/owner/review/${OTHER_LINE}`, { headers: world.ownerHeaders, origin: null })
  ).body;
  assert.deepEqual(
    detail.suggestions.map((/** @type {any} */ s) => ({ ...s, pts: s.pts.length })),
    [{ id, pts: 30, votes: 1, at: world.clock.now, hidden: false, board: '' }],
  );
  assert.deepEqual(detail.votes, [
    {
      acct: idOf(b),
      name: 'Wandile',
      choice: `s:${id}`,
      reason: null,
      rode: true,
      at: world.clock.now,
      blocked: false,
      guest: false,
    },
  ]);
  const blocked = (await world.send('GET', `/api/owner/review/${LINE}`, { headers: world.ownerHeaders, origin: null }))
    .body;
  assert.deepEqual(
    blocked.votes.map((/** @type {any} */ v) => [v.name, v.blocked]),
    [['Vusi', true]],
  );
});

test('owner: every owner action is switched off until OWNER_KEY is set', async () => {
  const world = createWorld({ ownerKey: '' });
  const [rider] = await riders(world, ['Xolani']);
  assert.equal((await rider.send('GET', '/api/owner')).status, 503);
  assert.equal(
    (await rider.send('POST', '/api/me/owner', { headers: { Authorization: 'Bearer anything-long' } })).status,
    503,
  );
  assert.equal(
    (await world.send('GET', '/api/owner/feedback', { headers: { Authorization: 'Bearer x' } })).status,
    503,
  );
  for (const [method, path, body] of [
    ['POST', '/api/lines', publishedLine({ status: 'verified', permit: checkedPermit() })],
    ['POST', '/api/owner/permit-match', { number: 'LB 0457/2019-KZN' }],
    ['GET', '/api/owner/lines'],
  ]) {
    const answer = await rider.send(/** @type {string} */ (method), /** @type {string} */ (path), { body });
    assert.equal(answer.status, 503, `${method} ${path}`);
  }
  // everything else still works
  assert.equal((await vote(rider, LINE, 'yes')).status, 200);
});

/* ---------- v0.16: a scanned permit finds its route, and updating the route leaves exactly one ---------- */

/**
 * Send as the owner with the key (no session, no Origin), as the owner page over the internet can.
 * @param {World} world
 * @param {string} method
 * @param {string} path
 * @param {unknown} [body]
 */
const asOwnerByKey = (world, method, path, body) =>
  world.send(method, path, { body, headers: world.ownerHeaders, origin: null });

test('permit match: the published routes of a permit, found by its number however it is typed; owner only', async () => {
  const world = createWorld();
  const first = publishedLine({ id: 'permit-montclair-to-cbd-aaaaaa', status: 'verified', permit: checkedPermit() });
  const back = publishedLine({
    id: 'permit-cbd-to-montclair-aaaaaa',
    name: 'CBD \u2192 Montclair',
    toward: 'Montclair',
    status: 'verified',
    permit: checkedPermit(),
  });
  const other = publishedLine({
    id: 'permit-woodlands-to-cbd-bbbbbb',
    name: 'Woodlands \u2192 CBD',
    status: 'verified',
    permit: checkedPermit({ number: 'LB 0458/2019-KZN' }),
  });
  for (const body of [first, back, other, publishedLine({ id: 'permit-old-kind-cccccc' })]) {
    assert.equal((await asOwnerByKey(world, 'POST', '/api/lines', body)).status, 200);
  }
  const match = (/** @type {unknown} */ number) => asOwnerByKey(world, 'POST', '/api/owner/permit-match', { number });

  for (const typed of ['LB 0457/2019-KZN', 'lb04572019kzn', ' LB-0457.2019 KZN ']) {
    assert.deepEqual((await match(typed)).body.lines.map((/** @type {any} */ l) => l.id).sort(), [
      'permit-cbd-to-montclair-aaaaaa',
      'permit-montclair-to-cbd-aaaaaa',
    ]);
  }
  assert.deepEqual((await match('LB 0458/2019-KZN')).body, {
    lines: [{ id: 'permit-woodlands-to-cbd-bbbbbb', name: 'Woodlands \u2192 CBD', toward: 'Durban CBD' }],
  });
  assert.deepEqual((await match('LB 9999/2019-KZN')).body, { lines: [] });

  // bad input: one plain sentence
  const empty = await match('');
  assert.deepEqual([empty.status, empty.body], [400, { error: 'Type the permit number.' }]);
  assert.deepEqual((await match(42)).body, { error: 'Type the permit number.' });
  assert.deepEqual((await match('NO DIGITS')).body, { error: 'Check the permit number: it has no digits.' });
  const big = await world.send('POST', '/api/owner/permit-match', {
    raw: JSON.stringify({ number: 'A1'.repeat(600) }),
    headers: world.ownerHeaders,
    origin: null,
  });
  assert.deepEqual([big.status, big.body.error], [413, 'That permit number is too long.']);
  const broken = await world.send('POST', '/api/owner/permit-match', {
    raw: '{',
    headers: world.ownerHeaders,
    origin: null,
  });
  assert.equal(broken.status, 400);

  // owner only, with the same rules as the other owner actions
  const guest = await world.send('POST', '/api/owner/permit-match', { body: { number: 'LB 0457/2019-KZN' } });
  assert.deepEqual([guest.status, guest.body], [401, SIGN_IN]);
  const wrongKey = await world.send('POST', '/api/owner/permit-match', {
    body: { number: 'LB 0457/2019-KZN' },
    headers: { Authorization: 'Bearer not-the-owner-key' },
    origin: null,
  });
  assert.equal(wrongKey.status, 401);
  const [rider] = await riders(world, ['Ayanda']);
  const fromElsewhere = await rider.send('POST', '/api/owner/permit-match', {
    body: { number: 'LB 0457/2019-KZN' },
    origin: 'https://evil.test',
  });
  assert.deepEqual(fromElsewhere.body, { error: 'Not allowed from another site.' });
  assert.equal((await world.send('GET', '/api/owner/permit-match')).status, 405);
});

test('update the route: a new line that replaces a published one takes it down in the same step; the same id updates in place', async () => {
  const world = createWorld();
  const ids = async () => (await world.send('GET', '/api/lines')).body.lines.map((/** @type {any} */ l) => l.id);
  const old = publishedLine({ id: 'permit-montclair-to-cbd-aaaaaa', status: 'verified', permit: checkedPermit() });
  assert.deepEqual((await asOwnerByKey(world, 'POST', '/api/lines', old)).body.replaced, []);

  // publishing the same id again updates it in place: still one line, with the new details
  const renamed = { ...old, name: 'Montclair \u2192 Durban CBD' };
  const again = await asOwnerByKey(world, 'POST', '/api/lines', renamed);
  assert.deepEqual(again.body, { ok: true, id: old.id, length_m: 2442, replaced: [] });
  assert.deepEqual(await ids(), [old.id]);
  assert.equal((await world.send('GET', '/api/lines')).body.lines[0].name, 'Montclair \u2192 Durban CBD');

  // the permit scanned again with a corrected route: the new line names the old one in `replaces`
  const updated = publishedLine({
    id: 'permit-montclair-to-cbd-dddddd',
    status: 'verified',
    permit: checkedPermit({ validUntil: '2028-01' }),
    replaces: [old.id, 'permit-not-published-eeeeee'],
  });
  const answer = await asOwnerByKey(world, 'POST', '/api/lines', updated);
  assert.deepEqual(answer.body, { ok: true, id: updated.id, length_m: 2442, replaced: [old.id] });
  assert.deepEqual(await ids(), [updated.id]);
  assert.deepEqual(world.storage.keys('line:'), [`line:${updated.id}`]);
  // the estimated line the old route stood in for stays replaced, so riders get exactly one line for this route
  const [kept] = (await world.send('GET', '/api/lines')).body.lines;
  assert.deepEqual(kept.replaces, ['permit-not-published-eeeeee', 'montclair-cbd']);
  assert.equal(kept.permit.validUntil, '2028-01');

  // a line never takes itself down, and lines it does not name stay
  const other = publishedLine({ id: 'permit-woodlands-to-cbd-bbbbbb', replaces: [] });
  await asOwnerByKey(world, 'POST', '/api/lines', other);
  const self = await asOwnerByKey(world, 'POST', '/api/lines', { ...updated, replaces: [updated.id] });
  assert.deepEqual(self.body.replaced, []);
  assert.deepEqual((await ids()).sort(), [updated.id, other.id].sort());

  // the owner's account can update a route the same way
  const [owner] = await riders(world, ['Sipho']);
  await owner.send('POST', '/api/me/owner', { headers: world.ownerHeaders });
  const byAccount = await owner.send('POST', '/api/lines', {
    body: publishedLine({ id: 'permit-woodlands-to-cbd-ffffff', replaces: [other.id] }),
  });
  assert.deepEqual(byAccount.body.replaced, [other.id]);
  assert.deepEqual((await ids()).sort(), ['permit-woodlands-to-cbd-ffffff', updated.id].sort());
});

test('update the route: with 200 routes published, one that replaces a published route still goes up', async () => {
  const world = createWorld();
  for (let i = 0; i < 200; i++) {
    await world.storage.put(`line:permit-line-${i}`, { ...publishedLine({ id: `permit-line-${i}` }), replaces: [] });
  }
  const extra = await asOwnerByKey(world, 'POST', '/api/lines', publishedLine({ id: 'permit-one-more', replaces: [] }));
  assert.deepEqual(
    [extra.status, extra.body.error],
    [409, 'There are already 200 published routes. Take some down first.'],
  );
  const instead = await asOwnerByKey(
    world,
    'POST',
    '/api/lines',
    publishedLine({ id: 'permit-one-more', replaces: ['permit-line-7'] }),
  );
  assert.deepEqual(instead.body.replaced, ['permit-line-7']);
  assert.equal(world.storage.keys('line:').length, 200);
});

/* ---------- the alarm ---------- */

test('the alarm tidies away challenges, sessions and rate-limit counters whose time is up, and only those', async () => {
  const world = createWorld();
  const phone = world.phone();
  await phone.signUp('Yanga');
  await phone.send('POST', '/api/auth/login/options', { body: {} });
  await world.send('POST', '/api/feedback', { body: { kind: 'idea', text: 'hi' } });
  assert.equal(world.storage.keys('chal:').length, 1);
  assert.equal(await world.storage.getAlarm(), world.clock.now + 60 * 60 * 1000);

  world.clock.now += 2 * 60 * 60 * 1000;
  await world.tidy();
  assert.equal(world.storage.keys('chal:').length, 0);
  assert.deepEqual(
    world.storage.keys('rl:').map(key => key.split(':')[1]),
    ['feedback'],
  );
  assert.equal(world.storage.keys('sess:').length, 1);
  assert.equal(await world.storage.getAlarm(), world.clock.now + 60 * 60 * 1000);

  world.clock.now += DAY;
  await world.tidy();
  assert.deepEqual(world.storage.keys('rl:'), []);

  // a renewed session outlives the note made for its first end
  world.clock.now += 100 * DAY;
  await me(phone);
  world.clock.now += 80 * DAY;
  await world.tidy();
  assert.equal((await me(phone)).name, 'Yanga');
  world.clock.now += 181 * DAY;
  await world.tidy();
  assert.deepEqual(world.storage.keys('sess:'), []);
  assert.deepEqual(world.storage.keys('exp:'), []);
  // nothing left to wait for: the alarm is not set again
  await world.storage.deleteAlarm();
  await world.tidy();
  assert.equal(await world.storage.getAlarm(), null);
});

/* ---------- the router ---------- */

test('router: changes only from our own pages, 404 and 405, and no caching except /api/lines', async () => {
  const world = createWorld();
  const [rider] = await riders(world, ['Zinhle']);
  for (const origin of [null, 'https://evil.test', 'http://hamba.test']) {
    const answer = await rider.send('POST', '/api/votes', { body: { line: LINE, choice: 'yes' }, origin });
    assert.deepEqual([answer.status, answer.body], [403, { error: 'Not allowed from another site.' }], String(origin));
  }
  assert.equal((await rider.send('DELETE', '/api/me', { origin: null })).status, 403);
  assert.equal((await rider.send('POST', '/api/auth/login/options', { body: {}, origin: null })).status, 403);
  // a key header does not excuse a rider's action from the Origin check: only owner actions take the key alone
  for (const [method, path] of [
    ['POST', '/api/votes'],
    ['DELETE', '/api/me'],
    ['PUT', '/api/me/trips'],
    ['POST', '/api/me/owner'],
  ]) {
    const answer = await rider.send(method, path, {
      body: { line: LINE, choice: 'yes' },
      origin: null,
      headers: { Authorization: 'Bearer not-the-key' },
    });
    assert.equal(answer.status, 403, `${method} ${path}`);
  }
  // reading needs no Origin
  assert.equal((await rider.send('GET', '/api/me', { origin: null })).status, 200);

  assert.deepEqual((await world.send('GET', '/api/nothing-here')).body, { error: 'Not found.' });
  assert.equal((await world.send('GET', '/api/review/Not!A!Line')).status, 404);
  assert.equal((await world.send('PUT', '/api/lines', { body: {} })).status, 405);
  assert.equal(
    (
      await world.send('POST', '/api/votes', {
        raw: 'not json',
        headers: { 'Content-Type': 'application/json' },
        cookie: `hn_s=${rider.token}`,
      })
    ).status,
    400,
  );

  const lines = await world.send('GET', '/api/lines');
  assert.deepEqual(lines.body, { lines: [], reviews: {}, fares: {} });
  assert.equal(lines.headers.get('Cache-Control'), 'no-cache');
  assert.equal((await rider.send('GET', '/api/me')).headers.get('Cache-Control'), 'no-store');
  assert.equal((await rider.send('GET', `/api/review/${LINE}`)).headers.get('Cache-Control'), 'no-store');

  const page = await world.send('GET', '/index.html');
  assert.equal(page.body, 'asset');
  assert.equal(ORIGIN, 'https://hamba.test');
});
