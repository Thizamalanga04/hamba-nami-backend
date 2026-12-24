// Run: npm test     v0.17 on the server: guest passes (POST /api/guest), guest votes and gps, a guest pass that becomes
// an account or hands over to one, routes riders send from anywhere in South Africa (POST /api/routes), asks for
// routes (POST /api/asks) and the owner's Coverage page, through real HTTP requests to the router over the fake
// Durable Object storage (tests/web/helpers/).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorld, DAY, LINE, OTHER_LINE } from './helpers/world.js';

/** @typedef {ReturnType<typeof createWorld>} World */
/** @typedef {ReturnType<World['phone']>} Phone */

const SIGN_IN = { error: 'Sign in first.', signIn: true };

/** @param {Phone} phone */
const me = async phone => (await phone.send('GET', '/api/me')).body.me;
/** @param {Phone} phone @param {string} line @param {string} choice @param {object} [extra] */
const vote = (phone, line, choice, extra = {}) =>
  phone.send('POST', '/api/votes', { body: { line, choice, ...extra } });
/** @param {Phone} phone */
const guestPass = phone => phone.send('POST', '/api/guest', { body: {} });
/** The account id of a phone's session, read from storage. @param {World} world @param {Phone} phone */
async function idOf(world, phone) {
  const { hashToken } = await import('../../worker/auth.js');
  return world.storage.peek(`sess:${await hashToken(phone.token)}`).acct;
}
/** @param {World} world @param {string} id */
const account = (world, id) => world.storage.peek(`acct:${id}`);
/** @param {World} world @param {string} path */
const asOwner = (world, path, method = 'GET') =>
  world.send(method, path, { headers: world.ownerHeaders, origin: null });

/** A recorded ride of `n` points about 45-48 m apart, going east from [lng, lat]. */
const ride = (lng = 28.03, lat = -26.2, n = 30) => Array.from({ length: n }, (_, i) => [lng + i * 0.0005, lat]);
const JOBURG = { pts: ride(), from: 'Bara rank', to: 'Park Station', board: 'Town' };

/**
 * Riders with accounts older than a day and guests, each on their own connection.
 * @param {World} world
 * @param {number} riderCount
 * @param {number} guestCount
 */
async function crowd(world, riderCount, guestCount) {
  const riders = [];
  const guests = [];
  for (let i = 0; i < riderCount; i++) {
    const phone = world.phone({ ip: `10.1.0.${i + 1}` });
    await phone.signUp(`Rider ${String.fromCharCode(65 + i)}`);
    riders.push(phone);
  }
  for (let i = 0; i < guestCount; i++) {
    const phone = world.phone({ ip: `10.2.0.${i + 1}` });
    await guestPass(phone);
    guests.push(phone);
  }
  world.clock.now += 2 * DAY;
  return { riders, guests };
}

/* ---------- guest passes ---------- */

test('a guest pass: an anonymous account and the usual cookie, once per phone, 20 new a day per connection', async () => {
  const world = createWorld();
  const phone = world.phone({ ip: '41.5.5.5' });
  const first = await guestPass(phone);
  assert.equal(first.status, 200);
  assert.deepEqual(first.body, {
    me: { name: 'Guest', since: '2026-12', role: 'guest', backup: false, votes: 0, agreed: 0, level: 'new' },
  });
  assert.match(first.cookies[0], /^hn_s=[^;]+; Path=\/api\/; HttpOnly; Secure; SameSite=Strict; Max-Age=15552000$/);
  const id = await idOf(world, phone);
  // nothing typed, no passkey
  assert.deepEqual(
    { ...account(world, id), id: 'x', sessions: account(world, id).sessions.length },
    {
      id: 'x',
      name: 'Guest',
      created: world.clock.now,
      role: 'guest',
      backup: false,
      agreed: 0,
      disagreed: 0,
      blocked: false,
      voted: [],
      sugs: [],
      creds: [],
      sessions: 1,
    },
  );
  assert.equal(world.storage.peek('meta:accounts'), 1);
  assert.equal((await me(phone)).role, 'guest');

  // the same phone again: nothing new
  const again = await guestPass(phone);
  assert.deepEqual([again.status, again.body.me.role, again.cookies], [200, 'guest', []]);
  assert.equal(world.storage.peek('meta:accounts'), 1);

  // a rider's phone gets its own account back
  const rider = world.phone({ ip: '41.5.5.6' });
  await rider.signUp('Sindi');
  assert.equal((await guestPass(rider)).body.me.name, 'Sindi');
  assert.equal(world.storage.peek('meta:accounts'), 2);

  // only from our own pages
  const elsewhere = await world.send('POST', '/api/guest', { body: {}, origin: 'https://evil.example' });
  assert.equal(elsewhere.status, 403);

  // 20 new guest passes a day from one connection (the first phone used one): many riders share one address
  for (let i = 0; i < 19; i++) assert.equal((await guestPass(world.phone({ ip: '41.5.5.5' }))).status, 200);
  const extra = await guestPass(world.phone({ ip: '41.5.5.5' }));
  assert.deepEqual(
    [extra.status, extra.body.error],
    [429, 'Too many new guest passes from here today. Try again tomorrow.'],
  );
  world.clock.now += DAY;
  assert.equal((await guestPass(world.phone({ ip: '41.5.5.5' }))).status, 200);
});

