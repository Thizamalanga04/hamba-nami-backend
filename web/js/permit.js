/* Hamba nami permit tool (owner page only): permit text -> the roads it lists, in order -> a taxi line along the real roads.
   Runs on the owner's phone. The permit photo and its text never leave the phone; only the finished route line is published.
   What a permit holds (National Land Transport Regulations, reg 22): a route described by road names or road numbers,
   plus where it starts and ends. No GPS. So the owner checks the drawn line before publishing, and riders still see it as
   ESTIMATED until ride recordings confirm it. */
import { KX, KY, dist } from './geo.js';

export { dist };

/** @typedef {import('./geo.js').LngLat} LngLat */
/** @typedef {import('./planner.js').Line} Line */
/** @typedef {import('./planner.js').Stop} Stop */

/**
 * One route read from a permit.
 * @typedef {object} PermitRoute
 * @property {string} label e.g. 'Route 1'
 * @property {string} from where it starts, as written ('' when not found)
 * @property {string} to where it ends, as written
 * @property {string[]} via places it passes, as written
 * @property {string[]} codes road numbers, e.g. 'D1620'
 * @property {string} text the route's part of the (redacted) permit text
 * @property {boolean} andBack the permit allows the way back too
 */

/**
 * One step of a route the owner lists: a road (all the map's roads with that name or number) or a point on the map.
 * @typedef {object} RouteItem
 * @property {'road' | 'point'} kind
 * @property {string} [key] normalised name (roads)
 * @property {string} label as shown
 * @property {number[]} [names] indexes into roads.json names with this name
 * @property {number[]} [refs] indexes into roads.json refs with this number
 * @property {boolean} [unknown] a road-like name that is not on the map
 * @property {RouteItem | null} [guess] the closest name that is on the map
 * @property {LngLat} [p] where (points)
 */

/**
 * A route drawn along the roads, from roads().route(). ok false: error says what went wrong, in words for the owner.
 * @typedef {object} RouteResult
 * @property {boolean} ok
 * @property {string} [error]
 * @property {number} [deepest] how many listed items it got through before failing
 * @property {LngLat[]} [coords]
 * @property {number[]} [names] index into roads for each point
 * @property {string[]} [roads]
 * @property {Array<[number, number]>} [nostop] freeway stretches (point index ranges)
 * @property {string[]} [via] main roads, in order (at most 6)
 * @property {number} [length_m]
 * @property {number[]} [perItem] metres driven on each listed item
 * @property {number} [offList] metres on roads not on the list
 * @property {number[]} [onList] 1 for each piece on a listed road
 * @property {string[]} [warnings]
 * @property {RouteGap[]} [gaps] every stretch on roads not on the list, in order (warnings has the long ones in words)
 */

/**
 * A stretch of the drawn line on roads the permit does not list (it joins two listed roads).
 * @typedef {object} RouteGap
 * @property {number} m metres
 * @property {string[]} roads the names of those roads (names that are only a number, map leftovers, left out)
 * @property {string} after the listed road before it, or 'the start'
 * @property {string} before the listed road after it, or 'the end'
 */

/* ---------- privacy first: names, ID numbers and phone numbers are removed before anything else ---------- */

/* How redact() works, like a black marker on a photocopy of the permit:
   1. Labels. A permit puts a label before each personal detail: "HOLDER:", "ID NO", "CELL". Everything from the label
      to the end of its line is blacked out. Words before the label on the same line are kept only when they describe
      the route (a road, "ROUTE 1", "FROM"); anything else there could be a name, so it goes too. A label with nothing
      after it ("Full names:" alone on its line) means the detail is on the next line, so that line goes as well.
   2. Numbers. Any run of 9 or more digits, even split by spaces, dashes or brackets ("720612 5216 081",
      "+27 82 555 1234"), is an ID or phone number, wherever it is.
   3. E-mail addresses.
   A label has to look like a label (most need a colon), so a road named after a person, such as Mahatma Gandhi Road
   or Inkosi Albert Luthuli Freeway, is never mistaken for a holder's name. */

/** Words right after OPERATOR, OWNER, APPLICANT or NAME (with no colon) that show no person's name follows: a table's
    other column titles ("OPERATOR TAXI ASSOCIATION", "NAME ASSOCIATION"), an organisation's own name ("TAXI OWNER
    FORUM", "OWNER OPERATORS ASSOCIATION") or a sentence ("THE OPERATOR SHALL"). */
const NO_PERSON_NEXT = String.raw`(?:OF|THE|AND|OR|IS|ARE|SHALL|MAY|MUST|WILL|HAS|IN|ON|FOR|TO|AS|AT|BY|WITH|TAXIS?|ASS[O0]C\w*|ASSN|T\.?\s?O\.?\s?A|FORUMS?|COUNCILS?|ALLIANCES?|CO-?OP\w*|UNION|BODY|OPERATORS?|OWNERS?|DRIVERS?|COMMUTERS?|MINIBUS(?:ES)?|BUS(?:ES)?|TRANSPORT|NAMES?|DETAILS|NO|NR|NUMBER|ID|PERMIT|LICEN[CS]E|ROUTES?|REGION|AREA|VEHICLES?|REG(?:ISTRATION)?|TYPE|CODE|ADDRESS|CONTACT|SIGNATURE|MUNICIPALITY|DISTRICT|PROVINCE|DATE|DRIVEN|OPERATED|OWNED|METERED|LONG|LOCAL|TRAINING|SHUTTLE|CABS?|SERVICES?|GROUP)\b`;
/** Words before NAME that make it the name of a thing, not of a person: "ROAD NAMES", "ROUTE NAME", and the
    association's own label at the start of a line or a table cell ("TAXI ASSOCIATION NAME UMLAZI TAXI ASSOCIATION";
    not "UMLAZI TAXI ASSOCIATION NAME S ZULU"). */
const THING_BEFORE_NAME = String.raw`(?:\b(?:ROADS?|STREETS?|ROUTES?|PLACES?|RANKS?|STOPS?|TOWNS?|AREA|COMPANY|BUSINESS|TRADING)|(?:^|[|:;])\s*(?:TAXI\s+)?(?:ASS[O0]C\w*|ASSN)\.?)`;

/** Labels of personal details on a permit, and the note left in their place. Shared with permit-fields.js, so the
    checklist's suggestions treat the same labels as personal (copy a pattern before using it: they carry the g flag).
    Most need a colon; a few need none, because they only ever stand before a person: ISSUED TO, GRANTED TO, LICENSEE,
    REGISTERED OWNER, HOLDER, and OPERATOR, OWNER, APPLICANT or NAME followed by what can be a name ("OPERATOR S ZULU",
    not "OPERATOR TAXI ASSOCIATION"). */
