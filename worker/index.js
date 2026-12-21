/* Hamba nami on Cloudflare (free plan). Files in web/ are served as they are; this script only answers /api/:
     GET    /api/lines        everyone: the routes the owner published from taxi permits
     GET    /api/owner        owner: check the owner key
     POST   /api/lines        owner: publish or update one route line
     DELETE /api/lines/<id>   owner: take a route down (the estimated one comes back)
   Published lines live in one small Durable Object (built-in storage, nothing to set up). The owner key is the
   OWNER_KEY secret; until it is set, publishing is switched off. */
import { DurableObject } from 'cloudflare:workers';
import { validateLine, checkKey } from './lines.js';

export class RouteStore extends DurableObject {
  async list() { return [...(await this.ctx.storage.list({ prefix: 'line:' })).values()]; }
  async put(line) {
    const n = (await this.ctx.storage.list({ prefix: 'line:' })).size;
    if (n >= 200 && !(await this.ctx.storage.get('line:' + line.id))) return false;
    await this.ctx.storage.put('line:' + line.id, line); return true;
  }
  async remove(id) { return this.ctx.storage.delete('line:' + id); }
  // after 20 wrong keys in an hour, owner actions pause for the rest of that hour
  async locked() { const w = await this.ctx.storage.get('fails'); return !!w && Date.now() - w.t < 3600e3 && w.n >= 20; }
  async failed() {
    const now = Date.now(); let w = await this.ctx.storage.get('fails');
    if (!w || now - w.t > 3600e3) w = { t: now, n: 0 };
    w.n++; await this.ctx.storage.put('fails', w);
  }
}

const json = (body, status, extra) => new Response(JSON.stringify(body), { status: status || 200, headers: Object.assign({
  'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' }, extra || {}) });

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);
    const store = env.STORE.get(env.STORE.idFromName('lines'));
    if (url.pathname === '/api/lines' && req.method === 'GET') return json({ lines: await store.list() }, 200, { 'Cache-Control': 'no-cache' });

    // owner only from here on
    if (!['GET', 'POST', 'DELETE'].includes(req.method)) return json({ error: 'Not allowed.' }, 405);
    if (await store.locked()) return json({ error: 'Too many wrong owner keys. Try again in an hour.' }, 429);
    const ok = await checkKey(req.headers.get('Authorization'), env.OWNER_KEY);
    if (ok === 'unset') return json({ error: 'Publishing is not switched on yet: add the OWNER_KEY secret (12 or more characters) in Cloudflare.' }, 503);
    if (!ok) { if (req.headers.get('Authorization')) await store.failed(); return json({ error: 'That owner key is not right.' }, 401); }

    if (url.pathname === '/api/owner' && req.method === 'GET') return json({ ok: true });
    if (url.pathname === '/api/lines' && req.method === 'POST') {
      const text = await req.text();
      if (text.length > 3e6) return json({ error: 'That route is too big.' }, 413);
      let body; try { body = JSON.parse(text); } catch (e) { return json({ error: 'That is not a route line.' }, 400); }
      const v = validateLine(body);
      if (v.error) return json({ error: v.error }, 400);
      if (!(await store.put(v.line))) return json({ error: 'There are already 200 published routes. Take some down first.' }, 409);
      return json({ ok: true, id: v.line.id, length_m: v.line.length_m });
    }
    const m = /^\/api\/lines\/([a-z0-9][a-z0-9-]{2,79})$/.exec(url.pathname);
    if (m && req.method === 'DELETE') { await store.remove(m[1]); return json({ ok: true }); }
    return json({ error: 'Not found.' }, 404);
  }
};
