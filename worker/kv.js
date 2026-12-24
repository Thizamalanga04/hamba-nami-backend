/* Small helpers over Durable Object storage (the key-value part: get, put, delete, list, plus the alarm), shared by
   accounts.js, review.js, feedback.js and community.js:
     - many keys at once, in the batches of 128 the storage takes;
     - records that run out (passkey challenges, sessions, rate-limit counters) and the alarm that tidies them away;
     - rate limits ("at most 10 new accounts an hour from one connection");
     - random ids and keys that sort by time. */
import { LIMITS } from '../web/js/shared/community-rules.js';
import { randomBytes } from './auth.js';

/**
 * The part of Durable Object storage this Worker uses (tests/web/helpers/fake-storage.js has a faithful copy).
 * @typedef {object} Storage
 * @property {(key: string | string[]) => Promise<any>} get one key: its value or undefined; a list: a Map of the
 *   keys that exist
 * @property {(key: string | Record<string, unknown>, value?: unknown) => Promise<void>} put
 * @property {(key: string | string[]) => Promise<boolean | number>} delete
 * @property {(options?: { prefix?: string, start?: string, end?: string, limit?: number, reverse?: boolean })
 *   => Promise<Map<string, any>>} list in key order
 * @property {() => Promise<number | null>} getAlarm
 * @property {(time: number) => Promise<void>} setAlarm
 */

/** Durable Object storage reads, writes and deletes at most this many keys in one call. */
export const BATCH = 128;
export const MINUTE = 60 * 1000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/**
 * Read many keys, in batches.
 * @param {Storage} storage
 * @param {Iterable<string>} keys
 * @returns {Promise<Map<string, any>>} only the keys that exist
 */
export async function getMany(storage, keys) {
  const list = [...new Set(keys)];
  /** @type {Map<string, any>} */
  const found = new Map();
  for (let i = 0; i < list.length; i += BATCH) {
    const part = await storage.get(list.slice(i, i + BATCH));
    for (const [key, value] of part) found.set(key, value);
  }
  return found;
}

/**
 * Write many records, in batches.
 * @param {Storage} storage
 * @param {Map<string, unknown>} entries
 */
export async function putMany(storage, entries) {
  const list = [...entries];
  for (let i = 0; i < list.length; i += BATCH) {
    await storage.put(Object.fromEntries(list.slice(i, i + BATCH)));
  }
}

/**
 * Delete many keys, in batches.
 * @param {Storage} storage
 * @param {Iterable<string>} keys
 */
export async function deleteMany(storage, keys) {
  const list = [...new Set(keys)];
  for (let i = 0; i < list.length; i += BATCH) await storage.delete(list.slice(i, i + BATCH));
}

/* ---------- ids and times ---------- */

const LETTERS = 'abcdefghijklmnopqrstuvwxyz0123456789';

/**
 * A random id of lower-case letters and digits (suggestions, feedback).
 * @param {number} length
 */
export function randomId(length) {
  // 256 is not a multiple of 36, so a few letters come up 1 time in 7 more often: harmless for ids
  return Array.from(randomBytes(length), byte => LETTERS[byte % LETTERS.length]).join('');
}

/** Width of a time in base 36: 9 characters last until the year 5188. */
const TIME_WIDTH = 9;

/**
 * A time (ms) as text that sorts like the number: base 36, zero-padded.
 * @param {number} ms
 */
export const timeKey = ms => Math.max(0, Math.floor(ms)).toString(36).padStart(TIME_WIDTH, '0');

/* ---------- records that run out ----------
   Each such record gets a second, empty key that starts with its end time: exp:<time>:<record key>. The alarm then
   finds everything due with one short range read, like a diary that lists what to throw out on each day, instead of
   reading every session there is. */

const EXPIRY = 'exp:';
/** How often the alarm tidies up while anything is waiting to run out. */
export const TIDY_EVERY_MS = HOUR;
/** At most this many records are tidied in one alarm (the rest in the next, a minute later). */
const TIDY_BATCH = 500;

/** @param {string} key @param {number} at */
const expiryKey = (key, at) => `${EXPIRY}${timeKey(at)}:${key}`;

/**
 * Make sure the alarm will ring to tidy up.
 * @param {Storage} storage
 * @param {number} now
 */
export async function ensureAlarm(storage, now) {
  if ((await storage.getAlarm()) == null) await storage.setAlarm(now + TIDY_EVERY_MS);
}

/**
 * Note that the record at `key` runs out at `at`, so the alarm deletes it then.
 * @param {Storage} storage
 * @param {string} key
 * @param {number} at ms
 * @param {number} now
 */
export async function expireAt(storage, key, at, now) {
  await storage.put(expiryKey(key, at), 1);
  await ensureAlarm(storage, now);
}

