// Your trips (web/js/app/trips.js): which trip is which, counting days, trips that repeat, the trip you probably take
// now, keeping at most 50, and joining this phone's list with the account's backup.
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkTripsBody, LIMITS } from '../../web/js/shared/community-rules.js';
import {
  backupBody,
  checkTimes,
  checkTrips,
  dayNumber,
  findTrip,
  isRecurring,
  keepTrips,
  likelyNow,
  merge,
  noteTrip,
  reconcile,
  removeTrip,
  renameTrip,
  setSaved,
  tripId,
  TRIPS,
  yourTrips,
} from '../../web/js/app/trips.js';

/** Where the rider lives (Woodlands) and places they go. */
const HOME = /** @type {[number, number]} */ ([30.964, -29.9205]);
const WARWICK = { name: 'Warwick Junction', p: [31.0136, -29.8588], kind: 'rank' };
const CHATSWORTH = { name: 'Chatsworth Centre', p: [30.9, -29.9], kind: 'shop' };
const MONTCLAIR = { name: 'Montclair', p: [30.97, -29.91], kind: 'suburb' };
const DAY = 20808; // 22 December 2026

/** A rider at home going to Warwick, from "where I am". */
const commute = (here = HOME) => ({ from: null, to: WARWICK, here });
const empty = () => ({ trips: [], times: {} });

/** Start the same trip on each of these [day, hour]s. */
function startOn(ends, starts, before = empty()) {
  let log = before;
  for (const [day, hour] of starts) log = noteTrip(log, ends, { day, hour });
  return log;
}

/** A plain trip for tests of keeping and joining. */
const trip = (id, more = {}) => ({ id, from: null, to: WARWICK, saved: false, n: 1, d: 1, last: DAY, ...more });

test('day numbers follow the rider’s own calendar', () => {
  assert.equal(dayNumber(new Date(2026, 11, 22, 0, 5)), dayNumber(new Date(2026, 11, 22, 23, 55)));
  assert.equal(dayNumber(new Date(2026, 11, 23, 0, 5)) - dayNumber(new Date(2026, 11, 22, 23, 55)), 1);
  assert.ok(Number.isInteger(dayNumber(new Date(2026, 11, 22, 13, 0))));
});

test('trip ids: the same trip on different days is one trip, other starts or destinations are not', () => {
  const id = tripId(commute());
  assert.match(id, /^[a-z0-9-]{4,40}$/, 'an id the server accepts (checkTrip)');
  assert.equal(tripId(commute([30.9641, -29.9204])), id, 'GPS wandering a few metres');
  assert.equal(tripId({ ...commute(), to: { ...WARWICK, name: '  warwick   JUNCTION ' } }), id, 'case and spaces');
  assert.equal(tripId({ ...commute(), to: { ...WARWICK, p: [31.01362, -29.85878] } }), id, 'same stop, chosen again');
  assert.notEqual(tripId({ ...commute(), to: CHATSWORTH }), id, 'another destination');
  assert.notEqual(tripId(commute([30.99, -29.95])), id, 'from somewhere 3 km away');
  assert.notEqual(tripId({ from: MONTCLAIR, to: WARWICK, here: HOME }), id, 'from a chosen place');
  assert.equal(
    tripId({ from: MONTCLAIR, to: WARWICK, here: HOME }),
    tripId({ from: MONTCLAIR, to: WARWICK, here: null }),
    'a chosen start does not depend on where the rider is',
  );
});

test('a commute counted in the next square (GPS near the edge) is still found', () => {
  // 30.9649 rounds to square 3096, 30.9651 to 3097: a few metres apart, two squares
  const first = startOn(commute([30.9649, -29.9205]), [[DAY, 7]]);
  const found = findTrip(first.trips, commute([30.9651, -29.9205]));
  assert.equal(found && found.id, first.trips[0].id);
  const next = startOn(commute([30.9651, -29.9205]), [[DAY + 1, 7]], first);
  assert.equal(next.trips.length, 1);
  assert.equal(next.trips[0].d, 2);
  assert.equal(findTrip(first.trips, commute([30.99, -29.95])), null, 'not from 3 km away');
});

