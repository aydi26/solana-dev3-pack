/**
 * Step 2 — INTENT.
 *
 * The user hands us `{ destination, amount }` and gets back the Solana pubkey to
 * redistribute to. No funds move here, which is the whole reason this endpoint
 * does so much checking: **a refusal here costs the user nothing; a refusal
 * after step 3 costs them a recovery.** Once they sign the redistribute, the
 * USDC is in a wallet only this service can reach.
 *
 * So everything that can be checked cheaply is checked now, in increasing order
 * of cost:
 *
 *   1. network — devnet only, and mainnet additionally needs hardware-backed keys
 *   2. amount — positive, above the fee floor, below the ceiling
 *   3. destination — ECIES-decrypted inside the enclave, then shape-checked
 *   4. relay pool — a bridge with no relay to aim at is not a bridge
 *   5. PREFLIGHT the destination — the typo catcher
 *   6. PREFLIGHT the relay — the one that stops a silent burn
 *   7. fee quote and bridge plan — proves the amount can actually deliver something
 *
 * ## Why PREFLIGHT runs twice
 *
 * The destination check catches a mistyped address, which is exactly the input
 * that triggers an unrecoverable silent failure. The relay check is the one that
 * protects funds: the relay is what goes into `hookData`, and here the existence
 * rule bites from the opposite direction — the one account in this pipeline that
 * cannot receive a CCTP deposit is the intermediate we chose ourselves. If the
 * relay was never activated on Hyperliquid mainnet, Circle refuses, and finding
 * that out at step 5 means finding it out with the user's money in motion.
 *
 * ## Why the destination arrives encrypted
 *
 * ADR-0009 property P3: the destination must be confidential *in transit*, not
 * only at rest. The enclave derives a secp256k1 key at
 * `lethe/orchestrator/intent-encryption` that exists nowhere else, publishes the
 * public half from `/v1/health`, and the client ECIES-encrypts to it. The
 * ciphertext can then cross any number of untrusted hops — not a proxy, not the
 * host, not us. A bare address is accepted only when the keys are not
 * hardware-backed anyway, because on that path there is no privacy to protect.
 */

import { randomBytes } from "node:crypto";
import { HYPERCORE_TESTNET_MAX, baseUnitsToUsdc } from "@lethe/config";
import { buildBridgePlan, quoteFees } from "@lethe/cctp";
import { PreflightFailedError, preflightRecipient } from "@lethe/hyperliquid";
import { LetheError } from "@lethe/core";
import {
  committedToOtherFlows,
  directFlowInFlight,
  fillerPreflight,
  fillerQuote,
} from "./filler.js";
import type { OrchestratorConfig } from "./config.js";
import { assertSafeToOperate } from "./config.js";
import { ApiError, guardrailFailed, invalidRequest } from "./errors.js";
import { selectRelay, type OrchestratorKeys, type RelaySigner } from "./keys.js";
import { logger } from "./log.js";
import type { FlowRecord, FlowStore } from "./store.js";
import type { TeeClient } from "./tee.js";

export interface IntentDeps {
  config: OrchestratorConfig;
  tee: TeeClient;
  keys: OrchestratorKeys;
  store: FlowStore;
}

/** The exact response shape the frontend is coded against. */
export interface IntentResponse {
  flowId: string;
  /** Solana pubkey — the user redistributes to this at step 3. */
  freshWallet: string;
  /** Which relay will receive the bridge. For display. */
  relay: string;
  expiresAt: string;
  quote: { maxFee: string; estimatedCredited: string };
}

