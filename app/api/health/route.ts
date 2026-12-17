// GET /api/health: data mode, whether a CoinGecko key is configured (never the key), the snapshot in use and the
// Solana RPC kind. Not cached: it always reflects the running process. Shape: HealthResponse in lib/api/types.ts.
import { connection } from "next/server";

import { buildHealth } from "@/lib/api/build";
import { NO_STORE } from "@/lib/api/cached";
import { API_VERSION, type ApiError } from "@/lib/api/types";
import { getDataSource } from "@/lib/data/source";

export async function GET(): Promise<Response> {
  await connection(); // request time, never prerendered at build
  try {
    const ds = getDataSource();
    const body = await buildHealth({ status: ds.status(), snapshot: ds.snapshot() });
    return Response.json(body, { status: body.ok ? 200 : 503, headers: NO_STORE });
  } catch (err) {
    console.error(`/api/health: ${err instanceof Error ? err.name : "error"}`);
    return Response.json({ api: API_VERSION, error: "internal_error", message: "Internal error" } satisfies ApiError, { status: 500, headers: NO_STORE });
  }
}
