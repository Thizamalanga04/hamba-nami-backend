/* Step 4 and the list of published routes. Publishing turns the drawn route into taxi lines (one for each direction),
   in the same shape as the estimated lines in data/network.json, and sends them to the server. Riders' phones pick
   them up the next time the app opens. Only the route shape, road names and what it rests on (the permit checks, or
   "riders' way") are sent: never the permit text. A way riders suggested is published in one direction only (the
   one they rode), in place of the line they voted on. */
import { $, delegate, download } from '../shared/dom.js';
import { html, setHTML } from '../shared/html.js';
import { openDialog } from '../shared/dialog.js';
import { FetchError } from '../shared/fetch.js';
import { toast } from '../shared/toast.js';
import { say } from '../shared/announce.js';
import { dist, isPlaceholderName, keyOf, nearestStop, routeHashOf, toLine } from '../permit.js';
import { explainError, hasAccess, isNotLiveSite, listPublished, publishLine, takeDown } from './api.js';
import { isOnMap, loadNetwork } from './data.js';
import { evidence, prepareEvidence, startEvidence, whyBlocked } from './evidence.js';
import { clearMessage, formatKm, showMessage } from './feedback.js';

/** @typedef {import('./data.js').Network} Network */
/** @typedef {import('./data.js').Line} Line */
/** @typedef {import('./data.js').Place} Place */
/** @typedef {import('./editor.js').Draft} Draft */
/** @typedef {import('../permit.js').LineEvidence} LineEvidence */
/** @typedef {import('../permit.js').PublishLine} PublishLine */

/**
 * What the published list tells the rest of the page.
 * @typedef {object} PublishEvents
 * @property {() => void} onChange the published routes, or the one shown, changed
 * @property {(points: number[][]) => void} fit show these points on the map
 */

/** A drawn start or end this close (metres) to a known stop is published as that stop. */
const STOP_NEAR = 400;
/** For the "It replaces" guess: a little wider, because the owner can change it. */
const STOP_GUESS_NEAR = 600;

/** @type {Line[]} */
let published = [];
/** @type {string | null} the published route picked with Show */
let shownId = null;
/** @type {Draft | null} the drawn route waiting to be published */
let drawn = null;
/** Counts the routes offered for publishing, so a late answer for an earlier one is ignored. */
let offered = 0;
/** The owner typed "Name riders see" themselves: it no longer follows the two place names. */
let nameTyped = false;
/** The owner picked "It replaces" themselves: the guess must not change it. */
let replacesPicked = false;
/** "It replaces" was guessed for the route on offer (false while the estimated lines could not be loaded). */
let replacesGuessed = false;
/** @type {Promise<void> | null} the publish being sent, if any */
let sending = null;
/** The Publish button is waiting for the server (set while publish() runs, before `sending` is). */
let busy = false;
/** @type {PublishEvents} */
let events;

/** A form field by id (the type note lets the type checker know it has a .value). */
const field = (/** @type {string} */ id) => /** @type {HTMLInputElement} */ ($(id));

/** What the map needs from here. */
export const publishedView = () => ({ published, shownId });

/** Is a route being sent to the server right now? */
export const isPublishing = () => sending !== null;

/** Resolves once no route is being sent to the server (at once when none is). */
export const whenNotPublishing = () =>
  sending ? sending.then(whenNotPublishing, whenNotPublishing) : Promise.resolve();

/**
 * Wire up step 4 and the published list. Call once when the page starts.
 * @param {PublishEvents} handlers
 */
export function startPublishing(handlers) {
  events = handlers;
  estimatedNetwork(); // fills "It replaces" as soon as the estimated lines are here
  field('startName').addEventListener('input', followNames);
  field('endName').addEventListener('input', followNames);
  field('name').addEventListener('input', () => {
    nameTyped = true;
  });
  field('replaces').addEventListener('change', () => {
    replacesPicked = true;
  });
  startEvidence(updatePublishButton);
  $('pubBtn').addEventListener('click', () => {
    if (sending || busy) return;
    sending = publish().finally(() => {
      sending = null;
    });
  });
  $('dl').addEventListener('click', downloadCopy);
  delegate($('live'), 'click', {
    show: data => showPublished(data.id),
    'take-down': data => confirmTakeDown(data.id),
  });
  refreshPublished();
}

