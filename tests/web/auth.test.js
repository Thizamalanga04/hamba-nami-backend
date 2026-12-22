// Run: npm test     Passkeys and sessions (worker/auth.js, worker/accounts.js): full sign-up and sign-in ceremonies
// with real WebCrypto keys (ES256 with DER signatures, and RS256), and every way a ceremony must be refused.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import {
  clearedSessionCookie,
  derToRaw,
  fromBase64url,
  hashToken,
  newSessionToken,
  parseAuthenticatorData,
  readSessionToken,
  sameOrigin,
  sessionCookie,
  toBase64url,
  verifyAssertion,
  verifyRegistration,
} from '../../worker/auth.js';
import {
  assertion,
  attestation,
  b64,
  concat,
  createPasskey,
  ES256,
  FLAG_AT,
  FLAG_UP,
  ORIGIN,
  rawToDer,
  RP_ID,
  RS256,
  unb64,
} from './helpers/passkey.js';
import { createWorld } from './helpers/world.js';

const CHALLENGE = b64(crypto.getRandomValues(new Uint8Array(32)));
const EXPECTED = { origin: ORIGIN, rpId: RP_ID, challenge: CHALLENGE };

/* ---------- bytes ---------- */

test('base64url: the same as Node for every length, and nothing that is not base64url', () => {
  for (let length = 0; length < 70; length++) {
    const bytes = crypto.getRandomValues(new Uint8Array(length));
    const text = toBase64url(bytes);
    assert.equal(text, Buffer.from(bytes).toString('base64url'));
    assert.deepEqual(fromBase64url(text), bytes);
  }
  for (const bad of ['a', 'ab=', 'ab+c', 'ab/c', 'a b', 12, null, undefined]) assert.equal(fromBase64url(bad), null);
});

test('DER signatures become r||s of 32 bytes each, short and padded numbers included', async () => {
  // a number with its top bit set gets a 0x00 in front; a small number is shorter than 32 bytes
  const r = new Uint8Array(32).fill(0xff);
  const s = new Uint8Array(32);
  s[31] = 7;
  const der = rawToDer(concat(r, s));
  assert.equal(der[3], 33); // r: 0x00 then 32 bytes
  assert.deepEqual(derToRaw(der), concat(r, s));

  const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  const raw = new Uint8Array(
    await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new Uint8Array([1, 2, 3])),
  );
  assert.deepEqual(derToRaw(rawToDer(raw)), raw);

  const broken = [
    new Uint8Array([0x31, 6, 2, 1, 1, 2, 1, 1]), // not a SEQUENCE
    concat(rawToDer(raw), [0]), // a byte too many
    rawToDer(raw).subarray(0, 20), // cut short
    // r of 33 bytes that are not leading zeros: too big for P-256
    concat([0x30, 69, 0x02, 33], new Uint8Array(33).fill(1), [0x02, 32], new Uint8Array(32).fill(1)),
  ];
  for (const bad of broken) assert.equal(derToRaw(bad), null);
});

test('authenticatorData: rpIdHash, flags, counter, and the new passkey id only when it is there', () => {
  const rpIdHash = new Uint8Array(32).fill(9);
  const plain = parseAuthenticatorData(concat(rpIdHash, [FLAG_UP], [0, 0, 1, 2]));
  assert.deepEqual(plain && plain.rpIdHash, rpIdHash);
  assert.equal(plain && plain.signCount, 258);
  assert.equal(plain && plain.credentialId, null);

  const id = new Uint8Array([5, 6, 7]);
  const made = parseAuthenticatorData(
    concat(rpIdHash, [FLAG_UP | FLAG_AT], [0, 0, 0, 0], new Uint8Array(16), [0, 3], id),
  );
  assert.deepEqual(made && made.credentialId, id);

  assert.equal(parseAuthenticatorData(new Uint8Array(36)), null);
  // the id is said to be longer than what follows
  assert.equal(parseAuthenticatorData(concat(rpIdHash, [FLAG_AT], [0, 0, 0, 0], new Uint8Array(16), [0, 9], id)), null);
});

/* ---------- making a passkey ---------- */

