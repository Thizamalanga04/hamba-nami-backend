/* Step 2 of "Scan a permit": the owner's three-step checklist, like a clerk ticking a form against the original:
     1 Permit number   2 Region (province, and the area if the permit names one)   3 Taxi association.
   Each is filled in from the photo where it could be read (permit-fields.js), tagged honestly with where it came
   from ("Read from the photo", "Read from the text box", "Guessed from a place on the route: check it", or "Not
   found"; "Typed by you" as soon as the owner changes the box), and the owner confirms it with "Matches the
   permit". The steps open one after the other; a confirmed step folds into one line with a tick and "Change".
   Once the permit number is confirmed the server is asked whether this permit already has a published route
   (POST /api/owner/permit-match): publishing then updates that route instead of adding a second one. A page without
   owner access yet asks as soon as it gets it, and publishing makes sure it was asked.
   The permit number lives only in this page's memory and in the one request that publishes the route: never in the
   phone's storage, a web address or a log. */
import { $ } from '../shared/dom.js';
import { html, setHTML } from '../shared/html.js';
import { say } from '../shared/announce.js';
import { FetchError } from '../shared/fetch.js';
import {
  PROVINCES,
  checkArea,
  checkAssociation,
  checkPermitNumber,
  looksLikeAssociation,
  normalisePermitNumber,
  provinceName,
} from '../permit-fields.js';
import { keyOf, placeQuery } from '../permit.js';
import { explainError, hasAccess, matchPermit } from './api.js';
import { clearMessage, showMessage } from './feedback.js';

/** @typedef {import('../permit-fields.js').PermitFields} PermitFields */
/** @typedef {import('../permit.js').PermitChecklist} PermitChecklist */
/** @typedef {'number' | 'region' | 'association'} Step */
/** @typedef {{ id: string, name: string, toward: string }} MatchedLine */

/**
 * Where each suggestion came from, for the tags: the photo's own words, or the words in the box (typed, or fixed by
 * the owner). regionHow: the region was read from a label such as PROVINCE: ('label'), guessed from a place the route
 * passes ('place'), or not found ('none').
 * @typedef {object} FieldSources
 * @property {'photo' | 'words'} number
 * @property {'photo' | 'words'} region
 * @property {'photo' | 'words'} association
 * @property {'label' | 'place' | 'none'} regionHow
 */

const STEPS = /** @type {Step[]} */ (['number', 'region', 'association']);
const TITLES = { number: 'Permit number', region: 'Region', association: 'Taxi association' };

/**
 * Each step: confirmed by the owner; found in the permit's words; typed: the owner changed the box since it was
 * filled in, so the value is their own, not read or guessed.
 * @type {Record<Step, { confirmed: boolean, found: boolean, typed: boolean }>}
 */
const state = {
  number: { confirmed: false, found: false, typed: false },
  region: { confirmed: false, found: false, typed: false },
  association: { confirmed: false, found: false, typed: false },
};
/** @type {FieldSources} */
let sources = { number: 'words', region: 'words', association: 'words', regionHow: 'none' };
/** @type {MatchedLine[]} published routes made from this permit before */
let matched = [];
/** Counts the questions to the server, so a slow answer about an earlier number is ignored. */
let asked = 0;
/** The confirmed number the server answered for (with owner access): '' until it has. */
let answered = '';
/** @type {Promise<void> | null} the question to the server on its way, if any */
let asking = null;
/** Where the permit's route goes, as written ("DURBAN CBD RANK"): of a permit's two published routes, the one going
    the same way is named in the note. */
let routeEnds = { from: '', to: '' };
/** @type {{ onChange: () => void, onMatch: (lines: MatchedLine[]) => void }} */
let events;

/** A form field by id (the type note lets the type checker know it has a .value). */
const field = (/** @type {string} */ id) => /** @type {HTMLInputElement} */ ($(id));

