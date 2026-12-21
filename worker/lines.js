/* Checks for what the owner page publishes. Only a taxi line's shape and road names are kept: never permit text,
   holder names, ID numbers or phone numbers (anything that looks like one is cut out of every text field). */
export const AREA = [30.7, -30.2, 31.25, -29.6];          // generous box around Durban south (lon/lat)
const ID = /^[a-z0-9][a-z0-9-]{2,79}$/;
const scrub = (s, max) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\d[\d\s-]{5,}\d/g, '').replace(/\s+/g, ' ').trim().slice(0, max);

export function validateLine(b) {
  if (!b || typeof b !== 'object') return { error: 'Send a route line.' };
  if (!ID.test(b.id || '')) return { error: 'The route needs a short id (letters, numbers and dashes).' };
  const c = b.coords;
  if (!Array.isArray(c) || c.length < 2 || c.length > 20000) return { error: 'The route line must have between 2 and 20000 points.' };
  const coords = [];
  for (const p of c) {
    if (!Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite)) return { error: 'A point of the route is not a number pair.' };
    if (p[0] < AREA[0] || p[0] > AREA[2] || p[1] < AREA[1] || p[1] > AREA[3]) return { error: 'The route goes outside the Hamba nami area.' };
    coords.push([Math.round(p[0] * 1e5) / 1e5, Math.round(p[1] * 1e5) / 1e5]);
  }
  if (!Array.isArray(b.roads) || b.roads.length > 1000) return { error: 'Road names are missing.' };
  const roads = b.roads.map(r => scrub(r, 100));
  if (!Array.isArray(b.names) || b.names.length !== coords.length || !b.names.every(n => Number.isInteger(n) && n >= 0 && n < roads.length))
    return { error: 'Road names do not line up with the route.' };
  const nostop = [];
  for (const r of Array.isArray(b.nostop) ? b.nostop.slice(0, 500) : []) {
    if (!Array.isArray(r) || r.length !== 2 || !r.every(Number.isInteger) || r[0] < 0 || r[1] > coords.length || r[0] >= r[1]) return { error: 'A no-stop stretch is wrong.' };
    nostop.push([r[0], r[1]]);
  }
  const optId = v => (v && ID.test(v) ? v : null);
  const name = scrub(b.name, 100), toward = scrub(b.toward, 100);
  if (!name || !toward) return { error: 'The route needs a name and where it goes.' };
  let length = 0;
  for (let i = 1; i < coords.length; i++) length += Math.hypot((coords[i][0] - coords[i - 1][0]) * 96500, (coords[i][1] - coords[i - 1][1]) * 110540);
  return { line: {
    id: b.id, corridor: optId(b.corridor) || b.id, from: optId(b.from), to: optId(b.to), name, toward,
    via: (Array.isArray(b.via) ? b.via : []).slice(0, 8).map(v => scrub(v, 100)).filter(Boolean),
    status: 'permit', length_m: Math.round(length), coords, names: b.names.slice(), roads, nostop,
    replaces: (Array.isArray(b.replaces) ? b.replaces : []).filter(x => ID.test(x || '')).slice(0, 20),
    permit: { listed: (b.permit && Array.isArray(b.permit.listed) ? b.permit.listed : []).slice(0, 60).map(v => scrub(v, 100)).filter(Boolean),
      published: new Date().toISOString().slice(0, 10) }
  } };
}

/* the owner key: set once in Cloudflare (Settings, Variables and Secrets, OWNER_KEY, type Secret). Compared without leaking timing. */
export async function checkKey(header, secret) {
  if (typeof secret !== 'string' || secret.length < 12) return 'unset';
  const m = /^Bearer (.{1,200})$/.exec(header || ''); if (!m) return false;
  const enc = new TextEncoder(), h = async s => new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)));
  const [a, b] = await Promise.all([h(m[1]), h(secret)]);
  let diff = 0; for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
