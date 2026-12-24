/* Keeping the screen on while it matters (Go mode, recording a taxi route), where the browser allows it. The browser
   lets go when the tab is hidden, so it is asked again when the tab comes back. */

/** @type {WakeLockSentinel | null} */
let wakeLock = null;
let wanted = false;

/** Keep the screen on (true) or let it turn off again (false). */
export async function keepScreenOn(/** @type {boolean} */ on) {
  wanted = on;
  try {
    if (on && !wakeLock && 'wakeLock' in navigator && document.visibilityState === 'visible') {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => {
        wakeLock = null;
      });
      if (!wanted) await wakeLock.release(); // turned off while the browser was answering
    } else if (!on && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch {
    // low battery mode or not allowed: the screen may turn off, the app still works
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && wanted) keepScreenOn(true);
});
