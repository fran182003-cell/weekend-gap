// Cached entry points of the internal API (60 s, `use cache` with Cache Components). Server only.
//
// The data source is read inside the cached function, so a cached response carries the mode it was built with;
// `/api/health` is not cached and always tells the current mode.
import "server-only";

import { cacheLife } from "next/cache";

import { getDataSource } from "../data/source";
import type { ObservationPoint } from "../gap/calendar";
import { buildBoard, buildTicker, type ApiResult, type BuildContext } from "./build";
import { buildMethodology, type MethodologyModel } from "./methodology";
import { API_CACHE_SECONDS, type BoardResponse, type TickerResponse } from "./types";

function context(): BuildContext {
  const ds = getDataSource();
  return { status: ds.status(), snapshot: ds.snapshot() };
}

export async function cachedBoard(weekend: string | null, obs: ObservationPoint): Promise<ApiResult<BoardResponse>> {
  "use cache";
  cacheLife({ stale: API_CACHE_SECONDS, revalidate: API_CACHE_SECONDS, expire: 5 * API_CACHE_SECONDS });
  return buildBoard(context(), { weekend, obs });
}

export async function cachedTicker(ticker: string, obs: ObservationPoint, weekend: string | null): Promise<ApiResult<TickerResponse>> {
  "use cache";
  cacheLife({ stale: API_CACHE_SECONDS, revalidate: API_CACHE_SECONDS, expire: 5 * API_CACHE_SECONDS });
  return buildTicker(context(), { ticker, obs, weekend });
}

/** Figures of /methodology, computed from the recorded snapshot; null when no snapshot is available. */
export async function cachedMethodology(): Promise<MethodologyModel | null> {
  "use cache";
  cacheLife({ stale: API_CACHE_SECONDS, revalidate: API_CACHE_SECONDS, expire: 5 * API_CACHE_SECONDS });
  const snapshot = getDataSource().snapshot();
  return snapshot ? buildMethodology(snapshot) : null;
}

/** Headers of cached API responses (browser and CDN). */
export const CACHE_HEADERS = {
  "cache-control": `public, max-age=${API_CACHE_SECONDS}, s-maxage=${API_CACHE_SECONDS}, stale-while-revalidate=${4 * API_CACHE_SECONDS}`,
} as const;

/** Headers of error responses (never cached). */
export const NO_STORE = { "cache-control": "no-store" } as const;
