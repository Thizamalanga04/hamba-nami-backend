// Settings on the phone: a damaged value, private browsing or a full disk never break the app.
// Run: node --test tests/web
import test from 'node:test';
import assert from 'node:assert';
import { createStorage, is } from '../../web/js/shared/storage.js';

function fakeLocalStorage({ failing = false } = {}) {
  const data = new Map();
  const api = {
    getItem: k => {
      if (failing) throw new Error('SecurityError');
      return data.has(k) ? data.get(k) : null;
    },
    setItem: (k, v) => {
      if (failing) throw new Error('QuotaExceededError');
      data.set(k, String(v));
    },
    removeItem: k => data.delete(k),
  };
  // Object.keys(localStorage) lists the stored keys, as in browsers
  return new Proxy(api, {
    ownKeys: () => [...data.keys()],
    getOwnPropertyDescriptor: (_, k) =>
      data.has(k) ? { enumerable: true, configurable: true, value: data.get(k) } : undefined,
  });
}

test('values round-trip, under their prefix', () => {
  globalThis.localStorage = fakeLocalStorage();
  const s = createStorage('hn-');
  assert.strictEqual(s.set('pref', 'walk'), true);
  assert.strictEqual(s.get('pref', 'change'), 'walk');
  assert.strictEqual(localStorage.getItem('hn-pref'), '"walk"');
  createStorage('hn-owner-').set('x', 1);
  assert.deepStrictEqual(s.keys().sort(), ['owner-x', 'pref']);
  s.remove('pref');
  assert.strictEqual(s.get('pref', 'change'), 'change');
});

test('damaged or wrong-shaped values fall back to the default', () => {
  globalThis.localStorage = fakeLocalStorage();
  localStorage.setItem('hn-saved', '{not json');
  localStorage.setItem('hn-tip', '"yes"');
  const s = createStorage('hn-');
  assert.deepStrictEqual(s.get('saved', {}), {});
  assert.strictEqual(s.get('tip', false, is.boolean), false);
});

test('private browsing or a full disk: reads give the default, writes say they failed', () => {
  globalThis.localStorage = fakeLocalStorage({ failing: true });
  const s = createStorage('hn-');
  assert.strictEqual(s.get('pref', 'change'), 'change');
  assert.strictEqual(s.set('pref', 'walk'), false);
  assert.doesNotThrow(() => s.remove('pref'));
});

test('validators', () => {
  assert.ok(is.point([30.9, -29.9]));
  assert.ok(!is.point([30.9]));
  assert.ok(!is.point([30.9, NaN]));
  assert.ok(!is.point(['30.9', '-29.9']));
  assert.ok(is.object({}));
  assert.ok(!is.object([]));
  assert.ok(!is.object(null));
});
