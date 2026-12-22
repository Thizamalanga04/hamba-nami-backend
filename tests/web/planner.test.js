// Run: node --test tests/web     (uses the real web/data/network.json, places.json and walk/ streets)
import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { prepare, plan, nearby, dist, withPublished, WALK_MAX } from '../../web/js/planner.js';
import { index, search } from '../../web/js/search.js';
import { create as createWalker } from '../../web/js/walk.js';

const readJSON = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const net = readJSON('../../web/data/network.json');
const G = prepare(net);
const pt = (lat, lon) => [lon, lat];
const stop = id => {
  const s = net.stops.find(x => x.id === id);
  return pt(s.lat, s.lon);
};
const rides = o => o.legs.filter(l => l.t === 'ride');
const streets = () => createWalker(f => readJSON('../../web/data/walk/' + f));

test('network is loaded and every line is a real road path', () => {
  assert.ok(net.lines.length >= 8);
  for (const L of G.lines) {
    assert.ok(L.length > 2000, L.id + ' too short');
    for (let i = 1; i < L.coords.length; i++)
      assert.ok(dist(L.coords[i - 1], L.coords[i]) < 1500, L.id + ' has a jump at ' + i);
    assert.strictEqual(L.status, 'estimated');
    assert.strictEqual(L.names.length, L.coords.length);
  }
});

test('Woodlands home to the CBD: one taxi toward the CBD, boarding on a named road', () => {
  const o = plan(G, stop('woodlands'), stop('cbd'), 'change');
  assert.ok(o.length >= 1);
  const r = rides(o[0]);
  assert.strictEqual(o[0].changes, 0);
  assert.match(r[0].toward, /CBD/);
  assert.ok(r[0].boardRoad.length > 0);
  assert.ok(r[0].via.length >= 1);
});

test('the way back (CBD to Montclair) uses a line in the other direction', () => {
  const o = plan(G, stop('cbd'), stop('montclair'), 'change');
  assert.ok(o.length >= 1);
  assert.match(rides(o[0])[0].toward, /Montclair|Woodlands|Woodhaven|Yellowwood/);
});

test('from a side street 500 m off the main road, you walk to the taxi road', () => {
  const start = pt(-29.923, 30.962); // residential Montclair/Woodlands
  const o = plan(G, start, stop('cbd'), 'change');
  assert.ok(o.length >= 1);
  assert.strictEqual(o[0].legs[0].t, 'walk');
  assert.ok(o[0].legs[0].len < WALK_MAX);
});

test('CBD to Chatsworth needs a change and the change point is on both lines', () => {
  const o = plan(G, stop('cbd'), stop('chatsworth'), 'change');
  assert.ok(o.length >= 1, 'no option found');
  const r = rides(o[0]);
  assert.strictEqual(r.length, 2);
  assert.ok(dist(r[0].to, r[1].from) <= 260);
  assert.match(r[1].toward, /Chatsworth/);
});

test('overlapping lines on one road are merged into one choice', () => {
  const o = plan(G, pt(-29.9235, 30.9575), stop('cbd'), 'change');
  const keys = o.map(x =>
    rides(x)
      .map(l => l.toward + l.boardRoad)
      .join(),
  );
  assert.strictEqual(new Set(keys).size, keys.length);
});

test('a short trip suggests walking first', () => {
  const o = plan(G, pt(-29.92, 30.965), pt(-29.923, 30.964), 'change');
  assert.ok(o[0].walkOnly);
});

test('far outside the network: no options, no crash', () => {
  assert.deepStrictEqual(plan(G, pt(-26.2, 28.04), pt(-26.1, 28.05), 'change'), []);
});

test('nearby lists both directions on Kenyon Howden Road, nearest first', () => {
  const n = nearby(G, pt(-29.9235, 30.9575));
  assert.ok(n.length >= 2);
  for (let i = 1; i < n.length; i++) assert.ok(n[i].d >= n[i - 1].d);
  assert.ok(n.some(x => /CBD/.test(x.toward)));
  for (const x of n) assert.ok(x.lines.includes(x.line), 'lines lists line ids, the nearest one included');
});

test('preferences change the order but never invent options', () => {
  const O = pt(-29.9235, 30.9575);
  const T = stop('chatsworth');
  const a = plan(G, O, T, 'change');
  const b = plan(G, O, T, 'walk');
  const c = plan(G, O, T, 'short');
  assert.strictEqual(a.length, b.length);
  assert.strictEqual(a.length, c.length);
});

