// The community rules shared by the Worker and the app: names, places, trips, tracks, votes and how riders decide.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ASK_CELL_DEG,
  cellOf,
  checkAsk,
  checkFare,
  checkName,
  checkNewRoute,
  checkPlace,
  checkTrack,
  checkTrip,
  checkTripsBody,
  creditFor,
  FARE_CENTS,
  formatRand,
  isChoice,
  levelOf,
  LIMITS,
  mayPublish,
  NO_REASONS,
  REVIEW,
  ROLES,
  SA_BOX,
  scrubText,
  tally,
  weightOf,
} from '../../web/js/shared/community-rules.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 22);

test('typed text loses phone and ID numbers, e-mail addresses, links and markup, but keeps road numbers', () => {
  assert.equal(scrubText('Call me on 082 555 1234 please', 100), 'Call me on [number removed] please');
  assert.equal(scrubText('ID 8001015009087', 100), 'ID [number removed]');
  assert.equal(scrubText('mail a.b@example.co.za now', 100), 'mail [email removed] now');
  assert.equal(scrubText('see https://evil.example/x and www.x.com', 100), 'see [link removed] and [link removed]');
  assert.equal(scrubText('<b>Taxis</b>\nuse M4 and the R102', 100), 'b Taxis /b use M4 and the R102');
  assert.equal(scrubText('Route 1 2 3', 100), 'Route 1 2 3', 'short numbers stay');
  assert.equal(scrubText('x'.repeat(50), 10).length, 10);
  assert.equal(scrubText(null, 10), '');
});

test('nicknames: letters needed, no phone numbers or links, 2 to 24 characters', () => {
  assert.deepEqual(checkName('  Thandi  M '), { name: 'Thandi M' });
  assert.deepEqual(checkName("Sipho_O'Neil-2"), { name: "Sipho_O'Neil-2" });
  assert.deepEqual(checkName('Zoë'), { name: 'Zoë' });
  for (const bad of ['', 'a', '1234', 'call 0825551234', 'me@x.com', 'x'.repeat(25), 'a<b>', '🚕🚕']) {
    assert.ok('error' in checkName(bad), `refused: ${bad}`);
  }
});

test('places: inside South Africa, rounded to about a metre, text made safe', () => {
  assert.deepEqual(checkPlace({ name: 'Warwick 0825551234', p: [31.0123456, -29.85], kind: 'rank' }), {
    name: 'Warwick [number removed]',
    p: [31.01235, -29.85],
    kind: 'rank',
  });
  assert.equal(checkPlace({ name: 'London', p: [-0.1, 51.5], kind: 'x' }), null);
  assert.equal(checkPlace({ name: '', p: [31, -29.9] }), null);
  assert.equal(checkPlace({ name: 'x', p: [31, NaN] }), null);
});

test('trips: damaged ones are left out, counts are whole numbers, from can be "where I am"', () => {
  const to = { name: 'Warwick Junction', p: [31.01, -29.85], kind: 'rank' };
  assert.deepEqual(checkTrip({ id: 'trip-1', from: null, to, saved: true, n: 3, d: 2, last: 20800 }), {
    id: 'trip-1',
    from: null,
    to,
    saved: true,
    n: 3,
    d: 2,
    last: 20800,
  });
  assert.equal(checkTrip({ id: 'BAD ID', to }), null);
  assert.equal(checkTrip({ id: 'trip-2', from: { name: 'x', p: [0, 0] }, to }), null, 'a broken start is refused');
  assert.equal(checkTrip({ id: 'trip-3', to, n: -4 })?.n, 0);
  const body = checkTripsBody({ trips: [{ id: 'trip-1', to }, { id: 'trip-1', to }, { id: 'x' }], updated: NOW });
  assert.ok(!('error' in body));
  assert.equal(body.trips.length, 1, 'duplicates and damaged trips dropped');
  assert.ok('error' in checkTripsBody({ trips: Array(51).fill({ id: 'aaaa', to }), updated: NOW }));
  assert.ok('error' in checkTripsBody({ trips: [], updated: 'yesterday' }));
});

/** A straight track north from Montclair, `n` points `step` metres apart. */
const track = (n, step = 50) => Array.from({ length: n }, (_, i) => [30.97, -29.93 + (i * step) / 110540]);

