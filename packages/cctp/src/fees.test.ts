import { describe, expect, it } from "vitest";
import { CCTP_FINALITY } from "@silentrail/config";
import { computeMaxFee, netAmountAfterFees, selectFeeQuote } from "./fees.js";

/** Shape taken from Circle's documented example response. */
const IRIS_RESPONSE = [
  {
    finalityThreshold: 1000,
    minimumFee: 1,
    forwardFee: { low: 200000, med: 216109, high: 250000 },
  },
  {
    finalityThreshold: 2000,
    minimumFee: 0,
    forwardFee: { low: 200000, med: 216109, high: 250000 },
  },
];

/**
 * The ACTUAL mainnet payload for route 5 -> 19, captured 2026-11-26 by
 * `spikes/02-cctp-fees-quote.ts` (see OQ-4 in docs/03-open-questions.md).
 *
 * Kept verbatim so that a change in Circle's response shape breaks a test
 * rather than a transfer. Note the real forward fee is ~0.236 USDC, not the
 * 0.216 in Circle's worked example — fees are dynamic, so never hardcode one in
 * product code and never show a user a figure that did not come from a live
 * quote.
 */
const IRIS_RESPONSE_LIVE = [
  {
    finalityThreshold: 1000,
    minimumFee: 1,
    forwardFee: { low: 225087, med: 236070, high: 247053 },
  },
  {
    finalityThreshold: 2000,
    minimumFee: 0,
    forwardFee: { low: 225087, med: 236070, high: 247053 },
  },
];

describe("selectFeeQuote — against the real captured payload", () => {
  it("parses the live mainnet response for Solana -> HyperEVM", () => {
    const quote = selectFeeQuote(IRIS_RESPONSE_LIVE, CCTP_FINALITY.FAST, "med");
    expect(quote).toMatchObject({
      finalityThreshold: 1000,
      protocolFeeBps: 1,
      forwardFee: 236_070n,
    });
    // 1 bp of 10 USDC = 1000, plus the forward fee.
    expect(computeMaxFee(10_000_000n, quote)).toBe(237_070n);
  });

  it("confirms the Solana route carries a protocol fee that the Arbitrum route does not", () => {
    // Arbitrum -> HyperEVM returned minimumFee: 0 with a flat 200000 forward fee.
    // Relevant if we ever take the Arbitrum fallback: it is marginally cheaper.
    const arbitrum = [
      {
        finalityThreshold: 1000,
        minimumFee: 0,
        forwardFee: { low: 200000, med: 200000, high: 200000 },
      },
    ];
    expect(selectFeeQuote(IRIS_RESPONSE_LIVE, 1000, "med").protocolFeeBps).toBe(1);
    expect(selectFeeQuote(arbitrum, 1000, "med").protocolFeeBps).toBe(0);
    expect(computeMaxFee(10_000_000n, selectFeeQuote(arbitrum, 1000, "med"))).toBe(200_000n);
  });

  it("spans about 10% between the low and high tiers", () => {
    const low = selectFeeQuote(IRIS_RESPONSE_LIVE, 1000, "low").forwardFee;
    const high = selectFeeQuote(IRIS_RESPONSE_LIVE, 1000, "high").forwardFee;
    expect(low).toBeLessThan(high);
    // Documents why `med` is our default: a real spread exists, so the tier choice matters.
    expect(Number(high - low) / Number(low)).toBeGreaterThan(0.05);
  });
});

describe("computeMaxFee", () => {
  it("reproduces Circle's worked example: 10 USDC Solana -> HyperCore", () => {
    // 1 bp of 10 USDC = 0.001 USDC = 1000 base units
    // forward fee     = 0.216109 USDC = 216109 base units
    // total           = 0.217109 USDC = 217109 base units
    const maxFee = computeMaxFee(10_000_000n, { protocolFeeBps: 1, forwardFee: 216_109n });
    expect(maxFee).toBe(217_109n);
  });

  it("rounds the protocol fee up, never down", () => {
    // 1 bp of 1 base unit is 0.0001 base units -> must round to 1, not 0.
    expect(computeMaxFee(1n, { protocolFeeBps: 1, forwardFee: 0n })).toBe(1n);
    // 1 bp of 10000 base units is exactly 1 -> stays 1.
    expect(computeMaxFee(10_000n, { protocolFeeBps: 1, forwardFee: 0n })).toBe(1n);
    // 1 bp of 10001 base units is 1.0001 -> rounds to 2.
    expect(computeMaxFee(10_001n, { protocolFeeBps: 1, forwardFee: 0n })).toBe(2n);
  });

  it("is just the forward fee at a zero-bp threshold", () => {
    expect(computeMaxFee(10_000_000n, { protocolFeeBps: 0, forwardFee: 200_000n })).toBe(200_000n);
  });

  it("rejects a non-positive amount", () => {
    expect(() => computeMaxFee(0n, { protocolFeeBps: 1, forwardFee: 0n })).toThrow(/positive/);
    expect(() => computeMaxFee(-1n, { protocolFeeBps: 1, forwardFee: 0n })).toThrow(/positive/);
  });
});

describe("netAmountAfterFees", () => {
  it("subtracts the fee", () => {
    expect(netAmountAfterFees(10_000_000n, 217_109n)).toBe(9_782_891n);
  });

  it("refuses a transfer that would deliver nothing", () => {
    expect(() => netAmountAfterFees(200_000n, 217_109n)).toThrow(/Nothing would arrive/);
    expect(() => netAmountAfterFees(217_109n, 217_109n)).toThrow(/Nothing would arrive/);
  });
});

describe("selectFeeQuote", () => {
  it("picks the fast-transfer entry", () => {
    const quote = selectFeeQuote(IRIS_RESPONSE, CCTP_FINALITY.FAST, "med");
    expect(quote.finalityThreshold).toBe(1000);
    expect(quote.protocolFeeBps).toBe(1);
    expect(quote.forwardFee).toBe(216_109n);
  });

  it("picks the standard-transfer entry", () => {
    const quote = selectFeeQuote(IRIS_RESPONSE, CCTP_FINALITY.STANDARD, "low");
    expect(quote.protocolFeeBps).toBe(0);
    expect(quote.forwardFee).toBe(200_000n);
  });

  it("accepts a bare object as well as an array", () => {
    expect(selectFeeQuote(IRIS_RESPONSE[0], 1000, "high").forwardFee).toBe(250_000n);
  });

  it("refuses to proceed when forwardFee is absent", () => {
    // This is the dangerous case: without forward=true the response looks fine
    // but maxFee would be under-committed and the transfer would fail.
    expect(() => selectFeeQuote([{ finalityThreshold: 1000, minimumFee: 1 }], 1000, "med")).toThrow(
      /no forwardFee/,
    );
  });

  it("reports the thresholds it did find when the requested one is missing", () => {
    expect(() => selectFeeQuote(IRIS_RESPONSE, 3000, "med")).toThrow(/\[1000, 2000\]/);
  });
});
