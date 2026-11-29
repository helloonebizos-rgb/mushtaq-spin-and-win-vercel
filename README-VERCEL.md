# Mushtaq & Sons Spin & Win — Vercel Deploy Guide

The same game as the standalone version, deployed the simple-website
way — GitHub + Vercel, exactly like OneBiz — with the database on
Supabase Postgres. **No card is needed anywhere**: Vercel Hobby is
free without a card, and Supabase's free tier is free without a card.

- Game: `GET /` — 3-reel slot machine, Rs 100 per spin via JazzCash
  **03249887527** (Till ID **981786438**, QR), 10 to 12-digit Transaction ID + payment-screenshot proof, manual owner verification by default.
- Admin: `GET /admin.html` — separate page, PIN-gated, never linked
  from the game page. Give its URL only to the owner.
- Health check: `GET /health` returns `{"ok": true}`.
- The controlled winner system (1 product win per 1000 spins, 1 bonus
  per 100-spin block), free-spin credits, TID + payment-screenshot proof
  (one TID = one spin and one screenshot = one spin, the same TID or
  screenshot cannot pay twice) and
  the 5-wrong-PIN = 10-minute lockout all run server-side, inside real
  Postgres transactions.
- All 106 products are included (`public/assets/`, `api/lib/catalog.js`).
  Player-facing text is English only, with no provider name anywhere
  the customer can see.

## What changed vs the standalone version

| Standalone (Render) | This version (Vercel) |
|---|---|
| Long-lived Node server (`server.js`) | Vercel serverless functions (`api/actions.js`, `api/health.js`) |
| SQLite file (`node:sqlite`) | Supabase Postgres (`pg` + transaction pooler) |
| `POST /actions` on the same server | Same `POST /actions`, rewritten to `/api/actions` by `vercel.json` |
| Database wiped on Render-free restarts | Data lives in Supabase — redeploys never wipe payments |
| Migrations in SQLite dialect | Same 6 migrations ported to Postgres (`supabase/migrations/`) |
| Frontend `public/` | **Identical, byte-for-byte** — same look, same lag fixes |
| Setup-code hash | **Identical** — the owner's existing setup code still works |

The game logic (`api/lib/actions-logic.js`) is a faithful port of the
standalone `server.js`: same validation (name 2–60, WhatsApp 10–20,
email, address 8–300, 10 to 12-digit JazzCash TID, payment screenshot (JPEG/PNG data URL, max
500 KB decoded), PIN 6–12), same error
messages, same rules. The only real differences are `async/await`,
`$1`-style query parameters, and `Number()` coercions for Postgres
BIGINT values (Postgres returns them as strings).

Only one environment variable is needed: `DATABASE_URL` (the Supabase
pooler connection string). `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY`
are **not** needed — the game uses Postgres directly, not Supabase
Auth or Storage.

## Step 1 — Create the Supabase project (free, no card)

1. Open https://supabase.com and sign in (use the same Google account,
   hello.onebizos@gmail.com).
2. **New project** → name: `mushtaq-spin-and-win`.
3. Set a **Database Password** — use letters and numbers only
   (special characters can break the connection string).
4. Region: pick the closest one offered (Singapore or Mumbai).
5. Create, and wait for the project to finish provisioning (a minute
   or two).

## Step 2 — Create the tables (one paste)

1. In the Supabase dashboard, open **SQL Editor → New query**.
2. Paste the whole file `supabase/schema.sql` from this folder and
   press **Run**.
3. It must report success. (It is safe to run again — it will not
   duplicate or wipe anything.)
4. Check **Table Editor**: you should see `campaign_state`, `spins`,
   `free_spin_credits`, `admin_auth`, `admin_setup`,
   `payment_attempts`. The `admin_setup` table holds one row — the
   owner's existing one-time setup code, stored as a salted hash.

## Step 3 — Copy the database connection string

1. Supabase dashboard → **Settings → Database → Connection string**.
2. Choose the **Transaction pooler** tab (port **6543** — not the
   direct 5432 connection).
3. Copy the string and replace `[YOUR-PASSWORD]` with the database
   password from Step 1. It looks like:
   `postgres://postgres.xxxxxxxxxxxx:YOUR-PASSWORD@aws-0-xx.pooler.supabase.com:6543/postgres`
