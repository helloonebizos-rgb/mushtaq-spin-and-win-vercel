// Mushtaq & Sons Spin & Win — all game + admin actions.
//
// Faithful async port of the standalone server's action handlers
// (server.js) from SQLite to Postgres (`pg`). Same validation limits,
// same error messages (the client shows them to the player, so every
// message stays plain English), same business rules:
//
//   - Rs 100 per spin, JazzCash 03249887527 (Till ID 981786438, QR),
//     pay first then spin.
//   - Payment proof is BOTH the 10 to 12-digit JazzCash Transaction ID
//     AND a PHOTO (screenshot) of the Rs 100 payment. JazzCash gives
//     the sender and the receiver different Transaction IDs for the
//     same payment, so a TID alone can never be matched against the
//     owner's statement — the screenshot is the proof the owner
//     checks against the real Rs 100 in their own JazzCash account
//     (amount, time, sender number) and the TID is kept on record
//     beside it. One screenshot = one spin, ever; one TID = one spin,
//     ever; the same screenshot or TID from a different WhatsApp
//     number is rejected. Manual verification ON by default: a spin
//     only unlocks after the owner presses Verify in admin; Reject
//     blocks the payment.
//   - Controlled winner system: 1 product win per 1000-spin round
//     (secret position 501–1000), 1 bonus per 100-spin block
//     (3 Diamond = 1 free spin, 3 Free Spins = 3 free spins).
//   - Free-spin credits per WhatsApp number.
//   - Admin PIN (6–12 chars) set once with the one-time setup code;
//     5 wrong PINs lock admin for 10 minutes.
//   - No "Demo" wording anywhere, no provider name anywhere.
//
// `db` is an object with:
//   query(text, values) -> Promise<{ rows }>   (pool or client)
//   tx(fn)              -> Promise<*>           (runs fn in a transaction)
// All handlers are async. Postgres returns BIGINT (count(*), sum(),
// created_at ms, locked_until ms, BIGSERIAL id) as strings, so every
// such value is coerced with Number() before use or return.

import crypto from "node:crypto";
import { CATALOG } from "./catalog.js";

const ROUND_SIZE = 1000;
const BLOCK_SIZE = 100;
const SPIN_PRICE_RS = 100;

const randInt = (min, max) => min + Math.floor(Math.random() * (max - min + 1));
const pick = (arr) => arr[randInt(0, arr.length - 1)];

function hashSecret(secret, salt) {
  return crypto.createHash("sha256").update(`${salt}:${secret}`, "utf8").digest("hex");
}

// --- Validation helpers (same limits as the standalone server) ---
function checkStr(value, min, max, message) {
  const s = typeof value === "string" ? value.trim() : "";
  if (s.length < min || s.length > max) throw new Error(message);
  return s;
}
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// --- Payment-screenshot validation + storage -----------------------------
// A payment screenshot arrives as a data URL (the player page compresses
// the photo to a JPEG, max 1200px wide, quality 0.8, before sending).
// The server still enforces its own limits: image data URLs only,
// at most 500 KB of decoded image bytes. The SHA-256 of the image bytes
// is stored beside it so the same screenshot can never buy a second
// spin from a different WhatsApp number.
const MAX_SCREENSHOT_BYTES = 500 * 1024;
const SCREENSHOT_RE = /^data:image\/(jpeg|png);base64,([A-Za-z0-9+/=]+)$/;

function parseScreenshot(value) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(
      "Please add a screenshot of your Rs 100 payment — a photo of the payment confirmation. No screenshot, no spin.",
    );
  }
  const m = SCREENSHOT_RE.exec(value.trim());
  if (!m) {
    throw new Error(
      "That file is not a photo — please upload a JPG or PNG screenshot of your Rs 100 payment.",
    );
  }
  let bytes;
  try {
    bytes = Buffer.from(m[2], "base64");
  } catch {
    throw new Error(
      "That screenshot could not be read — please try uploading the photo again.",
    );
  }
  if (bytes.length === 0) {
    throw new Error(
      "That screenshot could not be read — please try uploading the photo again.",
    );
  }
  if (bytes.length > MAX_SCREENSHOT_BYTES) {
    throw new Error(
      "That screenshot is too large — please use a smaller photo (under 500 KB).",
    );
  }
  const hash = crypto.createHash("sha256").update(bytes).digest("hex");
  return { dataUrl: value.trim(), hash };
}

// --- Payment-screenshot columns (migration 0007) -------------------------
// The screenshot columns may not exist yet on a database whose owner
// has not run migration 0007. The game must keep working there: a
// payment is still recorded and verified, only the screenshot itself
// is not stored and the same-screenshot check is skipped. A probe
// (cached per process) decides which shape to use; every statement
// that names the new columns goes through it.
let screenshotCols = null; // null = not probed yet
async function screenshotColumnsExist(db) {
  if (screenshotCols !== null) return screenshotCols;
  try {
    await db.query(
      "SELECT payment_screenshot, screenshot_hash FROM payment_attempts LIMIT 0",
    );
    await db.query("SELECT payment_screenshot, payment_attempt_id FROM spins LIMIT 0");
    screenshotCols = true;
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    if (e?.code === "42703" || /does not exist/i.test(msg)) screenshotCols = false;
    else throw e;
  }
  return screenshotCols;
}

