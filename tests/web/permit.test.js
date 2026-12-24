// Run: node --test tests/web     (uses the real web/data/roads.json and web/data/network.json)
import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import {
  parse,
  redact,
  placeQuery,
  roads,
  toLine,
  nearestStop,
  slug,
  keyOf,
  dist,
  lineId,
  isPlaceholderName,
  MAP_POINT_NAMES,
  routeHashOf,
  pointsAlong,
} from '../../web/js/permit.js';
import { prepare, plan, withPublished } from '../../web/js/planner.js';
import { validateLine } from '../../worker/lines.js';

const readJSON = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const net = readJSON('../../web/data/network.json');
const R = roads(readJSON('../../web/data/roads.json'));
const stop = id => {
  const s = net.stops.find(x => x.id === id);
  return [s.lon, s.lat];
};

// made-up permit in the style of KZN operating licences, with made-up personal data that must never survive
const PERMIT = `OPERATING LICENCE LKNKZN0146714
HOLDER: TEST PERSON   ID NO 7206125216081
TEL 031 555 1234   Cell +27 82 555 1234
MONTCLAIR TAXI ASSOCIATION   1 x 14 SEATED   VALID TO 2027/03/31
ROUTE 1
FROM (ORIGIN): MONTCLAIR TAXI RANK TO (DESTINATION): DURBAN CBD RANK (KPX0052)
ROUTE: KENYON HOWDEN RD, SOUTH COAST RD, INKOSI ALBERT LUTHULI FWY, D1620 VIA WOODHAVEN. RETURN ON SAME ROUTE
ROUTE 2
FROM YELLOWWOOD PARK RANK TO MONTCLAIR RANK AND RETURN`;

test('names, ID numbers and phone numbers are removed before anything else', () => {
  const p = parse(PERMIT);
  const all = JSON.stringify(p);
  for (const secret of ['7206125216081', '555 1234', '555 1234', 'TEST PERSON', '82 555']) {
    assert.ok(!all.includes(secret), secret + ' leaked');
  }
  assert.ok(!redact('my id 8001015009087 ok').includes('8001015009087'));
});

test('other ways permits write names, ID numbers and phone numbers are removed too', () => {
  // the example from the review: all three lines used to stay in the text box
  const review = redact('OPERATOR: SIPHO DLAMINI\nIDENTITY NUMBER: 720612 5216 081\nFull names: Thandi Mkhize');
  for (const secret of ['SIPHO', 'DLAMINI', '720612', '5216', 'Thandi', 'Mkhize']) {
    assert.ok(!review.includes(secret), `${secret} leaked: ${review}`);
  }
  const cases = {
    'NAME OF OPERATOR: SIPHO DLAMINI': 'SIPHO',
    "OPERATOR'S NAME: SIPHO DLAMINI": 'SIPHO',
    'Operator: Sipho Dlamini': 'Sipho',
    'NAMES: SIPHO DLAMINI': 'SIPHO',
    'Surname: Dlamini   Initials: S': 'Dlamini',
    'SIPHO DLAMINI (HOLDER)': 'SIPHO',
    'I.D. NO. 720612 5216 081': '720612',
    'ID: 7206125216081': '7206125216081',
    'Identity no 720612-5216-081': '5216',
    'reg 7206125216081 and 720612 5216 081 and 720612-5216-081': '5216',
    'CELL: 082 555 1234': '555',
    'call 082 555 1234 or 082-555-1234': '555',
    'whatsapp +27 82 555 1234': '555',
    'whatsapp +27825551234': '825551234',
    'office (031) 555-1234': '555',
    'E-MAIL: test@example.co.za': 'example',
  };
  for (const [text, secret] of Object.entries(cases)) {
    assert.ok(!redact(text).includes(secret), `${secret} leaked from "${text}": ${redact(text)}`);
  }
  // a label on its own line: the detail on the next line goes too
  const twoLines = redact('Full names:\nThandi Mkhize\nROUTE 1\nFROM MONTCLAIR RANK TO DURBAN CBD RANK');
  assert.ok(!twoLines.includes('Thandi'), twoLines);
  assert.match(twoLines, /ROUTE 1\nFROM MONTCLAIR RANK TO DURBAN CBD RANK$/);
  // cleaning twice changes nothing (the text box is cleaned again on every Find the roads)
  assert.strictEqual(redact(redact(PERMIT)), redact(PERMIT));
});

