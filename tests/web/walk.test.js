// Run: node --test tests/web     (uses the real web/data/walk/ streets and web/data/network.json)
import test from 'node:test';
import assert from 'node:assert';
import { readFileSync, statSync } from 'node:fs';
import { create, dist } from '../../web/js/walk.js';
import { prepare, plan } from '../../web/js/planner.js';

const DIR = new URL('../../web/data/walk/', import.meta.url);
const readJSON = url => JSON.parse(readFileSync(url, 'utf8'));
const net = readJSON(new URL('../../web/data/network.json', import.meta.url));
const G = prepare(net);
const pt = (lat, lon) => [lon, lat];
const stop = id => {
  const s = net.stops.find(x => x.id === id);
  return pt(s.lat, s.lon);
};
const rides = o => o.legs.filter(l => l.t === 'ride');
const walker = () => {
  let reads = 0;
  const w = create(f => {
    reads++;
    return readJSON(new URL(f, DIR));
  });
  return { ...w, reads: () => reads };
};
const lengthOf = g => g.reduce((a, q, i) => a + (i ? dist(g[i - 1], q) : 0), 0);
const HOME = pt(-29.923, 30.962); // a side street in Montclair/Woodlands

test('walking data: every square listed in the index exists and is small', () => {
  const ix = readJSON(new URL('index.json', DIR));
  assert.ok(ix.cells.length > 20);
  for (const k of ix.cells) {
    const size = statSync(new URL(k + '.json', DIR)).size;
    assert.ok(size < 400e3, k + ' is ' + size + ' bytes');
  }
});

test('a walk follows the streets: starts and ends where asked, every bend is on a street, longer than a straight line', async () => {
  const w = walker();
  const to = [HOME[0] + 0.006, HOME[1] + 0.004];
  await w.ensure([HOME, to], 1600);
  const r = w.route(HOME, to);
  assert.ok(r, 'no route');
  const g = r.coords;
  assert.deepStrictEqual(g[0], HOME);
  assert.deepStrictEqual(g[g.length - 1], to);
  assert.ok(g.length > 4, 'only ' + g.length + ' points: that is a straight line');
  for (const q of g.slice(1, -1)) assert.ok(w.snap(q).d < 3, 'point off the streets: ' + q);
  const straight = dist(HOME, to);
  const len = lengthOf(g);
  assert.ok(len >= straight - 1, 'shorter than a straight line?');
  assert.ok(len < straight * 3, 'a silly detour: ' + Math.round(len) + ' m for ' + Math.round(straight) + ' m');
  assert.ok(Math.abs(r.len - len) < len * 0.4 + 30, 'the measured walk and the drawn walk disagree');
});

test('only the squares around a trip are downloaded', async () => {
  const w = walker();
  await w.ensure([HOME], 1600);
  const ix = readJSON(new URL('index.json', DIR));
  assert.ok(w.reads() <= 10 && w.reads() < ix.cells.length / 4, w.reads() + ' files read');
  await w.ensure([HOME], 1600); // asking again reads nothing new
  assert.ok(w.reads() <= 10);
});

test('the planner with streets: walks to the taxi follow roads and are measured on foot', async () => {
  const w = walker();
  const T = stop('cbd');
  await w.ensure([HOME, T], 1600);
  const opts = plan(G, HOME, T, 'change', w);
  assert.ok(opts.length >= 1);
  const first = opts[0].legs[0];
  assert.strictEqual(first.t, 'walk');
  assert.ok(first.geom && first.geom.length > 2, 'the first walk is still a straight line');
  assert.deepStrictEqual(first.geom[0], HOME);
  assert.deepStrictEqual(first.geom[first.geom.length - 1], first.to);
  assert.ok(first.len >= dist(HOME, first.to) - 1);
  for (const o of opts) {
    for (const l of o.legs) {
      if (l.t !== 'walk' || !l.geom) continue;
      assert.deepStrictEqual(l.geom[0], l.from);
      assert.deepStrictEqual(l.geom[l.geom.length - 1], l.to);
    }
  }
  const plain = plan(G, HOME, T, 'change'); // same trip without streets: same kind of answer
  assert.strictEqual(rides(opts[0]).length, rides(plain[0]).length);
});

test('a short trip on foot is a street walk too', async () => {
  const w = walker();
  const to = [HOME[0] + 0.003, HOME[1] + 0.001];
  await w.ensure([HOME, to], 1600);
  const o = plan(G, HOME, to, 'change', w).find(x => x.walkOnly);
  assert.ok(o, 'no walking option');
  assert.ok(o.legs[0].geom.length > 2);
});

test('without walking data (or off the map) the planner still works with straight lines', async () => {
  const w = create(() => {
    throw new Error('offline');
  });
  await assert.rejects(w.ensure([HOME], 1600));
  const opts = plan(G, HOME, stop('cbd'), 'change', w);
  assert.ok(opts.length >= 1);
  assert.ok(!opts[0].legs[0].geom);
  const far = plan(G, pt(-33.92, 18.42), pt(-33.95, 18.46), 'change', walker());
  assert.strictEqual(far.length, 0);
});

test('a failed download is tried again next time', async () => {
  let online = false;
  const w = create(f => {
    if (!online) throw new Error('offline');
    return readJSON(new URL(f, DIR));
  });
  await assert.rejects(w.ensure([HOME], 300));
  online = true;
  assert.strictEqual(await w.ensure([HOME], 300), true);
  assert.ok(w.snap(HOME), 'the streets loaded on the second try');
});

test('a square from another build of the map is never joined to this one (the phone is mid-update)', async () => {
  const ix = readJSON(new URL('index.json', DIR));
  assert.ok(ix.build, 'the index says which build it is (scripts/stamp_walk.py)');
  for (const k of ix.cells.slice(0, 5)) assert.strictEqual(readJSON(new URL(k + '.json', DIR)).b, ix.build, k);
  let mixed = true;
  const w = create(f => {
    const d = readJSON(new URL(f, DIR));
    return f !== 'index.json' && mixed ? { ...d, b: 'other' } : d;
  });
  await assert.rejects(w.ensure([HOME], 300), /another map build/);
  assert.strictEqual(w.snap(HOME), null, 'nothing from the other build was added');
  const opts = plan(G, HOME, stop('cbd'), 'change', w);
  assert.ok(opts.length >= 1, 'the trip is still planned, with a straight walk');
  mixed = false; // once the squares match again (after the update), they load
  assert.strictEqual(await w.ensure([HOME], 300), true);
  assert.ok(w.snap(HOME));
});