test('nobody is told to get on or off a taxi on a freeway', () => {
  const durbanCentral = pt(-29.8577, 31.0232);
  const montclair = pt(-29.9205, 30.964);
  const trips = [
    [montclair, durbanCentral],
    [durbanCentral, montclair],
    [stop('cbd'), stop('chatsworth')],
  ];
  for (const [a, b] of trips) {
    for (const o of plan(G, a, b, 'change')) {
      for (const l of rides(o)) {
        assert.doesNotMatch(l.boardRoad, /Freeway/, 'boards on ' + l.boardRoad);
        assert.doesNotMatch(l.alightRoad, /Freeway/, 'gets off on ' + l.alightRoad);
      }
    }
  }
  assert.ok(
    G.lines.some(L => L.ns.some(Boolean)),
    'freeway stretches are marked in the data',
  );
});

test('taxis going different places that all pass the change road become one choice', () => {
  const o = plan(G, stop('chatsworth'), stop('cbd'), 'change');
  assert.ok(o.length >= 1);
  const first = rides(o[0])[0];
  assert.ok(first.towards.length >= 2, 'first taxi can be any of: ' + first.towards.join(', '));
  assert.ok(first.towards.includes(first.toward));
  const keys = o.map(x =>
    rides(x)
      .map(l => l.boardRoad + '>' + l.alightRoad + '>' + rides(x).slice(-1)[0].toward)
      .join('|'),
  );
  assert.strictEqual(new Set(keys).size, keys.length, 'no two options are the same roads');
});

/* ---------- the same trip is offered once ---------- */

// the planner treats places to get on or off closer than this as one place (SAME_SPOT in planner.js)
const SAME_SPOT = 50;
const sameSpots = (a, b) => {
  const ra = rides(a);
  const rb = rides(b);
  return (
    ra.length > 0 &&
    ra.length === rb.length &&
    ra.every((r, i) => dist(r.from, rb[i].from) <= SAME_SPOT && dist(r.to, rb[i].to) <= SAME_SPOT)
  );
};
const assertNoRepeats = (options, label) => {
  for (let i = 0; i < options.length; i++) {
    for (let j = i + 1; j < options.length; j++) {
      assert.ok(
        !sameSpots(options[i], options[j]),
        label + ': options ' + i + ' and ' + j + ' get on and off at the same places',
      );
    }
  }
};

test('Woodlands to Chatsworth: one option per set of places to get on, change and get off; the signs are listed', async () => {
  // the audit's case: GPS in Woodlands, destination = the top search result for "chatsworth" near there.
  // Before the fix this gave 3 options that differed only in the second taxi's sign.
  const O = [30.964, -29.9205];
  const places = index(readJSON('../../web/data/places.json'));
  const top = search(places, 'chatsworth', O)[0];
  const T = [top.lon, top.lat];
  const W = streets();
  await W.ensure([O, T], 1600);
  const options = plan(G, O, T, 'change', W);
  assert.ok(options.length >= 2, 'real alternatives (other places to get on) are still offered');
  assertNoRepeats(options, 'with streets');
  assertNoRepeats(plan(G, O, T, 'change'), 'straight lines');
  const merged = options.find(
    o =>
      rides(o).length === 2 &&
      ['Woodlands', 'Yellowwood Park', 'Woodhaven'].every(x => rides(o)[1].towards.includes(x)),
  );
  assert.ok(merged, 'the second taxi should read "toward Woodlands, Yellowwood Park or Woodhaven"');
  for (const r of rides(merged)) {
    assert.strictEqual(r.towards[0], r.toward);
    assert.strictEqual(new Set(r.towards).size, r.towards.length, 'each sign once');
    assert.ok(r.lines.length >= r.towards.length, 'every line that does the ride is listed');
    for (const id of r.lines) assert.ok(G.byId[id], id + ' is a line id');
  }
});

test('no two options get on, change and get off at the same places', () => {
  const trips = [
    [stop('woodlands'), stop('cbd')],
    [stop('cbd'), stop('chatsworth')],
    [stop('chatsworth'), stop('cbd')],
    [pt(-29.9235, 30.9575), stop('chatsworth')],
    [pt(-29.9205, 30.964), pt(-29.8577, 31.0232)],
  ];
  for (const [a, b] of trips) {
    for (const pref of ['change', 'walk', 'short']) assertNoRepeats(plan(G, a, b, pref), JSON.stringify([a, b, pref]));
  }
});

