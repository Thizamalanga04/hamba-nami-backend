/* Feedback from riders: what riders sent with the app's feedback form, newest first, like a letterbox. Each item says
   what kind it is (an icon and words), what the rider wrote (shown as plain text, never as markup), the taxi line it is
   about, the day, the app version, and the rider's nickname when they were signed in. "Show on map" shows the spot a
   rider chose to send; Delete removes the item for good. Riders' words were cleaned by the server already (no phone
   numbers, e-mail addresses or links). */
import { $, delegate } from '../shared/dom.js';
import { html, icon, setHTML } from '../shared/html.js';
import { openDialog } from '../shared/dialog.js';
import { FetchError } from '../shared/fetch.js';
import { toast } from '../shared/toast.js';
import { say } from '../shared/announce.js';
import { deleteFeedback, explainError, isNotLiveSite, listFeedback } from './api.js';
import { findLine } from './data.js';
import { clearMessage, formatDate, showMessage } from './feedback.js';
import { publishedView } from './publish.js';

/** @typedef {import('../geo.js').LngLat} LngLat */
/** @typedef {import('./api.js').FeedbackItem} FeedbackItem */

/**
 * What the inbox tells the rest of the page.
 * @typedef {object} InboxEvents
 * @property {() => void} onChange what the map shows changed
 * @property {(points: number[][]) => void} fit show these points on the map
 * @property {() => void} showMap a spot is to be shown: the map is needed
 */

/** Each kind of feedback (community-rules.js FEEDBACK_KINDS): an icon of its own and words. */
const KINDS = {
  'wrong-route': { icon: 'warn', words: 'Wrong route' },
  'missing-route': { icon: 'road', words: 'Missing route' },
  'wrong-stop': { icon: 'pin', words: 'Wrong stop' },
  idea: { icon: 'star', words: 'Idea' },
  other: { icon: 'chat', words: 'Other' },
};

/** @type {FeedbackItem[]} */
let items = [];
/** @type {LngLat | null} the spot picked with "Show on map" */
let spot = null;
/** Counts loads, so a slow answer never replaces a newer one. */
let asked = 0;
/** @type {InboxEvents} */
let events;
/** @type {'locked' | 'loading' | 'ok' | 'error' | 'local'} */
let listState = 'locked';

/** How many feedback messages there are, and whether they could be loaded (for the overview). */
export const feedbackCount = () => ({ state: listState, count: items.length });

/** The feedback spot the map shows, if any. */
export const inboxSpot = () => spot;

/**
 * Wire up the Feedback view. Call once when the page starts; the list loads once the page can act as the owner.
 * @param {InboxEvents} handlers
 */
export function startInbox(handlers) {
  events = handlers;
  $('inboxRefresh').addEventListener('click', () => loadInbox());
  delegate($('inbox'), 'click', {
    'show-spot': data => showSpot(data.id),
    'delete-feedback': data => confirmDelete(data.id),
  });
}

/** Load (or load again) the feedback. */
export async function loadInbox() {
  const list = $('inbox');
  const mine = ++asked;
  $('inboxRefresh').hidden = false;
  if (listState !== 'ok') listState = 'loading';
  if (!items.length) setHTML(list, html`<li class="empty">Loading…</li>`);
  /** @type {FeedbackItem[]} */
  let loaded;
  try {
    loaded = await listFeedback();
  } catch (error) {
    if (mine !== asked) return;
    items = [];
    listState = isNotLiveSite(error) ? 'local' : 'error';
    const text = isNotLiveSite(error)
      ? 'Feedback from riders shows here on the live site.'
      : `Could not load the feedback. ${explainError(error)}`;
    setHTML(list, html`<li class="empty">${text}</li>`);
    if (!(error instanceof FetchError)) throw error; // a bug, not the network: let the error log keep it
    return;
  }
  const names = await Promise.all(loaded.map(item => (item.line ? lineName(item.line) : '')));
  if (mine !== asked) return;
  items = loaded;
  listState = 'ok';
  if (spot && !items.some(item => item.p && item.p[0] === spot[0] && item.p[1] === spot[1])) hideSpot();
  setHTML(
    list,
    items.length
      ? html`${items.map((item, i) => itemRow(item, names[i]))}`
      : html`<li class="empty">${icon('chat', 'empty-icon')}<span><b>No feedback yet.</b> What riders send from the app’s menu shows here.</span></li>`,
  );
}

/** @param {string} id */
async function lineName(id) {
  const found = await findLine(id, publishedView().published);
  return found ? found.line.name : 'a line no longer on the map';
}

/**
 * @param {FeedbackItem} item
 * @param {string} about the name of the line it is about ('' when none)
 */
function itemRow(item, about) {
  const kind = KINDS[item.kind] ?? KINDS.other;
  const details = [
    about ? `About ${about}` : '',
    formatDate(item.at),
    item.v ? `App ${item.v}` : '',
    item.name ? `From ${item.name}` : '',
  ].filter(Boolean);
  return html`<li class="fb">
    <p class="fb-kind">${icon(kind.icon)}${kind.words}</p>
    ${item.text ? html`<p class="fb-text">${item.text}</p>` : html`<p class="fb-text fine">No words, only the kind.</p>`}
    <p class="fb-meta">${details.join(' · ')}</p>
    <div class="fb-actions">
      ${
        item.p
          ? html`<button type="button" class="btn ghost small" data-action="show-spot" data-id="${item.id}">
            ${icon('pin')}Show on map<span class="sr-only"> (${kind.words})</span>
          </button>`
          : ''
      }
      <button type="button" class="btn danger small" data-action="delete-feedback" data-id="${item.id}">
        ${icon('trash')}Delete<span class="sr-only"> this feedback (${kind.words})</span>
      </button>
    </div>
  </li>`;
}

/** @param {string} id */
function showSpot(id) {
  const item = items.find(i => i.id === id);
  if (!item?.p) return;
  spot = item.p;
  events.showMap();
  events.onChange();
  events.fit([item.p]);
  say('The spot is shown on the map.');
}

function hideSpot() {
  spot = null;
  events.onChange();
}

/** @param {string} id */
async function confirmDelete(id) {
  const item = items.find(i => i.id === id);
  if (!item) return;
  const kind = KINDS[item.kind] ?? KINDS.other;
  const answer = await openDialog({
    title: 'Delete this feedback?',
    body: html`<p><b>${kind.words}</b>${item.text ? html`: ${item.text}` : ''}</p>
      <p>It is removed for good.</p>`,
    buttons: [
      { label: 'Delete', value: 'delete' },
      { label: 'Keep it', value: 'keep', primary: true },
    ],
  });
  if (answer !== 'delete') return;
  const message = $('inboxMsg');
  try {
    await deleteFeedback(id);
  } catch (error) {
    showMessage(message, `Could not delete it. ${explainError(error)}`, 'bad');
    if (!(error instanceof FetchError)) throw error;
    return;
  }
  clearMessage(message);
  const at = items.indexOf(item);
  if (item.p && spot === item.p) hideSpot();
  toast('Feedback deleted.');
  await loadInbox();
  // the row is gone: keyboard focus goes to the next one's Delete button, or to the card's heading
  const buttons = /** @type {HTMLElement[]} */ ([...$('inbox').querySelectorAll('[data-action="delete-feedback"]')]);
  (buttons[Math.min(at, buttons.length - 1)] ?? $('h-feedback')).focus();
}
