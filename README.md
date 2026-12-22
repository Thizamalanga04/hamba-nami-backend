# Hamba nami

**The app:** `web/` is a free-to-host web app (Cloudflare, see `DEPLOY.md`): it finds you, you search where you are going,
and it shows which road to stand on, which taxi to take, where to change and where to get off. Map tiles, search and the
trip planner all run from our own files (Overture Maps / OpenStreetMap data), so there is no map bill and no API key.
Taxi lines are ESTIMATED from the road network until riders' recordings confirm them. Details: `web/README.md`.
The owner page (`web/owner.html`) turns a taxi permit photo into a route on the real roads and publishes it to every
rider (`worker/`, Cloudflare free plan, owner key = `OWNER_KEY` secret). The photo is read on the phone and never uploaded.

Rebuild the map data: `pip install -r requirements-map.txt` (+ tippecanoe), then `python3 scripts/build_map.py`.

## Develop
Once: install Node 22 (https://nodejs.org) and run `npm install` here. Then:
- `npm run serve`: the app at http://127.0.0.1:8080 (the offline helper is off on your own computer; add `?sw` to try it)
- `npm run check`: code rules, layout, type check, unit tests and the offline helper's file list (`npm run stamp` updates it)
- `npm run e2e`: the app in a real browser (first time only: `npx playwright install chromium`)
- `npm run dev`: the Worker and `/api/` too (wrangler; a test `OWNER_KEY=...` goes in `.dev.vars`, never committed)
- `python3 -m pytest -q`: the Python tests

Ship: `scripts/release.sh "what changed"`. It runs every check first, then bumps the version, commits and pushes.
GitHub runs the checks again (`.github/workflows/ci.yml`) and Cloudflare deploys only when its deploy gate
(`scripts/predeploy.mjs`) is green; otherwise the live site keeps the last good version. Undo a release: `DEPLOY.md`.

---

## Backend (FastAPI, demo v0.3)

Answers one question, Waze-style: "I'm here, I want to go there: which road do I stand on, which taxi, where do I change, where do I get off?" Prices are stored but hidden for now.

## Run it
    pip install -r requirements.txt
    python -m pytest -q tests                      # 60 tests
    uvicorn hamba_nami.api:app --reload            # http://127.0.0.1:8000/docs  (interactive docs)

Try: /v1/journeys?from_lat=-29.94&from_lon=30.935&to_stop=cbd-rank

## Layout
    hamba_nami/geo.py      distance maths
    hamba_nami/db.py       SQLite schema (GTFS-shaped: stops, routes, route_stops)
    hamba_nami/loader.py   region packs: validate + load JSON for any SA region
    hamba_nami/engine.py   journey planner (Dijkstra over ranks/stops/routes)
    hamba_nami/api.py      FastAPI endpoints (/v1/...)
    data/regions/*.json    one file per region

## Add a new region (e.g. Soweto, Cape Town, Polokwane)
Copy data/regions/durban-south-demo.json, change region.id/name/bbox, list ranks/stops and routes
with fares, set "data_status": "field-verified" ONLY after association/field confirmation, restart.
Validation refuses swapped lat/lon, unknown stops, negative fares, impossible gaps.

## IMPORTANT
The bundled Durban pack is PLACEHOLDER data (approximate coordinates, invented fares).
Every API response carries data_status + warnings so it can never pass as verified.

## Not built yet (on purpose)
Geocoding of arbitrary addresses, accounts, live positions,
night-time safety rules, user corrections, stop-by-stop fares, taxi hand signals (field is ready).

## Permit photo -> draft route (added v0.2)
    POST /v1/permits/parse         {"text": "...", "region": "<id>"}      -> draft
    POST /v1/permits/parse-image   ?region=<id>  (multipart file "image")  -> OCR (Tesseract) -> draft
Nothing is saved. Personal data (ID numbers, phones, ID lines) is redacted before anything is returned;
the photo is deleted immediately; only a one-way hash of the licence number is kept for de-duplication.
A person confirms with permits.confirm_draft(): stops between ranks and the fare must be supplied
(a permit holds neither). Confirmed routes carry source="operating-licence" and a last_verified date.

## Spreadsheets -> region pack (the "rank amounts" workflow)
Fill data/templates/ranks.csv and routes.csv, then run scripts/csv_to_pack.py (see its header).
Blank GPS or fare cells are refused, so placeholder data cannot slip into a real pack.

## Per-route map
    GET /v1/routes/{region}/{route}/map   -> GeoJSON: that route's line + numbered stops + trust info


## Journey rules (v0.3)
- Board on the nearest ROAD the taxi drives (a point on the route line), never door to door.
  `GET /v1/access/nearest-road?lat&lon` shows it on its own.
- Change taxis only at TRANSFER POINTS (2+ routes meet, or another route has a stop within 400 m).
- `GET /v1/journeys` returns `journeys` (role "primary" + faint "alternative"s) and a ready-made GeoJSON `map`
  with `layer` = primary | alternative and `strength` = strong | faint | dashed.
- Fares are hidden unless `include_fares=true`. No probabilities are ever shown.

## Learning (anonymous, consent only)
    POST /v1/events/journey-chosen   which routes a commuter picked (origin coarsened to ~550 m)
    POST /v1/events/ride-trace       GPS pings of a ride, reduced to ~55 m cells, counted once per ride
`learning.popularity()` feeds a capped (max 10%) ranking nudge once 30+ journeys exist.
`learning.drift_report()` lists busy cells far from a stored route line = "taxis drive here instead".
Limit: with no accounts, fake rides are possible. Add rate limits before relying on the numbers.

## Ad slot
    GET  /v1/ads/next?region=<id>&moment=riding      (null for any other moment)
    POST /v1/ads/{campaign}/impression | click
One "Sponsored" banner, ~3 s, dismissible, max 3 per ride, only while riding. Region/date targeting only,
no personal data. Campaigns are added with ads.add_campaign(); set HAMBA_DEMO_ADS=1 to seed a demo banner.
