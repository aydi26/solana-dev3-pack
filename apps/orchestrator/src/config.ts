/**
 * Orchestrator configuration, parsed once at boot.
 *
 * ## Why this does not call `loadConfig` from `@lethe/config`
 *
 * That function *requires* `SOLANA_KEYPAIR_PATH` — wallet A, the user's funded
 * wallet. The orchestrator must never hold it. There is no step in the pipeline
 * where it could use it, and holding it would turn a confidentiality problem
 * into a custody one. So this module parses the variables the orchestrator
 * actually needs and reuses `@lethe/config` only for constants and the
 * money-parsing helpers.
 *
 * ## Variables
 *
 * Shared with the rest of the repo (documented in `.env.example`):
 *
 *   LETHE_NETWORK                  devnet | mainnet. Devnet only for now.
 *   LETHE_ALLOW_MAINNET            second switch; mainnet needs both.
 *   LETHE_MAX_AMOUNT_USDC          hard ceiling per flow, whole USDC.
 *   LETHE_GASLESS                  MagicBlock gasless relay for step 4.
 *   HYPERLIQUID_DESTINATION_DEX    perps | spot.
 *   SOLANA_RPC_URL                 base-layer RPC.
 *   MAGICBLOCK_PAYMENTS_URL        private-payments API base URL.
 *
 * Orchestrator-only — read here rather than in `packages/config`.
 *
 * These are documented in `.env.example` under "Orchestrator only". They used
 * not to be: CI asserted that every variable in that file was read by
 * `packages/config`, so documenting them would have failed the build, and
 * `LETHE_TEE_MOCK_SEED` — without which this process refuses to boot — appeared
 * in no markdown file in the repo. The check now covers this directory too.
 * `docker-compose.yml` and `dstack-compose.yml` set the enclave subset.
 *
 *   LETHE_ORCHESTRATOR_PORT        default 8787 (matches the Dockerfile).
 *   LETHE_TEE_MODE                 mock | simulator | dstack. Default mock.
 *   LETHE_TEE_ENDPOINT             simulator endpoint, default :8090.
 *   LETHE_TEE_MOCK_SEED            required in mock mode.
 *   LETHE_FLOW_STORE_DIR           durable flow records. Default .lethe/flows.
 *   LETHE_RELAY_POOL               comma-separated pre-activated relay
 *                                  addresses. PUBLIC — safe in a compose file.
 *   LETHE_RELAY_EVM_KEY_SEALED     comma-separated secp256k1 private keys, in
 *                                  the SAME ORDER as LETHE_RELAY_POOL. SECRET —
 *                                  a sealed secret under ADR-0009, never a
 *                                  derived key (OQ-7).
 *   LETHE_SPONSOR_KEYPAIR          sponsor keypair as a JSON byte array.
 *   LETHE_SPONSOR_KEYPAIR_PATH     ...or a path to one. Either, not both.
 *   LETHE_INTENT_TTL_SECONDS       how long a returned fresh wallet stays
 *                                  valid. Default 900.
 *   LETHE_ALLOW_UNENCRYPTED_DESTINATION
 *                                  accept a bare 0x destination even on
 *                                  hardware. Default false. See ADR-0009 P3.
 *   LETHE_CORS_ORIGIN              default "*", so the local UI can call us.
 */

import {
  HYPERCORE_DEX,
  MAGICBLOCK_PAYMENTS_URL,
  MIN_FLOW_AMOUNT,
  SOLANA_RPC_DEFAULT,
  usdcToBaseUnits,
  type Network,
} from "@lethe/config";
import type { TeeClient, TeeMode } from "./tee.js";
import { ApiError } from "./errors.js";

export class ConfigurationError extends Error {
  override readonly name = "ConfigurationError";
}

