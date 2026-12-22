// An in-memory copy of the part of Cloudflare's Durable Object storage the Worker uses (get, put, delete, list and
// the alarm), as strict as the real one where it matters for our code: values are copied in and out (structured
// clone, so changing a value read does not change what is stored), at most 128 keys per call, keys listed in UTF-8
// byte order, undefined values refused.
import { Buffer } from 'node:buffer';

/** The real storage refuses calls with more keys than this. */
export const MAX_KEYS = 128;

/** @param {unknown} key */
function checkKey(key) {
  if (typeof key !== 'string') throw new TypeError(`Storage keys are strings, not ${typeof key}.`);
  if (Buffer.byteLength(key) > 2048) throw new RangeError('Storage keys are at most 2 KiB.');
}

/** @param {unknown[]} keys */
function checkBatch(keys) {
  if (keys.length > MAX_KEYS) throw new RangeError(`At most ${MAX_KEYS} keys per call, not ${keys.length}.`);
  keys.forEach(checkKey);
}

/** Durable Object storage orders keys by their UTF-8 bytes. @param {string} a @param {string} b */
const byBytes = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));

export class FakeStorage {
  /** @type {Map<string, unknown>} */
  #data = new Map();
  /** @type {number | null} */
  #alarm = null;

  /** @param {string | string[]} key */
  async get(key) {
    if (Array.isArray(key)) {
      checkBatch(key);
      const found = new Map();
      for (const k of key) if (this.#data.has(k)) found.set(k, structuredClone(this.#data.get(k)));
      return found;
    }
    checkKey(key);
    return this.#data.has(key) ? structuredClone(this.#data.get(key)) : undefined;
  }

  /** @param {string | Record<string, unknown>} key @param {unknown} [value] */
  async put(key, value) {
    if (key && typeof key === 'object') {
      const entries = Object.entries(key);
      checkBatch(entries.map(([k]) => k));
      // the real storage writes a batch all or nothing: check every value before writing any
      for (const [k, v] of entries) if (v === undefined) throw new TypeError(`No value for ${k}.`);
      for (const [k, v] of entries) this.#data.set(k, structuredClone(v));
      return;
    }
    checkKey(key);
    if (value === undefined) throw new TypeError(`No value for ${key}.`);
    this.#data.set(key, structuredClone(value));
  }

  /** @param {string | string[]} key */
  async delete(key) {
    if (Array.isArray(key)) {
      checkBatch(key);
      return key.filter(k => this.#data.delete(k)).length;
    }
    checkKey(key);
    return this.#data.delete(key);
  }

  /** @param {{ prefix?: string, start?: string, startAfter?: string, end?: string, limit?: number, reverse?: boolean }} [options] */
  async list({ prefix = '', start, startAfter, end, limit, reverse = false } = {}) {
    if (limit !== undefined && !(Number.isInteger(limit) && limit > 0)) throw new RangeError('limit must be > 0.');
    const after = (/** @type {string} */ a, /** @type {string} */ b) => byBytes(a, b) > 0;
    let keys = [...this.#data.keys()]
      .filter(
        k =>
          k.startsWith(prefix) &&
          (start === undefined || !after(start, k)) &&
          (startAfter === undefined || after(k, startAfter)) &&
          (end === undefined || after(end, k)),
      )
      .sort(byBytes);
    if (reverse) keys.reverse();
    if (limit !== undefined) keys = keys.slice(0, limit);
    return new Map(keys.map(k => [k, structuredClone(this.#data.get(k))]));
  }

  async getAlarm() {
    return this.#alarm;
  }

  /** @param {number} time */
  async setAlarm(time) {
    this.#alarm = Number(time);
  }

  async deleteAlarm() {
    this.#alarm = null;
  }

  /* for tests only: look without the async API */

  /** Every key that starts with `prefix`, in order. @param {string} [prefix] */
  keys(prefix = '') {
    return [...this.#data.keys()].filter(k => k.startsWith(prefix)).sort(byBytes);
  }

  /** A copy of one value. @param {string} key */
  peek(key) {
    return structuredClone(this.#data.get(key));
  }
}