test('tracks: long enough, inside the area, no big GPS gaps', () => {
  const ok = checkTrack(track(40));
  assert.ok('pts' in ok && ok.pts.length === 40 && Math.abs(ok.length_m - 1950) < 5);
  assert.ok('error' in checkTrack(track(10)), 'too few points');
  assert.ok('error' in checkTrack(track(25, 5)), 'too short');
  const gap = track(40);
  gap[20] = [30.97, -29.8];
  assert.ok('error' in checkTrack(gap), 'a jump of kilometres');
  const away = track(40);
  away[5] = [28.0, -26.2];
  assert.ok('error' in checkTrack(away), 'Johannesburg is outside the area');
  assert.ok('error' in checkTrack('nope'));
});

test('vote choices', () => {
  for (const ok of ['yes', 'no', 's:abcdef1234']) assert.ok(isChoice(ok), ok);
  for (const bad of ['maybe', 's:', 's:ABC', '', null, 's:abc']) assert.ok(!isChoice(bad), String(bad));
});

test('a vote weighs more as a rider proves right, less when new, nothing when blocked; the owner weighs most', () => {
  const old = NOW - 10 * DAY;
  assert.equal(weightOf({ created: old, agreed: 0, disagreed: 0 }, NOW), 1);
  assert.equal(weightOf({ created: old, agreed: 8, disagreed: 0 }, NOW), 3);
  assert.equal(weightOf({ created: old, agreed: 100, disagreed: 0 }, NOW), REVIEW.maxWeightEach);
  assert.equal(weightOf({ created: old, agreed: 0, disagreed: 10 }, NOW), REVIEW.minWeightEach);
  assert.equal(weightOf({ created: NOW - 1000, agreed: 0, disagreed: 0 }, NOW), 0.5);
  assert.equal(weightOf({ created: old, agreed: 9, disagreed: 0, blocked: true }, NOW), 0);
  assert.equal(weightOf({ created: NOW, agreed: 0, disagreed: 0, role: 'owner' }, NOW), REVIEW.maxWeightEach);
  assert.equal(weightOf(null, NOW), 0);
});

const yes = (weight = 1, rode = false) => ({ choice: 'yes', weight, rode });
const no = (weight = 1, choice = 'no') => ({ choice, weight });

test('riders decide: three agreeing riders confirm a line, a clear majority against disputes it', () => {
  assert.equal(tally([]).s, 'none');
  assert.equal(tally([yes(), yes()]).s, 'open', 'two riders are not enough');
  assert.equal(tally([yes(), yes(), yes()]).s, 'confirmed');
  assert.equal(tally([yes(0.5), yes(0.5), yes(0.5)]).s, 'open', 'three brand-new accounts are not enough');
  assert.equal(tally([yes(), yes(), yes(), no()]).s, 'confirmed', '75% yes');
  assert.equal(tally([yes(), yes(), yes(), no(), no()]).s, 'open', '60% yes is not a decision');
  assert.equal(tally([no(), no(), no(), yes()]).s, 'disputed');
  const ways = tally([no(1, 's:aaaaaaaaaa'), no(2, 's:bbbbbbbbbb'), no(1, 'no'), yes()]);
  assert.equal(ways.s, 'disputed');
  assert.equal(ways.top, 'bbbbbbbbbb', 'the way with the most weight');
  assert.equal(ways.n, 3);
  assert.equal(tally([yes(1, true), yes(1, true), yes(1, false)]).wy, 4, 'riding the taxi counts 1.5 times');
  assert.equal(tally([yes(0), yes(0), yes(0)]).s, 'none', 'blocked accounts do not count');
});

test('reputation follows what riders decided, and only once they decided', () => {
  assert.equal(creditFor('confirmed', 'yes'), 1);
  assert.equal(creditFor('confirmed', 'no'), -1);
  assert.equal(creditFor('disputed', 's:abcdefghij'), 1);
  assert.equal(creditFor('disputed', 'yes'), -1);
  assert.equal(creditFor('open', 'yes'), 0);
  assert.deepEqual([0, 3, 10, 30].map(levelOf), ['new', 'helper', 'trusted', 'expert']);
});

test('only the owner publishes permit routes today; an association only inside its own area', () => {
  const route = [
    [30.95, -29.92],
    [31.0, -29.86],
  ];
  assert.ok(mayPublish({ role: 'owner' }, route));
  assert.ok(!mayPublish({ role: 'rider' }, route));
  assert.ok(!mayPublish(null, route));
  assert.ok(mayPublish({ role: 'association', area: [30.9, -29.95, 31.05, -29.8] }, route));
  assert.ok(!mayPublish({ role: 'association', area: [30.9, -29.95, 30.98, -29.8] }, route));
  assert.ok(!mayPublish({ role: 'association' }, route));
});

/* ---------- v0.17: guests, gps, routes from anywhere in South Africa, asks ---------- */

