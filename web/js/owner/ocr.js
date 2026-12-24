/* Reading a permit photo on this phone, with Tesseract (vendored in web/vendor/tesseract, about 7 MB, fetched only
   when the owner picks a photo). Like a scanner that lives in the phone: the photo never leaves it, and the text
   is cleaned (holder names, ID and phone numbers removed) before anything else on the page sees it. The three things
   the owner checks (permit number, region, taxi association: permit-fields.js) are read from the words first, before
   the cleaning would black out a long permit number; they stay in the page's memory only. */
import { redact } from '../permit.js';
import { findRegion, readPermitFields } from '../permit-fields.js';

/** @typedef {import('../permit-fields.js').PermitFields} PermitFields */

/**
 * What a permit photo said: its words, cleaned, and the checklist's suggestions read from its words before they were
 * cleaned (regionHow: the region was under a label such as PROVINCE:, 'label'; guessed from a place on the route,
 * 'place'; or not found, 'none').
 * @typedef {{ text: string, fields: PermitFields, regionHow: 'label' | 'place' | 'none' }} PhotoReading
 */

const VENDOR = 'vendor/tesseract/';
/** Tesseract engine mode 1: the neural-network reader only (the files we ship are for that mode). */
const LSTM_ONLY = 1;
/** Phone cameras take 12+ megapixel photos; 2400 px on the long side is plenty to read a permit, and much faster. */
const MAX_SIDE = 2400;
/** How long the reader may take to get ready (the 7 MB download on a slow phone) before the owner is told to try
    again. Each step it finishes (core, language file, set-up) starts the clock again. */
const SETUP_TIMEOUT_MS = 120000;

/** The photo reader could not get ready: no signal, a download cut off, or it took too long. Not a bug. */
export class ReaderNotReady extends Error {}

/** Can this browser run the photo reader at all? It needs WebAssembly. */
export const canReadPhotos = () => typeof WebAssembly === 'object';

/**
 * Does this phone's WebAssembly support SIMD (reads about twice as fast)? Checked by asking the browser whether
 * a tiny module that uses a SIMD instruction is valid; the bytes are that module.
 */
function hasSimd() {
  const simdModule = new Uint8Array([
    0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11,
  ]);
  try {
    return WebAssembly.validate(simdModule);
  } catch {
    return false;
  }
}

/** @type {Promise<void> | null} */
let loading = null;

/** Add the Tesseract script to the page, once. A failed load is forgotten so the next photo tries again. */
function loadTesseract() {
  if (window.Tesseract) return Promise.resolve();
  if (!loading) {
    loading = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = VENDOR + 'tesseract.min.js';
      script.onload = () => resolve();
      script.onerror = () => {
        loading = null;
        script.remove();
        reject(new ReaderNotReady('the photo reader did not download'));
      };
      document.head.append(script);
    });
  }
  return loading;
}

/**
 * Make the photo easier and faster to read: smaller, grey and with stronger contrast.
 * @param {File} file
 */
async function prepareImage(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext('2d');
  ctx.filter = 'grayscale(1) contrast(1.35)';
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas;
}

/**
 * Start Tesseract's reader. The promise always settles, so the page never waits for ever:
 *   - it rejects with ReaderNotReady when Tesseract reports a failed download (Tesseract only says so through
 *     errorHandler: its own promise never settles then), or when a step takes longer than timeoutMs;
 *   - the half-made reader is then stopped, so it does not keep the phone busy in the background.
 * @param {any} tesseract the Tesseract.js library (window.Tesseract)
 * @param {Record<string, unknown>} options for Tesseract.createWorker
 * @param {number} [timeoutMs]
 * @returns {Promise<any>} the reader (a Tesseract worker)
 */
export function startReader(tesseract, options, timeoutMs = SETUP_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    let settled = false;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    /** @type {Worker[]} the background workers Tesseract starts: stopped if setting up fails */
    const started = [];
    const giveUp = (/** @type {unknown} */ why) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const worker of started) worker.terminate();
      const message = why instanceof Error ? why.message : String(why || 'unknown problem');
      reject(new ReaderNotReady(`the photo reader could not get ready: ${message}`));
    };
    const restartClock = () => {
      clearTimeout(timer);
      timer = setTimeout(() => giveUp('it took too long'), timeoutMs);
    };
    const logger = /** @type {((event: unknown) => void) | undefined} */ (options.logger);
    restartClock();
    /** @type {Promise<any>} */
    let pending;
    try {
      pending = watchWorkers(started, () =>
        tesseract.createWorker('eng', LSTM_ONLY, {
          ...options,
          logger: (/** @type {unknown} */ event) => {
            if (!settled) restartClock(); // a step finished: the reader is still getting somewhere
            logger?.(event);
          },
          errorHandler: giveUp, // Tesseract calls this instead of throwing when a download fails
        }),
      );
    } catch (error) {
      giveUp(error);
      return;
    }
    pending.then(reader => {
      if (settled) {
        reader.terminate(); // ready only after we gave up: stop it
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve(reader);
    }, giveUp);
  });
}

/**
 * Run start() and keep every background worker (Web Worker) it creates in `started`. Tesseract creates its worker
 * straight away, before its first wait, so swapping the browser's Worker for a recording one just for this call is
 * enough. Without this the worker of a reader that never finished setting up could not be stopped.
 * @template T
 * @param {Worker[]} started
 * @param {() => T} start
 * @returns {T}
 */
function watchWorkers(started, start) {
  const RealWorker = globalThis.Worker;
  if (!RealWorker) return start();
  globalThis.Worker = class extends RealWorker {
    /** @param {ConstructorParameters<typeof Worker>} args */
    constructor(...args) {
      super(...args);
      started.push(this);
    }
  };
  try {
    return start();
  } finally {
    globalThis.Worker = RealWorker;
  }
}

/**
 * Read the words in a permit photo, on this phone.
 * @param {File} file
 * @param {(progress: number) => void} onProgress called with 0 to 1 while the words are being read
 * @returns {Promise<PhotoReading>} text: with names, ID numbers and phone numbers already removed; fields: the
 *   checklist's suggestions, read from the words before they were removed
 */
export async function readPermitPhoto(file, onProgress) {
  await loadTesseract();
  const fullURL = (/** @type {string} */ path) => new URL(VENDOR + path, document.baseURI).href;
  const reader = await startReader(window.Tesseract, {
    workerPath: fullURL('worker.min.js'),
    workerBlobURL: false, // the page's security policy only runs scripts from this site
    corePath: fullURL(hasSimd() ? 'tesseract-core-simd-lstm.wasm.js' : 'tesseract-core-lstm.wasm.js'),
    langPath: fullURL('lang'),
    gzip: true,
    logger: (/** @type {{ status: string, progress: number }} */ event) => {
      if (event.status === 'recognizing text') onProgress(event.progress);
    },
  });
  try {
    const { data } = await reader.recognize(await prepareImage(file));
    const raw = String(data.text || '');
    const fields = readPermitFields(raw);
    const region = findRegion(raw);
    return { text: redact(raw).trim(), fields, regionHow: region.how ?? (region.found ? 'label' : 'none') };
  } finally {
    reader.terminate();
  }
}
