/* Settings saved on this phone (localStorage). Private browsing, a full disk or a corrupt value never break the app:
   reads fall back to a default, and every value can be checked by a validator before it is used. */

/**
 * @template T
 * @callback Validator
 * @param {unknown} value
 * @returns {value is T}
 */

/**
 * @param {string} prefix e.g. 'hn-'
 */
export function createStorage(prefix) {
  /** @param {string} key */
  const name = key => prefix + key;
  return {
    /**
     * @template T
     * @param {string} key
     * @param {T} fallback
     * @param {Validator<T>} [valid]
     * @returns {T}
     */
    get(key, fallback, valid) {
      try {
        const raw = localStorage.getItem(name(key));
        if (raw == null) return fallback;
        const value = JSON.parse(raw);
        return !valid || valid(value) ? value : fallback;
      } catch {
        return fallback;
      }
    },
    /** @param {string} key @param {unknown} value @returns {boolean} whether it was saved */
    set(key, value) {
      try {
        localStorage.setItem(name(key), JSON.stringify(value));
        return true;
      } catch {
        return false; // private mode or storage full
      }
    },
    /** @param {string} key */
    remove(key) {
      try {
        localStorage.removeItem(name(key));
      } catch {
        /* nothing to remove */
      }
    },
    /** Every key with this prefix, without the prefix. */
    keys() {
      try {
        return Object.keys(localStorage)
          .filter(k => k.startsWith(prefix))
          .map(k => k.slice(prefix.length));
      } catch {
        return [];
      }
    },
  };
}

/** Validators for the shapes we store. */
export const is = {
  /** @param {unknown} v @returns {v is boolean} */
  boolean: v => typeof v === 'boolean',
  /** @param {unknown} v @returns {v is string} */
  string: v => typeof v === 'string',
  /** @param {unknown} v @returns {v is [number, number]} */
  point: v => Array.isArray(v) && v.length === 2 && v.every(n => typeof n === 'number' && Number.isFinite(n)),
  /** @param {unknown} v @returns {v is Record<string, unknown>} */
  object: v => !!v && typeof v === 'object' && !Array.isArray(v),
};
