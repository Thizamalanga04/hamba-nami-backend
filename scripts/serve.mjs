#!/usr/bin/env node
// Local web server for the app in web/, as close to Cloudflare as a few lines allow:
//   - the same security and cache headers (read from web/_headers, so a page that breaks the
//     Content-Security-Policy breaks here too, not only on the live site)
//   - "/owner" serves owner.html, like Cloudflare's clean URLs
//   - GET /api/lines answers an empty list, like the live site before the owner publishes a route;
//     every other /api/ address answers 404 (the owner page then says publishing only works on the live site)
//   - /config.js, when there is none, is an empty default (the Worker does the same on Cloudflare)
// Usage: node scripts/serve.mjs [--port 8080] [--root web]
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const arg = (name, fallback) => {
  const i = process.argv.indexOf('--' + name);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const here = fileURLToPath(new URL('.', import.meta.url));
const ROOT = resolve(arg('root', join(here, '..', 'web')));
const PORT = Number(arg('port', process.env.PORT || 8080));

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.pbf': 'application/x-protobuf',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
};

const DEFAULT_CONFIG =
  '/* no web/config.js: the app uses its own map tiles */\nself.HAMBA_CONFIG = self.HAMBA_CONFIG || {};\n';

/** Parse Cloudflare's _headers format: a URL pattern line, then indented "Name: value" lines. */
function parseHeaders(text) {
  const rules = [];
  let current = null;
  for (const raw of text.split('\n')) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    if (!/^\s/.test(raw)) {
      const pattern = raw.trim();
      const re = new RegExp('^' + pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$');
      current = { re, headers: [] };
      rules.push(current);
    } else if (current) {
      const at = raw.indexOf(':');
      if (at > 0) current.headers.push([raw.slice(0, at).trim(), raw.slice(at + 1).trim()]);
    }
  }
  return rules;
}

let rules = [];
try {
  rules = parseHeaders(await readFile(join(ROOT, '_headers'), 'utf8'));
} catch {
  /* no _headers file: plain responses */
}

async function findFile(pathname) {
  const clean = normalize(decodeURIComponent(pathname)).replace(/^([/\\])+/, '');
  const full = resolve(ROOT, clean);
  if (full !== ROOT && !full.startsWith(ROOT + sep)) return null; // no escaping the web folder
  const candidates = pathname.endsWith('/') ? [join(full, 'index.html')] : [full, full + '.html'];
  for (const file of candidates) {
    try {
      if ((await stat(file)).isFile()) return file;
    } catch {
      /* try the next one */
    }
  }
  return null;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://localhost');
  const headers = {};
  for (const rule of rules) if (rule.re.test(url.pathname)) for (const [k, v] of rule.headers) headers[k] = v;
  if (url.pathname === '/api/lines' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ lines: [] }));
    return;
  }
  if (url.pathname.startsWith('/api/')) {
    res.writeHead(404, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ error: 'Not found.' }));
    return;
  }
  const file = req.method === 'GET' || req.method === 'HEAD' ? await findFile(url.pathname) : null;
  if (!file && url.pathname === '/config.js') {
    res.writeHead(200, { 'Content-Type': TYPES['.js'], 'Cache-Control': 'no-cache', ...headers });
    res.end(DEFAULT_CONFIG);
    return;
  }
  if (!file) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  const body = await readFile(file);
  res.writeHead(200, {
    'Content-Type': TYPES[extname(file)] || 'application/octet-stream',
    'Content-Length': body.length,
    ...headers,
  });
  res.end(req.method === 'HEAD' ? undefined : body);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Hamba nami: http://127.0.0.1:${PORT}/  (serving ${ROOT})`);
});
