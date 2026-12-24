/* Rider accounts: a nickname and a passkey, nothing else (POPIA: no real names, e-mail, phone or ID numbers).
   Plain functions over Durable Object storage (kv.js Storage), run inside the Durable Object by community.js.

   Guest passes (v0.17): a rider without an account who rates a route gets an anonymous account with the role 'guest'
   (named 'Guest', no passkey, nothing typed) and the usual session cookie. Creating a passkey account on that phone
   turns the guest pass into the rider's account (same id, votes and reputation); signing in to an existing account
   there moves what the guest sent into it (community.js) and deletes the guest pass.

   Records (one key each):
     acct:<id>          Account
     cred:<credential>  Passkey (the public key: the padlock, never the key)
     chal:<challenge>   a challenge we gave out, for 5 minutes and one use
     sess:<sha-256 hex> Session (the phone keeps the token; we keep only its hash)
     trips:<id>         the rider's backed-up trips and Home/Work (only while their backup is on)
     gpass:<id>         GuestNote: when a guest pass goes if it is not used again (GUEST_KEPT_MS after its session
                        runs out; the alarm then deletes it with everything it sent, see community.js tidyUp)
     meta:accounts      how many accounts there are (at most MAX_ACCOUNTS) */
import { checkName, checkTripsBody, levelOf } from '../web/js/shared/community-rules.js';
import {
  ALGORITHMS,
  fromBase64url,
  PASSKEY_FAILED,
  randomBytes,
  readClientData,
  RENEW_BELOW_MS,
  SESSION_MS,
  toBase64url,
  verifyAssertion,
  verifyRegistration,
} from './auth.js';
import { deleteMany, expireAt, forgetExpiry, forgetRates, getMany, MINUTE, useOnce } from './kv.js';
import { ok, refuse } from './reply.js';

/** @typedef {import('./kv.js').Storage} Storage */
/** @typedef {import('./reply.js').Reply} Reply */
/** @typedef {import('../web/js/shared/community-rules.js').Level} Level */

/**
 * @typedef {object} Account
 * @property {string} id random (16 bytes as base64url); also the passkey's user handle
 * @property {string} name the nickname, as checkName() allows it
 * @property {number} created ms
 * @property {'rider' | 'owner' | 'association' | 'guest'} role 'guest': a guest pass (no passkey, name 'Guest')
 * @property {boolean} backup the rider chose to back up their trips here
 * @property {number} agreed votes that agreed with what riders decided (reputation, see review.js)
 * @property {number} disagreed votes that did not
 * @property {boolean} blocked the owner blocked it: its votes weigh nothing and it may not vote or suggest
 * @property {string[]} voted the lines it has a vote on
 * @property {string[]} sugs the ways it suggested (until the owner resets that line or the account is deleted)
 * @property {string[]} creds its passkeys' ids
 * @property {string[]} sessions the hashes of its sessions, oldest first
 * @property {string[]} [routes] ids of the taxi routes it sent (coverage.js), once it sent one
 * @property {string[]} [asks] the cells it asked for routes in (coverage.js), once it asked
 */

/**
 * The account as the app sees it (GET /api/me).
 * @typedef {object} Me
 * @property {string} name
 * @property {string} since 'YYYY-MM'
 * @property {Account['role']} role
 * @property {boolean} backup
 * @property {number} votes how many lines they voted on
 * @property {number} agreed
 * @property {Level} level
 */

/**
 * @typedef {object} Passkey
 * @property {string} acct
 * @property {string} publicKey SPKI, base64url
 * @property {number} alg
 * @property {number} signCount
 * @property {string[]} transports
 * @property {number} created
 */

/** @typedef {{ acct: string, exp: number }} Session */
/** @typedef {{ exp: number }} GuestNote exp: ms, when the guest pass goes unless a session of it is still live */

/** At most this many accounts: a ceiling on what one free Durable Object keeps. */
export const MAX_ACCOUNTS = 50000;
/** Sessions one account keeps (one per phone); signing in on one more signs the oldest out. */
export const MAX_SESSIONS = 10;
/** How long the phone has to finish making or using a passkey. */
const CHALLENGE_MS = 5 * MINUTE;
/** How long the browser waits for the rider (sent with the options), ms. */
const PASSKEY_TIMEOUT_MS = 120000;

