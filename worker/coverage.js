/* Where Hamba nami has taxi routes, and where riders want them (v0.17): taxi routes riders rode and sent from
   anywhere in South Africa, asks for routes where the app has none yet, and the owner's Coverage page that sorts both
   by province beside the published lines and what riders decided.

   An ask never keeps where the rider was: only the middle of its 0.05-degree cell (about 5 km, community-rules.js
   cellOf), like a postcode instead of a street address. Each account asks once per cell.

   Records:
     route:<id>        SentRoute (the whole track, for the owner to look at)
     rsum:<id>         RouteSummary (the same without the track, for the Coverage list; the id sorts by time)
     meta:routes       how many routes are kept (at most LIMITS.routesKept; a new one pushes the oldest out)
     cell:<lng>,<lat>  Cell: how many accounts asked for routes there
     meta:cells        how many cells are kept (at most LIMITS.cellsKept; the least asked go)
   The account keeps the ids of its routes and its cells (Account.routes, Account.asks), so "Delete my account" finds
   them. */
import { checkAsk, checkNewRoute, LIMITS } from '../web/js/shared/community-rules.js';
import { PROVINCE_NAMES, provinceAt } from '../web/js/shared/provinces.js';
import { accountKey } from './accounts.js';
import { countUse, deleteMany, getMany, putMany, randomId, timeKey, usedUp } from './kv.js';
import { ok, refuse } from './reply.js';

/** @typedef {import('./kv.js').Storage} Storage */
/** @typedef {import('./reply.js').Reply} Reply */
/** @typedef {import('./accounts.js').Account} Account */
/** @typedef {import('./lines.js').PublishedLine} PublishedLine */
/** @typedef {import('../web/js/shared/community-rules.js').LngLat} LngLat */
/** @typedef {import('../web/js/shared/community-rules.js').Review} Review */

/**
 * A taxi route a rider rode and sent.
 * @typedef {object} SentRoute
 * @property {string} id
 * @property {string} acct who sent it
 * @property {'guest' | 'rider'} by sent with a guest pass or a rider's account
 * @property {string} province a code of PROVINCE_NAMES, where it starts
 * @property {string} from where the taxi starts, as the rider typed it
 * @property {string} to where it goes
 * @property {string} board the words on the taxi's sign ('' when not given)
 * @property {LngLat[]} pts
 * @property {number} length_m
 * @property {number} created ms
 */

/**
 * @typedef {Omit<SentRoute, 'acct' | 'pts'> & { a: LngLat, b: LngLat }} RouteSummary a, b: first and last point
 */

/**
 * @typedef {object} Cell
 * @property {LngLat} c the middle of the cell
 * @property {string} province
 * @property {number} n how many accounts asked here
 * @property {number} at ms, the last ask
 */

const ROUTE = 'route:';
const SUMMARY = 'rsum:';
const ROUTE_COUNT = 'meta:routes';
const CELL = 'cell:';
const CELL_COUNT = 'meta:cells';
/** The owner's Coverage page lists at most this many cells and routes. */
const CELLS_LISTED = 200;
const ROUTES_LISTED = 500;
/** Route ids: <9 characters of time>-<6 random>, so they sort oldest to newest. */
export const ROUTE_ID = /^[0-9a-z]{9}-[0-9a-z]{6}$/;

const BLOCKED = 'This account may not send routes any more.';
const GONE = 'That route is not here any more.';

/** @param {LngLat} c */
const cellKey = c => `${c[0].toFixed(3)},${c[1].toFixed(3)}`;

/**
 * How many records a counter says there are; counted again from the records if it is ever missing.
 * @param {Storage} storage
 * @param {string} key
 * @param {string} prefix
 * @returns {Promise<number>}
 */
async function countOf(storage, key, prefix) {
  const count = await storage.get(key);
  return typeof count === 'number' ? count : (await storage.list({ prefix })).size;
}