export interface OrchestratorConfig {
  network: Network;
  port: number;
  teeMode: TeeMode;
  teeEndpoint: string | null;
  teeMockSeed: string | null;
  flowStoreDir: string;
  /** Pre-activated relay addresses. Never generated — see ADR-0008. */
  relayPool: string[];
  /** Relay private keys, index-aligned with `relayPool`. */
  relayKeys: string[];
  sponsorKeypairJson: string | null;
  sponsorKeypairPath: string | null;
  destinationDex: number;
  minAmount: bigint;
  maxAmount: bigint;
  intentTtlMs: number;
  allowUnencryptedDestination: boolean;
  allowMainnet: boolean;
  gasless: boolean;
  magicblockPaymentsUrl: string;
  solanaRpcUrl: string;
  corsOrigin: string;
}

type Env = NodeJS.ProcessEnv;

function optional(key: string, env: Env): string | null {
  const value = env[key]?.trim();
  return value ? value : null;
}

function bool(key: string, env: Env, fallback: boolean): boolean {
  const value = env[key]?.trim().toLowerCase();
  if (value == null || value === "") return fallback;
  if (value === "true" || value === "1" || value === "yes") return true;
  if (value === "false" || value === "0" || value === "no") return false;
  throw new ConfigurationError(`${key} must be true or false, got "${value}".`);
}

function integer(key: string, env: Env, fallback: number): number {
  const raw = env[key]?.trim();
  if (!raw) return fallback;
  if (!/^\d+$/.test(raw)) {
    throw new ConfigurationError(`${key} must be a positive integer, got "${raw}".`);
  }
  return Number(raw);
}

/** Split a comma-separated list, dropping blanks. */
function list(key: string, env: Env): string[] {
  const raw = env[key]?.trim();
  if (!raw) return [];
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

export function loadOrchestratorConfig(env: Env = process.env): OrchestratorConfig {
  const rawNetwork = (env.LETHE_NETWORK?.trim() || "devnet").toLowerCase();
  if (rawNetwork !== "devnet" && rawNetwork !== "mainnet") {
    throw new ConfigurationError(
      `LETHE_NETWORK must be "devnet" or "mainnet", got "${rawNetwork}".`,
    );
  }
  const network: Network = rawNetwork;

  const rawMode = (env.LETHE_TEE_MODE?.trim() || "mock").toLowerCase();
  if (rawMode !== "mock" && rawMode !== "simulator" && rawMode !== "dstack") {
    throw new ConfigurationError(
      `LETHE_TEE_MODE must be "mock", "simulator" or "dstack", got "${rawMode}".`,
    );
  }
  const teeMode: TeeMode = rawMode;

  const rawDex = (env.HYPERLIQUID_DESTINATION_DEX?.trim() || "perps").toLowerCase();
  if (rawDex !== "perps" && rawDex !== "spot") {
    throw new ConfigurationError(
      `HYPERLIQUID_DESTINATION_DEX must be "perps" or "spot", got "${rawDex}".`,
    );
  }

  const relayPool = list("LETHE_RELAY_POOL", env);
  for (const relay of relayPool) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(relay)) {
      throw new ConfigurationError(
        `LETHE_RELAY_POOL contains "${relay}", which is not a 20-byte 0x address.`,
      );
    }
  }

  const relayKeys = list("LETHE_RELAY_EVM_KEY_SEALED", env);
  if (relayKeys.length > 0 && relayKeys.length !== relayPool.length) {
    // An index mismatch would sign step 7 with the wrong key. That fails
    // closed — the EIP-712 signature simply will not match the relay that
    // holds the funds — but it strands USDC at the relay, so refuse at boot.
    throw new ConfigurationError(
      `LETHE_RELAY_EVM_KEY_SEALED has ${relayKeys.length} entries but LETHE_RELAY_POOL has ` +
        `${relayPool.length}. They are index-aligned: entry N of the key list must own ` +
        "address N of the pool.",
    );
  }

  const sponsorKeypairJson = optional("LETHE_SPONSOR_KEYPAIR", env);
  const sponsorKeypairPath = optional("LETHE_SPONSOR_KEYPAIR_PATH", env);
  if (sponsorKeypairJson && sponsorKeypairPath) {
    throw new ConfigurationError(
      "Set LETHE_SPONSOR_KEYPAIR or LETHE_SPONSOR_KEYPAIR_PATH, not both.",
    );
  }

  return {
    network,
    port: integer("LETHE_ORCHESTRATOR_PORT", env, 8787),
    teeMode,
    teeEndpoint: optional("LETHE_TEE_ENDPOINT", env),
    teeMockSeed: optional("LETHE_TEE_MOCK_SEED", env),
    flowStoreDir: optional("LETHE_FLOW_STORE_DIR", env) ?? ".lethe/flows",
    relayPool,
    relayKeys,
    sponsorKeypairJson,
    sponsorKeypairPath,
    destinationDex: rawDex === "spot" ? HYPERCORE_DEX.SPOT : HYPERCORE_DEX.PERPS,
    minAmount: MIN_FLOW_AMOUNT,
    // The 10 USDC figure in `.env.example` exists because the *mainnet* demo
    // wallet holds about that much and a misplaced decimal must not drain it.
    // On devnet the money is play money and Circle already caps HyperCore
    // transfers at 1000 USDC, so that cap is the sensible default — a devnet
    // ceiling below the documented example amount is a guardrail that only
    // blocks the demo.
    maxAmount: usdcToBaseUnits(
      env.LETHE_MAX_AMOUNT_USDC?.trim() || (network === "mainnet" ? "10" : "1000"),
    ),
    intentTtlMs: integer("LETHE_INTENT_TTL_SECONDS", env, 900) * 1000,
    allowUnencryptedDestination: bool("LETHE_ALLOW_UNENCRYPTED_DESTINATION", env, false),
    allowMainnet: bool("LETHE_ALLOW_MAINNET", env, false),
    gasless: bool("LETHE_GASLESS", env, true),
    magicblockPaymentsUrl: env.MAGICBLOCK_PAYMENTS_URL?.trim() || MAGICBLOCK_PAYMENTS_URL,
    solanaRpcUrl: env.SOLANA_RPC_URL?.trim() || SOLANA_RPC_DEFAULT[network],
    corsOrigin: optional("LETHE_CORS_ORIGIN", env) ?? "*",
  };
}