export async function createIntent(body: unknown, deps: IntentDeps): Promise<IntentResponse> {
  const { config, tee, keys, store } = deps;
  const request = parseIntentBody(body);

  // --- 1. Network ---------------------------------------------------------
  if (request.network !== config.network) {
    throw new ApiError(
      400,
      "network_unsupported",
      `This orchestrator is configured for ${config.network}, but the intent asked for ` +
        `${request.network}. Point the client at the right instance rather than mixing ` +
        "networks: a Solana cluster, a Circle environment and a Hyperliquid environment are " +
        "selected together, and crossing them produces transfers that go nowhere.",
      "intent",
    );
  }
  // Requirement 7: real funds need hardware-backed keys. Checked before the
  // scope refusal below so the guard is genuinely on the path rather than
  // shadowed by it.
  assertSafeToOperate(config, tee);

  if (request.network === "mainnet") {
    throw new ApiError(
      400,
      "network_unsupported",
      "Mainnet is out of scope for this build. Devnet only. A mainnet run needs an answer " +
        "to OQ-6 — what the user's escape hatch is when the orchestrator dies mid-flow — " +
        "and that is a design decision nobody has made yet.",
      "intent",
    );
  }

  // --- 2. Amount ----------------------------------------------------------
  const amount = parseAmount(request.amount);
  if (amount < config.minAmount) {
    throw guardrailFailed(
      `${baseUnitsToUsdc(amount)} USDC is below the ${baseUnitsToUsdc(config.minAmount)} USDC ` +
        "minimum for this flow. " +
        (config.settlement === "filler"
          ? "A smaller transfer is easier to single out among the vault's traffic, and the " +
            "filler is not worth running for crumbs."
          : "Fees across the pipeline total roughly 1.84 USDC (gasless relay, CCTP protocol " +
            "and forwarding, Hyperliquid activation for a new account), so a smaller " +
            "transfer technically works and delivers crumbs — which reads as a bug."),
      "intent",
      "Send at least 5 USDC.",
    );
  }
  if (amount > config.maxAmount) {
    throw guardrailFailed(
      `${baseUnitsToUsdc(amount)} USDC exceeds this orchestrator's ceiling of ` +
        `${baseUnitsToUsdc(config.maxAmount)} USDC.`,
      "intent",
      "Raise LETHE_MAX_AMOUNT_USDC if that is deliberate.",
    );
  }
  if (config.settlement === "cctp" && amount > HYPERCORE_TESTNET_MAX) {
    throw guardrailFailed(
      `Circle caps testnet HyperCore transfers at ${baseUnitsToUsdc(HYPERCORE_TESTNET_MAX)} USDC.`,
      "intent",
    );
  }

  // --- 3. Destination -----------------------------------------------------
  const destination = await decryptDestination(request.destination, deps);

  // --- 4. Relay -----------------------------------------------------------
  // The flow id is needed before the relay, because relay selection is
  // deterministic in it — a restart must pick the same relay, since the choice
  // is baked into `hookData` and we poll that one account.
  const flowId = `f_${tee.computeFlowId(
    `${request.network}|${amount}|${destination.address}|${randomBytes(16).toString("hex")}`,
  )}`;

  const relay = reserveRelay(keys, flowId);

  if (config.settlement === "filler") {
    return createFillerIntent({
      deps,
      flowId,
      network: request.network,
      amount,
      destination,
      filler: relay.address,
    });
  }

  // --- 5 and 6. PREFLIGHT -------------------------------------------------
  await preflight(destination.address, request.network, "the destination");
  const relayProof = await preflight(relay.address, request.network, "the relay");

  // --- 7. Quote and plan --------------------------------------------------
  const fresh = await keys.freshWallet(flowId);
  const feeQuote = await quoteFees({ network: request.network });

  const plan = planOrRefuse(() =>
    buildBridgePlan({
      network: request.network,
      amount,
      owner: fresh.publicKey,
      // The relay, not the destination. The destination never touches Solana.
      hyperCoreRecipient: relay.address,
      destinationDex: config.destinationDex,
      feeQuote,
      preflight: relayProof,
      recipientIsNew: relayProof.recipientIsNew,
    }),
  );

  // --- Persist before returning ------------------------------------------
  // The record exists on disk before the user is told where to send money. The
  // alternative — hand out a fresh wallet address and remember it in memory —
  // loses the flow entirely if the process restarts in the next second.
  const now = new Date();
  const record: FlowRecord = {
    schema: 1,
    flowId,
    network: request.network,
    amount: amount.toString(),
    destination: destination.address,
    destinationWasEncrypted: destination.encrypted,
    relay: relay.address,
    freshWallet: fresh.publicKey.toBase58(),
    destinationDex: config.destinationDex,
    quote: {
      maxFee: plan.maxFee.toString(),
      netAmount: plan.summary.netAmount.toString(),
      estimatedCredited: plan.summary.estimatedCredited.toString(),
    },
    settlement: "cctp",
    step: "intent",
    status: "running",
    // The user has deposited into the pool by now (step 1 precedes step 2), but
    // nothing we did has moved anything.
    fundsLocation: "pool",
    signatures: {},
    steps: [],
    error: null,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + config.intentTtlMs).toISOString(),
  };

  await store.create(record);

  logger.flow(flowId, "intent", "Intent accepted.", {
    amount: baseUnitsToUsdc(amount),
    encrypted: destination.encrypted,
    estimatedCredited: baseUnitsToUsdc(plan.summary.estimatedCredited),
  });

  return {
    flowId,
    freshWallet: record.freshWallet,
    relay: relay.address,
    expiresAt: record.expiresAt,
    quote: {
      maxFee: plan.maxFee.toString(),
      estimatedCredited: plan.summary.estimatedCredited.toString(),
    },
  };
}

