# Frontend — Mushtaq & Sons Spin & Win (Vercel deployment)

This folder is the **source of the player game + owner admin pages**
that ship in `../public/` on Vercel. It is a copy of the original
artifact's client source, moved here so the live site's frontend can
evolve without touching the demo artifact
(`~/workspace/ts-spaces/mushtaq-spin-and-win-demo/` — do not edit that
copy; this one is the live site's source of truth).

## Layout

- `client/src/` — React app: `App.tsx` (player game), `AdminPage.tsx`
  + `AdminPanel.tsx` (owner admin), `products.ts`, `sound.ts`.
- `client/index.html` — page shell; the build emits `client/dist/`.
- `server/src/` — **build-time only**. `actions.ts` exists so the
  `actionFields` build macro and the client's `api` types can read the
  action request/response schemas. Its handlers are NEVER executed in
  production: the live backend is `../api/lib/actions-logic.js`
  (plain Node + Postgres). Keep the schemas here in sync with the
  real backend whenever an action's arguments change.
- `build-frontend.mjs` — the build (plain `Bun.build`; see the header
  comment in that file for why it does not use the artifact SDK's
  guarded `buildClient()`).

## Build & ship

```sh
cd frontend
bun ./build-frontend.mjs        # -> client/dist/
```

Then copy the changed outputs into `../public/`:

```sh
cp client/dist/index.html client/dist/admin.html ../public/
cp client/dist/assets/index-*.js client/dist/assets/index-*.css ../public/assets/
```

Product JPGs are content-hashed, so unchanged photos keep their
names — only copy what changed. Delete the old hashed
`index-*.js` / `index-*.css` from `../public/assets/` after copying.

## Rules (same as the live game)

- English-only player text; no "Demo" wording anywhere.
- 106 products, 1 product winner per 1000 spins, bonus every 100
  spins, manual payment verification, admin PIN login.
- Payment proof is a **payment screenshot** (photo of the Rs 100
  payment) **and the 10 to 12-digit JazzCash Transaction ID** — a TID
  alone can never be matched: JazzCash gives the sender and the
  receiver different Transaction IDs for the same payment.
- Keep the lag-fix measures: 12-photo spin pool preloaded once,
  compositor-only animations, no live blur filter.
- `node_modules` here is a symlink to the artifact's installed
  dependencies (read-only reuse, no install needed for builds).
