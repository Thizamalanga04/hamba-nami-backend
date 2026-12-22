# Put Hamba nami online (Cloudflare, free)

**Live now:** https://hamba-nami-backend.fragrant-frog-1e5f.workers.dev (Cloudflare Workers, connected to this GitHub repo:
every push to `main` goes live in about a minute). The setup below is already done; it is here in case you need to redo it.

Think of Cloudflare as a free shop window: you give it the `web/` folder once, and every time you push to GitHub
it puts the new version in the window by itself. No server to run and no monthly bill: the whole app is plain
files (the trip planner and search run on the phone).

## One-time setup (about 10 minutes)
1. Make a free account at https://dash.cloudflare.com (email + password; no card needed).
2. Go to **Workers & Pages** and click **Create**.
3. Choose **Import a repository** and connect GitHub. Pick `Thizamalanga04/hamba-nami-backend`.
4. Settings (Cloudflare reads `wrangler.jsonc` from the repo, so most are filled in):
   - Project name: `hamba-nami-backend` (must match `name` in `wrangler.jsonc`)
   - Build command: leave empty (`wrangler.jsonc` runs the deploy gate itself, see below)
   - Deploy command: `npx wrangler deploy`
   - Root directory: this project's build starts in `web/`. The build command in `wrangler.jsonc` works from there and
     from the repo folder; any new build step has to as well (v0.14.0 to v0.14.3 were held back because the deploy
     gate was looked for in `web/scripts/`).
   - Node and Wrangler are left to Cloudflare (no `.nvmrc`, no `wrangler` in `package.json`): its build uses its own.
   - Root directory: `/`
5. Click **Deploy**. You get a link like `https://hamba-nami.<your-name>.workers.dev`. Send that link to testers.

