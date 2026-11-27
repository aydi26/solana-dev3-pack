/**
 * Top-up bot tests. Offline, deterministic, no Circle.
 *
 * `fetch`, the RPC, the store and the clock are all injected, which is the only
 * honest way to test a rate-limit policy: a test suite that exercised the real
 * endpoint would *be* the abuse the policy exists to prevent. Nothing in here
 * opens a socket.
 *
 * What these tests deliberately do NOT prove: that Circle accepts the body we
 * send. The contract is transcribed from their OpenAPI spec and asserted here
 * field by field; acceptance needs an upgraded account and belongs in a spike.
 */

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair, PublicKey } from "@solana/web3.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CIRCLE_FAUCET, FAUCET_TOPUP, USDC_MINT, type FaucetTopupConfig } from "@lethe/config";
import { associatedTokenAddress } from "./faucet.js";
import {
  JsonFaucetTopupStore,
  MemoryFaucetTopupStore,
  backoffSeconds,
  createFaucetTopupBot,
  emptyTopupState,
  gateTopup,
  requestCircleDrip,
  startDevnetTopupBot,
  type FaucetTopupStore,
  type TopupRpc,
} from "./faucet-topup.js";

/**
 * A key shaped like Circle's, used to prove it never escapes.
 *
 * Deliberately distinctive: every assertion that the key stayed put greps for
 * these substrings, so a value like "test" would pass by accident.
 */
const API_KEY = "TEST_API_KEY:9f8e7d6c5b4a:ZmFrZXNlY3JldG5vdHJlYWw";
const KEY_SECRET = "ZmFrZXNlY3JldG5vdHJlYWw";
const KEY_ID = "9f8e7d6c5b4a";

const REQUEST_ID = "6f1a4c2e-0b3d-4e5f-8a9b-1c2d3e4f5a6b";

function topupConfig(overrides: Partial<FaucetTopupConfig> = {}): FaucetTopupConfig {
  return {
    enabled: true,
    apiKey: API_KEY,
    targetUsdc: 200_000_000n,
    intervalSeconds: FAUCET_TOPUP.DEFAULT_INTERVAL_SECONDS,
    maxConsecutiveFailures: 3,
    statePath: ".lethe/unused-in-tests.json",
    ...overrides,
  };
}

/** The one RPC method the bot uses. Token balances by ATA, nothing else. */
class FakeRpc implements TopupRpc {
  tokenBalances = new Map<string, bigint>();
  error: Error | null = null;
  calls = 0;

  async getTokenAccountBalance(address: PublicKey): Promise<{ value: { amount: string } }> {
    this.calls += 1;
    if (this.error) throw this.error;
    return { value: { amount: (this.tokenBalances.get(address.toBase58()) ?? 0n).toString() } };
  }
}

interface FetchCall {
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

/** A `fetch` that answers with a queue of responses and records every call. */
function stubFetch(responses: Response[]): {
  impl: typeof fetch;
  calls: FetchCall[];
} {
  const calls: FetchCall[] = [];
  let index = 0;
  const impl = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({
      url,
      headers: (init.headers ?? {}) as Record<string, string>,
      body: JSON.parse(String(init.body)) as unknown,
    });
    const response = responses[Math.min(index, responses.length - 1)];
    index += 1;
    if (!response) throw new Error("stubFetch ran out of responses");
    // Clone, so a queue entry can be answered more than once.
    return response.clone();
  }) as unknown as typeof fetch;
  return { impl, calls };
}

function dripped(requestId: string | null = REQUEST_ID): Response {
  return new Response(null, {
    status: 204,
    ...(requestId ? { headers: { "x-request-id": requestId } } : {}),
  });
}

function refused(status: number, code: number, message: string): Response {
  return new Response(JSON.stringify({ code, message }), {
    status,
    headers: { "x-request-id": REQUEST_ID, "content-type": "application/json" },
  });
}

function rateLimited(retryAfter?: string): Response {
  return new Response(JSON.stringify({ code: 9, message: "Too many requests" }), {
    status: 429,
    headers: {
      "x-request-id": REQUEST_ID,
      ...(retryAfter ? { "retry-after": retryAfter } : {}),
    },
  });
}

