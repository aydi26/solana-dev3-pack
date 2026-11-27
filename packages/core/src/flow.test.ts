import { describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { loadConfig, usdcToBaseUnits, type LetheConfig } from "@lethe/config";
import type * as hyperliquid from "@lethe/hyperliquid";
import { checkGuardrails, guardFreshWalletUnfunded, runFlow } from "./flow.js";
import { GuardrailError } from "./errors.js";

// PREFLIGHT is the only network call that precedes the gas-leak guard, so it is
// the only thing these tests have to stand in for. Everything after the guard
// is unreachable in the failing cases below, which is the point.
vi.mock("@lethe/hyperliquid", async (importOriginal) => {
  const actual = await importOriginal<typeof hyperliquid>();
  return {
    ...actual,
    preflightRecipient: vi.fn(async () => ({
      recipientExists: true as const,
      checkedAt: "2026-11-27T00:00:00Z",
      checkedAgainst: "mainnet" as const,
      recipientIsNew: false,
      raw: { userExists: true, isSanctioned: false, fee: "0.0", userHasSentTx: true },
    })),
  };
});

const RECIPIENT = "0x1111111111111111111111111111111111111111";
const SOME_KEY = new PublicKey("11111111111111111111111111111112");

function config(overrides: Partial<LetheConfig> = {}): LetheConfig {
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
    ).toThrow(/LETHE_ALLOW_MAINNET/);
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

describe("guardFreshWalletUnfunded — the gas-leak guard", () => {
  it("passes a wallet with zero lamports", async () => {
    await expect(guardFreshWalletUnfunded(SOME_KEY, async () => 0n)).resolves.toBeUndefined();
  });

  it("throws on ANY balance, not just a large one", async () => {
    // One lamport is enough: the leak is the existence of the A→B transaction,
    // not its size. See docs/02-privacy-model.md §3.1.
    await expect(guardFreshWalletUnfunded(SOME_KEY, async () => 1n)).rejects.toThrow(
      GuardrailError,
    );
    await expect(guardFreshWalletUnfunded(SOME_KEY, async () => 1n)).rejects.toThrow(
      /privacy property of this flow is void/,
    );
  });

  it("fails CLOSED when the balance cannot be read", async () => {
    // A privacy guard that an RPC hiccup silently disables is not a guard.
    await expect(
      guardFreshWalletUnfunded(SOME_KEY, async () => {
        throw new Error("503 Service Unavailable");
      }),
    ).rejects.toThrow(/gas-leak guard cannot run/);
  });
});

describe("runFlow wires the gas-leak guard", () => {
  function flowInput(getLamportBalance: (pubkey: PublicKey) => Promise<bigint>) {
    return {
      config: config({ hyperliquidRecipient: RECIPIENT }),
      amount: usdcToBaseUnits("5"),
      walletA: Keypair.generate(),
      getLamportBalance,
      submit: async () => {
        throw new Error("submit must never be reached: the guard precedes every transfer");
      },
    };
  }

  it("refuses the flow when wallet B already holds SOL", async () => {
    // The regression this pins: assertWalletBUnfunded was defined, exported and
    // documented in four places, and invoked from nowhere. A guard with no call
    // site is not a mitigation.
    await expect(runFlow(flowInput(async () => 5_000_000n))).rejects.toThrow(
      /already holds 5000000 lamports/,
    );
  });

  it("checks the FRESH wallet, not wallet A", async () => {
    const seen: string[] = [];
    const walletA = Keypair.generate();
    const input = {
      ...flowInput(async (pubkey: PublicKey) => {
        seen.push(pubkey.toBase58());
        return 1n;
      }),
      walletA,
    };

    await expect(runFlow(input)).rejects.toThrow(GuardrailError);
    expect(seen).toHaveLength(1);
    expect(seen[0]).not.toBe(walletA.publicKey.toBase58());
  });

  it("reports the failure against the REDISTRIBUTE step", async () => {
    const events: { step: string; status: string }[] = [];
    await expect(
      runFlow({
        ...flowInput(async () => 1n),
        onProgress: (event) => events.push({ step: event.step, status: event.status }),
      }),
    ).rejects.toThrow(GuardrailError);
    expect(events).toEqual(expect.arrayContaining([{ step: "redistribute", status: "failed" }]));
  });
});
