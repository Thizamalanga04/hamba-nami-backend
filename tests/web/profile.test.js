// Words about a rider's account (menu and profile page), and the check of the account the server describes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { asMe, initialOf, levelWords, sinceWords, votesWords } from '../../web/js/app/profile.js';

const ME = { name: 'Thandi', since: '2026-12', role: 'rider', backup: true, votes: 12, agreed: 5, level: 'helper' };

test('the account from the server is kept as it is when it is right', () => {
  assert.deepEqual(asMe(ME), ME);
  assert.deepEqual(asMe({ ...ME, role: 'owner' }).role, 'owner');
});

test('a guest, or an answer we cannot read, is no account', () => {
  for (const value of [null, undefined, 'Thandi', 42, {}, { name: '' }, { name: '   ' }, { name: 7 }]) {
    assert.equal(asMe(value), null, JSON.stringify(value));
  }
});

test('a damaged field falls back to something harmless instead of breaking the menu', () => {
  const me = asMe({
    name: '  Sipho ',
    since: '2026-13',
    role: 'admin',
    backup: 'yes',
    votes: -1,
    agreed: 2.5,
    level: 'god',
  });
  assert.deepEqual(me, { name: 'Sipho', since: '', role: 'rider', backup: false, votes: 0, agreed: 0, level: 'new' });
});

test('the round picture shows the first letter, in any script', () => {
  assert.equal(initialOf('thandi'), 'T');
  assert.equal(initialOf('  zola'), 'Z');
  assert.equal(initialOf('Ñandi'), 'Ñ');
  assert.equal(initialOf('7even'), '7');
  assert.equal(initialOf(''), '?');
});

test('when the rider joined, in words', () => {
  assert.equal(sinceWords('2026-12'), 'December 2026');
  assert.equal(sinceWords('2027-01'), 'January 2027');
  assert.equal(sinceWords(''), '');
  assert.equal(sinceWords('2026-00'), '');
  assert.equal(sinceWords('12/2026'), '');
});

test('levels and votes, as riders read them', () => {
  assert.equal(levelWords('helper'), 'Route helper');
  assert.equal(levelWords('expert'), 'Route expert');
  assert.equal(levelWords('nonsense'), 'New route checker');
  assert.equal(votesWords(12, 5), '12 votes, 5 agreed with other riders');
  assert.equal(votesWords(1, 0), '1 vote, 0 agreed with other riders');
  assert.equal(votesWords(0, 0), '0 votes, 0 agreed with other riders');
});

test('a guest pass keeps its role, so the app can tell it from a signed-in rider', () => {
  const me = asMe({ name: 'Guest', since: '2026-12', role: 'guest', backup: false, votes: 1, agreed: 0, level: 'new' });
  assert.equal(me && me.role, 'guest');
  assert.equal(asMe({ name: 'Thandi', role: 'boss' })?.role, 'rider');
});
