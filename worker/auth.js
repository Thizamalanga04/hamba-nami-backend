/* Passkeys (WebAuthn) and sessions for rider accounts, with WebCrypto only (no packages), so the Worker stays small
   and quick on Cloudflare's free plan (about 10 ms of CPU per request: no slow password hashing anywhere).

   A passkey works like a padlock the rider hands us. When they make an account, their phone makes a key pair and
   gives us only the padlock (the public key). To sign in we send a fresh random word (the challenge); the phone
   signs it with the key that never leaves it, and we check the signature against the padlock. Nothing secret is
   stored here, so nothing secret can leak.

   What is checked follows the W3C WebAuthn spec ("Registering a new credential", "Verifying an authentication
   assertion"), cut down to what Hamba nami asks for: attestation 'none', ES256 (P-256) and RS256 keys. The phone's
   browser sends each binary field as unpadded base64url text. Pure functions: tested in tests/web/auth.test.js. */

const encoder = new TextEncoder();

/* ---------- bytes and text ---------- */

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const BASE64URL = /^[A-Za-z0-9_-]*$/;
/** Each base64url character's value, by character code. */
const SIXES = new Int8Array(128).fill(-1);
for (let i = 0; i < ALPHABET.length; i++) SIXES[ALPHABET.charCodeAt(i)] = i;

/**
 * Bytes as unpadded base64url text.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function toBase64url(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += ALPHABET[(n >> 18) & 63] + ALPHABET[(n >> 12) & 63];
    if (i + 1 < bytes.length) out += ALPHABET[(n >> 6) & 63];
    if (i + 2 < bytes.length) out += ALPHABET[n & 63];
  }
  return out;
}

/**
 * Unpadded base64url text as bytes, or null when it is not that.
 * @param {unknown} text
 * @returns {Uint8Array | null}
 */
export function fromBase64url(text) {
  if (typeof text !== 'string' || !BASE64URL.test(text) || text.length % 4 === 1) return null;
  const out = new Uint8Array(Math.floor((text.length * 3) / 4));
  let value = 0;
  let bits = 0;
  let j = 0;
  for (let i = 0; i < text.length; i++) {
    // at most 7 leftover bits plus 6 new ones are ever needed: keep 16
    value = ((value << 6) | SIXES[text.charCodeAt(i)]) & 0xffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[j++] = (value >> bits) & 0xff;
    }
  }
  return out;
}

/** @param {Uint8Array} a @param {Uint8Array} b */
export function sameBytes(a, b) {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a[i] ^ b[i];
  return difference === 0;
}

/** @param {Uint8Array} bytes */
export const toHex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');

/**
 * @param {Uint8Array | string} data text is hashed as UTF-8
 * @returns {Promise<Uint8Array>}
 */
export async function sha256(data) {
  const bytes = typeof data === 'string' ? encoder.encode(data) : data;
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}

/** @param {number} count */
export const randomBytes = count => crypto.getRandomValues(new Uint8Array(count));

/* ---------- what the phone sends ---------- */

/** User present: someone touched or unlocked the phone for this. */
export const FLAG_UP = 0x01;
/** User verified: with a fingerprint, face or screen lock. */
export const FLAG_UV = 0x04;
/** Attested credential data follows (only when a passkey is made). */
export const FLAG_AT = 0x40;

/** A passkey's id is at most this long (WebAuthn: 1023 bytes). */
const MAX_CREDENTIAL_ID = 1023;
/** clientDataJSON is a few hundred bytes; anything far bigger is not from a browser. */
const MAX_CLIENT_DATA = 4096;
/** An RSA-4096 public key (the biggest we take) is about 550 bytes as SPKI. */
const MAX_PUBLIC_KEY = 1100;

/** COSE algorithm numbers: ES256 (ECDSA P-256 with SHA-256) and RS256 (RSASSA-PKCS1-v1_5 with SHA-256). */
export const ES256 = -7;
export const RS256 = -257;
/** The algorithms we offer, in our order of preference (sent to the phone as pubKeyCredParams). */
export const ALGORITHMS = Object.freeze([ES256, RS256]);

/** The transports a browser may list for a passkey (kept only so the phone can find it faster later). */
const TRANSPORTS = new Set(['usb', 'nfc', 'ble', 'smart-card', 'hybrid', 'internal']);

