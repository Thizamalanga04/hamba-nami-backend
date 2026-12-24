// Ride recordings: privacy rules (only good fixes, both ends cut off, nothing kept too long) and the GPX file.
// Run: node --test tests/web
import test from 'node:test';
import assert from 'node:assert';
import { dist } from '../../web/js/geo.js';
import {
  addFix,
  addReport,
  countFix,
  distToPath,
  finishRecording,
  isFresh,
  isRecording,
  newRecording,
  onLineShare,
  thinTrack,
  toGPX,
  trimEnds,
} from '../../web/js/app/recorder.js';

const T0 = Date.UTC(2026, 11, 1, 6, 0, 0);
const ride = { line: 'L1', lineName: 'Woodlands → Warwick <Rank>', boardRoad: 'Kenyon Howden Road' };

/** A straight drive north from Woodlands, one fix every `step` metres and 5 s. */
function drive(rec, metres, step = 20) {
  const start = [30.9575, -29.9235];
  for (let d = 0, i = 0; d <= metres; d += step, i++) {
    addFix(rec, { longitude: start[0], latitude: start[1] + d / 110540, accuracy: 10 }, T0 + i * 5000);
  }
  return rec;
}

test('keeps only accurate fixes, and not every one while standing still', () => {
  const rec = newRecording(ride, T0);
  assert.strictEqual(addFix(rec, { longitude: 30.95, latitude: -29.92, accuracy: 80 }, T0), false, 'too vague');
  assert.strictEqual(addFix(rec, { longitude: 30.95, latitude: -29.92, accuracy: 10 }, T0), true);
  assert.strictEqual(addFix(rec, { longitude: 30.95, latitude: -29.92, accuracy: 10 }, T0 + 3000), false, 'same spot');
  assert.strictEqual(
    addFix(rec, { longitude: 30.95, latitude: -29.92, accuracy: 10 }, T0 + 11000),
    true,
    'still there later',
  );
  assert.strictEqual(rec.pts.length, 2);
  assert.deepStrictEqual(Object.keys(rec).sort(), ['board', 'line', 'lineName', 'pts', 'reports', 'started']);
});

test("the first and last 200 m are cut off, so nobody's home or work shows", () => {
  const rec = drive(newRecording(ride, T0), 2000);
  const first = rec.pts[0];
  const last = rec.pts[rec.pts.length - 1];
  const kept = trimEnds(rec.pts);
  assert.ok(dist(first, kept[0]) >= 200, 'start trimmed');
  assert.ok(dist(last, kept[kept.length - 1]) >= 200, 'end trimmed');
  assert.ok(dist(kept[0], kept[kept.length - 1]) > 1400, 'the middle is kept');
});

test('a short ride is not kept at all', () => {
  assert.strictEqual(finishRecording(drive(newRecording(ride, T0), 500), T0), null);
  assert.strictEqual(finishRecording(newRecording(ride, T0), T0), null);
});

test('what is stored is already trimmed and dated', () => {
  const rec = drive(newRecording(ride, T0), 3000);
  const kept = finishRecording(rec, T0 + 1);
  assert.ok(kept);
  assert.strictEqual(kept.savedAt, T0 + 1);
  assert.ok(kept.pts.length < rec.pts.length);
  assert.ok(dist(rec.pts[0], kept.pts[0]) >= 200);
});

test('unsent rides are forgotten after a week', () => {
  const kept = finishRecording(drive(newRecording(ride, T0), 3000), T0);
  assert.strictEqual(isFresh(kept, T0 + 6 * 86400e3), true);
  assert.strictEqual(isFresh(kept, T0 + 8 * 86400e3), false);
  assert.strictEqual(isFresh(null, T0), false);
  assert.strictEqual(isFresh({ ...kept, savedAt: undefined }, T0), false, 'old format without a date');
});

test('the GPX file is valid XML text: names escaped, says what it is', () => {
  const kept = finishRecording(drive(newRecording(ride, T0), 3000), T0);
  kept.reports.push({ kind: 'queue', p: kept.pts[3] });
  const gpx = toGPX(kept);
  assert.match(gpx, /^<\?xml version="1.0"/);
  assert.ok(gpx.includes('Woodlands → Warwick &lt;Rank&gt;'));
  assert.ok(!gpx.includes('<Rank>'));
  assert.match(gpx, /taxi part only; first and last 200 m removed/);
  assert.strictEqual(gpx.match(/<trkpt /g).length, kept.pts.length);
  assert.strictEqual(gpx.match(/<wpt /g).length, 1);
});

