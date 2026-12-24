/* The Worker's rules, kept apart from Cloudflare code so the tests in tests/web/worker.test.js can run them in Node:
   - what the owner page may publish: only a taxi line's shape and road names, and for a checked permit only the
     results of the owner's checks, the month it is valid until, its region and taxi association, and a keyed
     fingerprint and the last 4 characters of its number (never the number itself). Never permit text, holder names,
     ID numbers or phone numbers (anything that looks like one is cut out of every text field).
   - the owner key check, and the pauses after too many wrong keys (from one connection, or from everyone).
   The permit number and the taxi association are checked with the owner page's own rules (web/js/permit-fields.js),
   so the page never suggests what the server refuses. */
import { associationProblem, holdsPersonalNumber } from '../web/js/permit-fields.js';

/** Generous box around Durban south, [west, south, east, north] in degrees: routes must stay inside it. */
export const AREA = [30.7, -30.2, 31.25, -29.6];

/** Route ids: lower-case letters, numbers and dashes, 3 to 80 characters (also used in /api/lines/<id>). */
const ID = /^[a-z0-9][a-z0-9-]{2,79}$/;

const MAX_POINTS = 20000;
const MAX_ROADS = 1000;
const MAX_NO_STOP = 500;
const MAX_VIA = 8;
const MAX_REPLACES = 20;
const MAX_LISTED = 60;
const MAX_TEXT = 100;
const MAX_AREA = 40;
const MAX_ASSOCIATION = 80;
const MIN_ASSOCIATION = 3;

// Metres per degree at Durban's latitude (about 30 degrees south): close enough for a route's length.
const METRES_PER_DEGREE_LON = 96500;
const METRES_PER_DEGREE_LAT = 110540;

/**
 * A published taxi line, as stored in the Durable Object and served at GET /api/lines.
 * @typedef {object} PublishedLine
 * @property {string} id
 * @property {string} corridor  the estimated line it belongs with (its own id when there is none)
 * @property {string | null} from  stop id where it starts, if known
 * @property {string | null} to  stop id where it ends, if known
 * @property {string} name
 * @property {string} toward  where the taxi is heading, as riders say it
 * @property {string[]} via  main roads, for the route bubble
 * @property {'permit' | 'verified' | 'confirmed'} status  'permit': read from a taxi permit; 'verified': the owner
 *   also checked the permit itself (permit.checks) and saw it with their own eyes; 'confirmed': a way riders suggested
 *   and voted for, which the owner checked and published (source 'riders', no permit)
 * @property {'permit' | 'riders'} source  where the route came from
 * @property {number} length_m
 * @property {[number, number][]} coords  [lon, lat] points, rounded to 5 decimals (about 1 m)
 * @property {number[]} names  for each point, the index of its road in `roads`
 * @property {string[]} roads
 * @property {[number, number][]} nostop  point ranges [start, end) where taxis do not stop (freeways)
 * @property {string[]} replaces  ids of estimated lines this route takes the place of
 * @property {Permit} [permit]  every line except a riders' one
 */

/**
 * @typedef {object} Permit
 * @property {string[]} listed  roads as the permit lists them
 * @property {string} published  the day the owner published the route, 'YYYY-MM-DD'
 * @property {PermitChecks} [checks]  only on a 'verified' line
 * @property {true} [seen]  the owner saw the permit itself (only on a 'verified' line)
 * @property {string} [validUntil]  'YYYY-MM' the permit is valid until, or '' when it does not say (a 'verified' line)
 * @property {string} [ref]  a 'verified' line: keyed fingerprint of the permit number (permitRef, 16 hex characters),
 *   so the owner page can find the route of a permit scanned again. Owner-only: never in GET /api/lines
 * @property {string} [ending]  a 'verified' line: the last 4 characters of the permit number (letters and digits
 *   only), for the owner to tell permits apart. Owner-only: never in GET /api/lines
 * @property {PermitRegion} [region]  a 'verified' line: where the permit is for
 * @property {string} [association]  a 'verified' line: the taxi association named on the permit (an organisation)
 */

