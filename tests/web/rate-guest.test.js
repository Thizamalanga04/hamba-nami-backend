// Run: npm test     The after-trip card (web/js/app/rate.js) lets a guest put a wrong tap on the sign right: their vote
// leaves the line they tapped first (DELETE /api/votes/<line>) and goes to the other one. This checks the REAL router
// and operations (worker/) take that from a guest pass, through the helpers in tests/web/helpers/.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorld, LINE, OTHER_LINE } from './helpers/world.js';

/** The account id of a phone's session, read from storage. */
async function idOf(/** @type {ReturnType<typeof createWorld>} */ world, /** @type {{ token: string }} */ phone) {
  const { hashToken } = await import('../../worker/auth.js');
  return world.storage.peek(`sess:${await hashToken(phone.token)}`).acct;
}

test('a guest pass may take its vote back from one line (changing the sign) and vote on the other', async () => {
  const world = createWorld();
  const guest = world.phone({ ip: '10.3.0.1' });
  assert.equal((await guest.send('POST', '/api/guest', { body: {} })).status, 200);
  const id = await idOf(world, guest);

  const first = await guest.send('POST', '/api/votes', { body: { line: LINE, choice: 'yes', rode: true, gps: 0.9 } });
  assert.equal(first.status, 200);
  assert.ok(world.storage.peek(`vote:${LINE}:${id}`), 'the vote is kept');

  const taken = await guest.send('DELETE', `/api/votes/${encodeURIComponent(LINE)}`);
  assert.equal(taken.status, 200, JSON.stringify(taken.body));
  assert.equal(world.storage.peek(`vote:${LINE}:${id}`), undefined, 'the vote left the first line');
  assert.ok(!taken.body.review || !taken.body.review.y, "the line's count no longer has it");

  const second = await guest.send('POST', '/api/votes', { body: { line: OTHER_LINE, choice: 'yes', rode: true } });
  assert.equal(second.status, 200);
  assert.ok(world.storage.peek(`vote:${OTHER_LINE}:${id}`), 'the vote is on the other line now');
  assert.equal((await guest.send('GET', '/api/me')).body.me.votes, 1, 'one vote, not two');
});

test('without a guest pass or log-in, taking a vote back asks to sign in first', async () => {
  const world = createWorld();
  const stranger = world.phone({ ip: '10.3.0.2' });
  const answer = await stranger.send('DELETE', `/api/votes/${encodeURIComponent(LINE)}`);
  assert.equal(answer.status, 401);
});
