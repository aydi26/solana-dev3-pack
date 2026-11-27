/**
 * **The only place in this service that produces a key.**
 *
 * ADR-0009 requirement 2, and the whole reason this file exists on its own:
 * today keys come from environment variables and an enclave derivation call;
 * tomorrow the relay key arrives as a sealed secret and the sponsor may follow.
 * If there is exactly one function that returns the keys, that migration is an
 * afternoon. If key loading is scattered across the step handlers, it is a
 * rewrite. So: `loadKeys` is the single door, and nothing else in
 * `apps/orchestrator/src` may read a key out of `process.env`.
 *
 * ## Which key comes from where, and why it matters
 *
 * | Key                  | Lifetime               | Source                      |
 * | -------------------- | ---------------------- | --------------------------- |
 * | Fresh Solana keypair | one flow               | **derived in the enclave**  |
 * | Relay EVM key(s)     | must survive redeploys | **sealed app secret**       |
 * | Solana sponsor       | long-lived             | env var today, sealed later |
 *
 * **Never derive the relay key.** TEE derivation binds a key to the enclave
 * measurement, so a one-line code change would produce a different key and
 * orphan a pre-activated, funded HyperCore account — the USDC inside it
 * included. The fresh keypair is the opposite case: it is ephemeral by design,
 * derivation is ideal, and a new measurement simply yields new keys for new
 * flows. See ADR-0009 "Which key goes where — this part can lose funds", and
 * OQ-7.
 *
 * ## The consequence that improves OQ-6
 *
 * Because the fresh wallet is derived at `lethe/orchestrator/fresh-wallet/<flowId>`,
 * it is deterministic in `(measurement, flowId)` — so **no keypair is ever
 * persisted.** A crash and restart re-derives the identical keypair, and
 * resuming a half-finished flow needs only the flow id and the destination.
 * There is no secret on disk and nothing for a user to lose.
 *
 * The sharp edge of the same property: **do not redeploy while flows are in
 * flight.** A new measurement re-derives every per-flow key and anything
 * mid-pipeline becomes unreachable. Drain first.
 */

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { Keypair } from "@solana/web3.js";
import type { OrchestratorConfig } from "./config.js";
import { ConfigurationError } from "./config.js";
import type { TeeClient } from "./tee.js";

/**
 * One relay from the pre-activated pool.
 *
 * The address is public — it goes into `hookData` and is shown to the user —
 * and the private key is the step 7 `usdSend` signer. They are supplied
 * separately so the address can live in a compose file (which is covered by the
 * enclave measurement and therefore public) while the key arrives as a sealed
 * secret.
 */
export interface RelaySigner {
  /** 20-byte `0x` address of the HyperCore account that receives the bridge. */
  readonly address: string;
  /**
   * secp256k1 private key, hex. `null` when only the address is configured —
   * steps 4 to 6 work without it and step 7 refuses, which is the right
   * failure order: we would rather stop before the burn than after it.
   */
  readonly privateKeyHex: string | null;
}

/** Where each key actually came from. Surfaced so the pitch can stay honest. */
export interface KeyProvenance {
  sponsor: "env" | "file" | "absent";
  relay: "env-sealed" | "address-only" | "absent";
  freshWallet: "tee-derived" | "mock-derived";
}

export interface OrchestratorKeys {
  /**
   * Fee payer for every transaction the orchestrator signs.
   *
   * Requirement 5: the orchestrator pays, always. The fresh wallet holds no SOL
   * and the user's wallet must never fund it — a single funding transaction
   * from A to B is a permanent public edge that destroys the privacy property.
   * See ADR-0004.
   */
  readonly sponsor: Keypair | null;
  /** The pre-activated relay pool. Empty when none is configured. */
  readonly relays: readonly RelaySigner[];
  /** Derive the per-flow Solana keypair. Deterministic; never persisted. */
  freshWallet(flowId: string): Promise<Keypair>;
  readonly provenance: KeyProvenance;
}

/** Expand a leading `~` so paths behave the way an operator expects. */
function expandPath(path: string): string {
  return path.startsWith("~")
    ? resolve(homedir(), path.slice(1).replace(/^[/\\]/, ""))
    : resolve(path);
}

