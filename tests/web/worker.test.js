// Run: npm test     Checks of the Cloudflare Worker's rules (worker/lines.js): what a published route may hold,
// the owner key, and the pause after too many wrong keys from one connection; and the same rules through the
// Worker's router (worker/router.js) as the owner page meets them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, webcrypto } from 'node:crypto';
import {
  checkKey,
  checkLine,
  clientId,
  isExpired,
  isLocked,
  LOCK_WINDOW_MS,
  MAX_WRONG_KEYS,
  nextFailState,
  permitRef,
  readPermitNumber,
  validateLine,
} from '../../worker/lines.js';
import { NOT_AN_ASSOCIATION, PERSON_IN_ASSOCIATION, associationProblem } from '../../web/js/permit-fields.js';
import { createWorld, OWNER_KEY } from './helpers/world.js';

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

/* ---------- v0.15: checked permits and ways riders confirmed ---------- */

const NOW = Date.UTC(2026, 11, 22, 8);
/** A permit number as the owner confirmed it (made up; the shape of a KZN operating licence). */
const NUMBER = 'LB 0457/2019-KZN';
/** The same number without spaces and marks: what the fingerprint is made of. */
const SQUEEZED = 'LB04572019KZN';
const checkedPermit = (extra = {}) => ({
  listed: ['Kenyon Howden Road'],
  checks: { document: 'pass', valid: 'pass', route: 'warn', connected: 'pass', holder: 'TEST PERSON' },
  seen: true,
  validUntil: '2026-12',
  number: NUMBER,
  region: { province: 'KZN', area: 'eThekwini' },
  association: 'Durban South Taxi Association',
  confirmed: { number: true, region: true, association: true },
  ...extra,
});
/** The permit fingerprint the contract defines, made here with Node's own HMAC to check the Worker's. */
const expectedRef = (/** @type {string} */ squeezed, key = OWNER_KEY) =>
  createHmac('sha256', key).update(`permit-number:${squeezed}`).digest('hex').slice(0, 16);

test('a checked permit becomes a verified line: the four checks, seen by the owner, not expired', async () => {
  const checked = await checkLine({ ...line(), status: 'verified', permit: checkedPermit() }, OWNER_KEY, NOW);
  assert.ok(checked.line, checked.error);
  assert.equal(checked.line.status, 'verified');
  assert.equal(checked.line.source, 'permit');
  assert.deepEqual(checked.line.permit, {
    listed: ['Kenyon Howden Road'],
    published: '2026-12-22',
    checks: { document: 'pass', valid: 'pass', route: 'warn', connected: 'pass' },
    seen: true,
    validUntil: '2026-12',
    ref: expectedRef(SQUEEZED),
    ending: '9KZN',
    region: { province: 'KZN', area: 'eThekwini' },
    association: 'Durban South Taxi Association',
  });
  assert.equal(
    (await checkLine({ ...line(), status: 'verified', permit: checkedPermit({ validUntil: '' }) }, OWNER_KEY, NOW))
      .error,
    undefined,
  );

  const refusals = [
    [{ validUntil: '2026-11' }, 'This permit has expired.'],
    [{ validUntil: 'soon' }, 'The month the permit is valid until could not be read.'],
    [{ seen: false }, 'Say that you saw the permit yourself.'],
    [
      { checks: { document: 'pass', valid: 'pass', route: 'fail', connected: 'pass' } },
      'A verified route needs the four permit checks.',
    ],
    [{ checks: undefined }, 'A verified route needs the four permit checks.'],
  ];
  for (const [change, error] of refusals) {
    const refused = await checkLine({ ...line(), status: 'verified', permit: checkedPermit(change) }, OWNER_KEY, NOW);
    assert.deepEqual([refused.error, refused.status], [error, 400]);
  }
});

/* ---------- v0.16: the permit checklist (number, region, taxi association) ---------- */

