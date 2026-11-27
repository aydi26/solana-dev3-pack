/**
 * Faucet tests. Offline, deterministic, no cluster.
 *
 * The `Connection` and the claim store are injected, so every branch that
 * matters — a refused airdrop, a dry treasury, a missing token account, a
 * transfer that does not land — is reachable without devnet cooperating.
 *
 * What these tests deliberately do NOT prove: that the two hand-rolled
 * instruction layouts are accepted by the live programs. Byte offsets are
 * asserted here; acceptance belongs in a spike.
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair, PublicKey, SystemProgram, type Signer, type Transaction } from "@solana/web3.js";
import { beforeEach, describe, expect, it } from "vitest";
import { FAUCET, SPL_TOKEN_PROGRAMS, USDC_MINT, baseUnitsToUsdc } from "@lethe/config";
import {
  CLAIM_SOL_COST_LAMPORTS,
  JsonFaucetStore,
  MemoryFaucetStore,
  associatedTokenAddress,
  createAtaIdempotentInstruction,
  createFaucetHandler,
  decideReservation,
  formatSol,
  parseFaucetAddress,
  registerFaucetRoutes,
  transferCheckedInstruction,
  wholeUsdc,
  type FaucetDeps,
  type FaucetRpc,
  type FaucetResult,
  type FaucetSuccessBody,
} from "./faucet.js";
import { buildRouter, type ServerDeps } from "./server.js";

const USDC_DEVNET_MINT = new PublicKey(USDC_MINT.devnet);

/**
 * A fixed, valid, on-curve recipient. Derived from a constant seed rather than
 * pasted as a literal, because a hand-typed base58 string is only *probably* a
 * real ed25519 point and the handler correctly rejects the ones that are not.
 */
const RECIPIENT = Keypair.fromSeed(Uint8Array.from({ length: 32 }, () => 7)).publicKey.toBase58();

/** A programmable fake. Every method is a knob a test can turn. */
class FakeRpc implements FaucetRpc {
  /** Lamport balances by base58 address. Anything absent is zero. */
  balances = new Map<string, number>();
  /** Token balances in base units by ATA address. */
  tokenBalances = new Map<string, bigint>();
  /** Addresses that already have an account. */
  existingAccounts = new Set<string>();
  /** Set to make `requestAirdrop` reject. */
  airdropError: Error | null = null;
  /** Set to make `getTokenAccountBalance` reject, as it does for a missing account. */
  tokenBalanceError: Error | null = null;
  /** Set to make `sendTransaction` reject. */
  sendError: Error | null = null;
  /** Set to make `confirmTransaction` report a failed transaction. */
  confirmError: unknown = null;

  airdropCalls: Array<{ address: string; lamports: number }> = [];
  sentTransactions: Array<{ transaction: Transaction; signers: Signer[] }> = [];

  async getBalance(address: PublicKey): Promise<number> {
    return this.balances.get(address.toBase58()) ?? 0;
  }

  async requestAirdrop(address: PublicKey, lamports: number): Promise<string> {
    this.airdropCalls.push({ address: address.toBase58(), lamports });
    if (this.airdropError) throw this.airdropError;
    return "sol-signature";
  }

  async getAccountInfo(address: PublicKey): Promise<{ owner: PublicKey } | null> {
    return this.existingAccounts.has(address.toBase58())
      ? { owner: new PublicKey(SPL_TOKEN_PROGRAMS.TOKEN) }
      : null;
  }

  async getTokenAccountBalance(address: PublicKey): Promise<{ value: { amount: string } }> {
    if (this.tokenBalanceError) throw this.tokenBalanceError;
    return { value: { amount: (this.tokenBalances.get(address.toBase58()) ?? 0n).toString() } };
  }

  async getLatestBlockhash(): Promise<{ blockhash: string; lastValidBlockHeight: number }> {
    return { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1_000 };
  }

  async sendTransaction(transaction: Transaction, signers: Signer[]): Promise<string> {
    this.sentTransactions.push({ transaction, signers });
    if (this.sendError) throw this.sendError;
    return "usdc-signature";
  }

  async confirmTransaction(): Promise<{ value: { err: unknown } }> {
    return { value: { err: this.confirmError } };
  }
}

interface Harness {
  rpc: FakeRpc;
  store: MemoryFaucetStore;
  treasury: Keypair;
  treasuryAta: PublicKey;
  clock: { now: number };
  logs: string[];
  claim: (address?: unknown) => Promise<FaucetResult>;
}

/** A faucet with a seeded treasury, a recipient with no SOL, and a frozen clock. */
function harness(overrides: Partial<FaucetDeps> = {}): Harness {
  const treasury = Keypair.generate();
  const treasuryAta = associatedTokenAddress(treasury.publicKey, USDC_DEVNET_MINT);
  const rpc = new FakeRpc();
  const store = new MemoryFaucetStore();
  const clock = { now: 1_764_000_000_000 };
  const logs: string[] = [];

  // 500 USDC and 2 SOL in the treasury: a healthy starting pot.
  rpc.tokenBalances.set(treasuryAta.toBase58(), 500_000_000n);
  rpc.balances.set(treasury.publicKey.toBase58(), 2_000_000_000);

  const handler = createFaucetHandler({
    network: "devnet",
    rpc,
    store,
    treasury: () => treasury,
    now: () => clock.now,
    log: (message) => logs.push(message),
    ...overrides,
  });

  return {
    rpc,
    store,
    treasury,
    treasuryAta,
    clock,
    logs,
    claim: (address: unknown = RECIPIENT) => handler({ address }),
  };
}

