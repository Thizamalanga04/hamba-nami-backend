// The owner page's three-step permit checklist (permit number, region, taxi association) is filled in from the text a
// phone reads off a permit photo: messy, in capitals, with O read as 0 and I as 1, and with the holder's personal
// details on it. These are made-up permits; the personal details in them must never come out as a field.
// Run: node --test tests/web
import test from 'node:test';
import assert from 'node:assert';
import {
  NOT_AN_ASSOCIATION,
  PERSON_IN_ASSOCIATION,
  PROVINCES,
  associationProblem,
  checkAssociation,
  checkArea,
  checkPermitNumber,
  findAssociation,
  findPermitNumber,
  findRegion,
  holdsPersonalNumber,
  looksLikeAssociation,
  normalisePermitNumber,
  permitEnding,
  provinceName,
  readPermitFields,
} from '../../web/js/permit-fields.js';
import { redact } from '../../web/js/permit.js';

/** A KwaZulu-Natal operating licence, as Tesseract reads a good photo of it. */
const KZN_PERMIT = `KWAZULU-NATAL PROVINCIAL REGULATORY ENTITY
NATIONAL LAND TRANSPORT ACT, 2009 (ACT 5 OF 2009)
OPERATING LICENCE
OPERATING LICENCE NO: LKNKZN0146714
HOLDER: S. M. DLAMINI     ID NO 7206125216081
CELL: 082 555 1234
ASSOCIATION: MONTCLAIR & DISTRICT TAXI OWNERS ASSOCIATION
MUNICIPALITY: ETHEKWINI METRO
VEHICLE: MINIBUS 15 SEATER   REG NO ND 123-456
ROUTE 1
FROM (ORIGIN): MONTCLAIR TAXI RANK TO (DESTINATION): DURBAN CBD RANK
VIA KENYON HOWDEN RD, SOUTH COAST RD
VALID UNTIL 31/03/2027`;

/** A poor photo: lower case, O read as 0, I as 1, the labels out of line, an ID number split up. */
const MESSY_PERMIT = `kwa-zulu natal department of transport
Permit N0. :  KZN/OL/2019/04567
Holder name : John Smith
Ident1ty no 850101 5800 089     Tel 031-555-1234
Member of: Umlazi Taxi Assoc1ation
Route: Umlazi Section 17 - Durban`;

/** A Gauteng permit with the number on the line under its label. */
const GAUTENG_PERMIT = `GAUTENG PROVINCIAL REGULATORY ENTITY
CERTIFICATE NO.
   GP-2021-118842
NAME OF ASSOCIATION:
SOWETO TAXI ASSOCIATION (STA)
CITY OF JOHANNESBURG
FROM BARA TAXI RANK TO JOHANNESBURG CBD (NOORD STREET)`;

test('the permit number comes only from right after a permit label', () => {
  assert.strictEqual(findPermitNumber(KZN_PERMIT), 'LKNKZN0146714');
  assert.strictEqual(findPermitNumber(MESSY_PERMIT), 'KZN/OL/2019/04567');
  assert.strictEqual(findPermitNumber(GAUTENG_PERMIT), 'GP-2021-118842');
  // the heading "OPERATING LICENCE" with the number right after it (no "NO")
  assert.strictEqual(findPermitNumber('OPERATING LICENCE LKNKZN0146714\nHOLDER: TEST PERSON'), 'LKNKZN0146714');
  assert.strictEqual(findPermitNumber('O.L. No: 2020/0457/KZN'), '2020/0457/KZN');
  assert.strictEqual(findPermitNumber('Operating licence number - PRE 120 455, issued 2021'), 'PRE 120 455');
  assert.strictEqual(findPermitNumber('LICENCE NR 33-0912 TEL 0315551234'), '33-0912');
});

test('never an ID number, a phone number, or anything after a holder, ID or name label', () => {
  assert.strictEqual(findPermitNumber('HOLDER: J SMITH   PERMIT NO 7206125216081'), '');
  assert.strictEqual(findPermitNumber('PERMIT NO: 7206125216081'), '', '13 digits is an ID number');
  assert.strictEqual(findPermitNumber('PERMIT NO: 082 555 1234'), '', 'a phone number');
  assert.strictEqual(findPermitNumber('PERMIT NO: +27 82 555 1234'), '');
  assert.strictEqual(findPermitNumber('DRIVER’S LICENCE NO: 0090 0012 34AB'), '', 'a driving licence is personal');
  assert.strictEqual(findPermitNumber('ID NO 7206125216081\nTEL 031 555 1234'), '');
  assert.strictEqual(findPermitNumber('7206125216081 LKNKZN0146714'), '', 'no label, no number');
  // a bare heading followed by words, not a number
  assert.strictEqual(findPermitNumber('OPERATING LICENCE ISSUED IN TERMS OF SECTION 50'), '');
  // a label whose value is the next label
  assert.strictEqual(findPermitNumber('PERMIT NO:\nHOLDER: TEST PERSON 7206125216081'), '');
  assert.strictEqual(findPermitNumber(''), '');
  assert.strictEqual(findPermitNumber(null), '');
});

