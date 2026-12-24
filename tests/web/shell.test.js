// Run: npm test     Checks of the offline helper's packing list (web/sw.js, written by scripts/stamp-sw.mjs).
// Everything is worked out from the files as they are: when this fails, run npm run stamp and read the message.
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  cssImportsOf,
  expectedStamp,
  folderRevisionOf,
  importsOf,
  pageAssets,
  readStamp,
  resolvePath,
  scanShell,
  WEB_DIR,
  writeStamp,
} from '../../scripts/stamp-sw.mjs';

const swSource = () => readFileSync(WEB_DIR + 'sw.js', 'utf8');

test('web/sw.js is up to date with the files it packs (if not: npm run stamp)', () => {
  const expected = expectedStamp();
  const stamped = readStamp(swSource());
  assert.deepEqual(stamped.shell, expected.shell);
  assert.equal(stamped.revision, expected.revision, 'an app file changed since the last stamp');
  assert.deepEqual(stamped.staticRevs, expected.staticRevs, 'tiles, street squares, fonts or the photo reader changed');
});

test('every file in the packing list exists', () => {
  const { shell } = readStamp(swSource());
  const missing = shell.map(path => (path === './' ? 'index.html' : path)).filter(path => !existsSync(WEB_DIR + path));
  assert.deepEqual(missing, []);
  assert.deepEqual(scanShell().missing, []);
});

test('every import in the app leads to a file in web/', () => {
  assert.deepEqual(scanShell().badImports, []);
});

test('the packing list has the pages and never the optional config or the photo reader', () => {
  const { shell } = readStamp(swSource());
  for (const path of ['./', 'index.html', 'owner.html', 'data/network.json', 'manifest.webmanifest']) {
    assert.ok(shell.includes(path), path);
  }
  assert.ok(!shell.includes('config.js'));
  assert.ok(!shell.some(path => path.startsWith('vendor/tesseract/')));
  assert.deepEqual(shell, [...new Set(shell)].sort());
});

test('page links: scripts, styles, icons and the manifest; comments and other links are skipped', () => {
  const html = `
    <link rel="manifest" href="manifest.webmanifest">
    <link rel="stylesheet" href='base.css'>
    <link rel="shortcut icon" href=icons/icon.svg>
    <link rel="preconnect" href="https://example.com">
    <!-- <script src="old.js"></script> -->
    <script src="config.js"></script>
    <script type="module" src="js/app/main.js"></script>`;
  assert.deepEqual(pageAssets(html), [
    'manifest.webmanifest',
    'base.css',
    'icons/icon.svg',
    'config.js',
    'js/app/main.js',
  ]);
});

test('imports: static, multi-line, re-exports and fixed dynamic ones; JSDoc types and comments are not imports', () => {
  const source = `
    import { a } from './a.js';
    import {
      b,
      c,
    } from "../shared/b.js";
    import './side-effect.js';
    export { d } from './d.js';
    export * from './e.js';
    // import { old } from './old.js';
    /** @param {import('./types.js').Thing} thing  @returns {import('maplibre-gl').Map} */
    /* import { gone } from './gone.js'; */
    const later = () => import('./later.js');
    const text = 'not from here';`;
  assert.deepEqual(importsOf(source).sort(), [
    '../shared/b.js',
    './a.js',
    './d.js',
    './e.js',
    './later.js',
    './side-effect.js',
  ]);
});

test('stylesheets: @import is followed', () => {
  assert.deepEqual(cssImportsOf(`/* @import 'no.css'; */ @import url("base.css"); @import 'type.css';`), [
    'base.css',
    'type.css',
  ]);
});

test('stylesheets: the font files of @font-face rules are packed too, other url()s are not', () => {
  const css = `@font-face { font-family: 'T'; src: url('type/text-v1.woff2') format('woff2'); }
    .logo { background: url(icons/logo.png); }
    @font-face{src:url("type/display-v1.woff2")}`;
  assert.deepEqual(cssImportsOf(css), ['type/text-v1.woff2', 'type/display-v1.woff2']);
});

test('the app fonts are in the offline list', () => {
  const { files } = scanShell();
  assert.ok(files.includes('type/atkinson-next-v1.woff2'));
  assert.ok(files.includes('type/archivo-wide-v1.woff2'));
});

test('addresses become paths inside web/', () => {
  assert.equal(resolvePath('../shared/html.js', 'js/app/main.js'), 'js/shared/html.js');
  assert.equal(resolvePath('./geo.js?v=2#x', 'js/planner.js'), 'js/geo.js');
  assert.equal(resolvePath('/style.css', 'js/app/main.js'), 'style.css');
  assert.equal(resolvePath('../../../outside.js', 'js/app/main.js'), null);
});

test('stamping writes what reading finds', () => {
  const stamp = {
    revision: 'abcdef012345',
    staticRevs: { 'data/walk/': '01234567', 'tiles/': '89abcdef' },
    shell: ['./', 'index.html', 'js/app/main.js'],
  };
  assert.deepEqual(readStamp(writeStamp(swSource(), stamp)), stamp);
});

test('new street squares (or tiles, fonts) get a new fingerprint, so phones fetch them again', () => {
  const web = mkdtempSync(join(tmpdir(), 'hn-stamp-')) + '/';
  try {
    mkdirSync(web + 'data/walk', { recursive: true });
    writeFileSync(web + 'data/walk/index.json', '{"squares":[]}');
    writeFileSync(web + 'data/walk/sq-1.json', '{"a":1}');
    const before = folderRevisionOf('data/walk/', web);
    assert.equal(folderRevisionOf('data/walk/', web), before, 'same files, same fingerprint');
    writeFileSync(web + 'data/walk/sq-1.json', '{"a":2}'); // a square rebuilt, the index unchanged
    assert.notEqual(folderRevisionOf('data/walk/', web), before);
    assert.equal(folderRevisionOf('fonts/', web), 'none', 'a missing folder is not an error');
  } finally {
    rmSync(web, { recursive: true, force: true });
  }
});

test('the deploy gate is found whether the build starts in the repo or in web/ (Cloudflare starts in web/)', () => {
  const repo = new URL('../../', import.meta.url).pathname;
  const config = readFileSync(join(repo, 'wrangler.jsonc'), 'utf8');
  const command = /"command":\s*"((?:[^"\\]|\\.)*)"/.exec(config)?.[1];
  assert.ok(command, 'wrangler.jsonc has a build command');
  // run it with echo in place of node: it says which script it would start, without starting the gate itself
  for (const folder of ['', 'web']) {
    const cwd = join(repo, folder);
    const script = execFileSync('sh', ['-c', command.replace(/\bnode /g, 'echo ')], { cwd, encoding: 'utf8' }).trim();
    assert.ok(existsSync(join(cwd, script)), `from ${folder || 'the repo'}: ${script} does not exist`);
    assert.match(script, /scripts\/predeploy\.mjs$/);
  }
});