function expectSuccess(result: FaucetResult): FaucetSuccessBody {
  expect(result.status).toBe(200);
  if (result.status !== 200) throw new Error("not a success");
  return result.body;
}

/**
 * Enough of `ServerDeps` to build the router.
 *
 * `buildRouter` only closes over its dependencies — nothing is dereferenced
 * until a request arrives, and this test never sends one through a route other
 * than the faucet's. The cast is the honest way to say that.
 */
function routerDeps(): ServerDeps {
  return {} as unknown as ServerDeps;
}

// ---------------------------------------------------------------------------

describe("registerFaucetRoutes", () => {
  it("adds POST /v1/faucet to the router the server builds", () => {
    const router = buildRouter(routerDeps());
    // The defect: the module exported no registrar, so the hook in server.ts
    // warned and this route never existed. The button rendered a red 404.
    expect(router.describeRoutes()).not.toContain("POST /v1/faucet");

    registerFaucetRoutes(router, {
      config: { network: "devnet", solanaRpcUrl: "http://127.0.0.1:8899" },
    });

    expect(router.describeRoutes()).toContain("POST /v1/faucet");
  });

  it("routes a POST through to a structured body rather than a 404", async () => {
    const router = buildRouter(routerDeps());
    registerFaucetRoutes(router, {
      config: { network: "devnet", solanaRpcUrl: "http://127.0.0.1:8899" },
    });

    const matched = router.match("POST", "/v1/faucet");
    expect(matched).not.toBeNull();

    // A bad address is answered before the treasury, the store or the RPC is
    // touched, so this asserts the wiring without depending on the environment.
    const result = await matched?.route.handler({
      params: {},
      body: { address: "not a pubkey" },
      url: new URL("http://localhost/v1/faucet"),
    });
    expect(result).toEqual({ status: 400, body: { error: "invalid_address" } });
  });

  it("still registers the route off devnet, so the UI gets faucet_disabled not a 404", async () => {
    const router = buildRouter(routerDeps());
    registerFaucetRoutes(router, {
      config: { network: "mainnet", solanaRpcUrl: "http://127.0.0.1:8899" },
    });

    const matched = router.match("POST", "/v1/faucet");
    const result = await matched?.route.handler({
      params: {},
      body: { address: RECIPIENT },
      url: new URL("http://localhost/v1/faucet"),
    });
    expect(result).toEqual({ status: 503, body: { error: "faucet_disabled" } });
  });
});

describe("parseFaucetAddress", () => {
  it("accepts a real base58 pubkey", () => {
    expect(parseFaucetAddress(RECIPIENT)?.toBase58()).toBe(RECIPIENT);
  });

  it("trims surrounding whitespace", () => {
    expect(parseFaucetAddress(`  ${RECIPIENT}\n`)?.toBase58()).toBe(RECIPIENT);
  });

  it("rejects anything that is not a string", () => {
    for (const bad of [undefined, null, 42, {}, [], true]) {
      expect(parseFaucetAddress(bad)).toBeNull();
    }
  });

  it("rejects garbage, wrong lengths, and non-base58 alphabets", () => {
    for (const bad of [
      "",
      "not-an-address",
      "0xdeadbeef",
      "deadbeef",
      // Base58 excludes 0, O, I and l; these must not slip through.
      `0${RECIPIENT.slice(1)}`,
      `I${RECIPIENT.slice(1)}`,
      `l${RECIPIENT.slice(1)}`,
      RECIPIENT.slice(0, 20),
      `${RECIPIENT}${RECIPIENT}`,
    ]) {
      expect(parseFaucetAddress(bad)).toBeNull();
    }
  });

  it("rejects the default all-zero pubkey", () => {
    expect(parseFaucetAddress(PublicKey.default.toBase58())).toBeNull();
  });

  it("rejects an off-curve address — nobody can sign for a PDA", () => {
    const [pda] = PublicKey.findProgramAddressSync(
      [Buffer.from("lethe-faucet-test")],
      SystemProgram.programId,
    );
    expect(PublicKey.isOnCurve(pda.toBytes())).toBe(false);
    expect(parseFaucetAddress(pda.toBase58())).toBeNull();
  });
});

