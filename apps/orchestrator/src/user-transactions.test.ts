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
import {
  AddressLookupTableAccount,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { MAGICBLOCK_FEES, USDC_MINT } from "@lethe/config";
import { MagicBlockError, type BuiltTransaction } from "@lethe/magicblock";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OrchestratorConfig } from "./config.js";
import { ApiError } from "./errors.js";
import { associatedTokenAddress } from "./faucet.js";
import { encodeBase58 } from "./solana.js";
import { FlowStore, type FlowRecord } from "./store.js";
import {
  GASLESS_LEGS,
  buildUserTransactions,
  isBlockhashExpiry,
  parseSubmitBody,
  parseTransactionsBody,
  planStepAmounts,
  submitUserTransactions,
  TransactionFailedOnChain,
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

  /** The router destination each send was given, in order. */
  sendTo: ("base" | "ephemeral")[] = [];

  async sendTransaction(
    transactionBase64: string,
    sendTo: "base" | "ephemeral",
  ): Promise<{ signature: string }> {
    this.calls.push(`send:${transactionBase64}`);
    this.sendTo.push(sendTo);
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

  it("routes the DEPOSIT to the base layer and the REDISTRIBUTE into the rollup", async () => {
    // The router needs `sendTo`; the browser only posts the signed bytes back.
    // A REDISTRIBUTE sent to `base` would not run inside the private rollup.
    await store.create(record("f_route"));
    const client = new FakeClient();

    await submitUserTransactions(
      "f_route",
      { deposit: "ZGVw", redistribute: "cmVk" },
      deps(client, { confirmDeposit: async () => {} }),
    );

    expect(client.sendTo).toEqual(["base", "ephemeral"]);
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

// ---------------------------------------------------------------------------
// Filler route — one private transfer, base → base.
// ---------------------------------------------------------------------------

describe("filler route", () => {
  const fillerConfig = {
    ...config,
    settlement: "filler",
    privateMaxDelayMs: 0,
  } as unknown as OrchestratorConfig;

  const depositorKey = new PublicKey(DEPOSITOR);
  const vault = Keypair.generate().publicKey;
  const table = Keypair.generate().publicKey;
  const blockhash = Keypair.generate().publicKey.toBase58();

  /**
   * A real unsigned v0 transaction shaped like MagicBlock's: A pays and signs,
   * and a lookup table holds the vault — or, in the leak test, F's token account.
   */
  function privateTransfer(tableEntries: PublicKey[]): string {
    const message = new TransactionMessage({
      payerKey: depositorKey,
      recentBlockhash: blockhash,
      instructions: [
        {
          programId: SystemProgram.programId,
          keys: [
            { pubkey: depositorKey, isSigner: true, isWritable: true },
            ...tableEntries.map((pubkey) => ({ pubkey, isSigner: false, isWritable: true })),
          ],
          data: Buffer.alloc(0),
        },
      ],
    }).compileToV0Message([
      new AddressLookupTableAccount({
        key: table,
        state: {
          deactivationSlot: BigInt("18446744073709551615"),
          lastExtendedSlot: 0,
          lastExtendedSlotStartIndex: 0,
          addresses: tableEntries,
        },
      }),
    ]);
    return Buffer.from(new VersionedTransaction(message).serialize()).toString("base64");
  }

  /** MagicBlock builds a base → base private transfer with `sendTo: "base"`. */
  class BaseTransferClient extends FakeClient {
    lastRequest: Record<string, unknown> | null = null;
    tableEntries: PublicKey[] = [vault];
    signers: string[] = [DEPOSITOR];
    override async buildPrivateTransfer(
      request: Parameters<FakeClient["buildPrivateTransfer"]>[0],
    ): Promise<BuiltTransaction> {
      await super.buildPrivateTransfer(request);
      this.lastRequest = request as Record<string, unknown>;
      return {
        ...built("transfer", privateTransfer(this.tableEntries)),
        version: "v0",
        sendTo: "base",
        requiredSigners: this.signers,
      };
    }
  }

  let tables: Map<string, PublicKey[]>;
  beforeEach(() => {
    tables = new Map([[table.toBase58(), [vault]]]);
  });

  function fillerDeps(client: MagicBlockUserClient, extra: Partial<UserTransactionDeps> = {}) {
    return {
      ...deps(client, extra),
      config: fillerConfig,
      resolveLookupTable: async (key: PublicKey) => tables.get(key.toBase58()) ?? [],
      readDepositorFunds: async () => ({ usdc: 1_000_000_000n, lamports: 1_000_000_000 }),
      ...extra,
    } satisfies UserTransactionDeps;
  }

  /** A transaction carrying a real signature, so its id is readable before the send. */
  function signedTransfer(): { base64: string; id: string } {
    const payer = Keypair.generate();
    const transaction = new Transaction({ feePayer: payer.publicKey, recentBlockhash: blockhash });
    transaction.add(
      SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: vault, lamports: 1 }),
    );
    transaction.sign(payer);
    return {
      base64: transaction.serialize().toString("base64"),
      id: encodeBase58(transaction.signature as Uint8Array),
    };
  }

  it("builds ONE transaction: a private base → base transfer of the full amount to F", async () => {
    await store.create(record("f_a", { settlement: "filler" }));
    const client = new BaseTransferClient();

    const response = await buildUserTransactions(
      "f_a",
      { depositor: DEPOSITOR },
      fillerDeps(client),
    );

    expect(response.transactions).toHaveLength(1);
    expect(response.transactions[0]?.step).toBe("redistribute");
    expect(client.calls).toEqual(["buildPrivateTransfer"]);
    expect(client.lastRequest).toMatchObject({
      from: DEPOSITOR,
      to: FRESH,
      amount: Number(AMOUNT),
      mint: USDC_MINT.devnet,
      fromBalance: "base",
      toBalance: "base",
    });
    // No delay window unless configured, and never the gasless path.
    expect(client.lastRequest).not.toHaveProperty("maxDelayMs");
    expect(client.lastRequest?.gasless).toBeUndefined();
  });

  it("asks MagicBlock for a random delivery delay when configured", async () => {
    await store.create(record("f_a", { settlement: "filler" }));
    const client = new BaseTransferClient();
    const delayed = {
      ...fillerDeps(client),
      config: { ...fillerConfig, privateMaxDelayMs: 30_000 } as OrchestratorConfig,
    };

    await buildUserTransactions("f_a", { depositor: DEPOSITOR }, delayed);

    // Strings: the live API refuses JSON numbers for these two fields.
    expect(client.lastRequest).toMatchObject({ minDelayMs: "0", maxDelayMs: "30000" });
  });

  it("refuses a transfer MagicBlock routed into the rollup instead of the base layer", async () => {
    await store.create(record("f_a", { settlement: "filler" }));
    // FakeClient builds transfers with sendTo: "ephemeral".
    await expect(
      buildUserTransactions("f_a", { depositor: DEPOSITOR }, fillerDeps(new FakeClient())),
    ).rejects.toThrow(/expected "base"/);
  });

  it("submits to the base layer and records it as both step 1 and step 3", async () => {
    await store.create(record("f_a", { settlement: "filler" }));
    const client = new BaseTransferClient();

    const response = await submitUserTransactions(
      "f_a",
      { redistribute: "cHJpdmF0ZQ==" },
      fillerDeps(client),
    );

    expect(client.sendTo).toEqual(["base"]);
    expect(response.deposit).toBe(response.redistribute);
    const flow = store.get("f_a");
    expect(flow?.signatures.deposit).toBe(response.redistribute);
    expect(flow?.signatures.redistribute).toBe(response.redistribute);
    expect(flow?.fundsLocation).toBe("magicblock-vault");
  });

  it("refuses a two-transaction body rather than sending a stray DEPOSIT", async () => {
    await store.create(record("f_a", { settlement: "filler" }));
    const client = new BaseTransferClient();

    await expect(
      submitUserTransactions(
        "f_a",
        { deposit: "ZGVwb3NpdA==", redistribute: "cHJpdmF0ZQ==" },
        fillerDeps(client),
      ),
    ).rejects.toThrow(/filler route/);
    expect(client.sendTo).toEqual([]);
  });

  it("makes a transfer that failed on chain signable again — nothing moved", async () => {
    await store.create(record("f_a", { settlement: "filler" }));
    const client = new BaseTransferClient();
    const failing = fillerDeps(client, {
      confirmDeposit: async () => {
        throw new TransactionFailedOnChain("custom program error: 0x1");
      },
    });

    await expect(
      submitUserTransactions("f_a", { redistribute: "cHJpdmF0ZQ==" }, failing),
    ).rejects.toThrow(/failed on chain/);

    const flow = store.get("f_a");
    expect(flow?.signatures).toEqual({});
    expect(flow?.fundsLocation).toBe("wallet-a");
    // And the flow can be built again.
    await expect(
      buildUserTransactions("f_a", { depositor: DEPOSITOR }, fillerDeps(client)),
    ).resolves.toBeDefined();
  });

  it("never invites a second signature for a transfer that is merely unconfirmed", async () => {
    await store.create(record("f_a", { settlement: "filler" }));
    const client = new BaseTransferClient();
    const slow = fillerDeps(client, {
      confirmDeposit: async () => {
        throw new Error("Still unconfirmed after 45s");
      },
    });

    const response = await submitUserTransactions("f_a", { redistribute: "cHJpdmF0ZQ==" }, slow);

    expect(response.redistribute).toBeDefined();
    // It may still land, so building again must be refused.
    await expect(
      buildUserTransactions("f_a", { depositor: DEPOSITOR }, fillerDeps(client)),
    ).rejects.toThrow(ApiError);
  });

  it("refuses to hand the wallet a transfer whose lookup table names F's token account", async () => {
    await store.create(record("f_a", { settlement: "filler" }));
    const client = new BaseTransferClient();
    const freshAta = associatedTokenAddress(new PublicKey(FRESH), new PublicKey(USDC_MINT.devnet));
    client.tableEntries = [vault, freshAta];
    tables.set(table.toBase58(), [vault, freshAta]);

    await expect(
      buildUserTransactions("f_a", { depositor: DEPOSITOR }, fillerDeps(client)),
    ).rejects.toThrow(/publish the link/);
  });

  it("refuses a transfer that wants a signature from anyone but the depositor", async () => {
    await store.create(record("f_a", { settlement: "filler" }));
    const client = new BaseTransferClient();
    client.signers = [DEPOSITOR, FRESH];

    await expect(
      buildUserTransactions("f_a", { depositor: DEPOSITOR }, fillerDeps(client)),
    ).rejects.toThrow(/only the depositor's was expected/);
  });

  it("refuses before building when the depositor cannot pay the amount plus the fee", async () => {
    await store.create(record("f_a", { settlement: "filler" }));
    const client = new BaseTransferClient();
    // 25 USDC plus the 0.1% fee is 25.025; one base unit short.
    const short = fillerDeps(client, {
      readDepositorFunds: async () => ({ usdc: 25_024_999n, lamports: 1_000_000_000 }),
    });

    await expect(buildUserTransactions("f_a", { depositor: DEPOSITOR }, short)).rejects.toThrow(
      /holds 25.024999 USDC and this transfer takes 25.025/,
    );
    expect(client.calls).toEqual([]);
  });

  it("refuses before building when the depositor has no SOL for its own fee", async () => {
    await store.create(record("f_a", { settlement: "filler" }));
    const client = new BaseTransferClient();
    const broke = fillerDeps(client, {
      readDepositorFunds: async () => ({ usdc: 1_000_000_000n, lamports: 0 }),
    });

    await expect(buildUserTransactions("f_a", { depositor: DEPOSITOR }, broke)).rejects.toThrow(
      /not enough to pay its own transaction fee/,
    );
  });

  describe("direct delivery", () => {
    const fillerSolana = Keypair.generate().publicKey;
    const directConfig = {
      ...fillerConfig,
      fillerDirect: true,
      fillerSolanaAddress: fillerSolana.toBase58(),
    } as unknown as OrchestratorConfig;
    const direct = (client: MagicBlockUserClient, extra: Partial<UserTransactionDeps> = {}) => ({
      ...fillerDeps(client, extra),
      config: directConfig,
      readFillerUsdc: async () => 7_000_000n,
      ...extra,
    });

    it("addresses the transfer to the filler, not to a fresh wallet", async () => {
      await store.create(record("f_a", { settlement: "filler", fillerDelivery: "direct" }));
      const client = new BaseTransferClient();

      await buildUserTransactions("f_a", { depositor: DEPOSITOR }, direct(client));

      expect(client.lastRequest).toMatchObject({ to: fillerSolana.toBase58() });
    });

    it("refuses a transfer that names the filler's token account", async () => {
      await store.create(record("f_a", { settlement: "filler", fillerDelivery: "direct" }));
      const client = new BaseTransferClient();
      const ata = associatedTokenAddress(fillerSolana, new PublicKey(USDC_MINT.devnet));
      client.tableEntries = [vault, ata];
      tables.set(table.toBase58(), [vault, ata]);

      await expect(
        buildUserTransactions("f_a", { depositor: DEPOSITOR }, direct(client)),
      ).rejects.toThrow(/publish the link/);
    });

    it("records the filler's baseline before the transfer is sent", async () => {
      await store.create(record("f_a", { settlement: "filler", fillerDelivery: "direct" }));
      const client = new BaseTransferClient();
      const seen: (string | undefined)[] = [];
      client.failSend = () => {
        seen.push(store.get("f_a")?.fillerBaseline);
        return null;
      };

      await submitUserTransactions(
        "f_a",
        { redistribute: signedTransfer().base64 },
        direct(client),
      );

      expect(seen).toEqual(["7000000"]);
      expect(store.get("f_a")?.fillerBaseline).toBe("7000000");
    });

    it("two direct submits at once: exactly one is sent", async () => {
      await store.create(record("f_a", { settlement: "filler", fillerDelivery: "direct" }));
      await store.create(record("f_b", { settlement: "filler", fillerDelivery: "direct" }));
      const client = new BaseTransferClient();
      let reads = 0;
      const deps = direct(client, {
        // Slow enough that, without the gate, both submits would read before
        // either recorded its signature.
        readFillerUsdc: async () => {
          reads += 1;
          await new Promise((resolve) => setTimeout(resolve, 20));
          return 7_000_000n;
        },
      });

      const results = await Promise.allSettled([
        submitUserTransactions("f_a", { redistribute: signedTransfer().base64 }, deps),
        submitUserTransactions("f_b", { redistribute: signedTransfer().base64 }, deps),
      ]);

      expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      const refused = results.find((result) => result.status === "rejected");
      expect(String((refused as PromiseRejectedResult).reason)).toMatch(/being delivered/);
      expect(reads).toBe(1);
    });

    it("admits one direct flow in flight at a time", async () => {
      await store.create(
        record("f_busy", {
          settlement: "filler",
          fillerDelivery: "direct",
          signatures: { redistribute: "sig-busy" },
        }),
      );
      await store.create(record("f_a", { settlement: "filler", fillerDelivery: "direct" }));
      const client = new BaseTransferClient();

      await expect(
        buildUserTransactions("f_a", { depositor: DEPOSITOR }, direct(client)),
      ).rejects.toThrow(/being delivered to the filler/);
      expect(client.calls).toEqual([]);
    });
  });

  it("refuses a CCTP flow on a filler orchestrator, before anything is built", async () => {
    await store.create(record("f_a", { settlement: "cctp" }));
    const client = new BaseTransferClient();

    await expect(
      buildUserTransactions("f_a", { depositor: DEPOSITOR }, fillerDeps(client)),
    ).rejects.toThrow(/created on the cctp route/);
    expect(client.calls).toEqual([]);
  });

  it("keeps the signature when a send fails ambiguously, so nobody signs twice", async () => {
    await store.create(record("f_a", { settlement: "filler" }));
    const client = new BaseTransferClient();
    client.failSend = () => new Error("socket hang up");
    const { base64, id } = signedTransfer();

    const response = await submitUserTransactions(
      "f_a",
      { redistribute: base64 },
      fillerDeps(client),
    );

    expect(response.redistribute).toBe(id);
    expect(store.get("f_a")?.signatures.redistribute).toBe(id);
    await expect(
      buildUserTransactions("f_a", { depositor: DEPOSITOR }, fillerDeps(client)),
    ).rejects.toThrow(ApiError);
  });

  it("clears the signature when MagicBlock refused the send outright", async () => {
    await store.create(record("f_a", { settlement: "filler" }));
    const client = new BaseTransferClient();
    client.failSend = () => new MagicBlockError("bad request", 400, "{}");
    const { base64 } = signedTransfer();

    await expect(
      submitUserTransactions("f_a", { redistribute: base64 }, fillerDeps(client)),
    ).rejects.toThrow();

    const flow = store.get("f_a");
    expect(flow?.signatures).toEqual({});
    expect(flow?.fundsLocation).toBe("wallet-a");
  });
});