/**
 * Forget the note for a record deleted early (a used challenge, a signed-out session).
 * @param {Storage} storage
 * @param {string} key
 * @param {number} at the end time it was noted with
 */
export async function forgetExpiry(storage, key, at) {
  await storage.delete(expiryKey(key, at));
}

/**
 * When the record at `key` runs out, from the record itself. A note may be older than its record (a rate-limit
 * counter that started a new hour under the same key), so the record has the last word.
 * @param {string} key
 * @param {any} record
 * @returns {number} ms
 */
function endOf(key, record) {
  if (key.startsWith('rl:')) {
    const rate = RATES[/** @type {keyof RATES} */ (key.split(':')[1])];
    return rate ? record.start + rate.window : 0;
  }
  return typeof record.exp === 'number' ? record.exp : 0;
}

/**
 * Delete the records whose time is up.
 * @param {Storage} storage
 * @param {number} now
 * @returns {Promise<{ more: boolean, waiting: boolean, gone: string[] }>} more: the batch was full (more may be due
 *   now); waiting: notes for later remain; gone: the keys of the records deleted
 */
export async function tidyExpired(storage, now) {
  const due = await storage.list({ start: EXPIRY, end: EXPIRY + timeKey(now + 1), limit: TIDY_BATCH });
  const targets = [...due.keys()].map(note => note.slice(EXPIRY.length + TIME_WIDTH + 1));
  const records = await getMany(storage, targets);
  const over = targets.filter(key => records.has(key) && endOf(key, records.get(key)) <= now);
  await deleteMany(storage, [...due.keys(), ...over]);
  const waiting = (await storage.list({ prefix: EXPIRY, limit: 1 })).size > 0;
  return { more: due.size === TIDY_BATCH, waiting, gone: over };
}

/* ---------- rate limits ---------- */

/** How often something may be done: at most `max` times per `window`, counted from the first time. */
export const RATES = Object.freeze({
  /** new accounts from one connection */
  register: { max: 10, window: HOUR },
  /** sign-ins started from one connection */
  login: { max: 30, window: HOUR },
  /** votes from one account */
  vote: { max: 300, window: DAY },
  /** suggested ways from one account */
  suggest: { max: 10, window: DAY },
  /** feedback from one connection */
  feedback: { max: 20, window: DAY },
  /** new guest passes from one connection */
  guest: { max: LIMITS.guestsPerClientPerDay, window: DAY },
  /** taxi routes sent by one account */
  route: { max: LIMITS.routesPerAccountPerDay, window: DAY },
  /** asks for routes from one account */
  ask: { max: LIMITS.asksPerAccountPerDay, window: DAY },
});

/** @typedef {keyof typeof RATES} RateName */
/** @typedef {{ n: number, start: number }} RateRecord */

/** @param {RateName} what @param {string} who */
const rateKey = (what, who) => `rl:${what}:${who}`;

/**
 * Has `who` used up `what` for now?
 * @param {Storage} storage
 * @param {RateName} what
 * @param {string} who an account id or a connection's clientId
 * @param {number} now
 */
export async function usedUp(storage, what, who, now) {
  /** @type {RateRecord | undefined} */
  const record = await storage.get(rateKey(what, who));
  const rate = RATES[what];
  return !!record && now - record.start < rate.window && record.n >= rate.max;
}

/**
 * Count one more use of `what` by `who`.
 * @param {Storage} storage
 * @param {RateName} what
 * @param {string} who
 * @param {number} now
 */
export async function countUse(storage, what, who, now) {
  const key = rateKey(what, who);
  /** @type {RateRecord | undefined} */
  const record = await storage.get(key);
  const rate = RATES[what];
  if (record && now - record.start < rate.window) {
    await storage.put(key, { n: record.n + 1, start: record.start });
    return;
  }
  await storage.put(key, { n: 1, start: now });
  await expireAt(storage, key, now + rate.window, now);
}

/**
 * Delete every rate-limit counter of `who` (an account being deleted), with their notes.
 * @param {Storage} storage
 * @param {string} who
 */
export async function forgetRates(storage, who) {
  for (const what of /** @type {RateName[]} */ (Object.keys(RATES))) {
    const key = rateKey(what, who);
    /** @type {RateRecord | undefined} */
    const record = await storage.get(key);
    if (!record) continue;
    await storage.delete(key);
    await forgetExpiry(storage, key, record.start + RATES[what].window);
  }
}

/**
 * usedUp, and when not, countUse: for limits where every try counts.
 * @param {Storage} storage
 * @param {RateName} what
 * @param {string} who
 * @param {number} now
 * @returns {Promise<boolean>} true when used up (nothing was counted)
 */
export async function useOnce(storage, what, who, now) {
  if (await usedUp(storage, what, who, now)) return true;
  await countUse(storage, what, who, now);
  return false;
}