/** Parse a Solana CLI keypair: a JSON array of 64 bytes. */
function keypairFromJson(raw: string, source: string): Keypair {
  let bytes: unknown;
  try {
    bytes = JSON.parse(raw);
  } catch (cause) {
    throw new ConfigurationError(
      `${source} is not a JSON byte array. ` +
        `Expected the Solana CLI format: [12,34,...] with 64 entries. (${String(cause)})`,
    );
  }
  if (!Array.isArray(bytes) || bytes.length !== 64) {
    throw new ConfigurationError(
      `${source} should contain 64 bytes, found ${Array.isArray(bytes) ? bytes.length : "a non-array"}.`,
    );
  }
  return Keypair.fromSecretKey(Uint8Array.from(bytes as number[]));
}

function loadSponsor(config: OrchestratorConfig): {
  keypair: Keypair | null;
  from: KeyProvenance["sponsor"];
} {
  if (config.sponsorKeypairJson) {
    return {
      keypair: keypairFromJson(config.sponsorKeypairJson, "LETHE_SPONSOR_KEYPAIR"),
      from: "env",
    };
  }
  if (config.sponsorKeypairPath) {
    const path = expandPath(config.sponsorKeypairPath);
    let raw: string;
    try {
      raw = readFileSync(path, "utf-8");
    } catch (cause) {
      throw new ConfigurationError(
        `Cannot read the sponsor keypair at ${path}. (${String(cause)}) ` +
          "Check LETHE_SPONSOR_KEYPAIR_PATH; keypairs live outside this repo.",
      );
    }
    return { keypair: keypairFromJson(raw, path), from: "file" };
  }
  return { keypair: null, from: "absent" };
}

function buildRelayPool(config: OrchestratorConfig): RelaySigner[] {
  return config.relayPool.map((address, index) => ({
    address,
    privateKeyHex: config.relayKeys[index] ?? null,
  }));
}

/**
 * Load every key the orchestrator will ever use.
 *
 * Call this once at boot and pass the result down. Nothing downstream should
 * reach for an environment variable again.
 */
export async function loadKeys(
  config: OrchestratorConfig,
  tee: TeeClient,
): Promise<OrchestratorKeys> {
  const { keypair: sponsor, from: sponsorFrom } = loadSponsor(config);
  const relays = buildRelayPool(config);

  const provenance: KeyProvenance = {
    sponsor: sponsorFrom,
    relay:
      relays.length === 0
        ? "absent"
        : relays.every((relay) => relay.privateKeyHex)
          ? "env-sealed"
          : "address-only",
    freshWallet: tee.isHardwareBacked ? "tee-derived" : "mock-derived",
  };

  // Fail at boot rather than mid-flow if derivation is broken: a flow that gets
  // as far as step 3 and then cannot produce its own wallet has the user's money
  // in a place only this key can reach.
  await tee.deriveFreshWallet("boot-selfcheck");

  return {
    sponsor,
    relays,
    freshWallet: (flowId: string) => tee.deriveFreshWallet(flowId),
    provenance,
  };
}

/**
 * Pick the relay for a flow.
 *
 * Rotation across the pool is what stops any single relay accumulating the full
 * set of destinations. The selection is deterministic in the flow id, so a
 * restart picks the same relay for the same flow — which matters, because the
 * relay address is baked into `hookData` and a different choice after a crash
 * would send the bridge somewhere we are not watching.
 *
 * **N = 1 is acceptable for a demo**, and in that case the honest framing is
 * "one relay today, rotation next" — not "it rotates".
 */
export function selectRelay(relays: readonly RelaySigner[], flowId: string): RelaySigner {
  if (relays.length === 0) {
    throw new ConfigurationError(
      "No relay is configured. Set LETHE_RELAY_POOL to one or more pre-activated " +
        "HyperCore addresses. They cannot be freshly generated: Circle refuses CCTP " +
        "deposits to HyperCore accounts that do not exist on Hyperliquid mainnet, so the " +
        "relay must be activated once (1 USDC) before it can receive a bridge. " +
        "See docs/adr/0008-adopt-the-orchestrated-seven-step-pipeline.md.",
    );
  }

  let sum = 0;
  for (const character of flowId) sum = (sum * 31 + character.charCodeAt(0)) % 1_000_003;
  const relay = relays[sum % relays.length];
  if (!relay) throw new ConfigurationError("Relay selection produced nothing. Unreachable.");
  return relay;
}
