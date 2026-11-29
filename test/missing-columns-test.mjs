// Missing-column tolerance test — runs in its OWN process (separate
// from local-test.mjs) because the backend caches the migration-0007
// column probe per process.
//
// What it proves: on a database that has migrations 0001–0006 only
// (migrations 0007 AND 0008 NOT run yet — the state of the live
// database right after this code deploys and before the owner runs
// the migrations), a paid spin with TID + screenshot still works end
// to end: the payment is recorded and verified and the spin plays;
// only the screenshot itself (and the payment method) is not stored.
// Nothing crashes, nothing is lost.
//
// Run:  node test/missing-columns-test.mjs
// Exit code is non-zero if any check fails.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { newDb } from "pg-mem";
import { _setPool } from "../api/lib/db.js";
import actionsHandler from "../api/actions.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");
const MIGRATIONS_DIR = path.join(ROOT, "supabase", "migrations");

const PLAYER = {
  player_name: "Tolerance Player",
  whatsapp: "03001112222",
  email: "tolerance@example.com",
  address: "House 9, Street 3, Karachi",
};
const SHOT =
  "data:image/jpeg;base64," +
  Buffer.from("tolerance-screenshot-" + "y".repeat(80)).toString("base64");
const TID = "55555555555";

let passed = 0;
let failed = 0;
const failures = [];
function check(name, cond, extra = "") {
  if (cond) {
    passed++;
    console.log(`  ok   ${name}`);
  } else {
    failed++;
    failures.push(name);
    console.log(`  FAIL ${name} ${extra}`);
  }
}

async function main() {
  // DB with migrations 0001-0006 ONLY — no payment_screenshot and no
  // payment_method columns.
  const mem = newDb();
  const { Pool } = mem.adapters.createPg();
  const pool = new Pool();
  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql") && !f.startsWith("0007") && !f.startsWith("0008"))
    .sort();
  for (const f of files) {
    await pool.query(fs.readFileSync(path.join(MIGRATIONS_DIR, f), "utf8"));
  }
  const cols = await pool.query(
    "SELECT column_name FROM information_schema.columns WHERE table_name = 'payment_attempts'",
  );
  check(
    "pre-0007 DB has no payment_screenshot column",
    !cols.rows.some((r) => r.column_name === "payment_screenshot"),
  );
  check(
    "pre-0008 DB has no payment_method column",
    !cols.rows.some((r) => r.column_name === "payment_method"),
  );

  _setPool(pool);
  const server = http.createServer(async (req, res) => {
    const resLike = {
      status(code) {
        res.statusCode = code;
        return this;
      },
      json(obj) {
        res.setHeader("content-type", "application/json; charset=utf-8");
        res.end(JSON.stringify(obj));
      },
    };
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      req.body = Buffer.concat(chunks).toString("utf8");
      actionsHandler(req, resLike).catch(() => {
        if (!res.writableEnded) resLike.status(400).json({ error: "Something went wrong." });
      });
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (action, args) => {
    const r = await fetch(`${base}/actions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action, args }),
    });
    return { status: r.status, body: await r.json() };
  };

  console.log("== missing-column tolerance (no migrations 0007/0008) ==");
  // Admin PIN setup needs the real migration-0004 setup row.
  const setupOk = await post("adminSetupPin", { setup_code: "TESTCODE123", pin: "123456" });
  check("adminSetupPin without 0007 -> 400 wrong code (setup row is the shipped one)", setupOk.status === 400, JSON.stringify(setupOk.body));
  // Point the setup row at a known test code (same hash scheme as migration 0004).
  const { createHash } = await import("node:crypto");
  const testHash = createHash("sha256").update("testsalt12345678:TESTCODE123", "utf8").digest("hex");
  await pool.query("UPDATE admin_setup SET salt = $1, code_hash = $2 WHERE id = 1", [
    "testsalt12345678",
    testHash,
  ]);
  const setupOk2 = await post("adminSetupPin", { setup_code: "TESTCODE123", pin: "123456" });
  check("adminSetupPin test code -> ok", setupOk2.status === 200, JSON.stringify(setupOk2.body));

  const first = await post("spin", { ...PLAYER, easypaisa_tid: TID, payment_screenshot: SHOT });
  check("spin with TID + screenshot, no 0007 columns -> payment_pending (not a crash)", first.status === 200 && first.body.data?.result === "payment_pending", JSON.stringify(first.body));
  const pend = await post("adminPendingPayments", { pin: "123456" });
  const attempt = pend.body.data?.pending?.find((p) => p.whatsapp === PLAYER.whatsapp);
  check("pending payment recorded without screenshot columns", !!attempt, JSON.stringify(pend.body.data));
  check("pending row reports no screenshot (columns missing)", attempt?.payment_screenshot === null || attempt?.payment_screenshot === undefined, JSON.stringify(attempt));
  check("pending row has no payment_method (columns missing)", attempt?.payment_method === null || attempt?.payment_method === undefined, JSON.stringify(attempt));
  check("pending row still carries its TID (column always existed)", attempt?.easypaisa_tid === TID, JSON.stringify(attempt));
  const verify = await post("adminVerifyPayment", { pin: "123456", attempt_id: attempt?.id });
  check("adminVerifyPayment without 0007 -> ok", verify.status === 200 && verify.body.data?.ok === true, JSON.stringify(verify.body));
  const played = await post("spin", { ...PLAYER, easypaisa_tid: TID, payment_screenshot: SHOT });
  check("spin after verify, no 0007 columns -> plays, 3 symbols", played.status === 200 && played.body.data?.symbols?.length === 3, JSON.stringify(played.body));
  const data = await post("adminData", { pin: "123456" });
  check("adminData paid_spins == 1 without 0007", data.body.data?.paid_spins === 1, JSON.stringify(data.body.data));

  server.close();
  await pool.end();
  console.log(`\n${passed} passed, ${failed} failed.`);
  if (failed > 0) {
    console.log("Failed checks:", failures.join(" | "));
    process.exit(1);
  }
}

main().catch((e) => {
  console.error("TEST CRASH:", e);
  process.exit(1);
});
