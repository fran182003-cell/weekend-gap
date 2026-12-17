// Paper ticket on Solana devnet (task C2). The connected wallet signs ONE devnet transaction whose only instruction is
// an SPL Memo `weekend-gap:v1:<ticket_sha256>`: it moves no tokens, and the fee is paid in devnet SOL, which has no
// value. Anyone can later read that transaction on devnet, check that the memo is the sha256 of an exported ticket
// (lib/ticket/ticket.ts) and settle it with the Monday open.
//
// Devnet only, enforced three times:
//   1. `resolveTxCluster` accepts `SOLANA_TX_CLUSTER=devnet` (or unset) and refuses anything else, mainnet included;
//   2. the RPC endpoint is a constant (`DEVNET_RPC_URL`), and `assertDevnet` asks the node for its genesis hash before
//      any blockhash is fetched or any transaction is read: a node that is not devnet is refused;
//   3. the transaction carries a devnet blockhash, so it cannot be valid on any other cluster, and the signed bytes
//      the wallet returns are checked (only the memo, plus compute-budget settings a wallet may add) before sending.
//
// The wallet only signs (`signTransaction`); this module sends the bytes to the devnet RPC itself, so the wallet's own
// network setting cannot redirect them. Confirmation polls `getSignatureStatuses` (no websocket).
//
// This is separate from the read-only mainnet reads of lib/solana/rpc.ts: different endpoint, different module.
import { Buffer } from "buffer";
import { Connection, PublicKey, Transaction, TransactionInstruction, type ParsedTransactionWithMeta } from "@solana/web3.js";

import { decodeBase58 } from "./address";
import { TICKET_SCHEMA, ticketDigest, type Ticket, type TicketExport } from "../ticket/ticket";

// ---------------------------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------------------------

export const PAPER_TICKET_CLUSTER = "devnet" as const;
export type PaperTicketCluster = typeof PAPER_TICKET_CLUSTER;

/** The only RPC the paper ticket talks to (public Solana devnet; allowed by the CSP's connect-src). */
export const DEVNET_RPC_URL = "https://api.devnet.solana.com";
/** Genesis hash of Solana devnet: the node must answer this before anything is signed or read. */
export const DEVNET_GENESIS_HASH = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
/** Genesis hashes of the other public clusters, only to name the refusal. */
export const OTHER_GENESIS: Readonly<Record<string, string>> = Object.freeze({
  "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d": "mainnet-beta",
  "4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY": "testnet",
});

/** SPL Memo program v2 (what is written) and v1 (also accepted when reading). */
export const MEMO_PROGRAM_ID = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
export const MEMO_V1_PROGRAM_ID = "Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo";
/** Compute budget program: some wallets add a priority fee; nothing else may be added. */
export const COMPUTE_BUDGET_PROGRAM_ID = "ComputeBudget111111111111111111111111111111";

export const MEMO_PREFIX = "weekend-gap:v1:";
/** Fee of one signature on Solana (lamports of devnet SOL, no value). */
export const SIGNATURE_FEE_LAMPORTS = 5_000;
export const LAMPORTS_PER_SOL = 1_000_000_000;

export const FAUCET_URL = "https://faucet.solana.com";

const HEX64 = /^[0-9a-f]{64}$/;

// ---------------------------------------------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------------------------------------------

export type PaperTicketErrorCode =
  | "cluster_refused"
  | "not_devnet"
  | "rpc_unreachable"
  | "bad_hash"
  | "bad_signature"
  | "wallet_rejected"
  | "tampered"
  | "send_failed"
  | "tx_failed"
  | "not_confirmed";

