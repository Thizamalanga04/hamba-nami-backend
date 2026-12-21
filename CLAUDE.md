# Hamba nami (read this first, every session)

Waze-style navigation for South African minibus-taxi commuters. Start area: Durban south (Yellowwood Park, Montclair, Woodlands, Woodhaven), Clairwood and the CBD.
Ideology: "The user should be able to go where they need to go without having to speak to anyone."
Owner: solo, beginner developer on a MacBook, under 10 hrs/week, budget under R500/month. Explain changes in plain words with an analogy; be evidence-based; prefer the cheapest option that works.

## Layout
- `hamba_nami/` FastAPI + SQLite backend: Dijkstra planner over (stop, line, has_ridden), changes only at transfer points, board on the road (no door-to-door), learning counts (consented, anonymous), ad slot.
- `data/regions/*.json` region packs. `durban-south-demo.json` is PLACEHOLDER data (ranks/routes approximate).
- `scripts/export_web_data.py` runs the planner and writes `web/data.json`; `release.sh` also writes `web/data.js`.
- `web/` the front end: `index.html`, `style.css`, `app.js` (two map back-ends: SVG drawing + Google Maps when `web/config.js` has a key), `basemap.js` (OSM roads, ODbL, keep the credit), `data.js`.
- `tests/` pytest suite. Must stay green.

## Design rules (owner-specified, do not drop)
- Waze-like flow: home card ("Heading to work?"), "Where to?" search, route preview with route bubbles ("Best" tag, "Via <change rank>"), Share route / Go now, Go mode with one big instruction. Own look, no Waze branding or assets.
- Dark map; SA flag colours as accents (flag bar, green route, gold change marker, red destination flag).
- One bright route colour; alternatives fainter grey and tappable. Every rank is a named badge. Walking = thin dashed line with arrow, no distances.
- Routes, not time: never show travel times, minutes, arrival/leave times or "fastest" anywhere in the app (owner decision, v0.10). The planner may use time internally to pick sensible routes.
- Icons before words. No fares or probabilities shown. One small ad banner, ~3 s, only while riding.
- Never store permit holder names or ID numbers. Location data anonymous and consent-based. Never commit `web/config.js` or keys.

## How to ship EVERY change (automatic, no zips)
1. Make the edit in this repo.
2. Run `scripts/release.sh "<one line of what changed>"` (add `minor` for bigger features).
   It tests, rebuilds web data, bumps `VERSION`, updates `CHANGELOG.md`, commits, tags, pushes to GitHub and opens `web/index.html`.
3. If tests fail, fix them before shipping. Never push a red build.
4. Tell the owner the new version number and what to look at.

## Next up
- Owner's permit photos: parse ordered road names, snap routes to OSM roads so lines follow real streets.
- Real rank positions (OSM-tagged ranks labelled "unverified" until confirmed).
- Google Maps key test (restrict by website, budget alert); read Google's ad terms before onboarding advertisers.
- Later: taxi-owner business section, rate limits, POPIA check, isiZulu.