test('guest passes: a role of their own, half the weight they earned, never the new-account factor too', () => {
  assert.ok(ROLES.includes('guest'));
  assert.deepEqual(NO_REASONS, ['other-road', 'no-taxis', 'other-end', 'other-start']);
  const old = NOW - 10 * DAY;
  assert.equal(weightOf({ created: NOW - 1000, agreed: 0, disagreed: 0, role: 'guest' }, NOW), 0.5);
  assert.equal(weightOf({ created: old, agreed: 0, disagreed: 0, role: 'guest' }, NOW), 0.5);
  assert.equal(weightOf({ created: old, agreed: 8, disagreed: 0, role: 'guest' }, NOW), 1.5);
  assert.equal(weightOf({ created: old, agreed: 8, disagreed: 0, role: 'guest', blocked: true }, NOW), 0);
});

const guestYes = (weight = 0.5, extra = {}) => ({ choice: 'yes', weight, guest: true, ...extra });
const guestNo = (weight = 0.5) => ({ choice: 'no', weight, guest: true });

test('guest votes alone never confirm or dispute a line; with riders they count', () => {
  const many = Array.from({ length: 12 }, () => guestYes(4));
  assert.equal(tally(many).s, 'open', '12 heavy guest yes votes are not riders');
  assert.equal(tally(many).g, 12);
  assert.equal(tally([guestYes(), guestYes(), guestYes()]).s, 'open', '3 guest yes votes never confirm');
  assert.equal(tally([yes(), guestYes(2), guestYes(2)]).s, 'open', 'one rider is not enough');
  const two = tally([yes(), yes(), guestYes(), guestYes()]);
  assert.deepEqual([two.s, two.y, two.g, two.wy], ['confirmed', 4, 2, 3], '2 riders + guests can confirm');
  assert.equal(tally([guestNo(2), guestNo(2), guestNo(2), guestNo(2)]).s, 'open', 'guests alone never dispute');
  assert.equal(tally([no(), guestNo(2), guestNo(2)]).s, 'disputed', 'one rider and guests can dispute');
  assert.equal(REVIEW.minSignedYes, 2);
  assert.equal(REVIEW.minSignedNo, 1);
});

test('gps: a yes from a phone that stayed on the line for 70% of the ride weighs 1.25 times more', () => {
  assert.equal(tally([{ ...yes(), gps: 0.7 }]).wy, 1.25);
  assert.equal(tally([{ ...yes(), gps: 0.69 }]).wy, 1);
  assert.equal(tally([{ ...yes(1, true), gps: 1 }]).wy, 1.88, 'rode and on the line: 1.5 x 1.25');
  assert.equal(tally([{ ...no(), gps: 1 }]).wn, 1, 'only a yes gets the bonus');
  assert.equal(tally([{ ...yes(), gps: null }]).wy, 1);
  assert.equal(tally([guestYes(0.5, { gps: 0.9 })]).wy, 0.63);
});

/** A straight track east, `n` points about 48 m apart, starting at [lng, lat]. */
const eastFrom = (lng, lat, n = 30) => Array.from({ length: n }, (_, i) => [lng + i * 0.0005, lat]);
/** The same going west. */
const westFrom = (lng, lat, n = 30) => Array.from({ length: n }, (_, i) => [lng - i * 0.0005, lat]);

test('tracks: the box is a parameter (routes riders send may be anywhere in South Africa)', () => {
  const joburg = eastFrom(28.03, -26.2);
  assert.deepEqual(checkTrack(joburg), { error: 'That ride leaves the area Hamba nami covers.' });
  const sa = checkTrack(joburg, SA_BOX);
  assert.ok('pts' in sa);
  // 29 steps of 0.0005 degrees of longitude at latitude -26.2: about 1.45 km (Durban's flat-Earth sum says 1.40)
  assert.ok(Math.abs(sa.length_m - 29 * 0.0005 * 111320 * Math.cos((26.2 * Math.PI) / 180)) < 2, String(sa.length_m));
  assert.deepEqual(checkTrack(eastFrom(-0.1, 51.5), SA_BOX), { error: 'That ride is not in South Africa.' });
});

