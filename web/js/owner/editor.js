/* "Scan a permit", step 3: the route. The roads found on the permit become a list the owner checks and fixes, like a to-do list:
   move a road up or down, remove it, use the suggested spelling, add a road or a point on the map. With a start
   and an end chosen, "Draw the route" finds the line along those roads, in that order, and the way back if asked.
   The same step takes a way riders suggested (from Rider reviews, "Use this way"): its recorded positions become
   map points about every 400 m, so the line is drawn along the real roads the riders took.
   Which step is on screen is scan.js's job: this file says when a riders' way comes in or is put away. */
import { $, delegate } from '../shared/dom.js';
import { html, icon, nothing, setHTML } from '../shared/html.js';
import { say } from '../shared/announce.js';
import { MAP_POINT_NAMES, pointsAlong } from '../permit.js';
import { findPlace, isOnMap, nameNear, suggestPlaces } from './data.js';
import { clearMessage, formatKm, isBusy, setBusy, showMessage } from './feedback.js';
import { createSuggestions } from './suggestions.js';
import { startTapMode } from './tapmode.js';

/** @typedef {import('../geo.js').LngLat} LngLat */
/** @typedef {import('./data.js').Place} Place */
/** @typedef {import('./data.js').PlaceSuggestion} PlaceSuggestion */
/** @typedef {import('./data.js').RouteItem} RouteItem */
/** @typedef {import('./data.js').RouteResult} RouteResult */
/** @typedef {import('./data.js').RoadMap} RoadMap */
/** @typedef {import('./data.js').ParsedPermit} ParsedPermit */
/** @typedef {import('./data.js').PermitRoute} PermitRoute */
/** @typedef {import('./tapmode.js').TapTarget} TapTarget */
/** @typedef {import('./data.js').Line} Line */

/**
 * Where the route being made comes from: a taxi permit (its text, names and numbers already removed, and the route on
 * it in use), or a way riders suggested for a taxi line (`way` is its number in Rider reviews).
 * @typedef {{ kind: 'permit', text: string, route: PermitRoute }
 *   | { kind: 'riders', line: Line, published: boolean, way: number }} DraftSource
 */

/**
 * The route being made.
 * @typedef {object} Draft
 * @property {DraftSource | null} source null until a permit is read or a riders' way is used
 * @property {Place | null} from
 * @property {Place | null} to
 * @property {RouteItem[]} items roads and map points, in the order the taxi drives them
 * @property {RouteResult | null} route the drawn line: null until "Draw the route", and again after any change
 * @property {RouteResult | null} back the way back, when asked for (check back.ok: it may not follow the roads)
 */

/**
 * What the editor tells the rest of the page.
 * @typedef {object} EditorEvents
 * @property {() => void} onChange something the map shows has changed
 * @property {(draft: Draft) => void} onDrawn a route was drawn: it can be published
 * @property {() => void} onCleared the drawn route no longer matches the list: it has to be drawn again
 * @property {(points: number[][]) => void} fit show these points on the map
 * @property {(which: 'from' | 'to', name: string) => void} onEndNamed an end chosen on the map now has a place name
 * @property {() => void} onRiderWay a riders' way was taken in: show the route step for it
 * @property {() => void} onRiderWayClosed "Stop using this way": the riders' way is put away
 */

/** @type {Draft} */
const draft = { source: null, from: null, to: null, items: [], route: null, back: null };
/** @type {ParsedPermit | null} */
let permit = null;
/** @type {RoadMap | null} */
let roadMap = null;
/** @type {RouteItem | null} the road being corrected in the "Add a road" box; null when adding a new one */
let fixing = null;
/** Map points are numbered 1, 2, 3… and never reuse a number, so two points never share a name. */
let pointsAdded = 0;
/** Counts route changes, so a slow place search for an earlier route cannot overwrite a newer one. */
let routeVersion = 0;
/** Counts the owner's own changes to each end (typing, a suggestion, the map), so a slow place search never
    overwrites an end the owner chose while it was running. */
