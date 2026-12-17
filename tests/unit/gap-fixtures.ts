/** Fixtures for the gap engine tests: hand-built candles with invented prices. */
import { createHash } from "node:crypto";
import type { Candle } from "@/lib/gap/points";

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** Unix seconds of an ISO instant. */
export const sec = (iso: string) => Date.parse(iso) / 1000;

/** Flat 5-min candle starting at `iso` (UTC). */
export function c(iso: string, close: number, volume: number): Candle {
  return [sec(iso), close, close, close, close, volume];
}

/** Candle with an explicit low/high. */
export function ohlc(iso: string, low: number, high: number, close: number, volume: number): Candle {
  return [sec(iso), close, high, low, close, volume];
}