test('a guest pass may not back up trips, change the account or become the owner (and keeps its session)', async () => {
  const world = createWorld();
  const phone = world.phone();
  await guestPass(phone);
  const token = phone.token;
  const asks = [
    ['PATCH', '/api/me', { name: 'Thabo' }],
    ['PATCH', '/api/me', { backup: true }],
    ['GET', '/api/me/trips'],
    ['PUT', '/api/me/trips', { trips: [], updated: 1 }],
  ];
  for (const [method, path, body] of asks) {
    const answer = await phone.send(/** @type {string} */ (method), /** @type {string} */ (path), { body });
    assert.deepEqual([answer.status, answer.body, answer.cookies], [401, SIGN_IN, []], `${method} ${path}`);
  }
  const owner = await phone.send('POST', '/api/me/owner', { headers: world.ownerHeaders });
  assert.deepEqual([owner.status, owner.body], [401, SIGN_IN]);
  assert.equal(phone.token, token);
  assert.equal((await me(phone)).name, 'Guest');
});

/* ---------- guest votes ---------- */

test('three guests saying yes never confirm a line; two riders and guests can; the owner sees the guests', async () => {
  const world = createWorld();
  const { riders, guests } = await crowd(world, 2, 4);
  for (const guest of guests.slice(0, 3)) {
    const answer = await vote(guest, LINE, 'yes', { rode: true, gps: 1 });
    assert.equal(answer.status, 200);
  }
  const onlyGuests = (await vote(guests[3], LINE, 'yes')).body.review;
  assert.deepEqual([onlyGuests.s, onlyGuests.y, onlyGuests.g], ['open', 4, 4]);

  // guests alone never mark a line "check" either
  for (const guest of guests) await vote(guest, OTHER_LINE, 'no', { reason: 'other-start' });
  assert.equal(world.storage.peek(`sum:${OTHER_LINE}`).s, 'open');

  await vote(riders[0], LINE, 'yes');
  assert.equal(world.storage.peek(`sum:${LINE}`).s, 'open', 'one rider is not enough');
  const confirmed = (await vote(riders[1], LINE, 'yes')).body.review;
  assert.deepEqual([confirmed.s, confirmed.y, confirmed.g], ['confirmed', 6, 4]);
  // guests earn reputation like riders
  assert.equal((await me(guests[0])).agreed, 1);

  const list = (await asOwner(world, '/api/owner/reviews')).body.lines;
  const line = list.find((/** @type {any} */ l) => l.line === LINE);
  assert.deepEqual([line.g, line.review.g, line.review.y], [4, 4, 6]);
  const detail = (await asOwner(world, `/api/owner/review/${LINE}`)).body.votes;
  assert.deepEqual(detail.map((/** @type {any} */ v) => v.guest).sort(), [false, false, true, true, true, true]);
});

test('gps: kept with the vote, clamped to 0..1, anything else ignored; a yes on the line weighs 1.25 times', async () => {
  const world = createWorld();
  const { riders } = await crowd(world, 1, 0);
  const [rider] = riders;
  const id = await idOf(world, rider);
  const sent = await vote(rider, LINE, 'yes', { gps: 0.8123 });
  assert.equal(sent.body.review.wy, 1.25);
  assert.equal(world.storage.peek(`vote:${LINE}:${id}`).gps, 0.81);
  await vote(rider, LINE, 'yes', { gps: 7 });
  assert.equal(world.storage.peek(`vote:${LINE}:${id}`).gps, 1);
  await vote(rider, LINE, 'yes', { gps: -3 });
  assert.equal(world.storage.peek(`vote:${LINE}:${id}`).gps, 0);
  const ignored = await vote(rider, LINE, 'yes', { gps: '0.9' });
  assert.equal(ignored.status, 200);
  assert.equal(world.storage.peek(`vote:${LINE}:${id}`).gps, undefined);
  assert.equal(ignored.body.review.wy, 1);
});

