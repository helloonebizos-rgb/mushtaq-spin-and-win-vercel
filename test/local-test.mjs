// Local test suite for the Vercel port — no credentials, no deploy.
//
// What it does:
//   1. Creates an in-memory Postgres (pg-mem) and applies the REAL
//      supabase/migrations/*.sql files in order.
//   2. Injects that pool into the API layer (api/lib/db.js _setPool).
//   3. Starts a local HTTP server that mounts the REAL Vercel handlers
//      (api/actions.js, api/health.js) plus static serving of public/
//      exactly like Vercel would (rewrites /actions -> /api/actions).
//   4. Runs the full payment -> verify -> spin -> reject -> free-spin
//      -> lockout flow against it, mirroring the standalone 39-check
//      suite, and verifies the 106-product catalog against the assets.
//
// Run:  npm test
// Exit code is non-zero if any check fails.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { newDb } from "pg-mem";
import { _setPool } from "../api/lib/db.js";
import actionsHandler from "../api/actions.js";
import healthHandler from "../api/health.js";
import { CATALOG } from "../api/lib/catalog.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");
const PUBLIC_DIR = path.join(ROOT, "public");
const MIGRATIONS_DIR = path.join(ROOT, "supabase", "migrations");

const PLAYER = {
  player_name: "Test Player",
  whatsapp: "03001234567",
  email: "test@example.com",
  address: "House 1, Street 2, Lahore",
};
const OTHER_WHATSAPP = "03007654321";
const TEST_CODE = "TESTCODE123";
const TEST_PIN = "123456";

// Test payment screenshots: the server validates the data-URL shape
// (image/jpeg or image/png, base64, <= 500 KB decoded) and the SHA-256
// of the bytes — it does not decode pixels, so small synthetic payloads
// stand in for real compressed photos here. Each helper makes a
// distinct screenshot so duplicate detection can be tested.
const shot = (n) =>
  "data:image/jpeg;base64," +
  Buffer.from(`fake-payment-screenshot-${n}-` + "x".repeat(120)).toString("base64");
const SHOT_A = shot("A");
const SHOT_B = shot("B");
const SHOT_C = shot("C");
const SHOT_D = shot("D");
const SHOT_E = shot("E");
const OVERSIZED_SHOT =
  "data:image/jpeg;base64," + Buffer.alloc(600 * 1024, 7).toString("base64");