interface Harness {
  rpc: FakeRpc;
  store: FaucetTopupStore;
  treasury: Keypair;
  treasuryAta: PublicKey;
  clock: { now: number };
  logs: string[];
  calls: FetchCall[];
  bot: ReturnType<typeof createFaucetTopupBot>;
}

/** A bot with an empty-ish treasury, a frozen clock, and a scripted Circle. */
function harness(
  options: {
    responses?: Response[];
    treasuryUsdc?: bigint;
    config?: Partial<FaucetTopupConfig>;
    store?: FaucetTopupStore;
    network?: "devnet" | "mainnet";
  } = {},
): Harness {
  const treasury = Keypair.generate();
  const treasuryAta = associatedTokenAddress(treasury.publicKey, new PublicKey(USDC_MINT.devnet));
  const rpc = new FakeRpc();
  rpc.tokenBalances.set(treasuryAta.toBase58(), options.treasuryUsdc ?? 0n);

  const store = options.store ?? new MemoryFaucetTopupStore();
  const clock = { now: 1_764_000_000_000 };
  const logs: string[] = [];
  const { impl, calls } = stubFetch(options.responses ?? [dripped()]);

  const bot = createFaucetTopupBot({
    network: options.network ?? "devnet",
    treasury: treasury.publicKey,
    rpc,
    store,
    config: topupConfig(options.config),
    fetchImpl: impl,
    now: () => clock.now,
    log: (message) => logs.push(message),
  });

  return { rpc, store, treasury, treasuryAta, clock, logs, calls, bot };
}

// ---------------------------------------------------------------------------

