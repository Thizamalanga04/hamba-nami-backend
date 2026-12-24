/* The Overview: the owner's front desk. A big "Scan a taxi permit" card, a "Carry on" note when a scan is open, and
   three numbers at a glance (published routes, lines riders reviewed, feedback messages), each a way into its view.
   The menu shows the same numbers next to the views. Every number says why when it cannot be shown. */
import { $ } from '../shared/dom.js';
import { accessStatus } from './access.js';
import { feedbackCount } from './inbox.js';
import { publishedCount } from './publish.js';
import { reviewsCount } from './reviews.js';
import { scanProgress } from './scan.js';

/** @typedef {{ state: 'locked' | 'loading' | 'ok' | 'error' | 'local', count: number }} Count */

/**
 * A number and the line under it.
 * @param {Count} count
 * @param {{ none: string, some: (n: number) => string }} words
 * @returns {{ num: string, note: string }}
 */
function describe(count, words) {
  switch (count.state) {
    case 'locked':
      return { num: '–', note: 'Needs owner access' };
    case 'loading':
      return { num: '…', note: 'Loading…' };
    case 'error':
      return { num: '–', note: 'Could not load' };
    case 'local':
      return { num: '–', note: 'Shows on the live site' };
    default:
      return { num: String(count.count), note: count.count ? words.some(count.count) : words.none };
  }
}

/**
 * @param {string} id the number's element
 * @param {string} kind its data-count in the menu
 * @param {Count} count
 * @param {{ none: string, some: (n: number) => string }} words
 */
function showCount(id, kind, count, words) {
  const { num, note } = describe(count, words);
  $(id).textContent = num;
  $(`${id}Note`).textContent = note;
  for (const badge of document.querySelectorAll(`[data-count="${kind}"]`)) {
    badge.textContent = count.state === 'ok' && count.count ? String(count.count) : '';
  }
}

/** Show the numbers and the scan note as they are now. Cheap: call after any change. */
export function renderOverview() {
  const locked = accessStatus() === 'locked';
  showCount('statRoutes', 'routes', publishedCount(), {
    none: 'None yet: scan a permit',
    some: () => 'Live in the app',
  });
  const reviews = reviewsCount();
  showCount('statReviews', 'reviews', locked ? { state: 'locked', count: 0 } : reviews, {
    none: 'No votes yet',
    some: () => 'Open one to see the votes',
  });
  const feedback = feedbackCount();
  showCount('statFeedback', 'feedback', locked ? { state: 'locked', count: 0 } : feedback, {
    none: 'Nothing new',
    some: () => 'From the app’s feedback form',
  });
  const scan = scanProgress();
  $('scanResume').hidden = !scan.busy;
  $('scanResumeText').textContent = scan.busy ? `A scan is open at step ${scan.n} of ${scan.of}: ${scan.label}.` : '';
}
