import { useState } from "react";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { AdminPanel } from "./AdminPanel";

// The embed snippet the owner pastes into Shopify. The address is the
// game's OWN subdomain — spin.mushtaqson.com — so customers only ever
// see the Mushtaq & Sons name: not the hosting company's name, not any
// other name. Step 1 below explains exactly how that address is
// connected during hosting; until it is live, the hosted address the
// hosting gives can be used in its place.
const EMBED_SNIPPET = `<!-- Mushtaq & Sons — Spin & Win (paste in Shopify: page → Show HTML) -->
<iframe
  src="https://spin.mushtaqson.com/"
  title="Mushtaq & Sons — Spin & Win"
  style="width:100%;height:1500px;border:0;display:block;max-width:100%;"
  loading="lazy"
  allow="clipboard-write"
></iframe>`;

const HOSTING_STEPS: { title: string; body: string }[] = [
  {
    title: "1 — Host the finished game (one time)",
    body: "The complete game package (frontend, backend, database and this admin page) is handed over ready to deploy — nothing is left to build. The developer/hosting setup deploys it as-is: it needs Node hosting plus a small SQL database, exactly as described in the package's README. No code changes are needed and no feature is missing: pay, verify, spin, reject, win, free spins, this admin page, the prizes button and live activity all run from the same package.",
  },
  {
    title: "2 — Connect your own name: spin.mushtaqson.com",
    body: "In the hosting dashboard, add the custom domain spin.mushtaqson.com to the game. Then, where mushtaqson.com's domain is managed, add one DNS record: type CNAME, name “spin”, value = the target address the hosting dashboard shows. Wait for the secure (HTTPS) certificate to turn active (usually a few minutes). From then on the game lives at https://spin.mushtaqson.com/ — your own name everywhere. Customers never see the hosting company's name or address anywhere: not in the page, not in the game, not in the admin.",
  },
  {
    title: "3 — Set the owner PIN on the hosted admin page",
    body: "Open https://spin.mushtaqson.com/admin.html once, enter the one-time Setup Code (kept privately by the owner — it is never written in the package or on any page) and set the admin PIN. Payment verification then works exactly as it does here, on the same steps.",
  },
];

const SHOPIFY_STEPS: { title: string; body: string }[] = [
  {
    title: "1 — Copy the embed code",
    body: "Copy the code from the box below. It already carries your own address (https://spin.mushtaqson.com/) — nothing in it needs changing once that address is live (hosting steps above). If you embed before the subdomain is connected, temporarily replace the address with the hosted address from the hosting dashboard, then switch it back to spin.mushtaqson.com.",
  },
  {
    title: "2 — Create the page in Shopify",
    body: "In Shopify Admin go to Online Store → Pages → Add page. Title it “Spin & Win”. In the content box, click “Show HTML” (the <> button), paste the embed code, and Save.",
  },
  {
    title: "3 — Add it to the shop menu",
    body: "Go to Online Store → Navigation → Main menu → Add menu item: name “Spin & Win”, link it to the page you just created, and Save. Customers now open the game inside mushtaqson.com — full width, fast on mobile, only Mushtaq & Sons branding.",
  },
  {
    title: "4 — Test it like a customer (full checklist)",
    body: "Open the shop on a phone, tap Spin & Win in the menu, and run the whole journey once: (1) PAY Rs 100 & PLAY opens the payment popup; (2) pay Rs 100 on JazzCash (number, Till ID or QR) and submit your details with the Transaction ID and payment screenshot — the green “waiting for verification” box appears, never an error; (3) verify it here in the admin page — the player's spin unlocks on its own within a few seconds, no refresh; (4) spin plays smoothly and the result shows; (5) repeat once and Reject instead — the player sees the clear red “payment not received” message; (6) check the VIEW ALL PRODUCTS button opens the shop's All Products page. If every step passes, the game is live and complete.",
  },
];

