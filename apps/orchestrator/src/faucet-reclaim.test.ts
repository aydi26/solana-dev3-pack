/**
 * Reclaim tests. Offline, deterministic, no cluster.
 *
 * The RPC and the keypair loader are injected, so the branches that matter —
 * a wallet with no token account, a wallet whose SOL is all rent, a dry run, a
 * sweep that fails halfway through a batch — are all reachable without devnet
 * cooperating and without a single real keypair on disk.
 *
 * The property most worth protecting here is **dry run by default**: a
 * regression that made `reclaimWallets` move funds without being asked would be
 * the worst bug in this file, so it is asserted from several directions.
 */

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair, PublicKey, SystemProgram, type Signer, type Transaction } from "@solana/web3.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  SOLANA_SIGNATURE_FEE_LAMPORTS,
  SPL_TOKEN_ACCOUNT_RENT_LAMPORTS,
  SPL_TOKEN_PROGRAMS,
  SYSTEM_ACCOUNT_RENT_LAMPORTS,
  USDC_MINT,
} from "@lethe/config";
import { associatedTokenAddress } from "./faucet.js";
import {
  RECLAIM_FEE_HEADROOM_LAMPORTS,
  RECLAIM_SOL_DUST_LAMPORTS,
  ReclaimError,
  closeAccountInstruction,
  collectKeypairPaths,
  planReclaim,
  reclaimWallets,
  type ReclaimRpc,
  type WalletHoldings,
} from "./faucet-reclaim.js";

const USDC_DEVNET_MINT = new PublicKey(USDC_MINT.devnet);
const TOKEN_PROGRAM_ID = new PublicKey(SPL_TOKEN_PROGRAMS.TOKEN);
const WALLET_RENT = SYSTEM_ACCOUNT_RENT_LAMPORTS;

/** A programmable fake. Every method is a knob a test can turn. */
class FakeRpc implements ReclaimRpc {
  balances = new Map<string, number>();
  tokenBalances = new Map<string, bigint>();
  /** ATA address -> lamports held as rent. Absent means the account does not exist. */
  accounts = new Map<string, number>();
  sendError: Error | null = null;
  confirmError: unknown = null;

  sent: Array<{ transaction: Transaction; signers: Signer[] }> = [];

  async getBalance(address: PublicKey): Promise<number> {
    return this.balances.get(address.toBase58()) ?? 0;
  }

  async getAccountInfo(address: PublicKey): Promise<{ owner: PublicKey; lamports: number } | null> {
    const lamports = this.accounts.get(address.toBase58());
    return lamports == null ? null : { owner: TOKEN_PROGRAM_ID, lamports };
  }

  async getTokenAccountBalance(address: PublicKey): Promise<{ value: { amount: string } }> {
    return { value: { amount: (this.tokenBalances.get(address.toBase58()) ?? 0n).toString() } };
  }

  async getMinimumBalanceForRentExemption(dataLength: number): Promise<number> {
    return dataLength === 0 ? Number(WALLET_RENT) : Number(SPL_TOKEN_ACCOUNT_RENT_LAMPORTS);
  }

  async getLatestBlockhash(): Promise<{ blockhash: string; lastValidBlockHeight: number }> {
    return { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1_000 };
  }

  async sendTransaction(transaction: Transaction, signers: Signer[]): Promise<string> {
    this.sent.push({ transaction, signers });
    if (this.sendError) throw this.sendError;
    return `sig-${this.sent.length}`;
  }

  async confirmTransaction(): Promise<{ value: { err: unknown } }> {
    return { value: { err: this.confirmError } };
  }
}

interface Wallet {
  keypair: Keypair;
  path: string;
  ata: PublicKey;
}

/** A funded test wallet the fake RPC knows about. */
function seedWallet(
  rpc: FakeRpc,
  options: { lamports?: bigint; usdc?: bigint | null; path?: string } = {},
): Wallet {
  const keypair = Keypair.generate();
  const ata = associatedTokenAddress(keypair.publicKey, USDC_DEVNET_MINT);

  rpc.balances.set(keypair.publicKey.toBase58(), Number(options.lamports ?? 100_000_000n));
  // `usdc: null` means "this wallet has no token account at all".
  if (options.usdc !== null) {
    rpc.accounts.set(ata.toBase58(), Number(SPL_TOKEN_ACCOUNT_RENT_LAMPORTS));
    rpc.tokenBalances.set(ata.toBase58(), options.usdc ?? 10_000_000n);
  }

  return { keypair, path: options.path ?? `/keys/${keypair.publicKey.toBase58()}.json`, ata };
}

