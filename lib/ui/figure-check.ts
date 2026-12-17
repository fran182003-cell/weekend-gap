// What a <Verify> control needs (split from desk.ts so cost.ts and desk.ts can both use it).
import type { ApiReceipt, Verification } from "@/lib/api/types";
import { receiptsFor } from "@/lib/ui/verify";

/** What a <Verify> control needs: the API's verification and only the receipts it references. */
export interface FigureCheck {
  verification: Verification;
  /** e.g. "g = 240.00 / 200.00 − 1 = +20.00 %" (from the API). */
  calculation: string | null;
  receipts: ApiReceipt[];
}

/** A Verification from the API (V1) with the receipts it references (the client only gets those). */
export function figureCheck(v: Verification | undefined | null, receipts: readonly ApiReceipt[]): FigureCheck | null {
  if (!v) return null;
  return { verification: v, calculation: v.calculation, receipts: receiptsFor(v, receipts) };
}
