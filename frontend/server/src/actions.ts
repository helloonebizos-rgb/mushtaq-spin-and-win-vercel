// Spin & Win actions — the controlled winner system lives here, server-side.
//
// Rules (owner-set):
//  - 1 paid spin = Rs 100 via JazzCash; no payment details, no spin.
//  - A round is 1000 spins. Exactly ONE spin in the round wins a product:
//    its number is drawn secretly in the 501–1000 range when the round starts.
//  - Every block of 100 spins hides exactly ONE bonus spin, drawn secretly:
//    it lands either 3 Diamonds (awards 1 free spin) or 3 Free-Spin symbols
//    (awards 3 free spins).
//  - Every other spin is a near miss (2 matching, "So Close") or a plain miss
//    ("Better Luck Next Time"). Three products NEVER match outside the one
//    winning spin.
//  - Free spins are credited to the player's WhatsApp number and can be
//    played without paying again.
//  - A payment screenshot (a photo of the Rs 100 payment) AND the
//    10 to 12-digit JazzCash Transaction ID are the payment proof, and
//    each screenshot / TID buys exactly one spin — a screenshot or
//    TID already used (or already consumed by a verified payment)
//    is rejected. A TID alone can never be matched: JazzCash gives
//    the sender and the receiver different IDs for the same payment,
//    so the screenshot is the proof the owner checks and the TID is
//    kept on record beside it. Default mode is manual verification:
//    the player's first spin attempt with TID + screenshot is
//    recorded in payment_attempts and waits until the owner confirms
//    the real payment in the admin panel; only then does that payment
//    unlock its one spin. The owner can switch to "auto" mode
//    (format + uniqueness checks only) from the admin panel.
//  - Players never see the round system: the public state exposes only
//    recent winners, never spin counts, positions or odds.

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { desc, eq, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import * as schema from "./schema";
import { CATALOG } from "./catalog";

const ROUND_SIZE = 1000;
const BLOCK_SIZE = 100;
const SPIN_PRICE_RS = 100;

type ResultKind = "product_win" | "bonus_diamond" | "bonus_freespin" | "near_miss" | "miss";

const randInt = (min: number, max: number) =>
  min + Math.floor(Math.random() * (max - min + 1));

const pick = <T,>(arr: readonly T[]): T => arr[randInt(0, arr.length - 1)] as T;

// --- Owner admin PIN gate -------------------------------------------------
// The owner sets a PIN once; it is stored only as a salted SHA-256 hash.
// adminData / adminControl reject any caller that does not present it, so
// players' names, WhatsApp numbers, addresses and payment screenshots
// never leave the server for anyone but the owner.

async function hashPin(pin: string, salt: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${salt}:${pin}`),
  );
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function randomSalt(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

// --- Payment-screenshot validation ----------------------------------------
// A payment screenshot arrives as a data URL (the player page compresses
// the photo to a JPEG, max 1200px wide, quality 0.8, before sending).
// The server still enforces its own limits: image data URLs only, at
// most 500 KB of decoded image bytes. The SHA-256 of the image bytes is
// stored beside it so the same screenshot can never buy a second spin
// from a different WhatsApp number.
const MAX_SCREENSHOT_BYTES = 500 * 1024;
const SCREENSHOT_RE = /^data:image\/(jpeg|png);base64,([A-Za-z0-9+/=]+)$/;

async function parseScreenshot(value: unknown): Promise<{ dataUrl: string; hash: string }> {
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
  const bytes = Buffer.from(m[2] ?? "", "base64");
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
  const digest = await crypto.subtle.digest("SHA-256", bytes as unknown as ArrayBuffer);
  const hash = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return { dataUrl: value.trim(), hash };
}

async function requireAdmin(ctx: Ctx, pin: string) {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.adminAuth);
  const auth = rows[0];
  if (!auth) {
    throw new Error("Admin PIN is not set yet — set the PIN with the owner setup code first.");
  }
  const now = Date.now();
  if (auth.lockedUntil && auth.lockedUntil > now) {
    const mins = Math.ceil((auth.lockedUntil - now) / 60000);
    throw new Error(`Too many wrong attempts — admin is locked for ${mins} minutes.`);
  }
  const candidate = await hashPin(pin, auth.salt);
  if (candidate !== auth.pinHash) {
    const attempts = auth.failedAttempts + 1;
    const lock = attempts >= 5;
    await db
      .update(schema.adminAuth)
      .set({
        failedAttempts: lock ? 0 : attempts,
        lockedUntil: lock ? now + 10 * 60 * 1000 : null,
      })
      .where(eq(schema.adminAuth.id, 1));
    throw new Error(
      lock
        ? "5 wrong attempts — admin is locked for 10 minutes."
        : "Wrong admin PIN — access denied.",
    );
  }
  if (auth.failedAttempts !== 0 || auth.lockedUntil) {
    await db
      .update(schema.adminAuth)
      .set({ failedAttempts: 0, lockedUntil: null })
      .where(eq(schema.adminAuth.id, 1));
  }
}

async function loadState(ctx: Ctx) {  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.campaignState);
  const existing = rows[0];
  if (existing) return existing;
  const fresh = {
    id: 1,
    roundNumber: 1,
    spinsInRound: 0,
    productWinSpin: randInt(501, ROUND_SIZE),
    bonusSpinInBlock: randInt(1, BLOCK_SIZE),
    bonusKind: pick(["diamond", "freespin"] as const),
    forceNext: null,
    tidVerification: "manual" as const,
  };
  try {
    await db.insert(schema.campaignState).values(fresh);
    return fresh;
  } catch {
    // Two first-ever requests raced to create the state row: the row
    // now exists (the other request won) — read it back instead of
    // failing the player's request with a server error.
    const again = await db.select().from(schema.campaignState);
    if (again[0]) return again[0];
    throw new Error("The game is starting up — please try again in a moment.");
  }
}

function decideSymbols(result: ResultKind): { symbols: string[]; prizeId: string | null; prizeName: string | null; freeSpins: number } {
  if (result === "product_win") {
    const p = pick(CATALOG);
    // The catalog is fixed at 106 products; this guard exists only so a
    // spin can never crash server-side even if data were ever broken —
    // it degrades to a Diamond bonus instead of an error.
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
    const pairPos = randInt(0, 2); // position of the odd one out
    const symbols = [a.id, a.id, a.id];
    symbols[pairPos] = b.id;
    return { symbols, prizeId: null, prizeName: null, freeSpins: 0 };
  }
  // miss: three different products
  const chosen: string[] = [];
  while (chosen.length < 3) {
    const p = pick(CATALOG);
    if (!chosen.includes(p.id)) chosen.push(p.id);
  }
  return { symbols: chosen, prizeId: null, prizeName: null, freeSpins: 0 };
}

const spinRow = z.object({
  id: z.number(),
  round_number: z.number(),
  spin_number: z.number(),
  player_name: z.string(),
  whatsapp: z.string(),
  email: z.string().nullable(),
  address: z.string(),
  easypaisa_tid: z.string().nullable(),
  payment_method: z.string().nullable(),
  payment_screenshot: z.string().nullable(),
  is_free_spin: z.boolean(),
  result: z.string(),
  symbols: z.array(z.string()),
  prize_product_name: z.string().nullable(),
  free_spins_awarded: z.number(),
  created_at: z.string(),
});

type SpinRow = z.infer<typeof spinRow>;

const paymentAttemptRow = z.object({
  id: z.number(),
  player_name: z.string(),
  whatsapp: z.string(),
  email: z.string().nullable(),
  address: z.string(),
  easypaisa_tid: z.string().nullable(),
  payment_method: z.string().nullable(),
  payment_screenshot: z.string().nullable(),
  status: z.string(),
  created_at: z.string(),
});

type PaymentAttemptRow = z.infer<typeof paymentAttemptRow>;

function toPaymentAttemptRow(r: typeof schema.paymentAttempts.$inferSelect): PaymentAttemptRow {
  return {
    id: r.id,
    player_name: r.playerName,
    whatsapp: r.whatsapp,
    email: r.email,
    address: r.address,
    easypaisa_tid: r.easypaisaTid,
    payment_method: r.paymentMethod,
    payment_screenshot: r.paymentScreenshot,
    status: r.status,
    created_at: r.createdAt.toISOString(),
  };
}

function toSpinRow(r: typeof schema.spins.$inferSelect): SpinRow {
  return {
    id: r.id,
    round_number: r.roundNumber,
    spin_number: r.spinNumber,
    player_name: r.playerName,
    whatsapp: r.whatsapp,
    email: r.email,
    address: r.address,
    easypaisa_tid: r.easypaisaTid,
    payment_method: r.paymentMethod,
    payment_screenshot: r.paymentScreenshot,
    is_free_spin: r.isFreeSpin,
    result: r.result,
    symbols: JSON.parse(r.symbols) as string[],
    prize_product_name: r.prizeProductName,
    free_spins_awarded: r.freeSpinsAwarded,
    created_at: r.createdAt.toISOString(),
  };
}

const paymentStatusResponse = z.object({
  status: z.enum(["none", "pending", "verified", "used", "rejected"]),
});

const publicStateResponse = z.object({
  recent_winners: z.array(
    z.object({
      player_name: z.string(),
      prize: z.string(),
      kind: z.string(),
      created_at: z.string(),
    }),
  ),
});

export const Actions = {
  getState: defineAction({
    description: "Returns the public game state: recent winners only. Round numbers, spin counts and winning positions are never exposed to players.",
    request: z.object({}),
    response: publicStateResponse,
    async handler(ctx): Promise<z.infer<typeof publicStateResponse>> {
      const db = ctx.db<typeof schema>();
      await loadState(ctx);
      const winnerRows = await db
        .select()
        .from(schema.spins)
        .where(sql`${schema.spins.result} in ('product_win','bonus_diamond','bonus_freespin')`)
        .orderBy(desc(schema.spins.id))
        .limit(8);
      return {
        recent_winners: winnerRows.map((r) => ({
          player_name: r.playerName,
          prize:
            r.result === "product_win"
              ? (r.prizeProductName ?? "Product")
              : r.result === "bonus_diamond"
                ? "3 Diamond — 1 Free Spin"
                : "3 Free Spins",
          kind: r.result,
          created_at: r.createdAt.toISOString(),
        })),
      };
    },
  }),

  checkFreeSpins: defineAction({
    description: "Returns the free-spin balance for a WhatsApp number.",
    request: z.object({ whatsapp: z.string().trim().min(7).max(20) }),
    response: z.object({ balance: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.freeSpinCredits)
        .where(eq(schema.freeSpinCredits.whatsapp, args.whatsapp));
      return { balance: rows[0]?.balance ?? 0 };
    },
  }),

  checkPaymentStatus: defineAction({
    description:
      "Returns the verification status of one player's submitted payment (none, pending, verified, used or rejected), matched on the WhatsApp number that submitted it, so the page can show a friendly waiting or verified message and update on its own once the owner verifies.",
    request: z.object({
      whatsapp: z.string().trim().min(10).max(20),
    }),
    response: paymentStatusResponse,
    async handler(ctx, args): Promise<z.infer<typeof paymentStatusResponse>> {
      const db = ctx.db<typeof schema>();
      const attemptRows = await db
        .select()
        .from(schema.paymentAttempts)
        .where(eq(schema.paymentAttempts.whatsapp, args.whatsapp))
        .orderBy(desc(schema.paymentAttempts.id))
        .limit(1);
      const attempt = attemptRows[0];
      if (!attempt) return { status: "none" };
      return { status: attempt.status };
    },
  }),

  spin: defineAction({
    description:
      "Plays one spin for a player who paid Rs 100 on JazzCash (10 to 12-digit Transaction ID + payment screenshot required) or who spends a free spin. The server decides the outcome under the controlled winner system and records the player's details for gift dispatch. In manual verification mode an unverified payment does not spin: the attempt is recorded for the owner and the action returns result \"payment_pending\" (a friendly waiting state, not an error).",
    request: z.object({
      player_name: z.string().trim().min(2).max(60),
      whatsapp: z.string().trim().min(10).max(20),
      email: z.string().trim().email().max(120),
      address: z.string().trim().min(8).max(300),
      easypaisa_tid: z.string().trim().max(40).optional(),
      payment_screenshot: z.string().trim().max(700000).optional(),
      use_free_spin: z.boolean().default(false),
    }),
    response: z.object({
      result: z.string(),
      symbols: z.array(z.string()),
      prize_product_name: z.string().nullable(),
      free_spins_awarded: z.number(),
      free_spin_balance: z.number(),
      spin_number: z.number(),
      round_number: z.number(),
      spins_left_in_round: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const state = await loadState(ctx);

      // Payment / free-spin gate.
      let creditRows: (typeof schema.freeSpinCredits.$inferSelect)[] = await db
        .select()
        .from(schema.freeSpinCredits)
        .where(eq(schema.freeSpinCredits.whatsapp, args.whatsapp));
      let verifiedAttemptId: number | null = null;
      let verifiedTid: string | null = null;
      let tid: string | null = null;
      // JazzCash is the only payment method now, so every paid spin
      // is recorded as such.
      const paymentMethod: string | null = args.use_free_spin ? null : "jazzcash";
      let screenshot: { dataUrl: string; hash: string } | null = null;
      if (args.use_free_spin) {
        if (!creditRows[0] || creditRows[0].balance < 1) {
          throw new Error("This number has no free spin available. Please send Rs 100 on JazzCash first, then play.");
        }
      } else {
        // Both proofs are required for a paid spin: the 10 to 12-digit
        // JazzCash Transaction ID and the payment screenshot.
        // (Free spins need neither.) The TID is normalised the same
        // way it always was — spaces and dashes stripped — then it
        // must be 10 to 12 digits (JazzCash TIDs are 10 digits;
        // Easypaisa-era ones were 11).
        const rawTid = typeof args.easypaisa_tid === "string" ? args.easypaisa_tid.trim() : "";
        if (rawTid.length > 40) throw new Error("Invalid Transaction ID.");
        tid = rawTid.replace(/[\s-]/g, "");
        if (!/^\d{10,12}$/.test(tid)) {
          throw new Error(
            "Please enter your JazzCash Transaction ID — the 10 to 12-digit TID from your payment SMS.",
          );
        }
        // The screenshot is the payment proof: required, a real photo,
        // and at most 500 KB. The client compresses before sending;
        // the server enforces the same limits so a forged request
        // cannot skip them.
        screenshot = await parseScreenshot(args.payment_screenshot);
        // One screenshot = one spin, ever: the same photo submitted
        // with a different WhatsApp number is dead on arrival — and a
        // photo that already bought a spin can never buy a second one,
        // even from the same number.
        const dupRows = await db
          .select()
          .from(schema.paymentAttempts)
          .where(eq(schema.paymentAttempts.screenshotHash, screenshot.hash));
        const dup = dupRows[0];
        if (dup && dup.whatsapp !== args.whatsapp) {
          throw new Error("This payment screenshot has already been used with a different WhatsApp number — each payment gives only one spin. Please make a new payment and send its new screenshot.");
        }
        if (dup && dup.whatsapp === args.whatsapp && dup.status === "used") {
          throw new Error("This payment has already been used — each payment gives only one spin. Please make a new payment and send its new screenshot.");
        }
        // One TID = one spin, ever — and a TID belongs to the
        // WhatsApp number that first submitted it.
        const tidUsedRows = await db
          .select()
          .from(schema.spins)
          .where(eq(schema.spins.easypaisaTid, tid))
          .limit(1);
        if (tidUsedRows[0]) {
          throw new Error(
            "This Transaction ID has already been used — each TID gives only ONE spin. Please make a new payment and enter its new TID.",
          );
        }
        const tidElsewhereRows = await db
          .select()
          .from(schema.paymentAttempts)
          .where(eq(schema.paymentAttempts.easypaisaTid, tid))
          .limit(1);
        const tidElsewhere = tidElsewhereRows.find(
          (r) => r.status === "pending" || r.status === "verified",
        );
        if (tidElsewhere && tidElsewhere.whatsapp !== args.whatsapp) {
          throw new Error(
            "This Transaction ID was submitted with a different WhatsApp number. Please enter the same WhatsApp number you used when you submitted the payment, or make a new payment and use its new TID.",
          );
        }
        if (state.tidVerification === "manual") {
          // One number, one waiting payment: the latest attempt for
          // this number decides what happens next. Whether the
          // submitted screenshot IS that attempt's payment is decided
          // by its hash — a different screenshot is a different
          // payment.
          const attemptRows = await db
            .select()
            .from(schema.paymentAttempts)
            .where(eq(schema.paymentAttempts.whatsapp, args.whatsapp))
            .orderBy(desc(schema.paymentAttempts.id))
            .limit(1);
          const attempt = attemptRows[0];
          const sameShot = attempt !== undefined && attempt.screenshotHash === screenshot.hash;
          if (attempt && sameShot) {
            if (attempt.status === "pending") {
              // Still waiting for the owner — same friendly waiting
              // result, never a red error. If the player corrected
              // the TID, keep the corrected one on the pending
              // attempt.
              if (attempt.easypaisaTid !== tid) {
                await db
                  .update(schema.paymentAttempts)
                  .set({ easypaisaTid: tid })
                  .where(eq(schema.paymentAttempts.id, attempt.id));
              }
              return {
                result: "payment_pending",
                symbols: [],
                prize_product_name: null,
                free_spins_awarded: 0,
                free_spin_balance: creditRows[0]?.balance ?? 0,
                spin_number: 0,
                round_number: state.roundNumber,
                spins_left_in_round: ROUND_SIZE - state.spinsInRound,
              };
            }
            if (attempt.status === "verified") {
              verifiedAttemptId = attempt.id;
              verifiedTid = attempt.easypaisaTid || tid;
            } else if (attempt.status === "used") {
              throw new Error("This payment has already been used — each payment gives only one spin. Please make a new payment and send its new screenshot.");
            } else if (attempt.status === "rejected") {
              throw new Error("Your payment could not be verified — we did not receive an Rs 100 payment. Please check your payment and send the correct screenshot, or make a new payment and use its new screenshot.");
            }
          } else if (attempt && attempt.status === "pending") {
            // A different screenshot while one is still waiting: the
            // player corrected the proof — replace it (and the TID)
            // on the pending attempt instead of opening a second one.
            await db
              .update(schema.paymentAttempts)
              .set({ paymentScreenshot: screenshot.dataUrl, screenshotHash: screenshot.hash, easypaisaTid: tid })
              .where(eq(schema.paymentAttempts.id, attempt.id));
            return {
              result: "payment_pending",
              symbols: [],
              prize_product_name: null,
              free_spins_awarded: 0,
              free_spin_balance: creditRows[0]?.balance ?? 0,
              spin_number: 0,
              round_number: state.roundNumber,
              spins_left_in_round: ROUND_SIZE - state.spinsInRound,
            };
          } else if (attempt && attempt.status === "verified") {
            // The payment for this number is already verified — the
            // spin unlocks with it.
            verifiedAttemptId = attempt.id;
            verifiedTid = attempt.easypaisaTid || tid;
          } else {
            // No usable attempt: none yet, or the last payment was
            // used or rejected. Record this payment (TID + screenshot)
            // as a new payment and wait for the owner. This is a
            // normal waiting state, NOT an error — it returns a
            // "payment_pending" result so the page shows a friendly
            // green waiting box instead of a red error.
            await db.insert(schema.paymentAttempts).values({
              playerName: args.player_name,
              whatsapp: args.whatsapp,
              email: args.email,
              address: args.address,
              easypaisaTid: tid,
              paymentMethod,
              paymentScreenshot: screenshot.dataUrl,
              screenshotHash: screenshot.hash,
              status: "pending",
            });
            ctx.invalidateQueries();
            return {
              result: "payment_pending",
              symbols: [],
              prize_product_name: null,
              free_spins_awarded: 0,
              free_spin_balance: creditRows[0]?.balance ?? 0,
              spin_number: 0,
              round_number: state.roundNumber,
              spins_left_in_round: ROUND_SIZE - state.spinsInRound,
            };
          }
        } else {
          // Auto mode: the payment is accepted at once (the owner
          // switched verification off). The screenshot is still
          // recorded for the record, and the attempt is marked used
          // when the spin plays.
          const inserted = await db
            .insert(schema.paymentAttempts)
            .values({
              playerName: args.player_name,
              whatsapp: args.whatsapp,
              email: args.email,
              address: args.address,
              easypaisaTid: tid,
              paymentMethod,
              paymentScreenshot: screenshot.dataUrl,
              screenshotHash: screenshot.hash,
              status: "verified",
            })
            .returning({ id: schema.paymentAttempts.id });
          verifiedAttemptId = inserted[0]?.id ?? null;
        }
      }

      const spinNumber = state.spinsInRound + 1;
      const offsetInBlock = ((spinNumber - 1) % BLOCK_SIZE) + 1;

      // Decide the outcome.
      let result: ResultKind;
      if (state.forceNext === "product") result = "product_win";
      else if (state.forceNext === "bonus_diamond") result = "bonus_diamond";
      else if (state.forceNext === "bonus_freespin") result = "bonus_freespin";
      else if (spinNumber === state.productWinSpin) result = "product_win";
      else if (offsetInBlock === state.bonusSpinInBlock) {
        result = state.bonusKind === "diamond" ? "bonus_diamond" : "bonus_freespin";
      } else {
        result = Math.random() < 0.45 ? "near_miss" : "miss";
      }

      const decided = decideSymbols(result);

      // Next state.
      const roundEnded = result === "product_win" || spinNumber >= ROUND_SIZE;
      const blockEnded = offsetInBlock === BLOCK_SIZE || roundEnded;
      const nextState = {
        roundNumber: roundEnded ? state.roundNumber + 1 : state.roundNumber,
        spinsInRound: roundEnded ? 0 : spinNumber,
        productWinSpin: roundEnded ? randInt(501, ROUND_SIZE) : state.productWinSpin,
        bonusSpinInBlock: blockEnded ? randInt(1, BLOCK_SIZE) : state.bonusSpinInBlock,
        bonusKind: blockEnded ? pick(["diamond", "freespin"] as const) : state.bonusKind,
        forceNext: null,
      };

      // Free-spin balance after this spin.
      const prevBalance = creditRows[0]?.balance ?? 0;
      const newBalance = prevBalance - (args.use_free_spin ? 1 : 0) + decided.freeSpins;

      const statements: BatchItem<"sqlite">[] = [
        db.insert(schema.spins).values({
          roundNumber: state.roundNumber,
          spinNumber,
          playerName: args.player_name,
          whatsapp: args.whatsapp,
          email: args.email,
          address: args.address,
          easypaisaTid: args.use_free_spin ? null : (verifiedTid ?? tid),
          paymentMethod: args.use_free_spin ? null : paymentMethod,
          paymentScreenshot: args.use_free_spin ? null : (screenshot?.dataUrl ?? null),
          paymentAttemptId: args.use_free_spin ? null : verifiedAttemptId,
          isFreeSpin: args.use_free_spin,
          result,
          symbols: JSON.stringify(decided.symbols),
          prizeProductId: decided.prizeId,
          prizeProductName: decided.prizeName,
          freeSpinsAwarded: decided.freeSpins,
        }),
        db
          .update(schema.campaignState)
          .set(nextState)
          .where(eq(schema.campaignState.id, 1)),
      ];
      if (args.use_free_spin || decided.freeSpins > 0) {
        statements.push(
          db
            .insert(schema.freeSpinCredits)
            .values({ whatsapp: args.whatsapp, playerName: args.player_name, balance: newBalance })
            .onConflictDoUpdate({
              target: schema.freeSpinCredits.whatsapp,
              set: { balance: newBalance, playerName: args.player_name },
            }),
        );
      }
      if (verifiedAttemptId !== null) {
        statements.push(
          db
            .update(schema.paymentAttempts)
            .set({ status: "used" })
            .where(eq(schema.paymentAttempts.id, verifiedAttemptId)),
        );
      }
      const [first, ...rest] = statements;
      if (first) await db.batch([first, ...rest]);
      ctx.invalidateQueries();

      return {
        result,
        symbols: decided.symbols,
        prize_product_name: decided.prizeName,
        free_spins_awarded: decided.freeSpins,
        free_spin_balance: newBalance,
        spin_number: spinNumber,
        round_number: state.roundNumber,
        spins_left_in_round: roundEnded ? ROUND_SIZE : ROUND_SIZE - spinNumber,
      };
    },
  }),

  adminStatus: defineAction({
    description: "Reports whether the owner admin PIN has been set yet (no data is returned).",
    request: z.object({}),
    response: z.object({ pin_set: z.boolean() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.adminAuth);
      return { pin_set: rows.length > 0 };
    },
  }),

  adminSetupPin: defineAction({
    description: "Sets the owner admin PIN once, only with the one-time setup code that was delivered to the owner outside this page. The code is consumed on success.",
    request: z.object({
      setup_code: z.string().trim().min(8).max(40),
      pin: z.string().trim().min(6).max(12),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const db = ctx.db<typeof schema>();
      const existing = await db.select().from(schema.adminAuth);
      if (existing.length > 0) {
        throw new Error("Admin PIN is already set.");
      }
      const setupRows = await db.select().from(schema.adminSetup);
      const setup = setupRows[0];
      if (!setup) {
        throw new Error("Setup code is not available — please contact the owner.");
      }
      const candidate = await hashPin(args.setup_code.toUpperCase(), setup.salt);
      if (candidate !== setup.codeHash) {
        throw new Error("Wrong setup code — the PIN cannot be set.");
      }
      const salt = randomSalt();
      const pinHash = await hashPin(args.pin, salt);
      const statements: BatchItem<"sqlite">[] = [
        db.insert(schema.adminAuth).values({ id: 1, pinHash, salt, failedAttempts: 0, lockedUntil: null }),
        db.delete(schema.adminSetup),
      ];
      const [first, ...rest] = statements;
      if (first) await db.batch([first, ...rest]);
      return { ok: true };
    },
  }),

  adminData: defineAction({
    description: "Returns the owner's admin view (requires the admin PIN): collection totals, the winner system's upcoming positions, all entries and the winners list.",
    request: z.object({
      pin: z.string().min(1).max(12),
      limit: z.number().int().positive().max(200).default(100),
    }),
    response: z.object({
      round_number: z.number(),
      spins_in_round: z.number(),
      round_size: z.number(),
      total_spins: z.number(),
      paid_spins: z.number(),
      collected_rs: z.number(),
      product_win_spin: z.number(),
      next_bonus_spin: z.number(),
      next_bonus_kind: z.string(),
      force_next: z.string().nullable(),
      outstanding_free_spins: z.number(),
      tid_verification: z.string(),
      pending_payments: z.array(paymentAttemptRow),
      entries: z.array(spinRow),
      winners: z.array(spinRow),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.pin);
      const db = ctx.db<typeof schema>();
      const state = await loadState(ctx);
      const rows = await db
        .select()
        .from(schema.spins)
        .orderBy(desc(schema.spins.id))
        .limit(args.limit);
      const totals = await db
        .select({
          total: sql<number>`count(*)`,
          paid: sql<number>`sum(case when ${schema.spins.isFreeSpin} = 0 then 1 else 0 end)`,
        })
        .from(schema.spins);
      const creditTotals = await db
        .select({ s: sql<number>`coalesce(sum(${schema.freeSpinCredits.balance}), 0)` })
        .from(schema.freeSpinCredits);
      const pendingRows = await db
        .select()
        .from(schema.paymentAttempts)
        .where(eq(schema.paymentAttempts.status, "pending"))
        .orderBy(desc(schema.paymentAttempts.id))
        .limit(50);
      const blockStart = Math.floor(state.spinsInRound / BLOCK_SIZE) * BLOCK_SIZE;
      const mapped = rows.map(toSpinRow);
      const total = totals[0]?.total ?? 0;
      const paid = totals[0]?.paid ?? 0;
      return {
        round_number: state.roundNumber,
        spins_in_round: state.spinsInRound,
        round_size: ROUND_SIZE,
        total_spins: total,
        paid_spins: paid,
        collected_rs: paid * SPIN_PRICE_RS,
        product_win_spin: state.productWinSpin,
        next_bonus_spin: blockStart + state.bonusSpinInBlock,
        next_bonus_kind: state.bonusKind,
        force_next: state.forceNext,
        outstanding_free_spins: creditTotals[0]?.s ?? 0,
        tid_verification: state.tidVerification,
        pending_payments: pendingRows.map(toPaymentAttemptRow),
        entries: mapped,
        winners: mapped.filter((r) => r.result !== "miss" && r.result !== "near_miss"),
      };
    },
  }),

  adminControl: defineAction({
    description: "Owner controls (requires the admin PIN): force the next spin's outcome, switch payment verification between manual and auto, or reset all game data (clears spins, credits, payment attempts and round state).",
    request: z.object({
      pin: z.string().min(1).max(12),
      control: z.enum(["force_product", "force_bonus_diamond", "force_bonus_freespin", "clear_force", "reset_all", "tid_mode_manual", "tid_mode_auto"]),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      await requireAdmin(ctx, args.pin);
      const db = ctx.db<typeof schema>();
      await loadState(ctx);
      if (args.control === "reset_all") {
        const statements: BatchItem<"sqlite">[] = [
          db.delete(schema.spins),
          db.delete(schema.freeSpinCredits),
          db.delete(schema.paymentAttempts),
          db
            .update(schema.campaignState)
            .set({
              roundNumber: 1,
              spinsInRound: 0,
              productWinSpin: randInt(501, ROUND_SIZE),
              bonusSpinInBlock: randInt(1, BLOCK_SIZE),
              bonusKind: pick(["diamond", "freespin"] as const),
              forceNext: null,
            })
            .where(eq(schema.campaignState.id, 1)),
        ];
        const [first, ...rest] = statements;
        if (first) await db.batch([first, ...rest]);
      } else if (args.control === "tid_mode_manual" || args.control === "tid_mode_auto") {
        await db
          .update(schema.campaignState)
          .set({ tidVerification: args.control === "tid_mode_manual" ? "manual" : "auto" })
          .where(eq(schema.campaignState.id, 1));
      } else {
        const force =
          args.control === "force_product"
            ? ("product" as const)
            : args.control === "force_bonus_diamond"
              ? ("bonus_diamond" as const)
              : args.control === "force_bonus_freespin"
                ? ("bonus_freespin" as const)
                : null;
        await db
          .update(schema.campaignState)
          .set({ forceNext: force })
          .where(eq(schema.campaignState.id, 1));
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  adminVerifyPayment: defineAction({
    description: "Owner action (requires the admin PIN): marks one pending payment attempt as verified after the owner confirms the real JazzCash payment, so that player's payment unlocks its one spin.",
    request: z.object({
      pin: z.string().min(1).max(12),
      attempt_id: z.number().int().positive(),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      await requireAdmin(ctx, args.pin);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.paymentAttempts)
        .where(eq(schema.paymentAttempts.id, args.attempt_id));
      const attempt = rows[0];
      if (!attempt) {
        throw new Error("This payment entry was not found — please refresh the list.");
      }
      if (attempt.status === "used") {
        throw new Error("This payment has already been used — a spin was already played with it.");
      }
      if (attempt.status === "pending") {
        await db
          .update(schema.paymentAttempts)
          .set({ status: "verified" })
          .where(eq(schema.paymentAttempts.id, attempt.id));
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  adminPendingPayments: defineAction({
    description: "Owner action (requires the admin PIN): returns only the payment attempts still waiting for verification, newest first — the admin panel loads this list on its own so pending payments are always visible at the top of the panel even if the rest of the admin data fails to load.",
    request: z.object({
      pin: z.string().min(1).max(12),
    }),
    response: z.object({
      pending: z.array(paymentAttemptRow),
      tid_verification: z.string(),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.pin);
      const db = ctx.db<typeof schema>();
      const state = await loadState(ctx);
      const pendingRows = await db
        .select()
        .from(schema.paymentAttempts)
        .where(eq(schema.paymentAttempts.status, "pending"))
        .orderBy(desc(schema.paymentAttempts.id))
        .limit(50);
      return {
        pending: pendingRows.map(toPaymentAttemptRow),
        tid_verification: state.tidVerification,
      };
    },
  }),

  adminRejectPayment: defineAction({
    description: "Owner action (requires the admin PIN): marks one pending payment attempt as rejected when the owner cannot find that payment's Rs 100 in JazzCash. The row is kept on record (never deleted) and the player sees a clear not-verified message for that payment.",
    request: z.object({
      pin: z.string().min(1).max(12),
      attempt_id: z.number().int().positive(),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      await requireAdmin(ctx, args.pin);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.paymentAttempts)
        .where(eq(schema.paymentAttempts.id, args.attempt_id));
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
        await db
          .update(schema.paymentAttempts)
          .set({ status: "rejected" })
          .where(eq(schema.paymentAttempts.id, attempt.id));
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
} satisfies ActionsModule;
