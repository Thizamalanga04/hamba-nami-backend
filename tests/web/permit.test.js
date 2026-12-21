// Run: node --test tests/web/*.test.js     (uses the real web/data/roads.json and web/data/network.json)
const test = require('node:test'), assert = require('node:assert');
const PM = require('../../web/js/permit.js');
const P = require('../../web/js/planner.js');
const net = require('../../web/data/network.json');
const R = PM.roads(require('../../web/data/roads.json'));
const stop = id => { const s = net.stops.find(x => x.id === id); return [s.lon, s.lat]; };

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
  const p = PM.parse(PERMIT), all = JSON.stringify(p);
  for (const secret of ['7206125216081', '555 1234', '555 1234', 'TEST PERSON', '82 555']) assert.ok(!all.includes(secret), secret + ' leaked');
  assert.ok(!PM.redact('my id 8001015009087 ok').includes('8001015009087'));
});

test('a permit with two routes: start, end, places passed, road numbers and "and return"', () => {
  const { routes } = PM.parse(PERMIT);
  assert.strictEqual(routes.length, 2);
  assert.match(routes[0].from, /^MONTCLAIR/); assert.match(routes[0].to, /DURBAN CBD/);
  assert.deepStrictEqual(routes[0].via, ['WOODHAVEN']);
  assert.ok(routes[0].codes.includes('D1620'));
  assert.ok(routes[0].andBack && routes[1].andBack);
  assert.match(routes[1].from, /^YELLOWWOOD/);
  assert.strictEqual(PM.placeQuery('MONTCLAIR TAXI RANK (KPX0052)'), 'MONTCLAIR');
});

test('road names are found in the order written, whatever the abbreviation; misspellings are flagged with a guess', () => {
  const found = R.findRoads(PM.parse(PERMIT).routes[0].text).map(x => x.label);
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
  assert.deepStrictEqual(r.via.slice(0, 3), ['Kenyon Howden Road', 'South Coast Road', 'Inkosi Albert Luthuli Freeway']);
  assert.ok(r.perItem.every(m => m > 100), 'a listed road was skipped: ' + r.perItem);
  assert.ok(r.length_m > 8000 && r.length_m < 16000, r.length_m);
  for (let i = 1; i < r.coords.length; i++) assert.ok(PM.dist(r.coords[i - 1], r.coords[i]) < 1500, 'jump at ' + i);
  assert.strictEqual(r.names.length, r.coords.length);
  assert.ok(r.nostop.length >= 1, 'the freeway stretch should be marked: no getting on or off there');
  const back = R.route(stop('cbd'), stop('montclair'), items.slice().reverse());
  assert.ok(back.ok, back.error);
  assert.notDeepStrictEqual(back.coords.slice().reverse(), r.coords);     // one-way streets in town make the way back differ
});

test('a road list in an impossible order says where it breaks instead of guessing', () => {
  const r = R.route(stop('montclair'), stop('cbd'), [R.lookup('South Coast Road'), { kind: 'road', key: 'X', label: 'Nowhere Road', names: [], refs: [] }]);
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /Nowhere Road/);
});

test('a published permit route replaces the estimated line and riders can plan with it', () => {
  const items = ['Kenyon Howden Road', 'South Coast Road', 'Inkosi Albert Luthuli Freeway'].map(R.lookup);
  const r = R.route(stop('montclair'), stop('cbd'), items);
  const line = PM.toLine(r, { fromName: 'Montclair', toName: 'Durban CBD', from: 'montclair', to: 'cbd', corridor: 'montclair-cbd', replaces: ['montclair-cbd'], listed: items.map(x => x.label) });
  assert.strictEqual(line.status, 'permit');
  const merged = P.withPublished(net, [line]);
  assert.ok(!merged.lines.some(l => l.id === 'montclair-cbd'));
  assert.ok(merged.lines.some(l => l.id === line.id));
  assert.strictEqual(merged.lines.length, net.lines.length);
  const G = P.prepare(merged);
  const opts = P.plan(G, stop('montclair'), stop('cbd'), 'change');
  assert.ok(opts.length >= 1);
  assert.ok(opts.some(o => o.legs.some(l => l.t === 'ride' && l.permit)), 'the permit route is not offered');
  assert.strictEqual(P.withPublished(net, [{ id: 'broken' }]), net);         // a broken line is ignored, not fatal
});
