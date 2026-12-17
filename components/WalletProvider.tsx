"use client";

// Solana wallet context for the exposure panel (A11, D11). No `@solana/wallet-adapter-wallets`: Phantom, Solflare,
// Backpack… are detected through the Wallet Standard. On /wallet the app only reads the public key: it never asks for a
// signature, a message signature or a transaction. (The optional devnet paper ticket of C2 has its own provider, fixed
// to devnet, in components/PaperTicket.tsx.)

import { ConnectionProvider, WalletProvider as AdapterWalletProvider } from "@solana/wallet-adapter-react";
import type { ReactNode } from "react";

// Only used by the adapter to infer the cluster (mobile wallet adapter). The app does not send RPC calls from the
// browser: positions are read by the server route `/api/wallet/<address>`.
const MAINNET_ENDPOINT = "https://api.mainnet-beta.solana.com";

// Connection errors (rejected, wallet locked) are shown by ConnectOrPaste; without this the adapter logs them.
function ignoreAdapterError(): void {}

export function WalletProvider({ children }: { children: ReactNode }) {
  return (
    <ConnectionProvider endpoint={MAINNET_ENDPOINT}>
      <AdapterWalletProvider wallets={[]} autoConnect={false} onError={ignoreAdapterError}>
        {children}
      </AdapterWalletProvider>
    </ConnectionProvider>
  );
}