// Test TIDs: one distinct TID per paid flow, so the one-TID-one-spin
// rule can be tested without cross-talk. JazzCash TIDs are 10 digits;
// 11-digit (Easypaisa-era) and 12-digit TIDs must also be accepted.
const TID_A = "11111111111";
const TID_B = "22222222222";
const TID_C = "33333333333";
const TID_D = "44444444444";
const TID_10 = "9876543210";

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
  // --- 1. In-memory Postgres + real migrations -------------------------
  const mem = newDb();
  const { Pool } = mem.adapters.createPg();
  const pool = new Pool();
  const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();
  for (const f of files) {
    await pool.query(fs.readFileSync(path.join(MIGRATIONS_DIR, f), "utf8"));
  }
  // The consolidated schema.sql must also parse cleanly on a fresh DB.
  const mem2 = newDb();
  const { Pool: Pool2 } = mem2.adapters.createPg();
  const pool2 = new Pool2();
  await pool2.query(fs.readFileSync(path.join(ROOT, "supabase", "schema.sql"), "utf8"));
  const setupRow = await pool2.query("SELECT * FROM admin_setup WHERE id = 1");
  check("schema.sql applies cleanly and seeds admin_setup", setupRow.rows.length === 1);
  check(
    "schema.sql setup hash matches standalone migration 0004",
    setupRow.rows[0]?.code_hash ===
      "41134f4aa18146ce82a9d97706c5dbd1e6e7429cad3c53a60b453c0ecfc5a3f6",
  );
  await pool2.end();

  _setPool(pool);

  // --- 2. Local server mounting the real handlers ----------------------
  const MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".jpg": "image/jpeg",
  };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://localhost");
    const pathname = decodeURIComponent(url.pathname);
    const resLike = {
      status(code) {
        res.statusCode = code;
        return this;
      },
      json(obj) {
        const body = JSON.stringify(obj);
        res.setHeader("content-type", "application/json; charset=utf-8");
        res.end(body);
      },
    };
    if (pathname === "/health") return healthHandler(req, resLike);
    if (pathname === "/actions") {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        req.body = Buffer.concat(chunks).toString("utf8");
        actionsHandler(req, resLike).catch(() => {
          if (!res.writableEnded) resLike.status(400).json({ error: "Something went wrong." });
        });
      });
      return;
    }
    if (req.method !== "GET") {
      res.statusCode = 405;
      res.end();
      return;
    }
    const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
    if (!filePath.startsWith(PUBLIC_DIR) || !fs.existsSync(filePath)) {
      res.statusCode = 404;
      res.end("Not found.");
      return;
    }
    res.setHeader("content-type", MIME[path.extname(filePath).toLowerCase()] || "application/octet-stream");
    res.end(fs.readFileSync(filePath));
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
  const postRaw = async (raw, method = "POST") => {
    const r = await fetch(`${base}/actions`, {
      method,
      headers: { "content-type": "application/json" },
      body: raw,
    });
    return { status: r.status, body: await r.json().catch(() => null) };
  };

  // Helper: full paid-spin flow for one TID + screenshot (submit -> pending -> verify -> spin).
  const paidSpin = async (screenshot, tid, overrides = {}) => {
    const args = { ...PLAYER, easypaisa_tid: tid, payment_screenshot: screenshot, ...overrides };
    const first = await post("spin", args);
    check(`spin ${screenshot.slice(-12)} -> payment_pending`, first.status === 200 && first.body.data?.result === "payment_pending", JSON.stringify(first.body));
    const pend = await post("adminPendingPayments", { pin: TEST_PIN });
    const attempt = pend.body.data?.pending?.find((p) => p.whatsapp === args.whatsapp);
    check(`adminPendingPayments lists ${args.whatsapp} with TID + screenshot + JazzCash method`, !!attempt && attempt.easypaisa_tid === tid && attempt.payment_screenshot === screenshot && attempt.payment_method === "jazzcash", JSON.stringify(pend.body.data?.pending));
    const verify = await post("adminVerifyPayment", { pin: TEST_PIN, attempt_id: attempt?.id });
    check(`adminVerifyPayment ${args.whatsapp}`, verify.status === 200 && verify.body.data?.ok === true, JSON.stringify(verify.body));
    const status = await post("checkPaymentStatus", { whatsapp: args.whatsapp });
    check(`checkPaymentStatus ${args.whatsapp} -> verified`, status.body.data?.status === "verified", JSON.stringify(status.body));
    const played = await post("spin", args);
    return played;
  };

  console.log("== static + health ==");
  const home = await fetch(`${base}/`);
  const homeText = await home.text();
  check("GET / -> 200, Spin & Win title", home.status === 200 && homeText.includes("Spin &amp; Win"));
  check("GET / has no 'demo' wording", !/demo/i.test(homeText));
  const adminPage = await fetch(`${base}/admin.html`);
  const adminText = await adminPage.text();
  check("GET /admin.html -> 200, Owner Admin", adminPage.status === 200 && adminText.includes("Owner Admin"));
  check("GET /admin.html has no 'demo' wording", !/demo/i.test(adminText));
  const health = await fetch(`${base}/health`);
  check("GET /health -> {ok:true}", health.status === 200 && (await health.json()).ok === true);
  const jpg = await fetch(`${base}/assets/gold-baguette-anklet-9y7nxgss.jpg`);
  check("GET product JPG -> 200 image/jpeg", jpg.status === 200 && (jpg.headers.get("content-type") || "").includes("image/jpeg"));
  const getActions = await fetch(`${base}/actions`);
  check("GET /actions -> 405", getActions.status === 405);

  console.log("== catalog ==");
  check("catalog has 106 products", CATALOG.length === 106, `got ${CATALOG.length}`);
  check("catalog ids unique", new Set(CATALOG.map((p) => p.id)).size === 106);
  const assetFiles = fs.readdirSync(path.join(PUBLIC_DIR, "assets")).filter((f) => f.endsWith(".jpg"));
  check("106 product JPGs in public/assets", assetFiles.length === 106, `got ${assetFiles.length}`);
  const missing = CATALOG.filter((p) => !assetFiles.some((f) => f.startsWith(`${p.id}-`)));
  check("every catalog id has a matching JPG", missing.length === 0, missing.map((p) => p.id).join(","));

  console.log("== player flow ==");
  const state0 = await post("getState", {});
  check("getState fresh -> recent_winners []", state0.status === 200 && Array.isArray(state0.body.data?.recent_winners) && state0.body.data.recent_winners.length === 0);
  const free0 = await post("checkFreeSpins", { whatsapp: PLAYER.whatsapp });
  check("checkFreeSpins new number -> 0", free0.body.data?.balance === 0);
  const noShot = await post("spin", { ...PLAYER, easypaisa_tid: TID_A });
  check("spin without screenshot -> 400, screenshot required", noShot.status === 400 && /screenshot/i.test(noShot.body.error || ""), JSON.stringify(noShot.body));
  const noTid = await post("spin", { ...PLAYER, payment_screenshot: SHOT_A });
  check("spin with screenshot but no TID -> 400, TID required", noTid.status === 400 && /Transaction ID/i.test(noTid.body.error || ""), JSON.stringify(noTid.body));
  const shortTid = await post("spin", { ...PLAYER, payment_screenshot: SHOT_A, easypaisa_tid: "12345" });
  check("spin short TID -> 400, 10 to 12-digit", shortTid.status === 400 && /10 to 12-digit/.test(shortTid.body.error || ""), JSON.stringify(shortTid.body));
  const longTid = await post("spin", { ...PLAYER, payment_screenshot: SHOT_A, easypaisa_tid: "1234567890123" });
  check("spin 13-digit TID -> 400, 10 to 12-digit", longTid.status === 400 && /10 to 12-digit/.test(longTid.body.error || ""), JSON.stringify(longTid.body));
  const badShot = await post("spin", { ...PLAYER, easypaisa_tid: TID_A, payment_screenshot: "data:text/plain;base64,SGVsbG8=" });
  check("spin non-image screenshot -> 400", badShot.status === 400 && /not a photo/i.test(badShot.body.error || ""), JSON.stringify(badShot.body));
  const bigShot = await post("spin", { ...PLAYER, easypaisa_tid: TID_A, payment_screenshot: OVERSIZED_SHOT });
  check("spin oversized screenshot -> 400 too large", bigShot.status === 400 && /too large/i.test(bigShot.body.error || ""), JSON.stringify(bigShot.body));
  const badEmail = await post("spin", { ...PLAYER, easypaisa_tid: TID_A, payment_screenshot: SHOT_A, email: "not-an-email" });
  check("spin invalid email -> 400", badEmail.status === 400 && /valid email/.test(badEmail.body.error || ""));
  const badAddr = await post("spin", { ...PLAYER, easypaisa_tid: TID_A, payment_screenshot: SHOT_A, address: "short" });
  check("spin short address -> 400", badAddr.status === 400);
  const badName = await post("spin", { ...PLAYER, easypaisa_tid: TID_A, payment_screenshot: SHOT_A, player_name: "A" });
  check("spin 1-char name -> 400", badName.status === 400);

  console.log("== admin setup ==");
  const status0 = await post("adminStatus", {});
  check("adminStatus -> pin_set false", status0.body.data?.pin_set === false);
  const wrongCode = await post("adminSetupPin", { setup_code: "WRONGCODE123", pin: TEST_PIN });
  check("adminSetupPin wrong code -> 400", wrongCode.status === 400 && /Wrong setup code/.test(wrongCode.body.error || ""));
  // Point the setup row at a known test code (same hash scheme as migration 0004).
  const testSalt = "testsalt12345678";
  const testHash = crypto.createHash("sha256").update(`${testSalt}:${TEST_CODE}`, "utf8").digest("hex");
  await pool.query("UPDATE admin_setup SET salt = $1, code_hash = $2 WHERE id = 1", [testSalt, testHash]);
  const setupOk = await post("adminSetupPin", { setup_code: TEST_CODE, pin: TEST_PIN });
  check("adminSetupPin test code + PIN -> ok", setupOk.status === 200 && setupOk.body.data?.ok === true, JSON.stringify(setupOk.body));
  const status1 = await post("adminStatus", {});
  check("adminStatus -> pin_set true", status1.body.data?.pin_set === true);
  const setupAgain = await post("adminSetupPin", { setup_code: TEST_CODE, pin: "654321" });
  check("adminSetupPin twice -> 400 already set", setupAgain.status === 400 && /already set/.test(setupAgain.body.error || ""));

  console.log("== paid spin 1 (verify -> spin) ==");
  const played1 = await paidSpin(SHOT_A, TID_A);
  check(
    "spin verified payment -> spin_number 1, 3 symbols",
    played1.status === 200 && played1.body.data?.spin_number === 1 && played1.body.data?.symbols?.length === 3,
    JSON.stringify(played1.body),
  );
  const used1 = await post("checkPaymentStatus", { whatsapp: PLAYER.whatsapp });
  check("checkPaymentStatus after spin -> used", used1.body.data?.status === "used");
  const replay = await post("spin", { ...PLAYER, easypaisa_tid: TID_A, payment_screenshot: SHOT_A });
  check("re-spin same screenshot -> already used error", replay.status === 400 && /already been used/.test(replay.body.error || ""));
  const tidReplay = await post("spin", { ...PLAYER, easypaisa_tid: TID_A, payment_screenshot: SHOT_B });
  check("re-spin same TID, new screenshot -> TID already used error", tidReplay.status === 400 && /Transaction ID has already been used/.test(tidReplay.body.error || ""), JSON.stringify(tidReplay.body));

  console.log("== screenshot binding ==");
  // A 10-digit JazzCash TID is valid: submit it on a dedicated number,
  // see it pending with the JazzCash method, then reject it to keep
  // the DB tidy.
  const TEN_DIGIT_WHATSAPP = "03009991111";
  const tenDigit = await post("spin", { ...PLAYER, whatsapp: TEN_DIGIT_WHATSAPP, easypaisa_tid: TID_10, payment_screenshot: SHOT_E });
  check("spin 10-digit TID -> payment_pending", tenDigit.status === 200 && tenDigit.body.data?.result === "payment_pending", JSON.stringify(tenDigit.body));
  const pend10 = await post("adminPendingPayments", { pin: TEST_PIN });
  const attempt10 = pend10.body.data?.pending?.find((p) => p.whatsapp === TEN_DIGIT_WHATSAPP);
  check("10-digit attempt carries JazzCash method", attempt10?.payment_method === "jazzcash" && attempt10?.easypaisa_tid === TID_10, JSON.stringify(attempt10));
  const rej10 = await post("adminRejectPayment", { pin: TEST_PIN, attempt_id: attempt10?.id });
  check("reject 10-digit attempt -> ok", rej10.status === 200 && rej10.body.data?.ok === true);
  const first2 = await post("spin", { ...PLAYER, easypaisa_tid: TID_B, payment_screenshot: SHOT_B });
  check("spin screenshot B -> payment_pending", first2.body.data?.result === "payment_pending");
  const wrongNumber = await post("spin", { ...PLAYER, whatsapp: OTHER_WHATSAPP, easypaisa_tid: TID_B, payment_screenshot: SHOT_B });
  check("same screenshot, different WhatsApp -> already used error", wrongNumber.status === 400 && /different WhatsApp/.test(wrongNumber.body.error || ""), JSON.stringify(wrongNumber.body));
  const wrongNumberTid = await post("spin", { ...PLAYER, whatsapp: OTHER_WHATSAPP, easypaisa_tid: TID_B, payment_screenshot: SHOT_C });
  check("same TID, different WhatsApp -> different number error", wrongNumberTid.status === 400 && /different WhatsApp/.test(wrongNumberTid.body.error || ""), JSON.stringify(wrongNumberTid.body));
  const statusWrong = await post("checkPaymentStatus", { whatsapp: OTHER_WHATSAPP });
  check("checkPaymentStatus from wrong number -> none", statusWrong.body.data?.status === "none");

  console.log("== forced bonus -> free spins ==");
  const forceBonus = await post("adminControl", { pin: TEST_PIN, control: "force_bonus_freespin" });
  check("adminControl force_bonus_freespin -> ok", forceBonus.status === 200 && forceBonus.body.data?.ok === true);
  const pend2 = await post("adminPendingPayments", { pin: TEST_PIN });
  const attempt2 = pend2.body.data?.pending?.find((p) => p.whatsapp === PLAYER.whatsapp);
  await post("adminVerifyPayment", { pin: TEST_PIN, attempt_id: attempt2?.id });
  const played2 = await post("spin", { ...PLAYER, easypaisa_tid: TID_B, payment_screenshot: SHOT_B });
  check(
    "forced bonus_freespin -> 3 free spins awarded",
    played2.status === 200 && played2.body.data?.result === "bonus_freespin" && played2.body.data?.free_spins_awarded === 3,
    JSON.stringify(played2.body),
  );
  const freeAfter = await post("checkFreeSpins", { whatsapp: PLAYER.whatsapp });
  check("checkFreeSpins -> balance 3", freeAfter.body.data?.balance === 3, JSON.stringify(freeAfter.body));
  const freePlay = await post("spin", { ...PLAYER, use_free_spin: true });
  check("free spin plays without screenshot", freePlay.status === 200 && ["miss", "near_miss", "bonus_diamond", "bonus_freespin", "product_win"].includes(freePlay.body.data?.result), JSON.stringify(freePlay.body));
  const freeAfter2 = await post("checkFreeSpins", { whatsapp: PLAYER.whatsapp });
  check("free spin consumes 1 credit -> balance 2", freeAfter2.body.data?.balance === 2, JSON.stringify(freeAfter2.body));
  const freeNone = await post("spin", { ...PLAYER, whatsapp: OTHER_WHATSAPP, use_free_spin: true });
  check("free spin with no balance -> error", freeNone.status === 400 && /no free spin/.test(freeNone.body.error || ""));

  console.log("== reject flow ==");
  const first3 = await post("spin", { ...PLAYER, easypaisa_tid: TID_C, payment_screenshot: SHOT_C });
  check("spin screenshot C -> payment_pending", first3.body.data?.result === "payment_pending");
  const pend3 = await post("adminPendingPayments", { pin: TEST_PIN });
  const attempt3 = pend3.body.data?.pending?.find((p) => p.whatsapp === PLAYER.whatsapp);
  const rejected = await post("adminRejectPayment", { pin: TEST_PIN, attempt_id: attempt3?.id });
  check("adminRejectPayment -> ok", rejected.status === 200 && rejected.body.data?.ok === true);
  const statusRej = await post("checkPaymentStatus", { whatsapp: PLAYER.whatsapp });
  check("checkPaymentStatus rejected payment -> rejected", statusRej.body.data?.status === "rejected", JSON.stringify(statusRej.body));
  const spinRej = await post("spin", { ...PLAYER, easypaisa_tid: TID_C, payment_screenshot: SHOT_C });
  check("spin rejected payment -> could not be verified", spinRej.status === 400 && /could not be verified/.test(spinRej.body.error || ""));

  console.log("== forced product win ==");
  const forceProduct = await post("adminControl", { pin: TEST_PIN, control: "force_product" });
  check("adminControl force_product -> ok", forceProduct.status === 200);
  const playedWin = await paidSpin(SHOT_D, TID_D);
  check(
    "forced product win -> 3 identical product symbols + prize name",
    playedWin.status === 200 &&
      playedWin.body.data?.result === "product_win" &&
      playedWin.body.data?.symbols?.length === 3 &&
      playedWin.body.data.symbols[0] === playedWin.body.data.symbols[1] &&
      playedWin.body.data.symbols[1] === playedWin.body.data.symbols[2] &&
      typeof playedWin.body.data?.prize_product_name === "string" &&
      playedWin.body.data.prize_product_name.length > 0,
    JSON.stringify(playedWin.body),
  );
  const stateAfterWin = await post("getState", {});
  check(
    "getState recent_winners includes the product win",
    (stateAfterWin.body.data?.recent_winners || []).some((w) => w.kind === "product_win"),
    JSON.stringify(stateAfterWin.body.data),
  );
  const clearForce = await post("adminControl", { pin: TEST_PIN, control: "clear_force" });
  check("adminControl clear_force -> ok", clearForce.status === 200);

  console.log("== admin data + modes ==");
  const data = await post("adminData", { pin: TEST_PIN });
  check("adminData totals: paid_spins * 100 == collected_rs", data.body.data?.collected_rs === data.body.data?.paid_spins * 100, JSON.stringify(data.body.data));
  check("adminData paid_spins == 3", data.body.data?.paid_spins === 3, JSON.stringify(data.body.data));
  check("adminData tid_verification == manual", data.body.data?.tid_verification === "manual");
  check("adminData outstanding_free_spins == 2", data.body.data?.outstanding_free_spins === 2, JSON.stringify(data.body.data));
  const paidEntry = (data.body.data?.entries || []).find((e) => !e.is_free_spin);
  check("adminData paid entry carries its payment screenshot", typeof paidEntry?.payment_screenshot === "string" && paidEntry.payment_screenshot.startsWith("data:image/jpeg;base64,"), JSON.stringify(paidEntry));
  check("adminData paid entries carry their TIDs", (data.body.data?.entries || []).filter((e) => !e.is_free_spin).every((e) => typeof e.easypaisa_tid === "string" && /^\d{10,12}$/.test(e.easypaisa_tid)), JSON.stringify((data.body.data?.entries || []).map((e) => e.easypaisa_tid)));
  check("adminData paid entries carry payment_method jazzcash", (data.body.data?.entries || []).filter((e) => !e.is_free_spin).every((e) => e.payment_method === "jazzcash"), JSON.stringify((data.body.data?.entries || []).map((e) => e.payment_method)));
  check("adminData has an entry with TID_D", (data.body.data?.entries || []).some((e) => e.easypaisa_tid === TID_D), JSON.stringify((data.body.data?.entries || []).map((e) => e.easypaisa_tid)));
  const freeEntry = (data.body.data?.entries || []).find((e) => e.is_free_spin);
  check("adminData free-spin entry has no payment screenshot", freeEntry?.payment_screenshot === null || freeEntry?.payment_screenshot === undefined, JSON.stringify(freeEntry));
  const wrongPin = await post("adminData", { pin: "000000" });
  check("adminData wrong PIN -> 400", wrongPin.status === 400 && /Wrong admin PIN/.test(wrongPin.body.error || ""));
  const badLimit = await post("adminData", { pin: TEST_PIN, limit: 500 });
  check("adminData limit 500 -> 400", badLimit.status === 400);
  const modeAuto = await post("adminControl", { pin: TEST_PIN, control: "tid_mode_auto" });
  check("tid_mode_auto -> ok", modeAuto.status === 200);
  const dataAuto = await post("adminData", { pin: TEST_PIN });
  check("adminData shows tid_verification auto", dataAuto.body.data?.tid_verification === "auto");
  await post("adminControl", { pin: TEST_PIN, control: "tid_mode_manual" });
  const dataManual = await post("adminData", { pin: TEST_PIN });
  check("tid_mode_manual restores manual", dataManual.body.data?.tid_verification === "manual");
  const unknownControl = await post("adminControl", { pin: TEST_PIN, control: "explode" });
  check("adminControl unknown -> 400", unknownControl.status === 400);
  const badVerify = await post("adminVerifyPayment", { pin: TEST_PIN, attempt_id: 99999 });
  check("adminVerifyPayment missing id -> 400", badVerify.status === 400);

  console.log("== envelope errors ==");
  const unknown = await post("noSuchAction", {});
  check("unknown action -> 400 Unknown action", unknown.status === 400 && /Unknown action/.test(unknown.body.error || ""));
  const malformed = await postRaw("{not json");
  check("malformed JSON -> 400 Invalid request", malformed.status === 400 && /Invalid request/.test(malformed.body?.error || ""));
  const unknownNumber = await post("checkPaymentStatus", { whatsapp: "03009998888" });
  check("checkPaymentStatus unknown number -> none", unknownNumber.body.data?.status === "none");

  console.log("== admin lockout (last — it locks the DB) ==");
  for (let i = 1; i <= 4; i++) {
    const r = await post("adminData", { pin: "000000" });
    check(`wrong PIN attempt ${i} -> Wrong admin PIN`, r.status === 400 && /Wrong admin PIN/.test(r.body.error || ""));
  }
  const fifth = await post("adminData", { pin: "000000" });
  check("5th wrong PIN -> locked for 10 minutes", fifth.status === 400 && /locked for 10 minutes/.test(fifth.body.error || ""), JSON.stringify(fifth.body));
  const whileLocked = await post("adminData", { pin: TEST_PIN });
  check("correct PIN while locked -> locked error", whileLocked.status === 400 && /locked for/.test(whileLocked.body.error || ""));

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
