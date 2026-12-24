/* Coverage: where in South Africa the taxi routes are known, and where riders need them. Like a map on the office wall
   with pins in it, three parts:
     - By province: a table of what riders asked for, the routes they sent, the permit routes published and what
       riders decided about the lines there, sorted so the province that needs the owner most is on top;
     - Most asked areas: the ~5 km areas riders asked for routes in (the only place an ask carries), each with a link
       to OpenStreetMap to see where it is;
     - Routes sent by riders: taxi routes riders recorded on a ride and sent ("Add a taxi route I ride"). Opening one
       draws it on the map (outside Durban there is no street map yet: the line is drawn on the plain background),
       and the owner can download it as a GPX file (made on this page) or delete it.
   Place names and sign words come from riders: they are shown as plain text, never as markup. */
import { $, delegate, download, reducedMotion } from '../shared/dom.js';
import { html, icon, nothing, setHTML } from '../shared/html.js';
import { openDialog } from '../shared/dialog.js';
import { FetchError } from '../shared/fetch.js';
import { toast } from '../shared/toast.js';
import { PROVINCE_NAMES } from '../shared/provinces.js';
import { coverage, deleteRoute, explainError, isGone, isNotLiveSite, route as getRoute } from './api.js';
import { clearMessage, formatDate, formatKm, showMessage } from './feedback.js';
import { inStreetMap } from './ownermap.js';
import { onView } from './shell.js';

/** @typedef {import('./api.js').Coverage} Coverage */
/** @typedef {import('./api.js').SentRoute} SentRoute */
/** @typedef {import('../geo.js').LngLat} LngLat */
/** @typedef {SentRoute & { pts: LngLat[] }} OpenRoute */

/**
 * One province's row in the table.
 * @typedef {object} ProvinceRow
 * @property {string} code
 * @property {string} name
 * @property {number} asks
 * @property {number} routes
 * @property {number} published
 * @property {number} confirmed
 * @property {number} disputed
 * @property {number} open
 */

/**
 * What Coverage tells the rest of the page.
 * @typedef {object} CoverageEvents
 * @property {() => void} onChange what the map shows changed
 * @property {() => void} onSummary the coverage loaded again, or failed to (the overview tile shows its summary)
 * @property {(points: number[][]) => void} fit show these points on the map
 * @property {(shown: boolean) => void} showMap a route was opened (true: the map is needed) or closed (false)
 */

/** The table's number columns: the words, the icon before them, and what each means. */
const COLUMNS = /** @type {const} */ ([
  { key: 'asks', icon: 'pin', words: 'Asked', means: 'riders asked for routes there' },
  { key: 'routes', icon: 'road', words: 'Sent by riders', means: 'taxi routes riders recorded and sent' },
  { key: 'published', icon: 'doc', words: 'Permit routes', means: 'routes you published from a taxi permit' },
  { key: 'confirmed', icon: 'check', words: 'Confirmed', means: 'lines riders say are right' },
  { key: 'disputed', icon: 'warn', words: 'Check', means: 'lines riders say may be wrong' },
  { key: 'open', icon: 'vote', words: 'Open', means: 'lines with votes, not decided yet' },
]);

/** @type {Coverage | null} */
let report = null;
/** @type {'locked' | 'loading' | 'ok' | 'error' | 'local'} */
let listState = 'locked';
/** @type {OpenRoute | null} the route open on the map */
let open = null;
/** Counts loads, so a slow answer never replaces a newer one. */
let asked = 0;
/** @type {CoverageEvents} */
let events;
/** @type {ResizeObserver | null} watches the province table, to say "swipe" only when it does not fit */
let swipeWatch = null;

/**
 * Wire up the Coverage view. Call once when the page starts; it loads once the page can act as the owner.
 * @param {CoverageEvents} handlers
 */
export function startCoverage(handlers) {
  events = handlers;
  $('coverageRefresh').addEventListener('click', () => loadCoverage());
  // "Try again" under a load error: the same as the refresh button. It hides while loading, so keyboard focus moves
  // to the refresh button (the same action) rather than being lost
  $('coverageRetry').addEventListener('click', () => {
    $('coverageRefresh').focus();
    loadCoverage();
  });
  $('covProvince').addEventListener('change', () => renderRoutes());
  delegate($('v-coverage'), 'click', {
    'open-route': data => openRoute(data.id),
    'close-route': () => closeRoute(),
    gpx: () => downloadGpx(),
    'delete-route': () => confirmDelete(),
  });
  // leaving Coverage puts the open route away, and its line leaves the map
  onView((view, previous) => {
    if (previous === 'coverage' && view !== 'coverage' && open) closeRoute({ focus: false });
  });
  renderAll();
}

