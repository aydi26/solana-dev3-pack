/**
 * The filler switch. Each refusal here is a misconfiguration that would
 * otherwise surface mid-flow, with the user's USDC already moved.
 */

import { Keypair } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { ConfigurationError, loadOrchestratorConfig } from "./config.js";

const FILLER_ENV = {
  LETHE_SETTLEMENT: "filler",
  LETHE_FILLER_SOLANA_ADDRESS: Keypair.generate().publicKey.toBase58(),
  LETHE_RELAY_POOL: "0x2222222222222222222222222222222222222222",
  LETHE_RELAY_EVM_KEY_SEALED: "11".repeat(32),
};

describe("LETHE_SETTLEMENT", () => {
  it("defaults to the CCTP route, so nothing changes for an existing deployment", () => {
    expect(loadOrchestratorConfig({}).settlement).toBe("cctp");
  });

  it("loads the filler route with its defaults", () => {
    const config = loadOrchestratorConfig(FILLER_ENV);
    expect(config).toMatchObject({
      settlement: "filler",
      fillerSolanaAddress: FILLER_ENV.LETHE_FILLER_SOLANA_ADDRESS,
      fillerFee: 0n,
      fillerAllowUnready: false,
      deliveryTimeoutMs: 180_000,
      privateMaxDelayMs: 0,
    });
  });

  it("parses the filler fee and the delay as integers, never floats", () => {
    const config = loadOrchestratorConfig({
      ...FILLER_ENV,
      LETHE_FILLER_FEE_USDC: "0.25",
      LETHE_PRIVATE_MAX_DELAY_SECONDS: "30",
    });
    expect(config.fillerFee).toBe(250_000n);
    expect(config.privateMaxDelayMs).toBe(30_000);
  });

  it("rejects an unknown route", () => {
    expect(() => loadOrchestratorConfig({ LETHE_SETTLEMENT: "swap" })).toThrow(ConfigurationError);
  });

  it("refuses the filler route on mainnet", () => {
    expect(() => loadOrchestratorConfig({ ...FILLER_ENV, LETHE_NETWORK: "mainnet" })).toThrow(
      /devnet route/,
    );
  });

  it("refuses the filler route without a Solana settlement address", () => {
    expect(() =>
      loadOrchestratorConfig({ ...FILLER_ENV, LETHE_FILLER_SOLANA_ADDRESS: "" }),
    ).toThrow(/LETHE_FILLER_SOLANA_ADDRESS/);
    expect(() =>
      loadOrchestratorConfig({ ...FILLER_ENV, LETHE_FILLER_SOLANA_ADDRESS: "not-a-key" }),
    ).toThrow(/not a Solana pubkey/);
  });

  it("refuses the filler route without the key that pays step 7", () => {
    expect(() => loadOrchestratorConfig({ ...FILLER_ENV, LETHE_RELAY_EVM_KEY_SEALED: "" })).toThrow(
      /step 7 pays from it/,
    );
  });

  it("refuses a delivery delay the step 4 wait would give up on", () => {
    expect(() =>
      loadOrchestratorConfig({
        ...FILLER_ENV,
        LETHE_PRIVATE_MAX_DELAY_SECONDS: "200",
        LETHE_DELIVERY_TIMEOUT_SECONDS: "180",
      }),
    ).toThrow(/below LETHE_DELIVERY_TIMEOUT_SECONDS/);
  });
});
