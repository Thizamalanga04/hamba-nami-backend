/* How sure we are of a taxi line, decided and worded in one place, so every screen says the same (home lists, Check
   routes, the route preview, Go mode, a shared route). Owner rule: every taxi line says how sure we are, always.
     CHECK      riders voted that taxis do not go this way: a warning, and it comes before anything else;
     PERMIT     the owner published it from a taxi permit that has not expired;
     CONFIRMED  riders confirmed it by vote, or the owner published a way riders suggested and voted for;
     ESTIMATED  worked out from road maps, nobody has confirmed it yet.
   Riders only ever see words and counts of people, never shares or chances. Pure functions, tested in
   tests/web/status.test.js; the colours are in style.css (.sure and .tagx). */
import { html, icon } from '../shared/html.js';

/** @typedef {'disputed' | 'verified' | 'confirmed' | 'estimated'} Sureness */

/**
 * The parts of a line (planner.js Line) that say how sure it is.
 * @typedef {object} LineFacts
 * @property {string} [status] where it comes from: 'estimated', 'permit', 'verified' or 'confirmed'
 * @property {{ s: string, y?: number, n?: number } | null} [review] what riders decided by vote
 * @property {{ validUntil?: string }} [permit] the permit's last valid month, 'YYYY-MM'
 */

/** South African time is two hours ahead of UTC all year: a permit runs out at midnight in Durban. */
const SAST_MS = 2 * 60 * 60 * 1000;

/**
 * Has the permit run out? It is valid to the end of its last month; without a month we know of no end.
 * @param {{ validUntil?: string } | null | undefined} permit
 * @param {number} now ms
 */
export function permitExpired(permit, now) {
  const until = permit && typeof permit.validUntil === 'string' ? /^(\d{4})-(\d{2})$/.exec(permit.validUntil) : null;
  if (!until) return false;
  // Date.UTC counts months from 0, so this is the first moment of the month after the last valid one
  return now >= Date.UTC(Number(until[1]), Number(until[2]), 1) - SAST_MS;
}

/**
 * How sure we are of a line now.
 * @param {LineFacts | null | undefined} line
 * @param {number} [now] ms
 * @returns {Sureness}
 */
export function lineStatus(line, now = Date.now()) {
  if (!line) return 'estimated';
  const decided = line.review ? line.review.s : 'none';
  if (decided === 'disputed') return 'disputed';
  if ((line.status === 'verified' || line.status === 'permit') && !permitExpired(line.permit, now)) return 'verified';
  if (line.status === 'confirmed' || decided === 'confirmed') return 'confirmed';
  return 'estimated';
}

/** Least sure first: a trip is only as sure as its least sure taxi. */
const LEAST_SURE_FIRST = /** @type {const} */ (['disputed', 'estimated', 'confirmed', 'verified']);

/**
 * The least sure of several kinds, or null when there are none.
 * @param {Sureness[]} kinds
 * @returns {Sureness | null}
 */
export const leastSure = kinds => LEAST_SURE_FIRST.find(kind => kinds.includes(kind)) || null;

/**
 * The least sure of several lines (for a list row that stands for several), or null when there are none.
 * @template {LineFacts} L
 * @param {Array<L | null | undefined>} lines
 * @returns {L | null}
 */
export function leastSureLine(lines, now = Date.now()) {
  const kind = leastSure(lines.map(l => lineStatus(l, now)));
  return /** @type {L | null} */ (lines.find(l => lineStatus(l, now) === kind) || null);
}

/**
 * How sure a whole trip is: as sure as its least sure taxi line (so one CHECK warns about the trip).
 * @param {Array<LineFacts | null | undefined>} lines the line of each taxi ride (none for a walk)
 * @param {number} [now] ms
 * @returns {Sureness | null} null when the trip has no taxi
 */
export function tripStatus(lines, now = Date.now()) {
  if (!lines.length) return null;
  return leastSure(lines.map(l => lineStatus(l, now)));
}

/**
 * Which lines to ask riders about first, near a point. First the lines riders are deciding on: those they say may be
 * wrong, then those with votes but no decision yet; then estimates nobody voted on; last the lines already confirmed or
 * from a permit (riders can still say a taxi changed its way). Fewer votes first, then nearer first. "Near" is within
 * `near` metres, or the `min` nearest lines when fewer are that close.
 * @template {LineFacts} L
 * @param {L[]} lines
 * @param {(line: L) => number} metresTo how far a line passes from the point
 * @param {{ near?: number, min?: number, max?: number, now?: number }} [options]
 * @returns {L[]} at most `max` lines
 */
