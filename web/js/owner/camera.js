/* The phone's camera, for the permit photo. Like borrowing a torch: asked for only when the owner presses "Use the
   camera", and always switched off again (every track stopped, so the camera light goes out) when the photo is taken,
   when the owner cancels, leaves the screen or the page, or puts the phone away. The picture never leaves the phone:
   it is read here (ocr.js) and only the route is published.
   The screens and words are in photo.js; this file only talks to the camera. */

/** What is asked for: the camera on the back of the phone, sharp enough to read small print, and no sound. */
export const CAMERA_REQUEST = /** @type {MediaStreamConstraints} */ ({
  video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
  audio: false,
});

/** Phone cameras take big pictures: 2400 px on the long side is plenty to read a permit, and much faster. */
const MAX_SIDE = 2400;
const JPEG_QUALITY = 0.92;

/**
 * Why the camera could not be used, in five kinds the owner page has words for:
 *   'unsupported' this browser (or a page that is not on a secure address) cannot show the camera in the page;
 *   'denied'      the owner, or the phone's settings, said no;
 *   'none'        no camera was found;
 *   'busy'        another app is using the camera, or it would not start;
 *   'failed'      anything else.
 * @typedef {'unsupported' | 'denied' | 'none' | 'busy' | 'failed'} CameraProblem
 */

/**
 * Can this page show the camera at all? Browsers only allow it on a secure address (https, or this computer).
 * @param {{ isSecureContext?: boolean, navigator?: any }} [where] for tests; the page itself by default
 */
export function cameraAvailable(where = globalThis) {
  const devices = where.navigator?.mediaDevices;
  return where.isSecureContext !== false && !!devices && typeof devices.getUserMedia === 'function';
}

/**
 * Which kind of problem a failed camera request was, from the error's name (the names browsers use).
 * @param {unknown} error
 * @returns {CameraProblem}
 */
export function problemOf(error) {
  const name = error && typeof error === 'object' && 'name' in error ? String(error.name) : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') return 'denied';
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') return 'none';
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') return 'busy';
  if (name === 'NotSupportedError' || name === 'TypeError') return 'unsupported';
  return 'failed';
}

/**
 * Has the owner blocked the camera for this site before? Only used to explain it before they press the button;
 * browsers that cannot say (Safari, Firefox) count as not blocked.
 * @returns {Promise<boolean>}
 */
export async function cameraBlocked() {
  try {
    const status = await navigator.permissions.query({ name: /** @type {PermissionName} */ ('camera') });
    return status.state === 'denied';
  } catch {
    return false;
  }
}

/**
 * Ask for the camera. The browser shows its own question the first time.
 * @returns {Promise<MediaStream>} rejects with the browser's error (see problemOf)
 */
export function openCamera() {
  if (!cameraAvailable()) {
    const error = new Error('this browser cannot show the camera here');
    error.name = 'NotSupportedError';
    return Promise.reject(error);
  }
  return navigator.mediaDevices.getUserMedia(CAMERA_REQUEST);
}

/**
 * Switch the camera off: every track stopped, so the phone's camera light goes out.
 * @param {MediaStream | null | undefined} stream
 */
export function stopCamera(stream) {
  if (!stream) return;
  for (const track of stream.getTracks()) track.stop();
}

/**
 * Size of the photo to make from a camera picture of this size: the long side at most maxSide.
 * @param {number} width
 * @param {number} height
 * @param {number} [maxSide]
 */
export function photoSize(width, height, maxSide = MAX_SIDE) {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

/**
 * Take the photo: what the camera shows now, as a JPEG file.
 * @param {HTMLVideoElement} video the viewfinder
 * @returns {Promise<File>}
 */
export async function takePhoto(video) {
  if (!video.videoWidth || !video.videoHeight) throw new Error('the camera has no picture yet');
  const { width, height } = photoSize(video.videoWidth, video.videoHeight);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d').drawImage(video, 0, 0, width, height);
  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob(
      made => (made ? resolve(made) : reject(new Error('the photo could not be made'))),
      'image/jpeg',
      JPEG_QUALITY,
    );
  });
  return new File([blob], 'permit.jpg', { type: 'image/jpeg', lastModified: Date.now() });
}
