/* Feedback from riders (a wrong route, a missing one, a wrong stop, an idea): a short scrubbed note, optionally a
   line and a spot the rider ticked, for the owner to read. Guests may send it too. At most MAX_KEPT notes are kept;
   a new one pushes the oldest out, like a suggestion box that is emptied from the bottom.

   Records:
     fb:<time>-<random>  FeedbackItem (the time first, so they sort oldest to newest)
     meta:feedback       how many there are */
import { FEEDBACK_KINDS, inBox, isLngLat, LIMITS, scrubText, SERVICE_BOX } from '../web/js/shared/community-rules.js';
import { accountKey } from './accounts.js';
import { deleteMany, getMany, putMany, randomId, timeKey, useOnce } from './kv.js';
import { ok, refuse } from './reply.js';

/** @typedef {import('./kv.js').Storage} Storage */
/** @typedef {import('./reply.js').Reply} Reply */
/** @typedef {import('./accounts.js').Account} Account */
/** @typedef {import('../web/js/shared/community-rules.js').LngLat} LngLat */

/**
 * @typedef {object} FeedbackItem
 * @property {string} kind one of FEEDBACK_KINDS
 * @property {string | null} line
 * @property {string} text scrubbed: no e-mail addresses, links or long numbers
 * @property {LngLat | null} p a spot the rider ticked, inside SERVICE_BOX
 * @property {string} v the app version that sent it
 * @property {number} at ms
 * @property {string | null} acct the account that sent it (null for a guest)
 */

const PREFIX = 'fb:';
const COUNT = 'meta:feedback';
/** Feedback notes kept at most. */
export const MAX_KEPT = 1000;
/** The owner page shows this many, newest first. */
const OWNER_LIST = 200;
/** fb:<9 characters of time>-<6 random>: the id is what follows "fb:". */
export const FEEDBACK_ID = /^[0-9a-z]{9}-[0-9a-z]{6}$/;

/** @param {number} x */
const round5 = x => Math.round(x * 1e5) / 1e5;

/**
 * How many notes there are. The count is kept in its own record; if it is ever missing, it is counted again.
 * @param {Storage} storage
 * @returns {Promise<number>}
 */
async function feedbackCount(storage) {
  const count = await storage.get(COUNT);
  return typeof count === 'number' ? count : (await storage.list({ prefix: PREFIX })).size;
}

/**
 * POST /api/feedback. The caller (community.js) checked that a line, when given, is one we know.
 * @param {Storage} storage
 * @param {{ account: Account | null, body: Record<string, unknown>, client: string }} input client: the
 *   connection's id, for the daily limit
 * @param {number} now
 * @returns {Promise<Reply>}
 */
export async function sendFeedback(storage, { account, body, client }, now) {
  const kind = String(body.kind);
  if (!FEEDBACK_KINDS.includes(kind)) return refuse(400, 'Choose what your feedback is about.');
  const line = typeof body.line === 'string' ? body.line : null;
  const text = scrubText(body.text, LIMITS.feedbackText);
  /** @type {LngLat | null} */
  let p = null;
  if (body.p != null) {
    if (!isLngLat(body.p)) return refuse(400, 'That spot could not be read.');
    p = [round5(body.p[0]), round5(body.p[1])];
    if (!inBox(p, SERVICE_BOX)) return refuse(400, 'That spot is outside the area Hamba nami covers.');
  }
  if (!text && !line && !p) return refuse(400, 'Say what is wrong, or choose a line or a spot.');
  if (await useOnce(storage, 'feedback', client, now)) {
    return refuse(429, 'You sent a lot of feedback today. Thank you! Try again tomorrow.');
  }

  /** @type {FeedbackItem} */
  const item = { kind, line, text, p, v: scrubText(body.v, 20), at: now, acct: account ? account.id : null };
  const count = (await feedbackCount(storage)) + 1;
  await storage.put(`${PREFIX}${timeKey(now)}-${randomId(6)}`, item);
  if (count > MAX_KEPT) {
    const oldest = await storage.list({ prefix: PREFIX, limit: count - MAX_KEPT });
    await deleteMany(storage, oldest.keys());
  }
  await storage.put(COUNT, Math.min(count, MAX_KEPT));
  return ok({ ok: true });
}

/**
 * GET /api/owner/feedback: the newest notes, with the nickname of the rider who sent each (null for a guest).
 * @param {Storage} storage
 * @returns {Promise<Reply>}
 */
export async function listFeedback(storage) {
  /** @type {Map<string, FeedbackItem>} */
  const notes = await storage.list({ prefix: PREFIX, reverse: true, limit: OWNER_LIST });
  /** @type {Map<string, Account>} */
  const senders = await getMany(
    storage,
    [...notes.values()].filter(item => item.acct).map(item => accountKey(item.acct)),
  );
  const items = [...notes].map(([key, item]) => {
    const sender = item.acct ? senders.get(accountKey(item.acct)) : undefined;
    const { kind, line, text, p, v, at } = item;
    return { id: key.slice(PREFIX.length), kind, line, text, p, v, at, name: sender ? sender.name : null };
  });
  return ok({ items });
}

/**
 * DELETE /api/owner/feedback/<id>
 * @param {Storage} storage
 * @param {string} id
 * @returns {Promise<Reply>}
 */
export async function deleteFeedback(storage, id) {
  const key = PREFIX + id;
  if (!(await storage.get(key))) return refuse(404, 'That feedback is not here any more.');
  const count = await feedbackCount(storage);
  await storage.delete(key);
  await storage.put(COUNT, Math.max(0, count - 1));
  return ok({ ok: true });
}

/**
 * Before an account is deleted: the feedback it sent goes too.
 * @param {Storage} storage
 * @param {string} acct
 */
export async function forgetFeedback(storage, acct) {
  /** @type {Map<string, FeedbackItem>} */
  const notes = await storage.list({ prefix: PREFIX });
  const theirs = [...notes].filter(([, item]) => item.acct === acct).map(([key]) => key);
  if (!theirs.length) return;
  await deleteMany(storage, theirs);
  await storage.put(COUNT, notes.size - theirs.length);
}

/**
 * A guest pass signed in to an account on the same phone: the feedback it sent becomes the account's (so "Delete my
 * account" still deletes it).
 * @param {Storage} storage
 * @param {string} from the guest pass's id
 * @param {string} to the account's id
 */
export async function moveFeedback(storage, from, to) {
  /** @type {Map<string, FeedbackItem>} */
  const notes = await storage.list({ prefix: PREFIX });
  /** @type {Map<string, FeedbackItem>} */
  const theirs = new Map(
    [...notes].filter(([, item]) => item.acct === from).map(([key, item]) => [key, { ...item, acct: to }]),
  );
  await putMany(storage, theirs);
}