test('removing personal details never eats road names, road numbers or the route', () => {
  const route = [
    'ROUTE 1',
    'FROM (ORIGIN): MONTCLAIR TAXI RANK TO (DESTINATION): DURBAN CBD RANK (KPX0052)',
    'ROUTE: KENYON HOWDEN RD, MAHATMA GANDHI RD, INKOSI ALBERT LUTHULI FWY, D1620, R102, N2, M4 VIA WOODHAVEN',
    'Via Mahatma Gandhi Road and Inkosi Albert Luthuli Freeway, return on same route',
    'ROAD NAMES: SOLOMON MAHLANGU DR, ANTON LEMBEDE STREET',
    'OPERATING LICENCE LKNKZN0146714   1 x 14 SEATED   VALID TO 2027/03/31',
  ].join('\n');
  assert.strictEqual(redact(route), route);
  // a name and the route on the same line: the name goes, the route stays
  const mixed = redact('OPERATOR: SIPHO DLAMINI ROUTE: MAHATMA GANDHI RD, INKOSI ALBERT LUTHULI FWY');
  assert.ok(!mixed.includes('SIPHO'), mixed);
  assert.match(mixed, /ROUTE: MAHATMA GANDHI RD, INKOSI ALBERT LUTHULI FWY$/);
  assert.match(redact('ROUTE 1   HOLDER: SIPHO DLAMINI'), /^ROUTE 1 +\[name removed\]$/);
  // and the roads are still found after cleaning
  const found = R.findRoads(parse(redact(route)).routes[0].text).map(x => x.label);
  for (const road of ['Kenyon Howden Road', 'Inkosi Albert Luthuli Freeway']) assert.ok(found.includes(road), road);
});

test('a permit with two routes: start, end, places passed, road numbers and "and return"', () => {
  const { routes } = parse(PERMIT);
  assert.strictEqual(routes.length, 2);
  assert.match(routes[0].from, /^MONTCLAIR/);
  assert.match(routes[0].to, /DURBAN CBD/);
  assert.deepStrictEqual(routes[0].via, ['WOODHAVEN']);
  assert.ok(routes[0].codes.includes('D1620'));
  assert.ok(routes[0].andBack && routes[1].andBack);
  assert.match(routes[1].from, /^YELLOWWOOD/);
  assert.strictEqual(placeQuery('MONTCLAIR TAXI RANK (KPX0052)'), 'MONTCLAIR');
});

test('road names are found in the order written, whatever the abbreviation; misspellings are flagged with a guess', () => {
  const found = R.findRoads(parse(PERMIT).routes[0].text).map(x => x.label);
  assert.deepStrictEqual(found, ['Kenyon Howden Road', 'South Coast Road', 'Inkosi Albert Luthuli Freeway']);
  const typo = R.findRoads('via Kenyon H0wden Rd. and Nowhere New Street');
  assert.ok(typo[0].unknown && typo[0].guess && typo[0].guess.label === 'Kenyon Howden Road');
  assert.ok(typo[1].unknown && typo[1].names.length === 0);
  assert.strictEqual(R.suggest('south coast', 1)[0].label, 'South Coast Road');
});

