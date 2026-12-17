// Cached entry point of GET /api/live. Server only.
//
// The cache key is the observation time and the clock minute: the overlay is built at most once per minute (and per
// `obs`), so the API sees at most one round of requests per minute however many visitors there are. The data source
// adds its own 60 s cache per request.
import "server-only";

import { cacheLife } from "next/cache";

import { getDataSource } from "../data/source";
import type { ObservationPoint } from "../gap/calendar";
import { buildLive } from "./build";
import { LIVE_CACHE_SECONDS, type LiveResponse } from "./types";

/** `minute` = whole minutes since the epoch (`Math.floor(Date.now() / 60_000)`), read by the route at request time. */
export async function cachedLive(obs: ObservationPoint, minute: number): Promise<LiveResponse> {
  "use cache";
  cacheLife({ stale: LIVE_CACHE_SECONDS, revalidate: LIVE_CACHE_SECONDS, expire: 2 * LIVE_CACHE_SECONDS });
  const ds = getDataSource();
  return buildLive({ source: ds, snapshot: ds.snapshot(), now: new Date(minute * 60_000), clock: () => new Date() }, { obs });
}

/** Browser / CDN cache of a live response (the server rebuilds once per clock minute). */
export const LIVE_CACHE_HEADERS = { "cache-control": `public, max-age=${LIVE_CACHE_SECONDS}, s-maxage=${LIVE_CACHE_SECONDS}` } as const;
