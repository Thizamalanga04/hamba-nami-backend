# Hamba nami web app

A static web app (no server): open it, it finds you, you search where you're going, it shows which road to stand on,
which taxi to take, where to change and where to get off. Routes, not time: no minutes or clocks anywhere.

Run locally:  `python3 -m http.server 8080 -d web`  and open http://localhost:8080
Put it online: see `DEPLOY.md` (Cloudflare, free).

## Files
- `index.html`, `style.css`: the screens (home, search, choose on map, trip preview, Go mode).
- `js/app.js`: wires the screens, map, GPS, Go mode, ride recorder, reports, ad slot.
- `js/planner.js`: the trip planner. Runs on the phone over `data/network.json` (taxi lines). Tested by `tests/web/`.
- `js/walk.js`: walking along real streets and footpaths (`data/walk/`, ~2 km squares fetched only around a trip and kept offline). The planner uses it to pick where to stand by distance on foot, and the map draws each walk along the streets.
- `owner.html`, `owner.css`, `js/owner.js`, `js/permit.js`: the owner page. A permit photo is read on the phone (`vendor/tesseract/`, loaded only there),
  ID/phone numbers and names are removed, the listed roads are found in order and drawn along `data/roads.json`, then published
  to `/api/lines` with the owner key (see `DEPLOY.md`). The app merges published routes over `data/network.json`.
- `js/search.js`: place search over `data/places.json` (suburbs, ranks, streets, stations, places). No key, works offline.
- `js/mapstyle.js`: our dark map style for the tiles in `tiles/`. Any MapLibre style can replace it via `config.js` (see `config.example.js`).
- `vendor/`: MapLibre GL JS 5 (BSD licence). `fonts/`: Noto Sans (OFL).
- `sw.js`: offline copy. `_headers`: Cloudflare security and cache headers. `manifest.webmanifest`, `icons/`: install to home screen.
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
- Go mode: one big instruction at a time, a "Get off soon" warning, a report button, and one 3-second ad only once seated in the taxi.
- Location stays on the phone. Ride recording only after a yes, and only sent if the rider sends it.