test('the drawn route follows the permit roads in order, on real roads, and obeys one-way streets', () => {
  const items = ['Kenyon Howden Road', 'South Coast Road', 'Inkosi Albert Luthuli Freeway'].map(R.lookup);
  const r = R.route(stop('montclair'), stop('cbd'), items);
  assert.ok(r.ok, r.error);
  assert.deepStrictEqual(r.via.slice(0, 3), [
    'Kenyon Howden Road',
    'South Coast Road',
    'Inkosi Albert Luthuli Freeway',
  ]);
  assert.ok(
    r.perItem.every(m => m > 100),
    'a listed road was skipped: ' + r.perItem,
  );
  assert.ok(r.length_m > 8000 && r.length_m < 16000, String(r.length_m));
  for (let i = 1; i < r.coords.length; i++) assert.ok(dist(r.coords[i - 1], r.coords[i]) < 1500, 'jump at ' + i);
  assert.strictEqual(r.names.length, r.coords.length);
  assert.ok(r.nostop.length >= 1, 'the freeway stretch should be marked: no getting on or off there');
  const back = R.route(stop('cbd'), stop('montclair'), items.slice().reverse());
  assert.ok(back.ok, back.error);
  assert.notDeepStrictEqual(back.coords.slice().reverse(), r.coords); // one-way streets in town make the way back differ
});

test('a road list in an impossible order says where it breaks instead of guessing', () => {
  const r = R.route(stop('montclair'), stop('cbd'), [
    R.lookup('South Coast Road'),
    { kind: 'road', key: 'X', label: 'Nowhere Road', names: [], refs: [] },
  ]);
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /Nowhere Road/);
});

test('a published permit route replaces the estimated line and riders can plan with it', () => {
  const items = ['Kenyon Howden Road', 'South Coast Road', 'Inkosi Albert Luthuli Freeway'].map(R.lookup);
  const r = R.route(stop('montclair'), stop('cbd'), items);
  const line = toLine(r, {
    fromName: 'Montclair',
    toName: 'Durban CBD',
    from: 'montclair',
    to: 'cbd',
    corridor: 'montclair-cbd',
    replaces: ['montclair-cbd'],
    listed: items.map(x => x.label),
  });
  assert.strictEqual(line.status, 'permit');
  const merged = withPublished(net, [line]);
  assert.ok(!merged.lines.some(l => l.id === 'montclair-cbd'));
  assert.ok(merged.lines.some(l => l.id === line.id));
  assert.strictEqual(merged.lines.length, net.lines.length);
  const G = prepare(merged);
  const opts = plan(G, stop('montclair'), stop('cbd'), 'change');
  assert.ok(opts.length >= 1);
  assert.ok(
    opts.some(o => o.legs.some(l => l.t === 'ride' && l.permit)),
    'the permit route is not offered',
  );
  // a broken line is ignored, not fatal: the riders' network stays as it was
  assert.deepStrictEqual(
    withPublished(net, [{ id: 'broken' }]).lines.map(l => l.id),
    net.lines.map(l => l.id),
  );
});

test('a route from the owner page starts and ends at the nearest known stop, or at none', () => {
  assert.strictEqual(nearestStop(stop('montclair'), net.stops), 'montclair');
  assert.strictEqual(nearestStop([28.04, -26.2], net.stops), null);
  assert.strictEqual(slug('Durban CBD (Warwick)'), 'durban-cbd-warwick');
  assert.strictEqual(keyOf('Kenyon Howden Rd.'), 'KENYON HOWDEN ROAD');
  const items = ['Kenyon Howden Road', 'South Coast Road'].map(R.lookup);
  const r = R.route(stop('montclair'), stop('cbd'), items);
  const line = toLine(r, { fromName: 'Somewhere', toName: 'Durban CBD', from: null, to: 'cbd' });
  assert.strictEqual(line.from, null);
  assert.match(line.id, /^permit-somewhere-to-durban-cbd-[a-z0-9]{6}$/);
  const merged = withPublished(net, [line]).lines.find(l => l.id === line.id);
  assert.strictEqual(merged.fromName, 'Somewhere');
  assert.strictEqual(merged.toName, net.stops.find(s => s.id === 'cbd').name);
});

