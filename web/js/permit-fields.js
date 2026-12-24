/* The three things the owner checks on a taxi permit before its route is published or updated (owner page, "Scan a
   permit", step 2 "Checklist"): the permit number, the region (province and area) and the taxi association.
   Pure: no page code, so it is tested in tests/web/permit-fields.test.js with messy text as a phone reads it.

   These functions read the RAW text from the photo, on the phone, before redact() blacks out names and numbers
   (redact() would remove a long permit number too). They are careful in the same way redact() is, and use its list of
   personal labels (permit.js PERSONAL_LABELS):
     - the permit number is only taken right after a label such as PERMIT NO or OPERATING LICENCE NO (the strongest
       label wins, and a vehicle's or driver's licence never counts), never when a holder, ID or name label stands
       right before that label, and never when it holds an ID number or a phone number, even inside it (stricter than
       what the owner may type: checkPermitNumber() refuses only what surely is one);
     - the association is an organisation (it ends with Association, T.O.A., Forum ...), never a person: when what is
       found holds anything redact() would black out, a line starts with an unlabelled NAME, two association names run
       together, or a table's header row puts a person's column beside it, nothing is suggested.
   What they find is only a suggestion: the owner checks each one against the permit and confirms it.
   The number is never kept: the page sends it once with the route (the server keeps a keyed fingerprint and the last
   4 characters only), and it never goes in logs, web addresses or the phone's storage.
   The server (worker/lines.js) uses holdsPersonalNumber() and associationProblem() from here, so both sides refuse the
   same numbers and names. */
import { PERSONAL_LABELS, redact } from './permit.js';

/** South Africa's nine provinces, with the codes the server keeps (worker, contract v0.16). */
export const PROVINCES = /** @type {const} */ ([
  { code: 'EC', name: 'Eastern Cape' },
  { code: 'FS', name: 'Free State' },
  { code: 'GP', name: 'Gauteng' },
  { code: 'KZN', name: 'KwaZulu-Natal' },
  { code: 'LP', name: 'Limpopo' },
  { code: 'MP', name: 'Mpumalanga' },
  { code: 'NC', name: 'Northern Cape' },
  { code: 'NW', name: 'North West' },
  { code: 'WC', name: 'Western Cape' },
]);

/** @typedef {(typeof PROVINCES)[number]['code']} ProvinceCode */

/** Where Hamba nami starts (Durban south): the province when the photo names none. */
export const DEFAULT_PROVINCE = 'KZN';

/** @param {string} code @returns {string} the province's full name, or '' for an unknown code */
export const provinceName = code => PROVINCES.find(p => p.code === code)?.name ?? '';

/** redact()'s personal labels as one pattern without the g flag (theirs keep a position between calls). */
const SHARED_PERSONAL = PERSONAL_LABELS.map(({ label }) => `(?:${label.source})`).join('|');

/**
 * The index of the next line that has something on it, or -1. A loop, not a copy of the rest of the lines: a label on
 * every line of a long paste stays quick.
 * @param {string[]} lines
 * @param {number} at
 */
function nextFilledLine(lines, at) {
  for (let j = at + 1; j < lines.length; j++) if (lines[j].trim()) return j;
  return -1;
}

/* ---------- the permit number ---------- */

/** Most characters a permit number may have (after tidying), and fewest. */
const NUMBER_MAX = 40;
const NUMBER_MIN = 3;

/**
 * A permit number as it is sent: upper case, no spaces at the ends or doubled, and only A-Z, 0-9, / - . and spaces.
 * @param {unknown} value
 */
export const normalisePermitNumber = value =>
  String(value ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9/.\- ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * The number without spaces, / - and ., as the server fingerprints it.
 * @param {string} value
 */
const squeeze = value => normalisePermitNumber(value).replace(/[\s/.-]+/g, '');

/**
 * The last 4 characters of the number, the only part that is kept (owner-only): "Permit ending 4821".
 * @param {string} value
 */
export const permitEnding = value => squeeze(value).slice(-4);

/** A South African ID number (13 digits) or phone number (10 digits starting 0, or 27 and 9 more), digits only. */
const PERSONAL_SHAPE = /^(?:\d{13}|0\d{9}|27\d{9})$/;

/**
 * Is this an ID number or a phone number, or does it hold an ID number written in one piece? Then it is not a permit
 * number. The server refuses exactly the same (worker/lines.js readPermitNumber). Only what is surely personal is
 * refused (owner decision v0.16): the number is never stored, only a keyed fingerprint and its last 4 characters, so
 * turning away a real permit would cost more than it protects.
 *   - the whole value, with spaces . / - ( ) + left out, is 13 digits (an ID number) or a phone number:
 *     "7206125216081", "082 555 1234", "031/555-1234", "+27 82 555 1234";
 *   - or it holds 13 or more digits with nothing between them: "KZN 7206125216081".
 * Permit numbers such as "OL 0457/2019/01", "GP-2021-118842" and "KZN 2019 04567" pass.
 * @param {unknown} value
 * @returns {boolean}
 */
export function holdsPersonalNumber(value) {
  // as the server writes it: marks other than / . - and spaces are left out (not turned into spaces)
  const text = String(value ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9/.\- ]+/g, '');
  return /\d{13}/.test(text) || PERSONAL_SHAPE.test(text.replace(/[\s/.-]+/g, ''));
}

/** Digits, maybe split by spaces, dots, dashes, slashes or brackets: "082 555 1234", "720612-5216-081". */
const DIGIT_RUN = /\d(?:[\s./()+-]{0,3}\d)*/g;

/**
 * Stricter, for what the page fills in by itself (never an ID or phone number, even inside a longer value): does any
 * stretch of the text read as one? 13 or more digits split only by spaces and marks, or groups of digits side by side
 * that together make a phone number ("LKN 4821 082 555 1234"). A year and a number side by side ("GP-2021-118842",
 * "KZN 2019 04567") are not one. The owner can still type what this turns away; checkPermitNumber() decides.
 * @param {string} text
 */
