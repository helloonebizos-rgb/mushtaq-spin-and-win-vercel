-- Mushtaq & Sons Spin & Win — Supabase schema (consolidated, one paste).
--
-- HOW TO USE: Supabase Dashboard → your project → SQL Editor → New query
-- → paste this whole file → Run. Run it ONCE on a fresh project.
-- It is idempotent (IF NOT EXISTS / ON CONFLICT DO NOTHING), so running
-- it again will not duplicate anything or wipe data.
--
-- This is the same database as the standalone migrations 0001–0006,
-- ported to Postgres and merged into one file. The per-step files live
-- in supabase/migrations/ for reference.
--
-- IMPORTANT: the admin_setup hash below is IDENTICAL to the standalone
-- version, so the owner's existing one-time setup code still works.
-- Do not change it.

CREATE TABLE IF NOT EXISTS campaign_state (
  id INTEGER PRIMARY KEY,
  round_number INTEGER NOT NULL DEFAULT 1,
  spins_in_round INTEGER NOT NULL DEFAULT 0,
  product_win_spin INTEGER NOT NULL,
  bonus_spin_in_block INTEGER NOT NULL,
  bonus_kind TEXT NOT NULL DEFAULT 'diamond',
  force_next TEXT,
  tid_verification TEXT NOT NULL DEFAULT 'manual'
);

CREATE TABLE IF NOT EXISTS spins (
  id BIGSERIAL PRIMARY KEY,
  round_number INTEGER NOT NULL,
  spin_number INTEGER NOT NULL,
  player_name TEXT NOT NULL,
  whatsapp TEXT NOT NULL,
  address TEXT NOT NULL,
  easypaisa_tid TEXT,
  payment_method TEXT,
  payment_screenshot TEXT,
  payment_attempt_id BIGINT,
  is_free_spin INTEGER NOT NULL DEFAULT 0,
  result TEXT NOT NULL,
  symbols TEXT NOT NULL,
  prize_product_id TEXT,
  prize_product_name TEXT,
  free_spins_awarded INTEGER NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL,
  email TEXT
);

CREATE TABLE IF NOT EXISTS free_spin_credits (
  whatsapp TEXT PRIMARY KEY,
  player_name TEXT NOT NULL DEFAULT '',
  balance INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS admin_auth (
  id INTEGER PRIMARY KEY,
  pin_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until BIGINT
);

CREATE TABLE IF NOT EXISTS admin_setup (
  id INTEGER PRIMARY KEY,
  code_hash TEXT NOT NULL,
  salt TEXT NOT NULL
);

INSERT INTO admin_setup (id, code_hash, salt)
VALUES (1, '41134f4aa18146ce82a9d97706c5dbd1e6e7429cad3c53a60b453c0ecfc5a3f6', '4a1d6cdd53f8251e18caa8f300d0307c')
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS payment_attempts (
  id BIGSERIAL PRIMARY KEY,
  player_name TEXT NOT NULL,
  whatsapp TEXT NOT NULL,
  address TEXT NOT NULL,
  easypaisa_tid TEXT,
  payment_method TEXT,
  payment_screenshot TEXT,
  screenshot_hash TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at BIGINT NOT NULL,
  email TEXT
);
