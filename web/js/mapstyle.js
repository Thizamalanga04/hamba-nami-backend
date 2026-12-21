/* Hamba nami map look: a dark navigation style over our own vector tiles (web/tiles, built by scripts/build_map.py).
   Not tied to one provider: set HAMBA_CONFIG.MAP_STYLE_URL (in config.js) to any MapLibre style URL
   (OpenFreeMap, MapTiler, Stadia, Protomaps...) and the app uses that instead. */
(function (root) {
  'use strict';
  const C = {
    land: '#161b22', wood: '#15231c', scrub: '#171f1c', sand: '#25231f', green: '#16271e', industrial: '#1b1e24', retail: '#1f1c25',
    school: '#1a1f28', hospital: '#26191c', water: '#0b2236', waterLine: '#0f2d47', rail: '#3d4554',
    highway: '#5f5744', highwayCase: '#191b1e', major: '#475063', majorCase: '#11151a', minor: '#3a4251', street: '#2d3440',
    service: '#262c35', path: '#3a414c', caseDark: '#0f1318', label: '#9aa4b2', halo: '#0f1318', suburb: '#b8c1cd', city: '#d6dce4', building: '#1d232c'
  };
  const z = (pairs, base) => ['interpolate', ['exponential', base || 1.6], ['zoom']].concat(pairs.flat());
  const W = {
    highway: [[9, 1.2], [12, 3], [14, 6], [16, 12], [18, 26]],
    major: [[10, .8], [12, 2.2], [14, 5], [16, 10], [18, 22]],
    minor: [[12, .8], [14, 3.2], [16, 7], [18, 15]],
    street: [[13, .6], [14, 1.8], [16, 5], [18, 12]],
    service: [[14, .5], [16, 2.4], [18, 6]],
    path: [[15, .6], [18, 1.8]]
  };
  const ROADS = [['path', C.path], ['service', C.service], ['street', C.street], ['minor', C.minor], ['major', C.major], ['highway', C.highway]];
  const caseW = k => z(W[k].map(([zz, w]) => [zz, w + (zz >= 14 ? 2 : 1)]));

  function build(base) {
    const tiles = (root.HAMBA_CONFIG && root.HAMBA_CONFIG.TILES_URL) || new URL('tiles/{z}/{x}/{y}.pbf', base).href.replace('%7Bz%7D', '{z}').replace('%7Bx%7D', '{x}').replace('%7By%7D', '{y}');
    const L = [{ id: 'bg', type: 'background', paint: { 'background-color': C.land } },
      { id: 'landcover', type: 'fill', source: 'b', 'source-layer': 'landcover', paint: { 'fill-color': ['match', ['get', 'kind'], 'wood', C.wood, 'sand', C.sand, C.scrub], 'fill-opacity': .9 } },
      { id: 'landuse', type: 'fill', source: 'b', 'source-layer': 'landuse', paint: { 'fill-color': ['match', ['get', 'kind'], 'green', C.green, 'industrial', C.industrial, 'retail', C.retail, 'school', C.school, 'hospital', C.hospital, C.land] } },
      { id: 'water', type: 'fill', source: 'b', 'source-layer': 'water', filter: ['==', ['get', 'line'], 0], paint: { 'fill-color': C.water } },
      { id: 'waterway', type: 'line', source: 'b', 'source-layer': 'water', filter: ['==', ['get', 'line'], 1], paint: { 'line-color': C.waterLine, 'line-width': z([[12, .6], [16, 2.5]]) } },
      { id: 'rail', type: 'line', source: 'b', 'source-layer': 'rail', paint: { 'line-color': C.rail, 'line-width': z([[11, .6], [16, 2]]), 'line-dasharray': [3, 2] } }];
    ROADS.forEach(([k]) => k !== 'path' && L.push({ id: 'case-' + k, type: 'line', source: 'b', 'source-layer': 'roads', filter: ['==', ['get', 'kind'], k],
      layout: { 'line-cap': 'round', 'line-join': 'round', 'line-sort-key': ['get', 'link'] },
      paint: { 'line-color': k === 'highway' ? C.highwayCase : k === 'major' ? C.majorCase : C.caseDark, 'line-width': caseW(k) } }));
    ROADS.forEach(([k, col]) => L.push({ id: 'road-' + k, type: 'line', source: 'b', 'source-layer': 'roads', filter: ['==', ['get', 'kind'], k],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: Object.assign({ 'line-color': col, 'line-width': z(W[k]) }, k === 'path' ? { 'line-dasharray': [2, 1.5] } : {}) }));
    L.push({ id: 'buildings', type: 'fill-extrusion', source: 'b', 'source-layer': 'buildings', minzoom: 15,
      paint: { 'fill-extrusion-color': C.building, 'fill-extrusion-height': ['get', 'h'], 'fill-extrusion-opacity': z([[15, .55], [16.5, .9]], 1) } });
    const txt = (size, font) => ({ 'text-font': [font || 'Noto Sans Regular'], 'text-size': z(size, 1.2) });
    L.push({ id: 'water-label', type: 'symbol', source: 'b', 'source-layer': 'water', filter: ['all', ['!=', ['get', 'name'], ''], ['==', ['get', 'line'], 1]], minzoom: 13,
      layout: Object.assign({ 'text-field': ['get', 'name'], 'symbol-placement': 'line' }, txt([[13, 10], [17, 13]], 'Noto Sans Italic')), paint: { 'text-color': '#4f7aa1', 'text-halo-color': C.halo, 'text-halo-width': 1 } });
    L.push({ id: 'road-label', type: 'symbol', source: 'b', 'source-layer': 'roads', minzoom: 13, filter: ['all', ['!=', ['get', 'name'], ''], ['!=', ['get', 'kind'], 'path']],
      layout: Object.assign({ 'text-field': ['get', 'name'], 'symbol-placement': 'line', 'text-max-angle': 30, 'symbol-spacing': 280, 'text-padding': 4 }, txt([[13, 10], [16, 12], [18, 14]])),
      paint: { 'text-color': C.label, 'text-halo-color': C.halo, 'text-halo-width': 1.4 } });
    L.push({ id: 'road-ref', type: 'symbol', source: 'b', 'source-layer': 'roads', minzoom: 10, filter: ['all', ['!=', ['get', 'ref'], ''], ['==', ['get', 'kind'], 'highway']],
      layout: Object.assign({ 'text-field': ['get', 'ref'], 'symbol-placement': 'line', 'symbol-spacing': 400, 'text-rotation-alignment': 'viewport' }, txt([[10, 10], [16, 12]], 'Noto Sans Medium')),
      paint: { 'text-color': '#e9dcb4', 'text-halo-color': '#3a3428', 'text-halo-width': 3 } });
    L.push({ id: 'poi-dot', type: 'circle', source: 'b', 'source-layer': 'pois', minzoom: 15,
      paint: { 'circle-radius': 3.5, 'circle-color': ['match', ['get', 'kind'], 'rail', '#6aa6ff', 'health', '#ff7a85', 'shop', '#c79bff', 'school', '#e0b45c', 'fuel', '#7fd1c4', '#7d8796'], 'circle-stroke-color': C.halo, 'circle-stroke-width': 1 } });
    L.push({ id: 'poi-label', type: 'symbol', source: 'b', 'source-layer': 'pois', minzoom: 15,
      layout: Object.assign({ 'text-field': ['get', 'name'], 'text-anchor': 'left', 'text-offset': [.7, 0], 'text-max-width': 9, 'text-optional': true }, txt([[15, 10], [18, 12]])),
      paint: { 'text-color': ['match', ['get', 'kind'], 'rail', '#8fbcff', '#8792a2'], 'text-halo-color': C.halo, 'text-halo-width': 1.2 } });
    L.push({ id: 'suburb-label', type: 'symbol', source: 'b', 'source-layer': 'places', filter: ['==', ['get', 'kind'], 'suburb'], minzoom: 12,
      layout: Object.assign({ 'text-field': ['get', 'name'], 'text-transform': 'uppercase', 'text-letter-spacing': .12, 'text-max-width': 8 }, txt([[12, 10], [15, 13]], 'Noto Sans Medium')),
      paint: { 'text-color': C.suburb, 'text-halo-color': C.halo, 'text-halo-width': 1.5, 'text-opacity': z([[12, .75], [16, .55]], 1) } });
    L.push({ id: 'city-label', type: 'symbol', source: 'b', 'source-layer': 'places', filter: ['==', ['get', 'kind'], 'city'], maxzoom: 14,
      layout: Object.assign({ 'text-field': ['get', 'name'] }, txt([[9, 13], [13, 17]], 'Noto Sans Medium')),
      paint: { 'text-color': C.city, 'text-halo-color': C.halo, 'text-halo-width': 1.6 } });
    return {
      version: 8, name: 'Hamba nami night',
      glyphs: new URL('fonts/', base).href + '{fontstack}/{range}.pbf',
      sources: { b: { type: 'vector', tiles: [tiles], minzoom: 9, maxzoom: 15, bounds: [30.84, -30.0, 31.07, -29.82],
        attribution: '<a href="https://overturemaps.org" target="_blank">Overture Maps</a> &copy; <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>' } },
      layers: L
    };
  }
  root.HNMapStyle = { build, colors: C };
})(this);
