/* Everything the Worker can ask the Durable Object (RouteStore in index.js), as one table of operations over its
   storage. Each request makes one call, RouteStore.run(name, input): the session is looked up inside the same call
   as the action, which keeps requests quick and cheap. No Cloudflare code here, so the tests run every operation in
   Node over a faithful copy of the storage (tests/web/helpers/fake-storage.js).

   Who may do what:
     - anyone: the published lines (without the owner-only parts of a permit) and riders' reviews, a line's review,
       feedback, making an account, signing in;
     - a signed-in rider: their account, trips, votes and suggested ways;
     - the owner: with the owner key (checked by the Worker, which then says { key: true }), or signed in with the
       account the owner linked to the key (POST /api/me/owner).

   Other records kept here: line:<id> published lines, fail:<connection> wrong owner keys (see lines.js). */
import { LINE_ID, mayPublish } from '../web/js/shared/community-rules.js';
import * as accounts from './accounts.js';
import { deleteFeedback, forgetFeedback, listFeedback, sendFeedback } from './feedback.js';
import { ensureAlarm, deleteMany, MINUTE, TIDY_EVERY_MS, tidyExpired } from './kv.js';
import { isExpired, isLocked, MAX_WRONG_KEYS_ALL, nextFailState, publicLine, takingOver } from './lines.js';
import { ok, refuse, SIGN_IN_FIRST } from './reply.js';
import * as review from './review.js';

/** @typedef {import('./kv.js').Storage} Storage */
/** @typedef {import('./reply.js').Reply} Reply */
/** @typedef {import('./accounts.js').Account} Account */
/** @typedef {import('./lines.js').PublishedLine} PublishedLine */
/** @typedef {import('./lines.js').FailRecord} FailRecord */
/** How the owner proved who they are: the key (checked by the Worker), or the session of their account. */
/** @typedef {{ key: true } | { hash: string | null }} OwnerProof */

const LINE_PREFIX = 'line:';
const FAIL_PREFIX = 'fail:';
/** The counter of wrong keys from all connections together (connection counters are 64 hex characters). */
const FAIL_ALL = FAIL_PREFIX + 'everyone';
const MAX_LINES = 200;

const UNKNOWN_LINE = 'That taxi line is not known here.';

/* ---------- who is asking ---------- */

/**
 * Run `act` for the signed-in rider, or answer 401 { error, signIn: true }. A session found to be renewed gives the
 * phone its cookie again; a session that is gone makes the phone forget it.
 * @param {Storage} storage
 * @param {string | null | undefined} hash
 * @param {number} now
 * @param {(account: Account) => Promise<Reply>} act
 * @returns {Promise<Reply>}
 */
async function asRider(storage, hash, now, act) {
  const session = await accounts.resolveSession(storage, hash, now);
  if (!session) return hash ? { ...SIGN_IN_FIRST, cookie: 'clear' } : SIGN_IN_FIRST;
  const reply = await act(session.account);
  return session.renew && !reply.cookie ? { ...reply, cookie: 'renew' } : reply;
}

/**
 * Run `act` for the owner: proved by the key, or the session of an account with the role 'owner'.
 * @param {Storage} storage
 * @param {OwnerProof} owner
 * @param {number} now
 * @param {(account: Account | null) => Promise<Reply>} act account: null when the key was used
 * @returns {Promise<Reply>}
 */
function asOwner(storage, owner, now, act) {
  if ('key' in owner && owner.key === true) return act(null);
  const hash = 'hash' in owner ? owner.hash : null;
  return asRider(storage, hash, now, async account =>
    account.role === 'owner' && !account.blocked ? act(account) : refuse(403, 'Only the owner can do this.'),
  );
}

/**
 * Is this a line riders may review: an estimated line (the Worker looked it up in network.json) or a published one?
 * @param {Storage} storage
 * @param {unknown} line
 * @param {boolean} estimated
 */
async function isKnownLine(storage, line, estimated) {
  if (typeof line !== 'string' || !LINE_ID.test(line)) return false;
  return estimated === true || (await storage.get(LINE_PREFIX + line)) !== undefined;
}

/* ---------- wrong owner keys (rules in lines.js) ---------- */

/**
 * Is this connection paused?
 * @param {Storage} storage
 * @param {{ client: string, trusted: boolean }} input trusted: the phone carries a valid note that it used the right
 *   key before
 * @param {number} now
 * @returns {Promise<'connection' | 'everyone' | null>} which pause applies, null for none
 */
async function pauseFor(storage, { client, trusted }, now) {
  /** @type {Map<string, FailRecord>} */
  const records = await storage.get([FAIL_PREFIX + client, FAIL_ALL]);
  if (isLocked(records.get(FAIL_PREFIX + client), now)) return 'connection';
  if (!trusted && isLocked(records.get(FAIL_ALL), now, MAX_WRONG_KEYS_ALL)) return 'everyone';
  return null;
}

