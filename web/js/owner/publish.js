/* "Scan a permit", step 4 (publish or update), and the Published routes view. Publishing turns the drawn route into
   taxi lines (one for each direction), in the same shape as the estimated lines in data/network.json, and sends them
   to the server. Riders' phones pick them up the next time the app opens. Only the route shape, road names and what
   it rests on are sent: for a permit, the checks, the owner's tick and the three-step checklist (permit number,
   region, taxi association; the server keeps only a fingerprint and the last 4 characters of the number). Never the
   permit text. A way riders suggested is published in one direction only (the one they rode), in place of the line
   they voted on.
   "Update the route": when the permit already has a published route (the checklist asked the server), or the owner
   picks a published route in "It replaces", the new lines name the old ones in `replaces` (the outward line the old
   outward line, the way back the old way back): the server takes the old ones down in the same step. The old way back
   is only ever one of the same permit's own lines: another permit's route on the same roads is never named. */
import { $, delegate, download } from '../shared/dom.js';
import { html, icon, nothing, setHTML } from '../shared/html.js';
import { openDialog } from '../shared/dialog.js';
import { FetchError } from '../shared/fetch.js';
import { toast } from '../shared/toast.js';
import { say } from '../shared/announce.js';
import { dist, isPlaceholderName, keyOf, nearestStop, routeHashOf, toLine } from '../permit.js';
import { permitEnding, provinceName } from '../permit-fields.js';
import { shortName } from '../app/trip.js';
import { askForKey } from './access.js';
import { explainError, hasAccess, isNotLiveSite, listPublished, publishLine, takeDown } from './api.js';
import { checklistValues, ensureMatch, matchedLines, namesPlace, sameWayLine } from './checklist.js';
import { isOnMap, loadNetwork } from './data.js';
import { evidence, prepareEvidence, startEvidence, whyBlocked } from './evidence.js';
import { clearMessage, formatDate, formatKm, showMessage } from './feedback.js';

/** @typedef {import('./data.js').Network} Network */
/** @typedef {import('./data.js').Line} Line */
/** @typedef {import('./data.js').Place} Place */
/** @typedef {import('./editor.js').Draft} Draft */
/** @typedef {import('../permit.js').LineEvidence} LineEvidence */
/** @typedef {import('../permit.js').PublishLine} PublishLine */
/** @typedef {import('../permit.js').PermitChecklist} PermitChecklist */

/**
 * What the server keeps of a published route's permit (owner list: with `ending`; riders' list: without).
 * @typedef {object} PermitInfo
 * @property {string[]} [listed]
 * @property {string} [published] 'YYYY-MM-DD'
 * @property {string} [validUntil] 'YYYY-MM' or ''
 * @property {string} [ending] the last 4 characters of the permit number (owner list only)
 * @property {string} [ref] the permit number's keyed fingerprint (owner list only): the same permit's lines share it
 * @property {{ province: string, area: string }} [region]
 * @property {string} [association]
 */

/**
 * What was published, for the "Route published" screen.
 * @typedef {object} Published
 * @property {'permit' | 'riders'} kind
 * @property {boolean} updated it took the place of a published route
 * @property {string} name
 * @property {number} directions 1 or 2
 * @property {PermitChecklist | null} checklist
 * @property {string} validUntil 'YYYY-MM' or ''
 * @property {string} warning something still to do ('' when nothing)
 */

/**
 * @typedef {'loading' | 'ok' | 'error' | 'local'} ListState
 */

/**
 * What step 4 and the published list tell the rest of the page.
 * @typedef {object} PublishEvents
 * @property {() => void} onChange the published routes, or the one shown, changed (the map)
 * @property {(points: number[][]) => void} fit show these points on the map
 * @property {() => void} showMap the Published routes view needs the map now
 * @property {(ready: boolean) => void} onReady a drawn route can (true) or can no longer (false) be published
 * @property {(result: Published) => void} onPublished the route is live (not called when the scan it came from was
 *   put away meanwhile: a toast says it instead)
 * @property {() => void} onList the published list was loaded again (counts, associations)
 * @property {() => void} onWording publishing started or ended, or it changed between a new route and an update
 * @property {() => number} scanId which scan is on screen (it changes when a scan is started again)
 */