function mayHoldPersonalNumber(text) {
  if (holdsPersonalNumber(text)) return true;
  for (const run of text.match(DIGIT_RUN) ?? []) {
    const groups = run.split(/\D+/);
    if (groups.join('').length >= 13) return true;
    for (let i = 0; i < groups.length; i++) {
      let digits = '';
      for (let j = i; j < groups.length && digits.length < 11; j++) {
        digits += groups[j];
        if (/^(?:0\d{9}|27\d{9})$/.test(digits)) return true;
      }
    }
  }
  return false;
}

/**
 * Is this a permit number the server takes? Plain words for the owner when not.
 * @param {unknown} value
 * @returns {{ ok: true, value: string } | { ok: false, problem: string }}
 */
export function checkPermitNumber(value) {
  const tidy = normalisePermitNumber(value);
  if (!tidy) return { ok: false, problem: 'Type the permit number.' };
  if (tidy.length < NUMBER_MIN || tidy.length > NUMBER_MAX || !/\d/.test(tidy)) {
    return { ok: false, problem: 'Type the permit number as it is on the permit: letters and at least one number.' };
  }
  // what was typed, before its marks became spaces: the server reads "KZN 720612(5216)081" as one long run
  if (holdsPersonalNumber(value)) {
    return { ok: false, problem: 'That looks like an ID or phone number. Type the permit number.' };
  }
  return { ok: true, value: tidy };
}

/** The letter O read as a zero, and the other way round, in the words of a label: "N0", "L1CENCE". */
const O = '[O0]';
const I = '[I1L]';
/** "NO", "NO.", "Nº", "N°", "NR", "NUMBER", "#" after a permit word. */
const NUMBER_WORD = `(?:N${O}\\b\\.?|N[\\u00ba\\u00b0]\\.?|NR\\b\\.?|NUMB?ER\\b|#)`;
/** Labels a permit number follows, strongest first: the strongest label with a number wins, wherever it is. Each
    needs a number word ("PERMIT NO"), except the bare "OPERATING LICENCE" heading (tried last), which counts only when
    the value has a digit in its first word. */