/* ---------- step 4 ---------- */

/**
 * The estimated lines and their stops (data/network.json), asked for each time they are needed: once loaded the
 * same answer comes back at once, and a phone that had no signal when the page opened gets them on a later try.
 * @returns {Promise<Network | null>} null when they cannot be loaded right now
 */
async function estimatedNetwork() {
  const network = await loadNetwork().catch(() => null);
  if (network) fillReplaces(network);
  return network;
}

/** @param {Network} network */
function fillReplaces(network) {
  // setHTML leaves the list alone when it is already filled, so the owner's choice stays
  setHTML(
    $('replaces'),
    html`<option value="">Nothing: add it as a new route</option>
      ${network.lines.map(line => html`<option value="${line.id}">${line.name} (estimated)</option>`)}`,
  );
}

/** @param {Place | null} end @returns {string} its name, or '' while it has no name riders could know */
const signName = end => (end && !isPlaceholderName(end.name) ? end.name : '');

/**
 * A route was drawn: show step 4, with the place names riders see, a name and a guess of the estimated route it
 * replaces.
 * @param {Draft} draft
 */
export function offerPublishing(draft) {
  drawn = draft;
  const offer = ++offered;
  nameTyped = false;
  replacesPicked = false;
  replacesGuessed = false;
  field('startName').value = signName(draft.from);
  field('endName').value = signName(draft.to);
  followNames();
  field('replaces').value = '';
  clearMessage($('pubMsg'));
  prepareEvidence(draft);
  showReplaces(draft);
  $('s-publish').hidden = false;
  updatePublishButton();
  if (draft.source?.kind === 'riders') return; // it replaces the line riders voted on: nothing to guess
  estimatedNetwork().then(network => {
    if (offer !== offered || !network) return;
    guessReplaces(draft, network);
  });
}

/**
 * "It replaces": a list to choose from for a permit route; for a riders' way, the line riders voted on, in words.
 * @param {Draft} draft
 */
function showReplaces(draft) {
  const source = draft.source;
  const riders = source?.kind === 'riders';
  $('replacesField').hidden = riders;
  $('replacesFixed').hidden = !riders;
  if (!riders) return;
  $('replacesFixed').textContent = source.published
    ? `It replaces the published route ${source.line.name}, which is taken down once this is live.`
    : `It replaces the estimated route ${source.line.name}.`;
}

/**
 * Publish is blocked (with the reason said next to it) while a permit check fails or the owner's tick is missing,
 * and busy while a route is being sent. aria-disabled, not disabled: the button keeps keyboard focus and still
 * answers a press, by saying why and taking the owner to what needs doing.
 */
function updatePublishButton() {
  const button = $('pubBtn');
  const why = $('pubWhy');
  const blocked = drawn ? whyBlocked() : null;
  why.textContent = blocked ? blocked.reason : '';
  why.classList.remove('bad');
  button.toggleAttribute('data-blocked', !!blocked);
  if (blocked || busy) button.setAttribute('aria-disabled', 'true');
  else button.removeAttribute('aria-disabled');
}

/** The drawn route changed: it has to be drawn again before it can be published. */
export function withdrawPublishing() {
  drawn = null;
  offered += 1;
  $('s-publish').hidden = true;
}

/**
 * An end chosen on the map got a place name after step 4 opened: use it, unless the owner typed one already.
 * @param {'from' | 'to'} which
 * @param {string} name
 */
export function endNamed(which, name) {
  if (!drawn) return;
  const input = field(which === 'from' ? 'startName' : 'endName');
  if (input.value.trim()) return;
  input.value = name;
  followNames();
}

/** "Name riders see" follows the two place names until the owner types a name of their own. */
function followNames() {
  if (nameTyped) return;
  const start = field('startName').value.trim();
  const end = field('endName').value.trim();
  field('name').value = start && end ? `${start} → ${end}` : '';
}

