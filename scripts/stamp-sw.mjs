#!/usr/bin/env node
// Writes the offline helper's packing list and fingerprints into web/sw.js, so no one has to keep them by hand:
//   SHELL        every file the app needs to open with no signal: the pages, what they link to (scripts, styles,
//                icons, manifest) and every JavaScript module those scripts import, followed all the way down
//   REVISION     a fingerprint of all those files: change one byte anywhere and phones get the new version
//   STATIC_REVS  one fingerprint per folder that phones keep file by file as they use it (map tiles, map fonts,
//                walking-street squares, the photo reader): change any file in a folder (for example rebuild the
//                walking streets with build_map.py --no-tiles) and phones throw away their old copies of that folder
// Like a packing list that writes itself: it reads the pages and the code instead of trusting memory.
//
// Usage:  node scripts/stamp-sw.mjs           update web/sw.js (npm run stamp; release.sh runs it for you)
//         node scripts/stamp-sw.mjs --check   only check: exits 1 if web/sw.js is out of date or a file is missing
// Node built-ins only: the deploy gate (scripts/predeploy.mjs) runs this even where node_modules is not installed.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The app folder (web/), as an absolute path ending in a slash. */
export const WEB_DIR = fileURLToPath(new URL('../web/', import.meta.url));

const PAGES = ['index.html', 'owner.html'];
/** Packed even though no page links to them: the home address, the pages, the taxi lines, the version and its notes
    (so What's new opens with no signal, and always matches the version running), the install icons. */
