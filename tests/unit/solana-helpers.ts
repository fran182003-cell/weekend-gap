/**
 * Helpers for the solana.* tests: readers backed by the invented samples of samples.ts, plus wrappers to inject
 * failures or tampered responses. No network.
 */
import { CgError } from "@/lib/cg/client";
import type { CgRequest } from "@/lib/cg/endpoints";
import { DataSource, type SourceResult } from "@/lib/data/source";
import type { HoldingsReader } from "@/lib/solana/holdings";
import { sampleSnapshot } from "./samples";

export { encodeBase58 } from "./base58";
export { MINTS, SAMPLE_WALLET, sampleJson, sampleSnapshot, syntheticAddress } from "./samples";

/** Instant used by the tests: 2026-12-03T12:00:00Z, after the multiplier change of the samples. */
export const NOW = Date.parse("2026-12-03T12:00:00Z");

/** An entity of the allowlist (the xStocks multiplier authority, source in lib/data/privacy.ts), for the privacy tests. */
export const WALLET_AUTHORITY = "S7vYFFWH6BjJyEsdrPQpqpYTqLTrPRK6KW3VwsJuRaS";

/** Data source in `snapshot` mode over the samples. */
export function snapshotSource(): DataSource {
  return new DataSource({ mode: "snapshot", client: null, snapshot: sampleSnapshot });
}

export interface Calls {
  cg: CgRequest[];
  rpc: { method: string; params: readonly unknown[] }[];
}

type CgHook = (req: CgRequest, next: () => Promise<SourceResult<unknown>>) => Promise<SourceResult<unknown>>;
type RpcHook = (method: string, params: readonly unknown[], next: () => Promise<SourceResult<unknown>>) => Promise<SourceResult<unknown>>;

/** Reader over `base` that records every call and lets a test replace or alter answers. */
export function spyReader(base: HoldingsReader = snapshotSource(), hooks: { cg?: CgHook; rpc?: RpcHook } = {}) {
  const calls: Calls = { cg: [], rpc: [] };
  const reader: HoldingsReader = {
    cg: (async (req: CgRequest, options?: { ttlMs?: number }) => {
      calls.cg.push(req);
      const next = () => base.cg(req, options);
      return hooks.cg ? hooks.cg(req, next) : next();
    }) as HoldingsReader["cg"],
    rpc: (async (method: string, params: readonly unknown[], options?: { ttlMs?: number }) => {
      calls.rpc.push({ method, params });
      const next = () => base.rpc(method, params, options);
      return hooks.rpc ? hooks.rpc(method, params, next) : next();
    }) as HoldingsReader["rpc"],
  };
  return { reader, calls };
}

/** Same result with `data` replaced (receipt kept: the test only cares about how the data is interpreted). */
export function withData<T>(res: SourceResult<unknown>, data: T): SourceResult<unknown> {
  return { ...res, data };
}

export function cgFailure(kind: CgError["kind"] = "upstream"): never {
  throw new CgError(kind, "/test", "simulated");
}

export function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

