/**
 * The numbers on the judging surface.
 *
 * `buildFeeBreakdown` is the only place in the browser bundle that decides what
 * a user is told they will receive, and rule 2 of the component doc is that the
 * headline is the *credited* amount, never the gross. These tests pin that: the
 * credited figure is what survives three relay fees, Circle's `maxFee` and
 * Hyperliquid's activation charge, and the breakdown refuses rather than
 * reporting a number that would not arrive.
 *
 * Every constant comes from `@lethe/config` — nothing here hardcodes a fee, so
 * a change upstream shows up as a failure here rather than as a wrong number on
 * screen.
 */

import { describe, expect, it } from "vitest";
import {
  HYPERCORE_ACTIVATION_FEE,
  HYPERCORE_TESTNET_MAX,
  MAGICBLOCK_FEES,
  MIN_FLOW_AMOUNT,
  usdcToBaseUnits,
} from "@lethe/config";
import type { FeeQuote } from "@lethe/cctp";
import {
  FeeBreakdownError,
  GASLESS_LEGS,
  ROLLUP_RELAY_FEES,
  buildFeeBreakdown,
  buildFillerBreakdown,
  validateAmount,
} from "./fees.js";

/**
 * Circle's own worked example for 10 USDC Solana → HyperCore: 1 bp protocol,
 * 0.216109 USDC forwarding. See packages/cctp/src/fees.ts.
 */
const QUOTE: FeeQuote = {
  finalityThreshold: 1_000,
  protocolFeeBps: 1,
  forwardFee: 216_109n,
  raw: { finalityThreshold: 1_000, minimumFee: 1 },
};

describe("ROLLUP_RELAY_FEES", () => {
  it("counts exactly three gasless legs — DEPOSIT, REDISTRIBUTE, UNSHIELD", () => {
    expect(GASLESS_LEGS).toBe(3n);
    expect(ROLLUP_RELAY_FEES).toBe(MAGICBLOCK_FEES.GASLESS_RELAY_FEE * 3n);
  });
});

describe("buildFeeBreakdown", () => {
  it("credits gross minus every fee in the stack", () => {
    const gross = usdcToBaseUnits("10");
    const breakdown = buildFeeBreakdown({ gross, quote: QUOTE, recipientIsNew: false });

    expect(breakdown.gross).toBe(gross);
    expect(breakdown.bridgeAmount).toBe(gross - ROLLUP_RELAY_FEES);
    expect(breakdown.activationFee).toBe(0n);
    expect(breakdown.credited).toBe(breakdown.bridgeAmount - breakdown.maxFee);
    // The headline must never exceed what was sent. If this ever inverts, the
    // widget is advertising money that does not exist.
    expect(breakdown.credited).toBeLessThan(breakdown.gross);
    expect(breakdown.totalFees).toBe(breakdown.gross - breakdown.credited);
  });

  it("adds Hyperliquid's one-time charge only for an account that has never transacted", () => {
    const gross = usdcToBaseUnits("10");
    const old = buildFeeBreakdown({ gross, quote: QUOTE, recipientIsNew: false });
    const fresh = buildFeeBreakdown({ gross, quote: QUOTE, recipientIsNew: true });

    expect(fresh.activationFee).toBe(HYPERCORE_ACTIVATION_FEE);
    expect(old.credited - fresh.credited).toBe(HYPERCORE_ACTIVATION_FEE);
  });

  it("walks the rollup balance down one relay fee per leg", () => {
    const gross = usdcToBaseUnits("10");
    const b = buildFeeBreakdown({ gross, quote: QUOTE, recipientIsNew: false });
    const relay = MAGICBLOCK_FEES.GASLESS_RELAY_FEE;

    expect(b.afterDeposit).toBe(gross - relay);
    expect(b.afterHop).toBe(gross - relay * 2n);
    expect(b.bridgeAmount).toBe(gross - relay * 3n);
  });

  it("refuses an amount the relay fees alone would consume", () => {
    expect(() =>
      buildFeeBreakdown({
        gross: MAGICBLOCK_FEES.GASLESS_RELAY_FEE,
        quote: QUOTE,
        recipientIsNew: false,
      }),
    ).toThrow(FeeBreakdownError);
  });

  it("refuses an amount that would credit nothing once activation is charged", () => {
    // Enough to clear the relay fees and Circle, not enough to clear the 1 USDC
    // activation fee on top. Showing a gross number here and crediting zero is
    // exactly the trust-destroying outcome the throw exists to prevent.
    const gross = ROLLUP_RELAY_FEES + QUOTE.forwardFee + HYPERCORE_ACTIVATION_FEE;
    expect(() => buildFeeBreakdown({ gross, quote: QUOTE, recipientIsNew: true })).toThrow(
      FeeBreakdownError,
    );
  });

  it("refuses a zero or negative amount", () => {
    expect(() => buildFeeBreakdown({ gross: 0n, quote: QUOTE, recipientIsNew: false })).toThrow(
      FeeBreakdownError,
    );
  });
});