describe("POST /v1/faucet — the happy path", () => {
  it("returns the documented contract", async () => {
    const h = harness();
    h.rpc.existingAccounts.add(
      associatedTokenAddress(new PublicKey(RECIPIENT), USDC_DEVNET_MINT).toBase58(),
    );

    const body = expectSuccess(await h.claim());

    expect(body).toMatchObject({
      sol: "0.1",
      // 10, not 25. See FAUCET.USDC_AMOUNT — a claim is sized against
      // MIN_FLOW_AMOUNT, not against the most a tester might enjoy.
      usdc: "10",
      solSignature: "sol-signature",
      usdcSignature: "usdc-signature",
      remaining: "490",
      ataCreated: false,
    });
  });

  it("honours an overridden claim amount end to end", async () => {
    // LETHE_FAUCET_USDC_AMOUNT exists so an operator can trade claim size
    // against pot size without editing a constant. 25 is what the default used
    // to be; the point is that the handler reads it rather than hard-wiring it.
    const h = harness({ usdcAmount: 25_000_000n });

    const body = expectSuccess(await h.claim());

    expect(body.usdc).toBe("25");
    expect(body.remaining).toBe("475");
    expect(
      h.rpc.sentTransactions[0]?.transaction.instructions.at(-1)?.data.readBigUInt64LE(1),
    ).toBe(25_000_000n);
    expect(await h.store.read(RECIPIENT)).toMatchObject({ usdc: "25000000" });
  });

  it("airdrops exactly FAUCET.SOL_LAMPORTS to the recipient", async () => {
    const h = harness();
    await h.claim();

    expect(h.rpc.airdropCalls).toEqual([
      { address: RECIPIENT, lamports: Number(FAUCET.SOL_LAMPORTS) },
    ]);
  });

  it("transfers from the treasury ATA and is signed only by the treasury", async () => {
    const h = harness();
    await h.claim();

    const sent = h.rpc.sentTransactions[0];
    expect(sent).toBeDefined();
    expect(sent?.signers.map((signer) => signer.publicKey.toBase58())).toEqual([
      h.treasury.publicKey.toBase58(),
    ]);
    expect(sent?.transaction.feePayer?.toBase58()).toBe(h.treasury.publicKey.toBase58());

    const transfer = sent?.transaction.instructions.at(-1);
    expect(transfer?.keys[0]?.pubkey.toBase58()).toBe(h.treasuryAta.toBase58());
    expect(transfer?.keys[1]?.pubkey.toBase58()).toBe(USDC_MINT.devnet);
  });

  it("never touches the mainnet mint", async () => {
    const h = harness();
    await h.claim();

    const accounts = (h.rpc.sentTransactions[0]?.transaction.instructions ?? []).flatMap((ix) =>
      ix.keys.map((key) => key.pubkey.toBase58()),
    );
    expect(accounts).not.toContain(USDC_MINT.mainnet);
    expect(accounts).toContain(USDC_MINT.devnet);
  });

  it("records the claim so it survives a restart", async () => {
    const h = harness();
    await h.claim();

    expect(await h.store.read(RECIPIENT)).toEqual({
      at: h.clock.now,
      count: 1,
      usdc: FAUCET.USDC_AMOUNT.toString(),
    });
    expect(await h.store.stats()).toEqual({
      addresses: 1,
      claimsServed: 1,
      usdcDispensed: FAUCET.USDC_AMOUNT,
    });
  });
});

describe("POST /v1/faucet — invalid address", () => {
  it("answers 400 and attempts nothing", async () => {
    const h = harness();
    const result = await h.claim("definitely not a pubkey");

    expect(result).toEqual({ status: 400, body: { error: "invalid_address" } });
    expect(h.rpc.airdropCalls).toHaveLength(0);
    expect(h.rpc.sentTransactions).toHaveLength(0);
  });

  it("answers 400 for a missing body", async () => {
    const h = harness();
    const handler = createFaucetHandler({
      network: "devnet",
      rpc: h.rpc,
      store: h.store,
      treasury: () => h.treasury,
    });

    expect((await handler(undefined)).status).toBe(400);
    expect((await handler(null)).status).toBe(400);
    expect((await handler({})).status).toBe(400);
    expect((await handler("7Kq2")).status).toBe(400);
  });
});

describe("POST /v1/faucet — rate limiting", () => {
  it("answers 429 with the remaining cooldown", async () => {
    const h = harness();
    await h.store.write(RECIPIENT, { at: h.clock.now - 600_000, count: 1, usdc: "25000000" });

    const result = await h.claim();

    expect(result).toEqual({
      status: 429,
      body: { error: "rate_limited", retryAfterSeconds: FAUCET.COOLDOWN_SECONDS - 600 },
    });
    expect(h.rpc.sentTransactions).toHaveLength(0);
  });

  it("blocks a second claim immediately after the first", async () => {
    const h = harness();
    expect((await h.claim()).status).toBe(200);

    const second = await h.claim();
    expect(second.status).toBe(429);
    expect(second.body).toMatchObject({ retryAfterSeconds: FAUCET.COOLDOWN_SECONDS });
  });

  it("allows a claim once the window has passed, and accumulates the total", async () => {
    const h = harness();
    await h.claim();

    h.clock.now += FAUCET.COOLDOWN_SECONDS * 1000;
    expect((await h.claim()).status).toBe(200);

    expect(await h.store.read(RECIPIENT)).toMatchObject({
      count: 2,
      usdc: (FAUCET.USDC_AMOUNT * 2n).toString(),
    });
  });

  it("honours an overridden cooldown", async () => {
    const h = harness({ cooldownSeconds: 60 });
    await h.claim();

    h.clock.now += 30_000;
    expect(await h.claim()).toMatchObject({ body: { retryAfterSeconds: 30 } });

    h.clock.now += 30_000;
    expect((await h.claim()).status).toBe(200);
  });

  it("rate-limits per address, not globally", async () => {
    const h = harness();
    const other = Keypair.generate().publicKey.toBase58();

    expect((await h.claim()).status).toBe(200);
    expect((await h.claim(other)).status).toBe(200);
  });
});

