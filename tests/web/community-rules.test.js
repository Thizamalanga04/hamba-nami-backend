// The community rules shared by the Worker and the app: names, places, trips, tracks, votes and how riders decide.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkName,
  checkPlace,
  checkTrack,
  checkTrip,
  checkTripsBody,
  creditFor,
  isChoice,
  levelOf,
  mayPublish,
  REVIEW,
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