export const PERSONAL_LABELS = [
  {
    says: '[ID removed]',
    label: /\b(?:I\.?\s?D\.?\s*(?:NO|NR|NUMBER)\b\.?|IDENTITY\b|PASSPORT\b|ID\s*[:;])/gi,
  },
  {
    says: '[name removed]',
    label: new RegExp(
      '\\b(?:' +
        [
          'HOLDER\\b',
          'SURNAMES?\\b',
          'INITIALS\\b',
          'FORENAMES?\\b',
          '(?:FULL|FIRST|GIVEN|CHRISTIAN)\\s+NAMES?\\b',
          'NAMES?\\s+OF\\s+(?:THE\\s+)?(?:HOLDER|OPERATOR|APPLICANT|OWNER|LICEN[CS]EE|PROPRIETOR)\\b',
          "(?:OPERATOR|APPLICANT|OWNER|PROPRIETOR)(?:['\u2019]?S)?\\s+NAMES?\\b",
          '(?:OPERATOR|APPLICANT|OWNER|PROPRIETOR|NAMES?)\\s*[:;]',
          // no colon: "ISSUED TO THANDEKA ZULU" (not "GRANTED TO OPERATE"), "LICENSEE", "REGISTERED OWNER"
          '(?:ISSUED|GRANTED)\\s+TO\\b(?!\\s+(?:OPERATE|CONVEY|CARRY|PROVIDE|RENDER|RUN|USE)\\b)',
          `LICEN[CS]EE(?:['\u2019]?S)?\\b(?!\\s+${NO_PERSON_NEXT})`,
          `REGISTERED\\s+OWNER\\b(?!['\u2019]S\\b)(?!\\s+${NO_PERSON_NEXT})`,
          // other wordings that only stand before a person
          '(?:IN\\s+(?:THE\\s+)?NAMES?\\s+OF|IN\\s+FAVOU?R\\s+OF|AWARDED\\s+TO)\\b',
          // no colon, and what follows can be a name: "OPERATOR S ZULU", "NAME THANDEKA ZULU"
          `(?:OPERATOR|APPLICANT|OWNER|PROPRIETOR)\\s+(?!${NO_PERSON_NEXT})(?=[A-Z])`,
          `NAMES?(?<!${THING_BEFORE_NAME}\\s+NAMES?)\\s+(?!${NO_PERSON_NEXT})(?=[A-Z])`,
          // ... with a mark between ("OPERATOR - S ZULU", "| NAME | S ZULU |", "NAME. S ZULU"), or alone at the end of
          // the line (the name is on the next line)
          `(?:OPERATOR|APPLICANT|OWNER|PROPRIETOR)(?:\\s+[-\u2013]|\\s*[|(.,])\\s*(?!${NO_PERSON_NEXT})(?=[A-Z])`,
          `NAMES?(?<!${THING_BEFORE_NAME}\\s+NAMES?)(?:\\s+[-\u2013]|\\s*[|(.,])\\s*(?!${NO_PERSON_NEXT})(?=[A-Z])`,
          `(?:OPERATOR|APPLICANT|PROPRIETOR|NAMES?(?<!${THING_BEFORE_NAME}\\s+NAMES?))\\s*$`,
        ].join('|') +
        ')',
      'gi',
    ),
  },
  {
    says: '[contact removed]',
    label:
      /\b(?:TEL|TELEPHONE|CELL|CELLPHONE|PHONE|MOBILE|FAX|E-?MAIL|CONTACT\s*(?:NO|NR|NUMBER|DETAILS)|(?:POSTAL|RESIDENTIAL|PHYSICAL|HOME)\s+ADDRESS)\b|\bADDRESS\s*[:;]/gi,
  },
];
/** Words that describe a route. Text before a label that has one of these is route text, and is kept. */
const ROUTE_WORDS =
  /\b(?:ROUTES?|FROM|VIA|ROAD|RD|STREET|AVENUE|AVE|DRIVE|FREEWAY|FWY|HIGHWAY|HWY|RANK|ORIGIN|DESTINATION)\b|\b(?:MR|ZM|[DPNRM])\s?\d{1,4}\b/i;