/**
 * One more wrong key: counted for this connection and for everyone together.
 * @param {Storage} storage
 * @param {{ client: string }} input
 * @param {number} now
 */
async function countWrongKey(storage, { client }, now) {
  const key = FAIL_PREFIX + client;
  /** @type {Map<string, FailRecord>} */
  const records = await storage.get([key, FAIL_ALL]);
  await storage.put({
    [key]: nextFailState(records.get(key), now),
    [FAIL_ALL]: nextFailState(records.get(FAIL_ALL), now),
  });
  // a counter only matters for an hour: the alarm then tidies it away (tidyUp)
  await ensureAlarm(storage, now);
}

/* ---------- published lines ---------- */

/**
 * Every published line, as stored (with the owner-only parts of a permit).
 * @param {Storage} storage
 * @returns {Promise<PublishedLine[]>}
 */
async function allLines(storage) {
  /** @type {Map<string, PublishedLine>} */
  const lines = await storage.list({ prefix: LINE_PREFIX });
  return [...lines.values()];
}

/**
 * GET /api/lines: the published lines as riders get them (publicLine) and what riders decided about each line with
 * votes.
 * @param {Storage} storage
 */
async function published(storage) {
  return { lines: (await allLines(storage)).map(publicLine), reviews: await review.appReviews(storage) };
}

/**
 * POST /api/lines, once the Worker checked the line (checkLine). Publishing the same id again updates that line in
 * place. "Update the route": a published line whose id is in the new line's `replaces` is taken down in the same
 * step (one write), so riders get exactly one line for the route, never both or neither.
 * @param {Storage} storage
 * @param {Account | null} account the owner's account, or null when the key was used
 * @param {PublishedLine} line
 * @returns {Promise<Reply>} { ok, id, length_m, replaced: ids of the published lines taken down }
 */
async function publish(storage, account, line) {
  if (account && !mayPublish(account, line.coords)) return refuse(403, 'You may not publish routes in this area.');
  const key = LINE_PREFIX + line.id;
  /** @type {Map<string, PublishedLine>} */
  const entries = await storage.list({ prefix: LINE_PREFIX });
  const old = line.replaces
    .filter(id => id !== line.id && entries.has(LINE_PREFIX + id))
    .map(id => /** @type {PublishedLine} */ (entries.get(LINE_PREFIX + id)));
  if (account && old.some(o => !mayPublish(account, o.coords))) {
    return refuse(403, 'You may not take down routes in this area.');
  }
  if (entries.size - old.length + (entries.has(key) ? 0 : 1) > MAX_LINES) {
    return refuse(409, `There are already ${MAX_LINES} published routes. Take some down first.`);
  }
  const replaced = old.map(o => o.id);
  // both writes are sent before either is awaited: the Durable Object commits them together
  /** @type {Promise<unknown>[]} */
  const writes = [storage.put(key, old.length ? takingOver(line, old) : line)];
  if (old.length) writes.push(storage.delete(replaced.map(id => LINE_PREFIX + id)));
  await Promise.all(writes);
  return ok({ ok: true, id: line.id, length_m: line.length_m, replaced });
}

/**
 * POST /api/owner/permit-match: the published lines of the permit with this fingerprint (lines.js permitRef).
 * @param {Storage} storage
 * @param {unknown} ref
 * @returns {Promise<Reply>}
 */
async function permitMatch(storage, ref) {
  if (typeof ref !== 'string' || !/^[0-9a-f]{16}$/.test(ref)) return refuse(400, 'Type the permit number.');
  const lines = (await allLines(storage))
    .filter(line => line.permit && line.permit.ref === ref)
    .map(line => ({ id: line.id, name: line.name, toward: line.toward }));
  return ok({ lines });
}

/* ---------- the operations ---------- */

/** @typedef {(storage: Storage, input: any, now: number) => Promise<unknown>} Operation */

/**
 * Every operation, by name. Inputs come from router.js; the `hash` in an input is the SHA-256 of the session cookie,
 * or null when the phone sent none.
 * @type {Record<string, Operation>}
 */
