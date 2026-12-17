// Pools of the recorded snapshot, to recognise a pasted pool address without any RPC read (B9 #4). Server only.
import "server-only";

import { gapDataFor } from "../api/gap-data";
import type { DataSource } from "../data/source";
import type { KnownPool } from "../solana/account-kind";

/** Lookup over the candidate pools of the universe (stable quote, reserve ≥ the snapshot's minimum). Empty without a snapshot. */
export async function knownPoolLookup(ds: Pick<DataSource, "snapshot">): Promise<(address: string) => KnownPool | null> {
  const snapshot = ds.snapshot();
  if (!snapshot) return () => null;
  try {
    const data = await gapDataFor(snapshot);
    const pools = new Map<string, KnownPool>();
    for (const entry of data.tickers()) {
      for (const p of entry.pools) if (!pools.has(p.pool)) pools.set(p.pool, { name: p.name, dex: p.dex });
    }
    return (address) => pools.get(address) ?? null;
  } catch {
    // A snapshot that cannot be read only costs the pool name: the RPC classification still runs.
    return () => null;
  }
}
