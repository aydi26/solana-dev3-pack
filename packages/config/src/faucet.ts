/**
 * Devnet faucet environment.
 *
 * Kept out of `LetheConfig` because the faucet is an *operator* feature, not a
 * flow feature: the CLI and the pipeline run perfectly well with none of these
 * variables set, and `loadConfig` must not start failing because an orchestrator
 * convenience is unconfigured.
 *
 * Three things are configured from here, all operator-side:
 *
 *   - the dispensing handler  `apps/orchestrator/src/faucet.ts`
 *   - the top-up bot          `apps/orchestrator/src/faucet-topup.ts`
 *   - the reclaim sweeper     `apps/orchestrator/src/faucet-reclaim.ts`
 */

import { FAUCET, FAUCET_TOPUP } from "./addresses.js";
import { ConfigError, usdcToBaseUnits } from "./env.js";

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
   * USDC dispensed per claim, in base units.
   *
   * Defaults to `FAUCET.USDC_AMOUNT` (10 USDC) — two `MIN_FLOW_AMOUNT` flows
   * with headroom. It was 25, which funded five minimum flows per claim and
   * turned a 500 USDC pot into 20 claims instead of 50. The supply side is the
   * binding constraint on a devnet faucet, so the generous number was the wrong
   * one.
   */
  usdcAmount: bigint;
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
  /** The top-up bot. Default off, and off unless `topupApiKey` is also set. */
  topup: FaucetTopupConfig;
}

export interface FaucetTopupConfig {
  /**
   * Run the top-up loop inside the orchestrator process.
   *
   * Default `false`. Even `true` is not enough on its own: without
   * `CIRCLE_API_KEY` the bot logs why it is not starting and does nothing.
   */
  enabled: boolean;
  /**
   * Circle API key, format `PREFIX:ID:SECRET`, or `null`.
   *
   * **A secret.** It is parsed here and passed straight to an `Authorization`
   * header; nothing in this repository logs it, truncates it into a log line, or
   * writes it to the durable state file. There is a test for that.
   */
  apiKey: string | null;
  /**
   * Skip the drip when the treasury already holds at least this much, in base
   * units. Defaults to `FAUCET_TOPUP.TARGET_USDC` (200 USDC).
   *
   * The reason this exists at all: Circle's testnet faucet is a free shared
   * resource, and a claim you did not need is one someone else could have had.
   */
  targetUsdc: bigint;
  /**
   * Seconds between attempts. Defaults to `FAUCET_TOPUP.DEFAULT_INTERVAL_SECONDS`
   * (2.4 hours — the published ten-per-day budget spread evenly), and can never
   * go below `FAUCET_TOPUP.MIN_INTERVAL_SECONDS` (one hour).
   *
   * A configured value lower than the floor is clamped up rather than rejected,
   * because refusing to boot over an over-eager interval would be a worse
   * outcome than quietly being polite.
   */
  intervalSeconds: number;
  /** Consecutive failures after which the bot stops. Defaults to 5. */
  maxConsecutiveFailures: number;
  /** Where the bot's durable state lives. Atomic writes, same as the claims. */
  statePath: string;
}

/** Default store location. Under `.lethe/`, which is already gitignored. */
export const FAUCET_STORE_PATH_DEFAULT = ".lethe/faucet-claims.json";

/** Default top-up state location. Also under `.lethe/`. */
export const FAUCET_TOPUP_STATE_PATH_DEFAULT = ".lethe/faucet-topup.json";

export function loadFaucetConfig(env: NodeJS.ProcessEnv = process.env): FaucetConfig {
  return {
    treasuryKeypairPath: env.LETHE_FAUCET_TREASURY_KEYPAIR_PATH?.trim() || null,
    storePath: env.LETHE_FAUCET_STORE_PATH?.trim() || FAUCET_STORE_PATH_DEFAULT,
    cooldownSeconds: wholeNumber(
      "LETHE_FAUCET_COOLDOWN_SECONDS",
      env,
      FAUCET.COOLDOWN_SECONDS,
      "seconds",
    ),
    usdcAmount: usdcAmount("LETHE_FAUCET_USDC_AMOUNT", env, FAUCET.USDC_AMOUNT),
    solFallback: flag("LETHE_FAUCET_SOL_FALLBACK", env, false),
    topup: loadFaucetTopupConfig(env),
  };
}

export function loadFaucetTopupConfig(env: NodeJS.ProcessEnv = process.env): FaucetTopupConfig {
  const configured = wholeNumber(
    "LETHE_FAUCET_TOPUP_INTERVAL_SECONDS",
    env,
    FAUCET_TOPUP.DEFAULT_INTERVAL_SECONDS,
    "seconds",
  );

  const maxConsecutiveFailures = wholeNumber(
    "LETHE_FAUCET_TOPUP_MAX_FAILURES",
    env,
    FAUCET_TOPUP.MAX_CONSECUTIVE_FAILURES,
    "failures",
  );
  if (maxConsecutiveFailures < 1) {
    throw new ConfigError("LETHE_FAUCET_TOPUP_MAX_FAILURES must be at least 1.");
  }

  return {
    enabled: flag("LETHE_FAUCET_TOPUP_ENABLED", env, false),
    apiKey: env.CIRCLE_API_KEY?.trim() || null,
    targetUsdc: usdcAmount("LETHE_FAUCET_TOPUP_TARGET_USDC", env, FAUCET_TOPUP.TARGET_USDC),
    // Clamped, not validated: the floor is the point.
    intervalSeconds: Math.max(configured, FAUCET_TOPUP.MIN_INTERVAL_SECONDS),
    maxConsecutiveFailures,
    statePath: env.LETHE_FAUCET_TOPUP_STATE_PATH?.trim() || FAUCET_TOPUP_STATE_PATH_DEFAULT,
  };
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

function wholeNumber(key: string, env: NodeJS.ProcessEnv, fallback: number, noun: string): number {
  const raw = env[key]?.trim();
  if (raw == null || raw === "") return fallback;
  if (!/^\d+$/.test(raw)) {
    throw new ConfigError(`${key} must be a whole number of ${noun}, got "${raw}".`);
  }
  return Number(raw);
}

/**
 * Parse a whole-USDC (or decimal) amount into base units.
 *
 * Zero is refused rather than accepted as "disabled": a faucet that dispenses
 * nothing and a top-up target of nothing are both configuration mistakes that
 * read as working.
 */
function usdcAmount(key: string, env: NodeJS.ProcessEnv, fallback: bigint): bigint {
  const raw = env[key]?.trim();
  if (raw == null || raw === "") return fallback;

  let parsed: bigint;
  try {
    parsed = usdcToBaseUnits(raw);
  } catch (cause) {
    throw new ConfigError(
      `${key} must be a USDC amount with at most 6 decimal places, got "${raw}".`,
      { cause },
    );
  }
  if (parsed <= 0n) {
    throw new ConfigError(`${key} must be greater than zero, got "${raw}".`);
  }
  return parsed;
}

function flag(key: string, env: NodeJS.ProcessEnv, fallback: boolean): boolean {
  const raw = env[key]?.trim().toLowerCase();
  if (raw == null || raw === "") return fallback;
  if (raw === "true" || raw === "1" || raw === "yes") return true;
  if (raw === "false" || raw === "0" || raw === "no") return false;
  throw new ConfigError(`${key} must be true or false, got "${raw}".`);
}