const endVersion = { from: 0, to: 0 };
/** @type {EditorEvents} */
let events;
/** @type {import('./suggestions.js').SuggestionList<RouteItem>} */
let roadSuggestions;

/** A form field by id (the type note lets the type checker know it has a .value). */
const field = (/** @type {string} */ id) => /** @type {HTMLInputElement} */ ($(id));

/** The route being made. Other modules read it; only this file changes it. */
export const getDraft = () => draft;

/**
 * Wire up step 3. Call once when the page starts.
 * @param {EditorEvents} handlers
 */
export function startEditor(handlers) {
  events = handlers;
  startEndField('from');
  startEndField('to');
  startAddRoad();
  delegate($('items'), 'click', {
    up: data => moveItem(Number(data.index), -1),
    down: data => moveItem(Number(data.index), 1),
    remove: data => removeItem(Number(data.index)),
    use: data => useGuess(Number(data.index)),
    fix: data => startFixing(Number(data.index)),
  });
  delegate($('step-route'), 'click', {
    tap: (data, button) => {
      const target = /** @type {TapTarget} */ (data.tap);
      startTapMode(target, button, point => pickedOnMap(target, point));
    },
  });
  $('which').addEventListener('change', event => {
    useRoute(Number(/** @type {HTMLSelectElement} */ (event.target).value));
  });
  // a drawn way back that the owner no longer wants (or a missing one they now want) must not be published
  $('back').addEventListener('change', () => {
    if (draft.route) changed();
  });
  $('drawBtn').addEventListener('click', drawRoute);
  $('wayClose').addEventListener('click', closeRiderWay);
}

/**
 * Show the parts of step 3 that belong to a permit, or to a riders' way.
 * @param {'permit' | 'riders'} kind
 */
function showMode(kind) {
  $('wayNote').hidden = kind !== 'riders';
  // riders voted on one direction: the way back is not theirs to publish
  $('backField').hidden = kind === 'riders';
  if (kind === 'riders') $('whichField').hidden = true;
}

/**
 * Open step 3 for a permit that was just read.
 * @param {ParsedPermit} parsed
 * @param {RoadMap} roads
 */
export async function openPermit(parsed, roads) {
  permit = parsed;
  roadMap = roads;
  const which = /** @type {HTMLSelectElement} */ ($('which'));
  setHTML(which, html`${parsed.routes.map((route, i) => html`<option value="${i}">${routeTitle(route)}</option>`)}`);
  // setHTML leaves the list alone when it looks the same as before (the same permit read again), so the owner's
  // last choice would still show while Route 1 is loaded below: always show Route 1 here
  which.value = '0';
  showMode('permit');
  $('whichField').hidden = parsed.routes.length < 2;
  await useRoute(0);
}

/** Start again with nothing (a new permit): no roads, no ends, nothing drawn. */
export function resetDraft() {
  permit = null;
  routeVersion += 1;
  endVersion.from += 1;
  endVersion.to += 1;
  draft.source = null;
  draft.from = null;
  draft.to = null;
  draft.items = [];
  field('from').value = '';
  field('to').value = '';
  field('addRoad').value = '';
  stopFixing();
  roadSuggestions.clear();
  clearMessage($('infoMsg'));
  showMode('permit');
  $('whichField').hidden = true;
  listChanged();
}

/**
 * Open step 3 for a way riders suggested: its start, its end and map points along it, then draw it.
 * @param {{ line: Line, published: boolean, way: number, pts: LngLat[] }} way
 *   line: the taxi line riders voted on; way: its number in Rider reviews; pts: the way riders rode
 * @param {RoadMap} roads
 */
