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
The owner dashboard (`/owner.html`; in the app's menu as **Scan a permit** and **Owner dashboard** on your phone once
the key is checked there or your account is the owner's) turns a taxi permit into a route on the real roads and
publishes it for every rider. It also shows **Rider reviews** (what riders
voted, and ways they rode) and **Feedback from riders**. Publishing needs a password only you know, the **owner key**.
Think of it as the key to the notice board: anyone can read the board, only the key holder can pin things on it.
1. In Cloudflare open **Workers & Pages** > `hamba-nami-backend` > **Settings** > **Variables and Secrets** > **Add**.
2. Type: **Secret**. Variable name: `OWNER_KEY`. Value: a **long random passphrase**, for example 6 random words
   (`otter-candle-grape-mosaic-tundra-lilac`) or 24 random characters from a password manager. Not a sentence, a
   name, a date or anything about you or the app: guessers try those first. Click **Deploy** (or **Save**).
3. Open the app's owner page on your phone, type the same key in step 1 and tap **Check**. It should say "Key OK".
4. Optional, once: in the app, open the menu and create an account (a passkey: your fingerprint or screen lock). Then
   on the owner page, after the key, tap **Use my passkey next time**. Your account becomes the owner's: on that
   phone the owner page opens without typing the key, and the menu shows **Scan a permit** and **Owner dashboard**.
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

What goes where: the permit photo is read on your phone (Tesseract) and never uploaded. **Scan a permit** asks for
the camera only when you tap **Use the camera** (the phone shows its own Allow / Block question). If you blocked it:
on Android (Chrome) tap the icon to the left of the web address > Permissions, and turn Camera on; on iPhone (Safari) tap
**aA** next to the web address > Website Settings > Camera > Allow; or use **Upload a photo instead**. The camera
turns off as soon as the photo is taken, or when you leave the page. ID numbers, phone numbers and holder names are removed from the text
before anything else.

Then a three-step checklist, each read from the photo for you to compare with the paper and confirm: **1 Permit
number**, **2 Region** (province and area) and **3 Taxi association**. The permit number is not kept: the server keeps
a scrambled fingerprint of it (made with your owner key, so it cannot be turned back into the number) and its last 4
characters, like a till slip that shows only the end of a card number. That fingerprint lets the page say "This
permit already has a route" when you scan the same permit again, so **Update route** replaces the old line instead
of adding a second one. Riders never see the number, the fingerprint or the last 4 characters. Changing `OWNER_KEY`
changes the fingerprints, so routes published before the change are not recognised by a later scan (take the old
line down by hand). Before **Publish route** / **Update route** the page also checks the permit: it looks like an operating licence, it is not expired
(the date is read from the photo), the roads were found in order, they join up, and the route is in our area. You
also tick "I have seen the original permit". The page cannot look the permit up in the government's register (the
app has no access to it), so that tick is your word that the paper is real. Only the finished route line (road names,
the shape of the route, the checks, the month it is valid until, the region and the taxi association) is published. Riders see it as **FROM A TAXI
PERMIT**; until it expires, then it goes back to ESTIMATED.

## Rider accounts and peer review (nothing to set up)
Since v0.15 riders can, if they want, make an account to vote on routes and back up their trips. It works on the
Cloudflare link as it is: there is nothing to switch on.
- Sign-in is a **passkey** (the phone's fingerprint, face or screen lock), like unlocking the phone. The server keeps
  a nickname and the passkey's public half only: no e-mail, phone number, real name or password. "Delete my account"
  in the app removes everything that account sent.
- Peer review: riders say Yes / No to a taxi line, or vote for a way another rider rode. When at least 3 riders agree
  (accounts less than a day old count half, so a few fresh accounts cannot decide alone), the line shows **CONFIRMED BY RIDERS**, or **CHECK** when they say it is
  wrong. Riders who agree with others earn a level (helper, trusted, expert) and their votes count a little more,
  like a referee whose calls were right before. Your own vote counts 4.
- Guests (no account) can use everything else, send feedback, and keep their trips on their own phone. Since v0.17
  they can also rate a route after a trip (Good / Bad for each taxi) with an anonymous **guest pass**: a random
  number kept in a cookie, no name, nothing about the phone. A guest vote counts half, and guest votes alone never
  make a line CONFIRMED or CHECK, like a suggestion box that needs a member's signature too. A guest pass nobody
  has used for about a year is deleted with everything it sent. Making an account later keeps the guest's votes.
- After a trip the app also sends one number per taxi: how much of the ride the phone was on the line (0 to 1), never
  the track itself. A vote from a phone that really stayed on the line counts a little more.
- Passkeys need the address to stay the same: if the app ever moves to another domain, riders make new passkeys.
  Old phones without passkeys use the app as guests.

## Coverage and prices (owner page, nothing to set up)
- **Coverage** shows where riders want Hamba nami next, by province: their **asks** (a rider outside the known area
  taps "Ask for routes here"; only a square of about 5 km is sent, like a postcode, never the exact spot), the taxi
  routes riders **recorded and sent** ("Add a taxi route I ride", anywhere in South Africa), and your permit routes.
  Provinces where riders are waiting come first. Open a rider's route to see it, **Download GPX** to keep it (any
  map app opens it) or delete it. A rider's route is a lead, not a published line: to publish it, check it against
  a permit as usual.