test('starting a trip counts starts, and days only once a day', () => {
  let log = startOn(commute(), [[DAY, 7]]);
  assert.deepEqual(
    { n: log.trips[0].n, d: log.trips[0].d, last: log.trips[0].last, saved: log.trips[0].saved },
    { n: 1, d: 1, last: DAY, saved: false },
  );
  assert.equal(isRecurring(log.trips[0]), false);
  log = startOn(commute(), [[DAY, 8]], log); // Go pressed again the same day
  assert.deepEqual([log.trips[0].n, log.trips[0].d], [2, 1]);
  assert.equal(log.times[log.trips[0].id][8], 0, 'the same day counts one hour only');
  log = startOn(commute(), [[DAY + 1, 7]], log);
  assert.deepEqual([log.trips[0].n, log.trips[0].d, log.trips[0].last], [3, 2, DAY + 1]);
  assert.equal(isRecurring(log.trips[0]), true, 'started on 2 different days');
  assert.equal(log.times[log.trips[0].id][7], 2);
  log = startOn(commute(), [[DAY - 5, 7]], log); // the phone's clock went back
  assert.deepEqual([log.trips[0].n, log.trips[0].d, log.trips[0].last], [4, 2, DAY + 1]);
});

test('start hours are halved after many days, so a new routine takes over', () => {
  const starts = [];
  for (let i = 0; i <= TRIPS.maxTimes; i++) starts.push([DAY + i, 7]);
  const log = startOn(commute(), starts);
  const counts = log.times[log.trips[0].id];
  assert.ok(counts[7] <= TRIPS.maxTimes / 2 + 1, String(counts[7]));
  assert.ok(counts.every(c => Number.isInteger(c) && c >= 0));
});

test('the trip you probably take now: usual hour within one hour, from about here, not where you are', () => {
  const log = startOn(commute(), [
    [DAY, 7],
    [DAY + 1, 7],
  ]);
  const id = log.trips[0].id;
  for (const hour of [6, 7, 8]) assert.equal(likelyNow(log, { hour, here: HOME })?.id, id, `at ${hour}`);
  assert.equal(likelyNow(log, { hour: 9, here: HOME }), null, 'two hours later');
  assert.equal(likelyNow(log, { hour: 7 }), log.trips[0], 'position unknown: the hour is enough');
  assert.equal(likelyNow(log, { hour: 7, here: [30.99, -29.95] }), null, 'somewhere else, 3 km away');
  assert.equal(likelyNow(log, { hour: 7, here: [31.0137, -29.8589] }), null, 'already at Warwick');
  assert.equal(likelyNow(startOn(commute(), [[DAY, 7]]), { hour: 7, here: HOME }), null, 'one day is not a habit');
});

test('around midnight the hours wrap, and an odd late trip is not a habit', () => {
  const late = startOn(commute(), [
    [DAY, 23],
    [DAY + 1, 0],
  ]);
  assert.ok(likelyNow(late, { hour: 0, here: HOME }));
  assert.ok(likelyNow(late, { hour: 23, here: HOME }));
  const starts = [];
  for (let i = 0; i < 10; i++) starts.push([DAY + i, 7]);
  const habit = startOn(commute(), [...starts, [DAY + 20, 17], [DAY + 21, 17]]);
  assert.equal(likelyNow(habit, { hour: 17, here: HOME }), null, '2 of 12 days');
});

test('a trip from a chosen start is suggested near that start; the most usual trip wins', () => {
  const fromMontclair = { from: MONTCLAIR, to: CHATSWORTH, here: HOME };
  let log = startOn(fromMontclair, [
    [DAY, 7],
    [DAY + 1, 7],
  ]);
  assert.equal(likelyNow(log, { hour: 7, here: [30.9701, -29.9101] })?.to.name, 'Chatsworth Centre');
  assert.equal(likelyNow(log, { hour: 7, here: [31.05, -29.85] }), null, 'far from Montclair');
  log = startOn(
    commute(),
    [
      [DAY, 7],
      [DAY + 1, 7],
      [DAY + 2, 7],
    ],
    log,
  );
  assert.equal(likelyNow(log, { hour: 7 })?.to.name, 'Warwick Junction', '3 days beats 2');
});