/**
 * @typedef {object} ClientData what the browser says about the ceremony (clientDataJSON)
 * @property {string} type 'webauthn.create' or 'webauthn.get'
 * @property {string} challenge base64url
 * @property {string} origin the page's origin, e.g. https://example.org
 * @property {boolean} crossOrigin true when the page was inside another site's frame
 */

/**
 * Read clientDataJSON (base64url of UTF-8 JSON).
 * @param {unknown} text
 * @returns {{ data: ClientData, bytes: Uint8Array } | null}
 */
export function readClientData(text) {
  const bytes = fromBase64url(text);
  if (!bytes || bytes.length === 0 || bytes.length > MAX_CLIENT_DATA) return null;
  let parsed;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const { type, challenge, origin } = parsed;
  if (typeof type !== 'string' || typeof challenge !== 'string' || typeof origin !== 'string') return null;
  return { data: { type, challenge, origin, crossOrigin: parsed.crossOrigin === true }, bytes };
}

/**
 * @typedef {object} AuthenticatorData what the phone's passkey store signed
 * @property {Uint8Array} rpIdHash SHA-256 of the site's name (rpId) the passkey belongs to
 * @property {number} flags FLAG_UP, FLAG_UV, FLAG_AT, ...
 * @property {number} signCount a counter some passkeys raise on every use (0 when they do not keep one)
 * @property {Uint8Array | null} credentialId the new passkey's id (only when FLAG_AT is set)
 */

/**
 * Read authenticatorData: rpIdHash (32 bytes), flags (1), signCount (4, big-endian), then, when a passkey is made,
 * the attested credential data: AAGUID (16), credential id length (2, big-endian), credential id, public key (CBOR,
 * not read here: the browser also sends the key as SPKI, which WebCrypto reads directly).
 * @param {Uint8Array} bytes
 * @returns {AuthenticatorData | null}
 */
export function parseAuthenticatorData(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 37) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const flags = bytes[32];
  /** @type {Uint8Array | null} */
  let credentialId = null;
  if (flags & FLAG_AT) {
    if (bytes.length < 55) return null;
    const length = view.getUint16(53);
    if (length === 0 || length > MAX_CREDENTIAL_ID || bytes.length < 55 + length) return null;
    credentialId = bytes.slice(55, 55 + length);
  }
  return { rpIdHash: bytes.slice(0, 32), flags, signCount: view.getUint32(33), credentialId };
}

/**
 * An ECDSA signature as the phone sends it (ASN.1 DER: SEQUENCE { INTEGER r, INTEGER s }) in the form WebCrypto
 * checks (IEEE P1363: r and s side by side, each exactly `size` bytes).
 * @param {Uint8Array} der
 * @param {number} [size] 32 for P-256
 * @returns {Uint8Array | null} null when it is not a DER signature of that size
 */
export function derToRaw(der, size = 32) {
  if (!(der instanceof Uint8Array) || der.length < 8 || der[0] !== 0x30) return null;
  let at = 1;
  let length = der[at++];
  if (length === 0x81) length = der[at++];
  else if (length & 0x80) return null;
  if (at + length !== der.length) return null;
  const out = new Uint8Array(size * 2);
  for (const half of [0, 1]) {
    if (der[at++] !== 0x02) return null;
    const intLength = der[at++];
    if (!intLength || at + intLength > der.length) return null;
    let int = der.subarray(at, at + intLength);
    at += intLength;
    // DER puts a 0x00 in front of a number whose top bit is set; leading zeros carry no value
    while (int.length > 1 && int[0] === 0) int = int.subarray(1);
    if (int.length > size) return null;
    out.set(int, half * size + size - int.length);
  }
  return at === der.length ? out : null;
}

/**
 * The passkey's public key, ready to check signatures, or null when it is not a key of that algorithm.
 * @param {Uint8Array} spki SubjectPublicKeyInfo (DER), as the browser's getPublicKey() gives it
 * @param {number} alg ES256 or RS256
 * @returns {Promise<CryptoKey | null>}
 */
async function importPublicKey(spki, alg) {
  const algorithm =
    alg === ES256
      ? { name: 'ECDSA', namedCurve: 'P-256' }
      : alg === RS256
        ? { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }
        : null;
  if (!algorithm) return null;
  try {
    return await crypto.subtle.importKey('spki', spki, algorithm, false, ['verify']);
  } catch {
    return null;
  }
}

