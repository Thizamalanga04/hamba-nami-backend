/* Your trips on screen: the "Your trips" chips on home, the Save star on the route preview, and the list of your trips
   (from the menu, or the "All trips" chip) where a trip is planned, renamed or deleted. Trips are counted by the pure
   functions in trips.js and backed up to the rider's account by tripsync.js.
   Kept on the phone: 'trips' (the trips) and 'tripTimes' (their start hours, never sent anywhere). */
import { say } from '../shared/announce.js';
import { checkPlace, LIMITS } from '../shared/community-rules.js';
import { $ } from '../shared/dom.js';
import { html, icon, nothing, setHTML } from '../shared/html.js';
import { toast } from '../shared/toast.js';
import { requireSignIn } from './account.js';
import { chooseDestination } from './actions.js';
import { dialogHistory } from './nav.js';
import { invalidate, onRender } from './render.js';
import { S, storage } from './state.js';
import { shortName } from './trip.js';
import * as T from './trips.js';
import { backupChanged, backupStatus, startBackup } from './tripsync.js';

/** @typedef {import('../shared/community-rules.js').Trip} Trip */

/** Start hours of each trip (trips.js TripTimes): on this phone only. */
let times = /** @type {import('./trips.js').TripTimes} */ ({});

/* ---------- keeping the trips ---------- */

/**
 * Keep a new list of trips: on screen, on the phone, and (when it is a change made here) in the backup.
 * @param {Trip[]} trips
 * @param {{ startHours?: import('./trips.js').TripTimes, changed?: boolean }} [options]
 *   changed: false for trips read from the backup, which do not need writing back
 */
function keep(trips, { startHours = times, changed = true } = {}) {
  S.trips = trips;
  times = T.checkTimes(startHours, trips);
  storage.set('trips', trips);
  storage.set('tripTimes', times);
  if (changed) backupChanged();
  invalidate();
}

/** The trip on screen now (its start, destination, and where the rider is), made safe to keep; null when none. */
function currentEnds() {
  const to = checkPlace(S.to);
  const from = S.from ? checkPlace(S.from) : null;
  if (!to || (S.from && !from)) return null;
  return { from, to, here: S.gps === 'on' && S.here ? S.here.p : null };
}

const byId = (/** @type {string | undefined} */ id) => S.trips.find(t => t.id === id) || null;

/** What a trip is called: the rider's own name for it, else its destination. */
export const tripName = (/** @type {Trip} */ trip) => trip.name || shortName(trip.to.name);

/** Plan a trip (open the route preview) from where it starts: its chosen start, or where the rider is. */
export function planTrip(/** @type {Trip} */ trip) {
  S.from = trip.from;
  chooseDestination(trip.to);
}

/** The trip the rider probably takes about now (trips.js likelyNow), or null. */
export function likelyTrip() {
  const now = new Date();
  const here = S.gps === 'on' && S.here ? S.here.p : null;
  return T.likelyNow({ trips: S.trips, times }, { hour: now.getHours(), here });
}

/** Go now was pressed: count the trip, so trips that repeat come back by themselves. Called by views/ride.js. */
export function noteTripStarted() {
  const ends = currentEnds();
  if (!ends) return;
  const now = new Date();
  const next = T.noteTrip({ trips: S.trips, times }, ends, { day: T.dayNumber(now), hour: now.getHours() });
  keep(next.trips, { startHours: next.times });
}

/* ---------- home: "Your trips" ---------- */

/** The trips shown on home: saved ones first, then trips that repeat. */
export const homeTrips = () => T.yourTrips(S.trips).slice(0, T.TRIPS.chips);

/** "Your trips" on home (#trips): one tap plans a trip, and "All trips" opens the list. Called by views/home.js. */
export function renderTripsRow() {
  const box = $('trips');
  const list = homeTrips();
  box.hidden = !list.length;
  if (!list.length) return;
  setHTML(
    box,
    html`<h2 class="cap eyebrow" id="tripsCap">Your trips</h2>
      <div class="chiprow" role="group" aria-labelledby="tripsCap">
        ${list.map(
          t =>
            html`<button type="button" class="cc" data-action="trip" data-id="${t.id}">
              ${icon(t.saved ? 'star-on' : 'hist')}<span class="clip">${tripName(t)}</span
              ><span class="sr-only">${t.saved ? ', saved' : ', a trip you repeat'}</span>
            </button>`,
        )}<button type="button" class="cc" data-action="trips">${icon('star')}All trips</button>
      </div>`,
  );
}

