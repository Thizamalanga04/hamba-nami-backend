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
   - Build command: leave empty
   - Deploy command: `npx wrangler deploy`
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
2. Type: **Secret**. Variable name: `OWNER_KEY`. Value: a long password (12 or more characters; a short sentence is fine).
   Click **Deploy** (or **Save**).
3. Open the app's owner page on your phone, type the same key in step 1 and tap **Check**. It should say "Key OK".
Until the key is set, publishing is switched off (the page says so). The key never goes in this repo. After 20 wrong
keys in an hour, owner actions pause for that hour. Published routes are kept in Cloudflare (a Durable Object, free
plan: 100 000 requests a day); **Download a copy** on the owner page saves a backup.

What goes where: the permit photo is read on your phone (Tesseract) and never uploaded. ID numbers, phone numbers and
holder names are removed from the text before anything else. Only the finished route line (road names and the shape
of the route) is published. Riders still see it marked ESTIMATED until ride recordings confirm it.

## Why it costs R0
- Cloudflare's free plan serves static files without a request limit. The only server code is `worker/index.js`,
  which answers `/api/` (published permit routes): free up to 100 000 requests a day; each app opening uses one.
- The map is our own: tiles in `web/tiles` built from Overture Maps / OpenStreetMap data. No map company key, no per-view fee.
- Limits that matter: max 20 000 files and 25 MB per file. We use about 870 files; the biggest is about 3.9 MB (the
  photo reader on the owner page, which riders never download).

## Things to know
- **GPS needs https.** Phones only share location with https sites. The Cloudflare link is https. A plain `http://` link
  (other than `localhost` on your own computer) will not find the user's location.
- `web/_headers` sets security headers and how long phones keep map tiles. `web/sw.js` keeps the app on the phone so it
  opens fast on weak signal; `release.sh` stamps a new version in it so phones pick up updates.
- Never put keys in the repo. `web/config.js` (optional, ignored by git) can point the app at another map style.

## Try it on your Mac first
    python3 -m http.server 8080 -d web
then open http://localhost:8080 (location works on localhost).

## For the first testers (Montclair, Woodlands, Yellowwood Park, Woodhaven)
Ask them to:
1. Open the link on their phone, tap **Turn on location**, then add it to the home screen (Share > Add to Home Screen on iPhone; menu > Install app on Android).
2. Search a real place they go to (work, the CBD, Chatsworth Centre) and check: is the road it says to stand on right? Is the taxi direction right?
3. On a real trip, tap **Go now** and say **Yes, record** when asked. At the end, tap **Send ride** and send the file to you on WhatsApp.
4. Tap the warning button in Go mode when something is wrong (full taxi, no taxis, road blocked, wrong route).
The ride files show the real roads taxis use: they turn the estimated routes into confirmed ones.
