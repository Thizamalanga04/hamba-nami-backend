/* The words for a trip: summaries, the step-by-step instructions for Go mode, the labels on the map.
   Pure functions (no screen, no map), so they are unit-tested in tests/web/trip.test.js,
   including the owner rule that no time words ever appear. */

/** @typedef {import('../planner.js').Option} Option */
/** @typedef {import('../planner.js').Leg} Leg */
/** @typedef {import('../geo.js').LngLat} LngLat */
/** @typedef {import('./status.js').Sureness} Sureness */

/**
 * @typedef {object} Step one instruction in Go mode
 * @property {string} icon sprite id
 * @property {string} big the instruction
 * @property {string} sub the detail under it
 * @property {'walk' | 'ride' | 'final' | 'arrive'} kind
 * @property {LngLat} target where the step ends
 * @property {LngLat[]} geom the path of the step
 * @property {string} [off] where to get off (ride steps)
 * @property {string} [line] taxi line id (ride steps)
 * @property {string[]} [lines] every taxi line a rider could get into on this step (ride steps; any of them will do)
 * @property {Sureness} [status] how sure we are of the taxi line (ride steps; Go mode shows it on a badge)
 * @property {boolean} [warned] "Get off soon" was shown (set in Go mode)
 * @property {number} [fixes] good GPS fixes while riding this taxi (Go mode counts them, for the rating after the trip)
 * @property {number} [onLine] how many of them were on the taxi line
 */

/** A place name without the words that make it long ("Taxi Rank", "pick-up", "(Warwick ranks)"). */
export const shortName = (/** @type {string | null | undefined} */ name) =>
  String(name || '')
    .replace(/ \((Warwick ranks)\)$/, '')
    .replace(/ Taxi Rank$/, '')
    .replace(/ pick-up$/, '');

