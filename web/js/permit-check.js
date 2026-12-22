/* Checking a taxi permit before its route is published (owner page, step 4). Pure: no page code, so it is tested in
   tests/web/permit-check.test.js.

   What these checks can and cannot do, said plainly (the owner page says it like this too):
     - they look at the text read from the permit photo and at the route drawn on the map: does the text look like an
       operating licence, is it still in date, were its start, end and roads found on the map, does the drawn line join
       the two ends along those roads, and is it inside the area Hamba nami covers;
     - they cannot tell a real permit from a good copy, and cannot look it up in the government's register (there is no
       public way to). That is why the owner also ticks that they have seen the original permit.
   Like a bank teller who checks that a cheque is filled in properly and not out of date: useful, but not a phone call
   to the bank.
   Nothing here keeps or shows the licence number, the holder's name or ID numbers: the words for the owner only name
   which permit words, which date and how many roads were found. */
import { SERVICE_BOX, inBox, metres } from './shared/community-rules.js';

/** @typedef {import('./geo.js').LngLat} LngLat */
/** @typedef {import('./permit.js').PermitRoute} PermitRoute */
/** @typedef {import('./permit.js').RouteItem} RouteItem */
/** @typedef {import('./permit.js').RouteResult} RouteResult */

/** @typedef {'pass' | 'warn' | 'fail'} CheckState  fail stops publishing; warn asks the owner to look again */
/** @typedef {'document' | 'valid' | 'route' | 'connected' | 'area'} CheckId */

/**
 * One check, in words for the owner.
 * @typedef {object} PermitCheck
 * @property {CheckId} id
 * @property {CheckState} state
 * @property {string} label what was checked, e.g. "In date"
 * @property {string} detail what was found, in one or two sentences
 */

/**
 * What the checks need from the route being made on the owner page (its Draft).
 * @typedef {object} DrawnRoute
 * @property {{ name: string, p: LngLat } | null} from
 * @property {{ name: string, p: LngLat } | null} to
 * @property {RouteItem[]} items the roads and map points, in order
 * @property {RouteResult | null} route the drawn line, or null before "Draw the route"
 */

/** Said with the checklist: what the checks are, and what they are not. */
export const HONEST_NOTE =
  'These checks only look at the photo’s words and at the map. The app cannot look a permit up in the ' +
  'government’s register, so check the original permit yourself.';

/** Words an operating licence (a taxi permit) has. Two or more of them: the text looks like one. */
const PERMIT_WORDS = [
  { says: 'operating licence', re: /\bOPERATING\s+LICEN[CS]E\b/i },
  { says: 'permit', re: /\bPERMIT\b/i },
  { says: 'provincial regulatory entity', re: /\bPROVINCIAL\s+REGULATORY\s+ENTITY\b/i },
  { says: 'national land transport', re: /\bNATIONAL\s+LAND\s+TRANSPORT\b/i },
  { says: 'route', re: /\bROUTES?\b/i },
  { says: 'minibus', re: /\bMINI[\s-]?BUS\b/i },
];

/** Labels before an expiry date. */
const EXPIRY_LABEL =
  /\b(?:VALID\s+(?:UNTIL|TILL|TO)|EXPIRY\s+DATE|DATE\s+OF\s+EXPIRY|EXPIRES(?:\s+ON)?|EXPIRY)\b\s*[:.-]?/gi;
/** How far after its label the date may be (it may be on the next line). */
const EXPIRY_REACH = 40;
/** Another label in that stretch ends it, so an issue date that follows is never taken for the expiry. */
const OTHER_LABEL = /\b(?:ISSUED?|FROM|START|DATE\s+OF\s+ISSUE)\b/i;

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const MONTH_NAMES = [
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
const MONTH_WORD =
  '(JAN(?:UARY)?|FEB(?:RUARY)?|MAR(?:CH)?|APR(?:IL)?|MAY|JUNE?|JULY?|AUG(?:UST)?|SEPT?(?:EMBER)?|OCT(?:OBER)?|NOV(?:EMBER)?|DEC(?:EMBER)?)';

/** The ways a date is written on a permit, and how to read each: [pattern, which group is year, month, day]. */
const DATE_FORMS = /** @type {const} */ ([
  // 2027-03-31, 2027/03/31
  [/\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/, 1, 2, 3],
  // 31/03/2027, 31-03-2027, 31.03.2027 (day first, as South Africa writes it)
  [/\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})\b/, 3, 2, 1],
  // 31 March 2027, 31 MAR 2027, 31-Mar-2027
  [new RegExp(`\\b(\\d{1,2})[\\s.-]*${MONTH_WORD}\\.?[\\s.,-]*(\\d{4})\\b`, 'i'), 3, 2, 1],
  // March 31, 2027
  [new RegExp(`\\b${MONTH_WORD}\\.?\\s+(\\d{1,2}),?\\s+(\\d{4})\\b`, 'i'), 3, 1, 2],
]);

