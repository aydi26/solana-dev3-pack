/**
 * `startFlow` — steps 1 to 3 from the browser.
 *
 * Offline, like every test in this repo: `fetch` is a scripted fake and the
 * wallet is a `Keypair` that signs real transactions. What is under test is the
 * sequence, the single popup, and the two recoveries — a declined signature and
 * an expired blockhash — because those are the three things a demo will
 * actually hit.
 *
 * Each test is named after the regression it prevents.
 */

import { Keypair, SystemProgram, Transaction, VersionedTransaction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import {
  base64ToBytes,
  bytesToBase64,
  deserialise,
  describeWalletError,
  fetchFlowStatus,
  nothingWasSubmitted,
  serialise,
  startFlow,
  type AnyTransaction,
  type FlowEvent,
  type FlowSigner,
  type FlowStage,
  type UserTransaction,
} from "./orchestrator.js";

const USER = Keypair.generate();
const FRESH = Keypair.generate().publicKey.toBase58();
/** Any 32-byte base58 string is a structurally valid blockhash. */
const BLOCKHASH = Keypair.generate().publicKey.toBase58();

/**
 * `lamports` is the discriminator, not decoration: the two fakes have to
 * serialise to *different* bytes or a test cannot tell the deposit from the
 * transfer, and swapping the two submit fields would pass unnoticed.
 */
function unsignedTransaction(lamports: number): string {
  const transaction = new Transaction();
  transaction.feePayer = USER.publicKey;
  transaction.recentBlockhash = BLOCKHASH;
  transaction.add(
    SystemProgram.transfer({
      fromPubkey: USER.publicKey,
      toPubkey: USER.publicKey,
      lamports,
    }),
  );
  return bytesToBase64(
    new Uint8Array(transaction.serialize({ requireAllSignatures: false, verifySignatures: false })),
  );
}

function userTransaction(step: UserTransaction["step"]): UserTransaction {
  return {
    step,
    version: "legacy",
    transactionBase64: unsignedTransaction(step === "deposit" ? 1 : 2),
    sendTo: step === "deposit" ? "base" : "ephemeral",
    requiredSigners: [USER.publicKey.toBase58()],
    amount: "25600000",
    recentBlockhash: BLOCKHASH,
  };
}

/**
 * The exact base64 the wallet fake produces for one step.
 *
 * Ed25519 signing over a fixed message is deterministic and the blockhash is
 * pinned, so the expected bytes are computable rather than guessable.
 */
function signedLocally(step: UserTransaction["step"]): string {
  const transaction = deserialise(userTransaction(step)) as Transaction;
  transaction.partialSign(USER);
  return serialise(transaction);
}

interface Reply {
  status: number;
  body: unknown;
}

interface FakeServer {
  impl: typeof fetch;
  /** Every path hit, in order. The assertion for "deposit before transfer". */
  calls: string[];
  bodies: Record<string, unknown>[];
}

/**
 * A scripted orchestrator. Array-valued routes answer successive calls, which
 * is how the retry path is expressed without a stateful mock.
 */
function server(script: {
  intent?: Reply;
  transactions?: Reply[];
  submit?: Reply[];
  start?: Reply;
  status?: Reply;
}): FakeServer {
  const calls: string[] = [];
  const bodies: Record<string, unknown>[] = [];
  const counters: Record<string, number> = {};

  const next = (name: string, replies: Reply[] | undefined, fallback: Reply): Reply => {
    const index = counters[name] ?? 0;
    counters[name] = index + 1;
    return replies?.[index] ?? replies?.[replies.length - 1] ?? fallback;
  };

  const impl = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    calls.push(url.replace(/^https?:\/\/[^/]+/, ""));
    if (typeof init?.body === "string") {
      bodies.push(JSON.parse(init.body) as Record<string, unknown>);
    }

    let reply: Reply;
    if (url.endsWith("/v1/intent")) {
      reply =
        script.intent ??
        ({
          status: 200,
          body: {
            flowId: "f_test",
            freshWallet: FRESH,
            relay: "0x2222222222222222222222222222222222222222",
            expiresAt: new Date(Date.now() + 900_000).toISOString(),
            quote: { maxFee: "237070", estimatedCredited: "24762930" },
          },
        } satisfies Reply);
    } else if (url.endsWith("/transactions")) {
      reply = next("transactions", script.transactions, {
        status: 200,
        body: {
          flowId: "f_test",
          freshWallet: FRESH,
          depositor: USER.publicKey.toBase58(),
          transactions: [userTransaction("deposit"), userTransaction("redistribute")],
        },
      });
    } else if (url.endsWith("/submit")) {
      reply = next("submit", script.submit, {
        status: 200,
        body: {
          flowId: "f_test",
          deposit: "sig-deposit",
          redistribute: "sig-redistribute",
          depositSubmittedNow: true,
        },
      });
    } else if (url.endsWith("/start")) {
      reply = script.start ?? { status: 202, body: { flowId: "f_test", step: "unshield" } };
    } else {
      reply = script.status ?? { status: 404, body: { error: "flow_not_found", reason: "no" } };
    }

    return new Response(JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;

  return { impl, calls, bodies };
}

/** A wallet that batches, i.e. one popup. */
function batchingWallet(counter: { popups: number }): FlowSigner {
  return {
    publicKey: USER.publicKey,
    signAllTransactions: async <T extends AnyTransaction>(transactions: T[]) => {
      counter.popups += 1;
      for (const transaction of transactions) {
        (transaction as Transaction).partialSign(USER);
      }
      return transactions;
    },
  };
}

/** A wallet that cannot batch. Real, and the reason the fallback exists. */
function singleSigningWallet(counter: { popups: number }): FlowSigner {
  return {
    publicKey: USER.publicKey,
    signTransaction: async <T extends AnyTransaction>(transaction: T) => {
      counter.popups += 1;
      (transaction as Transaction).partialSign(USER);
      return transaction;
    },
  };
}

function run(script: Parameters<typeof server>[0], wallet: FlowSigner, events: FlowEvent[] = []) {
  const fake = server(script);
  return {
    fake,
    events,
    result: startFlow({
      amount: 25_000_000n,
      destination: "0x1111111111111111111111111111111111111111",
      network: "devnet",
      wallet,
      fetchImpl: fake.impl,
      onEvent: (event) => events.push(event),
    }),
  };
}

// ---------------------------------------------------------------------------

describe("base64", () => {
  it("round-trips the bytes a transaction is made of", () => {
    const bytes = new Uint8Array([0, 1, 127, 128, 255, 254]);
    expect(base64ToBytes(bytesToBase64(bytes))).toEqual(bytes);
  });
});

describe("deserialise", () => {
  it("reads a legacy transaction as legacy", () => {
    const transaction = deserialise(userTransaction("deposit"));
    expect(transaction).toBeInstanceOf(Transaction);
    expect(transaction).not.toBeInstanceOf(VersionedTransaction);
  });

  it("re-serialises a partially signed transaction without demanding every signature", () => {
    // In gasless mode MagicBlock's relay is the fee payer and co-signs after
    // us, so the transaction is legitimately short a signature at this point.
    // The web3.js default throws, which reads as "your wallet did not sign".
    const transaction = deserialise(userTransaction("redistribute")) as Transaction;
    transaction.partialSign(USER);
    expect(() => serialise(transaction)).not.toThrow();
  });
});

describe("startFlow", () => {
  it("asks for one signature covering both transactions", async () => {
    const counter = { popups: 0 };
    const events: FlowEvent[] = [];
    const { result } = run({}, batchingWallet(counter), events);

    await expect(result).resolves.toMatchObject({
      kind: "ok",
      flowId: "f_test",
      deposit: "sig-deposit",
      redistribute: "sig-redistribute",
      signedSeparately: false,
    });

    // The user-facing signature count is the product requirement. Two
    // transactions on chain, one approval.
    expect(counter.popups).toBe(1);
    expect(events.find((event) => event.type === "one-popup")).toMatchObject({ count: 2 });
  });

  it("runs intent, build, submit and start in that order", async () => {
    // INTENT must precede the signatures: the step 3 transfer is addressed to
    // the fresh wallet, which does not exist until the orchestrator issues it.
    const { result, fake } = run({}, batchingWallet({ popups: 0 }));
    await result;

    expect(fake.calls).toEqual([
      "/v1/intent",
      "/v1/flows/f_test/transactions",
      "/v1/flows/f_test/submit",
      "/v1/flows/f_test/start",
    ]);
  });

  it("submits both signed transactions in one request, each under its own field", async () => {
    const { result, fake } = run({}, batchingWallet({ popups: 0 }));
    await result;

    // Ordering on chain is the orchestrator's job, but it cannot order what it
    // was not sent: both arrive together, and not crossed over. A swap would
    // send the step 3 transfer first, against a private balance that does not
    // exist yet, and read as "the product is broken".
    const submitBody = fake.bodies[2] ?? {};
    expect(submitBody.deposit).toBe(signedLocally("deposit"));
    expect(submitBody.redistribute).toBe(signedLocally("redistribute"));
  });

  it("falls back to two prompts and says so when the wallet cannot batch", async () => {
    const counter = { popups: 0 };
    const events: FlowEvent[] = [];
    const { result } = run({}, singleSigningWallet(counter), events);

    await expect(result).resolves.toMatchObject({ kind: "ok", signedSeparately: true });
    expect(counter.popups).toBe(2);
    // A UI that promised one signature and asked for two has to explain itself.
    const warning = events.find((event) => event.type === "two-popups");
    expect(warning && "reason" in warning ? warning.reason : "").toMatch(/ask twice/i);
  });

  it("re-signs only the transfer when its blockhash expired", async () => {
    // The transfer is signed before the deposit is submitted — that is what
    // buys the single popup — so it can go stale while the deposit confirms.
    // The fix is one more signature, not a dead flow.
    const counter = { popups: 0 };
    const events: FlowEvent[] = [];
    const { result, fake } = run(
      {
        transactions: [
          {
            status: 200,
            body: {
              flowId: "f_test",
              freshWallet: FRESH,
              depositor: USER.publicKey.toBase58(),
              transactions: [userTransaction("deposit"), userTransaction("redistribute")],
            },
          },
          {
            // Second build: the deposit is on chain, so only the hop comes back.
            status: 200,
            body: {
              flowId: "f_test",
              freshWallet: FRESH,
              depositor: USER.publicKey.toBase58(),
              transactions: [userTransaction("redistribute")],
            },
          },
        ],
        submit: [
          {
            status: 409,
            body: { error: "blockhash_expired", reason: "The step 3 REDISTRIBUTE expired." },
          },
          {
            status: 200,
            body: {
              flowId: "f_test",
              deposit: "sig-deposit",
              redistribute: "sig-redistribute-2",
              depositSubmittedNow: false,
            },
          },
        ],
      },
      batchingWallet(counter),
      events,
    );

    await expect(result).resolves.toMatchObject({
      kind: "ok",
      redistribute: "sig-redistribute-2",
    });
    expect(events.some((event) => event.type === "resigning")).toBe(true);
    // Two popups, but the second one covers a single transaction — the deposit
    // is never signed again, because signing it twice would deposit twice.
    expect(counter.popups).toBe(2);
    expect(fake.bodies[4]).not.toHaveProperty("deposit");
  });

  it("gives up after a second expiry instead of asking forever", async () => {
    const counter = { popups: 0 };
    const { result } = run(
      {
        submit: [
          { status: 409, body: { error: "blockhash_expired", reason: "expired" } },
          { status: 409, body: { error: "blockhash_expired", reason: "expired again" } },
        ],
      },
      batchingWallet(counter),
    );

    await expect(result).resolves.toMatchObject({
      kind: "error",
      stage: "submit",
      code: "blockhash_expired",
    });
    expect(counter.popups).toBe(2);
  });

  it("reports a declined signature as a decision, not a failure", async () => {
    const wallet: FlowSigner = {
      publicKey: USER.publicKey,
      signAllTransactions: () => Promise.reject(new Error("User rejected the request.")),
    };
    const { result, fake } = run({}, wallet);

    await expect(result).resolves.toMatchObject({ kind: "error", stage: "sign" });
    const resolved = await result;
    expect(resolved.kind === "error" ? resolved.message : "").toMatch(/declined/i);
    // Nothing was submitted.
    expect(fake.calls).not.toContain("/v1/flows/f_test/submit");
  });

  it("passes the orchestrator's refusal through verbatim", async () => {
    // Those messages are four sentences long on purpose — see
    // apps/orchestrator/src/errors.ts. Truncating them is actively harmful.
    const reason =
      "PREFLIGHT refused the destination. CCTP deposits to a HyperCore account that does " +
      "not exist fail silently.";
    const { result } = run(
      { intent: { status: 400, body: { error: "preflight_failed", reason } } },
      batchingWallet({ popups: 0 }),
    );

    await expect(result).resolves.toEqual({
      kind: "error",
      stage: "intent",
      message: reason,
      code: "preflight_failed",
    });
  });

  it("keeps the flow id when the hand-off to the engine fails, so the UI can poll", async () => {
    const { result } = run(
      { start: { status: 409, body: { error: "flow_conflict", reason: "in doubt" } } },
      batchingWallet({ popups: 0 }),
    );

    const resolved = await result;
    expect(resolved).toMatchObject({ kind: "error", stage: "start", flowId: "f_test" });
    // The signatures landed; the message must not imply the money is lost.
    expect(resolved.kind === "error" ? resolved.message : "").toMatch(/signatures landed/i);
  });
});

describe("fetchFlowStatus", () => {
  it("reports a vanished flow as gone rather than as an error", async () => {
    const fake = server({ status: { status: 404, body: { error: "flow_not_found" } } });
    await expect(fetchFlowStatus("f_gone", { fetchImpl: fake.impl })).resolves.toEqual({
      kind: "gone",
    });
  });

  it("returns the step and the signatures the widget renders", async () => {
    const fake = server({
      status: {
        status: 200,
        body: {
          flowId: "f_test",
          step: "bridge",
          status: "running",
          fundsLocation: "fresh-wallet",
          signatures: { deposit: "a", redistribute: "b" },
          error: null,
          amount: "25000000",
          freshWallet: FRESH,
          relay: "0x2222222222222222222222222222222222222222",
          quote: { maxFee: "237070", estimatedCredited: "24762930" },
          expiresAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      },
    });

    const result = await fetchFlowStatus("f_test", { fetchImpl: fake.impl });
    expect(result.kind).toBe("ok");
    expect(result.kind === "ok" ? result.data.step : "").toBe("bridge");
  });
});

describe("nothingWasSubmitted", () => {
  it("refuses to call a post-submit failure retryable, because a retry deposits twice", () => {
    // A retry starts a NEW intent. Offering one after `submit` would move a
    // second deposit out of the user's wallet while the first is in the
    // pipeline — the one mistake on this path that costs real money.
    expect(nothingWasSubmitted("submit")).toBe(false);
    expect(nothingWasSubmitted("start")).toBe(false);
  });

  it("allows a retry for everything that stops before the first submission", () => {
    const stages: FlowStage[] = ["config", "intent", "build", "sign"];
    expect(stages.map(nothingWasSubmitted)).toEqual([true, true, true, true]);
  });
});

describe("describeWalletError", () => {
  it("does not render a user's refusal as a bug", () => {
    expect(describeWalletError(new Error("User rejected the request"))).toMatch(/declined/i);
    expect(describeWalletError(new Error("Transaction cancelled"))).toMatch(/declined/i);
  });

  it("keeps the detail of a real failure", () => {
    expect(describeWalletError(new Error("Unexpected error"))).toContain("Unexpected error");
  });
});

describe("startFlow route and quote guards", () => {
  /** Answers /v1/health and /v1/intent; anything else is a test failure. */
  function orchestrator(health: Record<string, unknown>, credited = "25000000") {
    const calls: string[] = [];
    const impl = (async (input: string | URL) => {
      const url = String(input);
      calls.push(url);
      const body = url.endsWith("/v1/health")
        ? health
        : {
            flowId: "f_guard",
            freshWallet: FRESH,
            relay: "0x2222222222222222222222222222222222222222",
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            quote: { maxFee: "0", estimatedCredited: credited },
          };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as unknown as typeof fetch;
    return { impl, calls };
  }

  const base = {
    amount: 25_000_000n,
    destination: "0x1111111111111111111111111111111111111111",
    network: "devnet" as const,
    wallet: batchingWallet({ popups: 0 }),
  };

  it("refuses before the intent when the orchestrator runs another route", async () => {
    const fake = orchestrator({ ok: true, settlement: "cctp" });
    const result = await startFlow({ ...base, settlement: "filler", fetchImpl: fake.impl });

    expect(result).toMatchObject({ kind: "error", stage: "config" });
    expect(result.kind === "error" && result.message).toMatch(/orchestrator runs cctp/);
    expect(fake.calls.some((url) => url.endsWith("/v1/intent"))).toBe(false);
  });

  it("reads an orchestrator that reports no route as CCTP", async () => {
    const fake = orchestrator({ ok: true });
    const result = await startFlow({ ...base, settlement: "filler", fetchImpl: fake.impl });
    expect(result.kind === "error" && result.message).toMatch(/orchestrator runs cctp/);
  });

  it("refuses to sign when the intent credits less than the page showed", async () => {
    const fake = orchestrator({ ok: true, settlement: "filler" }, "24000000");
    const result = await startFlow({
      ...base,
      settlement: "filler",
      expectedCredited: 25_000_000n,
      fetchImpl: fake.impl,
    });

    expect(result).toMatchObject({ kind: "error", stage: "intent", flowId: "f_guard" });
    expect(result.kind === "error" && result.message).toMatch(/Nothing has been signed/);
    expect(fake.calls.some((url) => url.includes("/transactions"))).toBe(false);
  });
});

describe("startFlow delivery-mode guard", () => {
  it("refuses a direct-delivery page against a fresh-wallet orchestrator", async () => {
    const calls: string[] = [];
    const impl = (async (input: string | URL) => {
      calls.push(String(input));
      return new Response(
        JSON.stringify({ ok: true, settlement: "filler", fillerDelivery: "fresh" }),
      );
    }) as unknown as typeof fetch;
    const result = await startFlow({
      amount: 5_000_000n,
      destination: "0x1111111111111111111111111111111111111111",
      network: "devnet",
      wallet: batchingWallet({ popups: 0 }),
      settlement: "filler",
      fillerDelivery: "direct",
      fetchImpl: impl,
    });
    expect(result.kind === "error" && result.message).toMatch(/built for direct delivery/);
    expect(calls.some((url) => url.endsWith("/v1/intent"))).toBe(false);
  });
});

describe("signing one transaction (the filler route)", () => {
  const oneTransaction = {
    transactions: [
      {
        status: 200,
        body: {
          flowId: "f_test",
          freshWallet: FRESH,
          depositor: USER.publicKey.toBase58(),
          transactions: [userTransaction("redistribute")],
        },
      },
    ],
  };

  /** Phantom, as measured: approves, then fails the batch call. */
  function phantomLike(log: string[], failSingle = false): FlowSigner {
    return {
      publicKey: USER.publicKey,
      signTransaction: async <T extends AnyTransaction>(transaction: T) => {
        log.push("single");
        if (failSingle)
          throw Object.assign(new Error("Unexpected error"), { error: { code: -32603 } });
        (transaction as Transaction).partialSign(USER);
        return transaction;
      },
      signAllTransactions: async <T extends AnyTransaction>(transactions: T[]) => {
        log.push("batch");
        if (!failSingle) throw new Error("Unexpected error");
        for (const transaction of transactions) (transaction as Transaction).partialSign(USER);
        return transactions;
      },
    };
  }

  it("uses signTransaction, not the batch call, for a single transaction", async () => {
    const log: string[] = [];
    const { result } = run(oneTransaction, phantomLike(log));
    await expect(result).resolves.toMatchObject({ kind: "ok", signedSeparately: false });
    expect(log).toEqual(["single"]);
  });

  it("falls back to the batch call when signTransaction fails for the wallet's own reasons", async () => {
    const log: string[] = [];
    const { result } = run(oneTransaction, phantomLike(log, true));
    await expect(result).resolves.toMatchObject({ kind: "ok" });
    expect(log).toEqual(["single", "batch"]);
  });

  it("does not ask again after a refusal", async () => {
    const log: string[] = [];
    const wallet: FlowSigner = {
      publicKey: USER.publicKey,
      signTransaction: async () => {
        log.push("single");
        throw new Error("User rejected the request.");
      },
      signAllTransactions: async () => {
        log.push("batch");
        throw new Error("should not be called");
      },
    };
    const { result } = run(oneTransaction, wallet);
    await expect(result).resolves.toMatchObject({ kind: "error", stage: "sign" });
    expect(log).toEqual(["single"]);
  });

  it("surfaces the wallet's inner error, not only the adapter's wrapper", () => {
    const wrapped = Object.assign(new Error("Unexpected error"), {
      error: { message: "Transaction too large", code: -32603 },
    });
    const text = describeWalletError(wrapped);
    expect(text).toMatch(
      /^The wallet could not sign: Unexpected error \(Transaction too large, code -32603\)/,
    );
    expect(text).toMatch(/recovery phrase/);
  });
});

describe("describeWalletError, raw Wallet Standard rejections", () => {
  it("reads a plain { code, message } object", () => {
    expect(describeWalletError({ code: -32603, message: "Unexpected error" })).toMatch(
      /Unexpected error \(code -32603\).*Google, Apple or email login/,
    );
  });

  it("adds no network hint to an unrelated failure", () => {
    expect(describeWalletError(new Error("Wallet locked"))).toBe(
      "The wallet could not sign: Wallet locked",
    );
  });
});