/** A drawn start or end this close (metres) to a known stop is published as that stop. */
const STOP_NEAR = 400;
/** For the "It replaces" guess: a little wider, because the owner can change it. */
const STOP_GUESS_NEAR = 600;
const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** @type {Line[]} */
let published = [];
/** @type {ListState} */
let listState = 'loading';
/** @type {string | null} the published route picked with Show */
let shownId = null;
/** @type {Draft | null} the drawn route waiting to be published */
let drawn = null;
/** Counts the routes offered for publishing, so a late answer for an earlier one is ignored. */
let offered = 0;
/** The owner typed "Name riders see" themselves: it no longer follows the two place names. */
let nameTyped = false;
/** The owner picked "It replaces" themselves: no guess or match changes it. */
let replacesPicked = false;
/** The route the permit match put in "It replaces" ('' when the value there is not the match's). */
let replacesFromMatch = '';
/** "It replaces" was guessed for the route on offer (false while the estimated lines could not be loaded). */
let replacesGuessed = false;
/** @type {Network | null} */
let network = null;
/** @type {Promise<void> | null} the publish being sent, if any */
let sending = null;
/** The Publish button is waiting for the server (set while publish() runs, before `sending` is). */
let busy = false;
/** Counts list loads, so a slow answer never replaces a newer one. */
let listAsked = 0;
/** @type {PublishEvents} */
let events;

/** A form field by id (the type note lets the type checker know it has a .value). */
const field = (/** @type {string} */ id) => /** @type {HTMLInputElement} */ ($(id));

/** @param {Line} line @returns {PermitInfo} */
const permitOf = line => /** @type {PermitInfo} */ (line.permit) ?? {};

/** What the map needs from here. */
export const publishedView = () => ({ published, shownId });

/** How many routes are published, and whether the list could be loaded. */
export const publishedCount = () => ({ state: listState, count: published.length });

/** The taxi associations named on published routes (for the checklist's suggestions). */
export const knownAssociations = () => published.map(line => permitOf(line).association || '').filter(Boolean);

