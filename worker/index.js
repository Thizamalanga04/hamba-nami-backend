/* Hamba nami on Cloudflare (free plan). Files in web/ are served as they are, without running this script; it only
   runs when no file matches the address, and answers:
     GET    /config.js        everyone: empty default settings (web/config.js is never committed, so there is none)
     GET    /api/lines        everyone: the routes the owner published from taxi permits
     GET    /api/owner        owner: check the owner key
     POST   /api/lines        owner: publish or update one route line
     DELETE /api/lines/<id>   owner: take a route down (the estimated one comes back)
   Published lines live in one small Durable Object (built-in storage, nothing to set up). The owner key is the
   OWNER_KEY secret; until it is set, publishing is switched off. The rules themselves are in lines.js (also how
   wrong keys are counted, and why a phone that used the right key gets a signed note). */
import { DurableObject } from 'cloudflare:workers';
import {
  checkKey,
  clientId,
  isExpired,
  isKeySet,
  isLocked,
  isTrustedPhone,
  LOCK_WINDOW_MS,
  MAX_WRONG_KEYS_ALL,
  nextFailState,
  trustedCookie,
  validateLine,
} from './lines.js';

/** @typedef {import('./lines.js').PublishedLine} PublishedLine */
/** @typedef {import('./lines.js').FailRecord} FailRecord */

const LINE_PREFIX = 'line:';
const FAIL_PREFIX = 'fail:';
/** The counter of wrong keys from all connections together (connection counters are 64 hex characters). */
const FAIL_ALL = FAIL_PREFIX + 'everyone';
const MAX_LINES = 200;
const MAX_BODY_CHARS = 3_000_000;
/** Durable Object storage deletes at most this many keys in one call. */
const DELETE_BATCH = 128;

const DEFAULT_CONFIG =
  '/* no web/config.js: the app uses its own map tiles */\nself.HAMBA_CONFIG = self.HAMBA_CONFIG || {};\n';

/** The published routes, and the wrong-key counters, in one Durable Object. */
export class RouteStore extends DurableObject {
  /** @returns {Promise<PublishedLine[]>} */
  async list() {
    const entries = await this.ctx.storage.list({ prefix: LINE_PREFIX });
    return [...entries.values()];
  }

  /**
   * Save a line (a new one, or a new version of one already published).
   * @param {PublishedLine} line
   * @returns {Promise<boolean>} false when the limit of published lines is reached
   */
  async put(line) {
    const key = LINE_PREFIX + line.id;
    const entries = await this.ctx.storage.list({ prefix: LINE_PREFIX });
    if (entries.size >= MAX_LINES && !entries.has(key)) return false;
    await this.ctx.storage.put(key, line);
    return true;
  }

  /** @param {string} id */
  async remove(id) {
    return this.ctx.storage.delete(LINE_PREFIX + id);
  }

  /**
   * Is this connection paused?
   * @param {string} client  from clientId()
   * @param {boolean} trusted  the phone carries a valid note that it used the right key before
   * @returns {Promise<'connection' | 'everyone' | null>} which pause applies, null for none
   */
  async pauseFor(client, trusted) {
    const now = Date.now();
    /** @type {Map<string, FailRecord>} */
    const records = await this.ctx.storage.get([FAIL_PREFIX + client, FAIL_ALL]);
    if (isLocked(records.get(FAIL_PREFIX + client), now)) return 'connection';
    if (!trusted && isLocked(records.get(FAIL_ALL), now, MAX_WRONG_KEYS_ALL)) return 'everyone';
    return null;
  }

  /**
   * One more wrong key: counted for this connection and for everyone together.
   * @param {string} client  from clientId()
   */
  async countWrongKey(client) {
    const now = Date.now();
    const key = FAIL_PREFIX + client;
    /** @type {Map<string, FailRecord>} */
    const records = await this.ctx.storage.get([key, FAIL_ALL]);
    await this.ctx.storage.put({
      [key]: nextFailState(records.get(key), now),
      [FAIL_ALL]: nextFailState(records.get(FAIL_ALL), now),
    });
    // a counter only matters for an hour: an alarm then tidies it away (see alarm below)
    if ((await this.ctx.storage.getAlarm()) == null) await this.ctx.storage.setAlarm(now + LOCK_WINDOW_MS);
  }

  /** Cloudflare calls this when the alarm rings: delete counters whose hour is over, check again later for the rest. */
  async alarm() {
    const now = Date.now();
    const records = await this.ctx.storage.list({ prefix: FAIL_PREFIX });
    const expired = [];
    for (const [key, record] of records) {
      if (isExpired(record, now)) expired.push(key);
    }
    for (let i = 0; i < expired.length; i += DELETE_BATCH) {
      await this.ctx.storage.delete(expired.slice(i, i + DELETE_BATCH));
    }
    if (expired.length < records.size) await this.ctx.storage.setAlarm(now + LOCK_WINDOW_MS);
  }
}