export async function openRiderWay(way, roads) {
  const along = pointsAlong(way.pts);
  if (!along) return;
  permit = null;
  roadMap = roads;
  routeVersion += 1; // a place search still running for a permit must not fill in this way's ends
  endVersion.from += 1;
  endVersion.to += 1;
  stopFixing();
  field('addRoad').value = '';
  roadSuggestions.clear();
  draft.source = { kind: 'riders', line: way.line, published: way.published, way: way.way };
  draft.items = along.points.map((p, i) => ({ kind: 'point', key: `point-${i + 1}`, label: `Point ${i + 1}`, p }));
  pointsAdded = along.points.length;
  field('back').checked = false;
  $('wayText').textContent =
    `Way ${way.way} that riders suggested for ${way.line.name}. The points are where they rode: ` +
    'draw the route and check on the map that it follows the roads they took.';
  showMode('riders');
  clearMessage($('infoMsg'));
  events.onRiderWay();
  const from = setEnd('from', { name: MAP_POINT_NAMES.from, p: along.from });
  const to = setEnd('to', { name: MAP_POINT_NAMES.to, p: along.to });
  renderItems();
  $('h-route').focus({ preventScroll: true });
  await drawRoute();
  nameMapPoint('from', from);
  nameMapPoint('to', to);
}

/** "Stop using this way": put the riders' way away, and go back to where the owner came from. */
function closeRiderWay() {
  resetDraft();
  events.onRiderWayClosed();
  say('The riders’ way is put away.');
}

/** Is a riders' way in the route step? */
export const isRiderWay = () => draft.source?.kind === 'riders';

/** @param {PermitRoute} route */
const routeTitle = route => (route.from ? `${route.label}: ${route.from} to ${route.to}` : route.label);

/**
 * Fill the list and the ends from one route on the permit.
 * @param {number} index
 */
async function useRoute(index) {
  const route = permit.routes[index];
  const version = ++routeVersion;
  draft.source = { kind: 'permit', text: permit.text, route };
  draft.items = roadMap.findRoads(route.text);
  draft.from = null;
  draft.to = null;
  stopFixing();
  field('addRoad').value = '';
  roadSuggestions.clear();
  field('back').checked = true;
  field('from').value = route.from;
  field('to').value = route.to;
  showMessage($('infoMsg'), routeNotes(route, draft.items));
  listChanged();

  const asked = { ...endVersion };
  const [from, to] = await Promise.all([findPlace(route.from), findPlace(route.to)]);
  if (version !== routeVersion) return; // the owner chose another route while the places were being found
  // an end the owner typed or chose meanwhile is theirs: only the untouched ends are filled in
  const found = { from, to };
  let filled = false;
  for (const end of /** @type {const} */ (['from', 'to'])) {
    if (!found[end] || endVersion[end] !== asked[end] || draft[end]) continue;
    draft[end] = found[end];
    field(end).value = found[end].name;
    filled = true;
  }
  // a place the permit names that is not on the map: say which box it is in
  const notFound = /** @type {const} */ (['from', 'to']).filter(end => route[end] && !found[end]);
  if (notFound.length) {
    const named = notFound.map(end => `“${route[end]}” (${END_BOX[end]})`).join(' and ');
    const notes = routeNotes(route, draft.items);
    showMessage(
      $('infoMsg'),
      `${named} ${notFound.length > 1 ? 'are' : 'is'} not on the map: choose ${notFound.length > 1 ? 'them' : 'it'} ` +
        `from the list as you type, or with the map button.${notes ? ` ${notes}` : ''}`,
      'bad',
    );
  }
  if (!filled) return;
  changed();
  fitToDraft();
}

/** The boxes for the two ends, as the owner sees them. */
const END_BOX = { from: 'Starts at', to: 'Ends at' };

/**
 * Things the owner should know about the roads found, in one or two sentences.
 * @param {PermitRoute} route
 * @param {RouteItem[]} items
 */
function routeNotes(route, items) {
  const notes = [];
  const missingCodes = route.codes.filter(code => !items.some(item => item.label.toUpperCase() === code));
  if (missingCodes.length) {
    notes.push(`Road numbers not on the map: ${missingCodes.join(', ')}. Add those roads by name.`);
  }
  if (route.via.length) notes.push(`Passes through ${route.via.join(', ')}. If the line misses it, add a point there.`);
  if (!items.length) notes.push('No road names found. Add the roads below, in order.');
  return notes.join(' ');
}

/* ---------- start and end ---------- */

