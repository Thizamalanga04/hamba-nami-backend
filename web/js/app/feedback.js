/* Route feedback: tell the Hamba nami team a route is wrong or missing, a stop is wrong, or an idea. Guests can send it
   too: no account needed. Only what the rider chooses is sent: what it is about, their words (cleaned of e-mail
   addresses, links and phone numbers before they leave the phone, POPIA), the route it was opened from, the app
   version, and a map spot only when they tick the box. The owner reads it on the owner page. */
import { api } from '../shared/api.js';
import { FEEDBACK_KINDS, inBox, LIMITS, scrubText, SERVICE_BOX } from '../shared/community-rules.js';
import { $ } from '../shared/dom.js';
import { openDialog } from '../shared/dialog.js';
import { html, icon, nothing } from '../shared/html.js';
import { toast } from '../shared/toast.js';
import { appVersion } from './about.js';
import { getMap } from './mapview.js';
import { lineById } from './planning.js';
import { fromTo, wordsFor } from './views/review.js';

/** What feedback can be about (the server's FEEDBACK_KINDS), with an icon and words. */
const KINDS = /** @type {Record<string, { icon: string, label: string }>} */ ({
  'wrong-route': { icon: 'swap', label: 'Route is wrong' },
  'missing-route': { icon: 'taxi', label: 'Route is missing' },
  'wrong-stop': { icon: 'pin', label: 'Stop is wrong' },
  idea: { icon: 'star', label: 'Idea' },
  other: { icon: 'chat', label: 'Something else' },
});

/**
 * What the rider has chosen and typed so far (kept when sending fails, so nothing has to be typed again).
 * @typedef {object} Draft
 * @property {string} kind one of FEEDBACK_KINDS, or '' before one is chosen
 * @property {string | null} line the taxi line it is about
 * @property {string} text
 * @property {boolean} spot include the map spot
 */

/** The middle of the map, rounded to about 10 m, when it is in the area Hamba nami covers; else null. */
function mapSpot() {
  const m = getMap();
  if (!m) return null;
  const c = m.getCenter();
  /** @type {[number, number]} */
  const p = [Math.round(c.lng * 1e4) / 1e4, Math.round(c.lat * 1e4) / 1e4];
  return inBox(p, SERVICE_BOX) ? p : null;
}

const countText = (/** @type {string} */ text) => `${text.length} of ${LIMITS.feedbackText}`;

/** @param {Draft} draft @param {boolean} canSpot */
function form(draft, canSpot) {
  const line = draft.line ? lineById(draft.line) : null;
  return html`<fieldset class="fb-kinds">
      <legend>What is it about?</legend>
      ${FEEDBACK_KINDS.map(
        k =>
          html`<label class="fb-kind"
            ><input type="radio" name="fb-kind" value="${k}" ${draft.kind === k ? html`checked` : nothing} />${icon(
              KINDS[k].icon,
            )}${KINDS[k].label}</label
          >`,
      )}
    </fieldset>
    ${
      line
        ? html`<p class="fb-about">
          ${icon('taxi')}<span>About the taxi route <b>${fromTo(line)}</b></span>
        </p>`
        : nothing
    }
    <label class="fb-label" for="fb-text">Tell us more (you can skip this)</label>
    <textarea id="fb-text" rows="3" maxlength="${LIMITS.feedbackText}" aria-describedby="fb-hint fb-count">
${draft.text}</textarea
    >
    <p class="fb-hint fine"><span id="fb-hint">Please leave out names and phone numbers.</span>
      <span id="fb-count">${countText(draft.text)}</span></p>
    ${
      canSpot
        ? html`<label class="fb-spot"
          ><input type="checkbox" id="fb-spot" ${draft.spot ? html`checked` : nothing} /><span
            >Include this map spot<small>The middle of the map, to show where you mean</small></span
          ></label
        >`
        : nothing
    }
    <p class="fb-error" id="fb-error" role="alert" hidden>${icon('report')}<span id="fb-error-text"></span></p>`;
}

