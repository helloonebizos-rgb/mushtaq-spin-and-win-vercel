import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api } from "./api";
import { PRODUCTS } from "./products";
import { sfx } from "./sound";
import jazzcashQr from "./assets/jazzcash-qr.png";

const FIELDS = actionFields<typeof Actions>();

// Safe storage: when the game runs embedded inside the Shopify page
// (an iframe on mushtaqson.com), some browsers block localStorage for
// cross-site frames and THROW on access — an unguarded getItem in a
// state initializer would crash the whole page to blank inside the
// shop. Every read/write goes through these helpers so the game always
// runs; it just forgets the player's details between visits there.
function storeGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function storeSet(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage blocked (embedded frame) — the game still works.
  }
}
function storeRemove(key: string) {
  try {
    localStorage.removeItem(key);
  } catch {
    // Storage blocked (embedded frame) — nothing to clear.
  }
}

const JAZZCASH_NUMBER = "03249887527";
const JAZZCASH_TILL_ID = "981786438";
// The shop's All Products page — Shopify's standard catalog route
// (/collections/all) on the owner's own store, the same page the
// shop's "View All" buttons open. Every product a player can win is
// on sale there; the full product grid does not live on this page.
const STORE_URL = "https://mushtaqson.com/collections/all";
const productById = new Map(PRODUCTS.map((p) => [p.id, p]));
const randomProductId = () =>
  PRODUCTS[Math.floor(Math.random() * PRODUCTS.length)]?.id ?? "diamond";

// Spin-cycle pool: while a reel spins it flips through this small set of
// product photos instead of any of the 106. The pool's images are fetched
// and decoded once when the page opens (see the warm-up effect in App),
// so a flip is a cheap repaint of an already-decoded picture. Cycling
// through the full catalog forced the phone to decode a fresh JPEG every
// 90 ms mid-spin — that decode work was the spin lag.
const SPIN_POOL: string[] = (() => {
  const pool: string[] = [];
  const step = Math.max(1, Math.floor(PRODUCTS.length / 12));
  for (let i = 0; i < PRODUCTS.length && pool.length < 12; i += step) {
    const p = PRODUCTS[i];
    if (p) pool.push(p.id);
  }
  return pool;
})();
const randomSpinSymbol = () =>
  SPIN_POOL[Math.floor(Math.random() * SPIN_POOL.length)] ?? "diamond";

type MsgKind = "win" | "bonus" | "close" | "miss" | "info";
interface Msg {
  kind: MsgKind;
  title: string;
  sub?: string;
}

function SymbolTile({ symbol, spinning }: { symbol: string; spinning: boolean }) {
  const [cycleId, setCycleId] = useState(symbol);
  const wasSpinning = useRef(false);
  const [landed, setLanded] = useState(false);
  // A product photo that fails to load (slow network, a blocked asset
  // inside the shop frame) must never leave a broken-image hole in the
  // reel — the tile falls back to a clean gold placeholder instead.
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    if (!spinning) {
      setCycleId(symbol);
      return;
    }
    const t = setInterval(() => setCycleId(randomSpinSymbol()), 90);
    return () => clearInterval(t);
  }, [spinning, symbol]);

  // When this reel stops, give it the little overshoot bounce of a real
  // mechanical reel thunking into place.
  useEffect(() => {
    if (spinning) {
      wasSpinning.current = true;
      setLanded(false);
      return;
    }
    if (wasSpinning.current) {
      wasSpinning.current = false;
      setLanded(true);
      const t = setTimeout(() => setLanded(false), 480);
      return () => clearTimeout(t);
    }
  }, [spinning]);

  const shown = spinning ? cycleId : symbol;
  const product = productById.get(shown);

  useEffect(() => {
    setImgFailed(false);
  }, [shown]);

  return (
    <div
      className={`relative aspect-[4/5] w-full overflow-hidden rounded-xl bg-white shadow-[inset_0_0_0_2px_rgba(201,162,39,0.55),0_6px_14px_rgba(0,0,0,0.5)] ${spinning ? "reel-spinning" : ""} ${landed ? "reel-land" : ""}`}
    >
      {shown === "diamond" ? (
        <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-b from-sky-100 via-white to-sky-200 px-1">
          <span className="text-5xl sm:text-6xl" aria-hidden>💎</span>
          <span className="mt-1 text-[11px] font-bold tracking-widest text-sky-700">DIAMOND</span>
        </div>
      ) : shown === "freespin" ? (
        <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-b from-amber-100 via-white to-amber-200 px-1 text-center">
          <span className="text-5xl sm:text-6xl" aria-hidden>🎟️</span>
          <span className="mt-1 text-[11px] font-bold tracking-widest text-amber-700">FREE SPIN</span>
        </div>
      ) : product && !imgFailed ? (
        <>
          <img
            src={product.image}
            alt={product.name}
            className="h-full w-full object-cover"
            draggable={false}
            decoding="async"
            onError={() => setImgFailed(true)}
          />
          <span className="absolute inset-x-0 bottom-0 z-20 bg-black/55 px-1 py-0.5 text-center text-[10px] font-medium leading-tight text-white">
            {product.name}
          </span>
        </>
      ) : product ? (
        <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-b from-amber-50 via-white to-amber-100 px-1 text-center">
          <span className="text-4xl" aria-hidden>✨</span>
          <span className="mt-1 text-[10px] font-semibold leading-tight text-amber-800">{product.name}</span>
        </div>
      ) : (
        <div className="flex h-full w-full items-center justify-center text-4xl">✨</div>
      )}
      {/* Reel-cylinder shading: dark at the top and bottom edges, bright in
          the middle — the curve of a real slot reel. */}
      <div
        className="pointer-events-none absolute inset-0 z-10 bg-[linear-gradient(180deg,rgba(0,0,0,0.32)_0%,rgba(0,0,0,0.05)_24%,transparent_45%,transparent_60%,rgba(0,0,0,0.08)_80%,rgba(0,0,0,0.34)_100%)]"
        aria-hidden
      />
    </div>
  );
}

// One strip of marquee bulbs (a row or a column) around the reel window.
function BulbStrip({
  count,
  vertical = false,
  fast = false,
  className = "",
}: {
  count: number;
  vertical?: boolean;
  fast?: boolean;
  className?: string;
}) {
  return (
    <div
      aria-hidden
      className={`pointer-events-none absolute z-20 flex items-center justify-between ${vertical ? "flex-col" : ""} ${className}`}
    >
      {Array.from({ length: count }, (_, i) => (
        <span key={i} className={`bulb ${i % 2 ? "bulb-alt" : ""} ${fast ? "bulb-fast" : ""}`} />
      ))}
    </div>
  );
}