export class PaperTicketError extends Error {
  constructor(
    readonly code: PaperTicketErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "PaperTicketError";
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Cluster
// ---------------------------------------------------------------------------------------------------------------

/**
 * `SOLANA_TX_CLUSTER` → "devnet". Unset or empty means devnet (the default of .env.example); any other value, mainnet
 * or a URL included, throws: signing anywhere but devnet is not configurable.
 */
export function resolveTxCluster(value: string | undefined | null): PaperTicketCluster {
  const v = (value ?? "").trim().toLowerCase();
  if (v === "" || v === PAPER_TICKET_CLUSTER) return PAPER_TICKET_CLUSTER;
  throw new PaperTicketError("cluster_refused", "The paper ticket signs on Solana devnet only (SOLANA_TX_CLUSTER must be 'devnet').");
}

/** Same as `resolveTxCluster`, for server components: the cluster, or the reason the paper ticket is disabled. */
export function txClusterStatus(value: string | undefined | null): { ok: true; cluster: PaperTicketCluster } | { ok: false; reason: string } {
  try {
    return { ok: true, cluster: resolveTxCluster(value) };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : "cluster refused" };
  }
}

/** Refuses an endpoint that is not the devnet constant (checked before any request). */
export function assertDevnetEndpoint(endpoint: string): void {
  if (endpoint !== DEVNET_RPC_URL) {
    throw new PaperTicketError("not_devnet", "The paper ticket only talks to the public Solana devnet RPC.");
  }
}

/** The subset of a web3.js `Connection` the paper ticket uses (a fake one in tests). */
export type DevnetRpc = Pick<Connection, "rpcEndpoint" | "getGenesisHash" | "getLatestBlockhash" | "sendRawTransaction" | "getSignatureStatuses" | "getParsedTransaction" | "getBalance">;

/** A devnet connection: fixed endpoint, every request with a timeout, no retry loop on 429. */
export function devnetConnection(timeoutMs = 15_000): Connection {
  const fetchWithTimeout: typeof fetch = (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  return new Connection(DEVNET_RPC_URL, { commitment: "confirmed", disableRetryOnRateLimit: true, fetch: fetchWithTimeout });
}

/** Endpoint and genesis hash must both be devnet's. Called before any blockhash is fetched or any transaction read. */
export async function assertDevnet(rpc: Pick<DevnetRpc, "rpcEndpoint" | "getGenesisHash">): Promise<void> {
  assertDevnetEndpoint(rpc.rpcEndpoint);
  let genesis: string;
  try {
    genesis = await rpc.getGenesisHash();
  } catch {
    throw new PaperTicketError("rpc_unreachable", "Solana devnet did not answer. Try again in a minute.");
  }
  if (genesis !== DEVNET_GENESIS_HASH) {
    const name = OTHER_GENESIS[genesis];
    throw new PaperTicketError("not_devnet", `The RPC is not Solana devnet${name ? ` (it is ${name})` : ""}: refused.`);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Memo and transaction
// ---------------------------------------------------------------------------------------------------------------

/** `weekend-gap:v1:<sha256 hex>`; throws on anything that is not 64 lowercase hex characters. */
export function memoText(sha256: string): string {
  if (!HEX64.test(sha256)) throw new PaperTicketError("bad_hash", "The ticket hash must be 64 lowercase hex characters.");
  return `${MEMO_PREFIX}${sha256}`;
}

/** The ticket hash in a memo, or null if the memo is not a Weekend Gap v1 memo. */
export function parseMemo(memo: string): string | null {
  if (!memo.startsWith(MEMO_PREFIX)) return null;
  const hex = memo.slice(MEMO_PREFIX.length);
  return HEX64.test(hex) ? hex : null;
}

/** A transaction signature: base58 of exactly 64 bytes. */
export function isSignature(value: string): boolean {
  if (value.length < 64 || value.length > 88) return false;
  return decodeBase58(value)?.length === 64;
}

export function explorerTxUrl(signature: string): string {
  if (!isSignature(signature)) throw new PaperTicketError("bad_signature", "Not a transaction signature.");
  return `https://explorer.solana.com/tx/${signature}?cluster=${PAPER_TICKET_CLUSTER}`;
}

export function memoInstruction(payer: PublicKey, sha256: string): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(MEMO_PROGRAM_ID),
    // The payer signs the memo: the memo program checks it, and readers see who committed the ticket.
    keys: [{ pubkey: payer, isSigner: true, isWritable: false }],
    data: Buffer.from(memoText(sha256), "utf8"),
  });
}

/** The unsigned transaction: one Memo instruction, fee payer = the signer, a devnet blockhash. */
export function buildMemoTransaction(payer: PublicKey, sha256: string, blockhash: string, lastValidBlockHeight: number): Transaction {
  const tx = new Transaction({ feePayer: payer, blockhash, lastValidBlockHeight });
  tx.add(memoInstruction(payer, sha256));
  return tx;
}

/**
 * What the wallet returned must be the transaction that was asked for: same fee payer and blockhash, exactly one
 * memo instruction with the expected text and only the payer as (signer) account, nothing else but compute-budget settings,
 * and a valid signature of the payer. Throws `tampered` otherwise.
 */
export function checkSignedMemoTransaction(tx: Transaction, payer: PublicKey, sha256: string, blockhash: string): void {
  const expected = memoText(sha256);
  const fail = (why: string): never => {
    throw new PaperTicketError("tampered", `The signed transaction is not the paper-ticket memo (${why}): not sent.`);
  };
  if (!tx.feePayer || !tx.feePayer.equals(payer)) fail("fee payer");
  if (tx.recentBlockhash !== blockhash) fail("blockhash");
  const memos = tx.instructions.filter((ix) => ix.programId.toBase58() === MEMO_PROGRAM_ID);
  const others = tx.instructions.filter((ix) => ix.programId.toBase58() !== MEMO_PROGRAM_ID && ix.programId.toBase58() !== COMPUTE_BUDGET_PROGRAM_ID);
  if (others.length > 0) fail("extra instructions");
  if (memos.length !== 1) fail("memo count");
  const memo = memos[0];
  if (Buffer.from(memo.data).toString("utf8") !== expected) fail("memo text");
  // Only the payer, as signer (after the wire round trip the fee payer is always marked writable: not checked).
  if (memo.keys.length !== 1 || !memo.keys[0].pubkey.equals(payer) || !memo.keys[0].isSigner) fail("memo accounts");
  const sig = tx.signatures.find((s) => s.publicKey.equals(payer))?.signature;
  if (!sig) fail("missing signature");
  if (!tx.verifySignatures(true)) fail("invalid signature");
}

export interface SubmitInput {
  rpc: DevnetRpc;
  payer: PublicKey;
  sha256: string;
  /** The wallet's `signTransaction` (the wallet only signs; this module sends). */
  signTransaction: (tx: Transaction) => Promise<Transaction>;
  onStep?: (step: SubmitStep) => void;
  /** Polling of the confirmation (tests pass a fake sleep). */
  sleep?: (ms: number) => Promise<void>;
  pollMs?: number;
  maxPolls?: number;
}

export type SubmitStep = "checking_cluster" | "signing" | "sending" | "confirming";

export interface SubmitResult {
  signature: string;
  memo: string;
  cluster: PaperTicketCluster;
  explorer: string;
  confirmation: "confirmed" | "finalized";
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Devnet check → blockhash → wallet signs → bytes checked → sent to devnet → confirmed (polling). */
export async function submitPaperTicket(input: SubmitInput): Promise<SubmitResult> {
  const { rpc, payer, sha256 } = input;
  const sleep = input.sleep ?? defaultSleep;
  const memo = memoText(sha256);

  input.onStep?.("checking_cluster");
  await assertDevnet(rpc);
  const { blockhash, lastValidBlockHeight } = await rpc.getLatestBlockhash("confirmed");
  const tx = buildMemoTransaction(payer, sha256, blockhash, lastValidBlockHeight);

  input.onStep?.("signing");
  let signed: Transaction;
  try {
    signed = await input.signTransaction(tx);
  } catch {
    throw new PaperTicketError("wallet_rejected", "The wallet did not sign (request rejected, or the wallet cannot sign transactions).");
  }
  checkSignedMemoTransaction(signed, payer, sha256, blockhash);

  input.onStep?.("sending");
  let signature: string;
  try {
    signature = await rpc.sendRawTransaction(signed.serialize(), { skipPreflight: false, preflightCommitment: "confirmed", maxRetries: 3 });
  } catch (e) {
    const text = e instanceof Error ? e.message : "";
    const hint = /insufficient|no record of a prior credit|AccountNotFound|debit an account/i.test(text)
      ? `The wallet has no devnet SOL for the fee: get free devnet SOL at ${FAUCET_URL} (it has no value).`
      : "Devnet did not accept the transaction.";
    throw new PaperTicketError("send_failed", hint);
  }

  input.onStep?.("confirming");
  const polls = input.maxPolls ?? 30;
  for (let i = 0; i < polls; i++) {
    const { value } = await rpc.getSignatureStatuses([signature]);
    const status = value[0];
    if (status?.err) throw new PaperTicketError("tx_failed", "The devnet transaction failed.");
    if (status && (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized")) {
      return { signature, memo, cluster: PAPER_TICKET_CLUSTER, explorer: explorerTxUrl(signature), confirmation: status.confirmationStatus };
    }
    await sleep(input.pollMs ?? 1_000);
  }
  throw new PaperTicketError("not_confirmed", `Sent, but not confirmed yet. Check it later: ${explorerTxUrl(signature)}`);
}

// ---------------------------------------------------------------------------------------------------------------
// Reading a paper ticket back
// ---------------------------------------------------------------------------------------------------------------

export type ReadResult =
  | { status: "not_found"; signature: string }
  | { status: "failed"; signature: string; slot: number; blockTime: number | null }
  | { status: "no_memo"; signature: string; slot: number; blockTime: number | null; memos: string[] }
  | { status: "ok"; signature: string; slot: number; blockTime: number | null; memo: string; sha256: string; signers: string[]; explorer: string };

function memosOf(tx: ParsedTransactionWithMeta): string[] {
  const out: string[] = [];
  for (const ix of tx.transaction.message.instructions) {
    const program = ix.programId.toBase58();
    if (program !== MEMO_PROGRAM_ID && program !== MEMO_V1_PROGRAM_ID) continue;
    if ("parsed" in ix && typeof ix.parsed === "string") out.push(ix.parsed);
  }
  return out;
}

/** Reads a transaction on devnet (after the devnet check) and extracts the Weekend Gap memo. */
export async function readPaperTicket(rpc: DevnetRpc, signature: string): Promise<ReadResult> {
  const sig = signature.trim();
  if (!isSignature(sig)) throw new PaperTicketError("bad_signature", "That is not a transaction signature (base58, 64 bytes).");
  await assertDevnet(rpc);
  let tx: ParsedTransactionWithMeta | null;
  try {
    tx = await rpc.getParsedTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
  } catch {
    throw new PaperTicketError("rpc_unreachable", "Solana devnet did not answer. Try again in a minute.");
  }
  if (!tx) return { status: "not_found", signature: sig };
  const blockTime = tx.blockTime ?? null;
  if (tx.meta?.err) return { status: "failed", signature: sig, slot: tx.slot, blockTime };
  const memos = memosOf(tx);
  const ours = memos.map((m) => ({ memo: m, sha256: parseMemo(m) })).filter((m): m is { memo: string; sha256: string } => m.sha256 !== null);
  if (ours.length !== 1) return { status: "no_memo", signature: sig, slot: tx.slot, blockTime, memos };
  const signers = tx.transaction.message.accountKeys.filter((k) => k.signer).map((k) => k.pubkey.toBase58());
  return { status: "ok", signature: sig, slot: tx.slot, blockTime, memo: ours[0].memo, sha256: ours[0].sha256, signers, explorer: explorerTxUrl(sig) };
}

// ---------------------------------------------------------------------------------------------------------------
// Exported ticket file and the check
// ---------------------------------------------------------------------------------------------------------------

/** Largest exported ticket file accepted (characters). */
export const MAX_EXPORT_CHARS = 2_000_000;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Parses an exported ticket (`ticketExport`): only the shape needed to hash and settle it. Throws with a short reason. */
export function parseTicketExport(text: string): TicketExport {
  if (text.length > MAX_EXPORT_CHARS) throw new Error("The file is too large to be an exported ticket.");
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("The file is not JSON.");
  }
  if (!isObj(data) || !isObj(data.ticket)) throw new Error("No ticket in the file.");
  const t = data.ticket;
  if (t.schema !== TICKET_SCHEMA) throw new Error(`Unknown ticket schema (expected ${TICKET_SCHEMA}).`);
  if (typeof t.ticker !== "string" || (t.side !== "buy_weekend" && t.side !== "sell_weekend") || typeof t.size_usd !== "number" || !isObj(t.cost)) {
    throw new Error("The ticket is missing its ticker, side, size or cost.");
  }
  if (typeof data.ticket_sha256 !== "string" || !HEX64.test(data.ticket_sha256)) throw new Error("The file has no ticket_sha256.");
  return data as unknown as TicketExport;
}

export interface PaperTicketCheck {
  /** sha256 of the canonical ticket, recomputed here. */
  digest: string;
  /** The file's own `ticket_sha256` equals the recomputed hash (the ticket was not edited after export). */
  file_hash_ok: boolean;
  /** The devnet memo commits to this ticket. */
  memo_ok: boolean;
  /** Monday open of the ticket's weekend (UTC ISO), null without a weekend. */
  monday_open: string | null;
  /** The memo's block time is before that Monday open; null when either is unknown. */
  committed_before_open: boolean | null;
}

/** Recomputes the ticket hash and compares it with the file and with the memo read on devnet. */
export async function checkPaperTicket(read: Extract<ReadResult, { status: "ok" }>, exported: TicketExport, mondayOpen: Date | null): Promise<PaperTicketCheck> {
  const digest = await ticketDigest(exported.ticket as Ticket);
  return {
    digest,
    file_hash_ok: digest === exported.ticket_sha256,
    memo_ok: digest === read.sha256,
    monday_open: mondayOpen ? mondayOpen.toISOString() : null,
    committed_before_open: mondayOpen && read.blockTime !== null ? read.blockTime * 1000 < mondayOpen.getTime() : null,
  };
}