export const ACCOUNT_ID = /^[A-Za-z0-9_-]{22}$/;
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const HASH = /^[0-9a-f]{64}$/;
const ACCOUNT_COUNT = 'meta:accounts';
/** A guest pass with no session left for this long is deleted (nobody can ever use it again: it has no passkey). */
export const GUEST_KEPT_MS = 180 * 24 * 60 * MINUTE;
export const GUEST_NOTE = 'gpass:';

export const UNKNOWN_PASSKEY = 'This passkey is not known here. Create an account instead.';
const TOO_SLOW = 'That took too long. Try again.';
const FULL = 'Hamba nami cannot take new accounts right now. Try again later.';
const TOO_MANY_GUESTS = 'Too many new guest passes from here today. Try again tomorrow.';

/** @param {string} id */
export const accountKey = id => `acct:${id}`;
/** @param {string} id */
const credentialKey = id => `cred:${id}`;
/** @param {string} hash */
const sessionKey = hash => `sess:${hash}`;
/** @param {string} id */
const tripsKey = id => `trips:${id}`;
/** @param {string} id */
const guestNoteKey = id => GUEST_NOTE + id;

/**
 * @param {Account} account
 * @returns {Me}
 */
export function toMe(account) {
  return {
    name: account.name,
    since: new Date(account.created).toISOString().slice(0, 7),
    role: account.role,
    backup: account.backup,
    votes: account.voted.length,
    agreed: account.agreed,
    level: levelOf(account.agreed),
  };
}

/** @param {Storage} storage @returns {Promise<number>} */
const accountCount = async storage => (await storage.get(ACCOUNT_COUNT)) || 0;

/**
 * A new account with nothing in it yet.
 * @param {string} id
 * @param {string} name
 * @param {Account['role']} role
 * @param {boolean} backup
 * @param {number} now
 * @returns {Account}
 */
const blankAccount = (id, name, role, backup, now) => ({
  id,
  name,
  created: now,
  role,
  backup,
  agreed: 0,
  disagreed: 0,
  blocked: false,
  voted: [],
  sugs: [],
  creds: [],
  sessions: [],
});

/* ---------- sessions ---------- */

/**
 * The account a session belongs to. A session that ran out is deleted; one with less than RENEW_BELOW_MS left is
 * renewed (the caller then gives the phone its cookie again).
 * @param {Storage} storage
 * @param {string | null | undefined} hash from the request's cookie
 * @param {number} now
 * @returns {Promise<{ account: Account, renew: boolean } | null>}
 */
export async function resolveSession(storage, hash, now) {
  if (typeof hash !== 'string' || !HASH.test(hash)) return null;
  const key = sessionKey(hash);
  /** @type {Session | undefined} */
  const session = await storage.get(key);
  if (!session) return null;
  /** @type {Account | undefined} */
  const account = session.exp > now ? await storage.get(accountKey(session.acct)) : undefined;
  if (!account) {
    await storage.delete(key);
    await forgetExpiry(storage, key, session.exp);
    return null;
  }
  if (session.exp - now >= RENEW_BELOW_MS) return { account, renew: false };
  const exp = now + SESSION_MS;
  await storage.put(key, { acct: session.acct, exp });
  await forgetExpiry(storage, key, session.exp);
  await expireAt(storage, key, exp, now);
  if (account.role === 'guest') await noteGuest(storage, account.id, exp, now);
  return { account, renew: true };
}

/**
 * Start a session for this account (the Worker made the token and sends the cookie).
 * @param {Storage} storage
 * @param {Account} account as just read; it is written back with the new session
 * @param {string} hash
 * @param {number} now
 */
async function startSession(storage, account, hash, now) {
  if (!HASH.test(hash)) throw new Error('A session needs a SHA-256 hex hash.');
  const held = await getMany(storage, account.sessions.map(sessionKey));
  // sessions that ran out or were signed out are already gone from storage
  const live = account.sessions.filter(h => held.has(sessionKey(h)) && held.get(sessionKey(h)).exp > now);
  const signedOut = live.splice(0, Math.max(0, live.length - MAX_SESSIONS + 1));
  await deleteMany(storage, signedOut.map(sessionKey));

  const key = sessionKey(hash);
  const exp = now + SESSION_MS;
  account.sessions = [...live, hash];
  await storage.put({ [key]: { acct: account.id, exp }, [accountKey(account.id)]: account });
  await expireAt(storage, key, exp, now);
}