/* ---------- the two ceremonies ---------- */

/** Words for a rider when a passkey cannot be checked: nothing they could change, so the same words for each case. */
export const PASSKEY_FAILED = 'This passkey could not be checked. Try again.';

/**
 * A refusal: words for the person, and a short reason for tests and logs.
 * @typedef {{ error: string, reason: string }} Refusal
 */

/** @param {string} reason @returns {Refusal} */
const refused = reason => ({ error: PASSKEY_FAILED, reason });

/**
 * What the site expects of a ceremony.
 * @typedef {object} Expected
 * @property {string} origin the request's origin, e.g. https://example.org
 * @property {string} rpId the site's host name, e.g. example.org
 * @property {string} challenge the challenge we sent (base64url)
 */

/**
 * The parts both ceremonies check the same way: the browser's account of the ceremony and the signed data.
 * @param {any} credential as the phone sent it
 * @param {Expected} expected
 * @param {'webauthn.create' | 'webauthn.get'} type
 * @returns {Promise<{ clientData: Uint8Array, authBytes: Uint8Array, auth: AuthenticatorData, rawId: Uint8Array }
 *   | Refusal>}
 */
async function checkCommon(credential, expected, type) {
  if (!credential || typeof credential !== 'object' || credential.type !== 'public-key') return refused('shape');
  const response = credential.response;
  if (!response || typeof response !== 'object') return refused('shape');
  const rawId = fromBase64url(credential.rawId);
  if (!rawId || rawId.length === 0 || rawId.length > MAX_CREDENTIAL_ID) return refused('shape');
  // id and rawId are the same passkey id, once as text and once as bytes: they must agree
  const id = fromBase64url(credential.id);
  if (!id || !sameBytes(id, rawId)) return refused('shape');

  const client = readClientData(response.clientDataJSON);
  if (!client) return refused('shape');
  if (client.data.type !== type) return refused('type');
  if (client.data.challenge !== expected.challenge) return refused('challenge');
  // a passkey made or used on another site (or inside another site's frame) is not for us
  if (client.data.origin !== expected.origin || client.data.crossOrigin) return refused('origin');

  const authBytes = fromBase64url(response.authenticatorData);
  const auth = authBytes && parseAuthenticatorData(authBytes);
  if (!auth) return refused('shape');
  if (!sameBytes(auth.rpIdHash, await sha256(expected.rpId))) return refused('rpid');
  if (!(auth.flags & FLAG_UP)) return refused('presence');
  return { clientData: client.bytes, authBytes, auth, rawId };
}

/**
 * A new passkey, checked and ready to keep.
 * @typedef {object} NewPasskey
 * @property {string} credentialId base64url
 * @property {string} publicKey SPKI, base64url
 * @property {number} alg ES256 or RS256
 * @property {number} signCount
 * @property {string[]} transports
 */

/**
 * Check a passkey the phone just made (navigator.credentials.create). The caller has already made sure the challenge
 * is one we gave out for this, and that it is used only once.
 * @param {any} credential { id, rawId, type, response: { clientDataJSON, authenticatorData, publicKey,
 *   publicKeyAlgorithm, transports? } }
 * @param {Expected} expected
 * @returns {Promise<NewPasskey | Refusal>}
 */
export async function verifyRegistration(credential, expected) {
  const common = await checkCommon(credential, expected, 'webauthn.create');
  if ('error' in common) return common;
  const { auth, rawId } = common;
  if (!(auth.flags & FLAG_AT) || !auth.credentialId) return refused('shape');
  if (!sameBytes(auth.credentialId, rawId)) return refused('credential');

  const alg = credential.response.publicKeyAlgorithm;
  if (!ALGORITHMS.includes(alg)) return refused('algorithm');
  const spki = fromBase64url(credential.response.publicKey);
  if (!spki || spki.length === 0 || spki.length > MAX_PUBLIC_KEY) return refused('key');
  if (!(await importPublicKey(spki, alg))) return refused('key');

  const listed = Array.isArray(credential.response.transports) ? credential.response.transports : [];
  return {
    credentialId: toBase64url(rawId),
    publicKey: toBase64url(spki),
    alg,
    signCount: auth.signCount,
    transports: [...new Set(listed.filter(t => TRANSPORTS.has(t)))],
  };
}

