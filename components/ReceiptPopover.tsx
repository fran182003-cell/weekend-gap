"use client";

// "Where does this number come from?" popover (C2). Shows the receipt of every
// API / RPC response behind a figure: endpoint, params, fetch time and sha256
// of the raw body. Structurally compatible with the Receipt from lib/cg/receipt.ts.

import { useEffect, useId, useRef, useState } from "react";
import { formatUtcDateTime, shortHash } from "@/lib/ui/format";

export type ReceiptView = {
  /** API path or RPC method, e.g. "/onchain/networks/solana/pools/{pool}/ohlcv/minute". */
  endpoint: string;
  params?: Record<string, unknown>;
  /** ISO timestamp of the fetch. */
  fetched_at: string;
  /** sha256 (hex) of the raw response body. */
  sha256: string;
  /** "live" or "snapshot" (served from the recorded snapshot). */
  origin?: "live" | "snapshot";
  /** Solana slot, for RPC receipts. */
  slot?: number;
};

type Props = {
  receipts: readonly ReceiptView[];
  /** Accessible name for the trigger, e.g. "Receipts for TSLAx Friday close". */
  label?: string;
  className?: string;
};

export function formatParams(params: Record<string, unknown> | undefined): string {
  if (!params || Object.keys(params).length === 0) return "—";
  return Object.entries(params)
    .map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`)
    .join("  ");
}

export function ReceiptPopover({ receipts, label = "Show data receipts", className = "" }: Props) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    function onPointer(e: PointerEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <span ref={rootRef} className={`relative inline-block ${className}`}>
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        aria-controls={panelId}
        data-testid="receipt-trigger"
        onClick={() => setOpen((o) => !o)}
        className="inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider text-muted transition-colors hover:border-accent/60 hover:text-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
      >
        <svg aria-hidden viewBox="0 0 16 16" className="h-3 w-3" fill="none" stroke="currentColor">
          <path d="M4 1.5h8v13l-2-1.2-2 1.2-2-1.2-2 1.2z M6 5h4 M6 8h4" strokeWidth="1.2" />
        </svg>
        receipt{receipts.length > 1 ? `s (${receipts.length})` : ""}
      </button>
      {open ? (
        <div
          id={panelId}
          role="dialog"
          aria-label="Data receipts"
          data-testid="receipt-panel"
          className="absolute left-0 top-full z-50 mt-1 w-[min(26rem,calc(100vw-2rem))] rounded-md border border-border bg-surface p-3 text-left shadow-xl shadow-black/40"
        >
          <p className="mb-2 text-xs text-muted">
            Raw responses behind this figure. Their hashes are in the snapshot manifest (<code>data/snapshot</code>);{" "}
            <code>npm run verify-snapshot</code> checks them.
          </p>
          <ReceiptList receipts={receipts} />
        </div>
      ) : null}
    </span>
  );
}

/** The receipts of a figure as a list: endpoint, params, fetch time and sha256 (with a copy button). */
export function ReceiptList({ receipts, fullHash = false }: { receipts: readonly ReceiptView[]; fullHash?: boolean }) {
  const [copied, setCopied] = useState<string | null>(null);

  async function copy(hash: string) {
    try {
      await navigator.clipboard.writeText(hash);
      setCopied(hash);
      setTimeout(() => setCopied((c) => (c === hash ? null : c)), 1500);
    } catch {
      // Clipboard unavailable (insecure context): the full hash is still selectable.
    }
  }

  return (
    <>
      {receipts.length === 0 ? (
        <p className="text-xs text-warn">No receipt available for this figure.</p>
      ) : (
        <ul className="max-h-72 space-y-2 overflow-y-auto">
          {receipts.map((r, i) => (
            <li
              key={`${r.sha256}-${i}`}
              className="rounded border border-border/60 bg-background/60 p-2 font-mono text-[11px] leading-relaxed"
            >
              <div className="break-all text-foreground">{r.endpoint}</div>
              <div className="break-all text-muted">params: {formatParams(r.params)}</div>
              <div className="text-muted">
                fetched: {formatUtcDateTime(r.fetched_at)}
                {r.origin ? ` · ${r.origin === "snapshot" ? "from snapshot" : "live"}` : ""}
                {r.slot !== undefined ? ` · slot ${r.slot}` : ""}
              </div>
              <div className="flex items-start gap-2 text-muted">
                <span title={r.sha256} className={fullHash ? "break-all" : undefined}>
                  sha256: {fullHash ? r.sha256 : shortHash(r.sha256, 10, 8)}
                </span>
                <button
                  type="button"
                  onClick={() => copy(r.sha256)}
                  className="rounded border border-border px-1 text-[10px] hover:text-accent"
                >
                  {copied === r.sha256 ? "copied" : "copy"}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
