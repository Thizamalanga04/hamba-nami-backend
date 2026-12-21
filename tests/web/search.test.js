const test = require('node:test'), assert = require('node:assert');
const S = require('../../web/js/search.js');
const idx = S.index(require('../../web/data/places.json'));
const montclair = [30.965, -29.92];

test('suburbs come first for their own name', () => {
  assert.strictEqual(S.search(idx, 'montclair', montclair)[0].kind, 's');
  assert.strictEqual(S.search(idx, 'woodlands', montclair)[0].name, 'Woodlands');
});
test('street short forms work: "kenyon howden rd"', () => {
  const r = S.search(idx, 'kenyon howden rd', montclair);
  assert.ok(r.length && /Kenyon Howden Road/.test(r[0].name), JSON.stringify(r[0]));
});
test('partial typing finds things: "chatsw"', () => {
  assert.ok(S.search(idx, 'chatsw', montclair).some(e => /Chatsworth/.test(e.name)));
});
test('ranks are searchable', () => {
  assert.ok(S.search(idx, 'taxi rank', montclair).some(e => e.kind === 'r'));
});
test('street + suburb narrows the street', () => {
  const r = S.search(idx, 'alamein montclair', montclair);
  assert.ok(r.length && /Alamein/.test(r[0].name));
});
test('nonsense returns nothing, empty returns nothing', () => {
  assert.deepStrictEqual(S.search(idx, 'zzqxw', montclair), []);
  assert.deepStrictEqual(S.search(idx, '   ', montclair), []);
});
test('closest finds a named thing near a point', () => {
  assert.ok(S.closest(idx, montclair, 'tps', 2000));
});

test('people say "Warwick" or "town" for the CBD taxi ranks', () => {
  for (const q of ['warwick', 'town', 'cbd']) assert.strictEqual(S.search(idx, q, montclair, 5)[0].kind, 'r', q + ' should find a taxi rank first');
});
