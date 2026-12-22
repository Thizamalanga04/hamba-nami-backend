// Passkeys: translating the server's JSON options for the browser, and the browser's answers back to the JSON the
// server wants (v0.15 contract, section 1). The real browser round trip is in tests/e2e/account.spec.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertionJSON,
  creationOptions,
  fromBase64url,
  passkeyWords,
  PasskeyError,
  registrationJSON,
  requestOptions,
  toBase64url,
} from '../../web/js/app/passkey.js';

const bytes = (...values) => new Uint8Array(values).buffer;
const same = (a, b) => assert.deepEqual([...new Uint8Array(a)], [...new Uint8Array(b)]);

test('base64url both ways: unpadded, URL-safe, any length', () => {
  for (let n = 0; n < 40; n++) {
    const data = new Uint8Array(n).map((_, i) => (i * 37 + n * 11) & 255);
    const text = toBase64url(data.buffer);
    assert.match(text, /^[A-Za-z0-9_-]*$/, 'no + / or = padding');
    same(fromBase64url(text), data.buffer);
  }
  assert.equal(toBase64url(bytes(0xfb, 0xff, 0xbf)), '-_-_');
  same(fromBase64url('-_-_'), bytes(0xfb, 0xff, 0xbf));
  same(fromBase64url('AQI='), bytes(1, 2), 'padding is accepted too');
  assert.equal(
    toBase64url(new Uint8Array([9, 1, 2, 3]).subarray(1, 3)),
    toBase64url(bytes(1, 2)),
    'views use their part',
  );
});

test('base64url that is not base64url is refused in words', () => {
  assert.throws(() => fromBase64url('a+b/'), PasskeyError);
  assert.throws(() => fromBase64url(/** @type {any} */ (null)), PasskeyError);
});

test('creation options: challenge, user id and excluded credentials become bytes; the rest is kept', () => {
  const json = {
    challenge: toBase64url(bytes(1, 2, 3)),
    rp: { id: 'localhost', name: 'Hamba nami' },
    user: { id: toBase64url(bytes(9, 9)), name: 'Thandi', displayName: 'Thandi' },
    pubKeyCredParams: [
      { type: 'public-key', alg: -7 },
      { type: 'public-key', alg: -257 },
    ],
    authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'preferred' },
    attestation: 'none',
    timeout: 120000,
    excludeCredentials: [{ type: 'public-key', id: toBase64url(bytes(7)) }],
  };
  const options = creationOptions(json);
  same(/** @type {ArrayBuffer} */ (options.challenge), bytes(1, 2, 3));
  same(/** @type {ArrayBuffer} */ (options.user.id), bytes(9, 9));
  assert.equal(options.user.name, 'Thandi');
  assert.deepEqual(options.rp, json.rp);
  assert.deepEqual(options.pubKeyCredParams, json.pubKeyCredParams);
  assert.deepEqual(options.authenticatorSelection, json.authenticatorSelection);
  assert.equal(options.attestation, 'none');
  same(/** @type {ArrayBuffer} */ (options.excludeCredentials[0].id), bytes(7));
  assert.deepEqual(creationOptions({ ...json, excludeCredentials: undefined }).excludeCredentials, []);
  assert.throws(() => creationOptions({ challenge: 'AQ' }), PasskeyError, 'no user or rp');
});

test('request options: challenge and allowed credentials become bytes', () => {
  const options = requestOptions({
    challenge: toBase64url(bytes(4, 5)),
    rpId: 'localhost',
    timeout: 120000,
    userVerification: 'preferred',
    allowCredentials: [],
  });
  same(/** @type {ArrayBuffer} */ (options.challenge), bytes(4, 5));
  assert.equal(options.rpId, 'localhost');
  assert.deepEqual(options.allowCredentials, []);
  assert.throws(() => requestOptions(null), PasskeyError);
});