/**
 * @typedef {object} PermitRegion
 * @property {Province} province
 * @property {string} area  the municipality or area as the permit says it (for example 'eThekwini'), or ''
 * @typedef {'EC' | 'FS' | 'GP' | 'KZN' | 'LP' | 'MP' | 'NC' | 'NW' | 'WC'} Province
 */

/**
 * What the owner page checked on a permit (web/js/permit-check.js): each 'pass' or 'warn' (a 'warn' the owner looked
 * at and accepted).
 * @typedef {{ document: CheckResult, valid: CheckResult, route: CheckResult, connected: CheckResult }} PermitChecks
 * @typedef {'pass' | 'warn'} CheckResult
 */

const CHECK_NAMES = /** @type {const} */ (['document', 'valid', 'route', 'connected']);
const CHECK_RESULTS = new Set(['pass', 'warn']);
const MONTH = /^\d{4}-(?:0[1-9]|1[0-2])$/;
/** South Africa's nine provinces, as the owner page sends them. */
const PROVINCES = new Set(['EC', 'FS', 'GP', 'KZN', 'LP', 'MP', 'NC', 'NW', 'WC']);
/** The three steps of the owner page's permit checklist: each must be ticked. */
const CHECKLIST = /** @type {const} */ (['number', 'region', 'association']);

/**
 * A permit number as the owner confirmed it, written one way (the owner page does the same): capitals, only letters,
 * digits, '/', '-', '.' and single spaces. `squeezed` is it without the spaces and marks, so "KZN 123/4" and
 * "kzn-1234" are the same permit; only its fingerprint (permitRef) and its last 4 characters are ever kept.
 * @param {unknown} value
 * @returns {{ squeezed: string } | { error: string }}
 */
export function readPermitNumber(value) {
  const number =
    typeof value === 'string'
      ? value
          .toUpperCase()
          .replace(/[^A-Z0-9/.\- ]/g, '')
          .replace(/ +/g, ' ')
          .trim()
      : '';
  if (!number) return { error: 'Type the permit number.' };
  if (number.length < 3) return { error: 'Check the permit number: it is too short.' };
  if (number.length > 40) return { error: 'Check the permit number: it is too long.' };
  if (!/\d/.test(number)) return { error: 'Check the permit number: it has no digits.' };
  // the whole number is an ID or a phone number (spaces and marks left out), or it holds 13 digits in one piece
  if (holdsPersonalNumber(number)) return { error: 'Check the permit number: that looks like an ID or phone number.' };
  return { squeezed: number.replace(/[ /.-]/g, '') };
}

/**
 * The region of a permit, cleaned: a province code and the area (may be '').
 * @param {any} sent  body.permit.region
 * @returns {{ region: PermitRegion } | { error: string }}
 */
function readRegion(sent) {
  const province = sent && typeof sent === 'object' ? sent.province : undefined;
  if (typeof province !== 'string' || !PROVINCES.has(province)) return { error: 'Choose the province.' };
  const area = typeof sent.area === 'string' ? scrub(sent.area, MAX_AREA) : '';
  return { region: { province: /** @type {Province} */ (province), area } };
}

/**
 * The permit part of a line the owner sent, cleaned, for its status.
 * @param {any} sent  body.permit
 * @param {'permit' | 'verified'} status
 * @param {number} now
 * @param {string} ref  the fingerprint of sent.number (checkLine works it out), '' when there is none
 * @returns {{ permit: Permit } | { error: string }}
 */