test('a permit number is written one way: the same permit however it was typed, refused when it cannot be one', () => {
  for (const typed of [
    'LB 0457/2019-KZN',
    ' lb  0457/2019-kzn ',
    'LB-0457.2019 KZN',
    'lb04572019kzn',
    'LB 0457/2019-KZN#',
  ]) {
    assert.deepEqual(readPermitNumber(typed), { squeezed: SQUEEZED }, typed);
  }
  const refusals = [
    [undefined, 'Type the permit number.'],
    [12345, 'Type the permit number.'],
    ['  ', 'Type the permit number.'],
    ['#@!', 'Type the permit number.'],
    ['A1', 'Check the permit number: it is too short.'],
    ['1'.repeat(41), 'Check the permit number: it is too long.'],
    ['ABC/DEF', 'Check the permit number: it has no digits.'],
  ];
  for (const [typed, error] of refusals) assert.deepEqual(readPermitNumber(typed), { error }, String(typed));
});

test('an ID or phone number is refused as a permit number (its last 4 characters would be kept)', () => {
  const personal = { error: 'Check the permit number: that looks like an ID or phone number.' };
  // the whole number is an ID or phone number, or it holds 13 digits in one piece
  for (const typed of [
    '7206125216081',
    '720612 5216 081',
    'KZN 7206125216081',
    'LKN0146714 7206125216081',
    '082 555 1234',
    '082.555.1234',
    '031/555-1234',
    '(031) 555-1234',
    '+27 82 555 1234',
    '27825551234',
  ]) {
    assert.deepEqual(readPermitNumber(typed), personal, typed);
  }
  // real permit numbers put a year and a number side by side: never turned away (owner decision v0.16, the number
  // itself is never stored)
  const permits = [
    ['OL 0457/2019/01', 'OL0457201901'],
    ['GP-2021-118842', 'GP2021118842'],
    ['KZN 2019 04567', 'KZN201904567'],
    ['KZN/OL/2019/04567', 'KZNOL201904567'],
    ['LKNKZN0146714', 'LKNKZN0146714'],
  ];
  for (const [typed, squeezed] of permits) assert.deepEqual(readPermitNumber(typed), { squeezed }, typed);
});

test('the permit fingerprint: HMAC-SHA-256 with the owner key, 16 hex characters, one per permit and per key', async () => {
  const ref = await permitRef(OWNER_KEY, SQUEEZED);
  assert.equal(ref, expectedRef(SQUEEZED));
  assert.match(ref, /^[0-9a-f]{16}$/);
  assert.notEqual(await permitRef(OWNER_KEY, 'LB04572019KZM'), ref);
  assert.notEqual(await permitRef('another-owner-key', SQUEEZED), ref);
});