interface Harness {
  rpc: FakeRpc;
  treasury: Keypair;
  treasuryAta: PublicKey;
  sweep: (
    wallets: Wallet[],
    overrides?: { dryRun?: boolean; closeTokenAccounts?: boolean },
  ) => ReturnType<typeof reclaimWallets>;
}

function harness(): Harness {
  const rpc = new FakeRpc();
  const treasury = Keypair.generate();
  const treasuryAta = associatedTokenAddress(treasury.publicKey, USDC_DEVNET_MINT);
  // The treasury has a token account; reclaim refuses up front if it does not.
  rpc.accounts.set(treasuryAta.toBase58(), Number(SPL_TOKEN_ACCOUNT_RENT_LAMPORTS));

  return {
    rpc,
    treasury,
    treasuryAta,
    sweep: (wallets, overrides = {}) => {
      const byPath = new Map(wallets.map((wallet) => [wallet.path, wallet.keypair]));
      return reclaimWallets({
        network: "devnet",
        rpc,
        treasury: treasury.publicKey,
        keypairPaths: wallets.map((wallet) => wallet.path),
        loadKeypairImpl: (path) => {
          const keypair = byPath.get(path);
          if (!keypair) throw new Error(`no such keypair: ${path}`);
          return keypair;
        },
        log: () => undefined,
        ...overrides,
      });
    },
  };
}

// ---------------------------------------------------------------------------

describe("planReclaim — the arithmetic", () => {
  function holdings(overrides: Partial<WalletHoldings> = {}): WalletHoldings {
    return {
      lamports: 100_000_000n,
      usdc: 10_000_000n,
      hasTokenAccount: true,
      tokenAccountRent: SPL_TOKEN_ACCOUNT_RENT_LAMPORTS,
      walletRentMinimum: WALLET_RENT,
      ...overrides,
    };
  }

  it("leaves the rent-exempt minimum and a fee headroom behind", () => {
    const plan = planReclaim({ holdings: holdings(), closeTokenAccounts: true });

    expect(plan.lamportsToSweep).toBe(100_000_000n - WALLET_RENT - RECLAIM_FEE_HEADROOM_LAMPORTS);
    // The invariant, stated as the test rather than as a comment: whatever is
    // left must still be rent-exempt.
    expect(100_000_000n - plan.lamportsToSweep).toBeGreaterThanOrEqual(WALLET_RENT);
  });

  it("sweeps nothing when the balance is all rent", () => {
    const plan = planReclaim({
      holdings: holdings({ lamports: WALLET_RENT, usdc: 0n }),
      closeTokenAccounts: false,
    });

    expect(plan.lamportsToSweep).toBe(0n);
    expect(plan.notes.join(" ")).toContain("rent-exempt minimum");
  });

  it("sweeps nothing when the balance is one lamport short of the reserve", () => {
    const plan = planReclaim({
      holdings: holdings({
        lamports: WALLET_RENT + RECLAIM_FEE_HEADROOM_LAMPORTS,
        usdc: 0n,
      }),
      closeTokenAccounts: false,
    });
    expect(plan.lamportsToSweep).toBe(0n);
  });

  it("leaves dust alone when no other work pays the fee", () => {
    const dust = RECLAIM_SOL_DUST_LAMPORTS - 1n;
    const plan = planReclaim({
      holdings: holdings({
        lamports: WALLET_RENT + RECLAIM_FEE_HEADROOM_LAMPORTS + dust,
        usdc: 0n,
        hasTokenAccount: false,
      }),
      closeTokenAccounts: true,
    });

    expect(plan.lamportsToSweep).toBe(0n);
    expect(plan.notes.join(" ")).toContain("not worth a");
  });

  it("takes the same dust for free when USDC is moving anyway", () => {
    const dust = RECLAIM_SOL_DUST_LAMPORTS - 1n;
    const plan = planReclaim({
      holdings: holdings({
        lamports: WALLET_RENT + RECLAIM_FEE_HEADROOM_LAMPORTS + dust,
        usdc: 1_000_000n,
      }),
      closeTokenAccounts: false,
    });

    // The transaction exists regardless, so the fee is sunk.
    expect(plan.lamportsToSweep).toBe(dust);
  });

  it("recovers the token account's rent only when it closes it", () => {
    expect(planReclaim({ holdings: holdings(), closeTokenAccounts: true })).toMatchObject({
      closeTokenAccount: true,
      rentToRecover: SPL_TOKEN_ACCOUNT_RENT_LAMPORTS,
    });
    expect(planReclaim({ holdings: holdings(), closeTokenAccounts: false })).toMatchObject({
      closeTokenAccount: false,
      rentToRecover: 0n,
    });
  });

  it("never tries to close an account that does not exist", () => {
    const plan = planReclaim({
      holdings: holdings({ hasTokenAccount: false, usdc: 0n, tokenAccountRent: 0n }),
      closeTokenAccounts: true,
    });

    expect(plan.closeTokenAccount).toBe(false);
    expect(plan.notes.join(" ")).toContain("no USDC token account");
  });
});

