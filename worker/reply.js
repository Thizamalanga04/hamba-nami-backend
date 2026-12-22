/* What the Durable Object answers the Worker for one request: a status, a JSON body, and what to do with the
   session cookie. Plain data, so it crosses from the Durable Object to the Worker unchanged; router.js turns it into
   the HTTP response. Every error body is { error: "<words a person can read>" }. */

/**
 * @typedef {object} Reply
 * @property {number} status
 * @property {Record<string, unknown>} body
 * @property {'set' | 'renew' | 'clear'} [cookie] set: give the phone the new session the Worker made for this
 *   request; renew: give the phone its session again for the full time; clear: make the phone forget its session
 */

/**
 * @param {Record<string, unknown>} body
 * @param {Reply['cookie']} [cookie]
 * @returns {Reply}
 */
export const ok = (body, cookie) => (cookie ? { status: 200, body, cookie } : { status: 200, body });

/**
 * @param {number} status
 * @param {string} error words for the person
 * @returns {Reply}
 */
export const refuse = (status, error) => ({ status, body: { error } });

/** The answer when an action needs a signed-in rider and there is none (the app then offers to sign in). */
export const SIGN_IN_FIRST = Object.freeze({
  status: 401,
  body: Object.freeze({ error: 'Sign in first.', signIn: true }),
});