/** The route must start and end this close to the places chosen as its start and end (metres). */
const ENDS_NEAR = 500;
/** At most this share of the drawn route may be on roads the permit does not list. */
const OFF_LIST_SHARE = 0.2;
/** Shares of the listed roads that must be on the map: at least ROUTE_PASS passes, at least ROUTE_WARN warns. */
const ROUTE_PASS = 0.8;
const ROUTE_WARN = 0.5;

/**
 * @typedef {object} CalendarDate
 * @property {number} y
 * @property {number} m 1 to 12
 * @property {number} d
 */

/** @param {number} y @param {number} m */
const daysIn = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/**
 * A month as a number from its name or number: "MAR", "March", "03".
 * @param {string} value
 */
function monthOf(value) {
  if (/^\d+$/.test(value)) return Number(value);
  return MONTHS.indexOf(value.slice(0, 3).toUpperCase()) + 1;
}

/**
 * The first real date in some text, or null.
 * @param {string} text
 * @returns {CalendarDate | null}
 */
function firstDate(text) {
  /** @type {{ at: number, date: CalendarDate } | null} */
  let first = null;
  for (const [pattern, yi, mi, di] of DATE_FORMS) {
    const m = pattern.exec(text);
    if (!m) continue;
    const date = { y: Number(m[yi]), m: monthOf(m[mi]), d: Number(m[di]) };
    const real = date.y >= 2000 && date.y <= 2100 && date.m >= 1 && date.m <= 12 && date.d >= 1;
    if (real && date.d <= daysIn(date.y, date.m) && (!first || m.index < first.at)) first = { at: m.index, date };
  }
  return first ? first.date : null;
}

/** @param {CalendarDate} a @param {CalendarDate} b @returns {number} below 0 when a is before b */
const compareDates = (a, b) => a.y - b.y || a.m - b.m || a.d - b.d;

/**
 * The permit's expiry date: the first date after a label such as VALID UNTIL, EXPIRY DATE, EXPIRES, VALID TO or
 * DATE OF EXPIRY. When the text names more than one, the earliest counts (a photo read twice must never make a
 * permit look newer than it is).
 * @param {string} text
 * @returns {CalendarDate | null}
 */
export function findExpiry(text) {
  /** @type {CalendarDate | null} */
  let earliest = null;
  for (const label of String(text || '').matchAll(EXPIRY_LABEL)) {
    const start = label.index + label[0].length;
    let reach = String(text).slice(start, start + EXPIRY_REACH);
    const other = reach.search(OTHER_LABEL);
    if (other >= 0) reach = reach.slice(0, other);
    const date = firstDate(reach);
    if (date && (!earliest || compareDates(date, earliest) < 0)) earliest = date;
  }
  return earliest;
}

/** @param {CalendarDate} date e.g. "31 March 2027" */
const dateInWords = date => `${date.d} ${MONTH_NAMES[date.m - 1]} ${date.y}`;
/** @param {number} n two digits: 3 -> "03" */
const two = n => String(n).padStart(2, '0');
/** @param {number} m e.g. "2.1 km" */
const km = m => `${(m / 1000).toFixed(1)} km`;

/**
 * @param {CheckId} id
 * @param {CheckState} state
 * @param {string} label
 * @param {string} detail
 * @returns {PermitCheck}
 */
const check = (id, state, label, detail) => ({ id, state, label, detail });

/** @param {string} text */
function documentCheck(text) {
  const label = 'Looks like an operating licence';
  const found = PERMIT_WORDS.filter(word => word.re.test(text)).map(word => word.says);
  if (found.length >= 2) return check('document', 'pass', label, `It has the words of a permit: ${found.join(', ')}.`);
  const seen = found.length ? `Only one word of a permit was found (${found[0]}).` : 'No words of a permit were found.';
  return check('document', 'warn', label, `${seen} Check that the photo is of the operating licence.`);
}

/**
 * @param {CalendarDate | null} expiry
 * @param {Date} now
 */
function validCheck(expiry, now) {
  const label = 'In date';
  if (!expiry) {
    return check('valid', 'warn', label, 'No expiry date was found. Look for it on the permit yourself.');
  }
  const today = { y: now.getFullYear(), m: now.getMonth() + 1, d: now.getDate() };
  if (compareDates(expiry, today) < 0) {
    return check(
      'valid',
      'fail',
      label,
      `It expired on ${dateInWords(expiry)}. An expired permit cannot be published.`,
    );
  }
  return check('valid', 'pass', label, `Valid until ${dateInWords(expiry)}.`);
}

/** @param {RouteItem} item */
const onMap = item => (item.names?.length ?? 0) > 0 || (item.refs?.length ?? 0) > 0;

/**
 * @param {PermitRoute | null | undefined} parsed
 * @param {DrawnRoute} drawn
 */