// ---------------------------------------------------------------------------
// Filler route (LETHE_SETTLEMENT=filler) — see filler.ts
// ---------------------------------------------------------------------------

/**
 * The filler-route intent. Same record, same response, different checks:
 * existence and inventory on the network the filler pays on, and a flat filler
 * quote instead of a CCTP plan. Both checks run before the user signs.
 */
async function createFillerIntent(args: {
  deps: IntentDeps;
  flowId: string;
  network: "devnet" | "mainnet";
  amount: bigint;
  destination: { address: string; encrypted: boolean };
  filler: string;
}): Promise<IntentResponse> {
  const { deps, flowId, network, amount, destination, filler } = args;
  const { config, keys, store } = deps;

  if (config.fillerDirect) {
    const busy = directFlowInFlight(store.list(), flowId);
    if (busy) throw directBusy(busy);
  }

  let quote;
  try {
    quote = fillerQuote(amount, config.fillerFee);
  } catch (cause) {
    throw guardrailFailed(describeCause(cause), "intent", "Send more, or lower the filler fee.");
  }

  let check;
  try {
    check = await fillerPreflight({
      network,
      destination: destination.address,
      filler,
      netAmount: BigInt(quote.netAmount),
      committed: committedToOtherFlows(store.list(), flowId),
      allowUnready: config.fillerAllowUnready,
    });
  } catch (cause) {
    if (cause instanceof LetheError) {
      throw new ApiError(
        400,
        "preflight_failed",
        `${cause.message} Refused before anything was signed; nothing has moved.`,
        "preflight",
        { cause, recoverable: true, ...(cause.hint ? { hint: cause.hint } : {}) },
      );
    }
    throw new ApiError(
      502,
      "preflight_failed",
      `Could not reach Hyperliquid to check the destination and the filler: ` +
        `${cause instanceof Error ? cause.message : String(cause)}. Refusing to continue.`,
      "preflight",
      { cause, recoverable: true },
    );
  }
  for (const warning of check.warnings) {
    logger.warn(
      `[filler] ${flowId}: ${warning} Accepted only because LETHE_FILLER_ALLOW_UNREADY=true ` +
        "on devnet. Step 6 re-checks and stops the flow there, with the USDC at the filler " +
        `on Solana; once fixed, POST /v1/flows/${flowId}/resume completes it.`,
    );
  }

  const fresh = await keys.freshWallet(flowId);
  const now = new Date();
  const record: FlowRecord = {
    schema: 1,
    flowId,
    network,
    amount: amount.toString(),
    destination: destination.address,
    destinationWasEncrypted: destination.encrypted,
    relay: filler,
    freshWallet: fresh.publicKey.toBase58(),
    destinationDex: config.destinationDex,
    quote,
    settlement: "filler",
    fillerDelivery: config.fillerDirect ? "direct" : "fresh",
    step: "intent",
    status: "running",
    fundsLocation: "wallet-a",
    signatures: {},
    steps: [],
    error: null,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + config.intentTtlMs).toISOString(),
  };
  await store.create(record);

  logger.flow(flowId, "intent", "Intent accepted (filler route).", {
    amount: baseUnitsToUsdc(amount),
    encrypted: destination.encrypted,
    estimatedCredited: baseUnitsToUsdc(BigInt(quote.estimatedCredited)),
  });

  return {
    flowId,
    freshWallet: record.freshWallet,
    relay: filler,
    expiresAt: record.expiresAt,
    quote: { maxFee: quote.maxFee, estimatedCredited: quote.estimatedCredited },
  };
}

// ---------------------------------------------------------------------------

interface IntentRequest {
  destination: string;
  amount: string;
  network: "devnet" | "mainnet";
}

export function parseIntentBody(body: unknown): IntentRequest {
  if (typeof body !== "object" || body === null) {
    throw invalidRequest("Expected a JSON object with { destination, amount, network }.");
  }
  const candidate = body as Record<string, unknown>;

  const destination = candidate.destination;
  if (typeof destination !== "string" || destination.trim() === "") {
    throw invalidRequest(
      "`destination` must be a string: either a 20-byte 0x HyperCore address, or the hex " +
        "of an ECIES ciphertext encrypted to the key published at /v1/health.",
    );
  }

  const amount = candidate.amount;
  if (typeof amount !== "string" || !/^\d+$/.test(amount)) {
    throw invalidRequest(
      '`amount` must be a decimal string of USDC base units, e.g. "25000000" for 25 USDC. ' +
        "Money is an integer in base units everywhere in this system — never a float.",
    );
  }

  const network = candidate.network;
  if (network !== "devnet" && network !== "mainnet") {
    throw invalidRequest('`network` must be "devnet" or "mainnet".');
  }

  return { destination: destination.trim(), amount, network };
}

