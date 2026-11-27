/**
 * Steps 1 and 3 over HTTP. Offline: the MagicBlock client and the base-layer
 * confirmation are both injected, so what is under test is the *sequencing and
 * the refusals*, which is where the money is.
 *
 * Every test is named after the regression it prevents.
 */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair, PublicKey } from "@solana/web3.js";
import { MAGICBLOCK_FEES, USDC_MINT } from "@lethe/config";
import type { BuiltTransaction } from "@lethe/magicblock";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OrchestratorConfig } from "./config.js";
import { ApiError } from "./errors.js";
import { FlowStore, type FlowRecord } from "./store.js";
import {
  GASLESS_LEGS,
  buildUserTransactions,
  isBlockhashExpiry,
  parseSubmitBody,
  parseTransactionsBody,
  planStepAmounts,
  submitUserTransactions,
  type MagicBlockUserClient,
  type UserTransactionDeps,
} from "./user-transactions.js";

let dir: string;
let store: FlowStore;

const DEPOSITOR = Keypair.generate().publicKey.toBase58();
const FRESH = Keypair.generate().publicKey.toBase58();
const AMOUNT = 25_000_000n;

const config = {
  network: "devnet",
  gasless: true,
  magicblockPaymentsUrl: "https://example.invalid",
  solanaRpcUrl: "https://example.invalid",
} as unknown as OrchestratorConfig;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lethe-user-tx-"));
  store = await FlowStore.open(dir);
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function record(flowId: string, overrides: Partial<FlowRecord> = {}): FlowRecord {
  const now = new Date().toISOString();
  return {
    schema: 1,
    flowId,
    network: "devnet",
    amount: AMOUNT.toString(),
    destination: "0x1111111111111111111111111111111111111111",
    destinationWasEncrypted: true,
    relay: "0x2222222222222222222222222222222222222222",
    freshWallet: FRESH,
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

function built(kind: BuiltTransaction["kind"], base64: string): BuiltTransaction {
  return {
    kind,
    version: "legacy",
    transactionBase64: base64,
    sendTo: kind === "deposit" ? "base" : "ephemeral",
    requiredSigners: [DEPOSITOR],
    recentBlockhash: "11111111111111111111111111111111",
    lastValidBlockHeight: 1234,
  };
}

/** Records what it was asked to do, in order. No network. */
class FakeClient implements MagicBlockUserClient {
  readonly calls: string[] = [];
  deposits: { owner: string; amount: number; mint: string; gasless?: boolean }[] = [];
  transfers: { from: string; to: string; amount: number; mint: string; gasless?: boolean }[] = [];
  /** Signature to return per submitted payload, else a generated one. */
  failSend: ((payload: string) => Error | null) | null = null;

  async buildDeposit(request: {
    owner: string;
    amount: number;
    mint: string;
    gasless?: boolean;
  }): Promise<BuiltTransaction> {
    this.calls.push("buildDeposit");
    this.deposits.push(request);
    return built("deposit", "ZGVwb3NpdA==");
  }

  async buildPrivateTransfer(request: {
    from: string;
    to: string;
    amount: number;
    mint: string;
    gasless?: boolean;
  }): Promise<BuiltTransaction> {
    this.calls.push("buildPrivateTransfer");
    this.transfers.push(request);
    return built("transfer", "cmVkaXN0cmlidXRl");
  }

  async sendTransaction(transactionBase64: string): Promise<{ signature: string }> {
    this.calls.push(`send:${transactionBase64}`);
    const failure = this.failSend?.(transactionBase64);
    if (failure) throw failure;
    return { signature: `sig-${transactionBase64.slice(0, 6)}` };
  }
}

function deps(client: MagicBlockUserClient, extra: Partial<UserTransactionDeps> = {}) {
  return {
    config,
    store,
    client,
    confirmDeposit: async () => undefined,
    ...extra,
  } satisfies UserTransactionDeps;
}

// ---------------------------------------------------------------------------

describe("planStepAmounts", () => {
  it("funds all three gasless legs from the deposit, so step 4 is never short", () => {
    // `engine.ts` withdraws exactly `record.amount` at step 4 with
    // `feeBalance: "ephemeral"`. If the deposit only covered the amount, the
    // fresh wallet would be 0.2 USDC short of its own withdrawal and the user's
    // USDC would sit in the rollup.
    const amounts = planStepAmounts({ amount: AMOUNT, gasless: true });
    const fee = MAGICBLOCK_FEES.GASLESS_RELAY_FEE;

    expect(amounts.deposit).toBe(AMOUNT + fee * GASLESS_LEGS);
    expect(amounts.redistribute).toBe(AMOUNT + fee * (GASLESS_LEGS - 1n));
    // Whatever else changes, the hop must carry at least what gets burned.
    expect(amounts.redistribute).toBeGreaterThanOrEqual(AMOUNT);
  });

  it("adds nothing when gasless is off, because no relay fee is charged", () => {
    expect(planStepAmounts({ amount: AMOUNT, gasless: false })).toEqual({
      deposit: AMOUNT,
      redistribute: AMOUNT,
    });
  });

  it("counts three legs — deposit, redistribute, unshield", () => {
    expect(GASLESS_LEGS).toBe(3n);
  });
});

describe("parseTransactionsBody", () => {
  it("accepts the connected wallet's pubkey", () => {
    expect(parseTransactionsBody({ depositor: DEPOSITOR })).toEqual({ depositor: DEPOSITOR });
  });

  it("rejects a body with no depositor, because both transactions need a signer", () => {
    expect(() => parseTransactionsBody({})).toThrow(/depositor/);
    expect(() => parseTransactionsBody("nope")).toThrow(ApiError);
  });

  it("rejects an off-curve address nobody can sign for", () => {
    // A PDA would produce a transaction that can never be submitted, and the
    // user would discover that at the wallet popup rather than here.
    const [pda] = PublicKey.findProgramAddressSync(
      [Buffer.from("lethe")],
      new PublicKey("11111111111111111111111111111111"),
    );
    expect(() => parseTransactionsBody({ depositor: pda.toBase58() })).toThrow(/sign/);
  });
});

describe("parseSubmitBody", () => {
  it("accepts both signed transactions", () => {
    expect(parseSubmitBody({ deposit: "AQID", redistribute: "BAUG" })).toEqual({
      deposit: "AQID",
      redistribute: "BAUG",
    });
  });

  it("accepts the redistribute alone, which is the blockhash-expiry retry", () => {
    expect(parseSubmitBody({ redistribute: "BAUG" })).toEqual({ redistribute: "BAUG" });
  });

  it("rejects a missing redistribute", () => {
    expect(() => parseSubmitBody({ deposit: "AQID" })).toThrow(/redistribute/);
  });

  it("rejects something that is not base64", () => {
    expect(() => parseSubmitBody({ redistribute: "not base64!" })).toThrow(/base64/);
  });
});

describe("buildUserTransactions", () => {
  it("builds both steps against the devnet mint, never the API's mainnet default", async () => {
    // Omitting `mint` makes the API default to the MAINNET USDC mint even on a
    // devnet cluster, which reads as an empty balance rather than an error.
    await store.create(record("f_build"));
    const client = new FakeClient();

    const result = await buildUserTransactions("f_build", { depositor: DEPOSITOR }, deps(client));

    expect(result.transactions.map((transaction) => transaction.step)).toEqual([
      "deposit",
      "redistribute",
    ]);
    expect(client.deposits[0]?.mint).toBe(USDC_MINT.devnet);
    expect(client.transfers[0]?.mint).toBe(USDC_MINT.devnet);
  });

  it("transfers to the fresh wallet from the record, not to anything the client sent", async () => {
    await store.create(record("f_fresh"));
    const client = new FakeClient();

    await buildUserTransactions("f_fresh", { depositor: DEPOSITOR, to: "attacker" }, deps(client));

    expect(client.transfers[0]?.from).toBe(DEPOSITOR);
    expect(client.transfers[0]?.to).toBe(FRESH);
  });

  it("returns the version and sendTo the browser needs to deserialise and label", async () => {
    await store.create(record("f_shape"));
    const result = await buildUserTransactions(
      "f_shape",
      { depositor: DEPOSITOR },
      deps(new FakeClient()),
    );

    expect(result.transactions[0]).toMatchObject({
      step: "deposit",
      version: "legacy",
      sendTo: "base",
      requiredSigners: [DEPOSITOR],
    });
    expect(result.freshWallet).toBe(FRESH);
  });

  it("omits the deposit once it has a signature, so a retry cannot deposit twice", async () => {
    await store.create(record("f_retry", { signatures: { deposit: "sig-deposit" } }));
    const client = new FakeClient();

    const result = await buildUserTransactions("f_retry", { depositor: DEPOSITOR }, deps(client));

    expect(result.transactions.map((transaction) => transaction.step)).toEqual(["redistribute"]);
    expect(client.calls).toEqual(["buildPrivateTransfer"]);
  });

  it("refuses a flow id that does not exist", async () => {
    await expect(
      buildUserTransactions("f_nope", { depositor: DEPOSITOR }, deps(new FakeClient())),
    ).rejects.toThrow(/No flow with id f_nope/);
  });

  it("refuses a flow the orchestrator has already taken over", async () => {
    await store.create(record("f_late", { step: "bridge" }));
    await expect(
      buildUserTransactions("f_late", { depositor: DEPOSITOR }, deps(new FakeClient())),
    ).rejects.toThrow(/taken over/);
  });

  it("refuses a flow whose step 3 already happened", async () => {
    await store.create(record("f_done3", { signatures: { redistribute: "sig-hop" } }));
    await expect(
      buildUserTransactions("f_done3", { depositor: DEPOSITOR }, deps(new FakeClient())),
    ).rejects.toThrow(/twice/);
  });

  it("refuses an expired intent rather than redistributing into a dead fresh wallet", async () => {
    await store.create(record("f_old", { expiresAt: new Date(Date.now() - 1_000).toISOString() }));
    await expect(
      buildUserTransactions("f_old", { depositor: DEPOSITOR }, deps(new FakeClient())),
    ).rejects.toThrow(/expired/);
  });
});

describe("submitUserTransactions", () => {
  it("submits the deposit, waits for it, and only then submits the redistribute", async () => {
    // Out of order, the transfer moves a private balance that does not exist
    // yet and fails with an insufficient-balance error that reads as a bug in
    // the product.
    await store.create(record("f_order"));
    const client = new FakeClient();
    const order: string[] = [];

    const result = await submitUserTransactions(
      "f_order",
      { deposit: "ZGVw", redistribute: "cmVk" },
      deps(client, {
        confirmDeposit: async () => {
          order.push("confirm");
        },
      }),
    );

    expect(client.calls).toEqual(["send:ZGVw", "send:cmVk"]);
    expect(order).toEqual(["confirm"]);
    expect(result.deposit).toBe("sig-ZGVw");
    expect(result.redistribute).toBe("sig-cmVk");
    expect(result.depositSubmittedNow).toBe(true);
  });

  it("persists the deposit signature before waiting, so a timeout is recoverable", async () => {
    await store.create(record("f_persist"));
    const client = new FakeClient();

    await expect(
      submitUserTransactions(
        "f_persist",
        { deposit: "ZGVw", redistribute: "cmVk" },
        deps(client, {
          confirmDeposit: () => Promise.reject(new Error("still unconfirmed")),
        }),
      ),
    ).rejects.toMatchObject({ code: "deposit_unconfirmed", status: 504 });

    // The signature survived the failure: without it, the retry would deposit
    // a second time.
    expect(store.get("f_persist")?.signatures.deposit).toBe("sig-ZGVw");
    expect(client.calls).toEqual(["send:ZGVw"]);
  });

  it("reports a stale blockhash as blockhash_expired, not as a failure", async () => {
    // The redistribute is signed before the deposit is submitted — that is what
    // buys the single wallet popup — so it can outlive its blockhash. The fix
    // is one more signature, and the client can only know that from the code.
    await store.create(record("f_stale"));
    const client = new FakeClient();
    client.failSend = (payload) => (payload === "cmVk" ? new Error("Blockhash not found") : null);

    await expect(
      submitUserTransactions("f_stale", { deposit: "ZGVw", redistribute: "cmVk" }, deps(client)),
    ).rejects.toMatchObject({ code: "blockhash_expired", status: 409 });

    // The deposit still happened and is on record, so the retry signs one
    // transaction rather than two.
    expect(store.get("f_stale")?.signatures.deposit).toBe("sig-ZGVw");
    expect(store.get("f_stale")?.signatures.redistribute).toBeUndefined();
  });

  it("accepts the redistribute alone after the deposit landed", async () => {
    await store.create(record("f_second", { signatures: { deposit: "sig-ZGVw" } }));
    const client = new FakeClient();

    const result = await submitUserTransactions("f_second", { redistribute: "cmVk" }, deps(client));

    expect(client.calls).toEqual(["send:cmVk"]);
    expect(result.deposit).toBe("sig-ZGVw");
    expect(result.depositSubmittedNow).toBe(false);
  });

  it("refuses a second deposit for a flow that already has one", async () => {
    await store.create(record("f_twice", { signatures: { deposit: "sig-ZGVw" } }));
    const client = new FakeClient();

    await expect(
      submitUserTransactions("f_twice", { deposit: "ZGVw", redistribute: "cmVk" }, deps(client)),
    ).rejects.toThrow(/second DEPOSIT/);
    expect(client.calls).toEqual([]);
  });

  it("refuses a redistribute with no deposit anywhere on record", async () => {
    await store.create(record("f_bare"));
    const client = new FakeClient();

    await expect(
      submitUserTransactions("f_bare", { redistribute: "cmVk" }, deps(client)),
    ).rejects.toThrow(/`deposit` is required/);
    expect(client.calls).toEqual([]);
  });

  it("records both signatures on the flow, so GET /v1/flows/:id can show them", async () => {
    await store.create(record("f_sigs"));
    await submitUserTransactions(
      "f_sigs",
      { deposit: "ZGVw", redistribute: "cmVk" },
      deps(new FakeClient()),
    );

    const stored = store.get("f_sigs");
    expect(stored?.signatures).toEqual({ deposit: "sig-ZGVw", redistribute: "sig-cmVk" });
    // Step 3 is NOT marked succeeded here: the engine verifies the arrival on
    // chain before it starts spending on the user's behalf.
    expect(store.hasSucceeded("f_sigs", "redistribute")).toBe(false);
  });
});

describe("isBlockhashExpiry", () => {
  it("recognises every phrasing Solana RPC uses for a stale blockhash", () => {
    for (const reason of [
      "Blockhash not found",
      "failed to send transaction: block height exceeded",
      "Transaction has expired",
      "BlockhashNotFound",
    ]) {
      expect(isBlockhashExpiry(reason)).toBe(true);
    }
  });

  it("does not claim an insufficient balance is a blockhash problem", () => {
    // Asking for another signature would be the wrong instruction entirely.
    expect(isBlockhashExpiry("insufficient funds for transfer")).toBe(false);
    expect(isBlockhashExpiry("Account not found")).toBe(false);
  });
});