/** Route text starting again after a personal detail on the same line. */
const ROUTE_AGAIN = /\b(?:ROUTE|FROM|VIA)\b/i;
/** "ROAD NAMES:" or "ROUTE NAME:" starts a route description, not a person's name. */
const PLACE_BEFORE_NAME = /\b(?:ROAD|ROADS|STREET|STREETS|ROUTE|PLACE|RANK)\s*$/i;
/** A run of digits, maybe split by spaces, dashes or brackets, with the character before it (kept). */
const DIGIT_RUN = /(^|[^\d+])(\+?\(?\d(?:[ ()-]{0,2}\d)+)/g;
/** Runs this long or longer are ID or phone numbers (South African phone numbers have 10 digits, IDs 13). */
const PERSONAL_DIGITS = 9;

/**
 * The first personal-detail label in a line, or null.
 * @param {string} line
 * @returns {{ start: number, end: number, says: string } | null}
 */
function firstLabel(line) {
  /** @type {{ start: number, end: number, says: string } | null} */
  let first = null;
  for (const { label, says } of PERSONAL_LABELS) {
    label.lastIndex = 0;
    for (let m = label.exec(line); m; m = label.exec(line)) {
      const before = line.slice(0, m.index);
      if (before.endsWith('[')) continue; // a note this function left earlier, e.g. "[email removed]"
      if (/^NAMES?\b/i.test(m[0]) && PLACE_BEFORE_NAME.test(before)) continue;
      if (!first || m.index < first.start) first = { start: m.index, end: m.index + m[0].length, says };
      break;
    }
  }
  return first;
}

/**
 * One line with every labelled personal detail blacked out.
 * @param {string} line
 * @returns {{ text: string, open: string | null }} open: the line ends with a label and no detail (the detail is on
 *   the next line); it holds the note for that line
 */
function blackOutLabels(line) {
  const hit = firstLabel(line);
  if (!hit) return { text: line, open: null };
  const before = line.slice(0, hit.start);
  const kept = ROUTE_WORDS.test(before) ? before : '';
  const rest = line.slice(hit.end);
  const again = rest.search(ROUTE_AGAIN);
  if (again < 0) return { text: kept + hit.says, open: /[A-Za-z0-9]/.test(rest) ? null : hit.says };
  const after = blackOutLabels(rest.slice(again));
  return { text: `${kept}${hit.says} ${after.text}`, open: after.open };
}

/**
 * A run of digits as it may stay in the text: short numbers (road numbers, dates) stay, long ones go.
 * @param {string} run
 */
function blackOutNumber(run) {
  const digits = run.replace(/\D/g, '').length;
  if (digits < PERSONAL_DIGITS) return run;
  return digits === 13 ? '[ID removed]' : '[number removed]';
}

/**
 * The permit text without holder names, ID numbers, phone numbers or e-mail addresses.
 * @param {unknown} t
 * @returns {string}
 */
export function redact(t) {
  /** @type {string | null} the line before ended with a label: this line holds its detail */
  let pending = null;
  const lines = String(t || '')
    .split('\n')
    .map(line => {
      if (pending && line.trim()) {
        const says = pending;
        pending = null;
        if (!firstLabel(line) && !ROUTE_WORDS.test(line)) return says;
      }
      const { text, open } = blackOutLabels(line);
      if (open) pending = open;
      return text;
    });
  return lines
    .join('\n')
    .replace(DIGIT_RUN, (_, before, run) => before + blackOutNumber(run))
    .replace(/\S+@\S+\.\S+/g, '[email removed]');
}

/* ---------- the routes a permit describes ---------- */

const RANK_CODE = /\(([A-Z]{3}\d{4})\)/g;
const ROAD_CODE = /\b(?:MR|ZM|D|P|N|R|M)\s?\d{1,4}\b/g;
/** Where a place's name ends: VIA (the roads come next), a comma, a semicolon, a bracket (a rank code), the end of
    the line, or "and return". */
const PLACE_END = String.raw`(?=\s*(?:\bVIA\b|[,;(\n]|\b(?:AND\s+)?RETURN\b|\bAND\s+BACK\b|\bVICE\s+VERSA\b|$))`;
/** A colon, a full stop or a dash after a label ("FROM:", "TO -"). */
const LABEL_MARK = String.raw`\s*[:.\-\u2013]?\s*`;
/** Ways permits write "from A to B", tried in this order (each start and end must have letters: never a date such as
    "VALID FROM 2026/01/01 TO 2027/03/31"). */
const FROM_TO = [
  // "FROM A TO B", "FROM: A TO: B", "FROM (ORIGIN): A TO (DESTINATION): B", and FROM and TO on lines of their own
  new RegExp(
    String.raw`\bFROM\b\s*(?:\(\s*ORIGIN\s*\)|\bORIGIN\b)?${LABEL_MARK}([^\n,;:]{2,80}?)\s*` +
      String.raw`\bTO\b\s*(?:\(\s*DESTINATION\s*\)|\bDESTINATION\b)?${LABEL_MARK}([^\n,;(]{2,60}?)${PLACE_END}`,
    'gi',
  ),
  // "ORIGIN: A" and "DESTINATION: B", on one line or two (on one line the start ends where DESTINATION begins)
  new RegExp(
    String.raw`\bORIGIN\b\s*[:\-\u2013]\s*([^\n,;]{2,80}?)(?:${PLACE_END}[\s\S]*?|\s+)` +
      String.raw`\bDESTINATION\b\s*[:\-\u2013]\s*([^\n,;(]{2,60}?)${PLACE_END}`,
    'gi',
  ),
  // a line that is only "A TO B" or "A - B"
  /^\s*(?:ROUTE\s*\d+\s*)?([A-Z][A-Za-z' .]{2,40}?)\s+(?:TO|-|\u2013)\s+([A-Z][A-Za-z' .]{2,40})\s*$/gm,
];
/** A place passed ("VIA WOODHAVEN"), up to the next comma, full stop, semicolon, TO or the end of the line. */
const VIA_PLACE = /\bVIA\b\s*:?\s*([A-Za-z' .]{3,40}?)(?=[,.;\n]|\bTO\b|$)/gi;
/** A road, not a place: "VIA KENYON HOWDEN ROAD" lists a road (the road list has it), it is not a place passed. */
const ROAD_NAME =
  /\b(?:ROAD|RD|STREET|STR?|AVENUE|AVE?|DRIVE|DRV?|FREEWAY|FWY|HIGHWAY|HWY|LANE|LN|CRESCENT|CRES|WAY|BOULEVARD|BLVD)\.?$/i;

/** A start or end has letters in it (a date or a number is not a place). @param {string | undefined} s */
const hasPlaceName = s => /[A-Za-z]{3}/.test(String(s || '').replace(RANK_CODE, ''));

/** @param {unknown} s */
const cleanPlace = s =>
  String(s || '')
    .replace(RANK_CODE, '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.,:;-]+|[\s.,:;-]+$/g, '')
    .trim();

/**
 * A place from a permit as something to search for: "MONTCLAIR TAXI RANK (KPX0052)" -> "MONTCLAIR".
 * @param {unknown} s
 */
export const placeQuery = s =>
  cleanPlace(s)
    .replace(/\b(taxi|rank|ranks|terminus|approved|and return|return)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Read the routes out of permit text (redacted first).
 * @param {unknown} raw text read from the permit photo, or typed
 * @returns {{text: string, routes: PermitRoute[]}}
 */
export function parse(raw) {
  const text = redact(raw);
  const heads = [...text.matchAll(/^\s*ROUTE\s*(\d+)\b[:.\-\s]*/gim)];
  /** @type {Array<[string, string]>} */
  const blocks = [];
  if (heads.length) {
    heads.forEach((h, i) => {
      const end = i + 1 < heads.length ? heads[i + 1].index : text.length;
      blocks.push(['Route ' + h[1], text.slice(h.index + h[0].length, end)]);
    });
  } else {
    blocks.push(['Route 1', text]);
  }
  return { text, routes: blocks.map(([label, body]) => parseRoute(label, body)) };
}

/**
 * @param {string} label
 * @param {string} body
 * @returns {PermitRoute}
 */
function parseRoute(label, body) {
  let from = '';
  let to = '';
  for (const re of FROM_TO) {
    const m = [...body.matchAll(re)].find(hit => hasPlaceName(hit[1]) && hasPlaceName(hit[2]));
    if (m) {
      // "FROM A VIA B TO C": the start is A
      from = cleanPlace(m[1].replace(/\bVIA\b[\s\S]*$/i, ''));
      to = cleanPlace(m[2]);
      break;
    }
  }
  const via = [...body.matchAll(VIA_PLACE)].map(m => cleanPlace(m[1])).filter(place => place && !ROAD_NAME.test(place));
  const codes = [...new Set((body.toUpperCase().match(ROAD_CODE) || []).map(c => c.replace(/\s/g, '')))];
  const andBack = /\bRETURN\b|\bAND BACK\b|\bVICE VERSA\b/i.test(body);
  return { label, from, to, via, codes, text: body.trim(), andBack };
}

/* ---------- road names: one spelling for "Rd", "Rd.", "ROAD" ---------- */

const ABBR = {
  RD: 'ROAD',
  ST: 'STREET',
  STR: 'STREET',
  AVE: 'AVENUE',
  AV: 'AVENUE',
  DR: 'DRIVE',
  DRV: 'DRIVE',
  CRES: 'CRESCENT',
  CR: 'CRESCENT',
  PL: 'PLACE',
  LN: 'LANE',
  CL: 'CLOSE',
  TCE: 'TERRACE',
  TER: 'TERRACE',
  HWY: 'HIGHWAY',
  FWY: 'FREEWAY',
  BLVD: 'BOULEVARD',
  GDNS: 'GARDENS',
  GRV: 'GROVE',
  SQ: 'SQUARE',
  PDE: 'PARADE',
  EXT: 'EXTENSION',
};

/**
 * Words of a road name in one spelling: upper case, no punctuation, "D 1620" -> "D1620", "Rd" -> "ROAD"
 * (except as the first word, which is part of the name).
 * @param {unknown} s
 * @returns {string[]}
 */
export function tokens(s) {
  const t = String(s || '')
    .toUpperCase()
    .replace(/['\u2019`]/g, '')
    .replace(/\b(MR|ZM|[DPNRM])\s+(\d{1,4})\b/g, '$1$2')
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();
  return t ? t.split(' ').map((w, i) => (i > 0 && ABBR[w]) || w) : [];
}

/** A road name as a lookup key: "Kenyon Howden Rd." -> "KENYON HOWDEN ROAD". @param {unknown} s */
export const keyOf = s => tokens(s).join(' ');

/**
 * Edit distance between two words (letters to change, add or remove), giving up past max.
 * @param {string} a
 * @param {string} b
 * @param {number} max
 */
function lev(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let low = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      low = Math.min(low, cur[j]);
    }
    if (low > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

/* ---------- the road map (web/data/roads.json, built by scripts/build_map.py) ---------- */

/** What a metre of each class of road costs when no roads are listed: like the estimated lines, main roads first. */
const CLASS_COST = {
  motorway: 0.85,
  trunk: 0.85,
  primary: 0.9,
  secondary: 1,
  tertiary: 1.1,
  unclassified: 1.6,
  residential: 2.2,
  living_street: 4,
  service: 6,
  unknown: 3,
};
const OFF_LIST_COST = 4; // a named road not on the permit costs this many times as much: the line sticks to the list
const UNNAMED_COST = 1.6; // short unnamed links (slip roads, junctions) are needed to join listed roads
/* A list of map points only (a way riders rode, or points the owner tapped): the shortest way through them, so the
   line keeps to the way they went. Car parks and service lanes cost a little more, so it never cuts through one. */
const POINTS_ONLY_COST = 1;
const POINTS_ONLY_SERVICE_COST = 1.5;
const POINT_NEAR = 40; // metres: the line passes a map point when it drives a road piece this close (either carriageway)
const SNAP_GRID = 200; // metres: lookup squares for the nearest junction
const SNAP_MAX = 1500; // metres
const MAX_SEARCH = 6e6; // give up after looking at this many (junction, list position) states
const WARN_OFF_LIST = 400; // metres on unlisted roads before the owner is warned
/** A road "name" that is only a long number ("122239 Street"): a map-data leftover, never shown to the owner. Short
    ones ("750 Road") are real road names in some townships, so they stay. */
const NUMBER_ONLY_NAME = /^\d{5,}(?:\s+[A-Za-z]+)?$/;
const VIA_MIN = 400; // a road must carry the line this far to be named in "via ..."

/** Words that end a road name. */
const SUFFIX = new Set([
  'ROAD',
  'STREET',
  'AVENUE',
  'DRIVE',
  'CRESCENT',
  'PLACE',
  'LANE',
  'CLOSE',
  'TERRACE',
  'HIGHWAY',
  'FREEWAY',
  'BOULEVARD',
  'WAY',
  'GROVE',
  'PARADE',
]);
/** Words in route descriptions that are never part of a road name. */
const NOT_A_NAME = new Set([
  'FROM',
  'TO',
  'VIA',
  'ROUTE',
  'AND',
  'RETURN',
  'ON',
  'SAME',
  'THE',
  'INTO',
  'ALONG',
  'THEN',
  'TURN',
  'LEFT',
  'RIGHT',
  'ORIGIN',
  'DESTINATION',
  'RANK',
  'TAXI',
  'OFF',
  'ONTO',
  'OF',
  'AT',
  'BY',
]);

/**
 * The road map, ready to find roads by name and draw routes along them.
 * roads.json holds junctions (n: lon, lat pairs as integers) and road pieces
 * (e: [from junction, to junction, one-way (0 both, 1 forward, 2 backward), name index, ref index, class index,
 * bends]).
 * @param {any} data parsed web/data/roads.json
 */
export function roads(data) {
  const scale = data.scale || 1e5;
  const N = data.n.length / 2;
  const M = data.e.length;
  // junction positions in metres
  const X = new Float64Array(N);
  const Y = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    X[i] = (data.n[2 * i] / scale) * KX;
    Y[i] = (data.n[2 * i + 1] / scale) * KY;
  }
  // road pieces: ends, one-way, name, number, class, points and length
  const EA = new Int32Array(M);
  const EB = new Int32Array(M);
  const ED = new Uint8Array(M);
  const EN = new Int32Array(M);
  const ER = new Int32Array(M);
  const EC = new Uint8Array(M);
  const LEN = new Float64Array(M);
  // the box around each piece, in metres (to find the pieces near a map point quickly)
  const BX0 = new Float64Array(M);
  const BX1 = new Float64Array(M);
  const BY0 = new Float64Array(M);
  const BY1 = new Float64Array(M);
  /** @type {LngLat[][]} */
  const PTS = new Array(M);
  // how many pieces leave (outN, counted one ahead) and arrive at (inN) each junction
  const outN = new Int32Array(N + 1);
  const inN = new Int32Array(N);
  data.e.forEach((e, k) => {
    const [a, b, oneWay, nameIx, refIx, classIx, flat] = e;
    EA[k] = a;
    EB[k] = b;
    ED[k] = oneWay;
    EN[k] = nameIx;
    ER[k] = refIx;
    EC[k] = classIx;
    /** @type {LngLat[]} */
    const pts = [[data.n[2 * a] / scale, data.n[2 * a + 1] / scale]];
    let x = data.n[2 * a];
    let y = data.n[2 * a + 1];
    if (flat) {
      for (let i = 0; i < flat.length; i += 2) {
        x += flat[i];
        y += flat[i + 1];
        pts.push([x / scale, y / scale]);
      }
    }
    pts.push([data.n[2 * b] / scale, data.n[2 * b + 1] / scale]);
    PTS[k] = pts;
    let len = 0;
    for (let i = 1; i < pts.length; i++) len += dist(pts[i - 1], pts[i]);
    LEN[k] = len;
    BX0[k] = BY0[k] = Infinity;
    BX1[k] = BY1[k] = -Infinity;
    for (const [lon, lat] of pts) {
      BX0[k] = Math.min(BX0[k], lon * KX);
      BX1[k] = Math.max(BX1[k], lon * KX);
      BY0[k] = Math.min(BY0[k], lat * KY);
      BY1[k] = Math.max(BY1[k], lat * KY);
    }
    if (oneWay !== 2) {
      outN[a + 1]++;
      inN[b]++;
    }
    if (oneWay !== 1) {
      outN[b + 1]++;
      inN[a]++;
    }
  });
  // outE[outN[u] .. outN[u + 1]) = the pieces you can drive along from junction u; outF = 1 when driving a -> b
  for (let i = 0; i < N; i++) outN[i + 1] += outN[i];
  const outE = new Int32Array(outN[N]);
  const outF = new Uint8Array(outN[N]);
  const fill = outN.slice(0, N);
  for (let k = 0; k < M; k++) {
    if (ED[k] !== 2) {
      outE[fill[EA[k]]] = k;
      outF[fill[EA[k]]++] = 1;
    }
    if (ED[k] !== 1) {
      outE[fill[EB[k]]] = k;
      outF[fill[EB[k]]++] = 0;
    }
  }
  /** @type {string[]} */
  const classes = data.classes || [];
  const noStop = new Uint8Array(classes.length);
  classes.forEach((c, i) => {
    noStop[i] = /^motorway/.test(c) ? 1 : 0;
  });
  const classCost = classes.map(c => CLASS_COST[c.replace(/_link$/, '')] || 3);
  const pointsOnlyCost = classes.map(c =>
    /^(service|living_street)/.test(c) ? POINTS_ONLY_SERVICE_COST : POINTS_ONLY_COST,
  );
  /** @param {number} k */
  const label = k => data.names[EN[k]] || data.refs[ER[k]] || '';

  // name index: every road name and route number, by its first word
  /** @type {Map<string, {key: string, toks: string[], label: string, names: number[], refs: number[]}>} */
  const byKey = new Map();
  /** @param {string} name @param {'name' | 'ref'} kind @param {number} id */
  const addKey = (name, kind, id) => {
    const t = tokens(name);
    if (!t.length) return;
    if (kind === 'name' && t.length < 2) return; // one-word names ("Esplanade") match too much text
    const k = t.join(' ');
    if (!byKey.has(k)) byKey.set(k, { key: k, toks: t, label: name, names: [], refs: [] });
    byKey.get(k)[kind === 'name' ? 'names' : 'refs'].push(id);
  };
  data.names.forEach((n, i) => n && addKey(n, 'name', i));
  data.refs.forEach((n, i) => n && addKey(n, 'ref', i));
  const byFirstWord = new Map();
  byKey.forEach(r => {
    const f = r.toks[0];
    if (!byFirstWord.has(f)) byFirstWord.set(f, []);
    byFirstWord.get(f).push(r);
  });
  byFirstWord.forEach(list => list.sort((a, b) => b.toks.length - a.toks.length)); // longest name first

  /** @returns {RouteItem} */
  const item = r => ({ kind: 'road', key: r.key, label: r.label, names: r.names.slice(), refs: r.refs.slice() });

  /**
   * The roads named in a piece of text, in the order they appear. Road-like words that are not on the map
   * (a spelling or photo-reading mistake, or a road too new for the map) come back with no names, and a best guess.
   * @param {string} text
   * @returns {RouteItem[]}
   */
  function findRoads(text) {
    const t = tokens(text);
    /** @type {RouteItem[]} */
    const out = [];
    const add = (/** @type {RouteItem} */ it) => {
      if (!out.length || out[out.length - 1].key !== it.key) out.push(it);
    };
    for (let i = 0; i < t.length;) {
      const hit = (byFirstWord.get(t[i]) || []).find(r => r.toks.every((w, j) => t[i + j] === w));
      if (hit) {
        add(item(hit));
        i += hit.toks.length;
        continue;
      }
      // up to 4 name-like words followed by "Road", "Street"...: a road we do not know
      let j = i;
      while (j < t.length && j - i < 4 && /^[A-Z][A-Z0-9]*$/.test(t[j]) && !NOT_A_NAME.has(t[j]) && !SUFFIX.has(t[j]))
        j++;
      if (j > i && j < t.length && SUFFIX.has(t[j])) {
        const words = t.slice(i, j + 1);
        const asWritten = words.map(w => w[0] + w.slice(1).toLowerCase()).join(' ');
        const guess = suggest(asWritten, 1)[0];
        add({
          kind: 'road',
          key: words.join(' '),
          label: asWritten,
          names: [],
          refs: [],
          unknown: true,
          guess: guess || null,
        });
        i = j + 1;
        continue;
      }
      i++;
    }
    return out;
  }

  /**
   * Road names like what the owner typed (spelling mistakes allowed), best first.
   * @param {string} q
   * @param {number} [n] at most this many (6 when not given)
   * @returns {RouteItem[]}
   */
  function suggest(q, n) {
    const k = keyOf(q);
    if (k.length < 2) return [];
    const out = [];
    byKey.forEach(r => {
      let rank = 9;
      if (r.key === k) rank = 0;
      else if (r.key.startsWith(k)) rank = 1;
      else if (r.key.includes(k)) rank = 2;
      else if (k.length >= 5) {
        const d = lev(k, r.key.slice(0, k.length + 2), 2);
        if (d <= 2) rank = 3 + d;
      }
      if (rank < 9) out.push([rank, r.key.length, r]);
    });
    return out
      .sort((a, b) => a[0] - b[0] || a[1] - b[1])
      .slice(0, n || 6)
      .map(x => item(x[2]));
  }

  /** The road with exactly this name or number, or null. @param {string} name @returns {RouteItem | null} */
  const lookup = name => {
    const r = byKey.get(keyOf(name));
    return r ? item(r) : null;
  };

  // nearest junction a taxi can both reach and leave
  /** @type {Map<string, number[]>} */
  const grid = new Map();
  for (let i = 0; i < N; i++) {
    if (outN[i + 1] === outN[i] || !inN[i]) continue;
    const k = Math.floor(X[i] / SNAP_GRID) + ',' + Math.floor(Y[i] / SNAP_GRID);
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(i);
  }

  /**
   * The nearest junction a taxi can both reach and leave, or -1 when none is within max metres.
   * @param {LngLat} p
   * @param {number} [max] metres (1500 when not given)
   */
  function snap(p, max) {
    const limit = max || SNAP_MAX;
    const x = p[0] * KX;
    const y = p[1] * KY;
    const cx = Math.floor(x / SNAP_GRID);
    const cy = Math.floor(y / SNAP_GRID);
    const rings = Math.ceil(limit / SNAP_GRID);
    let best = -1;
    let bestD = Infinity;
    for (let r = 0; r <= rings; r++) {
      for (let gx = cx - r; gx <= cx + r; gx++) {
        for (let gy = cy - r; gy <= cy + r; gy++) {
          if (Math.max(Math.abs(gx - cx), Math.abs(gy - cy)) !== r) continue; // only the new ring
          for (const i of grid.get(gx + ',' + gy) || []) {
            const d = Math.hypot(X[i] - x, Y[i] - y);
            if (d < bestD) {
              bestD = d;
              best = i;
            }
          }
        }
      }
      if (best >= 0 && bestD <= r * SNAP_GRID) break; // nothing in a further ring can be closer
    }
    return bestD <= limit ? best : -1;
  }

  /**
   * Metres from a point (in metres) to a road piece.
   * @param {number} x
   * @param {number} y
   * @param {number} k
   */
  function pieceDistance(x, y, k) {
    const pts = PTS[k];
    let best = Infinity;
    for (let i = 1; i < pts.length; i++) {
      const ax = pts[i - 1][0] * KX;
      const ay = pts[i - 1][1] * KY;
      const dx = pts[i][0] * KX - ax;
      const dy = pts[i][1] * KY - ay;
      const len2 = dx * dx + dy * dy;
      const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2)) : 0;
      best = Math.min(best, Math.hypot(ax + t * dx - x, ay + t * dy - y));
    }
    return best;
  }

  /**
   * The road pieces a line passes a map point on: every piece within POINT_NEAR metres (both carriageways of a dual
   * road, so a point recorded on one side never forces a U-turn), or else the nearest piece within SNAP_MAX metres.
   * @param {LngLat} p
   * @returns {Set<number>} empty when no road is near
   */
  function piecesNear(p) {
    const x = p[0] * KX;
    const y = p[1] * KY;
    /** @type {Set<number>} */
    const near = new Set();
    let nearest = -1;
    let nearestD = SNAP_MAX;
    for (let k = 0; k < M; k++) {
      if (x < BX0[k] - SNAP_MAX || x > BX1[k] + SNAP_MAX || y < BY0[k] - SNAP_MAX || y > BY1[k] + SNAP_MAX) continue;
      const d = pieceDistance(x, y, k);
      if (d <= POINT_NEAR) near.add(k);
      if (d <= nearestD) {
        nearestD = d;
        nearest = k;
      }
    }
    if (!near.size && nearest >= 0) near.add(nearest);
    return near;
  }

  /**
   * The line from start to end that follows the listed roads and map points in order, obeying one-way streets.
   * Roads not on the list can be used to join them up, but cost OFF_LIST_COST times as much, so the line sticks
   * to the list. A map point is passed by driving a road piece next to it. With map points only (no roads listed,
   * e.g. a way riders rode), it is simply the shortest way through them along the roads.
   * It is a shortest-path search (A*) over (junction, how many list items done so far).
   * @param {LngLat} start
   * @param {LngLat} end
   * @param {RouteItem[]} [items]
   * @returns {RouteResult}
   */
  function route(start, end, items) {
    const list = items || [];
    const L = list.length;
    const S = L + 1; // states per junction: 0..L list items done
    const ns = snap(start);
    const ne = snap(end);
    if (ns < 0) return { ok: false, error: 'The start is not near a road on the map.' };
    if (ne < 0) return { ok: false, error: 'The end is not near a road on the map.' };
    const sets = list.map(it => (it.kind === 'road' ? { n: new Set(it.names), r: new Set(it.refs) } : null));
    const near = list.map(it => (it.kind === 'point' ? piecesNear(it.p) : null));
    const bad = list.findIndex((it, i) => it.kind === 'point' && !near[i].size);
    if (bad >= 0) return { ok: false, error: 'Point ' + (bad + 1) + ' is not near a road.' };
    const roadsListed = list.some(it => it.kind === 'road');
    /** Is piece k one of the roads of list item j? @param {number} k @param {number} j */
    const on = (k, j) => {
      const set = sets[j];
      return !!set && ((EN[k] && set.n.has(EN[k])) || (ER[k] && set.r.has(ER[k])));
    };
    /**
     * How many list items are done after driving piece k with j done: the next road when k is on it, or every map
     * point in a row that k passes (a long piece of freeway can pass several).
     * @param {number} k
     * @param {number} j
     */
    const doneAfter = (k, j) => {
      if (j >= L) return j;
      if (on(k, j)) return j + 1;
      let next = j;
      while (next < L && near[next] && near[next].has(k)) next++;
      return next;
    };
    /** Cost per metre of a piece that is not the current list road. @param {number} k */
    const other = k => {
      if (!L) return classCost[EC[k]]; // with no list: like the estimated lines
      if (!roadsListed) return pointsOnlyCost[EC[k]];
      return EN[k] || ER[k] ? OFF_LIST_COST : UNNAMED_COST;
    };
    const NS = N * S;
    const g = new Float64Array(NS).fill(Infinity);
    const prev = new Int32Array(NS).fill(-1);
    const via = new Int32Array(NS).fill(-1);
    const done = new Uint8Array(NS);
    const ex = X[ne];
    const ey = Y[ne];
    /** Straight-line metres to the end: never more than the real cost, so A* stays exact. @param {number} u */
    const toEnd = u => Math.hypot(X[u] - ex, Y[u] - ey);
    const heap = [];
    /** @param {number} st @param {number} cost @param {number} from @param {number} edge */
    const relax = (st, cost, from, edge) => {
      if (cost < g[st]) {
        g[st] = cost;
        prev[st] = from;
        via[st] = edge;
        hpush(heap, [cost + toEnd((st / S) | 0), st]);
      }
    };
    relax(ns * S, 0, -1, -1);
    let goal = -1;
    let deepest = 0;
    let settled = 0;
    while (heap.length) {
      const st = hpop(heap)[1];
      if (done[st]) continue;
      done[st] = 1;
      if (++settled > MAX_SEARCH) break;
      const u = (st / S) | 0;
      const j = st % S;
      const d = g[st];
      if (j > deepest) deepest = j;
      if (u === ne && j === L) {
        goal = st;
        break;
      }
      for (let q = outN[u]; q < outN[u + 1]; q++) {
        const k = outE[q];
        const f = outF[q];
        const v = f ? EB[k] : EA[k];
        const l = LEN[k];
        const code = k * 2 + f;
        const next = doneAfter(k, j);
        if (next > j) relax(v * S + next, d + l * (on(k, j) ? 1 : other(k)), st, code); // the next road, or points passed
        relax(v * S + j, d + l * (j > 0 && on(k, j - 1) ? 1 : other(k)), st, code);
      }
    }
    if (goal < 0) {
      const before = deepest > 0 ? list[deepest - 1].label : 'the start';
      const error =
        deepest < L
          ? 'Could not get from ' +
            before +
            ' onto ' +
            list[deepest].label +
            '. Check the order and spelling, or add a point on the map between them.'
          : 'Could not reach the end from ' + before + '. Check the end place.';
      return { ok: false, deepest, error };
    }
    // walk back from the end, then build the line the app uses
    const steps = [];
    for (let st = goal; prev[st] >= 0; st = prev[st]) {
      if (via[st] >= 0) steps.push({ k: via[st] >> 1, f: via[st] & 1, j: prev[st] % S, j2: st % S });
    }
    steps.reverse();
    return buildLine(steps, list, on, roadsListed);
  }

  /**
   * The finished line from the pieces driven: points, road names, freeway stretches and the owner's warnings.
   * @param {{k: number, f: number, j: number, j2: number}[]} steps piece k, driven a -> b when f is 1,
   *   with j list items done before it and j2 after it
   * @param {RouteItem[]} list
   * @param {(k: number, j: number) => boolean} on is piece k one of the roads of list item j?
   * @param {boolean} roadsListed false: the list has map points only, so no piece is "off the list"
   * @returns {RouteResult}
   */
  function buildLine(steps, list, on, roadsListed) {
    const L = list.length;
    /** @type {LngLat[]} */
    const coords = [];
    const labels = [];
    const pieceNoStop = [];
    const onList = [];
    const perItem = list.map(() => 0);
    /** @type {{m: number, roads: string[], after: string, before: string}[]} stretches on roads not on the list */
    const others = [];
    let run = null;
    steps.forEach(step => {
      const pts = step.f ? PTS[step.k] : PTS[step.k].slice().reverse();
      const name = label(step.k);
      // which listed road this piece counts for (-1: none, it only joins them up)
      let which = -1;
      if (step.j2 > step.j && on(step.k, step.j)) which = step.j;
      else if (step.j > 0 && on(step.k, step.j - 1)) which = step.j - 1;
      const listed = which >= 0 || !roadsListed;
      pts.forEach((p, i) => {
        if (coords.length && i === 0) return; // the first point is the last point of the piece before
        if (coords.length) {
          pieceNoStop.push(noStop[EC[step.k]]);
          onList.push(listed ? 1 : 0);
        }
        coords.push([Math.round(p[0] * 1e5) / 1e5, Math.round(p[1] * 1e5) / 1e5]);
        labels.push(name);
      });
      if (listed) {
        if (which >= 0) perItem[which] += LEN[step.k];
        run = null;
      } else {
        if (!run) {
          run = {
            m: 0,
            roads: [],
            after: step.j > 0 ? list[step.j - 1].label : 'the start',
            before: step.j < L ? list[step.j].label : 'the end',
          };
          others.push(run);
        }
        run.m += LEN[step.k];
        if (name && !NUMBER_ONLY_NAME.test(name) && !run.roads.includes(name)) run.roads.push(name);
      }
    });
    const table = [...new Set(labels)].sort();
    const indexOf = new Map(table.map((n, i) => [n, i]));
    let length = 0;
    for (let i = 1; i < coords.length; i++) length += dist(coords[i - 1], coords[i]);
    const warnings = others
      .filter(o => o.m >= WARN_OFF_LIST)
      .map(
        o =>
          'Between ' +
          o.after +
          ' and ' +
          o.before +
          ' the line uses ' +
          (o.m / 1000).toFixed(1) +
          ' km of roads not on the permit' +
          (o.roads.length ? ' (' + o.roads.slice(0, 3).join(', ') + ')' : '') +
          '. Check the order, or add those roads.',
      );
    return {
      ok: true,
      coords,
      names: labels.map(n => indexOf.get(n)),
      roads: table,
      nostop: stretches(pieceNoStop),
      via: mainRoads(steps).slice(0, 6),
      length_m: Math.round(length),
      perItem: perItem.map(Math.round),
      offList: Math.round(others.reduce((sum, o) => sum + o.m, 0)),
      onList,
      warnings,
      gaps: others.map(o => ({ m: Math.round(o.m), roads: o.roads, after: o.after, before: o.before })),
    };
  }

  /**
   * Runs of 1s as [first, last) index ranges: [0, 1, 1, 0] -> [[1, 3]].
   * @param {number[]} flags
   * @returns {Array<[number, number]>}
   */
  function stretches(flags) {
    /** @type {Array<[number, number]>} */
    const out = [];
    let first = null;
    flags.concat([0]).forEach((f, i) => {
      if (f && first === null) first = i;
      else if (!f && first !== null) {
        out.push([first, i]);
        first = null;
      }
    });
    return out;
  }

  /**
   * Road names that carry the line at least VIA_MIN metres in one go, in order.
   * @param {{k: number}[]} steps
   */
  function mainRoads(steps) {
    /** @type {string[]} */
    const out = [];
    let current = null;
    let m = 0;
    const finishRun = () => {
      if (current && m >= VIA_MIN && !out.includes(current)) out.push(current);
    };
    steps.forEach(step => {
      const name = label(step.k);
      if (name === current) {
        m += LEN[step.k];
      } else {
        finishRun();
        current = name;
        m = LEN[step.k];
      }
    });
    finishRun();
    return out;
  }

  return { route, findRoads, suggest, lookup, snap, size: { junctions: N, pieces: M, names: byKey.size } };
}

/* ---------- a finished route as a taxi line for the rider app (the shape of data/network.json lines) ---------- */

/**
 * A short id from a name: "Durban CBD" -> "durban-cbd".
 * @param {unknown} s
 */
export const slug = s =>
  String(s || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30)
    .replace(/-+$/, '') || 'x';

/**
 * A short fingerprint of some text: 6 letters and digits. The same text always gives the same fingerprint, and two
 * different texts almost never share one. (This is FNV-1a, a well-known simple hash; it keeps nothing secret.)
 * @param {string} text
 */
export function shortHash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36).padStart(6, '0').slice(-6);
}

/**
 * The id of a published route: where it starts and ends, plus a fingerprint of the roads and map points it follows.
 * Publishing the same route again keeps the id, so the new copy replaces the old one on the server. A different
 * route between the same two places (Route 2 of a permit, or another map-drawn route) gets its own id.
 * Ids look like "permit-montclair-to-durban-cbd-4k2x9q": at most 78 characters, which the server accepts
 * (worker/lines.js: lower-case letters, numbers and dashes, 3 to 80 characters).
 * @param {string} fromName
 * @param {string} toName
 * @param {string[]} [path] the roads and map points, in order
 */
export const lineId = (fromName, toName, path = []) => `permit-${slug(fromName)}-to-${slug(toName)}-${routeHash(path)}`;

/**
 * The last part of a published route's id: the same for the same route, whatever its sign says, so a route published
 * again after its sign was corrected can replace the earlier copy.
 * @param {string[]} path
 */
export const routeHash = path => shortHash(['route', ...path].map(keyOf).join('|'));

/**
 * The route-hash part of an id made by lineId, or '' for any other id.
 * @param {string} id
 */
export const routeHashOf = id => (/^permit-.+-to-.+-([0-9a-z]{6})$/.exec(id) || ['', ''])[1];

/** What the owner page calls an end chosen on the map until it knows a name for that place. */
export const MAP_POINT_NAMES = { from: 'Start (map point)', to: 'End (map point)' };

/**
 * Is this name unfit for riders to see on a taxi sign: empty, or a stand-in for a point chosen on the map?
 * @param {unknown} name
 */
export function isPlaceholderName(name) {
  const text = String(name ?? '').trim();
  return !text || /\bmap point\b/i.test(text) || /^(?:start|end)$/i.test(text);
}

/**
 * The id of the closest stop within max metres of p, or null.
 * @param {LngLat} p
 * @param {Stop[]} stops
 * @param {number} [max] metres (400 when not given)
 * @returns {string | null}
 */
export function nearestStop(p, stops, max) {
  let best = null;
  let bestD = Infinity;
  (stops || []).forEach(s => {
    const d = dist(p, [s.lon, s.lat]);
    if (d <= (max || 400) && d < bestD) {
      best = s.id;
      bestD = d;
    }
  });
  return best;
}

/**
 * What a published route rests on (the server keeps it with the route, and riders are told):
 *   { kind: 'permit', ... }  the owner checked a taxi permit: the checks of permit-check.js (pass or warn), the owner's
 *                            tick that they saw the original, and the month it is valid until ('' when not found).
 *                            Riders see FROM A TAXI PERMIT.
 *   { kind: 'riders' }       riders suggested and voted for this way, and the owner checked it on the map.
 *                            Riders see CONFIRMED BY RIDERS.
 * @typedef {{ kind: 'permit', checks: Record<'document' | 'valid' | 'route' | 'connected', 'pass' | 'warn'>,
 *   seen: true, validUntil: string } | { kind: 'riders' }} LineEvidence
 */

/**
 * The three-step permit checklist the owner confirmed (owner page, v0.16), sent with a 'verified' line. The server
 * never stores `number`: it keeps a keyed fingerprint of it and its last 4 characters (owner-only).
 * @typedef {object} PermitChecklist
 * @property {string} number the permit (operating licence) number, as the owner confirmed it
 * @property {{ province: string, area: string }} region province code (EC FS GP KZN LP MP NC NW WC) and area ('' if none)
 * @property {string} association the taxi association named on the permit
 * @property {{ number: true, region: true, association: true }} confirmed the owner ticked each of the three
 */

/**
 * A route ready to publish (POST /api/lines): a taxi line in the shape of data/network.json lines, plus what it rests
 * on. status 'permit' is the v0.13 kind, kept for routes published without evidence.
 * @typedef {Omit<Line, 'status' | 'permit'> & {
 *   status: 'permit' | 'verified' | 'confirmed',
 *   source?: 'riders',
 *   permit?: { listed: string[], checks?: Record<string, 'pass' | 'warn'>, seen?: true, validUntil?: string }
 *     & Partial<PermitChecklist>,
 * }} PublishLine
 */

/**
 * A drawn route as a taxi line to publish. Riders see toName on the taxi sign ("Toward Durban CBD").
 * @param {RouteResult} res from roads().route(), ok
 * @param {{id?: string, fromName: string, toName: string, from?: string | null, to?: string | null, corridor?: string,
 *   name?: string, replaces?: string[], listed?: string[], path?: string[], evidence?: LineEvidence}} o
 *   path: the roads and map points the route follows, for its id (listed when not given)
 * @returns {PublishLine}
 */
export function toLine(res, o) {
  // where the route itself starts and ends (to about 1 km, so a slightly different tap is still the same route) is
  // part of its id: a way back along the same roads, or a route whose two ends carry the same name, gets its own id
  const ends = (res.coords || []).filter((_, i, all) => i === 0 || i === all.length - 1);
  const [first, last] = ends.map(c => c.map(n => n.toFixed(2)).join(','));
  const id = o.id || lineId(o.fromName, o.toName, [first || '', ...(o.path || o.listed || []), last || '']);
  const listed = (o.listed || []).slice(0, 60);
  /** @type {PublishLine} */
  const line = {
    id,
    corridor: o.corridor || id,
    from: o.from || null,
    to: o.to || null,
    name: o.name || o.fromName + ' \u2192 ' + o.toName,
    toward: o.toName,
    via: res.via,
    status: 'permit',
    length_m: res.length_m,
    coords: res.coords,
    names: res.names,
    roads: res.roads,
    nostop: res.nostop,
    replaces: o.replaces || [],
    permit: { listed },
  };
  const evidence = o.evidence;
  if (evidence?.kind === 'permit') {
    line.status = 'verified';
    line.permit = { listed, checks: { ...evidence.checks }, seen: true, validUntil: evidence.validUntil };
  } else if (evidence?.kind === 'riders') {
    // riders' way: nothing of a permit goes with it
    line.status = 'confirmed';
    line.source = 'riders';
    delete line.permit;
  }
  return line;
}

/**
 * A way riders rode, ready for the route editor: its start, its end, and map points along it, one about every `every`
 * metres (further apart on a long way, so there are never more than `max`). Drawing the route through the points
 * follows the real roads the riders took, and the points are real recorded positions, never made up in between.
 * @param {LngLat[]} pts the recorded way, in order
 * @param {{ every?: number, max?: number }} [options] every: metres between points (400); max: most points (40)
 * @returns {{ from: LngLat, to: LngLat, points: LngLat[] } | null} null when it is not a way (fewer than 2 points)
 */
export function pointsAlong(pts, { every = 400, max = 40 } = {}) {
  if (!Array.isArray(pts) || pts.length < 2) return null;
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += dist(pts[i - 1], pts[i]);
  const step = Math.max(every, total / (max + 1));
  /** @type {LngLat[]} */
  const points = [];
  let walked = 0;
  let nextAt = step;
  for (let i = 1; i < pts.length - 1; i++) {
    walked += dist(pts[i - 1], pts[i]);
    // a point closer than half a step to the end adds nothing: the end is there
    if (walked >= nextAt && total - walked >= step / 2) {
      points.push([pts[i][0], pts[i][1]]);
      nextAt = walked + step;
    }
  }
  return {
    from: [pts[0][0], pts[0][1]],
    to: [pts[pts.length - 1][0], pts[pts.length - 1][1]],
    points: points.slice(0, max),
  };
}

/* A small binary heap of [cost, id]: always hands back the smallest cost first. */

/** @param {number[][]} h @param {number[]} x */
function hpush(h, x) {
  h.push(x);
  let i = h.length - 1;
  while (i > 0) {
    const p = (i - 1) >> 1;
    if (h[p][0] <= h[i][0]) break;
    [h[p], h[i]] = [h[i], h[p]];
    i = p;
  }
}

/** @param {number[][]} h */
function hpop(h) {
  const top = h[0];
  const last = h.pop();
  if (h.length) {
    h[0] = last;
    let i = 0;
    for (;;) {
      const l = 2 * i + 1;
      const r = l + 1;
      let m = i;
      if (l < h.length && h[l][0] < h[m][0]) m = l;
      if (r < h.length && h[r][0] < h[m][0]) m = r;
      if (m === i) break;
      [h[m], h[i]] = [h[i], h[m]];
      i = m;
    }
  }
  return top;
}