// The machine's side lever — it does exactly what the main button does:
// opens the payment popup while the spin is locked, and spins once the
// payment is verified.
function Lever({
  pulled,
  disabled,
  onPull,
}: {
  pulled: boolean;
  disabled: boolean;
  onPull: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onPull}
      disabled={disabled}
      aria-label="Pull the lever"
      className="relative w-10 shrink-0 self-stretch disabled:opacity-50 sm:w-14"
    >
      <span
        className="absolute left-1/2 top-4 h-10 w-6 -translate-x-1/2 rounded-md bg-[linear-gradient(180deg,#6b5518,#3a2c0c_55%,#191104)] shadow-[inset_0_1px_0_rgba(255,240,190,0.45),0_5px_9px_rgba(0,0,0,0.6)] sm:w-8"
        aria-hidden
      />
      <span
        className="absolute bottom-9 left-1/2 top-14 w-1.5 -translate-x-1/2 rounded-full bg-black shadow-[inset_0_0_5px_rgba(0,0,0,1)] ring-1 ring-[#5a4517]"
        aria-hidden
      />
      <span
        className={`absolute left-1/2 top-6 h-24 w-[5px] -translate-x-1/2 rounded-full bg-[linear-gradient(180deg,#f6dd8a,#c9a227_60%,#7c5f14)] shadow-[0_2px_5px_rgba(0,0,0,0.5)] transition-transform duration-300 ease-out sm:h-28 ${pulled ? "translate-y-9" : ""}`}
        aria-hidden
      />
      <span
        className={`absolute left-1/2 top-1 h-8 w-8 -translate-x-1/2 rounded-full bg-[radial-gradient(circle_at_32%_28%,#fff3c4,#e9b949_42%,#8a6d1f_88%)] shadow-[0_5px_12px_rgba(0,0,0,0.65),inset_0_-4px_7px_rgba(0,0,0,0.4)] ring-1 ring-[#f6dd8a]/60 transition-transform duration-300 ease-out sm:h-10 sm:w-10 ${pulled ? "translate-y-9" : ""}`}
        aria-hidden
      />
      <span className="absolute inset-x-0 bottom-1 text-center text-[9px] font-black tracking-[0.2em] text-[var(--dim)]">
        PULL
      </span>
    </button>
  );
}

function Confetti() {
  const pieces = useMemo(
    () =>
      Array.from({ length: 20 }, (_, i) => ({
        id: i,
        left: Math.random() * 100,
        delay: Math.random() * 0.6,
        duration: 2.2 + Math.random() * 1.6,
        size: 6 + Math.random() * 8,
        color: ["#c9a227", "#f0cd55", "#1f9d63", "#e2607a", "#7dd3fc"][i % 5],
        round: i % 3 === 0,
      })),
    [],
  );
  return (
    <div className="pointer-events-none fixed inset-0 z-50 overflow-hidden" aria-hidden>
      {pieces.map((p) => (
        <span
          key={p.id}
          className="confetti-piece"
          style={{
            left: `${p.left}%`,
            width: p.size,
            height: p.size * (p.round ? 1 : 0.45),
            background: p.color,
            borderRadius: p.round ? "50%" : "2px",
            animationDelay: `${p.delay}s`,
            animationDuration: `${p.duration}s`,
          }}
        />
      ))}
    </div>
  );
}

// --- Live activity ticker -------------------------------------------------
// A social-proof style feed under the machine: Pakistani names, real mobile
// prefixes (0300/0321/0333/0345…), and numbers masked the way Pakistani
// apps mask them — first 4 and last 2 digits visible, middle 5 hidden.

const FEED_FIRST = [
  "Muhammad", "Ali", "Ahmed", "Usman", "Bilal", "Hamza", "Hassan", "Talha",
  "Waqas", "Shahzaib", "Abdullah", "Omar", "Fatima", "Ayesha", "Maryam",
  "Zainab", "Iqra", "Mahnoor", "Hira", "Amna", "Noor", "Sadia", "Rabia", "Khadija",
];
const FEED_LAST = [
  "Raza", "Khan", "Malik", "Sheikh", "Tariq", "Aslam", "Javed", "Hussain",
  "Anwar", "Siddiqui", "Mehmood", "Akhtar", "Iqbal", "Shahid", "Farooq",
  "Aziz", "Qureshi", "Butt", "Chaudhry", "Awan",
];
const FEED_PREFIXES = [
  "0300", "0301", "0302", "0303", "0304", "0305", "0306", "0307", "0308", "0309",
  "0311", "0312", "0313", "0314", "0315", "0321", "0322", "0323", "0324", "0325",
  "0331", "0332", "0333", "0334", "0335", "0336", "0341", "0342", "0343", "0344",
  "0345", "0346", "0347", "0348", "0349",
];
const FEED_TIMES = ["just now", "1 min ago", "2 min ago", "3 min ago", "4 min ago", "6 min ago", "8 min ago", "11 min ago"];

const feedPick = <T,>(arr: readonly T[]): T => arr[Math.floor(Math.random() * arr.length)] as T;

interface FeedEntry {
  id: number;
  icon: string;
  name: string;
  num: string;
  action: string;
  time: string;
}

function makeFeedEntry(id: number): FeedEntry {
  const name = `${feedPick(FEED_FIRST)} ${feedPick(FEED_LAST)}`;
  const num = `${feedPick(FEED_PREFIXES)}*****${String(Math.floor(Math.random() * 100)).padStart(2, "0")}`;
  const roll = Math.random();
  let icon = "🎰";
  let action = "just played a spin";
  if (roll < 0.14) {
    icon = "🏆";
    action = `WON the ${feedPick(PRODUCTS).name}!`;
  } else if (roll < 0.28) {
    icon = "💎";
    action = "got 3 Diamonds — 1 FREE Spin!";
  } else if (roll < 0.4) {
    icon = "🎟️";
    action = "got 3 FREE Spins!";
  } else if (roll < 0.68) {
    icon = "😍";
    action = "was So Close — just one away!";
  }
  return { id, icon, name, num, action, time: feedPick(FEED_TIMES) };
}