- **Prices**: type a price per taxi line while you confirm it with the association. Until you tick **Confirmed with
  the association**, it is a placeholder only you see, and riders see "Price: coming soon". A confirmed price shows
  on the rider's route, in Go mode and in Check routes. When **Update route** replaces a line, its price moves to the
  new line; taking a line down removes its price.

## Why it costs R0
- Cloudflare's free plan serves static files without a request limit. The only server code is `worker/` (entry
  `worker/index.js`), which answers `/api/` (published routes, accounts, votes, feedback, trip backups): free up to
  100 000 requests a day; each app opening uses two or three (who is signed in, the published routes, and the trip backup when it
  is on), a vote one.
  The stored data (one Durable Object, SQLite) is free up to 5 GB and 100 000 written rows a day: thousands of
  riders voting every day before it matters. If a limit is ever reached, `/api/` stops answering for the rest of
  the day (the app says something went wrong) and the app keeps working with its own map and routes; the free plan
  never charges.
- The map is our own: tiles in `web/tiles` built from Overture Maps / OpenStreetMap data. No map company key, no per-view fee.
- Limits that matter: max 20 000 files and 25 MB per file. We use about 900 files; the biggest is about 3.9 MB (the
  photo reader on the owner page, which riders never download).

## Things to know
- **GPS needs https.** Phones only share location with https sites. The Cloudflare link is https. A plain `http://` link
  (other than `localhost` on your own computer) will not find the user's location.
- `web/_headers` sets security headers and how long phones keep map tiles. `web/sw.js` keeps the app on the phone so it
  opens fast on weak signal. Every release changes it (`release.sh` stamps the version, the list of app files and a
  fingerprint of the map tiles, map fonts and walking streets), so phones download the new version in the background
  and show "A new version is ready" with an **Update** button, on the rider app and on the owner page. The app looks
  for a new version when it opens, when it comes back to the screen, when the phone gets signal again and every hour;
  riders can also tap **Check for updates** in the menu. After updating it says "Updated to v…" once, with
  **What's new** (the notes in `web/whats-new.json`: add a few plain lines there for each release). The rider app
  never reloads in the middle of a trip: it waits until the trip is over.
- Installing: Android and computers get the browser's own **Install** question from the menu. iPhones cannot be asked
  by a website, so the menu shows the two taps (Share, then Add to Home Screen).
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
- `npm run dev`: the whole Cloudflare setup on your computer, Worker and `/api/` included (wrangler). To try publishing
  or accounts, put `OWNER_KEY=` and a test key (12 or more characters) in a file called `.dev.vars` (git never commits
  it). Passkeys work on `http://localhost` (not on `127.0.0.1`).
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

**Version tags** (v0.16.1, ...) are name labels on the commits in GitHub, so you can find any release later. When
GitHub's checks are green, its `tag` job adds the label to every release commit that has none. Seven old releases
(v0.14.0 to v0.16.0) need you once, because GitHub does not let its robot label them: on GitHub open the repo >
**Releases** > **Draft a new release** > **Choose a tag**, type `v0.16.0`, pick **Create new tag**, set **Target** to
the commit `v0.16.0: ...` (under **Recent commits**), title it `v0.16.0`, then **Publish release**. Do the same for
v0.15.0 and v0.14.4 if you want them (older ones are fine without).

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
