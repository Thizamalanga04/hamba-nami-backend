/* Optional settings. Copy this file to config.js (config.js is never committed) and uncomment what you need.
   With no config.js the app uses its own map tiles in web/tiles (free, no key, no account).

   A map on another site also needs one change in web/_headers: the site's security rules (Content-Security-Policy)
   only let the app talk to its own site. Add the map's site to connect-src and img-src there, for example
     connect-src 'self' https://example-map-provider.com; img-src 'self' data: blob: https://example-map-provider.com
   Without that change the browser blocks the map, and the app shows its own map instead (with a note in the console). */
window.HAMBA_CONFIG = {
  // Use any MapLibre-compatible map style instead of our own tiles, e.g. a dark style from a map provider
  // (and add the provider's site, and any other site its style loads from, to web/_headers as explained above):
  // MAP_STYLE_URL: 'https://example-map-provider.com/styles/dark/style.json?key=YOUR_KEY',
  // Serve our own tiles from somewhere else (e.g. Cloudflare R2) instead of web/tiles
  // (and add that site to web/_headers as explained above):
  // TILES_URL: 'https://tiles.example.com/{z}/{x}/{y}.pbf',
};