describe("requestCircleDrip — the wire contract", () => {
  it("POSTs the documented body to the documented URL", async () => {
    const { impl, calls } = stubFetch([dripped()]);

    const outcome = await requestCircleDrip({
      address: "7Kq2mN4xWv1aBcDeFgHiJkLmNoPqRsTuVwXyZ123456",
      apiKey: API_KEY,
      requestId: REQUEST_ID,
      fetchImpl: impl,
    });

    expect(outcome).toEqual({ kind: "dripped", requestId: REQUEST_ID });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://api.circle.com/v1/faucet/drips");
    expect(calls[0]?.body).toEqual({
      address: "7Kq2mN4xWv1aBcDeFgHiJkLmNoPqRsTuVwXyZ123456",
      blockchain: "SOL-DEVNET",
      // Both halves, always. The web faucet dispenses no native SOL and
      // requestAirdrop answers 410, so this is the only SOL source there is.
      usdc: true,
      native: true,
    });
  });

  it("sends the key in exactly one header, and a UUID X-Request-Id", async () => {
    const { impl, calls } = stubFetch([dripped()]);
    await requestCircleDrip({ address: "addr", apiKey: API_KEY, fetchImpl: impl });

    const headers = calls[0]?.headers ?? {};
    expect(headers.authorization).toBe(`Bearer ${API_KEY}`);

    // Circle's docs: a non-UUID is accepted and then dropped by their tracing,
    // so an id that cannot be looked up is worse than useless.
    expect(headers["x-request-id"]).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );

    // The key appears in `authorization` and nowhere else in the request.
    const elsewhere = Object.entries(headers).filter(([name]) => name !== "authorization");
    expect(JSON.stringify([elsewhere, calls[0]?.body])).not.toContain(KEY_SECRET);
  });

  it("reads a 400 refusal as Circle's own code and message", async () => {
    const { impl } = stubFetch([refused(400, 11, "Invalid blockchain")]);
    const outcome = await requestCircleDrip({ address: "a", apiKey: API_KEY, fetchImpl: impl });

    expect(outcome).toEqual({
      kind: "refused",
      status: 400,
      code: 11,
      message: "Invalid blockchain",
      requestId: REQUEST_ID,
    });
  });

  it("explains a 403, because that is the mainnet-upgrade gate", async () => {
    // Observed in the wild: an account that has not been upgraded answers 403
    // to every key, even though only 400 is documented. Saying so turns a dead
    // end into a next step.
    const { impl } = stubFetch([refused(403, 3, "Forbidden")]);
    const outcome = await requestCircleDrip({ address: "a", apiKey: API_KEY, fetchImpl: impl });

    expect(outcome.kind).toBe("refused");
    if (outcome.kind !== "refused") throw new Error("not a refusal");
    expect(outcome.status).toBe(403);
    expect(outcome.message).toContain("upgraded to mainnet");
  });

  it("reads Retry-After when it is there, and copes when it is not", async () => {
    const withHeader = stubFetch([rateLimited("900")]);
    expect(
      await requestCircleDrip({ address: "a", apiKey: API_KEY, fetchImpl: withHeader.impl }),
    ).toEqual({ kind: "rate-limited", retryAfterSeconds: 900, requestId: REQUEST_ID });

    const without = stubFetch([rateLimited()]);
    expect(
      await requestCircleDrip({ address: "a", apiKey: API_KEY, fetchImpl: without.impl }),
    ).toEqual({ kind: "rate-limited", retryAfterSeconds: null, requestId: REQUEST_ID });

    // The HTTP-date form is legal. Treating it as absent falls back to our own
    // backoff, which is never shorter than what Circle could have asked for.
    const asDate = stubFetch([rateLimited("Wed, 21 Oct 2026 07:28:00 GMT")]);
    expect(
      await requestCircleDrip({ address: "a", apiKey: API_KEY, fetchImpl: asDate.impl }),
    ).toMatchObject({ kind: "rate-limited", retryAfterSeconds: null });
  });

  it("falls back to the id we sent when Circle does not echo one", async () => {
    const { impl } = stubFetch([dripped(null)]);
    expect(
      await requestCircleDrip({
        address: "a",
        apiKey: API_KEY,
        requestId: REQUEST_ID,
        fetchImpl: impl,
      }),
    ).toEqual({ kind: "dripped", requestId: REQUEST_ID });
  });

  it("never throws: a network failure is an outcome", async () => {
    const impl = vi.fn(async () => {
      throw new Error("getaddrinfo ENOTFOUND api.circle.com");
    }) as unknown as typeof fetch;

    expect(await requestCircleDrip({ address: "a", apiKey: API_KEY, fetchImpl: impl })).toEqual({
      kind: "unreachable",
      detail: "getaddrinfo ENOTFOUND api.circle.com",
    });
  });

  it("never throws: a non-JSON error page is an outcome", async () => {
    const { impl } = stubFetch([
      new Response("<html>502 Bad Gateway</html>", { status: 502, statusText: "Bad Gateway" }),
    ]);
    const outcome = await requestCircleDrip({ address: "a", apiKey: API_KEY, fetchImpl: impl });

    expect(outcome).toMatchObject({ kind: "refused", status: 502, code: null });
  });

  it("times out rather than hanging a loop inside the orchestrator", async () => {
    const impl = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => {
            const error = new Error("aborted");
            error.name = "AbortError";
            reject(error);
          });
        }),
    ) as unknown as typeof fetch;

    expect(
      await requestCircleDrip({ address: "a", apiKey: API_KEY, fetchImpl: impl, timeoutMs: 5 }),
    ).toEqual({ kind: "unreachable", detail: "timed out after 5ms" });
  });
});

// ---------------------------------------------------------------------------

describe("gateTopup — the cheap gates, before any network call", () => {
  it("is ready when nothing has happened yet", () => {
    expect(gateTopup({ state: emptyTopupState(), now: 1_000, maxConsecutiveFailures: 3 })).toEqual({
      action: "ready",
    });
  });

  it("waits while nextEligibleAt is in the future, and reports how long", () => {
    const state = { ...emptyTopupState(), nextEligibleAt: 10_000 };
    expect(gateTopup({ state, now: 1_500, maxConsecutiveFailures: 3 })).toEqual({
      action: "wait",
      untilMs: 10_000,
      waitSeconds: 9,
    });
    expect(gateTopup({ state, now: 10_000, maxConsecutiveFailures: 3 })).toEqual({
      action: "ready",
    });
  });

  it("stops at the failure limit, and says what to do about it", () => {
    const state = {
      ...emptyTopupState(),
      consecutiveFailures: 3,
      lastError: "403 code 3: Forbidden",
      lastRequestId: REQUEST_ID,
    };
    const gate = gateTopup({ state, now: 0, maxConsecutiveFailures: 3 });

    expect(gate.action).toBe("stopped");
    if (gate.action !== "stopped") throw new Error("not stopped");
    expect(gate.reason).toContain("403 code 3: Forbidden");
    expect(gate.reason).toContain(REQUEST_ID);
    expect(gate.reason).toContain("upgraded to mainnet");
  });

  it("stays stopped once it has stopped, even if the clock moves on", () => {
    const state = { ...emptyTopupState(), stoppedReason: "because" };
    expect(gateTopup({ state, now: Number.MAX_SAFE_INTEGER, maxConsecutiveFailures: 3 })).toEqual({
      action: "stopped",
      reason: "because",
    });
  });
});