/**
 * The page has no owner access any more (the key was forgotten, or the server refused it): show the same calm
 * sentence as a page that never had access, ask the server for nothing, and keep no rider's route or area on the page.
 */
export function lockCoverage() {
  asked += 1; // a load still on its way is not shown
  if (open) closeRoute({ focus: false });
  report = null;
  listState = 'locked';
  $('coverageRefresh').hidden = true;
  swipeWatch?.disconnect();
  for (const id of ['covProvinces', 'covCells', 'covRoutes']) setHTML($(id), nothing);
  clearMessage($('covRoutesMsg'));
  renderAll();
}

/** The route open in Coverage, for the map (null when none is open). */
export const coverageView = () => open?.pts ?? null;

/**
 * For the overview: whether Coverage loaded, and the first province riders asked for routes in or sent routes from
 * (null only when riders have asked for nothing and sent nothing anywhere).
 * @returns {{ state: typeof listState, top: ProvinceRow | null }}
 */
export function coverageSummary() {
  if (listState !== 'ok' || !report) return { state: listState, top: null };
  return { state: 'ok', top: provinceRows(report).find(fromRiders) ?? null };
}

/** @param {string} code */
const provinceName = code => PROVINCE_NAMES[/** @type {keyof PROVINCE_NAMES} */ (code)] ?? 'Not known';

/** @param {unknown} n */
const count = n => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.round(n) : 0);

/**
 * How much a province needs the owner: riders asking and sending routes, less the permit routes already there.
 * @param {ProvinceRow} row
 */
const needOf = row => row.asks + row.routes - row.published;

/**
 * Did riders ask for routes in this province, or send any from it?
 * @param {ProvinceRow} row
 */
const fromRiders = row => row.asks + row.routes > 0;

/**
 * Every province, the one that needs the owner most first. Provinces riders asked nothing of and sent nothing from
 * always come last, however many permit routes they have (contract v0.17, section 6).
 * @param {Coverage} data
 * @returns {ProvinceRow[]}
 */
export function provinceRows(data) {
  return Object.keys(PROVINCE_NAMES)
    .map(code => {
      const p = /** @type {Record<string, unknown>} */ (data.provinces[code] ?? {});
      return {
        code,
        name: provinceName(code),
        asks: count(p.asks),
        routes: count(p.routes),
        published: count(p.published),
        confirmed: count(p.confirmed),
        disputed: count(p.disputed),
        open: count(p.open),
      };
    })
    .sort(
      (a, b) =>
        Number(fromRiders(b)) - Number(fromRiders(a)) ||
        needOf(b) - needOf(a) ||
        b.asks + b.routes - (a.asks + a.routes) ||
        a.name.localeCompare(b.name, 'en'),
    );
}

/* ---------- loading ---------- */

/** Load (or load again) the coverage: from any button, after a delete, or on access. The overview tile follows. */
export const loadCoverage = () => loadNow().finally(() => events?.onSummary());

async function loadNow() {
  const mine = ++asked;
  $('coverageRefresh').hidden = false;
  if (listState !== 'ok') {
    listState = 'loading';
    renderAll();
  }
  /** @type {Coverage} */
  let loaded;
  try {
    loaded = await coverage();
  } catch (error) {
    if (mine !== asked) return;
    report = null;
    listState = isNotLiveSite(error) ? 'local' : 'error';
    renderAll(isNotLiveSite(error) ? '' : explainError(error));
    if (!(error instanceof FetchError)) throw error; // a bug, not the network: let the error log keep it
    return;
  }
  if (mine !== asked) return;
  report = loaded;
  listState = 'ok';
  if (open && !report.routes.some(r => r.id === open.id)) closeRoute({ focus: false });
  renderAll();
}

/**
 * Show everything as it is now. Until the coverage is loaded, one sentence says why (once, not in each part).
 * @param {string} [why] why it could not load
 */
function renderAll(why = '') {
  if (listState !== 'ok' || !report) {
    const text = {
      locked: 'Coverage shows here once this page has owner access.',
      loading: 'Loading the coverage…',
      local: 'Coverage shows here on the live site.',
      error: `Could not load the coverage. ${why}`,
      ok: '',
    }[listState];
    showMessage($('coverageMsg'), text, listState === 'error' ? 'bad' : 'info');
    $('coverageRetry').hidden = listState !== 'error';
    $('covBody').hidden = true;
    fillFilter([]);
    return;
  }
  clearMessage($('coverageMsg'));
  $('coverageRetry').hidden = true;
  $('covBody').hidden = false;
  renderProvinces(provinceRows(report));
  renderCells();
  fillFilter(report.routes);
  renderRoutes();
}

