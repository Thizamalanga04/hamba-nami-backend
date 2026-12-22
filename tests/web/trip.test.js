// The words the rider sees for a trip. Run: node --test tests/web
// Uses the real taxi network, so every sentence the app can build for these trips is checked against the owner rules:
// no times anywhere, taxi steps say they are estimates, every trip ends with "You have arrived".
import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { plan, prepare } from '../../web/js/planner.js';
import {
  bubbleLabel,
  bubbleLabels,
  buildSteps,
  changesText,
  orList,
  plural,
  rides,
  shortName,
  summary,
  TIME_WORDS,
  towardText,
  tripIcons,
  viaSentence,
} from '../../web/js/app/trip.js';

const net = JSON.parse(readFileSync(new URL('../../web/data/network.json', import.meta.url), 'utf8'));
const G = prepare(net);
const hubName = id => {
  const s = net.stops.find(x => x.id === id);
  return s && s.kind === 'hub' ? shortName(s.name) : '';
};
const lookups = { rankName: hubName, landmark: () => '', statusOf: () => 'estimated' };

// trips across the area: Woodlands, Montclair, Yellowwood Park, Woodhaven, Clairwood, the CBD, Chatsworth
const PLACES = {
  woodlands: [30.9575, -29.9235],
  montclair: [30.9725, -29.9095],
  yellowwood: [30.935, -29.9255],
  woodhaven: [30.9335, -29.9035],
  clairwood: [30.9905, -29.9135],
  warwick: [31.0115, -29.8545],
  cbd: [31.0255, -29.8585],
  chatsworth: [30.8935, -29.9105],
};
const trips = [];
for (const [a, from] of Object.entries(PLACES)) {
  for (const [b, to] of Object.entries(PLACES)) {
    if (a === b) continue;
    for (const pref of ['change', 'walk', 'short']) {
      for (const o of plan(G, from, to, pref)) trips.push({ name: `${a} -> ${b} (${pref})`, o, to });
    }
  }
}

test('the sample trips find routes', () => {
  assert.ok(trips.length > 100, `only ${trips.length} options`);
  assert.ok(
    trips.some(t => t.o.changes > 0),
    'some trips change taxi',
  );
  assert.ok(
    trips.some(t => !t.o.walkOnly && t.o.changes === 0),
    'some trips are one taxi',
  );
});

test('no time words in anything the app says about a trip (owner rule since v0.10)', () => {
  for (const { name, o, to } of trips) {
    const words = [summary(o), viaSentence(o), changesText(o), bubbleLabel(o, hubName)];
    for (const s of buildSteps(o, { name: 'Destination', p: to }, lookups)) words.push(s.big, s.sub);
    for (const n of tripIcons(o)) if ('label' in n && n.label) words.push(n.label);
    for (const w of words) assert.doesNotMatch(w, TIME_WORDS, `${name}: "${w}"`);
  }
});

test('Go mode steps: taxi steps say how sure the line is and where to get off; the last step is arriving', () => {
  for (const { name, o, to } of trips) {
    const steps = buildSteps(o, { name: 'Warwick Taxi Rank', p: to }, lookups);
    const last = steps[steps.length - 1];
    assert.strictEqual(last.kind, 'arrive', name);
    assert.strictEqual(last.big, 'Warwick', `${name}: short name on the last step`);
    const taxis = steps.filter(s => s.kind === 'ride');
    assert.strictEqual(taxis.length, rides(o).length, name);
    for (const s of taxis) {
      assert.strictEqual(s.status, 'estimated', name);
      assert.ok(s.off, `${name}: says where to get off`);
      assert.match(s.big, /^Taxi toward /, name);
    }
    for (const s of steps) assert.ok(s.geom.length >= 1 && s.target.length === 2, name);
  }
});