describe("closeAccountInstruction", () => {
  it("encodes CloseAccount as the single byte [9]", () => {
    const ix = closeAccountInstruction({
      account: USDC_DEVNET_MINT,
      destination: USDC_DEVNET_MINT,
      owner: USDC_DEVNET_MINT,
    });

    expect(ix.programId.toBase58()).toBe(SPL_TOKEN_PROGRAMS.TOKEN);
    expect([...ix.data]).toEqual([9]);
    // account writable, destination writable, owner the lone signer
    expect(ix.keys.map((key) => [key.isSigner, key.isWritable])).toEqual([
      [false, true],
      [false, true],
      [true, false],
    ]);
  });
});

// ---------------------------------------------------------------------------

describe("reclaimWallets — dry run is the default", () => {
  it("moves nothing and sends no transaction when nothing is asked of it", async () => {
    const h = harness();
    const wallet = seedWallet(h.rpc, { usdc: 25_000_000n });

    const summary = await h.sweep([wallet]);

    expect(summary.dryRun).toBe(true);
    expect(h.rpc.sent).toHaveLength(0);
    expect(summary.wallets[0]).toMatchObject({
      status: "planned",
      usdcFound: 25_000_000n,
      usdcSwept: 25_000_000n,
      signature: null,
    });
  });

  it("reports what it would do, so the plan is readable before it runs", async () => {
    const h = harness();
    const wallet = seedWallet(h.rpc, { lamports: 100_000_000n, usdc: 25_000_000n });

    const summary = await h.sweep([wallet]);

    expect(summary.totals).toMatchObject({
      usdcSwept: 25_000_000n,
      rentRecovered: SPL_TOKEN_ACCOUNT_RENT_LAMPORTS,
      walletsSwept: 1,
      walletsFailed: 0,
    });
  });

  it("only moves funds when explicitly told to", async () => {
    const h = harness();
    const wallet = seedWallet(h.rpc, { usdc: 25_000_000n });

    const summary = await h.sweep([wallet], { dryRun: false });

    expect(h.rpc.sent).toHaveLength(1);
    expect(summary.wallets[0]).toMatchObject({ status: "swept", signature: "sig-1" });
  });
});