const ALWAYS = [
  './',
  ...PAGES,
  'data/network.json',
  'version.json',
  'whats-new.json',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'manifest.webmanifest',
];
/** Never packed: config.js is optional (and may not exist); the photo reader is owner-only and large. */
const NEVER = [/^config\.js$/, /^vendor\/tesseract\//];
/** <link rel> values whose file the page needs. */
const LINKED_RELS = ['stylesheet', 'manifest', 'icon', 'apple-touch-icon', 'modulepreload'];

/**
 * Folders the offline helper keeps file by file, as the app asks for them (never packed up front: riders only download
 * the map squares and street squares around them). Each folder gets its own shelf on the phone, named after the
 * folder's fingerprint, so a change in one folder does not throw away the others.
 */
export const STATIC_FOLDERS = ['data/walk/', 'fonts/', 'tiles/', 'vendor/tesseract/'];

const SW_FILE = 'sw.js';
const STATIC_START = '// @static-start';
const STATIC_END = '// @static-end';
const SHELL_START = '// @shell-start';
const SHELL_END = '// @shell-end';
const OUT_OF_DATE = 'web/sw.js is out of date: run npm run stamp (release.sh does it for you)';

/**
 * The files a page loads: <script src> and <link href> for the rel values in LINKED_RELS.
 * @param {string} html
 * @returns {string[]} addresses as written in the page
 */
export function pageAssets(html) {
  const addresses = [];
  const withoutComments = html.replace(/<!--[\s\S]*?-->/g, '');
  for (const [, tag, attributeText] of withoutComments.matchAll(/<(script|link)\b([^>]*)>/gi)) {
    const attributes = readAttributes(attributeText);
    if (tag.toLowerCase() === 'script') {
      if (attributes.src) addresses.push(attributes.src);
      continue;
    }
    const rels = (attributes.rel || '').toLowerCase().split(/\s+/);
    if (attributes.href && rels.some(rel => LINKED_RELS.includes(rel))) addresses.push(attributes.href);
  }
  return addresses;
}

/**
 * @param {string} text  everything between the tag name and ">"
 * @returns {Record<string, string>} attribute names in lower case; an attribute with no value is ''
 */
function readAttributes(text) {
  /** @type {Record<string, string>} */
  const attributes = {};
  const ATTRIBUTE = /([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const [, name, doubleQuoted, singleQuoted, bare] of text.matchAll(ATTRIBUTE)) {
    attributes[name.toLowerCase()] = doubleQuoted ?? singleQuoted ?? bare ?? '';
  }
  return attributes;
}

/**
 * The modules a JavaScript file imports: `import ... from`, `export ... from`, `import '...'` and `import('...')`
 * with a fixed address. Comments are removed first, because JSDoc types such as {import('./html.js').SafeHTML} look
 * just like a real import.
 * @param {string} source
 * @returns {string[]} specifiers as written, e.g. './html.js'
 */
export function importsOf(source) {
  const code = source
    .replace(/\/\*\*[\s\S]*?\*\//g, '') // JSDoc blocks, wherever they are
    .replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, '') // other block comments that start a line
    .replace(/^[ \t]*\/\/.*$/gm, ''); // whole-line // comments
  const patterns = [
    /^[ \t]*(?:import|export)\b[^;'"`]*?\bfrom\s*(['"])([^'"]+)\1/gm,
    /^[ \t]*import\s*(['"])([^'"]+)\1/gm,
    /\bimport\(\s*(['"])([^'"]+)\1\s*\)/g,
  ];
  const found = [];
  for (const pattern of patterns) {
    for (const match of code.matchAll(pattern)) found.push(match[2]);
  }
  return found;
}

/**
 * CSS files a stylesheet pulls in with @import.
 * @param {string} css
 * @returns {string[]}
 */
export function cssImportsOf(css) {
  const code = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const imports = [...code.matchAll(/@import\s+(?:url\(\s*)?(['"]?)([^'")\s;]+)\1/g)].map(match => match[2]);
  // the font files of @font-face rules, so the app's own letters work offline from the first visit
  const fonts = [...code.matchAll(/@font-face\s*\{([^}]*)\}/g)].flatMap(([, rule]) =>
    [...rule.matchAll(/url\(\s*(['"]?)([^'")\s]+)\1\s*\)/g)].map(match => match[2]),
  );
  return [...imports, ...fonts];
}

/** @param {string} address */
const isOtherSite = address => /^[a-z][a-z0-9+.-]*:/i.test(address) || address.startsWith('//');

/**
 * Turn an address written in `fromFile` into a path relative to web/.
 * @param {string} address  e.g. '../shared/html.js', '/style.css', 'js/app/main.js?v=2'
 * @param {string} fromFile  path relative to web/ of the file that contains the address
 * @returns {string | null} null when the address leaves web/
 */
export function resolvePath(address, fromFile) {
  const clean = address.split(/[?#]/)[0];
  const joined = clean.startsWith('/') ? clean.slice(1) : posix.join(posix.dirname(fromFile), clean);
  const normal = posix.normalize(joined);
  return normal.startsWith('../') || normal === '..' ? null : normal;
}

/** @param {string} path */
const isPacked = path => !NEVER.some(pattern => pattern.test(path));

/** @param {string} path  relative to web/ ('./' is the home page) */
const fileOf = path => (path === './' ? 'index.html' : path);

/**
 * @typedef {object} ShellScan
 * @property {string[]} files  paths relative to web/, sorted, no repeats ('./' is the home page)
 * @property {string[]} missing  problems: files the pages or ALWAYS list that do not exist
 * @property {string[]} badImports  problems: imports that are not a relative path or do not lead to a file
 */

/**
 * Read the pages and follow every import to build the packing list.
 * @param {string} [webDir]
 * @returns {ShellScan}
 */
export function scanShell(webDir = WEB_DIR) {
  const exists = path => existsSync(webDir + fileOf(path));
  const read = path => readFileSync(webDir + path, 'utf8');
  const files = new Set(ALWAYS);
  const missing = [];
  const badImports = [];
  /** @type {string[]} modules and stylesheets still to read, paths relative to web/ */
  const toRead = [];

  /** @param {string} address @param {string} fromFile @param {boolean} isImport */
  const add = (address, fromFile, isImport) => {
    if (isOtherSite(address)) {
      if (isImport) badImports.push(`web/${fromFile} imports ${address}: only files from web/ can be kept offline`);
      return;
    }
    const isRelative = /^(\.{1,2}\/|\/)/.test(address);
    const path = resolvePath(address, fromFile);
    if (isImport && (!isRelative || path === null)) {
      badImports.push(`web/${fromFile} imports '${address}': use a relative path inside web/, like './file.js'`);
      return;
    }
    if (path === null || !isPacked(path) || files.has(path)) return;
    files.add(path);
    if (!exists(path)) {
      const what = isImport ? badImports : missing;
      what.push(`web/${path} does not exist (named in web/${fromFile})`);
      return;
    }
    toRead.push(path);
  };

  for (const page of PAGES) {
    if (!exists(page)) continue; // reported with the ALWAYS files below
    for (const address of pageAssets(read(page))) add(address, page, false);
  }
  for (const path of ALWAYS) {
    if (!exists(path)) missing.push(`web/${fileOf(path)} does not exist`);
  }

  // add() queues each file once, so this ends when every import has been followed
  while (toRead.length > 0) {
    const path = toRead.pop();
    if (path.startsWith('vendor/')) continue; // third-party files are packed but not read
    if (/\.m?js$/.test(path)) {
      for (const address of importsOf(read(path))) add(address, path, true);
    } else if (path.endsWith('.css')) {
      for (const address of cssImportsOf(read(path))) add(address, path, false);
    }
  }

  return { files: [...files].sort(), missing, badImports };
}

/**
 * Fingerprint of every shell file: its path and its bytes, in sorted order.
 * @param {string[]} files  from scanShell()
 * @param {string} [webDir]
 * @returns {string} 12 hex characters
 */
export function revisionOf(files, webDir = WEB_DIR) {
  const hash = createHash('sha256');
  for (const path of [...files].sort()) {
    if (path === './') continue; // the same file as index.html
    hash.update(path + '\0');
    hash.update(readFileSync(webDir + path));
    hash.update('\0');
  }
  return hash.digest('hex').slice(0, 12);
}

/**
 * Every file under a folder, as paths relative to web/, sorted. Hidden files (.DS_Store and the like) are skipped.
 * @param {string} folder  relative to web/, ending in a slash, e.g. 'data/walk/'
 * @param {string} webDir
 * @returns {string[]}
 */
function filesUnder(folder, webDir) {
  /** @type {string[]} */
  const found = [];
  /** @param {string} relative */
  const visit = relative => {
    for (const entry of readdirSync(webDir + relative, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const path = relative + entry.name;
      if (entry.isDirectory()) visit(path + '/');
      else if (entry.isFile()) found.push(path);
    }
  };
  visit(folder);
  return found.sort();
}

/**
 * Fingerprint of everything in one folder: every file's path and its bytes. Change, add or remove one file and the
 * fingerprint changes.
 * @param {string} folder  relative to web/, ending in a slash
 * @param {string} [webDir]
 * @returns {string} 8 hex characters ('none' when the folder does not exist)
 */
export function folderRevisionOf(folder, webDir = WEB_DIR) {
  if (!existsSync(webDir + folder)) return 'none';
  const hash = createHash('sha256');
  for (const path of filesUnder(folder, webDir)) {
    hash.update(path + '\0');
    hash.update(readFileSync(webDir + path));
    hash.update('\0');
  }
  return hash.digest('hex').slice(0, 8);
}

/**
 * @param {string} [webDir]
 * @returns {Record<string, string>} folder -> fingerprint, for every folder in STATIC_FOLDERS
 */
export function staticRevisionsOf(webDir = WEB_DIR) {
  return Object.fromEntries(STATIC_FOLDERS.map(folder => [folder, folderRevisionOf(folder, webDir)]));
}

/**
 * @typedef {object} Stamp
 * @property {string} revision
 * @property {Record<string, string>} staticRevs  folder -> fingerprint
 * @property {string[]} shell
 */

/**
 * What web/sw.js should say for the files as they are now.
 * @param {string} [webDir]
 * @returns {Stamp & { problems: string[] }}
 */
export function expectedStamp(webDir = WEB_DIR) {
  const scan = scanShell(webDir);
  const problems = [...scan.missing, ...scan.badImports];
  const present = scan.files.filter(path => existsSync(webDir + fileOf(path)));
  return { revision: revisionOf(present, webDir), staticRevs: staticRevisionsOf(webDir), shell: scan.files, problems };
}

/**
 * What web/sw.js says now.
 * @param {string} swSource
 * @returns {Stamp}
 */
export function readStamp(swSource) {
  const revision = /^const REVISION = '([^']*)';/m.exec(swSource);
  const staticBlock = between(swSource, STATIC_START, STATIC_END);
  const shellBlock = between(swSource, SHELL_START, SHELL_END);
  if (!revision || staticBlock === null || shellBlock === null) {
    throw new Error(
      `web/sw.js has lost its stamp lines (const REVISION, ${STATIC_START} ... ${STATIC_END}, ` +
        `${SHELL_START} ... ${SHELL_END})`,
    );
  }
  const staticRevs = Object.fromEntries(
    [...staticBlock.matchAll(/'([^']*)':\s*'([^']*)'/g)].map(match => [match[1], match[2]]),
  );
  const shell = [...shellBlock.matchAll(/'([^']*)'/g)].map(match => match[1]);
  return { revision: revision[1], staticRevs, shell };
}

/**
 * The text between two marker lines, or null when a marker is missing.
 * @param {string} source
 * @param {string} startMark
 * @param {string} endMark
 * @returns {string | null}
 */
function between(source, startMark, endMark) {
  const start = source.indexOf(startMark);
  const end = source.indexOf(endMark);
  return start < 0 || end < start ? null : source.slice(start + startMark.length, end);
}

/**
 * Put `body` between two marker lines (both must exist).
 * @param {string} source
 * @param {string} startMark
 * @param {string} endMark
 * @param {string} body
 */
function replaceBetween(source, startMark, endMark, body) {
  const start = source.indexOf(startMark) + startMark.length;
  return source.slice(0, start) + '\n' + body + source.slice(source.indexOf(endMark));
}

/**
 * web/sw.js with a new stamp, laid out the way Prettier would (one entry per line), so the format check stays green.
 * @param {string} swSource
 * @param {Stamp} stamp
 * @returns {string}
 */
export function writeStamp(swSource, stamp) {
  readStamp(swSource); // throws if the stamp lines are missing
  const revs = Object.entries(stamp.staticRevs)
    .map(([folder, rev]) => `  '${folder}': '${rev}',\n`)
    .join('');
  const list = stamp.shell.map(path => `  '${path}',\n`).join('');
  let out = swSource.replace(/^const REVISION = '[^']*';/m, `const REVISION = '${stamp.revision}';`);
  out = replaceBetween(out, STATIC_START, STATIC_END, `const STATIC_REVS = {\n${revs}};\n`);
  return replaceBetween(out, SHELL_START, SHELL_END, `const SHELL = [\n${list}];\n`);
}

/**
 * Everything wrong with web/sw.js and the files it packs.
 * @param {string} [webDir]
 * @returns {string[]} empty when all is well
 */
export function checkStamp(webDir = WEB_DIR) {
  const expected = expectedStamp(webDir);
  const problems = [...expected.problems];
  const stamped = readStamp(readFileSync(webDir + SW_FILE, 'utf8'));
  const added = expected.shell.filter(path => !stamped.shell.includes(path));
  const removed = stamped.shell.filter(path => !expected.shell.includes(path));
  const changed = [];
  if (added.length) changed.push('new files to pack: ' + added.join(', '));
  if (removed.length) changed.push('files no longer used: ' + removed.join(', '));
  if (stamped.revision !== expected.revision) changed.push('app files changed since the last stamp');
  for (const folder of new Set([...Object.keys(expected.staticRevs), ...Object.keys(stamped.staticRevs)])) {
    if (stamped.staticRevs[folder] !== expected.staticRevs[folder]) changed.push(`the files in web/${folder} changed`);
  }
  if (changed.length) problems.push(`${OUT_OF_DATE} (${changed.join('; ')})`);
  return problems;
}

function main() {
  if (process.argv.includes('--check')) {
    const problems = checkStamp();
    for (const problem of problems) console.error('  ' + problem);
    if (problems.length) {
      console.error(`stamp check failed: ${problems.length} problem(s)`);
      process.exit(1);
    }
    console.log('web/sw.js is up to date');
    return;
  }
  const expected = expectedStamp();
  if (expected.problems.length) {
    for (const problem of expected.problems) console.error('  ' + problem);
    console.error('web/sw.js not stamped: fix the problems above first (phones could not install a list with holes)');
    process.exit(1);
  }
  const swPath = WEB_DIR + SW_FILE;
  const before = readFileSync(swPath, 'utf8');
  const after = writeStamp(before, expected);
  if (after === before) {
    console.log(`web/sw.js already up to date (${expected.shell.length} files, revision ${expected.revision})`);
    return;
  }
  writeFileSync(swPath, after);
  const folders = Object.entries(expected.staticRevs).map(([folder, rev]) => `${folder} ${rev}`);
  console.log(
    `web/sw.js stamped: ${expected.shell.length} files, revision ${expected.revision}; kept folders: ${folders.join(', ')}`,
  );
}

// run main() only when started from the command line, not when a test imports this file
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
