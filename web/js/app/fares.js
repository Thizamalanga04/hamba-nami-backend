/* Prices (owner decision v0.17), like a shelf label: a rider sees a taxi line's price only once the owner has
   confirmed it with the taxi association. Until then the line says "Price: coming soon". GET /api/lines brings the
   confirmed prices only ({ fares: { lineId: cents } }: never placeholders, notes or associations), and the offline
   helper (sw.js) keeps that answer for when there is no signal. A price is for one rider, one way, on one taxi line.
   A trip shows its total only when every taxi in it has a confirmed price. */
import { formatRand } from '../shared/community-rules.js';
import { html, icon } from '../shared/html.js';
import { S } from './state.js';

/** @typedef {import('../planner.js').Leg} Leg */
/** @typedef {import('../planner.js').Option} Option */
/** @typedef {import('../shared/html.js').SafeHTML} SafeHTML */

export const PRICE_SOON = 'Price: coming soon';

/** The smallest and largest price the owner can confirm, in cents (R 1 and R 1 000, as checkFare allows). */
const LEAST = 100;
const MOST = 100000;

/** "R 18", "R 18.50", "R 1 000": the shared rule, so the owner page and the rider app say a price the same way. */
export const rand = (/** @type {number} */ cents) => formatRand(cents);

/**
 * The confirmed prices from GET /api/lines, checked: whole cents from R 1 to R 1 000, by line id. Anything else is
 * dropped (a rider never sees a number that is not a confirmed price).
 * @param {unknown} raw
 * @returns {Record<string, number>}
 */
export function cleanFares(raw) {
  /** @type {Record<string, number>} */
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [line, cents] of Object.entries(raw)) {
    if (typeof line === 'string' && line && Number.isInteger(cents) && cents >= LEAST && cents <= MOST)
      out[line] = /** @type {number} */ (cents);
  }
  return out;
}

/** A line's confirmed price in cents, or null. @param {string | null | undefined} lineId */
export const fareOf = lineId =>
  lineId && Object.prototype.hasOwnProperty.call(S.fares, lineId) ? S.fares[lineId] : null;

/**
 * What one taxi step costs: the lines a rider could get into there (any of them will do) all have a confirmed price.
 * { low, high } (the same when they all cost the same), or null: "Price: coming soon".
 * @param {string[]} lineIds
 * @returns {{ low: number, high: number } | null}
 */
export function stepFare(lineIds) {
  const prices = lineIds.map(fareOf);
  if (!prices.length || prices.some(p => p === null)) return null;
  const known = /** @type {number[]} */ (prices);
  return { low: Math.min(...known), high: Math.max(...known) };
}

/** The lines a rider could get into on a taxi step. @param {Leg} leg */
export const legLines = leg => (leg.lines && leg.lines.length ? leg.lines : [leg.line]);

/** "R 18", "R 15 to R 18", or "Price: coming soon". @param {{ low: number, high: number } | null} fare */
export const fareWords = fare =>
  !fare ? PRICE_SOON : fare.low === fare.high ? rand(fare.low) : `${rand(fare.low)} to ${rand(fare.high)}`;

/**
 * The whole trip's price, only when every taxi has one confirmed price: cents, else null (no total shown).
 * @param {Option} o
 */
export function tripFare(o) {
  const taxis = o.legs.filter(l => l.t === 'ride');
  if (!taxis.length) return null;
  let total = 0;
  for (const leg of taxis) {
    const fare = stepFare(legLines(leg));
    if (!fare || fare.low !== fare.high) return null;
    total += fare.low;
  }
  return total;
}

/**
 * The price slot of a taxi line or step, icon first: "[coin] R 18" or "[coin] Price: coming soon".
 * @param {{ low: number, high: number } | null} fare
 * @param {string} [lead] words before a price, e.g. 'Pay' (Go mode)
 * @returns {SafeHTML}
 */
export function priceTag(fare, lead = '') {
  return fare
    ? html`<span class="price known">${icon('coin')}<span>${lead ? `${lead} ` : ''}<b>${fareWords(fare)}</b></span></span>`
    : html`<span class="price soon">${icon('coin')}<span>${PRICE_SOON}</span></span>`;
}