/**
 * Choose the estimated line between the same two stops in "It replaces", if there is one and the owner has not
 * chosen already.
 * @param {Draft} draft
 * @param {Network} network
 */
function guessReplaces(draft, network) {
  replacesGuessed = true;
  if (replacesPicked) return;
  const from = nearestStop(draft.from.p, network.stops, STOP_GUESS_NEAR);
  const to = nearestStop(draft.to.p, network.stops, STOP_GUESS_NEAR);
  const line = from && to ? network.lines.find(l => l.from === from && l.to === to) : null;
  field('replaces').value = line ? line.id : '';
}

/**
 * The names riders will see, or what is wrong with them. Riders must never see a stand-in such as
 * "End (map point)", so those are refused.
 * @returns {{ start: string, end: string, name: string } | { problem: string, fix: string }}
 */
function readNames() {
  const start = field('startName').value.trim();
  const end = field('endName').value.trim();
  const name = field('name').value.trim() || `${start} → ${end}`;
  if (isPlaceholderName(end)) {
    return { problem: 'Type where the route goes, as riders know it: it is the sign riders look for.', fix: 'endName' };
  }
  if (isPlaceholderName(start)) {
    return { problem: 'Type where the route starts, as riders know it.', fix: 'startName' };
  }
  if (isPlaceholderName(name)) return { problem: 'Type the name riders see.', fix: 'name' };
  if (keyOf(start) === keyOf(end)) {
    return {
      problem: 'The start and the end have the same name. Riders look for the end on the taxi sign: name each end.',
      fix: 'endName',
    };
  }
  return { start, end, name };
}

/**
 * The roads and map points of the route, in order: what makes this route different from another between the same
 * two places (see lineId in permit.js).
 * @param {Draft} draft
 */
const pathOf = draft =>
  draft.items
    .filter(isOnMap)
    .map(item => (item.kind === 'point' ? item.p.map(n => n.toFixed(3)).join(',') : item.label));

/**
 * Published routes that the lines about to be published take the place of, so riders see each route once: the same
 * route (same roads, same ends) in the same direction, published before under another sign. Never a route in the
 * other direction unless its way back is being published too. (Routes published by v0.13 have ids without a route
 * part and are left alone: their ids came from the sign alone, so a match could be a different route. None were live
 * when this was written.)
 * @param {Line[]} lines the route, then the way back if drawn
 */
function earlierCopies(lines) {
  const ids = new Set(lines.map(line => line.id));
  /** Does a published line run the same way as this one (starts nearer its start than its end)? */
  const sameWay = (/** @type {Line} */ old, /** @type {Line} */ line) => {
    const a = old.coords?.[0];
    const [s, e] = [line.coords[0], line.coords[line.coords.length - 1]];
    return !a || !s || !e || dist(a, s) <= dist(a, e);
  };
  return published.filter(
    old =>
      !ids.has(old.id) &&
      !!routeHashOf(old.id) &&
      lines.some(line => routeHashOf(old.id) === routeHashOf(line.id) && sameWay(old, line)),
  );
}

/**
 * The taxi lines to publish from a permit: the route, and the way back when it was drawn.
 * @param {Draft} draft
 * @param {Network} network
 * @param {{ start: string, end: string, name: string }} names
 * @param {LineEvidence} proof the permit checks and the owner's tick
 * @returns {PublishLine[]}
 */
