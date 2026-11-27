/**
 * Engine idempotency, the pre-burn balance gate, and the burn transaction.
 *
 * Offline: the pipeline body is replaced by a controlled fake so that what is
 * under test is the *guard*, not the network, and the base-layer RPC is an
 * injected fake. The burn tests stub `fetch` to throw, because a step 5 that
 * reaches the network in a unit test is a step 5 that would reach the network
 * on a laptop with no RPC and fail somewhere confusing.
 */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { USDC_MINT } from "@lethe/config";
import { associatedTokenAddress } from "@lethe/cctp";
import type { BridgePlan } from "@lethe/cctp";
import { signUsdSend } from "@lethe/hyperliquid";
import { StepError } from "@lethe/core";
import { FlowEngine, type EngineDeps, type EngineRpc, type UsdSendRequest } from "./engine.js";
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

// ---------------------------------------------------------------------------
// Step 5 — the pre-burn gate and the burn transaction
// ---------------------------------------------------------------------------

/** A fake base layer. Records what was asked of it; opens no socket. */
class FakeRpc implements EngineRpc {
  /** Token accounts whose balance was read, base58, in order. */
  readonly balanceReads: string[] = [];
  /** Raw transactions handed to `sendRawTransaction`, in order. */
  readonly sent: Buffer[] = [];

  /** Base-layer USDC the fresh wallet holds, in base units. */
  balance = "25000000";
  /** Set to make the balance read reject, as it does for an ATA that is absent. */
  missingAccount = false;
  sendRejects: Error | null = null;
  confirmRejects: Error | null = null;
  confirmError: unknown = null;

  readonly blockhash = Keypair.generate().publicKey.toBase58();
  readonly signature = "5".repeat(64);

  getLatestBlockhash(): Promise<{ blockhash: string; lastValidBlockHeight: number }> {
    return Promise.resolve({ blockhash: this.blockhash, lastValidBlockHeight: 1_000 });
  }

  getTokenAccountBalance(address: PublicKey): Promise<{ value: { amount: string } }> {
    this.balanceReads.push(address.toBase58());
    if (this.missingAccount) {
      return Promise.reject(new Error("failed to get token account balance: Invalid param"));
    }
    return Promise.resolve({ value: { amount: this.balance } });
  }

  sendRawTransaction(raw: Buffer): Promise<string> {
    if (this.sendRejects) return Promise.reject(this.sendRejects);
    this.sent.push(raw);
    return Promise.resolve(this.signature);
  }

  confirmTransaction(): Promise<{ value: { err: unknown } }> {
    if (this.confirmRejects) return Promise.reject(this.confirmRejects);
    return Promise.resolve({ value: { err: this.confirmError } });
  }
}

/**
 * Reaches the two protected members under test.
 *
 * Both are protected rather than private precisely so this is possible: the
 * fee-payer invariant and the balance gate are the two things in step 5 that
 * must never be checked for the first time against a live cluster.
 */
class BridgeHarness extends FlowEngine {
  gate(flowId: string, flow: FlowRecord, fresh: Keypair): Promise<void> {
    return this.assertFreshWalletFunded(flowId, flow, fresh);
  }

  submit(
    instruction: TransactionInstruction,
    plan: BridgePlan,
    sponsor: Keypair,
    fresh: Keypair,
    messageSentEventData: Keypair,
  ): Promise<string> {
    return this.submitBridge(instruction, plan, sponsor, fresh, messageSentEventData);
  }
}

async function harness(rpc: EngineRpc): Promise<{ engine: BridgeHarness; store: FlowStore }> {
  const store = await FlowStore.open(dir);
  return { engine: new BridgeHarness({ config, keys, store, rpc }), store };
}

/** A burn instruction shaped like the real one: three required signers. */
function burnInstruction(sponsor: Keypair, fresh: Keypair, eventData: Keypair) {
  return new TransactionInstruction({
    programId: Keypair.generate().publicKey,
    keys: [
      { pubkey: sponsor.publicKey, isSigner: true, isWritable: true },
      { pubkey: eventData.publicKey, isSigner: true, isWritable: true },
      { pubkey: fresh.publicKey, isSigner: true, isWritable: false },
    ],
    data: Buffer.alloc(0),
  });
}

/** Only `owner` is read by `submitBridge`; the rest is `buildBridgePlan`'s job. */
function planFor(owner: Keypair): BridgePlan {
  return { owner: owner.publicKey } as unknown as BridgePlan;
}