describe("validateAmount", () => {
  const max = usdcToBaseUnits("10");

  it("says nothing before an amount is typed", () => {
    expect(validateAmount(0n, "devnet", max)).toBeNull();
  });

  it("accepts the minimum exactly", () => {
    expect(validateAmount(MIN_FLOW_AMOUNT, "devnet", max)).toBeNull();
  });

  it("rejects below the minimum, where the fee stack eats the transfer", () => {
    expect(validateAmount(MIN_FLOW_AMOUNT - 1n, "devnet", max)).toContain("Minimum");
  });

  it("rejects above this build's own ceiling", () => {
    expect(validateAmount(max + 1n, "devnet", max)).toContain("caps a single transfer");
  });

  it("rejects above Circle's testnet ceiling on devnet", () => {
    const generous = HYPERCORE_TESTNET_MAX + usdcToBaseUnits("1");
    expect(validateAmount(HYPERCORE_TESTNET_MAX + 1n, "devnet", generous)).toContain("testnet");
    // Mainnet has no such cap, so the same amount passes there.
    expect(validateAmount(HYPERCORE_TESTNET_MAX + 1n, "mainnet", generous)).toBeNull();
  });
});

describe("buildFillerBreakdown", () => {
  it("delivers the full amount and charges MagicBlock's 0.1% on top, as measured on devnet", () => {
    // 2026-11-28: a 2 USDC private base → base transfer debited 2.002 from the
    // sender and delivered exactly 2 to the recipient.
    const breakdown = buildFillerBreakdown({ gross: usdcToBaseUnits("2"), fillerFee: 0n });
    expect(MAGICBLOCK_FEES.PRIVACY_FEE_BPS).toBe(10);
    expect(breakdown.privacyFee).toBe(2_000n);
    expect(breakdown.walletDebit).toBe(2_002_000n);
    expect(breakdown.bridgeAmount).toBe(2_000_000n);
    expect(breakdown.credited).toBe(2_000_000n);
    expect(breakdown.maxFee).toBe(0n);
    expect(breakdown.activationFee).toBe(0n);
    expect(breakdown.route).toBe("filler");
  });

  it("takes the filler's fee out of what is credited, not out of what is sent", () => {
    const breakdown = buildFillerBreakdown({
      gross: usdcToBaseUnits("5"),
      fillerFee: usdcToBaseUnits("0.1"),
    });
    expect(breakdown.bridgeAmount).toBe(5_000_000n);
    expect(breakdown.credited).toBe(4_900_000n);
    expect(breakdown.totalFees).toBe(5_000n + 100_000n);
  });

  it("rounds the privacy fee up, so the estimate never under-states the debit", () => {
    expect(buildFillerBreakdown({ gross: 1_001n, fillerFee: 0n }).privacyFee).toBe(2n);
  });

  it("refuses a fee that leaves nothing to credit", () => {
    expect(() => buildFillerBreakdown({ gross: 1_000_000n, fillerFee: 1_000_000n })).toThrow(
      FeeBreakdownError,
    );
  });
});

describe("parseFillerFee", () => {
  it("reads a decimal fee and falls back to 0 instead of blanking the page", async () => {
    const { parseFillerFee } = await import("./settlement.js");
    expect(parseFillerFee("0.25")).toBe(250_000n);
    expect(parseFillerFee(undefined)).toBe(0n);
    expect(parseFillerFee("not-a-number")).toBe(0n);
  });
});

describe("validateAmount on the filler route", () => {
  it("does not apply Circle's testnet cap to a route that never burns", () => {
    const big = 50_000_000_000n;
    expect(validateAmount(big, "devnet", big * 2n, "cctp")).toMatch(/Circle/);
    expect(validateAmount(big, "devnet", big * 2n, "filler")).toBeNull();
  });
});
