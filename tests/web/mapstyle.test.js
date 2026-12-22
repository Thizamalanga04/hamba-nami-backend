import test from 'node:test';
import assert from 'node:assert';
import { build, colors } from '../../web/js/mapstyle.js';

const BASE = 'https://example.org/app/';

test('our own tiles and fonts are found next to the page', () => {
  const style = build(BASE);
  assert.strictEqual(style.version, 8);
  assert.deepStrictEqual(style.sources.b.tiles, ['https://example.org/app/tiles/{z}/{x}/{y}.pbf']);
  assert.strictEqual(style.glyphs, 'https://example.org/app/fonts/{fontstack}/{range}.pbf');
  assert.match(style.sources.b.attribution, /OpenStreetMap/, 'the ODbL credit must stay');
});

test('TILES_URL from config.js serves the tiles from somewhere else', () => {
  const style = build(BASE, { TILES_URL: 'https://tiles.example.com/{z}/{x}/{y}.pbf' });
  assert.deepStrictEqual(style.sources.b.tiles, ['https://tiles.example.com/{z}/{x}/{y}.pbf']);
  assert.deepStrictEqual(build(BASE, {}).sources.b.tiles, build(BASE).sources.b.tiles);
});

test('every layer has its own id; roads are drawn under the labels and over the land', () => {
  const ids = build(BASE).layers.map(l => l.id);
  assert.strictEqual(new Set(ids).size, ids.length);
  assert.strictEqual(ids[0], 'bg');
  assert.ok(ids.indexOf('case-highway') < ids.indexOf('road-path'), 'all road edges come before the roads');
  assert.ok(ids.indexOf('road-highway') < ids.indexOf('road-label'));
  assert.strictEqual(build(BASE).layers[0].paint['background-color'], colors.land);
});