function parseAmount(amount: string): bigint {
  const value = BigInt(amount);
  if (value <= 0n) throw invalidRequest(`\`amount\` must be positive, got ${amount}.`);
  return value;
}

/** Reserve a relay from the pre-activated pool, or explain why we cannot. */
function reserveRelay(keys: OrchestratorKeys, flowId: string): RelaySigner {
  try {
    return selectRelay(keys.relays, flowId);
  } catch (cause) {
    throw guardrailFailed(
      cause instanceof Error ? cause.message : String(cause),
      "intent",
      "Activate one HyperCore account (1 USDC, once) and put its address in LETHE_RELAY_POOL.",
    );
  }
}

/**
 * Build the bridge plan now, before the user commits.
 *
 * `buildBridgePlan` is where the fee stack, the testnet cap and the
 * activation-fee arithmetic are all enforced. Discovering at step 5 that the
 * amount is too small to deliver anything — with USDC already in the fresh
 * wallet — is a bad afternoon, so we fail here instead.
 */
function planOrRefuse<T>(build: () => T): T {
  try {
    return build();
  } catch (cause) {
    throw guardrailFailed(cause instanceof Error ? cause.message : String(cause), "intent");
  }
}

async function decryptDestination(
  ciphertextHex: string,
  deps: IntentDeps,
): Promise<{ address: string; encrypted: boolean }> {
  const { tee, config } = deps;

  let result: { address: string; encrypted: boolean };
  try {
    result = await tee.decryptDestination(ciphertextHex);
  } catch (cause) {
    throw invalidRequest(
      `Could not read the destination: ${cause instanceof Error ? cause.message : String(cause)} ` +
        "Encrypt a 20-byte address to the key published at GET /v1/health, or send the bare " +
        "address during development.",
    );
  }

  if (!result.encrypted && tee.isHardwareBacked && !config.allowUnencryptedDestination) {
    throw new ApiError(
      400,
      "invalid_request",
      "The destination arrived in plaintext. On hardware-backed keys that is refused: the " +
        "point of ADR-0009's property P3 is that the destination is unreadable to every hop " +
        "between the user and the enclave, and a plaintext field makes the enclave " +
        "pointless. ECIES-encrypt it to the key published at GET /v1/health.",
      "intent",
      { hint: "Set LETHE_ALLOW_UNENCRYPTED_DESTINATION=true only to debug." },
    );
  }

  if (!result.encrypted) {
    // Loud, deliberately. Two of the three TEE modes provide no privacy at all,
    // and a privacy product that is silently not private is the worst failure
    // mode available to us.
    logger.warn(
      "A destination arrived UNENCRYPTED. This path provides no confidentiality in " +
        "transit — development only.",
      { teeMode: tee.mode },
    );
  }

  return result;
}

/**
 * Run PREFLIGHT and translate a refusal into a 400.
 *
 * `PreflightFailedError`'s message is four sentences long and explains the
 * silent-failure trap. It is passed through verbatim — that message is the only
 * thing standing between a user with a typo and an unrecoverable burn.
 */
async function preflight(address: string, network: "devnet" | "mainnet", what: string) {
  try {
    return await preflightRecipient({ network, address });
  } catch (cause) {
    if (cause instanceof PreflightFailedError) {
      throw new ApiError(
        400,
        "preflight_failed",
        `PREFLIGHT refused ${what}. ${cause.message}`,
        "preflight",
        {
          cause,
          recoverable: true,
        },
      );
    }
    throw new ApiError(
      502,
      "preflight_failed",
      `PREFLIGHT could not reach Hyperliquid to check ${what}: ` +
        `${cause instanceof Error ? cause.message : String(cause)}. Refusing to continue — ` +
        "an unverified recipient is how USDC gets burned into a hole.",
      "preflight",
      { cause, recoverable: true },
    );
  }
}

function describeCause(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/** Direct delivery admits one flow in flight; see `directFlowInFlight`. */
export function directBusy(busy: string): ApiError {
  return new ApiError(
    409,
    "flow_conflict",
    `Another transfer (${busy}) is being delivered to the filler. Direct delivery tells ` +
      "transfers apart by the filler's balance, so they run one at a time. Nothing has been " +
      "signed; try again in a few seconds.",
    "intent",
    { recoverable: true },
  );
}