/** @param {'from' | 'to'} which */
function startEndField(which) {
  const input = field(which);
  /** @type {import('./suggestions.js').SuggestionList<PlaceSuggestion>} */
  const suggestions = createSuggestions({
    input,
    list: $(`${which}Opts`),
    render: place => html`${place.name}<small>${place.detail}</small>`,
    onPick: place => setEnd(which, place),
  });
  let latestQuery = 0;
  input.addEventListener('input', async () => {
    endVersion[which] += 1;
    // typed text is not a chosen place yet: the old choice no longer counts
    if (draft[which]) {
      draft[which] = null;
      changed();
    }
    const query = input.value.trim();
    const mine = ++latestQuery;
    if (query.length < 2) {
      suggestions.clear();
      return;
    }
    const found = await suggestPlaces(query);
    if (mine === latestQuery) suggestions.show(found); // an older, slower answer must not replace a newer one
  });
}

/**
 * @param {'from' | 'to'} which
 * @param {Place} place
 * @returns {Place} the end as it is now kept in the draft
 */
function setEnd(which, place) {
  endVersion[which] += 1;
  const end = { name: place.name, p: place.p };
  draft[which] = end;
  field(which).value = place.name;
  changed();
  fitToDraft();
  return end;
}

/**
 * @param {TapTarget} target
 * @param {LngLat} point
 */
function pickedOnMap(target, point) {
  if (target === 'point') {
    pointsAdded += 1;
    /** @type {RouteItem} */
    const item = { kind: 'point', key: `point-${pointsAdded}`, label: `Point ${pointsAdded}`, p: point };
    draft.items.push(item);
    listChanged();
    say(`${item.label} added as number ${draft.items.length} in the list.`);
  } else {
    const end = setEnd(target, { name: MAP_POINT_NAMES[target], p: point });
    say(target === 'from' ? 'Start chosen on the map.' : 'End chosen on the map.');
    nameMapPoint(target, end);
  }
}

/**
 * Give an end chosen on the map the name of the known place it is at (riders never see "End (map point)").
 * Only the name changes, not the place, so a route already drawn stays drawn.
 * @param {'from' | 'to'} which
 * @param {Place} end
 */
async function nameMapPoint(which, end) {
  const name = await nameNear(end.p);
  if (!name || draft[which] !== end) return; // nothing near has a name, or the owner chose another end meanwhile
  end.name = name;
  field(which).value = name;
  events.onEndNamed(which, name);
  events.onChange();
}

/* ---------- the road list ---------- */

/** Roads the route can follow, and map points. Roads the map does not know are left out. */
export const usableItems = () => draft.items.filter(isOnMap);

/** A listed road the drawn line runs along for less than this (metres) is not used: the list shows it as 0.0 km. A
    road the line only crosses is like that. */
const NOT_DRIVEN = 50;

/**
 * The listed roads a drawn line does not use (it only crosses them, or passes their end), by name.
 * @param {RouteItem[]} items the roads and points the line was drawn through, in the order it was drawn through them
 * @param {RouteResult | null | undefined} route
 * @returns {string[]}
 */
function notDriven(items, route) {
  if (!route?.ok || !route.perItem) return [];
  return items.filter((item, i) => item.kind === 'road' && (route.perItem[i] ?? 0) < NOT_DRIVEN).map(i => i.label);
}

/**
 * The roads on the list that the drawn route does not use, and those the way back does not use (each road once:
 * one the route does not use is not named again for the way back). Nothing until a route is drawn.
 * @param {Pick<Draft, 'items' | 'route' | 'back'>} drawn
 * @returns {{ route: string[], back: string[] }}
 */
export function roadsNotDriven(drawn) {
  const usable = drawn.items.filter(isOnMap);
  const route = notDriven(usable, drawn.route);
  const back = notDriven([...usable].reverse(), drawn.back).filter(name => !route.includes(name));
  return { route, back };
}

function renderItems() {
  const usable = usableItems();
  const total = draft.items.length;
  setHTML(
    $('items'),
    html`${draft.items.map((item, i) => {
      const at = usable.indexOf(item);
      const metres = draft.route?.perItem && at >= 0 ? draft.route.perItem[at] : null;
      return itemRow(item, i, total, metres);
    })}`,
  );
}

