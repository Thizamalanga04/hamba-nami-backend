## v0.17.0 - 2026-12-24
- Rate routes after a trip (guests too), routes and asks from anywhere in South Africa, owner Coverage and Prices pages

## v0.16.2 - 2026-12-24
- GitHub's tag step skips old releases it may not label (with a warning) instead of failing; how to add those once

## v0.16.1 - 2026-12-24
- Release tags reach GitHub: CI tags every release once its checks pass, old releases included; release notes no longer repeat the version

## v0.16.0 - 2026-12-24
- v0.16.0: Owner dashboard with a left menu, camera permit scanner and a three-step checklist (permit number, region, taxi association) that publishes or updates the route; stronger privacy for names on permits; the app's own fonts; menu on the left; nothing cut short on small and sideways phones

## v0.15.0 - 2026-12-22
- Accounts with passkeys (no e-mail, phone or password), yellow intro, menu and profile; your trips remembered; riders check and vote on taxi routes (CONFIRMED BY RIDERS / CHECK); owner page: take or upload a permit photo, permit checklist (FROM A TAXI PERMIT), rider reviews and feedback; updates reach phones sooner, Check for updates, What's new and Install on every phone

## v0.14.4 - 2026-12-22
- Deploy gate found from web/ too: Cloudflare's build starts there, which held v0.14.0-v0.14.3 back

## v0.14.3 - 2026-12-22
- wrangler.jsonc back to plain JSON with comments (no trailing commas), as Cloudflare's build service reads it; lint skips wrangler's temporary files

## v0.14.2 - 2026-12-22
- Cloudflare picks its own Node and Wrangler again (a pinned Wrangler needed a newer Node than its build has, which held v0.14 back)

## v0.14.1 - 2026-12-22
- Deploy gate runs on the older Node in Cloudflare's build (v0.14.0 was held back by it); GitHub checks install python-multipart

## v0.14.0 - 2026-12-22
- Rider and owner pages rebuilt as tested modules: rides saved as you go (ends trimmed), clear loading, no-signal and no-route screens, folding panel, keyboard and screen-reader fixes, no layout jump on start, updates never interrupt a trip or an owner's draft, one live copy per permit route, walking squares stamped by map build

## v0.13.0 - 2026-12-21
- Owner page: photograph a taxi permit (read on the phone, personal details removed), check the roads it lists, draw the route along the real roads and publish it to every rider; owner key kept in Cloudflare; walking keeps the lit street band

## v0.12.0 - 2026-12-21
- Walks follow real streets and footpaths: the planner picks where to stand by distance on foot, and the map lights up the streets you walk along (street data in small squares, kept offline)

## v0.11.1 - 2026-12-21
- Live on Cloudflare: compressed map tiles (about half the data), Worker name matches the dashboard, walking steps name the road instead of an estimated pick-up point

## v0.11.0 - 2026-12-21
- New map app: own dark vector map (MapLibre, Overture/OSM data, no API key), GPS location, search any street or place, estimated taxi lines from the road network, Go mode with get-off warning, consented ride recorder, offline, Cloudflare hosting

## v0.10.0 - 2026-12-21
- Routes, not time: remove all travel times, arrival clocks, minutes and Fastest; show taxis, stops and change ranks instead; Leave later becomes Share route (sends the directions); Go mode shows step and stops left

## v0.9.0 - 2026-12-21
- Fix green route ranks, stale trip when start = destination, walk-to-rank wording; add Leave later (+10 min steps), share arrival time, Esc key, remember start point, small-phone Go bar

## v0.8.1 - 2026-12-21
- Waze-style flow (home, search, route preview, Go), dark map with OpenStreetMap roads, works when opened from disk