/**
 * Wire up the checklist. Call once when the page starts.
 * @param {{ onChange: () => void, onMatch: (lines: MatchedLine[]) => void }} handlers
 *   onChange: a step was confirmed or opened again; onMatch: the routes this permit already has (none: [])
 */
export function startChecklist(handlers) {
  events = handlers;
  setHTML($('province'), html`${PROVINCES.map(p => html`<option value="${p.code}">${p.name}</option>`)}`);
  for (const step of STEPS) {
    $(`${step}Ok`).addEventListener('click', () => confirm(step));
    // the owner changed a box: its tag says so at once
    for (const box of $(`ck-${step}`).querySelectorAll('input, select')) {
      box.addEventListener(box.tagName === 'SELECT' ? 'change' : 'input', () => {
        if (state[step].typed) return;
        state[step].typed = true;
        render();
      });
    }
    // Enter in a box means "Matches the permit"
    for (const input of $(`ck-${step}`).querySelectorAll('input')) {
      input.addEventListener('keydown', event => {
        if (
          /** @type {KeyboardEvent} */ (event).key === 'Enter' &&
          !(/** @type {KeyboardEvent} */ (event).isComposing)
        ) {
          event.preventDefault();
          confirm(step);
        }
      });
    }
  }
  for (const button of $('step-check').querySelectorAll('[data-change]')) {
    button.addEventListener('click', () =>
      reopen(/** @type {Step} */ (/** @type {HTMLElement} */ (button).dataset.change)),
    );
  }
  render();
}

/**
 * Fill the checklist from the photo's text (or the words typed): every step is to be checked again.
 * @param {PermitFields} fields
 * @param {FieldSources} [from] where each one came from (the words in the box when not said)
 */
export function prefill(fields, from) {
  field('permitNo').value = fields.number;
  field('province').value = fields.region.province;
  field('area').value = fields.region.area;
  field('association').value = fields.association;
  state.number = { confirmed: false, found: fields.found.number, typed: false };
  state.region = { confirmed: false, found: fields.found.region, typed: false };
  state.association = { confirmed: false, found: fields.found.association, typed: false };
  sources = from ?? {
    number: 'words',
    region: 'words',
    association: 'words',
    regionHow: fields.found.region ? 'label' : 'none',
  };
  for (const step of STEPS) clearMessage($(`${step}Msg`));
  answered = '';
  asked += 1; // an answer still on its way is about the permit before
  setMatch([]);
  render();
}

/**
 * Where the permit's route starts and ends, as written (step 1 reads it): the match note names the published route
 * going the same way.
 * @param {{ from: string, to: string }} ends
 */
export function setRouteEnds(ends) {
  routeEnds = { from: ends.from || '', to: ends.to || '' };
}

/** Start again, empty (a new permit). */
export function resetChecklist() {
  prefill({
    number: '',
    region: { province: 'KZN', area: '' },
    association: '',
    found: { number: false, region: false, association: false },
  });
}

/** How many of the three are confirmed. */
export const checkedCount = () => STEPS.filter(step => state[step].confirmed).length;

/** Are all three confirmed? */
export const checklistDone = () => checkedCount() === STEPS.length;

/** The routes this permit already has (from the server), or [] */
export const matchedLines = () => matched;

/**
 * What the owner confirmed, for publishing; null until all three are confirmed.
 * @returns {PermitChecklist | null}
 */
export function checklistValues() {
  if (!checklistDone()) return null;
  return {
    number: normalisePermitNumber(field('permitNo').value),
    region: {
      province: field('province').value,
      area: checkArea(field('area').value).ok ? field('area').value.trim() : '',
    },
    association: field('association').value.replace(/\s+/g, ' ').trim(),
    confirmed: { number: true, region: true, association: true },
  };
}

/**
 * The associations already on published routes, offered while typing (same spelling for the same association).
 * @param {string[]} names
 */
export function setKnownAssociations(names) {
  const unique = [...new Set(names.map(name => name.trim()).filter(Boolean))].sort();
  setHTML($('associationList'), html`${unique.map(name => html`<option value="${name}"></option>`)}`);
}

