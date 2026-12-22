import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { index, search, closest, norm } from '../../web/js/search.js';
import { dist } from '../../web/js/geo.js';

const idx = index(JSON.parse(readFileSync(new URL('../../web/data/places.json', import.meta.url), 'utf8')));
const montclair = [30.965, -29.92];

test('suburbs come first for their own name', () => {
  assert.strictEqual(search(idx, 'montclair', montclair)[0].kind, 's');
  assert.strictEqual(search(idx, 'woodlands', montclair)[0].name, 'Woodlands');
});
test('street short forms work: "kenyon howden rd"', () => {
  const r = search(idx, 'kenyon howden rd', montclair);
  assert.ok(r.length && /Kenyon Howden Road/.test(r[0].name), JSON.stringify(r[0]));
});
test('partial typing finds things: "chatsw"', () => {
  assert.ok(search(idx, 'chatsw', montclair).some(e => /Chatsworth/.test(e.name)));
});
test('ranks are searchable', () => {
  assert.ok(search(idx, 'taxi rank', montclair).some(e => e.kind === 'r'));
});
test('street + suburb narrows the street', () => {
  const r = search(idx, 'alamein montclair', montclair);
  assert.ok(r.length && /Alamein/.test(r[0].name));
});
test('nonsense returns nothing, empty returns nothing', () => {
  assert.deepStrictEqual(search(idx, 'zzqxw', montclair), []);
  assert.deepStrictEqual(search(idx, '   ', montclair), []);
});
test('closest finds a named thing near a point', () => {
  assert.ok(closest(idx, montclair, 'tps', 2000));
});

test('people say "Warwick" or "town" for the CBD taxi ranks', () => {
  for (const q of ['warwick', 'town', 'cbd']) {
    assert.strictEqual(search(idx, q, montclair, 5)[0].kind, 'r', q + ' should find a taxi rank first');
  }
});

test('closer places rank higher when the name matches equally well', () => {
  const near = search(idx, 'montclair road', montclair, 25).filter(e => e.name === 'Montclair Road');
  assert.ok(near.length >= 2, 'needs two streets of the same name');
  const metres = e => dist([e.lon, e.lat], montclair);
  assert.ok(metres(near[0]) <= metres(near[1]));
});

test('norm: lower case, no accents or punctuation, single spaces', () => {
  assert.strictEqual(norm('  Café  St.-Joseph’s  '), 'cafe st joseph s');
  assert.strictEqual(norm(null), '');
});

test('closest says nothing when nothing is that close, and respects the kinds asked for', () => {
  assert.strictEqual(closest(idx, [28.04, -26.2], '', 200), null);
  const rank = closest(idx, montclair, 'r', 20000);
  assert.strictEqual(rank.kind, 'r');
});
