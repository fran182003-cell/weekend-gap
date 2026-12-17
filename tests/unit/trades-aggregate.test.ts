/**
 * Trade aggregates kept instead of `trades/range` bodies (A11b): hand-calculated on a synthetic body.
 */
import { describe, expect, it } from "vitest";
import { aggregateTrades } from "@/lib/data/trades-aggregate";
import { MINTS } from "./solana-helpers";

const BASE = MINTS.TSLAx;
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

type Attrs = Record<string, unknown>;
const trade = (a: Attrs) => ({ type: "trade", attributes: a });

describe("aggregateTrades", () => {
  it("VWAP, volume, range and counts, worked by hand", () => {
    const body = {
      data: [
        // buy 2 TSLAx at 100 (USDC → TSLAx: the base is the `to` side)
        trade({ block_timestamp: "2026-11-21T15:00:00Z", kind: "buy", from_token_address: USDC, to_token_address: BASE, from_token_amount: "200", to_token_amount: "2", price_from_in_usd: "1", price_to_in_usd: "100", volume_in_usd: "200" }),
        // sell 1 TSLAx at 103 (the base is the `from` side)
        trade({ block_timestamp: "2026-11-21T14:00:00Z", kind: "sell", from_token_address: BASE, to_token_address: USDC, from_token_amount: "1", to_token_amount: "103", price_from_in_usd: "103", price_to_in_usd: "1", volume_in_usd: "103" }),
        // anomalous: counted, left out of prices and amounts
        trade({ block_timestamp: "2026-11-21T16:00:00Z", kind: "buy", from_token_address: USDC, to_token_address: BASE, from_token_amount: "500", to_token_amount: "1", price_from_in_usd: "1", price_to_in_usd: "500", volume_in_usd: "500", is_anomalous: true }),
      ],
    };
    const a = aggregateTrades(body, BASE);
    // VWAP = (2 × 100 + 1 × 103) / (2 + 1) = 303 / 3 = 101
    expect(a).toEqual({
      n: 3,
      anomalous: 1,
      buys: 2,
      sells: 1,
      first: "2026-11-21T14:00:00Z",
      last: "2026-11-21T16:00:00Z",
      volume_usd: 303,
      base_amount: 3,
      vwap_usd: 101,
      min_price_usd: 100,
      max_price_usd: 103,
    });
  });

  it("an empty body has no VWAP; trades of other tokens or with bad numbers are ignored for prices", () => {
    expect(aggregateTrades({ data: [] }, BASE)).toMatchObject({ n: 0, vwap_usd: null, first: null, last: null });
    const a = aggregateTrades(
      {
        data: [
          trade({ kind: "buy", from_token_address: USDC, to_token_address: MINTS.SPYx, to_token_amount: "1", price_to_in_usd: "700" }),
          trade({ kind: "sell", from_token_address: BASE, to_token_address: USDC, from_token_amount: "abc", price_from_in_usd: "100" }),
          trade({ kind: "sell", from_token_address: BASE, to_token_address: USDC, from_token_amount: "1", price_from_in_usd: "-5" }),
          null,
        ],
      },
      BASE,
    );
    expect(a).toMatchObject({ n: 4, buys: 1, sells: 2, base_amount: 0, vwap_usd: null, min_price_usd: null });
  });

  it("rejects a body without a data array (error payloads)", () => {
    expect(() => aggregateTrades({ status: { error_code: 429 } }, BASE)).toThrow(TypeError);
    expect(() => aggregateTrades(null, BASE)).toThrow(TypeError);
  });
});
