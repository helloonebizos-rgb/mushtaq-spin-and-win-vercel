// Database access for Mushtaq & Sons Spin & Win on Vercel.
//
// The game runs on Vercel serverless functions with its data in
// Supabase Postgres. This module uses node-postgres (`pg`) against
// the Supabase *transaction pooler* connection string:
//
//   DATABASE_URL=postgres://postgres.<ref>:<password>@<host>:6543/postgres
//
// (Supabase Dashboard -> Settings -> Database -> Connection string ->
// Transaction pooler. Port 6543, NOT the direct 5432 port.)
//
// Why `pg` and not the Supabase REST client: a spin must be atomic —
// one TID = one spin, the controlled 1-in-1000 product win, the
// every-100 bonus, and the free-spin balance must all move together.
// Only a real Postgres transaction gives that. `pg` also lets the
// server logic stay a faithful port of the standalone server
// (same validation, same messages, same rules).
//
// POSTGRES_URL / SUPABASE_DATABASE_URL are accepted as aliases for
// DATABASE_URL (Vercel's Supabase integration sets POSTGRES_URL).
// SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are NOT needed by this
// implementation — nothing in the game uses Supabase Auth or Storage.
//
// `_setPool` is test-only: the local test suite injects an in-memory
// Postgres pool so the same code can be tested without credentials.

import pg from "pg";

let pool = null;

export function _setPool(p) {
  pool = p;
}

export function getPool() {
  if (pool) return pool;
  const connectionString =
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    process.env.SUPABASE_DATABASE_URL;
  if (!connectionString) {
    throw new Error(
      "DATABASE_URL is not set — add the Supabase pooler connection string in Vercel → Settings → Environment Variables.",
    );
  }
  pool = new pg.Pool({
    connectionString,
    // Supabase requires SSL. rejectUnauthorized:false is the standard
    // setting for the Supabase pooler (its certificate chain is not
    // in Node's default trust store).
    ssl: { rejectUnauthorized: false },
    max: 5,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 5_000,
  });
  return pool;
}

// Run fn inside one Postgres transaction. Mirrors tx() in the
// standalone server: BEGIN, run, COMMIT, or ROLLBACK on any error.
// `fn` receives a client-like object with a single method:
//   query(text, values) -> { rows }
export async function withTx(poolArg, fn) {
  const client = await poolArg.connect();
  try {
    await client.query("BEGIN");
    const out = await fn({ query: (text, values) => client.query(text, values) });
    await client.query("COMMIT");
    return out;
  } catch (e) {
    try {
      await client.query("ROLLBACK");
    } catch {
      /* already rolled back */
    }
    throw e;
  } finally {
    client.release();
  }
}
