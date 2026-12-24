/* Prices on the owner page, the plain rules (no page, no server: tests/web/owner-prices.test.js checks them).
   Like the shelf label in a shop: the owner may pencil in a price (a placeholder) while asking the taxi association,
   but riders only ever see a price once the owner ticks "Confirmed with the association". */
import { FARE_CENTS, formatRand } from '../shared/community-rules.js';

export { formatRand };

/** @typedef {import('./api.js').Fare} Fare */
/** @typedef {'confirmed' | 'placeholder' | 'none'} PriceState */

/**
 * Read a price the owner typed in rand: "18", "18.50", "18,50" (the South African way), "R 18", "R 1 000".
 * @param {string} text
 * @returns {{ cents: number | null } | { error: string }} cents null: nothing typed
 */
export function parseRand(text) {
  // "R 1 000": the R and the spaces between thousands are fine
  const spaced = String(text ?? '')
    .trim()
    .replace(/^R\s*/i, '');
  if (!spaced) return { cents: null };
  // a space may only split thousands ("1 000"): "5 50" is a typing slip, not R 550
  if (/\s/.test(spaced) && !/^\d{1,3}(?:\s\d{3})+(?:[.,]\d{1,2})?$/.test(spaced)) {
    // "5 50": rand and cents with a space between: say what to type instead
    const slip = /^(\d{1,6})\s+(\d{1,2})$/.exec(spaced);
    if (slip) return { error: `Use a dot, not a space: ${slip[1]}.${slip[2].padEnd(2, '0')}.` };
    return { error: 'Type the price in rand, like 18 or 18.50.' };
  }
  const typed = spaced.replace(/\s+/g, '');
  // any number of digits: a big one (1000000) is told the limit, not "type the price in rand"
  const m = /^(\d+)(?:[.,](\d{1,2}))?$/.exec(typed);
  if (!m) return { error: 'Type the price in rand, like 18 or 18.50.' };
  const cents = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  if (cents < FARE_CENTS.min || cents > FARE_CENTS.max) return { error: 'A taxi price is between R 1 and R 1 000.' };
  return { cents };
}

/**
 * A price ready to put back in the price box: "18" or "18.50" ('' when there is none).
 * @param {number | null | undefined} cents
 */
export function randInput(cents) {
  if (!Number.isInteger(cents) || /** @type {number} */ (cents) <= 0) return '';
  const c = /** @type {number} */ (cents);
  const rand = Math.floor(c / 100);
  const rest = c % 100;
  return rest ? `${rand}.${String(rest).padStart(2, '0')}` : String(rand);
}

/**
 * Where a line's price stands.
 * @param {Fare | null | undefined} fare
 * @returns {PriceState}
 */
export function priceState(fare) {
  if (!fare || !Number.isInteger(fare.cents) || /** @type {number} */ (fare.cents) <= 0) return 'none';
  return fare.confirmed ? 'confirmed' : 'placeholder';
}

/**
 * How many lines are in each state.
 * @param {string[]} lineIds every line on the page
 * @param {Map<string, Fare>} fares
 * @returns {Record<PriceState, number>}
 */
export function countStates(lineIds, fares) {
  const counts = { confirmed: 0, placeholder: 0, none: 0 };
  for (const id of lineIds) counts[priceState(fares.get(id))] += 1;
  return counts;
}

/**
 * "12 confirmed, 30 placeholders, 80 with no price".
 * @param {Record<PriceState, number>} counts
 */
export const countsInWords = counts =>
  `${counts.confirmed} confirmed, ${counts.placeholder} placeholder${counts.placeholder === 1 ? '' : 's'}, ` +
  `${counts.none} with no price`;

/**
 * Does a line match what the owner typed in the search box? Every word must be found in its name, the sign in the
 * taxi window, its roads or the association.
 * @param {string[]} words what the line is known by
 * @param {string} query
 */
export function matchesSearch(words, query) {
  const wanted = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!wanted.length) return true;
  const hay = words.join(' ').toLowerCase();
  return wanted.every(word => hay.includes(word));
}
