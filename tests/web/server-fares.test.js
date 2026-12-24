// Run: npm test     v0.17 prices on the server: the owner keeps a price per taxi line (PUT/DELETE /api/owner/fares/<line>,
// GET /api/owner/fares); riders get only the confirmed ones, as cents, in GET /api/lines: never a placeholder, a note
// or an association. Real HTTP requests to the router over the fake Durable Object storage (tests/web/helpers/).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorld, LINE, OTHER_LINE } from './helpers/world.js';

/** @typedef {ReturnType<typeof createWorld>} World */

/**
 * An owner request with the owner key (no Origin needed, like the owner page's key requests).
 * @param {World} world
 * @param {string} method
 * @param {string} path
 * @param {unknown} [body]
 */
const asOwner = (world, method, path, body) =>
  world.send(method, path, { headers: world.ownerHeaders, origin: null, ...(body === undefined ? {} : { body }) });

const PLACEHOLDER = {
  cents: 1800,
  confirmed: false,
  association: 'Umlazi Taxi Association',
  note: 'Ask Sipho on Monday',
};

/** A permit line the owner publishes in Durban. */
const PERMIT_LINE = {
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
};

test('prices: owner only, kept per line; riders get confirmed prices only, never a placeholder, note or association', async () => {
  const world = createWorld();
  const start = world.clock.now;

  // nobody, a rider and a guest pass may not set or read prices
  const nobody = await world.send('PUT', `/api/owner/fares/${LINE}`, { body: PLACEHOLDER });
  assert.equal(nobody.status, 401);
  const rider = world.phone({ ip: '10.1.0.1' });
  await rider.signUp('Sindi');
  const guest = world.phone({ ip: '10.1.0.2' });
  await guest.send('POST', '/api/guest', { body: {} });
  for (const phone of [rider, guest]) {
    assert.equal((await phone.send('PUT', `/api/owner/fares/${LINE}`, { body: PLACEHOLDER })).status, 403);
    assert.equal((await phone.send('GET', '/api/owner/fares')).status, 403);
    assert.equal((await phone.send('DELETE', `/api/owner/fares/${LINE}`)).status, 403);
  }
  assert.equal((await world.send('GET', '/api/owner/fares')).status, 401);
  // the key from another site without the key: refused before anything
  const elsewhere = await world.send('PUT', `/api/owner/fares/${LINE}`, {
    body: PLACEHOLDER,
    origin: 'https://evil.example',
  });
  assert.equal(elsewhere.status, 403);
  assert.deepEqual(world.storage.keys('fare:'), []);

  // a placeholder: kept for the owner, not shown to riders
  const saved = await asOwner(world, 'PUT', `/api/owner/fares/${LINE}`, PLACEHOLDER);
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body, { ok: true, fare: { line: LINE, ...PLACEHOLDER, updated: start } });
  let lines = await world.send('GET', '/api/lines');
  assert.deepEqual(lines.body.fares, {});
  assert.doesNotMatch(JSON.stringify(lines.body), /1800|Umlazi|Sipho|placeholder|note|association/i);

  // the line in the address wins over one in the body
  world.clock.now += 1000;
  const other = await asOwner(world, 'PUT', `/api/owner/fares/${OTHER_LINE}`, {
    ...PLACEHOLDER,
    line: LINE,
    cents: 2050,
  });
  assert.equal(other.body.fare.line, OTHER_LINE);

  // confirmed: riders see the price, as cents, and nothing else of it
  world.clock.now += 1000;
  await asOwner(world, 'PUT', `/api/owner/fares/${LINE}`, { ...PLACEHOLDER, confirmed: true });
  lines = await world.send('GET', '/api/lines');
  assert.deepEqual(lines.body.fares, { [LINE]: 1800 });
  assert.doesNotMatch(JSON.stringify(lines.body), /Umlazi|Sipho|2050|updated|confirmed/i);
  // a guest's and a rider's phone get the same
  assert.deepEqual((await guest.send('GET', '/api/lines')).body.fares, { [LINE]: 1800 });

  // a published permit line takes a price too
  assert.equal((await asOwner(world, 'POST', '/api/lines', PERMIT_LINE)).status, 200);
  const permit = await asOwner(world, 'PUT', `/api/owner/fares/${PERMIT_LINE.id}`, { cents: 2200, confirmed: true });
  assert.equal(permit.status, 200);
  assert.deepEqual((await world.send('GET', '/api/lines')).body.fares, { [LINE]: 1800, [PERMIT_LINE.id]: 2200 });

  // the owner sees every price: placeholders, associations and notes included
  const all = await asOwner(world, 'GET', '/api/owner/fares');
  assert.equal(all.status, 200);
  assert.deepEqual(all.body, {
    fares: {
      [LINE]: { line: LINE, ...PLACEHOLDER, confirmed: true, updated: start + 2000 },
      [OTHER_LINE]: { line: OTHER_LINE, ...PLACEHOLDER, cents: 2050, updated: start + 1000 },
      [PERMIT_LINE.id]: {
        line: PERMIT_LINE.id,
        cents: 2200,
        confirmed: true,
        association: '',
        note: '',
        updated: start + 2000,
      },
    },
  });

  // clearing the amount: the line has no price for riders at once, the owner keeps the note
  await asOwner(world, 'PUT', `/api/owner/fares/${PERMIT_LINE.id}`, { cents: null, note: 'Price going up' });
  assert.deepEqual((await world.send('GET', '/api/lines')).body.fares, { [LINE]: 1800 });

  // delete: gone for riders and the owner; deleting again is fine
  assert.deepEqual((await asOwner(world, 'DELETE', `/api/owner/fares/${LINE}`)).body, { ok: true });
  assert.deepEqual((await world.send('GET', '/api/lines')).body.fares, {});
  assert.deepEqual(Object.keys((await asOwner(world, 'GET', '/api/owner/fares')).body.fares).sort(), [
    OTHER_LINE,
    PERMIT_LINE.id,
  ]);
  assert.equal((await asOwner(world, 'DELETE', `/api/owner/fares/${LINE}`)).status, 200);

  // a rider deleting their account leaves the owner's prices alone
  assert.equal((await rider.send('DELETE', '/api/me')).status, 200);
  assert.equal(world.storage.keys('fare:').length, 2);
});

