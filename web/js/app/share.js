/* Share a route as plain text (WhatsApp, SMS…). It says the route is an estimate and never mentions times. */
import { origin } from './planning.js';
import { S } from './state.js';
import { stepsFor } from './views/ride.js';

/** The route as text, numbered steps. */
export function routeText() {
  const o = S.opts[S.sel];
  const O = origin();
  if (!o || !O || !S.to) return '';
  const from = O.kind === 'gps' ? 'my location' : O.name;
  const steps = stepsFor(o).map((s, i) => `${i + 1}. ${s.big}: ${s.sub}`);
  return `Taxi route from ${from} to ${S.to.name} (Hamba nami, estimated):\n${steps.join('\n')}`;
}

export function shareRoute() {
  const text = routeText();
  if (!text) return;
  if (navigator.share) navigator.share({ title: 'Hamba nami route', text }).catch(() => {});
  else window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
}
