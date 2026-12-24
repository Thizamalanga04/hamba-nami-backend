/* Every fixed number the rider app uses, in one place, with what it means.
   Distances are in metres and times in milliseconds. None of them is ever shown to the rider
   (owner rule: routes, not time; walking shows no distances). */

/** @typedef {import('../geo.js').LngLat} LngLat */

/** The area Hamba nami covers: [west, south, east, north]. GPS fixes outside it get an "outside the area" message. */
export const AREA = Object.freeze([30.84, -30.0, 31.07, -29.82]);

/** Where the map opens before we know where the rider is (a known taxi road in Woodlands). */
export const DEFAULT_START = Object.freeze({
  name: 'Kenyon Howden Road, Woodlands',
  p: /** @type {LngLat} */ ([30.9575, -29.9235]),
  kind: 'demo',
});

export const COLOR = Object.freeze({
  route: '#22c98a',
  routeCase: '#06281b',
  alt: '#9aa3b2',
  network: '#3fb28a',
  walkBand: '#5a6579',
  you: '#3b82f6',
  rank: '#e8c35a',
  rankText: '#ecd38a',
  halo: '#0f1318',
});

export const TIMING = Object.freeze({
  /** wait this long for routes the owner published before using the mapped ones */
  publishedMs: 3000,
  /** give up on the street data for walking after this long and draw straight walking lines */
  streetsMs: 8000,
  streetsMidMs: 5000,
  /** show "Finding the way…" only if planning takes longer than this (avoids a flash) */
  planningNoticeMs: 150,
  /** press and hold the map this long to drop a pin */
  longPressMs: 600,
  /** load the place search in the background this long after start */
  searchPreloadMs: 2500,
  /** the one ad: shown this long after sitting down in the taxi, for this long */
  adDelayMs: 6000,
  adShowMs: 3000,
});

export const DISTANCE = Object.freeze({
  /** a finger that moves more than this (px) is panning, not pressing */
  longPressMovePx: 10,
  /** redo "taxis near you" when you have moved this far */
  nearRefresh: 40,
  /** street data is fetched this far around the start and the end of a trip */
  streetsAround: 1600,
  /** warn "Get off soon" this close to the stop */
  getOffSoon: 350,
  /** step forward by itself this close to the end of a step */
  arriveRide: 70,
  arriveWalk: 40,
  arriveFinal: 30,
  /** close to the next point: frame both you and it (ride, walk) */
  frameRide: 800,
  frameWalk: 1600,
  /** look this far along the taxi road to turn the map the way you are going */
  lookAhead: 150,
  /** no "Heading to work?" when you are this close to Work already */
  atPlace: 300,
  /** GPS accuracy halo is never drawn larger than this */
  maxHalo: 400,
});

/** How the map shows a whole trip (camera.js fitTo; mapview.js places the route bubbles for the same view). */
export const CAMERA = Object.freeze({
  /** never closer than this zoom when it frames a trip, however short */
  fitMaxZoom: 16,
});

/** Ride recordings (only with the rider's yes, only the taxi part, kept on the phone until they send it). */
export const RECORDING = Object.freeze({
  /** cut this much off the start and the end, so nobody's home or work shows */
  trimEnds: 200,
  /** ignore GPS fixes less accurate than this */
  maxAccuracy: 60,
  /** skip a fix closer than this to the last one, unless this long has passed */
  minStep: 12,
  minStepMs: 10000,
  /** a recording needs at least this many points to be worth sending */
  minPoints: 15,
  /** an unsent recording is deleted after this many days */
  keepDays: 7,
  /** a problem tapped during the ride is pinned to the nearest kept point of the track, if one is this close */
  reportSnap: 80,
  /** store the ride so far after this many new points, so closing the browser does not lose it */
  saveEvery: 20,
});

/** Rating a route after a trip (views/rate.js): how the phone works out whether the ride kept to the taxi line. */
export const RATING = Object.freeze({
  /** a GPS fix this close to the taxi line's path counts as on the line */
  onLineM: 80,
  /** fixes less accurate than this are not counted */
  maxAccuracy: 60,
  /** with fewer fixes than this during a ride, the phone says nothing about it */
  minFixes: 5,
});