describe("decideReservation", () => {
  const previous = { at: 2_000_000, count: 1, usdc: "25000000" };

  it("grants a first claim and reports no previous record", () => {
    expect(decideReservation(null, 3_600_000, 5_000_000)).toEqual({
      granted: true,
      previous: null,
      at: 5_000_000,
    });
  });

  it("grants once the window has passed and carries the previous record back", () => {
    expect(decideReservation(previous, 3_600_000, 2_000_000 + 3_600_000)).toEqual({
      granted: true,
      previous,
      at: 5_600_000,
    });
  });

  it("refuses inside the window, rounding the wait up", () => {
    expect(decideReservation(previous, 3_600_000, 2_000_500)).toEqual({
      granted: false,
      retryAfterSeconds: 3600,
    });
    expect(decideReservation(previous, 3_600_000, 5_599_999)).toEqual({
      granted: false,
      retryAfterSeconds: 1,
    });
  });

  it("clamps a backwards clock instead of granting a free claim", () => {
    // The old guard was `elapsed >= 0 && elapsed < cooldownMs`, so a negative
    // elapsed fell straight through the rate limit. Clamped, it refuses.
    expect(decideReservation(previous, 3_600_000, 1_000_000)).toEqual({
      granted: false,
      retryAfterSeconds: 3600,
    });
    expect(decideReservation(previous, 3_600_000, 0)).toEqual({
      granted: false,
      retryAfterSeconds: 3600,
    });
  });

  it("grants everything when the cooldown is zero", () => {
    expect(decideReservation(previous, 0, 2_000_000)).toMatchObject({ granted: true });
  });
});

describe("POST /v1/faucet — the reservation", () => {
  it("serves exactly one of eight concurrent claims for the same address", async () => {
    const h = harness();

    const results = await Promise.all(Array.from({ length: 8 }, () => h.claim()));

    // Before `reserve`, all eight read "no claim yet" during the two RPC round
    // trips that followed, all passed the cooldown, and all eight were served.
    expect(results.filter((result) => result.status === 200)).toHaveLength(1);
    expect(results.filter((result) => result.status === 429)).toHaveLength(7);
    expect(h.rpc.sentTransactions).toHaveLength(1);
    expect(await h.store.read(RECIPIENT)).toMatchObject({ count: 1 });
  });

  it("does not serialise claims from different addresses", async () => {
    const h = harness();
    const others = Array.from({ length: 4 }, () => Keypair.generate().publicKey.toBase58());

    const results = await Promise.all(others.map((address) => h.claim(address)));

    expect(results.map((result) => result.status)).toEqual([200, 200, 200, 200]);
  });

  it("refuses a second claim when the clock has moved backwards", async () => {
    const h = harness();
    expect((await h.claim()).status).toBe(200);

    h.clock.now -= FAUCET.COOLDOWN_SECONDS * 2_000;
    expect((await h.claim()).status).toBe(429);
    expect(h.rpc.sentTransactions).toHaveLength(1);
  });

  it("hands the reservation back when the treasury refuses, so retrying is free", async () => {
    const h = harness();
    h.rpc.tokenBalances.set(h.treasuryAta.toBase58(), 0n);

    expect(await h.claim()).toMatchObject({ status: 503, body: { error: "treasury_empty" } });
    expect(await h.store.read(RECIPIENT)).toBeNull();

    // Same clock: the refusal must not have burned the cooldown.
    h.rpc.tokenBalances.set(h.treasuryAta.toBase58(), 500_000_000n);
    expect((await h.claim()).status).toBe(200);
  });

  it("hands the reservation back when the treasury has no SOL", async () => {
    const h = harness();
    h.rpc.balances.set(h.treasury.publicKey.toBase58(), Number(CLAIM_SOL_COST_LAMPORTS - 1n));

    expect(await h.claim()).toMatchObject({ status: 503, body: { reason: "sol" } });
    expect(await h.store.read(RECIPIENT)).toBeNull();
  });
});

