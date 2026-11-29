-- 0006_player_email_on_spins_and_payment_attempts.sql — Postgres port.
ALTER TABLE spins ADD COLUMN email TEXT;
ALTER TABLE payment_attempts ADD COLUMN email TEXT;
