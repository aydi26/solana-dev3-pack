/**
 * STEP 5 — BRIDGE.
 *
 * Wallet B burns USDC on Solana via CCTP V2 `depositForBurnWithHook`, targeting
 * HyperEVM (domain 19) with a `cctp-forward` hook that credits a HyperCore
 * account.
 *
 * This module splits into two halves on purpose:
 *
 *   1. `buildBridgePlan` — ALL the safety-critical logic. Fee quoting, hook
 *      encoding, address conversion, amount validation, and the invariants that
 *      stop us burning USDC into a hole. Fully implemented and tested.
 *
 *   2. `buildDepositForBurnWithHookInstruction` — the Anchor plumbing that turns
 *      a plan into a Solana instruction. NOT YET IMPLEMENTED; see the TODO.
 *
 * The split exists so the dangerous part is reviewable and testable without a
 * network, and so the remaining work is mechanical rather than judgement-laden.
 *
 * @source https://developers.circle.com/cctp/howtos/transfer-usdc-from-solana-to-hypercore
 */

import { PublicKey } from "@solana/web3.js";
import {
  CCTP_DOMAIN,
  CCTP_FINALITY,
  CCTP_FORWARDER_HYPEREVM,
  HYPERCORE_ACTIVATION_FEE,
  HYPERCORE_DEX,
  HYPERCORE_TESTNET_MAX,
  USDC_MINT,
  type Network,
} from "@silentrail/config";
import { evmAddressToSolanaPubkey } from "./address.js";
import { computeMaxFee, netAmountAfterFees, type FeeQuote } from "./fees.js";
import { encodeForwardHookData, isEvmAddress } from "./hook-data.js";

export class BridgeError extends Error {
  override readonly name = "BridgeError";
}

export class NotImplementedError extends Error {
  override readonly name = "NotImplementedError";
}

/**
 * Proof that the PREFLIGHT check ran and passed.
 *
 * Typed as a literal `true` so that a caller cannot pass a boolean they happen
 * to have lying around — the type system makes "I checked" explicit.
 */
export interface PreflightProof {
  recipientExists: true;
  checkedAt: string;
}

export interface BridgePlanInput {
  network: Network;
  /** Gross amount to burn, in USDC base units. */
  amount: bigint;
  /** Wallet B — the fresh keypair that owns the USDC and signs the burn. */
  owner: PublicKey;
  /** Destination HyperCore account, a 20-byte EVM address. */
  hyperCoreRecipient: string;
  /** Which HyperCore balance to credit. 0 = perps, 0xFFFFFFFF = spot. */
  destinationDex?: number;
  /** Quote from `quoteFees`. */
  feeQuote: FeeQuote;
  /**
   * Result of the PREFLIGHT check. **Required.**
   *
   * CCTP deposits to a HyperCore address Hyperliquid has never seen fail
   * SILENTLY — no revert, no error event, funds gone. There is no bypass flag
   * and there must never be one. See CLAUDE.md rule 2.
   */
  preflight: PreflightProof;
  /** Whether the recipient is a brand-new HyperCore account (pays activation fee). */
  recipientIsNew?: boolean;
}

/**
 * A fully validated, ready-to-sign bridge plan.
 *
 * If you hold a `BridgePlan`, the dangerous decisions have already been made
 * correctly.
 */
export interface BridgePlan {
  network: Network;
  /** USDC mint on Solana for this network. */
  burnToken: PublicKey;
  /** Gross amount burned, in base units. */
  amount: bigint;
  /** Wallet B, the burn authority. */
  owner: PublicKey;
  /** CCTP destination domain. Always HyperEVM for this flow. */
  destinationDomain: number;
  /**
   * `CctpForwarder` on HyperEVM, as a 32-byte key.
   *
   * CRITICAL: both `mintRecipient` and `destinationCaller` are this value, NOT
   * the user's address. Circle's docs warn verbatim that "incorrect values
   * result in permanently stuck funds."
   */
  mintRecipient: PublicKey;
  destinationCaller: PublicKey;
  /** Maximum fee the sender commits to, in base units. */
  maxFee: bigint;
  /** 1000 = Fast Transfer. */
  minFinalityThreshold: number;
  /** `cctp-forward` payload carrying the HyperCore recipient and dex. */
  hookData: string;
  /** Human-facing breakdown — show this before asking anyone to sign. */
  summary: BridgeSummary;
}

export interface BridgeSummary {
  grossAmount: bigint;
  protocolFeeBps: number;
  forwardFee: bigint;
  maxFee: bigint;
  /** Amount arriving on HyperEVM, before Hyperliquid's activation fee. */
  netAmount: bigint;
  /** Activation fee charged by Hyperliquid for a brand-new account. */
  activationFee: bigint;
  /** What the user should actually see credited on HyperCore. */
  estimatedCredited: bigint;
  hyperCoreRecipient: string;
  destination: "perps" | "spot";
  /** The forwarder address this plan targets, for display and audit. */
  forwarder: string;
}

/**
 * Validate everything and assemble a `BridgePlan`.
 *
 * Throws rather than warns. A loud failure here is cheap; a silent one costs the
 * whole transfer.
 */