export const OPERATIONS = {
  published: storage => published(storage),
  pauseFor,
  countWrongKey,

  /* accounts */
  registerOptions: accounts.registerOptions,
  registerVerify: accounts.registerVerify,
  loginOptions: accounts.loginOptions,
  loginVerify: accounts.loginVerify,
  logout: (storage, { hash }) => accounts.signOut(storage, hash),
  me: async (storage, { hash }, now) => {
    const session = await accounts.resolveSession(storage, hash, now);
    if (!session) return ok({ me: null }, hash ? 'clear' : undefined);
    return ok({ me: accounts.toMe(session.account) }, session.renew ? 'renew' : undefined);
  },
  patchMe: (storage, { hash, body }, now) =>
    asRider(storage, hash, now, account => accounts.patchMe(storage, account, body)),
  deleteMe: (storage, { hash }, now) =>
    asRider(storage, hash, now, async account => {
      await review.forgetReviews(storage, account, now);
      await forgetFeedback(storage, account.id);
      await accounts.forgetAccount(storage, account);
      return ok({ ok: true }, 'clear');
    }),
  getTrips: (storage, { hash }, now) => asRider(storage, hash, now, account => accounts.getTrips(storage, account)),
  putTrips: (storage, { hash, body }, now) =>
    asRider(storage, hash, now, account => accounts.putTrips(storage, account, body)),
  becomeOwner: (storage, { hash }, now) =>
    asRider(storage, hash, now, account => accounts.becomeOwner(storage, account)),

  /* peer review */
  review: async (storage, { hash, line, estimated }, now) => {
    if (!(await isKnownLine(storage, line, estimated))) return refuse(404, UNKNOWN_LINE);
    const session = await accounts.resolveSession(storage, hash, now);
    const reply = await review.readReview(storage, line, session ? session.account : null);
    if (session && session.renew) return { ...reply, cookie: 'renew' };
    return hash && !session ? { ...reply, cookie: 'clear' } : reply;
  },
  vote: (storage, { hash, body, estimated }, now) =>
    asRider(storage, hash, now, async account => {
      if (!(await isKnownLine(storage, body.line, estimated))) return refuse(400, UNKNOWN_LINE);
      return review.castVote(storage, account, body, now);
    }),
  unvote: (storage, { hash, line }, now) =>
    asRider(storage, hash, now, account => review.dropVote(storage, account, line, now)),
  suggest: (storage, { hash, body, estimated }, now) =>
    asRider(storage, hash, now, async account => {
      if (!(await isKnownLine(storage, body.line, estimated))) return refuse(400, UNKNOWN_LINE);
      return review.suggest(storage, account, body, now);
    }),
  feedback: async (storage, { hash, body, client, estimated }, now) => {
    if (body.line != null && !(await isKnownLine(storage, body.line, estimated))) return refuse(400, UNKNOWN_LINE);
    // feedback needs no account, but a rider's is kept with it (so "Delete my account" deletes it too)
    const session = await accounts.resolveSession(storage, hash, now);
    return sendFeedback(storage, { account: session ? session.account : null, body, client }, now);
  },

  /* the owner */
  ownerCheck: (storage, { owner }, now) =>
    asOwner(storage, owner, now, async account => ok({ ok: true, via: account ? 'account' : 'key' })),
  ownerLines: (storage, { owner }, now) =>
    asOwner(storage, owner, now, async () => ok({ lines: await allLines(storage) })),
  publish: (storage, { owner, line }, now) => asOwner(storage, owner, now, account => publish(storage, account, line)),
  permitMatch: (storage, { owner, ref }, now) => asOwner(storage, owner, now, () => permitMatch(storage, ref)),
  takeDown: (storage, { owner, id }, now) =>
    asOwner(storage, owner, now, async () => {
      await storage.delete(LINE_PREFIX + id);
      return ok({ ok: true });
    }),
  ownerReviews: (storage, { owner }, now) => asOwner(storage, owner, now, () => review.reviewList(storage)),
  ownerReview: (storage, { owner, line }, now) =>
    asOwner(storage, owner, now, () => review.reviewDetail(storage, line)),
  hideSuggestion: (storage, { owner, id }, now) =>
    asOwner(storage, owner, now, () => review.hideSuggestion(storage, id, now)),
  resetLine: (storage, { owner, line }, now) => asOwner(storage, owner, now, () => review.resetLine(storage, line)),
  block: (storage, { owner, acct, blocked }, now) =>
    asOwner(storage, owner, now, () => review.setBlocked(storage, acct, blocked, now)),
  ownerFeedback: (storage, { owner }, now) => asOwner(storage, owner, now, () => listFeedback(storage)),
  deleteFeedback: (storage, { owner, id }, now) => asOwner(storage, owner, now, () => deleteFeedback(storage, id)),
};

/**
 * Run one operation (RouteStore.run).
 * @param {Storage} storage
 * @param {string} name a key of OPERATIONS
 * @param {any} input
 * @param {number} now ms
 */
export function runOperation(storage, name, input, now) {
  if (!Object.hasOwn(OPERATIONS, name)) throw new Error(`There is no operation called ${name}.`);
  return OPERATIONS[name](storage, input, now);
}

/**
 * The alarm: delete wrong-key counters whose hour is over and records whose time is up (challenges, sessions,
 * rate-limit counters), then ring again while anything is left to tidy.
 * @param {Storage} storage
 * @param {number} now
 */
export async function tidyUp(storage, now) {
  /** @type {Map<string, FailRecord>} */
  const counters = await storage.list({ prefix: FAIL_PREFIX });
  const over = [...counters].filter(([, record]) => isExpired(record, now)).map(([key]) => key);
  await deleteMany(storage, over);
  const { more, waiting } = await tidyExpired(storage, now);
  if (more) await storage.setAlarm(now + MINUTE);
  else if (waiting || over.length < counters.size) await storage.setAlarm(now + TIDY_EVERY_MS);
}
