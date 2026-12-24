# Hamba nami (read this first, every session)

Waze-style navigation for South African minibus-taxi commuters. Start area: Durban south (Yellowwood Park, Montclair, Woodlands, Woodhaven), Clairwood and the CBD.
Ideology: "The user should be able to go where they need to go without having to speak to anyone."
Owner: solo, beginner developer on a MacBook, under 10 hrs/week, budget under R500/month. Explain changes in plain words with an analogy; be evidence-based; prefer the cheapest option that works.

## Layout
- `web/` THE APP: static files, no server (live on Cloudflare at https://hamba-nami-backend.fragrant-frog-1e5f.workers.dev, auto-deployed on every push to main; see `DEPLOY.md`, `wrangler.jsonc`). MapLibre GL 5 (vendored) over our own vector tiles `web/tiles/`; `js/planner.js` (trip planner on the phone), `js/walk.js` (walks follow real streets and footpaths; loads only the `data/walk/` squares around a trip, straight lines if they cannot load), `js/search.js` (place search), `js/mapstyle.js` (dark style; any MapLibre style via `web/config.js` MAP_STYLE_URL), `js/app/` (rider app as ES modules: `main.js` starts it, one file per screen in `views/`, `trip.js` = every word the rider sees), `js/shared/` (safe `html` templates, dialog, storage, helpers for both pages), `sw.js` (offline; file list stamped by `npm run stamp`), `_headers`, `type/` (the app's own fonts, OFL licences beside them). `owner.html` + `js/owner/` + `js/permit.js`: the owner dashboard (left menu; Overview, Scan a permit, Published routes, Rider reviews, Feedback, Owner access): the camera (asked for only when the owner taps it) or an uploaded photo -> read on the phone (vendored Tesseract in `vendor/tesseract/`) -> three-step checklist (permit number, region, taxi association; `js/permit-fields.js` reads them from the photo) -> roads in order -> route on `data/roads.json` -> published or updated.
- `worker/index.js` Cloudflare Worker: serves `web/` and only answers `/api/`: published permit routes, rider accounts (passkeys: nickname + public key, no e-mail/phone/password), peer review (votes, rider-suggested ways, feedback) and trip backups, all in one Durable Object (`RouteStore`, instance 'lines'). Owner = `OWNER_KEY` secret set in the Cloudflare dashboard (see `DEPLOY.md`) or the owner's own account once linked. `worker/lines.js` = what a published route may hold (owner-only `GET /api/owner/lines` and `POST /api/owner/permit-match`; a line whose `replaces` names a published line takes it down in the same write); `web/js/shared/community-rules.js` = the community rules both sides use (names, tracks, trips, vote weights, when riders have decided). The rider app merges `/api/lines` (lines + reviews) over `data/network.json` (`P.withPublished`).
- `scripts/build_map.py` downloads Overture Maps data (OSM-based, ODbL: keep the credit) for the Durban south box and writes `web/data/network.json` (ESTIMATED taxi lines: weighted shortest road paths, main roads preferred, one-ways obeyed, no stops on freeways), `web/data/places.json` (search), `web/data/walk/` (walkable streets and footpaths, no freeways, in ~2 km squares, each stamped with its build by `scripts/stamp_walk.py` so a phone mid-update never joins squares from two builds), `web/data/roads.json` (drivable roads with names and one-ways, for the owner page) and `web/tiles/` (needs tippecanoe). `--no-tiles` skips tiles.
- `hamba_nami/` FastAPI + SQLite backend (permit parsing, region packs, API). Not used by the web app today.
- `data/regions/*.json` region packs for the backend. `durban-south-demo.json` is PLACEHOLDER data.
- `tests/` pytest suite + `tests/web/*.test.js` (node --test) + `tests/e2e/` (Playwright, incl. axe accessibility). All must stay green. Local: `npm install` once, `npm run serve`, `npm run check`, `npm run e2e`. CI (`.github/workflows/ci.yml`) runs them on every push; Cloudflare's build runs `scripts/predeploy.mjs` and refuses to deploy a red build. Its build starts in `web/` (the project's root directory on Cloudflare), so the build command in `wrangler.jsonc` must work from `web/` as well as from the repo (that is what held v0.14.0-v0.14.3 back). Node and Wrangler are not pinned: Cloudflare's build uses its own (Node 24 in Dec 2026).
- Code rules: no `innerHTML` outside `js/shared/html.js` (lint enforces), JSDoc types checked by `npm run typecheck`, Prettier formatting.

