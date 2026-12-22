// Types for the globals the app reads. Used only by the type check (npm run typecheck); never served.
import type * as MapLibre from 'maplibre-gl';

declare global {
  /** MapLibre GL, loaded as a classic script from web/vendor/maplibre-gl.js before the app modules. */
  const maplibregl: typeof MapLibre;

  interface HambaConfig {
    /** Any MapLibre style URL to use instead of our own tiles. */
    MAP_STYLE_URL?: string;
    /** Serve our own vector tiles from somewhere else, e.g. https://tiles.example.com/{z}/{x}/{y}.pbf */
    TILES_URL?: string;
  }

  interface Window {
    /** Optional settings from web/config.js (never committed). */
    HAMBA_CONFIG?: HambaConfig;
    /** Tesseract.js, loaded on demand by the owner page only. */
    Tesseract?: any;
  }
}

export {};
