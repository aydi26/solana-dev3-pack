import { describe, expect, it, vi } from "vitest";
import { decimalUsdcToBaseUnits, getAccountValue, waitForCredit } from "./credit.js";

const ADDRESS = "0x1111111111111111111111111111111111111111";

/** Returns a fetch stub that yields each account value in sequence. */
function stubBalances(values: (string | null)[]) {
  let i = 0;
  return vi.fn(async () => {
    const value = values[Math.min(i++, values.length - 1)];
    const body = value == null ? {} : { marginSummary: { accountValue: value } };
    return new Response(JSON.stringify(body), { status: 200 });
  }) as unknown as typeof fetch;
}

describe("decimalUsdcToBaseUnits", () => {
  it("parses what the Hyperliquid API actually returns", () => {
    // The info API speaks display units, not base units.
    expect(decimalUsdcToBaseUnits("0.0")).toBe(0n);
    expect(decimalUsdcToBaseUnits("9.78")).toBe(9_780_000n);
    expect(decimalUsdcToBaseUnits("1")).toBe(1_000_000n);
    expect(decimalUsdcToBaseUnits("1234.567891")).toBe(1_234_567_891n);
  });

  it("truncates excess precision rather than rounding up", () => {
    // Over-reporting a balance by one base unit is worse than under-reporting.
    expect(decimalUsdcToBaseUnits("1.9999999")).toBe(1_999_999n);
  });

  it("handles negative values", () => {
    expect(decimalUsdcToBaseUnits("-5.5")).toBe(-5_500_000n);
  });

  it("throws rather than silently yielding zero", () => {
    for (const bad of ["", "abc", "1e6", "1.2.3", "$5"]) {
      expect(() => decimalUsdcToBaseUnits(bad)).toThrow(/decimal USDC amount/);
    }
  });
});

describe("getAccountValue", () => {
  it("reads marginSummary.accountValue", async () => {
    const value = await getAccountValue(ADDRESS, {
      network: "mainnet",
      fetchImpl: stubBalances(["42.5"]),
    });
    expect(value).toBe(42_500_000n);
  });

  it("reports zero for an account with no margin summary", async () => {
    const value = await getAccountValue(ADDRESS, {
      network: "mainnet",
      fetchImpl: stubBalances([null]),
    });
    expect(value).toBe(0n);
  });
});

describe("waitForCredit", () => {
  const sleep = async () => {};

  it("returns as soon as the expected credit lands", async () => {
    let t = 0;
    const result = await waitForCredit({
      network: "mainnet",
      address: ADDRESS,
      expected: 9_000_000n,
      fetchImpl: stubBalances(["0.0", "0.0", "9.78"]),
      now: () => (t += 1000),
      sleep,
    });

    expect(result.credited).toBe(true);
    expect(result.balance).toBe(9_780_000n);
    expect(result.attempts).toBe(3);
  });

  it("waits for an INCREASE when the destination already has funds", async () => {
    let t = 0;
    // Destination starts at 100 USDC; a 9 USDC credit must take it to 109.
    const result = await waitForCredit({
      network: "mainnet",
      address: ADDRESS,
      expected: 9_000_000n,
      baseline: 100_000_000n,
      fetchImpl: stubBalances(["100.0", "109.0"]),
      now: () => (t += 1000),
      sleep,
    });

    expect(result.credited).toBe(true);
    expect(result.delta).toBe(9_000_000n);
  });

  it("does not mistake a pre-existing balance for a credit", async () => {
    let t = 0;
    const result = await waitForCredit({
      network: "mainnet",
      address: ADDRESS,
      expected: 9_000_000n,
      baseline: 100_000_000n,
      fetchImpl: stubBalances(["100.0"]),
      timeoutMs: 3_000,
      intervalMs: 1_000,
      now: () => (t += 1000),
      sleep,
    });

    expect(result.credited).toBe(false);
    expect(result.delta).toBe(0n);
  });

  it("RETURNS on timeout rather than throwing", async () => {
    // A timeout is ambiguous — Circle may still be attesting. Throwing would
    // imply the funds are lost. The caller decides the wording.
    let t = 0;
    const result = await waitForCredit({
      network: "mainnet",
      address: ADDRESS,
      expected: 9_000_000n,
      fetchImpl: stubBalances(["0.0"]),
      timeoutMs: 5_000,
      intervalMs: 1_000,
      now: () => (t += 1000),
      sleep,
    });

    expect(result.credited).toBe(false);
    expect(result.attempts).toBeGreaterThan(1);
  });

  it("survives a transport error mid-poll", async () => {
    let call = 0;
    const fetchImpl = vi.fn(async () => {
      call += 1;
      if (call === 1) throw new Error("ECONNRESET");
      return new Response(JSON.stringify({ marginSummary: { accountValue: "9.0" } }));
    }) as unknown as typeof fetch;

    let t = 0;
    const result = await waitForCredit({
      network: "mainnet",
      address: ADDRESS,
      expected: 9_000_000n,
      fetchImpl,
      now: () => (t += 1000),
      sleep,
    });

    // A flaky API is not a failed transfer.
    expect(result.credited).toBe(true);
  });

  it("reports progress so a CLI can show something instead of hanging", async () => {
    const polls: bigint[] = [];
    let t = 0;
    await waitForCredit({
      network: "mainnet",
      address: ADDRESS,
      expected: 9_000_000n,
      fetchImpl: stubBalances(["0.0", "5.0", "9.0"]),
      onPoll: ({ current }) => polls.push(current),
      now: () => (t += 1000),
      sleep,
    });

    expect(polls).toEqual([0n, 5_000_000n, 9_000_000n]);
  });

  it("rejects a non-positive expected credit", async () => {
    await expect(
      waitForCredit({ network: "mainnet", address: ADDRESS, expected: 0n, sleep }),
    ).rejects.toThrow(/must be positive/);
  });
});
