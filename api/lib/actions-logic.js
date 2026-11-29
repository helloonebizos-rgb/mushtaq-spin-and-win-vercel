// Mushtaq & Sons Spin & Win — all game + admin actions.
//
// Faithful async port of the standalone server's action handlers
// (server.js) from SQLite to Postgres (`pg`). Same validation limits,
// same error messages (the client shows them to the player, so every
// message stays plain English), same business rules:
//
//   - Rs 100 per spin, Easypaisa 03204188091, TID exactly 11 digits.
//   - Manual TID verification ON by default: a spin only unlocks
//     after the owner presses Verify in admin; Reject blocks the TID.
//   - One TID = one spin, ever. A TID is bound to the WhatsApp number
//     that submitted it; another number gets a clear error.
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
    easypaisa_tid: r.easypaisa_tid,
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
    easypaisa_tid: r.easypaisa_tid,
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
  const whatsapp = checkStr(args.whatsapp, 10, 20, "Please enter a valid WhatsApp number.");
  const rawTid = typeof args.easypaisa_tid === "string" ? args.easypaisa_tid.trim() : "";
  if (rawTid.length > 40) throw new Error("Invalid Transaction ID.");
  const tid = rawTid.replace(/[\s-]/g, "");
  if (!/^\d{11}$/.test(tid)) return { status: "none" };
  const { rows } = await db.query(
    "SELECT * FROM payment_attempts WHERE easypaisa_tid = $1",
    [tid],
  );
  const attempt = rows[0];
  // A TID's status is only revealed to the WhatsApp number that submitted it.
  if (attempt && attempt.whatsapp === whatsapp) {
    if (attempt.status === "pending" || attempt.status === "verified") {
      const used = await db.query(
        "SELECT id FROM spins WHERE easypaisa_tid = $1 LIMIT 1",
        [tid],
      );
      if (used.rows[0]) return { status: "used" };
    }
    return { status: attempt.status };
  }
  if (!attempt) {
    // No verification row (e.g. auto mode): a played spin means it was used.
    const used = await db.query(
      "SELECT id FROM spins WHERE easypaisa_tid = $1 LIMIT 1",
      [tid],
    );
    if (used.rows[0]) return { status: "used" };
  }
  return { status: "none" };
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
  let tidRaw = "";
  if (args.easypaisa_tid !== undefined && args.easypaisa_tid !== null) {
    if (typeof args.easypaisa_tid !== "string") throw new Error("Invalid Transaction ID.");
    tidRaw = args.easypaisa_tid.trim();
    if (tidRaw.length > 40) throw new Error("Invalid Transaction ID.");
  }
  return db.tx((txdb) => spinInTx(txdb, { playerName, whatsapp, email, address, tidRaw, useFreeSpin }));
}

async function spinInTx(db, { playerName, whatsapp, email, address, tidRaw, useFreeSpin }) {
  const state = await loadState(db);
  const creditRes = await db.query(
    "SELECT * FROM free_spin_credits WHERE whatsapp = $1",
    [whatsapp],
  );
  const creditRow = creditRes.rows[0] || null;
  let tid = null;
  let verifiedAttemptId = null;

  if (useFreeSpin) {
    if (!creditRow || Number(creditRow.balance) < 1) {
      throw new Error(
        "This number has no free spin available. Please send Rs 100 on Easypaisa first, then play.",
      );
    }
  } else {
    tid = tidRaw.replace(/[\s-]/g, "");
    if (!/^\d{11}$/.test(tid)) {
      throw new Error(
        "Invalid Easypaisa Transaction ID — enter the 11-digit Transaction ID from the payment SMS. A wrong or incomplete TID will not play a spin.",
      );
    }
    // One TID = one spin, ever.
    const used = await db.query(
      "SELECT id FROM spins WHERE easypaisa_tid = $1 LIMIT 1",
      [tid],
    );
    if (used.rows[0]) {
      throw new Error(
        "This Transaction ID has already been used — each TID gives only ONE spin. Please make a new payment and enter its new TID.",
      );
    }
    if (state.tid_verification === "manual") {
      const attemptRes = await db.query(
        "SELECT * FROM payment_attempts WHERE easypaisa_tid = $1",
        [tid],
      );
      const attempt = attemptRes.rows[0] || null;
      if (attempt && attempt.whatsapp !== whatsapp) {
        throw new Error(
          "This Transaction ID was submitted with a different WhatsApp number. Please enter the same WhatsApp number you used when you submitted the payment, or make a new payment and use its new TID.",
        );
      }
      if (!attempt) {
        // First sight of this TID: record it for the owner, then wait.
        // A normal waiting state, NOT an error.
        await db.query(
          "INSERT INTO payment_attempts (player_name, whatsapp, email, address, easypaisa_tid, status, created_at) VALUES ($1, $2, $3, $4, $5, 'pending', $6)",
          [playerName, whatsapp, email, address, tid, Date.now()],
        );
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
      if (attempt.status === "used") {
        throw new Error(
          "This Transaction ID has already been used — each TID gives only ONE spin. Please make a new payment and enter its new TID.",
        );
      }
      if (attempt.status === "rejected") {
        throw new Error(
          "Your payment could not be verified — we did not receive an Rs 100 payment for this TID. Please check your payment and enter the correct TID, or make a new payment and use its new TID.",
        );
      }
      if (attempt.status === "pending") {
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
      verifiedAttemptId = Number(attempt.id);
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

  await db.query(
    "INSERT INTO spins (round_number, spin_number, player_name, whatsapp, email, address, easypaisa_tid, is_free_spin, result, symbols, prize_product_id, prize_product_name, free_spins_awarded, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)",
    [
      Number(state.round_number),
      spinNumber,
      playerName,
      whatsapp,
      email,
      address,
      useFreeSpin ? null : tid,
      useFreeSpin ? 1 : 0,
      result,
      JSON.stringify(decided.symbols),
      decided.prizeId,
      decided.prizeName,
      decided.freeSpins,
      Date.now(),
    ],
  );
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
    throw new Error("This TID has already been used — a spin was already played with it.");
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
    throw new Error("This TID has already been used for a spin — it cannot be rejected.");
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
