// Paper ticket on devnet (C2), end to end without network: a Wallet Standard test wallet is injected in the page and
// signs with the test keypair of `.keys/` (tests/keys.ts) from Node; the devnet RPC is answered by a fake that keeps
// the transactions it receives. Checks: devnet-only wording, the memo is the ticket's sha256, the sent transaction holds
// only that memo, the explorer link is devnet's, the check view reads it back and settles it, the exported file carries
// the signature, an edited file is caught, and a node that answers with mainnet's genesis hash is refused.
import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { Transaction } from "@solana/web3.js";

import { testKeypair } from "../keys";
import { NEEDS_RECORDING, RECORDED } from "./recording";

test.skip(!RECORDED, NEEDS_RECORDING);


const DEVNET = /^https:\/\/api\.devnet\.solana\.com\/?/;
const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const MAINNET_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const MEMO = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
const BLOCKHASH = "GHtXQBsoZHVnNFa9YevAzFr17DJjgHXk3ycTKD5xD3Zi";
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "POST, OPTIONS" };

function base58(bytes: Uint8Array): string {
  const A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = BigInt("0x" + (Buffer.from(bytes).toString("hex") || "0"));
  const B58 = BigInt(58);
  let out = "";
  while (n > BigInt(0)) {
    out = A[Number(n % B58)] + out;
    n /= B58;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    out = "1" + out;
  }
  return out;
}

type Sent = { sig: string; tx: Transaction };

/** Fake devnet RPC (JSON-RPC over HTTP). Returns what it received. */
async function fakeDevnet(page: Page, genesis = DEVNET_GENESIS) {
  const sent: Sent[] = [];
  const methods: string[] = [];
  await page.route(DEVNET, async (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
    const body = req.postDataJSON() as { id: string | number; method: string; params: unknown[] };
    methods.push(body.method);
    const ok = (result: unknown) => route.fulfill({ status: 200, headers: { ...CORS, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: body.id, result }) });
    const ctx = { context: { slot: 400_000_000 } };
    switch (body.method) {
      case "getGenesisHash":
        return ok(genesis);
      case "getLatestBlockhash":
        return ok({ ...ctx, value: { blockhash: BLOCKHASH, lastValidBlockHeight: 380_000_000 } });
      case "getBalance":
        return ok({ ...ctx, value: 2_000_000_000 });
      case "sendTransaction": {
        const tx = Transaction.from(Buffer.from(body.params[0] as string, "base64"));
        const sig = base58(tx.signatures[0].signature!);
        sent.push({ sig, tx });
        return ok(sig);
      }
      case "getSignatureStatuses":
        return ok({ ...ctx, value: [{ slot: 400_000_000, confirmations: 1, err: null, confirmationStatus: "confirmed" }] });
      case "getTransaction": {
        // getParsedTransaction = getTransaction with encoding jsonParsed.
        if ((body.params[1] as { encoding?: string })?.encoding !== "jsonParsed") return ok(null);
        const hit = sent.find((s) => s.sig === body.params[0]);
        if (!hit) return ok(null);
        const ix = hit.tx.instructions[0];
        return ok({
          slot: 400_000_001,
          blockTime: Math.floor(Date.UTC(2026, 11, 4, 12) / 1000),
          version: "legacy",
          meta: { err: null, fee: 5000, preBalances: [2_000_000_000, 1], postBalances: [1_999_995_000, 1], innerInstructions: [], logMessages: [], status: { Ok: null } },
          transaction: {
            signatures: [hit.sig],
            message: {
              accountKeys: [
                { pubkey: hit.tx.feePayer!.toBase58(), signer: true, writable: true, source: "transaction" },
                { pubkey: MEMO, signer: false, writable: false, source: "transaction" },
              ],
              instructions: [{ program: "spl-memo", programId: MEMO, parsed: Buffer.from(ix.data).toString("utf8"), stackHeight: null }],
              recentBlockhash: hit.tx.recentBlockhash,
            },
          },
        });
      }
      default:
        return route.fulfill({ status: 200, headers: { ...CORS, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "not in the fake" } }) });
    }
  });
  return { sent, methods };
}

