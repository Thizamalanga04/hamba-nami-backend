/* Every request the Worker answers, without Cloudflare code, so tests/web/*.test.js can send it requests in Node.
   Files in web/ are served by Cloudflare without running the Worker at all; this only runs for addresses that match
   no file: /config.js (empty default settings) and /api/ (the answers below). Like a post office counter: it reads
   the form, checks it is filled in and allowed, and passes it to the one back office (the Durable Object), which
   keeps the records (community.js).

   Sessions travel in the hn_s cookie (auth.js). A request that changes something must come from our own pages
   (the Origin check), unless it carries the owner key. Owner actions take the owner key exactly as before v0.15
   (with the pauses after wrong keys, see lines.js) or, without the key, the session of the owner's own account. */
import { LIMITS, LINE_ID, SUGGESTION_ID } from '../web/js/shared/community-rules.js';
import { ACCOUNT_ID } from './accounts.js';
import {
  clearedSessionCookie,
  hashToken,
  newSessionToken,
  readSessionToken,
  sameOrigin,
  sessionCookie,
} from './auth.js';
import { ROUTE_ID } from './coverage.js';
import { FEEDBACK_ID } from './feedback.js';
import {
  checkKey,
  checkLine,
  clientId,
  isKeySet,
  isTrustedPhone,
  permitRef,
  readPermitNumber,
  trustedCookie,
} from './lines.js';

/** @typedef {import('./reply.js').Reply} Reply */
/** @typedef {import('./community.js').OwnerProof} OwnerProof */

/**
 * The Durable Object, or anything with the same run(): community.js runOperation over some storage.
 * @typedef {{ run: (operation: string, input: object) => Promise<any> }} Store
 */

/**
 * @typedef {object} Bindings
 * @property {() => Store} store the Durable Object (made only for /api/ requests)
 * @property {{ fetch: (request: Request) => Promise<Response> }} assets the files in web/
 * @property {string | undefined} ownerKey env.OWNER_KEY
 */

/**
 * What a route handler gets.
 * @typedef {object} Context
 * @property {Request} req
 * @property {URL} url
 * @property {number} now
 * @property {Store} store
 * @property {string | undefined} ownerKey
 * @property {string | null} token the session token the phone sent
 * @property {string | null} hash its SHA-256 (what the Durable Object knows sessions by)
 * @property {string[]} params the parts of the address the route's pattern picked out
 * @property {(line: unknown) => Promise<boolean>} isEstimated is this an estimated line (in web/data/network.json)?
 */

/** @typedef {(ctx: Context) => Promise<Response>} Handler */

const DEFAULT_CONFIG =
  '/* no web/config.js: the app uses its own map tiles */\nself.HAMBA_CONFIG = self.HAMBA_CONFIG || {};\n';

/** Biggest body of most requests (a passkey, a vote, feedback). */
const SMALL_BODY = 16000;
/** A suggested way or a route a rider sends: up to 1500 points. */
const TRACK_BODY = 120000;
/** A published route can be a few hundred KB. */
const LINE_BODY = 3000000;
/** A permit number to look up: { "number": "..." }. */
const MATCH_BODY = 1000;
/** How long the list of estimated lines is trusted before network.json is read again. */
const NETWORK_TTL_MS = 10 * 60 * 1000;
/** Methods that change something: they must come from our own pages. */
const CHANGES = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * A JSON answer that is never cached by the browser unless `extraHeaders` says so.
 * @param {unknown} body
 * @param {number} [status]
 * @param {Record<string, string>} [extraHeaders]
 */