test('the region: province from its words, area from known municipality words, KZN when nothing is named', () => {
  const read = (/** @type {string} */ province, area = '', how = 'label') => ({ province, area, found: true, how });
  assert.deepStrictEqual(findRegion(KZN_PERMIT), read('KZN', 'eThekwini'));
  // the province is named, but the area is only guessed from a place: the page asks the owner to check it
  assert.deepStrictEqual(findRegion(MESSY_PERMIT), read('KZN', 'eThekwini', 'place'));
  assert.deepStrictEqual(findRegion(GAUTENG_PERMIT), read('GP', 'Johannesburg', 'place'));
  assert.deepStrictEqual(findRegion('KZN DEPARTMENT OF TRANSPORT'), read('KZN'));
  assert.deepStrictEqual(findRegion('WESTERN CAPE ... CITY OF CAPE TOWN'), read('WC', 'Cape Town', 'place'));
  // an area alone gives its province: only a guess from a place on the route, and it says so
  assert.deepStrictEqual(findRegion('ROUTE: PINETOWN TO DURBAN'), read('KZN', 'eThekwini', 'place'));
  // an area in another province than the one named is a place on the route, not the region
  assert.deepStrictEqual(findRegion('GAUTENG\nTO DURBAN'), read('GP'));
  const none = { province: 'KZN', area: '', found: false, how: 'none' };
  assert.deepStrictEqual(findRegion('nothing here'), none);
  assert.deepStrictEqual(findRegion(''), none);
  // a permit number with KZN inside it is not a province word
  assert.strictEqual(findRegion('OL NO LKNKZN0146714').found, false);
  assert.deepStrictEqual(findRegion('OL NO 2019/0045/KZN'), none);
  assert.deepStrictEqual(findRegion('REF KZN/OL/2019/04567'), none);
  assert.deepStrictEqual(findRegion('PERMIT NO: KZN 2019 04567'), none);
  assert.deepStrictEqual(findRegion('OL NO 2019/0045/KZN\nROUTE: UMLAZI TO DURBAN'), read('KZN', 'eThekwini', 'place'));
  assert.deepStrictEqual(findRegion('KZN DEPARTMENT OF TRANSPORT\nPERMIT NO: KZN 2019 04567'), read('KZN'));
});

test('the taxi association: a line that names one, cleaned, never a person', () => {
  assert.strictEqual(findAssociation(KZN_PERMIT), 'Montclair & District Taxi Owners Association');
  assert.strictEqual(findAssociation(MESSY_PERMIT), 'Umlazi Taxi Association');
  assert.strictEqual(findAssociation(GAUTENG_PERMIT), 'Soweto Taxi Association (STA)');
  assert.strictEqual(findAssociation('PINETOWN T.O.A.'), 'Pinetown T.O.A.');
  assert.strictEqual(findAssociation('Clairwood Taxi Assn  ref 0045671234'), 'Clairwood Taxi Association');
  assert.strictEqual(
    findAssociation('SOUTH-COAST TAXI OWNERS ASSOC. HOLDER: J SMITH'),
    'South-Coast Taxi Owners Association',
  );
  // a person's details before the association word: skipped
  assert.strictEqual(findAssociation('HOLDER: J SMITH TAXI ASSOCIATION'), '');
  assert.strictEqual(findAssociation('CHAIRPERSON: B NDLOVU, UMLAZI TAXI ASSOCIATION'), '');
  assert.strictEqual(findAssociation('ROUTE: MONTCLAIR TAXI RANK TO DURBAN'), '');
  assert.strictEqual(findAssociation(''), '');
});

test('all three at once, with what was found', () => {
  assert.deepStrictEqual(readPermitFields(KZN_PERMIT), {
    number: 'LKNKZN0146714',
    region: { province: 'KZN', area: 'eThekwini', how: 'label' },
    association: 'Montclair & District Taxi Owners Association',
    found: { number: true, region: true, association: true },
  });
  assert.deepStrictEqual(readPermitFields('a blurry photo'), {
    number: '',
    region: { province: 'KZN', area: '', how: 'none' },
    association: '',
    found: { number: false, region: false, association: false },
  });
});

