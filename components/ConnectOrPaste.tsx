"use client";

// Wallet input of the exposure panel (A11): connect a Wallet Standard wallet (read-only: only the public key is
// used, nothing is signed) or paste a Solana address, validated locally with `isSolanaAddress` before any call.

import { useWallet } from "@solana/wallet-adapter-react";
import { WalletReadyState, type WalletName } from "@solana/wallet-adapter-base";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { isSolanaAddress } from "@/lib/solana/address";

type Props = {
  /** Called with a valid address (pasted or from the connected wallet). */
  onAddress: (address: string) => void;
  onExample: () => void;
  busy?: boolean;
  initialAddress?: string;
};

export function ConnectOrPaste({ onAddress, onExample, busy = false, initialAddress = "" }: Props) {
  const [value, setValue] = useState(initialAddress);
  const [error, setError] = useState<string | null>(null);
  const inputId = useId();
  const errorId = useId();

  function submit(e: FormEvent) {
    e.preventDefault();
    const address = value.trim();
    if (address.length === 0) {
      setError("Paste a Solana address first.");
      return;
    }
    if (!isSolanaAddress(address)) {
      setError("That is not a Solana address: expected 32–44 base58 characters (no 0, O, I or l).");
      return;
    }
    setError(null);
    onAddress(address);
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <button
          type="button"
          onClick={onExample}
          disabled={busy}
          data-testid="try-example"
          className="rounded-md bg-accent px-4 py-2.5 text-sm font-semibold text-background transition-colors hover:bg-accent/90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60"
        >
          Try the example portfolio
        </button>
        <span className="text-xs text-muted">7 xStocks, made-up amounts, real recorded prices and mint flags</span>
      </div>

      <div className="grid gap-3 md:grid-cols-[auto_1fr] md:items-start">
        <ConnectButton onAddress={onAddress} busy={busy} />
        <form onSubmit={submit} className="flex flex-col gap-1.5" noValidate>
          <label htmlFor={inputId} className="sr-only">
            Solana address
          </label>
          <div className="flex gap-2">
            <input
              id={inputId}
              data-testid="address-input"
              value={value}
              onChange={(e) => {
                setValue(e.target.value);
                if (error) setError(null);
              }}
              placeholder="…or paste any Solana address"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : undefined}
              className="min-w-0 flex-1 rounded-md border border-border bg-surface px-3 py-2 font-mono text-sm text-foreground placeholder:font-sans placeholder:text-muted focus:border-accent/70 focus:outline-none"
            />
            <button
              type="submit"
              data-testid="read-address"
              disabled={busy}
              className="shrink-0 rounded-md border border-border px-3 py-2 text-sm text-foreground transition-colors hover:border-accent/60 hover:text-accent disabled:opacity-60"
            >
              Read
            </button>
          </div>
          {error ? (
            <p id={errorId} role="alert" className="text-xs text-danger">
              {error}
            </p>
          ) : (
            <p className="text-xs text-muted">Read-only: we never ask for a signature.</p>
          )}
        </form>
      </div>
    </div>
  );
}

function ConnectButton({ onAddress, busy }: { onAddress: (address: string) => void; busy: boolean }) {
  const { wallets, wallet, publicKey, connected, connecting, select, connect, disconnect } = useWallet();
  const [open, setOpen] = useState(false);
  const pending = useRef<WalletName | null>(null);
  const [error, setError] = useState<string | null>(null);

  const available = wallets.filter((w) => w.readyState === WalletReadyState.Installed || w.readyState === WalletReadyState.Loadable);

  const startConnect = useCallback(() => {
    connect().catch(() => setError("The wallet did not connect (request rejected or wallet locked)."));
  }, [connect]);

  // After `select`, the adapter of the chosen wallet becomes `wallet`: connect once.
  useEffect(() => {
    if (!pending.current || !wallet || wallet.adapter.name !== pending.current || connected || connecting) return;
    pending.current = null;
    startConnect();
  }, [wallet, connected, connecting, startConnect]);

  const address = publicKey?.toBase58() ?? null;
  useEffect(() => {
    if (connected && address) onAddress(address);
  }, [connected, address, onAddress]);

  if (connected && address) {
    return (
      <div className="flex items-center gap-2 rounded-md border border-border bg-surface px-3 py-2 text-sm">
        <span className="h-2 w-2 rounded-full bg-live" aria-hidden />
        <span className="font-mono text-xs">
          {wallet?.adapter.name}: {address.slice(0, 4)}…{address.slice(-4)}
        </span>
        <button type="button" onClick={() => void disconnect().catch(() => undefined)} className="ml-auto text-xs text-muted underline hover:text-foreground">
          Disconnect
        </button>
      </div>
    );
  }

  return (
    <div className="relative flex flex-col gap-1.5">
      <button
        type="button"
        onClick={() => {
          setError(null);
          setOpen((o) => !o);
        }}
        disabled={busy || connecting}
        aria-expanded={open}
        data-testid="connect-wallet"
        className="rounded-md border border-border bg-surface px-4 py-2 text-sm font-medium text-foreground transition-colors hover:border-accent/60 hover:text-accent disabled:opacity-60"
      >
        {connecting ? "Connecting…" : "Connect wallet (read-only)"}
      </button>
      {open ? (
        <div role="menu" className="z-20 rounded-md border border-border bg-surface p-2 text-sm shadow-xl shadow-black/40 md:absolute md:top-full md:mt-1 md:w-72">
          {available.length === 0 ? (
            <p className="p-2 text-xs text-muted">
              No Solana wallet found in this browser. Install{" "}
              <a href="https://phantom.com" target="_blank" rel="noopener noreferrer" className="underline">
                Phantom
              </a>{" "}
              or{" "}
              <a href="https://solflare.com" target="_blank" rel="noopener noreferrer" className="underline">
                Solflare
              </a>
              , or paste an address.
            </p>
          ) : (
            <ul className="flex flex-col">
              {available.map((w) => (
                <li key={w.adapter.name}>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setOpen(false);
                      if (wallet?.adapter.name === w.adapter.name) {
                        startConnect();
                      } else {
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
          <p className="border-t border-border p-2 text-[11px] text-muted">Only your public address is read. No signature, no transaction.</p>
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