/**
 * Sign out: the session is deleted (the Worker clears the cookie).
 * @param {Storage} storage
 * @param {string | null | undefined} hash
 * @returns {Promise<Reply>}
 */
export async function signOut(storage, hash) {
  if (typeof hash === 'string' && HASH.test(hash)) {
    const key = sessionKey(hash);
    /** @type {Session | undefined} */
    const session = await storage.get(key);
    if (session) {
      await storage.delete(key);
      await forgetExpiry(storage, key, session.exp);
      /** @type {Account | undefined} */
      const account = await storage.get(accountKey(session.acct));
      if (account) {
        account.sessions = account.sessions.filter(h => h !== hash);
        await storage.put(accountKey(account.id), account);
      }
    }
  }
  return ok({ ok: true }, 'clear');
}

/**
 * End every session of an account (a guest pass that just became a rider's account: its old token is gone from the
 * phone). The caller writes the account.
 * @param {Storage} storage
 * @param {Account} account changed in place
 */
async function endSessions(storage, account) {
  /** @type {Map<string, Session>} */
  const held = await getMany(storage, account.sessions.map(sessionKey));
  for (const [key, session] of held) await forgetExpiry(storage, key, session.exp);
  await deleteMany(storage, held.keys());
  account.sessions = [];
}

/* ---------- guest passes ---------- */

/**
 * Note when a guest pass goes: GUEST_KEPT_MS after its newest session runs out (the alarm then checks again).
 * @param {Storage} storage
 * @param {string} id
 * @param {number} sessionEnd ms, when the guest's newest session runs out
 * @param {number} now
 */
export async function noteGuest(storage, id, sessionEnd, now) {
  await forgetGuestNote(storage, id);
  const exp = sessionEnd + GUEST_KEPT_MS;
  await storage.put(guestNoteKey(id), /** @type {GuestNote} */ ({ exp }));
  await expireAt(storage, guestNoteKey(id), exp, now);
}

/**
 * Forget the note of a guest pass (it became a rider's account, or it is being deleted).
 * @param {Storage} storage
 * @param {string} id
 */
async function forgetGuestNote(storage, id) {
  /** @type {GuestNote | undefined} */
  const note = await storage.get(guestNoteKey(id));
  if (!note) return;
  await storage.delete(guestNoteKey(id));
  await forgetExpiry(storage, guestNoteKey(id), note.exp);
}

/**
 * When the newest live session of an account runs out, or 0 when it has none left.
 * @param {Storage} storage
 * @param {Account} account
 * @param {number} now
 */
export async function lastSessionEnd(storage, account, now) {
  /** @type {Map<string, Session>} */
  const held = await getMany(storage, account.sessions.map(sessionKey));
  return Math.max(0, ...[...held.values()].map(session => session.exp).filter(exp => exp > now));
}

/**
 * POST /api/guest: a guest pass for a phone without a session (a rider without an account rates a route). A phone
 * with a valid session (guest or rider) gets nothing new: its own account back.
 * @param {Storage} storage
 * @param {{ hash: string | null, newHash: string, client: string }} input hash: the session the phone sent;
 *   newHash: the hash of the token the Worker will send if a guest pass is made; client: the connection's id
 * @param {number} now
 * @returns {Promise<Reply>}
 */
export async function startGuest(storage, { hash, newHash, client }, now) {
  const session = await resolveSession(storage, hash, now);
  if (session) return ok({ me: toMe(session.account) }, session.renew ? 'renew' : undefined);
  const count = await accountCount(storage);
  if (count >= MAX_ACCOUNTS) return refuse(503, FULL);
  if (await useOnce(storage, 'guest', client, now)) return refuse(429, TOO_MANY_GUESTS);
  const account = blankAccount(toBase64url(randomBytes(16)), 'Guest', 'guest', false, now);
  await storage.put(ACCOUNT_COUNT, count + 1);
  await startSession(storage, account, newHash, now);
  await noteGuest(storage, account.id, now + SESSION_MS, now);
  return ok({ me: toMe(account) }, 'set');
}