## Design rules (owner-specified, do not drop)
- Waze-like flow: home card ("Heading to work?"), "Where to?" search, route preview with route bubbles ("Best" tag, "Via <change rank>"), Share route / Go now, Go mode with one big instruction. Own look, no Waze branding or assets.
- Dark map; SA flag colours as accents (flag bar, green route, gold change marker, red destination flag).
- Type (owner decision v0.16, "unique, not AI-looking"): Atkinson Hyperlegible Next for text (made for legibility: I l 1 and O 0 look different) and Archivo wide and heavy for headings, like lettering on a minibus. Self-hosted in `web/type/`: no other fonts and no font hosts. One exception: the words drawn on the map itself (street names, stop labels) use the Noto Sans map glyphs in `web/fonts/`, because the map needs its fonts in a special glyph format. The menu button is top-left; the menu opens from the left (owner decision v0.16).
- Walking: the streets you walk along light up in a grey band under the white dashes (owner approved, v0.12).
- One bright route colour; alternatives fainter grey and tappable. Every rank is a named badge. Walking = thin dashed line with arrow, no distances.
- Routes, not time: never show travel times, minutes, arrival/leave times or "fastest" anywhere in the app (owner decision, v0.10). The planner may use time internally to pick sensible routes.
- Icons before words. No fares or probabilities shown. One small ad banner, ~3 s, only while riding.
- Never store permit holder names or ID numbers. Location data anonymous and consent-based (ride recording asks first, trims start/end 200 m, nothing leaves the phone unless the rider sends it). Never commit `web/config.js` or keys.
- Every taxi line says how sure we are, always: ESTIMATED (from road maps) until riders confirm it by peer review (CONFIRMED BY RIDERS) or the owner publishes it from a checked taxi permit (FROM A TAXI PERMIT). When riders say a line is wrong it shows CHECK ("riders say this may be wrong"). Owner decision v0.15: permit routes count as verified.
- Accounts are optional (guests can do everything except vote and back up trips). Sign-in is a passkey (fingerprint/screen lock): never ask for e-mail, phone numbers, real names or passwords. Everything a rider sent is deleted with "Delete my account".
- Permit routes are published by the owner only (owner page). Taxi associations may get the same right later for their own area (`mayPublish`, role 'association'): not switched on.
- Permit checklist (owner decision v0.16): the owner confirms three steps, permit number, region (province + area) and taxi association, before a route is published or updated. The permit number is never stored: the server keeps only a keyed fingerprint (to recognise the same permit again and update its route) and its last 4 characters, owner-only; riders never see either. The region and the association (an organisation, not a person) are kept with the route.

## How to ship EVERY change (automatic, no zips)
1. Make the edit in this repo.
2. Run `scripts/release.sh "<one line of what changed>"` (add `minor` for bigger features).
   It refreshes the offline list (`npm run stamp`), runs every check (`npm run check`, pytest, and the browser tests when Chromium is installed), bumps `VERSION` (also stamped into `web/sw.js` and `web/version.json`), updates `CHANGELOG.md`, commits, tags and pushes. Cloudflare redeploys from GitHub. Where a computer may not push tags (a cloud session only pushes branches), CI's `tag` job adds every missing release tag once its checks pass.
3. If tests fail, fix them before shipping. Never push a red build.
4. A push is not the same as live. `release.sh` checks the live version at the end; if you ship any other way, run `scripts/check_live.sh 300`. Never say "it's live" unless it printed LIVE OK. If it says BEHIND, that is the next job: find out why before adding more releases.
5. Tell the owner the new version number and what to look at.

The owner's Mac has no Node (checked 2026-12-22), so `release.sh`, `npm run stamp` and the npm checks cannot run there. Changes under `web/`, `worker/` or `scripts/` are made and released in a cloud session, which has Node. Anything meant to go live needs `release.sh` (it bumps the version); without a bump `check_live.sh` can print LIVE OK for a change that never deployed. After merging a branch, pull `main` before checking. Give `release.sh` a 10-minute command timeout (the live check waits up to 5).

## How much to check (match the risk, don't over-test)
- Words, docs, comments, colours: look at the diff (and one screenshot if visible). No test runs of your own.
- One-file logic change: run the tests for that file once (`node --test tests/web/<name>.test.js` or `python3 -m pytest -q tests/<file>`).
- Screens a rider sees: the above, plus `npm run e2e` once and a phone-size screenshot.
- Deploy config, Worker, offline helper, stored data, permits or privacy: check as thoroughly as needed, and confirm live.
- No Node here? Say the npm checks were not run and let GitHub run them.
- `release.sh` already runs everything: don't run the full suite just before it. Don't re-run passing tests.
- Do what was asked. List other worthwhile work at the end; don't do it.

## Fresh eyes before people see it
For anything riders, taxi owners, advertisers or testers will see (screens, wording, pages, documents): once it works, run the `fresh-eyes` agent, giving it the goal and the pass list but not your own opinion of the work. Fix the "must fix" items, then run it once more. Two rounds at most. Finish by saying what is still weak or unchecked.

## Next up
- Peer review is live (v0.15): watch the owner page's "Rider reviews" and "Feedback from riders"; publish ways riders agree on ("Use this way"). Tune the thresholds in `community-rules.js` (REVIEW) once there are real votes.
- Permit routes: try the checklist with real permit photos; add more route numbers (Overture has few `ref`s, e.g. no M-routes). Later: association accounts for their own areas.
- Real rank positions (OSM/Overture ranks are labelled "unverified" until confirmed).
- Later: taxi-owner business section, POPIA check, isiZulu, read ad terms before onboarding advertisers.
