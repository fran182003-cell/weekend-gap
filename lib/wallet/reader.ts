// Which data source reads a pasted or connected wallet (correction 7 of iteration 1). Server only.
//
//   CoinGecko live (key works)   CoinGecko wallet balances + Solana RPC cross-check, behind the wallet gate (limits.ts).
//   no key (auto mode)           the main source already does it: balances unavailable, amounts from the live Solana
//                                RPC (`getTokenAccountsByOwner`, read-only), prices recorded in the snapshot.
//   DATA_MODE=snapshot           the snapshot holds no wallet of any person, so a pasted address could never be read.
//                                Unless `WALLET_RPC=off`, a second source reads the Solana RPC live (only `get*`
//                                methods) and every CoinGecko answer still comes from the snapshot (recorded prices,
//                                labelled as such). `WALLET_RPC=off` keeps the server fully offline (CI, e2e).
import "server-only";

import { DataSource, rpcTransportFromEnv, type DataSourceStatus, type SourceEnv } from "../data/source";
import type { HoldingsReader } from "../solana/holdings";
import { gatedReader, type WalletCgGate } from "./limits";

export type WalletRpcSetting = "live" | "off";

export function parseWalletRpc(value: string | undefined): WalletRpcSetting {
  return value?.trim().toLowerCase() === "off" ? "off" : "live";
}

export interface WalletReadPlan {
  reader: HoldingsReader;
  status: DataSourceStatus;
  /** CoinGecko calls pass the wallet gate (live CoinGecko). */
  gated: boolean;
}

const rpcSources = new WeakMap<DataSource, DataSource>();

/** Snapshot-mode companion of `ds`: CoinGecko from the same snapshot, Solana RPC live (read-only). */
function snapshotWithLiveRpc(ds: DataSource, env: SourceEnv): DataSource | null {
  const cached = rpcSources.get(ds);
  if (cached) return cached;
  const rpc = rpcTransportFromEnv(env);
  if (!rpc) return null;
  const companion = new DataSource({ mode: "auto", client: null, snapshot: () => ds.snapshot(), rpc });
  rpcSources.set(ds, companion);
  return companion;
}

export function walletReadPlan(ds: DataSource, gate: WalletCgGate, env: SourceEnv = process.env): WalletReadPlan {
  const status = ds.status();
  if (status.effective === "live") return { reader: gatedReader(ds, gate), status, gated: true };
  if (ds.mode === "snapshot" && parseWalletRpc(env.WALLET_RPC) === "live") {
    const companion = snapshotWithLiveRpc(ds, env);
    if (companion) {
      const s = companion.status();
      // Report the deployment's mode (snapshot) with the RPC actually used for the wallet.
      return { reader: companion, status: { ...status, solana: s.solana, lastFallback: s.lastFallback }, gated: false };
    }
  }
  return { reader: ds, status, gated: false };
}