describe("FlowEngine pre-burn balance gate", () => {
  beforeEach(() => {
    // If the gate ever reaches for the MagicBlock login handshake again, this
    // is what tells us — that is OQ-1 and it must stay off the money path.
    vi.stubGlobal("fetch", () => {
      throw new Error("a unit test must not touch the network");
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads the same token account the burn will debit", async () => {
    const rpc = new FakeRpc();
    const { engine } = await harness(rpc);
    const fresh = Keypair.generate();
    const flow = record("f_a");

    await engine.gate("f_a", flow, fresh);

    // Derived with the function the CCTP instruction builder uses. A gate that
    // checked a different account would pass while the burn debited an empty one.
    const expected = associatedTokenAddress(
      fresh.publicKey,
      new PublicKey(USDC_MINT.devnet),
    ).toBase58();
    expect(rpc.balanceReads).toEqual([expected]);
  });

  it("verifies the funds without the auth-gated private-balance read (OQ-1)", async () => {
    // The whole point of the base-layer gate: `POST /v1/spl/login` answers 422
    // and `getPrivateBalance` is the only call in the pipeline that needs its
    // bearer token. The stubbed `fetch` above throws, so a gate that still
    // authenticated could not reach this assertion.
    const rpc = new FakeRpc();
    const { engine } = await harness(rpc);

    await expect(engine.gate("f_a", record("f_a"), Keypair.generate())).resolves.toBeUndefined();
  });

  it("refuses to burn a balance short of the intent", async () => {
    const rpc = new FakeRpc();
    rpc.balance = "24999999";
    const { engine } = await harness(rpc);

    const error = await engine
      .gate("f_a", record("f_a"), Keypair.generate())
      .catch((c: unknown) => c);

    expect(error).toBeInstanceOf(StepError);
    expect((error as StepError).step).toBe("bridge");
    expect((error as StepError).message).toMatch(/24\.999999 USDC on the base layer/);
    expect((error as StepError).message).toMatch(/25 USDC/);
    expect((error as StepError).hint).toMatch(/Nothing has been burned/);
  });

  it("refuses to burn when the fresh wallet has no token account at all", async () => {
    // A missing ATA makes the RPC throw rather than answer zero. Treating that
    // as a generic bridge failure would hide the real cause: step 3 unsigned.
    const rpc = new FakeRpc();
    rpc.missingAccount = true;
    const { engine } = await harness(rpc);

    const error = await engine
      .gate("f_a", record("f_a"), Keypair.generate())
      .catch((c: unknown) => c);

    expect(error).toBeInstanceOf(StepError);
    expect((error as StepError).step).toBe("bridge");
    expect((error as StepError).hint).toMatch(/step 4 \(UNSHIELD\) did not deliver/);
  });

  it("accepts a balance above the intent — fees come out of the burn, not the gate", async () => {
    const rpc = new FakeRpc();
    rpc.balance = "99000000";
    const { engine } = await harness(rpc);

    await expect(engine.gate("f_a", record("f_a"), Keypair.generate())).resolves.toBeUndefined();
  });
});

describe("FlowEngine.submitBridge", () => {
  it("makes the sponsor the fee payer and never the fresh wallet (ADR-0004)", async () => {
    const rpc = new FakeRpc();
    const { engine } = await harness(rpc);
    const sponsor = Keypair.generate();
    const fresh = Keypair.generate();
    const eventData = Keypair.generate();

    const signature = await engine.submit(
      burnInstruction(sponsor, fresh, eventData),
      planFor(fresh),
      sponsor,
      fresh,
      eventData,
    );

    expect(signature).toBe(rpc.signature);
    const submitted = Transaction.from(rpc.sent[0] as Buffer);
    expect(submitted.feePayer?.toBase58()).toBe(sponsor.publicKey.toBase58());
    // The fresh wallet holds no SOL and must never be funded; it authorises the
    // burn and pays for nothing.
    expect(submitted.feePayer?.toBase58()).not.toBe(fresh.publicKey.toBase58());
  });

  it("signs with all three keys the CCTP burn requires", async () => {
    const rpc = new FakeRpc();
    const { engine } = await harness(rpc);
    const sponsor = Keypair.generate();
    const fresh = Keypair.generate();
    const eventData = Keypair.generate();

    await engine.submit(
      burnInstruction(sponsor, fresh, eventData),
      planFor(fresh),
      sponsor,
      fresh,
      eventData,
    );

    const submitted = Transaction.from(rpc.sent[0] as Buffer);
    const signers = submitted.signatures.map((entry) => entry.publicKey.toBase58());
    // messageSentEventData co-signs its own allocation; a missing signature here
    // is a burn that fails on chain after the sponsor has paid for it.
    expect(signers).toContain(sponsor.publicKey.toBase58());
    expect(signers).toContain(fresh.publicKey.toBase58());
    expect(signers).toContain(eventData.publicKey.toBase58());
    expect(submitted.signatures.every((entry) => entry.signature !== null)).toBe(true);
  });

  it("refuses when the fresh wallet would pay for its own burn", async () => {
    const rpc = new FakeRpc();
    const { engine } = await harness(rpc);
    const fresh = Keypair.generate();
    const eventData = Keypair.generate();

    // Sponsor and fresh wallet are the same key: the configuration mistake that
    // would quietly put the fee on the wallet whose SOL balance is the privacy
    // property.
    const error = await engine
      .submit(burnInstruction(fresh, fresh, eventData), planFor(fresh), fresh, fresh, eventData)
      .catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(StepError);
    expect((error as StepError).message).toMatch(/cannot pay for its own burn/);
    expect(rpc.sent).toHaveLength(0);
  });

  it("refuses a plan built for a different burn authority", async () => {
    const rpc = new FakeRpc();
    const { engine } = await harness(rpc);
    const sponsor = Keypair.generate();
    const fresh = Keypair.generate();
    const eventData = Keypair.generate();

    const error = await engine
      .submit(
        burnInstruction(sponsor, fresh, eventData),
        // A plan for someone else's wallet carries someone else's hook data.
        planFor(Keypair.generate()),
        sponsor,
        fresh,
        eventData,
      )
      .catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(StepError);
    expect((error as StepError).message).toMatch(/different burn authority/);
    expect(rpc.sent).toHaveLength(0);
  });

  it("reports a rejected send as nothing-burned", async () => {
    const rpc = new FakeRpc();
    rpc.sendRejects = new Error("Blockhash not found");
    const { engine } = await harness(rpc);
    const sponsor = Keypair.generate();
    const fresh = Keypair.generate();
    const eventData = Keypair.generate();

    const error = await engine
      .submit(burnInstruction(sponsor, fresh, eventData), planFor(fresh), sponsor, fresh, eventData)
      .catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(StepError);
    expect((error as StepError).recoverable).toBe(true);
    expect((error as StepError).hint).toMatch(/Nothing was burned/);
  });

  it("does not report success for a burn that failed on chain", async () => {
    const rpc = new FakeRpc();
    rpc.confirmError = { InstructionError: [0, "Custom"] };
    const { engine } = await harness(rpc);
    const sponsor = Keypair.generate();
    const fresh = Keypair.generate();
    const eventData = Keypair.generate();

    const error = await engine
      .submit(burnInstruction(sponsor, fresh, eventData), planFor(fresh), sponsor, fresh, eventData)
      .catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(StepError);
    expect((error as StepError).message).toContain(rpc.signature);
    expect((error as StepError).message).toMatch(/InstructionError/);
  });

  it("marks a lost confirmation unrecoverable rather than inviting a double burn", async () => {
    const rpc = new FakeRpc();
    rpc.confirmRejects = new Error("block height exceeded");
    const { engine } = await harness(rpc);
    const sponsor = Keypair.generate();
    const fresh = Keypair.generate();
    const eventData = Keypair.generate();

    const error = await engine
      .submit(burnInstruction(sponsor, fresh, eventData), planFor(fresh), sponsor, fresh, eventData)
      .catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(StepError);
    // The send succeeded, so the burn may have landed. Anything that reads as
    // "safe to retry" here risks burning the same balance twice.
    expect((error as StepError).recoverable).toBe(false);
    expect((error as StepError).message).toContain(rpc.signature);
    expect((error as StepError).hint).toMatch(/burn the same balance twice/);
  });
});

// ---------------------------------------------------------------------------
// Step 7 — the contract with @lethe/hyperliquid
// ---------------------------------------------------------------------------

describe("step 7 request shape", () => {
  it("names the relay key privateKey, the field the signer actually reads", () => {
    const request: UsdSendRequest = {
      network: "devnet",
      privateKey: "11".repeat(32),
      destination: "0x1111111111111111111111111111111111111111",
      amount: 24_762_930n,
    };

    // `signUsdSend` is the half of `usdSend` that touches the key and it is
    // offline. The field used to be called `privateKeyHex` and an `as UsdSendFn`
    // cast hid the mismatch, so the relay would have thrown on the last step of
    // the pipeline with the user's USDC already in it.
    const signed = signUsdSend({ ...request, time: 1_700_000_000_000 });

    expect(signed.request.action.type).toBe("usdSend");
    expect(signed.request.action.amount).toBe("24.76293");
    expect(signed.request.signature.r).toMatch(/^0x[0-9a-f]{64}$/);
    expect(signed.sender).toMatch(/^0x[0-9a-f]{40}$/);
  });
});
