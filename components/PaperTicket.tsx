"use client";

// Paper ticket on Solana devnet (C2), under the weekend ticket. Two parts:
//   1. Commit: the connected wallet signs one devnet transaction whose only instruction is the memo
//      `weekend-gap:v1:<ticket sha256>`; the app sends it to devnet itself and links it on the devnet explorer.
//   2. Check: given a transaction signature and an exported ticket (the file, or the ticket on screen), read the
//      transaction on devnet, check that its memo is the hash of that ticket and settle it with the Monday open.
// Devnet only (lib/solana/paperTicket.ts): no real funds, nothing traded. The rest of the app never signs anything.
import { ConnectionProvider, WalletProvider as AdapterWalletProvider, useWallet } from "@solana/wallet-adapter-react";
import { WalletReadyState, type WalletName } from "@solana/wallet-adapter-base";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";

import {
  DEVNET_RPC_URL,
  FAUCET_URL,
  LAMPORTS_PER_SOL,
  SIGNATURE_FEE_LAMPORTS,
  PaperTicketError,
  assertDevnet,
  checkPaperTicket,
  devnetConnection,
  memoText,
  parseTicketExport,
  readPaperTicket,
  submitPaperTicket,
  type PaperTicketCheck,
  type ReadResult,
  type SubmitResult,
  type SubmitStep,
} from "@/lib/solana/paperTicket";
import { weekendFor } from "@/lib/gap/calendar";
import { settleTicket, ticketExport, type DevnetMemoRef, type Settlement, type Ticket, type TicketExport, type TicketWeekend, type TypicalCosts } from "@/lib/ticket/ticket";
import { formatSignedUsd } from "@/lib/ui/cost";
import { formatPct, formatUtcAndEt, shortHash } from "@/lib/ui/format";

export type TxClusterStatus = { ok: true; cluster: "devnet" } | { ok: false; reason: string };

type Props = {
  ticker: string;
  observation: string;
  ticket: Ticket | null;
  /** sha256 of the ticket on screen (null while it is computed). */
  digest: string | null;
  weekends: readonly TicketWeekend[];
  typical: TypicalCosts | null;
  cluster: TxClusterStatus;
  /** The memo of the ticket on screen, once confirmed on devnet (null when the ticket changes). */
  onCommitted: (ref: DevnetMemoRef | null) => void;
};

const STEP_LABEL: Record<SubmitStep, string> = {
  checking_cluster: "Checking that the RPC is Solana devnet…",
  signing: "Waiting for your wallet to sign…",
  sending: "Sending to devnet…",
  confirming: "Waiting for devnet to confirm…",
};

const errorText = (e: unknown) => (e instanceof PaperTicketError || e instanceof Error ? e.message : "Something went wrong.");

// Connection errors are shown next to the button; without this the adapter logs them to the console.
function ignoreAdapterError(): void {}

/** Wallet context for the devnet memo only: its connection is devnet, so wallets that infer a cluster see devnet. */
function DevnetWalletProvider({ children }: { children: ReactNode }) {
  return (
    <ConnectionProvider endpoint={DEVNET_RPC_URL}>
      <AdapterWalletProvider wallets={[]} autoConnect={false} onError={ignoreAdapterError}>
        {children}
      </AdapterWalletProvider>
    </ConnectionProvider>
  );
}

export function PaperTicket(props: Props) {
  return (
    <DevnetWalletProvider>
      <PaperTicketInner {...props} />
    </DevnetWalletProvider>
  );
}