/* ---------- by province ---------- */

/** @param {ProvinceRow[]} rows */
function renderProvinces(rows) {
  setHTML(
    $('covProvinces'),
    html`<div class="cov-table-wrap" role="region" aria-labelledby="h-cov-provinces" tabindex="0">
        <table class="cov-table">
          <thead>
            <tr>
              <th scope="col">Province</th>
              ${COLUMNS.map(
                col =>
                  html`<th scope="col" class="n">${icon(col.icon)}<span class="col-words">${col.words}</span></th>`,
              )}
            </tr>
          </thead>
          <tbody>
            ${rows.map(
              row => html`<tr class="${needOf(row) > 0 ? 'needs' : ''}" data-province="${row.code}">
                <th scope="row">${row.name}</th>
                ${COLUMNS.map(col => html`<td class="n num ${row[col.key] ? '' : 'zero'}">${row[col.key]}</td>`)}
              </tr>`,
            )}
          </tbody>
        </table>
      </div>
      <p class="fine cov-swipe" hidden>${icon('chevron')}Swipe the table sideways for more.</p>
      <p class="fine cov-sort">
        ${icon('arrow-up', 'inline')}On top: the provinces that need you most (many asks and routes sent, few permit
        routes). Provinces riders asked nothing of and sent nothing from come last.
      </p>
      <ul class="cov-key">
        ${COLUMNS.map(col => html`<li>${icon(col.icon)}<span><b>${col.words}</b>: ${col.means}.</span></li>`)}
        <li class="cov-key-edge">
          <span class="cov-edge" aria-hidden="true"></span
          ><span
            ><b>Gold edge</b>: riders asked for or sent more routes there than you have permit routes. Each permit
            route counts against one ask or one route sent.</span
          >
        </li>
      </ul>`,
  );
  // on a phone the headings show only their icons (the key under the table names them), so the table fits; if it
  // still does not (very big numbers), a line says to swipe it
  const wrap = /** @type {HTMLElement} */ ($('covProvinces').querySelector('.cov-table-wrap'));
  const hint = /** @type {HTMLElement} */ ($('covProvinces').querySelector('.cov-swipe'));
  const check = () => {
    hint.hidden = !(wrap.scrollWidth > wrap.clientWidth + 1);
  };
  swipeWatch?.disconnect();
  swipeWatch = new ResizeObserver(check);
  swipeWatch.observe(wrap);
}

/* ---------- most asked areas ---------- */

/**
 * A link to see a spot on OpenStreetMap.
 * @param {number} lat
 * @param {number} lng
 */
const osmLink = (lat, lng) =>
  `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=12/${lat.toFixed(4)}/${lng.toFixed(4)}`;

function renderCells() {
  const cells = report.cells.filter(
    cell => Array.isArray(cell?.c) && Number.isFinite(cell.c[0]) && Number.isFinite(cell.c[1]),
  );
  setHTML(
    $('covCells'),
    cells.length
      ? html`${cells.map(cell => {
          const [lng, lat] = cell.c;
          const near = `near ${lat.toFixed(2)}, ${lng.toFixed(2)}`;
          const asks = count(cell.asks);
          return html`<li class="cov-cell">
            ${icon('pin', 'cov-cell-icon')}
            <p class="cov-cell-text">
              <b>${provinceName(cell.province)}</b><small>${near} · ${asks} ask${asks === 1 ? '' : 's'}</small>
            </p>
            <a class="btn ghost small" href="${osmLink(lat, lng)}" target="_blank" rel="noopener">
              ${icon('map')}Open in OpenStreetMap<span class="sr-only"> (${near}, opens a new tab)</span>
            </a>
          </li>`;
        })}`
      : html`<li class="empty">
          ${icon('pin', 'empty-icon')}<span
            ><b>No rider has asked yet.</b> Share the app in a new area to start.</span
          >
        </li>`,
  );
}

/* ---------- routes sent by riders ---------- */

/**
 * The province filter: All, and each province riders sent routes from (with how many).
 * @param {SentRoute[]} routes
 */