/* ---------- routes published from the owner page ---------- */

const estimated = net.lines.find(l => l.id === 'montclair-cbd');
const publishedLike = extra => ({
  id: 'permit-test',
  corridor: 'permit-test',
  from: null,
  to: null,
  name: 'Montclair \u2192 Durban CBD',
  toward: 'Durban CBD',
  via: estimated.via,
  status: 'permit',
  coords: estimated.coords,
  names: estimated.names,
  roads: estimated.roads,
  nostop: estimated.nostop,
  replaces: ['montclair-cbd'],
  permit: { listed: ['Kenyon Howden Road'] },
  ...extra,
});

test('a published route that starts and ends away from every stop (from/to null) merges and can be planned with', () => {
  const merged = withPublished(net, [publishedLike()]);
  const line = merged.lines.find(l => l.id === 'permit-test');
  assert.ok(line);
  assert.strictEqual(line.from, null);
  assert.strictEqual(line.to, null);
  assert.strictEqual(line.fromName, 'Montclair');
  assert.strictEqual(line.toName, 'Durban CBD');
  assert.ok(!merged.lines.some(l => l.id === 'montclair-cbd'), 'it replaces the estimated line');
  for (const l of merged.lines) {
    assert.ok(typeof l.fromName === 'string' && l.fromName, l.id + ' has no start name');
    assert.ok(typeof l.toName === 'string' && l.toName, l.id + ' has no end name');
  }
  const woodlands = merged.lines.find(l => l.id === 'woodlands-cbd');
  assert.strictEqual(woodlands.fromName, net.stops.find(s => s.id === 'woodlands').name);

  const G2 = prepare(merged);
  const options = plan(G2, stop('montclair'), stop('cbd'), 'change');
  const ride = options.flatMap(rides).find(l => l.lines.includes('permit-test'));
  assert.ok(ride, 'the published route is offered');
  assert.ok(ride.permit);
  assert.ok(ride.atHubFrom === null || typeof ride.atHubFrom === 'string');
  assert.ok(ride.atHubTo === null || typeof ride.atHubTo === 'string');
  assert.ok(nearby(G2, stop('montclair')).some(n => n.lines.includes('permit-test')));
});

test('a published route keeps only stop ids that exist, and gets names from its own data', () => {
  const merged = withPublished(net, [
    publishedLike({ id: 'p-unknown-stops', from: 'no-such-stop', to: 42, replaces: [] }),
    publishedLike({ id: 'p-real-stops', from: 'woodlands', to: 'cbd', replaces: [] }),
    publishedLike({ id: 'p-no-names', name: '', toward: '', replaces: [] }),
    publishedLike({
      id: 'p-no-roads',
      name: '',
      toward: '',
      roads: ['', ''],
      names: estimated.names.map(() => 1),
      replaces: [],
    }),
  ]);
  const byId = Object.fromEntries(merged.lines.map(l => [l.id, l]));
  assert.strictEqual(byId['p-unknown-stops'].from, null);
  assert.strictEqual(byId['p-unknown-stops'].to, null);
  assert.strictEqual(byId['p-real-stops'].from, 'woodlands');
  assert.strictEqual(byId['p-real-stops'].fromName, net.stops.find(s => s.id === 'woodlands').name);
  // no name and no sign: the first and last road it uses, and a sign and a name made from those
  const bare = byId['p-no-names'];
  assert.strictEqual(bare.fromName, estimated.roads[estimated.names.find(n => estimated.roads[n])]);
  assert.strictEqual(bare.toName, estimated.roads[estimated.names.findLast(n => estimated.roads[n])]);
  assert.strictEqual(bare.toward, bare.toName);
  assert.strictEqual(bare.name, bare.fromName + ' \u2192 ' + bare.toName);
  assert.strictEqual(byId['p-no-roads'].fromName, 'Start of route');
  assert.strictEqual(byId['p-no-roads'].toName, 'End of route');
  assert.strictEqual(merged.lines.length, net.lines.length + 4);
  assert.ok(!('fromName' in net.lines[0]), 'the network passed in is not changed');
});