/* ---------- a guest pass becomes an account, or hands over to one ---------- */

test('guest -> passkey sign-up: the guest pass becomes the account, with its votes and reputation', async () => {
  const world = createWorld();
  const { riders } = await crowd(world, 3, 0);
  const phone = world.phone({ ip: '10.9.9.9' });
  await guestPass(phone);
  const guestId = await idOf(world, phone);
  const guestToken = phone.token;
  await vote(phone, LINE, 'yes', { gps: 0.9 });
  for (const rider of riders) await vote(rider, LINE, 'yes');
  assert.deepEqual([world.storage.peek(`sum:${LINE}`).s, world.storage.peek(`sum:${LINE}`).g], ['confirmed', 1]);
  await phone.send('POST', '/api/feedback', { body: { kind: 'idea', text: 'More taxis' } });
  await phone.send('POST', '/api/routes', { body: JOBURG });
  assert.equal(account(world, guestId).agreed, 1);
  const before = world.storage.peek('meta:accounts');
  const weightBefore = world.storage.peek(`sum:${LINE}`).wy;

  const made = await phone.signUp('Lindiwe');
  assert.deepEqual([made.name, made.role, made.votes, made.agreed], ['Lindiwe', 'rider', 1, 1]);
  assert.equal(await idOf(world, phone), guestId, 'the same id');
  assert.notEqual(phone.token, guestToken);
  assert.equal(world.storage.peek('meta:accounts'), before, 'no new account');
  const after = account(world, guestId);
  assert.deepEqual([after.role, after.creds.length, after.sessions.length], ['rider', 1, 1]);
  assert.equal(after.routes.length, 1);
  // the guest's old session is over
  const old = await world.send('GET', '/api/me', { cookie: `hn_s=${guestToken}` });
  assert.equal(old.body.me, null);
  // the line is counted again: the vote is a rider's now, and weighs as one
  assert.equal(world.storage.peek(`sum:${LINE}`).g, 0);
  assert.ok(world.storage.peek(`sum:${LINE}`).wy > weightBefore);

  // and the passkey signs in to it later
  const later = world.phone({ ip: '10.9.9.8' });
  later.passkey = phone.passkey;
  const signedIn = await later.signIn();
  assert.deepEqual([signedIn.status, signedIn.body.me.name], [200, 'Lindiwe']);
});

test('guest -> sign in to an existing account: votes move where it has none, the rest drop, the guest pass goes', async () => {
  const world = createWorld();
  const { riders } = await crowd(world, 3, 0);
  const [rider, b, c] = riders;
  const riderId = await idOf(world, rider);
  await vote(rider, LINE, 'no', { reason: 'other-road' });

  const phone = world.phone({ ip: '10.8.8.8' });
  phone.passkey = rider.passkey;
  await guestPass(phone);
  const guestId = await idOf(world, phone);
  await vote(phone, LINE, 'yes');
  await vote(phone, OTHER_LINE, 'yes', { gps: 0.95 });
  await phone.send('POST', '/api/feedback', { body: { kind: 'idea', text: 'Taxis to Soweto' } });
  const { id: routeId } = (await phone.send('POST', '/api/routes', { body: JOBURG })).body;
  await phone.send('POST', '/api/asks', { body: { p: [28.0473, -26.2041] } });
  await phone.send('POST', '/api/asks', { body: { p: [18.47, -34.1] } });
  await rider.send('POST', '/api/asks', { body: { p: [28.0401, -26.2201] } }); // the same cell as the guest's first
  await vote(b, OTHER_LINE, 'yes');
  await vote(c, OTHER_LINE, 'yes');
  assert.equal(world.storage.peek(`sum:${OTHER_LINE}`).s, 'open', 'one rider and a guest: not yet');
  const accounts = world.storage.peek('meta:accounts');

  const signedIn = await phone.signIn();
  assert.equal(signedIn.status, 200);
  assert.deepEqual([signedIn.body.me.role, signedIn.body.me.votes], ['rider', 2]);
  assert.equal(await idOf(world, phone), riderId);
  assert.equal(account(world, guestId), undefined, 'the guest pass is deleted');
  assert.deepEqual(
    world.storage.keys().filter(key => key.includes(guestId)),
    [],
  );
  assert.equal(world.storage.peek('meta:accounts'), accounts - 1);
  // the account's own vote stays; the guest's vote on the other line is the account's now, gps and all
  assert.equal(world.storage.peek(`vote:${LINE}:${riderId}`).choice, 'no');
  assert.equal(world.storage.peek(`vote:${OTHER_LINE}:${riderId}`).gps, 0.95);
  // recounted: three riders now
  assert.deepEqual(
    [world.storage.peek(`sum:${OTHER_LINE}`).s, world.storage.peek(`sum:${OTHER_LINE}`).g],
    ['confirmed', 0],
  );
  assert.equal(world.storage.peek(`sum:${LINE}`).y, 0);
  // routes, asks and feedback are the account's now
  assert.equal(world.storage.peek(`route:${routeId}`).acct, riderId);
  assert.deepEqual(account(world, riderId).routes, [routeId]);
  assert.equal(account(world, riderId).asks.length, 2);
  assert.equal(world.storage.peek('cell:28.025,-26.225').n, 1, 'the same cell counts once');
  assert.equal(world.storage.keys('fb:').length, 1);
  assert.equal(world.storage.peek(world.storage.keys('fb:')[0]).acct, riderId);

  // Delete my account now deletes all of it
  assert.deepEqual((await phone.send('DELETE', '/api/me')).body, { ok: true });
  assert.deepEqual(
    [world.storage.keys('route:'), world.storage.keys('rsum:'), world.storage.keys('cell:'), world.storage.keys('fb:')],
    [[], [], [], []],
  );
});

