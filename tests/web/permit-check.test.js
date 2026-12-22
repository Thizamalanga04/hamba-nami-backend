// Run: node --test tests/web/permit-check.test.js     The permit checks of the owner page's step 4 (web/js/permit-check.js),
// with a route drawn on the real road map (web/data/roads.json) the way the owner page draws it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { HONEST_NOTE, checkPermit, findExpiry, serverChecks } from '../../web/js/permit-check.js';
import { parse, roads } from '../../web/js/permit.js';

const readJSON = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const net = readJSON('../../web/data/network.json');
const R = roads(readJSON('../../web/data/roads.json'));
const stopAt = id => {
  const s = net.stops.find(x => x.id === id);
  return [s.lon, s.lat];
};

// made-up permit in the style of a KZN operating licence; the licence number and personal details must never show
const PERMIT = `KWAZULU-NATAL PROVINCIAL REGULATORY ENTITY
NATIONAL LAND TRANSPORT ACT 5 OF 2009
OPERATING LICENCE LKNKZN0146714
HOLDER: TEST PERSON   ID NO 7206125216081
MINIBUS 1 x 14 SEATED   VALID UNTIL: 31/03/2027
ROUTE 1
FROM (ORIGIN): MONTCLAIR TAXI RANK TO (DESTINATION): DURBAN CBD RANK
ROUTE: KENYON HOWDEN RD, SOUTH COAST RD, INKOSI ALBERT LUTHULI FWY. RETURN ON SAME ROUTE`;

const NOW = new Date(2026, 11, 22); // 22 December 2026, on the phone's own calendar

/** The permit read, its roads found and its route drawn, like steps 2 and 3 of the owner page. */
function drawnFrom(text, { from = stopAt('montclair'), to = stopAt('cbd') } = {}) {
  const parsed = parse(text);
  const route = parsed.routes[0];
  const items = R.findRoads(route.text);
  const usable = items.filter(item => item.names?.length || item.refs?.length);
  const line = R.route(from, to, usable);
  return {
    text: parsed.text,
    parsed: route,
    drawn: { from: { name: 'Montclair', p: from }, to: { name: 'Durban CBD', p: to }, items, route: line },
  };
}

const stateOf = (result, id) => result.checks.find(c => c.id === id).state;

test('a good permit with its route drawn passes every check and can be published', () => {
  const result = checkPermit({ ...drawnFrom(PERMIT), now: NOW });
  assert.deepEqual(
    result.checks.map(c => [c.id, c.state]),
    [
      ['document', 'pass'],
      ['valid', 'pass'],
      ['route', 'pass'],
      ['connected', 'pass'],
      ['area', 'pass'],
    ],
    JSON.stringify(result.checks, null, 1),
  );
  assert.equal(result.validUntil, '2027-03');
  assert.equal(result.canPublish, true);
  assert.deepEqual(serverChecks(result.checks), {
    document: 'pass',
    valid: 'pass',
    route: 'pass',
    connected: 'pass',
  });
});

test('document: two or more permit words pass, fewer only warn', () => {
  const { parsed, drawn } = drawnFrom(PERMIT);
  const one = checkPermit({ text: 'ROUTE: KENYON HOWDEN RD', parsed, drawn, now: NOW });
  assert.equal(stateOf(one, 'document'), 'warn');
  assert.match(one.checks[0].detail, /Only one word of a permit was found \(route\)/);
  const none = checkPermit({ text: 'a shopping list', parsed, drawn, now: NOW });
  assert.equal(stateOf(none, 'document'), 'warn');
  assert.equal(none.canPublish, true, 'a warning never blocks publishing');
  for (const text of ['OPERATING LICENSE ... ROUTE 1', 'PERMIT for a MINI-BUS', 'NATIONAL LAND TRANSPORT  permit']) {
    assert.equal(stateOf(checkPermit({ text, parsed, drawn, now: NOW }), 'document'), 'pass', text);
  }
});

test('valid: the expiry date is read in the ways permits write it', () => {
  const cases = {
    'VALID UNTIL 2027-03-31': { y: 2027, m: 3, d: 31 },
    'VALID TO 2027/03/31': { y: 2027, m: 3, d: 31 },
    'EXPIRY DATE: 31/03/2027': { y: 2027, m: 3, d: 31 },
    'EXPIRES 31-03-2027': { y: 2027, m: 3, d: 31 },
    'Expires on 31.03.2027': { y: 2027, m: 3, d: 31 },
    'DATE OF EXPIRY 31 March 2027': { y: 2027, m: 3, d: 31 },
    'VALID UNTIL 31 MAR 2027': { y: 2027, m: 3, d: 31 },
    'valid until 1-Sept-2027': { y: 2027, m: 9, d: 1 },
    'EXPIRY: March 31, 2027': { y: 2027, m: 3, d: 31 },
    // the date on the next line, under its label
    'VALID UNTIL:\n  31/03/2027': { y: 2027, m: 3, d: 31 },
  };
  for (const [text, date] of Object.entries(cases)) assert.deepEqual(findExpiry(text), date, text);
});

test('valid: no label, no real date, or a date after another label is not an expiry date', () => {
  for (const text of [
    'ISSUED 01/04/2022',
    'ROUTE 1 FROM MONTCLAIR',
    'VALID UNTIL 31/02/2027', // there is no 31 February
    'VALID UNTIL 2027-13-01',
    'EXPIRY DATE   ISSUED 01/04/2022',
    '',
  ]) {
    assert.equal(findExpiry(text), null, text);
  }
  // two expiry dates (a photo read twice, one misread): the earlier one counts
  assert.deepEqual(findExpiry('VALID UNTIL 31/03/2029\nVALID UNTIL 31/03/2027'), { y: 2027, m: 3, d: 31 });
});

