// How sure the app says a taxi line is (web/js/app/status.js). Run: node --test tests/web/status.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  countWords,
  decisionWords,
  linesToCheck,
  lineStatus,
  spokenStatus,
  permitExpired,
  STATUS,
  statusBadge,
  statusTag,
  tripStatus,
} from '../../web/js/app/status.js';
import { TIME_WORDS } from '../../web/js/app/trip.js';

/** 15 June 2026, midday in Durban. */
const NOW = Date.UTC(2026, 5, 15, 10);
const review = (s, y = 0, n = 0) => ({ s, y, n });

test('a line nobody checked, or one we do not know, is an estimate', () => {
  assert.equal(lineStatus({ status: 'estimated' }, NOW), 'estimated');
  assert.equal(lineStatus({}, NOW), 'estimated');
  assert.equal(lineStatus(null, NOW), 'estimated');
  assert.equal(lineStatus(undefined, NOW), 'estimated');
  assert.equal(lineStatus({ status: 'estimated', review: review('open', 2, 1) }, NOW), 'estimated');
  assert.equal(lineStatus({ status: 'estimated', review: review('none') }, NOW), 'estimated');
  assert.equal(lineStatus({ status: 'something new' }, NOW), 'estimated');
});

test('riders confirm a line by vote; a way riders suggested and the owner published is confirmed too', () => {
  assert.equal(lineStatus({ status: 'estimated', review: review('confirmed', 5, 0) }, NOW), 'confirmed');
  assert.equal(lineStatus({ status: 'confirmed' }, NOW), 'confirmed');
  assert.equal(lineStatus({ status: 'confirmed', review: review('open', 1, 1) }, NOW), 'confirmed');
});

test('a line from a taxi permit counts as verified until the permit runs out', () => {
  assert.equal(lineStatus({ status: 'verified', permit: { validUntil: '2026-06' } }, NOW), 'verified');
  assert.equal(lineStatus({ status: 'permit' }, NOW), 'verified', 'permit routes from before v0.15 have no end date');
  assert.equal(lineStatus({ status: 'verified', permit: { validUntil: '' } }, NOW), 'verified');
  const expired = { status: 'verified', permit: { validUntil: '2026-05' } };
  assert.equal(lineStatus(expired, NOW), 'estimated', 'an expired permit proves nothing any more');
  assert.equal(lineStatus({ ...expired, review: review('confirmed', 4, 0) }, NOW), 'confirmed');
});

test('riders disputing a line comes before everything else, even a permit', () => {
  for (const status of ['estimated', 'permit', 'verified', 'confirmed']) {
    assert.equal(lineStatus({ status, review: review('disputed', 0, 4) }, NOW), 'disputed', status);
  }
});

test('a permit is valid to the end of its last month, Durban time', () => {
  const until = { validUntil: '2026-06' };
  assert.equal(permitExpired(until, Date.UTC(2026, 5, 30, 21, 59)), false, '23:59 on 30 June in Durban');
  assert.equal(permitExpired(until, Date.UTC(2026, 5, 30, 22, 0)), true, 'midnight on 1 July in Durban');
  assert.equal(permitExpired({ validUntil: '2026-12' }, Date.UTC(2026, 11, 31, 12)), false, 'December rolls over');
  assert.equal(permitExpired({ validUntil: '2026-12' }, Date.UTC(2027, 0, 1, 12)), true);
  for (const unreadable of [null, undefined, {}, { validUntil: '' }, { validUntil: 'soon' }, { validUntil: 202606 }]) {
    assert.equal(permitExpired(unreadable, NOW), false, JSON.stringify(unreadable));
  }
});

test('a trip is only as sure as its least sure taxi', () => {
  const est = { status: 'estimated' };
  const ok = { status: 'confirmed' };
  const permit = { status: 'verified' };
  const wrong = { status: 'verified', review: review('disputed', 0, 3) };
  assert.equal(tripStatus([], NOW), null, 'walking only');
  assert.equal(tripStatus([permit], NOW), 'verified');
  assert.equal(tripStatus([permit, permit], NOW), 'verified');
  assert.equal(tripStatus([ok, permit], NOW), 'confirmed');
  assert.equal(tripStatus([permit, est], NOW), 'estimated');
  assert.equal(tripStatus([ok, wrong], NOW), 'disputed');
  assert.equal(tripStatus([est, wrong], NOW), 'disputed');
  assert.equal(tripStatus([null], NOW), 'estimated');
});

test('list tags: a short visible tag, the whole words for screen readers', () => {
  const tag = kind => {
    const line = {
      estimated: { status: 'estimated' },
      confirmed: { status: 'confirmed' },
      verified: { status: 'verified' },
      disputed: { review: review('disputed', 0, 3) },
    }[kind];
    return statusTag(line).value;
  };
  assert.match(tag('estimated'), /class="tagx est" aria-hidden="true">EST\.<\/span/);
  assert.match(tag('estimated'), /<span class="sr-only">, estimated<\/span>/);
  assert.match(tag('confirmed'), /class="tagx ok" aria-hidden="true"><svg[^>]*><use href="#i-check">/);
  assert.match(tag('confirmed'), /, confirmed by riders</);
  assert.match(tag('verified'), />PERMIT</);
  assert.match(tag('verified'), /, from a taxi permit</);
  assert.match(tag('disputed'), />CHECK</);
  assert.match(tag('disputed'), /, riders say this may be wrong</);
});