test('every published route gets its own id, the server accepts it, and the same route keeps its id', () => {
  const items = ['Kenyon Howden Road', 'South Coast Road'].map(R.lookup);
  const r = R.route(stop('montclair'), stop('cbd'), items);
  const route1 = ['Kenyon Howden Road', 'South Coast Road', 'Inkosi Albert Luthuli Freeway'];
  const route2 = ['Kenyon Howden Road', 'Bluff Road', 'Inkosi Albert Luthuli Freeway'];
  // Route 1 and Route 2 of a permit between the same ranks no longer overwrite each other
  assert.notStrictEqual(lineId('Montclair', 'Durban CBD', route1), lineId('Montclair', 'Durban CBD', route2));
  // two routes drawn between different map points with the same roads do not either
  assert.notStrictEqual(lineId('Montclair', 'Durban CBD', ['30.961,-29.924']), lineId('Montclair', 'Durban CBD'));
  // publishing the same route again keeps its id, so it replaces the old copy instead of adding a second one
  assert.strictEqual(lineId('Montclair', 'Durban CBD', route1), lineId('Montclair', 'Durban CBD', [...route1]));
  assert.strictEqual(lineId('Montclair', 'Durban CBD', route1), lineId('MONTCLAIR', 'Durban CBD', route1));
  // the way back is a line of its own
  assert.notStrictEqual(lineId('Montclair', 'Durban CBD', route1), lineId('Durban CBD', 'Montclair', route1));
  // long names still give an id the server takes (worker/lines.js: at most 80 characters)
  const long = 'Durban CBD (Warwick ranks), Berea Road side, upper deck';
  for (const [from, to] of [
    [long, long],
    ['Montclair', 'Durban CBD'],
    ['Ümlazi Mega City', '!!!'],
  ]) {
    const line = toLine(r, { fromName: from, toName: to, path: route1, listed: route1 });
    assert.ok(line.id.length <= 80, line.id);
    assert.ok(/^[a-z0-9][a-z0-9-]{2,79}$/.test(line.id), line.id);
    const checked = validateLine(line);
    assert.ok(!checked.error, checked.error);
    assert.strictEqual(checked.line.id, line.id);
  }
});

test('a way back along the same roads never takes the id of the route there, and a new sign keeps the route recognisable', () => {
  const road = ['Kenyon Howden Road'].map(R.lookup);
  const there = R.route(stop('montclair'), stop('cbd'), road);
  const back = R.route(stop('cbd'), stop('montclair'), road);
  assert.ok(there.ok && back.ok);
  // the same name at both ends and a road list that reads the same both ways (the reviewer's case)
  const same = { fromName: 'Bellair', toName: 'Bellair', path: ['Kenyon Howden Road'] };
  assert.notStrictEqual(toLine(there, same).id, toLine(back, same).id);
  // the sign corrected and the route published again: a new id, but the same route part, so the old copy is found
  const first = toLine(there, {
    fromName: 'Montclair',
    toName: 'Durban CBD (Warwick ranks)',
    path: ['Kenyon Howden Road'],
  });
  const again = toLine(there, { fromName: 'Montclair', toName: 'Durban CBD', path: ['Kenyon Howden Road'] });
  assert.notStrictEqual(first.id, again.id);
  assert.ok(routeHashOf(first.id));
  assert.strictEqual(routeHashOf(first.id), routeHashOf(again.id));
  assert.notStrictEqual(routeHashOf(toLine(back, same).id), routeHashOf(first.id));
  // ids from before (v0.13) have no route part
  assert.strictEqual(routeHashOf('permit-montclair-to-cbd'), '');
});

test('stand-in names for points chosen on the map are never fit for a taxi sign', () => {
  assert.ok(isPlaceholderName(MAP_POINT_NAMES.from));
  assert.ok(isPlaceholderName(MAP_POINT_NAMES.to));
  assert.ok(isPlaceholderName('End (map point)'));
  assert.ok(isPlaceholderName('  '));
  assert.ok(isPlaceholderName(''));
  assert.ok(isPlaceholderName(null));
  assert.ok(isPlaceholderName('End'));
  assert.ok(!isPlaceholderName('Durban CBD (Warwick ranks)'));
  assert.ok(!isPlaceholderName('Montclair'));
  assert.ok(!isPlaceholderName('Endeavour Street'));
});