test('Delete my data works for a guest pass: votes, suggested ways, routes, asks, feedback and the pass go', async () => {
  const world = createWorld();
  const { riders } = await crowd(world, 1, 1);
  const [phone] = (await crowd(world, 0, 1)).guests;
  const guestId = await idOf(world, phone);
  await vote(phone, LINE, 'yes');
  const way = Array.from({ length: 30 }, (_, i) => [30.95 + i * 0.0005, -29.93]);
  const { id: sugId } = (await phone.send('POST', '/api/suggestions', { body: { line: OTHER_LINE, pts: way } })).body;
  await vote(riders[0], OTHER_LINE, `s:${sugId}`);
  await phone.send('POST', '/api/routes', { body: JOBURG });
  await phone.send('POST', '/api/asks', { body: { p: [28.0473, -26.2041] } });
  await phone.send('POST', '/api/feedback', { body: { kind: 'idea', text: 'Thanks' } });
  const accounts = world.storage.peek('meta:accounts');

  const gone = await phone.send('DELETE', '/api/me');
  assert.deepEqual([gone.status, gone.body], [200, { ok: true }]);
  assert.equal(phone.token, '');
  assert.deepEqual(
    world.storage.keys().filter(key => key.includes(guestId) || key.includes(sugId)),
    [],
  );
  assert.deepEqual(
    [world.storage.keys('route:'), world.storage.keys('rsum:'), world.storage.keys('cell:'), world.storage.keys('fb:')],
    [[], [], [], []],
  );
  assert.equal(world.storage.peek('meta:routes'), 0);
  assert.equal(world.storage.peek('meta:cells'), 0);
  assert.equal(world.storage.peek('meta:accounts'), accounts - 1);
  assert.equal(world.storage.peek(`sum:${LINE}`), undefined);
  assert.equal((await me(riders[0])).votes, 0, "the rider's vote went with the way it was for");
});

/* ---------- guest passes nobody uses any more ---------- */

/**
 * Ring the alarm until nothing is due now (as Cloudflare would, a minute apart while a batch was full).
 * @param {World} world
 */
async function tidyAll(world) {
  for (let i = 0; i < 20; i++) {
    await world.tidy();
    const due = world.storage
      .keys('exp:')
      .filter(key => key.slice(4, 13) <= world.clock.now.toString(36).padStart(9, '0'));
    if (!due.length) return;
  }
}