/** Put keyboard focus on the first step still to check, or on Next when all are checked. */
export function focusChecklist() {
  const open = STEPS.find(step => !state[step].confirmed);
  if (open) focusStep(open);
  else $('checkNext').focus();
}

/** @param {Step} step */
function focusStep(step) {
  const first = /** @type {HTMLElement | null} */ ($(`ck-${step}`).querySelector('.ck-body input, .ck-body select'));
  (first ?? $(`h-ck-${step}`)).focus();
}

/**
 * "Matches the permit": check the value, fold the step, and open the next.
 * @param {Step} step
 */
function confirm(step) {
  const message = $(`${step}Msg`);
  /** @type {{ ok: true, value: string } | { ok: false, problem: string }} */
  let checked;
  /** @type {HTMLElement} */
  let fix;
  if (step === 'number') {
    checked = checkPermitNumber(field('permitNo').value);
    fix = field('permitNo');
    if (checked.ok) field('permitNo').value = checked.value;
  } else if (step === 'region') {
    const code = field('province').value;
    checked = PROVINCES.some(p => p.code === code)
      ? checkArea(field('area').value)
      : { ok: false, problem: 'Choose the province.' };
    fix = PROVINCES.some(p => p.code === code) ? field('area') : field('province');
    if (checked.ok) field('area').value = checked.value;
  } else {
    checked = checkAssociation(field('association').value);
    fix = field('association');
    // an organisation, never a person: the association is kept with the route, and riders may see it
    if (checked.ok && !looksLikeAssociation(checked.value)) {
      checked = {
        ok: false,
        problem:
          'That looks like a person’s name. Type the association’s name as the permit says it (it says Association, Taxi or Forum).',
      };
    }
    if (checked.ok) field('association').value = checked.value;
  }
  if ('problem' in checked) {
    showMessage(message, checked.problem, 'bad');
    fix.focus();
    return;
  }
  clearMessage(message);
  state[step].confirmed = true;
  render();
  say(`${TITLES[step]} checked. ${checkedCount()} of 3.`);
  if (step === 'number') askForMatch(field('permitNo').value);
  focusChecklist();
  events.onChange();
}

/**
 * "Change": open a confirmed step again.
 * @param {Step} step
 */
function reopen(step) {
  state[step].confirmed = false;
  if (step === 'number') {
    answered = '';
    asked += 1;
    setMatch([]);
  }
  render();
  focusStep(step);
  events.onChange();
}

/** Show each step as it is: confirmed (folded, with a tick), open, or waiting for the step before. */
function render() {
  let earlierOpen = false;
  for (const step of STEPS) {
    const item = $(`ck-${step}`);
    const { confirmed, found } = state[step];
    item.dataset.state = confirmed ? 'done' : earlierOpen ? 'locked' : 'open';
    if (!confirmed) earlierOpen = true;
    const tag = $(`${step}Tag`);
    const said = tagFor(step, found, state[step].typed);
    tag.textContent = said.text;
    tag.classList.toggle('is-found', said.read);
    tag.classList.toggle('is-typed', state[step].typed);
  }
  // no association on the permit: where to find it out
  $('associationNone').hidden = state.association.found;
  $('numberValue').textContent = normalisePermitNumber(field('permitNo').value);
  const area = field('area').value.trim();
  $('regionValue').textContent = [provinceName(field('province').value), area].filter(Boolean).join(' · ');
  $('associationValue').textContent = field('association').value.trim();
  $('checkDone').textContent = String(checkedCount());
  $('checkCount').classList.toggle('is-done', checklistDone());
}

/**
 * What a step's tag says: where its value came from, honestly ("Read from the photo" only for what the photo itself
 * said under a label; "Typed by you" once the owner changed the box).
 * @param {Step} step
 * @param {boolean} found
 * @param {boolean} typed
 * @returns {{ text: string, read: boolean }} read: it was read, not guessed or missing
 */
