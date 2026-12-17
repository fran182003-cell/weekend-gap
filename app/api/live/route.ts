// GET /api/live?obs=sun19|sun12|sat12
//
// Live overlay (A12a): NYSE status at the current minute and, while the market is closed (weekend window or mid-week
// holiday), the price of each ticker from the latest 5-minute onchain candles with C_fri, m_now = last / C_fri − 1 and,
// after the observation time, P_obs and m, with receipts. While the market is open, or without live CoinGecko data
// (DATA_MODE=snapshot, no key, rejected key), it answers 200 with `live.state = "replay"`, the reason and the next
// window, and makes no request. Shape: LiveResponse in lib/live/types.ts. Built at most once per clock minute.
//
//   200  LiveResponse (live or replay)
//   400  bad obs
//   500  internal error (no message)
import { connection, type NextRequest } from "next/server";

import { NO_STORE } from "@/lib/api/cached";
import { parseObservation } from "@/lib/api/params";
import { API_VERSION, type ApiError } from "@/lib/api/types";
import { LIVE_CACHE_HEADERS, cachedLive } from "@/lib/live/cached";

export async function GET(request: NextRequest): Promise<Response> {
  const obs = parseObservation(request.nextUrl.searchParams.get("obs"));
  if (!obs.ok) {
    return Response.json({ api: API_VERSION, error: "bad_request", message: obs.message } satisfies ApiError, { status: 400, headers: NO_STORE });
  }
  await connection(); // request time: never prerendered, and the clock below is the request's
  try {
    const body = await cachedLive(obs.value, Math.floor(Date.now() / 60_000));
    return Response.json(body, { headers: LIVE_CACHE_HEADERS });
  } catch (err) {
    // Never echo the error message (paths, URLs); the name is enough for the server log.
    console.error(`/api/live: ${err instanceof Error ? err.name : "error"}`);
    return Response.json({ api: API_VERSION, error: "internal_error", message: "Internal error" } satisfies ApiError, { status: 500, headers: NO_STORE });
  }
}