test('a way riders rode becomes map points about every 400 m, never more than the most allowed', () => {
  // a straight way east, a point every 50 m for 5 km
  const way = Array.from({ length: 101 }, (_, i) => [30.95 + (i * 50) / 96500, -29.9]);
  const { from, to, points } = pointsAlong(way);
  assert.deepStrictEqual(from, way[0]);
  assert.deepStrictEqual(to, way[100]);
  assert.ok(points.length >= 10 && points.length <= 12, `${points.length} points`);
  const gaps = [from, ...points, to].slice(1).map((p, i) => dist([from, ...points][i], p));
  assert.ok(
    gaps.every(g => g >= 200 && g <= 650),
    gaps.join(', '),
  );
  // the points are recorded positions, never made up in between
  assert.ok(points.every(p => way.some(w => w[0] === p[0] && w[1] === p[1])));
  // a long way: further apart, so there are never more than `max`
  assert.ok(pointsAlong(way, { every: 100, max: 8 }).points.length <= 8);
  assert.strictEqual(pointsAlong([[30.95, -29.9]]), null);
  assert.strictEqual(pointsAlong(null), null);
});

test('a route through a rider’s points follows the way they rode, on both sides of a dual road, with no warnings', () => {
  // each estimated line stands in for a ride, recorded with GPS wobble of up to about 25 m either way
  let seed = 7;
  const wobble = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647 - 0.5;
  };
  for (const line of net.lines) {
    const ride = line.coords.map(([lon, lat]) => [lon + wobble() * 0.0005, lat + wobble() * 0.00045]);
    const { from, to, points } = pointsAlong(ride);
    const items = points.map((p, i) => ({ kind: 'point', key: `point-${i + 1}`, label: `Point ${i + 1}`, p }));
    const r = R.route(from, to, items);
    assert.ok(r.ok, `${line.id}: ${r.error}`);
    const ratio = r.length_m / line.length_m;
    // a point recorded on the other carriageway used to force a U-turn and lines 1.4 to 3.7 times too long
    assert.ok(ratio > 0.95 && ratio < 1.07, `${line.id}: ${r.length_m} m for a ${line.length_m} m way`);
    // with map points only there is no list of roads, so no stretch is "off the list"
    assert.deepStrictEqual(r.warnings, []);
    assert.strictEqual(r.offList, 0);
    assert.ok(r.onList.every(flag => flag === 1));
  }
});

test('a map point far from any road says so', () => {
  const sea = { kind: 'point', key: 'point-1', label: 'Point 1', p: [31.2, -29.95] };
  const r = R.route(stop('montclair'), stop('cbd'), [sea]);
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /Point 1 is not near a road/);
});

test('a published route says what it rests on: a checked permit, or a way riders voted for', () => {
  const items = ['Kenyon Howden Road', 'South Coast Road'].map(R.lookup);
  const r = R.route(stop('montclair'), stop('cbd'), items);
  const names = { fromName: 'Montclair', toName: 'Durban CBD', listed: items.map(x => x.label) };
  assert.strictEqual(toLine(r, names).status, 'permit');

  const checks = { document: 'pass', valid: 'warn', route: 'pass', connected: 'pass' };
  const verified = toLine(r, { ...names, evidence: { kind: 'permit', checks, seen: true, validUntil: '2027-03' } });
  assert.strictEqual(verified.status, 'verified');
  assert.deepStrictEqual(verified.permit, {
    listed: ['Kenyon Howden Road', 'South Coast Road'],
    checks,
    seen: true,
    validUntil: '2027-03',
  });
  assert.strictEqual(verified.source, undefined);

  const riders = toLine(r, { ...names, replaces: ['montclair-cbd'], evidence: { kind: 'riders' } });
  assert.strictEqual(riders.status, 'confirmed');
  assert.strictEqual(riders.source, 'riders');
  assert.ok(!('permit' in riders), 'a riders’ way carries nothing of a permit');
  assert.deepStrictEqual(riders.replaces, ['montclair-cbd']);
});

