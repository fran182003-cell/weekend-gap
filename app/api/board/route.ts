// GET /api/board?weekend=<YYYY-MM-DD>&obs=sun19|sun12|sat12
//
// One row per ticker for a recorded weekend (C_fri, P_obs, O_mon, m, g, r, pool, staleness, extreme-event flag),
// plus the pooled statistics over every recorded weekend for that observation time: default and strict criteria,
// each with and without extreme events, with verification data for every highlighted figure. Shape: BoardResponse
// in lib/api/types.ts. Cached 60 s.
//
//   200  BoardResponse
//   400  bad weekend / obs
//   404  weekend not recorded (`available` lists the recorded ones)
//   503  no snapshot
import type { NextRequest } from "next/server";

import { CACHE_HEADERS, NO_STORE, cachedBoard } from "@/lib/api/cached";
import { parseObservation, parseWeekend } from "@/lib/api/params";
import { API_VERSION, type ApiError } from "@/lib/api/types";

export async function GET(request: NextRequest): Promise<Response> {
  const sp = request.nextUrl.searchParams;
  const weekend = parseWeekend(sp.get("weekend"));
  const obs = parseObservation(sp.get("obs"));
  if (!weekend.ok || !obs.ok) {
    const message = !weekend.ok ? weekend.message : !obs.ok ? obs.message : "";
    return Response.json({ api: API_VERSION, error: "bad_request", message } satisfies ApiError, { status: 400, headers: NO_STORE });
  }
  try {
    const result = await cachedBoard(weekend.value, obs.value);
    return result.ok
      ? Response.json(result.body, { headers: CACHE_HEADERS })
      : Response.json(result.body, { status: result.status, headers: NO_STORE });
  } catch (err) {
    // Never echo the error message (paths, URLs); the name is enough for the server log.
    console.error(`/api/board: ${err instanceof Error ? err.name : "error"}`);
    return Response.json({ api: API_VERSION, error: "internal_error", message: "Internal error" } satisfies ApiError, { status: 500, headers: NO_STORE });
  }
}
