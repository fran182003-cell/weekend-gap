/**
 * Optional: the paper ticket against the REAL Solana devnet (`npm run test:devnet`; not part of `npm test`).
 * Signs with the throwaway test keypair of `.keys/` (tests/keys.ts), never a personal wallet. If the key has no devnet
 * SOL it asks the devnet RPC faucet for 0.01 devnet SOL (no value). Skips when devnet does not answer or the faucet refuses
 * (the RPC faucet is often rate-limited or closed: fund the printed test address at https://faucet.solana.com and run again).
 */
import { describe, expect, it } from "vitest";

import { SIZE_BUCKETS, type CostSummary } from "@/lib/gap/cost";
import { weekendFor } from "@/lib/gap/calendar";
import { LAMPORTS_PER_SOL, assertDevnet, checkPaperTicket, devnetConnection, readPaperTicket, resolveTxCluster, submitPaperTicket, type ReadResult } from "@/lib/solana/paperTicket";
import { buildTicket, ticketExport, type TicketLeg, type TicketWeekend } from "@/lib/ticket/ticket";
import { testKeypair } from "../keys";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MIN_LAMPORTS = 20_000;

const leg = (cost: number | null): TicketLeg => ({ cost, source: cost === null ? null : "this_weekend", weekends: null, trades: 40 });
const w: TicketWeekend = { id: "2026-11-21", usable: true, extreme: false, cFri: 100, pObs: 99, oMon: 101, m: -0.01, r: 101 / 99 - 1, entry: [leg(0.002), leg(null), leg(null), leg(null)], exit: [leg(0.003), leg(null), leg(null), leg(null)], maxTradeUsd: 3000 };
const summary = { bucket: "0-1k", n: 10, insufficient: 0, negative: 0, median_spread: 0.004, median_cost: 0.002, trades: 10 } as unknown as CostSummary;

describe("paper ticket on the real Solana devnet", () => {
  it("signs the memo with the test keypair, reads it back and checks it against the exported ticket", async (ctx) => {
    expect(resolveTxCluster(process.env.SOLANA_TX_CLUSTER)).toBe("devnet");
    const conn = devnetConnection(10_000);
    try {
      await assertDevnet(conn);
    } catch (e) {
      ctx.skip(`devnet not reachable: ${e instanceof Error ? e.message : e}`);
    }
    const kp = testKeypair();
    let balance = await conn.getBalance(kp.publicKey, "confirmed");
    if (balance < MIN_LAMPORTS) {
      let faucet = "";
      try {
        await conn.requestAirdrop(kp.publicKey, 0.01 * LAMPORTS_PER_SOL);
        for (let i = 0; i < 20 && balance < MIN_LAMPORTS; i++) {
          await sleep(1_500);
          balance = await conn.getBalance(kp.publicKey, "confirmed");
        }
      } catch (e) {
        // Rate-limited or closed RPC faucet (on 2026-12-04 devnet answered "The RPC faucet is closed on this cluster").
        faucet = e instanceof Error ? e.message : String(e);
      }
      if (balance < MIN_LAMPORTS) ctx.skip(`test key has no devnet SOL and the RPC faucet refused (${faucet.slice(0, 120)}): fund ${kp.publicKey.toBase58()} at https://faucet.solana.com (devnet, no value) and run again`);
    }

    const ticket = buildTicket({
      ticker: "TSLAx",
      side: "buy_weekend",
      sizeUsd: 500,
      weekends: [w],
      weekendId: w.id,
      typical: { weekend: SIZE_BUCKETS.map(() => summary), monday_open: SIZE_BUCKETS.map(() => summary) },
      observation: "sun19",
      snapshotDate: "2026-12-03",
    });
    const exported = await ticketExport(ticket, null, []);
    const res = await submitPaperTicket({
      rpc: conn,
      payer: kp.publicKey,
      sha256: exported.ticket_sha256,
      signTransaction: async (tx) => {
        tx.partialSign(kp);
        return tx;
      },
    });
    console.log(`devnet paper ticket: ${res.explorer}`);
    expect(res.memo).toBe(`weekend-gap:v1:${exported.ticket_sha256}`);

    let read: ReadResult = { status: "not_found", signature: res.signature };
    for (let i = 0; i < 15 && read.status === "not_found"; i++) {
      read = await readPaperTicket(conn, res.signature);
      if (read.status === "not_found") await sleep(1_000);
    }
    expect(read.status).toBe("ok");
    if (read.status !== "ok") return;
    expect(read.signers).toContain(kp.publicKey.toBase58());
    const check = await checkPaperTicket(read, exported, weekendFor(w.id).tOpen);
    expect(check).toMatchObject({ file_hash_ok: true, memo_ok: true, committed_before_open: false });
  });
});