export function json(body, status = 200, extraHeaders = {}) {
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
 * The Durable Object's reply as an HTTP response, with the session cookie it asks for.
 * @param {Context} ctx
 * @param {Reply} reply
 * @param {string} [newToken] the token made for this request (sign-up and sign-in)
 */
function respond(ctx, reply, newToken) {
  const response = json(reply.body, reply.status);
  if (reply.cookie === 'set' && newToken) response.headers.append('Set-Cookie', sessionCookie(newToken));
  if (reply.cookie === 'renew' && ctx.token) response.headers.append('Set-Cookie', sessionCookie(ctx.token));
  if (reply.cookie === 'clear') response.headers.append('Set-Cookie', clearedSessionCookie());
  return response;
}

/**
 * Read a JSON object body.
 * @param {Request} req
 * @param {number} maxChars
 * @param {{ tooBig?: string, unreadable?: string }} [words]
 * @returns {Promise<{ body: Record<string, any> } | { refused: Response }>}
 */
async function readBody(req, maxChars, words = {}) {
  const tooBig = () => ({ refused: json({ error: words.tooBig || 'That is too big to send.' }, 413) });
  // a body far bigger than allowed is refused before it is read
  if (Number(req.headers.get('Content-Length')) > maxChars * 4) return tooBig();
  const text = await req.text();
  if (text.length > maxChars) return tooBig();
  try {
    const body = JSON.parse(text);
    if (body && typeof body === 'object' && !Array.isArray(body)) return { body };
  } catch {
    /* refused below */
  }
  return { refused: json({ error: words.unreadable || 'That could not be read. Try again.' }, 400) };
}

/**
 * The connection a request came from, as a keyed hash (lines.js clientId): for rate limits and wrong-key pauses.
 * @param {Context} ctx
 */
const connection = ctx => clientId(ctx.req.headers.get('CF-Connecting-IP'), ctx.ownerKey || '');

/**
 * Run an operation and answer with its reply.
 * @param {Context} ctx
 * @param {string} operation
 * @param {object} input
 */
async function answer(ctx, operation, input) {
  return respond(ctx, await ctx.store.run(operation, input));
}

/* ---------- the owner key ---------- */

/**
 * Check the owner key in the Authorization header, with the pauses after wrong keys (lines.js). The pauses are
 * checked before the key, so a paused guesser never learns whether a key was right.
 * @param {Context} ctx
 * @returns {Promise<Response | null>} null when the key is right
 */
async function checkOwnerKey(ctx) {
  const { req, store, ownerKey, now } = ctx;
  const [client, trusted] = await Promise.all([
    connection(ctx),
    isTrustedPhone(req.headers.get('Cookie'), /** @type {string} */ (ownerKey), now),
  ]);
  const pause = await store.run('pauseFor', { client, trusted });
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
    if (req.headers.get('Authorization')) await store.run('countWrongKey', { client });
    return json({ error: 'That owner key is not right.' }, 401);
  }
  return null;
}

/** Until OWNER_KEY is set, every owner action is switched off. */
const keyNotSet = () =>
  json(
    { error: 'Publishing is not switched on yet: add the OWNER_KEY secret (12 or more characters) in Cloudflare.' },
    503,
  );

/**
 * An owner action. With an Authorization header: the owner key, as before v0.15 (the phone also gets its "used the
 * right key" note). Without one: the session of the owner's account, which the Durable Object checks.
 * @param {(ctx: Context, owner: OwnerProof) => Promise<Response>} act
 * @returns {Handler}
 */
function ownerOnly(act) {
  return async ctx => {
    if (!isKeySet(ctx.ownerKey)) return keyNotSet();
    if (!ctx.req.headers.get('Authorization')) return act(ctx, { hash: ctx.hash });
    const refused = await checkOwnerKey(ctx);
    if (refused) return refused;
    const response = await act(ctx, { key: true });
    response.headers.append('Set-Cookie', await trustedCookie(ctx.ownerKey, ctx.now));
    return response;
  };
}

/* ---------- the handlers ---------- */

/**
 * A handler that sends the operation only the session.
 * @param {string} operation
 * @returns {Handler}
 */
const sessionOnly = operation => ctx => answer(ctx, operation, { hash: ctx.hash });

/**
 * A handler for a line id in the address (404 when it is not one).
 * @param {(ctx: Context, line: string) => Promise<Response>} act
 * @returns {Handler}
 */
const withLine = act => ctx => (LINE_ID.test(ctx.params[0]) ? act(ctx, ctx.params[0]) : notFound());

const notFound = async () => json({ error: 'Not found.' }, 404);

/**
 * Sign-up and sign-in, second step: the Worker makes the new session's token, the Durable Object checks the
 * passkey and keeps the token's hash.
 * @param {'registerVerify' | 'loginVerify'} operation
 * @returns {Handler}
 */
function ceremony(operation) {
  return async ctx => {
    const read = await readBody(ctx.req, SMALL_BODY);
    if ('refused' in read) return read.refused;
    const token = newSessionToken();
    const reply = await ctx.store.run(operation, {
      credential: read.body.credential,
      origin: ctx.url.origin,
      rpId: ctx.url.hostname,
      newHash: await hashToken(token),
      // a guest pass on the phone becomes the new account, or hands over to the account signed in to
      hash: ctx.hash,
    });
    return respond(ctx, reply, token);
  };
}

/**
 * POST /api/guest: a guest pass (an anonymous account and its session), or the phone's own account when it has a
 * session already. The body ({}) is not read: there is nothing in it.
 * @type {Handler}
 */
