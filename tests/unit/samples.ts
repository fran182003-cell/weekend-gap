/**
 * Invented sample responses for the tests. The repository carries no CoinGecko data, so nothing here is a market
 * figure: the prices, reserves, balances, volumes and slots are round numbers made up for the tests, and only the
 * shape of each body follows the API / RPC it stands for. Token mints, program ids and the issuer's authorities are
 * public on-chain identifiers.
 *
 * The samples are written with the project's own `SnapshotWriter` to a temporary directory per test file.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";
import { cgEndpoints, type CgRequest } from "@/lib/cg/endpoints";
import { requestKey } from "@/lib/cg/receipt";
import { SnapshotWriter, loadSnapshot, type SnapshotEntry } from "@/lib/data/snapshot";
import { UNIVERSE, universeRequests } from "@/lib/data/universe";
import { walletBalancesRequest } from "@/lib/solana/holdings";
import { rpcCalls } from "@/lib/solana/rpc";
import { syntheticAddress } from "./base58";

export { syntheticAddress };

export const FAKE_KEY = "test-key-not-a-real-key";
export const SAMPLE_DATE = "2026-12-03";
const AT = "2026-12-03T10:00:00.000Z";

export const MINTS = {
  TSLAx: "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB",
  SPYx: "XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W",
  NVDAx: "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh",
  AAPLx: "XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp",
  GOOGLx: "XsCPL9dNWBMvFtTmwcCA5v3xWPSMEBCszbQdiLLq6aN",
  MSTRx: "XsP7xzNPvEHS1m6qfanPUGjNmdnmsLKEoNAnHjdxxyZ",
  CRCLx: "XsueG8BtpquVJX9LVLLEGuViXUungE6WmK5YZ3p3bd1",
} as const;
export type Ticker = keyof typeof MINTS;
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const WSOL = "So11111111111111111111111111111111111111112";
const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

/** The sample wallet: synthetic, nobody's. */
export const SAMPLE_WALLET = syntheticAddress(77);
/** Synthetic pool addresses: `poolAddress("NVDAx", 0)` is the pool with the largest reserve. */
export const poolAddress = (ticker: Ticker, i: number) => syntheticAddress(100 + UNIVERSE.findIndex((u) => u.ticker === ticker) * 10 + i);

/** Invented pool prices (USD) and raw holdings of the sample wallet (8 decimals, two token accounts per mint). */
export const SAMPLE_PRICES: Record<Ticker, number> = { TSLAx: 200, SPYx: 500, NVDAx: 100, AAPLx: 150, GOOGLx: 120, MSTRx: 90, CRCLx: 50 };
export const SAMPLE_ACCOUNTS: Record<Ticker, [string, string]> = {
  TSLAx: ["70000000000", "30000000000"], // 1,000 tokens
  SPYx: ["25000000000", "5000000000"], // 300
  NVDAx: ["60000000000", "20000000000"], // 800
  AAPLx: ["10000000000", "10000000000"], // 200
  GOOGLx: ["5000000000", "5000000000"], // 100
  MSTRx: ["4000000000", "4000000000"], // 80
  CRCLx: ["2000000000", "5000000000"], // 70
};
/** Invented reserves of the USDC pools of each token; NVDAx also has one under $50k and a SOL pool that never qualify. */
export const SAMPLE_RESERVES: Record<Ticker, number[]> = {
  TSLAx: [900_000, 300_000],
  SPYx: [800_000, 90_000],
  NVDAx: [1_000_000, 400_000, 60_000],
  AAPLx: [500_000],
  GOOGLx: [450_000, 80_000],
  MSTRx: [250_000],
  CRCLx: [200_000],
};
/** Tickers whose RPC answers are in the samples; MSTRx and CRCLx stand for "not recorded". */
export const RPC_TICKERS: readonly Ticker[] = ["TSLAx", "SPYx", "NVDAx", "AAPLx", "GOOGLx"];
export const MINT_SLOT = 400_000_001;
export const ACCOUNTS_SLOT = 400_000_002;
/** Invented multiplier schedule of SPYx: 1.01 until 2026-09-01T00:00:00Z, 1.02 from then on. */
export const SPY_SCHEDULE = { multiplier: 1.01, newMultiplier: 1.02, effective: Date.parse("2026-09-01T00:00:00Z") / 1000 };

const rwaBody = (u: (typeof UNIVERSE)[number]) => ({
  id: u.rwaId,
  symbol: u.underlying.toLowerCase(),
  asset_type: u.assetType,
  tokens: [
    { id: `${u.rwaId}-other`, symbol: "other", platforms: { ethereum: "0x0000000000000000000000000000000000000001" }, issuer_details: { name: "Other issuer" } },
    { id: `${u.underlying.toLowerCase()}-xstock`, symbol: u.ticker.toLowerCase(), platforms: { solana: MINTS[u.ticker as Ticker] }, issuer_details: { name: "xStocks" } },
  ],
});