for (const [name, alg] of [
  ['ES256', ES256],
  ['RS256', RS256],
]) {
  test(`a ${name} passkey is checked and kept with its public key`, async () => {
    const passkey = await createPasskey(alg);
    const made = await verifyRegistration(await attestation(passkey, { challenge: CHALLENGE }), EXPECTED);
    assert.ok(!('error' in made), JSON.stringify(made));
    if ('error' in made) return;
    assert.equal(made.credentialId, b64(passkey.id));
    assert.equal(made.alg, alg);
    assert.deepEqual(made.transports, ['internal', 'hybrid']);
    const spki = new Uint8Array(await crypto.subtle.exportKey('spki', passkey.keys.publicKey));
    assert.equal(made.publicKey, b64(spki));
  });
}

test('a new passkey is refused when anything is not right, each for its own reason', async () => {
  const passkey = await createPasskey(ES256);
  const other = await createPasskey(ES256);
  const cases = [
    [{ origin: 'https://evil.test' }, 'origin'],
    [{ crossOrigin: true }, 'origin'],
    [{ rpId: 'evil.test' }, 'rpid'],
    [{ flags: FLAG_AT }, 'presence'],
    [{ type: 'webauthn.get' }, 'type'],
    [{ challenge: b64(new Uint8Array(32)) }, 'challenge'],
    [{ flags: FLAG_UP }, 'shape'], // no attested credential data
    [{ idInAuthData: other.id }, 'credential'],
    [{ alg: -8 }, 'algorithm'],
    [{ publicKey: b64(new Uint8Array([1, 2, 3])) }, 'key'],
    [{ alg: RS256 }, 'key'], // a P-256 key said to be RSA
  ];
  for (const [change, reason] of cases) {
    const credential = await attestation(passkey, { challenge: CHALLENGE, ...change });
    const result = await verifyRegistration(credential, EXPECTED);
    assert.equal('reason' in result && result.reason, reason, JSON.stringify(change));
    assert.equal('error' in result && result.error, 'This passkey could not be checked. Try again.');
  }
  const good = await attestation(passkey, { challenge: CHALLENGE });
  const mismatched = { ...good, id: b64(other.id) };
  assert.equal(/** @type {any} */ (await verifyRegistration(mismatched, EXPECTED)).reason, 'shape');
  assert.equal(/** @type {any} */ (await verifyRegistration(null, EXPECTED)).reason, 'shape');
});

/* ---------- signing in ---------- */

/** A passkey the site keeps, as accounts.js stores it. */
async function kept(/** @type {import('./helpers/passkey.js').Passkey} */ passkey, signCount = 0) {
  const made = /** @type {any} */ (
    await verifyRegistration(await attestation(passkey, { challenge: CHALLENGE }), EXPECTED)
  );
  return { ...EXPECTED, publicKey: made.publicKey, alg: made.alg, signCount };
}

for (const [name, alg] of [
  ['ES256', ES256],
  ['RS256', RS256],
]) {
  test(`a ${name} sign-in is checked against the kept public key`, async () => {
    const passkey = await createPasskey(alg, { signCount: 5 });
    const expected = await kept(passkey, 5);
    const result = await verifyAssertion(await assertion(passkey, { challenge: CHALLENGE }), expected);
    assert.deepEqual(result, { signCount: 6 });
  });
}

test('a sign-in is refused when anything is not right, each for its own reason', async () => {
  const passkey = await createPasskey(ES256, { signCount: 10 });
  const expected = await kept(passkey, 10);
  const cases = [
    [{ origin: 'https://evil.test' }, 'origin'],
    [{ rpId: 'evil.test' }, 'rpid'],
    [{ flags: 0 }, 'presence'],
    [{ type: 'webauthn.create' }, 'type'],
    [{ challenge: b64(new Uint8Array(32)) }, 'challenge'],
    [{ badSignature: true }, 'signature'],
    [{ signCount: 10 }, 'counter'], // the counter did not go up: a copied passkey
    [{ signCount: 3 }, 'counter'],
  ];
  for (const [change, reason] of cases) {
    const result = await verifyAssertion(await assertion(passkey, { challenge: CHALLENGE, ...change }), expected);
    assert.equal('reason' in result && result.reason, reason, JSON.stringify(change));
  }
  // a signature by another key
  const stranger = await createPasskey(ES256);
  const forged = await assertion(stranger, { challenge: CHALLENGE });
  forged.id = forged.rawId = b64(passkey.id);
  assert.equal(/** @type {any} */ (await verifyAssertion(forged, expected)).reason, 'signature');
  // passkeys that keep no counter always send 0, and that is fine
  const synced = await createPasskey(ES256);
  const syncedKept = await kept(synced);
  assert.deepEqual(await verifyAssertion(await assertion(synced, { challenge: CHALLENGE }), syncedKept), {
    signCount: 0,
  });
});