test('start and end are read from the ways permits write them: colons, VIA after the end, ORIGIN and DESTINATION', () => {
  const ends = text => {
    const [route] = parse(text).routes;
    return { from: route.from, to: route.to, via: route.via };
  };
  // colons after FROM and TO used to leave both boxes empty
  assert.deepStrictEqual(ends('FROM: WOODLANDS TAXI RANK TO: DURBAN CBD RANK'), {
    from: 'WOODLANDS TAXI RANK',
    to: 'DURBAN CBD RANK',
    via: [],
  });
  // the end stops at VIA (the roads come next), and a road after VIA is not a place passed
  assert.deepStrictEqual(ends('FROM WOODLANDS TAXI RANK TO DURBAN CBD RANK VIA KENYON HOWDEN ROAD, SOUTH COAST ROAD'), {
    from: 'WOODLANDS TAXI RANK',
    to: 'DURBAN CBD RANK',
    via: [],
  });
  assert.deepStrictEqual(ends('FROM: MONTCLAIR RANK TO: DURBAN CBD RANK VIA: WOODHAVEN, KENYON HOWDEN RD'), {
    from: 'MONTCLAIR RANK',
    to: 'DURBAN CBD RANK',
    via: ['WOODHAVEN'],
  });
  // the end stops at a comma, a semicolon, "and return" and the end of the line
  assert.strictEqual(ends('From Woodlands Taxi Rank to Durban CBD Rank; via Kenyon Howden Road').to, 'Durban CBD Rank');
  assert.strictEqual(ends('FROM WOODLANDS RANK TO CLAIRWOOD RANK, KENYON HOWDEN RD').to, 'CLAIRWOOD RANK');
  assert.strictEqual(ends('FROM YELLOWWOOD PARK RANK TO MONTCLAIR RANK AND RETURN').to, 'MONTCLAIR RANK');
  // FROM and TO on lines of their own, and ORIGIN: / DESTINATION: lines
  assert.deepStrictEqual(ends('FROM:\nWOODLANDS TAXI RANK\nTO:\nDURBAN CBD RANK').from, 'WOODLANDS TAXI RANK');
  assert.deepStrictEqual(ends('FROM: WOODLANDS TAXI RANK\nTO: DURBAN CBD RANK'), {
    from: 'WOODLANDS TAXI RANK',
    to: 'DURBAN CBD RANK',
    via: [],
  });
  assert.deepStrictEqual(
    ends('ORIGIN: WOODLANDS TAXI RANK\nDESTINATION: DURBAN CBD RANK (KPX0052)\nVIA: SOUTH COAST RD'),
    {
      from: 'WOODLANDS TAXI RANK',
      to: 'DURBAN CBD RANK',
      via: [],
    },
  );
  // ORIGIN and DESTINATION on one line: the start ends where DESTINATION begins
  assert.deepStrictEqual(ends('ORIGIN: WOODLANDS TAXI RANK DESTINATION: DURBAN CBD RANK'), {
    from: 'WOODLANDS TAXI RANK',
    to: 'DURBAN CBD RANK',
    via: [],
  });
  assert.deepStrictEqual(ends('ORIGIN - MONTCLAIR RANK  DESTINATION - CLAIRWOOD RANK VIA KENYON HOWDEN RD'), {
    from: 'MONTCLAIR RANK',
    to: 'CLAIRWOOD RANK',
    via: [],
  });
  // a validity date is never a start or an end
  assert.deepStrictEqual(ends('VALID FROM 2026/01/01 TO 2027/03/31\nFROM WOODLANDS RANK TO CLAIRWOOD RANK'), {
    from: 'WOODLANDS RANK',
    to: 'CLAIRWOOD RANK',
    via: [],
  });
  // the wordings that worked before still do
  assert.deepStrictEqual(ends('FROM (ORIGIN): MONTCLAIR TAXI RANK TO (DESTINATION): DURBAN CBD RANK (KPX0052)'), {
    from: 'MONTCLAIR TAXI RANK',
    to: 'DURBAN CBD RANK',
    via: [],
  });
  assert.deepStrictEqual(ends('MONTCLAIR - DURBAN CBD'), { from: 'MONTCLAIR', to: 'DURBAN CBD', via: [] });
  assert.strictEqual(ends('FROM WOODLANDS TO TOTI RANK').to, 'TOTI RANK');
});