test('a guest pass with no session left for 180 days goes with everything it sent; riders are never touched', async () => {
  const world = createWorld();
  const start = world.clock.now;
  const { riders } = await crowd(world, 2, 0);
  const [rider, other] = riders;
  const riderId = await idOf(world, rider);
  // the guest: a vote, a suggested way, a route, an ask and feedback
  const phone = world.phone({ ip: '10.3.0.1' });
  await guestPass(phone);
  const guestId = await idOf(world, phone);
  const made = world.clock.now;
  await vote(phone, LINE, 'yes');
  const way = Array.from({ length: 30 }, (_, i) => [30.95 + i * 0.0005, -29.93]);
  const { id: sugId } = (await phone.send('POST', '/api/suggestions', { body: { line: OTHER_LINE, pts: way } })).body;
  await vote(rider, OTHER_LINE, `s:${sugId}`);
  const routeId = (await phone.send('POST', '/api/routes', { body: JOBURG })).body.id;
  await phone.send('POST', '/api/asks', { body: { p: [28.0473, -26.2041] } });
  await phone.send('POST', '/api/feedback', { body: { kind: 'idea', text: 'Thanks' } });
  // a second guest who keeps using the app, and a guest who made an account
  const regular = world.phone({ ip: '10.3.0.2' });
  await guestPass(regular);
  const regularId = await idOf(world, regular);
  const joined = world.phone({ ip: '10.3.0.3' });
  await guestPass(joined);
  const joinedId = await idOf(world, joined);
  await joined.signUp('Lwazi');
  // the riders vote on the guest's line, and one never comes back
  await vote(rider, LINE, 'yes');
  await vote(other, LINE, 'yes');
  assert.deepEqual(world.storage.peek(`sum:${LINE}`).y, 3);
  assert.ok(world.storage.peek(`gpass:${guestId}`), 'the alarm knows when the guest pass goes');

  // day 100: the regular guest uses the app (its session is renewed); the first guest's session runs out at 180
  world.clock.now = made + 100 * DAY;
  assert.equal((await me(regular)).role, 'guest');
  world.clock.now = made + 181 * DAY;
  await tidyAll(world);
  assert.ok(account(world, guestId), 'its session just ran out: the guest pass waits another 180 days');
  assert.equal(world.storage.keys('sess:').filter(key => world.storage.peek(key).acct === guestId).length, 0);

  // 180 days with no session: it goes, with everything it sent, and the lines are counted again
  world.clock.now = made + 361 * DAY;
  const accountsBefore = world.storage.peek('meta:accounts');
  await tidyAll(world);
  assert.equal(account(world, guestId), undefined);
  assert.deepEqual(
    world.storage.keys().filter(key => key.includes(guestId) || key.includes(sugId) || key.includes(routeId)),
    [],
  );
  assert.deepEqual([world.storage.keys('cell:'), world.storage.keys('fb:')], [[], []]);
  assert.equal(world.storage.peek('meta:routes'), 0);
  assert.equal(world.storage.peek('meta:accounts'), accountsBefore - 1);
  assert.equal(world.storage.peek(`sum:${LINE}`).y, 2, 'its vote was taken off the line');
  assert.equal(world.storage.peek(`vote:${OTHER_LINE}:${riderId}`), undefined, 'with the way it was for');
  assert.ok(world.storage.peek(`vote:${LINE}:${riderId}`), "the riders' own votes stay");

  // the regular guest, used on day 100, stays until 180 days after its renewed session ran out
  assert.ok(account(world, regularId));
  world.clock.now = made + 100 * DAY + 361 * DAY;
  await tidyAll(world);
  assert.equal(account(world, regularId), undefined);

  // riders, and the guest who made an account, are never tidied away (even unused for years)
  world.clock.now = start + 1000 * DAY;
  await tidyAll(world);
  assert.ok(account(world, riderId));
  assert.equal(account(world, joinedId).role, 'rider');
  assert.equal(world.storage.keys('gpass:').length, 0);
});

/* ---------- routes riders send ---------- */

