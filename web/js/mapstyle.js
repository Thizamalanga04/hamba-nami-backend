/* Hamba nami map look: a dark navigation style over our own vector tiles (web/tiles, built by scripts/build_map.py).
   Not tied to one provider: set HAMBA_CONFIG.MAP_STYLE_URL (in config.js) to any MapLibre style URL
   (OpenFreeMap, MapTiler, Stadia, Protomaps...) and the app uses that instead of this file. */

/** The map's colours (dark, so the bright route and the SA flag accents stand out). */
export const colors = {
  land: '#161b22',
  wood: '#15231c',
  scrub: '#171f1c',
  sand: '#25231f',
  green: '#16271e',
  industrial: '#1b1e24',
  retail: '#1f1c25',
  school: '#1a1f28',
  hospital: '#26191c',
  water: '#0b2236',
  waterLine: '#0f2d47',
  rail: '#3d4554',
  highway: '#5f5744',
  highwayCase: '#191b1e',
  major: '#475063',
  majorCase: '#11151a',
  minor: '#3a4251',
  street: '#2d3440',
  service: '#262c35',
  path: '#3a414c',
  caseDark: '#0f1318',
  label: '#9aa4b2',
  halo: '#0f1318',
  suburb: '#b8c1cd',
  city: '#d6dce4',
  building: '#1d232c',
};
const C = colors;

const ATTRIBUTION =
  '<a href="https://overturemaps.org" target="_blank">Overture Maps</a> &copy; ' +
  '<a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>';

/**
 * A value that changes with the zoom level: pairs of [zoom, value], smoothly in between.
 * @param {number[][]} pairs
 * @param {number} [base] how fast it grows between pairs (1 = evenly)
 * @returns {any} a MapLibre expression
 */
const byZoom = (pairs, base) => ['interpolate', ['exponential', base || 1.6], ['zoom'], ...pairs.flat()];

/** Road widths in pixels at each zoom level, by kind of road. */
const WIDTH = {
  highway: [
    [9, 1.2],
    [12, 3],
    [14, 6],
    [16, 12],
    [18, 26],
  ],
  major: [
    [10, 0.8],
    [12, 2.2],
    [14, 5],
    [16, 10],
    [18, 22],
  ],
  minor: [
    [12, 0.8],
    [14, 3.2],
    [16, 7],
    [18, 15],
  ],
  street: [
    [13, 0.6],
    [14, 1.8],
    [16, 5],
    [18, 12],
  ],
  service: [
    [14, 0.5],
    [16, 2.4],
    [18, 6],
  ],
  path: [
    [15, 0.6],
    [18, 1.8],
  ],
};
/** Kinds of road, drawn in this order (the most important last, on top). */
const ROADS = [
  ['path', C.path],
  ['service', C.service],
  ['street', C.street],
  ['minor', C.minor],
  ['major', C.major],
  ['highway', C.highway],
];
/** The darker edge under a road is a little wider than the road. @param {string} kind */
const caseWidth = kind => byZoom(WIDTH[kind].map(([zoom, w]) => [zoom, w + (zoom >= 14 ? 2 : 1)]));

/**
 * Text size and font for labels.
 * @param {number[][]} size [zoom, pixels] pairs
 * @param {string} [font]
 */
const textStyle = (size, font) => ({ 'text-font': [font || 'Noto Sans Regular'], 'text-size': byZoom(size, 1.2) });

/**
 * The address of our vector tiles: cfg.TILES_URL when set, else tiles/ next to the page.
 * @param {string} base the page's folder URL
 * @param {string} [tilesUrl]
 */
function tilesAddress(base, tilesUrl) {
  if (tilesUrl) return tilesUrl;
  // new URL() turns { and } into %7B and %7D; MapLibre needs them as they are
  return new URL('tiles/{z}/{x}/{y}.pbf', base).href
    .replace('%7Bz%7D', '{z}')
    .replace('%7Bx%7D', '{x}')
    .replace('%7By%7D', '{y}');
}

