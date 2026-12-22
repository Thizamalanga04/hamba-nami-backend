/* Which version notes to show, and when to say "Updated to v…". Pure functions (no page, no storage), used by
   updates.js and tested in tests/web/updates.test.js.
   Versions are written like 0.15.0 (web/version.json, stamped by scripts/release.sh). The notes live in
   web/whats-new.json: { "0.15.0": ["one thing that is new", …], … }, in plain words for riders. */

/**
 * @param {unknown} version
 * @returns {number[] | null} [0, 15, 0] for '0.15.0'; null for anything else (e.g. 'dev' when version.json could
 *   not be read)
 */
export function parseVersion(version) {
  if (typeof version !== 'string' || !/^\d+(\.\d+){0,3}$/.test(version)) return null;
  return version.split('.').map(Number);
}

/**
 * Compare two versions part by part; a missing part counts as 0, so 0.15 equals 0.15.0.
 * @param {number[]} a
 * @param {number[]} b
 * @returns {number} below 0 when a is older, 0 when the same, above 0 when a is newer
 */
export function compareVersions(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] || 0) - (b[i] || 0);
    if (diff) return diff;
  }
  return 0;
}

/**
 * What to do at start about the version this phone last ran (storage 'seenVersion'):
 *   'record'   remember the current version without a word: a first visit (there is nothing to compare with), or
 *              an older version put back after a problem (saying "Updated to" an older version would confuse)
 *   'announce' remember it and say "Updated to v…" once, with a What's new button
 *   'none'     nothing to do: the same version, or the current version is not known
 * @param {unknown} seen the version stored last time (null on a first visit)
 * @param {string} current the version running now
 * @returns {'record' | 'announce' | 'none'}
 */
export function updateNotice(seen, current) {
  const now = parseVersion(current);
  if (!now) return 'none';
  const before = parseVersion(seen);
  if (!before) return 'record';
  const diff = compareVersions(now, before);
  if (diff > 0) return 'announce';
  return diff < 0 ? 'record' : 'none';
}

/**
 * @typedef {object} Notes
 * @property {string} version the version these notes are for
 * @property {string[]} items one sentence each
 */

/**
 * The notes to show for a version: its own, or else those of the newest version before it (a small fix release
 * may have no notes of its own; the rider then sees what the last big release brought). When the current version
 * is not known, the newest notes.
 * @param {unknown} all the parsed web/whats-new.json
 * @param {string} current the version running now
 * @returns {Notes | null} null when there are no usable notes
 */
export function notesFor(all, current) {
  if (!all || typeof all !== 'object' || Array.isArray(all)) return null;
  const now = parseVersion(current);
  /** @type {{ version: string, parts: number[], items: string[] }[]} */
  const usable = [];
  for (const [version, list] of Object.entries(all)) {
    const parts = parseVersion(version);
    if (!parts || !Array.isArray(list)) continue;
    if (now && compareVersions(parts, now) > 0) continue; // notes for a version this phone does not run yet
    const items = list.filter(item => typeof item === 'string' && item.trim()).map(item => item.trim());
    if (items.length) usable.push({ version, parts, items });
  }
  if (!usable.length) return null;
  usable.sort((a, b) => compareVersions(b.parts, a.parts));
  const { version, items } = usable[0];
  return { version, items };
}
