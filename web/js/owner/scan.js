/* "Scan a permit": one step at a time, like a form at a counter that is handed back page by page.
     permit:        1 Photo -> 2 Checklist -> 3 Route -> 4 Publish (Update when the permit has a route) -> done
     a riders' way: 1 Route -> 2 Publish -> done     (from Rider reviews, "Use this way")
   This file only moves between the steps and keeps the bar of steps at the top up to date. Each step's work is in
   its own file: photo.js, checklist.js, editor.js (route) and publish.js (update). Each step is a step in the
   browser's history too (same #scan address), so the phone's Back button goes to the step before, not out of the
   scan. Nothing of a scan is kept on the phone: a reload starts again (the owner is asked before the page reloads for
   a new version). */
import { $, reducedMotion } from '../shared/dom.js';
import { html, icon, nothing, setHTML } from '../shared/html.js';
import { say } from '../shared/announce.js';
import { openDialog } from '../shared/dialog.js';
import { parse } from '../permit.js';
import { provinceName } from '../permit-fields.js';
import { checkedCount, checklistDone, focusChecklist, prefill, resetChecklist, setRouteEnds } from './checklist.js';
import { loadRoadMap } from './data.js';
import { getDraft, openPermit, resetDraft } from './editor.js';
import { clearMessage, isBusy, setBusy, showMessage } from './feedback.js';
import { enterPhotoStep, hasWords, leavePhotoStep, photoHasWork, resetPhoto, takeWords } from './photo.js';
import { canOfferPublishing, endingOf, isPublishing, monthInWords, statusBadge, willUpdate } from './publish.js';
import { currentView, goTo, hideMapIn, onView, setFocusTarget, showMapIn } from './shell.js';

/** @typedef {'photo' | 'check' | 'route' | 'update' | 'done'} Step */
/** @typedef {import('./publish.js').Published} Published */

const HEADINGS = { photo: 'h-photo', check: 'h-check', route: 'h-route', update: 'h-update', done: 'h-done' };
/** The steps of a permit scan, in order (a riders' way has only the last two). */
const PERMIT_STEPS = /** @type {Step[]} */ (['photo', 'check', 'route', 'update']);

/**
 * What a scan step keeps in the browser's history, so Back and Forward move between the steps.
 * @typedef {{ scanStep: Step, scan: number, from?: Step }} StepEntry
 */

/** @type {Step} */
let step = 'photo';
/** @type {'permit' | 'riders'} */
let mode = 'permit';
/** The permit words the checklist was filled from: other words fill it again. */
let checkedText = null;
/** The permit words the route was made from: other words make it again. */
let routedText = null;
/** @type {() => void} */
let changed = () => {};
/** Counts scans: a new one each time the scan starts again or a riders' way comes in. */
let scanNo = 0;
/** The scan on screen finished as an update (for the bar on the done screen). */
let doneUpdated = false;

/** Which scan is on screen (publishing checks the scan it came from is still there when it is done). */
export const scanId = () => scanNo;

/** Anything typed, found or drawn that a reload would lose (nothing of a scan is kept on the phone). A scan at its
    done screen is published: nothing is lost. */
export const hasUnsavedWork = () => scanProgress().busy;

/**
 * The steps on the bar for the scan on screen. The last one of a permit scan says Publish for a new route, and Update
 * only when the permit already has one.
 * @returns {Array<[Step, string]>}
 */
function barSteps() {
  if (mode === 'riders') {
    return [
      ['route', 'Route'],
      ['update', 'Publish'],
    ];
  }
  const update = step === 'done' ? doneUpdated : willUpdate();
  return [
    ['photo', 'Photo'],
    ['check', 'Checklist'],
    ['route', 'Route'],
    ['update', update ? 'Update' : 'Publish'],
  ];
}

/** The step on screen, and how far along the scan is (for the overview). busy: there is work that is not published. */
export function scanProgress() {
  const bar = barSteps();
  const at = bar.findIndex(([name]) => name === step);
  const busy = step !== 'done' && (mode === 'riders' || step !== 'photo' || photoHasWork());
  return { busy, riders: mode === 'riders', n: at + 1, of: bar.length, label: at >= 0 ? bar[at][1] : '' };
}

/**
 * Wire up the steps. Call once, after photo, checklist, editor and publishing have started.
 * @param {{ onChange: () => void }} handlers onChange: the scan moved on or back (for the overview)
 */