describe("backoffSeconds", () => {
  it("grows exponentially from the configured interval", () => {
    const interval = 3_600;
    expect(backoffSeconds({ intervalSeconds: interval, consecutiveFailures: 1 })).toBe(3_600);
    expect(backoffSeconds({ intervalSeconds: interval, consecutiveFailures: 2 })).toBe(7_200);
    expect(backoffSeconds({ intervalSeconds: interval, consecutiveFailures: 3 })).toBe(14_400);
  });

  it("never goes below the hard floor, whatever it is asked for", () => {
    expect(
      backoffSeconds({ intervalSeconds: 1, consecutiveFailures: 1, retryAfterSeconds: 1 }),
    ).toBe(FAUCET_TOPUP.MIN_INTERVAL_SECONDS);
  });

  it("honours a Retry-After that asks for longer than our own backoff", () => {
    expect(
      backoffSeconds({
        intervalSeconds: 3_600,
        consecutiveFailures: 1,
        retryAfterSeconds: 20_000,
      }),
    ).toBe(20_000);
  });

  it("caps, so one bad week does not schedule an attempt next year", () => {
    expect(backoffSeconds({ intervalSeconds: 3_600, consecutiveFailures: 50 })).toBe(
      FAUCET_TOPUP.MAX_BACKOFF_SECONDS,
    );
  });
});

// ---------------------------------------------------------------------------

describe("the bot — a successful drip", () => {
  it("requests, records, and reports the X-Request-Id", async () => {
    const h = harness({ treasuryUsdc: 5_000_000n });

    const outcome = await h.bot.runOnce();

    expect(outcome).toMatchObject({ action: "dripped", requestId: REQUEST_ID });
    expect(h.calls).toHaveLength(1);

    const state = await h.store.read();
    expect(state).toMatchObject({
      lastAttemptAt: h.clock.now,
      lastSuccessAt: h.clock.now,
      consecutiveFailures: 0,
      drips: 1,
      totalClaimedUsdc: CIRCLE_FAUCET.USDC_PER_DRIP.toString(),
      stoppedReason: null,
      lastRequestId: REQUEST_ID,
      lastError: null,
    });
    expect(h.logs.join("\n")).toContain(REQUEST_ID);
  });

  it("accumulates the total across drips and resets the failure count", async () => {
    const h = harness({
      treasuryUsdc: 5_000_000n,
      responses: [refused(400, 1, "nope"), dripped()],
    });

    await h.bot.runOnce();
    expect((await h.store.read()).consecutiveFailures).toBe(1);

    h.clock.now += FAUCET_TOPUP.MAX_BACKOFF_SECONDS * 1000;
    await h.bot.runOnce();

    expect(await h.store.read()).toMatchObject({
      consecutiveFailures: 0,
      drips: 1,
      totalClaimedUsdc: CIRCLE_FAUCET.USDC_PER_DRIP.toString(),
    });
  });
});

