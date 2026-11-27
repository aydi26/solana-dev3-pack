/**
 * Engine idempotency. Offline: the pipeline body is replaced by a controlled
 * fake so that what is under test is the *guard*, not the network.
 */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair } from "@solana/web3.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FlowEngine, type EngineDeps } from "./engine.js";
import { ApiError } from "./errors.js";
import type { OrchestratorConfig } from "./config.js";
import type { OrchestratorKeys } from "./keys.js";
import { FlowStore, type FlowRecord } from "./store.js";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lethe-engine-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A driver we can hold open, so "already running" is observable. */
class TestEngine extends FlowEngine {
  calls = 0;
  private release: (() => void) | null = null;

  protected override async drive(flowId: string): Promise<void> {
    void flowId;
    this.calls += 1;
    await new Promise<void>((resolve) => {
      this.release = resolve;
    });
  }

  finish(): void {
    this.release?.();
    this.release = null;
  }
}

const config = {
  network: "devnet",
  gasless: true,
  magicblockPaymentsUrl: "https://example.invalid",
  destinationDex: 0,
} as unknown as OrchestratorConfig;

const keys: OrchestratorKeys = {
  sponsor: null,
  relays: [{ address: "0x2222222222222222222222222222222222222222", privateKeyHex: null }],
  freshWallet: () => Promise.resolve(Keypair.generate()),
  provenance: { sponsor: "absent", relay: "address-only", freshWallet: "mock-derived" },
};

function record(flowId: string, overrides: Partial<FlowRecord> = {}): FlowRecord {
  const now = new Date().toISOString();
  return {
    schema: 1,
    flowId,
    network: "devnet",
    amount: "25000000",
    destination: "0x1111111111111111111111111111111111111111",
    destinationWasEncrypted: true,
    relay: "0x2222222222222222222222222222222222222222",
    freshWallet: Keypair.generate().publicKey.toBase58(),
    destinationDex: 0,
    quote: { maxFee: "237070", netAmount: "24762930", estimatedCredited: "24762930" },
    step: "intent",
    status: "running",
    fundsLocation: "pool",
    signatures: {},
    steps: [],
    error: null,
    createdAt: now,
    updatedAt: now,
    expiresAt: new Date(Date.now() + 900_000).toISOString(),
    ...overrides,
  };
}

async function setup(records: FlowRecord[]): Promise<{ engine: TestEngine; store: FlowStore }> {
  const store = await FlowStore.open(dir);
  for (const entry of records) await store.create(entry);
  const deps: EngineDeps = { config, keys, store };
  return { engine: new TestEngine(deps), store };
}

describe("FlowEngine.start", () => {
  it("starts exactly one driver however many times it is called", async () => {
    const { engine } = await setup([record("f_a")]);

    const first = engine.start("f_a");
    const second = engine.start("f_a");
    const third = engine.start("f_a");

    expect(engine.calls).toBe(1);
    expect(first.started).toBe(true);
    expect(second.started).toBe(false);
    expect(third.started).toBe(false);

    engine.finish();
  });

  it("reports the step it is driving towards", async () => {
    const { engine } = await setup([record("f_a")]);
    expect(engine.start("f_a").step).toBe("unshield");
    engine.finish();
  });

  it("re-enters at the first step that has not succeeded", async () => {
    const { engine, store } = await setup([record("f_a")]);

    await store.claimStep("f_a", "unshield");
    await store.completeStep("f_a", "unshield", { signature: "u" });
    await store.claimStep("f_a", "bridge");
    await store.completeStep("f_a", "bridge", { signature: "b" });

    expect(engine.start("f_a").step).toBe("poll");
    engine.finish();
  });

  it("refuses an unknown flow", async () => {
    const { engine } = await setup([]);
    expect(() => engine.start("f_nope")).toThrow(ApiError);
    try {
      engine.start("f_nope");
    } catch (cause) {
      expect((cause as ApiError).code).toBe("flow_not_found");
      expect((cause as ApiError).status).toBe(404);
    }
  });

  it("does not restart a failed flow automatically", async () => {
    const { engine, store } = await setup([record("f_a")]);
    await store.claimStep("f_a", "bridge");
    await store.failStep("f_a", "bridge", "Iris refused the quote", "fresh-wallet");

    expect(() => engine.start("f_a")).toThrow(/failed at bridge/);
    expect(engine.calls).toBe(0);
  });

  it("does not re-drive a finished flow", async () => {
    const { engine, store } = await setup([record("f_a")]);
    await store.claimStep("f_a", "forward");
    await store.completeStep("f_a", "forward", { status: "done" });

    const result = engine.start("f_a");
    expect(result.started).toBe(false);
    expect(engine.calls).toBe(0);
  });

  it("refuses a flow whose money step is in doubt after a restart", async () => {
    const store = await FlowStore.open(dir);
    await store.create(record("f_a"));
    await store.claimStep("f_a", "bridge");

    // A different process: the in-flight marker is in memory, not on disk.
    const reopened = await FlowStore.open(dir);
    const engine = new TestEngine({ config, keys, store: reopened });

    expect(() => engine.start("f_a")).toThrow(/never recorded an outcome/);
    expect(engine.calls).toBe(0);
  });

  it("refuses an expired flow that has not started moving funds", async () => {
    const { engine } = await setup([
      record("f_old", { expiresAt: new Date(Date.now() - 1000).toISOString() }),
    ]);
    expect(() => engine.start("f_old")).toThrow(/expired/);
  });

  it("still resumes an expired flow once the funds are already moving", async () => {
    // Expiry protects the user from redistributing to a stale fresh wallet. It
    // must never strand money that is already past step 4.
    const { engine, store } = await setup([
      record("f_old", { expiresAt: new Date(Date.now() - 1000).toISOString() }),
    ]);
    await store.claimStep("f_old", "unshield");
    await store.completeStep("f_old", "unshield", { signature: "u" });

    expect(engine.start("f_old").step).toBe("bridge");
    engine.finish();
  });
});

describe("FlowEngine.resumeAll", () => {
  it("leaves intent-stage flows alone — they are waiting on the user", async () => {
    const { engine } = await setup([record("f_a", { step: "intent" })]);
    await engine.resumeAll();
    expect(engine.calls).toBe(0);
  });

  it("resumes a flow that was mid-pipeline", async () => {
    const { engine, store } = await setup([record("f_a")]);
    await store.claimStep("f_a", "unshield");
    await store.completeStep("f_a", "unshield", { signature: "u" });

    await engine.resumeAll();
    expect(engine.calls).toBe(1);
    engine.finish();
  });

  it("marks an unresumable flow failed instead of silently dropping it", async () => {
    const store = await FlowStore.open(dir);
    await store.create(record("f_a"));
    await store.claimStep("f_a", "bridge");

    const reopened = await FlowStore.open(dir);
    const engine = new TestEngine({ config, keys, store: reopened });
    await engine.resumeAll();

    const after = reopened.get("f_a");
    expect(after?.status).toBe("failed");
    expect(after?.error).toMatch(/never recorded an outcome/);
    expect(engine.calls).toBe(0);
  });
});
