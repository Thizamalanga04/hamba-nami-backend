// A pretend phone passkey store for tests: real WebCrypto keys (ES256 on P-256 with DER signatures, as phones send
// them, or RS256), and the clientDataJSON and authenticatorData bytes a browser and authenticator would make, built
// here byte by byte. Base64url is done with Node's own Buffer, so the Worker's decoder is checked against another one.
import { Buffer } from 'node:buffer';
import { webcrypto } from 'node:crypto';

// Cloudflare's runtime always has crypto; Node has it built in only from version 19 (the deploy gate may run on 18)
globalThis.crypto ??= /** @type {Crypto} */ (/** @type {unknown} */ (webcrypto));

export const ORIGIN = 'https://hamba.test';
export const RP_ID = 'hamba.test';
export const ES256 = -7;
export const RS256 = -257;
export const FLAG_UP = 0x01;
export const FLAG_UV = 0x04;
export const FLAG_AT = 0x40;

/** @param {Uint8Array | ArrayBuffer} bytes */
export const b64 = bytes =>
  Buffer.from(bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes).toString('base64url');
/** @param {string} text */
export const unb64 = text => new Uint8Array(Buffer.from(text, 'base64url'));

/** @param {...(Uint8Array | number[])} parts */
export function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** @param {number} n */
const u32 = n => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
/** @param {string | Uint8Array} data */
const sha256 = async data =>
  new Uint8Array(await crypto.subtle.digest('SHA-256', typeof data === 'string' ? Buffer.from(data) : data));

/**
 * An ECDSA signature as WebCrypto makes it (r and s side by side) in the DER form phones send.
 * @param {Uint8Array} raw
 */
export function rawToDer(raw) {
  const half = raw.length / 2;
  /** @param {Uint8Array} int */
  const integer = int => {
    let i = 0;
    while (i < int.length - 1 && int[i] === 0) i++;
    const trimmed = int.subarray(i);
    const body = trimmed[0] & 0x80 ? concat([0], trimmed) : trimmed;
    return concat([0x02, body.length], body);
  };
  const r = integer(raw.subarray(0, half));
  const s = integer(raw.subarray(half));
  return concat([0x30, r.length + s.length], r, s);
}

/** A minimal COSE key (a CBOR map {1: 2}): the Worker reads the SPKI the browser also sends, not this. */
const COSE_PLACEHOLDER = [0xa1, 0x01, 0x02];

/**
 * @typedef {object} Passkey
 * @property {number} alg
 * @property {CryptoKeyPair} keys
 * @property {Uint8Array} id
 * @property {number} signCount 0: a passkey that keeps no counter (most synced passkeys)
 * @property {string | null} userHandle the account id it was made for, once made
 */

/**
 * A new passkey (not yet sent to the site).
 * @param {number} [alg]
 * @param {{ signCount?: number }} [options]
 * @returns {Promise<Passkey>}
 */
export async function createPasskey(alg = ES256, { signCount = 0 } = {}) {
  const algorithm =
    alg === ES256
      ? { name: 'ECDSA', namedCurve: 'P-256' }
      : { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' };
  const keys = /** @type {CryptoKeyPair} */ (await crypto.subtle.generateKey(algorithm, false, ['sign', 'verify']));
  return { alg, keys, id: crypto.getRandomValues(new Uint8Array(32)), signCount, userHandle: null };
}

/** @param {{ type: string, challenge: string, origin: string, crossOrigin?: boolean }} data */
const clientDataOf = data => Buffer.from(JSON.stringify({ crossOrigin: false, ...data }));

/**
 * What navigator.credentials.create gives the page, as the app sends it to POST /api/auth/register/verify.
 * Every option changes one thing, to make a ceremony the site must refuse.
 * @param {Passkey} passkey
 * @param {{ challenge: string, origin?: string, rpId?: string, type?: string, flags?: number,
 *   idInAuthData?: Uint8Array, alg?: number, publicKey?: string, crossOrigin?: boolean }} options
 */
export async function attestation(passkey, options) {
  const {
    challenge,
    origin = ORIGIN,
    rpId = RP_ID,
    type = 'webauthn.create',
    flags = FLAG_UP | FLAG_UV | FLAG_AT,
    idInAuthData = passkey.id,
    alg = passkey.alg,
    crossOrigin = false,
  } = options;
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', passkey.keys.publicKey));
  const authData = concat(
    await sha256(rpId),
    [flags],
    u32(passkey.signCount),
    new Uint8Array(16), // AAGUID: all zeros with attestation 'none'
    [idInAuthData.length >> 8, idInAuthData.length & 255],
    idInAuthData,
    COSE_PLACEHOLDER,
  );
  return {
    id: b64(passkey.id),
    rawId: b64(passkey.id),
    type: 'public-key',
    response: {
      clientDataJSON: b64(clientDataOf({ type, challenge, origin, crossOrigin })),
      authenticatorData: b64(authData),
      publicKey: options.publicKey ?? b64(spki),
      publicKeyAlgorithm: alg,
      transports: ['internal', 'hybrid', 'made-up'],
    },
  };
}

/**
 * What navigator.credentials.get gives the page, as the app sends it to POST /api/auth/login/verify. The passkey's
 * counter goes up first when it keeps one.
 * @param {Passkey} passkey
 * @param {{ challenge: string, origin?: string, rpId?: string, type?: string, flags?: number, signCount?: number,
 *   userHandle?: string | null, badSignature?: boolean }} options
 */
export async function assertion(passkey, options) {
  if (passkey.signCount > 0) passkey.signCount++;
  const {
    challenge,
    origin = ORIGIN,
    rpId = RP_ID,
    type = 'webauthn.get',
    flags = FLAG_UP | FLAG_UV,
    signCount = passkey.signCount,
    userHandle = passkey.userHandle,
    badSignature = false,
  } = options;
  const clientData = clientDataOf({ type, challenge, origin });
  const authData = concat(await sha256(rpId), [flags], u32(signCount));
  const algorithm = passkey.alg === ES256 ? { name: 'ECDSA', hash: 'SHA-256' } : { name: 'RSASSA-PKCS1-v1_5' };
  const signed = concat(authData, await sha256(clientData));
  if (badSignature) signed[0] ^= 1;
  const raw = new Uint8Array(await crypto.subtle.sign(algorithm, passkey.keys.privateKey, signed));
  return {
    id: b64(passkey.id),
    rawId: b64(passkey.id),
    type: 'public-key',
    response: {
      clientDataJSON: b64(clientData),
      authenticatorData: b64(authData),
      signature: b64(passkey.alg === ES256 ? rawToDer(raw) : raw),
      userHandle,
    },
  };
}