function fillFilter(routes) {
  const select = /** @type {HTMLSelectElement} */ ($('covProvince'));
  const chosen = select.value;
  /** @type {Record<string, number>} */
  const per = {};
  for (const r of routes) per[r.province] = (per[r.province] ?? 0) + 1;
  const codes = Object.keys(PROVINCE_NAMES).filter(code => per[code]);
  setHTML(
    select,
    html`<option value="">All provinces (${routes.length})</option>
      ${codes.map(code => html`<option value="${code}">${provinceName(code)} (${per[code]})</option>`)}`,
  );
  select.value = codes.includes(chosen) ? chosen : '';
  select.disabled = !routes.length;
}

/** @param {SentRoute} r */
const routeName = r => `${r.from} → ${r.to}`;

/** @param {SentRoute} r */
const byWhom = r => (r.by === 'guest' ? 'From a guest' : 'From a rider');

function renderRoutes() {
  if (listState !== 'ok' || !report) return;
  const province = /** @type {HTMLSelectElement} */ ($('covProvince')).value;
  const routes = report.routes.filter(r => !province || r.province === province);
  let empty = html`<b>No rider has sent a route yet.</b> Riders send one with “Add a taxi route I ride” in the app.`;
  if (province && report.routes.length) empty = html`<b>No routes from ${provinceName(province)} yet.</b>`;
  setHTML(
    $('covRoutes'),
    routes.length
      ? html`${routes.map(
          r => html`<li>
            <button
              type="button"
              class="rv-open"
              data-action="open-route"
              data-id="${r.id}"
              ${open?.id === r.id ? html`aria-current="true"` : nothing}
            >
              ${icon('road', 'rv-icon')}
              <span class="rv-name"
                >${routeName(r)}<small
                  >${[
                    r.board ? `Sign: ${r.board}` : '',
                    provinceName(r.province),
                    formatKm(r.length_m),
                    formatDate(r.created),
                    byWhom(r),
                  ]
                    .filter(Boolean)
                    .join(' · ')}</small
                ></span
              >
            </button>
          </li>`,
        )}`
      : html`<li class="empty">${icon('road', 'empty-icon')}<span>${empty}</span></li>`,
  );
}

function markOpenRow() {
  for (const button of $('covRoutes').querySelectorAll('button[data-action="open-route"]')) {
    if (/** @type {HTMLElement} */ (button).dataset.id === open?.id) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
  }
}

/* ---------- one route ---------- */

/** @param {string} id */
async function openRoute(id) {
  const summary = report?.routes.find(r => r.id === id);
  if (!summary) return;
  const message = $('covRouteMsg');
  showMessage($('covRoutesMsg'), 'Loading the route…');
  /** @type {OpenRoute} */
  let loaded;
  try {
    loaded = /** @type {OpenRoute} */ (await getRoute(id));
  } catch (error) {
    if (isGone(error)) {
      await routeGone();
      return;
    }
    showMessage($('covRoutesMsg'), `Could not load the route. ${explainError(error)}`, 'bad');
    if (!(error instanceof FetchError)) throw error;
    return;
  }
  clearMessage($('covRoutesMsg'));
  clearMessage(message);
  const pts = loaded.pts.filter(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));
  open = { ...summary, ...loaded, pts };
  renderDetail();
  markOpenRow();
  events.onChange();
  if (pts.length) events.fit(pts);
  $('h-cov-route').focus({ preventScroll: true });
  $('covPane').scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
}

/** The server no longer has the route asked for (another phone deleted it, or it was the oldest and dropped). */
async function routeGone() {
  if (open) closeRoute({ focus: false });
  await loadCoverage();
  showMessage($('covRoutesMsg'), 'That route is not here any more: it was deleted, perhaps on another phone.');
  $('h-cov-routes').focus();
}

