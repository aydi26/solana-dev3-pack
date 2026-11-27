/**
 * Solana wallet plumbing.
 *
 * The reference design this UI is ported from drove its wallet layer from an
 * EVM stack. Lethe is Solana, so the whole layer is replaced with
 * `@solana/wallet-adapter-react`. Phantom and Solflare are registered
 * explicitly; the adapter also picks up any wallet that announces itself
 * through the Wallet Standard, so most others appear without being named.
 *
 * The two browser adapters are imported from their own packages rather than
 * from the `-wallets` aggregate on purpose. That aggregate drags in Ledger,
 * Trezor and a React Native tree whose peer ranges do not resolve against
 * React 18, and it adds megabytes for wallets this demo will never see.
 *
 * `autoConnect` is deliberately on. Reconnecting an already-approved wallet
 * reveals nothing new — the account is public either way — and the alternative
 * is a judge clicking through a modal on every reload.
 *
 * ## Mobile
 *
 * On Android there is no browser extension, so an extension adapter cannot
 * connect at all. The route that does work is Mobile Wallet Adapter: the page
 * hands off to a wallet app installed on the device over an `intent://`
 * association. That is how a Seeker connects, and it is what the Solana Mobile
 * track means in practice.
 *
 * `WalletProvider` already constructs a `SolanaMobileWalletAdapter` for itself
 * when it sees an Android, non-WebView user agent — `@solana-mobile/wallet-adapter-mobile`
 * is a hard dependency of `@solana/wallet-adapter-react`, not an optional
 * extra. So MWA was never entirely absent. But its defaults are wrong for us
 * in two ways that matter, and both are invisible until a phone is in hand:
 *
 *   1. **The cluster is guessed from the RPC URL.** `getInferredClusterFromEndpoint`
 *      returns `mainnet-beta` for any endpoint whose URL does not contain the
 *      string "devnet". `.env.example` tells you not to demo on the public
 *      devnet endpoint because it is rate-limited, so the demo RPC will be a
 *      provider URL with no "devnet" in it — and the phone would be asked to
 *      authorise **mainnet** for an app running on devnet. Here the chain comes
 *      from `NETWORK`, which is the same value every other module reads.
 *   2. **The app identity is a bare URL.** The wallet's approval sheet shows
 *      whatever `appIdentity` says. Defaulted, that is `https://host` and
 *      nothing else. Someone being asked to authorise a privacy tool with
 *      their trading account should see its name and its mark.
 *
 * Registering it ourselves also means the adapter appears in
 * `useWallet().wallets` for the same reason as every other wallet, rather than
 * being injected by the provider — which is what `ConnectButton`'s picker
 * reads.
 *
 * iOS is not covered and cannot be: MWA is an Android association protocol and
 * the environment check is a literal `/android/i` test on the user agent. On an
 * iPhone the only path is a wallet's own in-app browser, where Phantom and
 * Solflare announce themselves through the Wallet Standard and the existing
 * adapters work. Nothing to add; it is a platform fact, and the runbook should
 * say Android rather than "mobile".
 */

import { useMemo, type ReactNode } from "react";
import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import { PhantomWalletAdapter } from "@solana/wallet-adapter-phantom";
import { SolflareWalletAdapter } from "@solana/wallet-adapter-solflare";
import {
  SolanaMobileWalletAdapter,
  createDefaultAddressSelector,
  createDefaultAuthorizationResultCache,
  createDefaultWalletNotFoundHandler,
} from "@solana-mobile/wallet-adapter-mobile";
import type { Adapter } from "@solana/wallet-adapter-base";
import { NETWORK, SOLANA_RPC_URL } from "../lib/network.js";
import letheMark from "../assets/lethe-mark.svg";
import "@solana/wallet-adapter-react-ui/styles.css";

/**
 * Whether Mobile Wallet Adapter can work here at all.
 *
 * Deliberately the same test `@solana/wallet-adapter-react` applies internally:
 * Android, and not inside a WebView. A wallet's in-app browser is a WebView and
 * already injects its own provider, so offering MWA there would be a second,
 * worse path to the same wallet.
 */
function mobileWalletAdapterIsUsable(): boolean {
  const userAgent = globalThis.navigator?.userAgent;
  if (!userAgent) return false;
  const isWebView =
    /(WebView|Version\/.+(Chrome)\/(\d+)\.(\d+)\.(\d+)\.(\d+)|; wv\).+(Chrome)\/(\d+)\.(\d+)\.(\d+)\.(\d+))/i.test(
      userAgent,
    );
  return /android/i.test(userAgent) && !isWebView;
}

export default function WalletProviders({ children }: { children: ReactNode }) {
  const wallets = useMemo((): Adapter[] => {
    const browserWallets: Adapter[] = [new PhantomWalletAdapter(), new SolflareWalletAdapter()];
    if (!mobileWalletAdapterIsUsable()) return browserWallets;

    const origin = globalThis.location
      ? `${globalThis.location.protocol}//${globalThis.location.host}`
      : undefined;

    const mobile = new SolanaMobileWalletAdapter({
      addressSelector: createDefaultAddressSelector(),
      appIdentity: {
        name: "Lethe",
        ...(origin ? { uri: origin } : {}),
        // Resolved by the wallet relative to `uri`, per the MWA spec. Vite
        // hashes the asset, so the path has to come from the import.
        icon: letheMark,
      },
      authorizationResultCache: createDefaultAuthorizationResultCache(),
      // From NETWORK, not guessed from the RPC hostname. See the module doc.
      chain: NETWORK === "mainnet" ? "solana:mainnet" : "solana:devnet",
      onWalletNotFound: createDefaultWalletNotFoundHandler(),
    });

    // First, so it is the obvious choice on the one platform where the
    // extension adapters cannot connect.
    return [mobile, ...browserWallets];
  }, []);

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