test('a route a rider rode: anywhere in South Africa, checked, kept for the owner; 3 a day; not outside SA', async () => {
  const world = createWorld();
  const nobody = await world.send('POST', '/api/routes', { body: JOBURG });
  assert.deepEqual([nobody.status, nobody.body], [401, SIGN_IN]);

  const { riders, guests } = await crowd(world, 1, 1);
  const [rider] = riders;
  const sent = await rider.send('POST', '/api/routes', { body: JOBURG });
  assert.equal(sent.status, 200);
  assert.deepEqual(Object.keys(sent.body).sort(), ['id', 'ok', 'province']);
  assert.deepEqual([sent.body.ok, sent.body.province], [true, 'GP']);
  const stored = world.storage.peek(`route:${sent.body.id}`);
  assert.deepEqual(Object.keys(stored).sort(), [
    'acct',
    'board',
    'by',
    'created',
    'from',
    'id',
    'length_m',
    'province',
    'pts',
    'to',
  ]);
  assert.deepEqual(
    [stored.acct, stored.by, stored.from, stored.to, stored.board, stored.pts.length],
    [await idOf(world, rider), 'rider', 'Bara rank', 'Park Station', 'Town', 30],
  );
  const byGuest = await guests[0].send('POST', '/api/routes', { body: { ...JOBURG, board: '' } });
  assert.equal(world.storage.peek(`route:${byGuest.body.id}`).by, 'guest');

  const refused = async (/** @type {object} */ body) => {
    const answer = await rider.send('POST', '/api/routes', { body });
    return [answer.status, answer.body.error];
  };
  assert.deepEqual(await refused({ ...JOBURG, pts: ride(-0.1, 51.5) }), [400, 'That ride is not in South Africa.']);
  assert.deepEqual(await refused({ ...JOBURG, pts: ride(27.48, -29.31) }), [400, 'That ride is not in South Africa.']);
  assert.deepEqual(await refused({ ...JOBURG, from: '' }), [400, 'Type where the taxi starts.']);
  assert.deepEqual(await refused({ ...JOBURG, to: 'Name Thandeka' }), [
    400,
    "Type a place, not a person's name or number.",
  ]);
  assert.equal(world.storage.keys('route:').length, 2, 'nothing refused was kept');

  assert.equal((await rider.send('POST', '/api/routes', { body: JOBURG })).status, 200);
  assert.equal((await rider.send('POST', '/api/routes', { body: JOBURG })).status, 200);
  assert.deepEqual(await refused(JOBURG), [429, 'You sent many routes today. Thank you! Try again tomorrow.']);
  world.clock.now += DAY;
  assert.equal((await rider.send('POST', '/api/routes', { body: JOBURG })).status, 200);
  assert.equal(world.storage.peek('meta:routes'), 5);
});

test('routes riders sent: at most 2000 kept, a new one pushes the oldest out', async () => {
  const world = createWorld();
  const { riders } = await crowd(world, 1, 0);
  const first = (await riders[0].send('POST', '/api/routes', { body: JOBURG })).body.id;
  world.clock.now += 1000;
  const second = (await riders[0].send('POST', '/api/routes', { body: JOBURG })).body.id;
  await world.storage.put('meta:routes', 2000);
  world.clock.now += 1000;
  const third = (await riders[0].send('POST', '/api/routes', { body: JOBURG })).body.id;
  assert.deepEqual(
    world.storage.keys('route:'),
    [second, third].map(id => `route:${id}`),
  );
  assert.equal(world.storage.peek(`rsum:${first}`), undefined);
  assert.equal(world.storage.peek('meta:routes'), 2000);
  // the sender's account lists only the routes still kept
  assert.deepEqual(account(world, await idOf(world, riders[0])).routes, [second, third]);
});

/* ---------- asks for routes ---------- */

test('asks: only a ~5 km cell is kept, never the point; once per account per cell; 10 a day; inside SA only', async () => {
  const world = createWorld();
  const nobody = await world.send('POST', '/api/asks', { body: { p: [28.0473, -26.2041] } });
  assert.deepEqual([nobody.status, nobody.body], [401, SIGN_IN]);

  const { riders, guests } = await crowd(world, 1, 1);
  const [rider] = riders;
  const asked = await rider.send('POST', '/api/asks', { body: { p: [28.04731, -26.20419] } });
  assert.deepEqual([asked.status, asked.body], [200, { ok: true, province: 'GP' }]);
  assert.deepEqual(world.storage.peek('cell:28.025,-26.225'), {
    c: [28.025, -26.225],
    province: 'GP',
    n: 1,
    at: world.clock.now,
  });
  // the point itself is nowhere
  const everything = JSON.stringify(world.storage.keys().map(key => [key, world.storage.peek(key)]));
  for (const exact of ['28.0473', '26.2041', '28.047', '26.204']) assert.ok(!everything.includes(exact), exact);

  const again = await rider.send('POST', '/api/asks', { body: { p: [28.03, -26.21] } });
  assert.deepEqual(again.body, { ok: true, province: 'GP', already: true });
  assert.equal(world.storage.peek('cell:28.025,-26.225').n, 1, 'asking again changes nothing');
  await guests[0].send('POST', '/api/asks', { body: { p: [28.03, -26.21] } });
  assert.equal(world.storage.peek('cell:28.025,-26.225').n, 2, 'another account counts');

  const outside = await rider.send('POST', '/api/asks', { body: { p: [-0.1, 51.5] } });
  assert.deepEqual([outside.status, outside.body.error], [400, 'Asking for routes works inside South Africa.']);
  const lesotho = await rider.send('POST', '/api/asks', { body: { p: [27.48, -29.31] } });
  assert.equal(lesotho.status, 400);

  for (let i = 1; i < 10; i++) {
    assert.equal((await rider.send('POST', '/api/asks', { body: { p: [28.03 + i * 0.05, -26.21] } })).status, 200);
  }
  const eleventh = await rider.send('POST', '/api/asks', { body: { p: [27.0, -26.21] } });
  assert.deepEqual(
    [eleventh.status, eleventh.body.error],
    [429, 'You asked many times today. Thank you! Try again tomorrow.'],
  );
  assert.equal(
    (await rider.send('POST', '/api/asks', { body: { p: [28.03, -26.21] } })).status,
    200,
    'a repeat is free',
  );
  assert.equal(world.storage.peek('meta:cells'), 10);
});