function poolsBody(ticker: Ticker, page: 1 | 2) {
  const mint = MINTS[ticker];
  const row = (address: string, name: string, base: string, quote: string, reserve: number, price: number) => ({
    id: `solana_${address}`,
    type: "pool",
    attributes: { address, name, pool_created_at: "2025-06-27T12:00:00Z", base_token_price_usd: String(price), token_price_usd: String(price), reserve_in_usd: String(reserve) },
    relationships: { base_token: { data: { id: `solana_${base}` } }, quote_token: { data: { id: `solana_${quote}` } }, dex: { data: { id: "raydium-clmm" } } },
  });
  const stable = SAMPLE_RESERVES[ticker].map((r, i) => row(poolAddress(ticker, i), `${ticker} / USDC`, mint, USDC, r, SAMPLE_PRICES[ticker] + i));
  const extra = ticker === "NVDAx" ? [row(poolAddress(ticker, 8), "NVDAx / SOL", mint, WSOL, 5_000_000, 99), row(poolAddress(ticker, 9), "NVDAx / USDC", mint, USDC, 49_000, 98)] : [];
  return {
    data: page === 1 ? [...extra, ...stable] : stable.slice(-1), // page 2 repeats one pool: pages may overlap
    included: [
      { id: `solana_${mint}`, type: "token", attributes: { address: mint, symbol: ticker } },
      { id: `solana_${USDC}`, type: "token", attributes: { address: USDC, symbol: "USDC" } },
      { id: `solana_${WSOL}`, type: "token", attributes: { address: WSOL, symbol: "SOL" } },
    ],
  };
}

const total = (t: Ticker) => SAMPLE_ACCOUNTS[t].reduce((a, b) => a + BigInt(b), BigInt(0)).toString();

const balancesBody = () => ({
  data: {
    id: SAMPLE_WALLET,
    type: "wallet_balance",
    attributes: {
      wallet_address: SAMPLE_WALLET,
      total_holdings: 8,
      networks: [{ network: "solana", holdings: 8, last_updated_at: "2026-12-03T09:59:00Z" }],
      balances: (Object.keys(MINTS) as Ticker[]).map((t) => ({
        network: "solana",
        address: MINTS[t],
        symbol: t,
        name: `${t} sample`,
        decimals: 8,
        balance_raw: total(t),
        price_usd: String(SAMPLE_PRICES[t]),
        value_usd: String((Number(total(t)) / 1e8) * SAMPLE_PRICES[t]),
      })),
    },
  },
});

const schedule = (t: Ticker) => (t === "SPYx" ? SPY_SCHEDULE : { multiplier: 1, newMultiplier: 1, effective: 0 });

const tokenAccountsBody = (t: Ticker) => ({
  jsonrpc: "2.0",
  id: 1,
  result: {
    context: { slot: ACCOUNTS_SLOT },
    value: SAMPLE_ACCOUNTS[t].map((amount, i) => {
      const ui = (Number(amount) / 1e8) * schedule(t).newMultiplier;
      return {
        pubkey: syntheticAddress(200 + i),
        account: {
          owner: TOKEN_2022,
          executable: false,
          lamports: 2_000_000,
          space: 179,
          data: {
            program: "spl-token-2022",
            space: 179,
            parsed: { type: "account", info: { mint: MINTS[t], owner: SAMPLE_WALLET, state: "initialized", isNative: false, tokenAmount: { amount, decimals: 8, uiAmount: ui, uiAmountString: String(ui) } } },
          },
        },
      };
    }),
  },
});

const ISSUER = {
  mint: "7pt9tkctJPK7PPNQJ77GKg8ZffSF6QxoMiCFYHxrtaCj",
  freeze: "JDq14BWvqCRFNu1krb12bcRpbGtJZ1FLEakMw6FdxJNs",
  delegate: "5aMNNLQJwAEeoemTEMkv5NVjqKwvvefRYCQ5Z67HFvEq",
  multiplier: "S7vYFFWH6BjJyEsdrPQpqpYTqLTrPRK6KW3VwsJuRaS",
};

const mintBody = (t: Ticker) => ({
  jsonrpc: "2.0",
  id: 1,
  result: {
    context: { slot: MINT_SLOT },
    value: {
      owner: TOKEN_2022,
      executable: false,
      lamports: 1,
      space: 676,
      data: {
        program: "spl-token-2022",
        space: 676,
        parsed: {
          type: "mint",
          info: {
            decimals: 8,
            supply: "100000000000000",
            isInitialized: true,
            mintAuthority: ISSUER.mint,
            freezeAuthority: ISSUER.freeze,
            extensions: [
              { extension: "metadataPointer", state: { authority: ISSUER.delegate, metadataAddress: MINTS[t] } },
              { extension: "permanentDelegate", state: { delegate: ISSUER.delegate } },
              { extension: "defaultAccountState", state: { accountState: "initialized" } },
              {
                extension: "scaledUiAmountConfig",
                state: { authority: ISSUER.multiplier, multiplier: String(schedule(t).multiplier), newMultiplier: String(schedule(t).newMultiplier), newMultiplierEffectiveTimestamp: schedule(t).effective },
              },
              { extension: "pausableConfig", state: { authority: ISSUER.freeze, paused: false } },
              { extension: "confidentialTransferMint", state: { auditorElgamalPubkey: null, authority: ISSUER.delegate, autoApproveNewAccounts: false } },
              { extension: "transferHook", state: { authority: ISSUER.delegate, programId: null } },
              { extension: "tokenMetadata", state: { additionalMetadata: [], mint: MINTS[t], name: `${t} sample`, symbol: t, updateAuthority: ISSUER.delegate, uri: "https://example.invalid/metadata.json" } },
            ],
          },
        },
      },
    },
  },
});