/* ---------- through the server ---------- */

for (const [name, alg] of [
  ['ES256', ES256],
  ['RS256', RS256],
]) {
  test(`${name}: make an account, sign out, sign in again, all through the server`, async () => {
    const world = createWorld();
    const phone = world.phone();
    const me = await phone.signUp('Thandi', { alg, backup: true });
    assert.deepEqual(me, {
      name: 'Thandi',
      since: '2026-12',
      role: 'rider',
      backup: true,
      votes: 0,
      agreed: 0,
      level: 'new',
    });
    assert.match(phone.token, /^[A-Za-z0-9_-]{43}$/);
    // only the token's hash is kept
    assert.deepEqual(world.storage.keys('sess:'), [`sess:${await hashToken(phone.token)}`]);
    assert.equal((await phone.send('GET', '/api/me')).body.me.name, 'Thandi');

    assert.equal((await phone.send('POST', '/api/auth/logout')).status, 200);
    assert.equal(phone.token, '');
    assert.deepEqual(world.storage.keys('sess:'), []);
    assert.deepEqual((await phone.send('GET', '/api/me')).body, { me: null });

    const signedIn = await phone.signIn();
    assert.equal(signedIn.status, 200, signedIn.body.error);
    assert.equal(signedIn.body.me.name, 'Thandi');
    assert.notEqual(phone.token, '');
    assert.equal((await phone.send('GET', '/api/me')).body.me.backup, true);
  });
}

test('the options the phone gets for making and using a passkey', async () => {
  const world = createWorld();
  const made = await world.send('POST', '/api/auth/register/options', { body: { name: 'Sipho' } });
  assert.equal(made.status, 200);
  const { publicKey } = made.body;
  assert.match(publicKey.challenge, /^[A-Za-z0-9_-]{43}$/);
  assert.match(publicKey.user.id, /^[A-Za-z0-9_-]{22}$/);
  assert.deepEqual(
    { ...publicKey, challenge: '', user: { ...publicKey.user, id: '' } },
    {
      challenge: '',
      rp: { id: RP_ID, name: 'Hamba nami' },
      user: { id: '', name: 'Sipho', displayName: 'Sipho' },
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },
        { type: 'public-key', alg: -257 },
      ],
      authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'preferred' },
      attestation: 'none',
      timeout: 120000,
      excludeCredentials: [],
    },
  );
  const login = await world.send('POST', '/api/auth/login/options', { body: {} });
  assert.deepEqual(
    { ...login.body.publicKey, challenge: '' },
    {
      challenge: '',
      rpId: RP_ID,
      timeout: 120000,
      userVerification: 'preferred',
      allowCredentials: [],
    },
  );
  assert.equal((await world.send('POST', '/api/auth/register/options', { body: { name: '0821234567' } })).status, 400);
});

test('a challenge is used once, only for what it was given for, and only for 5 minutes', async () => {
  const world = createWorld();
  const phone = world.phone();
  const passkey = await createPasskey(ES256);
  const options = await phone.send('POST', '/api/auth/register/options', { body: { name: 'Lindiwe' } });
  const credential = await attestation(passkey, { challenge: options.body.publicKey.challenge });

  // a wrong answer still uses the challenge up, so it can never be tried again
  const wrong = await attestation(passkey, {
    challenge: options.body.publicKey.challenge,
    origin: 'https://evil.test',
  });
  assert.equal((await phone.send('POST', '/api/auth/register/verify', { body: { credential: wrong } })).status, 400);
  const reused = await phone.send('POST', '/api/auth/register/verify', { body: { credential } });
  assert.deepEqual([reused.status, reused.body.error], [400, 'That took too long. Try again.']);
  assert.deepEqual(world.storage.keys('acct:'), []);

  // too late
  const late = await phone.send('POST', '/api/auth/register/options', { body: { name: 'Lindiwe' } });
  world.clock.now += 5 * 60 * 1000;
  const lateAnswer = await attestation(passkey, { challenge: late.body.publicKey.challenge });
  assert.equal(
    (await phone.send('POST', '/api/auth/register/verify', { body: { credential: lateAnswer } })).status,
    400,
  );

  // a sign-in challenge cannot make an account
  const login = await phone.send('POST', '/api/auth/login/options', { body: {} });
  const swapped = await attestation(passkey, { challenge: login.body.publicKey.challenge });
  assert.equal((await phone.send('POST', '/api/auth/register/verify', { body: { credential: swapped } })).status, 400);
  assert.deepEqual(world.storage.keys('chal:'), []);
});

