// A whole Hamba nami server for tests, in Node: the real router (worker/router.js) and the real operations
// (worker/community.js) over a fake Durable Object storage, the real web/data/network.json, a clock the test moves,
// and "phones" that keep their session cookie between requests like a browser does.
import { readFileSync } from 'node:fs';
import { runOperation, tidyUp } from '../../../worker/community.js';
import { createRouter } from '../../../worker/router.js';
import { FakeStorage } from './fake-storage.js';
import { assertion, attestation, createPasskey, ES256, ORIGIN } from './passkey.js';

export { ORIGIN };
export const OWNER_KEY = 'local-test-key-123';
export const DAY = 24 * 60 * 60 * 1000;
export const NETWORK = JSON.parse(readFileSync(new URL('../../../web/data/network.json', import.meta.url), 'utf8'));
/** Two estimated lines riders can review. */
export const [LINE, OTHER_LINE] = NETWORK.lines.map((/** @type {{ id: string }} */ l) => l.id);

/**
 * @typedef {object} Answer
 * @property {number} status
 * @property {any} body parsed JSON (or the text when it is not JSON)
 * @property {Headers} headers
 * @property {string[]} cookies every Set-Cookie
 */

/**
 * Every Set-Cookie of a response. Older Node (18) joins them with ", " and has no getSetCookie(); our cookies have
 * no Expires date, so a comma before "name=" always starts the next one.
 * @param {Headers} headers
 * @returns {string[]}
 */
function setCookies(headers) {
  if (typeof headers.getSetCookie === 'function') return headers.getSetCookie();
  const joined = headers.get('set-cookie');
  return joined ? joined.split(/,\s*(?=[A-Za-z_]+=)/) : [];
}

/**
 * @param {{ ownerKey?: string, now?: number }} [options]
 */
export function createWorld({ ownerKey = OWNER_KEY, now = Date.UTC(2026, 11, 22, 8) } = {}) {
  const storage = new FakeStorage();
  const clock = { now };
  // copied in and out like a call to a real Durable Object
  const store = {
    run: async (/** @type {string} */ operation, /** @type {object} */ input) =>
      structuredClone(await runOperation(storage, operation, structuredClone(input), clock.now)),
  };
  const networkText = JSON.stringify(NETWORK);
  const assets = {
    fetch: async (/** @type {Request} */ req) =>
      new URL(req.url).pathname === '/data/network.json'
        ? new Response(networkText, { headers: { 'Content-Type': 'application/json' } })
        : new Response('asset', { status: 404 }),
  };
  const handle = createRouter({ clock: () => clock.now });
  const bindings = { store: () => store, assets, ownerKey };

  /**
   * Send one request.
   * @param {string} method
   * @param {string} path
   * @param {{ body?: unknown, cookie?: string, origin?: string | null, headers?: Record<string, string>,
   *   ip?: string, raw?: string }} [options] origin null: send none
   * @returns {Promise<Answer>}
   */
  async function send(method, path, { body, cookie, origin = ORIGIN, headers = {}, ip = '196.25.1.10', raw } = {}) {
    /** @type {Record<string, string>} */
    const all = { 'CF-Connecting-IP': ip, ...headers };
    if (origin) all.Origin = origin;
    if (cookie) all.Cookie = cookie;
    let payload = raw;
    if (body !== undefined) {
      payload = JSON.stringify(body);
      all['Content-Type'] = 'application/json';
    }
    const res = await handle(new Request(ORIGIN + path, { method, headers: all, body: payload }), bindings);
    const text = await res.text();
    let parsed = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    return { status: res.status, body: parsed, headers: res.headers, cookies: setCookies(res.headers) };
  }

  /**
   * A phone with its own cookie jar (only the session cookie matters here) and passkey.
   * @param {{ ip?: string }} [options]
   */
  function phone({ ip = '196.25.1.10' } = {}) {
    const me = {
      /** the session token the phone holds ('' when signed out) */
      token: '',
      /** @type {import('./passkey.js').Passkey | null} */
      passkey: null,
      /**
       * @param {string} method
       * @param {string} path
       * @param {{ body?: unknown, origin?: string | null, headers?: Record<string, string>, raw?: string }} [options]
       */
      async send(method, path, options = {}) {
        const answer = await send(method, path, { ip, cookie: me.token ? `hn_s=${me.token}` : '', ...options });
        for (const cookie of answer.cookies) {
          const found = /^hn_s=([^;]*);.*Max-Age=(\d+)/.exec(cookie);
          if (found) me.token = found[2] === '0' ? '' : found[1];
        }
        return answer;
      },
      /**
       * Make an account with a new passkey and sign in (the whole ceremony).
       * @param {string} name
       * @param {{ alg?: number, backup?: boolean, signCount?: number }} [options]
       */
      async signUp(name, { alg = ES256, backup, signCount } = {}) {
        const options = await me.send('POST', '/api/auth/register/options', { body: { name, backup } });
        if (options.status !== 200) throw new Error(`register options: ${options.status} ${options.body.error}`);
        me.passkey = await createPasskey(alg, { signCount });
        const credential = await attestation(me.passkey, { challenge: options.body.publicKey.challenge });
        const verified = await me.send('POST', '/api/auth/register/verify', { body: { credential } });
        if (verified.status !== 200) throw new Error(`register verify: ${verified.status} ${verified.body.error}`);
        me.passkey.userHandle = options.body.publicKey.user.id;
        return verified.body.me;
      },
      /**
       * Sign in with the phone's passkey (the whole ceremony).
       * @param {Partial<Parameters<typeof assertion>[1]>} [changes] to make a ceremony that must fail
       */
      async signIn(changes = {}) {
        const options = await me.send('POST', '/api/auth/login/options', { body: {} });
        if (options.status !== 200) return options;
        const credential = await assertion(/** @type {any} */ (me.passkey), {
          challenge: options.body.publicKey.challenge,
          ...changes,
        });
        return me.send('POST', '/api/auth/login/verify', { body: { credential } });
      },
    };
    return me;
  }

  /** The owner key, as the owner page sends it. */
  const ownerHeaders = { Authorization: `Bearer ${ownerKey}` };

  return {
    storage,
    clock,
    store,
    send,
    phone,
    ownerHeaders,
    /** Ring the Durable Object's alarm now. */
    tidy: () => tidyUp(storage, clock.now),
  };
}