test('star and unstar a trip; a starred trip never started is forgotten when unstarred', () => {
  let result = setSaved([], commute(), true);
  assert.ok(!('error' in result));
  assert.deepEqual(
    { ...result.trips[0], id: '' },
    { id: '', from: null, to: WARWICK, saved: true, n: 0, d: 0, last: 0 },
  );
  assert.equal(findTrip(result.trips, commute())?.saved, true);
  const unsaved = setSaved(result.trips, commute(), false);
  assert.ok(!('error' in unsaved));
  assert.deepEqual(unsaved.trips, []);

  const taken = startOn(commute(), [[DAY, 7]]);
  result = setSaved(taken.trips, commute(), true);
  assert.ok(!('error' in result));
  assert.deepEqual([result.trips.length, result.trips[0].saved, result.trips[0].n], [1, true, 1]);
  const kept = setSaved(result.trips, commute(), false);
  assert.ok(!('error' in kept));
  assert.deepEqual([kept.trips.length, kept.trips[0].saved], [1, false], 'a trip taken is still counted');
});

test(`at most ${LIMITS.trips} trips: saved and most used kept; no more than ${LIMITS.trips} saved`, () => {
  const many = [];
  for (let i = 0; i < LIMITS.trips; i++) many.push(trip(`trip-${i}`, { d: 2 + i, n: 2 + i }));
  many.push(trip('trip-starred', { saved: true, n: 0, d: 0, last: 0 }));
  many.push(trip('trip-once'));
  const kept = keepTrips(many);
  assert.equal(kept.length, LIMITS.trips);
  assert.ok(
    kept.some(t => t.id === 'trip-starred'),
    'saved stays',
  );
  assert.ok(!kept.some(t => t.id === 'trip-once'), 'least used goes');
  assert.ok(!kept.some(t => t.id === 'trip-0'));

  const full = [];
  for (let i = 0; i < LIMITS.trips; i++) full.push(trip(`trip-${i}`, { saved: true }));
  const refused = setSaved(full, { from: null, to: CHATSWORTH, here: HOME }, true);
  assert.ok('error' in refused && /up to 50/.test(refused.error));
  const noted = noteTrip({ trips: full, times: {} }, { from: null, to: CHATSWORTH, here: HOME }, { day: DAY, hour: 7 });
  assert.equal(noted.trips.length, LIMITS.trips);
});

test('rename (made safe), delete (with its start hours), and the list the rider sees', () => {
  let log = startOn(commute(), [
    [DAY, 7],
    [DAY + 1, 7],
  ]);
  const id = log.trips[0].id;
  let trips = renameTrip(log.trips, id, '  To work 0825551234 ');
  assert.equal(trips[0].name, 'To work [number removed]');
  trips = renameTrip(trips, id, '');
  assert.equal('name' in trips[0], false, 'an empty name goes back to the destination');
  trips = renameTrip(trips, id, 'Warwick Junction');
  assert.equal('name' in trips[0], false);

  const saved = setSaved(trips, { from: null, to: CHATSWORTH, here: HOME }, true);
  assert.ok(!('error' in saved));
  log = startOn({ from: null, to: MONTCLAIR, here: HOME }, [[DAY, 9]], { trips: saved.trips, times: log.times });
  assert.deepEqual(
    yourTrips(log.trips).map(t => t.to.name),
    ['Chatsworth Centre', 'Warwick Junction'],
    'saved first, then repeating; a one-off trip is not shown',
  );
  const gone = removeTrip(log, id);
  assert.equal(findTrip(gone.trips, commute()), null);
  assert.equal(gone.times[id], undefined);
});

test('trips and start hours read back from the phone: damaged ones left out', () => {
  const good = trip('trip-good');
  assert.deepEqual(checkTrips([good, { id: 'BAD!' }, good, null, 'x']), [good]);
  assert.deepEqual(checkTrips('nope'), []);
  const hours = new Array(24).fill(0);
  assert.deepEqual(checkTimes({ 'trip-good': hours, 'trip-gone': hours }, [good]), { 'trip-good': hours });
  assert.deepEqual(checkTimes({ 'trip-good': [1, 2] }, [good]), {});
  assert.deepEqual(checkTimes({ 'trip-good': hours.map(() => -1) }, [good]), {});
  assert.deepEqual(checkTimes([], [good]), {});
});