test('the stretches on roads the permit does not list are given one by one, without map-data number names', () => {
  // only two of the roads listed: the line needs others to join them up
  const items = ['Kenyon Howden Road', 'Inkosi Albert Luthuli Freeway'].map(R.lookup);
  const r = R.route(stop('montclair'), stop('cbd'), items);
  assert.ok(r.ok, r.error);
  assert.ok(r.gaps.length > 0);
  const total = r.gaps.reduce((sum, gap) => sum + gap.m, 0);
  assert.ok(Math.abs(total - r.offList) <= r.gaps.length, `${total} m in the gaps, ${r.offList} m off the list`);
  for (const gap of r.gaps) {
    assert.ok(gap.after && gap.before, JSON.stringify(gap));
    for (const name of gap.roads) assert.doesNotMatch(name, /^\d{5,}\b/, `a map-data number was named: ${name}`);
  }
  // the long ones are also in words, as before
  assert.strictEqual(r.warnings.length, r.gaps.filter(gap => gap.m >= 400).length);
  // nothing of it is published
  const line = toLine(r, { fromName: 'Montclair', toName: 'Durban CBD' });
  assert.ok(!('gaps' in line) && !('warnings' in line));
});

test('names after ISSUED TO, LICENSEE, GRANTED TO, and OPERATOR or NAME with no colon are removed', () => {
  const cases = {
    'ISSUED TO: THANDEKA ZULU ID 9001015800085': ['THANDEKA', 'ZULU', '9001015800085'],
    'Issued to Thandeka Zulu': ['Thandeka', 'Zulu'],
    'LICENSEE: THANDEKA ZULU': ['THANDEKA'],
    'LICENCEE THANDEKA ZULU': ['THANDEKA'],
    'LICENSE HOLDER: THANDEKA ZULU': ['THANDEKA'],
    'LICENCE HOLDER THANDEKA ZULU': ['THANDEKA'],
    'GRANTED TO: THANDEKA ZULU': ['THANDEKA'],
    'OPERATOR THANDEKA ZULU': ['THANDEKA'],
    'Operator S. Zulu': ['Zulu'],
    'APPLICANT THANDEKA ZULU': ['THANDEKA'],
    'NAME THANDEKA ZULU': ['THANDEKA'],
    'NAMES T ZULU': ['ZULU'],
    'REGISTERED OWNER THANDEKA ZULU': ['THANDEKA'],
    'PERMIT HOLDER THANDEKA ZULU': ['THANDEKA'],
    'NAME OF LICENSEE: THANDEKA ZULU': ['THANDEKA'],
    // the label alone on its line: the name on the next line goes too
    'ISSUED TO\nTHANDEKA ZULU': ['THANDEKA'],
    'LICENSEE\nTHANDEKA ZULU': ['THANDEKA'],
    'REGISTERED OWNER\nTHANDEKA ZULU': ['THANDEKA'],
  };
  for (const [text, secrets] of Object.entries(cases)) {
    const cleaned = redact(text);
    for (const secret of secrets) assert.ok(!cleaned.includes(secret), `${secret} leaked from "${text}": ${cleaned}`);
  }
  // a name and the route on one line: the route stays
  assert.strictEqual(redact('OPERATOR S ZULU ROUTE: KENYON HOWDEN RD'), '[name removed] ROUTE: KENYON HOWDEN RD');
  // what is not a person's name stays as it is: the association, its labels, table headers, numbers, the route
  const kept = [
    'NAME OF ASSOCIATION: UMLAZI TAXI ASSOCIATION',
    'ASSOCIATION NAME UMLAZI TAXI ASSOCIATION',
    'TAXI ASSOCIATION',
    'UMLAZI TAXI OPERATOR ASSOCIATION',
    'OWNER OPERATORS ASSOCIATION',
    'OPERATING LICENCE NO: KZN 4821',
    'OPERATOR TAXI ASSOCIATION',
    'OPERATOR  ASSOCIATION  AREA',
    'PERMIT NO OPERATOR ASSOCIATION',
    'NAME ASSOCIATION',
    'NAME TAXI ASSOCIATION',
    'ROAD NAMES: SOLOMON MAHLANGU DR, ANTON LEMBEDE STREET',
    'ROAD NAMES SOLOMON MAHLANGU DR',
    'ROUTE NAME: MONTCLAIR - DURBAN',
    'FROM (ORIGIN): MONTCLAIR TAXI RANK TO (DESTINATION): DURBAN CBD RANK',
    'ORIGIN: UMLAZI   DESTINATION: DURBAN',
    'VIA KENYON HOWDEN RD, SOUTH COAST RD',
    'ROUTE 1',
    'THE OPERATOR SHALL KEEP THIS PERMIT IN THE VEHICLE',
    'AUTHORITY IS GRANTED TO OPERATE ON THE ROUTE FROM UMLAZI TO DURBAN',
    'VALID FROM 2026/01/01 TO 2027/03/31',
  ];
  for (const text of kept) assert.strictEqual(redact(text), text);
  // the routes of a permit with the new labels on it are read as before
  const permit = 'ISSUED TO: THANDEKA ZULU\nROUTE 1\nFROM MONTCLAIR RANK TO DURBAN CBD RANK VIA WOODHAVEN';
  const { text, routes } = parse(permit);
  assert.doesNotMatch(text, /THANDEKA|ZULU/);
  assert.match(routes[0].from, /^MONTCLAIR/);
  assert.match(routes[0].to, /^DURBAN CBD/);
  assert.deepStrictEqual(routes[0].via, ['WOODHAVEN']);
});