test('asks: at most 5000 cells kept, the least asked go first', async () => {
  const world = createWorld();
  const { riders, guests } = await crowd(world, 1, 1);
  await riders[0].send('POST', '/api/asks', { body: { p: [28.03, -26.21] } });
  await guests[0].send('POST', '/api/asks', { body: { p: [28.03, -26.21] } });
  world.clock.now += 1000;
  await riders[0].send('POST', '/api/asks', { body: { p: [18.47, -34.1] } });
  // 4998 more cells, each asked 3 times: 5000 in all
  /** @type {Record<string, unknown>} */
  let batch = {};
  for (let i = 0; i < 4998; i++) {
    const c = [20 + (i % 100) * 0.05 + 0.025, -30 + Math.floor(i / 100) * 0.05 + 0.025];
    batch[`cell:${c[0].toFixed(3)},${c[1].toFixed(3)}`] = { c, province: 'NC', n: 3, at: world.clock.now };
    if (Object.keys(batch).length === 128 || i === 4997) {
      await world.storage.put(batch);
      batch = {};
    }
  }
  await world.storage.put('meta:cells', 5000);
  world.clock.now += 1000;
  await riders[0].send('POST', '/api/asks', { body: { p: [31.02, -29.85] } });
  // Cape Town (asked once, the oldest) goes; the cell just asked for stays though it was asked only once
  assert.equal(world.storage.keys('cell:').length, 5000);
  assert.equal(world.storage.peek('cell:18.475,-34.075'), undefined);
  assert.equal(world.storage.peek('cell:28.025,-26.225').n, 2);
  assert.equal(world.storage.peek('cell:31.025,-29.825').n, 1);
  assert.equal(world.storage.peek('meta:cells'), 5000);
});

/* ---------- the owner's Coverage page ---------- */