function readPermit(sent, status, now, ref) {
  /** @type {Permit} */
  const permit = {
    listed: scrubList(sent && sent.listed, MAX_LISTED),
    published: new Date(now).toISOString().slice(0, 10),
  };
  if (status === 'permit') return { permit };
  // the owner page's three-step checklist: permit number, region, taxi association
  const number = readPermitNumber(sent && sent.number);
  if ('error' in number) return number;
  // the number itself goes no further than this function: only its fingerprint and its last 4 characters are kept
  if (!/^[0-9a-f]{16}$/.test(ref)) return { error: 'Set the owner key first.' };
  const place = readRegion(sent.region);
  if ('error' in place) return place;
  const association = typeof sent.association === 'string' ? scrub(sent.association, MAX_ASSOCIATION) : '';
  if (association.length < MIN_ASSOCIATION) return { error: 'Type the taxi association.' };
  // an organisation's name (Association, Taxi, Forum ...), with nothing a person's in it: it is shown to riders
  const problem = associationProblem(association);
  if (problem) return { error: problem };
  const ticked = sent.confirmed;
  if (!ticked || typeof ticked !== 'object' || !CHECKLIST.every(step => ticked[step] === true)) {
    return { error: 'Tick the three permit checks.' };
  }
  const checks = sent.checks;
  if (!checks || typeof checks !== 'object' || !CHECK_NAMES.every(name => CHECK_RESULTS.has(checks[name]))) {
    return { error: 'A verified route needs the four permit checks.' };
  }
  if (sent.seen !== true) return { error: 'Say that you saw the permit yourself.' };
  const validUntil = sent.validUntil == null ? '' : sent.validUntil;
  if (validUntil !== '' && (typeof validUntil !== 'string' || !MONTH.test(validUntil))) {
    return { error: 'The month the permit is valid until could not be read.' };
  }
  // 'YYYY-MM' texts sort like the months they name
  if (validUntil !== '' && validUntil < new Date(now).toISOString().slice(0, 7)) {
    return { error: 'This permit has expired.' };
  }
  return {
    permit: {
      ...permit,
      checks: /** @type {PermitChecks} */ (Object.fromEntries(CHECK_NAMES.map(name => [name, checks[name]]))),
      seen: true,
      validUntil,
      ref,
      ending: number.squeezed.slice(-4),
      region: place.region,
      association,
    },
  };
}

/** @param {unknown} value */
const isId = value => typeof value === 'string' && ID.test(value);

/**
 * Make owner-typed text safe to keep and show: no control characters or angle brackets, no runs of 7 or more digits
 * (ID and phone numbers), single spaces, at most `max` characters.
 * @param {unknown} value
 * @param {number} max
 * @returns {string}
 */
function scrub(value, max) {
  return (
    String(value == null ? '' : value)
      // eslint-disable-next-line no-control-regex -- control characters are exactly what this removes
      .replace(/[\u0000-\u001f\u007f<>]/g, ' ')
      .replace(/\d[\d\s-]{5,}\d/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, max)
  );
}

/** @param {unknown} list @param {number} max */
function scrubList(list, max) {
  if (!Array.isArray(list)) return [];
  return list
    .slice(0, max)
    .map(item => scrub(item, MAX_TEXT))
    .filter(Boolean);
}

/**
 * @param {unknown} points
 * @returns {{ coords: [number, number][] } | { error: string }}
 */
function readCoords(points) {
  if (!Array.isArray(points) || points.length < 2 || points.length > MAX_POINTS) {
    return { error: 'The route line must have between 2 and 20000 points.' };
  }
  /** @type {[number, number][]} */
  const coords = [];
  for (const point of points) {
    if (!Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite)) {
      return { error: 'A point of the route is not a number pair.' };
    }
    const [lon, lat] = point;
    if (lon < AREA[0] || lon > AREA[2] || lat < AREA[1] || lat > AREA[3]) {
      return { error: 'The route goes outside the Hamba nami area.' };
    }
    coords.push([roundTo5(lon), roundTo5(lat)]);
  }
  return { coords };
}

/** @param {number} degrees */
const roundTo5 = degrees => Math.round(degrees * 1e5) / 1e5;

/**
 * Every point names its road by position in the road list.
 * @param {unknown} names
 * @param {number} pointCount
 * @param {number} roadCount
 */
function namesLineUp(names, pointCount, roadCount) {
  return (
    Array.isArray(names) &&
    names.length === pointCount &&
    names.every(index => Number.isInteger(index) && index >= 0 && index < roadCount)
  );
}

/**
 * @param {unknown} stretches  [start, end) point ranges
 * @param {number} pointCount
 * @returns {{ nostop: [number, number][] } | { error: string }}
 */