test('each taxi step says how sure its own line is; walks and arriving say nothing about it', () => {
  const t = trips.find(x => x.o.changes === 1);
  const [first, second] = rides(t.o);
  const sure = { [first.line]: 'confirmed', [second.line]: 'disputed' };
  const steps = buildSteps(t.o, { name: 'X', p: t.to }, { ...lookups, statusOf: leg => sure[leg.line] || 'estimated' });
  assert.deepStrictEqual(
    steps.filter(s => s.kind === 'ride').map(s => s.status),
    ['confirmed', 'disputed'],
  );
  assert.ok(steps.filter(s => s.kind !== 'ride').every(s => s.status === undefined));
});

test('route bubbles: "Toward <sign>" for one taxi, "Via <where you change>" for a change (owner rule)', () => {
  for (const { name, o } of trips) {
    const label = bubbleLabel(o, hubName);
    if (o.walkOnly) assert.strictEqual(label, 'Walk', name);
    else if (o.changes) assert.match(label, /^Via \S/, name);
    else assert.match(label, /^Toward \S/, name);
  }
});

test('route bubbles on one map never read the same: a second line tells look-alikes apart', () => {
  let sets = 0;
  for (const [a, from] of Object.entries(PLACES)) {
    for (const [b, to] of Object.entries(PLACES)) {
      if (a === b) continue;
      for (const pref of ['change', 'walk', 'short']) {
        const opts = plan(G, from, to, pref);
        if (opts.length < 2) continue;
        sets++;
        const labels = bubbleLabels(opts, hubName);
        const read = labels.map(l => `${l.main} ${l.detail}`);
        assert.strictEqual(new Set(read).size, read.length, `${a} -> ${b} (${pref}): ${read.join(' / ')}`);
        labels.forEach((l, i) => assert.strictEqual(l.main, bubbleLabel(opts[i], hubName)));
        for (const l of labels) assert.ok(!TIME_WORDS.test(l.detail), l.detail);
      }
    }
  }
  assert.ok(sets > 50, `only ${sets} trips with more than one route`);
});

test('the icon row: starts with walking or a taxi, ends with the flag, never two links in a row', () => {
  for (const { name, o } of trips) {
    const nodes = tripIcons(o);
    assert.ok(['walk', 'taxi'].includes(nodes[0].type), name);
    assert.strictEqual(nodes[nodes.length - 1].type, 'flag', name);
    for (let i = 1; i < nodes.length; i++) {
      assert.ok(!(nodes[i].type === 'link' && nodes[i - 1].type === 'link'), `${name}: two links at ${i}`);
    }
    assert.strictEqual(nodes.filter(n => n.type === 'taxi').length, rides(o).length, name);
  }
});

test('small helpers', () => {
  assert.strictEqual(shortName('Warwick Taxi Rank'), 'Warwick');
  assert.strictEqual(shortName('Woodlands pick-up'), 'Woodlands');
  assert.strictEqual(shortName('Berea Road (Warwick ranks)'), 'Berea Road');
  assert.strictEqual(shortName(undefined), '');
  assert.strictEqual(orList(['A']), 'A');
  assert.strictEqual(orList(['A', 'B']), 'A or B');
  assert.strictEqual(orList(['A', 'B', 'C', 'D']), 'A, B or C');
  assert.strictEqual(plural(1, 'change'), '1 change');
  assert.strictEqual(plural(2, 'change'), '2 changes');
  assert.strictEqual(
    towardText({ toward: 'Warwick Taxi Rank', towards: ['Warwick Taxi Rank', 'Durban CBD'] }),
    'Warwick or Durban CBD',
  );
});

test('TIME_WORDS catches the words the owner ruled out', () => {
  for (const bad of ['5 min', '10 minutes', '1 hour', 'arrive by', 'leave at', 'fastest', 'ETA', '07:45']) {
    assert.match(bad, TIME_WORDS, bad);
  }
  for (const ok of ['Toward Warwick', 'Stand on Kenyon Howden Road', 'Mint Road', 'Minto Avenue', 'Shortest trip']) {
    assert.doesNotMatch(ok, TIME_WORDS, ok);
  }
});
