import { describe, expect, it } from "vitest";
import { baseUnitsToUsdc, loadConfig, usdcToBaseUnits } from "./env.js";

const baseEnv = {
  SOLANA_KEYPAIR_PATH: "/tmp/id.json",
} satisfies NodeJS.ProcessEnv;

describe("usdcToBaseUnits", () => {
  it("converts whole and fractional amounts exactly", () => {
    expect(usdcToBaseUnits("1")).toBe(1_000_000n);
    expect(usdcToBaseUnits("0.5")).toBe(500_000n);
    expect(usdcToBaseUnits("10.000001")).toBe(10_000_001n);
    expect(usdcToBaseUnits("0.000001")).toBe(1n);
  });

  it("rejects more precision than USDC has", () => {
    expect(() => usdcToBaseUnits("0.0000001")).toThrow(/at most 6/);
  });

  it("rejects anything that is not a plain decimal", () => {
    for (const bad of ["", "abc", "1e6", "-1", "1.2.3", " 1 .5"]) {
      expect(() => usdcToBaseUnits(bad)).toThrow();
    }
  });
});

describe("baseUnitsToUsdc", () => {
  it("round-trips", () => {
    for (const value of ["1", "0.5", "10.000001", "0.000001", "1234.56"]) {
      expect(baseUnitsToUsdc(usdcToBaseUnits(value))).toBe(value);
    }
  });

  it("trims trailing zeros", () => {
    expect(baseUnitsToUsdc(1_500_000n)).toBe("1.5");
    expect(baseUnitsToUsdc(1_000_000n)).toBe("1");
    expect(baseUnitsToUsdc(0n)).toBe("0");
  });
});

describe("loadConfig", () => {
  it("defaults to devnet", () => {
    expect(loadConfig(baseEnv).network).toBe("devnet");
  });

  it("requires an explicit opt-in for mainnet", () => {
    expect(() => loadConfig({ ...baseEnv, SILENTRAIL_NETWORK: "mainnet" })).toThrow(
      /SILENTRAIL_ALLOW_MAINNET/,
    );
    expect(
      loadConfig({ ...baseEnv, SILENTRAIL_NETWORK: "mainnet", SILENTRAIL_ALLOW_MAINNET: "true" })
        .network,
    ).toBe("mainnet");
  });

  it("rejects a malformed Hyperliquid recipient", () => {
    expect(() => loadConfig({ ...baseEnv, HYPERLIQUID_RECIPIENT: "0xdeadbeef" })).toThrow(
      /20-byte 0x address/,
    );
  });

  it("maps the destination dex to the forwarder's uint32", () => {
    expect(loadConfig({ ...baseEnv, HYPERLIQUID_DESTINATION_DEX: "perps" }).destinationDex).toBe(0);
    expect(loadConfig({ ...baseEnv, HYPERLIQUID_DESTINATION_DEX: "spot" }).destinationDex).toBe(
      4_294_967_295,
    );
  });

  it("requires wallet A", () => {
    expect(() => loadConfig({})).toThrow(/SOLANA_KEYPAIR_PATH/);
  });
});