4. Keep this string private — it is the master key to the game's data.
   Never paste it in chat, never commit it to GitHub.

## Step 4 — Push this folder to GitHub

Create a **new** repository (do not reuse the standalone repo — that
one is the Render version): e.g.
`helloonebizos-rgb/mushtaq-spin-and-win-vercel`.

Push the contents of this folder (the repo root must contain
`package.json`, `vercel.json`, `api/`, `public/`, `supabase/`).
Do **not** commit `node_modules/`, `.env`, or `.vercel/` — they are
already in `.gitignore`.

## Step 5 — Import into Vercel (free Hobby, no card)

1. Open https://vercel.com, sign in (same account as OneBiz:
   hello.onebizos@gmail.com).
2. **Add New → Project → Import Git Repository** → pick the new repo.
3. Framework Preset: leave as detected (no build step is needed —
   the frontend is prebuilt and the API is plain Node functions).
   Build Command: leave empty. Output Directory: leave as `public`.
4. **Environment Variables** → add one:
   - Name: `DATABASE_URL`
   - Value: the pooler connection string from Step 3.
   - Apply to: Production (and Preview, if shown).
5. **Deploy**. Wait until it says Ready.
6. Vercel gives an address like
   `https://mushtaq-spin-and-win-vercel.vercel.app`. Open it — the
   game must load. Also open `/health` — it must return
   `{"ok": true}`.

## Step 6 — Connect your own name: spin.mushtaqson.com

Customers must only ever see the Mushtaq name. Do this after the
first successful deploy:

1. In the Vercel project, go to **Settings → Domains → Add** and enter
   `spin.mushtaqson.com`.
2. Vercel shows a target address (a CNAME value). In the DNS settings
   for `mushtaqson.com`, add a **CNAME record**: name/host `spin`,
   value/target = the address Vercel shows.
3. Wait for the certificate to become active (usually minutes, can
   take up to an hour). Then open `https://spin.mushtaqson.com/` —
   the game must load there, with no provider name visible.
4. Only now use the Shopify snippet — it already points at
   `https://spin.mushtaqson.com/`.

## Step 7 — First admin setup (owner only)

1. Open `https://spin.mushtaqson.com/admin.html`.
2. Enter the **one-time setup code** (the owner already has it — it is
   the same code as for the standalone version, and it is not in this
   folder), then set a PIN (6–12 characters). The setup code works
   once and is then consumed.
3. After that, the PIN alone opens the admin panel.
4. If the setup code is lost, generate a new one (needs `DATABASE_URL`
   in a local `.env` first):
   `npm run generate-setup-code`
   It prints the new code once — give it to the owner privately.
   This only works before a PIN is set; once a PIN exists, the PIN
   is the only way in.

## Step 8 — Put it on Shopify (mushtaqson.com)

1. Open `SHOPIFY-EMBED.html` and copy the iframe snippet. It already
   carries `https://spin.mushtaqson.com/` — nothing needs changing.
2. Shopify Admin → **Online Store → Pages → Add page**. Title:
   **Spin & Win**. In the content box click **Show HTML** (`<>`),
   paste the snippet, **Save**.
3. **Online Store → Navigation → Main menu → Add menu item**:
   name **Spin & Win**, link it to the page, Save.
4. The game's **View All Products** button already links to
   `https://mushtaqson.com/collections/all`.
5. If the game looks cut off at the bottom inside Shopify, raise the
   iframe height in the snippet (1500px → 1700px).

## Go-live test checklist (all must pass)

1. Open the Shopify **Spin & Win** page on a phone: machine, bulbs,
   lever and PAY button render; page is fast, no horizontal scroll.
2. Tap **PAY Rs 100 & PLAY** → the payment popup opens with the
   JazzCash number **03249887527**, Till ID **981786438**, the QR code
   and working Copy buttons.
3. Submit a real Rs 100 payment's details with its 10 to 12-digit TID and payment screenshot → the green
   "Payment received — waiting for verification" box appears.
4. In the admin page (PIN), the payment appears at the top of the
   Payment Verification queue with name, WhatsApp, email, address,
   the JazzCash badge, the TID box and the screenshot thumbnail (tap to open full size).
5. Tap **Verify** → within about 6 seconds the player's popup closes
   by itself and the button becomes **SPIN NOW** — no refresh.
