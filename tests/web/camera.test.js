// The owner page's camera helpers (web/js/owner/camera.js): which problem a refused camera is, whether the page can
// show the camera at all, and the size of the photo it makes. The camera itself is tested in tests/e2e/owner.spec.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CAMERA_REQUEST, cameraAvailable, photoSize, problemOf } from '../../web/js/owner/camera.js';

const named = name => Object.assign(new Error('x'), { name });

test('each refused camera is one of five problems, by the name browsers give the error', () => {
  assert.equal(problemOf(named('NotAllowedError')), 'denied');
  assert.equal(problemOf(named('PermissionDeniedError')), 'denied'); // older Chrome
  assert.equal(problemOf(named('SecurityError')), 'denied');
  assert.equal(problemOf(named('NotFoundError')), 'none');
  assert.equal(problemOf(named('OverconstrainedError')), 'none');
  assert.equal(problemOf(named('NotReadableError')), 'busy');
  assert.equal(problemOf(named('TrackStartError')), 'busy');
  assert.equal(problemOf(named('AbortError')), 'busy');
  assert.equal(problemOf(named('NotSupportedError')), 'unsupported');
  assert.equal(problemOf(named('SomethingNew')), 'failed');
  assert.equal(problemOf('a string'), 'failed');
  assert.equal(problemOf(null), 'failed');
});

test('the camera is only offered on a secure page whose browser can show it', () => {
  const devices = { getUserMedia() {} };
  assert.equal(cameraAvailable({ isSecureContext: true, navigator: { mediaDevices: devices } }), true);
  assert.equal(cameraAvailable({ isSecureContext: false, navigator: { mediaDevices: devices } }), false);
  assert.equal(cameraAvailable({ isSecureContext: true, navigator: {} }), false);
  assert.equal(cameraAvailable({ isSecureContext: true, navigator: { mediaDevices: {} } }), false);
});

test('the back camera is asked for, sharp enough to read a permit, and no sound', () => {
  assert.deepEqual(CAMERA_REQUEST, {
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
    audio: false,
  });
});

test('a photo is at most 2400 px on its long side, and never made bigger', () => {
  assert.deepEqual(photoSize(4032, 3024), { width: 2400, height: 1800 });
  assert.deepEqual(photoSize(3024, 4032), { width: 1800, height: 2400 });
  assert.deepEqual(photoSize(1920, 1080), { width: 1920, height: 1080 });
  assert.deepEqual(photoSize(640, 480, 320), { width: 320, height: 240 });
});
