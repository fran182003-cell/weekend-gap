"use client";

// "Verify" next to every highlighted figure (V1, C2/C3). Opens a modal dialog with everything needed to recompute
// the number by hand: the definition, the calculation with its inputs (as served by the API in `verify`), the
// sample (n, excluded weekends by reason, fallback pools, extreme events set aside) and the raw responses behind it
// (endpoint, params, fetched_at, sha256), reusing the receipt list of <ReceiptPopover>.
//
// Accessibility: native <dialog> opened with showModal() (top layer, never clipped by a scrolling table), focus
// moves to the close button, Escape closes, focus returns to the trigger, a click on the backdrop closes.

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";

import type { ApiReceipt, Verification, VerifyInput, VerifySourceSummary } from "@/lib/api/types";
import { formatRawNumber, formatUtcAndEt, formatUtcDateTime, shortHash } from "@/lib/ui/format";
import { exclusionRows, verificationReceiptIds } from "@/lib/ui/verify";
import { formatParams, ReceiptList } from "./ReceiptPopover";

type Props = {
  verification: Verification;
  /** Receipts of the response; only those referenced by the verification are shown (pass `receiptsFor(...)`). */
  receipts?: readonly ApiReceipt[];
  /** Accessible name of the trigger; default "Verify: <label>". */
  label?: string;
  className?: string;
};

function inputValue(v: VerifyInput["value"]): string {
  if (v === null) return "—";
  return typeof v === "number" ? formatRawNumber(v) : v;
}

function SourceSummary({ s }: { s: VerifySourceSummary }) {
  return (
    <li className="rounded border border-border/60 bg-background/60 p-2 font-mono text-[11px] leading-relaxed">
      <div className="break-all text-foreground">{s.endpoint}</div>
      <div className="break-all text-muted">params: {formatParams(s.params)} (per-weekend before_timestamp / limit vary)</div>
      <div className="text-muted">
        {s.responses} recorded response{s.responses === 1 ? "" : "s"}
        {s.first_fetched_at ? ` · fetched ${formatUtcDateTime(s.first_fetched_at)}` : ""}
        {s.last_fetched_at && s.last_fetched_at !== s.first_fetched_at ? ` – ${formatUtcDateTime(s.last_fetched_at)}` : ""}
      </div>
      {s.manifest ? (
        <div className="break-all text-muted">
          sha256 of each: <code>{s.manifest}</code>
        </div>
      ) : null}
      {s.detail ? <div className="break-all text-muted">per weekend: {s.detail}</div> : null}
    </li>
  );
}

/** Section of /methodology that defines the figure (costs, a statistic with its sample, or the m / g / r formulas). */
function methodologyAnchor(v: Verification): string {
  if (/\.cost\.|^cost\.|(^|\.)net\./.test(v.id) || /cost/i.test(v.label)) return "/methodology#costs";
  if (v.sample) return "/methodology#statistics";
  return "/methodology#metrics";
}