test('a new route: a real ride in South Africa, where it starts and goes, the province from its first point', () => {
  const pts = eastFrom(28.03, -26.2);
  assert.deepEqual(checkNewRoute({ pts, from: '  Bara  rank ', to: 'Park Station', board: 'Town' }), {
    pts: checkTrack(pts, SA_BOX).pts,
    length_m: /** @type {any} */ (checkTrack(pts, SA_BOX)).length_m,
    from: 'Bara rank',
    to: 'Park Station',
    board: 'Town',
    province: 'GP',
  });
  assert.equal(/** @type {any} */ (checkNewRoute({ pts: eastFrom(18.42, -33.92), from: 'A', to: 'B' })).province, 'WC');
  assert.equal(/** @type {any} */ (checkNewRoute({ pts, from: 'A', to: 'B' })).board, '', 'the sign is optional');
  const refused = (/** @type {unknown} */ body) => /** @type {any} */ (checkNewRoute(body)).error;
  assert.equal(refused({ pts, from: '', to: 'B' }), 'Type where the taxi starts.');
  assert.equal(refused({ pts, from: 'A', to: '   ' }), 'Type where the taxi goes.');
  assert.equal(refused({ pts: eastFrom(27.48, -29.31), from: 'A', to: 'B' }), 'That ride is not in South Africa.');
  assert.equal(refused({ pts: eastFrom(-0.1, 51.5), from: 'A', to: 'B' }), 'That ride is not in South Africa.');
  assert.equal(refused({ pts: pts.slice(0, 5), from: 'A', to: 'B' }), 'That ride is too short to show the way.');
  assert.equal(refused(null), 'That ride is too short to show the way.');
  const person = "Type a place, not a person's name or number.";
  assert.equal(refused({ pts, from: 'Name Thandeka', to: 'B' }), person);
  assert.equal(refused({ pts, from: 'A', to: 'Issued to S Zulu' }), person);
  assert.equal(refused({ pts, from: 'A', to: 'B', board: 'Call 082 555 1234' }), person);
  assert.equal(refused({ pts, from: 'me@example.com', to: 'B' }), person);
  for (const place of ['Umlazi', 'Durban CBD', 'KwaMashu M Section', 'Noord Street', 'Tembisa via R21']) {
    assert.equal(refused({ pts, from: place, to: 'B' }), undefined, place);
  }
});

test('a new route on the coast: the province is that of the first point that has one', async () => {
  const { provinceAt } = await import('../../web/js/shared/provinces.js');
  // Sea Point: the ride starts on the water's edge, more than 3 km west of the shore line provinces.js knows
  const seaPoint = eastFrom(18.335, -33.915);
  assert.equal(provinceAt(/** @type {[number, number]} */ (seaPoint[0])), null, 'the first point has no province');
  const sp = /** @type {any} */ (checkNewRoute({ pts: seaPoint, from: 'Sea Point', to: 'Cape Town station' }));
  assert.equal(sp.province, 'WC');
  assert.deepEqual(sp.pts[0], [18.335, -33.915], 'the points before the province are kept');
  // Ballito: going west, inland, from just off the beach
  const ballito = westFrom(31.255, -29.54);
  assert.equal(provinceAt(/** @type {[number, number]} */ (ballito[0])), null);
  assert.equal(/** @type {any} */ (checkNewRoute({ pts: ballito, from: 'Ballito', to: 'Stanger' })).province, 'KZN');
  // a ride with no point in any province (out at sea) is still refused
  assert.deepEqual(checkNewRoute({ pts: eastFrom(18.2, -33.915), from: 'A', to: 'B' }), {
    error: 'That ride is not in South Africa.',
  });
});

test('asks on the coast and at the borders: East London, Muizenberg, Komatipoort', () => {
  assert.deepEqual(checkAsk({ p: [27.9116, -33.0153] }), { c: [27.925, -33.025], province: 'EC' }, 'East London');
  assert.deepEqual(checkAsk({ p: [18.4755, -34.1075] }), { c: [18.475, -34.125], province: 'WC' }, 'Muizenberg');
  assert.deepEqual(checkAsk({ p: [31.948, -25.433] }), { c: [31.925, -25.425], province: 'MP' }, 'Komatipoort');
  // the cell's middle is what is kept, never the point
  for (const p of [
    [27.9116, -33.0153],
    [18.4755, -34.1075],
    [31.948, -25.433],
  ]) {
    const asked = /** @type {any} */ (checkAsk({ p }));
    assert.deepEqual(Object.keys(asked).sort(), ['c', 'province']);
    assert.notDeepEqual(asked.c, p);
  }
});