/**
 * The guest pass this session belongs to, or null (no session, or a rider's).
 * @param {Storage} storage
 * @param {string | null | undefined} hash
 * @param {number} now
 * @returns {Promise<Account | null>}
 */
export async function guestOf(storage, hash, now) {
  const session = await resolveSession(storage, hash, now);
  return session && session.account.role === 'guest' ? session.account : null;
}

/* ---------- challenges ---------- */

/**
 * @typedef {{ kind: 'reg', name: string, backup: boolean, userId: string, guest?: boolean, exp: number }
 *   | { kind: 'login', exp: number }} Challenge guest: userId is the phone's guest pass, which becomes the account
 */

/**
 * Give out a new challenge: 32 random bytes, valid for CHALLENGE_MS.
 * @param {Storage} storage
 * @param {{ kind: 'reg', name: string, backup: boolean, userId: string, guest?: boolean } | { kind: 'login' }} record
 * @param {number} now
 * @returns {Promise<string>} base64url
 */
async function newChallenge(storage, record, now) {
  const challenge = toBase64url(randomBytes(32));
  const key = `chal:${challenge}`;
  const exp = now + CHALLENGE_MS;
  await storage.put(key, { ...record, exp });
  await expireAt(storage, key, exp, now);
  return challenge;
}

/**
 * Use up a challenge: it is deleted whatever happens next, so a recorded answer can never be sent again.
 * @param {Storage} storage
 * @param {string} challenge as the browser reported it
 * @param {Challenge['kind']} kind
 * @param {number} now
 * @returns {Promise<Challenge | null>} null when it is not one we gave out for this, or its time is up
 */
async function takeChallenge(storage, challenge, kind, now) {
  if (!CHALLENGE.test(challenge)) return null;
  const key = `chal:${challenge}`;
  /** @type {Challenge | undefined} */
  const record = await storage.get(key);
  if (!record) return null;
  await storage.delete(key);
  await forgetExpiry(storage, key, record.exp);
  return record.kind === kind && record.exp > now ? record : null;
}

/* ---------- making an account ---------- */

/**
 * POST /api/auth/register/options: the options for navigator.credentials.create, binary fields as base64url. On a
 * phone with a guest pass the passkey is made for the guest pass's id, so the pass becomes the account.
 * @param {Storage} storage
 * @param {{ name: unknown, backup: unknown, client: string, rpId: string, hash?: string | null }} input client: the
 *   connection's id; hash: the session the phone sent
 * @param {number} now
 * @returns {Promise<Reply>}
 */
export async function registerOptions(storage, { name, backup, client, rpId, hash }, now) {
  const checked = checkName(name);
  if ('error' in checked) return refuse(400, checked.error);
  if ((await accountCount(storage)) >= MAX_ACCOUNTS) return refuse(503, FULL);
  if (await useOnce(storage, 'register', client, now)) {
    return refuse(429, 'Too many new accounts from this connection. Try again in an hour.');
  }
  const guest = await guestOf(storage, hash, now);
  const userId = guest ? guest.id : toBase64url(randomBytes(16));
  const challenge = await newChallenge(
    storage,
    { kind: 'reg', name: checked.name, backup: backup === true, userId, ...(guest ? { guest: true } : {}) },
    now,
  );
  return ok({
    publicKey: {
      challenge,
      rp: { id: rpId, name: 'Hamba nami' },
      user: { id: userId, name: checked.name, displayName: checked.name },
      pubKeyCredParams: ALGORITHMS.map(alg => ({ type: 'public-key', alg })),
      authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'preferred' },
      attestation: 'none',
      timeout: PASSKEY_TIMEOUT_MS,
      excludeCredentials: [],
    },
  });
}

/**
 * POST /api/auth/register/verify: check the new passkey, make the account and sign it in. When the options were for
 * the phone's guest pass, the guest pass becomes this account: same id, votes and reputation, now with the passkey,
 * the nickname and the role 'rider'.
 * @param {Storage} storage
 * @param {{ credential: any, origin: string, rpId: string, newHash: string }} input newHash: the hash of the
 *   session token the Worker will send in the cookie
 * @param {number} now
 * @returns {Promise<Reply>}
 */