// --- Payment-method columns (migration 0008) --------------------------
// Same tolerance as the screenshot columns: until the owner runs
// migration 0008, payments are recorded without a method and the
// admin badge simply has nothing to show. The method is always
// "jazzcash" for new payments — JazzCash is the only option now.
let paymentMethodCols = null; // null = not probed yet
async function paymentMethodColumnsExist(db) {
  if (paymentMethodCols !== null) return paymentMethodCols;
  try {
    await db.query("SELECT payment_method FROM payment_attempts LIMIT 0");
    await db.query("SELECT payment_method FROM spins LIMIT 0");
    paymentMethodCols = true;
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    if (e?.code === "42703" || /does not exist/i.test(msg)) paymentMethodCols = false;
    else throw e;
  }
  return paymentMethodCols;
}

// --- Controlled winner system state ---------------------------------------
async function loadState(db) {
  const { rows } = await db.query("SELECT * FROM campaign_state WHERE id = 1");
  if (rows[0]) return rows[0];
  const fresh = {
    id: 1,
    round_number: 1,
    spins_in_round: 0,
    product_win_spin: randInt(501, ROUND_SIZE),
    bonus_spin_in_block: randInt(1, BLOCK_SIZE),
    bonus_kind: pick(["diamond", "freespin"]),
    force_next: null,
    tid_verification: "manual",
  };
  await db.query(
    "INSERT INTO campaign_state (id, round_number, spins_in_round, product_win_spin, bonus_spin_in_block, bonus_kind, force_next, tid_verification) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (id) DO NOTHING",
    [
      fresh.id,
      fresh.round_number,
      fresh.spins_in_round,
      fresh.product_win_spin,
      fresh.bonus_spin_in_block,
      fresh.bonus_kind,
      fresh.force_next,
      fresh.tid_verification,
    ],
  );
  const again = await db.query("SELECT * FROM campaign_state WHERE id = 1");
  if (again.rows[0]) return again.rows[0];
  throw new Error("The game is starting up — please try again in a moment.");
}

function decideSymbols(result) {
  if (result === "product_win") {
    const p = pick(CATALOG);
    // Guard only so a spin can never crash server-side even if catalog
    // data were ever broken — it degrades to a Diamond bonus.
    if (!p) {
      return { symbols: ["diamond", "diamond", "diamond"], prizeId: null, prizeName: null, freeSpins: 1 };
    }
    return { symbols: [p.id, p.id, p.id], prizeId: p.id, prizeName: p.name, freeSpins: 0 };
  }
  if (result === "bonus_diamond") {
    return { symbols: ["diamond", "diamond", "diamond"], prizeId: null, prizeName: null, freeSpins: 1 };
  }
  if (result === "bonus_freespin") {
    return { symbols: ["freespin", "freespin", "freespin"], prizeId: null, prizeName: null, freeSpins: 3 };
  }
  if (result === "near_miss") {
    const a = pick(CATALOG);
    let b = pick(CATALOG);
    while (b.id === a.id) b = pick(CATALOG);
    const pairPos = randInt(0, 2);
    const symbols = [a.id, a.id, a.id];
    symbols[pairPos] = b.id;
    return { symbols, prizeId: null, prizeName: null, freeSpins: 0 };
  }
  // miss: three different products
  const chosen = [];
  while (chosen.length < 3) {
    const p = pick(CATALOG);
    if (!chosen.includes(p.id)) chosen.push(p.id);
  }
  return { symbols: chosen, prizeId: null, prizeName: null, freeSpins: 0 };
}

// --- Owner admin PIN gate ---------------------------------------------------
async function requireAdmin(db, pin) {
  const { rows } = await db.query("SELECT * FROM admin_auth WHERE id = 1");
  const auth = rows[0];
  if (!auth) {
    throw new Error("Admin PIN is not set yet — set the PIN with the owner setup code first.");
  }
  const now = Date.now();
  const lockedUntil = auth.locked_until === null || auth.locked_until === undefined
    ? null
    : Number(auth.locked_until);
  if (lockedUntil && lockedUntil > now) {
    const mins = Math.ceil((lockedUntil - now) / 60000);
    throw new Error(`Too many wrong attempts — admin is locked for ${mins} minutes.`);
  }
  if (hashSecret(pin, auth.salt) !== auth.pin_hash) {
    const attempts = Number(auth.failed_attempts) + 1;
    const lock = attempts >= 5;
    await db.query("UPDATE admin_auth SET failed_attempts = $1, locked_until = $2 WHERE id = 1", [
      lock ? 0 : attempts,
      lock ? now + 10 * 60 * 1000 : null,
    ]);
    throw new Error(
      lock
        ? "5 wrong attempts — admin is locked for 10 minutes."
        : "Wrong admin PIN — access denied.",
    );
  }
  if (Number(auth.failed_attempts) !== 0 || lockedUntil) {
    await db.query("UPDATE admin_auth SET failed_attempts = 0, locked_until = NULL WHERE id = 1");
  }
}