async function guestPass(ctx) {
  const token = newSessionToken();
  const reply = await ctx.store.run('guest', {
    hash: ctx.hash,
    newHash: await hashToken(token),
    client: await connection(ctx),
  });
  return respond(ctx, reply, token);
}

/**
 * A body for an operation of the signed-in rider or guest pass (routes riders ride, asks for routes).
 * @param {string} operation
 * @param {number} maxChars
 * @returns {Handler}
 */
function withBody(operation, maxChars) {
  return async ctx => {
    const read = await readBody(ctx.req, maxChars);
    if ('refused' in read) return read.refused;
    return answer(ctx, operation, { hash: ctx.hash, body: read.body });
  };
}

/**
 * Votes and suggested ways: a body naming a line, from a signed-in rider.
 * @param {'vote' | 'suggest'} operation
 * @param {number} maxChars
 * @returns {Handler}
 */
function aboutLine(operation, maxChars) {
  return async ctx => {
    const read = await readBody(ctx.req, maxChars);
    if ('refused' in read) return read.refused;
    const { body } = read;
    return answer(ctx, operation, { hash: ctx.hash, body, estimated: await ctx.isEstimated(body.line) });
  };
}

/** @type {Handler} */
async function registerOptions(ctx) {
  const read = await readBody(ctx.req, SMALL_BODY);
  if ('refused' in read) return read.refused;
  const { name, backup } = read.body;
  return answer(ctx, 'registerOptions', {
    name,
    backup,
    client: await connection(ctx),
    rpId: ctx.url.hostname,
    hash: ctx.hash,
  });
}

/** @type {Handler} */
async function loginOptions(ctx) {
  return answer(ctx, 'loginOptions', { client: await connection(ctx), rpId: ctx.url.hostname });
}

/** @type {Handler} */
async function patchMe(ctx) {
  const read = await readBody(ctx.req, SMALL_BODY);
  if ('refused' in read) return read.refused;
  return answer(ctx, 'patchMe', { hash: ctx.hash, body: read.body });
}

/** @type {Handler} */
async function putTrips(ctx) {
  const read = await readBody(ctx.req, LIMITS.tripsBodyChars, {
    tooBig: 'Too many trips to back up. Remove some first.',
  });
  if ('refused' in read) return read.refused;
  return answer(ctx, 'putTrips', { hash: ctx.hash, body: read.body });
}

/**
 * POST /api/me/owner: the owner key (with the usual pauses) links the signed-in account to the owner.
 * @type {Handler}
 */
async function becomeOwner(ctx) {
  if (!isKeySet(ctx.ownerKey)) return keyNotSet();
  const refused = await checkOwnerKey(ctx);
  if (refused) return refused;
  const response = await answer(ctx, 'becomeOwner', { hash: ctx.hash });
  response.headers.append('Set-Cookie', await trustedCookie(ctx.ownerKey, ctx.now));
  return response;
}

/** @type {Handler} */
async function sendFeedback(ctx) {
  const read = await readBody(ctx.req, SMALL_BODY);
  if ('refused' in read) return read.refused;
  const { body } = read;
  return answer(ctx, 'feedback', {
    hash: ctx.hash,
    body,
    client: await connection(ctx),
    estimated: await ctx.isEstimated(body.line),
  });
}

/** @type {Handler} */
async function publishedLines(ctx) {
  const { lines, reviews, fares } = await ctx.store.run('published', {});
  return json({ lines, reviews, fares }, 200, { 'Cache-Control': 'no-cache' });
}

/**
 * POST /api/lines: publish or update one route line. A verified permit's number is turned into its fingerprint here
 * (checkLine) and goes no further: it is never stored, logged or sent back.
 */
const publish = ownerOnly(async (ctx, owner) => {
  const read = await readBody(ctx.req, LINE_BODY, {
    tooBig: 'That route is too big.',
    unreadable: 'That is not a route line.',
  });
  if ('refused' in read) return read.refused;
  const checked = await checkLine(read.body, ctx.ownerKey, ctx.now);
  if ('status' in checked) return json({ error: checked.error }, checked.status);
  return answer(ctx, 'publish', { owner, line: checked.line });
});

/** POST /api/owner/permit-match { number }: the published routes of the permit with this number (by fingerprint). */
const permitMatch = ownerOnly(async (ctx, owner) => {
  const read = await readBody(ctx.req, MATCH_BODY, { tooBig: 'That permit number is too long.' });
  if ('refused' in read) return read.refused;
  const number = readPermitNumber(read.body.number);
  if ('error' in number) return json({ error: number.error }, 400);
  const ref = await permitRef(/** @type {string} */ (ctx.ownerKey), number.squeezed);
  return answer(ctx, 'permitMatch', { owner, ref });
});

