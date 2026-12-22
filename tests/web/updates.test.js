// Run: npm test     New versions of the app: looking for one (web/js/shared/sw-client.js), saying "Updated to v…" once,
// and picking the What's new notes (web/js/app/whatsnew.js, web/whats-new.json).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkRegistration, oneAtATime, settled } from '../../web/js/shared/sw-client.js';
import { compareVersions, notesFor, parseVersion, updateNotice } from '../../web/js/app/whatsnew.js';

/* ---------- looking for a new version ---------- */

/** A pretend offline helper that moves through the states a real one does. */
class FakeWorker extends EventTarget {
  /** @param {string} state */
  constructor(state) {
    super();
    this.state = state;
  }
  /** @param {string} state */
  become(state) {
    this.state = state;
    this.dispatchEvent(new Event('statechange'));
  }
}

/**
 * A pretend registration. `found` runs when the browser looks (reg.update()), like the browser finding a new sw.js.
 * @param {{ found?: (reg: any) => void, fails?: boolean, waiting?: FakeWorker }} [how]
 */
function registration({ found, fails = false, waiting } = {}) {
  const reg = {
    installing: /** @type {FakeWorker | null} */ (null),
    waiting: waiting || null,
    looks: 0,
    async update() {
      reg.looks++;
      if (fails) throw new TypeError('Failed to update a ServiceWorker: network error');
      if (found) found(reg);
      return reg;
    },
  };
  return reg;
}

/** A new version that downloads, then waits: `ms` later it is packed (or fails, or is still downloading). */
const newVersion =
  (end = 'installed', ms = 5) =>
  reg => {
    const worker = new FakeWorker('installing');
    reg.installing = worker;
    if (end === 'never') return;
    setTimeout(() => {
      reg.installing = null;
      if (end === 'installed') reg.waiting = worker;
      worker.become(end);
    }, ms);
  };

/** The rest of what checkRegistration needs, with a record of what was offered to the page. */
function deps({ online = true, controlled = true, offerSays = true, timeoutMs = 1000 } = {}) {
  const offered = [];
  return {
    offered,
    online: () => online,
    controlled: () => controlled,
    offer: async worker => {
      offered.push(worker);
      return offerSays;
    },
    timeoutMs,
  };
}

test('no signal: says offline without asking the browser to look', async () => {
  const reg = registration();
  assert.equal(await checkRegistration(reg, deps({ online: false })), 'offline');
  assert.equal(reg.looks, 0);
});

test('the site does not answer: offline', async () => {
  assert.equal(await checkRegistration(registration({ fails: true }), deps()), 'offline');
});

test('nothing new: latest, and the page is offered nothing', async () => {
  const d = deps();
  assert.equal(await checkRegistration(registration(), d), 'latest');
  assert.deepEqual(d.offered, []);
});

test('a new version downloads and waits: the page is offered it before the answer "ready"', async () => {
  const reg = registration({ found: newVersion('installed') });
  const d = deps();
  assert.equal(await checkRegistration(reg, d), 'ready');
  assert.equal(d.offered.length, 1);
  assert.equal(d.offered[0], reg.waiting);
});

test('a version found earlier is still waiting: ready at once', async () => {
  const waiting = new FakeWorker('installed');
  const d = deps();
  assert.equal(await checkRegistration(registration({ waiting }), d), 'ready');
  assert.deepEqual(d.offered, [waiting]);
});

test('the old v0.13 helper is being replaced (it takes charge by itself): latest, not ready', async () => {
  const reg = registration({ found: newVersion('installed') });
  assert.equal(await checkRegistration(reg, deps({ offerSays: false })), 'latest');
});

test('a first visit (no helper in charge yet): the first install is this very version', async () => {
  const reg = registration({ found: newVersion('activated') });
  const d = deps({ controlled: false });
  assert.equal(await checkRegistration(reg, d), 'latest');
  assert.deepEqual(d.offered, []);
});

test('the new version could not be downloaded (weak signal): offline, and the old version stays', async () => {
  assert.equal(await checkRegistration(registration({ found: newVersion('redundant') }), deps()), 'offline');
});

test('still downloading when the wait is over: offline (it keeps going and is offered by itself later)', async () => {
  const d = deps({ timeoutMs: 20 });
  assert.equal(await checkRegistration(registration({ found: newVersion('never') }), d), 'offline');
  assert.deepEqual(d.offered, []);
});

test('waiting for a new version stops listening once it is settled', async () => {
  const worker = new FakeWorker('installing');
  let listening = 0;
  const add = worker.addEventListener.bind(worker);
  const remove = worker.removeEventListener.bind(worker);
  worker.addEventListener = (...args) => (listening++, add(...args));
  worker.removeEventListener = (...args) => (listening--, remove(...args));
  const result = settled(worker, 1000);
  worker.become('parsed'); // not settled yet
  worker.become('installed');
  assert.equal(await result, 'installed');
  assert.equal(listening, 0);
  assert.equal(await settled(new FakeWorker('activated'), 1000), 'activated', 'already settled');
});