test('signing in is refused for an unknown passkey, a reused challenge, a bad signature or a counter going back', async () => {
  const world = createWorld();
  const phone = world.phone();
  await phone.signUp('Ayanda', { signCount: 1 });
  await phone.send('POST', '/api/auth/logout');
  const passkey = /** @type {import('./helpers/passkey.js').Passkey} */ (phone.passkey);

  const unknown = world.phone();
  unknown.passkey = await createPasskey(ES256);
  const answer = await unknown.signIn();
  assert.deepEqual(
    [answer.status, answer.body.error],
    [401, 'This passkey is not known here. Create an account instead.'],
  );

  assert.equal((await phone.signIn({ badSignature: true })).status, 401);
  assert.equal((await phone.signIn({ signCount: 1 })).status, 401);
  assert.equal((await phone.signIn({ origin: 'https://evil.test' })).status, 400);
  assert.equal((await phone.signIn({ rpId: 'evil.test' })).status, 400);
  assert.equal((await phone.signIn({ flags: 0 })).status, 400);
  assert.equal((await phone.signIn({ type: 'webauthn.create' })).status, 400);
  // the passkey answers for another account than the one it was made for
  assert.equal((await phone.signIn({ userHandle: b64(new Uint8Array(16)) })).status, 401);
  assert.equal(phone.token, '');

  // a recorded good answer cannot be sent twice
  const options = await phone.send('POST', '/api/auth/login/options', { body: {} });
  const credential = await assertion(passkey, { challenge: options.body.publicKey.challenge });
  assert.equal((await phone.send('POST', '/api/auth/login/verify', { body: { credential } })).status, 200);
  const replay = await phone.send('POST', '/api/auth/login/verify', { body: { credential } });
  assert.deepEqual([replay.status, replay.body.error], [400, 'That took too long. Try again.']);
});

test('a passkey can make only one account', async () => {
  const world = createWorld();
  const phone = world.phone();
  await phone.signUp('Nomsa');
  const options = await phone.send('POST', '/api/auth/register/options', { body: { name: 'Nomsa again' } });
  const credential = await attestation(/** @type {any} */ (phone.passkey), {
    challenge: options.body.publicKey.challenge,
  });
  assert.equal((await phone.send('POST', '/api/auth/register/verify', { body: { credential } })).status, 409);
});

/* ---------- sessions and the Origin check ---------- */

test('session tokens, cookies and the Origin check', async () => {
  const token = newSessionToken();
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(newSessionToken(), token);
  assert.equal(unb64(token).length, 32);
  assert.match(await hashToken(token), /^[0-9a-f]{64}$/);
  assert.equal(sessionCookie(token), `hn_s=${token}; Path=/api/; HttpOnly; Secure; SameSite=Strict; Max-Age=15552000`);
  assert.equal(clearedSessionCookie(), 'hn_s=; Path=/api/; HttpOnly; Secure; SameSite=Strict; Max-Age=0');
  assert.equal(readSessionToken(`theme=dark; hn_s=${token}; hn_owner=1`), token);
  assert.equal(readSessionToken(`hn_s=${token}x`), null);
  assert.equal(readSessionToken(null), null);
  const url = new URL('https://hamba.test/api/votes');
  assert.equal(sameOrigin('https://hamba.test', url), true);
  assert.equal(sameOrigin('https://hamba.test.evil.test', url), false);
  assert.equal(sameOrigin(null, url), false);
});