// --- Row mappers (DB snake_case -> API shape; created_at ms -> ISO) --------
function toPaymentAttemptRow(r) {
  return {
    id: Number(r.id),
    player_name: r.player_name,
    whatsapp: r.whatsapp,
    email: r.email,
    address: r.address,
    easypaisa_tid: r.easypaisa_tid ?? null,
    payment_method: r.payment_method ?? null,
    payment_screenshot: r.payment_screenshot ?? null,
    status: r.status,
    created_at: new Date(Number(r.created_at)).toISOString(),
  };
}

function toSpinRow(r) {
  return {
    id: Number(r.id),
    round_number: Number(r.round_number),
    spin_number: Number(r.spin_number),
    player_name: r.player_name,
    whatsapp: r.whatsapp,
    email: r.email,
    address: r.address,
    easypaisa_tid: r.easypaisa_tid ?? null,
    payment_method: r.payment_method ?? null,
    payment_screenshot: r.payment_screenshot ?? null,
    is_free_spin: Number(r.is_free_spin) === 1,
    result: r.result,
    symbols: JSON.parse(r.symbols),
    prize_product_name: r.prize_product_name,
    free_spins_awarded: Number(r.free_spins_awarded),
    created_at: new Date(Number(r.created_at)).toISOString(),
  };
}

// --- Public (player) actions ------------------------------------------------

async function getState(db) {
  await loadState(db);
  const { rows } = await db.query(
    "SELECT * FROM spins WHERE result IN ('product_win','bonus_diamond','bonus_freespin') ORDER BY id DESC LIMIT 8",
  );
  return {
    recent_winners: rows.map((r) => ({
      player_name: r.player_name,
      prize:
        r.result === "product_win"
          ? (r.prize_product_name ?? "Product")
          : r.result === "bonus_diamond"
            ? "3 Diamond — 1 Free Spin"
            : "3 Free Spins",
      kind: r.result,
      created_at: new Date(Number(r.created_at)).toISOString(),
    })),
  };
}

async function checkFreeSpins(db, args) {
  const whatsapp = checkStr(args.whatsapp, 7, 20, "Please enter a valid WhatsApp number.");
  const { rows } = await db.query(
    "SELECT balance FROM free_spin_credits WHERE whatsapp = $1",
    [whatsapp],
  );
  return { balance: rows[0] ? Number(rows[0].balance) : 0 };
}

async function checkPaymentStatus(db, args) {
  // Payment status is keyed on the WhatsApp number that submitted it:
  // one number has at most one payment waiting at a time. The TID and
  // screenshot are the payment proof, but the status watch only needs
  // the number.
  const whatsapp = checkStr(args.whatsapp, 10, 20, "Please enter a valid WhatsApp number.");
  const { rows } = await db.query(
    "SELECT * FROM payment_attempts WHERE whatsapp = $1 ORDER BY id DESC LIMIT 1",
    [whatsapp],
  );
  const attempt = rows[0];
  if (!attempt) return { status: "none" };
  return { status: attempt.status };
}

async function spin(db, args) {
  const playerName = checkStr(
    args.player_name,
    2,
    60,
    "Please enter your full name (2–60 characters).",
  );
  const whatsapp = checkStr(args.whatsapp, 10, 20, "Please enter a valid WhatsApp number.");
  const email = typeof args.email === "string" ? args.email.trim() : "";
  if (!EMAIL_RE.test(email) || email.length > 120) {
    throw new Error("Please enter a valid email address.");
  }
  const address = checkStr(
    args.address,
    8,
    300,
    "Please enter your full address (at least 8 characters).",
  );
  const useFreeSpin = args.use_free_spin === undefined ? false : args.use_free_spin;
  if (typeof useFreeSpin !== "boolean") {
    throw new Error("Invalid request — please try again.");
  }
  // Both proofs are required for a paid spin: the 10 to 12-digit
  // JazzCash Transaction ID and the payment screenshot. (Free spins
  // need neither.) The TID is normalised the same way it always was —
  // spaces and dashes stripped — then it must be 10 to 12 digits
  // (JazzCash TIDs are 10 digits; Easypaisa-era ones were 11).
  // JazzCash is the only payment method now, so every paid spin is
  // recorded as such.
  let tid = null;
  if (!useFreeSpin) {
    const rawTid = typeof args.easypaisa_tid === "string" ? args.easypaisa_tid.trim() : "";
    if (rawTid.length > 40) throw new Error("Invalid Transaction ID.");
    tid = rawTid.replace(/[\s-]/g, "");
    if (!/^\d{10,12}$/.test(tid)) {
      throw new Error(
        "Please enter your JazzCash Transaction ID — the 10 to 12-digit TID from your payment SMS.",
      );
    }
  }
  const paymentMethod = useFreeSpin ? null : "jazzcash";
  const screenshotRaw =
    typeof args.payment_screenshot === "string" ? args.payment_screenshot : undefined;
  // Probe the migration-0007/0008 columns OUTSIDE the transaction:
  // a failed probe inside a transaction would poison it (Postgres
  // aborts the whole transaction on any error). The results are cached
  // per process.
  const hasScreenshotCols = await screenshotColumnsExist(db);
  const hasMethodCols = await paymentMethodColumnsExist(db);
  return db.tx((txdb) =>
    spinInTx(txdb, {
      playerName,
      whatsapp,
      email,
      address,
      tid,
      paymentMethod,
      screenshotRaw,
      useFreeSpin,
      hasScreenshotCols,
      hasMethodCols,
    }),
  );
}

