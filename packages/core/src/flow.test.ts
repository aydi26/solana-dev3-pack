import { describe, expect, it } from "vitest";
import { loadConfig, usdcToBaseUnits, type SilentRailConfig } from "@silentrail/config";
import { checkGuardrails } from "./flow.js";
import { GuardrailError } from "./errors.js";

function config(overrides: Partial<SilentRailConfig> = {}): SilentRailConfig {
  return {
    ...loadConfig({ SOLANA_KEYPAIR_PATH: "/tmp/id.json" }),
    ...overrides,
  };
}

describe("checkGuardrails", () => {
  it("accepts a sane devnet amount", () => {
    expect(() => checkGuardrails(config(), usdcToBaseUnits("5"))).not.toThrow();
  });

  it("rejects a non-positive amount", () => {
    expect(() => checkGuardrails(config(), 0n)).toThrow(GuardrailError);
    expect(() => checkGuardrails(config(), -1n)).toThrow(GuardrailError);
  });

  it("enforces the configured ceiling", () => {
    // The demo wallet holds about ten dollars; this stops a misplaced decimal
    // from trying to move a thousand.
    expect(() =>
      checkGuardrails(config({ maxAmount: usdcToBaseUnits("10") }), usdcToBaseUnits("1000")),
    ).toThrow(/exceeds the configured ceiling/);
  });

  it("refuses mainnet without the explicit opt-in", () => {
    expect(() =>
      checkGuardrails(config({ network: "mainnet", allowMainnet: false }), usdcToBaseUnits("1")),
    ).toThrow(/SILENTRAIL_ALLOW_MAINNET/);
  });

  it("refuses to run with no way to pay wallet B's fees", () => {
    // The only two acceptable answers are gasless mode or a dedicated sponsor.
    // "Wallet A funds wallet B" is not on the list and never will be.
    expect(() =>
      checkGuardrails(config({ gasless: false, feePayerKeypairPath: null }), usdcToBaseUnits("1")),
    ).toThrow(/must never fund it/);
  });

  it("accepts gasless off when a sponsor is configured", () => {
    expect(() =>
      checkGuardrails(
        config({ gasless: false, feePayerKeypairPath: "/tmp/sponsor.json" }),
        usdcToBaseUnits("5"),
      ),
    ).not.toThrow();
  });

  it("enforces the gasless minimum amount", () => {
    expect(() => checkGuardrails(config({ gasless: true }), usdcToBaseUnits("0.1"))).toThrow(
      /Gasless mode requires at least 0.5 USDC/,
    );
  });

  it("refuses an amount the fee stack would swallow", () => {
    // ~1.84 USDC of fees across four legs. 2 USDC "works" and delivers crumbs,
    // which reads as a bug to the user.
    expect(() => checkGuardrails(config(), usdcToBaseUnits("2"))).toThrow(
      /below the 5 USDC minimum/,
    );
    expect(() => checkGuardrails(config(), usdcToBaseUnits("5"))).not.toThrow();
  });

  it("spells out the fee arithmetic in the refusal", () => {
    // The message has to teach, not just refuse — the floor is non-obvious.
    expect(() => checkGuardrails(config(), usdcToBaseUnits("1"))).toThrow(
      /gasless relay.*CCTP.*activation/s,
    );
  });
});
