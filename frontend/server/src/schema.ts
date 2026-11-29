// Spin & Win data model.
//
// campaign_state: one row (id = 1) holding the controlled winner system —
//   the current round (1000 spins), the secret spin number that wins the
//   product, and the secret bonus position inside the current 100-spin block.
// spins: one row per played spin, paid (payment screenshot) or
//   free-spin funded, with the player's details so a winner's gift
//   can be dispatched.
// free_spin_credits: free-spin balance per WhatsApp number.

import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const campaignState = sqliteTable("campaign_state", {
  id: integer("id").primaryKey(),
  roundNumber: integer("round_number").notNull().default(1),
  spinsInRound: integer("spins_in_round").notNull().default(0),
  productWinSpin: integer("product_win_spin").notNull(),
  bonusSpinInBlock: integer("bonus_spin_in_block").notNull(),
  bonusKind: text("bonus_kind", { enum: ["diamond", "freespin"] })
    .notNull()
    .default("diamond"),
  forceNext: text("force_next", {
    enum: ["product", "bonus_diamond", "bonus_freespin"],
  }),
  // How a paid spin's payment screenshot is accepted:
  //  "manual" (default) — the player's submitted screenshot waits in
  //    payment_attempts until the owner verifies it against the real
  //    JazzCash payment, then that payment unlocks exactly one spin.
  //  "auto" — screenshot format + never-used-before checks only
  //    (convenience mode).
  tidVerification: text("tid_verification", { enum: ["manual", "auto"] })
    .notNull()
    .default("manual"),
});

// One row per paid-spin attempt in manual verification mode. The
// owner sees these in the admin panel (name, WhatsApp, address and
// the payment screenshot) and marks a row "verified" once the real
// payment is confirmed; the spin then consumes it ("used"). A row the
// owner cannot match to a real payment is marked "rejected" instead of
// being deleted, so the player gets a clear answer and the screenshot
// stays on record. (The DB column is plain TEXT — the enum lives in
// Drizzle.)
//
// Payment proof is the 10 to 12-digit JazzCash Transaction ID AND a
// screenshot of the payment: JazzCash gives the sender and the
// receiver different Transaction IDs for the same payment, so a TID
// alone can never be matched — the screenshot is the proof the owner
// checks, and the TID is kept on record beside it. New rows carry
// both easypaisaTid and paymentScreenshot + screenshotHash (the
// SHA-256 of the image bytes — one screenshot buys exactly one spin),
// plus paymentMethod ("jazzcash" — the only method now).
export const paymentAttempts = sqliteTable("payment_attempts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  playerName: text("player_name").notNull(),
  whatsapp: text("whatsapp").notNull(),
  email: text("email"),
  address: text("address").notNull(),
  easypaisaTid: text("easypaisa_tid"),
  paymentMethod: text("payment_method"),
  paymentScreenshot: text("payment_screenshot"),
  screenshotHash: text("screenshot_hash"),
  status: text("status", { enum: ["pending", "verified", "used", "rejected"] })
    .notNull()
    .default("pending"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const spins = sqliteTable("spins", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  roundNumber: integer("round_number").notNull(),
  spinNumber: integer("spin_number").notNull(),
  playerName: text("player_name").notNull(),
  whatsapp: text("whatsapp").notNull(),
  email: text("email"),
  address: text("address").notNull(),
  easypaisaTid: text("easypaisa_tid"),
  paymentMethod: text("payment_method"),
  paymentScreenshot: text("payment_screenshot"),
  paymentAttemptId: integer("payment_attempt_id"),
  isFreeSpin: integer("is_free_spin", { mode: "boolean" })
    .notNull()
    .default(false),
  result: text("result", {
    enum: ["product_win", "bonus_diamond", "bonus_freespin", "near_miss", "miss"],
  }).notNull(),
  symbols: text("symbols").notNull(), // JSON array of 3 symbol ids
  prizeProductId: text("prize_product_id"),
  prizeProductName: text("prize_product_name"),
  freeSpinsAwarded: integer("free_spins_awarded").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const freeSpinCredits = sqliteTable("free_spin_credits", {
  whatsapp: text("whatsapp").primaryKey(),
  playerName: text("player_name").notNull().default(""),
  balance: integer("balance").notNull().default(0),
});

// Owner-only admin access. Setup requires a one-time setup code whose
// salted hash ships in migration 0004 — the code itself is delivered to
// the owner outside this page. The owner then sets a PIN (salted hash,
// min 6 chars); repeated wrong PINs lock admin access temporarily.
export const adminAuth = sqliteTable("admin_auth", {
  id: integer("id").primaryKey(),
  pinHash: text("pin_hash").notNull(),
  salt: text("salt").notNull(),
  failedAttempts: integer("failed_attempts").notNull().default(0),
  lockedUntil: integer("locked_until"),
});

export const adminSetup = sqliteTable("admin_setup", {
  id: integer("id").primaryKey(),
  codeHash: text("code_hash").notNull(),
  salt: text("salt").notNull(),
});