describe("POST /v1/faucet — treasury empty", () => {
  it("answers 503 when the treasury cannot cover a claim", async () => {
    const h = harness();
    // One base unit short of a claim: the boundary, not a round number.
    h.rpc.tokenBalances.set(h.treasuryAta.toBase58(), FAUCET.USDC_AMOUNT - 1n);

    const result = await h.claim();

    expect(result).toEqual({
      status: 503,
      body: { error: "treasury_empty", remaining: "9", reason: "usdc" },
    });
    expect(h.rpc.sentTransactions).toHaveLength(0);
    // No claim is burned by a refusal.
    expect(await h.store.read(RECIPIENT)).toBeNull();
  });

  it("reports remaining 0 when the treasury ATA does not exist at all", async () => {
    const h = harness();
    h.rpc.tokenBalanceError = new Error("could not find account");

    const result = await h.claim();

    expect(result).toEqual({
      status: 503,
      body: { error: "treasury_empty", remaining: "0", reason: "usdc" },
    });
    expect(h.logs.join("\n")).toContain("faucet.circle.com");
  });

  it("answers 503 when the treasury has USDC but no SOL to pay the fee", async () => {
    const h = harness();
    h.rpc.balances.set(h.treasury.publicKey.toBase58(), Number(CLAIM_SOL_COST_LAMPORTS - 1n));

    const result = await h.claim();

    expect(result).toEqual({
      status: 503,
      body: { error: "treasury_empty", remaining: "500", reason: "sol" },
    });
    expect(h.logs.join("\n")).toContain("faucet.solana.com");
  });

  it("serves the last claim the treasury can afford, then refuses", async () => {
    const h = harness();
    h.rpc.tokenBalances.set(h.treasuryAta.toBase58(), FAUCET.USDC_AMOUNT);

    expect(expectSuccess(await h.claim()).remaining).toBe("0");

    h.rpc.tokenBalances.set(h.treasuryAta.toBase58(), 0n);
    h.clock.now += FAUCET.COOLDOWN_SECONDS * 1000;
    expect(await h.claim()).toMatchObject({ status: 503, body: { error: "treasury_empty" } });
  });
});

describe("POST /v1/faucet — the recipient has no token account", () => {
  it("creates the ATA in the same transaction, paid by the treasury", async () => {
    const h = harness();
    const recipientAta = associatedTokenAddress(new PublicKey(RECIPIENT), USDC_DEVNET_MINT);
    expect(h.rpc.existingAccounts.has(recipientAta.toBase58())).toBe(false);

    const body = expectSuccess(await h.claim());
    expect(body.ataCreated).toBe(true);

    const instructions = h.rpc.sentTransactions[0]?.transaction.instructions ?? [];
    expect(instructions).toHaveLength(2);

    const create = instructions[0];
    expect(create?.programId.toBase58()).toBe(SPL_TOKEN_PROGRAMS.ASSOCIATED_TOKEN);
    expect(create?.data).toEqual(Buffer.from([1]));
    // The treasury is the payer and the only signer — the user pays no rent.
    expect(create?.keys[0]?.pubkey.toBase58()).toBe(h.treasury.publicKey.toBase58());
    expect(create?.keys[0]?.isSigner).toBe(true);
    expect(create?.keys[1]?.pubkey.toBase58()).toBe(recipientAta.toBase58());
    expect(create?.keys[2]?.pubkey.toBase58()).toBe(RECIPIENT);
    expect(create?.keys[2]?.isSigner).toBe(false);
  });

  it("skips the create instruction when the ATA already exists", async () => {
    const h = harness();
    h.rpc.existingAccounts.add(
      associatedTokenAddress(new PublicKey(RECIPIENT), USDC_DEVNET_MINT).toBase58(),
    );

    expect(expectSuccess(await h.claim()).ataCreated).toBe(false);
    expect(h.rpc.sentTransactions[0]?.transaction.instructions).toHaveLength(1);
  });
});

describe("POST /v1/faucet — the SOL leg is allowed to fail", () => {
  it("still delivers USDC when devnet refuses the airdrop", async () => {
    const h = harness();
    h.rpc.airdropError = new Error("429 Too Many Requests: airdrop limit reached");

    const body = expectSuccess(await h.claim());

    expect(body.usdcSignature).toBe("usdc-signature");
    expect(body.usdc).toBe("10");
    expect(body.sol).toBe("0");
    expect(body.solSignature).toBeNull();
    expect(body.solNote).toContain("airdrop limit reached");
    // The claim still counts — the USDC left the treasury.
    expect(await h.store.read(RECIPIENT)).toMatchObject({ count: 1 });
  });

  it("skips the airdrop when the recipient already has enough SOL", async () => {
    const h = harness();
    h.rpc.balances.set(RECIPIENT, Number(FAUCET.SOL_SUFFICIENT_LAMPORTS));

    const body = expectSuccess(await h.claim());

    expect(h.rpc.airdropCalls).toHaveLength(0);
    expect(body.sol).toBe("0");
    expect(body.solSignature).toBeNull();
    expect(body.solNote).toContain("already holds");
    expect(body.usdcSignature).toBe("usdc-signature");
  });

  it("airdrops when the recipient is just below the threshold", async () => {
    const h = harness();
    h.rpc.balances.set(RECIPIENT, Number(FAUCET.SOL_SUFFICIENT_LAMPORTS - 1n));

    expect(expectSuccess(await h.claim()).solSignature).toBe("sol-signature");
  });
});

