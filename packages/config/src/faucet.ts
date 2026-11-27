/**
 * Devnet faucet environment.
 *
 * Kept out of `LetheConfig` because the faucet is an *operator* feature, not a
 * flow feature: the CLI and the pipeline run perfectly well with none of these
 * variables set, and `loadConfig` must not start failing because an orchestrator
 * convenience is unconfigured.
 *
 * The handler lives in `apps/orchestrator/src/faucet.ts`.
 */

import { FAUCET } from "./addresses.js";
import { ConfigError } from "./env.js";

export interface FaucetConfig {
  /**
   * Path to the treasury keypair, or `null` when the faucet is not configured.
   *
   * `null` is not an error here — it means "no faucet on this deployment", and
   * the endpoint answers 503 instead of crashing the service.
   *
   * The file behind this path is a **hot wallet**. It is never read by this
   * module; only the path is parsed.
   */
  treasuryKeypairPath: string | null;
  /** Where claim timestamps are persisted so a restart does not reset them. */
  storePath: string;
  /** Seconds an address must wait between claims. */
  cooldownSeconds: number;
  /**
   * Let the treasury send SOL itself when `requestAirdrop` is refused.
   *
   * Solana's public devnet RPC no longer serves airdrops, and only providers
   * that opt in (Helius, QuickNode, Triton) do. On the public endpoint the SOL
   * leg therefore always fails, and this is the switch that fixes it — at the
   * cost of 0.1 SOL per claim out of the treasury.
   *
   * Default `false`: off is the setting that cannot drain anything.
   *
   * @source https://solana.com/developers/guides/getstarted/solana-token-airdrop-and-faucets
   */
  solFallback: boolean;
}

/** Default store location. Under `.lethe/`, which is already gitignored. */
export const FAUCET_STORE_PATH_DEFAULT = ".lethe/faucet-claims.json";

export function loadFaucetConfig(env: NodeJS.ProcessEnv = process.env): FaucetConfig {
  const rawCooldown = env.LETHE_FAUCET_COOLDOWN_SECONDS?.trim();
  let cooldownSeconds: number = FAUCET.COOLDOWN_SECONDS;
  if (rawCooldown != null && rawCooldown !== "") {
    if (!/^\d+$/.test(rawCooldown)) {
      throw new ConfigError(
        `LETHE_FAUCET_COOLDOWN_SECONDS must be a whole number of seconds, got "${rawCooldown}".`,
      );
    }
    cooldownSeconds = Number(rawCooldown);
  }

  const rawFallback = env.LETHE_FAUCET_SOL_FALLBACK?.trim().toLowerCase();
  let solFallback = false;
  if (rawFallback != null && rawFallback !== "") {
    if (rawFallback === "true" || rawFallback === "1" || rawFallback === "yes") {
      solFallback = true;
    } else if (rawFallback !== "false" && rawFallback !== "0" && rawFallback !== "no") {
      throw new ConfigError(
        `LETHE_FAUCET_SOL_FALLBACK must be true or false, got "${rawFallback}".`,
      );
    }
  }

  return {
    treasuryKeypairPath: env.LETHE_FAUCET_TREASURY_KEYPAIR_PATH?.trim() || null,
    storePath: env.LETHE_FAUCET_STORE_PATH?.trim() || FAUCET_STORE_PATH_DEFAULT,
    cooldownSeconds,
    solFallback,
  };
}
