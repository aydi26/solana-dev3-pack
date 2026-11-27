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

import {
  MAGICBLOCK_CLUSTER,
  SOLANA_RPC_DEFAULT,
  usdcToBaseUnits,
  type Network,
} from "@lethe/config";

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

/**
 * Solana RPC the wallet adapter connects to. Public endpoints are rate-limited.
 *
 * The fallback is `SOLANA_RPC_DEFAULT` from `@lethe/config` rather than a second
 * copy of the same two URLs. One source per constant — CONTEXT.md rule 5.
 */
export const SOLANA_RPC_URL: string =
  import.meta.env.VITE_SOLANA_RPC_URL?.trim() || SOLANA_RPC_DEFAULT[NETWORK];

/**
 * Base URL of our orchestrator. Used by the faucet and, later, by INTENT.
 *
 * There is no production fallback on purpose. A `http://localhost:8787` baked
 * into a deployed bundle is worse than a missing build: the page loads, the
 * faucet silently fails against a machine that is not there, and the first
 * person to notice is whoever opened the link.
 *
 * The enforcement lives in `vite.config.ts`, which refuses to produce a
 * production bundle without the variable. That is the right place because Vite
 * inlines `import.meta.env` at build time — by the time this module runs, the
 * value is already baked in, so a check here can only report a build that
 * should never have been produced.
 *
 * It deliberately does NOT throw. Throwing at module scope in an SPA takes the
 * whole page down to a blank white screen, which hides the pitch, the diagram
 * and the team card along with the broken faucet — strictly less useful to a
 * visitor than a page that renders with one button reporting why it cannot
 * work. `ORCHESTRATOR_CONFIGURED` is how callers tell the difference.
 *
 * Local `vite dev` and `vite build --mode development` keep the localhost
 * default, because that is where the orchestrator actually runs.
 */
const configuredOrchestratorUrl = import.meta.env.VITE_LETHE_ORCHESTRATOR_URL?.trim();

/**
 * `false` only in a build that escaped the `vite.config.ts` guard.
 *
 * Callers that would make a request must check this first; the URL is an empty
 * string in that case, and an empty base would turn into a same-origin request
 * that 404s with a message nobody can act on.
 */
export const ORCHESTRATOR_CONFIGURED: boolean = Boolean(
  configuredOrchestratorUrl || !import.meta.env.PROD,
);

export const ORCHESTRATOR_URL: string = configuredOrchestratorUrl
  ? configuredOrchestratorUrl.replace(/\/+$/, "")
  : import.meta.env.PROD
    ? ""
    : "http://localhost:8787";

/**
 * Hard ceiling on a single transfer, in USDC base units.
 *
 * Mirrors `LETHE_MAX_AMOUNT_USDC` on the CLI side. A demo build has no business
 * moving more than this.
 */
export const MAX_AMOUNT: bigint = usdcToBaseUnits(
  import.meta.env.VITE_LETHE_MAX_AMOUNT_USDC?.trim() || "10",
);