export function startScan({ onChange }) {
  changed = onChange;
  $('photoNext').addEventListener('click', toChecklist);
  $('checkBack').addEventListener('click', () => stepBack('photo'));
  $('checkNext').addEventListener('click', toRoute);
  $('routeBack').addEventListener('click', () => {
    if (mode === 'riders') goTo('reviews');
    else stepBack('check');
  });
  $('routeNext').addEventListener('click', toUpdate);
  $('updateBack').addEventListener('click', () => stepBack('route'));
  $('scanRestart').addEventListener('click', confirmRestart);
  $('doneAgain').addEventListener('click', () => {
    const wasRiders = mode === 'riders';
    startAgain();
    if (wasRiders) goTo('reviews');
    else {
      show('photo');
      remember('photo', 'push');
    }
  });
  // arriving at a new scan: the view's heading; at one under way: the step on screen
  setFocusTarget('scan', () => $(step === 'photo' ? 'h-scan' : HEADINGS[step]));
  onView((view, previous) => {
    if (view === 'scan') {
      // a finished scan is not shown again: "Scan a permit" starts a new one
      if (step === 'done') startAgain();
      // Back or Forward to a step of this scan: that step (shown before the view takes focus to its heading)
      const entry = entryOf(history.state);
      const wanted = entry && entry.scan === scanNo ? showable(entry.scanStep) : step;
      if (wanted !== step) show(wanted, { focus: false });
      remember(step, 'replace');
      showMapIfRoute();
      if (step === 'photo') enterPhotoStep();
    } else if (previous === 'scan') {
      leavePhotoStep(); // the camera goes off when the owner leaves
    }
  });
  // Back and Forward between the steps (the address stays #scan; another address is a view change: shell.js)
  window.addEventListener('popstate', event => {
    if (currentView() !== 'scan' || location.hash !== '#scan') return;
    const entry = entryOf(event.state);
    if (step === 'done') {
      // a published scan is not opened again: Back starts a new one
      startAgain();
      show('photo');
    } else if (entry && entry.scan === scanNo) {
      const wanted = showable(entry.scanStep);
      if (wanted !== step) show(wanted);
    }
    // an entry of an earlier scan, or a step that cannot be shown now: it stands for the step on screen from now on
    if (!entry || entry.scan !== scanNo || entry.scanStep !== step) remember(step, 'replace');
  });
  render();
}

/* ---------- the steps in the browser's history ---------- */

/** @param {unknown} state @returns {StepEntry | null} */
function entryOf(state) {
  const entry = /** @type {Partial<StepEntry> | null} */ (state);
  return entry && typeof entry.scanStep === 'string' && typeof entry.scan === 'number'
    ? /** @type {StepEntry} */ (entry)
    : null;
}

/**
 * Keep the step on screen in the browser's history: as a new entry (a step forward), or in place of this one.
 * @param {Step} shown
 * @param {'push' | 'replace'} how
 * @param {Step} [from] the step before it (so the page's own Back button can use the browser's Back)
 */
function remember(shown, how, from) {
  if (currentView() !== 'scan' || location.hash !== '#scan') return;
  /** @type {StepEntry} */
  const entry = { scanStep: shown, scan: scanNo, ...(from ? { from } : {}) };
  if (how === 'push') history.pushState(entry, '', '#scan');
  else history.replaceState(entry, '');
}

/**
 * The step to show for a step in the history: that one when the scan can show it now, else the furthest step before
 * it that it can (a step whose work was changed meanwhile, or the done screen, is not shown again).
 * @param {Step} wanted
 * @returns {Step}
 */
function showable(wanted) {
  const order = mode === 'riders' ? /** @type {Step[]} */ (['route', 'update']) : PERMIT_STEPS;
  const can = (/** @type {Step} */ name) => {
    if (name === 'photo') return true;
    if (name === 'check') return checkedText !== null;
    if (name === 'route') return mode === 'riders' || (checklistDone() && routedText !== null);
    if (name === 'update') return canOfferPublishing() && (mode === 'riders' || checklistDone());
    return false;
  };
  const at = order.indexOf(wanted);
  for (let i = at < 0 ? order.length - 1 : at; i >= 0; i--) if (can(order[i])) return order[i];
  return order[0];
}

/**
 * The page's own Back button: the browser's Back when the step before is the entry behind this one (so the history
 * stays in step with the screen), else that step in place of this entry.
 * @param {Step} previous
 */
function stepBack(previous) {
  const entry = entryOf(history.state);
  if (entry && entry.scan === scanNo && entry.scanStep === step && entry.from === previous) {
    history.back();
    return;
  }
  show(previous);
  remember(previous, 'replace');
}

/**
 * Go on to the next step, as a new entry in the browser's history.
 * @param {Step} next
 */
function stepForward(next) {
  const from = step;
  show(next);
  remember(next, 'push', from);
}

/** Start again with nothing: a new permit. */
function startAgain() {
  scanNo += 1;
  doneUpdated = false;
  mode = 'permit';
  step = 'photo';
  checkedText = null;
  routedText = null;
  resetPhoto();
  resetChecklist();
  resetDraft();
  clearMessage($('checkMsg'));
  clearMessage($('pubMsg'));
  render();
}