/**
 * One row of the road list. Every button's name says which road it acts on ("Move Kenyon Howden Road up"),
 * so a screen reader user hears more than "Move up" five times.
 * @param {RouteItem} item
 * @param {number} index
 * @param {number} total
 * @param {number | null} metres how far the drawn route runs along it
 */
function itemRow(item, index, total, metres) {
  const missing = !isOnMap(item);
  const guess = item.kind === 'road' && missing ? item.guess : null;
  const unused = item.kind === 'road' && metres != null && metres < NOT_DRIVEN;
  return html`<li class="item ${missing ? 'missing' : ''} ${unused ? 'unused' : ''}">
    ${icon(item.kind === 'point' ? 'pin' : 'road', 'item-icon')}
    <span class="item-name">${item.label}<small>${itemNote(item, missing, metres)}</small></span>
    <span class="item-actions">
      ${
        guess
          ? html`<button type="button" class="item-use" data-action="use" data-index="${index}">
              Use<span class="sr-only"> ${guess.label} instead of ${item.label}</span>
            </button>`
          : nothing
      }
      ${missing ? itemButton('fix', index, 'edit', `Correct the name of ${item.label}`) : nothing}
      ${itemButton('up', index, 'arrow-up', `Move ${item.label} up`, index === 0)}
      ${itemButton('down', index, 'arrow-down', `Move ${item.label} down`, index === total - 1)}
      ${itemButton('remove', index, 'close', `Remove ${item.label}`)}
    </span>
  </li>`;
}

/**
 * @param {string} action
 * @param {number} index
 * @param {string} iconId
 * @param {string} label what a screen reader says for the button
 * @param {boolean} [disabled]
 */
function itemButton(action, index, iconId, label, disabled = false) {
  return html`<button
    type="button"
    class="item-btn"
    data-action="${action}"
    data-index="${index}"
    ${disabled ? html`disabled` : nothing}
  >
    ${icon(iconId)}<span class="sr-only">${label}</span>
  </button>`;
}

/**
 * @param {RouteItem} item
 * @param {boolean} missing
 * @param {number | null} metres
 */
function itemNote(item, missing, metres) {
  if (item.kind === 'point') return 'The route must pass here';
  if (missing) {
    return item.guess
      ? `Not on the map. Did you mean ${item.guess.label}?`
      : 'Not on the map. Correct the name or remove it.';
  }
  if (metres == null) return 'On the map';
  return metres < NOT_DRIVEN
    ? 'The drawn route does not use it: check the order, or remove it'
    : `${formatKm(metres)} on this road`;
}

/**
 * Re-drawing the list replaces its buttons, so put keyboard focus back on the matching button of this row.
 * @param {number} index
 * @param {string[]} actions the buttons to try, in order; disabled ones are skipped
 */
function focusRowButton(index, actions) {
  for (const action of actions) {
    const button = /** @type {HTMLButtonElement | null} */ (
      $('items').querySelector(`button[data-index="${index}"][data-action="${action}"]`)
    );
    if (button && !button.disabled) {
      button.focus();
      return;
    }
  }
}

/**
 * @param {number} index
 * @param {-1 | 1} step -1 moves it up the list, 1 down
 */
function moveItem(index, step) {
  const to = index + step;
  const items = draft.items;
  if (to < 0 || to >= items.length) return;
  [items[index], items[to]] = [items[to], items[index]];
  listChanged();
  say(`${items[to].label} is now number ${to + 1} of ${items.length}.`);
  focusRowButton(to, step < 0 ? ['up', 'down'] : ['down', 'up']);
}

/** @param {number} index */
function removeItem(index) {
  const [removed] = draft.items.splice(index, 1);
  if (removed === fixing) stopFixing();
  listChanged();
  say(`${removed.label} removed.`);
  if (draft.items.length) focusRowButton(Math.min(index, draft.items.length - 1), ['remove']);
  else $('h-roads').focus();
}