/** Land, water and rail: the bottom layers. */
function groundLayers() {
  return [
    { id: 'bg', type: 'background', paint: { 'background-color': C.land } },
    {
      id: 'landcover',
      type: 'fill',
      source: 'b',
      'source-layer': 'landcover',
      paint: {
        'fill-color': ['match', ['get', 'kind'], 'wood', C.wood, 'sand', C.sand, C.scrub],
        'fill-opacity': 0.9,
      },
    },
    {
      id: 'landuse',
      type: 'fill',
      source: 'b',
      'source-layer': 'landuse',
      paint: {
        'fill-color': [
          'match',
          ['get', 'kind'],
          'green',
          C.green,
          'industrial',
          C.industrial,
          'retail',
          C.retail,
          'school',
          C.school,
          'hospital',
          C.hospital,
          C.land,
        ],
      },
    },
    {
      id: 'water',
      type: 'fill',
      source: 'b',
      'source-layer': 'water',
      filter: ['==', ['get', 'line'], 0],
      paint: { 'fill-color': C.water },
    },
    {
      id: 'waterway',
      type: 'line',
      source: 'b',
      'source-layer': 'water',
      filter: ['==', ['get', 'line'], 1],
      paint: {
        'line-color': C.waterLine,
        'line-width': byZoom([
          [12, 0.6],
          [16, 2.5],
        ]),
      },
    },
    {
      id: 'rail',
      type: 'line',
      source: 'b',
      'source-layer': 'rail',
      paint: {
        'line-color': C.rail,
        'line-width': byZoom([
          [11, 0.6],
          [16, 2],
        ]),
        'line-dasharray': [3, 2],
      },
    },
  ];
}

/** Roads: first every dark edge (paths have none), then the roads themselves on top, so junctions join cleanly. */
function roadLayers() {
  const edges = ROADS.filter(([kind]) => kind !== 'path').map(([kind]) => ({
    id: 'case-' + kind,
    type: 'line',
    source: 'b',
    'source-layer': 'roads',
    filter: ['==', ['get', 'kind'], kind],
    layout: { 'line-cap': 'round', 'line-join': 'round', 'line-sort-key': ['get', 'link'] },
    paint: {
      'line-color': kind === 'highway' ? C.highwayCase : kind === 'major' ? C.majorCase : C.caseDark,
      'line-width': caseWidth(kind),
    },
  }));
  const roads = ROADS.map(([kind, color]) => ({
    id: 'road-' + kind,
    type: 'line',
    source: 'b',
    'source-layer': 'roads',
    filter: ['==', ['get', 'kind'], kind],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': color,
      'line-width': byZoom(WIDTH[kind]),
      ...(kind === 'path' ? { 'line-dasharray': [2, 1.5] } : {}),
    },
  }));
  return [...edges, ...roads];
}

function buildingLayer() {
  return {
    id: 'buildings',
    type: 'fill-extrusion',
    source: 'b',
    'source-layer': 'buildings',
    minzoom: 15,
    paint: {
      'fill-extrusion-color': C.building,
      'fill-extrusion-height': ['get', 'h'],
      'fill-extrusion-opacity': byZoom(
        [
          [15, 0.55],
          [16.5, 0.9],
        ],
        1,
      ),
    },
  };
}