test('asks: only the middle of a 0.05-degree cell, inside South Africa', () => {
  assert.equal(ASK_CELL_DEG, 0.05);
  assert.deepEqual(cellOf([28.0473, -26.2041]), [28.025, -26.225]);
  assert.deepEqual(cellOf([28.0001, -26.2]), [28.025, -26.175], 'a point on an edge stays in the cell it starts');
  assert.deepEqual(cellOf([28.0499, -26.1999]), [28.025, -26.175]);
  assert.deepEqual(checkAsk({ p: [28.0473, -26.2041] }), { c: [28.025, -26.225], province: 'GP' });
  const outside = { error: 'Asking for routes works inside South Africa.' };
  assert.deepEqual(checkAsk({ p: [-0.1, 51.5] }), outside);
  assert.deepEqual(checkAsk({ p: [27.48, -29.31] }), outside, 'Maseru, Lesotho');
  assert.deepEqual(checkAsk({ p: 'here' }), outside);
  assert.deepEqual(checkAsk(null), outside);
  // the cell's middle is in the sea off Durban, the rider is on the beach: KwaZulu-Natal all the same
  const beach = checkAsk({ p: [31.04, -29.86] });
  assert.equal(/** @type {any} */ (beach).province, 'KZN');
});

test('limits for guests, routes and asks', () => {
  assert.deepEqual(
    [LIMITS.guestsPerClientPerDay, LIMITS.routesPerAccountPerDay, LIMITS.asksPerAccountPerDay],
    [20, 3, 10],
  );
  assert.deepEqual([LIMITS.routesKept, LIMITS.cellsKept], [2000, 5000]);
  assert.deepEqual([REVIEW.guestFactor, REVIEW.gpsAgree, REVIEW.gpsBonus], [0.5, 0.7, 1.25]);
});

test('prices: whole cents from R 1 to R 1 000, or none; confirmed only with an amount', () => {
  assert.deepEqual(FARE_CENTS, { min: 100, max: 100000 });
  const line = 'umlazi-to-cbd';
  assert.deepEqual(
    checkFare({ line, cents: 1800, confirmed: true, association: ' Umlazi  Taxi Association ', note: 'Asked <Sipho>' }),
    { line, cents: 1800, confirmed: true, association: 'Umlazi Taxi Association', note: 'Asked Sipho' },
  );
  // a placeholder: not confirmed (left out = not confirmed)
  assert.deepEqual(checkFare({ line, cents: 2000 }), {
    line,
    cents: 2000,
    confirmed: false,
    association: '',
    note: '',
  });
  // no amount (null or left out): no price, the association and note may stay
  assert.deepEqual(checkFare({ line, cents: null, note: 'Ask on Monday' }), {
    line,
    cents: null,
    confirmed: false,
    association: '',
    note: 'Ask on Monday',
  });
  assert.equal(/** @type {any} */ (checkFare({ line })).cents, null);
  // the bounds
  assert.equal(/** @type {any} */ (checkFare({ line, cents: 100 })).cents, 100);
  assert.equal(/** @type {any} */ (checkFare({ line, cents: 100000 })).cents, 100000);
  const price = { error: 'Type a price from R 1 to R 1 000.' };
  for (const cents of [99, 0, -100, 100001, 18.5, '1800', NaN, Infinity, true, [1800]]) {
    assert.deepEqual(checkFare({ line, cents }), price, String(cents));
  }
  assert.deepEqual(checkFare({ line, cents: null, confirmed: true }), {
    error: 'Type the price before you mark it confirmed.',
  });
  assert.deepEqual(checkFare({ line, cents: 1800, confirmed: 'yes' }), {
    error: 'Say whether the price is confirmed.',
  });
  // the line
  for (const bad of [{ cents: 1800 }, { line: 'x', cents: 1800 }, { line: '../etc', cents: 1800 }, null, 'R 18']) {
    assert.deepEqual(checkFare(bad), { error: 'That taxi line is not known here.' });
  }
  // the association: an organisation, never a person or a number
  assert.ok('error' in checkFare({ line, cents: 1800, association: 'Sipho Zulu' }));
  assert.ok('error' in checkFare({ line, cents: 1800, association: 'Umlazi Taxi Association 082 555 1234' }));
  // the note: owner-only, still scrubbed and short
  const long = /** @type {any} */ (checkFare({ line, cents: 1800, note: 'x'.repeat(500) + ' 0825551234' }));
  assert.equal(long.note.length, 120);
  assert.doesNotMatch(/** @type {any} */ (checkFare({ line, cents: 1800, note: 'call 082 555 1234' })).note, /555/);
});

test('formatRand: "R 18", "R 18.50", the same on the rider app and the owner page', () => {
  assert.equal(formatRand(1800), 'R 18');
  assert.equal(formatRand(1850), 'R 18.50');
  assert.equal(formatRand(1805), 'R 18.05');
  assert.equal(formatRand(100), 'R 1');
  assert.equal(formatRand(99), 'R 0.99');
  assert.equal(formatRand(100000), 'R 1 000');
  assert.equal(formatRand(123456), 'R 1 234.56');
  for (const bad of [null, undefined, 18.5, -100, '1800', NaN]) assert.equal(formatRand(bad), '', String(bad));
});
