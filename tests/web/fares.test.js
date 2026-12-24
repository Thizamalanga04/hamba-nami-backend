// Prices on the rider's phone (owner decision v0.17): only confirmed prices from GET /api/lines are kept, a taxi step
// has a price only when every line a rider could get into there has one, and a trip has a total only when every taxi
// has one price.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanFares, fareWords, PRICE_SOON, rand, stepFare, tripFare } from '../../web/js/app/fares.js';
import { S } from '../../web/js/app/state.js';

test('only whole cents from R 1 to R 1 000 are kept; anything else never reaches a screen', () => {
  assert.deepEqual(
    cleanFares({ a: 1800, b: 1250, c: 0, d: 50, e: 18.5, f: '1800', g: null, h: { cents: 1800 }, i: 100001, j: 100 }),
    { a: 1800, b: 1250, j: 100 },
  );
  for (const raw of [null, undefined, 'x', 7, [1800], true]) assert.deepEqual(cleanFares(raw), {});
});

test('a price reads the same as on the owner page', () => {
  assert.equal(rand(1800), 'R 18');
  assert.equal(rand(1850), 'R 18.50');
  assert.equal(rand(1805), 'R 18.05');
  assert.equal(rand(100000), 'R 1 000');
});

test('a taxi step: a price only when every line there has one; different prices read as from-to', () => {
  S.fares = { a: 1800, b: 1800, c: 2000 };
  assert.deepEqual(stepFare(['a']), { low: 1800, high: 1800 });
  assert.equal(fareWords(stepFare(['a', 'b'])), 'R 18');
  assert.equal(fareWords(stepFare(['a', 'c'])), 'R 18 to R 20');
  assert.equal(stepFare(['a', 'x']), null);
  assert.equal(stepFare([]), null);
  assert.equal(fareWords(null), PRICE_SOON);
  // a line called like an object's own keys is not a price
  assert.equal(stepFare(['constructor']), null);
  assert.equal(stepFare(['__proto__']), null);
});

test('the trip total: only when every taxi has one confirmed price', () => {
  S.fares = { a: 1800, b: 1250, c: 2000 };
  const ride = (/** @type {string} */ line, /** @type {string[]} */ lines = []) => ({ t: 'ride', line, lines });
  const walk = { t: 'walk' };
  const trip = (/** @type {any[]} */ legs) => /** @type {any} */ ({ legs });
  assert.equal(tripFare(trip([walk, ride('a'), walk, ride('b'), walk])), 3050);
  assert.equal(tripFare(trip([walk, ride('a'), walk, ride('x')])), null);
  assert.equal(tripFare(trip([ride('a', ['a', 'c']), ride('b')])), null); // the first taxi could cost R 18 or R 20
  assert.equal(tripFare(trip([walk])), null);
});