test('joining with the backup: every trip once, higher counts, later day, saved on either, this phone’s name', () => {
  const local = [trip('trip-both', { n: 5, d: 2, last: DAY, name: 'Work' }), trip('trip-phone')];
  const remote = [trip('trip-both', { n: 3, d: 4, last: DAY + 2, saved: true, name: 'Job' }), trip('trip-backup')];
  const joined = merge(local, remote);
  assert.deepEqual(
    joined.map(t => t.id),
    ['trip-both', 'trip-phone', 'trip-backup'],
  );
  assert.deepEqual(joined[0], trip('trip-both', { n: 5, d: 4, last: DAY + 2, saved: true, name: 'Work' }));
  assert.equal(merge([trip('trip-both')], remote)[0].name, 'Job', 'the backup’s name when the phone has none');
  // what a join does to deletions: a trip deleted on this phone comes back from a copy that still has it
  assert.ok(merge([], remote).some(t => t.id === 'trip-both'));
});

test('reading the backup: this phone wins when nobody else wrote since; otherwise the two are joined', () => {
  const phoneTrips = [trip('trip-a')];
  const backupTrips = [trip('trip-a'), trip('trip-deleted-here')];
  const home = { name: 'Home', p: HOME, kind: 'pin' };
  const work = { name: 'Warwick Junction', p: WARWICK.p, kind: 'rank' };

  const mine = reconcile(
    { trips: phoneTrips, places: {}, dirty: true, synced: 1000 },
    { trips: backupTrips, places: {}, updated: 1000 },
  );
  assert.deepEqual(
    mine.trips.map(t => t.id),
    ['trip-a'],
    'a deletion on this phone is kept',
  );
  assert.equal(mine.send, true);

  const joined = reconcile(
    { trips: phoneTrips, places: { home }, dirty: true, synced: 1000 },
    { trips: backupTrips, places: { home: { ...home, name: 'Old home' }, work }, updated: 2000 },
  );
  assert.deepEqual(
    joined.trips.map(t => t.id),
    ['trip-a', 'trip-deleted-here'],
    'another phone wrote: join',
  );
  assert.deepEqual(joined.places, { home, work }, 'Home from this phone, Work from the backup');
  assert.equal(joined.send, true, 'the backup has another Home');

  const same = reconcile(
    { trips: backupTrips, places: { work }, dirty: false, synced: 2000 },
    { trips: [...backupTrips].reverse(), places: { work }, updated: 2000 },
  );
  assert.equal(same.send, false, 'nothing new: nothing sent');
});

test('the backup body is what the server accepts, and always fits', () => {
  const log = startOn(commute(), [
    [DAY, 7],
    [DAY + 1, 7],
  ]);
  const body = backupBody(log.trips, { home: { name: 'Home', p: HOME, kind: 'pin' } }, 1766400000000);
  const checked = checkTripsBody(JSON.parse(JSON.stringify(body)));
  assert.ok(!('error' in checked));
  assert.deepEqual(checked.trips, log.trips);
  assert.equal(checked.places.home?.name, 'Home');
  assert.equal(JSON.stringify(body).includes('times'), false, 'start hours never leave the phone');

  // the longest trips possible: 80-character names full of quotes (each doubles in JSON) and second lines
  const long = '"'.repeat(LIMITS.placeName);
  const place = { name: long, sub: long, p: WARWICK.p, kind: 'k'.repeat(12) };
  const big = [];
  for (let i = 0; i < LIMITS.trips; i++) big.push(trip(`trip-${i}`, { from: place, to: place, name: long, n: i }));
  big[0].saved = true;
  const fitted = backupBody(big, { home: place, work: place }, 1766400000000);
  assert.ok(JSON.stringify(fitted).length <= LIMITS.tripsBodyChars);
  assert.ok(
    fitted.trips.some(t => t.id === 'trip-0'),
    'saved trips are kept',
  );
  assert.ok(!('error' in checkTripsBody(fitted)));
});