test('broken published lines are dropped, never fatal', () => {
  const coords = estimated.coords;
  const names = estimated.names;
  const roads = estimated.roads;
  const garbage = [
    null,
    42,
    'montclair-cbd',
    [],
    {},
    { id: 'broken' },
    { id: 7, coords, names, roads },
    { id: '', coords, names, roads },
    { id: 'one-point', coords: coords.slice(0, 1), names: names.slice(0, 1), roads },
    { id: 'nan', coords: [[NaN, -29.9], ...coords.slice(1)], names, roads },
    { id: 'text-coords', coords: coords.map(c => c.map(String)), names, roads },
    { id: 'off-earth', coords: [[500, -29.9], ...coords.slice(1)], names, roads },
    { id: 'names-short', coords, names: names.slice(1), roads },
    { id: 'names-wrong', coords, names: names.map(() => 999), roads },
    { id: 'no-roads', coords, names },
    { id: 'bad-nostop', coords, names, roads, nostop: 'freeway' },
    { id: 'bad-stretch', coords, names, roads, nostop: [[5, 2]] },
    { id: 'stretch-past-end', coords, names, roads, nostop: [[0, coords.length + 5]] },
  ];
  const merged = withPublished(net, garbage);
  assert.deepStrictEqual(
    merged.lines.map(l => l.id),
    net.lines.map(l => l.id),
  );
  for (const notAList of [undefined, null, 'oops', { lines: [] }]) {
    assert.deepStrictEqual(
      withPublished(net, notAList).lines.map(l => l.id),
      net.lines.map(l => l.id),
    );
  }
  const twice = withPublished(net, [publishedLike(), publishedLike({ name: 'Second copy' })]);
  assert.strictEqual(twice.lines.filter(l => l.id === 'permit-test').length, 1, 'one line per id');
  assert.doesNotThrow(() => prepare(merged));
});

test('names in published lines stay plain text (the app escapes them when it shows them)', () => {
  const evil = '<img src=x onerror="alert(1)">';
  const merged = withPublished(net, [
    publishedLike({
      name: evil + ' \u2192 <b>CBD</b>',
      toward: '<script>alert(2)</script>',
      via: ['<i>Main Road</i>', { toString: () => 'object' }, 12],
      roads: estimated.roads.map((r, i) => (i === 1 ? { html: '<b>x</b>' } : r)),
    }),
  ]);
  const line = merged.lines.find(l => l.id === 'permit-test');
  assert.strictEqual(line.name, evil + ' \u2192 <b>CBD</b>');
  assert.strictEqual(line.fromName, evil);
  assert.strictEqual(line.toName, '<b>CBD</b>');
  assert.strictEqual(line.toward, '<script>alert(2)</script>');
  assert.deepStrictEqual(line.via, ['<i>Main Road</i>'], 'only text survives');
  assert.ok(
    line.roads.every(r => typeof r === 'string'),
    'road names are text',
  );
  assert.strictEqual(line.status, 'permit');
});

test('published lines keep where they come from: a permit (checked or not) or a way riders confirmed', () => {
  const merged = withPublished(net, [
    publishedLike({ id: 'p-old', status: undefined, replaces: [] }),
    publishedLike({ id: 'p-verified', status: 'verified', permit: { listed: ['A'], validUntil: '2027-03' } }),
    publishedLike({ id: 'p-riders', status: 'confirmed', source: 'riders', permit: undefined, replaces: [] }),
    publishedLike({ id: 'p-claims', status: 'confirmed', replaces: [] }),
    publishedLike({ id: 'p-odd', status: 'perfect', permit: { listed: [], validUntil: 'next year' }, replaces: [] }),
  ]);
  const byId = Object.fromEntries(merged.lines.map(l => [l.id, l]));
  assert.strictEqual(byId['p-old'].status, 'permit');
  assert.strictEqual(byId['p-verified'].status, 'verified');
  assert.deepStrictEqual(byId['p-verified'].permit, { listed: ['A'], published: '', validUntil: '2027-03' });
  assert.strictEqual(byId['p-riders'].status, 'confirmed');
  assert.strictEqual(byId['p-riders'].source, 'riders');
  assert.strictEqual(byId['p-riders'].permit, undefined, 'a way riders suggested has no permit');
  assert.strictEqual(byId['p-claims'].status, 'permit', '"confirmed" without riders as its source is not believed');
  assert.strictEqual(byId['p-odd'].status, 'permit');
  assert.strictEqual(byId['p-odd'].permit.validUntil, '', 'an unreadable date is dropped');

  const ride = plan(prepare(merged), stop('montclair'), stop('cbd'), 'change')
    .flatMap(rides)
    .find(l => l.lines.includes('p-verified'));
  assert.ok(ride && ride.permit, 'a ride on a checked permit route says it follows a permit');
});