function PaperTicketInner({ ticker, observation, ticket, digest, weekends, typical, cluster, onCommitted }: Props) {
  const rpc = useMemo(() => devnetConnection(), []);
  const { publicKey, signTransaction, connected } = useWallet();
  const [step, setStep] = useState<SubmitStep | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [committed, setCommitted] = useState<(SubmitResult & { digest: string }) | null>(null);
  const [balance, setBalance] = useState<number | null>(null);
  const [checkSig, setCheckSig] = useState("");

  const address = publicKey?.toBase58() ?? null;
  const current = committed && digest && committed.digest === digest ? committed : null;

  useEffect(() => {
    onCommitted(current ? { cluster: "devnet", signature: current.signature, memo: current.memo, explorer: current.explorer } : null);
  }, [current, onCommitted]);

  // Devnet balance of the connected wallet, to say when the fee cannot be paid (read after the devnet check).
  useEffect(() => {
    let live = true;
    if (!publicKey || !cluster.ok) return;
    assertDevnet(rpc)
      .then(() => rpc.getBalance(publicKey, "confirmed"))
      .then((b) => live && setBalance(b))
      .catch(() => live && setBalance(null));
    return () => {
      live = false;
      setBalance(null);
    };
  }, [publicKey, rpc, cluster.ok, committed]);

  async function commit() {
    if (!publicKey || !signTransaction || !digest) return;
    setError(null);
    try {
      const res = await submitPaperTicket({ rpc, payer: publicKey, sha256: digest, signTransaction, onStep: setStep });
      setCommitted({ ...res, digest });
      setCheckSig(res.signature);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setStep(null);
    }
  }

  const memo = digest ? memoText(digest) : null;
  const lowBalance = balance !== null && balance < SIGNATURE_FEE_LAMPORTS;

  return (
    <div data-testid="paper-ticket" className="space-y-3 rounded-md border border-border bg-background/60 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold">5. Commit the ticket on Solana devnet (optional)</h3>
        <span data-testid="paper-ticket-badge" className="rounded border border-warn/50 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider text-warn">
          devnet · no value
        </span>
      </div>
      <p className="max-w-3xl text-xs text-muted">
        Your wallet signs one transaction on Solana <strong className="text-foreground">devnet</strong> whose only content is a memo with the ticket&apos;s sha256. It moves no
        tokens; the fee is paid in devnet SOL, which has no value (free at{" "}
        <a href={FAUCET_URL} target="_blank" rel="noopener noreferrer" className="underline">
          faucet.solana.com
        </a>
        ). Anyone can read it back, check it against the exported ticket and settle it. Switch your wallet to devnet first (Phantom: Settings → Developer settings →
        Testnet mode; Solflare and Backpack: network → Devnet). Nothing is ever signed on mainnet.
      </p>
      <p data-testid="paper-ticket-separate-wallet" role="note" className="max-w-3xl rounded border border-warn/40 bg-warn/5 px-2 py-1 text-xs text-warn">
        Use a separate wallet for devnet: a memo on a public ledger links that wallet address to this ticket. Do not use the wallet that holds your real funds.
      </p>

      {!cluster.ok ? (
        <p role="alert" data-testid="paper-ticket-disabled" className="text-xs text-danger">
          Paper ticket disabled: {cluster.reason}
        </p>
      ) : !ticket ? null : (
        <>
          <p className="text-[11px] text-muted">
            Memo:{" "}
            <code data-testid="paper-ticket-memo" className="break-all font-mono text-foreground/90">
              {memo ?? "…"}
            </code>
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <DevnetConnect />
            {connected && address ? (
              <button
                type="button"
                data-testid="paper-ticket-sign"
                onClick={() => void commit()}
                disabled={!digest || step !== null || !signTransaction}
                className="rounded-md bg-accent px-3 py-1.5 text-sm font-semibold text-background shadow-sm hover:bg-accent/85 disabled:opacity-60"
              >
                {step ? "Signing on devnet…" : "Sign the memo on devnet"}
              </button>
            ) : null}
            {connected && address ? (
              <span data-testid="paper-ticket-balance" className="text-[11px] text-muted">
                devnet balance: {balance === null ? "…" : `${(balance / LAMPORTS_PER_SOL).toFixed(4)} SOL (devnet, no value)`}
              </span>
            ) : null}
          </div>
          {connected && !signTransaction ? <p className="text-xs text-warn">This wallet cannot sign a transaction without sending it itself. Use Phantom, Solflare or Backpack.</p> : null}
          {lowBalance ? (
            <p className="text-xs text-warn">
              This wallet has no devnet SOL for the fee. Get some (free, no value) at{" "}
              <a href={FAUCET_URL} target="_blank" rel="noopener noreferrer" className="underline">
                faucet.solana.com
              </a>
              .
            </p>
          ) : null}
          {step ? (
            <p role="status" data-testid="paper-ticket-step" className="text-xs text-muted">
              {STEP_LABEL[step]}
            </p>
          ) : null}
          {error ? (
            <p role="alert" data-testid="paper-ticket-error" className="text-xs text-danger">
              {error}
            </p>
          ) : null}
          {committed ? (
            <div data-testid="paper-ticket-committed" className="space-y-1 rounded border border-live/40 bg-live/5 px-3 py-2 text-xs">
              <p>
                Committed on devnet ({committed.confirmation}): transaction{" "}
                <a data-testid="paper-ticket-explorer" href={committed.explorer} target="_blank" rel="noopener noreferrer" className="font-mono text-accent underline">
                  {shortHash(committed.signature, 8, 8)}
                </a>{" "}
                on the Solana explorer (devnet).
              </p>
              {current ? (
                <p className="text-muted">The exported JSON now includes this signature. Reveal Monday when you are ready, or check it below.</p>
              ) : (
                <p className="text-warn">The ticket changed since it was signed: that memo commits to the previous ticket, not to this one.</p>
              )}
            </div>
          ) : null}
          <p className="text-[11px] text-muted">
            On a recorded weekend Monday&apos;s open is already in the data: the memo proves what the ticket said and when it was signed, not that it was placed before
            Monday.
          </p>
        </>
      )}

      {cluster.ok ? (
        <CheckPanel
          key={checkSig}
          initialSignature={checkSig}
          rpc={rpc}
          ticker={ticker}
          observation={observation}
          ticket={ticket}
          weekends={weekends}
          typical={typical}
        />
      ) : null}
    </div>
  );
}