function buildLines(draft, network, names, proof) {
  const replaced = network.lines.find(line => line.id === field('replaces').value) ?? null;
  const fromStop = nearestStop(draft.from.p, network.stops, STOP_NEAR);
  const toStop = nearestStop(draft.to.p, network.stops, STOP_NEAR);
  const listed = draft.items.filter(item => item.kind === 'road' && isOnMap(item)).map(item => item.label);
  const path = pathOf(draft);
  const outward = toLine(draft.route, {
    fromName: names.start,
    toName: names.end,
    from: fromStop,
    to: toStop,
    name: names.name,
    listed,
    path,
    corridor: replaced ? replaced.corridor : null,
    replaces: replaced ? [replaced.id] : [],
    evidence: proof,
  });
  if (!draft.back?.ok) return [outward];
  // the way back replaces the estimated line that runs the other way along the same corridor
  const replacedBack = replaced
    ? network.lines.find(l => l.corridor === replaced.corridor && l.from === replaced.to && l.to === replaced.from)
    : null;
  const wayBack = toLine(draft.back, {
    fromName: names.end,
    toName: names.start,
    from: toStop,
    to: fromStop,
    name: `${names.end} → ${names.start}`,
    listed: [...listed].reverse(),
    path: [...path].reverse(),
    corridor: outward.corridor,
    replaces: replacedBack ? [replacedBack.id] : [],
    evidence: proof,
  });
  return [outward, wayBack];
}

/**
 * The taxi line to publish from a way riders suggested: one direction, in place of the line they voted on (an
 * estimated line is replaced; a published one keeps standing in for the estimated lines it replaced, and is taken
 * down once this one is live).
 * @param {Draft} draft
 * @param {Network} network
 * @param {{ start: string, end: string, name: string }} names
 * @returns {PublishLine}
 */
function buildRiderLine(draft, network, names) {
  const source = /** @type {Extract<Draft['source'], { kind: 'riders' }>} */ (draft.source);
  const voted = source.line;
  return toLine(draft.route, {
    fromName: names.start,
    toName: names.end,
    from: nearestStop(draft.from.p, network.stops, STOP_NEAR),
    to: nearestStop(draft.to.p, network.stops, STOP_NEAR),
    name: names.name,
    path: pathOf(draft),
    corridor: voted.corridor || voted.id,
    replaces: source.published ? [...(voted.replaces || [])] : [voted.id],
    evidence: { kind: 'riders' },
  });
}

async function publish() {
  const message = $('pubMsg');
  if (!hasAccess()) {
    showMessage(message, 'Type the owner key in step 1 first.', 'bad');
    return;
  }
  const draft = drawn;
  if (!draft?.route || !draft.from || !draft.to) {
    showMessage(message, 'Draw the route first.', 'bad');
    return;
  }
  const blocked = whyBlocked();
  if (blocked) {
    // the reason is next to the button already: make it stand out, say it, and go to what needs doing
    $('pubWhy').classList.add('bad');
    say(blocked.reason, { urgent: true });
    blocked.fix.focus();
    return;
  }
  const names = readNames();
  if ('problem' in names) {
    showMessage(message, names.problem, 'bad');
    field(names.fix).focus();
    return;
  }
  busy = true;
  updatePublishButton();
  showMessage(message, 'Publishing…');
  let sent = 0;
  try {
    // without the estimated lines the route would not be tied to its ranks, and would not replace the estimated
    // route: riders would get both. So nothing is published until they load.
    const network = await estimatedNetwork();
    if (!network) {
      showMessage(
        message,
        'Nothing was published: the taxi lines and ranks did not load. Check the connection and try again.',
        'bad',
      );
      return;
    }
    const riders = draft.source?.kind === 'riders' ? draft.source : null;
    if (!riders && !replacesGuessed) {
      guessReplaces(draft, network);
      showMessage(message, 'The taxi lines have loaded. Check “It replaces”, then press Publish again.', 'bad');
      $('replaces').focus();
      return;
    }
    const lines = riders ? [buildRiderLine(draft, network, names)] : buildLines(draft, network, names, evidence());
    const again = lines.some(line => published.some(old => old.id === line.id));
    const earlier = earlierCopies(lines);
    // a riders' way for a published route takes that route's place
    if (riders?.published && !lines.some(line => line.id === riders.line.id)) {
      const voted = published.find(old => old.id === riders.line.id);
      if (voted && !earlier.includes(voted)) earlier.push(voted);
    }
    for (const line of lines) {
      await publishLine(line);
      sent += 1;
    }
    let left = 0;
    for (const old of earlier) {
      try {
        await takeDown(old.id);
      } catch {
        left += 1;
      }
    }
    const what = riders ? 'The riders’ way is' : lines.length > 1 ? 'Both directions are' : 'The route is';
    const replacedCopy = again || earlier.length > left ? ' (in place of the copy published before)' : '';
    const stillThere = left ? ' An earlier copy of this route is still live: take it down in the list below.' : '';
    showMessage(
      message,
      `${what} live${riders ? '' : replacedCopy}. Riders get it the next time they open Hamba nami.${stillThere}`,
      left ? 'bad' : 'good',
    );
  } catch (error) {
    const reason = explainError(error);
    const text = sent
      ? `The route is live, but the way back was not published. ${reason}`
      : `Nothing was published. ${reason}`;
    showMessage(message, text, 'bad');
    if (!(error instanceof FetchError)) throw error; // a bug, not the network: let the error log keep it
  } finally {
    busy = false;
    updatePublishButton();
    if (sent) refreshPublished();
  }
}

