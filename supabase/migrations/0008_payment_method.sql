-- 0008_payment_method.sql — Postgres port.
--
-- The game now takes JazzCash only (number 03249887527, Till ID
-- 981786438, QR). The payment method is stored on every payment
-- attempt and on the spin it unlocks, so the admin list can show a
-- JazzCash badge next to the TID and screenshot. Easypaisa-era rows
-- have no method (NULL) — nothing is backfilled.
ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS payment_method TEXT;
ALTER TABLE spins ADD COLUMN IF NOT EXISTS payment_method TEXT;