/* ---------- what riders send ---------- */

/**
 * Delete routes riders sent, and their ids from the accounts that sent them (so an account's list holds only routes
 * that are still here). The caller keeps the count.
 * @param {Storage} storage
 * @param {string[]} ids
 */
async function dropRoutes(storage, ids) {
  /** @type {Map<string, SentRoute>} */
  const routes = await getMany(
    storage,
    ids.map(id => ROUTE + id),
  );
  /** @type {Map<string, string[]>} account id -> its route ids that go */
  const bySender = new Map();
  for (const route of routes.values()) bySender.set(route.acct, [...(bySender.get(route.acct) || []), route.id]);
  /** @type {Map<string, Account>} */
  const senders = await getMany(storage, [...bySender.keys()].map(accountKey));
  /** @type {Map<string, Account>} */
  const changed = new Map();
  for (const [key, sender] of senders) {
    const going = bySender.get(sender.id) || [];
    changed.set(key, { ...sender, routes: (sender.routes || []).filter(id => !going.includes(id)) });
  }
  await putMany(storage, changed);
  await deleteMany(storage, [...ids.map(id => ROUTE + id), ...ids.map(id => SUMMARY + id)]);
}

/**
 * POST /api/routes: a taxi route the rider rode, anywhere in South Africa (checkNewRoute).
 * @param {Storage} storage
 * @param {Account} account a rider's or a guest pass
 * @param {unknown} body { pts, from, to, board? }
 * @param {number} now
 * @returns {Promise<Reply>} { ok, id, province }
 */
export async function sendRoute(storage, account, body, now) {
  if (account.blocked) return refuse(403, BLOCKED);
  const checked = checkNewRoute(body);
  if ('error' in checked) return refuse(400, checked.error);
  if (await usedUp(storage, 'route', account.id, now)) {
    return refuse(429, 'You sent many routes today. Thank you! Try again tomorrow.');
  }
  await countUse(storage, 'route', account.id, now);

  const id = `${timeKey(now)}-${randomId(6)}`;
  const { pts, length_m, from, to, board, province } = checked;
  const by = account.role === 'guest' ? 'guest' : 'rider';
  /** @type {SentRoute} */
  const route = { id, acct: account.id, by, province, from, to, board, pts, length_m, created: now };
  /** @type {RouteSummary} */
  const summary = { id, province, from, to, board, length_m, created: now, by, a: pts[0], b: pts[pts.length - 1] };
  const count = (await countOf(storage, ROUTE_COUNT, SUMMARY)) + 1;
  await storage.put({
    [ROUTE + id]: route,
    [SUMMARY + id]: summary,
    [accountKey(account.id)]: { ...account, routes: [...(account.routes || []), id] },
  });
  if (count > LIMITS.routesKept) {
    const oldest = [...(await storage.list({ prefix: SUMMARY, limit: count - LIMITS.routesKept })).keys()];
    await dropRoutes(
      storage,
      oldest.map(key => key.slice(SUMMARY.length)),
    );
  }
  await storage.put(ROUTE_COUNT, Math.min(count, LIMITS.routesKept));
  return ok({ ok: true, id, province });
}

/**
 * Keep at most LIMITS.cellsKept cells: the least asked go (the oldest of those first), never `keep`.
 * @param {Storage} storage
 * @param {number} count
 * @param {string} keep the key of the cell just asked for
 * @returns {Promise<number>} the count afterwards
 */
async function dropCells(storage, count, keep) {
  if (count <= LIMITS.cellsKept) return count;
  /** @type {Map<string, Cell>} */
  const cells = await storage.list({ prefix: CELL });
  const over = [...cells]
    .filter(([key]) => key !== keep)
    .sort(([, a], [, b]) => a.n - b.n || a.at - b.at)
    .slice(0, cells.size - LIMITS.cellsKept)
    .map(([key]) => key);
  await deleteMany(storage, over);
  return cells.size - over.length;
}