test('prices: the amount, the line and the association are checked', async () => {
  const world = createWorld();
  const refused = async (/** @type {string} */ line, /** @type {object} */ body) => {
    const answer = await asOwner(world, 'PUT', `/api/owner/fares/${line}`, body);
    return [answer.status, answer.body.error];
  };
  const price = 'Type a price from R 1 to R 1 000.';
  assert.deepEqual(await refused(LINE, { cents: 99 }), [400, price]);
  assert.deepEqual(await refused(LINE, { cents: 100001 }), [400, price]);
  assert.deepEqual(await refused(LINE, { cents: 18.5 }), [400, price]);
  assert.deepEqual(await refused(LINE, { cents: '1800' }), [400, price]);
  assert.deepEqual(await refused(LINE, { cents: null, confirmed: true }), [
    400,
    'Type the price before you mark it confirmed.',
  ]);
  assert.equal((await refused(LINE, { cents: 1800, association: 'Sipho Zulu' }))[0], 400);
  // a line that is neither estimated nor published, and an address that is not a line id
  assert.deepEqual(await refused('no-such-line', { cents: 1800 }), [404, 'That taxi line is not known here.']);
  assert.equal((await refused('x', { cents: 1800 }))[0], 404);
  assert.equal((await asOwner(world, 'DELETE', '/api/owner/fares/x')).status, 404);
  assert.deepEqual(world.storage.keys('fare:'), [], 'nothing refused was kept');
  // the bounds themselves are fine
  assert.equal((await asOwner(world, 'PUT', `/api/owner/fares/${LINE}`, { cents: 100 })).status, 200);
  assert.equal((await asOwner(world, 'PUT', `/api/owner/fares/${LINE}`, { cents: 100000 })).status, 200);
});

test('prices: the owner signed in with their own account (no key) may set them too', async () => {
  const world = createWorld();
  const owner = world.phone({ ip: '10.9.0.1' });
  await owner.signUp('Owner');
  const linked = await owner.send('POST', '/api/me/owner', { headers: world.ownerHeaders });
  assert.equal(linked.status, 200);
  const saved = await owner.send('PUT', `/api/owner/fares/${LINE}`, { body: { cents: 1500, confirmed: true } });
  assert.equal(saved.status, 200);
  assert.deepEqual((await owner.send('GET', '/api/owner/fares')).body.fares[LINE].cents, 1500);
  assert.deepEqual((await world.send('GET', '/api/lines')).body.fares, { [LINE]: 1500 });
});

test('prices: a price moves with an updated route, and goes when its route is taken down', async () => {
  const world = createWorld();
  const confirmed = { cents: 2200, confirmed: true, association: 'Umlazi Taxi Association', note: '' };
  assert.equal((await asOwner(world, 'POST', '/api/lines', PERMIT_LINE)).status, 200);
  assert.equal((await asOwner(world, 'PUT', `/api/owner/fares/${PERMIT_LINE.id}`, confirmed)).status, 200);
  // "Update the route": the new line takes over the old one, and its price with it
  const updated = { ...PERMIT_LINE, id: 'permit-montclair-to-cbd-2', replaces: [PERMIT_LINE.id] };
  assert.equal((await asOwner(world, 'POST', '/api/lines', updated)).status, 200);
  assert.deepEqual((await world.send('GET', '/api/lines')).body.fares, { [updated.id]: 2200 });
  // a new line with its own price keeps it
  assert.equal(
    (await asOwner(world, 'PUT', `/api/owner/fares/${updated.id}`, { ...confirmed, cents: 2500 })).status,
    200,
  );
  const again = { ...PERMIT_LINE, id: 'permit-montclair-to-cbd-3', replaces: [updated.id] };
  assert.equal(
    (await asOwner(world, 'PUT', `/api/owner/fares/${again.id}`, { ...confirmed, cents: 2400 })).status,
    404,
  );
  assert.equal((await asOwner(world, 'POST', '/api/lines', again)).status, 200);
  assert.deepEqual((await world.send('GET', '/api/lines')).body.fares, { [again.id]: 2500 });
  // taken down: no price is left behind for it
  assert.equal((await asOwner(world, 'DELETE', `/api/lines/${again.id}`)).status, 200);
  assert.deepEqual((await world.send('GET', '/api/lines')).body.fares, {});
  assert.deepEqual((await asOwner(world, 'GET', '/api/owner/fares')).body.fares, {});
});