export function buildBridgePlan(input: BridgePlanInput): BridgePlan {
  const {
    network,
    amount,
    owner,
    hyperCoreRecipient,
    destinationDex = HYPERCORE_DEX.PERPS,
    feeQuote,
    preflight,
    recipientIsNew = false,
  } = input;

  // --- Invariant 1: preflight must have passed. ----------------------------
  // Deposits to a non-existent HyperCore account fail silently. This is the
  // single most important check in the codebase.
  if (preflight?.recipientExists !== true) {
    throw new BridgeError(
      "PREFLIGHT has not confirmed the HyperCore recipient exists. Refusing to burn. " +
        "CCTP deposits to a non-existent HyperCore account fail silently and the funds " +
        "are unrecoverable. Run the preflight check first.",
    );
  }

  // --- Invariant 2: the recipient is a real EVM address. -------------------
  if (!isEvmAddress(hyperCoreRecipient)) {
    throw new BridgeError(
      `hyperCoreRecipient must be a 20-byte 0x address, got "${hyperCoreRecipient}".`,
    );
  }

  // --- Invariant 3: amount sanity. -----------------------------------------
  if (amount <= 0n) {
    throw new BridgeError(`Amount must be positive, got ${amount}.`);
  }
  if (network === "devnet" && amount > HYPERCORE_TESTNET_MAX) {
    throw new BridgeError(
      `Circle caps testnet HyperCore transfers at ${HYPERCORE_TESTNET_MAX} base units; got ${amount}.`,
    );
  }

  const maxFee = computeMaxFee(amount, feeQuote);
  const netAmount = netAmountAfterFees(amount, maxFee);

  // --- Invariant 4: something must actually arrive. ------------------------
  // A fresh HyperCore account pays Hyperliquid a one-time 1 USDC activation fee
  // that no CCTP quote accounts for. Depositing exactly 1 USDC to a new account
  // credits zero, which looks like a failure to the user.
  const activationFee = recipientIsNew ? HYPERCORE_ACTIVATION_FEE : 0n;
  const estimatedCredited = netAmount - activationFee;
  if (estimatedCredited <= 0n) {
    throw new BridgeError(
      `Nothing would be credited: net ${netAmount} base units minus Hyperliquid's ` +
        `${activationFee} activation fee for a new account. Increase the amount.`,
    );
  }

  const forwarder = CCTP_FORWARDER_HYPEREVM[network];
  const forwarderKey = evmAddressToSolanaPubkey(forwarder);
  const hookData = encodeForwardHookData({
    hyperCoreMintRecipient: hyperCoreRecipient,
    hyperCoreDestinationDex: destinationDex,
  });

  return {
    network,
    burnToken: new PublicKey(USDC_MINT[network]),
    amount,
    owner,
    destinationDomain: CCTP_DOMAIN.HYPEREVM,
    // Deliberately the same value twice. See the doc comment on these fields.
    mintRecipient: forwarderKey,
    destinationCaller: forwarderKey,
    maxFee,
    minFinalityThreshold: CCTP_FINALITY.FAST,
    hookData,
    summary: {
      grossAmount: amount,
      protocolFeeBps: feeQuote.protocolFeeBps,
      forwardFee: feeQuote.forwardFee,
      maxFee,
      netAmount,
      activationFee,
      estimatedCredited,
      hyperCoreRecipient,
      destination: destinationDex === HYPERCORE_DEX.SPOT ? "spot" : "perps",
      forwarder,
    },
  };
}

/**
 * Turn a validated plan into a Solana `TransactionInstruction`.
 *
 * TODO(leg:bridge): implement with Anchor against TokenMessengerMinterV2.
 *
 * What is needed:
 *   - The IDL for `CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe`. Fetch it from
 *     chain (`anchor idl fetch`) or vendor it from
 *     https://github.com/circlefin/solana-cctp-contracts
 *   - PDA derivations: `token_messenger`, `remote_token_messenger` (seeded by the
 *     destination domain), `token_minter`, `local_token`, `message_transmitter`,
 *     `message_sent_event_data`, `denylist_account`.
 *   - Port, do not re-derive, from Circle's own reference example:
 *     https://github.com/circlefin/solana-cctp-contracts/blob/master/examples/v2/solana.ts
 *   - The fee payer is the SPONSOR, not `plan.owner`. Wallet B holds no SOL.
 *     See docs/adr/0004-fresh-recipient-wallet-strategy.md.
 *
 * Tracked as OQ-2 in docs/03-open-questions.md and as a `demo-critical` issue.
 */
export function buildDepositForBurnWithHookInstruction(_plan: BridgePlan): never {
  throw new NotImplementedError(
    "depositForBurnWithHook instruction builder is not implemented yet. " +
      "See the TODO in packages/cctp/src/bridge.ts — it needs the TokenMessengerMinterV2 " +
      "IDL and the PDA derivations ported from circlefin/solana-cctp-contracts.",
  );
}

/** Default destination domain for this flow. Exported for readability at call sites. */
export const BRIDGE_DESTINATION_DOMAIN = CCTP_DOMAIN.HYPEREVM;

/** Default finality threshold for this flow. */
export const BRIDGE_FINALITY = CCTP_FINALITY.FAST;

/** USDC mint on Solana for a given network. */
export function burnTokenFor(network: Network): string {
  return USDC_MINT[network];
}
