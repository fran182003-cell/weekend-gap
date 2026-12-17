// GET /api/ticker/<symbol>?obs=sun19|sun12|sat12&weekend=<YYYY-MM-DD>
//
// Every recorded weekend of one ticker (newest first, excluded ones with their reason), its statistics (default and
// strict criteria, with and without extreme events, with verification data), the extreme events of the ticker,
// daily / hourly history candles of its largest pool and, with `weekend`, the 5-minute path of that weekend on every
// stored pool. `symbol`: TSLAx, tslax or TSLA. Shape: TickerResponse in lib/api/types.ts. Cached 60 s.
//
//   200  TickerResponse
//   400  bad obs / weekend
//   404  unknown ticker, or weekend not recorded for it
//   503  no snapshot
import type { NextRequest } from "next/server";

import { CACHE_HEADERS, NO_STORE, cachedTicker } from "@/lib/api/cached";
import { parseObservation, parseTicker, parseWeekend } from "@/lib/api/params";
import { API_VERSION, type ApiError } from "@/lib/api/types";

export async function GET(request: NextRequest, ctx: { params: Promise<{ symbol: string }> }): Promise<Response> {
  const { symbol } = await ctx.params;
  const ticker = parseTicker(symbol);
  if (!ticker.ok) {
    return Response.json({ api: API_VERSION, error: "unknown_ticker", message: ticker.message } satisfies ApiError, { status: 404, headers: NO_STORE });
  }
  const sp = request.nextUrl.searchParams;
  const weekend = parseWeekend(sp.get("weekend"));
  const obs = parseObservation(sp.get("obs"));
  if (!weekend.ok || !obs.ok) {
    const message = !weekend.ok ? weekend.message : !obs.ok ? obs.message : "";
    return Response.json({ api: API_VERSION, error: "bad_request", message } satisfies ApiError, { status: 400, headers: NO_STORE });
  }
  try {
    const result = await cachedTicker(ticker.value.ticker, obs.value, weekend.value);
    return result.ok
      ? Response.json(result.body, { headers: CACHE_HEADERS })
      : Response.json(result.body, { status: result.status, headers: NO_STORE });
  } catch (err) {
    console.error(`/api/ticker: ${err instanceof Error ? err.name : "error"}`);
    return Response.json({ api: API_VERSION, error: "internal_error", message: "Internal error" } satisfies ApiError, { status: 500, headers: NO_STORE });
  }
}
