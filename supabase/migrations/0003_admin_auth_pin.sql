-- 0003_admin_auth_pin.sql — Postgres port of the standalone migration.
CREATE TABLE admin_auth (
  id INTEGER PRIMARY KEY,
  pin_hash TEXT NOT NULL,
  salt TEXT NOT NULL
);