function readNoStop(stretches, pointCount) {
  /** @type {[number, number][]} */
  const nostop = [];
  const list = Array.isArray(stretches) ? stretches.slice(0, MAX_NO_STOP) : [];
  for (const range of list) {
    const ok =
      Array.isArray(range) &&
      range.length === 2 &&
      range.every(Number.isInteger) &&
      range[0] >= 0 &&
      range[1] <= pointCount &&
      range[0] < range[1];
    if (!ok) return { error: 'A no-stop stretch is wrong.' };
    nostop.push([range[0], range[1]]);
  }
  return { nostop };
}

/** @param {[number, number][]} coords */
function lengthInMetres(coords) {
  let metres = 0;
  for (let i = 1; i < coords.length; i++) {
    const east = (coords[i][0] - coords[i - 1][0]) * METRES_PER_DEGREE_LON;
    const north = (coords[i][1] - coords[i - 1][1]) * METRES_PER_DEGREE_LAT;
    metres += Math.hypot(east, north);
  }
  return Math.round(metres);
}

/**
 * Which kind of line the owner sent: 'verified' and riders' 'confirmed' lines say so; anything else is a permit
 * line, as before v0.15.
 * @param {any} body
 * @returns {'permit' | 'verified' | 'confirmed'}
 */
function statusOf(body) {
  if (body.status === 'verified') return 'verified';
  if (body.status === 'confirmed' && body.source === 'riders') return 'confirmed';
  return 'permit';
}

/**
 * Check a route line sent by the owner page and keep only the fields we allow, cleaned. A 'verified' line also needs
 * the fingerprint of its permit number (`ref`), which takes the owner key and WebCrypto: checkLine works it out.
 * @param {any} body  the parsed JSON the owner page sent
 * @param {number} [now]  milliseconds since 1970 (the day published, and whether a permit has expired)
 * @param {string} [ref]  permitRef of body.permit.number ('verified' lines only)
 * @returns {{ line: PublishedLine, error?: undefined } | { error: string, line?: undefined }}
 */
export function validateLine(body, now = Date.now(), ref = '') {
  if (!body || typeof body !== 'object') return { error: 'Send a route line.' };
  if (!isId(body.id)) return { error: 'The route needs a short id (letters, numbers and dashes).' };

  const points = readCoords(body.coords);
  if ('error' in points) return points;
  const coords = points.coords;

  if (!Array.isArray(body.roads) || body.roads.length > MAX_ROADS) return { error: 'Road names are missing.' };
  const roads = body.roads.map(road => scrub(road, MAX_TEXT));
  if (!namesLineUp(body.names, coords.length, roads.length)) {
    return { error: 'Road names do not line up with the route.' };
  }

  const stretches = readNoStop(body.nostop, coords.length);
  if ('error' in stretches) return stretches;

  const name = scrub(body.name, MAX_TEXT);
  const toward = scrub(body.toward, MAX_TEXT);
  if (!name || !toward) return { error: 'The route needs a name and where it goes.' };

  const replaces = Array.isArray(body.replaces) ? body.replaces.filter(isId).slice(0, MAX_REPLACES) : [];
  const status = statusOf(body);
  /** @type {Permit | undefined} */
  let permit;
  if (status === 'confirmed') {
    if (body.permit != null) return { error: 'A route riders confirmed is published without a permit.' };
  } else {
    const read = readPermit(body.permit, status, now, ref);
    if ('error' in read) return read;
    permit = read.permit;
  }
  /** @type {PublishedLine} */
  const line = {
    id: body.id,
    corridor: isId(body.corridor) ? body.corridor : body.id,
    from: isId(body.from) ? body.from : null,
    to: isId(body.to) ? body.to : null,
    name,
    toward,
    via: scrubList(body.via, MAX_VIA),
    status,
    source: status === 'confirmed' ? 'riders' : 'permit',
    length_m: lengthInMetres(coords),
    coords,
    names: body.names.slice(),
    roads,
    nostop: stretches.nostop,
    replaces,
  };
  if (permit) line.permit = permit;
  return { line };
}