From then on, `scripts/release.sh "what changed"` pushes to GitHub and Cloudflare updates the site in about a minute.
(The dashboard's button names change now and then; if one is missing, look for "Workers & Pages" > "Create" > "Git".)

Alternative if you prefer Cloudflare Pages: Workers & Pages > Create > Pages > Connect to Git, framework "None",
build command empty, build output directory `web`.

## Switch on route publishing (owner page, one time, 2 minutes)
The owner page (`/owner.html`, linked at the bottom of **About** in the app) turns a taxi permit into a route on the
real roads and publishes it for every rider. Publishing needs a password only you know, the **owner key**.
Think of it as the key to the notice board: anyone can read the board, only the key holder can pin things on it.
1. In Cloudflare open **Workers & Pages** > `hamba-nami-backend` > **Settings** > **Variables and Secrets** > **Add**.
2. Type: **Secret**. Variable name: `OWNER_KEY`. Value: a **long random passphrase**, for example 6 random words
   (`otter-candle-grape-mosaic-tundra-lilac`) or 24 random characters from a password manager. Not a sentence, a
   name, a date or anything about you or the app: guessers try those first. Click **Deploy** (or **Save**).
3. Open the app's owner page on your phone, type the same key in step 1 and tap **Check**. It should say "Key OK".
Until the key is set, publishing is switched off (the page says so). The key never goes in this repo.

Guessing the key is slowed down twice, like a shop alarm with one counter per door and one for the whole building:
- After 20 wrong keys in an hour from one connection, owner actions pause for that connection for the rest of the
  hour. (On the newer kind of internet address, IPv6, a phone or home gets a whole block of addresses; the block
  counts as one connection, so switching addresses inside it does not help a guesser.)
- After 100 wrong keys in an hour from all connections together, owner actions pause for an hour for every phone
  that has not used the right key before. So even someone with thousands of addresses gets at most 100 guesses an
  hour, which is why a long random passphrase (step 2) cannot be guessed.
- Your own phone keeps working during that second pause: once it has used the right key, it carries a signed note
  (a cookie that holds only a date, valid for 90 days and renewed each time you use the key). The note is not the
  key: every action still needs the key. If the page says owner actions are paused for an hour, use a phone you
  have used the key on before, or wait an hour. Changing `OWNER_KEY` cancels every note.
The counters only keep a scrambled fingerprint of the connection (made with a secret from your key), never the
internet address itself.

Published routes are kept in Cloudflare (a Durable Object, free plan: 100 000 requests a day); **Download a copy** on
the owner page saves a backup.

What goes where: the permit photo is read on your phone (Tesseract) and never uploaded. ID numbers, phone numbers and
holder names are removed from the text before anything else. Only the finished route line (road names and the shape
of the route) is published. Riders still see it marked ESTIMATED until ride recordings confirm it.

## Why it costs R0
- Cloudflare's free plan serves static files without a request limit. The only server code is `worker/index.js`,
  which answers `/api/` (published permit routes): free up to 100 000 requests a day; each app opening uses one.
- The map is our own: tiles in `web/tiles` built from Overture Maps / OpenStreetMap data. No map company key, no per-view fee.
- Limits that matter: max 20 000 files and 25 MB per file. We use about 900 files; the biggest is about 3.9 MB (the
  photo reader on the owner page, which riders never download).

## Things to know
- **GPS needs https.** Phones only share location with https sites. The Cloudflare link is https. A plain `http://` link
  (other than `localhost` on your own computer) will not find the user's location.
- `web/_headers` sets security headers and how long phones keep map tiles. `web/sw.js` keeps the app on the phone so it
  opens fast on weak signal. Every release changes it (`release.sh` stamps the version, the list of app files and a
  fingerprint of the map tiles, map fonts and walking streets), so phones download the new version in the background
  and show "A new version is ready" with an **Update** button, on the rider app and on the owner page. The rider app
  never reloads in the middle of a trip: it waits until the trip is over.
- Never put keys in the repo. `web/config.js` (optional, ignored by git) can point the app at another map style. A map
  on another site also needs that site added to the security rules in `web/_headers` (see `web/config.example.js`);
  until then the app shows its own map.

## Develop (on your Mac)
Once: install Node 22 from https://nodejs.org, then run `npm install` in this folder (the check tools, about a minute).
- `npm run serve`: the app at http://127.0.0.1:8080 with the same headers as Cloudflare (location works there). The
  offline helper is off on your own computer so every edit shows at once; add `?sw` to the address to try it.
- `npm run check`: code rules, layout (`npm run format` fixes it), type check, unit tests, and that `web/sw.js` lists
  every app file (`npm run stamp` fixes that).
- `npm run e2e`: the app in a real browser on a phone-sized screen. First time only: `npx playwright install chromium`.
- `npm run dev`: the whole Cloudflare setup on your computer, Worker and `/api/` included (wrangler). To try publishing,
  put `OWNER_KEY=` and a test key (12 or more characters) in a file called `.dev.vars` (git never commits it).
- `python3 -m pytest -q`: the Python tests.

## How shipping works
Think of three guards, one after the other:
1. **Your Mac:** `scripts/release.sh "what changed"` runs every check first (and the browser tests when Chromium is
   installed). If one fails, nothing is changed: fix it and run it again. Then it bumps the version, writes the
   changelog, commits and pushes.
2. **GitHub** runs the same checks and the browser tests on every push (the **Actions** tab;
   `.github/workflows/ci.yml`). Free: a private repo gets 2,000 minutes a month and one run takes about 5. A red run
   here is a warning only: GitHub's free plan cannot block a push to a private repo.
3. **Cloudflare** (the one that matters): before every deploy it runs the deploy gate, `scripts/predeploy.mjs`
   (every JavaScript file reads, the unit tests pass, the offline helper's list is up to date). If the gate is red,
   nothing is deployed and the live site keeps the last good version. Its log: **Workers & Pages** >
   `hamba-nami-backend` > **Deployments** > **View build history** (at the bottom). Free plan: 3,000 build minutes
   a month; a build takes a minute or two.
Phones then download the new version in the background and show **A new version is ready** with an **Update** button.

## Undo a release (roll back)
If a release that passed the checks still turns out bad, put the previous version back live in about a minute:
1. In the Cloudflare dashboard open **Workers & Pages** > `hamba-nami-backend` > **Deployments**.
2. On the version you want back, click the three dots (**...**) on the right and choose **Rollback**.
(Or in this folder: `npx wrangler rollback`, then pick the version.) You can go back to any of the last 100 versions
(ones older than 30 days may be gone).
Published routes are not touched by a rollback: they live in the Durable Object, not in the code. Phones see the
older version as an update and offer **Update**. A rollback does not change GitHub: fix the problem, then ship again
with `release.sh` (the next push deploys over the rollback).

## For the first testers (Montclair, Woodlands, Yellowwood Park, Woodhaven)
Ask them to:
1. Open the link on their phone, tap **Turn on location**, then add it to the home screen (Share > Add to Home Screen on iPhone; menu > Install app on Android).
2. Search a real place they go to (work, the CBD, Chatsworth Centre) and check: is the road it says to stand on right? Is the taxi direction right?
3. On a real trip, tap **Go now** and say **Yes, record** when asked. At the end, tap **Send ride** and send the file to you on WhatsApp.
4. Tap the warning button in Go mode when something is wrong (full taxi, no taxis, road blocked, wrong route).
The ride files show the real roads taxis use: they turn the estimated routes into confirmed ones.