/** Names on the map: rivers, roads, route numbers, places, suburbs and the city. */
function labelLayers() {
  return [
    {
      id: 'water-label',
      type: 'symbol',
      source: 'b',
      'source-layer': 'water',
      filter: ['all', ['!=', ['get', 'name'], ''], ['==', ['get', 'line'], 1]],
      minzoom: 13,
      layout: {
        'text-field': ['get', 'name'],
        'symbol-placement': 'line',
        ...textStyle(
          [
            [13, 10],
            [17, 13],
          ],
          'Noto Sans Italic',
        ),
      },
      paint: { 'text-color': '#4f7aa1', 'text-halo-color': C.halo, 'text-halo-width': 1 },
    },
    {
      id: 'road-label',
      type: 'symbol',
      source: 'b',
      'source-layer': 'roads',
      minzoom: 13,
      filter: ['all', ['!=', ['get', 'name'], ''], ['!=', ['get', 'kind'], 'path']],
      layout: {
        'text-field': ['get', 'name'],
        'symbol-placement': 'line',
        'text-max-angle': 30,
        'symbol-spacing': 280,
        'text-padding': 4,
        ...textStyle([
          [13, 10],
          [16, 12],
          [18, 14],
        ]),
      },
      paint: { 'text-color': C.label, 'text-halo-color': C.halo, 'text-halo-width': 1.4 },
    },
    {
      id: 'road-ref',
      type: 'symbol',
      source: 'b',
      'source-layer': 'roads',
      minzoom: 10,
      filter: ['all', ['!=', ['get', 'ref'], ''], ['==', ['get', 'kind'], 'highway']],
      layout: {
        'text-field': ['get', 'ref'],
        'symbol-placement': 'line',
        'symbol-spacing': 400,
        'text-rotation-alignment': 'viewport',
        ...textStyle(
          [
            [10, 10],
            [16, 12],
          ],
          'Noto Sans Medium',
        ),
      },
      paint: { 'text-color': '#e9dcb4', 'text-halo-color': '#3a3428', 'text-halo-width': 3 },
    },
    {
      id: 'poi-dot',
      type: 'circle',
      source: 'b',
      'source-layer': 'pois',
      minzoom: 15,
      paint: {
        'circle-radius': 3.5,
        'circle-color': [
          'match',
          ['get', 'kind'],
          'rail',
          '#6aa6ff',
          'health',
          '#ff7a85',
          'shop',
          '#c79bff',
          'school',
          '#e0b45c',
          'fuel',
          '#7fd1c4',
          '#7d8796',
        ],
        'circle-stroke-color': C.halo,
        'circle-stroke-width': 1,
      },
    },
    {
      id: 'poi-label',
      type: 'symbol',
      source: 'b',
      'source-layer': 'pois',
      minzoom: 15,
      layout: {
        'text-field': ['get', 'name'],
        'text-anchor': 'left',
        'text-offset': [0.7, 0],
        'text-max-width': 9,
        'text-optional': true,
        ...textStyle([
          [15, 10],
          [18, 12],
        ]),
      },
      paint: {
        'text-color': ['match', ['get', 'kind'], 'rail', '#8fbcff', '#8792a2'],
        'text-halo-color': C.halo,
        'text-halo-width': 1.2,
      },
    },
    {
      id: 'suburb-label',
      type: 'symbol',
      source: 'b',
      'source-layer': 'places',
      filter: ['==', ['get', 'kind'], 'suburb'],
      minzoom: 12,
      layout: {
        'text-field': ['get', 'name'],
        'text-transform': 'uppercase',
        'text-letter-spacing': 0.12,
        'text-max-width': 8,
        ...textStyle(
          [
            [12, 10],
            [15, 13],
          ],
          'Noto Sans Medium',
        ),
      },
      paint: {
        'text-color': C.suburb,
        'text-halo-color': C.halo,
        'text-halo-width': 1.5,
        'text-opacity': byZoom(
          [
            [12, 0.75],
            [16, 0.55],
          ],
          1,
        ),
      },
    },
    {
      id: 'city-label',
      type: 'symbol',
      source: 'b',
      'source-layer': 'places',
      filter: ['==', ['get', 'kind'], 'city'],
      maxzoom: 14,
      layout: {
        'text-field': ['get', 'name'],
        ...textStyle(
          [
            [9, 13],
            [13, 17],
          ],
          'Noto Sans Medium',
        ),
      },
      paint: { 'text-color': C.city, 'text-halo-color': C.halo, 'text-halo-width': 1.6 },
    },
  ];
}

/**
 * The MapLibre style for our own tiles.
 * @param {string} base the page's folder URL (tiles/ and fonts/ are found next to it)
 * @param {{TILES_URL?: string}} [cfg] settings from web/config.js; TILES_URL serves the tiles from somewhere else
 * @returns {import('maplibre-gl').StyleSpecification}
 */
export function build(base, cfg = {}) {
  /** @type {any[]} */
  const layers = [...groundLayers(), ...roadLayers(), buildingLayer(), ...labelLayers()];
  return {
    version: 8,
    name: 'Hamba nami night',
    glyphs: new URL('fonts/', base).href + '{fontstack}/{range}.pbf',
    sources: {
      b: {
        type: 'vector',
        tiles: [tilesAddress(base, cfg.TILES_URL)],
        minzoom: 9,
        maxzoom: 15,
        bounds: [30.84, -30.0, 31.07, -29.82], // our own tiles only cover this box (west, south, east, north)
        attribution: ATTRIBUTION,
      },
    },
    layers,
  };
}
