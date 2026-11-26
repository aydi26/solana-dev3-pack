/**
 * Environment parsing and validation.
 *
 * Every variable documented in `.env.example` is read here. CI asserts that the
 * two stay in sync, so adding one without the other fails the build.
 *
 * This module throws loudly on bad input rather than defaulting. A flow that
 * runs against the wrong network with a silently-defaulted value is exactly the
 * failure mode this project exists to avoid.
 */

import {
  HYPERCORE_DEX,
  MAGICBLOCK_PAYMENTS_URL,
  SOLANA_RPC_DEFAULT,
  USDC_DECIMALS,
  type Network,
} from "./addresses.js";

export class ConfigError extends Error {
  override readonly name = "ConfigError";
}

export interface SilentRailConfig {
  network: Network;
  solanaRpcUrl: string;
  /** Path to wallet A's keypair — the funded wallet that performs SHIELD. */
  walletAKeypairPath: string;
  /**
   * Path to wallet B's keypair, or `null` to generate a fresh one per run.
   * `null` is the intended production behaviour: a new B every time is the
   * whole point of the design.
   */
  walletBKeypairPath: string | null;
  /**
   * Path to the sponsor keypair that pays wallet B's transaction fees.
   * See docs/adr/0004-fresh-recipient-wallet-strategy.md — wallet A must never
   * fund wallet B.
   */
  feePayerKeypairPath: string | null;
  /** Use MagicBlock's gasless mode so wallet B never needs to hold SOL. */
  gasless: boolean;
  magicblockPaymentsUrl: string;
  magicblockBearerToken: string | null;
  /** Destination HyperCore account, an EVM-style 0x address. */
  hyperliquidRecipient: string | null;
  /** Which HyperCore balance to credit. */
  destinationDex: number;
  /** Hard ceiling on a single transfer, in USDC base units. */
  maxAmount: bigint;
  allowMainnet: boolean;
}

function requireEnv(key: string, env: NodeJS.ProcessEnv): string {
  const value = env[key]?.trim();
  if (!value) {
    throw new ConfigError(`${key} is required. See .env.example.`);
  }
  return value;
}

function optionalEnv(key: string, env: NodeJS.ProcessEnv): string | null {
  const value = env[key]?.trim();
  return value ? value : null;
}

function boolEnv(key: string, env: NodeJS.ProcessEnv, fallback: boolean): boolean {
  const value = env[key]?.trim().toLowerCase();
  if (value == null || value === "") return fallback;
  if (value === "true" || value === "1" || value === "yes") return true;
  if (value === "false" || value === "0" || value === "no") return false;
  throw new ConfigError(`${key} must be true or false, got "${value}".`);
}

/** Parse a whole-USDC string into base units without ever touching a float. */
export function usdcToBaseUnits(whole: string): bigint {
  const trimmed = whole.trim();
  if (!/^\d+(\.\d{1,6})?$/.test(trimmed)) {
    throw new ConfigError(
      `Invalid USDC amount "${whole}". Expected a decimal with at most ${USDC_DECIMALS} places.`,
    );
  }
  const [intPart = "0", fracPart = ""] = trimmed.split(".");
  return BigInt(intPart + fracPart.padEnd(USDC_DECIMALS, "0"));
}

/** Format base units as a human-readable USDC string. Display only. */
export function baseUnitsToUsdc(amount: bigint): string {
  const negative = amount < 0n;
  const abs = negative ? -amount : amount;
  const divisor = 10n ** BigInt(USDC_DECIMALS);
  const whole = abs / divisor;
  const frac = (abs % divisor).toString().padStart(USDC_DECIMALS, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${frac ? `.${frac}` : ""}`;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): SilentRailConfig {
  const rawNetwork = (env.SILENTRAIL_NETWORK?.trim() || "devnet").toLowerCase();
  if (rawNetwork !== "devnet" && rawNetwork !== "mainnet") {
    throw new ConfigError(`SILENTRAIL_NETWORK must be "devnet" or "mainnet", got "${rawNetwork}".`);
  }
  const network: Network = rawNetwork;

  const allowMainnet = boolEnv("SILENTRAIL_ALLOW_MAINNET", env, false);
  if (network === "mainnet" && !allowMainnet) {
    throw new ConfigError(
      "Refusing to run against mainnet: set SILENTRAIL_ALLOW_MAINNET=true to confirm. " +
        "Read docs/04-demo-runbook.md first — mainnet runs move real money.",
    );
  }

  const rawDex = (env.HYPERLIQUID_DESTINATION_DEX?.trim() || "perps").toLowerCase();
  if (rawDex !== "perps" && rawDex !== "spot") {
    throw new ConfigError(
      `HYPERLIQUID_DESTINATION_DEX must be "perps" or "spot", got "${rawDex}".`,
    );
  }

  const recipient = optionalEnv("HYPERLIQUID_RECIPIENT", env);
  if (recipient && !/^0x[0-9a-fA-F]{40}$/.test(recipient)) {
    throw new ConfigError(
      `HYPERLIQUID_RECIPIENT must be a 20-byte 0x address, got "${recipient}".`,
    );
  }

  return {
    network,
    solanaRpcUrl: env.SOLANA_RPC_URL?.trim() || SOLANA_RPC_DEFAULT[network],
    walletAKeypairPath: requireEnv("SOLANA_KEYPAIR_PATH", env),
    walletBKeypairPath: optionalEnv("SILENTRAIL_WALLET_B_KEYPAIR_PATH", env),
    feePayerKeypairPath: optionalEnv("SILENTRAIL_FEE_PAYER_KEYPAIR_PATH", env),
    gasless: boolEnv("SILENTRAIL_GASLESS", env, true),
    magicblockPaymentsUrl: env.MAGICBLOCK_PAYMENTS_URL?.trim() || MAGICBLOCK_PAYMENTS_URL,
    magicblockBearerToken: optionalEnv("MAGICBLOCK_BEARER_TOKEN", env),
    hyperliquidRecipient: recipient,
    destinationDex: rawDex === "spot" ? HYPERCORE_DEX.SPOT : HYPERCORE_DEX.PERPS,
    maxAmount: usdcToBaseUnits(env.SILENTRAIL_MAX_AMOUNT_USDC?.trim() || "10"),
    allowMainnet,
  };
}
