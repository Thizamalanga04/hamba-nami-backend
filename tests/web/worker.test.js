// Run: npm test     Checks of the Cloudflare Worker's rules (worker/lines.js): what a published route may hold,
// the owner key, and the pause after too many wrong keys from one connection.
import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import {
  checkKey,
  clientId,
  isExpired,
  isLocked,
  LOCK_WINDOW_MS,
  MAX_WRONG_KEYS,
  nextFailState,
  validateLine,
} from '../../worker/lines.js';

// Cloudflare's runtime always has crypto; Node has it built in only from version 19 (the deploy gate may run on 18)
globalThis.crypto ??= /** @type {Crypto} */ (/** @type {unknown} */ (webcrypto));

const line = () => ({
  id: 'permit-montclair-to-cbd',
  name: 'Montclair \u2192 CBD',
  toward: 'Durban CBD',
  from: 'montclair',
  to: 'cbd',
  corridor: 'montclair-cbd',
  coords: [
    [30.961, -29.924],
    [30.97, -29.92],
    [30.98, -29.91],
  ],
  names: [0, 1, 1],
  roads: ['Kenyon Howden Road', 'South Coast Road'],
  nostop: [],
  via: ['South Coast Road'],
  replaces: ['montclair-cbd'],
  permit: { listed: ['Kenyon Howden Road'] },
});

test('a good line is kept, cleaned, and always marked as a permit route', () => {
  const checked = validateLine({ ...line(), status: 'confirmed', extra: 'dropped', holder: 'TEST PERSON' });
  assert.ok(checked.line, checked.error);
  assert.equal(checked.line.status, 'permit');
  assert.ok(!('extra' in checked.line) && !('holder' in checked.line));
  assert.ok(checked.line.length_m > 1000);
  assert.equal(checked.line.corridor, 'montclair-cbd');
  assert.match(checked.line.permit.published, /^\d{4}-\d{2}-\d{2}$/);
});

test('ID and phone numbers typed into any text field are cut out', () => {
  const checked = validateLine({
    ...line(),
    name: 'Montclair 7206125216081 \u2192 CBD 031 555 1234',
    roads: ['Kenyon Howden Road +27 82 555 1234', 'South Coast Road'],
  });
  const stored = JSON.stringify(checked.line);
  assert.doesNotMatch(stored, /7206125216081|555 1234/);
});

test('bad lines are refused with a plain reason', () => {
  const bad = [
    { ...line(), id: 'Bad Id!' },
    { ...line(), id: 12345 },
    {
      ...line(),
      coords: [
        [18.42, -33.92],
        [18.43, -33.93],
        [18.44, -33.94],
      ],
    }, // Cape Town: outside the area
    { ...line(), names: [0, 1] },
    { ...line(), names: [0, 5, 1] },
    { ...line(), nostop: [[2, 1]] },
    { ...line(), name: '' },
    null,
  ];
  for (const body of bad) {
    const checked = validateLine(body);
    assert.ok(checked.error && !checked.line, JSON.stringify(body && body.id));
  }
});

test('the owner key: switched off until set (12+ characters), right key only', async () => {
  assert.equal(await checkKey('Bearer anything', undefined), 'unset');
  assert.equal(await checkKey('Bearer short', 'short'), 'unset');
  assert.equal(await checkKey('Bearer a-long-owner-key', 'a-long-owner-key'), true);
  assert.equal(await checkKey('Bearer a-long-owner-kez', 'a-long-owner-key'), false);
  assert.equal(await checkKey(null, 'a-long-owner-key'), false);
  assert.equal(await checkKey('a-long-owner-key', 'a-long-owner-key'), false);
});

/** Count `times` wrong keys, starting at `start`, one second apart. */
function wrongKeys(times, start, record = undefined) {
  let current = record;
  for (let i = 0; i < times; i++) current = nextFailState(current, start + i * 1000);
  return current;
}

test('wrong keys: a connection is paused after 20 in an hour, not before', () => {
  const start = Date.UTC(2026, 0, 1, 8);
  assert.equal(isLocked(undefined, start), false);

  const almost = wrongKeys(MAX_WRONG_KEYS - 1, start);
  assert.deepEqual(almost, { since: start, count: MAX_WRONG_KEYS - 1 });
  assert.equal(isLocked(almost, start + 60_000), false);

  const paused = nextFailState(almost, start + 60_000);
  assert.equal(isLocked(paused, start + 60_000), true);
  assert.equal(isLocked(paused, start + LOCK_WINDOW_MS - 1), true);
});

test('wrong keys: the pause ends after the hour and counting starts again from one', () => {
  const start = Date.UTC(2026, 0, 1, 8);
  const paused = wrongKeys(MAX_WRONG_KEYS, start);
  const anHourLater = start + LOCK_WINDOW_MS;
  assert.equal(isExpired(paused, anHourLater), true);
  assert.equal(isLocked(paused, anHourLater), false);
  assert.deepEqual(nextFailState(paused, anHourLater), { since: anHourLater, count: 1 });
});

test('wrong keys: counting does not change the stored record', () => {
  const record = { since: 1000, count: 3 };
  const next = nextFailState(record, 2000);
  assert.deepEqual(record, { since: 1000, count: 3 });
  assert.deepEqual(next, { since: 1000, count: 4 });
});

test('connections are told apart by a hash, and the internet address itself is not kept', async () => {
  const phone = await clientId('196.25.1.10');
  const guesser = await clientId('41.13.200.7');
  assert.match(phone, /^[0-9a-f]{64}$/);
  assert.notEqual(phone, guesser);
  assert.equal(await clientId('196.25.1.10'), phone);
  // no address header (only in local tests): every such request shares one counter
  assert.equal(await clientId(null), await clientId('unknown'));
});
