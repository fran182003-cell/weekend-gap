// Runtime validation (zod) of the response parts the gap engine depends on. A body that does not have this shape is
// rejected instead of producing wrong numbers silently.
import { z } from "zod";

import type { Candle } from "../gap/points";

const finite = z.number().refine(Number.isFinite, "not a finite number");

/** `/onchain/networks/{network}/pools/{pool}/ohlcv/{timeframe}` → `data.attributes.ohlcv_list`. */
export const OhlcvResponseSchema = z.object({
  data: z.object({
    attributes: z.object({
      ohlcv_list: z.array(z.tuple([z.number().int().nonnegative(), finite, finite, finite, finite, finite.refine((v) => v >= 0, "negative volume")])),
    }),
  }),
  meta: z
    .object({
      base: z.object({ address: z.string(), symbol: z.string().optional() }).partial().optional(),
      quote: z.object({ address: z.string(), symbol: z.string().optional() }).partial().optional(),
    })
    .partial()
    .optional(),
});

export type OhlcvResponse = z.infer<typeof OhlcvResponseSchema>;

/** Candles of an OHLCV response (as returned: newest first; `normalizeCandles` in lib/gap/points sorts them). */
export function ohlcvCandles(data: unknown): Candle[] {
  return OhlcvResponseSchema.parse(data).data.attributes.ohlcv_list as Candle[];
}
