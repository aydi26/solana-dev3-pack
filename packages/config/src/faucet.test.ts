import { describe, expect, it } from "vitest";
import { FAUCET } from "./addresses.js";
import { FAUCET_STORE_PATH_DEFAULT, loadFaucetConfig } from "./faucet.js";

describe("loadFaucetConfig", () => {
  it("defaults to a disabled faucet, so a deployment without one still boots", () => {
    expect(loadFaucetConfig({})).toEqual({
      treasuryKeypairPath: null,
      storePath: FAUCET_STORE_PATH_DEFAULT,
      cooldownSeconds: FAUCET.COOLDOWN_SECONDS,
      solFallback: false,
    });
  });

  it("treats an empty treasury path as unset rather than as a path", () => {
    expect(
      loadFaucetConfig({ LETHE_FAUCET_TREASURY_KEYPAIR_PATH: "   " }).treasuryKeypairPath,
    ).toBeNull();
  });

  it("trims the treasury path", () => {
    expect(
      loadFaucetConfig({ LETHE_FAUCET_TREASURY_KEYPAIR_PATH: "  ~/keys/treasury.json \n" })
        .treasuryKeypairPath,
    ).toBe("~/keys/treasury.json");
  });

  it("accepts an overridden cooldown", () => {
    expect(loadFaucetConfig({ LETHE_FAUCET_COOLDOWN_SECONDS: "60" }).cooldownSeconds).toBe(60);
    expect(loadFaucetConfig({ LETHE_FAUCET_COOLDOWN_SECONDS: "0" }).cooldownSeconds).toBe(0);
  });

  it("refuses a cooldown that is not a whole number of seconds", () => {
    for (const bad of ["-1", "1.5", "an hour", "1e3"]) {
      expect(() => loadFaucetConfig({ LETHE_FAUCET_COOLDOWN_SECONDS: bad })).toThrow(
        /whole number of seconds/,
      );
    }
  });

  it("parses the SOL fallback switch, and defaults it off", () => {
    expect(loadFaucetConfig({}).solFallback).toBe(false);
    for (const on of ["true", "1", "yes", "TRUE"]) {
      expect(loadFaucetConfig({ LETHE_FAUCET_SOL_FALLBACK: on }).solFallback).toBe(true);
    }
    for (const off of ["false", "0", "no", ""]) {
      expect(loadFaucetConfig({ LETHE_FAUCET_SOL_FALLBACK: off }).solFallback).toBe(false);
    }
    expect(() => loadFaucetConfig({ LETHE_FAUCET_SOL_FALLBACK: "maybe" })).toThrow(
      /must be true or false/,
    );
  });

  it("accepts a custom store path", () => {
    expect(
      loadFaucetConfig({ LETHE_FAUCET_STORE_PATH: "/var/lib/lethe/claims.json" }).storePath,
    ).toBe("/var/lib/lethe/claims.json");
  });
});
