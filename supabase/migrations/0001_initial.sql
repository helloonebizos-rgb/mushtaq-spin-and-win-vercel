-- 0001_initial.sql — Postgres port of the standalone migration.
-- (The `entries` table is a leftover from the first prototype; it is
-- dropped again by 0002, exactly as in the standalone version.)
CREATE TABLE entries (
  id BIGSERIAL PRIMARY KEY,
  text TEXT NOT NULL,
  created_at BIGINT NOT NULL
);