/**
 * Requirement 7, as a guard rather than a comment.
 *
 * `isHardwareBacked` is true only in `dstack` mode. In `mock` and `simulator`
 * the keys are derived from a seed or from a fake TDX device, which means the
 * depositor→destination mapping is readable by whoever runs the process —
 * i.e. **there is no privacy at all**. That is fine for devnet, where the money
 * is play money and the point is to exercise the code path. It is not fine for
 * real funds.
 *
 * Called at boot and again on every intent, because the cheap check is the one
 * you want to run twice.
 */
export function assertSafeToOperate(
  config: Pick<OrchestratorConfig, "network" | "allowMainnet">,
  tee: Pick<TeeClient, "isHardwareBacked" | "mode">,
): void {
  const step = "intent";

  if (config.network !== "mainnet") return;

  if (!tee.isHardwareBacked) {
    throw new ApiError(
      403,
      "hardware_not_backed",
      `Refusing to operate on mainnet with LETHE_TEE_MODE=${tee.mode}: keys are not ` +
        "hardware-backed, so the depositor-to-destination mapping is readable by whoever " +
        "runs this process. Deploy to a real Intel TDX confidential VM (LETHE_TEE_MODE=dstack) " +
        "before touching real funds.",
      step,
      { hint: "See docs/adr/0009-run-the-orchestrator-in-a-tee.md." },
    );
  }

  if (!config.allowMainnet) {
    throw new ApiError(
      403,
      "network_unsupported",
      "Mainnet requested without LETHE_ALLOW_MAINNET=true.",
      step,
      { hint: "Read docs/04-demo-runbook.md. Mainnet runs move real money." },
    );
  }
}
