// Weekend low of one pool, from its 5-minute candles (used by /methodology). Pure, no I/O.
import type { MarketWeekend } from "./calendar";
import { normalizeCandles, windowVolumeUsd, type Candle, type PoolSeries } from "./points";

const iso = (sec: number) => new Date(sec * 1000).toISOString();

export interface LowCandleView {
  startIso: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volumeUsd: number;
}

export interface LowFacts {
  low: number;
  lowAtIso: string;
  lowCandleVolumeUsd: number;
  weekendVolumeUsd: number;
  saturdayTradedCandles: number;
  /** The candle that starts right after the low candle (one candle fact), if any. */
  after: LowCandleView | null;
  /** The 6 candles around the low (two before, the low, three after). */
  around: LowCandleView[];
}

export function computeLowFacts(weekend: MarketWeekend, series: PoolSeries): LowFacts | null {
  const dayStart = Math.floor(Date.parse(`${weekend.id}T00:00:00Z`) / 1000);
  const dayEnd = dayStart + 86400;
  const closeSec = Math.floor(weekend.tClose.getTime() / 1000);
  const candles = normalizeCandles(series.candles);
  const traded = candles.filter((c) => c[5] > 0 && c[0] >= closeSec && c[0] < dayEnd);
  if (traded.length === 0) return null;
  const lowest = traded.reduce((m, c) => (c[3] < m[3] ? c : m), traded[0]);
  const at = candles.findIndex((c) => c[0] === lowest[0]);
  const view = (c: Candle): LowCandleView => ({ startIso: iso(c[0]), open: c[1], high: c[2], low: c[3], close: c[4], volumeUsd: c[5] });
  return {
    low: lowest[3],
    lowAtIso: iso(lowest[0]),
    lowCandleVolumeUsd: lowest[5],
    weekendVolumeUsd: windowVolumeUsd(weekend, candles),
    saturdayTradedCandles: candles.filter((c) => c[5] > 0 && c[0] >= dayStart && c[0] < dayEnd).length,
    after: candles[at + 1] ? view(candles[at + 1]) : null,
    around: candles.slice(Math.max(0, at - 2), at + 4).map(view),
  };
}