/* ---------- the route preview: Save ---------- */

/** The Save star in the route preview shows whether this trip is saved. */
function renderSave() {
  if (S.view !== 'preview') return;
  const ends = currentEnds();
  const trip = ends && T.findTrip(S.trips, ends);
  const saved = !!(trip && trip.saved);
  const btn = $('saveTrip');
  btn.setAttribute('aria-pressed', String(saved));
  setHTML(
    btn,
    html`${icon(saved ? 'star-on' : 'star', 'inline')}<span class="btn-word">${saved ? 'Saved' : 'Save'}</span>`,
  );
}

function toggleSaved() {
  const ends = currentEnds();
  if (!ends) return;
  const trip = T.findTrip(S.trips, ends);
  const result = T.setSaved(S.trips, ends, !(trip && trip.saved));
  if ('error' in result) {
    toast(result.error);
    return;
  }
  keep(result.trips);
  toast(
    result.trip && result.trip.saved ? 'Trip saved. Find it on home under Your trips.' : 'Trip not saved any more.',
  );
}

/* ---------- the list of your trips (<dialog id="tripsDlg">) ---------- */

/** The row being renamed, or asked about before deleting; null while the list is just a list. */
let editing = /** @type {{ id: string, mode: 'rename' | 'delete' } | null} */ (null);
/** where keyboard focus was when the list opened; it goes back there */
let returnFocus = /** @type {HTMLElement | null} */ (null);
/** the list was closed by the phone's Back button (its history entry is already gone) */
let closedByBack = false;
/** @type {(() => void) | null} called once the list is closed and its history entry is gone */
let afterClose = null;

const listDialog = () => /** @type {HTMLDialogElement} */ ($('tripsDlg'));

/** Focus a control in the list, if it is there. */
function focusIn(/** @type {string} */ selector) {
  const el = /** @type {HTMLElement | null} */ (listDialog().querySelector(selector));
  if (el) el.focus();
}

/** Where the trip starts, in words. */
function startWords(/** @type {Trip} */ trip) {
  const from = `from ${trip.from ? shortName(trip.from.name) : 'your location'}`;
  return trip.name ? `To ${shortName(trip.to.name)}, ${from}` : from[0].toUpperCase() + from.slice(1);
}

/** The line about the backup, at the top of the list. */
function backupLine() {
  const status = backupStatus();
  if (status.state === 'guest') {
    return html`<p class="fine">${icon('shield', 'inline')}Your trips are kept on this phone. Log in to keep them if you
        change phones.</p>
      <button type="button" class="btn ghost" data-action="trips-sign-in">${icon('key', 'inline')}Log in</button>`;
  }
  if (status.state === 'off') {
    return html`<p class="fine">${icon('shield', 'inline')}Your trips are kept on this phone. Turn on backup in your
      profile to keep them if you change phones.</p>`;
  }
  if (status.state === 'problem') {
    return html`<p class="fine">${icon('report', 'inline')}Not backed up yet. ${status.message}</p>`;
  }
  return status.state === 'saved'
    ? html`<p class="fine">${icon('check', 'inline')}Backed up to your account.</p>`
    : html`<p class="fine">${icon('update', 'inline')}Backing up to your account…</p>`;
}