async function spinInTx(
  db,
  { playerName, whatsapp, email, address, tid, paymentMethod, screenshotRaw, useFreeSpin, hasScreenshotCols, hasMethodCols },
) {
  const state = await loadState(db);
  const creditRes = await db.query(
    "SELECT * FROM free_spin_credits WHERE whatsapp = $1",
    [whatsapp],
  );
  const creditRow = creditRes.rows[0] || null;
  let verifiedAttemptId = null;
  let verifiedTid = null;
  let screenshot = null;

  if (useFreeSpin) {
    if (!creditRow || Number(creditRow.balance) < 1) {
      throw new Error(
        "This number has no free spin available. Please send Rs 100 on JazzCash first, then play.",
      );
    }
  } else {
    // The screenshot is the payment proof: required, a real photo, and
    // at most 500 KB. The client compresses before sending; the server
    // enforces the same limits so a forged request cannot skip them.
    screenshot = parseScreenshot(screenshotRaw);
    if (hasScreenshotCols) {
      // One screenshot = one spin, ever: the same photo submitted with
      // a different WhatsApp number is dead on arrival — and a photo
      // that already bought a spin can never buy a second one, even
      // from the same number.
      const dup = await db.query(
        "SELECT whatsapp, status FROM payment_attempts WHERE screenshot_hash = $1 LIMIT 1",
        [screenshot.hash],
      );
      if (dup.rows[0] && dup.rows[0].whatsapp !== whatsapp) {
        throw new Error(
          "This payment screenshot has already been used with a different WhatsApp number — each payment gives only one spin. Please make a new payment and send its new screenshot.",
        );
      }
      if (dup.rows[0] && dup.rows[0].whatsapp === whatsapp && dup.rows[0].status === "used") {
        throw new Error(
          "This payment has already been used — each payment gives only one spin. Please make a new payment and send its new screenshot.",
        );
      }
    }
    // One TID = one spin, ever — and a TID belongs to the WhatsApp
    // number that first submitted it.
    const tidUsed = await db.query(
      "SELECT id FROM spins WHERE easypaisa_tid = $1 LIMIT 1",
      [tid],
    );
    if (tidUsed.rows[0]) {
      throw new Error(
        "This Transaction ID has already been used — each TID gives only ONE spin. Please make a new payment and enter its new TID.",
      );
    }
    const tidElsewhere = await db.query(
      "SELECT whatsapp FROM payment_attempts WHERE easypaisa_tid = $1 AND status IN ('pending', 'verified') LIMIT 1",
      [tid],
    );
    if (tidElsewhere.rows[0] && tidElsewhere.rows[0].whatsapp !== whatsapp) {
      throw new Error(
        "This Transaction ID was submitted with a different WhatsApp number. Please enter the same WhatsApp number you used when you submitted the payment, or make a new payment and use its new TID.",
      );
    }
    if (state.tid_verification === "manual") {
      // One number, one waiting payment: the latest attempt for this
      // number decides what happens next. Whether the submitted
      // screenshot IS that attempt's payment is decided by its hash —
      // a different screenshot is a different payment.
      const attemptRes = await db.query(
        "SELECT * FROM payment_attempts WHERE whatsapp = $1 ORDER BY id DESC LIMIT 1",
        [whatsapp],
      );
      const attempt = attemptRes.rows[0] || null;
      const sameShot =
        hasScreenshotCols && attempt !== null && attempt.screenshot_hash === screenshot.hash;
      if (attempt && sameShot) {
        if (attempt.status === "pending") {
          // Still waiting for the owner — same friendly waiting
          // result, never a red error. If the player corrected the
          // TID, keep the corrected one on the pending attempt.
          if (attempt.easypaisa_tid !== tid) {
            await db.query(
              "UPDATE payment_attempts SET easypaisa_tid = $1 WHERE id = $2",
              [tid, attempt.id],
            );
          }
          return {
            result: "payment_pending",
            symbols: [],
            prize_product_name: null,
            free_spins_awarded: 0,
            free_spin_balance: creditRow ? Number(creditRow.balance) : 0,
            spin_number: 0,
            round_number: Number(state.round_number),
            spins_left_in_round: ROUND_SIZE - Number(state.spins_in_round),
          };
        }
        if (attempt.status === "verified") {
          verifiedAttemptId = Number(attempt.id);
          verifiedTid = attempt.easypaisa_tid || tid;
        } else if (attempt.status === "used") {
          throw new Error(
            "This payment has already been used — each payment gives only one spin. Please make a new payment and send its new screenshot.",
          );
        } else if (attempt.status === "rejected") {
          throw new Error(
            "Your payment could not be verified — we did not receive an Rs 100 payment. Please check your payment and send the correct screenshot, or make a new payment and use its new screenshot.",
          );
        }
      } else if (attempt && attempt.status === "pending") {
        // A different screenshot while one is still waiting: the
        // player corrected the proof — replace it (and the TID) on
        // the pending attempt instead of opening a second one.
        if (hasScreenshotCols) {
          await db.query(
            "UPDATE payment_attempts SET payment_screenshot = $1, screenshot_hash = $2, easypaisa_tid = $3 WHERE id = $4",
            [screenshot.dataUrl, screenshot.hash, tid, attempt.id],
          );
        } else {
          await db.query(
            "UPDATE payment_attempts SET easypaisa_tid = $1 WHERE id = $2",
            [tid, attempt.id],
          );
        }
        return {
          result: "payment_pending",
          symbols: [],
          prize_product_name: null,
          free_spins_awarded: 0,
          free_spin_balance: creditRow ? Number(creditRow.balance) : 0,
          spin_number: 0,
          round_number: Number(state.round_number),
          spins_left_in_round: ROUND_SIZE - Number(state.spins_in_round),
        };
      } else if (attempt && attempt.status === "verified") {
        // The payment for this number is already verified — the spin
        // unlocks with it.
        verifiedAttemptId = Number(attempt.id);
        verifiedTid = attempt.easypaisa_tid || tid;
      } else {
        // No usable attempt: none yet, or the last payment was used
        // or rejected. Record this payment (TID + screenshot) as a new
        // payment and wait for the owner. A normal waiting state, NOT
        // an error.
        if (hasScreenshotCols) {
          if (hasMethodCols) {
            await db.query(
              "INSERT INTO payment_attempts (player_name, whatsapp, email, address, easypaisa_tid, payment_method, payment_screenshot, screenshot_hash, status, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending', $9)",
              [
                playerName,
                whatsapp,
                email,
                address,
                tid,
                paymentMethod,
                screenshot.dataUrl,
                screenshot.hash,
                Date.now(),
              ],
            );
          } else {
            await db.query(
              "INSERT INTO payment_attempts (player_name, whatsapp, email, address, easypaisa_tid, payment_screenshot, screenshot_hash, status, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', $8)",
              [
                playerName,
                whatsapp,
                email,
                address,
                tid,
                screenshot.dataUrl,
                screenshot.hash,
                Date.now(),
              ],
            );
          }
        } else if (hasMethodCols) {
          // Database without migration 0007: record the payment
          // without the screenshot so verification still works. The
          // TID is stored (it always was, on this database).
          await db.query(
            "INSERT INTO payment_attempts (player_name, whatsapp, email, address, easypaisa_tid, payment_method, status, created_at) VALUES ($1, $2, $3, $4, $5, $6, 'pending', $7)",
            [playerName, whatsapp, email, address, tid, paymentMethod, Date.now()],
          );
        } else {
          await db.query(
            "INSERT INTO payment_attempts (player_name, whatsapp, email, address, easypaisa_tid, status, created_at) VALUES ($1, $2, $3, $4, $5, 'pending', $6)",
            [playerName, whatsapp, email, address, tid, Date.now()],
          );
        }
        return {
          result: "payment_pending",
          symbols: [],
          prize_product_name: null,
          free_spins_awarded: 0,
          free_spin_balance: creditRow ? Number(creditRow.balance) : 0,
          spin_number: 0,
          round_number: Number(state.round_number),
          spins_left_in_round: ROUND_SIZE - Number(state.spins_in_round),
        };
      }
    } else {
      // Auto mode: the payment is accepted at once (the owner switched
      // verification off). The screenshot is still recorded for the
      // record, and the attempt is marked used when the spin plays.
      if (hasScreenshotCols) {
        const ins = hasMethodCols
          ? await db.query(
              "INSERT INTO payment_attempts (player_name, whatsapp, email, address, easypaisa_tid, payment_method, payment_screenshot, screenshot_hash, status, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'verified', $9) RETURNING id",
              [
                playerName,
                whatsapp,
                email,
                address,
                tid,
                paymentMethod,
                screenshot.dataUrl,
                screenshot.hash,
                Date.now(),
              ],
            )
          : await db.query(
              "INSERT INTO payment_attempts (player_name, whatsapp, email, address, easypaisa_tid, payment_screenshot, screenshot_hash, status, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, 'verified', $8) RETURNING id",
              [
                playerName,
                whatsapp,
                email,
                address,
                tid,
                screenshot.dataUrl,
                screenshot.hash,
                Date.now(),
              ],
            );
        verifiedAttemptId = Number(ins.rows[0].id);
      } else {
        const ins = hasMethodCols
          ? await db.query(
              "INSERT INTO payment_attempts (player_name, whatsapp, email, address, easypaisa_tid, payment_method, status, created_at) VALUES ($1, $2, $3, $4, $5, $6, 'verified', $7) RETURNING id",
              [playerName, whatsapp, email, address, tid, paymentMethod, Date.now()],
            )
          : await db.query(
              "INSERT INTO payment_attempts (player_name, whatsapp, email, address, easypaisa_tid, status, created_at) VALUES ($1, $2, $3, $4, $5, 'verified', $6) RETURNING id",
              [playerName, whatsapp, email, address, tid, Date.now()],
            );
        verifiedAttemptId = Number(ins.rows[0].id);
      }
    }
  }

  const spinNumber = Number(state.spins_in_round) + 1;
  const offsetInBlock = ((spinNumber - 1) % BLOCK_SIZE) + 1;

  // Decide the outcome (controlled winner system).
  let result;
  if (state.force_next === "product") result = "product_win";
  else if (state.force_next === "bonus_diamond") result = "bonus_diamond";
  else if (state.force_next === "bonus_freespin") result = "bonus_freespin";
  else if (spinNumber === Number(state.product_win_spin)) result = "product_win";
  else if (offsetInBlock === Number(state.bonus_spin_in_block)) {
    result = state.bonus_kind === "diamond" ? "bonus_diamond" : "bonus_freespin";
  } else {
    result = Math.random() < 0.45 ? "near_miss" : "miss";
  }

  const decided = decideSymbols(result);

  const roundEnded = result === "product_win" || spinNumber >= ROUND_SIZE;
  const blockEnded = offsetInBlock === BLOCK_SIZE || roundEnded;
  const nextState = {
    round_number: roundEnded ? Number(state.round_number) + 1 : Number(state.round_number),
    spins_in_round: roundEnded ? 0 : spinNumber,
    product_win_spin: roundEnded ? randInt(501, ROUND_SIZE) : Number(state.product_win_spin),
    bonus_spin_in_block: blockEnded ? randInt(1, BLOCK_SIZE) : Number(state.bonus_spin_in_block),
    bonus_kind: blockEnded ? pick(["diamond", "freespin"]) : state.bonus_kind,
    force_next: null,
  };

  const prevBalance = creditRow ? Number(creditRow.balance) : 0;
  const newBalance = prevBalance - (useFreeSpin ? 1 : 0) + decided.freeSpins;

  const spinTid = useFreeSpin ? null : (verifiedTid ?? tid);
  if (hasScreenshotCols) {
    if (hasMethodCols) {
      await db.query(
        "INSERT INTO spins (round_number, spin_number, player_name, whatsapp, email, address, easypaisa_tid, payment_method, payment_screenshot, payment_attempt_id, is_free_spin, result, symbols, prize_product_id, prize_product_name, free_spins_awarded, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)",
        [
          Number(state.round_number),
          spinNumber,
          playerName,
          whatsapp,
          email,
          address,
          spinTid,
          paymentMethod,
          useFreeSpin ? null : (screenshot?.dataUrl ?? null),
          useFreeSpin ? null : verifiedAttemptId,
          useFreeSpin ? 1 : 0,
          result,
          JSON.stringify(decided.symbols),
          decided.prizeId,
          decided.prizeName,
          decided.freeSpins,
          Date.now(),
        ],
      );
    } else {
      await db.query(
        "INSERT INTO spins (round_number, spin_number, player_name, whatsapp, email, address, easypaisa_tid, payment_screenshot, payment_attempt_id, is_free_spin, result, symbols, prize_product_id, prize_product_name, free_spins_awarded, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)",
        [
          Number(state.round_number),
          spinNumber,
          playerName,
          whatsapp,
          email,
          address,
          spinTid,
          useFreeSpin ? null : (screenshot?.dataUrl ?? null),
          useFreeSpin ? null : verifiedAttemptId,
          useFreeSpin ? 1 : 0,
          result,
          JSON.stringify(decided.symbols),
          decided.prizeId,
          decided.prizeName,
          decided.freeSpins,
          Date.now(),
        ],
      );
    }
  } else if (hasMethodCols) {
    await db.query(
      "INSERT INTO spins (round_number, spin_number, player_name, whatsapp, email, address, easypaisa_tid, payment_method, is_free_spin, result, symbols, prize_product_id, prize_product_name, free_spins_awarded, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)",
      [
        Number(state.round_number),
        spinNumber,
        playerName,
        whatsapp,
        email,
        address,
        spinTid,
        paymentMethod,
        useFreeSpin ? 1 : 0,
        result,
        JSON.stringify(decided.symbols),
        decided.prizeId,
        decided.prizeName,
        decided.freeSpins,
        Date.now(),
      ],
    );
  } else {
    await db.query(
      "INSERT INTO spins (round_number, spin_number, player_name, whatsapp, email, address, easypaisa_tid, is_free_spin, result, symbols, prize_product_id, prize_product_name, free_spins_awarded, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)",
      [
        Number(state.round_number),
        spinNumber,
        playerName,
        whatsapp,
        email,
        address,
        spinTid,
        useFreeSpin ? 1 : 0,
        result,
        JSON.stringify(decided.symbols),
        decided.prizeId,
        decided.prizeName,
        decided.freeSpins,
        Date.now(),
      ],
    );
  }
  await db.query(
    "UPDATE campaign_state SET round_number = $1, spins_in_round = $2, product_win_spin = $3, bonus_spin_in_block = $4, bonus_kind = $5, force_next = $6 WHERE id = 1",
    [
      nextState.round_number,
      nextState.spins_in_round,
      nextState.product_win_spin,
      nextState.bonus_spin_in_block,
      nextState.bonus_kind,
      nextState.force_next,
    ],
  );
  if (useFreeSpin || decided.freeSpins > 0) {
    await db.query(
      "INSERT INTO free_spin_credits (whatsapp, player_name, balance) VALUES ($1, $2, $3) ON CONFLICT(whatsapp) DO UPDATE SET balance = excluded.balance, player_name = excluded.player_name",
      [whatsapp, playerName, newBalance],
    );
  }
  if (verifiedAttemptId !== null) {
    await db.query("UPDATE payment_attempts SET status = 'used' WHERE id = $1", [
      verifiedAttemptId,
    ]);
  }

  return {
    result,
    symbols: decided.symbols,
    prize_product_name: decided.prizeName,
    free_spins_awarded: decided.freeSpins,
    free_spin_balance: newBalance,
    spin_number: spinNumber,
    round_number: Number(state.round_number),
    spins_left_in_round: roundEnded ? ROUND_SIZE : ROUND_SIZE - spinNumber,
  };
}