export function linesToCheck(lines, metresTo, { near = 2500, min = 4, max = 8, now = Date.now() } = {}) {
  /** @param {L} line */
  const need = line => {
    const kind = lineStatus(line, now);
    if (kind === 'disputed') return 0;
    if (line.review && line.review.s === 'open') return 1;
    return kind === 'estimated' ? 2 : 3;
  };
  /** @param {L} line */
  const votes = line => (line.review ? (line.review.y || 0) + (line.review.n || 0) : 0);
  return lines
    .map(line => ({ line, d: metresTo(line), need: need(line), votes: votes(line) }))
    .sort((a, b) => a.d - b.d)
    .filter((x, i) => x.d <= near || i < min)
    .sort((a, b) => a.need - b.need || a.votes - b.votes || a.d - b.d)
    .slice(0, max)
    .map(x => x.line);
}

/**
 * What each one looks like and says: `cls` picks the colours in style.css, `tag` is the short word in lists, `badge`
 * the words on the badge, `words` the plain words for screen readers and shared text.
 * @type {Readonly<Record<Sureness, { cls: string, icon: string, tag: string, badge: string, words: string }>>}
 */
export const STATUS = Object.freeze({
  disputed: {
    cls: 'check',
    icon: 'report',
    tag: 'CHECK',
    badge: 'CHECK: riders say this may be wrong',
    words: 'riders say this may be wrong',
  },
  verified: { cls: 'permit', icon: 'shield', tag: 'PERMIT', badge: 'FROM A TAXI PERMIT', words: 'from a taxi permit' },
  confirmed: { cls: 'ok', icon: 'check', tag: '', badge: 'CONFIRMED BY RIDERS', words: 'confirmed by riders' },
  estimated: { cls: 'est', icon: '', tag: 'EST.', badge: 'ESTIMATED', words: 'estimated' },
});

/**
 * The short tag at the end of a row in a list (EST., a check mark, PERMIT, CHECK), with the whole words for screen
 * readers.
 * @param {LineFacts | null | undefined} line
 */
export function statusTag(line) {
  const look = STATUS[lineStatus(line)];
  return html`<span class="tagx ${look.cls}" aria-hidden="true">${look.tag || icon(look.icon)}</span
    ><span class="sr-only">, ${look.words}</span>`;
}

/**
 * The badge that says how sure a route is (route preview, Go mode).
 * @param {Sureness} kind
 * @param {{ route?: boolean }} [options] route: say "ESTIMATED ROUTE" (in Go mode, where it stands alone)
 */
export function statusBadge(kind, options = {}) {
  const look = STATUS[kind];
  const words = kind === 'estimated' && options.route ? 'ESTIMATED ROUTE' : look.badge;
  return html`<span class="sure ${look.cls}">${look.icon ? icon(look.icon) : ''}${words}</span>`;
}

/**
 * How sure a route is, as a screen reader says it after the route or the taxi step: "Estimated route", "Confirmed by
 * riders", "From a taxi permit", "Riders say this may be wrong".
 * @param {Sureness} kind
 */
export const spokenStatus = kind =>
  kind === 'estimated' ? 'Estimated route' : STATUS[kind].words.replace(/^./, c => c.toUpperCase());

/**
 * How many riders voted, in words: "3 say yes, 1 says no" (people only, never shares or chances: owner rule).
 * @param {{ y?: number, n?: number } | null | undefined} review
 */
export function countWords(review) {
  const y = (review && review.y) || 0;
  const n = (review && review.n) || 0;
  if (!y && !n) return 'No votes yet';
  const say = (/** @type {number} */ k, /** @type {string} */ what) => `${k} ${k === 1 ? 'says' : 'say'} ${what}`;
  return [y ? say(y, 'yes') : '', n ? say(n, 'no') : ''].filter(Boolean).join(', ');
}

/**
 * What riders decided so far, as a sentence.
 * @param {{ s?: string } | null | undefined} review
 */
export function decisionWords(review) {
  switch (review && review.s) {
    case 'confirmed':
      return 'Riders confirmed this route.';
    case 'disputed':
      return 'Riders say this route may be wrong.';
    case 'open':
      return 'Riders have not decided yet.';
    default:
      return 'No rider has voted on this route yet.';
  }
}