function routeCheck(parsed, drawn) {
  const label = 'Its route is on the map';
  if (!drawn.from || !drawn.to) {
    return check('route', 'fail', label, 'Choose where the route starts and ends in step 3.');
  }
  const roads = drawn.items.filter(item => item.kind === 'road');
  const found = roads.filter(onMap).length;
  if (!roads.length) return check('route', 'fail', label, 'No roads from the permit are in the list in step 3.');
  const share = found / roads.length;
  const counted = `${found} of ${roads.length} road${roads.length === 1 ? '' : 's'} from the permit`;
  if (share < ROUTE_WARN) {
    return check(
      'route',
      'fail',
      label,
      `Only ${counted} are on the map. Check that the photo was read right, or correct the roads in step 3.`,
    );
  }
  const endsOnPermit = !!(parsed?.from && parsed?.to);
  if (share >= ROUTE_PASS && endsOnPermit) {
    return check('route', 'pass', label, `Its start, its end and ${counted} are on the map.`);
  }
  const why = endsOnPermit
    ? `Only ${counted} are on the map: check the roads in step 3.`
    : `The start and end were not read from the permit: check that the ones in step 3 are the permit’s.`;
  return check('route', 'warn', label, why);
}

/** @param {DrawnRoute} drawn */
function connectedCheck(drawn) {
  const label = 'Drawn from end to end';
  const route = drawn.route;
  if (!route?.ok || !route.coords?.length || !drawn.from || !drawn.to) {
    return check('connected', 'fail', label, 'Draw the route in step 3 first.');
  }
  const startGap = metres(route.coords[0], drawn.from.p);
  const endGap = metres(route.coords[route.coords.length - 1], drawn.to.p);
  if (startGap > ENDS_NEAR) {
    return check(
      'connected',
      'warn',
      label,
      `The line starts ${km(startGap)} from ${drawn.from.name}. Check the start.`,
    );
  }
  if (endGap > ENDS_NEAR) {
    return check('connected', 'warn', label, `The line ends ${km(endGap)} from ${drawn.to.name}. Check the end.`);
  }
  const off = route.offList || 0;
  const length = route.length_m || 0;
  if (length > 0 && off / length > OFF_LIST_SHARE) {
    return check(
      'connected',
      'warn',
      label,
      `${km(off)} of its ${km(length)} is on roads the permit does not list. Check the order of the roads, or add the missing ones.`,
    );
  }
  const offWords = off > 0 ? `, with ${km(off)} on roads the permit does not list` : '';
  return check('connected', 'pass', label, `It joins the start to the end along the roads${offWords}.`);
}

/** @param {DrawnRoute} drawn */
function areaCheck(drawn) {
  const label = 'Inside the Hamba nami area';
  const points = drawn.route?.ok ? drawn.route.coords : [drawn.from?.p, drawn.to?.p].filter(Boolean);
  if (!points.length) return check('area', 'fail', label, 'Choose where the route starts and ends in step 3.');
  if (points.every(p => inBox(p, SERVICE_BOX))) {
    return check('area', 'pass', label, 'The whole route is inside the area Hamba nami covers.');
  }
  return check(
    'area',
    'fail',
    label,
    'Part of the route is outside the area Hamba nami covers, so it cannot be published.',
  );
}

/**
 * Check a permit and the route drawn from it.
 * @param {object} input
 * @param {string} input.text the permit's text (names, ID and phone numbers already removed)
 * @param {PermitRoute | null | undefined} input.parsed the route on the permit being published
 * @param {DrawnRoute} input.drawn the start, end, road list and drawn line from step 3
 * @param {Date | number} input.now
 * @returns {{ checks: PermitCheck[], validUntil: string, canPublish: boolean }}
 *   validUntil: the expiry month as "YYYY-MM", or '' when none was found. canPublish: no check failed (the owner's
 *   own tick is asked for separately).
 */
export function checkPermit({ text, parsed, drawn, now }) {
  const words = String(text || '');
  const expiry = findExpiry(words);
  const checks = [
    documentCheck(words),
    validCheck(expiry, new Date(now)),
    routeCheck(parsed, drawn),
    connectedCheck(drawn),
    areaCheck(drawn),
  ];
  return {
    checks,
    validUntil: expiry ? `${expiry.y}-${two(expiry.m)}` : '',
    canPublish: checks.every(c => c.state !== 'fail'),
  };
}

/**
 * The checks as the server keeps them with a published route (POST /api/lines, permit.checks): pass or warn for each
 * of document, valid, route and connected. (A route outside the area is refused by the server anyway.)
 * @param {PermitCheck[]} checks from a checkPermit() that can publish
 * @returns {{ document: 'pass' | 'warn', valid: 'pass' | 'warn', route: 'pass' | 'warn', connected: 'pass' | 'warn' }}
 */
export function serverChecks(checks) {
  /** @param {CheckId} id @returns {'pass' | 'warn'} */
  const stateOf = id => (checks.find(c => c.id === id)?.state === 'pass' ? 'pass' : 'warn');
  return {
    document: stateOf('document'),
    valid: stateOf('valid'),
    route: stateOf('route'),
    connected: stateOf('connected'),
  };
}