// --- Owner (admin) actions --------------------------------------------------

async function adminStatus(db) {
  const { rows } = await db.query("SELECT id FROM admin_auth LIMIT 1");
  return { pin_set: !!rows[0] };
}

async function adminSetupPin(db, args) {
  const setupCode = checkStr(args.setup_code, 8, 40, "Please enter the setup code.");
  const pin = checkStr(args.pin, 6, 12, "Your PIN must be 6–12 characters.");
  return db.tx(async (txdb) => {
    const existing = await txdb.query("SELECT id FROM admin_auth LIMIT 1");
    if (existing.rows[0]) throw new Error("Admin PIN is already set.");
    const setupRes = await txdb.query("SELECT * FROM admin_setup WHERE id = 1");
    const setup = setupRes.rows[0];
    if (!setup) throw new Error("Setup code is not available — please contact the owner.");
    if (hashSecret(setupCode.toUpperCase(), setup.salt) !== setup.code_hash) {
      throw new Error("Wrong setup code — the PIN cannot be set.");
    }
    const salt = crypto.randomBytes(16).toString("hex");
    await txdb.query(
      "INSERT INTO admin_auth (id, pin_hash, salt, failed_attempts, locked_until) VALUES (1, $1, $2, 0, NULL)",
      [hashSecret(pin, salt), salt],
    );
    await txdb.query("DELETE FROM admin_setup");
    return { ok: true };
  });
}