test('what riders decided is attached to each line, checked; anything odd is left out', () => {
  const merged = withPublished(net, [publishedLike()], {
    'woodlands-cbd': { s: 'disputed', y: 1, n: 4, top: 'abc', extra: true },
    'cbd-woodlands': { s: 'confirmed', y: 5, n: 0 },
    'montclair-chatsworth': { s: 'open', y: -2, n: 1.5 },
    'woodlands-chatsworth': { s: 'certain', y: 9, n: 0 },
    'chatsworth-woodlands': 'confirmed',
    'permit-test': { s: 'open', y: 1, n: 0 },
    'montclair-cbd': { s: 'confirmed', y: 3, n: 0 }, // replaced by the published line: nothing to attach it to
    'no-such-line': { s: 'confirmed', y: 3, n: 0 },
  });
  const byId = Object.fromEntries(merged.lines.map(l => [l.id, l]));
  assert.deepStrictEqual(byId['woodlands-cbd'].review, { s: 'disputed', y: 1, n: 4 });
  assert.deepStrictEqual(byId['cbd-woodlands'].review, { s: 'confirmed', y: 5, n: 0 });
  assert.deepStrictEqual(byId['montclair-chatsworth'].review, { s: 'open', y: 0, n: 0 }, 'counts must be people');
  assert.strictEqual(byId['woodlands-chatsworth'].review, undefined);
  assert.strictEqual(byId['chatsworth-woodlands'].review, undefined);
  assert.deepStrictEqual(byId['permit-test'].review, { s: 'open', y: 1, n: 0 });
  assert.strictEqual(byId['woodlands-cbd'].status, 'estimated', 'votes do not change where a line comes from');
  assert.ok(!merged.lines.some(l => l.id === 'no-such-line'));
  assert.ok(!('review' in net.lines.find(l => l.id === 'woodlands-cbd')), 'the network passed in is not changed');

  for (const notReviews of [undefined, null, 'oops', 42, [], { __proto__: { 'woodlands-cbd': { s: 'open' } } }]) {
    const lines = withPublished(net, [], notReviews).lines;
    assert.ok(
      lines.every(l => !l.review),
      String(notReviews),
    );
  }
});

/** Riders dispute every line that does the one-taxi way of this trip. */
function disputeDirect(from, to) {
  const ids = plan(G, from, to, 'change')
    .filter(o => o.changes === 0 && !o.walkOnly)
    .flatMap(rides)
    .flatMap(l => l.lines);
  return prepare(withPublished(net, [], Object.fromEntries(ids.map(id => [id, { s: 'disputed', y: 0, n: 4 }]))));
}

test('a line riders dispute ranks after every other way, and is still offered', () => {
  const from = pt(-29.9255, 30.935); // Yellowwood Park
  const to = pt(-29.9095, 30.9725); // Montclair
  const before = plan(G, from, to, 'change');
  assert.strictEqual(before[0].changes, 0, 'one taxi is normally the best way');
  assert.ok(before.length >= 2);
  const disputed = disputeDirect(from, to);
  for (const pref of ['change', 'walk', 'short']) {
    const after = plan(disputed, from, to, pref);
    const flags = after.map(o => rides(o).some(l => l.disputed));
    assert.strictEqual(flags[0], false, `${pref}: another way comes first`);
    assert.ok(flags.includes(true), `${pref}: the disputed way is still on the list`);
    assert.deepStrictEqual(flags, [...flags].sort(), `${pref}: disputed ways come last`);
  }
});

test('when riders dispute the one-taxi way, ways that change taxi are offered instead of dropped', () => {
  const from = pt(-29.9235, 30.9575); // Woodlands
  const to = pt(-29.9105, 30.8935); // Chatsworth
  const before = plan(G, from, to, 'change');
  assert.ok(before.length && before.every(o => o.changes === 0), 'normally a change is pointless here');
  const after = plan(disputeDirect(from, to), from, to, 'change');
  assert.ok(
    after.some(o => o.changes === 1),
    'a way with a change is offered',
  );
  assert.ok(
    after.some(o => o.changes === 0 && rides(o).every(l => l.disputed)),
    'the one-taxi way stays, flagged',
  );
});