describe("POST /v1/faucet — the treasury SOL fallback", () => {
  it("is off by default: a refused airdrop sends no SOL", async () => {
    const h = harness();
    h.rpc.airdropError = new Error("410 Gone: the RPC faucet is closed on this cluster");

    const body = expectSuccess(await h.claim());

    expect(body.sol).toBe("0");
    expect(body.solNote).toContain("LETHE_FAUCET_SOL_FALLBACK");
    const instructions = h.rpc.sentTransactions[0]?.transaction.instructions ?? [];
    expect(instructions.map((ix) => ix.programId.toBase58())).not.toContain(
      SystemProgram.programId.toBase58(),
    );
  });

  it("sends SOL from the treasury in the same transaction when enabled", async () => {
    const h = harness({ solFallback: true });
    h.rpc.airdropError = new Error("410 Gone: the RPC faucet is closed on this cluster");

    const body = expectSuccess(await h.claim());

    expect(body.sol).toBe("0.1");
    // One transaction delivered both, so there is only one signature to show.
    expect(body.solSignature).toBe("usdc-signature");
    expect(body.usdcSignature).toBe("usdc-signature");
    expect(body.solNote).toBeUndefined();

    const instructions = h.rpc.sentTransactions[0]?.transaction.instructions ?? [];
    const transfer = instructions.find(
      (ix) => ix.programId.toBase58() === SystemProgram.programId.toBase58(),
    );
    expect(transfer).toBeDefined();
    expect(transfer?.keys[0]?.pubkey.toBase58()).toBe(h.treasury.publicKey.toBase58());
    expect(transfer?.keys[1]?.pubkey.toBase58()).toBe(RECIPIENT);
  });

  it("prefers the airdrop and only falls back when it is refused", async () => {
    const h = harness({ solFallback: true });

    const body = expectSuccess(await h.claim());

    expect(body.solSignature).toBe("sol-signature");
    const instructions = h.rpc.sentTransactions[0]?.transaction.instructions ?? [];
    expect(instructions.map((ix) => ix.programId.toBase58())).not.toContain(
      SystemProgram.programId.toBase58(),
    );
  });

  it("still skips when the recipient already has enough SOL", async () => {
    const h = harness({ solFallback: true });
    h.rpc.balances.set(RECIPIENT, Number(FAUCET.SOL_SUFFICIENT_LAMPORTS));

    expect(expectSuccess(await h.claim()).sol).toBe("0");
    expect(h.rpc.airdropCalls).toHaveLength(0);
  });

  it("serves USDC without the top-up when the treasury cannot afford the SOL", async () => {
    const h = harness({ solFallback: true });
    h.rpc.airdropError = new Error("410 Gone");
    // Enough for fee and rent, not enough to also hand out 0.1 SOL.
    h.rpc.balances.set(h.treasury.publicKey.toBase58(), Number(CLAIM_SOL_COST_LAMPORTS));

    const body = expectSuccess(await h.claim());

    expect(body.usdcSignature).toBe("usdc-signature");
    expect(body.sol).toBe("0");
    expect(body.solNote).toContain("airdrop unavailable");
  });
});

describe("POST /v1/faucet — the USDC leg failing is a failure", () => {
  it("answers 503 and gives the claim back when the send throws", async () => {
    const h = harness();
    h.rpc.sendError = new Error("blockhash not found");

    const result = await h.claim();

    expect(result).toMatchObject({ status: 503, body: { error: "transfer_failed" } });
    // Nothing was delivered, so nothing was spent — the address can retry now.
    expect(await h.store.read(RECIPIENT)).toBeNull();

    h.rpc.sendError = null;
    expect((await h.claim()).status).toBe(200);
  });

  it("answers 503 when the transaction lands but fails on chain", async () => {
    const h = harness();
    h.rpc.confirmError = { InstructionError: [0, "Custom"] };

    expect(await h.claim()).toMatchObject({ status: 503, body: { error: "transfer_failed" } });
    expect(await h.store.read(RECIPIENT)).toBeNull();
  });

  it("restores an older claim record rather than wiping it", async () => {
    const h = harness();
    const old = { at: h.clock.now - 7_200_000, count: 3, usdc: "75000000" };
    await h.store.write(RECIPIENT, old);
    h.rpc.sendError = new Error("node is behind");

    await h.claim();

    expect(await h.store.read(RECIPIENT)).toEqual(old);
  });
});

