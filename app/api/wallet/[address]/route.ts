// GET /api/wallet/<address>: tokenized-stock positions of a Solana wallet, valued with the raw amount × GeckoTerminal
// price, with the Token-2022 flags of each mint and the receipts of every call (A10). Read-only: nothing is signed.
//
//   200  WalletHoldings + mode (some sources may be partial: see `sources` and `issues`). `addressInfo` says whether the
//        address is a personal wallet or a pool / program / token account / mint (B9 #4); for those the answer is 200
//        even without balances.
//   400  invalid address (checked before any API or RPC call)
//   404  no live source for wallets (`DATA_MODE=snapshot` with `WALLET_RPC=off`) and this address is not recorded
//   429  too many wallet reads from this client (security review M1; `Retry-After` in seconds)
//   503  `server_busy`: the ceiling of reads for ALL clients is spent (v3 #9). The client is not at fault, so it is not a
//        429: a recorded address is still answered from the snapshot (200, `mode.fallback_reason: "wallet_reads_busy"`);
//        any other address gets 503 with a message that says the server is busy for everyone.
//   503  no source answered (API and RPC down, nothing recorded)
//
// Without a CoinGecko key the amounts come from the live Solana RPC (read-only) and the values from the prices
// recorded in the snapshot (lib/wallet/reader.ts); each position says so in `price.origin` / `price.fetchedAt`.
import { DataSource, getDataSource } from "@/lib/data/source";
import { isSolanaAddress } from "@/lib/solana/address";
import { isPersonalWalletKind } from "@/lib/solana/address-notice";
import { readWalletHoldings, type Issue, type IssueReason } from "@/lib/solana/holdings";
import { WALLET_UNIVERSE } from "@/lib/solana/universe";
import { knownPoolLookup } from "@/lib/wallet/known-pool";
import { clientKey, getWalletLimits } from "@/lib/wallet/limits";
import { walletReadPlan } from "@/lib/wallet/reader";

const NOT_RECORDED: ReadonlySet<IssueReason> = new Set(["not_in_snapshot", "no_snapshot"]);
/** Fallbacks that mean "a live read was tried and failed" (so the address is not simply unrecorded). */
const LIVE_FAILURE = /^rpc_(?!disabled)|^(rate_limited|upstream_error|network_error)$/;

function isOnlyUnrecorded(issues: readonly Issue[]): boolean {
  return issues.length > 0 && issues.every((i) => NOT_RECORDED.has(i.reason) && !(i.fallback && LIVE_FAILURE.test(i.fallback)));
}

const HEADERS = { "cache-control": "private, max-age=30" };

export async function GET(request: Request, ctx: { params: Promise<{ address: string }> }): Promise<Response> {
  const { address } = await ctx.params;
  if (!isSolanaAddress(address)) {
    return Response.json(
      { error: "invalid_address", message: "Expected a Solana address: base58, 32 bytes (e.g. a wallet public key)." },
      { status: 400, headers: HEADERS },
    );
  }

  const limits = getWalletLimits();
  const client = limits.perClient.check(clientKey(request.headers));
  if (!client.allowed) {
    return Response.json(
      { error: "rate_limited", message: "Too many wallet reads from this connection. Try again in a minute.", retry_after_s: client.retryAfterSeconds },
      { status: 429, headers: { ...HEADERS, "retry-after": String(client.retryAfterSeconds) } },
    );
  }
  // The global ceiling is not this client's fault: go back to recorded data (no CoinGecko, no Solana RPC) instead of a 429.
  const globalCheck = limits.global.check("all");
  const busy = !globalCheck.allowed;

  const ds = getDataSource();
  try {
    const plan = busy
      ? { reader: new DataSource({ mode: "snapshot", client: null, snapshot: () => ds.snapshot() }), status: ds.status() }
      : walletReadPlan(ds, limits.gate);
    const holdings = await readWalletHoldings(plan.reader, address, { universe: WALLET_UNIVERSE, knownPool: await knownPoolLookup(ds) });
    const status = plan.status;
    const mode = {
      requested: status.requested,
      effective: busy ? "snapshot" : status.effective,
      snapshot_date: status.snapshotDate,
      fallback_reason: busy ? "wallet_reads_busy" : status.fallbackReason,
      solana_rpc: busy ? "none" : status.solana.rpc,
    };
    if (busy && !holdings.available && isPersonalWalletKind(holdings.addressInfo)) {
      return Response.json(
        {
          error: "server_busy",
          message: "The server is busy reading wallets for everyone, not just you, and this address is not in the recorded snapshot. Try again in a minute, or open the example portfolio.",
          retry_after_s: globalCheck.retryAfterSeconds,
          mode,
        },
        { status: 503, headers: { ...HEADERS, "cache-control": "no-store", "retry-after": String(globalCheck.retryAfterSeconds) } },
      );
    }
    // A pool, program, token account or mint: answer 200 with the classification even if no balance could be read, so the
    // page can say what the address is instead of "not recorded".
    if (!holdings.available && isPersonalWalletKind(holdings.addressInfo)) {
      const notRecorded = isOnlyUnrecorded(holdings.issues);
      return Response.json(
        {
          error: notRecorded ? "not_recorded" : "unavailable",
          message: notRecorded
            ? "This address is not in the recorded snapshot, and live data is not available. Open the labelled example portfolio on the wallet page instead."
            : "Neither CoinGecko nor the Solana RPC answered, and no recorded response exists for this address.",
          address: holdings.address,
          issues: holdings.issues,
          mode,
        },
        { status: notRecorded ? 404 : 503, headers: HEADERS },
      );
    }
    return Response.json({ ...holdings, mode }, { headers: HEADERS });
  } catch (err) {
    // Never echo the error: messages can carry an RPC URL. The name is enough for the server log.
    console.error(`/api/wallet: ${err instanceof Error ? err.name : "error"}`);
    return Response.json({ error: "internal_error" }, { status: 500, headers: HEADERS });
  }
}