test('one look at a time: a second ask shares the running look, a later ask looks again', async () => {
  let runs = 0;
  /** @type {(value: string) => void} */
  let finish = () => {};
  const look = oneAtATime(() => {
    runs++;
    return new Promise(resolve => (finish = resolve));
  });
  const first = look();
  const second = look();
  assert.equal(first, second);
  finish('latest');
  assert.deepEqual(await Promise.all([first, second]), ['latest', 'latest']);
  assert.equal(runs, 1);
  const third = look();
  finish('ready');
  assert.equal(await third, 'ready');
  assert.equal(runs, 2);
});

test('a look that fails lets the next one run', async () => {
  let runs = 0;
  const look = oneAtATime(async () => {
    runs++;
    throw new Error('broken');
  });
  await assert.rejects(look());
  await assert.rejects(look());
  assert.equal(runs, 2);
});

/* ---------- "Updated to v…" and What's new ---------- */

test('versions are read and compared part by part', () => {
  assert.deepEqual(parseVersion('0.15.0'), [0, 15, 0]);
  for (const bad of ['dev', '', '0.15.x', 'v0.15.0', null, 15]) assert.equal(parseVersion(bad), null, String(bad));
  const cmp = (a, b) => Math.sign(compareVersions(parseVersion(a), parseVersion(b)));
  assert.equal(cmp('0.15.0', '0.14.4'), 1);
  assert.equal(cmp('0.9.0', '0.10.0'), -1, 'numbers, not letters');
  assert.equal(cmp('0.15', '0.15.0'), 0);
  assert.equal(cmp('1.0.0', '0.99.99'), 1);
});

test('"Updated to" is said only after a real update: never on a first visit', () => {
  assert.equal(updateNotice(null, '0.15.0'), 'record', 'a first visit: remembered silently');
  assert.equal(updateNotice('0.14.4', '0.15.0'), 'announce');
  assert.equal(updateNotice('0.15.0', '0.15.0'), 'none');
  assert.equal(updateNotice('0.15.1', '0.15.0'), 'record', 'an older version put back: no "Updated to"');
  assert.equal(updateNotice('0.14.4', 'dev'), 'none', 'the version could not be read');
  assert.equal(updateNotice({ broken: true }, '0.15.0'), 'record', 'a damaged value counts as none');
});

test('the notes shown are those of the version running, or of the newest version before it', () => {
  const all = { '0.15.0': ['Passkeys', 'Trips'], '0.14.0': ['Folding panel'], '0.16.0': ['Not out yet'] };
  assert.deepEqual(notesFor(all, '0.15.0'), { version: '0.15.0', items: ['Passkeys', 'Trips'] });
  assert.deepEqual(notesFor(all, '0.15.2'), { version: '0.15.0', items: ['Passkeys', 'Trips'] }, 'a fix release');
  assert.deepEqual(notesFor(all, '0.14.4'), { version: '0.14.0', items: ['Folding panel'] });
  assert.deepEqual(notesFor(all, 'dev'), { version: '0.16.0', items: ['Not out yet'] }, 'version unknown: newest');
  assert.equal(notesFor(all, '0.13.0'), null, 'nothing that old');
  assert.equal(notesFor(null, '0.15.0'), null);
  assert.equal(notesFor(['0.15.0'], '0.15.0'), null);
  assert.deepEqual(notesFor({ '0.15.0': ['  Kept  ', '', 7, null], beta: ['x'] }, '0.15.0'), {
    version: '0.15.0',
    items: ['Kept'],
  });
});

/** Words the app must never show (owner rule: routes, not time). The same list as tests/e2e/fixtures.js. */
const TIME_WORDS = /\b(mins?|minutes?|hours?|hrs?|arrive by|leave at|fastest|ETA)\b|\b\d{1,2}:\d{2}\b/i;

test("web/whats-new.json: notes for v0.15.0 in plain words, and nothing that breaks the owner's rules", () => {
  const all = JSON.parse(readFileSync(new URL('../../web/whats-new.json', import.meta.url), 'utf8'));
  assert.ok(notesFor(all, '0.15.0')?.version === '0.15.0', 'notes for this release');
  for (const [version, items] of Object.entries(all)) {
    assert.ok(parseVersion(version), `"${version}" is a version like 0.15.0`);
    assert.ok(Array.isArray(items) && items.length > 0, version);
    for (const item of items) {
      assert.equal(typeof item, 'string');
      assert.ok(item.length <= 180, `short enough to read on a phone: ${item}`);
      assert.doesNotMatch(item, TIME_WORDS, 'no travel times');
      assert.doesNotMatch(item, /\bR\s?\d|\bfares?\b|\bprobab/i, 'no fares or probabilities');
    }
  }
});
