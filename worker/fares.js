/* Taxi prices (owner decision v0.17). The owner keeps a price for each taxi line while checking it with the taxi
   association; riders see it only once the owner marks it confirmed. Like a shelf label: a number the shop has not
   checked never goes on the shelf. So GET /api/lines carries confirmed prices only, as plain cents: never a
   placeholder, the owner's note or the association.

   Records:
     fare:<line>  StoredFare (the owner's price for one line: an estimated line of network.json or a published one) */
import { checkFare } from '../web/js/shared/community-rules.js';
import { ok, refuse } from './reply.js';

/** @typedef {import('./kv.js').Storage} Storage */
/** @typedef {import('./reply.js').Reply} Reply */
/** @typedef {import('../web/js/shared/community-rules.js').Fare} Fare */
/** @typedef {Fare & { updated: number }} StoredFare updated: ms, when the owner last saved it */

const FARE = 'fare:';

/**
 * PUT /api/owner/fares/<line>: save a line's price (checkFare). The line is known (the caller checked).
 * @param {Storage} storage
 * @param {unknown} body
 * @param {number} now
 * @returns {Promise<Reply>} { ok, fare }
 */
export async function putFare(storage, body, now) {
  const checked = checkFare(body);
  if ('error' in checked) return refuse(400, checked.error);
  /** @type {StoredFare} */
  const fare = { ...checked, updated: now };
  await storage.put(FARE + fare.line, fare);
  return ok({ ok: true, fare });
}

/**
 * A route replaced by another: its price moves to the new line, unless the new line has a price already; the old
 * lines' prices go either way.
 * @param {Storage} storage
 * @param {string[]} from the replaced lines
 * @param {string} to the new line
 */
export async function moveFares(storage, from, to) {
  /** @type {Map<string, StoredFare>} */
  const found = await storage.get([FARE + to, ...from.map(id => FARE + id)]);
  const carried = from.map(id => found.get(FARE + id)).find(Boolean);
  if (carried && !found.has(FARE + to)) await storage.put(FARE + to, { ...carried, line: to });
  await storage.delete(from.map(id => FARE + id));
}

/**
 * DELETE /api/owner/fares/<line>: the line has no price again (nothing to delete is fine too).
 * @param {Storage} storage
 * @param {string} line
 * @returns {Promise<Reply>}
 */
export async function deleteFare(storage, line) {
  await storage.delete(FARE + line);
  return ok({ ok: true });
}

/**
 * Every price the owner saved, by line.
 * @param {Storage} storage
 * @returns {Promise<Map<string, StoredFare>>}
 */
async function allFares(storage) {
  /** @type {Map<string, StoredFare>} */
  const records = await storage.list({ prefix: FARE });
  return new Map([...records].map(([key, fare]) => [key.slice(FARE.length), fare]));
}

/**
 * GET /api/owner/fares: every price, placeholders, associations and notes included.
 * @param {Storage} storage
 * @returns {Promise<Reply>} { fares: { [line]: StoredFare } }
 */
export async function ownerFares(storage) {
  return ok({ fares: Object.fromEntries(await allFares(storage)) });
}

/**
 * The prices riders may see, for GET /api/lines: confirmed ones only, as cents. Nothing else of a price leaves here.
 * @param {Storage} storage
 * @returns {Promise<Record<string, number>>}
 */
export async function publicFares(storage) {
  /** @type {Record<string, number>} */
  const fares = {};
  for (const [line, fare] of await allFares(storage)) {
    if (fare.confirmed === true && Number.isInteger(fare.cents)) fares[line] = /** @type {number} */ (fare.cents);
  }
  return fares;
}