/**
 * A JSON answer that is never cached by the browser unless `extraHeaders` says so.
 * @param {unknown} body
 * @param {number} [status]
 * @param {Record<string, string>} [extraHeaders]
 */
function json(body, status = 200, extraHeaders = {}) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    ...extraHeaders,
  };
  return new Response(JSON.stringify(body), { status, headers });
}

/** The app loads /config.js for optional settings; answering with empty settings saves a 404 on every page load. */
function defaultConfig() {
  return new Response(DEFAULT_CONFIG, {
    headers: {
      'Content-Type': 'text/javascript; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

/**
 * Owner actions: publish, take down, check the key. Every one needs the owner key.
 * @param {Request} req
 * @param {URL} url
 * @param {any} store  the RouteStore Durable Object
 * @param {unknown} ownerKey  env.OWNER_KEY
 */
async function ownerAction(req, url, store, ownerKey) {
  if (!['GET', 'POST', 'DELETE'].includes(req.method)) return json({ error: 'Not allowed.' }, 405);
  if (!isKeySet(ownerKey)) {
    return json(
      { error: 'Publishing is not switched on yet: add the OWNER_KEY secret (12 or more characters) in Cloudflare.' },
      503,
    );
  }

  // the pauses are checked before the key, so a paused guesser never learns whether a key was right
  const now = Date.now();
  const [client, trusted] = await Promise.all([
    clientId(req.headers.get('CF-Connecting-IP'), ownerKey),
    isTrustedPhone(req.headers.get('Cookie'), ownerKey, now),
  ]);
  const pause = await store.pauseFor(client, trusted);
  if (pause === 'connection') {
    return json({ error: 'Too many wrong owner keys from this connection. Try again in an hour.' }, 429);
  }
  if (pause === 'everyone') {
    return json(
      {
        error:
          'Owner actions are paused for an hour: many wrong owner keys came from many connections. ' +
          'A phone that has used the right key before still works.',
      },
      429,
    );
  }
  if ((await checkKey(req.headers.get('Authorization'), ownerKey)) !== true) {
    // a request with no key at all is someone opening the page, not guessing: it does not count
    if (req.headers.get('Authorization')) await store.countWrongKey(client);
    return json({ error: 'That owner key is not right.' }, 401);
  }

  const response = await ownerAnswer(req, url, store);
  // the right key: this phone gets (or renews) its note, so a pause for everyone does not stop it
  response.headers.append('Set-Cookie', await trustedCookie(ownerKey, now));
  return response;
}

/**
 * What the owner asked for, once the key is known to be right.
 * @param {Request} req
 * @param {URL} url
 * @param {any} store  the RouteStore Durable Object
 */
async function ownerAnswer(req, url, store) {
  if (url.pathname === '/api/owner' && req.method === 'GET') return json({ ok: true });
  if (url.pathname === '/api/lines' && req.method === 'POST') return publish(req, store);
  const remove = /^\/api\/lines\/([a-z0-9][a-z0-9-]{2,79})$/.exec(url.pathname);
  if (remove && req.method === 'DELETE') {
    await store.remove(remove[1]);
    return json({ ok: true });
  }
  return json({ error: 'Not found.' }, 404);
}

/**
 * @param {Request} req
 * @param {any} store  the RouteStore Durable Object
 */
async function publish(req, store) {
  const text = await req.text();
  if (text.length > MAX_BODY_CHARS) return json({ error: 'That route is too big.' }, 413);
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return json({ error: 'That is not a route line.' }, 400);
  }
  const checked = validateLine(body);
  if (checked.error) return json({ error: checked.error }, 400);
  if (!(await store.put(checked.line))) {
    return json({ error: 'There are already 200 published routes. Take some down first.' }, 409);
  }
  return json({ ok: true, id: checked.line.id, length_m: checked.line.length_m });
}

export default {
  /**
   * @param {Request} req
   * @param {{ ASSETS: { fetch: typeof fetch }, STORE: any, OWNER_KEY?: string }} env
   */
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === '/config.js' && req.method === 'GET') return defaultConfig();
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);

    const store = env.STORE.get(env.STORE.idFromName('lines'));
    if (url.pathname === '/api/lines' && req.method === 'GET') {
      return json({ lines: await store.list() }, 200, { 'Cache-Control': 'no-cache' });
    }
    return ownerAction(req, url, store, env.OWNER_KEY);
  },
};
