/**
 * Solana wallet plumbing.
 *
 * The reference design this UI is ported from drove its wallet layer from an
 * EVM stack. Lethe is Solana, so the whole layer is replaced with
 * `@solana/wallet-adapter-react`. Phantom and Solflare are registered
 * explicitly; the adapter also picks up any wallet that announces itself
 * through the Wallet Standard, so most others appear without being named.
 *
 * The two adapters are imported from their own packages rather than from the
 * `-wallets` aggregate on purpose. That aggregate drags in Ledger, Trezor and a
 * React Native tree whose peer ranges do not resolve against React 18, and it
 * adds megabytes for wallets this demo will never see.
 *
 * `autoConnect` is deliberately on. Reconnecting an already-approved wallet
 * reveals nothing new — the account is public either way — and the alternative
 * is a judge clicking through a modal on every reload.
 */

import { useMemo, type ReactNode } from "react";
import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import { PhantomWalletAdapter } from "@solana/wallet-adapter-phantom";
import { SolflareWalletAdapter } from "@solana/wallet-adapter-solflare";
import { SOLANA_RPC_URL } from "../lib/network.js";
import "@solana/wallet-adapter-react-ui/styles.css";

export default function WalletProviders({ children }: { children: ReactNode }) {
  const wallets = useMemo(() => [new PhantomWalletAdapter(), new SolflareWalletAdapter()], []);

  return (
    <ConnectionProvider endpoint={SOLANA_RPC_URL}>
      <WalletProvider wallets={wallets} autoConnect>
        {/*
          The adapter's own modal is mounted as a fallback for mobile deep
          links. Our header uses the ported ConnectButton instead, so the only
          styles this pulls in are `.wallet-adapter-*`, which nothing else here
          uses.
        */}
        <WalletModalProvider>{children}</WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}
