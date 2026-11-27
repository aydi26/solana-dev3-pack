import { describe, expect, it } from "vitest";
import { FAUCET, FAUCET_TOPUP } from "./addresses.js";
import {
  FAUCET_STORE_PATH_DEFAULT,
  FAUCET_TOPUP_STATE_PATH_DEFAULT,
  loadFaucetConfig,
} from "./faucet.js";

describe("loadFaucetConfig", () => {
  it("defaults to a disabled faucet, so a deployment without one still boots", () => {
    expect(loadFaucetConfig({})).toEqual({
      treasuryKeypairPath: null,
      storePath: FAUCET_STORE_PATH_DEFAULT,
      cooldownSeconds: FAUCET.COOLDOWN_SECONDS,
      usdcAmount: FAUCET.USDC_AMOUNT,
      solFallback: false,
      topup: {
        enabled: false,
        apiKey: null,
        targetUsdc: FAUCET_TOPUP.TARGET_USDC,
        intervalSeconds: FAUCET_TOPUP.DEFAULT_INTERVAL_SECONDS,
        maxConsecutiveFailures: FAUCET_TOPUP.MAX_CONSECUTIVE_FAILURES,
        statePath: FAUCET_TOPUP_STATE_PATH_DEFAULT,
      },
    });
  });

  it("dispenses 10 USDC per claim by default, not 25", () => {
    // Two MIN_FLOW_AMOUNT flows with headroom. The old 25 funded five, which
    // made a 500 USDC pot 20 claims instead of 50.
    expect(loadFaucetConfig({}).usdcAmount).toBe(10_000_000n);
  });

  it("accepts an overridden claim amount, decimals included", () => {
    expect(loadFaucetConfig({ LETHE_FAUCET_USDC_AMOUNT: "25" }).usdcAmount).toBe(25_000_000n);
    expect(loadFaucetConfig({ LETHE_FAUCET_USDC_AMOUNT: "5.5" }).usdcAmount).toBe(5_500_000n);
  });

  it("refuses a claim amount of zero, which would read as working", () => {
    expect(() => loadFaucetConfig({ LETHE_FAUCET_USDC_AMOUNT: "0" })).toThrow(/greater than zero/);
    expect(() => loadFaucetConfig({ LETHE_FAUCET_USDC_AMOUNT: "ten" })).toThrow(
      /at most 6 decimal places/,
    );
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

describe("loadFaucetConfig — the top-up bot", () => {
  it("is off by default, and enabling it alone is not enough", () => {
    expect(loadFaucetConfig({}).topup.enabled).toBe(false);
    const enabled = loadFaucetConfig({ LETHE_FAUCET_TOPUP_ENABLED: "true" }).topup;
    expect(enabled.enabled).toBe(true);
    // No key, so the bot will refuse to start and say why. Parsing does not
    // treat that as a configuration error — a half-configured convenience must
    // not stop the orchestrator from booting.
    expect(enabled.apiKey).toBeNull();
  });

  it("reads the Circle key without validating its shape", () => {
    // Deliberately not validated. A key Circle rejects produces a 403 with an
    // X-Request-Id, which is far more useful than a regex's opinion at boot.
    expect(loadFaucetConfig({ CIRCLE_API_KEY: "  TEST_API_KEY:id:secret " }).topup.apiKey).toBe(
      "TEST_API_KEY:id:secret",
    );
    expect(loadFaucetConfig({ CIRCLE_API_KEY: "   " }).topup.apiKey).toBeNull();
  });

  it("defaults the interval to the published ten-per-day budget spread evenly", () => {
    expect(FAUCET_TOPUP.DEFAULT_INTERVAL_SECONDS).toBe(86_400 / 10);
    expect(loadFaucetConfig({}).topup.intervalSeconds).toBe(8_640);
  });

  it("clamps the interval up to the hard floor rather than rejecting it", () => {
    // The floor is the whole point: a config typo must not be able to turn this
    // into a request loop against a free shared endpoint.
    for (const eager of ["0", "1", "60", "3599"]) {
      expect(
        loadFaucetConfig({ LETHE_FAUCET_TOPUP_INTERVAL_SECONDS: eager }).topup.intervalSeconds,
      ).toBe(FAUCET_TOPUP.MIN_INTERVAL_SECONDS);
    }
    expect(
      loadFaucetConfig({ LETHE_FAUCET_TOPUP_INTERVAL_SECONDS: "86400" }).topup.intervalSeconds,
    ).toBe(86_400);
  });

  it("accepts a target and a failure limit, and refuses a zero limit", () => {
    expect(loadFaucetConfig({ LETHE_FAUCET_TOPUP_TARGET_USDC: "60" }).topup.targetUsdc).toBe(
      60_000_000n,
    );
    expect(
      loadFaucetConfig({ LETHE_FAUCET_TOPUP_MAX_FAILURES: "2" }).topup.maxConsecutiveFailures,
    ).toBe(2);
    expect(() => loadFaucetConfig({ LETHE_FAUCET_TOPUP_MAX_FAILURES: "0" })).toThrow(/at least 1/);
  });
});