test('owner coverage: provinces, the most asked cells and the newest routes; one route in full; delete', async () => {
  const world = createWorld();
  const { riders, guests } = await crowd(world, 3, 2);
  const [a, b, c] = riders;
  // asks: two in Johannesburg's cell, one in Cape Town
  await a.send('POST', '/api/asks', { body: { p: [28.03, -26.21] } });
  await guests[0].send('POST', '/api/asks', { body: { p: [28.04, -26.22] } });
  await b.send('POST', '/api/asks', { body: { p: [18.47, -34.1] } });
  // routes: one in Gauteng, then one in the Western Cape
  const gp = (await a.send('POST', '/api/routes', { body: JOBURG })).body.id;
  world.clock.now += 1000;
  const wc = (
    await guests[1].send('POST', '/api/routes', {
      body: { pts: ride(18.42, -33.92), from: 'Bellville', to: 'Cape Town station' },
    })
  ).body.id;
  // a published line in Durban, a confirmed and a disputed estimated line
  const published = await world.send('POST', '/api/lines', {
    headers: world.ownerHeaders,
    origin: null,
    body: {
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
      replaces: [],
      permit: { listed: ['Kenyon Howden Road'] },
    },
  });
  assert.equal(published.status, 200);
  for (const phone of [a, b, c]) await vote(phone, LINE, 'yes');
  for (const phone of [a, b, c]) await vote(phone, OTHER_LINE, 'no', { reason: 'no-taxis' });
  await vote(a, 'permit-montclair-to-cbd', 'yes');

  // owner only
  assert.equal((await a.send('GET', '/api/owner/coverage')).status, 403);
  assert.equal((await world.send('GET', '/api/owner/coverage')).status, 401);

  const page = await asOwner(world, '/api/owner/coverage');
  assert.equal(page.status, 200);
  const { provinces, cells, routes } = page.body;
  assert.deepEqual(Object.keys(provinces).sort(), ['EC', 'FS', 'GP', 'KZN', 'LP', 'MP', 'NC', 'NW', 'WC']);
  assert.deepEqual(provinces.GP, { asks: 2, routes: 1, published: 0, confirmed: 0, disputed: 0, open: 0 });
  assert.deepEqual(provinces.WC, { asks: 1, routes: 1, published: 0, confirmed: 0, disputed: 0, open: 0 });
  assert.deepEqual(provinces.KZN, { asks: 0, routes: 0, published: 1, confirmed: 1, disputed: 1, open: 1 });
  assert.deepEqual(provinces.LP, { asks: 0, routes: 0, published: 0, confirmed: 0, disputed: 0, open: 0 });
  assert.deepEqual(cells, [
    { c: [28.025, -26.225], province: 'GP', asks: 2 },
    { c: [18.475, -34.075], province: 'WC', asks: 1 },
  ]);
  assert.deepEqual(
    routes.map((/** @type {any} */ r) => [r.id, r.province, r.by]),
    [
      [wc, 'WC', 'guest'],
      [gp, 'GP', 'rider'],
    ],
  );
  assert.deepEqual(routes[1], {
    id: gp,
    province: 'GP',
    from: 'Bara rank',
    to: 'Park Station',
    board: 'Town',
    length_m: routes[1].length_m,
    created: world.clock.now - 1000,
    by: 'rider',
    a: [28.03, -26.2],
    b: [28.0445, -26.2],
  });
  // 0.0145 degrees of longitude at Johannesburg's latitude
  assert.ok(routes[1].length_m > 1440 && routes[1].length_m < 1455, String(routes[1].length_m));

  const one = await asOwner(world, `/api/owner/routes/${gp}`);
  assert.deepEqual([one.status, one.body.route.id, one.body.route.pts.length], [200, gp, 30]);
  assert.equal((await a.send('GET', `/api/owner/routes/${gp}`)).status, 403);
  assert.equal((await asOwner(world, '/api/owner/routes/not-an-id')).status, 404);
  assert.equal((await asOwner(world, '/api/owner/routes/000000000-aaaaaa')).status, 404);

  const aId = await idOf(world, a);
  assert.deepEqual(account(world, aId).routes, [gp]);
  const deleted = await asOwner(world, `/api/owner/routes/${gp}`, 'DELETE');
  assert.deepEqual([deleted.status, deleted.body], [200, { ok: true }]);
  assert.deepEqual(account(world, aId).routes, [], "the route's id went from the sender's account too");
  assert.deepEqual(account(world, await idOf(world, guests[1])).routes, [wc], 'other senders keep theirs');
  assert.equal((await asOwner(world, `/api/owner/routes/${gp}`)).status, 404);
  assert.equal((await asOwner(world, `/api/owner/routes/${gp}`, 'DELETE')).status, 404);
  assert.equal(world.storage.peek('meta:routes'), 1);
  assert.equal((await asOwner(world, '/api/owner/coverage')).body.provinces.GP.routes, 0);
  // the rider who sent it can still delete their account afterwards
  assert.equal((await a.send('DELETE', '/api/me')).status, 200);
  assert.equal(world.storage.peek('meta:routes'), 1);
});

test('a guest pass made between the two sign-up steps hands over to the new account instead of being left behind', async () => {
  const { attestation, createPasskey } = await import('./helpers/passkey.js');
  const world = createWorld();
  const phone = world.phone({ ip: '10.7.7.7' });
  const options = await phone.send('POST', '/api/auth/register/options', { body: { name: 'Nomsa' } });
  await guestPass(phone);
  const guestId = await idOf(world, phone);
  await vote(phone, LINE, 'yes');
  phone.passkey = await createPasskey();
  const credential = await attestation(phone.passkey, { challenge: options.body.publicKey.challenge });
  const made = await phone.send('POST', '/api/auth/register/verify', { body: { credential } });
  assert.deepEqual([made.status, made.body.me.name, made.body.me.votes], [200, 'Nomsa', 1]);
  assert.notEqual(await idOf(world, phone), guestId);
  assert.equal(account(world, guestId), undefined);
  assert.equal(world.storage.peek('meta:accounts'), 1);
});
