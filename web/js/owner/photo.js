/* Step 1 of "Scan a permit": the photo of the permit, three ways in:
     - "Use the camera": the camera is asked for only now. A viewfinder fills the phone's screen with a permit-shaped
       frame; the round button takes the photo. Every way out (the photo taken, Cancel, Escape, another screen, the
       page hidden or closed) switches the camera off, so its light goes out (camera.js);
     - "Upload a photo instead": a photo already taken;
     - "Type the words": for a photo that reads badly, or no photo at all.
   A photo is read on this phone (ocr.js) while a line moves over it; the words read land in a box the owner can fix.
   When the camera cannot be used, the owner is told why in plain words, with a way forward (allow it, use the phone's
   own camera app, or upload). */
import { $ } from '../shared/dom.js';
import { logError } from '../shared/errors.js';
import { keyOf, redact } from '../permit.js';
import { findRegion, normalisePermitNumber, readPermitFields } from '../permit-fields.js';
import { cameraAvailable, cameraBlocked, openCamera, problemOf, stopCamera, takePhoto } from './camera.js';
import { clearMessage, isBusy, setBusy, showMessage } from './feedback.js';
import { ReaderNotReady, canReadPhotos, readPermitPhoto } from './ocr.js';

/** @typedef {import('../permit-fields.js').PermitFields} PermitFields */
/** @typedef {import('./camera.js').CameraProblem} CameraProblem */
/** @typedef {import('./checklist.js').FieldSources} FieldSources */
/** @typedef {import('./ocr.js').PhotoReading} PhotoReading */

/** @typedef {'camRetry' | 'camNative' | 'camUploadAlt'} WayForward a button under a camera problem */

/**
 * What to say for a camera problem, and which ways forward to offer. main: the one way forward that fits best, shown
 * as the main (green) button, first; the others are plain.
 * @typedef {{ title: string, text: string, retry: boolean, steps: boolean, main: WayForward }} ProblemWords
 */

/** What to say for each camera problem. */
const PROBLEMS = /** @type {Record<CameraProblem, ProblemWords>} */ ({
  unsupported: {
    title: 'This browser cannot show the camera here',
    text: 'Take the photo with the phone’s camera app instead, or upload one you took before.',
    retry: false,
    steps: false,
    main: 'camNative',
  },
  denied: {
    title: 'The camera is blocked',
    text: 'Hamba nami was not allowed to use the camera. To allow it:',
    retry: true,
    steps: true,
    main: 'camRetry',
  },
  none: {
    title: 'No camera found',
    text: 'This device has no camera Hamba nami can use. Upload a photo of the permit instead.',
    retry: true,
    steps: false,
    main: 'camUploadAlt',
  },
  busy: {
    title: 'The camera is busy',
    text: 'Another app may be using the camera. Close it, then try again.',
    retry: true,
    steps: false,
    main: 'camRetry',
  },
  failed: {
    title: 'The camera did not start',
    text: 'Try again, or take the photo with the phone’s camera app.',
    retry: true,
    steps: false,
    main: 'camRetry',
  },
});

/** @type {MediaStream | null} the camera, while the viewfinder is open */
let stream = null;
/** Counts camera requests, so an answer that comes after the owner left is switched off at once. */
let asking = 0;
/** Counts photos being read, so a reading the owner walked away from ("Retake") is ignored when it ends. */
let reading = 0;
/** @type {string} the photo shown while it is read (a blob: address on this phone) */
let thumbAddress = '';
/** @type {(PhotoReading & { boxText: string }) | null} what the photo said (memory only): the checklist's suggestions
    from its own words, and the words it put in the box */
let photoFields = null;
/** The camera is being asked for (the phone's question may be on screen). */
let cameraWaiting = false;
/** @type {() => void} */
let changed = () => {};
let appVersion = () => 'dev';

/** A form field by id (the type note lets the type checker know it has a .value). */
const field = (/** @type {string} */ id) => /** @type {HTMLInputElement} */ ($(id));

/**
 * Wire up step 1. Call once when the page starts.
 * @param {{ onChange: () => void, version: () => string }} handlers onChange: there are words to go on with, or none
 */