test('a verified line needs the three permit checks, each refused in plain words; the number is never kept', async () => {
  const verified = (/** @type {object} */ change) => ({
    ...line(),
    status: 'verified',
    permit: checkedPermit(change),
  });
  const refusals = [
    [{ number: undefined }, 'Type the permit number.'],
    [{ number: 'NO DIGITS' }, 'Check the permit number: it has no digits.'],
    [{ region: undefined }, 'Choose the province.'],
    [{ region: { province: 'XX', area: 'eThekwini' } }, 'Choose the province.'],
    [{ region: { province: 'kzn' } }, 'Choose the province.'],
    [{ association: undefined }, 'Type the taxi association.'],
    [{ association: ' x ' }, 'Type the taxi association.'],
    [{ association: '0821234567' }, 'Type the taxi association.'],
    // an organisation's name, never a person's: it is shown to riders
    [{ association: 'Umlazi' }, NOT_AN_ASSOCIATION],
    [{ association: 'S Zulu' }, NOT_AN_ASSOCIATION],
    [{ association: 'Operator: S Zulu, Umlazi Taxi Association' }, PERSON_IN_ASSOCIATION],
    [{ association: 'Umlazi Taxi Association, holder S Zulu' }, PERSON_IN_ASSOCIATION],
    [{ association: "Umlazi Taxi Association (owner's name S Zulu)" }, PERSON_IN_ASSOCIATION],
    [{ number: 'LB 7206125216081' }, 'Check the permit number: that looks like an ID or phone number.'],
    [{ number: '+27 82 555 1234' }, 'Check the permit number: that looks like an ID or phone number.'],
    [{ confirmed: undefined }, 'Tick the three permit checks.'],
    [{ confirmed: { number: true, region: true } }, 'Tick the three permit checks.'],
    [{ confirmed: { number: true, region: 'yes', association: true } }, 'Tick the three permit checks.'],
  ];
  for (const [change, error] of refusals) {
    const refused = await checkLine(verified(change), OWNER_KEY, NOW);
    assert.deepEqual([refused.error, refused.status], [error, 400], JSON.stringify(change));
  }
  // without the owner key there is no fingerprint, so nothing verified is published
  assert.deepEqual(await checkLine(verified({}), undefined, NOW), { error: 'Set the owner key first.', status: 503 });
  assert.equal(validateLine(verified({}), NOW).error, 'Set the owner key first.');

  // what is kept: the area and association cleaned like all owner text, no area or association is fine as ''
  const cleaned = await checkLine(
    verified({
      region: { province: 'WC', area: ' Cape  Town <b> 0821234567 ' + 'x'.repeat(60) },
      association: '  Rank <Taxi>   Association  ' + 'y'.repeat(100),
    }),
    OWNER_KEY,
    NOW,
  );
  assert.ok(cleaned.line, cleaned.error);
  assert.equal(cleaned.line.permit.region.province, 'WC');
  assert.equal(cleaned.line.permit.region.area, ('Cape Town b ' + 'x'.repeat(60)).slice(0, 40));
  assert.equal(cleaned.line.permit.association.length, 80);
  assert.match(cleaned.line.permit.association, /^Rank Taxi Association y+$/);
  for (const association of [
    'Pinetown T.O.A.',
    'Durban Taxi Forum',
    'Montclair & District Taxi Owners Association',
    // the national bodies
    'SANTACO',
    'NTA',
    'National Taxi Alliance',
  ]) {
    const kept = await checkLine(verified({ association }), OWNER_KEY, NOW);
    assert.equal(kept.line?.permit.association, association, kept.error);
  }
  // a Gauteng permit number (a year and a number): kept as its fingerprint and last 4 characters only
  const gauteng = await checkLine(verified({ number: 'GP-2021-118842' }), OWNER_KEY, NOW);
  assert.equal(gauteng.line?.permit.ending, '8842', gauteng.error);
  assert.equal(gauteng.line?.permit.ref, expectedRef('GP2021118842'));
  assert.doesNotMatch(JSON.stringify(gauteng.line), /118842|GP-2021/);
  const noArea = await checkLine(verified({ region: { province: 'KZN' } }), OWNER_KEY, NOW);
  assert.deepEqual(noArea.line?.permit.region, { province: 'KZN', area: '' });
  assert.doesNotMatch(JSON.stringify(cleaned.line), /LB 0457|0457\/2019|LB04572019/);

  // an unverified permit line stays as it was: none of the checklist is kept, not even when it is sent
  const plain = await checkLine({ ...line(), permit: checkedPermit() }, OWNER_KEY, NOW);
  assert.deepEqual(plain.line?.permit, { listed: ['Kenyon Howden Road'], published: '2026-12-22' });
});

test('a way riders confirmed is published as confirmed, without a permit', () => {
  const body = { ...line(), status: 'confirmed', source: 'riders', permit: undefined };
  const checked = validateLine(body, NOW);
  assert.ok(checked.line, checked.error);
  assert.deepEqual(
    [checked.line.status, checked.line.source, 'permit' in checked.line],
    ['confirmed', 'riders', false],
  );
  assert.equal(
    validateLine({ ...body, permit: { listed: [] } }, NOW).error,
    'A route riders confirmed is published without a permit.',
  );
});

/* ---------- through the router ---------- */