async function adminData(db, args) {
  const pin = checkStr(args.pin, 1, 12, "Please enter the admin PIN.");
  const limit = args.limit === undefined ? 100 : args.limit;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    throw new Error("Invalid limit — must be between 1 and 200.");
  }
  await requireAdmin(db, pin);
  const state = await loadState(db);
  const rowsRes = await db.query("SELECT * FROM spins ORDER BY id DESC LIMIT $1", [limit]);
  const totalsRes = await db.query(
    "SELECT count(*) AS total, COALESCE(sum(case when is_free_spin = 0 then 1 else 0 end), 0) AS paid FROM spins",
  );
  const creditTotalsRes = await db.query(
    "SELECT COALESCE(sum(balance), 0) AS s FROM free_spin_credits",
  );
  const pendingRes = await db.query(
    "SELECT * FROM payment_attempts WHERE status = 'pending' ORDER BY id DESC LIMIT 50",
  );
  const blockStart =
    Math.floor(Number(state.spins_in_round) / BLOCK_SIZE) * BLOCK_SIZE;
  const mapped = rowsRes.rows.map(toSpinRow);
  const total = Number(totalsRes.rows[0]?.total ?? 0);
  const paid = Number(totalsRes.rows[0]?.paid ?? 0);
  return {
    round_number: Number(state.round_number),
    spins_in_round: Number(state.spins_in_round),
    round_size: ROUND_SIZE,
    total_spins: total,
    paid_spins: paid,
    collected_rs: paid * SPIN_PRICE_RS,
    product_win_spin: Number(state.product_win_spin),
    next_bonus_spin: blockStart + Number(state.bonus_spin_in_block),
    next_bonus_kind: state.bonus_kind,
    force_next: state.force_next,
    outstanding_free_spins: Number(creditTotalsRes.rows[0]?.s ?? 0),
    tid_verification: state.tid_verification,
    pending_payments: pendingRes.rows.map(toPaymentAttemptRow),
    entries: mapped,
    winners: mapped.filter((r) => r.result !== "miss" && r.result !== "near_miss"),
  };
}