describe("POST /v1/faucet — guards", () => {
  it("refuses outright on mainnet, without reading the treasury key", async () => {
    let treasuryReads = 0;
    const h = harness({
      network: "mainnet",
      treasury: () => {
        treasuryReads += 1;
        throw new Error("the treasury key must never be read on mainnet");
      },
    });

    expect(await h.claim()).toEqual({ status: 503, body: { error: "faucet_disabled" } });
    expect(treasuryReads).toBe(0);
    expect(h.rpc.airdropCalls).toHaveLength(0);
    expect(h.rpc.sentTransactions).toHaveLength(0);
    expect(h.logs.join("\n")).toContain("devnet-only");
  });

  it("answers 503 when the treasury keypair is missing", async () => {
    const h = harness({
      treasury: () => {
        throw new Error("LETHE_FAUCET_TREASURY_KEYPAIR_PATH is not set");
      },
    });

    expect(await h.claim()).toEqual({ status: 503, body: { error: "treasury_unconfigured" } });
    expect(h.rpc.sentTransactions).toHaveLength(0);
  });

  it("never names the treasury wallet in a response body", async () => {
    const h = harness();
    // An RPC error that leaks the ATA. It must not reach the wire.
    h.rpc.tokenBalanceError = new Error(`no account ${h.treasuryAta.toBase58()}`);
    const empty = await h.claim();

    h.rpc.tokenBalanceError = null;
    h.rpc.sendError = new Error(`${h.treasury.publicKey.toBase58()} has insufficient funds`);
    const failed = await h.claim();

    for (const result of [empty, failed, await h.claim("garbage")]) {
      const serialised = JSON.stringify(result.body);
      expect(serialised).not.toContain(h.treasury.publicKey.toBase58());
      expect(serialised).not.toContain(h.treasuryAta.toBase58());
    }
  });

  it("never writes the claimant address to the log, abbreviated or whole", async () => {
    const h = harness();
    h.rpc.sendError = new Error("blockhash not found");
    await h.claim();

    h.rpc.sendError = null;
    h.rpc.tokenBalances.set(h.treasuryAta.toBase58(), 0n);
    await h.claim();

    h.rpc.tokenBalances.set(h.treasuryAta.toBase58(), 500_000_000n);
    await h.claim();

    const written = h.logs.join("\n");
    expect(written).not.toContain(RECIPIENT);
    // The old four-and-four tag. `redact` does not strip base58, so a claimant
    // tag plus a timestamp is a wallet-to-session mapping in the log file.
    expect(written).not.toContain(`${RECIPIENT.slice(0, 4)}…`);
    expect(written).not.toContain(`…${RECIPIENT.slice(-4)}`);
    // The operator still gets the numbers they need. Derived from the constant
    // rather than written out: this assertion is about the amount being present
    // at all, and hardcoding it meant changing the claim size broke a privacy
    // test for a reason that has nothing to do with privacy.
    expect(written).toContain(`${baseUnitsToUsdc(FAUCET.USDC_AMOUNT)} USDC`);
  });

  it("never serialises the treasury secret key", async () => {
    const h = harness();
    const result = await h.claim();

    const serialised = `${JSON.stringify(result.body)}${h.logs.join("\n")}`;
    expect(serialised).not.toContain(h.treasury.publicKey.toBase58());
    expect(serialised).not.toContain(Buffer.from(h.treasury.secretKey).toString("hex"));
    expect(serialised).not.toContain([...h.treasury.secretKey].join(","));
  });
});

describe("instruction encoding", () => {
  it("encodes TransferChecked as [12, amount u64 LE, decimals]", () => {
    const ix = transferCheckedInstruction({
      source: USDC_DEVNET_MINT,
      destination: USDC_DEVNET_MINT,
      mint: USDC_DEVNET_MINT,
      authority: USDC_DEVNET_MINT,
      amount: 25_000_000n,
      decimals: 6,
    });

    expect(ix.programId.toBase58()).toBe(SPL_TOKEN_PROGRAMS.TOKEN);
    expect(ix.data).toHaveLength(10);
    expect(ix.data[0]).toBe(12);
    expect(ix.data.readBigUInt64LE(1)).toBe(25_000_000n);
    expect(ix.data[9]).toBe(6);
    // source and destination writable, authority the lone signer
    expect(ix.keys.map((key) => [key.isSigner, key.isWritable])).toEqual([
      [false, true],
      [false, false],
      [false, true],
      [true, false],
    ]);
  });

  it("encodes CreateIdempotent as a single discriminator byte", () => {
    const owner = new PublicKey(RECIPIENT);
    const ix = createAtaIdempotentInstruction({
      payer: owner,
      owner,
      mint: USDC_DEVNET_MINT,
      ata: associatedTokenAddress(owner, USDC_DEVNET_MINT),
    });

    expect(ix.programId.toBase58()).toBe(SPL_TOKEN_PROGRAMS.ASSOCIATED_TOKEN);
    expect(ix.data).toEqual(Buffer.from([1]));
    expect(ix.keys).toHaveLength(6);
    expect(ix.keys[4]?.pubkey.toBase58()).toBe(SystemProgram.programId.toBase58());
    expect(ix.keys[5]?.pubkey.toBase58()).toBe(SPL_TOKEN_PROGRAMS.TOKEN);
  });

  it("derives a deterministic, owner-specific, off-curve ATA", () => {
    const a = new PublicKey(RECIPIENT);
    const b = Keypair.generate().publicKey;

    const ata = associatedTokenAddress(a, USDC_DEVNET_MINT);
    expect(ata.toBase58()).toBe(associatedTokenAddress(a, USDC_DEVNET_MINT).toBase58());
    expect(ata.toBase58()).not.toBe(associatedTokenAddress(b, USDC_DEVNET_MINT).toBase58());
    expect(ata.toBase58()).not.toBe(
      associatedTokenAddress(a, new PublicKey(USDC_MINT.mainnet)).toBase58(),
    );
    // Every PDA is off curve. If this ever passes the curve check, the seeds are wrong.
    expect(PublicKey.isOnCurve(ata.toBytes())).toBe(false);
  });
});