test('privacy: the permit number never reaches storage, a log or any answer; riders never get its fingerprint', async () => {
  const world = createWorld();
  /** @type {unknown[][]} */
  const logged = [];
  const saved = { log: console.log, info: console.info, warn: console.warn, error: console.error };
  for (const name of /** @type {const} */ (['log', 'info', 'warn', 'error'])) {
    console[name] = (...args) => logged.push(args);
  }
  /** @type {string[]} everything the server answered */
  const answers = [];
  const send = async (/** @type {string} */ method, /** @type {string} */ path, body = undefined) => {
    const answer = await world.send(method, path, { body, headers: world.ownerHeaders, origin: null });
    answers.push(JSON.stringify(answer.body));
    return answer;
  };
  try {
    const verified = { ...line(), status: 'verified', permit: checkedPermit({ validUntil: '2027-06' }) };
    const published = await send('POST', '/api/lines', verified);
    assert.equal(published.status, 200, published.body.error);
    // a refused publish and a broken body do not echo the number either
    await send('POST', '/api/lines', { ...verified, permit: checkedPermit({ association: '' }) });
    await send('POST', '/api/owner/permit-match', { number: NUMBER });
    await send('POST', '/api/owner/permit-match', { number: `${NUMBER}`.replace(/\d/g, '') });

    const riders = await world.send('GET', '/api/lines');
    answers.push(JSON.stringify(riders.body));
    const [publicLine] = riders.body.lines;
    assert.deepEqual(Object.keys(publicLine.permit).sort(), [
      'association',
      'checks',
      'listed',
      'published',
      'region',
      'seen',
      'validUntil',
    ]);
    assert.doesNotMatch(JSON.stringify(riders.body), /"ref"|"ending"|9KZN/);
    assert.ok(!JSON.stringify(riders.body).includes(expectedRef(SQUEEZED)));

    // the owner gets the fingerprint and the last 4 characters, never the number
    const owner = await send('GET', '/api/owner/lines');
    assert.deepEqual(
      [owner.body.lines[0].permit.ref, owner.body.lines[0].permit.ending],
      [expectedRef(SQUEEZED), '9KZN'],
    );
    assert.equal(owner.headers.get('Cache-Control'), 'no-store');

    const stored = JSON.stringify([...(await world.storage.list()).entries()]);
    for (const text of [stored, ...answers, JSON.stringify(logged)]) {
      for (const secret of [NUMBER, SQUEEZED, '0457/2019', '04572019']) {
        assert.ok(!text.includes(secret), `${secret} found in ${text.slice(0, 200)}`);
      }
    }
    assert.deepEqual(logged, []);
  } finally {
    Object.assign(console, saved);
  }
});

test('through the router: a person in the association or an ID in the number is refused and never kept', async () => {
  const world = createWorld();
  const send = (/** @type {string} */ path, /** @type {object} */ body) =>
    world.send('POST', path, { body, headers: world.ownerHeaders, origin: null });
  const verified = (/** @type {object} */ change) => ({ ...line(), status: 'verified', permit: checkedPermit(change) });

  const named = await send('/api/lines', verified({ association: 'Owner: Sipho Zulu, Umlazi Taxi Association' }));
  assert.deepEqual([named.status, named.body], [400, { error: PERSON_IN_ASSOCIATION }]);
  const notOne = await send('/api/lines', verified({ association: 'Sipho Zulu' }));
  assert.deepEqual([notOne.status, notOne.body], [400, { error: NOT_AN_ASSOCIATION }]);
  // the page's typographic apostrophe in the server's words too
  assert.equal(
    notOne.body.error,
    'Type the taxi association’s name as the permit says it (it says Association, Taxi or Forum).',
  );
  assert.equal(named.body.error, 'Type only the taxi association’s name: no person’s name or number.');
  const phone = { error: 'Check the permit number: that looks like an ID or phone number.' };
  const withId = await send('/api/lines', verified({ number: 'LKN0146714 7206125216081' }));
  assert.deepEqual([withId.status, withId.body], [400, phone]);
  const match = await send('/api/owner/permit-match', { number: '082 555 1234' });
  assert.deepEqual([match.status, match.body], [400, phone]);

  const stored = JSON.stringify([...(await world.storage.list()).entries()]);
  assert.doesNotMatch(stored, /Sipho|Zulu|7206125216081|6081/);
  assert.equal((await world.send('GET', '/api/lines')).body.lines.length, 0);
});

test('the owner key over the internet: publish and take down without a session or Origin, as before', async () => {
  const world = createWorld();
  const send = (/** @type {string} */ method, /** @type {string} */ path, body = undefined) =>
    world.send(method, path, { body, headers: world.ownerHeaders, origin: null });
  const published = await send('POST', '/api/lines', line());
  assert.equal(published.status, 200, published.body.error);
  assert.match(published.cookies.join(), /^hn_owner=\d+\.[0-9a-f]{64}; Path=\/api\/;/);
  const listed = await world.send('GET', '/api/lines');
  assert.deepEqual(
    listed.body.lines.map((/** @type {any} */ l) => [l.id, l.status, l.source]),
    [['permit-montclair-to-cbd', 'permit', 'permit']],
  );
  assert.equal((await send('POST', '/api/lines', { ...line(), coords: [] })).status, 400);
  assert.equal(
    (await world.send('POST', '/api/lines', { raw: '{', headers: world.ownerHeaders, origin: null })).status,
    400,
  );
  assert.deepEqual((await send('DELETE', '/api/lines/permit-montclair-to-cbd')).body, { ok: true });
  assert.deepEqual((await world.send('GET', '/api/lines')).body.lines, []);
});