export async function registerVerify(storage, { credential, origin, rpId, newHash }, now) {
  const client = readClientData(credential && credential.response && credential.response.clientDataJSON);
  if (!client) return refuse(400, PASSKEY_FAILED);
  const challenge = await takeChallenge(storage, client.data.challenge, 'reg', now);
  // takeChallenge checked the kind already; saying it again tells the reader this is a sign-up challenge
  if (!challenge || challenge.kind !== 'reg') return refuse(400, TOO_SLOW);
  const passkey = await verifyRegistration(credential, { origin, rpId, challenge: client.data.challenge });
  if ('error' in passkey) return refuse(400, passkey.error);

  const credKey = credentialKey(passkey.credentialId);
  if (await storage.get(credKey)) return refuse(409, 'This passkey already has an account. Sign in instead.');
  const count = await accountCount(storage);
  /** @type {Account | undefined} */
  const existing = await storage.get(accountKey(challenge.userId));
  const fromGuest = !!existing && challenge.guest === true && existing.role === 'guest';
  // a new id is 16 random bytes: a clash is not expected in the life of the universe, but never overwrite an account
  // (nor a guest pass that became an account on another try meanwhile)
  if (existing && !fromGuest) return refuse(400, TOO_SLOW);
  if (!fromGuest && count >= MAX_ACCOUNTS) return refuse(503, FULL);

  /** @type {Account} */
  const account = existing || blankAccount(challenge.userId, challenge.name, 'rider', challenge.backup, now);
  // the guest pass's old session ends: the phone gets the account's new one; a rider's account is never tidied away
  if (existing) {
    await endSessions(storage, account);
    await forgetGuestNote(storage, account.id);
  }
  account.name = challenge.name;
  account.role = 'rider';
  account.backup = challenge.backup;
  account.creds = [passkey.credentialId];
  /** @type {Passkey} */
  const stored = {
    acct: account.id,
    publicKey: passkey.publicKey,
    alg: passkey.alg,
    signCount: passkey.signCount,
    transports: passkey.transports,
    created: now,
  };
  await storage.put(fromGuest ? { [credKey]: stored } : { [credKey]: stored, [ACCOUNT_COUNT]: count + 1 });
  await startSession(storage, account, newHash, now);
  return ok({ me: toMe(account) }, 'set');
}

/* ---------- signing in ---------- */

/**
 * POST /api/auth/login/options: the options for navigator.credentials.get. allowCredentials is empty: the phone
 * offers the rider the passkeys it has for this site, so we never need to know who they are first.
 * @param {Storage} storage
 * @param {{ client: string, rpId: string }} input
 * @param {number} now
 * @returns {Promise<Reply>}
 */
export async function loginOptions(storage, { client, rpId }, now) {
  if (await useOnce(storage, 'login', client, now)) {
    return refuse(429, 'Too many sign-ins from this connection. Try again in an hour.');
  }
  const challenge = await newChallenge(storage, { kind: 'login' }, now);
  return ok({
    publicKey: { challenge, rpId, timeout: PASSKEY_TIMEOUT_MS, userVerification: 'preferred', allowCredentials: [] },
  });
}

/**
 * POST /api/auth/login/verify: check the signature with the passkey we keep and sign the account in. A blocked
 * account can still sign in (to delete its data). A guest pass on the phone is handed over by community.js.
 * @param {Storage} storage
 * @param {{ credential: any, origin: string, rpId: string, newHash: string }} input
 * @param {number} now
 * @returns {Promise<Reply>}
 */
