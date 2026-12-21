// Run: node --test tests/web     (uses the real web/data/network.json)
const test = require('node:test'), assert = require('node:assert');
const P = require('../../web/js/planner.js');
const net = require('../../web/data/network.json');
const G = P.prepare(net);
const pt = (lat, lon) => [lon, lat];
const stop = id => { const s = net.stops.find(x => x.id === id); return pt(s.lat, s.lon); };
const rides = o => o.legs.filter(l => l.t === 'ride');

test('network is loaded and every line is a real road path', () => {
  assert.ok(net.lines.length >= 8);
  for (const L of G.lines) {
    assert.ok(L.length > 2000, L.id + ' too short');
    for (let i = 1; i < L.coords.length; i++) assert.ok(P.dist(L.coords[i - 1], L.coords[i]) < 1500, L.id + ' has a jump at ' + i);
    assert.strictEqual(L.status, 'estimated');
    assert.strictEqual(L.names.length, L.coords.length);
  }
});

test('Woodlands home to the CBD: one taxi toward the CBD, boarding on a named road', () => {
  const o = P.plan(G, stop('woodlands'), stop('cbd'), 'change');
  assert.ok(o.length >= 1);
  const r = rides(o[0]);
  assert.strictEqual(o[0].changes, 0);
  assert.match(r[0].toward, /CBD/);
  assert.ok(r[0].boardRoad.length > 0);
  assert.ok(r[0].via.length >= 1);
});

test('the way back (CBD to Montclair) uses a line in the other direction', () => {
  const o = P.plan(G, stop('cbd'), stop('montclair'), 'change');
  assert.ok(o.length >= 1);
  assert.match(rides(o[0])[0].toward, /Montclair|Woodlands|Woodhaven|Yellowwood/);
});

test('from a side street 500 m off the main road, you walk to the taxi road', () => {
  const start = pt(-29.9230, 30.9620);    // residential Montclair/Woodlands
  const o = P.plan(G, start, stop('cbd'), 'change');
  assert.ok(o.length >= 1);
  assert.strictEqual(o[0].legs[0].t, 'walk');
  assert.ok(o[0].legs[0].len < P.WALK_MAX);
});

test('CBD to Chatsworth needs a change and the change point is on both lines', () => {
  const o = P.plan(G, stop('cbd'), stop('chatsworth'), 'change');
  assert.ok(o.length >= 1, 'no option found');
  const r = rides(o[0]);
  assert.strictEqual(r.length, 2);
  assert.ok(P.dist(r[0].to, r[1].from) <= 260);
  assert.match(r[1].toward, /Chatsworth/);
});

test('overlapping lines on one road are merged into one choice', () => {
  const o = P.plan(G, pt(-29.9235, 30.9575), stop('cbd'), 'change');
  const keys = o.map(x => rides(x).map(l => l.toward + l.boardRoad).join());
  assert.strictEqual(new Set(keys).size, keys.length);
});

test('a short trip suggests walking first', () => {
  const o = P.plan(G, pt(-29.9200, 30.9650), pt(-29.9230, 30.9640), 'change');
  assert.ok(o[0].walkOnly);
});

test('far outside the network: no options, no crash', () => {
  assert.deepStrictEqual(P.plan(G, pt(-26.2, 28.04), pt(-26.1, 28.05), 'change'), []);
});

test('nearby lists both directions on Kenyon Howden Road, nearest first', () => {
  const n = P.nearby(G, pt(-29.9235, 30.9575));
  assert.ok(n.length >= 2);
  for (let i = 1; i < n.length; i++) assert.ok(n[i].d >= n[i - 1].d);
  assert.ok(n.some(x => /CBD/.test(x.toward)));
});

test('preferences change the order but never invent options', () => {
  const O = pt(-29.9235, 30.9575), T = stop('chatsworth');
  const a = P.plan(G, O, T, 'change'), b = P.plan(G, O, T, 'walk'), c = P.plan(G, O, T, 'short');
  assert.strictEqual(a.length, b.length); assert.strictEqual(a.length, c.length);
});

test('nobody is told to get on or off a taxi on a freeway', () => {
  const durbanCentral = pt(-29.8577, 31.0232), montclair = pt(-29.9205, 30.964);
  for (const [a, b] of [[montclair, durbanCentral], [durbanCentral, montclair], [stop('cbd'), stop('chatsworth')]])
    for (const o of P.plan(G, a, b, 'change')) for (const l of rides(o)) {
      assert.doesNotMatch(l.boardRoad, /Freeway/, 'boards on ' + l.boardRoad);
      assert.doesNotMatch(l.alightRoad, /Freeway/, 'gets off on ' + l.alightRoad);
    }
  assert.ok(G.lines.some(L => L.ns.some(Boolean)), 'freeway stretches are marked in the data');
});

test('taxis going different places that all pass the change road become one choice', () => {
  const o = P.plan(G, stop('chatsworth'), stop('cbd'), 'change');
  assert.ok(o.length >= 1);
  const first = rides(o[0])[0];
  assert.ok(first.towards.length >= 2, 'first taxi can be any of: ' + first.towards.join(', '));
  assert.ok(first.towards.includes(first.toward));
  const keys = o.map(x => rides(x).map(l => l.boardRoad + '>' + l.alightRoad + '>' + rides(x).slice(-1)[0].toward).join('|'));
  assert.strictEqual(new Set(keys).size, keys.length, 'no two options are the same roads');
});