function tagFor(step, found, typed) {
  if (typed) return { text: 'Typed by you', read: false };
  const from = sources[step] === 'photo' ? 'Read from the photo' : 'Read from the text box';
  if (step === 'region') {
    const how = found ? sources.regionHow : 'none';
    if (how === 'label') return { text: from, read: true };
    if (how === 'place') return { text: 'Guessed from a place on the route: check it', read: false };
    return { text: 'Not found: choose it', read: false };
  }
  return found ? { text: from, read: true } : { text: 'Not found: type it from the permit', read: false };
}

/**
 * Ask the server whether this permit already has a published route. Quiet when it cannot say: an older server, the
 * local test server, or a page without owner access yet (it asks again once the page has it: matchAgain).
 * @param {string} number
 * @returns {Promise<void>}
 */
function askForMatch(number) {
  const mine = ++asked;
  setMatch([]);
  if (!hasAccess()) return Promise.resolve();
  const question = (async () => {
    try {
      const lines = await matchPermit(number);
      if (mine !== asked || !state.number.confirmed) return;
      answered = number;
      setMatch(lines);
    } catch (error) {
      if (mine !== asked) return;
      const note = $('matchNote');
      note.textContent = `Could not check whether this permit already has a route. ${explainError(error)}`;
      note.classList.remove('match');
      note.hidden = false;
      if (!(error instanceof FetchError)) throw error;
    }
  })();
  const tracked = question.finally(() => {
    if (asking === tracked) asking = null;
  });
  asking = tracked;
  return question;
}

/**
 * The page got owner access: ask about a permit number confirmed while it had none (nothing else would ask again).
 */
export function matchAgain() {
  const number = field('permitNo').value;
  if (state.number.confirmed && answered !== number && hasAccess()) askForMatch(number).catch(() => {});
}

/**
 * Publishing: make sure the server was asked about the confirmed number while the page had owner access, so a
 * permit that already has a route updates it. Resolves once the answer is in (at once when it is already).
 * @returns {Promise<void>}
 */
export function ensureMatch() {
  const number = field('permitNo').value;
  if (!state.number.confirmed || !hasAccess() || answered === number) return Promise.resolve();
  if (asking) return asking.catch(() => {});
  return askForMatch(number).catch(() => {});
}

/**
 * Of a permit's published routes, the one going the same way as this permit's route: the one heading toward the
 * route's end, or else one not heading back to its start; the first when the names say nothing.
 * @template {{ toward: string }} T
 * @param {T[]} lines
 * @param {{ from: string, to: string }} ends
 * @returns {T | null}
 */
export function sameWayLine(lines, ends) {
  return (
    lines.find(line => namesPlace(line.toward, ends.to)) ??
    lines.find(line => ends.from && !namesPlace(line.toward, ends.from)) ??
    lines[0] ??
    null
  );
}

/**
 * Do these two words name the same place? "Durban CBD (Warwick ranks)" and "DURBAN CBD RANK" do; "Montclair" and
 * "Montclair Taxi Rank" do.
 * @param {string} a
 * @param {string} b
 */
export function namesPlace(a, b) {
  const [ka, kb] = [a, b].map(s => keyOf(placeQuery(s)));
  if (!ka || !kb) return false;
  return ka === kb || ka.startsWith(`${kb} `) || kb.startsWith(`${ka} `);
}

/** @param {MatchedLine[]} lines */
function setMatch(lines) {
  matched = lines;
  const note = $('matchNote');
  note.classList.add('match');
  if (lines.length) {
    const same = sameWayLine(lines, routeEnds) ?? lines[0];
    note.textContent = `This permit already has a route: ${same.name}. Publishing updates it.`;
    note.hidden = false;
    // it comes after focus moved on to the next step: say it
    say(note.textContent);
  } else {
    note.textContent = '';
    note.hidden = true;
  }
  events?.onMatch(lines);
}