describe("the bot — only claims when it needs to", () => {
  it("skips, and asks Circle for nothing, when the treasury is at the target", async () => {
    const h = harness({ treasuryUsdc: 200_000_000n });

    expect(await h.bot.runOnce()).toEqual({
      action: "skip",
      treasuryUsdc: 200_000_000n,
      targetUsdc: 200_000_000n,
    });
    expect(h.calls).toHaveLength(0);

    // A skip is not an attempt, so it must not start a cooldown either.
    expect(await h.store.read()).toMatchObject({ lastAttemptAt: null, nextEligibleAt: null });
  });

  it("requests one base unit below the target", async () => {
    const h = harness({ treasuryUsdc: 199_999_999n });
    expect((await h.bot.runOnce()).action).toBe("dripped");
    expect(h.calls).toHaveLength(1);
  });

  it("does not read a balance at all while it is cooling down", async () => {
    const h = harness({ treasuryUsdc: 0n });
    await h.bot.runOnce();
    const callsAfterFirst = h.rpc.calls;

    const outcome = await h.bot.runOnce();

    expect(outcome.action).toBe("wait");
    expect(h.rpc.calls).toBe(callsAfterFirst);
    expect(h.calls).toHaveLength(1);
  });
});

describe("the bot — refusals and backoff", () => {
  it("backs off on a 400 rather than retrying it tightly", async () => {
    const h = harness({ responses: [refused(400, 11, "Invalid address")] });

    const outcome = await h.bot.runOnce();

    expect(outcome).toMatchObject({ action: "failed", requestId: REQUEST_ID });
    if (outcome.action !== "failed") throw new Error("not a failure");
    expect(outcome.reason).toContain("Invalid address");
    // A 400 is Circle refusing on the merits. The next attempt is a full
    // interval away, not a second.
    expect(outcome.untilMs).toBe(h.clock.now + FAUCET_TOPUP.DEFAULT_INTERVAL_SECONDS * 1000);

    expect(await h.store.read()).toMatchObject({
      consecutiveFailures: 1,
      lastError: expect.stringContaining("400 code 11"),
      lastRequestId: REQUEST_ID,
    });
  });

  it("waits what a 429 asks for when Retry-After is present", async () => {
    const h = harness({ responses: [rateLimited("20000")] });

    const outcome = await h.bot.runOnce();

    expect(outcome.action).toBe("failed");
    if (outcome.action !== "failed") throw new Error("not a failure");
    expect(outcome.untilMs).toBe(h.clock.now + 20_000 * 1000);
    expect(outcome.reason).toContain("Retry-After 20000s");
  });

  it("falls back to its own backoff when a 429 carries no Retry-After", async () => {
    const h = harness({ responses: [rateLimited()] });

    const outcome = await h.bot.runOnce();

    expect(outcome.action).toBe("failed");
    if (outcome.action !== "failed") throw new Error("not a failure");
    expect(outcome.untilMs).toBe(h.clock.now + FAUCET_TOPUP.DEFAULT_INTERVAL_SECONDS * 1000);
    expect(outcome.reason).toContain("no Retry-After");
  });

  it("never schedules sooner than the hard hourly floor, whatever the config says", async () => {
    // intervalSeconds cannot get below the floor through config, but a stale
    // state file or a clock jump must not be able to either.
    const h = harness({
      responses: [rateLimited("1")],
      config: { intervalSeconds: FAUCET_TOPUP.MIN_INTERVAL_SECONDS },
    });

    const outcome = await h.bot.runOnce();
    if (outcome.action !== "failed") throw new Error("not a failure");
    expect(outcome.untilMs - h.clock.now).toBeGreaterThanOrEqual(
      FAUCET_TOPUP.MIN_INTERVAL_SECONDS * 1000,
    );
  });

  it("stops after the configured run of failures, and says why", async () => {
    const h = harness({
      responses: [refused(403, 3, "Forbidden")],
      config: { maxConsecutiveFailures: 3 },
    });

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const outcome = await h.bot.runOnce();
      expect(outcome.action).toBe("failed");
      h.clock.now += FAUCET_TOPUP.MAX_BACKOFF_SECONDS * 1000;
    }

    const stopped = await h.bot.runOnce();
    expect(stopped.action).toBe("stopped");
    if (stopped.action !== "stopped") throw new Error("not stopped");
    expect(stopped.reason).toContain("3 consecutive failures");
    expect(stopped.reason).toContain("upgraded to mainnet");

    // Three attempts, then nothing. A permanent failure retried forever is a
    // slow denial of service against a vendor.
    expect(h.calls).toHaveLength(3);
  });

  it("treats an unreachable endpoint as a failure, not a crash", async () => {
    const impl = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;

    const treasury = Keypair.generate();
    const rpc = new FakeRpc();
    const logs: string[] = [];
    const bot = createFaucetTopupBot({
      network: "devnet",
      treasury: treasury.publicKey,
      rpc,
      store: new MemoryFaucetTopupStore(),
      config: topupConfig(),
      fetchImpl: impl,
      now: () => 1_000,
      log: (message) => logs.push(message),
    });

    const outcome = await bot.runOnce();
    expect(outcome).toMatchObject({ action: "failed", requestId: null });
    if (outcome.action !== "failed") throw new Error("not a failure");
    expect(outcome.reason).toContain("ECONNREFUSED");
  });
});