test('the number as it is sent: tidied, checked, and only its last 4 characters kept', () => {
  assert.strictEqual(normalisePermitNumber('  kzn / ol\t2019 #04567 '), 'KZN / OL 2019 04567');
  assert.deepStrictEqual(checkPermitNumber(' lknkzn0146714 '), { ok: true, value: 'LKNKZN0146714' });
  assert.strictEqual(checkPermitNumber('').ok, false);
  assert.strictEqual(checkPermitNumber('AB').ok, false);
  assert.strictEqual(checkPermitNumber('NO NUMBER HERE').ok, false, 'needs a digit');
  assert.strictEqual(checkPermitNumber('A1'.repeat(21)).ok, false, 'at most 40 characters');
  assert.strictEqual(checkPermitNumber('7206125216081').ok, false, 'an ID number');
  assert.strictEqual(checkPermitNumber('082 555 1234').ok, false, 'a phone number');
  // an ID or phone number, however it is written, or an ID number in one piece inside the value (the server refuses
  // the same: worker/lines.js)
  for (const typed of [
    'KZN 7206125216081',
    '082.555.1234',
    '031/555-1234',
    '+27 82 555 1234',
    '(031) 555-1234',
    '720612 5216 081',
    'KZN 720612(5216)081',
  ]) {
    assert.deepStrictEqual(
      checkPermitNumber(typed),
      { ok: false, problem: 'That looks like an ID or phone number. Type the permit number.' },
      typed,
    );
  }
  // real permit numbers, with a year and a number side by side, are never turned away (owner decision v0.16: the
  // number is never stored, only its fingerprint and last 4 characters)
  for (const typed of ['OL 0457/2019/01', 'GP-2021-118842', 'KZN 2019 04567', 'KZN/OL/2019/04567']) {
    assert.deepStrictEqual(checkPermitNumber(typed), { ok: true, value: typed }, typed);
  }
  assert.strictEqual(permitEnding('KZN/OL/2019/04567'), '4567');
  assert.strictEqual(permitEnding('GP-2021-118842'), '8842');
  assert.strictEqual(permitEnding('PRE 120 4.5'), '2045');
});

test('the area and the association are checked for length', () => {
  assert.deepStrictEqual(checkArea('  eThekwini  '), { ok: true, value: 'eThekwini' });
  assert.deepStrictEqual(checkArea(''), { ok: true, value: '' });
  assert.strictEqual(checkArea('x'.repeat(41)).ok, false);
  assert.deepStrictEqual(checkAssociation(' Umlazi  Taxi Association '), {
    ok: true,
    value: 'Umlazi Taxi Association',
  });
  assert.strictEqual(checkAssociation('').ok, false);
  assert.strictEqual(checkAssociation('A1').ok, false);
  assert.strictEqual(checkAssociation('x'.repeat(81)).ok, false);
});

test('the nine provinces, with full names', () => {
  assert.deepStrictEqual(
    PROVINCES.map(p => p.code),
    ['EC', 'FS', 'GP', 'KZN', 'LP', 'MP', 'NC', 'NW', 'WC'],
  );
  assert.strictEqual(provinceName('KZN'), 'KwaZulu-Natal');
  assert.strictEqual(provinceName('XX'), '');
});

