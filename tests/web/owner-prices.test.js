// The owner page's price rules (web/js/owner/price-rules.js): reading a price typed in rand, and counting lines.
import test from 'node:test';
import assert from 'node:assert';
import {
  countStates,
  countsInWords,
  formatRand,
  matchesSearch,
  parseRand,
  priceState,
  randInput,
} from '../../web/js/owner/price-rules.js';

test('parseRand(): whole rand, rand and cents, the South African comma, an R in front', () => {
  assert.deepStrictEqual(parseRand('18'), { cents: 1800 });
  assert.deepStrictEqual(parseRand('18.50'), { cents: 1850 });
  assert.deepStrictEqual(parseRand('18.5'), { cents: 1850 });
  assert.deepStrictEqual(parseRand('18,50'), { cents: 1850 });
  assert.deepStrictEqual(parseRand(' R 18 '), { cents: 1800 });
  assert.deepStrictEqual(parseRand('r18.05'), { cents: 1805 });
  assert.deepStrictEqual(parseRand('R 1 000'), { cents: 100000 });
  assert.deepStrictEqual(parseRand(''), { cents: null });
  assert.deepStrictEqual(parseRand('   '), { cents: null });
});

test('parseRand(): refuses what is not a price, and prices outside R 1 to R 1 000', () => {
  // a space only splits thousands: '5 50' is a slip, not R 550
  for (const slip of ['5 50', '1 5', '18 50', '1 00']) assert.ok('error' in parseRand(slip), slip);
  // and it says what to type instead
  assert.deepStrictEqual(parseRand('5 50'), { error: 'Use a dot, not a space: 5.50.' });
  assert.deepStrictEqual(parseRand('18 5'), { error: 'Use a dot, not a space: 18.50.' });
  assert.deepEqual(parseRand('R 1 000'), { cents: 100000 });
  for (const typed of ['abc', '18.505', '-5', '1e3', '18.', '.5', '18 rand']) {
    assert.ok('error' in parseRand(typed), typed);
  }
  assert.match(/** @type {any} */ (parseRand('0.50')).error, /between R 1 and R 1 000/);
  assert.match(/** @type {any} */ (parseRand('1000.01')).error, /between R 1 and R 1 000/);
  assert.deepStrictEqual(parseRand('1'), { cents: 100 });
});

test('parseRand(): a number far over the limit is told the limit, not how to type a price', () => {
  const limit = { error: 'A taxi price is between R 1 and R 1 000.' };
  for (const typed of ['1000000', '1 000 000', 'R 1000000', '1001', '99999999999999999999', '1000000.50', '0']) {
    assert.deepStrictEqual(parseRand(typed), limit, typed);
  }
  assert.deepStrictEqual(parseRand('1000'), { cents: 100000 });
  assert.deepStrictEqual(parseRand('0001'), { cents: 100 });
});

test('randInput() puts a price back in the box as it is typed; formatRand() as riders read it', () => {
  assert.strictEqual(randInput(1800), '18');
  assert.strictEqual(randInput(1850), '18.50');
  assert.strictEqual(randInput(1805), '18.05');
  assert.strictEqual(randInput(null), '');
  assert.strictEqual(randInput(undefined), '');
  for (const cents of [100, 1800, 1850, 99999]) assert.deepStrictEqual(parseRand(randInput(cents)), { cents });
  assert.strictEqual(formatRand(1800), 'R 18');
  assert.strictEqual(formatRand(1850), 'R 18.50');
});

test('priceState() and the counts: confirmed, placeholder, or no price', () => {
  const fare = (line, cents, confirmed) => ({ line, cents, confirmed, association: '', note: '' });
  assert.strictEqual(priceState(undefined), 'none');
  assert.strictEqual(priceState(fare('a', null, false)), 'none');
  assert.strictEqual(priceState(fare('a', 1800, false)), 'placeholder');
  assert.strictEqual(priceState(fare('a', 1800, true)), 'confirmed');
  const fares = new Map([
    ['a', fare('a', 1800, true)],
    ['b', fare('b', 1500, false)],
    ['c', fare('c', null, false)],
    ['gone', fare('gone', 900, true)], // a price for a line not on the page is not counted
  ]);
  const counts = countStates(['a', 'b', 'c', 'd'], fares);
  assert.deepStrictEqual(counts, { confirmed: 1, placeholder: 1, none: 2 });
  assert.strictEqual(countsInWords(counts), '1 confirmed, 1 placeholder, 2 with no price');
  assert.strictEqual(
    countsInWords({ confirmed: 12, placeholder: 30, none: 80 }),
    '12 confirmed, 30 placeholders, 80 with no price',
  );
});

test('matchesSearch(): every word typed, in any of the line’s words, any case', () => {
  const words = ['Montclair → Durban CBD (Warwick ranks)', 'Durban CBD', 'South Coast Road'];
  assert.ok(matchesSearch(words, ''));
  assert.ok(matchesSearch(words, 'montclair'));
  assert.ok(matchesSearch(words, 'warwick  coast'));
  assert.ok(!matchesSearch(words, 'montclair chatsworth'));
});
