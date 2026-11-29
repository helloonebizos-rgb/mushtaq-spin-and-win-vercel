# Change: payment proof is now a screenshot, not a TID

Date: 2026-11-29

## Update 2 (same day): Easypaisa is OUT — JazzCash only

The owner switched the payment method to JazzCash only. The player
popup now shows **only JazzCash**: number **03249887527**, Till ID
**981786438** (both with Copy buttons) and the QR code cropped from
the owner's JazzCash/Raast poster — the QR square only, no poster
text or yellow background (verified: the cropped QR decodes to the
Raast payload for Muhammad Shop, account 03249887527, Till ID
981786438). The old Easypaisa number appears nowhere players can
see it.

- TID rule is now **10 to 12 digits** (JazzCash TIDs are 10 digits;
  11- and 12-digit TIDs still accepted). TID + screenshot are both
  still required; SUBMIT PAYMENT stays gated until everything is
  filled.
- Payment method is stored on every attempt and spin
  (`payment_method`, migration **0008** — run it in Supabase; the
  code tolerates a database without it, like migration 0007).
  The admin pending list shows a **JazzCash badge** above the TID
  box; the TID box is now labelled "TID:" (old Easypaisa-era rows
  keep their method blank and show their TID the same way).
- Tests: `npm test` **87 passed, 0 failed**; `node
  test/missing-columns-test.mjs` **12 passed, 0 failed**. New
  checks: 10-digit TID accepted end to end, 13-digit TID rejected,
  admin pending carries the JazzCash method, admin entries carry it
  too, pre-0007/pre-0008 database still records, verifies and plays
  payments (method simply not stored). Rebuilt frontend bundle
  `assets/index-v7bjnnrr.js` + QR asset
  `assets/jazzcash-qr-bg1ppk8t.png`; fresh rebuild byte-identical
  to `public/`.

## Update (same day): the TID is back — BOTH proofs now

The owner asked for the Easypaisa Transaction ID back alongside the
screenshot. A paid spin now requires **both**: the 11-digit TID (typed,
spaces/dashes stripped, exactly 11 digits, same validation as the old
TID version) **and** the payment screenshot. SUBMIT PAYMENT stays
dimmed until TID + screenshot + name, WhatsApp, email and address are
all filled; the server rejects a submission missing either one (400).

- Server (`api/lib/actions-logic.js`, mirrored in
  `frontend/server/src/actions.ts`): TID validated in `spin()`,
  stored on `payment_attempts.easypaisa_tid` and on the `spins` row
  (the column already existed and is nullable — no new migration).
  One TID = one spin, ever, and a TID belongs to the WhatsApp number
  that first submitted it — same rules as the screenshot. A corrected
  TID/screenshot while a payment is pending updates the pending
  attempt instead of opening a second one. Free spins need neither.
- Player popup: "Easypaisa Transaction ID (TID)" input sits above
  the screenshot upload.
- Admin: the Payment Verification list shows an "Easypaisa TID"
  box above each screenshot thumbnail (dash if a row has none);
  winners and entries lists show the TID line beside the screenshot.
- Tests: `npm test` **82 passed, 0 failed** (was 76); `node
  test/missing-columns-test.mjs` **10 passed, 0 failed** (was 9).
  New checks: no-TID → 400, short TID → 400, same TID reused →
  "already been used", same TID from another number → rejected,
  admin pending carries both TID and screenshot, admin entries carry
  their TIDs. Rebuilt frontend bundle `assets/index-7r2msh3n.js`
  (CSS hash unchanged); fresh rebuild byte-identical to `public/`.

## Why

Easypaisa shows the sender and the receiver **different Transaction
IDs for the same payment**, so a TID can never be matched against the
owner's statement. The player now uploads a photo (screenshot) of
their Rs 100 payment instead of typing a TID. The owner checks the
screenshot against the real payment in their own Easypaisa account
(amount, time, sender number) and taps Verify — exactly as before,
only the proof changed.

## What changed

**Player page (`public/index.html`)**
- The Easypaisa Transaction ID (TID) input is gone.
- New: **payment screenshot upload** — take a photo or pick one from
  the gallery (image files only). The photo is compressed on the
  device first (max 1200px wide, JPEG quality 0.8) and a preview
  thumbnail is shown so the player can see what was attached. Files
  over 5 MB are rejected before compression.
- The **SUBMIT PAYMENT** button stays visibly dimmed and does nothing
  until the screenshot AND name, WhatsApp, email and address are all
  filled. The server enforces the same rule — a submission with no
  screenshot is rejected, never accepted.
- Once screenshot + details are submitted: the same green
  "Payment received — waiting for verification" box, the same
  auto-check every few seconds, Verify unlocks the spin with no
  refresh, Reject shows the same red "Payment not received" notice.
- Free-spin flow is untouched.

**Admin page (`public/admin.html`)**
- The Payment Verification list at the top now shows each pending
  payment's **screenshot as a thumbnail next to name, WhatsApp,
  email, address and submission time**. Tap it to open the full-size
  photo in a new tab.
- The winners and entries lists also show the screenshot used for
  each paid spin.
