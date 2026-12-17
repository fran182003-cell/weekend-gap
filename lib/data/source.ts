// Data source: live API / RPC or the recorded snapshot, with the fallback rules of the design (D3, risks 5 and 9,
// change 2). Server only.
//
// CoinGecko (`DATA_MODE`):
//   snapshot  every response comes from the snapshot (no key, no network).
//   live      every response comes from the API; errors are thrown (no silent fallback).
//   auto      live when a key is configured; falls back to the snapshot and says why:
//             - no key                       → snapshot for everything ("no_key")
//             - 401 / 403 (expired, revoked) → snapshot from then on ("auth_failed", sticky for the process)
//             - 429 / 5xx / network after the client's retries → snapshot for that request only, if recorded
// Solana RPC (read-only `get*` methods only): `SOLANA_RPC_URL` or the public mainnet RPC; if it fails, rate-limits,
// times out or returns a JSON-RPC error, the recorded response is used and labelled. In `DATA_MODE=snapshot` the RPC
// is never called.
//
// Every result carries `{ data, receipt, origin, fallback }`; `receipt.origin` says live or snapshot.
import "server-only";

import { LRUCache } from "lru-cache";

import { CgClient, CgError, cgClientFromEnv, type CgEnv, type CgPlan } from "../cg/client";
import type { CgRequest } from "../cg/endpoints";
import { byteLength, sha256Hex } from "../cg/hash";
import { requestKey, type Receipt } from "../cg/receipt";
import { openSnapshot, resolveSnapshotDir, type Snapshot } from "./snapshot";

export type DataMode = "auto" | "live" | "snapshot";
export type Origin = "live" | "snapshot";

/** Why a CoinGecko response came from the snapshot in `auto` mode. */
export type CgFallbackReason = "no_key" | "auth_failed" | "rate_limited" | "upstream_error" | "network_error";
/** Why a Solana RPC response came from the snapshot. */
export type RpcFallbackReason = "rpc_disabled" | "rpc_rate_limited" | "rpc_timeout" | "rpc_http_error" | "rpc_error" | "rpc_network_error";
export type FallbackReason = CgFallbackReason | RpcFallbackReason;

export interface SourceResult<T> {
  data: T;
  receipt: Receipt;
  origin: Origin;
  /** Set when the response is from the snapshot although live data was requested (null in `snapshot` mode). */
  fallback: FallbackReason | null;
}

export type UnavailableReason = "no_snapshot" | "not_in_snapshot" | "rpc_method_not_allowed";

export class DataUnavailableError extends Error {
  readonly reason: UnavailableReason;
  /** The live failure that led to the snapshot lookup, if any. */
  readonly fallback: FallbackReason | null;