/**
 * POST /api/lines: validateLine, with the fingerprint of a verified permit's number worked out first.
 * @param {any} body  the parsed JSON the owner page sent
 * @param {string | undefined} secret  env.OWNER_KEY
 * @param {number} [now]
 * @returns {Promise<{ line: PublishedLine, error?: undefined } | { error: string, status: 400 | 503, line?: undefined }>}
 */
export async function checkLine(body, secret, now = Date.now()) {
  let ref = '';
  if (body && typeof body === 'object' && statusOf(body) === 'verified') {
    if (!isKeySet(secret)) return { error: 'Set the owner key first.', status: 503 };
    const number = readPermitNumber(body.permit && body.permit.number);
    if ('squeezed' in number) ref = await permitRef(secret, number.squeezed);
  }
  const checked = validateLine(body, now, ref);
  return checked.line ? { line: checked.line } : { error: checked.error, status: 400 };
}

/**
 * A published line as riders get it (GET /api/lines): without the permit number's fingerprint and last 4
 * characters, which only the owner sees.
 * @param {PublishedLine} line
 * @returns {PublishedLine}
 */
export function publicLine(line) {
  if (!line.permit || !('ref' in line.permit || 'ending' in line.permit)) return line;
  const permit = { ...line.permit };
  delete permit.ref;
  delete permit.ending;
  return { ...line, permit };
}

/**
 * The line as kept when it takes the place of published lines (`old`, which are taken down in the same step): their
 * ids leave its `replaces`, and the estimated lines they stood in for stay replaced, so riders never get one of those
 * back alongside it.
 * @param {PublishedLine} line
 * @param {PublishedLine[]} old
 * @returns {PublishedLine}
 */
export function takingOver(line, old) {
  const gone = new Set(old.map(o => o.id));
  const kept = [...line.replaces, ...old.flatMap(o => (Array.isArray(o.replaces) ? o.replaces : []))];
  const replaces = [...new Set(kept)].filter(id => id !== line.id && !gone.has(id)).slice(0, MAX_REPLACES);
  return { ...line, replaces };
}

/** The owner key must be at least this long before publishing switches on. */
const MIN_KEY_LENGTH = 12;

const encoder = new TextEncoder();

/** @param {string} text @returns {Promise<Uint8Array>} */
async function sha256(text) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
}

/** @param {ArrayBuffer | Uint8Array} bytes */
const toHex = bytes => Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');

/**
 * A keyed fingerprint (HMAC-SHA-256) of `message`, with a secret made from the owner key and a purpose word. Different
 * purposes give unrelated fingerprints, and without the owner key nobody can make or check one.
 * @param {string} secret  env.OWNER_KEY
 * @param {string} purpose
 * @param {string} message
 * @returns {Promise<string>} 64 hex characters
 */
async function keyedHash(secret, purpose, message) {
  const key = await crypto.subtle.importKey(
    'raw',
    await sha256(`hamba-nami ${purpose}\0${secret}`),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return toHex(await crypto.subtle.sign('HMAC', key, encoder.encode(message)));
}

/**
 * The fingerprint of a permit number, kept in place of the number: the first 16 hex characters of
 * HMAC-SHA-256(key: the owner key, message: 'permit-number:' + the squeezed number). The same permit always gives the
 * same fingerprint, so a permit scanned again finds its route (POST /api/owner/permit-match); without the owner key
 * nobody can make one or turn it back into the number. Changing OWNER_KEY changes every fingerprint.
 * @param {string} secret  env.OWNER_KEY
 * @param {string} squeezed  readPermitNumber(...).squeezed
 * @returns {Promise<string>} 16 hex characters
 */
export async function permitRef(secret, squeezed) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  return toHex(await crypto.subtle.sign('HMAC', key, encoder.encode(`permit-number:${squeezed}`))).slice(0, 16);
}

/**
 * Compare two texts in a time that does not depend on where they differ.
 * @param {string} a
 * @param {string} b
 */
function sameText(a, b) {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}

/**
 * True when OWNER_KEY is set and long enough: publishing is switched on.
 * @param {unknown} secret  env.OWNER_KEY
 * @returns {secret is string}
 */