function DevnetConnect() {
  const { wallets, wallet, publicKey, connected, connecting, select, connect, disconnect } = useWallet();
  const [open, setOpen] = useState(false);
  const pending = useRef<WalletName | null>(null);
  const [error, setError] = useState<string | null>(null);
  const available = wallets.filter((w) => w.readyState === WalletReadyState.Installed || w.readyState === WalletReadyState.Loadable);

  const startConnect = useCallback(() => {
    connect().catch(() => setError("The wallet did not connect (request rejected or wallet locked)."));
  }, [connect]);

  useEffect(() => {
    if (!pending.current || !wallet || wallet.adapter.name !== pending.current || connected || connecting) return;
    pending.current = null;
    startConnect();
  }, [wallet, connected, connecting, startConnect]);

  const address = publicKey?.toBase58() ?? null;
  if (connected && address) {
    return (
      <span data-testid="paper-ticket-wallet" className="flex items-center gap-2 rounded-md border border-border px-2 py-1 text-xs">
        <span className="h-2 w-2 rounded-full bg-live" aria-hidden />
        <span className="font-mono">
          {wallet?.adapter.name}: {shortHash(address, 4, 4)}
        </span>
        <button type="button" onClick={() => void disconnect().catch(() => undefined)} className="text-muted underline hover:text-foreground">
          Disconnect
        </button>
      </span>
    );
  }
  return (
    <div className="relative flex flex-col gap-1">
      <button
        type="button"
        data-testid="paper-ticket-connect"
        onClick={() => {
          setError(null);
          setOpen((o) => !o);
        }}
        disabled={connecting}
        aria-expanded={open}
        className="rounded-md border border-border px-3 py-1.5 text-sm text-foreground hover:border-accent/60 hover:text-accent disabled:opacity-60"
      >
        {connecting ? "Connecting…" : "Connect a wallet (devnet)"}
      </button>
      {open ? (
        <div role="menu" className="z-20 rounded-md border border-border bg-surface p-2 text-sm shadow-xl shadow-black/40 md:absolute md:top-full md:mt-1 md:w-72">
          {available.length === 0 ? (
            <p className="p-2 text-xs text-muted">No Solana wallet found in this browser. The check below works without one.</p>
          ) : (
            <ul className="flex flex-col">
              {available.map((w) => (
                <li key={w.adapter.name}>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setOpen(false);
                      if (wallet?.adapter.name === w.adapter.name) startConnect();
                      else {
                        pending.current = w.adapter.name;
                        select(w.adapter.name);
                      }
                    }}
                    className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-foreground/5"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element -- wallet icons are data URIs from the wallet */}
                    <img src={w.adapter.icon} alt="" width={18} height={18} className="h-[18px] w-[18px]" />
                    {w.adapter.name}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p className="border-t border-border p-2 text-[11px] text-muted">Devnet only: one memo, no tokens moved.</p>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

type CheckResult = { read: ReadResult; exported: TicketExport | null; check: PaperTicketCheck | null; settlement: Settlement | null; settleNote: string | null };

function CheckPanel({
  initialSignature,
  rpc,
  ticker,
  observation,
  ticket,
  weekends,
  typical,
}: {
  initialSignature: string;
  rpc: ReturnType<typeof devnetConnection>;
  ticker: string;
  observation: string;
  ticket: Ticket | null;
  weekends: readonly TicketWeekend[];
  typical: TypicalCosts | null;
}) {
  const [sig, setSig] = useState(initialSignature);
  const [file, setFile] = useState<{ name: string; data: TicketExport } | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CheckResult | null>(null);
  const sigId = useId();
  const fileId = useId();

  async function onFile(f: File | undefined) {
    setFileError(null);
    setFile(null);
    if (!f) return;
    try {
      setFile({ name: f.name, data: parseTicketExport(await f.text()) });
    } catch (e) {
      setFileError(errorText(e));
    }
  }

  async function run() {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const read = await readPaperTicket(rpc, sig);
      const exported = file ? file.data : ticket ? await ticketExport(ticket, null, []) : null;
      if (read.status !== "ok" || !exported) {
        setResult({ read, exported, check: null, settlement: null, settleNote: null });
        return;
      }
      const t = exported.ticket;
      let open: Date | null = null;
      try {
        open = t.weekend_id ? weekendFor(t.weekend_id).tOpen : null;
      } catch {
        open = null;
      }
      const check = await checkPaperTicket(read, exported, open);
      let settlement: Settlement | null = null;
      let settleNote: string | null = null;
      if (!check.memo_ok || !check.file_hash_ok) settleNote = "Not settled: the memo does not commit to this ticket.";
      else if (t.ticker !== ticker || t.observation !== observation) {
        const q = new URLSearchParams();
        if (t.weekend_id) q.set("weekend", t.weekend_id);
        if (t.observation !== "sun19") q.set("obs", t.observation);
        settleNote = `This ticket is for ${t.ticker} with the weekend price at ${t.observation}: open /t/${t.ticker}?${q.toString()} to settle it.`;
      } else {
        settlement = settleTicket(t, weekends, typical);
        if (!settlement) settleNote = "The ticket's weekend is not in the recorded data.";
      }
      setResult({ read, exported, check, settlement, settleNote });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const yes = (ok: boolean | null, y: string, n: string) => (ok === null ? <span className="text-muted">unknown</span> : ok ? <span className="text-up">{y}</span> : <span className="text-danger">{n}</span>);

  return (
    <div data-testid="paper-ticket-check" className="space-y-2 border-t border-border/60 pt-3">
      <h4 className="text-xs font-semibold">Check a devnet ticket</h4>
      <div className="grid gap-2 md:grid-cols-[1fr_auto]">
        <div className="flex flex-col gap-1">
          <label htmlFor={sigId} className="text-[11px] text-muted">
            Devnet transaction signature
          </label>
          <input
            id={sigId}
            data-testid="paper-ticket-check-sig"
            value={sig}
            onChange={(e) => setSig(e.target.value.trim())}
            spellCheck={false}
            autoComplete="off"
            placeholder="base58 signature"
            className="min-w-0 rounded-md border border-border bg-surface px-2 py-1.5 font-mono text-xs"
          />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={fileId} className="text-[11px] text-muted">
            Exported ticket JSON (optional: else the ticket on screen)
          </label>
          <input id={fileId} data-testid="paper-ticket-check-file" type="file" accept="application/json,.json" onChange={(e) => void onFile(e.target.files?.[0])} className="text-xs" />
        </div>
      </div>
      {fileError ? (
        <p role="alert" className="text-xs text-danger">
          {fileError}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          data-testid="paper-ticket-check-run"
          onClick={() => void run()}
          disabled={busy || sig.length === 0}
          className="rounded-md border border-border px-3 py-1.5 text-sm hover:border-accent/60 hover:text-accent disabled:opacity-60"
        >
          {busy ? "Reading devnet…" : "Check on devnet"}
        </button>
        <span className="text-[11px] text-muted">{file ? `ticket file: ${file.name}` : "ticket: the one on screen"}</span>
      </div>
      {error ? (
        <p role="alert" data-testid="paper-ticket-check-error" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
      {result ? (
        <div data-testid="paper-ticket-check-result" className="space-y-1 text-xs">
          {result.read.status === "not_found" ? <p className="text-warn">No such transaction on devnet (yet). A just-sent one can take a few seconds.</p> : null}
          {result.read.status === "failed" ? <p className="text-danger">That devnet transaction failed: it commits to nothing.</p> : null}
          {result.read.status === "no_memo" ? <p className="text-danger">That devnet transaction has no Weekend Gap memo.</p> : null}
          {result.read.status === "ok" ? (
            <>
              <p>
                Found on devnet, slot <span className="tabular font-mono">{result.read.slot}</span>
                {result.read.blockTime !== null ? <>, signed {formatUtcAndEt(result.read.blockTime * 1000)}</> : null} by{" "}
                <span className="font-mono">{result.read.signers.map((s) => shortHash(s, 4, 4)).join(", ")}</span> ·{" "}
                <a href={result.read.explorer} target="_blank" rel="noopener noreferrer" className="text-accent underline">
                  explorer (devnet)
                </a>
              </p>
              <p className="break-all">
                Memo: <code className="font-mono">{result.read.memo}</code>
              </p>
              {result.check ? (
                <ul className="space-y-0.5">
                  <li data-testid="paper-ticket-check-file-hash">Ticket hash recomputed ({shortHash(result.check.digest, 10, 6)}) equals the file&apos;s ticket_sha256: {yes(result.check.file_hash_ok, "yes", "no, the ticket was edited")}</li>
                  <li data-testid="paper-ticket-check-memo">Memo commits to this ticket: {yes(result.check.memo_ok, "yes", "no")}</li>
                  <li data-testid="paper-ticket-check-timing">
                    Signed before the Monday open
                    {result.check.monday_open ? ` (${formatUtcAndEt(result.check.monday_open)})` : ""}: {yes(result.check.committed_before_open, "yes", "no, after it")}
                  </li>
                </ul>
              ) : (
                <p className="text-muted">No ticket to compare with: load the exported JSON.</p>
              )}
            </>
          ) : null}
          {result.settlement ? (
            <p data-testid="paper-ticket-check-settlement">
              Settled with Monday&apos;s open ({result.settlement.o_mon === null ? "n/a" : `$${result.settlement.o_mon.toFixed(2)}`}): before costs{" "}
              <span className="tabular font-mono">
                {formatSignedUsd(result.settlement.gross_usd, { signed: true })} ({result.settlement.gross === null ? "—" : formatPct(result.settlement.gross, { digits: 2, signed: true })})
              </span>
              , after observed costs{" "}
              <span className="tabular font-mono">
                {result.settlement.net_usd === null ? "not enough trades" : `${formatSignedUsd(result.settlement.net_usd, { signed: true })} (${formatPct(result.settlement.net ?? 0, { digits: 2, signed: true })})`}
              </span>
              . Paper result: nothing was traded.
            </p>
          ) : null}
          {result.settleNote ? <p className="text-muted">{result.settleNote}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