/** @param {number} index */
function useGuess(index) {
  const item = draft.items[index];
  if (item.kind !== 'road' || !item.guess) return;
  draft.items[index] = item.guess;
  if (item === fixing) stopFixing();
  listChanged();
  say(`Using ${item.guess.label}.`);
  focusRowButton(index, ['up', 'down', 'remove']);
}

/** The list changed: show it again, and any drawn route is out of date. */
function listChanged() {
  changed();
  renderItems();
}

/* ---------- adding or correcting a road ---------- */

function startAddRoad() {
  const input = field('addRoad');
  roadSuggestions = createSuggestions({
    input,
    list: $('roadOpts'),
    render: road => html`${road.label}`,
    onPick: addRoad,
  });
  input.addEventListener('input', showRoadSuggestions);
  input.addEventListener('keydown', event => {
    if (event.defaultPrevented) return; // the suggestion list used this key
    if (event.key === 'Enter') {
      event.preventDefault();
      const first = roadSuggestions.first();
      if (first) {
        roadSuggestions.clear();
        addRoad(first);
      }
    } else if (event.key === 'Escape' && fixing) {
      input.value = '';
      stopFixing();
    }
  });
}

function showRoadSuggestions() {
  const query = field('addRoad').value.trim();
  if (query.length < 2 || !roadMap) {
    roadSuggestions.clear();
    return;
  }
  roadSuggestions.show(roadMap.suggest(query, 6), query.length >= 3 ? 'No road with that name on the map.' : '');
}

/** @param {number} index */
function startFixing(index) {
  fixing = draft.items[index];
  $('addRoadLabel').textContent = `Correct the name of ${fixing.label}`;
  const input = field('addRoad');
  input.value = fixing.label;
  input.focus();
  showRoadSuggestions();
}

function stopFixing() {
  fixing = null;
  $('addRoadLabel').textContent = 'Add a road';
}

/**
 * Add a road at the end of the list, or put it in place of the road being corrected.
 * @param {RouteItem} road
 */
function addRoad(road) {
  const at = fixing ? draft.items.indexOf(fixing) : -1;
  if (at >= 0) draft.items[at] = road;
  else draft.items.push(road);
  stopFixing();
  field('addRoad').value = '';
  listChanged();
  say(at >= 0 ? `Changed to ${road.label}.` : `${road.label} added as number ${draft.items.length}.`);
}

/* ---------- drawing ---------- */

/** Something changed: a route drawn before no longer matches what is on screen. */
function changed() {
  draft.route = null;
  draft.back = null;
  setHTML($('warn'), nothing);
  clearMessage($('drawMsg'));
  events.onCleared();
  events.onChange();
}

/** Wait until the browser has shown the latest message (finding a route keeps the phone busy for a moment). */
const afterPaint = () => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));

async function drawRoute() {
  const button = $('drawBtn');
  const message = $('drawMsg');
  if (isBusy(button)) return;
  if (!draft.from || !draft.to) {
    // name the box still to fill (the other one may be done)
    const text =
      !draft.from && !draft.to
        ? 'Choose where the route starts and ends: type a rank or place, or use the map button next to each box.'
        : `Choose where the route ${draft.from ? 'ends' : 'starts'} in “${END_BOX[draft.from ? 'to' : 'from']}”: ` +
          'type a rank or place and pick it from the list, or use the map button next to the box.';
    showMessage(message, text, 'bad');
    field(draft.from ? 'to' : 'from').focus();
    return;
  }
  setBusy(button, true);
  showMessage(message, 'Drawing the route…');
  await afterPaint();
  try {
    findRoute();
  } finally {
    setBusy(button, false);
  }
}