/** PUT /api/owner/fares/<line>: a taxi line's price (community-rules.js checkFare; the line comes from the address). */
const putFare = ownerOnly(async (ctx, owner) => {
  const line = ctx.params[0];
  if (!LINE_ID.test(line)) return notFound();
  const read = await readBody(ctx.req, SMALL_BODY);
  if ('refused' in read) return read.refused;
  return answer(ctx, 'putFare', { owner, body: { ...read.body, line }, estimated: await ctx.isEstimated(line) });
});

/** POST /api/owner/accounts/<id>/block */
const block = ownerOnly(async (ctx, owner) => {
  if (!ACCOUNT_ID.test(ctx.params[0])) return notFound();
  const read = await readBody(ctx.req, SMALL_BODY);
  if ('refused' in read) return read.refused;
  if (typeof read.body.blocked !== 'boolean') return json({ error: 'Say whether to block or unblock.' }, 400);
  return answer(ctx, 'block', { owner, acct: ctx.params[0], blocked: read.body.blocked });
});

/**
 * An owner action whose address ends in an id of some kind.
 * @param {RegExp} pattern what the id must look like (404 when it does not)
 * @param {string} operation
 * @param {string} field the input field the id goes in
 */
const ownerWithId = (pattern, operation, field) =>
  ownerOnly((ctx, owner) =>
    pattern.test(ctx.params[0]) ? answer(ctx, operation, { owner, [field]: ctx.params[0] }) : notFound(),
  );

/**
 * An owner action with no id.
 * @param {string} operation
 */
const ownerPlain = operation => ownerOnly((ctx, owner) => answer(ctx, operation, { owner }));

/** @type {Array<[string, RegExp, Handler]>} method, address, handler */
const ROUTES = [
  ['GET', /^\/api\/lines$/, publishedLines],
  ['POST', /^\/api\/lines$/, publish],
  ['DELETE', /^\/api\/lines\/([^/]+)$/, ownerWithId(/^[a-z0-9][a-z0-9-]{2,79}$/, 'takeDown', 'id')],

  ['POST', /^\/api\/auth\/register\/options$/, registerOptions],
  ['POST', /^\/api\/auth\/register\/verify$/, ceremony('registerVerify')],
  ['POST', /^\/api\/auth\/login\/options$/, loginOptions],
  ['POST', /^\/api\/auth\/login\/verify$/, ceremony('loginVerify')],
  ['POST', /^\/api\/auth\/logout$/, sessionOnly('logout')],
  ['POST', /^\/api\/guest$/, guestPass],

  ['GET', /^\/api\/me$/, sessionOnly('me')],
  ['PATCH', /^\/api\/me$/, patchMe],
  ['DELETE', /^\/api\/me$/, sessionOnly('deleteMe')],
  ['GET', /^\/api\/me\/trips$/, sessionOnly('getTrips')],
  ['PUT', /^\/api\/me\/trips$/, putTrips],
  ['POST', /^\/api\/me\/owner$/, becomeOwner],

  [
    'GET',
    /^\/api\/review\/([^/]+)$/,
    withLine(async (ctx, line) =>
      answer(ctx, 'review', { hash: ctx.hash, line, estimated: await ctx.isEstimated(line) }),
    ),
  ],
  ['POST', /^\/api\/votes$/, aboutLine('vote', SMALL_BODY)],
  ['DELETE', /^\/api\/votes\/([^/]+)$/, withLine((ctx, line) => answer(ctx, 'unvote', { hash: ctx.hash, line }))],
  ['POST', /^\/api\/suggestions$/, aboutLine('suggest', TRACK_BODY)],
  ['POST', /^\/api\/feedback$/, sendFeedback],
  ['POST', /^\/api\/routes$/, withBody('sendRoute', TRACK_BODY)],
  ['POST', /^\/api\/asks$/, withBody('ask', SMALL_BODY)],

  ['GET', /^\/api\/owner$/, ownerPlain('ownerCheck')],
  ['GET', /^\/api\/owner\/lines$/, ownerPlain('ownerLines')],
  ['POST', /^\/api\/owner\/permit-match$/, permitMatch],
  ['GET', /^\/api\/owner\/reviews$/, ownerPlain('ownerReviews')],
  ['GET', /^\/api\/owner\/review\/([^/]+)$/, ownerWithId(LINE_ID, 'ownerReview', 'line')],
  ['DELETE', /^\/api\/owner\/suggestions\/([^/]+)$/, ownerWithId(SUGGESTION_ID, 'hideSuggestion', 'id')],
  ['POST', /^\/api\/owner\/review\/([^/]+)\/reset$/, ownerWithId(LINE_ID, 'resetLine', 'line')],
  ['POST', /^\/api\/owner\/accounts\/([^/]+)\/block$/, block],
  ['GET', /^\/api\/owner\/feedback$/, ownerPlain('ownerFeedback')],
  ['DELETE', /^\/api\/owner\/feedback\/([^/]+)$/, ownerWithId(FEEDBACK_ID, 'deleteFeedback', 'id')],
  ['GET', /^\/api\/owner\/coverage$/, ownerPlain('coverage')],
  ['GET', /^\/api\/owner\/routes\/([^/]+)$/, ownerWithId(ROUTE_ID, 'ownerRoute', 'id')],
  ['DELETE', /^\/api\/owner\/routes\/([^/]+)$/, ownerWithId(ROUTE_ID, 'deleteRoute', 'id')],
  ['GET', /^\/api\/owner\/fares$/, ownerPlain('ownerFares')],
  ['PUT', /^\/api\/owner\/fares\/([^/]+)$/, putFare],
  ['DELETE', /^\/api\/owner\/fares\/([^/]+)$/, ownerWithId(LINE_ID, 'deleteFare', 'line')],
];