/** A stand-in for the browser's PublicKeyCredential after navigator.credentials.create. */
function created({ publicKey = bytes(48, 89, 48, 19), transports = ['internal', 'hybrid'] } = {}) {
  return {
    id: toBase64url(bytes(1, 1, 2)),
    rawId: bytes(1, 1, 2),
    type: 'public-key',
    response: {
      clientDataJSON: new TextEncoder().encode('{"type":"webauthn.create"}').buffer,
      getAuthenticatorData: () => bytes(10, 11, 12),
      getPublicKey: () => publicKey,
      getPublicKeyAlgorithm: () => -7,
      ...(transports ? { getTransports: () => transports } : {}),
    },
  };
}

test('a new passkey becomes the body of POST /api/auth/register/verify', () => {
  const body = registrationJSON(/** @type {any} */ (created()));
  assert.deepEqual(body, {
    credential: {
      id: 'AQEC',
      rawId: 'AQEC',
      type: 'public-key',
      response: {
        clientDataJSON: toBase64url(new TextEncoder().encode('{"type":"webauthn.create"}')),
        authenticatorData: toBase64url(bytes(10, 11, 12)),
        publicKey: toBase64url(bytes(48, 89, 48, 19)),
        publicKeyAlgorithm: -7,
        transports: ['internal', 'hybrid'],
      },
    },
  });
  const noTransports = registrationJSON(/** @type {any} */ (created({ transports: null })));
  assert.equal('transports' in noTransports.credential.response, false, 'transports are optional');
});

test('a passkey without a readable public key is refused with words, not sent', () => {
  assert.throws(
    () => registrationJSON(/** @type {any} */ (created({ publicKey: null }))),
    err => err instanceof PasskeyError && /cannot use/.test(err.message),
  );
});

test('a sign-in answer becomes the body of POST /api/auth/login/verify', () => {
  const credential = {
    id: 'AQEC',
    rawId: bytes(1, 1, 2),
    type: 'public-key',
    response: {
      clientDataJSON: bytes(123, 125),
      authenticatorData: bytes(5, 6),
      signature: bytes(48, 69),
      userHandle: bytes(9, 9),
    },
  };
  assert.deepEqual(assertionJSON(/** @type {any} */ (credential)), {
    credential: {
      id: 'AQEC',
      rawId: 'AQEC',
      type: 'public-key',
      response: { clientDataJSON: 'e30', authenticatorData: 'BQY', signature: 'MEU', userHandle: 'CQk' },
    },
  });
  credential.response.userHandle = null;
  assert.equal(assertionJSON(/** @type {any} */ (credential)).credential.response.userHandle, null);
});

test('why a passkey did not work, in plain words', () => {
  const dom = name => Object.assign(new Error('browser words'), { name });
  assert.match(passkeyWords(dom('NotAllowedError'), 'login'), /cancelled, or this phone has no passkey/);
  assert.match(passkeyWords(dom('NotAllowedError'), 'create'), /No passkey was made/);
  assert.match(passkeyWords(dom('AbortError'), 'create'), /cancelled/);
  assert.match(passkeyWords(dom('InvalidStateError'), 'create'), /already has a passkey/);
  assert.match(passkeyWords(dom('SecurityError'), 'login'), /web address/);
  assert.match(passkeyWords(dom('NotSupportedError'), 'create'), /cannot make a passkey/);
  // the server's words (and ours) are shown as they are
  const offline = Object.assign(new Error('No internet connection. Try again when you have signal.'), {
    name: 'ApiError',
  });
  assert.equal(passkeyWords(offline, 'login'), offline.message);
  assert.equal(passkeyWords(new PasskeyError('Ours.'), 'login'), 'Ours.');
  assert.equal(
    passkeyWords(new TypeError('x is undefined'), 'login'),
    'Something went wrong with the passkey. Try again.',
  );
  assert.equal(passkeyWords(undefined, 'login'), 'Something went wrong with the passkey. Try again.');
});
