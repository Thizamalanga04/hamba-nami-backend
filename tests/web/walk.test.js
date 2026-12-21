// Run: node --test tests/web/*.test.js     (uses the real web/data/walk/ streets and web/data/network.json)
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), path = require('path');
const W = require('../../web/js/walk.js');
const P = require('../../web/js/planner.js');
const net = require('../../web/data/network.json');
const G = P.prepare(net);
const DIR = path.join(__dirname, '../../web/data/walk/');
const pt = (lat, lon) => [lon, lat];
const stop = id => { const s = net.stops.find(x => x.id === id); return pt(s.lat, s.lon); };
const walker = () => { let reads = 0; const w = W.create(f => { reads++; return JSON.parse(fs.readFileSync(DIR + f, 'utf8')); }); w.reads = () => reads; return w; };
const lengthOf = g => g.reduce((a, q, i) => a + (i ? W.dist(g[i - 1], q) : 0), 0);
const HOME = pt(-29.9230, 30.9620);       // a side street in Montclair/Woodlands

test('walking data: every square listed in the index exists and is small', () => {
  const ix = JSON.parse(fs.readFileSync(DIR + 'index.json', 'utf8'));
  assert.ok(ix.cells.length > 20);
  for (const k of ix.cells) {
    const size = fs.statSync(DIR + k + '.json').size;
    assert.ok(size < 400e3, k + ' is ' + size + ' bytes');
  }
});

test('a walk follows the streets: starts and ends where asked, every bend is on a street, longer than a straight line', async () => {
  const w = walker(), to = [HOME[0] + 0.006, HOME[1] + 0.004];
  await w.ensure([HOME, to], 1600);
  const r = w.route(HOME, to);
  assert.ok(r, 'no route');
  const g = r.coords;
  assert.deepStrictEqual(g[0], HOME); assert.deepStrictEqual(g[g.length - 1], to);
  assert.ok(g.length > 4, 'only ' + g.length + ' points: that is a straight line');
  for (const q of g.slice(1, -1)) assert.ok(w.snap(q).d < 3, 'point off the streets: ' + q);
  const straight = W.dist(HOME, to), len = lengthOf(g);
  assert.ok(len >= straight - 1, 'shorter than a straight line?');
  assert.ok(len < straight * 3, 'a silly detour: ' + Math.round(len) + ' m for ' + Math.round(straight) + ' m');
  assert.ok(Math.abs(r.len - len) < len * 0.4 + 30, 'the measured walk and the drawn walk disagree');
});

test('only the squares around a trip are downloaded', async () => {
  const w = walker();
  await w.ensure([HOME], 1600);
  const ix = JSON.parse(fs.readFileSync(DIR + 'index.json', 'utf8'));
  assert.ok(w.reads() <= 10 && w.reads() < ix.cells.length / 4, w.reads() + ' files read');
  await w.ensure([HOME], 1600);                       // asking again reads nothing new
  assert.ok(w.reads() <= 10);
});

test('the planner with streets: walks to the taxi follow roads and are measured on foot', async () => {
  const w = walker(), T = stop('cbd');
  await w.ensure([HOME, T], 1600);
  const opts = P.plan(G, HOME, T, 'change', w);
  assert.ok(opts.length >= 1);
  const first = opts[0].legs[0];
  assert.strictEqual(first.t, 'walk');
  assert.ok(first.geom && first.geom.length > 2, 'the first walk is still a straight line');
  assert.deepStrictEqual(first.geom[0], HOME);
  assert.deepStrictEqual(first.geom[first.geom.length - 1], first.to);
  assert.ok(first.len >= W.dist(HOME, first.to) - 1);
  for (const o of opts) for (const l of o.legs) if (l.t === 'walk' && l.geom) {
    assert.deepStrictEqual(l.geom[0], l.from); assert.deepStrictEqual(l.geom[l.geom.length - 1], l.to);
  }
  const plain = P.plan(G, HOME, T, 'change');          // same trip without streets: same kind of answer
  assert.strictEqual(rides(opts[0]).length, rides(plain[0]).length);
});

test('a short trip on foot is a street walk too', async () => {
  const w = walker(), to = [HOME[0] + 0.003, HOME[1] + 0.001];
  await w.ensure([HOME, to], 1600);
  const o = P.plan(G, HOME, to, 'change', w).find(x => x.walkOnly);
  assert.ok(o, 'no walking option');
  assert.ok(o.legs[0].geom.length > 2);
});

test('without walking data (or off the map) the planner still works with straight lines', async () => {
  const w = W.create(() => { throw new Error('offline'); });
  await assert.rejects(w.ensure([HOME], 1600));
  const opts = P.plan(G, HOME, stop('cbd'), 'change', w);
  assert.ok(opts.length >= 1);
  assert.ok(!opts[0].legs[0].geom);
  const far = P.plan(G, pt(-33.92, 18.42), pt(-33.95, 18.46), 'change', walker());
  assert.strictEqual(far.length, 0);
});

const rides = o => o.legs.filter(l => l.t === 'ride');