describe("reclaimWallets — the sweep transaction", () => {
  it("is paid for and signed by the wallet being swept, and nobody else", async () => {
    const h = harness();
    const wallet = seedWallet(h.rpc);

    await h.sweep([wallet], { dryRun: false });

    const sent = h.rpc.sent[0];
    // Rule 4 of CONTEXT.md, true by construction here: one signer, and it is the
    // wallet whose funds are moving.
    expect(sent?.signers.map((signer) => signer.publicKey.toBase58())).toEqual([
      wallet.keypair.publicKey.toBase58(),
    ]);
    expect(sent?.transaction.feePayer?.toBase58()).toBe(wallet.keypair.publicKey.toBase58());
  });

  it("transfers the USDC, closes the account, then moves the surplus SOL", async () => {
    const h = harness();
    const wallet = seedWallet(h.rpc, { usdc: 25_000_000n, lamports: 100_000_000n });

    await h.sweep([wallet], { dryRun: false });

    const instructions = h.rpc.sent[0]?.transaction.instructions ?? [];
    expect(instructions).toHaveLength(3);

    expect(instructions[0]?.programId.toBase58()).toBe(SPL_TOKEN_PROGRAMS.TOKEN);
    expect(instructions[0]?.data[0]).toBe(12); // TransferChecked
    expect(instructions[0]?.data.readBigUInt64LE(1)).toBe(25_000_000n);

    expect(instructions[1]?.data[0]).toBe(9); // CloseAccount
    // The rent goes straight to the treasury, so the SOL arithmetic never has
    // to reason about money arriving mid-transaction.
    expect(instructions[1]?.keys[1]?.pubkey.toBase58()).toBe(h.treasury.publicKey.toBase58());

    expect(instructions[2]?.programId.toBase58()).toBe(SystemProgram.programId.toBase58());
  });

  it("sends the USDC to the treasury's token account, not to the treasury", async () => {
    const h = harness();
    const wallet = seedWallet(h.rpc, { usdc: 25_000_000n });

    await h.sweep([wallet], { dryRun: false });

    const transfer = h.rpc.sent[0]?.transaction.instructions[0];
    expect(transfer?.keys[0]?.pubkey.toBase58()).toBe(wallet.ata.toBase58());
    expect(transfer?.keys[2]?.pubkey.toBase58()).toBe(h.treasuryAta.toBase58());
  });

  it("leaves the wallet rent-exempt after an executed sweep", async () => {
    const h = harness();
    const wallet = seedWallet(h.rpc, { lamports: 100_000_000n, usdc: 0n });

    const summary = await h.sweep([wallet], { dryRun: false });

    const remaining = 100_000_000n - (summary.wallets[0]?.solSwept ?? 0n);
    expect(remaining).toBeGreaterThanOrEqual(WALLET_RENT);
    // And enough on top to have paid for the transaction itself.
    expect(remaining - WALLET_RENT).toBeGreaterThanOrEqual(SOLANA_SIGNATURE_FEE_LAMPORTS);
  });
});

describe("reclaimWallets — wallets it leaves alone", () => {
  it("skips a wallet with no token account, cleanly and with a reason", async () => {
    const h = harness();
    // No ATA and no surplus SOL: nothing to do at all.
    const wallet = seedWallet(h.rpc, { usdc: null, lamports: WALLET_RENT });

    const summary = await h.sweep([wallet], { dryRun: false });

    expect(h.rpc.sent).toHaveLength(0);
    expect(summary.wallets[0]).toMatchObject({
      status: "skipped",
      usdcFound: 0n,
      usdcSwept: 0n,
      solSwept: 0n,
      closedTokenAccount: false,
    });
    expect(summary.wallets[0]?.notes.join(" ")).toContain("no USDC token account");
    expect(summary.totals.walletsSkipped).toBe(1);
  });

  it("still sweeps the SOL of a wallet that never had a token account", async () => {
    const h = harness();
    const wallet = seedWallet(h.rpc, { usdc: null, lamports: 50_000_000n });

    const summary = await h.sweep([wallet], { dryRun: false });

    expect(summary.wallets[0]?.status).toBe("swept");
    expect(summary.wallets[0]?.closedTokenAccount).toBe(false);
    expect(h.rpc.sent[0]?.transaction.instructions).toHaveLength(1);
  });

  it("skips a keypair it cannot load rather than failing the whole pass", async () => {
    const h = harness();
    const good = seedWallet(h.rpc, { usdc: 10_000_000n });

    const summary = await reclaimWallets({
      network: "devnet",
      rpc: h.rpc,
      treasury: h.treasury.publicKey,
      keypairPaths: ["/keys/not-a-keypair.json", good.path],
      dryRun: false,
      loadKeypairImpl: (path) => {
        if (path === good.path) return good.keypair;
        throw new Error("not a JSON keypair array");
      },
      log: () => undefined,
    });

    expect(summary.wallets[0]).toMatchObject({ status: "skipped", address: null });
    expect(summary.wallets[0]?.notes.join(" ")).toContain("cannot load keypair");
    expect(summary.wallets[1]?.status).toBe("swept");
  });

  it("reports a failed sweep per wallet and keeps going", async () => {
    const h = harness();
    const wallet = seedWallet(h.rpc, { usdc: 10_000_000n });
    h.rpc.confirmError = { InstructionError: [0, "AccountFrozen"] };

    const summary = await h.sweep([wallet], { dryRun: false });

    expect(summary.wallets[0]).toMatchObject({
      status: "failed",
      usdcFound: 10_000_000n,
      // Nothing is claimed as recovered when the transaction did not land.
      usdcSwept: 0n,
      solSwept: 0n,
      rentRecovered: 0n,
    });
    expect(summary.totals.walletsFailed).toBe(1);
    expect(summary.totals.usdcSwept).toBe(0n);
  });
});