- Verify / Reject work exactly as before and no longer need a TID.
- The word "Demo" is gone from the served pages entirely, including
  the page metadata (slug is now `mushtaq-spin-and-win`).

**Backend (`api/lib/actions.js`, `api/lib/actions-logic.js`)**
- Payment submit now requires a screenshot data URL
  (`data:image/jpeg;base64,…` or `data:image/png;base64,…`, at most
  500 KB of image bytes). All other field limits are unchanged
  (name 2–60, WhatsApp 10–20, email, address 8–300).
- The server computes the SHA-256 of the image bytes and rejects a
  screenshot already used by a **different** WhatsApp number. One
  screenshot = one spin; the same number resubmitting while a payment
  is pending is still blocked by the existing one-pending-per-number
  rule.
- Payment attempts are now keyed by WhatsApp number + submission
  order. Admin verify / reject take only the attempt id — no TID.
- The `tid_verification` mode name and all action names are unchanged.
  Manual verification stays the default and stays the safe method.

**Database — migration 0007 (run this in Supabase before screenshots
are stored and shown; see below)**
- File: `supabase/migrations/0007_payment_screenshot.sql` (the same
  change is also in `supabase/schema.sql`).

## Migration to run in Supabase SQL Editor

Project: **mushtaq-spin-and-win** — open the Supabase dashboard,
SQL Editor, paste this, and press Run:

```sql
ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS payment_screenshot TEXT;
ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS screenshot_hash TEXT;
ALTER TABLE payment_attempts ALTER COLUMN easypaisa_tid DROP NOT NULL;
ALTER TABLE spins ADD COLUMN IF NOT EXISTS payment_screenshot TEXT;
ALTER TABLE spins ADD COLUMN IF NOT EXISTS payment_attempt_id BIGINT;
```

It is safe to run twice (`IF NOT EXISTS`). Old rows keep their TID;
new rows have no TID and carry a screenshot instead.

**If the migration has not run yet, the game still works:** the new
code tolerates the missing columns — payments are still recorded,
verified and played, only the screenshot is not stored or shown in
admin. This fallback is covered by `test/missing-columns-test.mjs`.

## What did NOT change

106 products, 1 product winner per 1000 spins, bonus every 100
spins, manual verification, admin PIN login, English-only player
text, lag fixes (preloaded 12-photo pool, compositor-only
animations), VIEW ALL PRODUCTS button, sounds, lever. No existing
action was renamed or removed. The live game state was not touched.

## How it was tested (all local, no live database, no deploy)

- `npm test` — **76 passed, 0 failed.** Includes: submit without a
  screenshot rejected (400), non-image screenshot rejected,
  oversized screenshot (600 KB) rejected, invalid email / short
  address / 1-char name still rejected, full submit → pending →
  verify → spin flow, replaying the same screenshot rejected as
  already used, same screenshot from a different WhatsApp number
  rejected, status check from the wrong number shows nothing, forced
  bonus → 3 free spins, free spin without a screenshot, reject flow,
  forced product win, admin data returns the screenshot on paid
  entries and none on free-spin entries.
- `node test/missing-columns-test.mjs` — **9 passed, 0 failed.**
  Database built from migrations 0001–0006 only (no 0007): payments
  still record, verify and play; screenshot simply not stored.
- Frontend built with the project's own build script
  (`frontend/build-frontend.mjs`) and copied into `public/`; the
  built bundle was checked for the new upload text and for zero
  remaining "Transaction ID" / "11-digit" wording.
- Typecheck: server copy clean; client copy has only 4 pre-existing
  errors that were already in the original source (unused
  `awaitingSince` state, 3 `override` modifiers in ErrorBoundary) —
  left untouched.

## Files changed

- `api/lib/actions-logic.js` — screenshot validation, hash,
  duplicate-screenshot rejection, WhatsApp-keyed payment flow.
- `supabase/migrations/0007_payment_screenshot.sql` — new migration.
- `supabase/schema.sql` — same columns added, `easypaisa_tid`
  nullable in `payment_attempts`.
- `frontend/client/src/App.tsx` — upload UI, compression, preview,
  gated Submit button, screenshot copy.
- `frontend/client/src/AdminPanel.tsx` — screenshot thumbnails in
  pending list, winners and entries.
- `frontend/client/src/AdminPage.tsx` — deploy-step wording.
- `frontend/client/index.html` — page slug `mushtaq-spin-and-win`
  (no "demo").
- `frontend/server/src/actions.ts`, `frontend/server/src/schema.ts` —
  build-time copies kept in step with the new flow.
- `public/index.html`, `public/admin.html`,
  `public/assets/index-967seb0y.js`, `public/assets/index-6593ptt9.css`
  — rebuilt frontend (old hashed JS/CSS removed).
- `test/local-test.mjs` — rewritten to the screenshot flow.
- `test/missing-columns-test.mjs` — new, pre-0007 fallback coverage.
- `README-VERCEL.md` — TID wording replaced with screenshot wording.
- `CHANGELOG-SCREENSHOT.md` — this file.
- `frontend/README.md` — documents how the frontend copy is built
  (client source copied into this folder; the original artifact
  source was never edited).
