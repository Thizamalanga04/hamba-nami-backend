# Hamba nami web app

A static web app (no server): open it, it finds you, you search where you're going, it shows which road to stand on,
which taxi to take, where to change and where to get off. Routes, not time: no minutes or clocks anywhere.

Run locally: `npm install` once, then `npm run serve` and open http://localhost:8080 (it answers `/api/lines` and
`/config.js` the way the live site does). Before shipping: `npm run check` (lint, format, types, unit tests) and
`npm run e2e` (real browser). After editing files in `web/`, `npm run stamp` refreshes the offline list in `sw.js`
(`scripts/release.sh` does it for you).
Put it online: see `DEPLOY.md` (Cloudflare, free).

## Files
- `index.html`, `style.css`, `base.css`: the screens (home, search, choose on map, trip preview, Go mode). `base.css` holds
  the colours, sizes and buttons shared with the owner page.
- `js/app/`: the rider app, plain ES modules (no build step). `main.js` starts it; `state.js` is everything the app knows;
  `render.js` redraws once per frame; `nav.js` moves between screens with the phone's Back button; `views/` has one file
  per screen (`home`, `search`, `pick`, `preview`, `ride`); `mapview.js` and `camera.js` draw and frame the map; `trip.js`
  turns a planned trip into the words and icons the rider sees (tested against the owner rules); `recorder.js` is the ride
  recorder; `planning.js`, `gps.js`, `actions.js`, `about.js`, `share.js`, `config.js` do what their names say.
- `js/shared/`: small helpers both pages use. `html.js` builds HTML safely (every value is escaped; nothing else may set
  `innerHTML`, lint checks it), `dialog.js`, `toast.js`, `announce.js` (screen-reader messages), `storage.js` (checked
  localStorage), `fetch.js` (timeouts), `errors.js` (the last errors, kept on the phone for a problem report),
  `sw-client.js` (update prompt), `mapkit.js`, `dom.js`.
- `js/planner.js`: the trip planner. Runs on the phone over `data/network.json` (taxi lines). Tested by `tests/web/`.
- `js/walk.js`: walking along real streets and footpaths (`data/walk/`, ~2 km squares fetched only around a trip and kept offline). The planner uses it to pick where to stand by distance on foot, and the map draws each walk along the streets.
- `owner.html`, `owner.css`, `js/owner/`, `js/permit.js`: the owner page. A permit photo is read on the phone (`vendor/tesseract/`, loaded only there),
  ID/phone numbers and names are removed, the listed roads are found in order and drawn along `data/roads.json`, then published
  to `/api/lines` with the owner key (see `DEPLOY.md`). The app merges published routes over `data/network.json`.
- `js/search.js`: place search over `data/places.json` (suburbs, ranks, streets, stations, places). No key, works offline.
- `js/mapstyle.js`: our dark map style for the tiles in `tiles/`. Any MapLibre style can replace it via `config.js` (see `config.example.js`).
- `vendor/`: MapLibre GL JS 5 (BSD licence). `fonts/`: Noto Sans (OFL).
- `sw.js`: offline copy; its file list is stamped by `npm run stamp`. `_headers`: Cloudflare security and cache headers. `manifest.webmanifest`, `icons/`: install to home screen.
- `data/`, `tiles/`: made by `python3 scripts/build_map.py` (needs internet, pyarrow, shapely and tippecanoe).

## Where the taxi routes come from (be honest about it)
Minibus taxi routes in Durban are not published and are not in OpenStreetMap. `scripts/build_map.py` estimates them the
way ride-hailing apps route cars: it builds the road network from Overture Maps (OpenStreetMap-based) data, prefers main
roads, obeys one-way rules, never lets you get on or off on a freeway, and finds the best road path from each pick-up area
(Montclair, Woodlands, Yellowwood Park, Woodhaven) to the hubs (Durban CBD Warwick ranks, Chatsworth Centre rank).
Every line is labelled ESTIMATED. Riders' recorded rides (consented GPX files) are how lines become confirmed.

## Design rules (keep these when you change things)
- One green route. Alternatives are faint grey and tappable, each with a bubble. No travel times anywhere.
- Every taxi rank is a named badge on the map (gold ring). Pick-up areas are grey and marked "estimated".
- Walking = thin dashed white line with arrows. No distances are shown.
- Icons first, words second. The whole trip is one row of icons.
- Go mode: one big instruction at a time, a "Get off soon" warning, a report button, and one 3-second ad only once seated
  in the taxi. Ads come from `data/ads.json`; an empty list means no ad.
- Location stays on the phone. Ride recording only after a yes, and only sent if the rider sends it. About has "Delete my
  data on this phone".
- Works for everyone: big tap targets, keyboard and screen readers (axe WCAG 2.2 AA is checked in `tests/e2e/a11y.spec.js`).
