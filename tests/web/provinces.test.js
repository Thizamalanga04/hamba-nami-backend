import test from 'node:test';
import assert from 'node:assert';
import { PROVINCE_NAMES, provinceAt } from '../../web/js/shared/provinces.js';

test('provinceAt(): each province from one of its towns, and null outside South Africa', () => {
  const towns = {
    KZN: [
      [31.03, -29.86],
      [30.88, -29.97],
      [30.39, -29.6],
    ], // Durban, Umlazi, Pietermaritzburg
    GP: [
      [28.05, -26.2],
      [28.19, -25.75],
    ], // Johannesburg, Pretoria
    WC: [[18.42, -33.92]], // Cape Town
    EC: [
      [25.6, -33.96],
      [27.91, -33.02],
    ], // Gqeberha, East London
    FS: [[26.21, -29.12]], // Bloemfontein
    LP: [[29.45, -23.9]], // Polokwane
    MP: [[30.97, -25.47]], // Mbombela
    NC: [[24.76, -28.74]], // Kimberley
    NW: [[25.64, -25.86]], // Mahikeng
  };
  for (const [code, points] of Object.entries(towns)) {
    for (const p of points) assert.strictEqual(provinceAt(p), code, `${p} is in ${PROVINCE_NAMES[code]}`);
  }
  // on the coast too: the map data's coastline lies a little inland in places
  const coast = {
    WC: [
      [18.384, -33.914],
      [18.83, -34.115],
      [19.235, -34.418],
      [18.03, -33.093],
      [18.469, -34.108],
    ],
    KZN: [
      [30.37, -30.857],
      [31.21, -29.535],
      [30.45, -30.74],
      [32.06, -28.79],
      [31.045, -29.857],
    ],
    EC: [
      [24.92, -34.05],
      [27.91, -33.015],
    ],
    NC: [[16.87, -29.25]],
  };
  for (const [code, points] of Object.entries(coast)) {
    for (const p of points) assert.strictEqual(provinceAt(p), code, `${p} on the coast is in ${PROVINCE_NAMES[code]}`);
  }
  for (const p of [
    [27.48, -29.31],
    [31.13, -26.31],
    [0, 0],
    [17.08, -22.56],
    [32.57, -25.97],
    [25.91, -24.65],
  ]) {
    assert.strictEqual(
      provinceAt(p),
      null,
      `${p} (Maseru, Mbabane, the sea, Windhoek, Maputo, Gaborone) is not in South Africa`,
    );
  }
  for (const bad of [null, [], ['a', 'b'], [NaN, 1], 'KZN']) assert.strictEqual(provinceAt(bad), null);
});

test('provinceAt() is quick: a point far from every province is ruled out by boxes', () => {
  const start = performance.now();
  for (let i = 0; i < 1500; i++) provinceAt([28 + (i % 50) * 0.001, -29.4 - (i % 30) * 0.001]); // Lesotho
  assert.ok(performance.now() - start < 200, '1500 points in Lesotho take under 0.2 s');
});