export async function loginVerify(storage, { credential, origin, rpId, newHash }, now) {
  const client = readClientData(credential && credential.response && credential.response.clientDataJSON);
  const rawId = credential && fromBase64url(credential.rawId);
  if (!client || !rawId || rawId.length === 0) return refuse(400, PASSKEY_FAILED);
  if (!(await takeChallenge(storage, client.data.challenge, 'login', now))) return refuse(400, TOO_SLOW);

  const credKey = credentialKey(toBase64url(rawId));
  /** @type {Passkey | undefined} */
  const stored = await storage.get(credKey);
  if (!stored) return refuse(401, UNKNOWN_PASSKEY);
  // the phone also says which account it made the passkey for: it must be the account we noted
  const handle = credential.response.userHandle;
  const handleBytes = handle == null || handle === '' ? null : fromBase64url(handle);
  if (handleBytes && toBase64url(handleBytes) !== stored.acct) return refuse(401, PASSKEY_FAILED);

  const checked = await verifyAssertion(credential, {
    origin,
    rpId,
    challenge: client.data.challenge,
    publicKey: stored.publicKey,
    alg: stored.alg,
    signCount: stored.signCount,
  });
  if ('error' in checked) {
    return refuse(checked.reason === 'signature' || checked.reason === 'counter' ? 401 : 400, checked.error);
  }
  /** @type {Account | undefined} */
  const account = await storage.get(accountKey(stored.acct));
  if (!account) {
    await storage.delete(credKey);
    return refuse(401, UNKNOWN_PASSKEY);
  }
  await storage.put(credKey, { ...stored, signCount: checked.signCount });
  await startSession(storage, account, newHash, now);
  return ok({ me: toMe(account) }, 'set');
}

/* ---------- the signed-in rider ---------- */

/**
 * PATCH /api/me: a new nickname, or backup on or off. Turning backup off deletes the backed-up trips.
 * @param {Storage} storage
 * @param {Account} account
 * @param {Record<string, unknown>} body { name?, backup? }
 * @returns {Promise<Reply>}
 */
export async function patchMe(storage, account, body) {
  const next = { ...account };
  if (body.name !== undefined) {
    const checked = checkName(body.name);
    if ('error' in checked) return refuse(400, checked.error);
    next.name = checked.name;
  }
  if (body.backup !== undefined) {
    if (typeof body.backup !== 'boolean') return refuse(400, 'Backup is either on or off.');
    next.backup = body.backup;
  }
  await storage.put(accountKey(account.id), next);
  if (!next.backup) await storage.delete(tripsKey(account.id));
  return ok({ me: toMe(next) });
}

/**
 * GET /api/me/trips
 * @param {Storage} storage
 * @param {Account} account
 * @returns {Promise<Reply>}
 */
export async function getTrips(storage, account) {
  const saved = await storage.get(tripsKey(account.id));
  return ok(saved || { trips: [], places: {}, updated: 0 });
}

/**
 * PUT /api/me/trips: keep the phone's trips and Home/Work, made safe by checkTripsBody(). The phone's copy replaces
 * what was here.
 * @param {Storage} storage
 * @param {Account} account
 * @param {unknown} body
 * @returns {Promise<Reply>}
 */
export async function putTrips(storage, account, body) {
  if (!account.backup) return refuse(409, 'Backup is off.');
  const checked = checkTripsBody(body);
  if ('error' in checked) return refuse(400, checked.error);
  await storage.put(tripsKey(account.id), checked);
  return ok({ ok: true, updated: checked.updated });
}

/**
 * POST /api/me/owner, once the Worker checked the owner key: this account becomes the owner's own account, so the
 * owner page works with a passkey instead of typing the key.
 * @param {Storage} storage
 * @param {Account} account
 * @returns {Promise<Reply>}
 */
export async function becomeOwner(storage, account) {
  const next = { ...account, role: /** @type {const} */ ('owner') };
  await storage.put(accountKey(account.id), next);
  return ok({ me: toMe(next) });
}

/**
 * Delete what the account itself holds: passkeys, sessions, backed-up trips, its rate-limit counters and the
 * account. Its votes, suggestions and feedback are deleted first by the caller (community.js), which knows the lines
 * they touched.
 * @param {Storage} storage
 * @param {Account} account
 */
export async function forgetAccount(storage, account) {
  await deleteMany(storage, [
    ...account.creds.map(credentialKey),
    ...account.sessions.map(sessionKey),
    tripsKey(account.id),
    accountKey(account.id),
  ]);
  await forgetGuestNote(storage, account.id);
  await forgetRates(storage, account.id);
  await storage.put(ACCOUNT_COUNT, Math.max(0, (await accountCount(storage)) - 1));
}