/** Registers a Wallet Standard test wallet whose signTransaction is done in Node with the test keypair. */
async function injectTestWallet(page: Page) {
  const kp = testKeypair();
  await page.exposeFunction("__paperTicketSign", (b64: string) => {
    const tx = Transaction.from(Buffer.from(b64, "base64"));
    tx.partialSign(kp);
    return tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
  });
  await page.addInitScript(
    ({ address, publicKey }) => {
      const pk = new Uint8Array(publicKey);
      const toB64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
      const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
      const listeners: Record<string, ((p: unknown) => void)[]> = { change: [] };
      const account = { address, publicKey: pk, chains: ["solana:devnet"], features: ["solana:signTransaction"], label: "test" };
      let accounts: (typeof account)[] = [];
      const sign = (window as unknown as { __paperTicketSign: (b: string) => Promise<string> }).__paperTicketSign;
      const wallet = {
        version: "1.0.0",
        name: "Devnet Test Wallet",
        icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4=",
        chains: ["solana:devnet"],
        get accounts() {
          return accounts;
        },
        features: {
          "standard:connect": {
            version: "1.0.0",
            connect: async () => {
              accounts = [account];
              listeners.change.forEach((l) => l({ accounts }));
              return { accounts };
            },
          },
          "standard:disconnect": {
            version: "1.0.0",
            disconnect: async () => {
              accounts = [];
              listeners.change.forEach((l) => l({ accounts }));
            },
          },
          "standard:events": {
            version: "1.0.0",
            on: (event: string, l: (p: unknown) => void) => {
              (listeners[event] ??= []).push(l);
              return () => (listeners[event] = listeners[event].filter((x) => x !== l));
            },
          },
          "solana:signTransaction": {
            version: "1.0.0",
            supportedTransactionVersions: ["legacy", 0],
            signTransaction: async (...inputs: { transaction: Uint8Array }[]) =>
              Promise.all(inputs.map(async ({ transaction }) => ({ signedTransaction: fromB64(await sign(toB64(transaction))) }))),
          },
        },
      };
      const callback = ({ register }: { register: (w: unknown) => void }) => register(wallet);
      window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: callback }));
      window.addEventListener("wallet-standard:app-ready", (e) => callback((e as CustomEvent).detail));
    },
    { address: kp.publicKey.toBase58(), publicKey: [...kp.publicKey.toBytes()] },
  );
  return kp;
}

