/**
 * Circle CCTP V2 fee quotes for Solana → HyperCore.
 *
 * `depositForBurnWithHook` takes a `maxFee` the sender commits to up front. Set
 * it too low and the transfer is rejected or downgraded to a slow path; set it
 * absurdly high and you overpay. So we quote first, then compute.
 *
 * Two components:
 *   1. The CCTP protocol fee — a basis-point rate on the amount, returned as
 *      `minimumFee`. For Fast Transfers out of Solana this is 1 bp (0.01%).
 *   2. The forwarding fee — a flat charge in USDC base units that pays for the
 *      HyperEVM-side gas, returned as `forwardFee` with low/med/high tiers.
 *
 * Worked example from Circle's own docs, for 10 USDC Solana → HyperCore:
 *   protocol  0.001000 USDC  (1 bp of 10)
 *   forward   0.216109 USDC  (dynamic)
 *   maxFee    0.217109 USDC
 *
 * @source https://developers.circle.com/cctp/howtos/transfer-usdc-from-solana-to-hypercore
 * @source https://developers.circle.com/cctp/howtos/transfer-usdc-from-arbitrum-to-hypercore
 */

import { CCTP_DOMAIN, CCTP_FINALITY, IRIS_API_URL, type Network } from "@silentrail/config";

export class CctpFeeError extends Error {
  override readonly name = "CctpFeeError";
}

/** Which forwarding-fee tier to commit to. */
export type FeeTier = "low" | "med" | "high";

/**
 * One entry of the Iris fees response.
 *
 * @confidence VERIFIED against the live API (sandbox and production) on
 *   2026-11-26 by `spikes/02-cctp-fees-quote.ts`. OQ-4 resolved — see
 *   docs/03-open-questions.md for the raw captured payloads.
 *
 *   Confirmed: the response is an ARRAY with one entry per finality threshold;
 *   `minimumFee` is in BASIS POINTS; `forwardFee` is in absolute USDC base units
 *   and does carry low/med/high on route 5 -> 19.
 */
export interface IrisFeeEntry {
  /** 1000 = Fast Transfer, 2000 = Standard Transfer. */
  finalityThreshold: number;
  /** Protocol fee rate in basis points. 0 means free at this threshold. */
  minimumFee: number;
  /** Flat forwarding fee tiers, in USDC base units. Absent when `forward` is off. */
  forwardFee?: Record<FeeTier, number>;
}

export interface FeeQuote {
  finalityThreshold: number;
  /** Protocol fee rate in basis points. */
  protocolFeeBps: number;
  /** Flat forwarding fee for the chosen tier, in USDC base units. */
  forwardFee: bigint;
  /** The raw entry, kept so a spike or the UI can show exactly what Circle said. */
  raw: IrisFeeEntry;
}

/**
 * Compute the `maxFee` to pass to `depositForBurnWithHook`, in USDC base units.
 *
 * Rounds the protocol fee UP. Rounding down risks a fee that Circle considers
 * insufficient, which fails the transfer; rounding up costs at most one base
 * unit — a millionth of a dollar. Pure function, unit-tested.
 */
export function computeMaxFee(
  amount: bigint,
  quote: Pick<FeeQuote, "protocolFeeBps" | "forwardFee">,
): bigint {
  if (amount <= 0n) {
    throw new CctpFeeError(`Amount must be positive, got ${amount}.`);
  }
  const bps = BigInt(quote.protocolFeeBps);
  // Ceiling division: (a * bps + 9999) / 10000
  const protocolFee = (amount * bps + 9_999n) / 10_000n;
  return protocolFee + quote.forwardFee;
}

/**
 * How much actually lands on HyperCore, before Hyperliquid's own one-time
 * activation fee for brand-new accounts.
 *
 * Use this for the number shown to the user. Showing the gross amount and then
 * crediting less is how you lose trust in a privacy product.
 */
export function netAmountAfterFees(amount: bigint, maxFee: bigint): bigint {
  const net = amount - maxFee;
  if (net <= 0n) {
    throw new CctpFeeError(
      `Fees (${maxFee}) meet or exceed the amount (${amount}). Nothing would arrive.`,
    );
  }
  return net;
}

export interface QuoteFeesOptions {
  network: Network;
  /** Source CCTP domain. Defaults to Solana. */
  sourceDomain?: number;
  /** Destination CCTP domain. Defaults to HyperEVM. */
  destinationDomain?: number;
  /** Which finality threshold to quote. Defaults to Fast Transfer. */
  finalityThreshold?: number;
  /** Which forwarding-fee tier to take. Defaults to `med`. */
  tier?: FeeTier;
  fetchImpl?: typeof fetch;
}

/**
 * Fetch a fee quote from the Iris API.
 *
 * `forward=true&hyperCoreDeposit=true` are both required: without them the
 * response omits `forwardFee` entirely and you will under-commit `maxFee`.
 */
export async function quoteFees(options: QuoteFeesOptions): Promise<FeeQuote> {
  const {
    network,
    sourceDomain = CCTP_DOMAIN.SOLANA,
    destinationDomain = CCTP_DOMAIN.HYPEREVM,
    finalityThreshold = CCTP_FINALITY.FAST,
    tier = "med",
    fetchImpl = fetch,
  } = options;

  const url =
    `${IRIS_API_URL[network]}/v2/burn/USDC/fees/${sourceDomain}/${destinationDomain}` +
    `?forward=true&hyperCoreDeposit=true`;

  const response = await fetchImpl(url, { headers: { accept: "application/json" } });
  if (!response.ok) {
    throw new CctpFeeError(
      `Iris fees request failed: ${response.status} ${response.statusText} (${url})`,
    );
  }

  const body: unknown = await response.json();
  return selectFeeQuote(body, finalityThreshold, tier);
}

/**
 * Pick the right entry out of an Iris fees response and normalise it.
 *
 * Split out from `quoteFees` so it can be unit-tested offline against captured
 * payloads. Tolerates both a bare object and an array, because the documentation
 * is not explicit about which one you get.
 */
export function selectFeeQuote(body: unknown, finalityThreshold: number, tier: FeeTier): FeeQuote {
  const entries: IrisFeeEntry[] = Array.isArray(body)
    ? (body as IrisFeeEntry[])
    : [body as IrisFeeEntry];

  const entry = entries.find((e) => e?.finalityThreshold === finalityThreshold);
  if (!entry) {
    throw new CctpFeeError(
      `No fee entry for finalityThreshold ${finalityThreshold}. ` +
        `Got thresholds: [${entries.map((e) => e?.finalityThreshold).join(", ")}].`,
    );
  }

  if (!entry.forwardFee) {
    throw new CctpFeeError(
      "Fee response has no forwardFee. The request is missing " +
        "forward=true&hyperCoreDeposit=true, or Circle does not support forwarding " +
        "on this route. Do not proceed — maxFee would be under-committed.",
    );
  }

  const forwardFee = entry.forwardFee[tier];
  if (typeof forwardFee !== "number" || !Number.isFinite(forwardFee)) {
    throw new CctpFeeError(`forwardFee.${tier} is missing or not a number.`);
  }

  return {
    finalityThreshold: entry.finalityThreshold,
    protocolFeeBps: entry.minimumFee ?? 0,
    forwardFee: BigInt(forwardFee),
    raw: entry,
  };
}