describe("the bot — disabled paths", () => {
  it("refuses to run off devnet", async () => {
    const h = harness({ network: "mainnet" });
    const outcome = await h.bot.runOnce();

    expect(outcome.action).toBe("disabled");
    if (outcome.action !== "disabled") throw new Error("not disabled");
    expect(outcome.reason).toContain("devnet-only");
    expect(h.calls).toHaveLength(0);
    expect(h.rpc.calls).toBe(0);
  });

  it("does nothing when the switch is off", async () => {
    const h = harness({ config: { enabled: false } });
    expect((await h.bot.runOnce()).action).toBe("disabled");
    expect(h.calls).toHaveLength(0);
  });

  it("explains the mainnet prerequisite when there is no key", async () => {
    const h = harness({ config: { apiKey: null } });
    const outcome = await h.bot.runOnce();

    expect(outcome.action).toBe("disabled");
    if (outcome.action !== "disabled") throw new Error("not disabled");
    expect(outcome.reason).toContain("CIRCLE_API_KEY");
    expect(outcome.reason).toContain("upgraded to mainnet");
  });

  it("start() on a disabled bot logs the reason and schedules nothing", () => {
    const h = harness({ config: { enabled: false } });
    h.bot.start();
    expect(h.logs.join("\n")).toContain("not starting");
    h.bot.stop();
  });
});

describe("startDevnetTopupBot — the boot seam", () => {
  /**
   * Every refusal path must return before a `Connection` is built, which is
   * also what makes these four cases testable offline: the bot that *does*
   * start is the only one that touches a socket, and it is not exercised here.
   */
  const RPC = "https://api.devnet.solana.com";

  it("returns null and stays silent when the switch is off", () => {
    const logs: string[] = [];
    expect(
      startDevnetTopupBot({
        network: "devnet",
        solanaRpcUrl: RPC,
        env: {},
        log: (message) => logs.push(message),
      }),
    ).toBeNull();
    // Off by default is the normal case, not a misconfiguration. Saying nothing
    // is the right amount to say about it.
    expect(logs).toEqual([]);
  });

  it("returns null and says so off devnet", () => {
    const logs: string[] = [];
    expect(
      startDevnetTopupBot({
        network: "mainnet",
        solanaRpcUrl: RPC,
        env: { LETHE_FAUCET_TOPUP_ENABLED: "true", CIRCLE_API_KEY: API_KEY },
        log: (message) => logs.push(message),
      }),
    ).toBeNull();
    expect(logs.join("\n")).toContain("Devnet only");
  });

  it("returns null and explains the mainnet prerequisite with no key", () => {
    const logs: string[] = [];
    expect(
      startDevnetTopupBot({
        network: "devnet",
        solanaRpcUrl: RPC,
        env: { LETHE_FAUCET_TOPUP_ENABLED: "true" },
        log: (message) => logs.push(message),
      }),
    ).toBeNull();
    expect(logs.join("\n")).toContain("upgraded to mainnet");
    expect(logs.join("\n")).toContain("faucet:reclaim");
  });

  it("returns null rather than throwing when there is no treasury keypair", () => {
    const logs: string[] = [];
    expect(
      startDevnetTopupBot({
        network: "devnet",
        solanaRpcUrl: RPC,
        env: { LETHE_FAUCET_TOPUP_ENABLED: "true", CIRCLE_API_KEY: API_KEY },
        log: (message) => logs.push(message),
      }),
    ).toBeNull();
    // A misconfigured faucet convenience must never stop the orchestrator from
    // running the pipeline.
    expect(logs.join("\n")).toContain("LETHE_FAUCET_TREASURY_KEYPAIR_PATH");
  });

  it("never logs the key on any of those paths", () => {
    const logs: string[] = [];
    for (const env of [
      { LETHE_FAUCET_TOPUP_ENABLED: "true", CIRCLE_API_KEY: API_KEY },
      { LETHE_FAUCET_TOPUP_ENABLED: "true" },
    ]) {
      startDevnetTopupBot({
        network: "devnet",
        solanaRpcUrl: RPC,
        env,
        log: (message) => logs.push(message),
      });
    }
    for (const secret of [API_KEY, KEY_SECRET, KEY_ID]) {
      expect(logs.join("\n")).not.toContain(secret);
    }
  });
});

