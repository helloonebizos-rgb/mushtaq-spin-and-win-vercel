-- 0007_payment_screenshot.sql — Postgres port.
--
-- Payment proof changes from a typed Easypaisa Transaction ID to a
-- payment screenshot: Easypaisa gives the sender and the receiver
-- different Transaction IDs for the same payment, so a TID can never
-- be matched against the owner's statement. From here on the player
-- uploads a photo of the Rs 100 payment; the owner checks the
-- screenshot against the real payment in their own Easypaisa account
-- (amount, time, sender number) and taps Verify.
--
-- payment_attempts.payment_screenshot: the compressed JPEG/PNG as a
--   data URL (max 500 KB of image bytes, enforced server-side).
-- payment_attempts.screenshot_hash: SHA-256 of the image bytes — the
--   same screenshot can never buy a second spin from a different
--   WhatsApp number.
-- spins.payment_screenshot / spins.payment_attempt_id: the proof is
--   copied onto the spin row when the spin plays, so the admin
--   entries list can show it next to the spin.
-- payment_attempts.easypaisa_tid becomes nullable: old rows keep
--   their TID, new rows have none.
ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS payment_screenshot TEXT;
ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS screenshot_hash TEXT;
ALTER TABLE payment_attempts ALTER COLUMN easypaisa_tid DROP NOT NULL;
ALTER TABLE spins ADD COLUMN IF NOT EXISTS payment_screenshot TEXT;
ALTER TABLE spins ADD COLUMN IF NOT EXISTS payment_attempt_id BIGINT;