async function adminControl(db, args) {
  const pin = checkStr(args.pin, 1, 12, "Please enter the admin PIN.");
  const control = args.control;
  const allowed = [
    "force_product",
    "force_bonus_diamond",
    "force_bonus_freespin",
    "clear_force",
    "reset_all",
    "tid_mode_manual",
    "tid_mode_auto",
  ];
  if (!allowed.includes(control)) throw new Error("Unknown control.");
  await requireAdmin(db, pin);
  await loadState(db);
  if (control === "reset_all") {
    await db.tx(async (txdb) => {
      await txdb.query("DELETE FROM spins");
      await txdb.query("DELETE FROM free_spin_credits");
      await txdb.query("DELETE FROM payment_attempts");
      await txdb.query(
        "UPDATE campaign_state SET round_number = 1, spins_in_round = 0, product_win_spin = $1, bonus_spin_in_block = $2, bonus_kind = $3, force_next = NULL WHERE id = 1",
        [randInt(501, ROUND_SIZE), randInt(1, BLOCK_SIZE), pick(["diamond", "freespin"])],
      );
    });
  } else if (control === "tid_mode_manual" || control === "tid_mode_auto") {
    await db.query("UPDATE campaign_state SET tid_verification = $1 WHERE id = 1", [
      control === "tid_mode_manual" ? "manual" : "auto",
    ]);
  } else {
    const force =
      control === "force_product"
        ? "product"
        : control === "force_bonus_diamond"
          ? "bonus_diamond"
          : control === "force_bonus_freespin"
            ? "bonus_freespin"
            : null;
    await db.query("UPDATE campaign_state SET force_next = $1 WHERE id = 1", [force]);
  }
  return { ok: true };
}