test('valid: expired fails and blocks publishing, none found warns, the last day still counts', () => {
  const { parsed, drawn } = drawnFrom(PERMIT);
  const expired = checkPermit({ text: 'OPERATING LICENCE ROUTE VALID UNTIL 30/11/2026', parsed, drawn, now: NOW });
  assert.equal(stateOf(expired, 'valid'), 'fail');
  assert.match(expired.checks[1].detail, /expired on 30 November 2026/);
  assert.equal(expired.canPublish, false);
  assert.equal(expired.validUntil, '2026-11');

  const lastDay = checkPermit({ text: 'PERMIT ROUTE EXPIRES 22 DEC 2026', parsed, drawn, now: NOW });
  assert.equal(stateOf(lastDay, 'valid'), 'pass');
  assert.equal(lastDay.validUntil, '2026-12');

  const none = checkPermit({ text: 'OPERATING LICENCE ROUTE', parsed, drawn, now: NOW });
  assert.equal(stateOf(none, 'valid'), 'warn');
  assert.equal(none.validUntil, '');
  assert.equal(none.canPublish, true);
});

test('route: start, end and most listed roads on the map pass; half warn; fewer fail', () => {
  const { text, parsed, drawn } = drawnFrom(PERMIT);
  const known = drawn.items;
  assert.equal(known.length, 3);
  const unknown = name => ({ kind: 'road', key: name, label: name, names: [], refs: [], unknown: true });

  const half = { ...drawn, items: [...known.slice(0, 2), unknown('Nowhere Road'), unknown('Elsewhere Road')] };
  assert.equal(stateOf(checkPermit({ text, parsed, drawn: half, now: NOW }), 'route'), 'warn');

  const few = { ...drawn, items: [known[0], unknown('Nowhere Road'), unknown('Elsewhere Road')] };
  const fewResult = checkPermit({ text, parsed, drawn: few, now: NOW });
  assert.equal(stateOf(fewResult, 'route'), 'fail');
  assert.match(fewResult.checks[2].detail, /Only 1 of 3 roads from the permit are on the map/);
  assert.equal(fewResult.canPublish, false);

  const noRoads = { ...drawn, items: [] };
  assert.equal(stateOf(checkPermit({ text, parsed, drawn: noRoads, now: NOW }), 'route'), 'fail');

  const noEnd = { ...drawn, to: null };
  assert.equal(stateOf(checkPermit({ text, parsed, drawn: noEnd, now: NOW }), 'route'), 'fail');

  // the start and end were chosen on the map, not read from the permit: the owner is asked to look
  const endsNotRead = { ...parsed, from: '', to: '' };
  assert.equal(stateOf(checkPermit({ text, parsed: endsNotRead, drawn, now: NOW }), 'route'), 'warn');
});

test('connected: not drawn fails; a line that misses its ends or leaves the listed roads warns', () => {
  const { text, parsed, drawn } = drawnFrom(PERMIT);
  const notDrawn = checkPermit({ text, parsed, drawn: { ...drawn, route: null }, now: NOW });
  assert.equal(stateOf(notDrawn, 'connected'), 'fail');
  assert.equal(notDrawn.canPublish, false);
  const failed = checkPermit({ text, parsed, drawn: { ...drawn, route: { ok: false, error: 'x' } }, now: NOW });
  assert.equal(stateOf(failed, 'connected'), 'fail');

  // the end chosen 2 km away from where the line ends
  const farEnd = { ...drawn, to: { name: 'Durban CBD', p: [drawn.to.p[0] + 0.02, drawn.to.p[1]] } };
  const far = checkPermit({ text, parsed, drawn: farEnd, now: NOW });
  assert.equal(stateOf(far, 'connected'), 'warn');
  assert.match(far.checks[3].detail, /ends 1\.9 km from Durban CBD/);

  const offList = { ...drawn, route: { ...drawn.route, offList: drawn.route.length_m * 0.3 } };
  const off = checkPermit({ text, parsed, drawn: offList, now: NOW });
  assert.equal(stateOf(off, 'connected'), 'warn');
  assert.match(off.checks[3].detail, /on roads the permit does not list/);
});

test('area: a route that leaves the Hamba nami area fails', () => {
  const { text, parsed, drawn } = drawnFrom(PERMIT);
  const outside = { ...drawn, route: { ...drawn.route, coords: [...drawn.route.coords, [28.04, -26.2]] } };
  const result = checkPermit({ text, parsed, drawn: outside, now: NOW });
  assert.equal(stateOf(result, 'area'), 'fail');
  assert.equal(result.canPublish, false);
  // before drawing, the two ends are checked
  const ends = checkPermit({ text, parsed, drawn: { ...drawn, route: null }, now: NOW });
  assert.equal(stateOf(ends, 'area'), 'pass');
});

test('the words are honest: no claim of a register check, and no licence, ID or phone numbers or names', () => {
  assert.match(HONEST_NOTE, /cannot look a permit up in the government’s register/);
  assert.match(HONEST_NOTE, /check the original permit yourself/);
  const { text, parsed, drawn } = drawnFrom(PERMIT);
  // the raw permit text, before names and numbers are removed, still never shows in the checks
  for (const input of [text, PERMIT]) {
    const words = JSON.stringify(checkPermit({ text: input, parsed, drawn, now: NOW }));
    for (const secret of ['LKNKZN0146714', '0146714', '7206125216081', 'TEST PERSON']) {
      assert.ok(!words.includes(secret), `${secret} shows in the checks`);
    }
    assert.doesNotMatch(words, /\b(genuine|authentic|verified with|confirmed by the government|registered)\b/i);
  }
});
