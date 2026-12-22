#!/usr/bin/env node
// The deploy gate. Cloudflare runs this before every deploy (wrangler.jsonc, "build"): if any check here fails, the
// deploy stops and the live site keeps the last good version. Like a guard at the door who checks every box before it
// goes on the shelf. You can run it yourself too: npm run predeploy
//   1. every JavaScript file can be read (no syntax errors): node --check
//   2. the unit tests pass: node --test on every tests/web/*.test.js
//   3. the offline helper's packing list is up to date: node scripts/stamp-sw.mjs --check
// Node built-ins only, so it works even before (or without) npm install.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SYNTAX_DIRS = ['web/js', 'worker', 'scripts'];
const SYNTAX_FILES = ['web/sw.js'];

/**
 * Every .js and .mjs file under a folder, as paths relative to the repo.
 * @param {string} dir  relative to the repo
 * @returns {string[]}
 */
function scriptsUnder(dir) {
  const found = [];
  for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...scriptsUnder(path));
    else if (/\.m?js$/.test(entry.name)) found.push(path);
  }
  return found;
}

/**
 * Run node with these arguments from the repo folder.
 * @param {string[]} args
 * @param {{ quiet?: boolean }} [options]  quiet: keep the output unless it fails
 * @returns {boolean} true when it succeeded
 */
function runNode(args, { quiet = false } = {}) {
  const result = spawnSync(process.execPath, args, {
    cwd: ROOT,
    stdio: quiet ? 'pipe' : 'inherit',
    encoding: 'utf8',
  });
  if (result.error) {
    console.error(result.error.message);
    return false;
  }
  if (quiet && result.status !== 0) process.stderr.write(result.stderr || result.stdout || '');
  return result.status === 0;
}

/** The unit test files (tests/web/*.test.js), sorted. */
function testFiles() {
  return readdirSync(join(ROOT, 'tests/web'))
    .filter(name => name.endsWith('.test.js'))
    .sort()
    .map(name => join('tests/web', name));
}

function checkSyntax() {
  const files = [...SYNTAX_DIRS.flatMap(scriptsUnder), ...SYNTAX_FILES];
  const broken = files.filter(file => !runNode(['--check', file], { quiet: true }));
  console.log(`syntax: ${files.length - broken.length} of ${files.length} files OK`);
  return broken.length === 0;
}

const steps = [
  { name: 'syntax', run: checkSyntax },
  // the test files listed here, not as a pattern: Node only understands patterns from version 21, and Cloudflare's
  // build may run an older Node
  { name: 'unit tests', run: () => runNode(['--test', ...testFiles()]) },
  { name: 'offline helper stamp', run: () => runNode(['scripts/stamp-sw.mjs', '--check']) },
];

// `npm run dev` (wrangler dev) runs this gate too. There a red check is only a warning, so the Worker still starts on
// your computer while you fix it. npm says which script it is running in npm_lifecycle_event; deploys never run
// through `npm run dev`, so they stay strict.
const isLocalDev = process.env.npm_lifecycle_event === 'dev';

const failed = [];
for (const step of steps) {
  console.log(`\n== ${step.name} ==`);
  if (!step.run()) failed.push(step.name);
}

if (failed.length === 0) {
  console.log('\nDeploy gate passed: all checks are green.');
} else if (isLocalDev) {
  console.warn(
    `\nDeploy gate would FAIL (${failed.join(', ')}): fix it before shipping. Starting anyway (npm run dev).`,
  );
} else {
  console.error(
    `\nDeploy gate FAILED (${failed.join(', ')}): on Cloudflare the deploy stops here and the live site keeps the last good version.`,
  );
  process.exit(1);
}