/** Owner actions that may prove themselves with the owner key alone (they use no session when the key is sent). */
const KEY_ONLY = /^\/api\/(?:lines(?:\/|$)|owner\/)/;

/**
 * Must this request show it came from one of our pages? Every request that changes something, except an owner action
 * that proves itself with the owner key instead. Anything that uses a session always must (linking the key to an
 * account included), whatever headers it carries.
 * @param {Request} req
 * @param {URL} url
 */
function needsOrigin(req, url) {
  if (!CHANGES.has(req.method)) return false;
  return !(req.headers.get('Authorization') && KEY_ONLY.test(url.pathname));
}

/**
 * Make the Worker's request handler. Each copy remembers the estimated lines' ids for NETWORK_TTL_MS.
 * @param {{ clock?: () => number }} [options] clock: for tests
 * @returns {(req: Request, bindings: Bindings) => Promise<Response>}
 */
export function createRouter({ clock = Date.now } = {}) {
  /** @type {{ ids: Set<string> | null, at: number }} */
  let network = { ids: null, at: 0 };

  /**
   * The ids of the estimated lines, read from web/data/network.json (the same file the app uses).
   * @param {Bindings['assets']} assets
   * @param {URL} url
   * @param {number} now
   */
  async function estimatedIds(assets, url, now) {
    if (network.ids && now - network.at < NETWORK_TTL_MS) return network.ids;
    try {
      const res = await assets.fetch(new Request(new URL('/data/network.json', url)));
      if (!res.ok) throw new Error(`network.json: ${res.status}`);
      const net = await res.json();
      const lines = Array.isArray(net && net.lines) ? net.lines : [];
      network = {
        ids: new Set(lines.map((/** @type {any} */ l) => l && l.id).filter(id => typeof id === 'string')),
        at: now,
      };
    } catch (err) {
      // keep the last list we read; without any, no estimated line can be checked until the next request
      if (!network.ids) throw err;
    }
    return network.ids;
  }

  return async function handle(req, bindings) {
    const url = new URL(req.url);
    if (url.pathname === '/config.js' && req.method === 'GET') return defaultConfig();
    if (!url.pathname.startsWith('/api/')) return bindings.assets.fetch(req);

    if (needsOrigin(req, url) && !sameOrigin(req.headers.get('Origin'), url)) {
      return json({ error: 'Not allowed from another site.' }, 403);
    }
    const matching = ROUTES.filter(([, pattern]) => pattern.test(url.pathname));
    if (!matching.length) return json({ error: 'Not found.' }, 404);
    const route = matching.find(([method]) => method === req.method);
    if (!route) return json({ error: 'Not allowed.' }, 405);

    const now = clock();
    const token = readSessionToken(req.headers.get('Cookie'));
    /** @type {Context} */
    const ctx = {
      req,
      url,
      now,
      store: bindings.store(),
      ownerKey: bindings.ownerKey,
      token,
      hash: token ? await hashToken(token) : null,
      params: /** @type {RegExpExecArray} */ (route[1].exec(url.pathname)).slice(1),
      isEstimated: async line => typeof line === 'string' && (await estimatedIds(bindings.assets, url, now)).has(line),
    };
    try {
      return await route[2](ctx);
    } catch (err) {
      console.error('api', req.method, url.pathname, err);
      return json({ error: 'Something went wrong on our side. Try again later.' }, 500);
    }
  };
}
