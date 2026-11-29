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
import { encodeBase58 } from "./solana.js";
import { FlowStore, type FlowRecord } from "./store.js";

let dir: string;

/**
 * Every store this file opens, so the teardown can wait for their writes.
 *
 * `FlowEngine.start` is fire-and-forget by design, so a step can record its
 * outcome and return while the store is still renaming a temp file into `dir`.
 * Removing `dir` underneath that failed the write with `ENOENT` and the
 * removal with `ENOTEMPTY`, which showed up as whichever test happened to be
 * running — a flake, not a defect in the code under test. Open stores through
 * this helper rather than calling `FlowStore.open` directly.
 */
let stores: FlowStore[];

async function openStore(path: string): Promise<FlowStore> {
  const store = await FlowStore.open(path);
  stores.push(store);
  return store;
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lethe-engine-"));
  stores = [];
});

afterEach(async () => {
  for (const store of stores) await store.drain();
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
  const store = await openStore(dir);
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
    const store = await openStore(dir);
    await store.create(record("f_a"));
    await store.claimStep("f_a", "bridge");

    // A different process: the in-flight marker is in memory, not on disk.
    const reopened = await openStore(dir);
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
    const store = await openStore(dir);
    await store.create(record("f_a"));
    await store.claimStep("f_a", "bridge");

    const reopened = await openStore(dir);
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
  const store = await openStore(dir);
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

// ---------------------------------------------------------------------------
// Filler route — steps 4 to 7 end to end, offline.
// ---------------------------------------------------------------------------

describe("FlowEngine filler route", () => {
  const FILLER_HL = "0x2222222222222222222222222222222222222222";
  const DESTINATION_HL = "0x1111111111111111111111111111111111111111";
  const sponsor = Keypair.generate();
  const fillerSolana = Keypair.generate().publicKey;
  const freshByFlow = new Map<string, Keypair>();

  const fillerKeys: OrchestratorKeys = {
    sponsor,
    relays: [{ address: FILLER_HL, privateKeyHex: "11".repeat(32) }],
    freshWallet: (flowId: string) => {
      const existing = freshByFlow.get(flowId) ?? Keypair.generate();
      freshByFlow.set(flowId, existing);
      return Promise.resolve(existing);
    },
    provenance: { sponsor: "env", relay: "env-sealed", freshWallet: "mock-derived" },
  } as unknown as OrchestratorKeys;

  const fillerConfig = {
    ...config,
    settlement: "filler",
    fillerSolanaAddress: fillerSolana.toBase58(),
    // Counted in poll intervals of 1 ms, so a missing delivery fails fast.
    deliveryTimeoutMs: 50,
  } as unknown as OrchestratorConfig;

  class FastEngine extends FlowEngine {
    protected override deliveryIntervalMs: number | undefined = 1;
  }

  /** The base layer: the fresh wallet holds `balance`; sends are recorded. */
  function baseLayer(balance: string) {
    const sent: Buffer[] = [];
    const rpc: EngineRpc = {
      getLatestBlockhash: async () => ({
        blockhash: Keypair.generate().publicKey.toBase58(),
        lastValidBlockHeight: 100,
      }),
      getTokenAccountBalance: async () => ({ value: { amount: balance } }),
      sendRawTransaction: async (raw: Buffer) => {
        sent.push(raw);
        return "settle-signature";
      },
      confirmTransaction: async () => ({ value: { err: null } }),
    };
    return { rpc, sent };
  }

  /** Hyperliquid testnet: the filler's inventory, and what /exchange received. */
  function hyperliquid(inventory: { value: string }) {
    const exchanged: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      if (String(url).endsWith("/exchange")) {
        exchanged.push(body);
        return new Response(JSON.stringify({ status: "ok", response: { type: "default" } }));
      }
      if (body.type === "preTransferCheck") {
        return new Response(
          JSON.stringify({
            userExists: true,
            isSanctioned: false,
            fee: "0.0",
            userHasSentTx: true,
          }),
        );
      }
      // `withdrawable` is what a usdSend can move; account value is a decoy.
      return new Response(
        JSON.stringify({ marginSummary: { accountValue: "999.0" }, withdrawable: inventory.value }),
      );
    });
    return { exchanged };
  }

  function fillerRecord(flowId: string, overrides: Partial<FlowRecord> = {}): FlowRecord {
    return record(flowId, {
      amount: "5000000",
      relay: FILLER_HL,
      destination: DESTINATION_HL,
      quote: { maxFee: "0", netAmount: "5000000", estimatedCredited: "5000000" },
      settlement: "filler",
      fundsLocation: "magicblock-vault",
      signatures: { deposit: "private-transfer", redistribute: "private-transfer" },
      ...overrides,
    });
  }

  async function settle(store: FlowStore, flowId: string): Promise<void> {
    for (let tick = 0; tick < 200 && store.get(flowId)?.status === "running"; tick += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }

  async function run(
    flowId: string,
    rpc: EngineRpc,
    seed: FlowRecord[] = [],
  ): Promise<{ store: FlowStore; engine: FlowEngine }> {
    const store = await openStore(dir);
    for (const other of seed) await store.create(other);
    await store.create(fillerRecord(flowId));
    const engine = new FastEngine({ config: fillerConfig, keys: fillerKeys, store, rpc });
    engine.start(flowId);
    await settle(store, flowId);
    return { store, engine };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("delivers, settles to the filler, and forwards from the filler's inventory", async () => {
    const { rpc, sent } = baseLayer("5000000");
    const { exchanged } = hyperliquid({ value: "50.0" });

    const { store } = await run("f_fill", rpc);
    const flow = store.get("f_fill");

    expect(flow?.status).toBe("done");
    expect(flow?.step).toBe("forward");
    expect(flow?.signatures.bridge).toBe("settle-signature");

    // One settlement, paid by the sponsor, authorised by the fresh wallet.
    expect(sent).toHaveLength(1);
    const settlement = Transaction.from(sent[0] as Buffer);
    expect(settlement.feePayer?.equals(sponsor.publicKey)).toBe(true);
    expect(settlement.verifySignatures()).toBe(true);
    const fresh = freshByFlow.get("f_fill") as Keypair;
    expect(settlement.signatures.some((entry) => entry.publicKey.equals(fresh.publicKey))).toBe(
      true,
    );
    // Exactly the user's amount, from F's token account to the filler's.
    const mint = new PublicKey(USDC_MINT.devnet);
    const transfer = settlement.instructions[1];
    expect(transfer?.keys[0]?.pubkey.equals(associatedTokenAddress(fresh.publicKey, mint))).toBe(
      true,
    );
    expect(transfer?.keys[2]?.pubkey.equals(associatedTokenAddress(fillerSolana, mint))).toBe(true);
    expect(transfer?.data.readBigUInt64LE(1)).toBe(5_000_000n);

    // One usdSend, to the user's destination, for the net amount.
    expect(exchanged).toHaveLength(1);
    const action = exchanged[0]?.action as { type: string; destination: string; amount: string };
    expect(action.type).toBe("usdSend");
    expect(action.destination.toLowerCase()).toBe(DESTINATION_HL);
    expect(action.amount).toBe("5");
  });

  it("stops before the forward when the filler cannot pay, with the money at the filler", async () => {
    const { rpc, sent } = baseLayer("5000000");
    const inventory = { value: "1.0" };
    const { exchanged } = hyperliquid(inventory);

    const { store, engine } = await run("f_short", rpc);
    const flow = store.get("f_short");

    expect(flow?.status).toBe("failed");
    expect(flow?.step).toBe("poll");
    expect(flow?.fundsLocation).toBe("filler-solana");
    expect(flow?.error).toMatch(/can send 1 USDC/);
    expect(exchanged).toHaveLength(0);

    // Topped up: resume picks it up at the read-only step and completes it,
    // without settling a second time.
    inventory.value = "50.0";
    await engine.resume("f_short");
    await settle(store, "f_short");
    expect(store.get("f_short")?.status).toBe("done");
    expect(sent).toHaveLength(1);
    expect(exchanged).toHaveLength(1);
  });

  it("counts inventory already owed to other unforwarded flows", async () => {
    const { rpc } = baseLayer("5000000");
    const { exchanged } = hyperliquid({ value: "8.0" });

    // 8 USDC withdrawable, 5 of it owed to an older flow still in the queue.
    const owed = fillerRecord("f_owed", {
      step: "poll",
      createdAt: new Date(Date.now() - 60_000).toISOString(),
    });
    const { store } = await run("f_second", rpc, [owed]);
    const flow = store.get("f_second");

    expect(flow?.status).toBe("failed");
    expect(flow?.step).toBe("poll");
    expect(flow?.error).toMatch(/5 USDC of it owed to other transfers/);
    expect(exchanged).toHaveLength(0);
  });

  it("serves the older of two over-committed flows instead of refusing both", async () => {
    const { rpc } = baseLayer("5000000");
    const { exchanged } = hyperliquid({ value: "8.0" });

    // A newer flow, also unforwarded, must not hold back the older one.
    const newer = fillerRecord("f_newer", {
      step: "poll",
      createdAt: new Date(Date.now() + 60_000).toISOString(),
    });
    const { store } = await run("f_older", rpc, [newer]);

    expect(store.get("f_older")?.status).toBe("done");
    expect(exchanged).toHaveLength(1);
  });

  it("does not let a failed flow hold a reservation nothing can release", async () => {
    const { rpc } = baseLayer("5000000");
    hyperliquid({ value: "5.0" });

    const rehearsal = fillerRecord("f_rehearsal", {
      step: "poll",
      status: "failed",
      fundsLocation: "filler-solana",
      createdAt: new Date(Date.now() - 60_000).toISOString(),
    });
    const { store } = await run("f_demo", rpc, [rehearsal]);

    expect(store.get("f_demo")?.status).toBe("done");
  });

  it("resumes a late delivery after the intent expired, because the user already signed", async () => {
    const { rpc, sent } = baseLayer("5000000");
    hyperliquid({ value: "50.0" });
    const store = await openStore(dir);
    await store.create(
      fillerRecord("f_late", {
        step: "unshield",
        status: "failed",
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
        steps: [{ step: "unshield", phase: "failed", startedAt: new Date().toISOString() }],
      }),
    );
    const engine = new FastEngine({ config: fillerConfig, keys: fillerKeys, store, rpc });

    await engine.resume("f_late");
    await settle(store, "f_late");

    expect(store.get("f_late")?.status).toBe("done");
    expect(sent).toHaveLength(1);
  });

  it("refuses a resume it cannot drive without leaving the flow running", async () => {
    const { rpc } = baseLayer("5000000");
    const store = await openStore(dir);
    await store.create(
      fillerRecord("f_other_route", { settlement: "cctp", step: "poll", status: "failed" }),
    );
    const engine = new FastEngine({ config: fillerConfig, keys: fillerKeys, store, rpc });

    await expect(engine.resume("f_other_route")).rejects.toThrow(/created on the cctp route/);
    expect(store.get("f_other_route")?.status).toBe("failed");
  });

  it("picks up on boot a filler flow whose transfer was recorded before a crash", async () => {
    const { rpc } = baseLayer("5000000");
    hyperliquid({ value: "50.0" });
    const store = await openStore(dir);
    await store.create(fillerRecord("f_crashed_submit", { step: "intent" }));
    const engine = new FastEngine({ config: fillerConfig, keys: fillerKeys, store, rpc });

    await engine.resumeAll();
    await settle(store, "f_crashed_submit");

    expect(store.get("f_crashed_submit")?.status).toBe("done");
  });

  it("refuses to resume a failure at a step that submits something", async () => {
    const { rpc } = baseLayer("5000000");
    hyperliquid({ value: "50.0" });
    const store = await openStore(dir);
    await store.create(
      fillerRecord("f_settle_failed", {
        step: "bridge",
        status: "failed",
        fundsLocation: "fresh-wallet",
      }),
    );
    const engine = new FastEngine({ config: fillerConfig, keys: fillerKeys, store, rpc });
    await expect(engine.resume("f_settle_failed")).rejects.toThrow(/may have landed/);
  });

  it("resumes a delivery wait interrupted by a restart instead of calling it in doubt", async () => {
    const { rpc } = baseLayer("5000000");
    hyperliquid({ value: "50.0" });
    const store = await openStore(dir);
    await store.create(
      fillerRecord("f_restart", {
        step: "unshield",
        steps: [{ step: "unshield", phase: "started", startedAt: new Date().toISOString() }],
      }),
    );
    const engine = new FastEngine({ config: fillerConfig, keys: fillerKeys, store, rpc });
    await engine.resumeAll();
    await settle(store, "f_restart");
    expect(store.get("f_restart")?.status).toBe("done");
  });

  it("records the settlement before sending it, and never resumes one it lost track of", async () => {
    const { rpc, sent } = baseLayer("5000000");
    rpc.confirmTransaction = async () => {
      throw new Error("block height exceeded");
    };
    hyperliquid({ value: "50.0" });

    const { store, engine } = await run("f_lost", rpc);
    const flow = store.get("f_lost");

    expect(flow?.status).toBe("failed");
    expect(flow?.step).toBe("bridge");
    expect(flow?.fundsLocation).toBe("fresh-wallet");
    expect(flow?.error).toMatch(/Lost track of settlement/);
    // The id of what was sent is on the record, for the explorer lookup.
    const signed = Transaction.from(sent[0] as Buffer);
    expect(flow?.signatures.bridge).toBe(encodeBase58(signed.signature as Uint8Array));
    await expect(engine.resume("f_lost")).rejects.toThrow(/may have landed/);
    expect(sent).toHaveLength(1);
  });

  it("drops the step 5 signature when the settlement failed on chain", async () => {
    const { rpc } = baseLayer("5000000");
    rpc.confirmTransaction = async () => ({ value: { err: { InstructionError: [1, "x"] } } });
    hyperliquid({ value: "50.0" });

    const { store } = await run("f_settle_err", rpc);
    const flow = store.get("f_settle_err");

    expect(flow?.status).toBe("failed");
    expect(flow?.step).toBe("bridge");
    expect(flow?.signatures.bridge).toBeUndefined();
  });

  it("direct delivery: waits for the filler's balance to rise, and sends no settlement", async () => {
    const { rpc, sent } = baseLayer("15000000");
    const { exchanged } = hyperliquid({ value: "50.0" });
    const store = await openStore(dir);
    await store.create(
      fillerRecord("f_direct", { fillerDelivery: "direct", fillerBaseline: "10000000" }),
    );
    const engine = new FastEngine({
      config: { ...fillerConfig, fillerDirect: true } as OrchestratorConfig,
      keys: fillerKeys,
      store,
      rpc,
    });

    engine.start("f_direct");
    await settle(store, "f_direct");

    const flow = store.get("f_direct");
    expect(flow?.status).toBe("done");
    expect(sent).toHaveLength(0);
    expect(flow?.steps.some((entry) => entry.step === "bridge")).toBe(false);
    expect(exchanged).toHaveLength(1);
  });

  it("direct delivery: the filler's existing balance is not mistaken for the delivery", async () => {
    // 12 USDC on the filler, baseline 10: only 2 arrived, the transfer was 5.
    const { rpc, sent } = baseLayer("12000000");
    const { exchanged } = hyperliquid({ value: "50.0" });
    const store = await openStore(dir);
    await store.create(
      fillerRecord("f_direct_short", { fillerDelivery: "direct", fillerBaseline: "10000000" }),
    );
    const engine = new FastEngine({
      config: { ...fillerConfig, fillerDirect: true } as OrchestratorConfig,
      keys: fillerKeys,
      store,
      rpc,
    });

    engine.start("f_direct_short");
    await settle(store, "f_direct_short");

    const flow = store.get("f_direct_short");
    expect(flow?.status).toBe("failed");
    expect(flow?.step).toBe("unshield");
    expect(flow?.error).toMatch(/10 USDC before the transfer/);
    expect(sent).toHaveLength(0);
    expect(exchanged).toHaveLength(0);
  });

  it("direct delivery: refuses to guess without a recorded baseline", async () => {
    const { rpc } = baseLayer("15000000");
    hyperliquid({ value: "50.0" });
    const store = await openStore(dir);
    await store.create(fillerRecord("f_direct_nobase", { fillerDelivery: "direct" }));
    const engine = new FastEngine({
      config: { ...fillerConfig, fillerDirect: true } as OrchestratorConfig,
      keys: fillerKeys,
      store,
      rpc,
    });

    engine.start("f_direct_nobase");
    await settle(store, "f_direct_nobase");

    expect(store.get("f_direct_nobase")?.status).toBe("failed");
    expect(store.get("f_direct_nobase")?.error).toMatch(/without a recorded filler baseline/);
  });

  it("refuses to drive a flow down a route it was not created on", async () => {
    const { rpc, sent } = baseLayer("5000000");
    const store = await openStore(dir);
    await store.create(fillerRecord("f_cctp_flow", { settlement: "cctp" }));
    const engine = new FastEngine({ config: fillerConfig, keys: fillerKeys, store, rpc });
    expect(() => engine.start("f_cctp_flow")).toThrow(/created on the cctp route/);
    expect(sent).toHaveLength(0);
  });

  it("never settles a fresh wallet that was not delivered to", async () => {
    const { rpc, sent } = baseLayer("0");
    hyperliquid({ value: "50.0" });

    const { store } = await run("f_empty", rpc);
    const flow = store.get("f_empty");

    expect(flow?.status).toBe("failed");
    expect(flow?.step).toBe("unshield");
    expect(flow?.fundsLocation).toBe("magicblock-vault");
    expect(sent).toHaveLength(0);
  });
});
