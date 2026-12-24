// A pretend Hamba nami server for the v0.17 rider tests (rating after a trip, guest passes, sending a taxi route,
// asking for routes). It answers /api/ like the real one does (contract v0.17, worker/*) and remembers what was sent.

/** A signed-in rider as GET /api/me describes one. */
export const RIDER = {
  name: 'Thandi',
  since: '2026-12',
  role: 'rider',
  backup: false,
  votes: 0,
  agreed: 0,
  level: 'new',
};
/** A guest pass as the server describes it. */
export const GUEST = {
  name: 'Guest',
  since: '2026-12',
  role: 'guest',
  backup: false,
  votes: 0,
  agreed: 0,
  level: 'new',
};

/**
 * @param {import('@playwright/test').Page} page
 * @param {{ me?: object | null, fail?: (path: string) => number | null, fares?: Record<string, number>,
 *   offline?: (path: string, method: string, n: number) => boolean, sessionEnds?: boolean }} [options]
 *   me: who is on the phone at start (null: nobody); fail: an HTTP status to answer with for the paths it names;
 *   fares: the confirmed prices GET /api/lines gives (cents by line id); offline: no answer at all for these requests
 *   (n counts the requests to that path and method, from 1); sessionEnds: the session ends on the server right after
 *   the app asked who is signed in at start (a log-in that ran out)
 * @returns {Promise<{ sent: Array<{ method: string, path: string, body: any }>, posted: (path: string) => any[],
 *   me: () => object | null }>}
 */
export async function fakeApi(
  page,
  { me = null, fail = () => null, fares, offline = () => false, sessionEnds = false } = {},
) {
  const sent = [];
  let who = me;
  const counts = new Map();
  /** the ~5 km cells each account asked for ("lng,lat") */
  const asked = new Map();
  await page.route('**/api/**', async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const body = req.postData() ? JSON.parse(req.postData()) : null;
    const json = (status, answer) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(answer) });
    const n = (counts.get(`${req.method()} ${path}`) || 0) + 1;
    counts.set(`${req.method()} ${path}`, n);
    if (offline(path, req.method(), n)) return route.abort('internetdisconnected');
    if (path === '/api/lines') return json(200, fares ? { lines: [], reviews: {}, fares } : { lines: [], reviews: {} });
    if (path === '/api/me' && req.method() === 'GET') {
      const answer = json(200, { me: who });
      if (sessionEnds && n === 1) who = null;
      return answer;
    }
    sent.push({ method: req.method(), path, body });
    const status = fail(path);
    if (status) return json(status, { error: status === 429 ? 'Too many tries. Wait a while and try again.' : 'No.' });
    if (path === '/api/guest') {
      who = who || GUEST;
      return json(200, { me: who });
    }
    if (path === '/api/me' && req.method() === 'DELETE') {
      if (!who) return json(401, { error: 'Sign in first.', signIn: true });
      who = null;
      return json(200, { ok: true });
    }
    if (!who && /^\/api\/(votes|routes|asks)/.test(path)) return json(401, { error: 'Sign in first.', signIn: true });
    if (/^\/api\/votes\/[^/]+$/.test(path) && req.method() === 'DELETE')
      return json(200, { review: { s: 'open', y: 0, n: 0, top: null, wy: 0, wn: 0 } });
    if (path === '/api/votes') return json(200, { review: { s: 'open', y: 1, n: 0, top: null, wy: 1, wn: 0 } });
    if (path === '/api/suggestions') return json(200, { id: 'newway12345', review: { s: 'disputed', y: 1, n: 5 } });
    if (path === '/api/routes') return json(200, { ok: true, id: 'route12345', province: 'GP' });
    if (path === '/api/asks') {
      const mine = asked.get(who) || new Set();
      asked.set(who, mine);
      const key = body.p.join(',');
      const already = mine.has(key);
      mine.add(key);
      return json(200, already ? { ok: true, province: 'GP', already: true } : { ok: true, province: 'GP' });
    }
    return json(404, { error: 'Not found.' });
  });
  return {
    sent,
    posted: p => sent.filter(r => r.method === 'POST' && r.path === p).map(r => r.body),
    me: () => who,
  };
}
