/**
 * Paper ticket on devnet (C2), without network: a fake devnet RPC and the test keypair of `.keys/` (tests/keys.ts).
 * Covers the devnet-only rule (cluster, endpoint, genesis hash), the memo transaction, the check of the bytes the
 * wallet returns, sending and confirming, reading the memo back and checking it against an exported ticket.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, type ParsedTransactionWithMeta } from "@solana/web3.js";

import { SIZE_BUCKETS, type CostSummary } from "@/lib/gap/cost";
import { weekendFor } from "@/lib/gap/calendar";
import {
  COMPUTE_BUDGET_PROGRAM_ID,
  DEVNET_GENESIS_HASH,
  DEVNET_RPC_URL,
  MEMO_PREFIX,
  MEMO_PROGRAM_ID,
  PaperTicketError,
  assertDevnet,
  buildMemoTransaction,
  checkPaperTicket,
  checkSignedMemoTransaction,
  explorerTxUrl,
  isSignature,
  memoText,
  parseMemo,
  parseTicketExport,
  readPaperTicket,
  resolveTxCluster,
  submitPaperTicket,
  txClusterStatus,
  type DevnetRpc,
} from "@/lib/solana/paperTicket";
import { buildTicket, settleTicket, ticketDigest, ticketExport, type TicketLeg, type TicketWeekend, type TypicalCosts } from "@/lib/ticket/ticket";
import { testKeypair } from "../keys";

const MAINNET_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const HASH = "ab".repeat(32);
const kp = testKeypair();
const payer = kp.publicKey;
const BLOCKHASH = Keypair.generate().publicKey.toBase58();

// --- A small ticket (same conventions as ticket.test.ts) -----------------------------------------------------------
const leg = (cost: number | null): TicketLeg => ({ cost, source: cost === null ? null : "this_weekend", weekends: null, trades: 40 });
const four = (first: TicketLeg): TicketLeg[] => [first, leg(null), leg(null), leg(null)];
const week = (id: string, m: number, r: number): TicketWeekend => ({
  id,
  usable: true,
  extreme: false,
  cFri: 100,
  pObs: 100 * (1 + m),
  oMon: 100 * (1 + m) * (1 + r),
  m,
  r,
  entry: four(leg(0.002)),
  exit: four(leg(0.003)),
  maxTradeUsd: 3000,
});
const WEEKENDS = [week("2026-01-03", -0.01, 0.02), week("2026-01-10", -0.004, -0.01), week("2026-11-21", -0.01, 0.1)];
const summary = (n: number, c: number | null) => ({ bucket: "0-1k", n, insufficient: 0, negative: 0, median_spread: c, median_cost: c, trades: 10 }) as unknown as CostSummary;
const TYPICAL: TypicalCosts = { weekend: SIZE_BUCKETS.map(() => summary(10, 0.002)), monday_open: SIZE_BUCKETS.map(() => summary(10, 0.003)) };
const ticket = buildTicket({ ticker: "TSLAx", side: "buy_weekend", sizeUsd: 500, weekends: WEEKENDS, weekendId: "2026-11-21", typical: TYPICAL, observation: "sun19", snapshotDate: "2026-12-03" });

// --- Fake devnet ------------------------------------------------------------------------------------------------------
type Sent = { bytes: Uint8Array; tx: Transaction };

function parsedOf(tx: Transaction, blockTime: number | null, err: unknown = null): ParsedTransactionWithMeta {
  const keys = tx.compileMessage().accountKeys;
  return {
    slot: 123,
    blockTime,
    meta: { err, fee: 5000, preBalances: [], postBalances: [] },
    transaction: {
      signatures: [],
      message: {
        accountKeys: keys.map((k, i) => ({ pubkey: k, signer: i === 0, writable: i === 0, source: "transaction" })),
        recentBlockhash: tx.recentBlockhash,
        instructions: tx.instructions.map((ix) =>
          ix.programId.toBase58() === MEMO_PROGRAM_ID
            ? { program: "spl-memo", programId: ix.programId, parsed: Buffer.from(ix.data).toString("utf8"), stackHeight: null }
            : { programId: ix.programId, accounts: [], data: "", stackHeight: null },
        ),
      },
    },
  } as unknown as ParsedTransactionWithMeta;
}

function fakeDevnet(over: { genesis?: string; endpoint?: string; status?: unknown; sendError?: string; blockTime?: number | null } = {}) {
  const sent: Sent[] = [];
  const rpc = {
    rpcEndpoint: over.endpoint ?? DEVNET_RPC_URL,
    getGenesisHash: vi.fn(async () => over.genesis ?? DEVNET_GENESIS_HASH),
    getLatestBlockhash: vi.fn(async () => ({ blockhash: BLOCKHASH, lastValidBlockHeight: 1000 })),
    getBalance: vi.fn(async () => 1_000_000_000),
    sendRawTransaction: vi.fn(async (bytes: Uint8Array) => {
      if (over.sendError) throw new Error(over.sendError);
      const tx = Transaction.from(bytes);
      sent.push({ bytes, tx });
      return bs58sig(tx);
    }),
    getSignatureStatuses: vi.fn(async () => ({ context: { slot: 1 }, value: [over.status === undefined ? { confirmationStatus: "confirmed", err: null, slot: 1, confirmations: 1 } : over.status] })),
    getParsedTransaction: vi.fn(async (sig: string) => {
      const hit = sent.find((s) => bs58sig(s.tx) === sig);
      return hit ? parsedOf(hit.tx, over.blockTime === undefined ? 1_763_900_000 : over.blockTime) : null;
    }),
  };
  return { rpc: rpc as unknown as DevnetRpc & typeof rpc, sent };
}

function bs58sig(tx: Transaction): string {
  // The base58 of the payer's signature (the transaction id).
  const sig = tx.signatures[0].signature;
  if (!sig) throw new Error("unsigned");
  return new PublicKeyLike(sig).toBase58();
}
// 64-byte base58 without another dependency: PublicKey only takes 32 bytes, so encode the two halves' bigint.
class PublicKeyLike {
  constructor(private readonly bytes: Uint8Array) {}
  toBase58(): string {
    const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    let n = BigInt("0x" + Buffer.from(this.bytes).toString("hex"));
    let out = "";
    const B58 = BigInt(58);
    while (n > BigInt(0)) {
      out = ALPHABET[Number(n % B58)] + out;
      n /= B58;
    }
    for (const b of this.bytes) {
      if (b !== 0) break;
      out = "1" + out;
    }
    return out;
  }
}

const signWithKeypair = async (tx: Transaction) => {
  tx.sign(kp);
  return tx;
};

// --- Tests -------------------------------------------------------------------------------------------------------------

describe("devnet only", () => {
  it("SOLANA_TX_CLUSTER: devnet or unset is devnet; mainnet, testnet, localnet and URLs are refused", () => {
    expect(resolveTxCluster("devnet")).toBe("devnet");
    expect(resolveTxCluster(" DEVNET ")).toBe("devnet");
    expect(resolveTxCluster(undefined)).toBe("devnet");
    expect(resolveTxCluster("")).toBe("devnet");
    for (const bad of ["mainnet-beta", "mainnet", "testnet", "localnet", "https://api.mainnet-beta.solana.com", "m", "devnet,mainnet-beta"]) {
      expect(() => resolveTxCluster(bad)).toThrow(PaperTicketError);
    }
    expect(txClusterStatus("mainnet-beta")).toEqual({ ok: false, reason: expect.stringContaining("devnet only") });
    expect(txClusterStatus("devnet")).toEqual({ ok: true, cluster: "devnet" });
  });

  it("refuses a node whose genesis hash is mainnet's, and any other endpoint before calling it", async () => {
    const main = fakeDevnet({ genesis: MAINNET_GENESIS });
    await expect(assertDevnet(main.rpc)).rejects.toMatchObject({ code: "not_devnet", message: expect.stringContaining("mainnet-beta") });
    const other = fakeDevnet({ endpoint: "https://api.mainnet-beta.solana.com" });
    await expect(assertDevnet(other.rpc)).rejects.toMatchObject({ code: "not_devnet" });
    expect(other.rpc.getGenesisHash).not.toHaveBeenCalled();
    await expect(assertDevnet(fakeDevnet().rpc)).resolves.toBeUndefined();
  });

  it("the CSP lets the browser reach the devnet RPC and no other Solana RPC", () => {
    const config = readFileSync(join(process.cwd(), "next.config.ts"), "utf8");
    expect(config).toContain(`const DEVNET_RPC_URL = "${DEVNET_RPC_URL}";`);
    expect(config).toContain("connect-src 'self' ${DEVNET_RPC_URL}");
    const connectSrc = config.split("\n").find((l) => l.includes("connect-src")) ?? "";
    expect(connectSrc).not.toMatch(/mainnet|https?:\/\/(?!api\.devnet)/);
  });

  it("submit on a mainnet node: nothing is signed or sent", async () => {
    const { rpc } = fakeDevnet({ genesis: MAINNET_GENESIS });
    const sign = vi.fn(signWithKeypair);
    await expect(submitPaperTicket({ rpc, payer, sha256: HASH, signTransaction: sign })).rejects.toMatchObject({ code: "not_devnet" });
    expect(sign).not.toHaveBeenCalled();
    expect(rpc.getLatestBlockhash).not.toHaveBeenCalled();
    expect(rpc.sendRawTransaction).not.toHaveBeenCalled();
  });
});

describe("memo and transaction", () => {
  it("memo text and parsing", () => {
    expect(memoText(HASH)).toBe(`weekend-gap:v1:${HASH}`);
    expect(() => memoText("AB".repeat(32))).toThrow(PaperTicketError);
    expect(() => memoText("ab")).toThrow(PaperTicketError);
    expect(parseMemo(`${MEMO_PREFIX}${HASH}`)).toBe(HASH);
    expect(parseMemo(`other:${HASH}`)).toBeNull();
    expect(parseMemo(`${MEMO_PREFIX}${HASH}x`)).toBeNull();
  });

  it("one memo instruction signed by the test keypair, fee payer = signer, devnet blockhash, nothing else", () => {
    const tx = buildMemoTransaction(payer, HASH, BLOCKHASH, 1000);
    tx.sign(kp);
    expect(tx.instructions).toHaveLength(1);
    const ix = tx.instructions[0];
    expect(ix.programId.toBase58()).toBe(MEMO_PROGRAM_ID);
    expect(Buffer.from(ix.data).toString("utf8")).toBe(`weekend-gap:v1:${HASH}`);
    expect(ix.keys).toEqual([{ pubkey: payer, isSigner: true, isWritable: false }]);
    expect(tx.feePayer?.equals(payer)).toBe(true);
    expect(tx.recentBlockhash).toBe(BLOCKHASH);
    expect(tx.verifySignatures()).toBe(true);
    // Round trip through the wire format, as the RPC receives it.
    const back = Transaction.from(tx.serialize());
    expect(() => checkSignedMemoTransaction(back, payer, HASH, BLOCKHASH)).not.toThrow();
    expect(tx.serialize().length).toBeLessThan(300);
  });

  it("refuses what a wallet must not return: a transfer added, another memo, another payer, no signature, a compute budget is fine", () => {
    const base = () => buildMemoTransaction(payer, HASH, BLOCKHASH, 1000);
    const withTransfer = base().add(SystemProgram.transfer({ fromPubkey: payer, toPubkey: Keypair.generate().publicKey, lamports: 1 }));
    withTransfer.sign(kp);
    expect(() => checkSignedMemoTransaction(withTransfer, payer, HASH, BLOCKHASH)).toThrow(/extra instructions/);

    const otherMemo = buildMemoTransaction(payer, "cd".repeat(32), BLOCKHASH, 1000);
    otherMemo.sign(kp);
    expect(() => checkSignedMemoTransaction(otherMemo, payer, HASH, BLOCKHASH)).toThrow(/memo text/);

    const other = Keypair.generate();
    const otherPayer = buildMemoTransaction(other.publicKey, HASH, BLOCKHASH, 1000);
    otherPayer.sign(other);
    expect(() => checkSignedMemoTransaction(otherPayer, payer, HASH, BLOCKHASH)).toThrow(/fee payer/);

    expect(() => checkSignedMemoTransaction(base(), payer, HASH, BLOCKHASH)).toThrow(/signature/);

    const otherBlockhash = base();
    otherBlockhash.sign(kp);
    expect(() => checkSignedMemoTransaction(otherBlockhash, payer, HASH, Keypair.generate().publicKey.toBase58())).toThrow(/blockhash/);

    const budget = new Transaction({ feePayer: payer, blockhash: BLOCKHASH, lastValidBlockHeight: 1000 })
      .add(new TransactionInstruction({ programId: new PublicKey(COMPUTE_BUDGET_PROGRAM_ID), keys: [], data: Buffer.from([3, 1, 0, 0, 0, 0, 0, 0, 0]) }))
      .add(buildMemoTransaction(payer, HASH, BLOCKHASH, 1000).instructions[0]);
    budget.sign(kp);
    expect(() => checkSignedMemoTransaction(budget, payer, HASH, BLOCKHASH)).not.toThrow();
  });

  it("signatures and explorer links", () => {
    const tx = buildMemoTransaction(payer, HASH, BLOCKHASH, 1000);
    tx.sign(kp);
    const sig = bs58sig(tx);
    expect(isSignature(sig)).toBe(true);
    expect(isSignature(payer.toBase58())).toBe(false); // 32 bytes: an address, not a signature
    expect(isSignature("0".repeat(88))).toBe(false);
    expect(explorerTxUrl(sig)).toBe(`https://explorer.solana.com/tx/${sig}?cluster=devnet`);
    expect(() => explorerTxUrl("not-a-signature")).toThrow(PaperTicketError);
  });
});

describe("submit and read back", () => {
  it("happy path: devnet check, sign with the test keypair, send, confirm, read the memo back", async () => {
    const { rpc, sent } = fakeDevnet();
    const steps: string[] = [];
    const res = await submitPaperTicket({ rpc, payer, sha256: HASH, signTransaction: signWithKeypair, onStep: (s) => steps.push(s), sleep: async () => {} });
    expect(steps).toEqual(["checking_cluster", "signing", "sending", "confirming"]);
    expect(sent).toHaveLength(1);
    expect(res).toMatchObject({ cluster: "devnet", memo: `weekend-gap:v1:${HASH}`, confirmation: "confirmed" });
    expect(res.explorer).toContain("?cluster=devnet");
    const read = await readPaperTicket(rpc, res.signature);
    expect(read).toMatchObject({ status: "ok", sha256: HASH, signers: [payer.toBase58()], slot: 123 });
  });

  it("a wallet that adds a transfer: refused, nothing sent", async () => {
    const { rpc } = fakeDevnet();
    const evil = async (tx: Transaction) => {
      tx.add(SystemProgram.transfer({ fromPubkey: payer, toPubkey: Keypair.generate().publicKey, lamports: 1_000_000 }));
      tx.sign(kp);
      return tx;
    };
    await expect(submitPaperTicket({ rpc, payer, sha256: HASH, signTransaction: evil })).rejects.toMatchObject({ code: "tampered" });
    expect(rpc.sendRawTransaction).not.toHaveBeenCalled();
  });

  it("rejection, no devnet SOL, failed and unconfirmed transactions give clear errors", async () => {
    await expect(submitPaperTicket({ rpc: fakeDevnet().rpc, payer, sha256: HASH, signTransaction: async () => Promise.reject(new Error("User rejected")) })).rejects.toMatchObject({ code: "wallet_rejected" });
    await expect(
      submitPaperTicket({ rpc: fakeDevnet({ sendError: "Attempt to debit an account but found no record of a prior credit." }).rpc, payer, sha256: HASH, signTransaction: signWithKeypair }),
    ).rejects.toMatchObject({ code: "send_failed", message: expect.stringContaining("faucet.solana.com") });
    await expect(
      submitPaperTicket({ rpc: fakeDevnet({ status: { confirmationStatus: "processed", err: { InstructionError: [0, "Custom"] } } }).rpc, payer, sha256: HASH, signTransaction: signWithKeypair }),
    ).rejects.toMatchObject({ code: "tx_failed" });
    await expect(
      submitPaperTicket({ rpc: fakeDevnet({ status: null }).rpc, payer, sha256: HASH, signTransaction: signWithKeypair, sleep: async () => {}, maxPolls: 3 }),
    ).rejects.toMatchObject({ code: "not_confirmed", message: expect.stringContaining("cluster=devnet") });
  });

  it("read: bad signature, mainnet node, unknown transaction, failed one, a memo that is not ours", async () => {
    const { rpc } = fakeDevnet();
    await expect(readPaperTicket(rpc, "abc")).rejects.toMatchObject({ code: "bad_signature" });
    const tx = buildMemoTransaction(payer, HASH, BLOCKHASH, 1000);
    tx.sign(kp);
    const sig = bs58sig(tx);
    await expect(readPaperTicket(fakeDevnet({ genesis: MAINNET_GENESIS }).rpc, sig)).rejects.toMatchObject({ code: "not_devnet" });
    expect(await readPaperTicket(rpc, sig)).toEqual({ status: "not_found", signature: sig });

    const failed = fakeDevnet();
    failed.rpc.getParsedTransaction.mockResolvedValueOnce(parsedOf(tx, 1, { InstructionError: [0, "x"] }));
    expect(await readPaperTicket(failed.rpc, sig)).toMatchObject({ status: "failed" });

    const plain = new Transaction({ feePayer: payer, blockhash: BLOCKHASH, lastValidBlockHeight: 1 }).add(
      new TransactionInstruction({ programId: new PublicKey(MEMO_PROGRAM_ID), keys: [{ pubkey: payer, isSigner: true, isWritable: false }], data: Buffer.from("hello") }),
    );
    const other = fakeDevnet();
    other.rpc.getParsedTransaction.mockResolvedValueOnce(parsedOf(plain, 1));
    expect(await readPaperTicket(other.rpc, sig)).toMatchObject({ status: "no_memo", memos: ["hello"] });
  });
});

describe("exported ticket ↔ devnet memo", () => {
  it("the memo of the exported ticket matches; an edited file does not; settles with the Monday open", async () => {
    const digest = await ticketDigest(ticket);
    const { rpc } = fakeDevnet({ blockTime: Math.floor(Date.UTC(2026, 10, 22, 12) / 1000) }); // Sunday 22 Nov 2026
    const res = await submitPaperTicket({ rpc, payer, sha256: digest, signTransaction: signWithKeypair, sleep: async () => {} });
    const file = await ticketExport(ticket, null, [], { cluster: "devnet", signature: res.signature, memo: res.memo, explorer: res.explorer });
    expect(file.devnet_memo?.signature).toBe(res.signature);
    // Through the file format: JSON text → parsed → hashed again.
    const parsed = parseTicketExport(JSON.stringify(file, null, 2));
    const read = await readPaperTicket(rpc, res.signature);
    if (read.status !== "ok") throw new Error(read.status);
    const open = weekendFor("2026-11-21").tOpen;
    const check = await checkPaperTicket(read, parsed, open);
    expect(check).toMatchObject({ digest, file_hash_ok: true, memo_ok: true, committed_before_open: true, monday_open: open.toISOString() });

    const settled = settleTicket(parsed.ticket, WEEKENDS, TYPICAL);
    expect(settled?.status).toBe("settled");
    expect(settled?.gross).toBeCloseTo(0.1, 10);
    // buy, 0.2 % in, 0.3 % out of this weekend's Monday window: 1.1 × 0.997 / 1.002 − 1
    expect(settled?.net).toBeCloseTo((1.1 * 0.997) / 1.002 - 1, 10);

    // Someone edits the size in the file afterwards: the hash no longer matches the file or the memo.
    const edited = parseTicketExport(JSON.stringify({ ...file, ticket: { ...file.ticket, size_usd: 50_000 } }));
    const bad = await checkPaperTicket(read, edited, open);
    expect(bad.file_hash_ok).toBe(false);
    expect(bad.memo_ok).toBe(false);
  });

  it("a memo committed after the Monday open is flagged", async () => {
    const digest = await ticketDigest(ticket);
    const { rpc } = fakeDevnet({ blockTime: Math.floor(Date.UTC(2026, 11, 4) / 1000) });
    const res = await submitPaperTicket({ rpc, payer, sha256: digest, signTransaction: signWithKeypair, sleep: async () => {} });
    const read = await readPaperTicket(rpc, res.signature);
    if (read.status !== "ok") throw new Error(read.status);
    const check = await checkPaperTicket(read, await ticketExport(ticket, null, []), weekendFor("2026-11-21").tOpen);
    expect(check.memo_ok).toBe(true);
    expect(check.committed_before_open).toBe(false);
  });

  it("export keeps a memo only if it commits to this ticket", async () => {
    const file = await ticketExport(ticket, null, [], { cluster: "devnet", signature: "x", memo: `${MEMO_PREFIX}${HASH}`, explorer: "x" });
    expect(file).not.toHaveProperty("devnet_memo");
  });

  it("parseTicketExport refuses what is not an exported ticket", () => {
    expect(() => parseTicketExport("nope")).toThrow(/not JSON/);
    expect(() => parseTicketExport("{}")).toThrow(/No ticket/);
    expect(() => parseTicketExport(JSON.stringify({ ticket: { schema: "other" } }))).toThrow(/schema/);
    expect(() => parseTicketExport(JSON.stringify({ ticket: { ...ticket }, ticket_sha256: "zz" }))).toThrow(/ticket_sha256/);
    expect(() => parseTicketExport("x".repeat(2_000_001))).toThrow(/too large/);
  });
});