/* ---------- the published routes ---------- */

async function refreshPublished() {
  try {
    published = await listPublished();
  } catch (error) {
    published = [];
    const text = isNotLiveSite(error)
      ? 'Published routes show here on the live site.'
      : `Could not load the published routes. ${explainError(error)}`;
    setHTML($('live'), html`<li class="live-none">${text}</li>`);
    finishRefresh();
    return;
  }
  setHTML(
    $('live'),
    published.length
      ? html`${published.map(publishedRow)}`
      : html`<li class="live-none">None yet. Riders see the estimated routes.</li>`,
  );
  finishRefresh();
}

function finishRefresh() {
  if (shownId && !published.some(line => line.id === shownId)) shownId = null;
  /** @type {HTMLButtonElement} */ ($('dl')).disabled = published.length === 0;
  events.onChange();
}

/** @param {Line} line */
function publishedRow(line) {
  const details = [formatKm(line.length_m || 0)];
  if (line.permit?.published) details.push(`published ${line.permit.published}`);
  if (line.replaces?.length) details.push('replaces the estimated route');
  return html`<li class="live-item">
    <p class="live-name">${line.name}<small>${details.join(' · ')}</small></p>
    <div class="live-actions">
      <button type="button" class="btn ghost small" data-action="show" data-id="${line.id}">
        Show<span class="sr-only"> ${line.name} on the map</span>
      </button>
      <button type="button" class="btn danger small" data-action="take-down" data-id="${line.id}">
        Take down<span class="sr-only"> ${line.name}</span>
      </button>
    </div>
  </li>`;
}

/** @param {string} id */
function showPublished(id) {
  const line = published.find(l => l.id === id);
  if (!line) return;
  shownId = id;
  events.onChange();
  events.fit(line.coords);
  say(`${line.name} is shown on the map.`);
}

/** @param {string} id */
async function confirmTakeDown(id) {
  const line = published.find(l => l.id === id);
  if (!line) return;
  if (!hasAccess()) {
    await tellOwner('Owner key needed', 'Type the owner key in step 1 first.');
    return;
  }
  const answer = await openDialog({
    title: 'Take this route down?',
    body: html`<p><b>${line.name}</b></p>
      <p>Riders go back to the estimated route.</p>`,
    buttons: [
      { label: 'Take down', value: 'take-down' },
      { label: 'Keep it', value: 'keep', primary: true },
    ],
  });
  if (answer !== 'take-down') return;
  try {
    await takeDown(id);
  } catch (error) {
    await tellOwner('Could not take it down', explainError(error));
    if (!(error instanceof FetchError)) throw error;
    return;
  }
  toast('Taken down. Riders see the estimated route again.');
  refreshPublished();
}

/**
 * A message that needs the owner's attention, with an OK button.
 * @param {string} title
 * @param {string} text
 */
function tellOwner(title, text) {
  return openDialog({ title, body: html`<p>${text}</p>`, buttons: [{ label: 'OK', value: 'ok', primary: true }] });
}

function downloadCopy() {
  const copy = { saved: new Date().toISOString(), lines: published };
  download(new Blob([JSON.stringify(copy, null, 1)], { type: 'application/json' }), 'hamba-nami-permit-routes.json');
  toast('A copy of the published routes was saved.');
}
