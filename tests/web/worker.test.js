// Run: node --test tests/web/*.test.js     Checks of the Cloudflare Worker's rules for published routes (worker/lines.js).
const test = require('node:test'), assert = require('node:assert');
const load = () => import('../../worker/lines.js');
const line = () => ({ id: 'permit-montclair-to-cbd', name: 'Montclair \u2192 CBD', toward: 'Durban CBD', from: 'montclair', to: 'cbd',
  corridor: 'montclair-cbd', coords: [[30.961, -29.924], [30.97, -29.92], [30.98, -29.91]], names: [0, 1, 1], roads: ['Kenyon Howden Road', 'South Coast Road'],
  nostop: [], via: ['South Coast Road'], replaces: ['montclair-cbd'], permit: { listed: ['Kenyon Howden Road'] } });

test('a good line is kept, cleaned, and always marked as a permit route', async () => {
  const { validateLine } = await load();
  const v = validateLine(Object.assign(line(), { status: 'confirmed', extra: 'dropped', holder: 'TEST PERSON' }));
  assert.ok(v.line, v.error);
  assert.strictEqual(v.line.status, 'permit');
  assert.ok(!('extra' in v.line) && !('holder' in v.line));
  assert.ok(v.line.length_m > 1000);
});

test('ID and phone numbers typed into any text field are cut out', async () => {
  const { validateLine } = await load();
  const v = validateLine(Object.assign(line(), { name: 'Montclair 7206125216081 \u2192 CBD 031 555 1234', roads: ['Kenyon Howden Road +27 82 555 1234', 'South Coast Road'] }));
  const all = JSON.stringify(v.line);
  assert.ok(!/7206125216081|555 1234/.test(all), all);
});

test('bad lines are refused with a plain reason', async () => {
  const { validateLine } = await load();
  const bad = [
    Object.assign(line(), { id: 'Bad Id!' }),
    Object.assign(line(), { coords: [[18.42, -33.92], [18.43, -33.93], [18.44, -33.94]] }),       // Cape Town: outside the area
    Object.assign(line(), { names: [0, 1] }),
    Object.assign(line(), { names: [0, 5, 1] }),
    Object.assign(line(), { nostop: [[2, 1]] }),
    Object.assign(line(), { name: '' }),
    null
  ];
  for (const b of bad) { const v = validateLine(b); assert.ok(v.error && !v.line, JSON.stringify(b && b.id)); }
});

test('the owner key: switched off until set (12+ characters), right key only', async () => {
  const { checkKey } = await load();
  assert.strictEqual(await checkKey('Bearer anything', undefined), 'unset');
  assert.strictEqual(await checkKey('Bearer short', 'short'), 'unset');
  assert.strictEqual(await checkKey('Bearer a-long-owner-key', 'a-long-owner-key'), true);
  assert.strictEqual(await checkKey('Bearer a-long-owner-kez', 'a-long-owner-key'), false);
  assert.strictEqual(await checkKey(null, 'a-long-owner-key'), false);
  assert.strictEqual(await checkKey('a-long-owner-key', 'a-long-owner-key'), false);
});
