-- 0005_tid_verification_and_payment_attempts.sql — Postgres port.
ALTER TABLE campaign_state ADD COLUMN tid_verification TEXT NOT NULL DEFAULT 'manual';

CREATE TABLE payment_attempts (
  id BIGSERIAL PRIMARY KEY,
  player_name TEXT NOT NULL,
  whatsapp TEXT NOT NULL,
  address TEXT NOT NULL,
  easypaisa_tid TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at BIGINT NOT NULL
);