/** Is a route being sent to the server right now (or the Publish button waiting to send it)? */
export const isPublishing = () => sending !== null || busy;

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
    updatePublishButton();
  });
  startEvidence(updatePublishButton);
  $('pubBtn').addEventListener('click', () => {
    if (sending || busy) return;
    sending = publish().finally(() => {
      sending = null;
      events.onWording();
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
  const loaded = await loadNetwork().catch(() => null);
  if (loaded) {
    network = loaded;
    fillReplaces();
  }
  return loaded;
}

/** "It replaces": the published routes (an update), then the estimated ones. The owner's choice stays. */
function fillReplaces() {
  const select = /** @type {HTMLSelectElement} */ ($('replaces'));
  const keep = select.value;
  setHTML(
    select,
    html`<option value="">Nothing: add it as a new route</option>
      ${
        published.length
          ? html`<optgroup label="Published routes (update)">
              ${published.map(line => html`<option value="${line.id}">${line.name}</option>`)}
            </optgroup>`
          : nothing
      }
      ${
        network
          ? html`<optgroup label="Estimated routes">
              ${network.lines.map(line => html`<option value="${line.id}">${line.name} (estimated)</option>`)}
            </optgroup>`
          : nothing
      }`,
  );
  if ([...select.options].some(option => option.value === keep)) select.value = keep;
}

/** @param {Place | null} end @returns {string} its name, or '' while it has no name riders could know */
const signName = end => (end && !isPlaceholderName(end.name) ? end.name : '');

/**
 * A route was drawn: step 4 can open, with the place names riders see, a name, and what it replaces: the permit's
 * published route when the server knows one, else a guess of the estimated route between the same stops.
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
  replacesFromMatch = '';
  clearMessage($('pubMsg'));
  prepareEvidence(draft);
  showReplaces(draft);
  applyMatch();
  updatePublishButton();
  events.onReady(true);
  if (draft.source?.kind === 'riders') return; // it replaces the line riders voted on: nothing to guess
  estimatedNetwork().then(loaded => {
    if (offer !== offered || !loaded) return;
    guessReplaces(draft, loaded);
  });
}

/**
 * The permit's own published route (from the checklist's question to the server) goes in "It replaces", unless the
 * owner chose something else. Of its two directions, the one going the same way as the route drawn. When the match
 * changes (another permit number was confirmed) and what it put there is no longer this permit's, it goes again and
 * the usual guess (the estimated route between the same stops) comes back.
 */
export function applyMatch() {
  events?.onWording();
  if (!drawn || replacesPicked || drawn.source?.kind === 'riders') return;
  const matched = matchedLines();
  if (replacesFromMatch && !matched.some(line => line.id === replacesFromMatch)) {
    if (field('replaces').value === replacesFromMatch) field('replaces').value = '';
    replacesFromMatch = '';
    if (network) guessReplaces(drawn, network);
  }
  if (!matched.length) {
    updatePublishButton();
    return;
  }
  const outward = sameWayLine(matched, { from: field('startName').value, to: field('endName').value });
  if (!published.some(line => line.id === outward.id)) fillReplacesWith(outward);
  field('replaces').value = outward.id;
  replacesFromMatch = outward.id;
  updatePublishButton();
}

/**
 * A matched route the published list does not have yet (it was loaded before the match): add it to "It replaces".
 * @param {{ id: string, name: string }} line
 */
function fillReplacesWith(line) {
  const select = /** @type {HTMLSelectElement} */ ($('replaces'));
  if ([...select.options].some(option => option.value === line.id)) return;
  const option = document.createElement('option');
  option.value = line.id;
  option.textContent = line.name;
  // right after "Nothing" (the other choices are in groups: options[1] is not a child of the list itself)
  const nothingOption = select.options[0];
  if (nothingOption) nothingOption.after(option);
  else select.append(option);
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

/** Does publishing now take the place of a route that is already published? */
function isUpdate() {
  const source = drawn?.source;
  if (source?.kind === 'riders') return source.published;
  const replaced = field('replaces').value;
  return !!replaced && (published.some(line => line.id === replaced) || matchedLines().some(l => l.id === replaced));
}

/**
 * Will this permit scan update a route that is already published (else it publishes a new one)? Before the route is
 * drawn: when the server said the permit has one; after: what "It replaces" says.
 */
export const willUpdate = () => (drawn ? isUpdate() : matchedLines().length > 0);

/**
 * Publish is blocked (with the reason said next to it) while a permit check fails or the owner's tick is missing,
 * and busy while a route is being sent. aria-disabled, not disabled: the button keeps keyboard focus and still
 * answers a press, by saying why and taking the owner to what needs doing. Its words say whether it adds a route or
 * updates one.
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
  const update = isUpdate();
  if (!busy) button.textContent = update ? 'Update route' : 'Publish route';
  $('h-update').textContent = update ? 'Update the route' : 'Publish the route';
  events?.onWording();
}

/** The drawn route changed: it has to be drawn again before it can be published. */
export function withdrawPublishing() {
  drawn = null;
  offered += 1;
  events?.onReady(false);
}

/** Is a drawn route waiting to be published? */
export const canOfferPublishing = () => drawn !== null;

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

/**
 * The taxi sign riders look for, in the names as they are typed and as the rider app shortens them ("Durban CBD
 * (Warwick ranks)" shows as "Toward Durban CBD"), and "Toward Montclair" on the way back when the way back is
 * published too. With no name yet, the same without a place.
 */
function showSign() {
  const start = field('startName').value.trim();
  const end = field('endName').value.trim();
  const said = [
    end
      ? `Riders look for this on the taxi: “Toward ${shortName(end)}”.`
      : 'Riders look for where the route goes on the taxi.',
  ];
  if (drawn?.back?.ok) {
    said.push(
      start && end ? `The way back shows “Toward ${shortName(start)}”.` : 'The way back shows where it starts.',
    );
  }
  $('signHelp').textContent = said.join(' ');
}

/** "Name riders see" follows the two place names until the owner types a name of their own; the sign follows always. */
function followNames() {
  showSign();
  if (nameTyped) return;
  const start = field('startName').value.trim();
  const end = field('endName').value.trim();
  field('name').value = start && end ? `${start} → ${end}` : '';
}

/**
 * Choose the estimated line between the same two stops in "It replaces", if there is one and nothing was chosen.
 * @param {Draft} draft
 * @param {Network} net
 */
function guessReplaces(draft, net) {
  replacesGuessed = true;
  if (replacesPicked || field('replaces').value) return;
  const from = nearestStop(draft.from.p, net.stops, STOP_GUESS_NEAR);
  const to = nearestStop(draft.to.p, net.stops, STOP_GUESS_NEAR);
  const line = from && to ? net.lines.find(l => l.from === from && l.to === to) : null;
  field('replaces').value = line ? line.id : '';
  updatePublishButton();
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
 * part and are left alone: their ids came from the sign alone, so a match could be a different route.)
 * @param {PublishLine[]} lines the route, then the way back if drawn
 */
function earlierCopies(lines) {
  const ids = new Set(lines.map(line => line.id));
  /** Does a published line run the same way as this one (starts nearer its start than its end)? */
  const sameWay = (/** @type {Line} */ old, /** @type {PublishLine} */ line) => {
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
 * The old way back: of this permit's own published lines (the ones the server matched to the permit number, and
 * published lines with the same permit fingerprint), the one that runs the other way to the old outward line (it
 * starts where that one ends, or heads to where the new route starts). Never a line of another permit or a riders'
 * way, even on the same roads: the server takes down whatever is named.
 * @param {string} outwardId the old outward line
 * @param {string} newStart where the new route starts (where its way back goes)
 * @returns {string | null} its id; null when this permit has no line running the other way
 */
function oldWayBack(outwardId, newStart) {
  const outward = published.find(line => line.id === outwardId) ?? null;
  const ref = outward ? permitOf(outward).ref : '';
  /** @type {Map<string, { toward: string, from: string | null }>} */
  const own = new Map();
  for (const line of matchedLines()) {
    own.set(line.id, { toward: line.toward, from: published.find(l => l.id === line.id)?.from ?? null });
  }
  if (ref) {
    for (const line of published) {
      if (permitOf(line).ref === ref) own.set(line.id, { toward: line.toward, from: line.from ?? null });
    }
  }
  own.delete(outwardId);
  for (const [id, line] of own) {
    if ((outward?.to && line.from === outward.to) || namesPlace(line.toward, newStart)) return id;
  }
  return null;
}

/**
 * The estimated line that runs the other way along the same corridor as this one, if any.
 * @param {Network} net
 * @param {{ corridor?: string, from?: string | null, to?: string | null }} line
 * @returns {string | null}
 */
const estimatedReverse = (net, line) =>
  line.corridor && line.from && line.to
    ? (net.lines.find(l => l.corridor === line.corridor && l.from === line.to && l.to === line.from)?.id ?? null)
    : null;

/**
 * The checklist's three fields, on a permit line: sent with every 'verified' line (both directions).
 * @param {PublishLine} line
 * @param {PermitChecklist} list
 * @returns {PublishLine}
 */
const withChecklist = (line, list) =>
  line.status === 'verified'
    ? {
        ...line,
        permit: {
          ...line.permit,
          number: list.number,
          region: { ...list.region },
          association: list.association,
          confirmed: { ...list.confirmed },
        },
      }
    : line;

/**
 * The taxi lines to publish from a permit: the route, and the way back when it was drawn.
 * @param {Draft} draft
 * @param {Network} net
 * @param {{ start: string, end: string, name: string }} names
 * @param {LineEvidence} proof the permit checks and the owner's tick
 * @param {PermitChecklist} list the three-step checklist
 * @returns {PublishLine[]}
 */
function buildLines(draft, net, names, proof, list) {
  const chosen = field('replaces').value;
  const oldOutward = published.find(line => line.id === chosen) ?? null;
  const matchedOnly = !oldOutward && matchedLines().some(line => line.id === chosen);
  const estimated = oldOutward || matchedOnly ? null : (net.lines.find(line => line.id === chosen) ?? null);
  const fromStop = nearestStop(draft.from.p, net.stops, STOP_NEAR);
  const toStop = nearestStop(draft.to.p, net.stops, STOP_NEAR);
  const listed = draft.items.filter(item => item.kind === 'road' && isOnMap(item)).map(item => item.label);
  const path = pathOf(draft);
  const corridor = oldOutward ? oldOutward.corridor : estimated ? estimated.corridor : null;
  const outward = toLine(draft.route, {
    fromName: names.start,
    toName: names.end,
    from: fromStop,
    to: toStop,
    name: names.name,
    listed,
    path,
    corridor,
    // a published route named here is taken down by the server in the same step, with the estimated lines it replaced
    replaces: chosen && (oldOutward || matchedOnly || estimated) ? [chosen] : [],
    evidence: proof,
  });
  if (!draft.back?.ok) return [withChecklist(outward, list)];
  /** @type {string | null} */
  let backReplaces = null;
  if (oldOutward || matchedOnly) {
    // an update: the permit's own old way back, or (when it had none) the estimated line it stood in for
    backReplaces = oldWayBack(chosen, names.start) ?? (oldOutward ? estimatedReverse(net, oldOutward) : null);
  } else if (estimated) {
    // the way back replaces the estimated line that runs the other way along the same corridor
    backReplaces = estimatedReverse(net, estimated);
  }
  const wayBack = toLine(draft.back, {
    fromName: names.end,
    toName: names.start,
    from: toStop,
    to: fromStop,
    name: `${names.end} → ${names.start}`,
    listed: [...listed].reverse(),
    path: [...path].reverse(),
    corridor: outward.corridor,
    replaces: backReplaces ? [backReplaces] : [],
    evidence: proof,
  });
  return [withChecklist(outward, list), withChecklist(wayBack, list)];
}

/**
 * The taxi line to publish from a way riders suggested: one direction, in place of the line they voted on (an
 * estimated line is replaced; a published one keeps standing in for the estimated lines it replaced, and is taken
 * down once this one is live).
 * @param {Draft} draft
 * @param {Network} net
 * @param {{ start: string, end: string, name: string }} names
 * @returns {PublishLine}
 */
function buildRiderLine(draft, net, names) {
  const source = /** @type {Extract<Draft['source'], { kind: 'riders' }>} */ (draft.source);
  const voted = source.line;
  return toLine(draft.route, {
    fromName: names.start,
    toName: names.end,
    from: nearestStop(draft.from.p, net.stops, STOP_NEAR),
    to: nearestStop(draft.to.p, net.stops, STOP_NEAR),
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
    // the key box is at the top of this screen while the page is locked: go there
    const button = $('pubBtn').textContent.trim();
    if (askForKey(`Type the owner key here first, then press ${button} again.`)) clearMessage(message);
    else showMessage(message, 'Type the owner key in Owner access first.', 'bad');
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
  const riders = draft.source?.kind === 'riders' ? draft.source : null;
  const list = riders ? null : checklistValues();
  if (!riders && !list) {
    showMessage(message, 'Check the permit number, region and taxi association first (step 2, Checklist).', 'bad');
    return;
  }
  const scan = events.scanId();
  busy = true;
  updatePublishButton();
  let update = isUpdate();
  showMessage(message, update ? 'Updating…' : 'Publishing…');
  let sent = 0;
  /** @type {PublishLine[]} */
  let lines = [];
  try {
    if (!riders) {
      // the server is asked whether the permit has a route already, if it was not while the page had owner access:
      // the owner is shown what changed before anything is sent
      const before = field('replaces').value;
      await ensureMatch();
      if (field('replaces').value !== before) {
        update = isUpdate();
        showMessage(
          message,
          `This permit already has a route: “It replaces” shows it now. Check it, then press ${
            update ? 'Update route' : 'Publish route'
          } again.`,
          'bad',
        );
        $('replaces').focus();
        return;
      }
    }
    // without the estimated lines the route would not be tied to its ranks, and would not replace the estimated
    // route: riders would get both. So nothing is published until they load.
    const net = await estimatedNetwork();
    if (!net) {
      showMessage(
        message,
        'Nothing was published: the taxi lines and ranks did not load. Check the connection and try again.',
        'bad',
      );
      return;
    }
    if (!riders && !replacesGuessed && !field('replaces').value) {
      guessReplaces(draft, net);
      showMessage(message, 'The taxi lines have loaded. Check “It replaces”, then press the button again.', 'bad');
      $('replaces').focus();
      return;
    }
    lines = riders ? [buildRiderLine(draft, net, names)] : buildLines(draft, net, names, evidence(), list);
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
    // older copies of the same route that the server has not taken down by itself already
    const left = await takeDownLeftovers(earlier);
    showMessage(message, update ? 'Updated.' : 'Published.', 'good');
    if (events.scanId() !== scan) {
      // the owner started another scan meanwhile: it stays on screen
      toast(update ? `Route updated: ${names.name}.` : `Route published: ${names.name}.`);
      return;
    }
    events.onPublished({
      kind: riders ? 'riders' : 'permit',
      updated: update || earlier.length > 0,
      name: names.name,
      directions: lines.length,
      checklist: list,
      validUntil: lines[0].permit?.validUntil ?? '',
      warning: left ? 'An earlier copy of this route is still live: take it down in Published routes.' : '',
    });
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
    if (sent && sent < lines.length) refreshPublished();
  }
}

/**
 * Take down older copies that are still listed after publishing (the server takes down what `replaces` names).
 * @param {Line[]} earlier
 * @returns {Promise<number>} how many could not be taken down
 */
async function takeDownLeftovers(earlier) {
  await refreshPublished();
  let left = 0;
  for (const old of earlier) {
    if (!published.some(line => line.id === old.id)) continue;
    try {
      await takeDown(old.id);
    } catch (error) {
      if (!(error instanceof FetchError && error.status === 404)) left += 1; // 404: gone already
    }
  }
  if (earlier.length) await refreshPublished();
  return left;
}

/* ---------- the published routes ---------- */

/** Load the published routes again (the owner's list when the page has owner access). */
export async function refreshPublished() {
  const mine = ++listAsked;
  try {
    const lines = await listPublished();
    if (mine !== listAsked) return;
    published = lines;
    listState = 'ok';
  } catch (error) {
    if (mine !== listAsked) return;
    published = [];
    listState = isNotLiveSite(error) ? 'local' : 'error';
    const text =
      listState === 'local'
        ? 'Published routes show here on the live site.'
        : `Could not load the published routes. ${explainError(error)}`;
    setHTML($('live'), html`<li class="empty">${text}</li>`);
    finishRefresh();
    return;
  }
  setHTML(
    $('live'),
    published.length
      ? html`${published.map(publishedRow)}`
      : html`<li class="empty">
          ${icon('road', 'empty-icon')}
          <span><b>No published routes yet.</b> Riders see the estimated routes. Scan a taxi permit to add one.</span>
        </li>`,
  );
  finishRefresh();
}

function finishRefresh() {
  if (shownId && !published.some(line => line.id === shownId)) shownId = null;
  /** @type {HTMLButtonElement} */ ($('dl')).disabled = published.length === 0;
  fillReplaces();
  applyMatch();
  events.onChange();
  events.onList();
}

/** @param {string} month 'YYYY-MM' @returns {string} e.g. "March 2027" ('' when not a month) */
export function monthInWords(month) {
  const m = /^(\d{4})-(\d{2})$/.exec(month || '');
  return m && MONTHS[Number(m[2]) - 1] ? `${MONTHS[Number(m[2]) - 1]} ${m[1]}` : '';
}

/**
 * The badge riders see on a route.
 * @param {string} status
 */
export function statusBadge(status) {
  if (status === 'verified') return html`<span class="tag permit">FROM A TAXI PERMIT</span>`;
  if (status === 'confirmed') return html`<span class="tag riders">CONFIRMED BY RIDERS</span>`;
  return html`<span class="tag plain">PERMIT, NOT CHECKED</span>`;
}

/**
 * One fact about a route, with an icon.
 * @param {string} iconId
 * @param {string} text
 */
const fact = (iconId, text) => html`<li>${icon(iconId)}<span>${text}</span></li>`;

/** @param {Line} line */
function publishedRow(line) {
  const permit = permitOf(line);
  const region = permit.region
    ? [provinceName(permit.region.province), permit.region.area].filter(Boolean).join(' · ')
    : '';
  const valid = monthInWords(permit.validUntil || '');
  const facts = [
    permit.association ? fact('users', permit.association) : nothing,
    region ? fact('pin', region) : nothing,
    permit.ending ? fact('hash', `Permit ending ${permit.ending}`) : nothing,
    valid ? fact('calendar', `Valid until ${valid}`) : nothing,
    fact(
      'road',
      [formatKm(line.length_m || 0), permit.published ? `published ${formatDate(permit.published)}` : '']
        .filter(Boolean)
        .join(' · '),
    ),
  ];
  return html`<li class="route-card ${line.id === shownId ? 'is-shown' : ''}">
    <div class="rc-top">${statusBadge(line.status)}</div>
    <h2 class="rc-name">${line.name}</h2>
    <ul class="facts">
      ${facts}
    </ul>
    <div class="rc-actions">
      <button type="button" class="btn ghost small" data-action="show" data-id="${line.id}">
        ${icon('map')}Show on map<span class="sr-only">: ${line.name}</span>
      </button>
      <button type="button" class="btn danger small" data-action="take-down" data-id="${line.id}">
        ${icon('trash')}Take down<span class="sr-only"> ${line.name}</span>
      </button>
    </div>
  </li>`;
}

/** @param {string} id */
function showPublished(id) {
  const line = published.find(l => l.id === id);
  if (!line) return;
  shownId = id;
  for (const card of $('live').querySelectorAll('.route-card')) {
    card.classList.toggle('is-shown', !!card.querySelector(`[data-id="${CSS.escape(id)}"]`));
  }
  events.showMap();
  events.onChange();
  events.fit(line.coords);
  say(`${line.name} is shown on the map.`);
}

/** @param {string} id */
async function confirmTakeDown(id) {
  const line = published.find(l => l.id === id);
  if (!line) return;
  if (!hasAccess()) {
    await tellOwner('Owner key needed', 'Type the owner key in Owner access first.');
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
  await refreshPublished();
  $('h-routes').focus({ preventScroll: true }); // the card pressed is gone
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

/** The last 4 characters of the confirmed permit number, for the "Route published" screen. */
export const endingOf = (/** @type {PermitChecklist | null} */ list) => (list ? permitEnding(list.number) : '');