/**
 * Check a sign-in (navigator.credentials.get) against the passkey we keep. The caller has already made sure the
 * challenge is one we gave out for this, used only once, and found the passkey by its id.
 * @param {any} credential { id, rawId, type, response: { clientDataJSON, authenticatorData, signature, userHandle } }
 * @param {Expected & { publicKey: string, alg: number, signCount: number }} expected publicKey: the kept SPKI
 * @returns {Promise<{ signCount: number } | Refusal>}
 */
export async function verifyAssertion(credential, expected) {
  const common = await checkCommon(credential, expected, 'webauthn.get');
  if ('error' in common) return common;
  const { clientData, authBytes, auth } = common;

  const sent = fromBase64url(credential.response.signature);
  if (!sent || sent.length === 0) return refused('signature');
  const signature = expected.alg === ES256 ? derToRaw(sent) : sent;
  const spki = fromBase64url(expected.publicKey);
  const key = signature && spki && (await importPublicKey(spki, expected.alg));
  if (!key) return refused('signature');

  // the phone signed authenticatorData followed by the SHA-256 of clientDataJSON
  const signed = new Uint8Array(authBytes.length + 32);
  signed.set(authBytes);
  signed.set(await sha256(clientData), authBytes.length);
  const algorithm = expected.alg === ES256 ? { name: 'ECDSA', hash: 'SHA-256' } : { name: 'RSASSA-PKCS1-v1_5' };
  if (!(await crypto.subtle.verify(algorithm, key, signature, signed))) return refused('signature');

  // a counter that does not go up means two copies of the passkey exist (one may be a cloned key): refuse it.
  // Passkeys that keep no counter always send 0.
  if (auth.signCount !== 0 && expected.signCount !== 0 && auth.signCount <= expected.signCount) {
    return refused('counter');
  }
  return { signCount: auth.signCount };
}

/* ---------- sessions ---------- */

/** The session cookie's name. */
export const SESSION_COOKIE = 'hn_s';
/** How long a session lasts without being used. */
export const SESSION_MS = 180 * 24 * 60 * 60 * 1000;
/** A session used when less than this is left is renewed for SESSION_MS again. */
export const RENEW_BELOW_MS = 90 * 24 * 60 * 60 * 1000;

const TOKEN = /(?:^|;\s*)hn_s=([A-Za-z0-9_-]{43})(?:;|$)/;

/** A new session token: 32 random bytes as base64url. Only the phone keeps it; we keep its hash (hashToken). */
export const newSessionToken = () => toBase64url(randomBytes(32));

/**
 * What is stored for a session token: its SHA-256 as hex. Someone who reads the storage cannot sign in with it.
 * @param {string} token
 * @returns {Promise<string>} 64 hex characters
 */
export async function hashToken(token) {
  return toHex(await sha256(token));
}

/**
 * The session token in a request's Cookie header, or null.
 * @param {string | null | undefined} cookieHeader
 * @returns {string | null}
 */
export function readSessionToken(cookieHeader) {
  const found = TOKEN.exec(cookieHeader || '');
  return found ? found[1] : null;
}

/* The cookie goes only to /api/, cannot be read by the page's scripts (HttpOnly), travels only over HTTPS (Secure)
   and never with a request another site starts (SameSite=Strict). */
const COOKIE_RULES = 'Path=/api/; HttpOnly; Secure; SameSite=Strict';

/**
 * The Set-Cookie value that gives the phone this session for SESSION_MS.
 * @param {string} token
 */
export const sessionCookie = token =>
  `${SESSION_COOKIE}=${token}; ${COOKIE_RULES}; Max-Age=${Math.round(SESSION_MS / 1000)}`;

/** The Set-Cookie value that makes the phone forget its session. */
export const clearedSessionCookie = () => `${SESSION_COOKIE}=; ${COOKIE_RULES}; Max-Age=0`;

/**
 * Cross-site request forgery guard: a request that changes something must come from one of our own pages. Browsers
 * always send the page's origin with such a request, and another site cannot fake it.
 * @param {string | null} originHeader the request's Origin header
 * @param {URL} url the request's address
 */
export const sameOrigin = (originHeader, url) => originHeader === url.origin;