/**
 * The feedback dialog. Resolves once it is sent or put away.
 * @param {Draft} draft
 */
async function openFeedback(draft) {
  const spot = mapSpot();
  const asked = openDialog({
    title: 'Route feedback',
    body: form(draft, !!spot),
    buttons: [
      { label: 'Cancel', value: 'cancel' },
      { label: 'Send', value: 'send', primary: true },
    ],
  });
  const dlg = $('dialog');
  const box = /** @type {HTMLFormElement} */ (dlg.querySelector('form'));
  const text = /** @type {HTMLTextAreaElement} */ ($('fb-text'));
  // keep the draft as the rider goes, so it is there if sending fails
  const onInput = () => {
    draft.text = text.value;
    $('fb-count').textContent = countText(text.value);
    const picked = /** @type {HTMLInputElement | null} */ (box.querySelector('input[name=fb-kind]:checked'));
    draft.kind = picked ? picked.value : '';
    $('fb-error').hidden = true; // the rider is fixing it: Send says again if something is still missing
    const tick = /** @type {HTMLInputElement | null} */ (document.getElementById('fb-spot'));
    draft.spot = !!(tick && tick.checked);
  };
  // "Send" without saying what it is about, or about nothing we can find (no words, no line, no spot): the dialog
  // stays open and says what is missing (the server refuses an empty message too)
  const onSubmit = (/** @type {SubmitEvent} */ e) => {
    const by = /** @type {HTMLButtonElement | null} */ (e.submitter);
    if (!by || by.value !== 'send') return;
    const missing = whatIsMissing(draft);
    if (!missing) return;
    e.preventDefault();
    $('fb-error-text').textContent = missing;
    $('fb-error').hidden = false;
    const focus = draft.kind ? text : /** @type {HTMLInputElement} */ (box.querySelector('input[name=fb-kind]'));
    focus.focus();
  };
  box.addEventListener('input', onInput);
  box.addEventListener('change', onInput);
  box.addEventListener('submit', onSubmit);
  let answer;
  try {
    answer = await asked;
  } finally {
    box.removeEventListener('input', onInput);
    box.removeEventListener('change', onInput);
    box.removeEventListener('submit', onSubmit);
  }
  if (answer !== 'send' || whatIsMissing(draft)) return;
  send(draft, draft.spot ? spot : null);
}

/**
 * What the message still needs before it can be sent, in words; '' when it is ready.
 * @param {Draft} draft
 */
function whatIsMissing(draft) {
  if (!draft.kind) return 'Choose what it is about.';
  if (!draft.line && !draft.spot && !scrubText(draft.text, LIMITS.feedbackText)) {
    return 'Write a few words, or tick "Include this map spot".';
  }
  return '';
}

/**
 * POST /api/feedback.
 * @param {Draft} draft
 * @param {[number, number] | null} spot
 */
async function send(draft, spot) {
  /** @type {Record<string, unknown>} */
  const body = { kind: draft.kind, v: appVersion() };
  if (draft.line) body.line = draft.line;
  const words = scrubText(draft.text, LIMITS.feedbackText);
  if (words) body.text = words;
  if (spot) body.p = spot;
  try {
    await api('feedback', { method: 'POST', body });
    toast('Thanks. The Hamba nami team reads every message.');
  } catch (err) {
    toast(wordsFor(err), { action: { label: 'Try again', run: () => openFeedback(draft) } });
  }
}

export const feedbackActions = {
  /** the menu's "Route feedback", or a link about one route (data-line) or one kind of message (data-kind) */
  feedback(/** @type {DOMStringMap} */ d) {
    const line = d.line && lineById(d.line) ? d.line : null;
    const kind = d.kind && FEEDBACK_KINDS.includes(d.kind) ? d.kind : line ? 'wrong-route' : '';
    openFeedback({ kind, line, text: '', spot: false });
  },
};