test('the association never holds the holder: redact()’s personal labels, labels mid-line, two columns', () => {
  // the operator (the licence holder), owner, applicant or a bare NAME: next to the association
  const onlyTheAssociation = [
    ['ASSOCIATION: UMLAZI TAXI ASSOCIATION   OPERATOR: SIPHO DLAMINI', 'Umlazi Taxi Association'],
    ['OPERATOR: SIPHO DLAMINI MEMBER OF UMLAZI TAXI ASSOCIATION', 'Umlazi Taxi Association'],
    ['NAME: SIPHO DLAMINI   TAXI ASSOCIATION: UMLAZI TAXI ASSOCIATION', 'Umlazi Taxi Association'],
    ['OPERATOR NAME: SIPHO ZULU ASSOCIATION: UMLAZI TAXI ASSOCIATION', 'Umlazi Taxi Association'],
    ['NAME OF OPERATOR: S ZULU   ASSOCIATION: CLAIRWOOD TAXI OWNERS ASSOCIATION', 'Clairwood Taxi Owners Association'],
    ['APPLICANT: THEMBA NKOSI (MONTCLAIR TAXI ASSOCIATION)', ''],
    ['OWNER: B NDLOVU      UMLAZI TAXI ASSOCIATION', ''],
    ['OPERATOR: S ZULU, CLAIRWOOD TAXI OWNERS ASSOCIATION', ''],
    ["OPERATOR'S NAME: S ZULU UMLAZI TAXI ASSOCIATION", ''],
    // a ruled table, and a name column to the right with no label
    ['| ASSOCIATION | MONTCLAIR TAXI ASSOCIATION |', 'Montclair Taxi Association'],
    // a table's header row with a person's column: the row under it is not read, unless split by '|'
    ['ASSOCIATION OPERATOR\nUMLAZI TAXI ASSOCIATION   SIPHO ZULU', ''],
    ['OPERATOR TAXI ASSOCIATION\nSIPHO ZULU UMLAZI TAXI ASSOCIATION', ''],
    ['HOLDER ASSOCIATION\nSIPHO ZULU UMLAZI TAXI ASSOCIATION', ''],
    ['HOLDER ASSOCIATION\nSIPHO ZULU UMLAZI TAXI ASSOCIATION\nTHEMBA NKOSI CLAIRWOOD TAXI ASSOCIATION', ''],
    ['OPERATOR TAXI ASSOCIATION\nSIPHO ZULU | UMLAZI TAXI ASSOCIATION', ''],
    ['| OPERATOR | ASSOCIATION |\n| S ZULU | UMLAZI TAXI ASSOCIATION |', ''],
    // a line that starts with NAME and no label is a person's name; two association names run together are unclear
    ['NAME SIPHO DLAMINI UMLAZI TAXI ASSOCIATION', ''],
    ['NAMES S ZULU UMLAZI TAXI ASSOCIATION', ''],
    ['NAME OF ASSOCIATION:\nNAME SIPHO DLAMINI UMLAZI TAXI ASSOCIATION', ''],
    ['S ZULU TAXI ASSOCIATION UMLAZI TAXI ASSOCIATION', ''],
    ['ASSOCIATION: DURBAN TAXI FORUM   S ZULU', 'Durban Taxi Forum'],
    ['UMLAZI TAXI ASSOCIATION (S ZULU)', 'Umlazi Taxi Association'],
    // the name on the line under the label is a person's, not an association's
    ['TAXI ASSOCIATION:\nS ZULU', ''],
  ];
  for (const [text, expected] of onlyTheAssociation) {
    const found = findAssociation(text);
    assert.strictEqual(found, expected, text);
    assert.doesNotMatch(found, /SIPHO|DLAMINI|ZULU|NKOSI|NDLOVU|OPERATOR|NAME/i, text);
  }
  // the short spelling ASSN: a personal label before it means the text before it is the person's
  for (const text of [
    'S ZULU CELL 082 555 1234 UMLAZI TAXI ASSN',
    'SIPHO ZULU ID NO 7206125216081 CLAIRWOOD TAXI ASSN',
    'SIPHO ZULU, 14 MAIN RD, ADDRESS: X  MONTCLAIR TAXI ASSN.',
    'J SMITH SIGNATURE ........ PINETOWN TAXI ASSN',
  ]) {
    assert.strictEqual(findAssociation(text), '', text);
  }
  // "Owner's" in the association's own name is not a label
  assert.strictEqual(findAssociation("UMLAZI TAXI OWNER'S ASSOCIATION"), "Umlazi Taxi Owner's Association");
  // the association's own NAME labels still lead to it, and a later labelled line still counts
  assert.strictEqual(
    findAssociation('NAME OF THE TAXI ASSOCIATION\nUMLAZI TAXI ASSOCIATION'),
    'Umlazi Taxi Association',
  );
  assert.strictEqual(
    findAssociation('HOLDER ASSOCIATION\nSIPHO ZULU UMLAZI TAXI ASSOCIATION\nASSOCIATION: UMLAZI TAXI ASSOCIATION'),
    'Umlazi Taxi Association',
  );
  assert.strictEqual(
    // privacy first: after a table with a person's column, only a labelled line counts
    findAssociation('HOLDER ASSOCIATION\nSIPHO ZULU UMLAZI TAXI ASSOCIATION\n\nCLAIRWOOD TAXI ASSOCIATION'),
    '',
  );
});