/** One trip in the list: plan, rename, delete; or its rename form; or "Delete this trip?". */
function row(/** @type {Trip} */ trip) {
  const name = tripName(trip);
  const id = trip.id;
  if (editing && editing.id === id && editing.mode === 'rename') {
    return html`<li class="td-row">
      <form class="td-form" data-id="${id}">
        <label for="tdName">Name for this trip</label>
        <input
          id="tdName"
          name="name"
          value="${trip.name || ''}"
          placeholder="${shortName(trip.to.name)}"
          maxlength="${LIMITS.placeName}"
          autocomplete="off"
          enterkeyhint="done"
        />
        <div class="btn-row">
          <button type="button" class="btn ghost" data-action="trip-edit-cancel">Cancel</button
          ><button type="submit" class="btn solid">Save name</button>
        </div>
      </form>
    </li>`;
  }
  if (editing && editing.id === id && editing.mode === 'delete') {
    const backedUp = backupStatus().state !== 'guest' && backupStatus().state !== 'off';
    return html`<li class="td-row" role="group" aria-labelledby="tdAsk">
      <p id="tdAsk" class="td-ask">
        <b>Delete ${name}?</b> Hamba nami forgets this trip on this phone${backedUp ? ' and in your backup' : ''}.
      </p>
      <div class="btn-row">
        <button type="button" class="btn ghost" data-action="trip-edit-cancel">Keep</button
        ><button type="button" class="btn danger" data-action="trip-delete-yes" data-id="${id}">Delete</button>
      </div>
    </li>`;
  }
  return html`<li class="td-row">
    <div class="td-what">
      <span class="lic">${icon(trip.saved ? 'star-on' : 'hist')}</span>
      <span class="lt"><b>${name}</b><small>${startWords(trip)}</small></span>
    </div>
    <div class="td-btns">
      <button type="button" class="btn solid" data-action="trip" data-id="${id}">
        ${icon('go', 'inline')}Plan<span class="sr-only"> ${name}</span></button
      ><button type="button" class="btn ghost" data-action="trip-rename" data-id="${id}">
        Rename<span class="sr-only"> ${name}</span></button
      ><button type="button" class="btn danger" data-action="trip-delete" data-id="${id}">
        Delete<span class="sr-only"> ${name}</span>
      </button>
    </div>
  </li>`;
}

/** @param {string} title @param {string} id @param {Trip[]} trips */
const group = (title, id, trips) =>
  trips.length
    ? html`<h3 class="cap eyebrow" id="${id}">${title}</h3>
        <ul class="td-list" aria-labelledby="${id}">
          ${trips.map(row)}
        </ul>`
    : nothing;

const EMPTY = html`<div class="td-empty">
  <p><b>No trips yet.</b></p>
  <p>Tap ${icon('star', 'inline')}<b>Save</b> on a route to keep it here.</p>
  <p>A trip you take on two different days shows here by itself, and on home under Your trips.</p>
</div>`;

/** Draw the list while it is open. Runs after every redraw: setHTML leaves it alone when nothing changed. */
function renderList() {
  if (!listDialog().open) return;
  setHTML($('tdBackup'), backupLine());
  const list = T.yourTrips(S.trips);
  setHTML(
    $('tdList'),
    list.length
      ? html`${group(
          'Saved',
          'tdSaved',
          list.filter(t => t.saved),
        )}${group(
          'Trips you repeat',
          'tdRepeat',
          list.filter(t => !t.saved),
        )}`
      : EMPTY,
  );
}

function openList() {
  const dlg = listDialog();
  editing = null;
  if (dlg.open) return;
  setHTML(
    dlg,
    html`<div class="td">
      <div class="td-head">
        <h2 id="tripsDlg-title" tabindex="-1">${icon('star-on')}Your trips</h2>
        <button type="button" class="icon-btn" data-action="trips-close" aria-label="Close">${icon('close')}</button>
      </div>
      <div id="tdBackup" class="td-backup"></div>
      <div id="tdList"></div>
    </div>`,
  );
  returnFocus = /** @type {HTMLElement | null} */ (document.activeElement);
  dlg.showModal();
  renderList();
  $('tripsDlg-title').focus();
  // the phone's Back button closes the list, not the screen behind it
  dialogHistory.push(() => {
    closedByBack = true;
    dlg.close();
  });
}

/** Close the list, if open, and wait until its history entry is gone (so the next screen's entry is not lost). */
function closeList() {
  const dlg = listDialog();
  if (!dlg.open) return Promise.resolve();
  return new Promise(resolve => {
    afterClose = () => resolve(undefined);
    dlg.close();
  });
}