test('badges: the words the owner chose, an icon before the words when there is one', () => {
  assert.equal(statusBadge('estimated').value, '<span class="sure est">ESTIMATED</span>');
  assert.equal(statusBadge('estimated', { route: true }).value, '<span class="sure est">ESTIMATED ROUTE</span>');
  assert.match(
    statusBadge('confirmed').value,
    /^<span class="sure ok"><svg[^>]*><use href="#i-check"><\/use><\/svg>CONFIRMED BY RIDERS<\/span>$/,
  );
  assert.match(
    statusBadge('verified').value,
    /^<span class="sure permit"><svg.*#i-shield.*FROM A TAXI PERMIT<\/span>$/,
  );
  assert.match(
    statusBadge('disputed').value,
    /^<span class="sure check"><svg.*#i-report.*CHECK: riders say this may be wrong<\/span>$/,
  );
  assert.equal(statusBadge('confirmed', { route: true }).value, statusBadge('confirmed').value);
});

test('vote counts are people, in plain words', () => {
  assert.equal(countWords(null), 'No votes yet');
  assert.equal(countWords(review('none')), 'No votes yet');
  assert.equal(countWords(review('open', 1, 0)), '1 says yes');
  assert.equal(countWords(review('open', 3, 1)), '3 say yes, 1 says no');
  assert.equal(countWords(review('disputed', 0, 4)), '4 say no');
  assert.equal(countWords(review('open', 2, 2)), '2 say yes, 2 say no');
});

test('what riders decided, as a sentence', () => {
  assert.equal(decisionWords(review('confirmed', 4, 0)), 'Riders confirmed this route.');
  assert.equal(decisionWords(review('disputed', 0, 4)), 'Riders say this route may be wrong.');
  assert.equal(decisionWords(review('open', 1, 1)), 'Riders have not decided yet.');
  assert.equal(decisionWords(review('none')), 'No rider has voted on this route yet.');
  assert.equal(decisionWords(null), 'No rider has voted on this route yet.');
});

test('no time words, percentages or chances in anything status.js says', () => {
  const said = [
    ...Object.values(STATUS).flatMap(s => [s.tag, s.badge, s.words]),
    countWords(review('open', 12, 3)),
    ...['none', 'open', 'confirmed', 'disputed'].map(s => decisionWords(review(s))),
  ];
  for (const words of said) {
    assert.doesNotMatch(words, TIME_WORDS, words);
    assert.doesNotMatch(words, /%|percent|chance|likely|probab/i, words);
  }
});

test('lines to check: the ones riders are deciding on first, then estimates, then sure ones; only nearby ones', () => {
  const line = (id, d, extra = {}) => ({ id, d, status: 'estimated', ...extra });
  const lines = [
    line('sure-near', 100, { status: 'verified' }),
    line('estimate-near', 200),
    line('open-many', 900, { review: review('open', 6, 3) }),
    line('open-few', 1500, { review: review('open', 1, 0) }),
    line('disputed', 2400, { review: review('disputed', 0, 5) }),
    line('estimate-mid', 1000),
    line('confirmed', 300, { review: review('confirmed', 7, 0) }),
    line('far-disputed', 9000, { review: review('disputed', 0, 9) }),
  ];
  const ids = linesToCheck(lines, l => l.d, { now: NOW }).map(l => l.id);
  assert.deepEqual(ids, [
    'disputed',
    'open-few',
    'open-many',
    'estimate-near',
    'estimate-mid',
    'sure-near',
    'confirmed',
  ]);
  assert.ok(!ids.includes('far-disputed'), 'a line far away is left for riders there');
  assert.equal(linesToCheck(lines, l => l.d, { now: NOW, max: 3 }).length, 3);
});

test('lines to check far from every line: the nearest few, so the list is never empty', () => {
  const lines = ['a', 'b', 'c', 'd', 'e', 'f'].map((id, i) => ({ id, status: 'estimated', d: 20000 + i * 1000 }));
  const ids = linesToCheck(lines, l => l.d, { now: NOW }).map(l => l.id);
  assert.deepEqual(ids, ['a', 'b', 'c', 'd']);
  assert.deepEqual(
    linesToCheck([], () => 0),
    [],
  );
});

test('what a screen reader says after a route or a taxi step', () => {
  assert.equal(spokenStatus('estimated'), 'Estimated route');
  assert.equal(spokenStatus('confirmed'), 'Confirmed by riders');
  assert.equal(spokenStatus('verified'), 'From a taxi permit');
  assert.equal(spokenStatus('disputed'), 'Riders say this may be wrong');
});
