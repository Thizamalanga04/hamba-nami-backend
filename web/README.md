# Hamba nami web app (front end, prototype)

Run locally:  cp config.example.js config.js  (paste your Google Maps key), then  python3 -m http.server 8080  and open http://localhost:8080
Without a key it shows a simple drawing instead of Google Maps.
Refresh the trips from the backend:  python scripts/export_web_data.py data/regions/durban-south-demo.json web/data.json

## Design rules (keep these when you change things)
- One green route. Alternatives are faint with a "Via <rank>" bubble on the line. No travel times anywhere. Tap either to switch.
- Every taxi rank is a named badge on the map. Plain stops are small grey dots.
- Walking = thin dashed line with an arrowhead. No distances are shown.
- Icons first, words second. The whole trip is one row of icons.
- Go mode: one big instruction at a time, step and stops left, and a report button (taxi queue, full, road blocked, no taxis).
- Ads: one small banner, 3 seconds, only in Go mode. Never over the route.

## Where the money and the data come from (build toward this)
1. Ads to commuters while they ride (the banner slot already exists).
2. Commuter reports and ride traces (consented, anonymous) become the first live taxi-queue and route data in the country.
3. Later: rank and taxi-owner tools (routes, prices, daily takings) and sponsored rank listings.
Today the reports are saved on the phone only. Nothing is sent anywhere yet.