/** End renaming or the delete question, and put focus back on the button that started it. */
function stopEditing() {
  if (!editing) return;
  const { id, mode } = editing;
  editing = null;
  renderList();
  focusIn(`[data-action="trip-${mode}"][data-id="${id}"]`);
}

function wireList() {
  const dlg = listDialog();
  dlg.addEventListener('close', () => {
    editing = null;
    const popped = closedByBack ? undefined : dialogHistory.pop();
    closedByBack = false;
    const back = returnFocus;
    returnFocus = null;
    if (back && back.isConnected && back !== document.body) back.focus({ preventScroll: true });
    const done = afterClose;
    afterClose = null;
    Promise.resolve(popped).then(() => {
      if (done) done();
    });
  });
  // Escape while renaming or asking ends that, not the whole list
  dlg.addEventListener('cancel', e => {
    if (!editing) return;
    e.preventDefault();
    stopEditing();
  });
  // a tap on the dimmed backdrop (the dialog element itself; its content fills it) closes the list
  dlg.addEventListener('click', e => {
    if (e.target === dlg) dlg.close();
  });
  dlg.addEventListener('submit', e => {
    e.preventDefault();
    const form = /** @type {HTMLFormElement} */ (e.target);
    const id = form.dataset.id || '';
    const input = /** @type {HTMLInputElement} */ (form.elements.namedItem('name'));
    keep(T.renameTrip(S.trips, id, input.value));
    const trip = byId(id);
    editing = null;
    renderList();
    focusIn(`[data-action="trip-rename"][data-id="${id}"]`);
    if (trip) say(`Renamed: ${tripName(trip)}`);
  });
}

/* ---------- start ---------- */

/** Start-up: load the trips, draw the Save star and the list on every redraw, follow sign-in for the backup. */
export function startTrips() {
  S.trips = T.checkTrips(storage.get('trips', []));
  times = T.checkTimes(storage.get('tripTimes', {}), S.trips);
  wireList();
  onRender(renderSave);
  onRender(renderList);
  startBackup(trips => keep(trips, { changed: false }));
}

/** Taps on trips (home chips, the Save star, the list). */
export const tripActions = {
  /** the list of your trips (menu, or "All trips" on home) */
  trips: openList,
  /** plan a trip (a chip on home, or Plan in the list) */
  trip(/** @type {DOMStringMap} */ d) {
    const trip = byId(d.id);
    if (trip) closeList().then(() => planTrip(trip));
  },
  'save-trip': toggleSaved,
  'trip-rename'(/** @type {DOMStringMap} */ d) {
    if (!byId(d.id)) return;
    editing = { id: /** @type {string} */ (d.id), mode: 'rename' };
    renderList();
    const input = /** @type {HTMLInputElement | null} */ (listDialog().querySelector('#tdName'));
    if (input) {
      input.focus();
      input.select();
    }
  },
  'trip-delete'(/** @type {DOMStringMap} */ d) {
    if (!byId(d.id)) return;
    editing = { id: /** @type {string} */ (d.id), mode: 'delete' };
    renderList();
    focusIn('[data-action="trip-edit-cancel"]');
  },
  'trip-edit-cancel': stopEditing,
  'trip-delete-yes'(/** @type {DOMStringMap} */ d) {
    const trip = byId(d.id);
    editing = null;
    if (!trip) return;
    const shown = T.yourTrips(S.trips);
    const at = shown.indexOf(trip);
    const next = T.removeTrip({ trips: S.trips, times }, trip.id);
    keep(next.trips, { startHours: next.times });
    renderList();
    // focus the trip that took its place in the list, else the one before, else the title
    const after = shown[at + 1] || shown[at - 1];
    if (after) focusIn(`[data-action="trip"][data-id="${after.id}"]`);
    else $('tripsDlg-title').focus();
    say(`${tripName(trip)} deleted`);
  },
  'trips-close'() {
    closeList();
  },
  'trips-sign-in'() {
    closeList().then(() => requireSignIn('Log in to keep your trips if you change phones.'));
  },
};