async function adminVerifyPayment(db, args) {
  const pin = checkStr(args.pin, 1, 12, "Please enter the admin PIN.");
  const attemptId = args.attempt_id;
  if (!Number.isInteger(attemptId) || attemptId < 1) {
    throw new Error("Invalid payment entry.");
  }
  await requireAdmin(db, pin);
  const { rows } = await db.query("SELECT * FROM payment_attempts WHERE id = $1", [
    attemptId,
  ]);
  const attempt = rows[0];
  if (!attempt) {
    throw new Error("This payment entry was not found — please refresh the list.");
  }
  if (attempt.status === "used") {
    throw new Error("This payment has already been used — a spin was already played with it.");
  }
  if (attempt.status === "pending") {
    await db.query("UPDATE payment_attempts SET status = 'verified' WHERE id = $1", [
      attempt.id,
    ]);
  }
  return { ok: true };
}

async function adminPendingPayments(db, args) {
  const pin = checkStr(args.pin, 1, 12, "Please enter the admin PIN.");
  await requireAdmin(db, pin);
  const state = await loadState(db);
  const { rows } = await db.query(
    "SELECT * FROM payment_attempts WHERE status = 'pending' ORDER BY id DESC LIMIT 50",
  );
  return {
    pending: rows.map(toPaymentAttemptRow),
    tid_verification: state.tid_verification,
  };
}

async function adminRejectPayment(db, args) {
  const pin = checkStr(args.pin, 1, 12, "Please enter the admin PIN.");
  const attemptId = args.attempt_id;
  if (!Number.isInteger(attemptId) || attemptId < 1) {
    throw new Error("Invalid payment entry.");
  }
  await requireAdmin(db, pin);
  const { rows } = await db.query("SELECT * FROM payment_attempts WHERE id = $1", [
    attemptId,
  ]);
  const attempt = rows[0];
  if (!attempt) {
    throw new Error("This payment entry was not found — please refresh the list.");
  }
  if (attempt.status === "used") {
    throw new Error("This payment has already been used for a spin — it cannot be rejected.");
  }
  if (attempt.status === "verified") {
    throw new Error("This payment is already verified — it cannot be rejected.");
  }
  if (attempt.status === "pending") {
    await db.query("UPDATE payment_attempts SET status = 'rejected' WHERE id = $1", [
      attempt.id,
    ]);
  }
  return { ok: true };
}

// --- Action table -------------------------------------------------------------
// createActions(db) returns { actionName: (args) => Promise<data> } for all
// 12 actions the frontend calls. The Vercel wrapper (api/actions.js)
// adds the { ok:true, data } / 400 { error } envelope.
export function createActions(db) {
  const wrap = (fn) => (args) => fn(db, args || {});
  return {
    getState: wrap(getState),
    checkFreeSpins: wrap(checkFreeSpins),
    checkPaymentStatus: wrap(checkPaymentStatus),
    spin: wrap(spin),
    adminStatus: wrap(adminStatus),
    adminSetupPin: wrap(adminSetupPin),
    adminData: wrap(adminData),
    adminControl: wrap(adminControl),
    adminVerifyPayment: wrap(adminVerifyPayment),
    adminPendingPayments: wrap(adminPendingPayments),
    adminRejectPayment: wrap(adminRejectPayment),
  };
}