test('the association is only suggested when it looks like one: an organisation, nothing redact() would remove', () => {
  for (const name of [
    'Umlazi Taxi Association',
    'Pinetown T.O.A.',
    'Durban Taxi Forum',
    'Clairwood Taxi Assn',
    'SANTACO Council',
    'SANTACO',
    'SANTACO eThekwini',
    'NTA',
    'National Taxi Alliance',
  ]) {
    assert.strictEqual(looksLikeAssociation(name), true, name);
    assert.strictEqual(redact(name), name);
  }
  assert.strictEqual(associationProblem('Umlazi'), NOT_AN_ASSOCIATION);
  assert.strictEqual(associationProblem('S Zulu'), NOT_AN_ASSOCIATION);
  assert.strictEqual(associationProblem('Route to a rank'), NOT_AN_ASSOCIATION, '"TO A" is not T.O.A.');
  assert.strictEqual(associationProblem('Operator: S Zulu, Umlazi Taxi Association'), PERSON_IN_ASSOCIATION);
  assert.strictEqual(associationProblem('Umlazi Taxi Association 082 555 1234'), PERSON_IN_ASSOCIATION);
  assert.strictEqual(associationProblem('Umlazi Taxi Association'), '');
  assert.strictEqual(looksLikeAssociation('Owner: S Zulu Taxi'), false);
  // the page's typographic apostrophe, as in the rest of the checklist (the server sends these words too)
  for (const words of [NOT_AN_ASSOCIATION, PERSON_IN_ASSOCIATION]) {
    assert.doesNotMatch(words, /'/);
    assert.match(words, /association’s name/);
  }
});

test('the association’s name in tidy capitals: short forms stay, short words do not', () => {
  assert.strictEqual(findAssociation('RICHARDS BAY TAXI ASSOCIATION'), 'Richards Bay Taxi Association');
  assert.strictEqual(findAssociation('NEW GERMANY TAXI ASSOCIATION'), 'New Germany Taxi Association');
  assert.strictEqual(findAssociation('KWA MASHU TAXI ASSOCIATION'), 'Kwa Mashu Taxi Association');
  assert.strictEqual(
    findAssociation('UMLAZI TAXI ASSOCIATION (UMLAZI BRANCH)'),
    'Umlazi Taxi Association (Umlazi Branch)',
  );
  assert.strictEqual(findAssociation('ASSOCIATION: KZN CBD TAXI ASSOCIATION (UTA)'), 'KZN CBD Taxi Association (UTA)');
});

test('the permit number never carries an ID or phone number, a name, a date or a road number with it', () => {
  const cases = [
    ['OPERATING LICENCE NO:\nS ZULU 7206125216081', ''],
    ['OPERATING LICENCE NO:\nI.D. 7206125216081', ''],
    ['OPERATING LICENCE NO:\nPH 082 555 1234', ''],
    ['OPERATING LICENCE NO:\nLKN4821 800101 5009 087', ''],
    ['OPERATING LICENCE NO:\nLKNKZN0146714 7206125216081', 'LKNKZN0146714'],
    ['PERMIT NO: LKN0146714 0825551234', 'LKN0146714'],
    ['PERMIT NO: LKN 4821 082 555 1234', ''],
    ['PERMIT NO: 031/555-1234', ''],
    ['PERMIT NO: 031.555.1234', ''],
    ['OL NO: 2019/4567 R102 UMLAZI-DURBAN', '2019/4567'],
    ['PERMIT NO 4567 31/03/2027', '4567'],
  ];
  for (const [text, expected] of cases) assert.strictEqual(findPermitNumber(text), expected, text);
  // a phone number after letters is still not suggested (the owner may type such a number: see below)
  assert.strictEqual(findPermitNumber('PERMIT NO: GP 082 555 1234'), '');
  assert.strictEqual(findPermitNumber('PERMIT NO: 27 82 555 1234'), '');
  assert.strictEqual(findPermitNumber('PERMIT NO: 720612-5216-081'), '');
  // what the server refuses, shared with checkPermitNumber: only a whole ID or phone number, or 13 digits in one piece
  for (const personal of [
    '7206125216081',
    '082 555 1234',
    '031/555-1234',
    '+27 (82) 555 1234',
    '27 82 555 1234',
    'KZN 7206125216081',
  ]) {
    assert.strictEqual(holdsPersonalNumber(personal), true, personal);
  }
  for (const permit of [
    'KZN/OL/2019/04567',
    'LB 0457/2019-KZN',
    'OL 0457/2019/01',
    'GP-2021-118842',
    'KZN 2019 04567',
    'LKN 4821 082 555 1234',
  ]) {
    assert.strictEqual(holdsPersonalNumber(permit), false, permit);
  }
});

test('a year and a number side by side are suggested; a name or ID label right before the permit label is not', () => {
  const cases = [
    ['PERMIT NO: GP-2021-118842', 'GP-2021-118842'],
    ['PERMIT NO: KZN 2019 04567', 'KZN 2019 04567'],
    // a person's details in another column earlier on the line do not hide the permit number
    ['OPERATOR: S ZULU   PERMIT NO: LKN0146714', 'LKN0146714'],
    ['APPLICANT: S ZULU   PERMIT NO: LKN0146714', 'LKN0146714'],
    ['HOLDER: TEST PERSON   ID: 7206125216081   PERMIT NO: LKN0146714', 'LKN0146714'],
    // ... but a personal label in the one or two words right before the label does
    ['HOLDER OF PERMIT NO LKN0146714', ''],
    ['ID NO OL NO 2019/4567', ''],
    // the number on the line under its label may start with a known code, never with a name
    ['OPERATING LICENCE NO:\nKZN 4821', 'KZN 4821'],
    ['OPERATING LICENCE NO:\nKZN OL 2019/04567', 'KZN OL 2019/04567'],
    ['PERMIT NO:\nGP 4821', 'GP 4821'],
    ['OPERATING LICENCE NO:\nS ZULU 7206125216081', ''],
    ['OPERATING LICENCE NO:\nMP ZULU 4821', ''],
    ['OPERATING LICENCE NO:\nKZN 7206125216081', ''],
  ];
  for (const [text, expected] of cases) assert.strictEqual(findPermitNumber(text), expected, text);
});

test('the strongest permit label wins; a vehicle’s or a driver’s licence never counts', () => {
  const cases = [
    ['VEHICLE LICENCE NO: ND 123-456\nOPERATING LICENCE NO: LKN0146714', 'LKN0146714'],
    ['LICENCE NO: ND 123-456 OPERATING LICENCE NO: LKN0146714', 'LKN0146714'],
    ['ROADWORTHY CERTIFICATE NO 0045123\nPERMIT NO: KZN/OL/2019/04567', 'KZN/OL/2019/04567'],
    ['CERTIFICATE NO 0045123\nOL NO: 2020/0457/KZN', '2020/0457/KZN'],
    ['PrDP LICENCE NO 401200001234', ''],
    ['PrDP LICENCE NO GP 4012/2020', ''],
    ['MOTOR VEHICLE LICENCE NO ND 123-456', ''],
    ['VEHICLE REGISTRATION CERTIFICATE NO ND 123-456', ''],
  ];
  for (const [text, expected] of cases) assert.strictEqual(findPermitNumber(text), expected, text);
});

test('table rules, long dashes and Nº between the label and the number', () => {
  for (const text of [
    'LICENCE NO | LKN0146714',
    'LICENCE NO \u2014 LKN0146714',
    'LICENCE NO \u2013 LKN0146714',
    'LICENCE N\u00ba LKN0146714',
    'LICENCE N\u00b0 LKN0146714',
    'PERMIT NO \u00bb LKN0146714',
    'LICENCE NO (LKN0146714)',
    '| OPERATING LICENCE NO | LKN0146714 |',
    'OPERATING LICENCE NO |\n| LKN0146714 |',
  ]) {
    assert.strictEqual(findPermitNumber(text), 'LKN0146714', text);
  }
  // a year after the bare heading is not the number
  assert.strictEqual(findPermitNumber('OPERATING LICENCE 2023/24\nLICENCE NO | LKNKZN0146714'), 'LKNKZN0146714');
  assert.strictEqual(findPermitNumber('OPERATING LICENCE 2023/24'), '');
  assert.strictEqual(findPermitNumber('OPERATING LICENCE 2023'), '');
  // a ruled table, all three
  const table = `| OPERATING LICENCE NO | LKNKZN0146714 |
| HOLDER | TEST PERSON |
| ASSOCIATION | MONTCLAIR TAXI ASSOCIATION |
| MUNICIPALITY | ETHEKWINI |`;
  assert.deepStrictEqual(readPermitFields(table), {
    number: 'LKNKZN0146714',
    region: { province: 'KZN', area: 'eThekwini', how: 'label' },
    association: 'Montclair Taxi Association',
    found: { number: true, region: true, association: true },
  });
});

test('the region: the MUNICIPALITY label first, then the places on the route, never the office’s address', () => {
  const header = 'KWAZULU-NATAL PROVINCIAL REGULATORY ENTITY\nPRIVATE BAG X9043, PIETERMARITZBURG, 3200';
  const labelled = `${header}\nOPERATING LICENCE NO: LKN0146714\nMUNICIPALITY: ETHEKWINI\nROUTE: UMLAZI TO DURBAN`;
  assert.deepStrictEqual(findRegion(labelled), { province: 'KZN', area: 'eThekwini', found: true, how: 'label' });
  // no label: the route's places count more than the address
  assert.strictEqual(findRegion(`${header}\nROUTE: UMLAZI TO DURBAN`).area, 'eThekwini');
  assert.strictEqual(findRegion('PRIVATE BAG X9043, PIETERMARITZBURG\nFROM UMLAZI TO DURBAN').how, 'place');
  // the label wins over the route, and over an area named more often
  assert.strictEqual(findRegion('AREA:\nPIETERMARITZBURG\nROUTE: UMLAZI TO DURBAN').area, 'Msunduzi');
  assert.deepStrictEqual(findRegion('PROVINCE: KWAZULU-NATAL   AREA: ETHEKWINI'), {
    province: 'KZN',
    area: 'eThekwini',
    found: true,
    how: 'label',
  });
  // no label and no route: the place named most often
  assert.strictEqual(findRegion('PIETERMARITZBURG\nDURBAN\nDURBAN').area, 'eThekwini');
});

test('a very long, messy text is read quickly (no pattern takes longer the longer the text)', () => {
  // 20 000 characters of what a bad photo gives: labels with no values, punctuation runs, long lines with no breaks
  const junk = [
    'PERMIT NO PERMIT NO OL NO ',
    '- . - . - . , , ; ; ',
    'TAXI ASSOCIATION REF NO REF NO ',
    'KWAZULU NATAL KZN ',
    'HOLDER: ID NO 72061252160 ',
    'OPERATING LICENCE OPERATING LICENCE ',
    '0 1 2 3 4 5 6 7 8 9 ',
  ];
  let messy = '';
  for (let i = 0; messy.length < 20000; i++) messy += junk[i % junk.length] + (i % 9 === 8 ? '\n' : '');
  const oneLine = messy.replace(/\n/g, ' ');
  for (const text of [messy, oneLine, '-'.repeat(20000), ' ASSOCIATION'.repeat(1700), `${'PERMIT NO '.repeat(2000)}`]) {
    const started = performance.now();
    readPermitFields(text);
    assert.ok(performance.now() - started < 250, `took ${Math.round(performance.now() - started)} ms`);
  }

  // a label ending every line of a long paste: each looks for the line below without copying the rest of the text
  for (const text of [
    'OL NO\n'.repeat(27000),
    'ASSOCIATION:\nHOLDER\n'.repeat(8000),
    'MUNICIPALITY:\n'.repeat(11500),
  ]) {
    const started = performance.now();
    readPermitFields(text);
    assert.ok(performance.now() - started < 500, `took ${Math.round(performance.now() - started)} ms`);
  }
});

test('a table header with a NAME column, or one more column title, hides the rows under it', () => {
  const row = 'S ZULU UMLAZI TAXI ASSOCIATION';
  for (const header of [
    'NAME ASSOCIATION',
    'NAMES ASSOCIATION',
    'NAME TAXI ASSOCIATION',
    'OPERATOR TAXI ASSOCIATION ROUTE',
    'OPERATOR TAXI ASSOCIATION REGION',
    'PERMIT NO OPERATOR ASSOCIATION',
    'OPERATOR ASSOCIATION VEHICLE',
    'OPERATOR  ASSOCIATION  AREA',
    'name taxi association',
  ]) {
    const text = `${header}\n${row}\nT NKOSI CLAIRWOOD TAXI ASSOCIATION`;
    assert.strictEqual(findAssociation(text), '', text);
    assert.strictEqual(readPermitFields(text).association, '', text);
  }
  // the association's own labels still lead to its name, on the same line or the next
  for (const text of [
    'ASSOCIATION: UMLAZI TAXI ASSOCIATION',
    'TAXI ASSOCIATION: UMLAZI TAXI ASSOCIATION',
    'NAME OF ASSOCIATION: UMLAZI TAXI ASSOCIATION',
    'NAME OF ASSOCIATION:\nUMLAZI TAXI ASSOCIATION',
    'ASSOCIATION NAME\nUMLAZI TAXI ASSOCIATION',
    'TAXI ASSOCIATION NAME: UMLAZI TAXI ASSOCIATION',
    'ASSOCIATION: UMLAZI TAXI ASSOCIATION   HOLDER:',
    // a labelled line after the table, past a blank line
    `NAME ASSOCIATION\n${row}\n\nASSOCIATION: UMLAZI TAXI ASSOCIATION`,
  ]) {
    assert.strictEqual(findAssociation(text), 'Umlazi Taxi Association', text);
  }
  // privacy first: once a table has a person's column, its rows suggest nothing, even ruled, past a blank line, or
  // with column titles we do not know; the owner types the association from the permit
  for (const text of [
    '| NAME | ASSOCIATION |\n| S ZULU | UMLAZI TAXI ASSOCIATION |',
    '| NAME | ASSOCIATION |\n| S ZULU UMLAZI TAXI ASSOCIATION |',
    `NAME ASSOCIATION\n\n${row}`,
    `NAME ASSOCIATION ID\n${row}`,
    `OPERATOR ASSOCIATION CONTACT\n${row}`,
    `OPERATOR TAXI ASSOCIATION ROUTE DESCRIPTION\n${row}`,
    `NAME ASSOCIATION MEMBER NO\n${row}`,
    `MEMBER NAME ASSOCIATION\n${row}`,
    `DRIVER NAME ASSOCIATION\n${row}`,
    `S/N NAME ASSOCIATION\n${row}`,
    `NAME ASSOCIATION REMARKS\n${row}`,
    `1. NAME ASSOCIATION\n${row}`,
  ]) {
    assert.strictEqual(findAssociation(text), '', text);
  }
});

test('a province joined to words is the province; joined to a number it is part of the number', () => {
  const read = (/** @type {string} */ province, area = '') => ({ province, area, found: true, how: 'label' });
  assert.deepStrictEqual(findRegion('KZN-DOT'), read('KZN'));
  assert.deepStrictEqual(findRegion('PROVINCE: GAUTENG/JOHANNESBURG'), read('GP', 'Johannesburg'));
  assert.deepStrictEqual(findRegion('PROVINCE: KZN/ETHEKWINI'), read('KZN', 'eThekwini'));
  assert.deepStrictEqual(findRegion('PROVINCE: KZN / ETHEKWINI'), read('KZN', 'eThekwini'));
  // an area of another province joined to it is not the region
  assert.deepStrictEqual(findRegion('KZN/JOHANNESBURG'), read('KZN'));
  const none = { province: 'KZN', area: '', found: false, how: 'none' };
  // a part with a digit joined to it: part of a number, even when the number was not found (no label)
  assert.deepStrictEqual(findRegion('PERMIT NO: 2019/0045/KZN'), none);
  assert.deepStrictEqual(findRegion('REF 2019/0045/KZN', ''), none);
  assert.deepStrictEqual(findRegion('REF KZN/OL/2019/04567', ''), none);
  assert.deepStrictEqual(findRegion('REF KZN-2019', ''), none);
});

test('a title (MR, MRS, MS, MISS, DR) never starts or joins a permit number', () => {
  const cases = [
    ['PERMIT NO: MR ZULU 7206125216', ''],
    ['PERMIT NO: MR. ZULU 4821', ''],
    ['PERMIT NO: MRS 4821', ''],
    ['PERMIT NO: MS 4821', ''],
    ['PERMIT NO: MISS T ZULU 0457', ''],
    ['OPERATING LICENCE NO: DR 4821', ''],
    ['PERMIT NO:\nMRS ZULU 4821', ''],
    ['PERMIT NO: KZN MS 4821', ''],
    // after the number, a title ends it
    ['PERMIT NO: KZN 4821 DR ZULU', 'KZN 4821'],
    ['PERMIT NO: LKN 4821 MR ZULU', 'LKN 4821'],
    // real permit numbers still come through
    ['PERMIT NO: LKN 4821', 'LKN 4821'],
    ['PERMIT NO: KZN 2019 04567', 'KZN 2019 04567'],
    ['PERMIT NO: GP-2021-118842', 'GP-2021-118842'],
    ['OPERATING LICENCE NO:\nKZN 4821', 'KZN 4821'],
    ['OL NO: MR577 4821', 'MR577 4821'],
  ];
  for (const [text, expected] of cases) assert.strictEqual(findPermitNumber(text), expected, text);
  // the owner may still type a number with a year in it (the server takes it)
  assert.deepStrictEqual(checkPermitNumber('OL 0457/2019/01'), { ok: true, value: 'OL 0457/2019/01' });
});

test('the new personal labels (ISSUED TO, LICENSEE, OPERATOR or NAME with a name) keep the holder out of the association', () => {
  for (const text of [
    'ISSUED TO S ZULU UMLAZI TAXI ASSOCIATION',
    'GRANTED TO: S ZULU, UMLAZI TAXI ASSOCIATION',
    'LICENSEE S ZULU UMLAZI TAXI ASSOCIATION',
    'OPERATOR S ZULU UMLAZI TAXI ASSOCIATION',
    'REGISTERED OWNER S ZULU UMLAZI TAXI ASSOCIATION',
  ]) {
    assert.strictEqual(findAssociation(text), '', text);
  }
  assert.strictEqual(
    findAssociation('ISSUED TO: S ZULU   ASSOCIATION: UMLAZI TAXI ASSOCIATION'),
    'Umlazi Taxi Association',
  );
  assert.strictEqual(findPermitNumber('ISSUED TO: S ZULU   PERMIT NO: LKN0146714'), 'LKN0146714');
  assert.strictEqual(findPermitNumber('LICENSEE PERMIT NO LKN0146714'), '', 'the licensee’s own number');
  // an association's own name with Owner or Operator in it is still an association's name
  for (const name of [
    'Umlazi Taxi Operator Association',
    'Durban Taxi Owner Forum',
    'Owner Operators Association',
    'Taxi Owner and Operator Association',
    'Owner Driver Association',
  ]) {
    assert.strictEqual(associationProblem(name), '', name);
  }
  for (const name of [
    'Issued to S Zulu Taxi Association',
    'Licensee S Zulu Taxi Association',
    'Name Sipho Taxi Forum',
  ]) {
    assert.strictEqual(associationProblem(name), PERSON_IN_ASSOCIATION, name);
  }
});
