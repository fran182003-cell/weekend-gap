// Helpers for <Verify> (V1). Pure and isomorphic: server pages use them to send the browser only the receipts each
// highlighted figure needs (a ticker response carries ~90 receipts; one figure uses one to three).
import type { ApiReceipt, Verification } from "../api/types";
import { EXCLUSION_LABELS, type ExclusionReason } from "../gap/metrics";

/** Receipt ids referenced by a verification (its own and its inputs'), first-seen order, no duplicates. */
export function verificationReceiptIds(v: Verification): string[] {
  const ids = new Set<string>(v.receipt_ids);
  for (const input of v.inputs) for (const id of input.receipt_ids ?? []) ids.add(id);
  return [...ids];
}

/** The receipts of one verification, picked from the `receipts[]` of the response. Unknown ids are skipped. */
export function receiptsFor(v: Verification, all: readonly ApiReceipt[]): ApiReceipt[] {
  const byId = new Map(all.map((r) => [r.id, r]));
  const out: ApiReceipt[] = [];
  for (const id of verificationReceiptIds(v)) {
    const r = byId.get(id);
    if (r) out.push(r);
  }
  return out;
}

/** "no trade within 10 min of the Friday close" for a reason id; the id itself when unknown. */
export function exclusionLabel(reason: string): string {
  return Object.hasOwn(EXCLUSION_LABELS, reason) ? EXCLUSION_LABELS[reason as ExclusionReason] : reason;
}

/** Excluded-by-reason counts as display rows, largest first (ties: reason id). */
export function exclusionRows(byReason: Partial<Record<string, number>>): { reason: string; label: string; count: number }[] {
  return Object.entries(byReason)
    .filter((e): e is [string, number] => typeof e[1] === "number" && e[1] > 0)
    .map(([reason, count]) => ({ reason, label: exclusionLabel(reason), count }))
    .sort((a, b) => b.count - a.count || (a.reason < b.reason ? -1 : 1));
}

const SHORT_EXCLUSION: Record<ExclusionReason, string> = {
  no_trades: "no trades",
  stale_c_fri: "stale Friday close",
  stale_p_obs: "stale weekend price",
  stale_o_mon: "stale Monday open",
  no_coverage: "no candle data",
  invalid_price: "invalid price",
  anomalous_price: "anomalous price",
};

/** Short reason for tables and badges ("stale Friday close"); the id itself when unknown. */
export function shortExclusionLabel(reason: string): string {
  return Object.hasOwn(SHORT_EXCLUSION, reason) ? SHORT_EXCLUSION[reason as ExclusionReason] : reason;
}