export function startPhotoStep({ onChange, version }) {
  changed = onChange;
  appVersion = version;
  $('camBtn').addEventListener('click', startCamera);
  $('camRetry').addEventListener('click', startCamera);
  $('uploadBtn').addEventListener('click', () => pick('photoFile'));
  $('camUploadAlt').addEventListener('click', () => pick('photoFile'));
  $('camNative').addEventListener('click', () => pick('photoCamera'));
  $('typeBtn').addEventListener('click', showTyping);
  $('camProblemBack').addEventListener('click', () => {
    showStart();
    $('camBtn').focus();
  });
  $('retakeBtn').addEventListener('click', retake);
  for (const id of ['photoFile', 'photoCamera']) {
    const input = field(id);
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      input.value = ''; // so choosing the same photo again still counts as a change
      if (file) readPhoto(file);
    });
  }
  field('text').addEventListener('input', () => {
    $('photoActions').hidden = !hasWords() && $('textBox').hidden;
    changed();
  });

  // the viewfinder
  $('shutter').addEventListener('click', shoot);
  $('camCancel').addEventListener('click', () => closeCamera());
  $('camUpload').addEventListener('click', () => {
    closeCamera();
    pick('photoFile');
  });
  // Escape, or the dialog closed any other way: the camera goes off
  $('camera').addEventListener('close', () => closeCamera());
  // the phone put away, another app, or the page closed: the camera goes off
  // (also while the phone is still asking for it: the camera that comes later is switched off at once)
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) return;
    const wasOn = !!stream || cameraWaiting;
    closeCamera();
    if (wasOn) {
      showMessage($('camMsg'), 'The camera was switched off when you left the page. Press Use the camera again.');
    }
  });
  window.addEventListener('pagehide', () => closeCamera());
}

/** Step 1 is on screen: if the camera was blocked before, say how to allow it before the owner presses the button. */
export async function enterPhotoStep() {
  $('camBlocked').hidden = !(cameraAvailable() && (await cameraBlocked()));
}

/** Step 1 is left (another step or view): the camera goes off. */
export function leavePhotoStep() {
  closeCamera();
}

/** Are there words to go on with? */
export const hasWords = () => field('text').value.trim().length > 0;

/** Anything on this step a reload would lose. */
export const photoHasWork = () => hasWords() || !!thumbAddress;

/**
 * How the region was found in these words: under a label ('label'), from a place the route passes ('place'), or not
 * at all ('none').
 * @param {string} text
 * @returns {'label' | 'place' | 'none'}
 */
export function regionHow(text) {
  const region = findRegion(text);
  return region.how ?? (region.found ? 'label' : 'none');
}

/** Are these two suggestions for one checklist step the same? */
const SAME = {
  number: (/** @type {PermitFields} */ a, /** @type {PermitFields} */ b) =>
    normalisePermitNumber(a.number).replace(/\s+/g, '') === normalisePermitNumber(b.number).replace(/\s+/g, ''),
  region: (/** @type {PermitFields} */ a, /** @type {PermitFields} */ b) =>
    a.region.province === b.region.province && keyOf(a.region.area) === keyOf(b.region.area),
  association: (/** @type {PermitFields} */ a, /** @type {PermitFields} */ b) =>
    keyOf(a.association) === keyOf(b.association),
};

/**
 * The words to go on with, cleaned, and the checklist's suggestions with where each came from. Words typed or pasted
 * are read for the checklist before redact() takes the personal details out of them. A photo's own suggestions come
 * first (they were read before its long numbers were blacked out), except where the owner fixed that value in the box:
 * the box's reading of a value that differs from the photo's is the owner's correction.
 * @returns {{ text: string, fields: PermitFields, sources: FieldSources }}
 */
export function takeWords() {
  const box = field('text');
  const typed = box.value;
  const fromWords = readPermitFields(typed);
  const photo = photoFields;
  const untouched = !!photo && typed === photo.boxText;
  /** @param {'number' | 'region' | 'association'} step @returns {'photo' | 'words'} */
  const sourceOf = step => {
    if (!photo?.fields.found[step]) return 'words';
    if (untouched || !fromWords.found[step] || SAME[step](fromWords, photo.fields)) return 'photo';
    return 'words';
  };
  /** @type {FieldSources} */
  const sources = {
    number: sourceOf('number'),
    region: sourceOf('region'),
    association: sourceOf('association'),
    regionHow: 'none',
  };
  const of = (/** @type {'photo' | 'words'} */ from) => (from === 'photo' && photo ? photo.fields : fromWords);
  /** @type {PermitFields} */
  const fields = {
    number: of(sources.number).number,
    region: { ...of(sources.region).region },
    association: of(sources.association).association,
    found: {
      number: of(sources.number).found.number,
      region: of(sources.region).found.region,
      association: of(sources.association).found.association,
    },
  };
  sources.regionHow = sources.region === 'photo' && photo ? photo.regionHow : regionHow(typed);
  const text = redact(typed);
  box.value = text;
  if (photo) photo.boxText = text; // the cleaned words are still the photo's
  return { text, fields, sources };
}