/** A step's words, buttons and "why not yet" changed: show them as they are now. */
export function refreshScan() {
  renderBar();
  updateCheckNext();
  updateRouteNext();
  showRestart();
  changed();
}

/** "Start again" is there while a scan has work that is not published, and never while a route is being sent. */
function showRestart() {
  $('scanRestart').hidden = !scanProgress().busy || isPublishing();
}

/** "Start again": put this scan away (after asking) and start a new one at step 1. */
async function confirmRestart() {
  if (isPublishing()) return;
  const answer = await openDialog({
    title: 'Start a new scan?',
    body: html`<p>The photo, the checklist and the route of this scan are put away. Nothing has been published.</p>`,
    buttons: [
      { label: 'Keep this scan', value: 'keep' },
      { label: 'Start again', value: 'restart', primary: true },
    ],
  });
  if (answer !== 'restart' || isPublishing()) return;
  startAgain();
  show('photo');
  remember('photo', 'push');
  $('h-scan').focus();
}

/**
 * Show a step, and take keyboard and screen-reader users to its heading.
 * @param {Step} next
 * @param {{ focus?: boolean }} [options]
 */
function show(next, { focus = true } = {}) {
  if (step === 'photo' && next !== 'photo') leavePhotoStep();
  step = next;
  render();
  if (next === 'photo') enterPhotoStep();
  if (currentView() !== 'scan' || !focus) return;
  window.scrollTo({ top: 0, behavior: reducedMotion() ? 'auto' : 'smooth' });
  $(HEADINGS[next]).focus({ preventScroll: true });
  const bar = barSteps();
  const at = bar.findIndex(([name]) => name === next);
  if (at >= 0) say(`Step ${at + 1} of ${bar.length}: ${bar[at][1]}.`);
}

function render() {
  for (const name of /** @type {Step[]} */ (['photo', 'check', 'route', 'update', 'done'])) {
    $(`step-${name}`).hidden = name !== step;
  }
  const riders = mode === 'riders';
  $('v-scan').dataset.step = step; // the route step is wider on big screens (owner.css)
  $('scanEyebrow').textContent = riders ? 'A way riders rode' : 'Taxi permit';
  $('h-scan').textContent = riders ? 'Publish a riders’ way' : 'Scan a permit';
  $('routeBackText').textContent = riders ? 'Rider reviews' : 'Checklist';
  renderBar();
  showMapIfRoute();
  updateCheckNext();
  updateRouteNext();
  showRestart();
  changed();
}

/** The map is shown only on the route step (and in the views that show routes). */
function showMapIfRoute() {
  if (step === 'route') showMapIn('route');
  else hideMapIn('route');
}

/** The bar of steps: done ones ticked, the one on screen marked, the rest waiting. */
function renderBar() {
  const bar = barSteps();
  // the route step's button says where it goes: "Next: publish", or "Next: update" for a permit that has a route
  $('routeNextText').textContent = `Next: ${bar[bar.length - 1][1].toLowerCase()}`;
  const at = step === 'done' ? bar.length : bar.findIndex(([name]) => name === step);
  setHTML(
    $('stepper'),
    html`${bar.map(([, label], i) => {
      const state = i < at ? 'done' : i === at ? 'current' : 'todo';
      return html`<li class="seg" data-state="${state}" ${state === 'current' ? html`aria-current="step"` : nothing}>
        <span class="seg-bar" aria-hidden="true"></span>
        <span class="seg-label"
          ><span class="seg-n num" aria-hidden="true">${state === 'done' ? icon('check') : String(i + 1)}</span
          ><span class="seg-word">${label}</span
          ><span class="sr-only">${state === 'done' ? ', done' : state === 'current' ? ', this step' : ''}</span></span
        >
      </li>`;
    })}`,
  );
}

/* ---------- 1 Photo -> 2 Checklist ---------- */

function toChecklist() {
  if (!hasWords()) {
    showMessage($('readMsg'), 'Take a photo of the permit, or type its words, first.', 'bad');
    $('textBox').hidden = false;
    $('text').focus();
    return;
  }
  clearMessage($('readMsg'));
  const { text, fields, sources } = takeWords();
  if (text.trim().length < 5) {
    showMessage($('readMsg'), 'Type the words on the permit first: at least the route and its roads.', 'bad');
    $('text').focus();
    return;
  }
  // other words than last time: the checklist starts again from them (the same words keep what was checked)
  if (text !== checkedText) {
    prefill(fields, sources);
    setRouteEnds(parse(text).routes[0] ?? { from: '', to: '' });
    checkedText = text;
  }
  show('check', { focus: false });
  remember('check', 'push', 'photo');
  if (currentView() === 'scan') {
    window.scrollTo({ top: 0 });
    focusChecklist();
    say(`Step 2 of 4: Checklist. ${checkedCount()} of 3 checked.`);
  }
}