/** "1 change", "2 changes" */
export const plural = (/** @type {number} */ n, /** @type {string} */ word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** "A", "A or B", "A, B or C" (at most three) */
export function orList(/** @type {string[]} */ items) {
  const a = items.filter(Boolean).slice(0, 3);
  return a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} or ${a[a.length - 1]}`;
}

/** @param {Option} o */
export const rides = o => o.legs.filter(l => l.t === 'ride');

/** Where the taxi you take is going, as written on its sign: "Woodlands, Yellowwood Park or Woodhaven". */
export const towardText = (/** @type {Leg} */ leg) => orList((leg.towards || [leg.toward]).map(shortName));

/** The labels of the "Show first" choice. */
export const PREFERENCES = Object.freeze({
  change: 'Fewest changes',
  walk: 'Least walking',
  short: 'Shortest trip',
});

/** One line that sums up a trip, used for the home suggestion and the route list. */
export function summary(/** @type {Option} */ o) {
  if (o.walkOnly) return 'It is close: walk there';
  const r = rides(o);
  const last = r[r.length - 1];
  if (r.length > 1) return `Change on ${r[0].alightRoad || 'the main road'} · toward ${towardText(last)}`;
  return `Toward ${towardText(last)}${last.via && last.via.length ? ' · via ' + last.via.slice(0, 2).join(', ') : ''}`;
}

/** "No changes", "1 change" */
export const changesText = (/** @type {Option} */ o) =>
  o.walkOnly ? 'No taxi' : o.changes ? plural(o.changes, 'change') : 'No changes';

/** The sentence under the big number in the route preview. */
export function viaSentence(/** @type {Option} */ o) {
  if (o.walkOnly) return 'It is close enough to walk.';
  return (
    rides(o)
      .map(
        (l, i) =>
          `${i === 0 ? 'Stand on' : 'Change on'} ${l.boardRoad || 'the main road'}, take a taxi toward ${towardText(l)}`,
      )
      .join('. ') + '.'
  );
}

/**
 * The label of a route's bubble on the map: what makes it different from the others.
 * @param {Option} o
 * @param {(id: string | null | undefined) => string} rankName name of a real rank (hub) by stop id, or ''
 */
export function bubbleLabel(o, rankName) {
  if (o.walkOnly) return 'Walk';
  const r = rides(o);
  if (!o.changes) return `Toward ${shortName(r[r.length - 1].toward)}`;
  // owner rule: a route that changes taxi is named after where you change ("Via <change rank>")
  return `Via ${rankName(r[0].atHubTo) || r[0].alightRoad || 'a change of taxi'}`;
}

/** The first sign of a taxi and how many more there are: "Woodhaven +2" (short enough for a bubble). */
const firstSign = (/** @type {Leg} */ leg) => {
  const signs = leg.towards || [leg.toward];
  return shortName(signs[0]) + (signs.length > 1 ? ` +${signs.length - 1}` : '');
};

/**
 * The bubbles for all route options at once. When two options would read the same (both change taxi on the same
 * road), each gets a second line saying where you get on, so the rider can tell them apart.
 * @param {Option[]} opts
 * @param {(id: string | null | undefined) => string} rankName
 * @returns {Array<{ main: string, detail: string }>}
 */
export function bubbleLabels(opts, rankName) {
  const main = opts.map(o => bubbleLabel(o, rankName));
  /** what else tells an option apart, most useful first */
  const details = (/** @type {Option} */ o) => {
    const r = rides(o);
    if (!r.length) return [];
    const last = r[r.length - 1];
    return [
      r[0].boardRoad ? `from ${r[0].boardRoad}` : '',
      `toward ${firstSign(r[0])}`,
      r.length > 1 ? `then toward ${firstSign(last)}` : '',
      r.length > 1 && last.boardRoad ? `then from ${last.boardRoad}` : '',
    ]; // same order for every option, '' where it does not apply
  };
  return opts.map((o, i) => {
    const twins = opts.map((_, j) => j).filter(j => main[j] === main[i]);
    if (twins.length < 2) return { main: main[i], detail: '' };
    const mine = details(o);
    const theirs = twins.filter(j => j !== i).map(j => details(opts[j]));
    // the first detail that no twin shares at the same position; else the first one
    const k = mine.findIndex((d, n) => d && theirs.every(t => t[n] !== d));
    return { main: main[i], detail: k < 0 ? mine.find(Boolean) || '' : mine[k] };
  });
}

/**
 * The Go-mode steps for a trip.
 * @param {Option} o
 * @param {{ name: string, p: LngLat }} destination
 * @param {object} lookups
 * @param {(id: string | null | undefined) => string} lookups.rankName name of a real rank (hub) by stop id, or ''
 * @param {(p: LngLat) => string} lookups.landmark a named place near the point, or ''
 * @param {(leg: Leg) => Sureness} lookups.statusOf how sure we are of a taxi step (planning.js stepStatus: the least
 *   sure line a rider could get into there)
 * @returns {Step[]}
 */
export function buildSteps(o, destination, { rankName, landmark, statusOf }) {
  /** @type {Step[]} */
  const out = [];
  const legs = o.legs;
  legs.forEach((leg, i) => {
    const prev = legs[i - 1];
    const next = legs[i + 1];
    const geom = leg.geom || [leg.from, leg.to];
    if (leg.t === 'walk') {
      if (!prev && next) {
        const rank = rankName(next.atHubFrom);
        out.push({
          icon: 'walk',
          big: `Walk to ${rank || next.boardRoad || 'the main road'}`,
          sub: rank
            ? `Taxis toward ${towardText(next)} leave here`
            : `Stand where the green dot is. Taxis toward ${towardText(next)} pass here`,
          target: leg.to,
          geom,
          kind: 'walk',
        });
      } else if (prev && next) {
        out.push({
          icon: 'change',
          big: `Cross to ${next.boardRoad || 'the next road'}`,
          sub: `Change taxi. The next one goes toward ${towardText(next)}`,
          target: leg.to,
          geom,
          kind: 'walk',
        });
      } else {
        out.push({
          icon: 'walk',
          big: `Walk to ${shortName(destination.name)}`,
          sub: 'Follow the dashed line',
          target: leg.to,
          geom,
          kind: 'final',
        });
      }
      return;
    }
    const near = landmark(leg.to);
    const off = rankName(leg.atHubTo) || `${leg.alightRoad || 'the road'}${near ? ' near ' + near : ''}`;
    out.push({
      icon: 'taxi',
      big: `Taxi toward ${towardText(leg)}`,
      sub: `Get off at ${off}`,
      off,
      target: leg.to,
      geom,
      kind: 'ride',
      line: leg.line,
      lines: leg.lines && leg.lines.length ? leg.lines : [leg.line],
      status: statusOf(leg),
    });
    if (next && next.t === 'ride') {
      out.push({
        icon: 'change',
        big: `Change taxi on ${next.boardRoad || 'this road'}`,
        sub: `The next one goes toward ${towardText(next)}`,
        target: next.from,
        geom: [leg.to],
        kind: 'walk',
      });
    }
  });
  out.push({
    icon: 'flag',
    big: shortName(destination.name),
    sub: 'You have arrived',
    target: destination.p,
    geom: [destination.p],
    kind: 'arrive',
  });
  return out;
}

/**
 * The trip as a row of icons: walk, taxi, change, taxi, flag. Returns the nodes to draw, in order.
 * A walk between two taxis is shown as the change icon only, to keep the row short.
 * @param {Option} o
 * @returns {Array<{ type: 'walk' | 'taxi' | 'flag', label?: string } | { type: 'link', style: 'ride' | 'walk' | 'change' }>}
 */
export function tripIcons(o) {
  /** @type {ReturnType<typeof tripIcons>} */
  const nodes = [];
  if (o.walkOnly) return [{ type: 'walk' }, { type: 'link', style: 'walk' }, { type: 'flag' }];
  const legs = o.legs;
  legs.forEach((leg, i) => {
    const next = legs[i + 1];
    if (leg.t === 'walk') {
      const betweenRides = i > 0 && legs[i - 1].t === 'ride' && next && next.t === 'ride';
      if (betweenRides) return; // the change icon before it says it all
      nodes.push({ type: 'walk' }, { type: 'link', style: 'walk' });
      return;
    }
    const signs = leg.towards || [leg.toward];
    nodes.push({ type: 'taxi', label: shortName(signs[0]) + (signs.length > 1 ? ` +${signs.length - 1}` : '') });
    const changeNext = next && (next.t === 'ride' || (legs[i + 2] && legs[i + 2].t === 'ride'));
    nodes.push({ type: 'link', style: changeNext ? 'change' : 'ride' });
  });
  nodes.push({ type: 'flag' });
  return nodes;
}

/** Words the app must never show (owner rule since v0.10: routes, not time). Used by the tests. */
export const TIME_WORDS = /\b(mins?|minutes?|hours?|hrs?|arrive by|leave at|fastest|ETA)\b|\b\d{1,2}:\d{2}\b/i;