/** Start again with no photo and no words (a new permit). */
export function resetPhoto() {
  reading += 1;
  closeCamera();
  forgetThumb();
  photoFields = null;
  field('text').value = '';
  clearMessage($('readMsg'));
  clearMessage($('camMsg'));
  $('textBox').hidden = true;
  $('photoActions').hidden = true;
  showStart();
}

/* ---------- the three ways in ---------- */

function showStart() {
  $('photoStart').hidden = false;
  $('camProblem').hidden = true;
  $('photoRead').hidden = !thumbAddress;
}

/** @param {'photoFile' | 'photoCamera'} id */
function pick(id) {
  field(id).click();
}

function showTyping() {
  $('textBox').hidden = false;
  $('photoActions').hidden = false;
  field('text').focus();
  changed();
}

/* ---------- the camera ---------- */

async function startCamera() {
  const button = $('camBtn');
  if (isBusy(button) || stream) return;
  if (!cameraAvailable()) {
    showProblem('unsupported');
    return;
  }
  const mine = ++asking;
  setBusy(button, true);
  setBusy($('camRetry'), true);
  showMessage($('camMsg'), 'Asking to use the camera…');
  cameraWaiting = true;
  /** @type {MediaStream} */
  let got;
  try {
    got = await openCamera();
  } catch (error) {
    if (mine === asking) showProblem(problemOf(error));
    return;
  } finally {
    if (mine === asking) cameraWaiting = false;
    setBusy(button, false);
    setBusy($('camRetry'), false);
    if (mine === asking) clearMessage($('camMsg'));
  }
  if (mine !== asking || document.hidden) {
    stopCamera(got); // the owner left, or put the phone away, while it was asking: switch it off at once
    return;
  }
  stream = got;
  showViewfinder();
}

function showViewfinder() {
  const video = /** @type {HTMLVideoElement} */ ($('camVideo'));
  const dialog = /** @type {HTMLDialogElement} */ ($('camera'));
  $('camStatus').textContent = 'Starting the camera…';
  dialog.classList.remove('is-live');
  video.srcObject = stream;
  video.onloadeddata = () => {
    $('camStatus').textContent = '';
    dialog.classList.add('is-live');
  };
  dialog.showModal();
  $('shutter').focus();
  video.play().catch(() => {}); // muted video plays by itself; this is for browsers that wait to be asked
  $('photoStart').hidden = false;
  $('camProblem').hidden = true;
}

/** Switch the camera off and close the viewfinder (every way out comes here; doing it twice is fine). */
function closeCamera() {
  asking += 1; // a camera still being asked for is switched off when it comes
  cameraWaiting = false;
  stopCamera(stream);
  stream = null;
  const video = /** @type {HTMLVideoElement} */ ($('camVideo'));
  video.onloadeddata = null;
  video.pause();
  video.srcObject = null;
  const dialog = /** @type {HTMLDialogElement} */ ($('camera'));
  if (dialog.open) dialog.close();
}

/** The round button: take the photo, switch the camera off, and read it. */
async function shoot() {
  const video = /** @type {HTMLVideoElement} */ ($('camVideo'));
  if (!stream) return;
  if (!video.videoWidth) {
    $('camStatus').textContent = 'The camera is still starting. Hold on a moment.';
    return;
  }
  /** @type {File} */
  let photo;
  try {
    photo = await takePhoto(video);
  } catch (error) {
    $('camStatus').textContent = 'Could not take the photo. Try again, or upload a photo instead.';
    logError(error, { version: appVersion(), context: 'owner: taking a permit photo' });
    return;
  }
  closeCamera();
  readPhoto(photo);
}