/** 1,000 invented 5-minute candles ending at `OHLCV_BEFORE`, newest first, on a smooth made-up curve around $100. */
export const OHLCV_BEFORE = 1752500700;
export const OHLCV_POOL = poolAddress("TSLAx", 0);
export const ohlcvReq: CgRequest = cgEndpoints.ohlcv(OHLCV_POOL, "minute", {
  aggregate: 5,
  before_timestamp: OHLCV_BEFORE,
  limit: 1000,
  currency: "usd",
  include_empty_intervals: true,
  token: "base",
});
const ohlcvBody = () => ({
  data: {
    id: "sample",
    type: "ohlcv_request_response",
    attributes: {
      ohlcv_list: Array.from({ length: 1000 }, (_, i) => {
        const p = Math.round((100 + 5 * Math.sin(i / 40)) * 100) / 100;
        return [OHLCV_BEFORE - i * 300, p, p + 0.25, p - 0.25, p, i % 3 === 0 ? 0 : 100 + (i % 50)];
      }),
    },
  },
  meta: {},
});

// ---------------------------------------------------------------------------------------------------------------

export const SAMPLE_DIR = mkdtempSync(join(tmpdir(), "wg-samples-"));
afterAll(() => rmSync(SAMPLE_DIR, { recursive: true, force: true }));

{
  const w = new SnapshotWriter(SAMPLE_DIR, { snapshotDate: SAMPLE_DATE, generator: "tests/unit/samples.ts", autosaveEvery: 1000, now: () => new Date(AT) });
  const cg = (id: string, req: CgRequest, body: unknown) =>
    w.put({ source: "coingecko", endpoint: req.endpoint, params: req.params as Record<string, unknown>, body: JSON.stringify(body), fetched_at: AT, status: 200 }, { id });
  const rpc = (id: string, call: { method: string; params: readonly unknown[] }, body: unknown) =>
    w.put({ source: "solana-rpc", endpoint: call.method, params: [...call.params], body: JSON.stringify(body), fetched_at: AT, status: 200, via: "sample" }, { id });
  cg("rwas-list", universeRequests.rwasList(), UNIVERSE.map((u) => ({ id: u.rwaId, symbol: u.underlying.toLowerCase(), name: u.underlying, asset_type: u.assetType })));
  for (const u of UNIVERSE) {
    const t = u.ticker as Ticker;
    cg(`rwa-${t}`, universeRequests.rwa(u.rwaId), rwaBody(u));
    cg(`pools-${t}`, universeRequests.tokenPools(MINTS[t], 1), poolsBody(t, 1));
    cg(`pools-page2-${t}`, universeRequests.tokenPools(MINTS[t], 2), poolsBody(t, 2));
  }
  cg("ohlcv", ohlcvReq, ohlcvBody());
  cg("balances", walletBalancesRequest(SAMPLE_WALLET), balancesBody());
  for (const t of RPC_TICKERS) {
    rpc(`mint-${t}`, rpcCalls.mintAccount(MINTS[t]), mintBody(t));
    rpc(`accounts-${t}`, rpcCalls.tokenAccountsByMint(SAMPLE_WALLET, MINTS[t]), tokenAccountsBody(t));
  }
  w.save();
}

export const sampleSnapshot = loadSnapshot(SAMPLE_DIR);

export function sampleEntry(id: string): SnapshotEntry {
  const e = sampleSnapshot.get(id);
  if (!e) throw new Error(`no sample ${id}`);
  return e;
}

export const sampleRaw = (id: string): string => readFileSync(join(SAMPLE_DIR, sampleEntry(id).file!), "utf8");
export const sampleJson = <T = unknown>(id: string): T => JSON.parse(sampleRaw(id)) as T;

/** The sample that answers this request, or undefined. */
export function sampleFor(source: "coingecko" | "solana-rpc", endpoint: string, params: Record<string, unknown> | unknown[]): string | undefined {
  const key = requestKey(source, endpoint, params);
  const e = sampleSnapshot.entries.find((x) => x.source === source && requestKey(x.source, x.endpoint, x.params) === key);
  return e ? sampleRaw(e.id) : undefined;
}
