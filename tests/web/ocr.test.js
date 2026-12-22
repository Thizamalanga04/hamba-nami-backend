// The owner page's photo reader must always finish getting ready, one way or the other, so the photo button comes
// back. Tesseract itself is not loaded here: a stand-in plays its part, including a background worker that has to be
// stopped. Run: node --test tests/web
import test from 'node:test';
import assert from 'node:assert';
import { ReaderNotReady, startReader } from '../../web/js/owner/ocr.js';

/** A stand-in for the browser's Web Worker that remembers whether it was stopped. */
class FakeWorker {
  constructor() {
    this.stopped = false;
    FakeWorker.made.push(this);
  }
  terminate() {
    this.stopped = true;
  }
}
FakeWorker.made = [];

/**
 * A stand-in for Tesseract.js. Like the real one, createWorker starts its Web Worker straight away.
 * @param {(options: any) => Promise<any>} answer what createWorker's promise does
 */
const fakeTesseract = answer => ({
  createWorker(_lang, _mode, options) {
    new globalThis.Worker('worker.min.js');
    return answer(options);
  },
});

const reader = () => ({
  stopped: false,
  terminate() {
    this.stopped = true;
  },
});

test.beforeEach(() => {
  FakeWorker.made = [];
  globalThis.Worker = FakeWorker;
});
test.afterEach(() => {
  delete globalThis.Worker;
});

test('a language file that fails to download stops the set-up at once, and its worker', async () => {
  // the real Tesseract reports this only through errorHandler; its own promise never settles
  const tesseract = fakeTesseract(options => {
    setTimeout(() => options.errorHandler('TypeError: Failed to fetch'), 5);
    return new Promise(() => {});
  });
  await assert.rejects(startReader(tesseract, {}, 10000), error => {
    assert.ok(error instanceof ReaderNotReady);
    assert.match(error.message, /Failed to fetch/);
    return true;
  });
  assert.strictEqual(FakeWorker.made.length, 1);
  assert.ok(FakeWorker.made[0].stopped, 'the half-made worker is still running');
  assert.strictEqual(globalThis.Worker, FakeWorker, 'the browser Worker was not put back');
});

test('a set-up that never finishes gives up after the time limit, and stops its worker', async () => {
  const tesseract = fakeTesseract(() => new Promise(() => {}));
  const started = Date.now();
  await assert.rejects(startReader(tesseract, {}, 50), ReaderNotReady);
  assert.ok(Date.now() - started < 2000);
  assert.ok(FakeWorker.made[0].stopped);
});

test('progress starts the clock again, so a slow phone that is still downloading is not cut off', async () => {
  const ready = reader();
  const tesseract = fakeTesseract(options => {
    for (const at of [30, 60, 90]) setTimeout(() => options.logger({ status: 'loading', progress: at / 100 }), at);
    return new Promise(resolve => setTimeout(() => resolve(ready), 120));
  });
  const seen = [];
  const got = await startReader(tesseract, { logger: event => seen.push(event.progress) }, 50);
  assert.strictEqual(got, ready);
  assert.deepStrictEqual(seen, [0.3, 0.6, 0.9]);
  assert.ok(!FakeWorker.made[0].stopped);
});

test('a reader that gets ready only after the time limit is stopped, not left running', async () => {
  const late = reader();
  const tesseract = fakeTesseract(() => new Promise(resolve => setTimeout(() => resolve(late), 80)));
  await assert.rejects(startReader(tesseract, {}, 20), ReaderNotReady);
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.ok(late.stopped);
});

test('a reader that gets ready in time is handed over, and a later error does not undo that', async () => {
  const ready = reader();
  let reportError;
  const tesseract = fakeTesseract(options => {
    reportError = options.errorHandler;
    return Promise.resolve(ready);
  });
  assert.strictEqual(await startReader(tesseract, {}, 1000), ready);
  reportError('a problem while reading'); // reading errors reach the page through recognize() instead
  assert.ok(!ready.stopped);
  assert.ok(!FakeWorker.made[0].stopped);
});
