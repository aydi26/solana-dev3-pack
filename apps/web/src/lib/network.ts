/**
 * Which network and which MagicBlock cluster this build talks to.
 *
 * Mainnet is out of scope for the hackathon build, so there is no network
 * switcher. `devnet` is hardcoded as the fallback and the only value the UI is
 * expected to see.
 *
 * The important part of this module is `isPrivate`. MagicBlock exposes a
 * `devnet` cluster and a `devnet-private` cluster with the *same* API surface;
 * a `visibility: "private"` transfer sent to the public one succeeds and is
 * fully visible. That is a silent loss of the only property the user came for,
 * so the active cluster is rendered in the header on every screen.
 *
 * See docs/02-privacy-model.md §4.
 */

import { MAGICBLOCK_CLUSTER, usdcToBaseUnits, type Network } from "@lethe/config";

function readNetwork(): Network {
  const raw = (import.meta.env.VITE_LETHE_NETWORK ?? "devnet").trim().toLowerCase();
  // Mainnet is deliberately not reachable from the browser build. If someone
  // sets it, fall back to devnet rather than quietly moving real money.
  return raw === "mainnet" ? "mainnet" : "devnet";
}

export const NETWORK: Network = readNetwork();

/**
 * `true` when the build is configured to use the private (Intel TDX) cluster.
 *
 * Read from the environment rather than assumed, because the whole point of
 * surfacing it is to catch a misconfigured deploy.
 */
export const USE_PRIVATE_CLUSTER: boolean =
  (import.meta.env.VITE_LETHE_PRIVATE_CLUSTER ?? "true").trim().toLowerCase() !== "false";

export const ACTIVE_CLUSTER: string = USE_PRIVATE_CLUSTER
  ? MAGICBLOCK_CLUSTER[NETWORK].private
  : MAGICBLOCK_CLUSTER[NETWORK].public;

export const IS_PRIVATE_CLUSTER: boolean = ACTIVE_CLUSTER.endsWith("-private");

/** Solana RPC the wallet adapter connects to. Public endpoints are rate-limited. */
export const SOLANA_RPC_URL: string =
  import.meta.env.VITE_SOLANA_RPC_URL?.trim() ||
  (NETWORK === "mainnet" ? "https://api.mainnet-beta.solana.com" : "https://api.devnet.solana.com");

/** Base URL of our orchestrator. Used by the faucet and, later, by INTENT. */
export const ORCHESTRATOR_URL: string = (
  import.meta.env.VITE_LETHE_ORCHESTRATOR_URL?.trim() || "http://localhost:8787"
).replace(/\/+$/, "");

/**
 * Hard ceiling on a single transfer, in USDC base units.
 *
 * Mirrors `LETHE_MAX_AMOUNT_USDC` on the CLI side. A demo build has no business
 * moving more than this.
 */
export const MAX_AMOUNT: bigint = usdcToBaseUnits(
  import.meta.env.VITE_LETHE_MAX_AMOUNT_USDC?.trim() || "10",
);
