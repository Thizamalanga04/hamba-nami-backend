/* Talking to Hamba nami's own server (worker/index.js, everything under /api/). JSON in, JSON out, with a time limit.
   The signed-in session travels in a cookie the page cannot read (HttpOnly), so nothing secret is kept in the page.
   Every failure becomes an ApiError with words a person can read, so screens can show error.message as it is. */
import { FetchError, fetchJSON } from './fetch.js';

/* /api/ is at the site's root, worked out from this file's own address (web/js/shared/api.js), like sw-client.js:
   the same server whether the page is /, /owner or /owner.html. */
const API_ROOT = new URL('../../api/', import.meta.url).href;

export class ApiError extends Error {
  /**
   * @param {string} message words for the person
   * @param {number} status HTTP status, 0 when there was no answer
   * @param {boolean} signIn the server wants a signed-in rider for this (it says so: { error, signIn: true })
   */
  constructor(message, status, signIn = false) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.signIn = signIn;
  }
}

/**
 * @param {string} path below /api/, e.g. 'me' or 'votes'
 * @param {{ method?: string, body?: unknown, timeout?: number, headers?: Record<string, string> }} [options]
 * @returns {Promise<any>}
 */
export async function api(path, { method = 'GET', body, timeout = 12000, headers = {} } = {}) {
  /** @type {RequestInit & { timeout: number }} */
  const init = { method, timeout, cache: 'no-store', credentials: 'same-origin', headers: { ...headers } };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
    /** @type {Record<string, string>} */ (init.headers)['Content-Type'] = 'application/json';
  }
  try {
    return await fetchJSON(API_ROOT + path, init);
  } catch (err) {
    if (!(err instanceof FetchError)) throw err;
    const said = err.body && typeof err.body.error === 'string' ? err.body.error : '';
    if (err.status === 0) throw new ApiError('No internet connection. Try again when you have signal.', 0);
    if (err.status === 401) {
      throw new ApiError(said || 'Sign in first.', 401, !!(err.body && err.body.signIn === true));
    }
    if (err.status === 429) throw new ApiError(said || 'Too many tries. Wait a while and try again.', 429);
    throw new ApiError(said || 'Something went wrong on our side. Try again later.', err.status);
  }
}
