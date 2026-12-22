/* Fetching JSON with a time limit. Slow mobile networks can hang a request for minutes;
   every request here gives up after `timeout` ms and says why. */

export class FetchError extends Error {
  /**
   * @param {string} message
   * @param {number} status HTTP status, or 0 when there was no answer (offline, timed out)
   * @param {any} [body] the JSON answer, when there was one
   */
  constructor(message, status, body) {
    super(message);
    this.name = 'FetchError';
    this.status = status;
    this.body = body;
  }
}

/**
 * @param {string} url
 * @param {RequestInit & { timeout?: number }} [options]
 * @returns {Promise<any>} the parsed JSON
 */
export async function fetchJSON(url, options = {}) {
  const { timeout = 10000, ...init } = options;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  let res;
  try {
    res = await fetch(url, { ...init, signal: ctrl.signal });
  } catch (err) {
    throw new FetchError(ctrl.signal.aborted ? `${url}: no answer in ${timeout / 1000} s` : `${url}: offline`, 0);
  } finally {
    clearTimeout(timer);
  }
  let body = null;
  try {
    body = await res.json();
  } catch {
    /* not JSON */
  }
  if (!res.ok) throw new FetchError(`${url}: ${res.status}`, res.status, body);
  return body;
}

/**
 * Resolve with the promise's value, or with `fallback` if it takes longer than `ms` or fails.
 * @template T, F
 * @param {Promise<T>} promise
 * @param {number} ms
 * @param {F} fallback
 * @returns {Promise<T | F>}
 */
export function within(promise, ms, fallback) {
  return Promise.race([promise.catch(() => fallback), new Promise(resolve => setTimeout(() => resolve(fallback), ms))]);
}