export function Verify({ verification: v, receipts = [], label, className = "" }: Props) {
  const [open, setOpen] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();

  // The dialog is mounted only while open, in a portal on <body>: never in the server HTML (a <dialog> may not sit
  // inside the <p> or <td> that holds the figure) and never clipped by a scrolling table.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (open && dialog && !dialog.open) dialog.showModal();
  }, [open]);

  function close() {
    setOpen(false);
    triggerRef.current?.focus();
  }

  const ids = verificationReceiptIds(v);
  const byId = new Map(receipts.map((r) => [r.id, r]));
  const shown = ids.map((id) => byId.get(id)).filter((r): r is ApiReceipt => r !== undefined);
  const exclusions = v.sample ? exclusionRows(v.sample.excluded_by_reason) : [];

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={label ?? `Verify: ${v.label}`}
        data-testid="verify-trigger"
        data-verify-id={v.id}
        onClick={() => setOpen(true)}
        className={`inline-flex shrink-0 items-center gap-1 rounded border border-border px-1.5 py-0.5 align-middle font-mono text-[10px] uppercase tracking-wider text-muted transition-colors hover:border-accent/60 hover:text-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent ${className}`}
      >
        <svg aria-hidden viewBox="0 0 16 16" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="1.4">
          <path d="M8 1.5 2.5 3.5v4c0 3.2 2.3 5.8 5.5 7 3.2-1.2 5.5-3.8 5.5-7v-4z M5.5 8l1.8 1.8L10.8 6.2" />
        </svg>
        verify
      </button>
      {open ? createPortal(
      <dialog
        ref={dialogRef}
        aria-labelledby={titleId}
        data-testid="verify-dialog"
        onClose={close}
        onClick={(e) => {
          if (e.target === dialogRef.current) close();
        }}
        className="m-auto max-h-[85vh] w-[min(40rem,calc(100vw-1.5rem))] overflow-hidden rounded-lg border border-border bg-surface p-0 text-left text-foreground shadow-2xl shadow-black/60 backdrop:bg-black/70"
      >
          <div className="flex max-h-[85vh] flex-col">
            <div className="flex items-start justify-between gap-3 border-b border-border px-4 py-3">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-widest text-accent">Verify this number</p>
                <h2 id={titleId} className="text-sm font-semibold leading-snug">
                  {v.label}
                </h2>
              </div>
              <button
                type="button"
                autoFocus
                onClick={close}
                aria-label="Close"
                className="rounded border border-border px-2 py-0.5 text-sm text-muted hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
              >
                ×
              </button>
            </div>

            <div className="space-y-4 overflow-y-auto px-4 py-3 text-xs">
              <section aria-label="Calculation">
                <h3 className="mb-1 font-semibold text-muted">Calculation</h3>
                <p className="break-words rounded border border-accent/30 bg-accent/5 px-3 py-2 font-mono text-sm text-foreground" data-testid="verify-calculation">
                  {v.calculation ?? "No value: not enough usable weekends."}
                </p>
                <p className="mt-1 font-mono text-[11px] text-muted">Definition: {v.formula}</p>
              </section>

              {v.inputs.length > 0 ? (
                <section aria-label="Inputs">
                  <h3 className="mb-1 font-semibold text-muted">Inputs</h3>
                  <dl className="space-y-1.5">
                    {v.inputs.map((input) => (
                      <div key={input.name} className="rounded border border-border/60 bg-background/60 px-2 py-1.5">
                        <dt className="font-mono">
                          <span className="text-foreground">{input.name}</span> ={" "}
                          <span className="tabular text-foreground">{inputValue(input.value)}</span>
                        </dt>
                        {input.detail ? <dd className="text-muted">{input.detail}</dd> : null}
                        {input.at ? <dd className="font-mono text-[11px] text-muted">last traded candle: {formatUtcAndEt(input.at)}</dd> : null}
                      </div>
                    ))}
                  </dl>
                </section>
              ) : null}

              {v.sample ? (
                <section aria-label="Sample" data-testid="verify-sample">
                  <h3 className="mb-1 font-semibold text-muted">Sample</h3>
                  <ul className="space-y-0.5 font-mono text-[11px]">
                    <li>
                      n = <span className="text-foreground">{v.sample.n}</span> usable weekends
                      {v.sample.small_sample ? <span className="ml-2 rounded border border-warn/40 bg-warn/10 px-1 text-warn">small sample</span> : null}
                    </li>
                    <li>
                      excluded (not in n) = <span className="text-foreground">{v.sample.excluded}</span>
                      {exclusions.length > 0 ? (
                        <ul className="ml-4 list-disc text-muted">
                          {exclusions.map((e) => (
                            <li key={e.reason}>
                              {e.count} × {e.label}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </li>
                    {exclusions.length > 1 ? <li className="text-muted">A weekend with two reasons counts under both.</li> : null}
                    <li>
                      measured on a fallback pool (counted in n) = <span className="text-foreground">{v.sample.fallback_pool}</span>
                    </li>
                    {v.sample.set_aside > 0 ? (
                      <li>
                        extreme events set aside = <span className="text-foreground">{v.sample.set_aside}</span>
                      </li>
                    ) : null}
                  </ul>
                </section>
              ) : null}

              <section aria-label="Data sources">
                <h3 className="mb-1 font-semibold text-muted">Raw responses</h3>
                {shown.length > 0 ? <ReceiptList receipts={shown} fullHash /> : null}
                {v.sources.length > 0 ? (
                  <ul className="mt-2 space-y-2">
                    {v.sources.map((s) => (
                      <SourceSummary key={`${s.endpoint}-${s.manifest ?? ""}`} s={s} />
                    ))}
                  </ul>
                ) : null}
                {shown.length === 0 && v.sources.length === 0 ? (
                  <p className="text-warn">
                    {ids.length > 0 ? `Receipts ${ids.map((id) => shortHash(id, 18, 6)).join(", ")} are listed in the API response.` : "No receipt for this figure."}
                  </p>
                ) : null}
                {shown.length > 0 && shown.every((r) => r.origin === "live") ? (
                  <p className="mt-2 text-[11px] text-muted" data-testid="verify-live-note">
                    Fetched live from the CoinGecko API at the time shown: the sha256 is of the raw body as received. Live
                    responses are not stored in the snapshot, so they cannot be re-checked with <code>npm run verify-snapshot</code>.
                  </p>
                ) : (
                  <p className="mt-2 text-[11px] text-muted">
                    Every hash is in the snapshot manifest. <code>npm run verify-snapshot</code> recomputes them from the raw bodies.
                  </p>
                )}
              </section>

              <p className="text-[11px] text-muted">
                How m, g, r, the pool rules, the exclusions and the costs are defined:{" "}
                <Link
                  href={methodologyAnchor(v)}
                  data-testid="verify-methodology"
                  onClick={() => setOpen(false)}
                  className="text-accent underline decoration-dotted underline-offset-2 hover:text-foreground"
                >
                  Methodology
                </Link>
                .
              </p>

              {v.notes.length > 0 ? (
                <section aria-label="Notes">
                  <h3 className="mb-1 font-semibold text-muted">Notes</h3>
                  <ul className="list-disc space-y-0.5 pl-4 text-muted">
                    {v.notes.map((n) => (
                      <li key={n} className="break-words">
                        {n}
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
            </div>
          </div>
      </dialog>,
      document.body,
    ) : null}
    </>
  );
}