6. Tap **SPIN NOW** → the reels spin with sound and land on the
   correct message. The same screenshot now shows as used: submitting it
   again must be rejected with the "already been used" message.
7. Submit another payment and tap **Reject** in admin → the player
   sees the red "Payment not received" notice; that payment can never spin.
8. Submit the same screenshot from a *different* WhatsApp number → a clear
   error that the screenshot was already used; status checks from
   the wrong number show nothing.
9. Force a bonus from the admin test controls (or win one naturally)
   → free-spin balance increases; **I have a FREE spin** plays a spin
   with no payment.
10. The admin winners list shows the winner's full details for
    dispatch; the totals update by Rs 100 per paid spin.
11. The player page shows no admin link, button or hint anywhere.
12. Turn the phone's internet off mid-visit → the offline banner
    appears, nothing goes blank, and the game recovers by itself when
    the connection returns. Reload while a payment is pending → the
    waiting watch is still there. Double-tap SUBMIT PAYMENT and
    SPIN NOW quickly → only one submission/spin happens.

## Files in this folder

- `api/actions.js` — the `POST /actions` Vercel function (envelope only).
- `api/health.js` — the `GET /health` Vercel function.
- `api/lib/actions-logic.js` — all 12 actions (game + admin), faithful
  port of the standalone server.
- `api/lib/catalog.js` — the 106-product catalog (server copy, IDs
  identical to the client list).
- `api/lib/db.js` — Supabase Postgres pool (`pg`) + transactions.
- `public/` — the prebuilt game (`index.html`), admin page
  (`admin.html`) and assets (106 product photos, font, JS/CSS),
  byte-for-byte from the standalone version.
- `supabase/schema.sql` — the whole database in one paste for the
  Supabase SQL Editor.
- `supabase/migrations/` — the same schema as `0001`–`0006`, Postgres
  dialect, for reference.
- `scripts/generate-setup-code.js` — new one-time setup code, if needed.
- `test/local-test.mjs` — local test suite (`npm test`, no credentials).
- `SHOPIFY-EMBED.html` — iframe snippet for the Shopify page.
- `vercel.json` — rewrites `/actions` → `/api/actions`,
  `/health` → `/api/health`, long cache for hashed assets.
- `.env.example` — `DATABASE_URL` (no setup-code value).

## Things to know (honest limits)

- **Supabase free tier pauses after 7 days with no activity.** If the
  game ever stops answering, open the Supabase dashboard — it shows a
  "Resume" button and the data comes back. (This never deletes data;
  it only sleeps the project.) A paid Supabase plan removes the pause.
- **Vercel Hobby functions time out after 10 seconds.** Every action
  here is a few milliseconds of database work, so this is not a
  practical limit — but a very slow database connection could time
  out a single spin attempt. The player can simply retry; a payment is
  only marked used *after* a spin is recorded, so a timed-out attempt
  never eats a payment.
- **Vercel functions are stateless** — that is why the database holds
  all state (rounds, payments, PIN, credits). Nothing is kept in memory
  between requests.
- **Never run "Reset All Data" on the live database** — it deletes
  every spin, payment attempt and free-spin credit. It exists only for
  testing on a throwaway database.

## Troubleshooting

- **"DATABASE_URL is not set"** — the env var is missing in Vercel.
  Add it under Settings → Environment Variables, then Redeploy.
- **"relation ... does not exist"** — `supabase/schema.sql` was not
  run, or was run on a different project. Re-run Step 2.
- **Connection timeouts** — check the connection string is the
  **Transaction pooler** one (port **6543**). The direct 5432 string
  does not work reliably from serverless functions.
- **"Admin PIN is not set yet"** — the PIN has never been set on this
  database. Open `/admin.html` and use the one-time setup code first.
- **"Wrong admin PIN" 5 times** — admin locks for 10 minutes. Wait,
  then try again. The lock is stored in the database, so redeploying
  does not clear it.
- **Game loads but spins fail** — check the Vercel function logs
  (Deployments → the deployment → Functions → `/api/actions`) for the
  error, and confirm `DATABASE_URL` points at the right project.
- **Blank page in the Shopify iframe** — the game URL must be HTTPS
  and the custom domain's certificate must be active. Open the game
  URL directly first; if it loads there, re-check the iframe snippet.
