/* Passkeys (WebAuthn) without a library. The server (worker/auth.js) sends its options as JSON, with the binary parts
   (challenge, user id, credential ids) written as base64url text; the browser's navigator.credentials wants those
   parts as ArrayBuffers, and gives back an answer the server wants as JSON again. These functions only translate
   between the two, so they are tested without a browser (tests/web/passkey.test.js). Asking the phone for the
   passkey happens in account.js.

   Like a travel adapter: the plug (the server's JSON) and the socket (the browser's API) never change, only the
   adapter between them does. Base64url here is always unpadded, as the contract says. */

/** An error whose message is already in words for people (shown as it is). */
export class PasskeyError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'PasskeyError';
  }
}

/**
 * Base64url text (with or without padding) to bytes.
 * @param {string} text
 * @returns {ArrayBuffer}
 */
export function fromBase64url(text) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]*={0,2}$/.test(text)) {
    throw new PasskeyError('The server sent a passkey request we cannot read. Try again later.');
  }
  const base64 = text.replace(/=+$/, '').replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

/**
 * Bytes to unpadded base64url text.
 * @param {ArrayBuffer | ArrayBufferView} buffer
 * @returns {string}
 */
export function toBase64url(buffer) {
  const bytes = ArrayBuffer.isView(buffer)
    ? new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength)
    : new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * @typedef {object} CredentialRefJSON a credential named by its id, as the server writes it
 * @property {string} id base64url
 * @property {'public-key'} type
 * @property {string[]} [transports]
 */

/** @param {CredentialRefJSON[] | undefined} list @returns {PublicKeyCredentialDescriptor[]} */
const descriptors = list =>
  (Array.isArray(list) ? list : []).map(c => ({
    ...c,
    type: 'public-key',
    id: fromBase64url(c.id),
    transports: /** @type {AuthenticatorTransport[] | undefined} */ (c.transports),
  }));

/**
 * The options for creating a passkey (POST /api/auth/register/options), ready for navigator.credentials.create.
 * @param {any} json the server's `publicKey`
 * @returns {PublicKeyCredentialCreationOptions}
 */
export function creationOptions(json) {
  if (!json || typeof json !== 'object' || !json.user || !json.rp) {
    throw new PasskeyError('The server sent a passkey request we cannot read. Try again later.');
  }
  return {
    ...json,
    challenge: fromBase64url(json.challenge),
    user: { ...json.user, id: fromBase64url(json.user.id) },
    excludeCredentials: descriptors(json.excludeCredentials),
  };
}

/**
 * The options for signing in with a passkey (POST /api/auth/login/options), ready for navigator.credentials.get.
 * @param {any} json the server's `publicKey`
 * @returns {PublicKeyCredentialRequestOptions}
 */
export function requestOptions(json) {
  if (!json || typeof json !== 'object') {
    throw new PasskeyError('The server sent a passkey request we cannot read. Try again later.');
  }
  return { ...json, challenge: fromBase64url(json.challenge), allowCredentials: descriptors(json.allowCredentials) };
}

/**
 * The new passkey, as POST /api/auth/register/verify wants it. The server never sees an attestation object: the
 * browser already unpacked the public key (SPKI) and its algorithm for us.
 * @param {PublicKeyCredential} credential from navigator.credentials.create
 * @returns {{ credential: { id: string, rawId: string, type: string, response: { clientDataJSON: string,
 *   authenticatorData: string, publicKey: string, publicKeyAlgorithm: number, transports?: string[] } } }}
 */
export function registrationJSON(credential) {
  const response = /** @type {AuthenticatorAttestationResponse} */ (credential.response);
  // Older browsers, and some password managers, cannot hand over the public key: the account would not work.
  const publicKey = typeof response.getPublicKey === 'function' ? response.getPublicKey() : null;
  if (!publicKey) {
    throw new PasskeyError(
      'This phone made a passkey that Hamba nami cannot use. Try again in Chrome or Safari, or with another phone.',
    );
  }
  /** @type {{ clientDataJSON: string, authenticatorData: string, publicKey: string, publicKeyAlgorithm: number,
   *   transports?: string[] }} */
  const out = {
    clientDataJSON: toBase64url(response.clientDataJSON),
    authenticatorData: toBase64url(response.getAuthenticatorData()),
    publicKey: toBase64url(publicKey),
    publicKeyAlgorithm: response.getPublicKeyAlgorithm(),
  };
  if (typeof response.getTransports === 'function') out.transports = response.getTransports();
  return {
    credential: { id: credential.id, rawId: toBase64url(credential.rawId), type: credential.type, response: out },
  };
}

/**
 * The passkey's answer to a sign-in challenge, as POST /api/auth/login/verify wants it.
 * @param {PublicKeyCredential} credential from navigator.credentials.get
 * @returns {{ credential: { id: string, rawId: string, type: string, response: { clientDataJSON: string,
 *   authenticatorData: string, signature: string, userHandle: string | null } } }}
 */
export function assertionJSON(credential) {
  const response = /** @type {AuthenticatorAssertionResponse} */ (credential.response);
  return {
    credential: {
      id: credential.id,
      rawId: toBase64url(credential.rawId),
      type: credential.type,
      response: {
        clientDataJSON: toBase64url(response.clientDataJSON),
        authenticatorData: toBase64url(response.authenticatorData),
        signature: toBase64url(response.signature),
        userHandle: response.userHandle ? toBase64url(response.userHandle) : null,
      },
    },
  };
}

/**
 * Words for a person about why creating a passkey or signing in did not work.
 * @param {unknown} err what navigator.credentials or the server (ApiError) threw
 * @param {'create' | 'login'} kind
 * @returns {string}
 */
export function passkeyWords(err, kind) {
  const name = err && typeof err === 'object' && 'name' in err ? String(err.name) : '';
  // the server's own words (ApiError from shared/api.js: refused, offline, too many tries) and ours
  if ((name === 'ApiError' || name === 'PasskeyError') && err instanceof Error) return err.message;
  // NotAllowedError is all the browser says when the person cancelled, waited too long, or (signing in) this phone
  // has no passkey for this site: it may not tell which, to protect the person's privacy
  if (name === 'NotAllowedError' || name === 'AbortError') {
    return kind === 'create'
      ? 'No passkey was made: it was cancelled or took too long. Try again when you are ready.'
      : 'No passkey was used: it was cancelled, or this phone has no passkey for Hamba nami. Try again, or create an account.';
  }
  if (name === 'InvalidStateError') return 'This phone already has a passkey for Hamba nami. Log in with it instead.';
  if (name === 'SecurityError')
    return 'Passkeys do not work on this web address. Open Hamba nami from its usual address.';
  if (name === 'NotSupportedError') return 'This phone cannot make a passkey that Hamba nami can use.';
  return 'Something went wrong with the passkey. Try again.';
}