test("paper ticket: nothing reaches devnet until asked; sign the memo on devnet, explorer link, check and settle, export carries the signature", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  const kp = await injectTestWallet(page);
  const devnet = await fakeDevnet(page);

  await page.goto("/t/NVDAx");
  const box = page.getByTestId("paper-ticket");
  await expect(box).toBeVisible();
  await expect(page.getByTestId("paper-ticket-badge")).toHaveText(/devnet · no value/i);
  await expect(box).toContainText("devnet SOL, which has no value");
  await expect(box).toContainText("Nothing is ever signed on mainnet");
  expect(devnet.methods).toEqual([]); // loading the page sends nothing to devnet

  // The memo is the ticket's sha256 with the prefix.
  await expect(page.getByTestId("ticket-digest")).not.toHaveText("…");
  const digest = await page.getByTestId("ticket-digest").getAttribute("title");
  expect(digest).toMatch(/^[0-9a-f]{64}$/);
  await expect(page.getByTestId("paper-ticket-memo")).toHaveText(`weekend-gap:v1:${digest}`);

  await page.getByTestId("paper-ticket-connect").click();
  await page.getByRole("menuitem", { name: "Devnet Test Wallet" }).click();
  await expect(page.getByTestId("paper-ticket-wallet")).toBeVisible();
  await expect(page.getByTestId("paper-ticket-balance")).toContainText("2.0000 SOL (devnet, no value)");
  await page.getByTestId("paper-ticket-sign").click();
  await expect(page.getByTestId("paper-ticket-committed")).toBeVisible();

  // What reached devnet: one transaction, the memo only, signed by the test keypair, after the genesis check.
  expect(devnet.methods.indexOf("getGenesisHash")).toBeLessThan(devnet.methods.indexOf("getLatestBlockhash"));
  expect(devnet.sent).toHaveLength(1);
  const { tx, sig } = devnet.sent[0];
  expect(tx.instructions).toHaveLength(1);
  expect(tx.instructions[0].programId.toBase58()).toBe(MEMO);
  expect(Buffer.from(tx.instructions[0].data).toString("utf8")).toBe(`weekend-gap:v1:${digest}`);
  expect(tx.feePayer?.equals(kp.publicKey)).toBe(true);
  expect(tx.verifySignatures()).toBe(true);
  await expect(page.getByTestId("paper-ticket-explorer")).toHaveAttribute("href", `https://explorer.solana.com/tx/${sig}?cluster=devnet`);

  // Check: the signature is prefilled; the ticket on screen matches the memo and is settled.
  await expect(page.getByTestId("paper-ticket-check-sig")).toHaveValue(sig);
  await page.getByTestId("paper-ticket-check-run").click();
  await expect(page.getByTestId("paper-ticket-check-memo")).toContainText("Memo commits to this ticket: yes");
  await expect(page.getByTestId("paper-ticket-check-timing")).toContainText(/Signed before the Monday open .*: no, after it/);
  await expect(page.getByTestId("paper-ticket-check-settlement")).toContainText("before costs");

  // Export: the file carries the devnet signature; loading it back checks the same; an edited copy is caught.
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("ticket-export").click()]);
  const text = await readFile((await download.path())!, "utf8");
  const file = JSON.parse(text);
  expect(file.ticket_sha256).toBe(digest);
  expect(file.devnet_memo).toEqual({ cluster: "devnet", signature: sig, memo: `weekend-gap:v1:${digest}`, explorer: `https://explorer.solana.com/tx/${sig}?cluster=devnet` });

  await page.getByTestId("paper-ticket-check-file").setInputFiles({ name: "ticket.json", mimeType: "application/json", buffer: Buffer.from(text) });
  await page.getByTestId("paper-ticket-check-run").click();
  await expect(page.getByTestId("paper-ticket-check-file-hash")).toContainText(": yes");
  await expect(page.getByTestId("paper-ticket-check-memo")).toContainText(": yes");

  const edited = JSON.stringify({ ...file, ticket: { ...file.ticket, size_usd: file.ticket.size_usd * 10 } });
  await page.getByTestId("paper-ticket-check-file").setInputFiles({ name: "edited.json", mimeType: "application/json", buffer: Buffer.from(edited) });
  await page.getByTestId("paper-ticket-check-run").click();
  await expect(page.getByTestId("paper-ticket-check-file-hash")).toContainText("no, the ticket was edited");
  await expect(page.getByTestId("paper-ticket-check-memo")).toContainText("Memo commits to this ticket: no");
  await expect(page.getByTestId("paper-ticket-check-settlement")).toHaveCount(0);

  // Changing the ticket: the old memo no longer commits to it, and the export drops it.
  await page.getByTestId("ticket-size").fill("750");
  await expect(page.getByTestId("paper-ticket-committed")).toContainText("The ticket changed since it was signed");
  expect(errors).toEqual([]);
});

test("paper ticket: an RPC that answers with mainnet's genesis hash is refused before anything is signed or sent", async ({ page }) => {
  await injectTestWallet(page);
  const rpc = await fakeDevnet(page, MAINNET_GENESIS);
  await page.goto("/t/SPYx");
  await expect(page.getByTestId("ticket-digest")).not.toHaveText("…"); // hydrated
  await page.getByTestId("paper-ticket-connect").click();
  await page.getByRole("menuitem", { name: "Devnet Test Wallet" }).click();
  await page.getByTestId("paper-ticket-sign").click();
  await expect(page.getByTestId("paper-ticket-error")).toContainText("not Solana devnet (it is mainnet-beta)");
  expect(rpc.methods).not.toContain("getLatestBlockhash");
  expect(rpc.methods).not.toContain("sendTransaction");
  expect(rpc.sent).toHaveLength(0);

  // Reading is refused the same way.
  await page.getByTestId("paper-ticket-check-sig").fill(base58(new Uint8Array(64).fill(7)));
  await page.getByTestId("paper-ticket-check-run").click();
  await expect(page.getByTestId("paper-ticket-check-error")).toContainText("not Solana devnet");
  expect(rpc.methods).not.toContain("getTransaction");
});