function ShopifyEmbedSection() {
  const [copied, setCopied] = useState(false);

  async function copySnippet() {
    // Clipboard API first; if it is blocked (some embedded frames),
    // fall back to select-and-copy so the button always works.
    try {
      await navigator.clipboard.writeText(EMBED_SNIPPET);
      setCopied(true);
    } catch {
      try {
        const ta = document.createElement("textarea");
        ta.value = EMBED_SNIPPET;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand("copy");
        document.body.removeChild(ta);
        setCopied(ok);
      } catch {
        setCopied(false);
      }
    }
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <>
      <section aria-label="Hosting and your own web address" className="mt-6 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-4 sm:px-5">
        <h2 className="font-display text-xl font-bold text-[var(--accent-bright)]">
          🌐 Hosting — Ready, Under Your Own Name
        </h2>
        <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
          The game is finished and handed over as one complete package — hosting is a one-time
          deploy of that package, with nothing left to build or fix afterwards. It runs under your
          own name, <span className="font-semibold text-[var(--text)]">spin.mushtaqson.com</span>,
          so customers only ever see Mushtaq &amp; Sons.
        </p>
        <ol className="mt-3 space-y-3">
          {HOSTING_STEPS.map((s) => (
            <li key={s.title} className="rounded-xl bg-[var(--surface-2)] px-3 py-2.5">
              <p className="text-sm font-bold">{s.title}</p>
              <p className="mt-0.5 text-sm leading-relaxed text-[var(--dim)]">{s.body}</p>
            </li>
          ))}
        </ol>
        <p className="mt-3 text-xs leading-relaxed text-[var(--dim)]">
          Crash-safe by design: if a customer's network is slow, a payment is still waiting, or the
          shop frame blocks browser storage, the game shows a clear message and keeps working — it
          never opens blank and never loses a submitted payment.
        </p>
      </section>

      <section aria-label="Add the game to Shopify" className="mt-6 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-4 sm:px-5">
        <h2 className="font-display text-xl font-bold text-[var(--accent-bright)]">
          🛍️ Add the Game to Shopify (mushtaqson.com)
        </h2>
        <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
          The professional way: the game runs inside your own Shopify page, so customers never leave
          mushtaqson.com. Follow these steps once — after that, payments, verification and spins
          all work exactly as they do here.
        </p>

        <ol className="mt-3 space-y-3">
          {SHOPIFY_STEPS.map((s) => (
            <li key={s.title} className="rounded-xl bg-[var(--surface-2)] px-3 py-2.5">
              <p className="text-sm font-bold">{s.title}</p>
              <p className="mt-0.5 text-sm leading-relaxed text-[var(--dim)]">{s.body}</p>
            </li>
          ))}
        </ol>

        <div className="mt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-bold">Embed code — paste this into the Shopify page</p>
            <button
              type="button"
              onClick={copySnippet}
              aria-label="Copy the Shopify embed code"
              className="rounded-lg border border-[var(--accent)] px-3 py-1.5 text-sm font-semibold text-[var(--accent-bright)] active:scale-95"
            >
              {copied ? "✓ Copied" : "Copy Code"}
            </button>
          </div>
          <pre className="mt-2 overflow-x-auto rounded-xl bg-black/50 p-3 text-[11px] leading-relaxed text-emerald-100/90">
            {EMBED_SNIPPET}
          </pre>
          <p className="mt-2 text-xs leading-relaxed text-[var(--dim)]">
            The game page is built embed-ready: full width on any screen — phone, tablet, desktop,
            the Shopify page, or a browser opened from Instagram — fast and smooth everywhere, and it
            carries only Mushtaq &amp; Sons branding. If the game looks cut off at the bottom inside
            Shopify, raise the height in the code (for example 1500px → 1700px); if there is empty
            space, lower it.
          </p>
        </div>
      </section>
    </>
  );
}

export function AdminPage() {
  return (
    <div className="lux-bg min-h-dvh text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto w-full max-w-3xl px-4 pb-10">
        <header className="pt-7 text-center">
          <p className="text-[11px] font-semibold uppercase tracking-[0.35em] text-[var(--accent)]">
            Mushtaq &amp; Sons Jewellers
          </p>
          <h1 className="font-display gold-text mt-2 text-4xl font-black leading-tight sm:text-5xl">
            Owner Admin
          </h1>
          <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-[var(--dim)]">
            Spin &amp; Win control room — payment verification, winners and game controls.
            This page is separate from the game: players never see it.
          </p>
        </header>

        <div className="mt-6">
          <AdminPanel standalone />
        </div>

        <ShopifyEmbedSection />

        <footer className="mt-10 text-center text-xs leading-relaxed text-[var(--dim)]">
          <p className="font-display text-sm font-bold text-[var(--accent)]">Mushtaq &amp; Sons Jewellers</p>
          <p className="mt-1">mushtaqson.com</p>
        </footer>
      </main>
    </div>
  );
}