describe("reclaimWallets — the guards", () => {
  it("refuses to run anywhere but devnet", async () => {
    const h = harness();
    await expect(
      reclaimWallets({
        network: "mainnet",
        rpc: h.rpc,
        treasury: h.treasury.publicKey,
        keypairPaths: ["/keys/a.json"],
        log: () => undefined,
      }),
    ).rejects.toThrow(ReclaimError);

    // Not merely hygiene: a sweep publicly links every test wallet to one
    // address, which is the edge this product exists to not create.
    await expect(
      reclaimWallets({
        network: "mainnet",
        rpc: h.rpc,
        treasury: h.treasury.publicKey,
        keypairPaths: ["/keys/a.json"],
        log: () => undefined,
      }),
    ).rejects.toThrow(/publicly|link/i);

    expect(h.rpc.sent).toHaveLength(0);
  });

  it("refuses when no wallet was named, rather than finding some", async () => {
    const h = harness();
    await expect(
      reclaimWallets({
        network: "devnet",
        rpc: h.rpc,
        treasury: h.treasury.publicKey,
        keypairPaths: [],
        log: () => undefined,
      }),
    ).rejects.toThrow(/Nothing is discovered automatically/);
  });

  it("refuses before touching a wallet when the treasury has no token account", async () => {
    const rpc = new FakeRpc();
    const treasury = Keypair.generate();
    const wallet = seedWallet(rpc, { usdc: 10_000_000n });

    await expect(
      reclaimWallets({
        network: "devnet",
        rpc,
        treasury: treasury.publicKey,
        keypairPaths: [wallet.path],
        dryRun: false,
        loadKeypairImpl: () => wallet.keypair,
        log: () => undefined,
      }),
    ).rejects.toThrow(/nowhere to sweep to/);

    expect(rpc.sent).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------

describe("collectKeypairPaths — only what you asked for", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "lethe-reclaim-"));
    writeFileSync(join(root, "wallet-b-one.json"), "[]");
    writeFileSync(join(root, "wallet-b-two.json"), "[]");
    writeFileSync(join(root, "notes.txt"), "not a keypair");
    mkdirSync(join(root, "nested"));
    writeFileSync(join(root, "nested", "wallet-b-three.json"), "[]");
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("expands a directory to its immediate *.json children, sorted", () => {
    expect(collectKeypairPaths({ directories: [root] })).toEqual([
      join(root, "wallet-b-one.json"),
      join(root, "wallet-b-two.json"),
    ]);
  });

  it("does not recurse — a real keypair filed nearby must stay untouched", () => {
    const found = collectKeypairPaths({ directories: [root] });
    expect(found.some((path) => path.includes("nested"))).toBe(false);
  });

  it("ignores non-JSON files and subdirectories", () => {
    expect(collectKeypairPaths({ directories: [root] }).join(" ")).not.toContain("notes.txt");
  });

  it("de-duplicates a file named both directly and through its directory", () => {
    const paths = collectKeypairPaths({
      directories: [root],
      files: [join(root, "wallet-b-one.json")],
    });
    expect(paths).toHaveLength(2);
  });

  it("returns nothing when nothing was given", () => {
    expect(collectKeypairPaths({})).toEqual([]);
  });

  it("says so when the directory does not exist", () => {
    expect(() => collectKeypairPaths({ directories: [join(root, "absent")] })).toThrow(
      ReclaimError,
    );
  });
});