function findRoute() {
  const message = $('drawMsg');
  const usable = usableItems();
  const route = roadMap.route(draft.from.p, draft.to.p, usable);
  if (!route.ok) {
    changed();
    renderItems();
    showMessage(message, route.error, 'bad');
    return;
  }
  const wantBack = field('back').checked;
  draft.route = route;
  draft.back = wantBack ? roadMap.route(draft.to.p, draft.from.p, [...usable].reverse()) : null;
  const unused = roadsNotDriven(draft);
  showMessage(
    message,
    drawSummary(route, draft.back, usable, draft.items.length - usable.length, unused.route.length),
    unused.route.length || unused.back.length ? 'info' : 'good',
  );
  setHTML(
    $('warn'),
    html`${notDrivenNote(unused)} ${offListNote(route, '')}
    ${draft.back?.ok ? offListNote(draft.back, 'Way back: ') : nothing}`,
  );
  renderItems();
  events.onChange();
  fitToDraft();
  events.onDrawn(draft);
}

/**
 * The listed roads the drawn line does not use, named, in one line each for the route and the way back. Nothing when
 * it uses them all.
 * @param {{ route: string[], back: string[] }} unused
 */
function notDrivenNote(unused) {
  const line = (/** @type {string} */ lead, /** @type {string[]} */ names) =>
    names.length
      ? html`<li>
          ${lead} does not use ${andList(names)}. Check the order of the roads, or remove
          ${names.length > 1 ? 'them' : 'it'}.
        </li>`
      : nothing;
  return html`${line('The drawn route', unused.route)} ${line('The way back', unused.back)}`;
}

/** "A", "A and B", "A, B and C" */
export const andList = (/** @type {string[]} */ names) =>
  names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names.join('');

/** A stretch on roads the permit does not list is pointed out one by one only when it is this long (metres): shorter
    ones are the link roads any route needs to join the listed roads. */
const GAP_WARN = 300;

/**
 * Roads the permit does not list, in one line ("1.5 km on short link roads the permit does not list, shown in gold on
 * the map"), with the long stretches folded under it. Nothing when every stretch is short.
 * @param {RouteResult} route
 * @param {string} lead "Way back: " for the way back
 */
function offListNote(route, lead) {
  const long = (route.gaps ?? []).filter(gap => gap.m >= GAP_WARN);
  if (!long.length) return nothing;
  const total = formatKm(route.offList ?? long.reduce((sum, gap) => sum + gap.m, 0));
  return html`<li>
    <span>${lead}${total} on roads the permit does not list, shown in gold on the map.</span>
    <details class="gaps">
      <summary>Where (${long.length})</summary>
      <ul>
        ${long.map(
          gap =>
            html`<li>
              Between ${gap.after} and ${gap.before}: ${formatKm(gap.m)}${
                gap.roads.length ? html` (${gap.roads.slice(0, 3).join(', ')})` : nothing
              }
            </li>`,
        )}
      </ul>
      <p>If the permit names other roads there, add them or check the order.</p>
    </details>
  </li>`;
}

/**
 * What was drawn, in one sentence: "10.4 km, along 3 roads from the permit. Way back: 10.9 km." (or, for a riders'
 * way, "10.4 km, through the 14 points where riders rode."). Roads it does not use are not counted ("along 2 of the
 * 3 roads"): the list and the note under it name them.
 * @param {RouteResult} route
 * @param {RouteResult | null} back
 * @param {RouteItem[]} usable
 * @param {number} leftOut roads not on the map
 * @param {number} unused roads on the map that the line does not use
 */
function drawSummary(route, back, usable, leftOut, unused) {
  if (draft.source?.kind === 'riders') {
    const points = usable.filter(item => item.kind === 'point').length;
    return `${formatKm(route.length_m)}, through the ${points} points where riders rode.`;
  }
  const roads = usable.filter(item => item.kind === 'road').length;
  let text = unused
    ? `${formatKm(route.length_m)}, along ${roads - unused} of the ${roads} roads from the permit`
    : `${formatKm(route.length_m)}, along ${roads} road${roads === 1 ? '' : 's'} from the permit`;
  if (leftOut) text += ` (${leftOut} not on the map, left out)`;
  if (!back) return `${text}.`;
  if (back.ok) return `${text}. Way back: ${formatKm(back.length_m)}.`;
  return `${text}. The way back could not follow these roads: ${back.error}`;
}

function fitToDraft() {
  const points = draft.route ? draft.route.coords : [draft.from?.p, draft.to?.p].filter(Boolean);
  events.fit(points);
}
