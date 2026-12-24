/* Step 4: what the route rests on, and whether it may be published yet.
     - From a permit: the permit checks (permit-check.js) as a checklist, each with an icon and words, and the owner's
       tick "I have seen the original permit, not only a photo of it". Riders see the route as FROM A TAXI PERMIT.
     - A way riders suggested: no permit checks, but the owner ticks "I checked this way on the map". Riders see it as
       CONFIRMED BY RIDERS.
   Like a pilot's checklist before take-off: Publish stays blocked (and says why) while a check fails or the tick is
   missing. The tick is the owner's own word; the checks only look at the photo's words and the map. */
import { $ } from '../shared/dom.js';
import { html, icon, setHTML } from '../shared/html.js';
import { HONEST_NOTE, checkPermit, serverChecks } from '../permit-check.js';
import { andList, roadsNotDriven } from './editor.js';

/** @typedef {import('./editor.js').Draft} Draft */
/** @typedef {import('../permit-check.js').PermitCheck} PermitCheck */
/** @typedef {import('../permit.js').LineEvidence} LineEvidence */

/** How each state of a check looks: an icon with its own shape (not only its colour) and a word. */
const LOOK = {
  pass: { icon: 'check', says: 'OK' },
  warn: { icon: 'warn', says: 'Look again' },
  fail: { icon: 'cross', says: 'Stops publishing' },
};

/** @type {'permit' | 'riders'} */
let mode = 'permit';
/** @type {ReturnType<typeof checkPermit> | null} the checks of the route on offer (permit routes) */
let result = null;
/** The text of the permit on offer (kept to know when the permit changes). */
let currentText = '';
/** The permit text the "seen the original" tick was given for: a different permit needs the tick again. */
let tickedFor = '';

/** @param {string} id */
const box = id => /** @type {HTMLInputElement} */ ($(id));

/**
 * Wire up the ticks. Call once when the page starts.
 * @param {() => void} onChange a tick changed: Publish may be allowed or blocked now
 */
export function startEvidence(onChange) {
  $('checksNote').textContent = HONEST_NOTE;
  box('seen').addEventListener('change', () => {
    tickedFor = box('seen').checked && result ? currentText : '';
    onChange();
  });
  box('mapChecked').addEventListener('change', onChange);
}

/**
 * A route was drawn and offered for publishing: check it, and show the part of step 4 that fits where it comes from.
 * @param {Draft} draft
 */
export function prepareEvidence(draft) {
  const source = draft.source;
  mode = source?.kind === 'riders' ? 'riders' : 'permit';
  $('permitChecks').hidden = mode !== 'permit';
  $('riderChecks').hidden = mode !== 'riders';
  // every way riders suggest is checked on the map again once it is drawn
  box('mapChecked').checked = false;
  if (source?.kind === 'permit') {
    currentText = source.text;
    result = withRoadsDriven(
      checkPermit({ text: source.text, parsed: source.route, drawn: draft, now: new Date() }),
      roadsNotDriven(draft),
    );
    // the tick is about the permit, not the drawing: it stays while the same permit is redrawn
    box('seen').checked = tickedFor === currentText;
    setHTML($('checks'), html`${result.checks.map(checkRow)}`);
  } else {
    result = null;
  }
  setHTML(
    $('statusNote'),
    mode === 'permit'
      ? html`Riders see this route marked <span class="tag permit">FROM A TAXI PERMIT</span>.`
      : html`Riders see this route marked <span class="tag riders">CONFIRMED BY RIDERS</span>.`,
  );
}

/**
 * "Its route is on the map" counts the permit's roads the map knows, not the ones the drawn line runs along. A listed
 * road the line does not use (the road list says 0.0 km) means the order or the road is wrong: Look again, naming the
 * road, never OK. A check that already stops publishing stays as it is.
 * @param {ReturnType<typeof checkPermit>} checked
 * @param {{ route: string[], back: string[] }} unused the listed roads the route, and the way back, do not use
 * @returns {ReturnType<typeof checkPermit>}
 */
function withRoadsDriven(checked, unused) {
  if (!unused.route.length && !unused.back.length) return checked;
  const said = [
    unused.route.length ? `The drawn route does not use ${andList(unused.route)}.` : '',
    unused.back.length ? `The way back does not use ${andList(unused.back)}.` : '',
  ].filter(Boolean);
  const several = unused.route.length + unused.back.length > 1;
  const fix = `Check the order of the roads in step 3, or remove ${several ? 'them' : 'it'}.`;
  const checks = checked.checks.map(check =>
    check.id === 'route' && check.state !== 'fail'
      ? { ...check, state: /** @type {const} */ ('warn'), detail: [...said, fix].join(' ') }
      : check,
  );
  return { ...checked, checks };
}

/** @param {PermitCheck} check */
function checkRow(check) {
  const look = LOOK[check.state];
  return html`<li class="check ${check.state}">
    ${icon(look.icon, 'check-icon')}
    <span class="check-text">
      <span class="check-label">${check.label} <span class="check-state">${look.says}</span></span>
      <small>${check.detail}</small>
    </span>
  </li>`;
}

/**
 * Why Publish is blocked, or null when it is not.
 * @returns {{ reason: string, fix: HTMLElement } | null} fix: where to take the owner to put it right
 */
export function whyBlocked() {
  if (mode === 'riders') {
    return box('mapChecked').checked
      ? null
      : { reason: 'Tick that you checked this way on the map first.', fix: box('mapChecked') };
  }
  const failed = result?.checks.find(check => check.state === 'fail');
  if (!result || failed) {
    return { reason: `Cannot publish yet. ${failed ? failed.detail : 'Draw the route first.'}`, fix: $('h-checks') };
  }
  return box('seen').checked
    ? null
    : { reason: 'Tick that you have seen the original permit, not only a photo of it.', fix: box('seen') };
}

/**
 * What the route rests on, for publishing. Only asked for when whyBlocked() is null.
 * @returns {LineEvidence}
 */
export function evidence() {
  if (mode === 'riders') return { kind: 'riders' };
  return { kind: 'permit', checks: serverChecks(result.checks), seen: true, validUntil: result.validUntil };
}