/** @param {CameraProblem} kind */
function showProblem(kind) {
  const words = PROBLEMS[kind];
  $('photoStart').hidden = true;
  $('camProblem').hidden = false;
  $('camProblemTitle').textContent = words.title;
  $('camProblemText').textContent =
    kind === 'unsupported' && window.isSecureContext === false
      ? 'This page is not on a secure (https) address, so the browser does not allow the camera. Use the phone’s camera app instead, or upload a photo.'
      : words.text;
  $('camProblemSteps').hidden = !words.steps;
  $('camRetry').hidden = !words.retry;
  // the phone's own camera app needs no permission from this site: offered whenever the camera here is not usable
  $('camNative').hidden = kind === 'none';
  for (const id of /** @type {WayForward[]} */ (['camRetry', 'camNative', 'camUploadAlt'])) {
    $(id).classList.toggle('solid', id === words.main);
    $(id).classList.toggle('ghost', id !== words.main);
  }
  $('camProblemTitle').focus();
}

/* ---------- reading the photo ---------- */

function forgetThumb() {
  if (thumbAddress) URL.revokeObjectURL(thumbAddress);
  thumbAddress = '';
  /** @type {HTMLImageElement} */ ($('thumb')).removeAttribute('src');
  $('photoRead').hidden = true;
}

/** "Retake": back to the three ways in; a reading still going is ignored when it ends. */
function retake() {
  reading += 1;
  forgetThumb();
  photoFields = null;
  clearMessage($('ocrMsg'));
  showStart();
  $('photoActions').hidden = !hasWords();
  $('camBtn').focus();
  changed();
}

/** @param {File} file */
async function readPhoto(file) {
  const mine = ++reading;
  const card = $('photoRead');
  const message = $('ocrMsg');
  const bar = /** @type {HTMLProgressElement} */ ($('ocrBar'));
  forgetThumb();
  thumbAddress = URL.createObjectURL(file);
  /** @type {HTMLImageElement} */ ($('thumb')).src = thumbAddress;
  photoFields = null;
  $('photoStart').hidden = true;
  $('camProblem').hidden = true;
  card.hidden = false;
  $('h-photo').focus({ preventScroll: true });
  changed();
  if (!canReadPhotos()) {
    showMessage(message, 'This phone cannot read photos here. Type the words from the permit instead.', 'bad');
    showTyping();
    return;
  }
  card.classList.add('is-reading');
  $('ocrMeter').hidden = false;
  bar.removeAttribute('value'); // a bar that moves by itself until the reading starts
  $('ocrPct').textContent = '';
  showMessage(message, 'Getting the photo reader ready (about 7 MB the first time)…');
  let started = false;
  try {
    const result = await readPermitPhoto(file, progress => {
      if (mine !== reading) return;
      if (!started) {
        started = true;
        showMessage(message, 'Reading the permit…');
      }
      const percent = Math.round(progress * 100);
      bar.value = percent;
      $('ocrPct').textContent = `${percent}%`;
    });
    if (mine !== reading) return;
    const { text } = result;
    if (text.length < 10) {
      showMessage(
        message,
        'Could not read words in that photo. Retake it in good light, flat and straight on, or type the words.',
        'bad',
      );
      $('textBox').hidden = false;
      $('photoActions').hidden = false;
      return;
    }
    photoFields = { ...result, boxText: text };
    field('text').value = text;
    $('textBox').hidden = false;
    $('photoActions').hidden = false;
    showMessage(message, 'Read. Check the words below, then go on to the checklist.', 'good');
    changed();
  } catch (error) {
    if (mine !== reading) return;
    if (error instanceof ReaderNotReady) {
      // no signal or a cut-off download: not a bug, so nothing goes in the error log
      showMessage(
        message,
        'The photo reader could not download. Check the connection and take the photo again, or type the words.',
        'bad',
      );
      return;
    }
    logError(error, { version: appVersion(), context: 'owner: reading a permit photo' });
    const why = error instanceof Error ? error.message : String(error);
    showMessage(
      message,
      `Could not read the photo on this phone (${why}). Type the words instead, or copy the text with your phone camera’s text tool and paste it.`,
      'bad',
    );
  } finally {
    if (mine === reading) {
      card.classList.remove('is-reading');
      $('ocrMeter').hidden = true;
    }
  }
}