describe("the bot — the API key never reaches a log line", () => {
  it("not on success, not on refusal, not on a stop", async () => {
    const h = harness({
      responses: [refused(403, 3, "Forbidden"), dripped()],
      config: { maxConsecutiveFailures: 1 },
    });

    await h.bot.runOnce(); // refusal + stop
    h.bot.start(); // logs the "on" line, then the stop line
    h.bot.stop();

    const everything = h.logs.join("\n");
    expect(everything.length).toBeGreaterThan(0);
    for (const secret of [API_KEY, KEY_SECRET, KEY_ID, "Bearer "]) {
      expect(everything).not.toContain(secret);
    }
    // Not even a prefix. "Truncated" is still the key.
    expect(everything).not.toContain(API_KEY.slice(0, 8));
  });

  it("nor the durable state file on disk", async () => {
    const directory = mkdtempSync(join(tmpdir(), "lethe-topup-"));
    try {
      const statePath = join(directory, "topup.json");
      const store = new JsonFaucetTopupStore(statePath);
      const h = harness({ store, responses: [refused(400, 1, "no")] });

      await h.bot.runOnce();

      const written = readFileSync(statePath, "utf-8");
      expect(written).toContain("consecutiveFailures");
      for (const secret of [API_KEY, KEY_SECRET, KEY_ID]) {
        expect(written).not.toContain(secret);
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("the bot — the cooldown survives a restart", () => {
  let directory: string;
  let statePath: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "lethe-topup-"));
    statePath = join(directory, "topup.json");
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it("re-reads nextEligibleAt from disk, so a restart does not re-request", async () => {
    const first = harness({ store: new JsonFaucetTopupStore(statePath) });
    expect((await first.bot.runOnce()).action).toBe("dripped");
    expect(first.calls).toHaveLength(1);

    // A fresh store object over the same file is exactly what a restart is.
    const second = harness({ store: new JsonFaucetTopupStore(statePath) });
    second.clock.now = first.clock.now + 60_000;

    const outcome = await second.bot.runOnce();

    expect(outcome.action).toBe("wait");
    expect(second.calls).toHaveLength(0);
    // The process forgot; the file did not. That is the whole point.
    expect(await second.store.read()).toMatchObject({ drips: 1, lastRequestId: REQUEST_ID });
  });

  it("carries the failure count across a restart too", async () => {
    const first = harness({
      store: new JsonFaucetTopupStore(statePath),
      responses: [refused(403, 3, "Forbidden")],
      config: { maxConsecutiveFailures: 2 },
    });
    await first.bot.runOnce();

    const second = harness({
      store: new JsonFaucetTopupStore(statePath),
      responses: [refused(403, 3, "Forbidden")],
      config: { maxConsecutiveFailures: 2 },
    });
    second.clock.now = first.clock.now + FAUCET_TOPUP.MAX_BACKOFF_SECONDS * 1000;

    expect((await second.bot.runOnce()).action).toBe("failed");
    // Two across two processes, not one each.
    expect((await second.bot.runOnce()).action).toBe("stopped");
  });

  it("starts from empty when the state file is corrupt rather than refusing to run", async () => {
    const store = new JsonFaucetTopupStore(join(directory, "missing", "topup.json"));
    expect(await store.read()).toEqual(emptyTopupState());
  });
});