export function isKeySet(secret) {
  return typeof secret === 'string' && secret.length >= MIN_KEY_LENGTH;
}

/**
 * Check the "Authorization: Bearer <key>" header against the OWNER_KEY secret (set once in Cloudflare: Settings,
 * Variables and Secrets, OWNER_KEY, type Secret). Both are hashed first and every byte is compared, so the time taken
 * does not give away how much of a wrong key was right.
 * @param {string | null | undefined} header
 * @param {unknown} secret  env.OWNER_KEY
 * @returns {Promise<boolean | 'unset'>} 'unset' while OWNER_KEY is missing or too short (publishing switched off)
 */
export async function checkKey(header, secret) {
  if (!isKeySet(secret)) return 'unset';
  const match = /^Bearer (.{1,200})$/.exec(header || '');
  if (!match) return false;
  const [typed, real] = await Promise.all([sha256(match[1]), sha256(secret)]);
  let difference = 0;
  for (let i = 0; i < typed.length; i++) difference |= typed[i] ^ real[i];
  return difference === 0;
}

/* Too many wrong keys. Think of a shop's alarm: one counter per door, and one for the whole building.
   - One connection: after 20 wrong owner keys in an hour, that connection is paused for the rest of the hour (even
     the right key is refused there, or guessing would carry on). Other connections, such as the owner's own phone,
     are not affected. A connection is one internet address; on the newer kind of address (IPv6) every phone or home
     gets a whole block of them (a /64), so the block counts as one connection and changing address inside it does
     not give new guesses.
   - Everyone together: after 100 wrong keys in an hour from all connections together, owner actions are paused for
     the rest of the hour for every phone that has not used the right key before. So someone with thousands of
     internet addresses still gets at most 100 guesses an hour.
   The trade-off: a stranger could keep that second pause going, and a pause that also stopped the owner would lock
   the owner out for as long as they kept it up. So a phone that has used the right key gets a signed note (a cookie,
   valid for 90 days and renewed on every use; it holds only the date it was given, signed with a secret made from
   the owner key) and the pause for everyone does not apply to it. The note is not a key: every owner action still
   needs the owner key, and the one-connection limit still applies. What a stranger can still do is pause a phone that
   never used the key (a new phone) for an hour at a time. Changing OWNER_KEY cancels every note. */

/** Wrong owner keys one connection may send in an hour. */
export const MAX_WRONG_KEYS = 20;
/** Wrong owner keys all connections together may send in an hour, before phones without a note are paused. */
export const MAX_WRONG_KEYS_ALL = 100;
/** How long wrong keys are counted, and how long a pause lasts. */
export const LOCK_WINDOW_MS = 60 * 60 * 1000;
/** The name of the "this phone has used the right key" note (a cookie, only sent to /api/). */
export const TRUSTED_COOKIE = 'hn_owner';
/** How long the note stays valid without being used. */
export const TRUSTED_FOR_MS = 90 * 24 * 60 * 60 * 1000;

/**
 * Wrong keys from one connection (or from everyone) in the current hour.
 * @typedef {object} FailRecord
 * @property {number} since  when the first wrong key of this hour came (milliseconds since 1970)
 * @property {number} count  wrong keys since then
 */

/**
 * The hour of this record is over: it no longer counts and can be deleted.
 * @param {FailRecord} record
 * @param {number} now  milliseconds since 1970
 */
export function isExpired(record, now) {
  return now - record.since >= LOCK_WINDOW_MS;
}

/**
 * @param {FailRecord | undefined} record  undefined when no wrong key came yet
 * @param {number} now
 * @param {number} [limit]  MAX_WRONG_KEYS for one connection, MAX_WRONG_KEYS_ALL for everyone together
 * @returns {boolean} true while paused
 */
export function isLocked(record, now, limit = MAX_WRONG_KEYS) {
  return Boolean(record) && !isExpired(record, now) && record.count >= limit;
}

/**
 * The record after one more wrong key. A new hour starts counting from one again.
 * @param {FailRecord | undefined} record
 * @param {number} now
 * @returns {FailRecord}
 */
