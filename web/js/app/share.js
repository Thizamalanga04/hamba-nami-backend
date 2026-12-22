/* Share a route as plain text (WhatsApp, SMS…). It says how sure each taxi line is (estimated, confirmed by riders,
   from a taxi permit, or that riders say it may be wrong) and never mentions times. */
import { origin, routeStatus } from './planning.js';
import { S } from './state.js';
import { STATUS } from './status.js';
import { stepsFor } from './views/ride.js';

/** The route as text, numbered steps. */
export function routeText() {
  const o = S.opts[S.sel];
  const O = origin();
  if (!o || !O || !S.to) return '';
  const from = O.kind === 'gps' ? 'my location' : O.name;
  const sure = routeStatus(o);
  const steps = stepsFor(o).map(
    (s, i) => `${i + 1}. ${s.big}: ${s.sub}${s.status ? ` (${STATUS[s.status].words})` : ''}`,
  );
  return `Taxi route from ${from} to ${S.to.name} (Hamba nami${sure ? `, ${STATUS[sure].words}` : ''}):\n${steps.join('\n')}`;
}

export function shareRoute() {
  const text = routeText();
  if (!text) return;
  if (navigator.share) navigator.share({ title: 'Hamba nami route', text }).catch(() => {});
  else window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
}
