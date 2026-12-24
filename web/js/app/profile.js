/* Words about a rider's account, as the menu and the profile page show them, and a check of the account the server
   describes (GET /api/me and the answers that return `me`). No page code: tested in tests/web/profile.test.js. */
import { LEVEL_NAMES, ROLES } from '../shared/community-rules.js';

/** @typedef {import('./state.js').Me} Me */

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** @param {unknown} v */
const count = v => (Number.isInteger(v) && /** @type {number} */ (v) >= 0 ? /** @type {number} */ (v) : 0);

/**
 * The account the server described, made safe to show, or null (a guest, or an answer we cannot read). A bad field
 * falls back to a harmless value instead of breaking the menu.
 * @param {unknown} value
 * @returns {Me | null}
 */
export function asMe(value) {
  if (!value || typeof value !== 'object') return null;
  const v = /** @type {Record<string, unknown>} */ (value);
  const name = typeof v.name === 'string' ? v.name.trim() : '';
  if (!name) return null;
  return {
    name,
    since: typeof v.since === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v.since) ? v.since : '',
    role: /** @type {Me['role']} */ (
      v.role === 'guest' || ROLES.includes(/** @type {string} */ (v.role)) ? v.role : 'rider'
    ),
    backup: v.backup === true,
    votes: count(v.votes),
    agreed: count(v.agreed),
    level: /** @type {Me['level']} */ (typeof v.level === 'string' && v.level in LEVEL_NAMES ? v.level : 'new'),
  };
}

/**
 * The first letter of a nickname, for the round picture in the menu ("Thandi" -> "T"). Counts letters, not bytes,
 * so names in any script work.
 * @param {string} name
 */
export function initialOf(name) {
  const first = [...String(name || '').trim()][0];
  return first ? first.toLocaleUpperCase('en-ZA') : '?';
}

/**
 * When the rider joined, in words: '2026-12' -> 'December 2026'. Empty when unknown.
 * @param {string} since 'YYYY-MM'
 */
export function sinceWords(since) {
  const m = /^(\d{4})-(\d{2})$/.exec(since || '');
  const month = m ? MONTHS[Number(m[2]) - 1] : undefined;
  return month ? `${month} ${m[1]}` : '';
}

/**
 * The rider's level as riders see it ('helper' -> 'Route helper').
 * @param {string} level
 */
export const levelWords = level => LEVEL_NAMES[/** @type {keyof LEVEL_NAMES} */ (level)] || LEVEL_NAMES.new;

/**
 * How the rider's votes went: '12 votes, 5 agreed with other riders'.
 * @param {number} votes
 * @param {number} agreed
 */
export const votesWords = (votes, agreed) =>
  `${votes} ${votes === 1 ? 'vote' : 'votes'}, ${agreed} agreed with other riders`;
