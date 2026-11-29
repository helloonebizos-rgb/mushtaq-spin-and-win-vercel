// Generate (or replace) the one-time admin setup code for Spin & Win.
//
// Usage (DATABASE_URL must be set — see .env.example):
//   npm run generate-setup-code
//   node scripts/generate-setup-code.js --code MYCODE123
//
// What it does: replaces the admin_setup row (id = 1) with a salted
// SHA-256 hash of the new code, exactly like migration 0004 does.
// The code is printed ONCE — give it to the owner privately.
// It is never written to any file by this script.
//
// When to use it: only if the owner has lost the original setup code.
// If the admin PIN is already set, a setup code does nothing (the PIN
// is the only way in), and this script refuses to run.

import crypto from "node:crypto";
import pg from "pg";

function argValue(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : null;
}

function randomSetupCode() {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const bytes = crypto.randomBytes(16);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

function sha256Hex(input) {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

const connectionString =
  process.env.DATABASE_URL ||
  process.env.POSTGRES_URL ||
  process.env.SUPABASE_DATABASE_URL;
if (!connectionString) {
  console.error("DATABASE_URL is not set. Copy .env.example to .env and fill it in.");
  process.exit(1);
}

const code = (argValue("--code") || randomSetupCode()).toUpperCase();
if (code.length < 8 || code.length > 40) {
  console.error("Setup code must be 8–40 characters.");
  process.exit(1);
}

const pool = new pg.Pool({
  connectionString,
  ssl: { rejectUnauthorized: false },
  max: 1,
  connectionTimeoutMillis: 10_000,
});

try {
  const pinSet = await pool.query("SELECT id FROM admin_auth LIMIT 1");
  if (pinSet.rows[0]) {
    console.error(
      "The admin PIN is already set. A setup code cannot change it — use the existing PIN.",
    );
    process.exit(1);
  }
  const salt = crypto.randomBytes(16).toString("hex");
  await pool.query(
    "INSERT INTO admin_setup (id, code_hash, salt) VALUES (1, $1, $2) ON CONFLICT (id) DO UPDATE SET code_hash = excluded.code_hash, salt = excluded.salt",
    [sha256Hex(`${salt}:${code}`), salt],
  );
  console.log("New one-time admin setup code (give it to the owner privately, once):");
  console.log(code);
} finally {
  await pool.end();
}