  constructor(reason: UnavailableReason, what: string, fallback: FallbackReason | null = null) {
    super(`${what}: ${reason.replaceAll("_", " ")}${fallback ? ` (live: ${fallback.replaceAll("_", " ")})` : ""}`);
    this.name = "DataUnavailableError";
    this.reason = reason;
    this.fallback = fallback;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Solana RPC transport (read-only)
// ---------------------------------------------------------------------------------------------------------------

export const PUBLIC_MAINNET_RPC = "https://api.mainnet-beta.solana.com";
export const PUBLIC_RPC_LABEL = "api.mainnet-beta.solana.com";
export const CUSTOM_RPC_LABEL = "custom RPC (SOLANA_RPC_URL)";

/** Only read methods (`getAccountInfo`, `getTokenAccountsByOwner`, ...): nothing here can sign or send. */
export const READ_ONLY_RPC_METHOD = /^get[A-Z][A-Za-z]*$/;

export interface RpcTransport {
  /** Shown in receipts. Never the URL (a custom URL can carry an API key). */
  readonly label: string;
  call(method: string, params: readonly unknown[]): Promise<{ status: number; body: string }>;
}

type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export class RpcTimeoutError extends Error {}

export function httpRpcTransport(options: { url: string; label: string; fetch?: FetchLike; timeoutMs?: number }): RpcTransport {
  const doFetch = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;
  return {
    label: options.label,
    async call(method, params) {
      if (!READ_ONLY_RPC_METHOD.test(method)) throw new DataUnavailableError("rpc_method_not_allowed", method);
      let res: Response;
      try {
        res = await doFetch(options.url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        const name = err instanceof Error ? err.name : "";
        // Never rethrow the original error: its message could include the RPC URL.
        if (name === "TimeoutError" || name === "AbortError") throw new RpcTimeoutError(`${method}: timeout`);
        throw new Error(`${method}: network error`);
      }
      return { status: res.status, body: await res.text() };
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// DataSource
// ---------------------------------------------------------------------------------------------------------------

export interface DataSourceOptions {
  mode: DataMode;
  client: CgClient | null;
  /** The snapshot, or a lazy getter (loaded on first use). */
  snapshot: Snapshot | null | (() => Snapshot | null);
  rpc?: RpcTransport | null;
  /** Cache for live CoinGecko responses (default 60 s; 0 disables). */
  cgCacheTtlMs?: number;
  now?: () => number;
}

export interface DataSourceStatus {
  requested: DataMode;
  /** What CoinGecko data is served from right now. */
  effective: Origin;
  hasKey: boolean;
  plan: CgPlan | null;
  /** Why `effective` is snapshot although `auto` was requested (null otherwise). */
  fallbackReason: CgFallbackReason | null;
  snapshotDate: string | null;
  /** Last per-request fallback (rate limit, outage), for a transient banner. */
  lastFallback: { reason: FallbackReason; at: string } | null;
  solana: { rpc: "custom" | "public" | "none"; label: string | null };
}

export interface CallOptions {
  /** Override the cache TTL for this call (ms). 0 = do not cache. */
  ttlMs?: number;
}

export class DataSource {
  readonly mode: DataMode;
  private readonly client: CgClient | null;
  private readonly snapshotInput: Snapshot | null | (() => Snapshot | null);
  private snapshotLoaded: { value: Snapshot | null; error: string | null } | null = null;
  private readonly rpcTransport: RpcTransport | null;
  private readonly cgTtl: number;
  private readonly now: () => number;
  private authFailed = false;
  private lastFallback: DataSourceStatus["lastFallback"] = null;
  private readonly cache = new LRUCache<string, SourceResult<unknown>>({ max: 2000 });

  constructor(options: DataSourceOptions) {
    this.mode = options.mode;
    this.client = options.mode === "snapshot" ? null : options.client;
    this.snapshotInput = options.snapshot;
    this.rpcTransport = options.mode === "snapshot" ? null : (options.rpc ?? null);
    this.cgTtl = options.cgCacheTtlMs ?? 60_000;
    this.now = options.now ?? Date.now;
  }

  /** The recorded snapshot (null if none is configured or it cannot be read). */
  snapshot(): Snapshot | null {
    if (!this.snapshotLoaded) {
      try {
        const input = this.snapshotInput;
        this.snapshotLoaded = { value: typeof input === "function" ? input() : input, error: null };
      } catch (err) {
        this.snapshotLoaded = { value: null, error: err instanceof Error ? err.message : "unreadable snapshot" };
      }
    }
    return this.snapshotLoaded.value;
  }

  status(): DataSourceStatus {
    const fallbackReason: CgFallbackReason | null =
      this.mode !== "auto" ? null : !this.client ? "no_key" : this.authFailed ? "auth_failed" : null;
    const effective: Origin = this.mode === "snapshot" || fallbackReason ? "snapshot" : "live";
    let snapshotDate: string | null = null;
    try {
      snapshotDate = this.snapshot()?.date ?? null;
    } catch {
      snapshotDate = null;
    }
    const label = this.rpcTransport?.label ?? null;
    return {
      requested: this.mode,
      effective,
      hasKey: this.client !== null,
      plan: this.client?.plan ?? null,
      fallbackReason,
      snapshotDate,
      lastFallback: this.lastFallback,
      solana: { rpc: !label ? "none" : label === CUSTOM_RPC_LABEL ? "custom" : "public", label },
    };
  }

  /** One CoinGecko request, live or recorded according to the mode. */
  async cg<T = unknown>(req: CgRequest, options: CallOptions = {}): Promise<SourceResult<T>> {
    if (this.mode === "snapshot") return this.fromSnapshot<T>("coingecko", req.endpoint, req.params, null);
    if (!this.client) {
      if (this.mode === "live") throw new CgError("no_key", req.endpoint, "no API key configured (COINGECKO_PRO_API_KEY)");
      return this.fromSnapshot<T>("coingecko", req.endpoint, req.params, "no_key");
    }
    if (this.authFailed && this.mode === "auto") return this.fromSnapshot<T>("coingecko", req.endpoint, req.params, "auth_failed");

    const key = requestKey("coingecko", req.endpoint, req.params);
    const ttl = options.ttlMs ?? this.cgTtl;
    const cached = ttl > 0 ? this.cache.get(key) : undefined;
    if (cached) return cached as SourceResult<T>;

    try {
      const { data, receipt } = await this.client.request<T>(req);
      const result: SourceResult<T> = { data, receipt, origin: "live", fallback: null };
      if (ttl > 0) this.cache.set(key, result, { ttl });
      return result;
    } catch (err) {
      if (this.mode === "live" || !(err instanceof CgError)) throw err;
      if (err.kind === "auth") {
        this.authFailed = true;
        return this.fromSnapshot<T>("coingecko", req.endpoint, req.params, "auth_failed");
      }
      const reason: CgFallbackReason | null =
        err.kind === "rate_limited" ? "rate_limited" : err.kind === "upstream" ? "upstream_error" : err.kind === "network" ? "network_error" : null;
      if (!reason) throw err; // 4xx / invalid body: a bug or a bad request, not an outage
      const hit = this.snapshot()?.lookup<T>("coingecko", req.endpoint, req.params);
      if (!hit) throw err;
      this.noteFallback(reason);
      return { data: hit.data, receipt: hit.receipt, origin: "snapshot", fallback: reason };
    }
  }

  /** One read-only Solana JSON-RPC call; recorded response if the RPC fails or in snapshot mode. */
  async rpc<T = unknown>(method: string, params: readonly unknown[], options: CallOptions = {}): Promise<SourceResult<T>> {
    if (!READ_ONLY_RPC_METHOD.test(method)) throw new DataUnavailableError("rpc_method_not_allowed", method);
    if (!this.rpcTransport) return this.fromSnapshot<T>("solana-rpc", method, params, this.mode === "snapshot" ? null : "rpc_disabled");

    const key = requestKey("solana-rpc", method, params);
    const ttl = options.ttlMs ?? 0;
    const cached = ttl > 0 ? this.cache.get(key) : undefined;
    if (cached) return cached as SourceResult<T>;

    let reason: RpcFallbackReason;
    try {
      const { status, body } = await this.rpcTransport.call(method, params);
      if (status === 429) reason = "rpc_rate_limited";
      else if (status !== 200) reason = "rpc_http_error";
      else {
        let parsed: { result?: { context?: { slot?: unknown } }; error?: unknown } | null = null;
        try {
          parsed = JSON.parse(body);
        } catch {
          parsed = null;
        }
        if (!parsed || parsed.error !== undefined || parsed.result === undefined) reason = "rpc_error";
        else {
          const slot = parsed.result?.context?.slot;
          const receipt: Receipt = {
            source: "solana-rpc",
            endpoint: method,
            params: { method, params: [...params] },
            fetched_at: new Date(this.now()).toISOString(),
            sha256: sha256Hex(body),
            bytes: byteLength(body),
            status,
            origin: "live",
            via: this.rpcTransport.label,
            ...(typeof slot === "number" ? { slot } : {}),
          };
          const result: SourceResult<T> = { data: parsed as T, receipt, origin: "live", fallback: null };
          if (ttl > 0) this.cache.set(key, result, { ttl });
          return result;
        }
      }
    } catch (err) {
      if (err instanceof DataUnavailableError) throw err;
      reason = err instanceof RpcTimeoutError ? "rpc_timeout" : "rpc_network_error";
    }
    return this.fromSnapshot<T>("solana-rpc", method, params, reason);
  }

  private fromSnapshot<T>(
    source: "coingecko" | "solana-rpc",
    endpoint: string,
    params: Record<string, unknown> | readonly unknown[],
    reason: FallbackReason | null,
  ): SourceResult<T> {
    const snap = this.snapshot();
    if (!snap) throw new DataUnavailableError("no_snapshot", endpoint, reason);
    const hit = snap.lookup<T>(source, endpoint, params);
    if (!hit) throw new DataUnavailableError("not_in_snapshot", endpoint, reason);
    if (reason) this.noteFallback(reason);
    return { data: hit.data, receipt: hit.receipt, origin: "snapshot", fallback: reason };
  }

  private noteFallback(reason: FallbackReason): void {
    this.lastFallback = { reason, at: new Date(this.now()).toISOString() };
  }
}

// ---------------------------------------------------------------------------------------------------------------
// From the environment
// ---------------------------------------------------------------------------------------------------------------

export function parseDataMode(value: string | undefined): DataMode {
  const v = value?.trim().toLowerCase();
  return v === "live" || v === "snapshot" ? v : "auto";
}

/** Also reads `DATA_MODE`, `SNAPSHOT_DIR` and `SOLANA_RPC_URL`. */
export type SourceEnv = CgEnv;

/** RPC transport from `SOLANA_RPC_URL` (empty → public mainnet RPC). Null if the value is not an http(s) URL. */
export function rpcTransportFromEnv(env: SourceEnv = process.env, fetchImpl?: FetchLike): RpcTransport | null {
  const custom = env.SOLANA_RPC_URL?.trim();
  if (!custom) return httpRpcTransport({ url: PUBLIC_MAINNET_RPC, label: PUBLIC_RPC_LABEL, fetch: fetchImpl });
  try {
    const url = new URL(custom);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  } catch {
    return null;
  }
  return httpRpcTransport({ url: custom, label: CUSTOM_RPC_LABEL, fetch: fetchImpl });
}

export function dataSourceFromEnv(env: SourceEnv = process.env, cwd = process.cwd()): DataSource {
  const mode = parseDataMode(env.DATA_MODE);
  return new DataSource({
    mode,
    client: mode === "snapshot" ? null : cgClientFromEnv({ COINGECKO_PRO_API_KEY: env.COINGECKO_PRO_API_KEY, COINGECKO_PLAN: env.COINGECKO_PLAN }),
    snapshot: () => {
      const dir = resolveSnapshotDir(env.SNAPSHOT_DIR, cwd);
      return dir ? openSnapshot(dir) : null;
    },
    rpc: mode === "snapshot" ? null : rpcTransportFromEnv(env),
  });
}

const GLOBAL_KEY = Symbol.for("weekend-gap.data-source");
type GlobalWithSource = typeof globalThis & { [GLOBAL_KEY]?: DataSource };

/** Process-wide data source from `process.env` (kept across hot reloads in `next dev`). */
export function getDataSource(): DataSource {
  const g = globalThis as GlobalWithSource;
  g[GLOBAL_KEY] ??= dataSourceFromEnv();
  return g[GLOBAL_KEY];
}

/** Drop the process-wide source (tests). */
export function resetDataSource(): void {
  delete (globalThis as GlobalWithSource)[GLOBAL_KEY];
}