/**
 * POST /api/asks: ask for routes where the app has none yet. Only the cell is kept (checkAsk), never the point. An
 * account asks once per cell: asking again there changes nothing ({ already: true }).
 * @param {Storage} storage
 * @param {Account} account
 * @param {unknown} body { p: [lng, lat] }
 * @param {number} now
 * @returns {Promise<Reply>} { ok, province, already? }
 */
export async function ask(storage, account, body, now) {
  if (account.blocked) return refuse(403, BLOCKED);
  const checked = checkAsk(body);
  if ('error' in checked) return refuse(400, checked.error);
  const { c, province } = checked;
  const key = cellKey(c);
  /** @type {Cell | undefined} */
  const cell = await storage.get(CELL + key);
  const asks = account.asks || [];
  if (cell && asks.includes(key)) return ok({ ok: true, province, already: true });
  if (await usedUp(storage, 'ask', account.id, now)) {
    return refuse(429, 'You asked many times today. Thank you! Try again tomorrow.');
  }
  await countUse(storage, 'ask', account.id, now);

  const count = (await countOf(storage, CELL_COUNT, CELL)) + (cell ? 0 : 1);
  await storage.put({
    [CELL + key]: cell ? { ...cell, n: cell.n + 1, at: now } : { c, province, n: 1, at: now },
    [accountKey(account.id)]: { ...account, asks: [...asks.filter(k => k !== key), key] },
  });
  await storage.put(CELL_COUNT, await dropCells(storage, count, CELL + key));
  return ok({ ok: true, province });
}

/**
 * Take an account's asks back: each of its cells counts one fewer (and goes at none).
 * @param {Storage} storage
 * @param {string[]} keys cell keys
 */
async function unask(storage, keys) {
  /** @type {Map<string, Cell>} */
  const cells = await getMany(
    storage,
    keys.map(key => CELL + key),
  );
  if (!cells.size) return;
  const empty = [...cells].filter(([, cell]) => cell.n <= 1).map(([key]) => key);
  for (const [key, cell] of cells) if (cell.n > 1) await storage.put(key, { ...cell, n: cell.n - 1 });
  await deleteMany(storage, empty);
  if (empty.length)
    await storage.put(CELL_COUNT, Math.max(0, (await countOf(storage, CELL_COUNT, CELL)) - empty.length));
}

/**
 * Before an account is deleted: the routes it sent and its asks go too.
 * @param {Storage} storage
 * @param {Account} account
 */
export async function forgetSent(storage, account) {
  const ids = account.routes || [];
  const held = await getMany(
    storage,
    ids.map(id => SUMMARY + id),
  );
  await deleteMany(storage, [...ids.map(id => ROUTE + id), ...ids.map(id => SUMMARY + id)]);
  if (held.size) {
    await storage.put(ROUTE_COUNT, Math.max(0, (await countOf(storage, ROUTE_COUNT, SUMMARY)) - held.size));
  }
  await unask(storage, account.asks || []);
}

/**
 * A guest pass signed in to an account on the same phone: its routes and asks become the account's (a cell the
 * account asked for already counts one ask fewer). The guest's lists are emptied (changed in place).
 * @param {Storage} storage
 * @param {Account} guest
 * @param {string} to the account's id
 */
export async function moveSent(storage, guest, to) {
  /** @type {Account | undefined} */
  const target = await storage.get(accountKey(to));
  if (!target) return;
  const ids = guest.routes || [];
  /** @type {Map<string, SentRoute>} */
  const routes = await getMany(
    storage,
    ids.map(id => ROUTE + id),
  );
  for (const [key, route] of routes) await storage.put(key, { ...route, acct: to });
  const mine = target.asks || [];
  const theirs = guest.asks || [];
  await unask(
    storage,
    theirs.filter(key => mine.includes(key)),
  );
  await storage.put(accountKey(to), {
    ...target,
    routes: [...(target.routes || []), ...[...routes.values()].map(route => route.id)],
    asks: [...mine, ...theirs.filter(key => !mine.includes(key))],
  });
  guest.routes = [];
  guest.asks = [];
}