export function nextFailState(record, now) {
  if (!record || isExpired(record, now)) return { since: now, count: 1 };
  return { since: record.since, count: record.count + 1 };
}

const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;

/**
 * The 8 groups of an IPv6 address (for example '2001:db8::1'), or null when the text is not one.
 * @param {string} text  lower case
 * @returns {string[] | null}
 */
function ipv6Groups(text) {
  if (!text.includes(':') || !/^[0-9a-f:.]+$/.test(text)) return null;
  // a last part written like IPv4 (64:ff9b::196.25.1.10) stands for two groups
  const plain = text.replace(/(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/, (_, a, b, c, d) =>
    [a * 256 + Number(b), c * 256 + Number(d)].map(n => n.toString(16)).join(':'),
  );
  const halves = plain.split('::');
  if (plain.includes('.') || halves.length > 2) return null;
  const [head, tail] = halves.map(half => (half ? half.split(':') : []));
  const missing = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (missing < 0 || (halves.length === 2 && missing < 1)) return null;
  const groups = [...head, ...Array(missing).fill('0'), ...(tail || [])];
  return groups.length === 8 && groups.every(group => /^[0-9a-f]{1,4}$/.test(group)) ? groups : null;
}

/**
 * The part of an internet address that names one connection: an IPv4 address as it is; for IPv6, its first 64 bits
 * (the block one phone or home gets), written out in full.
 * @param {string | null | undefined} address  Cloudflare's CF-Connecting-IP header
 * @returns {string} 'unknown' when there is no usable address
 */
export function addressGroup(address) {
  const text = String(address || '')
    .trim()
    .toLowerCase()
    .replace(/%.*$/, ''); // no zone ("%eth0")
  if (IPV4.test(text)) return text;
  // an IPv4 address written the IPv6 way (::ffff:196.25.1.10) is that IPv4 address
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text);
  if (mapped) return mapped[1];
  const groups = ipv6Groups(text);
  if (!groups) return 'unknown';
  return (
    groups
      .slice(0, 4)
      .map(group => group.padStart(4, '0'))
      .join(':') + '::/64'
  );
}

/**
 * A name for the connection a request came from: a keyed fingerprint of its addressGroup(). The counter only needs
 * to tell connections apart, so the address itself is never stored, and because the fingerprint needs a secret made
 * from the owner key, nobody can turn it back into an address by trying every address.
 * @param {string | null | undefined} address  Cloudflare's CF-Connecting-IP header
 * @param {string} secret  env.OWNER_KEY
 * @returns {Promise<string>} 64 hex characters
 */
export function clientId(address, secret) {
  return keyedHash(secret, 'connection', addressGroup(address));
}

/**
 * The Set-Cookie value for a phone that just used the right owner key: "<date given>.<signature>".
 * @param {string} secret  env.OWNER_KEY
 * @param {number} now
 * @returns {Promise<string>}
 */
export async function trustedCookie(secret, now) {
  const given = String(Math.floor(now));
  const signature = await keyedHash(secret, 'trusted phone', given);
  const maxAge = Math.round(TRUSTED_FOR_MS / 1000);
  return `${TRUSTED_COOKIE}=${given}.${signature}; Path=/api/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;
}

/**
 * Does the request carry a valid "this phone has used the right key" note?
 * @param {string | null | undefined} cookieHeader  the request's Cookie header
 * @param {string} secret  env.OWNER_KEY
 * @param {number} now
 * @returns {Promise<boolean>}
 */
export async function isTrustedPhone(cookieHeader, secret, now) {
  const pattern = new RegExp(`(?:^|;\\s*)${TRUSTED_COOKIE}=(\\d{1,15})\\.([0-9a-f]{64})(?:;|$)`);
  const found = pattern.exec(cookieHeader || '');
  if (!found) return false;
  const given = Number(found[1]);
  if (given > now + 60_000 || now - given >= TRUSTED_FOR_MS) return false;
  return sameText(found[2], await keyedHash(secret, 'trusted phone', found[1]));
}
