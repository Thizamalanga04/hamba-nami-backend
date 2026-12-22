import test from 'node:test';
import assert from 'node:assert';
import { KX, KY, dist, bearing, inBox, circle } from '../../web/js/geo.js';

const near = (a, b, tolerance, label) =>
  assert.ok(Math.abs(a - b) <= tolerance, label + ': ' + a + ' is not about ' + b);
const DURBAN = [30.97, -29.9];

test('a degree around Durban is about 96.5 km east-west and 110.5 km north-south', () => {
  near(KX, 96500, 100, 'KX');
  near(KY, 110540, 1, 'KY');
  near(dist(DURBAN, [DURBAN[0] + 1, DURBAN[1]]), KX, 1e-6, 'one degree east');
  near(dist(DURBAN, [DURBAN[0], DURBAN[1] + 1]), KY, 1e-6, 'one degree north');
  assert.strictEqual(dist(DURBAN, DURBAN), 0);
  assert.strictEqual(dist([30.9, -29.9], [31, -29.8]), dist([31, -29.8], [30.9, -29.9]));
});

test('bearing: 0 is north, 90 east, 180 (or -180) south, -90 west', () => {
  near(bearing(DURBAN, [DURBAN[0], DURBAN[1] + 0.01]), 0, 1e-9, 'north');
  near(bearing(DURBAN, [DURBAN[0] + 0.01, DURBAN[1]]), 90, 1e-9, 'east');
  near(Math.abs(bearing(DURBAN, [DURBAN[0], DURBAN[1] - 0.01])), 180, 1e-9, 'south');
  near(bearing(DURBAN, [DURBAN[0] - 0.01, DURBAN[1]]), -90, 1e-9, 'west');
});

test('inBox: inside, on the edge, outside and no point at all', () => {
  const box = [30.8, -30.0, 31.1, -29.8];
  assert.strictEqual(inBox(DURBAN, box), true);
  assert.strictEqual(inBox([30.8, -30.0], box), true);
  assert.strictEqual(inBox([28.04, -26.2], box), false);
  assert.strictEqual(inBox(null, box), false);
  assert.strictEqual(inBox(undefined, box), false);
});

test('circle: a closed ring, every point the radius away from the centre', () => {
  const ring = circle(DURBAN, 250, 24);
  assert.strictEqual(ring.length, 25);
  near(dist(ring[0], ring[ring.length - 1]), 0, 1e-6, 'closed');
  for (const p of ring) near(dist(DURBAN, p), 250, 1e-6, 'radius');
});