/* ---------- the owner's Coverage page ---------- */

/**
 * The province of a published line: its permit's region, or where it starts.
 * @param {PublishedLine} line
 * @returns {string | null}
 */
const provinceOfLine = line =>
  (line.permit && line.permit.region && line.permit.region.province) || provinceAt(line.coords[0]);

/**
 * GET /api/owner/coverage: for each province, how many asks, routes riders sent, published lines and lines riders
 * confirmed, disputed or have not decided yet; the most asked cells; the newest routes riders sent.
 * @param {Storage} storage
 * @param {PublishedLine[]} published every published line
 * @returns {Promise<Reply>}
 */
export async function coverage(storage, published) {
  /** @type {Record<string, { asks: number, routes: number, published: number, confirmed: number, disputed: number,
   *   open: number }>} */
  const provinces = Object.fromEntries(
    Object.keys(PROVINCE_NAMES).map(code => [
      code,
      { asks: 0, routes: 0, published: 0, confirmed: 0, disputed: 0, open: 0 },
    ]),
  );
  /** @type {Map<string, string>} published line id -> province */
  const lineProvince = new Map();
  for (const line of published) {
    const code = provinceOfLine(line);
    if (!code || !provinces[code]) continue;
    lineProvince.set(line.id, code);
    provinces[code].published++;
  }
  /** @type {Map<string, Review>} */
  const summaries = await storage.list({ prefix: 'sum:' });
  for (const [key, { s }] of summaries) {
    if (s !== 'confirmed' && s !== 'disputed' && s !== 'open') continue;
    // estimated lines (network.json) are all in Durban, KwaZulu-Natal
    provinces[lineProvince.get(key.slice('sum:'.length)) || 'KZN'][s]++;
  }

  /** @type {Map<string, Cell>} */
  const cells = await storage.list({ prefix: CELL });
  for (const cell of cells.values()) if (provinces[cell.province]) provinces[cell.province].asks += cell.n;
  /** @type {Map<string, RouteSummary>} */
  const sent = await storage.list({ prefix: SUMMARY, reverse: true });
  for (const route of sent.values()) if (provinces[route.province]) provinces[route.province].routes++;

  return ok({
    provinces,
    cells: [...cells.values()]
      .sort((a, b) => b.n - a.n || b.at - a.at)
      .slice(0, CELLS_LISTED)
      .map(({ c, province, n }) => ({ c, province, asks: n })),
    routes: [...sent.values()]
      .slice(0, ROUTES_LISTED)
      .map(({ id, province, from, to, board, length_m, created, by, a, b }) => ({
        id,
        province,
        from,
        to,
        board,
        length_m,
        created,
        by,
        a,
        b,
      })),
  });
}

/**
 * GET /api/owner/routes/<id>: one route riders sent, with its track.
 * @param {Storage} storage
 * @param {string} id
 * @returns {Promise<Reply>}
 */
export async function ownerRoute(storage, id) {
  /** @type {SentRoute | undefined} */
  const route = await storage.get(ROUTE + id);
  return route ? ok({ route }) : refuse(404, GONE);
}

/**
 * DELETE /api/owner/routes/<id>: the route goes, and its id from the account that sent it.
 * @param {Storage} storage
 * @param {string} id
 * @returns {Promise<Reply>}
 */
export async function deleteRoute(storage, id) {
  if (!(await storage.get(SUMMARY + id))) return refuse(404, GONE);
  await dropRoutes(storage, [id]);
  await storage.put(ROUTE_COUNT, Math.max(0, (await countOf(storage, ROUTE_COUNT, SUMMARY)) - 1));
  return ok({ ok: true });
}