test('redact(): names after a mark, a label alone on its line, or other wordings go; association names stay', () => {
  const gone = [
    'OPERATOR - THANDEKA ZULU',
    'NAME | THANDEKA ZULU',
    '| NAME | THANDEKA ZULU |',
    'NAME. THANDEKA ZULU',
    'NAME, THANDEKA ZULU',
    'OPERATOR (THANDEKA ZULU)',
    'OPERATOR\nTHANDEKA ZULU',
    'NAME\nTHANDEKA ZULU',
    'ISSUED IN THE NAME OF THANDEKA ZULU',
    'IN FAVOUR OF THANDEKA ZULU',
    'AWARDED TO THANDEKA ZULU',
  ];
  for (const text of gone) assert.doesNotMatch(redact(text), /THANDEKA|ZULU/, text);
  const kept = [
    'OWNER DRIVEN TAXI ASSOCIATION',
    'DURBAN OWNER OPERATED TAXI ASSOCIATION',
    'OPERATOR METERED TAXI ASSOCIATION',
    'OWNER LONG DISTANCE TAXI ASSOCIATION',
    'OWNER LOCAL TAXI ASSOCIATION',
    'TAXI OPERATOR TRAINING FORUM',
    'REGISTERED OWNER TAXI ASSOCIATION',
    'LICENSEE TAXI ASSOCIATION',
    '| NAME | ASSOCIATION |',
    'ROUTE NAME: UMLAZI - DURBAN',
    'FROM UMLAZI TO DURBAN CBD VIA SOUTH COAST ROAD',
  ];
  for (const text of kept) assert.strictEqual(redact(text), text, text);
});