/* ---------- 2 Checklist -> 3 Route ---------- */

function updateCheckNext() {
  const left = 3 - checkedCount();
  const button = $('checkNext');
  if (left) button.setAttribute('aria-disabled', 'true');
  else button.removeAttribute('aria-disabled');
  $('checkWhy').textContent = left
    ? `Check all three against the permit to go on: ${left} still to check.`
    : 'All three checked.';
  $('checkWhy').classList.remove('bad');
}

async function toRoute() {
  const button = $('checkNext');
  const message = $('checkMsg');
  if (!checklistDone()) {
    $('checkWhy').classList.add('bad');
    say($('checkWhy').textContent, { urgent: true });
    focusChecklist();
    return;
  }
  if (isBusy(button)) return;
  const text = checkedText ?? '';
  // the same words as the route on screen: keep the owner's roads and drawing
  if (text !== routedText || !getDraft().source) {
    setBusy(button, true);
    showMessage(message, 'Looking for the roads…');
    try {
      const roads = await loadRoadMap().catch(() => null);
      if (!roads) {
        showMessage(message, 'Could not load the road map. Check the connection and try again.', 'bad');
        return;
      }
      await openPermit(parse(text), roads);
      routedText = text;
      clearMessage(message);
    } finally {
      setBusy(button, false);
      updateCheckNext();
    }
  }
  stepForward('route');
}

/* ---------- 3 Route -> 4 Update ---------- */

function updateRouteNext() {
  const ready = canOfferPublishing();
  const button = $('routeNext');
  if (ready) button.removeAttribute('aria-disabled');
  else button.setAttribute('aria-disabled', 'true');
  $('routeWhy').textContent = ready ? '' : 'Draw the route on the map first, then go on.';
  $('routeWhy').classList.remove('bad');
}

function toUpdate() {
  if (!canOfferPublishing()) {
    $('routeWhy').classList.add('bad');
    say($('routeWhy').textContent, { urgent: true });
    $('drawBtn').focus();
    return;
  }
  stepForward('update');
}

/* ---------- a riders' way ---------- */

/** "Use this way" put a riders' way in the route step: the scan shows it, as a two-step flow. The permit scan that
    was open is put away (the owner was asked first: reviews.js). */
export function riderWayOpened() {
  scanNo += 1;
  doneUpdated = false;
  checkedText = null;
  routedText = null;
  resetPhoto();
  resetChecklist();
  mode = 'riders';
  step = 'route';
  render();
  if (currentView() !== 'scan') goTo('scan');
  else remember('route', 'push');
}

/** "Stop using this way": back to a new permit scan, and back to Rider reviews. */
export function riderWayClosed() {
  startAgain();
  goTo('reviews');
}

/* ---------- done ---------- */

/**
 * The route is live: say so, with what riders will see.
 * @param {Published} result
 */
export function showDone(result) {
  const riders = result.kind === 'riders';
  const list = result.checklist;
  const region = list ? [provinceName(list.region.province), list.region.area].filter(Boolean).join(' · ') : '';
  const ending = endingOf(list);
  const valid = monthInWords(result.validUntil);
  $('h-done').textContent = result.updated ? 'Route updated' : 'Route published';
  $('doneLede').textContent = result.updated
    ? 'It takes the place of the old route. Riders get it the next time they open Hamba nami.'
    : 'Riders get it the next time they open Hamba nami.';
  const fact = (/** @type {string} */ id, /** @type {string} */ text) => html`<li>${icon(id)}<span>${text}</span></li>`;
  setHTML(
    $('doneCard'),
    html`<div class="rc-top">${statusBadge(riders ? 'confirmed' : 'verified')}</div>
      <h3 class="rc-name">${result.name}</h3>
      <ul class="facts">
        ${list ? fact('users', list.association) : nothing} ${region ? fact('pin', region) : nothing}
        ${ending ? fact('hash', `Permit ending ${ending}`) : nothing}
        ${valid ? fact('calendar', `Valid until ${valid}`) : nothing}
        ${fact('road', result.directions === 2 ? 'Both directions' : 'One direction')}
      </ul>`,
  );
  $('doneWarn').hidden = !result.warning;
  $('doneWarn').textContent = result.warning;
  $('doneAgainText').textContent = riders ? 'Back to rider reviews' : 'Scan another permit';
  doneUpdated = result.updated;
  stepForward('done');
  // the tick draws itself once (a still tick when the phone asks for less motion: owner.css)
  const tick = $('step-done').querySelector('.done-tick');
  tick.classList.remove('is-drawn');
  requestAnimationFrame(() => tick.classList.add('is-drawn'));
}
