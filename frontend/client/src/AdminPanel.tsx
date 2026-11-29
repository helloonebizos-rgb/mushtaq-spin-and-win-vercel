import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api } from "./api";

const FIELDS = actionFields<typeof Actions>();

const RESULT_LABEL: Record<string, string> = {
  product_win: "🏆 PRODUCT WIN",
  bonus_diamond: "💎 3 Diamond (+1 Free)",
  bonus_freespin: "🎟️ 3 Free Spins",
  near_miss: "So Close (2 match)",
  miss: "Miss",
};

const RESULT_CLASS: Record<string, string> = {
  product_win: "bg-emerald-600 text-white",
  bonus_diamond: "bg-sky-600 text-white",
  bonus_freespin: "bg-amber-500 text-black",
  near_miss: "bg-rose-900 text-rose-100",
  miss: "bg-neutral-700 text-neutral-200",
};

function fmtTime(iso: string) {
  return new Date(iso).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

export function AdminPanel({ standalone = false }: { standalone?: boolean }) {
  // On the standalone admin page the panel is the whole page: it starts
  // open and there is no collapse toggle. Embedded (legacy) use keeps the
  // collapsible behaviour.
  const [open, setOpen] = useState(standalone);
  const [confirmReset, setConfirmReset] = useState(false);
  const [controlError, setControlError] = useState<string | null>(null);
  const [sessionPin, setSessionPin] = useState<string | null>(null);
  const [pinInput, setPinInput] = useState("");
  const [setupCode, setSetupCode] = useState("");
  const [pinError, setPinError] = useState<string | null>(null);
  const queryClient = useQueryClient();

  const status = useQuery({
    queryKey: ["admin-status"],
    queryFn: () => api.adminStatus({}),
    enabled: open,
  });

  const admin = useQuery({
    queryKey: ["admin", sessionPin],
    queryFn: () => api.adminData({ pin: sessionPin ?? "", limit: 100 }),
    enabled: open && sessionPin !== null,
  });

  // The payment verification list has its OWN query and renders at the
  // very top of the panel, so pending payments are always the first
  // thing the owner sees after entering the PIN — never buried under
  // stats or lost if the rest of the admin data fails to load.
  const pendingPayments = useQuery({
    queryKey: ["admin-pending", sessionPin],
    queryFn: () => api.adminPendingPayments({ pin: sessionPin ?? "" }),
    enabled: open && sessionPin !== null,
    refetchInterval: 15000,
  });

  useEffect(() => {
    if (admin.error) {
      const msg = admin.error instanceof Error ? admin.error.message : "";
      if (msg.includes("PIN")) {
        setSessionPin(null);
        setPinError(msg);
      }
    }
  }, [admin.error]);

  // Same wrong-PIN handling for the verification list's own query —
  // otherwise a wrong PIN left it spinning on a retry box instead of
  // returning to the PIN form like the main query does.
  useEffect(() => {
    if (pendingPayments.error) {
      const msg = pendingPayments.error instanceof Error ? pendingPayments.error.message : "";
      if (msg.includes("PIN")) {
        setSessionPin(null);
        setPinError(msg);
      }
    }
  }, [pendingPayments.error]);

  const setupPin = useMutation({
    mutationFn: async (vars: { setup_code: string; pin: string }) =>
      await api.adminSetupPin({ setup_code: vars.setup_code, pin: vars.pin }),
    onSuccess: (_data, vars) => {
      setPinError(null);
      setPinInput("");
      setSetupCode("");
      setSessionPin(vars.pin);
      void queryClient.invalidateQueries({ queryKey: ["admin-status"] });
    },
    onError: (e) => setPinError(e instanceof Error ? e.message : "The PIN could not be set."),
  });

  const control = useMutation({
    mutationFn: async (c: "force_product" | "force_bonus_diamond" | "force_bonus_freespin" | "clear_force" | "reset_all" | "tid_mode_manual" | "tid_mode_auto") =>
      await api.adminControl({ pin: sessionPin ?? "", control: c }),
    onSuccess: () => {
      setConfirmReset(false);
      setControlError(null);
      void queryClient.invalidateQueries({ queryKey: ["admin"] });
      void queryClient.invalidateQueries({ queryKey: ["admin-pending"] });
      void queryClient.invalidateQueries({ queryKey: ["state"] });
    },
    onError: (e) => setControlError(e instanceof Error ? e.message : "The control did not run — please try again."),
  });

  const [verifyError, setVerifyError] = useState<string | null>(null);
  const verifyPayment = useMutation({
    mutationFn: async (attemptId: number) =>
      await api.adminVerifyPayment({ pin: sessionPin ?? "", attempt_id: attemptId }),
    onSuccess: () => {
      setVerifyError(null);
      void queryClient.invalidateQueries({ queryKey: ["admin"] });
      void queryClient.invalidateQueries({ queryKey: ["admin-pending"] });
    },
    onError: (e) => setVerifyError(e instanceof Error ? e.message : "Could not verify — please try again."),
  });

  const [confirmRejectId, setConfirmRejectId] = useState<number | null>(null);
  const [rejectError, setRejectError] = useState<string | null>(null);
  const rejectPayment = useMutation({
    mutationFn: async (attemptId: number) =>
      await api.adminRejectPayment({ pin: sessionPin ?? "", attempt_id: attemptId }),
    onSuccess: () => {
      setRejectError(null);
      setConfirmRejectId(null);
      void queryClient.invalidateQueries({ queryKey: ["admin"] });
      void queryClient.invalidateQueries({ queryKey: ["admin-pending"] });
    },
    onError: (e) => setRejectError(e instanceof Error ? e.message : "Could not reject — please try again."),
  });

  const [modeError, setModeError] = useState<string | null>(null);
  const verificationMode = useMutation({
    mutationFn: async (c: "tid_mode_manual" | "tid_mode_auto") =>
      await api.adminControl({ pin: sessionPin ?? "", control: c }),
    onSuccess: () => {
      setModeError(null);
      void queryClient.invalidateQueries({ queryKey: ["admin"] });
      void queryClient.invalidateQueries({ queryKey: ["admin-pending"] });
    },
    onError: (e) => setModeError(e instanceof Error ? e.message : "The mode could not be changed — please try again."),
  });

  const d = admin.data;
  const pinSet = status.data?.pin_set ?? false;

  return (
    <section aria-label="Admin panel" className={`${standalone ? "" : "mt-10"} rounded-2xl border border-dashed border-[var(--border)] bg-[var(--surface)]`}>
      {!standalone && (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="flex w-full items-center justify-between px-4 py-3 text-left"
        >
          <span className="text-sm font-bold tracking-wide text-[var(--dim)]">🔐 ADMIN PANEL — owner only (PIN locked)</span>
          <span className="text-[var(--dim)]">{open ? "▲" : "▼"}</span>
        </button>
      )}

      {open && (
        <div className="border-t border-[var(--border)] px-4 py-4">
          {status.isPending && <p className="text-sm text-[var(--dim)]">Loading…</p>}
          {status.isError && (
            <p className="rounded-lg border border-rose-400/50 bg-rose-950/70 px-3 py-2 text-sm text-rose-100" role="alert">
              The panel could not load — your connection may be slow.{" "}
              <button type="button" onClick={() => void status.refetch()} className="font-bold underline">
                Try again
              </button>
            </p>
          )}

          {status.data && !sessionPin && (
            <div className="mx-auto max-w-sm">
              <p className="text-sm leading-relaxed text-[var(--dim)]">
                {pinSet
                  ? "This panel is for the owner only. Enter your admin PIN — player details (name, WhatsApp, address, payment screenshot) are never visible to anyone without the PIN."
                  : "First-time setup: first enter the one-time Setup Code given privately to the owner (that code is not written anywhere on this page), then set your admin PIN (at least 6 digits). The setup code works only once."}
              </p>
              {!pinSet && (
                <>
                  <label htmlFor="admin-setup-code" className="mt-3 block text-sm font-medium">
                    One-time Setup Code (given to the owner)
                  </label>
                  <input
                    id="admin-setup-code"
                    {...FIELDS.adminSetupPin.setup_code}
                    type="text"
                    autoComplete="off"
                    autoCapitalize="characters"
                    value={setupCode}
                    onChange={(e) => setSetupCode(e.target.value)}
                    placeholder="Enter the setup code here"
                    className="mt-1 w-full rounded-lg border border-[var(--border)] bg-black/40 px-3 py-2 uppercase text-[var(--text)]"
                  />
                </>
              )}
              <label htmlFor="admin-pin" className="mt-3 block text-sm font-medium">
                {pinSet ? "Admin PIN" : "Set a new Admin PIN (6+ digits)"}
              </label>
              <input
                id="admin-pin"
                {...FIELDS.adminSetupPin.pin}
                type="password"
                inputMode="numeric"
                autoComplete="off"
                value={pinInput}
                onChange={(e) => setPinInput(e.target.value)}
                placeholder="••••••"
                className="mt-1 w-full rounded-lg border border-[var(--border)] bg-black/40 px-3 py-2 text-[var(--text)]"
              />
              {pinError && (
                <p className="mt-2 rounded-lg border border-rose-400/50 bg-rose-950/70 px-3 py-2 text-sm text-rose-100" role="alert">
                  {pinError}
                </p>
              )}
              <button
                type="button"
                disabled={
                  pinInput.trim().length < 6 ||
                  (!pinSet && setupCode.trim().length < 8) ||
                  setupPin.isPending
                }
                onClick={() => {
                  setPinError(null);
                  if (pinSet) {
                    setSessionPin(pinInput.trim());
                    setPinInput("");
                  } else {
                    setupPin.mutate({ setup_code: setupCode.trim(), pin: pinInput.trim() });
                  }
                }}
                className="mt-3 w-full rounded-lg bg-[var(--accent)] py-2.5 text-sm font-bold text-black active:scale-[0.98] disabled:opacity-50"
              >
                {pinSet ? "Open Panel" : "Set PIN with Setup Code"}
              </button>
            </div>
          )}

          {sessionPin && admin.isPending && <p className="text-sm text-[var(--dim)]">Loading…</p>}
          {sessionPin && admin.error && !String(admin.error instanceof Error ? admin.error.message : "").includes("PIN") && (
            <p className="rounded-lg border border-rose-400/50 bg-rose-950/70 px-3 py-2 text-sm text-rose-100" role="alert">
              Admin data could not be loaded — your connection may be slow.{" "}
              <button type="button" onClick={() => void admin.refetch()} className="font-bold underline">
                Try again
              </button>{" "}
              (The Payment Verification list above loads on its own and keeps working.)
            </p>
          )}

          {sessionPin && (
            <div className="mb-4 rounded-2xl border-2 border-emerald-500/70 bg-emerald-950/30 p-3 sm:p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-base font-black text-emerald-200">
                  💳 Payment Verification — waiting ({pendingPayments.data ? pendingPayments.data.pending.length : "…"})
                </p>
                <span className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => void pendingPayments.refetch()}
                    className="rounded-lg border border-emerald-400/50 px-3 py-1.5 text-xs font-semibold text-emerald-100 active:scale-95"
                  >
                    🔄 Refresh
                  </button>
                  <button
                    type="button"
                    onClick={() => setSessionPin(null)}
                    className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs font-semibold text-[var(--dim)] active:scale-95"
                  >
                    🔒 Lock Panel
                  </button>
                </span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-emerald-100/75">
                When a player pays and submits their name, WhatsApp, email, address, Transaction ID and payment screenshot, it all arrives here, right at the top. Check the screenshot and TID against the Rs 100 in your own JazzCash account — amount, time and sender number must match: if the payment arrived, tap <span className="font-bold text-emerald-100">Verify</span> (that player&apos;s spin unlocks); if no payment arrived, tap <span className="font-bold text-emerald-100">Reject</span>.
              </p>

              {pendingPayments.isPending && <p className="mt-2 text-sm text-emerald-100/80">Loading the verification list…</p>}
              {pendingPayments.error && (
                <p className="mt-2 rounded-lg border border-rose-400/50 bg-rose-950/70 px-3 py-2 text-sm text-rose-100" role="alert">
                  The verification list could not be loaded.{" "}
                  <button type="button" onClick={() => void pendingPayments.refetch()} className="font-bold underline">
                    Try again
                  </button>
                </p>
              )}
              {pendingPayments.data && pendingPayments.data.pending.length === 0 && (
                <p className="mt-2 text-sm text-emerald-100/85">
                  No payment is waiting for verification right now — a new payment will appear here at the top as soon as it arrives.
                </p>
              )}
              <ul className="mt-2 space-y-2">
                {(pendingPayments.data?.pending ?? []).map((p) => (
                  <li key={p.id} className="rounded-xl border border-emerald-400/40 bg-[var(--surface)] px-3 py-3 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-base font-bold">{p.player_name}</span>
                      <span className="rounded-full bg-[var(--accent)] px-2.5 py-0.5 text-xs font-black text-black">Rs 100</span>
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                      WhatsApp: <span className="font-semibold text-[var(--text)]">{p.whatsapp}</span>
                      {p.email ? (
                        <>
                          <br />
                          Email: <span className="text-[var(--text)]">{p.email}</span>
                        </>
                      ) : null}
                      <br />
                      Address: <span className="text-[var(--text)]">{p.address}</span>
                      <br />
                      {fmtTime(p.created_at)} — as soon as you tap Verify, this player&apos;s spin unlocks.
                    </p>
                    <div className="mt-2 rounded-lg border border-[var(--border)] bg-black/30 px-2.5 py-1.5 text-xs">
                      {p.payment_method ? (
                        <span className="mr-2 inline-block rounded-full bg-[var(--accent)] px-2 py-0.5 text-[11px] font-black text-black">
                          {p.payment_method === "jazzcash" ? "JazzCash" : p.payment_method === "easypaisa" ? "Easypaisa" : p.payment_method}
                        </span>
                      ) : null}
                      TID: <span className="font-bold text-[var(--text)]">{p.easypaisa_tid ?? "—"}</span>
                    </div>
                    {p.payment_screenshot ? (
                      <a
                        href={p.payment_screenshot}
                        target="_blank"
                        rel="noreferrer"
                        className="mt-2 block"
                        aria-label={`Open ${p.player_name}'s payment screenshot full size`}
                      >
                        <img
                          src={p.payment_screenshot}
                          alt={`Payment screenshot from ${p.player_name}`}
                          className="h-32 w-auto max-w-full rounded-lg border border-emerald-400/50 object-contain bg-black/40 active:scale-[0.99]"
                        />
                        <span className="mt-1 block text-[11px] font-semibold text-emerald-200 underline">
                          Tap to open full size
                        </span>
                      </a>
                    ) : (
                      <p className="mt-2 text-xs text-amber-200">
                        No screenshot on record for this payment (submitted before screenshots were required, or the database migration has not run yet) — check the Rs 100 in your JazzCash account by amount, time and sender number.
                      </p>
                    )}
                    <div className="mt-2 flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={verifyPayment.isPending}
                        onClick={() => verifyPayment.mutate(p.id)}
                        className="rounded-lg bg-emerald-600 px-3 py-2 text-sm font-bold text-white active:scale-95 disabled:opacity-50"
                      >
                        ✓ Verify — Payment Received
                      </button>
                      {confirmRejectId === p.id ? (
                        <button
                          type="button"
                          disabled={rejectPayment.isPending}
                          onClick={() => rejectPayment.mutate(p.id)}
                          className="rounded-lg bg-rose-700 px-3 py-2 text-sm font-bold text-white active:scale-95 disabled:opacity-50"
                        >
                          Really reject? No payment received
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmRejectId(p.id)}
                          className="rounded-lg border border-rose-500/60 px-3 py-2 text-sm font-semibold text-rose-300 active:scale-95"
                        >
                          ✗ Reject
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
              {verifyError && (
                <p className="mt-2 rounded-lg border border-rose-400/50 bg-rose-950/70 px-3 py-2 text-sm text-rose-100" role="alert">
                  {verifyError}
                </p>
              )}
              {rejectError && (
                <p className="mt-2 rounded-lg border border-rose-400/50 bg-rose-950/70 px-3 py-2 text-sm text-rose-100" role="alert">
                  {rejectError}
                </p>
              )}

              <div className="mt-3 border-t border-emerald-400/20 pt-3">
                <p className="text-xs leading-relaxed text-emerald-100/75">
                  Verification mode:{" "}
                  <span className="font-bold text-emerald-100">
                    {(pendingPayments.data?.tid_verification ?? d?.tid_verification) === "auto"
                      ? "Auto — a new payment screenshot plays a spin instantly, with no owner verification. There is a loss risk."
                      : "Manual — a spin only plays after you verify it here. This is the safe method."}
                  </span>
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={verificationMode.isPending || (pendingPayments.data?.tid_verification ?? d?.tid_verification) === "manual"}
                    onClick={() => verificationMode.mutate("tid_mode_manual")}
                    className="rounded-lg bg-[var(--accent)] px-3 py-2 text-sm font-bold text-black active:scale-95 disabled:opacity-50"
                  >
                    Turn Manual Verification ON
                  </button>
                  <button
                    type="button"
                    disabled={verificationMode.isPending || (pendingPayments.data?.tid_verification ?? d?.tid_verification) === "auto"}
                    onClick={() => verificationMode.mutate("tid_mode_auto")}
                    className="rounded-lg border border-[var(--border)] px-3 py-2 text-sm font-semibold active:scale-95 disabled:opacity-50"
                  >
                    Auto Mode (spin without verification)
                  </button>
                </div>
                {modeError && (
                  <p className="mt-2 rounded-lg border border-rose-400/50 bg-rose-950/70 px-3 py-2 text-sm text-rose-100" role="alert">
                    {modeError}
                  </p>
                )}
              </div>
            </div>
          )}

          {sessionPin && d && (
            <>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {[
                  { label: "Total Spins", value: String(d.total_spins) },
                  { label: "Paid Spins", value: String(d.paid_spins) },
                  { label: "Collection", value: `Rs ${d.collected_rs.toLocaleString()}` },
                  { label: "Round", value: `${d.round_number} • ${d.spins_in_round}/${d.round_size}` },
                  { label: "🏆 Product Win hidden at", value: `Spin #${d.product_win_spin}` },
                  { label: "💎 Next Bonus", value: `Spin #${d.next_bonus_spin} (${d.next_bonus_kind === "diamond" ? "Diamond" : "Free Spins"})` },
                  { label: "Free Spins outstanding (all players)", value: String(d.outstanding_free_spins) },
                  { label: "Force set?", value: d.force_next ? d.force_next : "No" },
                  { label: "💳 Payment Verification", value: d.tid_verification === "manual" ? "Manual (owner verifies)" : "Auto" },
                  { label: "⏳ Waiting Verification", value: String(pendingPayments.data?.pending.length ?? d.pending_payments.length) },
                ].map((s) => (
                  <div key={s.label} className="rounded-xl bg-[var(--surface-2)] px-3 py-2">
                    <p className="text-[10px] uppercase tracking-wide text-[var(--dim)]">{s.label}</p>
                    <p className="mt-0.5 text-base font-bold">{s.value}</p>
                  </div>
                ))}
              </div>

              <div className="mt-4">
                <p className="text-sm font-bold">Test Controls — test the next spin</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button type="button" disabled={control.isPending} onClick={() => control.mutate("force_product")} className="rounded-lg bg-emerald-600 px-3 py-2 text-sm font-semibold text-white active:scale-95 disabled:opacity-50">
                    Next Spin = 🏆 Product Win
                  </button>
                  <button type="button" disabled={control.isPending} onClick={() => control.mutate("force_bonus_diamond")} className="rounded-lg bg-sky-600 px-3 py-2 text-sm font-semibold text-white active:scale-95 disabled:opacity-50">
                    Next Spin = 💎 Diamond
                  </button>
                  <button type="button" disabled={control.isPending} onClick={() => control.mutate("force_bonus_freespin")} className="rounded-lg bg-amber-500 px-3 py-2 text-sm font-semibold text-black active:scale-95 disabled:opacity-50">
                    Next Spin = 🎟️ Free Spins
                  </button>
                  <button type="button" disabled={control.isPending} onClick={() => control.mutate("clear_force")} className="rounded-lg border border-[var(--border)] px-3 py-2 text-sm font-semibold active:scale-95 disabled:opacity-50">
                    Clear Force
                  </button>
                  {confirmReset ? (
                    <button type="button" disabled={control.isPending} onClick={() => control.mutate("reset_all")} className="rounded-lg bg-rose-700 px-3 py-2 text-sm font-bold text-white active:scale-95 disabled:opacity-50">
                      Really? All spins and data will be cleared
                    </button>
                  ) : (
                    <button type="button" onClick={() => setConfirmReset(true)} className="rounded-lg border border-rose-500/60 px-3 py-2 text-sm font-semibold text-rose-300 active:scale-95">
                      Reset All Data
                    </button>
                  )}
                </div>
                <p className="mt-1 text-[11px] text-[var(--dim)]">
                  Force is for testing only — in the real round the winning spin stays hidden inside the round and nobody can see it.
                </p>
                {controlError && (
                  <p className="mt-2 rounded-lg border border-rose-400/50 bg-rose-950/70 px-3 py-2 text-sm text-rose-100" role="alert">
                    {controlError}
                  </p>
                )}
              </div>

              <div className="mt-5">
                <p className="text-sm font-bold">🏆 Winners — details for gift dispatch</p>
                {d.winners.length === 0 && <p className="mt-1 text-sm text-[var(--dim)]">No winners yet.</p>}
                <ul className="mt-2 space-y-2">
                  {d.winners.map((w) => (
                    <li key={w.id} className="rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-sm">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-bold">{w.player_name}</span>
                        <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${RESULT_CLASS[w.result] ?? ""}`}>{RESULT_LABEL[w.result] ?? w.result}</span>
                      </div>
                      <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                        {w.prize_product_name ? <>Prize: <span className="text-[var(--text)]">{w.prize_product_name}</span> • </> : null}
                        WhatsApp: <span className="text-[var(--text)]">{w.whatsapp}</span>{w.email ? <> • Email: <span className="text-[var(--text)]">{w.email}</span></> : null} • {w.address}
                        <br />Round {w.round_number} • Spin #{w.spin_number} • {fmtTime(w.created_at)}
                      </p>
                      <p className="mt-1 text-xs text-[var(--dim)]">
                        TID: <span className="font-semibold text-[var(--text)]">{w.easypaisa_tid ?? "—"}</span>
                      </p>
                      {w.payment_screenshot ? (
                        <a
                          href={w.payment_screenshot}
                          target="_blank"
                          rel="noreferrer"
                          className="mt-2 block"
                          aria-label={`Open ${w.player_name}'s payment screenshot full size`}
                        >
                          <img
                            src={w.payment_screenshot}
                            alt={`Payment screenshot from ${w.player_name}`}
                            className="h-24 w-auto max-w-full rounded-lg border border-[var(--border)] object-contain bg-black/40"
                          />
                          <span className="mt-1 block text-[11px] font-semibold text-[var(--accent-bright)] underline">
                            Tap to open full size
                          </span>
                        </a>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>

              <div className="mt-5">
                <p className="text-sm font-bold">All Entries (recent {d.entries.length})</p>
                {d.entries.length === 0 && <p className="mt-1 text-sm text-[var(--dim)]">No spins yet.</p>}
                <ul className="mt-2 space-y-2">
                  {d.entries.map((e) => (
                    <li key={e.id} className="rounded-xl border border-[var(--border)] px-3 py-2 text-sm">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold">{e.player_name} <span className="font-normal text-[var(--dim)]">• {e.whatsapp}</span></span>
                        <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${RESULT_CLASS[e.result] ?? ""}`}>{RESULT_LABEL[e.result] ?? e.result}</span>
                      </div>
                      <p className="mt-1 text-xs text-[var(--dim)]">
                        {e.is_free_spin ? "Played with a free spin" : "Paid spin"}{e.email ? ` • ${e.email}` : ""} • Round {e.round_number} • Spin #{e.spin_number} • {fmtTime(e.created_at)}
                      </p>
                      {!e.is_free_spin && (
                        <p className="mt-1 text-xs text-[var(--dim)]">
                          TID: <span className="font-semibold text-[var(--text)]">{e.easypaisa_tid ?? "—"}</span>
                        </p>
                      )}
                      {e.payment_screenshot ? (
                        <a
                          href={e.payment_screenshot}
                          target="_blank"
                          rel="noreferrer"
                          className="mt-2 block"
                          aria-label={`Open ${e.player_name}'s payment screenshot full size`}
                        >
                          <img
                            src={e.payment_screenshot}
                            alt={`Payment screenshot from ${e.player_name}`}
                            className="h-24 w-auto max-w-full rounded-lg border border-[var(--border)] object-contain bg-black/40"
                          />
                          <span className="mt-1 block text-[11px] font-semibold text-[var(--accent-bright)] underline">
                            Tap to open full size
                          </span>
                        </a>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}
