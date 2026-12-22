/* A record of the last few errors on this phone, so a tester can send a problem report from About.
   It keeps the app version, the message, the file and line, and which screen was open. Never a location.
   Nothing is sent anywhere unless the person chooses to share it. */

const MAX = 20;
const KEY = 'hn-errors';

/**
 * @typedef {object} ErrorRecord
 * @property {string} t when (ISO date and time)
 * @property {string} v app version
 * @property {string} m message
 * @property {string} [s] file:line:column
 * @property {string} [c] what the app was doing (the screen)
 */

/** @returns {ErrorRecord[]} */
export function recentErrors() {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export function clearErrors() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* nothing stored */
  }
}

/** @param {string} url */
const fileOf = url => {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
};

/**
 * Keep one error. Also used directly for errors the app catches and recovers from.
 * @param {unknown} error
 * @param {{ version: string, context?: string, source?: string }} info
 */
export function logError(error, info) {
  const err = /** @type {any} */ (error);
  const message = String((err && err.message) || err || 'Unknown error').slice(0, 300);
  /** @type {ErrorRecord} */
  const rec = { t: new Date().toISOString(), v: info.version, m: message };
  if (info.source) rec.s = info.source;
  else if (err && typeof err.stack === 'string') {
    const at = /(https?:\/\/[^\s)]+):(\d+):(\d+)/.exec(err.stack);
    if (at) rec.s = `${fileOf(at[1])}:${at[2]}:${at[3]}`;
  }
  if (info.context) rec.c = info.context;
  console.error(error);
  try {
    localStorage.setItem(KEY, JSON.stringify(recentErrors().concat(rec).slice(-MAX)));
  } catch {
    /* storage full or private mode */
  }
}

/**
 * Catch every error nobody else caught.
 * @param {{ version: () => string, context?: () => string }} info
 */
export function installErrorHandlers(info) {
  const meta = () => ({ version: info.version(), context: info.context ? info.context() : undefined });
  addEventListener('error', e => {
    // errors from scripts on other sites (browser extensions) carry no details: skip them
    if (!e.filename || new URL(e.filename, location.href).origin !== location.origin) return;
    logError(e.error || e.message, { ...meta(), source: `${fileOf(e.filename)}:${e.lineno}:${e.colno}` });
  });
  addEventListener('unhandledrejection', e => logError(e.reason, meta()));
}