function renderDetail() {
  const r = open;
  const outside = !r.pts.every(inStreetMap);
  setHTML(
    $('covRoute'),
    html`<button type="button" class="btn ghost small phone-only cov-back" data-action="close-route">
        ${icon('back')}Back to the list
      </button>
      <h2 id="h-cov-route" tabindex="-1">${routeName(r)}</h2>
      <ul class="facts">
        <li>${icon('map')}<span>${provinceName(r.province)}</span></li>
        ${r.board ? html`<li>${icon('type')}<span>Words on the taxi’s sign: ${r.board}</span></li>` : nothing}
        ${formatKm(r.length_m) ? html`<li>${icon('road')}<span>${formatKm(r.length_m)}</span></li>` : nothing}
        <li>${icon('calendar')}<span>Sent ${formatDate(r.created)}</span></li>
        <li>${icon('users')}<span>${byWhom(r)}${r.by === 'guest' ? ' (no account)' : ''}</span></li>
      </ul>
      ${
        outside
          ? html`<p class="note cov-nomap">
              ${icon('info')}<span><b>No street map here yet.</b> The route is drawn on a plain background.</span>
            </p>`
          : nothing
      }
      <p class="fine">
        <span class="swatch sent" aria-hidden="true"></span>On the map: the rider’s route is blue, green where they
        got in and red where they got out.
      </p>
      <div class="rv-actions">
        <button type="button" class="btn ghost small" data-action="gpx">${icon('download')}Download GPX</button>
        <button type="button" class="btn danger small" data-action="delete-route">${icon('trash')}Delete</button>
        <button type="button" class="btn ghost small" data-action="close-route">${icon('close')}Close</button>
      </div>`,
  );
  if ($('covPane').hidden) {
    $('covPane').hidden = false;
    events.showMap(true);
  }
}

/**
 * Put the open route away.
 * @param {{ focus?: boolean }} [options] focus: put keyboard focus back on its row (or the list's heading)
 */
function closeRoute({ focus = true } = {}) {
  const id = open?.id;
  open = null;
  setHTML($('covRoute'), nothing);
  $('covPane').hidden = true;
  events.showMap(false);
  clearMessage($('covRouteMsg'));
  markOpenRow();
  events.onChange();
  if (!focus) return;
  const row = /** @type {HTMLElement | null} */ (
    [...$('covRoutes').querySelectorAll('button[data-action="open-route"]')].find(
      button => /** @type {HTMLElement} */ (button).dataset.id === id,
    )
  );
  (row ?? $('h-cov-routes')).focus();
}

/** @param {unknown} text */
const xml = text =>
  String(text ?? '').replace(
    /[<>&"']/g,
    c =>
      /** @type {Record<string, string>} */ ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[
        c
      ],
  );

/**
 * The route as a GPX file (for other map apps): its name, the sign words and the track. No times: the app keeps none.
 * @param {OpenRoute} r
 */
export function gpxOf(r) {
  const points = r.pts.map(([lng, lat]) => `      <trkpt lat="${lat}" lon="${lng}"></trkpt>`);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="Hamba nami" xmlns="http://www.topografix.com/GPX/1/1">',
    '  <trk>',
    `    <name>${xml(routeName(r))}</name>`,
    ...(r.board ? [`    <desc>Words on the taxi’s sign: ${xml(r.board)}</desc>`] : []),
    '    <trkseg>',
    ...points,
    '    </trkseg>',
    '  </trk>',
    '</gpx>',
    '',
  ].join('\n');
}

function downloadGpx() {
  if (!open) return;
  const safeId = open.id.replace(/[^A-Za-z0-9_-]/g, '');
  download(new Blob([gpxOf(open)], { type: 'application/gpx+xml' }), `hamba-nami-route-${safeId}.gpx`);
}

async function confirmDelete() {
  if (!open) return;
  const r = open;
  const answer = await openDialog({
    title: 'Delete this route?',
    body: html`<p><b>${routeName(r)}</b></p>
      <p>The route this rider sent is removed for good. Download the GPX first if you want to keep it.</p>`,
    buttons: [
      { label: 'Delete', value: 'delete', danger: true },
      { label: 'Keep it', value: 'keep', primary: true },
    ],
  });
  if (answer !== 'delete' || open?.id !== r.id) return;
  try {
    await deleteRoute(r.id);
  } catch (error) {
    // gone already (deleted from another phone): that is what the owner wanted
    if (!isGone(error)) {
      showMessage($('covRouteMsg'), `Could not delete it. ${explainError(error)}`, 'bad');
      if (!(error instanceof FetchError)) throw error;
      return;
    }
  }
  const rows = /** @type {HTMLElement[]} */ ([...$('covRoutes').querySelectorAll('[data-action="open-route"]')]);
  const at = rows.findIndex(row => row.dataset.id === r.id);
  closeRoute({ focus: false });
  if (report) report.routes = report.routes.filter(x => x.id !== r.id);
  renderAll();
  toast('Route deleted.');
  await loadCoverage();
  // the row is gone: keyboard focus goes to the next route, or to the list's heading
  const left = /** @type {HTMLElement[]} */ ([...$('covRoutes').querySelectorAll('[data-action="open-route"]')]);
  (left[Math.min(Math.max(at, 0), left.length - 1)] ?? $('h-cov-routes')).focus();
}
