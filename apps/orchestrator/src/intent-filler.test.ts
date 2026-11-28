/**
 * Step 2 on the filler route. Offline: Hyperliquid testnet is a stubbed
 * `fetch`, the TEE a mock that reads the destination in plaintext.
 */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair } from "@solana/web3.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OrchestratorConfig } from "./config.js";
import { ApiError } from "./errors.js";
import { createIntent, type IntentDeps } from "./intent.js";
import type { OrchestratorKeys } from "./keys.js";
import { FlowStore } from "./store.js";

const DESTINATION = "0x1111111111111111111111111111111111111111";
const FILLER = "0x2222222222222222222222222222222222222222";

const config = {
  network: "devnet",
  allowMainnet: false,
  allowUnencryptedDestination: true,
  minAmount: 5_000_000n,
  maxAmount: 100_000_000n,
  intentTtlMs: 900_000,
  destinationDex: 0,
  settlement: "filler",
  fillerFee: 100_000n,
  fillerAllowUnready: false,
} as unknown as OrchestratorConfig;

const keys = {
  relays: [{ address: FILLER, privateKeyHex: "11".repeat(32) }],
  freshWallet: () => Promise.resolve(Keypair.generate()),
} as unknown as OrchestratorKeys;

const tee = {
  mode: "mock",
  isHardwareBacked: false,
  computeFlowId: (input: string) => Buffer.from(input).toString("hex").slice(0, 16),
  decryptDestination: (address: string) => Promise.resolve({ address, encrypted: false }),
} as unknown as IntentDeps["tee"];

/** Hyperliquid testnet: whether the destination exists, and what the filler can send. */
function hyperliquid(state: { exists: boolean; withdrawable: string }) {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
    asked.push(String(url));
    const body = JSON.parse(String(init?.body)) as { type: string };
    const answer =
      body.type === "preTransferCheck"
        ? { userExists: state.exists, isSanctioned: false, fee: "0", userHasSentTx: true }
        : { withdrawable: state.withdrawable };
    return new Response(JSON.stringify(answer));
  });
  return asked;
}

let dir: string;
let store: FlowStore;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lethe-intent-filler-"));
  store = await FlowStore.open(dir);
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(dir, { recursive: true, force: true });
});

const body = { destination: DESTINATION, amount: "5000000", network: "devnet" };

describe("createIntent on the filler route", () => {
  it("quotes the amount minus the filler fee and records the route on the flow", async () => {
    const asked = hyperliquid({ exists: true, withdrawable: "50.0" });

    const response = await createIntent(body, { config, keys, tee, store });

    expect(response.relay).toBe(FILLER);
    expect(response.quote).toEqual({ maxFee: "0", estimatedCredited: "4900000" });
    const record = store.get(response.flowId);
    expect(record?.settlement).toBe("filler");
    expect(record?.fundsLocation).toBe("wallet-a");
    expect(record?.quote.netAmount).toBe("4900000");
    // Hyperliquid testnet, the network the filler pays on.
    expect(asked.every((url) => url.includes("testnet"))).toBe(true);
  });

  it("refuses before anyone signs when the filler cannot pay", async () => {
    hyperliquid({ exists: true, withdrawable: "1.0" });

    const failure = await createIntent(body, { config, keys, tee, store }).catch(
      (cause: unknown) => cause,
    );

    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).status).toBe(400);
    expect((failure as ApiError).code).toBe("preflight_failed");
    expect((failure as ApiError).message).toMatch(/Refused before anything was signed/);
    expect(store.list()).toHaveLength(0);
  });

  it("reports a fee that swallows the amount as a guardrail, not a preflight failure", async () => {
    hyperliquid({ exists: true, withdrawable: "50.0" });
    const greedy = { ...config, fillerFee: 5_000_000n } as OrchestratorConfig;

    const failure = await createIntent(body, { config: greedy, keys, tee, store }).catch(
      (cause: unknown) => cause,
    );

    expect((failure as ApiError).code).toBe("guardrail_failed");
  });

  it("does not apply Circle's testnet cap to a route that never burns", async () => {
    hyperliquid({ exists: true, withdrawable: "100000.0" });
    const large = { ...config, maxAmount: 50_000_000_000n } as OrchestratorConfig;

    const response = await createIntent(
      { ...body, amount: "20000000000" },
      { config: large, keys, tee, store },
    );
    expect(store.get(response.flowId)?.settlement).toBe("filler");
  });
});