test('a report never shows a place the trimming removed: it is pinned to the kept track or left out', () => {
  const rec = drive(newRecording(ride, T0), 1500);
  const at = metres => [30.9575, -29.9235 + metres / 110540];
  addReport(rec, 'queue', at(50)); // inside the cut-off start
  addReport(rec, 'full', [at(700)[0] + 0.00003, at(700)[1]]); // beside the road, mid-ride
  addReport(rec, 'none', at(1480)); // inside the cut-off end (e.g. the destination)
  addReport(rec, 'blocked', [31.05, -29.85]); // nowhere near the ride
  const kept = finishRecording(rec, T0 + 3600e3);
  assert.deepStrictEqual(
    kept.reports.map(r => r.kind),
    ['full'],
  );
  const onTrack = kept.pts.some(q => q[0] === kept.reports[0].p[0] && q[1] === kept.reports[0].p[1]);
  assert.ok(onTrack, 'the report sits exactly on a kept point of the track');
  for (const r of kept.reports) {
    assert.ok(dist(r.p, at(0)) > 190 && dist(r.p, at(1500)) > 190, 'never within the trimmed ends');
  }
  assert.ok(!toGPX(kept).includes(String(at(1480)[1])), 'the end point is not in the file');
});

test('"Route was wrong" goes into the file as words, without a place', () => {
  const rec = drive(newRecording(ride, T0), 1500);
  rec.wrong = true;
  const gpx = toGPX(finishRecording(rec, T0));
  assert.match(gpx, /The rider said the taxi went another way\./);
  assert.strictEqual((gpx.match(/<wpt /g) || []).length, 0);
});

test('only stored recordings are accepted from storage', () => {
  const kept = finishRecording(drive(newRecording(ride, T0), 1500), T0);
  assert.ok(isRecording(kept));
  for (const bad of [null, 'x', {}, { lineName: 'a', started: 'b', pts: 'no', reports: [] }]) {
    assert.ok(!isRecording(bad), JSON.stringify(bad));
  }
});

/* ---------- the rating after a trip: how much of the ride was on the taxi line ---------- */

/** A taxi line running north from Woodlands, about 2 km. */
const LINE = [
  [30.9575, -29.9235],
  [30.9575, -29.914],
  [30.9575, -29.905],
];
const east = m => m / (111320 * Math.cos((29.91 * Math.PI) / 180));

test('distance to a path: along it 0, beside it the gap, past its end the distance to the end', () => {
  assert.ok(distToPath([30.9575, -29.91], LINE) < 0.5);
  assert.ok(Math.abs(distToPath([30.9575 + east(50), -29.91], LINE) - 50) < 1);
  assert.ok(Math.abs(distToPath([30.9575, -29.9235 - 100 / 110540], LINE) - 100) < 1);
  assert.ok(Math.abs(distToPath([30.9575 + east(30), -29.92], [[30.9575, -29.92]]) - 30) < 1); // one point
});

test('the share of fixes on the line: within 80 m counts, bad fixes are not counted, too few says nothing', () => {
  const step = {};
  const fix = (dx, accuracy = 10) =>
    countFix(step, { longitude: 30.9575 + east(dx), latitude: -29.91, accuracy }, LINE);
  fix(0);
  fix(40);
  fix(79);
  assert.equal(onLineShare(step), undefined, 'three fixes are too few to say');
  fix(200); // a different road
  fix(0, 500); // too rough to count
  assert.equal(onLineShare(step), undefined);
  fix(10);
  assert.deepEqual(step, { fixes: 5, onLine: 4 });
  assert.equal(onLineShare(step), 0.8);
  const off = {};
  for (let i = 0; i < 6; i++) countFix(off, { longitude: 30.9575 + east(300), latitude: -29.91, accuracy: 10 }, LINE);
  assert.equal(onLineShare(off), 0);
  // only a count is kept: no place
  assert.deepEqual(Object.keys(off), ['fixes']);
});

test('a long ride is thinned to at most the points the server takes, keeping its first and last point', () => {
  const pts = Array.from({ length: 4001 }, (_, i) => [i, i]);
  const thin = thinTrack(pts, 1500);
  assert.equal(thin.length, 1500);
  assert.deepEqual(thin[0], [0, 0]);
  assert.deepEqual(thin[1499], [4000, 4000]);
  for (let i = 1; i < thin.length; i++) assert.ok(thin[i][0] > thin[i - 1][0]);
  const short = [[1, 1]];
  assert.notEqual(thinTrack(short, 5), short);
  assert.deepEqual(thinTrack(short, 5), short);
});
