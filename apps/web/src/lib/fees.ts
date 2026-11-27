/**
 * The fee stack, assembled from the packages that own each number.
 *
 * Nothing here invents a constant or re-derives a rate. `computeMaxFee` and
 * `netAmountAfterFees` come from `@lethe/cctp`; the relay and activation
 * charges come from `@lethe/config`. If a number in this file is not imported,
 * that is a bug — see CONTEXT.md rule 5.
 *
 * Every amount is a `bigint` of USDC base units. Formatting happens once, at
 * render time, through `baseUnitsToUsdc`.
 */

import { computeMaxFee, netAmountAfterFees, type FeeQuote } from "@lethe/cctp";
import {
  HYPERCORE_ACTIVATION_FEE,
  HYPERCORE_TESTNET_MAX,
  MAGICBLOCK_FEES,
  MIN_FLOW_AMOUNT,
  baseUnitsToUsdc,
  type Network,
} from "@lethe/config";

/**
 * How many gasless relay charges a single flow pays.
 *
 * Three: DEPOSIT (step 1), REDISTRIBUTE (step 3), UNSHIELD (step 4). Each is a
 * MagicBlock Private Payments call made in gasless mode, and each is billed the
 * flat relay fee in USDC. The breakdown in CONTEXT.md "Known traps" counts the
 * same three.
 */
export const GASLESS_LEGS = 3n;

/** Total MagicBlock relay cost for one flow, in USDC base units. */
export const ROLLUP_RELAY_FEES: bigint = MAGICBLOCK_FEES.GASLESS_RELAY_FEE * GASLESS_LEGS;

export interface FeeBreakdown {
  /** What the user typed. */
  gross: bigint;
  /** MagicBlock gasless relay, steps 1, 3 and 4. */
  relayFees: bigint;
  /** Balance inside the rollup after DEPOSIT paid its relay fee. */
  afterDeposit: bigint;
  /** Balance on the fresh wallet after REDISTRIBUTE paid its relay fee. */
  afterHop: bigint;
  /** What is left to burn through CCTP after the rollup takes its cut. */
  bridgeAmount: bigint;
  /** Circle's protocol fee rate, in basis points, as quoted. */
  protocolFeeBps: number;
  /** Circle's flat forwarding fee for the chosen tier. */
  forwardFee: bigint;
  /** `maxFee` committed to in `depositForBurnWithHook`. */
  maxFee: bigint;
  /** Amount arriving on HyperEVM, before Hyperliquid's own charge. */
  netAmount: bigint;
  /** Hyperliquid's one-time charge for a brand-new HyperCore account. */
  activationFee: bigint;
  /** The headline. What the user should actually see on HyperCore. */
  credited: bigint;
  /** Every fee added together — the compact footer line. */
  totalFees: bigint;
}

export class FeeBreakdownError extends Error {
  override readonly name = "FeeBreakdownError";
}

/**
 * Turn a gross amount and a live quote into the numbers the UI renders.
 *
 * Throws `FeeBreakdownError` when nothing would arrive. Showing a gross number
 * and crediting less is how a transfer product loses trust, so the failure is
 * loud and the caller renders it.
 */
export function buildFeeBreakdown(options: {
  gross: bigint;
  quote: FeeQuote;
  recipientIsNew: boolean;
}): FeeBreakdown {
  const { gross, quote, recipientIsNew } = options;

  if (gross <= 0n) {
    throw new FeeBreakdownError("Enter an amount.");
  }

  const afterDeposit = gross - MAGICBLOCK_FEES.GASLESS_RELAY_FEE;
  const afterHop = afterDeposit - MAGICBLOCK_FEES.GASLESS_RELAY_FEE;
  const bridgeAmount = afterHop - MAGICBLOCK_FEES.GASLESS_RELAY_FEE;
  if (bridgeAmount <= 0n) {
    throw new FeeBreakdownError(
      "The rollup relay fees alone exceed this amount. Nothing would reach the bridge.",
    );
  }

  const maxFee = computeMaxFee(bridgeAmount, quote);
  // `netAmountAfterFees` throws when the fees meet or exceed the amount. Let it.
  const netAmount = netAmountAfterFees(bridgeAmount, maxFee);

  const activationFee = recipientIsNew ? HYPERCORE_ACTIVATION_FEE : 0n;
  const credited = netAmount - activationFee;
  if (credited <= 0n) {
    throw new FeeBreakdownError(
      "Nothing would be credited once Hyperliquid takes its one-time activation fee. " +
        "Increase the amount.",
    );
  }

  return {
    gross,
    relayFees: ROLLUP_RELAY_FEES,
    afterDeposit,
    afterHop,
    bridgeAmount,
    protocolFeeBps: quote.protocolFeeBps,
    forwardFee: quote.forwardFee,
    maxFee,
    netAmount,
    activationFee,
    credited,
    totalFees: ROLLUP_RELAY_FEES + maxFee + activationFee,
  };
}

/**
 * Product-level amount validation, before any network call.
 *
 * Returns `null` when the amount is fine, otherwise the sentence to render.
 */
export function validateAmount(amount: bigint, network: Network, maxAmount: bigint): string | null {
  if (amount <= 0n) return null;
  if (amount < MIN_FLOW_AMOUNT) {
    return (
      `Minimum is ${baseUnitsToUsdc(MIN_FLOW_AMOUNT)} USDC. ` +
      "Below that the fee stack eats most of the transfer."
    );
  }
  if (amount > maxAmount) {
    return `This build caps a single transfer at ${baseUnitsToUsdc(maxAmount)} USDC.`;
  }
  if (network === "devnet" && amount > HYPERCORE_TESTNET_MAX) {
    return `Circle caps testnet HyperCore transfers at ${baseUnitsToUsdc(HYPERCORE_TESTNET_MAX)} USDC.`;
  }
  return null;
}