test('wrong keys over the internet: one connection is paused after 20; everyone after 100, except a phone with the note', async () => {
  const world = createWorld();
  const tryKey = (/** @type {string} */ ip, key = 'not-the-owner-key', cookie = '') =>
    world.send('GET', '/api/owner', { ip, cookie, headers: { Authorization: `Bearer ${key}` }, origin: null });

  const right = await tryKey('41.0.0.1', world.ownerHeaders.Authorization.slice(7));
  const note = right.cookies[0].split(';')[0];
  for (let i = 0; i < MAX_WRONG_KEYS; i++) assert.equal((await tryKey('41.0.0.2')).status, 401);
  const paused = await tryKey('41.0.0.2', world.ownerHeaders.Authorization.slice(7));
  assert.deepEqual(
    [paused.status, paused.body.error],
    [429, 'Too many wrong owner keys from this connection. Try again in an hour.'],
  );

  for (let ip = 3; ip <= 6; ip++) for (let i = 0; i < MAX_WRONG_KEYS; i++) await tryKey(`41.0.0.${ip}`);
  const stranger = await tryKey('41.0.0.9', world.ownerHeaders.Authorization.slice(7));
  assert.equal(stranger.status, 429);
  const owner = await tryKey('41.0.0.10', world.ownerHeaders.Authorization.slice(7), note);
  assert.deepEqual(owner.body, { ok: true, via: 'key' });

  world.clock.now += LOCK_WINDOW_MS;
  await world.tidy();
  assert.deepEqual(world.storage.keys('fail:'), []);
  assert.equal((await tryKey('41.0.0.2', world.ownerHeaders.Authorization.slice(7))).status, 200);
});

test('/config.js answers empty settings; other files are left to Cloudflare', async () => {
  const world = createWorld();
  const config = await world.send('GET', '/config.js');
  assert.match(config.body, /self\.HAMBA_CONFIG = self\.HAMBA_CONFIG \|\| \{\};/);
  assert.equal(config.headers.get('Content-Type'), 'text/javascript; charset=utf-8');
  assert.equal((await world.send('GET', '/owner.html')).body, 'asset');
});

test('the server refuses the same holder labels as the page: ISSUED TO, LICENSEE, OPERATOR or NAME with a name', async () => {
  const verified = (/** @type {object} */ change) => ({ ...line(), status: 'verified', permit: checkedPermit(change) });
  // the same rule as the page (permit-fields.js associationProblem, which uses permit.js redact)
  for (const association of [
    'Issued to Thandeka Zulu, Umlazi Taxi Association',
    'Granted to: T Zulu Umlazi Taxi Association',
    'Licensee T Zulu, Umlazi Taxi Association',
    'Umlazi Taxi Association, operator Thandeka Zulu',
    'Umlazi Taxi Association name Thandeka Zulu',
    'Registered owner T Zulu Taxi Association',
  ]) {
    const refused = await checkLine(verified({ association }), OWNER_KEY, NOW);
    assert.deepEqual([refused.error, refused.status], [PERSON_IN_ASSOCIATION, 400], association);
    assert.equal(associationProblem(association), PERSON_IN_ASSOCIATION, association);
  }
  // an association's own name with Owner or Operator in it is kept
  for (const association of [
    'Umlazi Taxi Operator Association',
    'Owner Operators Association',
    'Durban Taxi Owner Forum',
    'Taxi Owner and Operator Association',
  ]) {
    const kept = await checkLine(verified({ association }), OWNER_KEY, NOW);
    assert.equal(kept.line?.permit.association, association, kept.error);
    assert.equal(associationProblem(association), '', association);
  }
});
