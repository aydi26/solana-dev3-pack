import { describe, expect, it } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { CCTP_DOMAIN, CCTP_FORWARDER_HYPEREVM, HYPERCORE_DEX } from "@lethe/config";
import { solanaPubkeyToEvmAddress } from "./address.js";
import { buildBridgePlan, type BridgePlanInput, type PreflightProof } from "./bridge.js";
import { decodeForwardHookData } from "./hook-data.js";

const OWNER = new PublicKey("11111111111111111111111111111112");
const RECIPIENT = "0x1111111111111111111111111111111111111111";
const PASSED: PreflightProof = { recipientExists: true, checkedAt: "2026-11-26T00:00:00Z" };

function input(overrides: Partial<BridgePlanInput> = {}): BridgePlanInput {
  return {
    network: "devnet",
    amount: 10_000_000n,
    owner: OWNER,
    hyperCoreRecipient: RECIPIENT,
    feeQuote: {
      finalityThreshold: 1000,
      protocolFeeBps: 1,
      forwardFee: 216_109n,
      raw: { finalityThreshold: 1000, minimumFee: 1 },
    },
    preflight: PASSED,
    ...overrides,
  };
}

describe("buildBridgePlan — fund-safety invariants", () => {
  it("refuses to build a plan without a passed preflight", () => {
    // The whole point: no preflight, no burn. This test guards the most
    // expensive failure mode in the project.
    expect(() =>
      buildBridgePlan(
        input({ preflight: { recipientExists: false } as unknown as PreflightProof }),
      ),
    ).toThrow(/PREFLIGHT has not confirmed/);
    expect(() =>
      buildBridgePlan(input({ preflight: undefined as unknown as PreflightProof })),
    ).toThrow(/PREFLIGHT has not confirmed/);
  });

  it("points mintRecipient AND destinationCaller at the forwarder, never the user", () => {
    const plan = buildBridgePlan(input());
    const forwarder = CCTP_FORWARDER_HYPEREVM.devnet.toLowerCase();

    expect(solanaPubkeyToEvmAddress(plan.mintRecipient)).toBe(forwarder);
    expect(solanaPubkeyToEvmAddress(plan.destinationCaller)).toBe(forwarder);
    expect(plan.mintRecipient.equals(plan.destinationCaller)).toBe(true);

    // The user's address must appear ONLY in hookData.
    expect(solanaPubkeyToEvmAddress(plan.mintRecipient)).not.toBe(RECIPIENT.toLowerCase());
    expect(decodeForwardHookData(plan.hookData).hyperCoreMintRecipient).toBe(RECIPIENT);
  });

  it("targets HyperEVM domain 19", () => {
    expect(buildBridgePlan(input()).destinationDomain).toBe(CCTP_DOMAIN.HYPEREVM);
  });

  it("rejects a malformed recipient", () => {
    expect(() => buildBridgePlan(input({ hyperCoreRecipient: "0xdeadbeef" }))).toThrow(
      /20-byte 0x address/,
    );
  });

  it("rejects a non-positive amount", () => {
    expect(() => buildBridgePlan(input({ amount: 0n }))).toThrow(/positive/);
  });

  it("enforces Circle's 1000 USDC testnet cap", () => {
    expect(() => buildBridgePlan(input({ amount: 1_000_000_001n }))).toThrow(/testnet/);
    // Mainnet has no such cap.
    expect(() =>
      buildBridgePlan(input({ network: "mainnet", amount: 1_000_000_001n })),
    ).not.toThrow();
  });
});

describe("buildBridgePlan — activation fee for new accounts", () => {
  it("accounts for Hyperliquid's 1 USDC activation fee", () => {
    const plan = buildBridgePlan(input({ recipientIsNew: true }));
    expect(plan.summary.activationFee).toBe(1_000_000n);
    // 10 USDC - 0.217109 fee - 1 USDC activation
    expect(plan.summary.estimatedCredited).toBe(8_782_891n);
  });

  it("charges no activation fee for an existing account", () => {
    const plan = buildBridgePlan(input({ recipientIsNew: false }));
    expect(plan.summary.activationFee).toBe(0n);
    expect(plan.summary.estimatedCredited).toBe(9_782_891n);
  });

  it("refuses a deposit that would credit nothing to a new account", () => {
    // 1 USDC to a fresh account: CCTP fees take a slice, then the 1 USDC
    // activation fee eats the rest. The user would see zero and assume a bug.
    expect(() => buildBridgePlan(input({ amount: 1_000_000n, recipientIsNew: true }))).toThrow(
      /Nothing would be credited/,
    );
  });
});

describe("buildBridgePlan — summary", () => {
  it("reports a full, display-ready fee breakdown", () => {
    const plan = buildBridgePlan(input());
    expect(plan.summary).toMatchObject({
      grossAmount: 10_000_000n,
      protocolFeeBps: 1,
      forwardFee: 216_109n,
      maxFee: 217_109n,
      netAmount: 9_782_891n,
      destination: "perps",
      hyperCoreRecipient: RECIPIENT,
    });
  });

  it("labels the spot destination", () => {
    const plan = buildBridgePlan(input({ destinationDex: HYPERCORE_DEX.SPOT }));
    expect(plan.summary.destination).toBe("spot");
    expect(decodeForwardHookData(plan.hookData).hyperCoreDestinationDex).toBe(HYPERCORE_DEX.SPOT);
  });

  it("uses the network's USDC mint as the burn token", () => {
    expect(buildBridgePlan(input()).burnToken.toBase58()).toBe(
      "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
    );
    expect(buildBridgePlan(input({ network: "mainnet" })).burnToken.toBase58()).toBe(
      "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    );
  });

  it("commits to Fast Transfer finality", () => {
    expect(buildBridgePlan(input()).minFinalityThreshold).toBe(1000);
  });
});

describe("BridgePlan is immutable", () => {
  it("will not typecheck a mutated mintRecipient, destinationCaller or amount", () => {
    // A mutated plan is the only way a wrong forwarder or amount could reach the
    // chain, since buildBridgePlan gets them right. These @ts-expect-error
    // directives ARE the test: drop `readonly` and they become unused, which
    // fails `pnpm typecheck`.
    const plan = buildBridgePlan(input());

    // @ts-expect-error mintRecipient is readonly — see CONTEXT.md rule 3.
    plan.mintRecipient = OWNER;
    // @ts-expect-error destinationCaller is readonly.
    plan.destinationCaller = OWNER;
    // @ts-expect-error amount is readonly.
    plan.amount = 1n;
    // @ts-expect-error network is readonly — it selects the forwarder.
    plan.network = "mainnet";

    expect(plan).toBeTruthy();
  });
});