const NUMBER_LABELS = [
  new RegExp(`\\b${O}PERAT${I}NG\\s+L${I}CEN[CS]E\\s*${NUMBER_WORD}`, 'g'),
  new RegExp(`\\bPERM${I}T\\s*${NUMBER_WORD}`, 'g'),
  new RegExp(`\\b${O}\\.?\\s?L\\.?\\s*${NUMBER_WORD}`, 'g'),
  new RegExp(`\\bL${I}CEN[CS]E\\s*${NUMBER_WORD}`, 'g'),
  new RegExp(`\\bCERT${I}F${I}CATE\\s*${NUMBER_WORD}|\\bCERT\\.?\\s*${NUMBER_WORD}`, 'g'),
];
/** The same labels without the g flag, to ask where a line's first label is. */
const NUMBER_LABELS_ONCE = NUMBER_LABELS.map(label => new RegExp(label.source));
const BARE_LABEL = new RegExp(`\\b${O}PERAT${I}NG\\s+L${I}CEN[CS]E\\b`, 'g');
/** From this label on (LICENCE, CERTIFICATE) the word before it matters: a vehicle's or a driver's is not the permit. */
const WEAK_LABELS = 3;
/** "VEHICLE LICENCE NO" (the number plate), "ROADWORTHY CERTIFICATE NO", "PrDP LICENCE NO": not the permit. */
const NOT_THE_PERMIT =
  /\b(?:VEHICLE|MOTOR|ROADWORTHY|REGISTRATION|PRDP|PDP|DRIV(?:ER|ING)(?:['\u2019]?S)?)[\s.:'\u2019-]*$/;
/** A personal-detail label in the one or two words right before the permit label ("DRIVER'S LICENCE NO", "ID NO"):
    what follows is the person's, not the permit's. Words further back on the line are another column's
    ("OPERATOR: S ZULU   PERMIT NO: ..."). */
const PERSONAL_BEFORE = new RegExp(
  `\\b(?:HOLDER|NAMES?|SURNAMES?|INITIALS|I\\.?\\s?D\\.?|IDENTITY|PASSPORT|DRIV(?:ER|ING)(?:['\\u2019]?S)?|TEL|CELL|PHONE|MOBILE|FAX)\\b|${SHARED_PERSONAL}`,
  'i',
);
/** Words that end a permit number: the next label on the line. */
const STOP_WORDS = new Set([
  'ID',
  'NO',
  'NR',
  'TEL',
  'CELL',
  'PHONE',
  'FAX',
  'NAME',
  'NAMES',
  'HOLDER',
  'DATE',
  'VALID',
  'ISSUED',
  'ISSUE',
  'EXPIRY',
  'EXPIRES',
  'ROUTE',
  'FROM',
  'TO',
  'VEHICLE',
  'REG',
  'MAKE',
  'MODEL',
  'SEATS',
  'AND',
  'OF',
  'THE',
]);
/** A person's title (MR, MRS, MS, MISS, DR): a name follows, so a permit number never starts with one or runs on into
    one ("PERMIT NO: MR ZULU 7206125216" is a person's name and number). */
const TITLES = new Set(['MR', 'MRS', 'MS', 'MISS', 'DR']);
/** How much of the text after a label is read for the number (characters). */
const VALUE_REACH = 160;
/** A number word right at the start: "OPERATING LICENCE NO" is a labelled heading, not a bare one. */
const STARTS_WITH_NUMBER_WORD = new RegExp(`^\\s*${NUMBER_WORD}`);
/** One word of a permit number: letters, digits and / - . inside. */
const NUMBER_PART = /^[A-Z0-9][A-Z0-9/.-]*$/;
/** What stands between a label and its value: colons, dashes (long ones too), a form's ruled lines read as '|',
    '»', 'º', quotes and brackets. */
const VALUE_START = /^[\s:;.,#=|\-\u2013\u2014\u00ab\u00bb\u00ba\u00b0"'\u2018\u2019\u201c\u201d[\]()]+/;
/** Marks after a word that end the number with it: "LKN0146714," "LKN0146714 |" "(LKN0146714)". */
const WORD_END = /[,;:|)\]"'\u2019\u201d\u00bb]+$/;
/** A road number after the permit number ("2019/4567 R102"): part of the route, not of the number. */
const ROAD_CODE = /^(?:MR|ZM|[DPNRM])\d{1,4}$/;
/** A date ("31/03/2027", "2027-03-31"): when the permit is valid, not its number. */
const DATE =
  /^(?:(?:0?[1-9]|[12]\d|3[01])[/.-](?:0?[1-9]|1[0-2])[/.-](?:19|20)?\d{2}|(?:19|20)\d{2}[/.-](?:0?[1-9]|1[0-2])[/.-](?:0?[1-9]|[12]\d|3[01]))$/;
/** A year or years ("2023", "2023/24") after the bare heading: the permit's year, not its number. */
const YEAR = /^(?:19|20)\d{2}(?:[/-](?:19|20)?\d{2})?$/;
/** Letter-only codes a permit number may start with on the line under its label ("KZN 4821"): provinces, OL, the
    regulators. Any other word there (a name: "S ZULU 7206125216081") means the line is not the number. */
const NUMBER_CODES = new Set(['KZN', 'GP', 'EC', 'WC', 'NC', 'NW', 'FS', 'LP', 'MP', 'OL', 'PRE', 'NLTA', 'LKN']);

/**
 * The value written after a label: up to 5 words that look like a permit number, from the same line, or from the next
 * line when the label ends its line ("OPERATING LICENCE NO:" then the number below).
 * @param {string[]} lines
 * @param {number} at the line of the label
 * @param {string} rest what follows the label on its line
 * @param {boolean} bare the label has no number word: the first word must have a digit
 */
function valueAfter(lines, at, rest, bare) {
  // a permit number is short: only the start of what follows is read, so a very long line costs no more
  let text = rest.slice(0, VALUE_REACH).replace(VALUE_START, '');
  let below = false;
  if (!text.trim() && !bare) {
    const next = nextFilledLine(lines, at);
    if (next < 0) return '';
    text = lines[next].trimStart().slice(0, VALUE_REACH).replace(VALUE_START, '');
    if (firstLabelAt(text) === 0) return '';
    below = true;
  }
  /** @type {string[]} */
  const taken = [];
  let sawDigit = false;
  for (const raw of text.split(/\s+/)) {
    const word = raw.replace(WORD_END, '');
    if (!word || !NUMBER_PART.test(word) || STOP_WORDS.has(word.replace(/\.$/, ''))) break;
    // a title: a person's name follows. Not part of the number, and nothing before it is either when the number has
    // not started yet ("PERMIT NO: MR ZULU 7206125216")
    if (TITLES.has(word.replace(/\.$/, ''))) {
      if (!sawDigit) return '';
      break;
    }
    // an ID or phone number, a date, or a road number after the permit number: not part of it
    if ((!/[A-Z]/.test(word) && mayHoldPersonalNumber(word)) || DATE.test(word)) break;
    if (sawDigit && ROAD_CODE.test(word)) break;
    const digit = /\d/.test(word);
    // a word after the number, a long word, or on the line below a word before the number that is not a known code
    // (a name, "I.D."): not it
    if (!digit && (sawDigit || word.length > 4 || (below && !NUMBER_CODES.has(word)))) break;
    if (bare && !taken.length && !digit) return '';
    taken.push(word);
    sawDigit = sawDigit || digit;
    if (taken.length === 5 || raw !== word) break; // a comma or colon after a word ends the value
  }
  const value = normalisePermitNumber(taken.join(' ')).replace(/[.\-/]+$/, '');
  if (bare && YEAR.test(value)) return '';
  return sawDigit && checkPermitNumber(value).ok && !mayHoldPersonalNumber(value) ? value : '';
}

/**
 * Is there a personal-detail label in the one or two words right before a permit label at `at`? A word with a digit
 * is the value of the label before it, and ends the look back: "ID: 7206125216081   PERMIT NO: ..." is two fields.
 * @param {string} line already upper case
 * @param {number} at
 */
function personalJustBefore(line, at) {
  /** @type {string[]} */
  const words = [];
  for (const word of line
    .slice(Math.max(0, at - 60), at)
    .trim()
    .split(/\s+/)
    .slice(-2)
    .reverse()) {
    if (/\d/.test(word)) break;
    words.unshift(word);
  }
  return PERSONAL_BEFORE.test(words.join(' '));
}

/**
 * Where a permit-number label starts in a line (-1 when it has none).
 * @param {string} line already upper case
 */
function firstLabelAt(line) {
  let first = -1;
  for (const label of NUMBER_LABELS_ONCE) {
    const m = label.exec(line);
    if (m && (first < 0 || m.index < first)) first = m.index;
  }
  return first;
}

/**
 * The permit (operating licence) number in the text read from the photo, or '' when there is no clear one. The
 * strongest label with a number wins (OPERATING LICENCE NO, then PERMIT NO, OL NO, LICENCE NO, CERTIFICATE NO, then the
 * bare OPERATING LICENCE heading); among the same label, the first.
 * @param {unknown} rawText the text before redaction
 * @returns {string}
 */
export function findPermitNumber(rawText) {
  const lines = String(rawText ?? '')
    .toUpperCase()
    .split(/\r?\n/);
  const labels = [...NUMBER_LABELS, BARE_LABEL];
  for (let strength = 0; strength < labels.length; strength++) {
    const label = labels[strength];
    const bare = label === BARE_LABEL;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      label.lastIndex = 0;
      for (let m = label.exec(line); m; m = label.exec(line)) {
        // "DRIVER'S LICENCE NO", "ID NO ...": the label is the person's
        if (personalJustBefore(line, m.index)) continue;
        if (strength >= WEAK_LABELS && !bare && NOT_THE_PERMIT.test(line.slice(Math.max(0, m.index - 40), m.index))) {
          continue;
        }
        const after = line.slice(m.index + m[0].length, m.index + m[0].length + VALUE_REACH);
        // the bare heading followed by a number word is one of the labels above: it was tried already
        if (bare && STARTS_WITH_NUMBER_WORD.test(after)) continue;
        const value = valueAfter(lines, i, after, bare);
        if (value) return value;
      }
    }
  }
  return '';
}

/* ---------- the region ---------- */

/** Words for each province, as permits and phone cameras write them. */
const PROVINCE_WORDS = [
  { code: 'KZN', re: /\bKWA[\s-]?ZULU[\s-]*NATAL\b|\bK\.?\s?Z\.?\s?N\b\.?|\bKWAZULU\b/g },
  { code: 'GP', re: /\bGAUTENG\b/g },
  { code: 'WC', re: /\bWESTERN[\s-]+CAPE\b|\bW\.\s?CAPE\b/g },
  { code: 'EC', re: /\bEASTERN[\s-]+CAPE\b|\bE\.\s?CAPE\b/g },
  { code: 'NC', re: /\bNORTHERN[\s-]+CAPE\b/g },
  { code: 'FS', re: /\bFREE[\s-]+STATE\b/g },
  { code: 'LP', re: /\bLIMPOPO\b/g },
  { code: 'MP', re: /\bMPUMALANGA\b/g },
  {
    code: 'NW',
    re: /\bNORTH[\s-]+WEST\s+PROVINCE\b|\bNORTH[\s-]?WEST\b(?!\s+(?:ST|STREET|RD|ROAD|AVE|AVENUE|DRIVE)\b)/g,
  },
];

/** Municipalities by the words for them (the municipality's own name first, then its towns), and their province. */
const AREAS = [
  {
    area: 'eThekwini',
    code: 'KZN',
    re: /\bETHEKWINI\b|\bDURBAN\b|\bPINETOWN\b|\bUMLAZI\b|\bCHATSWORTH\b|\bAMANZIMTOTI\b|\bCLAIRWOOD\b/g,
  },
  { area: 'Msunduzi', code: 'KZN', re: /\bMSUNDUZI\b|\bPIETERMARITZBURG\b/g },
  { area: 'uMhlathuze', code: 'KZN', re: /\bUMHLATHUZE\b|\bRICHARDS\s+BAY\b|\bEMPANGENI\b/g },
  { area: 'Newcastle', code: 'KZN', re: /\bNEWCASTLE\b/g },
  { area: 'Johannesburg', code: 'GP', re: /\bJOHANNESBURG\b|\bSOWETO\b/g },
  { area: 'Tshwane', code: 'GP', re: /\bTSHWANE\b|\bPRETORIA\b/g },
  { area: 'Ekurhuleni', code: 'GP', re: /\bEKURHULENI\b|\bGERMISTON\b/g },
  { area: 'Cape Town', code: 'WC', re: /\bCAPE\s+TOWN\b/g },
  { area: 'Nelson Mandela Bay', code: 'EC', re: /\bNELSON\s+MANDELA\s+BAY\b|\bGQEBERHA\b|\bPORT\s+ELIZABETH\b/g },
  { area: 'Buffalo City', code: 'EC', re: /\bBUFFALO\s+CITY\b|\bEAST\s+LONDON\b/g },
  { area: 'Mangaung', code: 'FS', re: /\bMANGAUNG\b|\bBLOEMFONTEIN\b/g },
  { area: 'Polokwane', code: 'LP', re: /\bPOLOKWANE\b/g },
  { area: 'Mbombela', code: 'MP', re: /\bMBOMBELA\b|\bNELSPRUIT\b/g },
  { area: 'Rustenburg', code: 'NW', re: /\bRUSTENBURG\b/g },
  { area: 'Sol Plaatje', code: 'NC', re: /\bSOL\s+PLAATJE\b|\bKIMBERLEY\b/g },
];

/** A label before the permit's own area: "MUNICIPALITY:", "AREA:", "REGION:", "| DISTRICT |". */
const AREA_LABEL = /\b(?:MUNICIPALITY|MUNICIPAL\s+AREA|AREA|REGION|DISTRICT)\s*(?:[:;|]|-\s)|\bMUNICIPALITY\s+(?=\S)/g;
/** How much after an area label is read (characters). */
const AREA_REACH = 60;
/** A line that describes the route: its places say where the taxi works, more than an office's postal address. */
const ROUTE_LINE = /\b(?:ROUTES?|FROM|TO|VIA|ORIGIN|DESTINATION)\b/;

/**
 * How the region was found, so the page can say it honestly: 'label' (a province or area label, or the province's
 * name, was read), 'place' (only guessed from a place on the route), 'none' (nothing: KwaZulu-Natal by default).
 * @typedef {'label' | 'place' | 'none'} RegionHow
 */

/**
 * The area named after a MUNICIPALITY / AREA / REGION label, in this province (any when null), or null.
 * @param {string[]} lines upper case
 * @param {string | null} code
 */
function labelledArea(lines, code) {
  for (let i = 0; i < lines.length; i++) {
    AREA_LABEL.lastIndex = 0;
    for (let m = AREA_LABEL.exec(lines[i]); m; m = AREA_LABEL.exec(lines[i])) {
      const start = m.index + m[0].length;
      let after = lines[i].slice(start, start + AREA_REACH);
      if (!after.trim()) {
        const next = nextFilledLine(lines, i);
        after = next < 0 ? '' : lines[next].slice(0, AREA_REACH);
      }
      /** @type {{ area: string, code: string, at: number } | null} */
      let first = null;
      for (const entry of AREAS) {
        if (code && entry.code !== code) continue;
        const hit = after.match(new RegExp(entry.re.source));
        if (hit && (!first || hit.index < first.at)) first = { area: entry.area, code: entry.code, at: hit.index };
      }
      if (first) return first;
    }
  }
  return null;
}

/** What is joined to a province word by '/' or '-', before it and after it: "2019/0045/" in "2019/0045/KZN". Only a
    stretch this long is read on each side, so a long run of marks stays quick. */
const JOINED_BEFORE = /(?:[A-Z0-9.]*[/-])+$/;
const JOINED_AFTER = /^\.?(?:[/-][A-Z0-9.]*)+/;
const JOINED_REACH = 40;

/**
 * Is this province word part of a number, joined by '/' or '-' to something with a digit ("2019/0045/KZN",
 * "KZN/OL/2019/04567")? Joined to words only ("KZN-DOT", "GAUTENG/JOHANNESBURG") it is the province.
 * @param {string} text
 * @param {RegExpMatchArray} hit
 */
function inNumber(text, hit) {
  const end = hit.index + hit[0].length;
  const before = JOINED_BEFORE.exec(text.slice(Math.max(0, hit.index - JOINED_REACH), hit.index));
  const after = JOINED_AFTER.exec(text.slice(end, end + JOINED_REACH));
  return /\d/.test((before ? before[0] : '') + (after ? after[0] : ''));
}

/**
 * The area written right after the province, joined to it by '/' or '-' ("PROVINCE: KZN/ETHEKWINI",
 * "GAUTENG - JOHANNESBURG"): the permit names its region there, so it counts as labelled. Null when there is none.
 * @param {string} text upper case
 * @param {RegExpMatchArray[]} hits the province's words, not inside a number
 * @param {string} code the province's code
 * @returns {{ area: string, code: string } | null}
 */
function joinedArea(text, hits, code) {
  for (const hit of hits) {
    const end = hit.index + hit[0].length;
    const joined = /^\.?[^\S\n]?[/-][^\S\n]?/.exec(text.slice(end, end + 4));
    if (!joined) continue;
    const after = text.slice(end + joined[0].length, end + joined[0].length + AREA_REACH);
    for (const entry of AREAS) {
      if (entry.code === code && after.search(new RegExp(entry.re.source)) === 0) return entry;
    }
  }
  return null;
}

/**
 * The text with the permit number blanked out, so a KZN in it ("KZN 2019 04567") is not read as a province label.
 * @param {string} text upper case
 * @param {string} number as findPermitNumber() gives it: words of the text joined by single spaces
 */
function withoutNumber(text, number) {
  if (!number) return text;
  const words = number.split(' ').map(word => word.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&'));
  return text.replace(new RegExp(words.join('[^\\S\\n]+')), found => ' '.repeat(found.length));
}

/**
 * The province and area (municipality) the permit is for. The area comes from a MUNICIPALITY, AREA or REGION label
 * first, or joined to the province's name ("KZN/ETHEKWINI"); else from the places on the route lines (an office's
 * postal address in the header counts less), then the place named most often. Without a province word the area's
 * province counts; with neither, KwaZulu-Natal (where Hamba nami starts) with no area. An area in another province
 * than the one named is left out (it is a place on the route, not the permit's region). A province code inside the
 * permit number ("2019/0045/KZN", joined to a part with a digit) is not a label; joined to words ("KZN-DOT") it is.
 * how is 'place' whenever the area is only guessed from a place, even when the province was named, so the page asks
 * the owner to check it.
 * @param {unknown} rawText
 * @param {string} [number] the permit number found in it (findPermitNumber), when already known
 * @returns {{ province: string, area: string, found: boolean, how: RegionHow }} found: the photo named a province or
 *   an area; how: what that rests on
 */
export function findRegion(rawText, number = findPermitNumber(rawText)) {
  const text = withoutNumber(String(rawText ?? '').toUpperCase(), number);
  /** @type {{ code: string, count: number, at: number, hits: RegExpMatchArray[] } | null} */
  let province = null;
  for (const { code, re } of PROVINCE_WORDS) {
    const hits = [...text.matchAll(re)].filter(hit => !inNumber(text, hit));
    if (!hits.length) continue;
    const found = { code, count: hits.length, at: hits[0].index, hits };
    if (!province || found.count > province.count || (found.count === province.count && found.at < province.at)) {
      province = found;
    }
  }
  const lines = text.split(/\r?\n/);
  const labelled =
    labelledArea(lines, province ? province.code : null) ??
    (province ? joinedArea(text, province.hits, province.code) : null);
  /** @type {{ area: string, code: string } | null} */
  let area = labelled;
  if (!area) {
    const routeText = lines.filter(line => ROUTE_LINE.test(line)).join('\n');
    /** @type {{ area: string, code: string, onRoute: number, count: number, at: number } | null} */
    let best = null;
    for (const entry of AREAS) {
      if (province && entry.code !== province.code) continue;
      const hits = [...text.matchAll(entry.re)];
      if (!hits.length) continue;
      const onRoute = [...routeText.matchAll(entry.re)].length;
      const found = { area: entry.area, code: entry.code, onRoute, count: hits.length, at: hits[0].index };
      const better =
        !best ||
        found.onRoute > best.onRoute ||
        (found.onRoute === best.onRoute &&
          (found.count > best.count || (found.count === best.count && found.at < best.at)));
      if (better) best = found;
    }
    area = best;
  }
  if (!province && !area) return { province: DEFAULT_PROVINCE, area: '', found: false, how: 'none' };
  return {
    province: province ? province.code : area.code,
    area: area ? area.area : '',
    found: true,
    // an area guessed from a place is only a guess, whatever named the province
    how: area && !labelled ? 'place' : 'label',
  };
}

/**
 * Is this area name fine to send? '' is fine (the area is optional).
 * @param {unknown} value
 * @returns {{ ok: true, value: string } | { ok: false, problem: string }}
 */
export function checkArea(value) {
  const tidy = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (tidy.length > 40) return { ok: false, problem: 'Keep the area short: 40 letters at most.' };
  return { ok: true, value: tidy };
}

/* ---------- the taxi association ---------- */

/** "ASSOCIATION" as a phone camera reads it: ASSOC1ATION, ASS0CIATION. */
const ASSOC = `ASS${O}C${I}AT${I}${O}NS?`;
/** The word as permits write it, short forms too: ASSOCIATION, ASSOC, ASSN. */
const ASSOCIATION_WORD = new RegExp(`\\b${ASSOC}\\b|\\bASS${O}C\\b\\.?|\\bASSN\\b\\.?`, 'g');
/** The word a taxi association's name ends with: Association (as read), T.O.A., Forum, Council, Alliance, Co-op. */
const END_WORD = new RegExp(
  `${ASSOCIATION_WORD.source}|\\bT\\.\\s?O\\.\\s?A\\b\\.?|\\bTOA\\b|\\b(?:FORUM|COUNCIL|ALLIANCE|CO-?OPERATIVE|CO-?OP)\\b`,
  'g',
);
/** The words of a label before the association's name: "ASSOCIATION", "NAME OF ASSOCIATION", "MEMBER OF". */
const LABEL_WORDS = `(?:NAME\\s+OF\\s+(?:THE\\s+)?(?:TAXI\\s+)?${ASSOC}|(?:TAXI\\s+)?${ASSOC}(?:\\s+NAME)?|MEMBER\\s+OF|AFFILIATED\\s+TO|AFFILIATION)`;
/** A label before the association's name: at the start of the line or of a table cell ("| ASSOCIATION |"), or anywhere
    with ':' after it ("NAME: S ZULU   ASSOCIATION: ..."), and "MEMBER OF" anywhere. The name starts after it. */
const ASSOCIATION_LABEL = new RegExp(
  `(?:^|\\|)\\s*${LABEL_WORDS}(?:\\s*[:;|]|\\s+-\\s|\\s|$)|\\b${LABEL_WORDS}\\s*[:;]|\\b(?:MEMBER\\s+OF|AFFILIATED\\s+TO)\\b`,
);
/** A line that names a taxi association. */
const ASSOCIATION_LINE = new RegExp(
  `\\bTAX${I}S?\\b[^\\n]{0,30}?(?:${ASSOCIATION_WORD.source})|\\bT\\.\\s?O\\.\\s?A\\b|\\bTOA\\b|${ASSOCIATION_LABEL.source}`,
);
/** Labels of personal details: the association's name ends before one. redact()'s labels, and a few more words that
    only stand before a person (OPERATOR without a colon, titles, who signed). "OWNER'S ASSOCIATION" is not one. */
const PERSONAL_LABEL = new RegExp(
  `\\b(?:HOLDER|SURNAMES?|INITIALS|FORENAMES?|(?:FULL|FIRST|GIVEN)\\s+NAMES?|I\\.?\\s?D\\.?\\s*(?:NO|NR|NUMBER)\\b|IDENTITY|PASSPORT|TEL|TELEPHONE|CELL|PHONE|MOBILE|FAX|E-?MAIL|ADDRESS|CHAIR(?:PERSON|MAN|WOMAN)?|SECRETARY|SIGNED|SIGNATURE|OPERATOR|APPLICANT|OWNER|MR|MRS|MS|DR)\\b(?!['\\u2019]S\\b)|${SHARED_PERSONAL}`,
  'i',
);
/** The same, finding every one (to take them out of a line). */
const PERSONAL_LABEL_ALL = new RegExp(PERSONAL_LABEL.source, 'gi');
/** A line that starts with NAME or NAMES (a table's or a form's name column): what follows is a person's name. */
const NAME_START = /^[\s|]*NAMES?\b/;
/** ... unless it is the association's own label ("NAME OF THE ASSOCIATION"), */
const NAME_OF_ASSOCIATION = new RegExp(
  `^[\\s|]*NAMES?\\s+OF\\s+(?:THE\\s+)?(?:TAXI\\s+)?(?:${ASSOCIATION_WORD.source})`,
);
/** ... or one of redact()'s labels ("NAME:", "NAME OF OPERATOR"), whose name is cut off already. */
const NAME_LABEL = new RegExp(`^[\\s|]*(?:${SHARED_PERSONAL})`, 'i');
/** The other words a table's header row may have beside its labels: "OPERATOR | TAXI ASSOCIATION", and the titles of
    its other columns: "OPERATOR TAXI ASSOCIATION ROUTE", "PERMIT NO OPERATOR ASSOCIATION". */
const HEADER_FILLER =
  /\b(?:TAXI|NAMES?|OF|THE|AND|NO|NR|NUMBER|DETAILS|ROUTES?|REGION|AREA|ZONE|BRANCH|MUNICIPALITY|DISTRICT|PROVINCE|PERMIT|OPERATING|LICEN[CS]E|OL|VEHICLES?|REG(?:ISTRATION)?|MAKE|MODEL|SEATS|CAPACITY|TYPE|CLASS|CODE|REF(?:ERENCE)?|STATUS|DATE|VALID(?:ITY)?|EXPIRY|ISSUED|ORIGIN|DESTINATION|FROM|TO|VIA|RANKS?)\b/g;
/** NAME or NAMES in a table's header row is a person's column ("NAME ASSOCIATION", "NAMES TAXI ASSOCIATION"), unless
    it is the association's own label: "NAME OF (THE) ASSOCIATION", "ASSOCIATION NAME". */
const NAME_COLUMN = new RegExp(`\\bNAMES?\\b(?<!(?:${ASSOCIATION_WORD.source}|\\bTAXI)\\s*NAMES?)(?!\\s+OF\\b)`);
/** An association label with a colon: its name follows, wherever the line is. */
const ASSOCIATION_COLON = new RegExp(`\\b${LABEL_WORDS}\\s*[:;]`);

/**
 * A line that starts with NAME or NAMES and no label after it ("NAME SIPHO DLAMINI UMLAZI TAXI ASSOCIATION"): a
 * person's name is on it, so nothing is suggested from it.
 * @param {string} line upper case
 */
const unlabelledName = line => NAME_START.test(line) && !NAME_OF_ASSOCIATION.test(line) && !NAME_LABEL.test(line);

/**
 * A table's header row with a personal column and an association word but no value ("OPERATOR TAXI ASSOCIATION",
 * "HOLDER ASSOCIATION", "NAME ASSOCIATION"), maybe with other columns' titles ("OPERATOR TAXI ASSOCIATION ROUTE"):
 * the rows under it hold a person's name and an association side by side.
 * @param {string} line upper case
 */
function tableHeader(line) {
  if (!(PERSONAL_LABEL.test(line) || NAME_COLUMN.test(line)) || line.search(END_WORD) < 0) return false;
  if (ASSOCIATION_COLON.test(line)) return false; // "TAXI ASSOCIATION NAME: UMLAZI ...": a label with its value
  const rest = line.replace(PERSONAL_LABEL_ALL, ' ').replace(END_WORD, ' ').replace(HEADER_FILLER, ' ');
  // up to two other column titles we do not know ("ID", "MEMBER", "REMARKS") still make it a header: when in doubt,
  // nothing is suggested
  return (rest.match(/[A-Z0-9]+/g) || []).length <= 2;
}

/** A bracket after the name: "(STA)", "(UMLAZI BRANCH)". */
const BRACKET_AFTER = /^\s*\(([^()]{1,30})\)/;
/** What a bracket after the name may say: a short form ("STA", "S.T.A.") or a branch, region or district. */
const BRACKET_KEPT = /^\s*[A-Z][A-Z.&]{1,9}\s*$|\b(?:BRANCH|REGION|DISTRICT|ZONE|SECTION|AREA)\b/;
/** A wide gap between two columns: the name starts after the last one before it. */
const COLUMN_GAP = /\s{3,}|\t/g;

/** Short words kept in capitals (TOA, CBD, KZN); small joining words in lower case. */
const KEEP_CAPITALS = new Set(['TOA', 'CBD', 'KZN', 'SA', 'TA', 'STA', 'SANTACO', 'NTA']);
const SMALL_WORDS = new Set(['OF', 'AND', 'THE', 'FOR', 'IN']);

/**
 * "MONTCLAIR & DISTRICT TAXI OWNERS ASSOCIATION" -> "Montclair & District Taxi Owners Association". Capitals stay only
 * for short forms (KZN, CBD, STA, "T.O.A.", a word with no vowels, a short form alone in brackets); "RICHARDS BAY" ->
 * "Richards Bay", "(UMLAZI BRANCH)" -> "(Umlazi Branch)".
 * @param {string} name upper case
 */
function tidyCase(name) {
  return name
    .split(' ')
    .map((word, i) => {
      const [, open, core, close] = /^([("'\u2018\u201c]*)(.*?)([)"'\u2019\u201d,]*)$/.exec(word);
      const letters = core.replace(/[^A-Z]/g, '');
      if (!letters || /\d|\./.test(core) || KEEP_CAPITALS.has(letters) || !/[AEIOUY]/.test(letters)) return word;
      if (open.includes('(') && close.includes(')') && letters.length <= 5) return word; // "(UTA)"
      if (i > 0 && SMALL_WORDS.has(core)) return open + core.toLowerCase() + close;
      const titled =
        core.charAt(0) +
        core
          .slice(1)
          .toLowerCase()
          .replace(/-(\w)/g, (_, c) => `-${c.toUpperCase()}`);
      return open + titled + close;
    })
    .join(' ');
}

/** Words only an organisation's name has (any case): a taxi association's name says Association, Taxi, Forum ...
    SANTACO and NTA (the National Taxi Alliance) are the national bodies. */
const ORGANISATION_WORD =
  /\b(?:ASSOCIATIONS?|ASSOC|ASSN|T\.\s?O\.\s?A|TOA|TAXIS?|OWNERS|FORUMS?|COUNCILS?|ALLIANCES?|CO-?OPERATIVES?|CO-?OP|TRANSPORT|SANTACO|NTA|NATIONAL\s+TAXI\s+ALLIANCE)\b/i;
/** What the owner page and the server say when the name is not an organisation's. */
export const NOT_AN_ASSOCIATION =
  'Type the taxi association’s name as the permit says it (it says Association, Taxi or Forum).';
export const PERSON_IN_ASSOCIATION = 'Type only the taxi association’s name: no person’s name or number.';

/**
 * What is wrong with this as a taxi association's name, or '' when nothing is: it must have a word only an
 * organisation's name has (Association, Taxi, Forum, Council, T.O.A. ...), and nothing redact() would black out (a
 * name after a holder or operator label, an ID or phone number, an e-mail address). The server refuses the same.
 * @param {unknown} name
 * @returns {string}
 */
export function associationProblem(name) {
  const text = String(name ?? '');
  if (!ORGANISATION_WORD.test(text)) return NOT_AN_ASSOCIATION;
  if (redact(text) !== text) return PERSON_IN_ASSOCIATION;
  return '';
}

/**
 * Does this look like a taxi association's name (an organisation, never a person)? See associationProblem().
 * @param {string} name
 * @returns {boolean}
 */
export function looksLikeAssociation(name) {
  return !associationProblem(name);
}

/**
 * The association's name in a stretch of a line, or '' when there is none for sure. The name ends before any personal
 * label and at its last Association / T.O.A. / Forum word (with a short bracket after it).
 * @param {string} text what follows an association label, or a whole line without one
 * @param {boolean} labelled the name starts right here (after a label); without a label it starts after the last
 *   table rule or wide gap before it
 */
function nameIn(text, labelled) {
  const personal = text.search(PERSONAL_LABEL);
  let name = personal >= 0 ? text.slice(0, personal) : text;
  let endsAt = -1;
  let end = -1;
  END_WORD.lastIndex = 0;
  for (let m = END_WORD.exec(name); m; m = END_WORD.exec(name)) {
    endsAt = m.index;
    end = m.index + m[0].length;
  }
  if (end < 0) return '';
  const bracket = BRACKET_AFTER.exec(name.slice(end));
  if (bracket && BRACKET_KEPT.test(bracket[1])) end += bracket[0].length;
  let start = 0;
  if (!labelled) {
    start = name.lastIndexOf('|', endsAt) + 1;
    COLUMN_GAP.lastIndex = start;
    for (let m = COLUMN_GAP.exec(name); m && m.index < endsAt; m = COLUMN_GAP.exec(name)) start = m.index + m[0].length;
  }
  name = name.slice(start, end).trim();
  // a name is at most 80 characters: a longer stretch is not one, and is not cleaned
  if (name.length > 200 || redact(name) !== name) return '';
  // two association names in one ("S ZULU TAXI ASSOCIATION UMLAZI TAXI ASSOCIATION"): which part is a person's is unclear
  if ((name.match(END_WORD) ?? []).length > 1) return '';
  const value = cleanAssociation(name);
  return value && looksLikeAssociation(value) ? value : '';
}

/**
 * The taxi association named on the permit, tidied ("Umlazi Taxi Association"), or '' when none is named. Never a
 * person: what is found must not hold anything redact() would black out, and must say Association, Taxi, Forum ...
 * @param {unknown} rawText the text before redaction
 * @returns {string}
 */
export function findAssociation(rawText) {
  const lines = String(rawText ?? '')
    .toUpperCase()
    .split(/\r?\n/);
  // after a table's header row with a person's column ("OPERATOR TAXI ASSOCIATION", "NAME ASSOCIATION ID"), rows may
  // hold a person's name beside the association, even split by '|' or after a blank line: from there on, only lines
  // with an association label and a colon of their own are read (privacy first: the owner types the name instead)
  let underHeader = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (tableHeader(line)) {
      underHeader = true;
      continue;
    }
    if (underHeader && !ASSOCIATION_COLON.test(line)) continue;
    if (unlabelledName(line) || !ASSOCIATION_LINE.test(line)) continue;
    const label = ASSOCIATION_LABEL.exec(line);
    let value = '';
    if (!label) value = nameIn(line, false);
    else {
      const after = line.slice(label.index + label[0].length);
      if (!/^[\s|:;.-]*$/.test(after)) value = nameIn(after, true);
      else {
        // "NAME OF ASSOCIATION:" alone: the name is on the next line (and a person's name there is still refused)
        const next = nextFilledLine(lines, i);
        if (next >= 0 && !unlabelledName(lines[next])) value = nameIn(lines[next], false);
      }
    }
    if (value) return value;
  }
  return '';
}

/**
 * The association's name as it is sent: OCR slips fixed, no codes or numbers at the ends, tidy capitals.
 * @param {string} name
 */
function cleanAssociation(name) {
  // a name is at most 80 characters: a longer stretch is cut first, so the clean-up below stays quick
  let tidy = String(name)
    .slice(0, 200)
    .toUpperCase()
    .replace(ASSOCIATION_WORD, 'ASSOCIATION')
    .replace(/\bTAX[1L]\b/g, 'TAXI')
    .replace(/[^A-Z0-9&'.()\- ]+/g, ' ')
    .replace(/\b\d{5,}\b/g, ' ') // reference and phone numbers are not part of the name
    .replace(/\(\s*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/(?: (?:REF|NO|NR|REG|CODE)\b\.?){1,3} ?$/, '') // the label of a number that was taken out
    .replace(/^[\s.,:;&'()-]+|[\s,:;&'(-]+$/g, '')
    .trim();
  // a bracket without its partner ("NAME)" from "(NAME)") is dropped
  if (!tidy.includes('(')) tidy = tidy.replace(/\)/g, '').trim();
  else if (!tidy.includes(')')) tidy = tidy.replace(/\(/g, '').trim();
  const checked = checkAssociation(tidyCase(tidy));
  return checked.ok ? checked.value : '';
}

/**
 * Is this association name fine to send? 3 to 80 characters, with letters.
 * @param {unknown} value
 * @returns {{ ok: true, value: string } | { ok: false, problem: string }}
 */
export function checkAssociation(value) {
  const tidy = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!tidy) return { ok: false, problem: 'Type the taxi association.' };
  if (tidy.length < 3 || !/[A-Za-z]{2}/.test(tidy)) {
    return { ok: false, problem: 'Type the taxi association’s name as it is on the permit.' };
  }
  if (tidy.length > 80) return { ok: false, problem: 'Keep the association’s name to 80 letters at most.' };
  return { ok: true, value: tidy };
}

/* ---------- all three ---------- */

/**
 * @typedef {object} PermitFields
 * @property {string} number '' when not found
 * @property {{ province: string, area: string, how?: RegionHow }} region how: what the region rests on (findRegion)
 * @property {string} association '' when not found
 * @property {{ number: boolean, region: boolean, association: boolean }} found which ones the text named
 */

/**
 * The three checklist values the photo's text suggests.
 * @param {unknown} rawText the text before redaction
 * @returns {PermitFields}
 */
export function readPermitFields(rawText) {
  const number = findPermitNumber(rawText);
  const { province, area, found, how } = findRegion(rawText, number);
  const association = findAssociation(rawText);
  return {
    number,
    region: { province, area, how },
    association,
    found: { number: !!number, region: found, association: !!association },
  };
}