describe("formatting", () => {
  it("formats lamports as trimmed SOL", () => {
    expect(formatSol(0n)).toBe("0");
    expect(formatSol(FAUCET.SOL_LAMPORTS)).toBe("0.1");
    expect(formatSol(1_000_000_000n)).toBe("1");
    expect(formatSol(2_044_280n)).toBe("0.00204428");
    expect(formatSol(1n)).toBe("0.000000001");
  });

  it("floors remaining to whole USDC and never goes negative", () => {
    expect(wholeUsdc(475_000_000n)).toBe("475");
    expect(wholeUsdc(475_999_999n)).toBe("475");
    expect(wholeUsdc(0n)).toBe("0");
    expect(wholeUsdc(-1n)).toBe("0");
  });
});

describe("JsonFaucetStore", () => {
  let directory: string;
  let path: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "lethe-faucet-"));
    path = join(directory, "nested", "faucet-claims.json");
    return () => rmSync(directory, { recursive: true, force: true });
  });

  it("persists a claim across instances — a restart does not reset the limit", async () => {
    const first = new JsonFaucetStore(path);
    await first.write(RECIPIENT, { at: 1_700_000_000_000, count: 1, usdc: "25000000" });

    const second = new JsonFaucetStore(path);
    expect(await second.read(RECIPIENT)).toEqual({
      at: 1_700_000_000_000,
      count: 1,
      usdc: "25000000",
    });
  });

  it("starts empty when the file does not exist yet", async () => {
    const store = new JsonFaucetStore(join(directory, "absent.json"));
    expect(await store.read(RECIPIENT)).toBeNull();
    expect(await store.stats()).toEqual({ addresses: 0, claimsServed: 0, usdcDispensed: 0n });
  });

  it("starts empty rather than throwing on a corrupt file", async () => {
    const corrupt = new JsonFaucetStore(path);
    await corrupt.write(RECIPIENT, { at: 1, count: 1, usdc: "1" });
    writeFileSync(path, "{ this is not json");

    const store = new JsonFaucetStore(path);
    expect(await store.read(RECIPIENT)).toBeNull();
  });

  it("deletes a record when written null", async () => {
    const store = new JsonFaucetStore(path);
    await store.write(RECIPIENT, { at: 1, count: 1, usdc: "1" });
    await store.write(RECIPIENT, null);

    expect(await store.read(RECIPIENT)).toBeNull();
    expect(await new JsonFaucetStore(path).read(RECIPIENT)).toBeNull();
  });

  it("serialises concurrent writes without losing any", async () => {
    const store = new JsonFaucetStore(path);
    const addresses = Array.from({ length: 12 }, () => Keypair.generate().publicKey.toBase58());

    await Promise.all(
      addresses.map((address) => store.write(address, { at: 1, count: 1, usdc: "25000000" })),
    );

    const reloaded = new JsonFaucetStore(path);
    expect(await reloaded.stats()).toEqual({
      addresses: 12,
      claimsServed: 12,
      usdcDispensed: 300_000_000n,
    });
  });

  it("grants exactly one of many concurrent reservations for one address", async () => {
    const store = new JsonFaucetStore(path);

    const outcomes = await Promise.all(
      Array.from({ length: 8 }, () => store.reserve(RECIPIENT, 3_600_000, 1_700_000_000_000)),
    );

    expect(outcomes.filter((outcome) => outcome.granted)).toEqual([
      { granted: true, previous: null, at: 1_700_000_000_000 },
    ]);
    expect(outcomes.filter((outcome) => !outcome.granted)).toHaveLength(7);
    // And the winner's reservation is on disk, not merely in memory.
    expect(await new JsonFaucetStore(path).read(RECIPIENT)).toEqual({
      at: 1_700_000_000_000,
      count: 1,
      usdc: "0",
    });
  });

  it("counts a reservation as a claim and keeps the running USDC total", async () => {
    const store = new JsonFaucetStore(path);
    await store.write(RECIPIENT, { at: 1_000, count: 2, usdc: "50000000" });

    const outcome = await store.reserve(RECIPIENT, 3_600_000, 1_000 + 3_600_000);

    expect(outcome).toEqual({
      granted: true,
      previous: { at: 1_000, count: 2, usdc: "50000000" },
      at: 3_601_000,
    });
    expect(await store.read(RECIPIENT)).toEqual({ at: 3_601_000, count: 3, usdc: "50000000" });
  });

  it("persists nothing when a reservation is refused", async () => {
    const store = new JsonFaucetStore(path);
    const seeded = { at: 1_000, count: 1, usdc: "25000000" };
    await store.write(RECIPIENT, seeded);

    expect(await store.reserve(RECIPIENT, 3_600_000, 2_000)).toEqual({
      granted: false,
      retryAfterSeconds: 3599,
    });
    expect(await store.read(RECIPIENT)).toEqual(seeded);
  });

  it("aggregates stats over every address", async () => {
    const store = new JsonFaucetStore(path);
    await store.write("a", { at: 1, count: 2, usdc: "50000000" });
    await store.write("b", { at: 2, count: 1, usdc: "25000000" });

    expect(await store.stats()).toEqual({
      addresses: 2,
      claimsServed: 3,
      usdcDispensed: 75_000_000n,
    });
  });
});