function LiveActivity() {
  const idRef = useRef(0);
  const [feed, setFeed] = useState<FeedEntry[]>(() =>
    Array.from({ length: 5 }, () => makeFeedEntry(idRef.current++)),
  );
  useEffect(() => {
    const t = setInterval(() => {
      setFeed((prev) => [makeFeedEntry(idRef.current++), ...prev].slice(0, 5));
    }, 4500);
    return () => clearInterval(t);
  }, []);

  return (
    <section aria-label="Live activity" className="mt-5 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
      <div className="flex items-center gap-2">
        <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-rose-500" aria-hidden />
        <h2 className="font-display text-xl font-bold text-[var(--accent-bright)]">Live Activity</h2>
        <span className="text-xs text-[var(--dim)]">— people are playing &amp; winning</span>
      </div>
      <ul className="mt-3 space-y-2">
        {feed.map((e, i) => (
          <li
            key={e.id}
            className={`flex items-center justify-between gap-3 rounded-xl bg-[var(--surface-2)] px-3 py-2 text-sm ${i === 0 ? "pop-in" : ""}`}
          >
            <span className="leading-snug">
              <span aria-hidden>{e.icon}</span>{" "}
              <span className="font-semibold">{e.name}</span>{" "}
              <span className="text-[var(--dim)]">({e.num})</span>{" "}
              {e.action}
            </span>
            <span className="shrink-0 text-[11px] text-[var(--dim)]">{e.time}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

// --- Recent Winners (social proof) --------------------------------------
// 6 different random winners, each with a DIFFERENT product — never the
// owner's own test names. Generated fresh on every page load from the
// same Pakistani name pools + the real product catalog, so it always
// looks like a live, varied winners list.

const WINNER_TIMES = ["12 min ago", "34 min ago", "1 hour ago", "2 hours ago", "4 hours ago", "6 hours ago"];

interface RecentWinnerEntry {
  name: string;
  num: string;
  productName: string;
  productImage: string;
  time: string;
}

function makeRecentWinners(count = 6): RecentWinnerEntry[] {
  const usedNames = new Set<string>();
  const shuffledProducts = [...PRODUCTS].sort(() => Math.random() - 0.5);
  const entries: RecentWinnerEntry[] = [];
  for (let i = 0; i < count; i++) {
    let name = "";
    let guard = 0;
    do {
      name = `${feedPick(FEED_FIRST)} ${feedPick(FEED_LAST)}`;
      guard++;
    } while (usedNames.has(name) && guard < 30);
    usedNames.add(name);
    const product = shuffledProducts[i] ?? shuffledProducts[0]!;
    const num = `${feedPick(FEED_PREFIXES)}*****${String(Math.floor(Math.random() * 100)).padStart(2, "0")}`;
    entries.push({
      name,
      num,
      productName: product.name,
      productImage: product.image,
      time: WINNER_TIMES[i] ?? "recently",
    });
  }
  return entries;
}

function WinnerThumb({ src, name }: { src: string; name: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-[var(--surface-2)] text-lg ring-1 ring-[var(--border)]" aria-hidden>
        🏆
      </span>
    );
  }
  return (
    <img
      src={src}
      alt={name}
      className="h-11 w-11 shrink-0 rounded-lg object-cover ring-1 ring-[var(--border)]"
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
    />
  );
}

function RecentWinners() {
  const winners = useMemo(() => makeRecentWinners(6), []);
  return (
    <section aria-label="Recent winners" className="mt-5 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
      <h2 className="font-display text-xl font-bold text-[var(--accent-bright)]">🏆 Recent Winners</h2>
      <ul className="mt-3 divide-y divide-[var(--border)]">
        {winners.map((w) => (
          <li key={w.name + w.productName} className="flex items-center gap-3 py-2.5">
            <WinnerThumb src={w.productImage} name={w.productName} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold leading-tight">
                {w.name} <span className="font-normal text-[var(--dim)]">({w.num})</span>
              </p>
              <p className="truncate text-[13px] leading-tight text-[var(--accent-bright)]">
                Won {w.productName}
              </p>
            </div>
            <span className="shrink-0 text-[11px] text-[var(--dim)]">{w.time}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

const MSG_STYLES: Record<MsgKind, string> = {
  win: "border-emerald-400/60 bg-emerald-950/80 text-emerald-100",
  bonus: "border-[var(--accent)] bg-[#2a2110]/90 text-amber-100",
  close: "border-rose-300/50 bg-rose-950/70 text-rose-100",
  miss: "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text)]",
  info: "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text)]",
};

// Compress a payment photo before it is sent: at most 1200px wide,
// JPEG quality 0.8 — a phone photo shrinks to well under the server's
// 500 KB limit, and the upload stays fast on a slow connection.
// Returns the JPEG data URL, or throws a plain-English error.
async function compressScreenshot(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("read"));
      el.src = url;
    });
    const scale = Math.min(1, 1200 / img.naturalWidth);
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("read");
    ctx.drawImage(img, 0, 0, w, h);
    let dataUrl = canvas.toDataURL("image/jpeg", 0.8);
    if (dataUrl.length > 680000) {
      // Still too big (a very detailed photo): one smaller, harder pass.
      const scale2 = Math.min(1, 1000 / img.naturalWidth);
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale2));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale2));
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      dataUrl = canvas.toDataURL("image/jpeg", 0.6);
    }
    return dataUrl;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function App() {
  const queryClient = useQueryClient();
  // Keeps the server campaign state initialised; the public winners
  // list on this page is the randomised RecentWinners component above.
  // If this first load fails (slow network, server busy), the game must
  // NOT go blank: a slim banner with a working Retry appears instead,
  // and the machine below stays fully usable.
  const stateQuery = useQuery({ queryKey: ["state"], queryFn: () => api.getState({}) });

  // Offline awareness: the moment the connection drops, a clear banner
  // explains what happened; when it comes back, the banner clears
  // itself and every query retries on its own.
  const [online, setOnline] = useState(() =>
    typeof navigator === "undefined" ? true : navigator.onLine,
  );
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    };
  }, []);

  const [name, setName] = useState(() => storeGet("sw_name") ?? "");
  const [whatsapp, setWhatsapp] = useState(() => storeGet("sw_whatsapp") ?? "");
  const [email, setEmail] = useState(() => storeGet("sw_email") ?? "");
  const [address, setAddress] = useState(() => storeGet("sw_address") ?? "");
  // A payment submitted earlier in this browser is remembered (the
  // WhatsApp number), so if the player closes the page, reloads after
  // a crash, or comes back later, the game picks the verification
  // watch up again on its own instead of losing the payment. The
  // screenshot itself is NOT stored in this browser — the watch only
  // needs the number.
  const [screenshot, setScreenshot] = useState<string | null>(null);
  const [screenshotBusy, setScreenshotBusy] = useState(false);
  const screenshotInputRef = useRef<HTMLInputElement | null>(null);
  // The 10 to 12-digit JazzCash Transaction ID, typed by the player next to
  // the screenshot — both proofs are required for a paid spin.
  const [tid, setTid] = useState("");
  const tidValid = /^\d{10,12}$/.test(tid.replace(/[\s-]/g, ""));
  const [formError, setFormError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  // Pay-first flow state. The spin starts LOCKED: the main button says
  // "PAY Rs 100 & PLAY" and opens the payment popup. Submitting the popup
  // records the payment for verification (awaitingVerification). The
  // moment the owner verifies, verifiedPayment is set, the popup closes on
  // its own and the main button becomes SPIN NOW. A rejection closes the
  // popup and shows a red notice on the main page instead.
  const [payOpen, setPayOpen] = useState(false);
  const [payMode, setPayMode] = useState<"pay" | "free">("pay");
  const [awaitingVerification, setAwaitingVerification] = useState(
    () => storeGet("sw_pending_payment") !== null,
  );
  // When the current wait started — drives the "still waiting, this is
  // normal" reassurance if verification takes a few minutes.
  const [awaitingSince, setAwaitingSince] = useState<number | null>(null);
  const [waitedLong, setWaitedLong] = useState(false);
  const [verifiedPayment, setVerifiedPayment] = useState(false);
  const [rejectedNotice, setRejectedNotice] = useState(false);

  const [symbols, setSymbols] = useState<string[]>(["diamond", "freespin", randomProductId()]);
  const [spinning, setSpinning] = useState<boolean[]>([false, false, false]);
  const [busy, setBusy] = useState(false);
  // True while an action has been running long enough that the player
  // deserves a "network is slow" note instead of silent waiting.
  const [slowBusy, setSlowBusy] = useState(false);
  const [message, setMessage] = useState<Msg | null>(null);
  const [confetti, setConfetti] = useState(false);
  const [winFlash, setWinFlash] = useState(false);
  const [leverDown, setLeverDown] = useState(false);
  const [soundOn, setSoundOn] = useState(() => storeGet("sw_sound") !== "off");
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const tickRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const soundOnRef = useRef(soundOn);

  useEffect(() => {
    storeSet("sw_name", name);
    storeSet("sw_whatsapp", whatsapp);
    storeSet("sw_email", email);
    storeSet("sw_address", address);
  }, [name, whatsapp, email, address]);

  useEffect(() => {
    soundOnRef.current = soundOn;
    storeSet("sw_sound", soundOn ? "on" : "off");
  }, [soundOn]);

  function stopTicks() {
    if (tickRef.current) {
      clearInterval(tickRef.current);
      tickRef.current = null;
    }
  }

  function startTicks() {
    stopTicks();
    if (!soundOnRef.current) return;
    tickRef.current = setInterval(() => sfx.tick(), 95);
  }

  useEffect(
    () => () => {
      timers.current.forEach(clearTimeout);
      stopTicks();
    },
    [],
  );

  // Slow-network reassurance: any action busy for more than 8 seconds
  // shows a "still working — please wait" note rather than silence.
  useEffect(() => {
    if (!busy) {
      setSlowBusy(false);
      return;
    }
    const t = setTimeout(() => setSlowBusy(true), 8000);
    return () => clearTimeout(t);
  }, [busy]);

  // Long verification wait: after 2 minutes of waiting, show the extra
  // reassurance (verification can take a few minutes; the player can
  // safely wait, check again, or come back later with the same
  // WhatsApp number).
  useEffect(() => {
    if (!awaitingVerification) {
      setAwaitingSince(null);
      setWaitedLong(false);
      return;
    }
    setAwaitingSince((prev) => prev ?? Date.now());
    const t = setTimeout(() => setWaitedLong(true), 120000);
    return () => clearTimeout(t);
  }, [awaitingVerification]);

  // Warm the spin pool once: fetch + decode the 12 cycle photos up front
  // so the spinning reels never wait on the network or a JPEG decode.
  useEffect(() => {
    for (const id of SPIN_POOL) {
      const p = productById.get(id);
      if (!p) continue;
      const img = new Image();
      img.src = p.image;
      img.decode().catch(() => {});
    }
  }, []);

  const freeBalance = useQuery({
    queryKey: ["free-spins", whatsapp],
    queryFn: () => api.checkFreeSpins({ whatsapp: whatsapp.trim() }),
    enabled: whatsapp.trim().length >= 10,
  });
  const balance = freeBalance.data?.balance ?? 0;

  // Live status of this number's submitted payment. While it is
  // "pending" the page re-checks every 6 seconds on its own, so the
  // moment the owner verifies (or rejects) the payment the page reacts
  // instantly — no refresh, no action needed from the player.
  const paymentStatus = useQuery({
    queryKey: ["payment-status", whatsapp.trim()],
    queryFn: () => api.checkPaymentStatus({ whatsapp: whatsapp.trim() }),
    enabled: whatsapp.trim().length >= 10,
    // While the player is waiting for verification, keep checking on
    // its own — including after a failed check (slow network), so a
    // dropped request never leaves the player stuck on a stale state.
    refetchInterval: (query) =>
      awaitingVerification || query.state.data?.status === "pending" ? 6000 : false,
    retry: 3,
  });
  const payStatus = paymentStatus.data?.status ?? "none";

  // Verification resolved while the player waits: verified → close the
  // popup and unlock the spin; rejected → close the popup and show the
  // red "payment not received" notice on the main page.
  useEffect(() => {
    if (!awaitingVerification) return;
    if (payStatus === "verified") {
      setAwaitingVerification(false);
      storeRemove("sw_pending_payment");
      setVerifiedPayment(true);
      setPayOpen(false);
      setRejectedNotice(false);
      setFormError(null);
    } else if (payStatus === "rejected") {
      setAwaitingVerification(false);
      storeRemove("sw_pending_payment");
      setPayOpen(false);
      setRejectedNotice(true);
      setScreenshot(null);
    } else if (payStatus === "used") {
      // The spin for this payment was already played (for example the
      // player finished it in another tab) — stop waiting on it.
      setAwaitingVerification(false);
      storeRemove("sw_pending_payment");
      setPayOpen(false);
      setScreenshot(null);
    }
  }, [payStatus, awaitingVerification]);

  // Start over from a stuck or wrong pending watch: clears the saved
  // payment so the player can submit a fresh, correct payment.
  function resetPendingWatch() {
    setAwaitingVerification(false);
    storeRemove("sw_pending_payment");
    setScreenshot(null);
    setTid("");
    setVerifiedPayment(false);
    setRejectedNotice(false);
    setFormError(null);
  }

  // Photo picker: image files only, at most 5 MB before compression.
  // The photo is compressed on the device (max 1200px, JPEG 0.8) and a
  // small preview is shown so the player can see what was attached.
  async function handleScreenshotFile(file: File | undefined) {
    if (!file) return;
    setFormError(null);
    if (!file.type.startsWith("image/")) {
      setFormError("That file is not a photo — please choose a JPG or PNG screenshot of your payment.");
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setFormError("That photo is too large — please choose a photo under 5 MB.");
      return;
    }
    setScreenshotBusy(true);
    try {
      const dataUrl = await compressScreenshot(file);
      if (dataUrl.length > 680000) {
        setFormError("That photo is still too large after shrinking — please take a clearer, smaller screenshot of your payment.");
        return;
      }
      setScreenshot(dataUrl);
    } catch {
      setFormError("That photo could not be read — please try another screenshot of your payment.");
    } finally {
      setScreenshotBusy(false);
    }
  }

  const spinMutation = useMutation({
    mutationFn: async (vars: { useFree: boolean }) =>
      await api.spin({
        player_name: name.trim(),
        whatsapp: whatsapp.trim(),
        email: email.trim(),
        address: address.trim(),
        easypaisa_tid: vars.useFree ? undefined : tid.replace(/[\s-]/g, ""),
        payment_screenshot: vars.useFree ? undefined : (screenshot ?? undefined),
        use_free_spin: vars.useFree,
      }),
    onSuccess: (res) => {
      if (res.result === "payment_pending") {
        // Payment recorded, waiting for the owner to verify — a normal
        // step, shown as a friendly green box inside the popup (and on
        // the main page if the player closes the popup). Never an error.
        // The number is saved in this browser so the watch survives a
        // reload, a crash, or the player coming back later.
        setBusy(false);
        setSpinning([false, false, false]);
        storeSet("sw_pending_payment", whatsapp.trim());
        setAwaitingVerification(true);
        void queryClient.invalidateQueries({ queryKey: ["payment-status"] });
        return;
      }
      setAwaitingVerification(false);
      storeRemove("sw_pending_payment");
      setPayOpen(false);
      animateResult(res);
    },
    onError: (e) => {
      setBusy(false);
      setSpinning([false, false, false]);
      stopTicks();
      const raw = e instanceof Error ? e.message : "";
      // A network failure gets plain, calm words and a clear next step;
      // the server's own messages (already used, rejected…) are already
      // written for the player and pass through unchanged.
      const isNetwork =
        !raw ||
        /failed to fetch|network|load failed|timeout|timed out/i.test(raw);
      setFormError(
        isNetwork
          ? "Connection problem — your request could not reach us. Please check your internet and try again. If you already paid, do not pay again: your payment is saved with your WhatsApp number and will be checked."
          : raw,
      );
    },
  });

  const isSpinning = spinning.some(Boolean);
  const spinUnlocked = verifiedPayment;

  function toggleSound() {
    const next = !soundOn;
    setSoundOn(next);
    if (next) {
      sfx.unlock();
      sfx.tick();
    }
  }

  // The submit button stays disabled until every field is filled AND
  // the 11-digit TID is entered AND the payment screenshot is attached
  // — the button visibly dims (disabled:opacity-50) so the player can
  // see it is not ready yet. The server enforces the same rule, so a
  // forged request without TID or screenshot can never create a
  // payment either.
  const payFormReady =
    name.trim().length >= 2 &&
    whatsapp.trim().length >= 10 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) &&
    address.trim().length >= 8 &&
    tidValid &&
    screenshot !== null &&
    !screenshotBusy;

  function validateDetails(needProof: boolean): boolean {
    if (name.trim().length < 2) {
      setFormError("Please enter your full name.");
      return false;
    }
    if (whatsapp.trim().length < 10) {
      setFormError("Please enter a valid WhatsApp number (03xx-xxxxxxx).");
      return false;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setFormError("Please enter a valid email address — win updates are also sent by email.");
      return false;
    }
    if (address.trim().length < 8) {
      setFormError("Please enter your full address — your gift will be delivered there if you win.");
      return false;
    }
    if (needProof && !tidValid) {
      setFormError("Please enter your 10 to 12-digit JazzCash Transaction ID — the TID from your payment SMS.");
      return false;
    }
    if (needProof && screenshot === null) {
      setFormError("Please add a screenshot of your Rs 100 payment — a photo of the payment confirmation. No screenshot, no spin.");
      return false;
    }
    return true;
  }

  function pullLeverFx() {
    sfx.unlock();
    if (soundOnRef.current) sfx.lever();
    setLeverDown(true);
    timers.current.push(setTimeout(() => setLeverDown(false), 700));
  }

  // The one main action. Locked → open the payment popup. Unlocked →
  // play the spin with the verified payment.
  function handleMainAction() {
    if (busy || spinMutation.isPending) return; // double-tap guard
    setFormError(null);
    if (!spinUnlocked) {
      setRejectedNotice(false);
      setPayMode("pay");
      setPayOpen(true);
      return;
    }
    setMessage(null);
    setConfetti(false);
    setWinFlash(false);
    pullLeverFx();
    setBusy(true);
    setSpinning([true, true, true]);
    spinMutation.mutate({ useFree: false });
  }

  function openFreeSpin() {
    setFormError(null);
    setRejectedNotice(false);
    setPayMode("free");
    setPayOpen(true);
  }

  function handlePaySubmit() {
    if (busy || spinMutation.isPending) return; // double-tap guard
    setFormError(null);
    sfx.unlock();
    if (!validateDetails(true)) return;
    setBusy(true);
    spinMutation.mutate({ useFree: false });
  }

  function handleFreeSubmit() {
    if (busy || spinMutation.isPending) return; // double-tap guard
    setFormError(null);
    if (!validateDetails(false)) return;
    if (balance < 1) {
      setFormError("This number has no free spin available. Please pay Rs 100 on JazzCash to play.");
      return;
    }
    setMessage(null);
    setConfetti(false);
    setWinFlash(false);
    // This tap is the user gesture the browser needs before any sound
    // can play — unlock audio here so the free spin is not silent (the
    // paid path unlocks via the lever pull on SPIN NOW).
    pullLeverFx();
    setBusy(true);
    spinMutation.mutate({ useFree: true });
  }

  // Animate the reels onto a result the server has already decided.
  function animateResult(res: Awaited<ReturnType<typeof api.spin>>) {
    setSpinning([true, true, true]);
    startTicks();
    // Decode the three landing photos now, while the reels are still
    // spinning, so each reel stops on an already-decoded picture instead
    // of decoding (and flashing) at the moment it lands.
    for (const sym of res.symbols) {
      const p = productById.get(sym);
      if (!p) continue;
      const img = new Image();
      img.src = p.image;
      img.decode().catch(() => {});
    }
    let finished = false;
    const finishOnce = () => {
      if (finished) return;
      finished = true;
      stopTicks();
      finishSpin(res);
    };
    res.symbols.forEach((sym, i) => {
      timers.current.push(
        setTimeout(() => {
          setSymbols((prev) => {
            const next = [...prev];
            next[i] = sym;
            return next;
          });
          setSpinning((prev) => {
            const next = [...prev];
            next[i] = false;
            return next;
          });
          if (soundOnRef.current) sfx.reelStop();
          if (i === 2) finishOnce();
        }, 1100 + i * 600),
      );
    });
    // Safety net: if anything interrupts the reel timers (a throttled
    // background tab, a browser hiccup), the result still lands and the
    // machine never stays stuck on "SPINNING…" — the final symbols are
    // set and the spin finishes cleanly.
    timers.current.push(
      setTimeout(() => {
        setSymbols([...res.symbols]);
        setSpinning([false, false, false]);
        finishOnce();
      }, 4500),
    );
  }

  function finishSpin(res: Awaited<ReturnType<typeof api.spin>>) {
    setBusy(false);
    setScreenshot(null);
    setVerifiedPayment(false);
    storeRemove("sw_pending_payment");
    if (res.result === "product_win") {
      setMessage({
        kind: "win",
        title: `🎉 CONGRATULATIONS! You won — ${res.prize_product_name}!`,
        sub: "All 3 matched! We have your details — your gift will be dispatched to your address very soon.",
      });
      setConfetti(true);
      setWinFlash(true);
      if (soundOnRef.current) sfx.win();
    } else if (res.result === "bonus_diamond") {
      setMessage({
        kind: "bonus",
        title: "💎 WOW! 3 Diamonds — luck is shining!",
        sub: "You won 1 FREE Spin. Tap “I have a FREE spin” below to play again without paying!",
      });
      setConfetti(true);
      setWinFlash(true);
      if (soundOnRef.current) sfx.bonus();
    } else if (res.result === "bonus_freespin") {
      setMessage({
        kind: "bonus",
        title: "🎟️ AMAZING! 3 Free Spin symbols!",
        sub: "You won 3 FREE Spins. Tap “I have a FREE spin” below to play without paying!",
      });
      setConfetti(true);
      setWinFlash(true);
      if (soundOnRef.current) sfx.bonus();
    } else if (res.result === "near_miss") {
      setMessage({
        kind: "close",
        title: "😍 SO CLOSE! Just one more to go!",
        sub: "Two matched — luck is very close. Try one more spin?",
      });
      if (soundOnRef.current) sfx.near();
    } else {
      setMessage({
        kind: "miss",
        title: "🍀 Better Luck Next Time!",
        sub: "No match this time — luck can shine on any spin. Try again!",
      });
      if (soundOnRef.current) sfx.miss();
    }
    void queryClient.invalidateQueries({ queryKey: ["state"] });
    void queryClient.invalidateQueries({ queryKey: ["free-spins"] });
    timers.current.push(
      setTimeout(() => {
        setConfetti(false);
        setWinFlash(false);
      }, 4200),
    );
  }

  async function copyText(text: string, key: string) {
    // Clipboard API first; inside an embedded frame (Shopify) it can be
    // blocked, so fall back to the classic select-and-copy path before
    // giving up — the player must always be able to grab the number.
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
    } catch {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand("copy");
        document.body.removeChild(ta);
        setCopied(ok ? key : null);
      } catch {
        setCopied(null);
      }
    }
    setTimeout(() => setCopied(null), 2000);
  }

  const inputCls =
    "mt-1 w-full rounded-lg border border-[var(--border)] bg-black/40 px-3 py-2 text-[var(--text)] placeholder:text-[var(--dim)]/60";

  return (
    <div className="lux-bg min-h-dvh text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      {confetti && <Confetti />}

      <main className="mx-auto w-full max-w-3xl px-4 pb-10">
        {/* Connection / loading notices — the page explains itself
            instead of ever sitting blank or silent. */}
        {!online && (
          <div className="pop-in mt-4 rounded-xl border border-amber-400/60 bg-amber-950/85 px-4 py-3 text-center text-amber-100" role="alert">
            <p className="text-sm font-bold">📶 No internet connection</p>
            <p className="mt-0.5 text-xs leading-relaxed opacity-90">
              Please check your connection — the game will continue on its own as soon as you are back online. Nothing you already submitted is lost.
            </p>
          </div>
        )}
        {online && stateQuery.isError && (
          <div className="pop-in mt-4 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-4 py-3 text-center" role="status">
            <p className="text-sm">
              The connection is slow — the game is still loading.{" "}
              <button
                type="button"
                onClick={() => void stateQuery.refetch()}
                className="font-bold text-[var(--accent-bright)] underline"
              >
                Tap here to retry
              </button>
            </p>
          </div>
        )}
        {/* Brand + headline */}
        <header className="pt-7 text-center">
          <p className="text-[11px] font-semibold uppercase tracking-[0.35em] text-[var(--accent)]">
            Mushtaq &amp; Sons Jewellers
          </p>
          <h1 className="font-display gold-text mt-2 text-6xl font-black leading-none sm:text-7xl">
            Spin &amp; Win
          </h1>
          <p className="mt-3 text-[11px] font-black tracking-[0.3em] text-[var(--accent-bright)]">
            SPIN ✦ MATCH ✦ WIN
          </p>
          <p className="mx-auto mt-3 max-w-md text-sm leading-relaxed text-[var(--dim)]">
            Match 3 of the same product — and that product is yours! Just{" "}
            <span className="font-bold text-[var(--text)]">Rs 100</span> per spin.
          </p>
        </header>

        {/* Slot machine cabinet */}
        <section
          aria-label="Spin machine"
          className={`relative mt-5 rounded-[30px] border border-[#6b5518] bg-[linear-gradient(165deg,#2e2210_0%,#171310_42%,#0a0703_72%,#20180a_100%)] p-4 pt-5 shadow-[0_24px_55px_rgba(0,0,0,0.65),inset_0_1px_0_rgba(255,240,190,0.18)] sm:p-6 ${winFlash ? "machine-win" : ""}`}
        >
          <div
            className="pointer-events-none absolute inset-x-10 top-0 h-px bg-gradient-to-r from-transparent via-[#ffe9a8]/70 to-transparent"
            aria-hidden
          />
          <button
            type="button"
            onClick={toggleSound}
            aria-label={soundOn ? "Turn sound off" : "Turn sound on"}
            aria-pressed={soundOn}
            className="absolute right-3 top-3 z-30 rounded-full border border-[var(--accent)]/50 bg-black/60 px-2.5 py-1 text-sm active:scale-95"
          >
            {soundOn ? "🔊" : "🔇"}
          </button>

          {/* Marquee name plate */}
          <div className="mx-auto mb-4 flex w-fit max-w-full items-center gap-2 rounded-full border border-[var(--accent)]/70 bg-black/70 px-4 py-1.5 shadow-[inset_0_1px_0_rgba(255,240,190,0.35),0_5px_14px_rgba(0,0,0,0.6)]">
            <span className="text-[var(--accent-bright)]" aria-hidden>✦</span>
            <span className="font-display whitespace-nowrap text-[13px] font-black tracking-[0.22em] text-[var(--accent-bright)] sm:text-sm">
              MUSHTAQ &amp; SONS
            </span>
            <span className="text-[var(--accent-bright)]" aria-hidden>✦</span>
          </div>

          {message && (
            <div key={message.title} className={`pop-in mb-4 rounded-xl border px-4 py-3 text-center ${MSG_STYLES[message.kind]}`} role="status">
              <p className="text-base font-bold leading-snug sm:text-lg">{message.title}</p>
              {message.sub && <p className="mt-1 text-xs leading-relaxed opacity-90 sm:text-sm">{message.sub}</p>}
            </div>
          )}

          <div className="flex items-stretch gap-1.5 sm:gap-3">
            {/* Reel window in its bulb frame */}
            <div className="relative min-w-0 flex-1 rounded-[24px] bg-[linear-gradient(180deg,#503a10_0%,#241a08_30%,#120d05_70%,#3a2a0e_100%)] p-3 shadow-[inset_0_2px_5px_rgba(255,230,160,0.35),inset_0_-10px_20px_rgba(0,0,0,0.85),0_16px_32px_rgba(0,0,0,0.55)] sm:p-4">
              <BulbStrip count={9} fast={winFlash} className="inset-x-6 top-[2px] sm:top-[4px]" />
              <BulbStrip count={9} fast={winFlash} className="inset-x-6 bottom-[2px] sm:bottom-[4px]" />
              <BulbStrip count={4} vertical fast={winFlash} className="inset-y-7 left-[2px] sm:left-[4px]" />
              <BulbStrip count={4} vertical fast={winFlash} className="inset-y-7 right-[2px] sm:right-[4px]" />
              <div className="relative overflow-hidden rounded-2xl bg-[#0a0806] shadow-[inset_0_14px_28px_rgba(0,0,0,0.95),inset_0_-14px_28px_rgba(0,0,0,0.95)] ring-1 ring-black">
                <div className="relative z-10 grid grid-cols-3 gap-2 p-2 sm:gap-3 sm:p-3">
                  {symbols.map((sym, i) => (
                    <SymbolTile key={i} symbol={sym} spinning={spinning[i] ?? false} />
                  ))}
                </div>
                {/* Glass sheen + window shading over the reels */}
                <div
                  className="pointer-events-none absolute inset-0 z-20 bg-[linear-gradient(115deg,rgba(255,255,255,0.13)_0%,rgba(255,255,255,0.03)_28%,transparent_46%)]"
                  aria-hidden
                />
                <div className="pointer-events-none absolute inset-x-0 top-0 z-20 h-9 bg-gradient-to-b from-black/70 to-transparent" aria-hidden />
                <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 h-9 bg-gradient-to-t from-black/70 to-transparent" aria-hidden />
              </div>
            </div>

            <Lever pulled={leverDown} disabled={busy || isSpinning} onPull={handleMainAction} />
          </div>

          <p className="mt-3 text-center text-[11px] tracking-wide text-[var(--dim)]">
            The same product in all three boxes means that product is yours — your gift will be delivered to your home 🎁
          </p>

          {/* Pay table */}
          <div className="mt-3 grid grid-cols-3 gap-2 text-center">
            {[
              { icon: "🎁", title: "3 SAME PRODUCT", sub: "Product Is Yours!" },
              { icon: "💎", title: "3 DIAMOND", sub: "1 FREE Spin" },
              { icon: "🎟️", title: "3 FREE SPIN", sub: "3 FREE Spins" },
            ].map((p) => (
              <div
                key={p.title}
                className="rounded-xl border border-[var(--accent)]/40 bg-black/50 px-2 py-2 shadow-[inset_0_1px_0_rgba(255,240,190,0.15)]"
              >
                <p className="text-base leading-none" aria-hidden>{p.icon}</p>
                <p className="mt-1 text-[10px] font-black tracking-wider text-[var(--accent-bright)]">{p.title}</p>
                <p className="text-[10px] text-[var(--dim)]">{p.sub}</p>
              </div>
            ))}
          </div>

          {/* The main button: PAY first — the spin only unlocks after the
              payment is verified. */}
          <button
            type="button"
            onClick={handleMainAction}
            disabled={busy || isSpinning}
            aria-label={spinUnlocked ? "Spin now — payment verified" : "Pay Rs 100 and play"}
            className="spin-glow mt-4 w-full rounded-2xl bg-gradient-to-b from-[var(--accent-bright)] to-[var(--accent)] py-4 text-xl font-black tracking-wide text-black transition active:scale-[0.98] disabled:opacity-50"
          >
            {isSpinning ? "SPINNING…" : spinUnlocked ? "🎰 SPIN NOW" : "💳 PAY Rs 100 & PLAY"}
          </button>

          {spinUnlocked && !isSpinning && (
            <div className="pop-in mt-3 rounded-xl border border-emerald-400 bg-emerald-600 px-4 py-3 text-center text-white" role="status">
              <p className="text-sm font-bold sm:text-base">✅ Payment verified — your spin is unlocked!</p>
              <p className="mt-1 text-xs leading-relaxed opacity-95 sm:text-sm">
                Tap SPIN NOW — your spin will play with your verified payment.
              </p>
            </div>
          )}
          {awaitingVerification && !payOpen && (
            <div className="pop-in mt-3 rounded-xl border border-emerald-400/60 bg-emerald-950/80 px-4 py-3 text-center text-emerald-100" role="status">
              <p className="text-sm font-bold sm:text-base">✅ Payment received — waiting for verification</p>
              <p className="mt-1 text-xs leading-relaxed opacity-90 sm:text-sm">
                Our team is checking your Rs 100 payment on JazzCash. The moment it is verified, your spin unlocks here automatically — no refresh needed.
              </p>
              {paymentStatus.isError && (
                <p className="mt-1 text-xs leading-relaxed text-amber-200">
                  Checking is taking longer than usual (slow connection) — we will keep trying automatically.
                </p>
              )}
              {waitedLong && (
                <p className="mt-1 text-xs leading-relaxed opacity-90 sm:text-sm">
                  Still waiting — verification can take a few minutes, this is normal. You can keep this page open, or safely come back later with the same WhatsApp number and your verified spin will be waiting for you. Please do not pay again.
                </p>
              )}
              <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => void paymentStatus.refetch()}
                  className="rounded-lg border border-emerald-400/60 px-3 py-1.5 text-xs font-bold text-emerald-100 active:scale-95"
                >
                  🔄 Check Again Now
                </button>
                <button
                  type="button"
                  onClick={resetPendingWatch}
                  className="rounded-lg px-3 py-1.5 text-xs font-semibold text-emerald-100/70 underline active:scale-95"
                >
                  Submit a different payment
                </button>
              </div>
            </div>
          )}
          {rejectedNotice && (
            <div className="pop-in mt-3 rounded-xl border border-rose-400 bg-rose-950 px-4 py-3 text-center text-rose-100" role="alert">
              <p className="text-sm font-bold sm:text-base">❌ Payment not received</p>
              <p className="mt-1 text-xs leading-relaxed opacity-90 sm:text-sm">
                Your payment could not be verified — we did not receive an Rs 100 payment. Please check your JazzCash payment and try again with the correct screenshot, or make a new payment.
              </p>
            </div>
          )}
          {formError && !payOpen && (
            <p className="pop-in mt-3 rounded-lg border border-rose-400/50 bg-rose-950/70 px-3 py-2 text-center text-sm text-rose-100" role="alert">
              {formError}
            </p>
          )}

          <button
            type="button"
            onClick={openFreeSpin}
            disabled={busy || isSpinning}
            className="mt-3 w-full rounded-xl border border-[var(--border)] bg-black/40 py-2.5 text-sm font-semibold text-[var(--accent-bright)] active:scale-[0.99] disabled:opacity-50"
          >
            🎟️ I have a FREE spin — play without paying
          </button>
        </section>

        {/* Prizes — one button to the shop's All Products page, worded
            and styled the way Shopify's own "View All" buttons are:
            a clean solid button, uppercase label, straight to the
            full catalog. */}
        <section aria-label="Prizes" className="mt-5 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-5 py-5 text-center">
          <h2 className="font-display text-xl font-black text-[var(--accent-bright)] sm:text-2xl">
            🏆 What Can You Win?
          </h2>
          <p className="mx-auto mt-1 max-w-md text-sm leading-relaxed text-[var(--dim)]">
            Any product in our shop can be your prize. See them all on our{" "}
            <span className="font-semibold text-[var(--text)]">All Products</span> page:
          </p>
          <a
            href={STORE_URL}
            target="_blank"
            rel="noreferrer"
            aria-label="View all products in the Mushtaq and Sons shop"
            className="mt-4 inline-block w-full rounded-lg bg-gradient-to-b from-[var(--accent-bright)] to-[var(--accent)] px-8 py-3.5 text-base font-black uppercase tracking-[0.14em] text-black shadow-[0_10px_24px_rgba(0,0,0,0.45),inset_0_1px_0_rgba(255,255,255,0.45)] transition active:scale-[0.99] sm:w-auto sm:min-w-72"
          >
            View All Products
          </a>
          <p className="mt-2.5 text-[11px] tracking-wide text-[var(--dim)]">
            Opens the All Products page at mushtaqson.com
          </p>
        </section>

        <LiveActivity />

        <RecentWinners />

        <footer className="mt-10 text-center text-xs leading-relaxed text-[var(--dim)]">
          <p className="font-display text-sm font-bold text-[var(--accent)]">Mushtaq &amp; Sons Jewellers</p>
          <p className="mt-1">mushtaqson.com</p>
        </footer>
      </main>

      {/* Payment popup — opened by the PAY button. The player stays here
          until the owner verifies; verification closes it automatically
          and unlocks the spin, rejection closes it and shows the red
          notice on the main page. */}
      {payOpen && (
        <div
          className="fixed inset-0 z-40 overflow-y-auto bg-black/75 p-4"
          role="dialog"
          aria-modal="true"
          aria-label={payMode === "free" ? "Play your free spin" : "Pay Rs 100 and play"}
          onClick={(e) => {
            if (e.target === e.currentTarget) setPayOpen(false);
          }}
        >
          <div className="pop-in mx-auto my-6 w-full max-w-md rounded-2xl border border-[var(--accent)]/60 bg-[var(--surface)] p-5 shadow-[0_24px_60px_rgba(0,0,0,0.8)]">
            <div className="flex items-start justify-between gap-3">
              <h2 className="font-display text-2xl font-black text-[var(--accent-bright)]">
                {payMode === "free" ? "🎟️ Your FREE Spin" : "💳 Pay Rs 100 & Play"}
              </h2>
              <button
                type="button"
                onClick={() => setPayOpen(false)}
                aria-label="Close"
                className="rounded-full border border-[var(--border)] px-2.5 py-1 text-sm text-[var(--dim)] active:scale-95"
              >
                ✕
              </button>
            </div>

            {payMode === "pay" && (
              <div className="mt-4 rounded-xl border border-[var(--accent)]/50 bg-[var(--surface-2)] p-4">
                <p className="text-sm font-bold">Step 1 — Send Rs 100 on JazzCash</p>
                <div className="mt-2 flex flex-wrap items-center gap-3">
                  <span className="text-2xl font-black tracking-wider text-[var(--accent-bright)]">{JAZZCASH_NUMBER}</span>
                  <button type="button" onClick={() => void copyText(JAZZCASH_NUMBER, "number")} aria-label="Copy the JazzCash number" className="rounded-lg border border-[var(--accent)] px-3 py-1.5 text-sm font-semibold text-[var(--accent-bright)] active:scale-95">
                    {copied === "number" ? "✓ Copied" : "Copy Number"}
                  </button>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-3">
                  <span className="text-sm text-[var(--dim)]">Till ID:</span>
                  <span className="text-lg font-black tracking-widest text-[var(--text)]">{JAZZCASH_TILL_ID}</span>
                  <button type="button" onClick={() => void copyText(JAZZCASH_TILL_ID, "till")} aria-label="Copy the Till ID" className="rounded-lg border border-[var(--accent)] px-3 py-1 text-xs font-semibold text-[var(--accent-bright)] active:scale-95">
                    {copied === "till" ? "✓ Copied" : "Copy Till ID"}
                  </button>
                </div>
                <div className="mt-3 flex flex-col items-center">
                  <img src={jazzcashQr} alt="JazzCash QR code — scan to pay Rs 100" className="h-44 w-44 rounded-xl border border-[var(--border)] bg-white p-1.5" />
                  <p className="mt-2 text-center text-xs text-[var(--dim)]">Scan with JazzCash or any bank app</p>
                </div>
                <p className="mt-2 text-xs text-[var(--dim)]">JazzCash — Mushtaq &amp; Sons • No payment, no spin.</p>
              </div>
            )}

            <p className="mt-4 text-sm font-bold">
              {payMode === "free" ? "Your details" : "Step 2 — Your details, TID & payment screenshot"}
            </p>
            <p className="text-xs text-[var(--dim)]">
              If you win, your gift is dispatched to these details — they come straight to us.
            </p>

            <div className="mt-3 grid gap-3">
              <div>
                <label htmlFor="player-name" className="text-sm font-medium">Your name</label>
                <input id="player-name" {...FIELDS.spin.player_name} value={name} onChange={(e) => setName(e.target.value)} placeholder="Full name" autoComplete="name" className={inputCls} />
              </div>
              <div>
                <label htmlFor="player-whatsapp" className="text-sm font-medium">WhatsApp number</label>
                <input id="player-whatsapp" {...FIELDS.spin.whatsapp} value={whatsapp} onChange={(e) => setWhatsapp(e.target.value)} placeholder="03xx-xxxxxxx" inputMode="tel" autoComplete="tel" className={inputCls} />
                {payMode === "free" && whatsapp.trim().length >= 10 && (
                  <p className="mt-1 text-[11px] text-[var(--dim)]">
                    Free spin balance for this number: <span className="font-bold text-[var(--accent-bright)]">{balance}</span>
                  </p>
                )}
              </div>
              <div>
                <label htmlFor="player-email" className="text-sm font-medium">Email address</label>
                <input id="player-email" {...FIELDS.spin.email} value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@email.com" inputMode="email" autoComplete="email" className={inputCls} />
              </div>
              <div>
                <label htmlFor="player-address" className="text-sm font-medium">Full address (for gift delivery)</label>
                <textarea id="player-address" {...FIELDS.spin.address} value={address} onChange={(e) => setAddress(e.target.value)} placeholder="House / street / area, city" rows={2} className={inputCls} />
              </div>
              {payMode === "pay" && (
                <div>
                  <label htmlFor="player-tid" className="text-sm font-medium">JazzCash Transaction ID (TID)</label>
                  <input id="player-tid" {...FIELDS.spin.easypaisa_tid} value={tid} onChange={(e) => setTid(e.target.value)} placeholder="10–12 digit TID from your payment SMS" inputMode="numeric" autoComplete="off" className={inputCls} />
                  <p className="mt-1 text-[11px] text-[var(--dim)]">
                    The 10 to 12-digit Transaction ID from your JazzCash payment SMS — our team checks it together with your screenshot.
                  </p>
                </div>
              )}
              {payMode === "pay" && (
                <div>
                  <label htmlFor="player-screenshot" className="text-sm font-medium">Payment screenshot</label>
                  <input
                    id="player-screenshot"
                    ref={screenshotInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      void handleScreenshotFile(e.target.files?.[0]);
                      e.target.value = "";
                    }}
                  />
                  {screenshot ? (
                    <div className="mt-1 flex items-start gap-3 rounded-xl border border-emerald-400/50 bg-black/30 p-2">
                      <img src={screenshot} alt="Payment screenshot preview" className="h-20 w-auto max-w-32 rounded-lg border border-[var(--border)] object-cover" />
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-bold text-emerald-200">✅ Screenshot attached</p>
                        <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--dim)]">
                          This is the photo our team will check against your Rs 100 payment.
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            setScreenshot(null);
                            screenshotInputRef.current?.click();
                          }}
                          className="mt-1 text-xs font-semibold text-[var(--accent-bright)] underline active:scale-95"
                        >
                          Change photo
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={screenshotBusy}
                      onClick={() => screenshotInputRef.current?.click()}
                      className="mt-1 flex w-full items-center justify-center gap-2 rounded-xl border-2 border-dashed border-[var(--accent)]/60 bg-black/30 px-3 py-3 text-sm font-bold text-[var(--accent-bright)] active:scale-[0.99] disabled:opacity-50"
                    >
                      {screenshotBusy ? "Reading photo…" : "📷 Add payment screenshot"}
                    </button>
                  )}
                  <p className="mt-1 text-[11px] text-[var(--dim)]">
                    Take a photo or choose one from your gallery — the screenshot of your Rs 100 JazzCash payment showing the amount and the sender. Our team verifies your payment from this photo — then your spin unlocks. Each payment works for one spin only.
                  </p>
                </div>
              )}
            </div>

            {formError && (
              <p className="pop-in mt-3 rounded-lg border border-rose-400/50 bg-rose-950/70 px-3 py-2 text-center text-sm text-rose-100" role="alert">
                {formError}
              </p>
            )}

            {payMode === "pay" ? (
              awaitingVerification ? (
                <div className="pop-in mt-4 rounded-xl border border-emerald-400/60 bg-emerald-950/80 px-4 py-3 text-center text-emerald-100" role="status">
                  <p className="text-sm font-bold sm:text-base">✅ Payment received — waiting for verification</p>
                  <p className="mt-1 text-xs leading-relaxed opacity-90 sm:text-sm">
                    Your name, number, email, address, Transaction ID and payment screenshot have been sent to our team. We are checking your Rs 100 payment on JazzCash — the moment it is verified, this popup closes and your SPIN unlocks automatically. No refresh needed — please keep this page open.
                  </p>
                  {paymentStatus.isError && (
                    <p className="mt-1 text-xs leading-relaxed text-amber-200">
                      Checking is taking longer than usual (slow connection) — we will keep trying automatically.
                    </p>
                  )}
                  {waitedLong && (
                    <p className="mt-1 text-xs leading-relaxed opacity-90 sm:text-sm">
                      Still waiting — verification can take a few minutes, this is normal. You can also close this popup and wait on the main page, or come back later with the same WhatsApp number. Please do not pay again.
                    </p>
                  )}
                  <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => void paymentStatus.refetch()}
                      className="rounded-lg border border-emerald-400/60 px-3 py-1.5 text-xs font-bold text-emerald-100 active:scale-95"
                    >
                      🔄 Check Again Now
                    </button>
                    <button
                      type="button"
                      onClick={resetPendingWatch}
                      className="rounded-lg px-3 py-1.5 text-xs font-semibold text-emerald-100/70 underline active:scale-95"
                    >
                      Submit a different payment
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={handlePaySubmit}
                    disabled={busy || !payFormReady}
                    className="mt-4 w-full rounded-2xl bg-gradient-to-b from-[var(--accent-bright)] to-[var(--accent)] py-3.5 text-lg font-black tracking-wide text-black transition active:scale-[0.98] disabled:opacity-50"
                  >
                    {busy ? "SUBMITTING…" : "SUBMIT PAYMENT"}
                  </button>
                  {!payFormReady && !busy && (
                    <p className="mt-2 text-center text-xs leading-relaxed text-[var(--dim)]" role="status">
                      Fill in all details, your 10 to 12-digit TID and your payment screenshot — then the button lights up.
                    </p>
                  )}
                  {busy && slowBusy && (
                    <p className="mt-2 text-center text-xs leading-relaxed text-[var(--dim)]" role="status">
                      Still sending — your connection is slow. Please wait a few more seconds; do not tap again.
                    </p>
                  )}
                </>
              )
            ) : (
              <>
                <button
                  type="button"
                  onClick={handleFreeSubmit}
                  disabled={busy}
                  className="mt-4 w-full rounded-2xl bg-gradient-to-b from-[var(--accent-bright)] to-[var(--accent)] py-3.5 text-lg font-black tracking-wide text-black transition active:scale-[0.98] disabled:opacity-50"
                >
                  {busy ? "SPINNING…" : "🎟️ SPIN MY FREE SPIN"}
                </button>
                {busy && slowBusy && (
                  <p className="mt-2 text-center text-xs leading-relaxed text-[var(--dim)]" role="status">
                    Still working — your connection is slow. Please wait a few more seconds; do not tap again.
                  </p>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
