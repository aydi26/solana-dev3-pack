/**
 * `pnpm faucet:reclaim` — sweeping spent test wallets back into the treasury.
 *
 * ## The insight this is built on
 *
 * **Devnet USDC is not consumed by testing.** Steps 1–4 move it: wallet A's
 * balance becomes an ephemeral balance, becomes a different ephemeral balance,
 * becomes wallet B's base-layer balance. Only step 5, the CCTP burn, actually
 * destroys it. So every test run that stops before the burn — which is most of
 * them, because the UI and steps 1–4 are what you iterate on — leaves its USDC
 * sitting in a wallet B whose keypair is already on disk at `.lethe/wallets/`.
 *
 * Recovering that is worth more than the top-up bot. 20 USDC every two hours is
 * a trickle; a single reclaim pass over a day's testing is most of a pot back.
 *
 * ## Safety, in the order it matters
 *
 * 1. **Dry run by default.** Nothing moves without `--execute`. The default
 *    output is a plan, and a plan is also the only useful thing to read before
 *    you let something sweep eight wallets.
 * 2. **Never touches a wallet it was not given.** Paths and directories come
 *    from the command line. There is no filesystem scan, no "find all the
 *    keypairs", no walking up from the cwd. A named directory is expanded to its
 *    immediate `*.json` children and no deeper — that is an explicit
 *    instruction, not discovery.
 * 3. **Each wallet pays its own way.** The wallet being swept is the fee payer
 *    and the only signer. Nothing in here lets one wallet pay for another, which
 *    keeps rule 4 of CONTEXT.md true by construction rather than by review.
 * 4. **Rent-exempt minimum is respected.** The SOL sweep leaves the wallet at
 *    `getMinimumBalanceForRentExemption(0)`, never at zero.
 * 5. **A token account is closed only when it is empty**, and the SPL program
 *    enforces that independently of anything this file believes.
 *
 * ## Devnet only, and this one is not just hygiene
 *
 * A sweep writes a public transaction from wallet B to the treasury. On devnet
 * that is play money and nobody cares. On mainnet it would be a **privacy
 * leak**: it links every swept wallet B to one well-known address, which is
 * precisely the kind of edge the product exists to not create. So the guard here
 * is a product requirement, not a formality — see `docs/02-privacy-model.md` and
 * ADR-0004.
 */

import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  type Connection,
  type Keypair,
  type Signer,
} from "@solana/web3.js";
import {
  SOLANA_SIGNATURE_FEE_LAMPORTS,
  SPL_TOKEN_IX,
  SPL_TOKEN_PROGRAMS,
  USDC_DECIMALS,
  USDC_MINT,
  baseUnitsToUsdc,
  type Network,
} from "@lethe/config";
import { expandPath, loadKeypair } from "@lethe/core";
import { associatedTokenAddress, formatSol, transferCheckedInstruction } from "./faucet.js";

const TOKEN_PROGRAM_ID = new PublicKey(SPL_TOKEN_PROGRAMS.TOKEN);

/**
 * Fee headroom to leave behind, in lamports.
 *
 * Two signature fees rather than one. The sweep carries a single signature, so
 * one would be exact — but "exact" means a transaction that fails if the cluster
 * ever charges a lamport more than we modelled, and a failed sweep is a wallet
 * you have to come back to. One extra fee of slack is cheap insurance.
 */
export const RECLAIM_FEE_HEADROOM_LAMPORTS = SOLANA_SIGNATURE_FEE_LAMPORTS * 2n;

/**
 * Below this, SOL is not worth a transaction of its own, in lamports.
 *
 * Sweeping 3 000 lamports with a 5 000-lamport fee is a net loss dressed up as
 * tidiness. When the wallet has USDC to move the fee is already being paid, so
 * any positive amount rides along for free — that distinction is in
 * `planReclaim`.
 */
export const RECLAIM_SOL_DUST_LAMPORTS = SOLANA_SIGNATURE_FEE_LAMPORTS * 4n;

// ---------------------------------------------------------------------------
// Injected ports
// ---------------------------------------------------------------------------

/** The slice of `Connection` the sweeper uses. Seven methods, all narrow. */
export interface ReclaimRpc {
  getBalance(address: PublicKey): Promise<number>;
  getAccountInfo(address: PublicKey): Promise<{ owner: PublicKey; lamports: number } | null>;
  getTokenAccountBalance(address: PublicKey): Promise<{ value: { amount: string } }>;
  getMinimumBalanceForRentExemption(dataLength: number): Promise<number>;
  getLatestBlockhash(): Promise<{ blockhash: string; lastValidBlockHeight: number }>;
  sendTransaction(transaction: Transaction, signers: Signer[]): Promise<string>;
  confirmTransaction(strategy: {
    signature: string;
    blockhash: string;
    lastValidBlockHeight: number;
  }): Promise<{ value: { err: unknown } }>;
}

type AssertAssignable<T extends U, U> = T;

/** Compile-time proof that a real `Connection` is a `ReclaimRpc`. */
export type ReclaimRpcIsSatisfiedByConnection = AssertAssignable<Connection, ReclaimRpc>;

/** Operator setup is wrong, or the sweeper was asked for something unsafe. */
export class ReclaimError extends Error {
  override readonly name = "ReclaimError";
}

// ---------------------------------------------------------------------------
// Instruction building
// ---------------------------------------------------------------------------

/**
 * SPL Token `CloseAccount`.
 *
 * Data is the single byte `[9]`. The program refuses unless the token balance is
 * already zero, which is the property that makes this safe to pair with a
 * sweep in one transaction: if the transfer were ever short, the close reverts
 * the whole thing rather than stranding a remainder in a dead account.
 */
export function closeAccountInstruction(args: {
  account: PublicKey;
  /** Where the ~0.00204 SOL of rent goes. The treasury, here. */
  destination: PublicKey;
  owner: PublicKey;
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: TOKEN_PROGRAM_ID,
    keys: [
      { pubkey: args.account, isSigner: false, isWritable: true },
      { pubkey: args.destination, isSigner: false, isWritable: true },
      { pubkey: args.owner, isSigner: true, isWritable: false },
    ],
    data: Buffer.from([SPL_TOKEN_IX.CLOSE_ACCOUNT]),
  });
}

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

/**
 * Turn the paths and directories given on the command line into a list of
 * keypair files.
 *
 * A directory expands to its immediate `*.json` children, sorted, and nothing
 * deeper. **This is the only place a path is ever derived rather than given**,
 * and it exists because `.lethe/wallets/` is where the CLI already backs up
 * generated wallet B keypairs, so naming the directory is the ergonomic request.
 * Recursion is deliberately absent: "sweep everything under here" is how you
 * accidentally sweep a real keypair that happened to be filed nearby.
 */
export function collectKeypairPaths(args: {
  /** Explicit keypair files. Used as given. */
  files?: string[];
  /** Directories to expand. Immediate `*.json` children only. */
  directories?: string[];
}): string[] {
  const out: string[] = [];

  for (const directory of args.directories ?? []) {
    const resolved = expandPath(directory);
    let entries: string[];
    try {
      entries = readdirSync(resolved);
    } catch (cause) {
      throw new ReclaimError(
        `Cannot list ${resolved}. Pass a directory that exists, or name keypair files directly.`,
        { cause },
      );
    }
    for (const entry of entries.sort()) {
      if (!entry.endsWith(".json")) continue;
      const path = join(resolved, entry);
      try {
        if (!statSync(path).isFile()) continue;
      } catch {
        continue;
      }
      out.push(path);
    }
  }

  for (const file of args.files ?? []) out.push(expandPath(file));

  // De-duplicate, because naming both a directory and a file inside it is an
  // easy thing to do and sweeping the same wallet twice would report nonsense.
  return [...new Set(out)];
}

// ---------------------------------------------------------------------------
// The plan
// ---------------------------------------------------------------------------

/** What one wallet holds, read from the chain before anything is decided. */
export interface WalletHoldings {
  /** Lamports in the wallet account. */
  lamports: bigint;
  /** USDC in the wallet's ATA, base units. Zero when there is no ATA. */
  usdc: bigint;
  /** False when the ATA does not exist. */
  hasTokenAccount: boolean;
  /** Lamports sitting as rent in the ATA, recoverable by closing it. */
  tokenAccountRent: bigint;
  /** Rent-exempt minimum for the wallet account, from the RPC. */
  walletRentMinimum: bigint;
}

export interface ReclaimPlan {
  usdcToSweep: bigint;
  lamportsToSweep: bigint;
  closeTokenAccount: boolean;
  /** Lamports recovered by closing the token account. */
  rentToRecover: bigint;
  /** Human-readable reasons something was left behind. */
  notes: string[];
}

/**
 * Decide what to move. Pure, so the arithmetic that decides how much of
 * someone's SOL to take is a table of unit tests rather than a judgement call.
 *
 * The SOL rule, stated once: sweep `balance − rentMinimum − feeHeadroom`, and
 * only when that is positive. Whether a *small* positive amount is worth taking
 * depends on whether the transaction is happening anyway — if USDC is already
 * moving, the fee is already spent and any surplus rides along free; if not,
 * anything under `RECLAIM_SOL_DUST_LAMPORTS` costs more to collect than it is
 * worth and is left alone.
 */
export function planReclaim(args: {
  holdings: WalletHoldings;
  /** False to leave an emptied token account open. */
  closeTokenAccounts: boolean;
}): ReclaimPlan {
  const { holdings } = args;
  const notes: string[] = [];

  const usdcToSweep = holdings.usdc;
  if (!holdings.hasTokenAccount) {
    notes.push("no USDC token account — nothing was ever sent here");
  } else if (usdcToSweep === 0n) {
    notes.push("token account is empty");
  }

  // Closing is only ever offered for an account the sweep leaves at zero, which
  // after a full transfer is every account that has one.
  const closeTokenAccount = args.closeTokenAccounts && holdings.hasTokenAccount;
  if (holdings.hasTokenAccount && !args.closeTokenAccounts) {
    notes.push("token account kept open (--keep-token-accounts)");
  }
  const rentToRecover = closeTokenAccount ? holdings.tokenAccountRent : 0n;

  const reserve = holdings.walletRentMinimum + RECLAIM_FEE_HEADROOM_LAMPORTS;
  const surplus = holdings.lamports - reserve;
  // The transaction exists regardless once there is USDC to move or an account
  // to close, so the fee is sunk and any surplus is free to collect.
  const feeAlreadySpent = usdcToSweep > 0n || closeTokenAccount;

  let lamportsToSweep = 0n;
  if (surplus <= 0n) {
    notes.push(
      `SOL is at or below the rent-exempt minimum plus fees (${formatSol(holdings.lamports)} SOL, ` +
        `reserve ${formatSol(reserve)})`,
    );
  } else if (!feeAlreadySpent && surplus < RECLAIM_SOL_DUST_LAMPORTS) {
    notes.push(
      `${formatSol(surplus)} SOL of sweepable dust is not worth a ${formatSol(
        SOLANA_SIGNATURE_FEE_LAMPORTS,
      )} SOL fee on its own`,
    );
  } else {
    lamportsToSweep = surplus;
  }

  return { usdcToSweep, lamportsToSweep, closeTokenAccount, rentToRecover, notes };
}

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

export type ReclaimStatus =
  /** Funds moved and the transaction confirmed. */
  | "swept"
  /** A dry run. This is what *would* move. */
  | "planned"
  /** Nothing to do, and that is fine. `notes` says why. */
  | "skipped"
  /** Something went wrong for this wallet. The others still ran. */
  | "failed";

export interface ReclaimWalletResult {
  /** The keypair path, as resolved. */
  path: string;
  /** Wallet pubkey, or `null` when the keypair would not load. */
  address: string | null;
  status: ReclaimStatus;
  /** USDC found, base units. */
  usdcFound: bigint;
  /** USDC moved, or that would move. */
  usdcSwept: bigint;
  /** Lamports found in the wallet account. */
  solFound: bigint;
  /** Lamports moved, or that would move. */
  solSwept: bigint;
  /** Lamports of token-account rent recovered, or that would be. */
  rentRecovered: bigint;
  closedTokenAccount: boolean;
  signature: string | null;
  /** What was skipped and why. Always populated when nothing moved. */
  notes: string[];
}

export interface ReclaimSummary {
  network: Network;
  /** Treasury pubkey — the sweep destination. Public information. */
  treasury: string;
  dryRun: boolean;
  wallets: ReclaimWalletResult[];
  totals: {
    usdcSwept: bigint;
    solSwept: bigint;
    rentRecovered: bigint;
    walletsSwept: number;
    walletsSkipped: number;
    walletsFailed: number;
  };
}

export interface ReclaimOptions {
  /** Anything but `devnet` is refused outright. */
  network: Network;
  rpc: ReclaimRpc;
  /** Where everything goes. Pubkey only — the treasury signs nothing here. */
  treasury: PublicKey;
  /** Keypair files to sweep. Explicit, every one of them. */
  keypairPaths: string[];
  /** `false` actually moves funds. Defaults to `true`. */
  dryRun?: boolean;
  /** Close emptied token accounts to recover their rent. Defaults to `true`. */
  closeTokenAccounts?: boolean;
  /** Injected for tests. Defaults to `loadKeypair` from `@lethe/core`. */
  loadKeypairImpl?: (path: string) => Keypair;
  log?: (message: string) => void;
}

// ---------------------------------------------------------------------------
// The sweep
// ---------------------------------------------------------------------------

/**
 * Sweep each named wallet's devnet USDC and surplus SOL into the treasury.
 *
 * One transaction per wallet, not one for all of them: a wallet can only sign
 * for itself, and batching would mean one bad account failing the whole pass.
 * Per-wallet also means the report is per-wallet, which is what an operator
 * needs — "six of eight swept, here are the two that did not and why".
 *
 * Never throws for a single wallet's sake. It throws for a setup error — wrong
 * network, no wallets named — because those are worth stopping for.
 */
export async function reclaimWallets(options: ReclaimOptions): Promise<ReclaimSummary> {
  const log = options.log ?? ((message: string) => console.log(message));
  const dryRun = options.dryRun ?? true;
  const closeTokenAccounts = options.closeTokenAccounts ?? true;
  const load = options.loadKeypairImpl ?? loadKeypair;

  if (options.network !== "devnet") {
    throw new ReclaimError(
      `Refusing to run on "${options.network}". Reclaim is devnet-only, and not merely as ` +
        "hygiene: a sweep writes a public transaction from each test wallet to the treasury, " +
        "which on mainnet would link every one of them to a single known address. That is the " +
        "edge this product exists to not create.",
    );
  }
  if (options.keypairPaths.length === 0) {
    throw new ReclaimError(
      "No wallets named. Pass keypair paths, or a directory with --dir .lethe/wallets. " +
        "Nothing is discovered automatically, on purpose.",
    );
  }

  // Devnet mint, named literally. There is no mainnet path through this file.
  const mint = new PublicKey(USDC_MINT.devnet);
  const treasuryAta = associatedTokenAddress(options.treasury, mint);

  // Refuse before touching any wallet rather than after sweeping three. A
  // treasury with no token account has never held USDC, and a transfer into a
  // non-existent account fails — better to say so once, up front.
  const treasuryAtaInfo = await options.rpc.getAccountInfo(treasuryAta);
  if (!treasuryAtaInfo) {
    throw new ReclaimError(
      "The treasury has no USDC token account, so there is nowhere to sweep to. Seed it with " +
        "one claim from https://faucet.circle.com first, then run this again.",
    );
  }

  const walletRentMinimum = BigInt(await options.rpc.getMinimumBalanceForRentExemption(0));

  const wallets: ReclaimWalletResult[] = [];
  for (const path of options.keypairPaths) {
    wallets.push(
      await reclaimOne({
        path,
        rpc: options.rpc,
        treasury: options.treasury,
        treasuryAta,
        mint,
        walletRentMinimum,
        dryRun,
        closeTokenAccounts,
        load,
        log,
      }),
    );
  }

  return {
    network: options.network,
    treasury: options.treasury.toBase58(),
    dryRun,
    wallets,
    totals: {
      usdcSwept: sum(wallets, (w) => w.usdcSwept),
      solSwept: sum(wallets, (w) => w.solSwept),
      rentRecovered: sum(wallets, (w) => w.rentRecovered),
      walletsSwept: wallets.filter((w) => w.status === "swept" || w.status === "planned").length,
      walletsSkipped: wallets.filter((w) => w.status === "skipped").length,
      walletsFailed: wallets.filter((w) => w.status === "failed").length,
    },
  };
}

async function reclaimOne(args: {
  path: string;
  rpc: ReclaimRpc;
  treasury: PublicKey;
  treasuryAta: PublicKey;
  mint: PublicKey;
  walletRentMinimum: bigint;
  dryRun: boolean;
  closeTokenAccounts: boolean;
  load: (path: string) => Keypair;
  log: (message: string) => void;
}): Promise<ReclaimWalletResult> {
  const blank: ReclaimWalletResult = {
    path: args.path,
    address: null,
    status: "failed",
    usdcFound: 0n,
    usdcSwept: 0n,
    solFound: 0n,
    solSwept: 0n,
    rentRecovered: 0n,
    closedTokenAccount: false,
    signature: null,
    notes: [],
  };

  let wallet: Keypair;
  try {
    wallet = args.load(args.path);
  } catch (cause) {
    return { ...blank, status: "skipped", notes: [`cannot load keypair — ${describe(cause)}`] };
  }

  const owner = wallet.publicKey;
  const ata = associatedTokenAddress(owner, args.mint);

  let holdings: WalletHoldings;
  try {
    holdings = await readHoldings({
      rpc: args.rpc,
      owner,
      ata,
      walletRentMinimum: args.walletRentMinimum,
    });
  } catch (cause) {
    return {
      ...blank,
      address: owner.toBase58(),
      notes: [`cannot read balances — ${describe(cause)}`],
    };
  }

  const plan = planReclaim({ holdings, closeTokenAccounts: args.closeTokenAccounts });
  const base: ReclaimWalletResult = {
    ...blank,
    address: owner.toBase58(),
    usdcFound: holdings.usdc,
    solFound: holdings.lamports,
    usdcSwept: plan.usdcToSweep,
    solSwept: plan.lamportsToSweep,
    rentRecovered: plan.rentToRecover,
    closedTokenAccount: plan.closeTokenAccount,
    notes: plan.notes,
  };

  const moves = plan.usdcToSweep > 0n || plan.lamportsToSweep > 0n || plan.closeTokenAccount;
  if (!moves) {
    return { ...base, status: "skipped", usdcSwept: 0n, solSwept: 0n, rentRecovered: 0n };
  }

  if (args.dryRun) return { ...base, status: "planned" };

  try {
    const signature = await sendSweep({
      rpc: args.rpc,
      wallet,
      ata,
      treasury: args.treasury,
      treasuryAta: args.treasuryAta,
      mint: args.mint,
      plan,
    });
    return { ...base, status: "swept", signature };
  } catch (cause) {
    return {
      ...base,
      status: "failed",
      usdcSwept: 0n,
      solSwept: 0n,
      rentRecovered: 0n,
      notes: [...plan.notes, `sweep failed — ${describe(cause)}`],
    };
  }
}

/** Read everything the plan depends on. One place, so the plan stays pure. */
async function readHoldings(args: {
  rpc: ReclaimRpc;
  owner: PublicKey;
  ata: PublicKey;
  walletRentMinimum: bigint;
}): Promise<WalletHoldings> {
  const lamports = BigInt(await args.rpc.getBalance(args.owner));
  const info = await args.rpc.getAccountInfo(args.ata);

  if (!info) {
    return {
      lamports,
      usdc: 0n,
      hasTokenAccount: false,
      tokenAccountRent: 0n,
      walletRentMinimum: args.walletRentMinimum,
    };
  }
  if (!info.owner.equals(TOKEN_PROGRAM_ID)) {
    // A derived ATA address occupied by something else should be impossible.
    // Treating it as "no token account" is the only safe reading: do not send a
    // transfer into it and do not try to close it.
    return {
      lamports,
      usdc: 0n,
      hasTokenAccount: false,
      tokenAccountRent: 0n,
      walletRentMinimum: args.walletRentMinimum,
    };
  }

  const { value } = await args.rpc.getTokenAccountBalance(args.ata);
  return {
    lamports,
    usdc: BigInt(value.amount),
    hasTokenAccount: true,
    tokenAccountRent: BigInt(info.lamports),
    walletRentMinimum: args.walletRentMinimum,
  };
}

/**
 * Build and send one wallet's sweep.
 *
 * Instruction order is deliberate: transfer the USDC, then close the now-empty
 * token account, then move the surplus SOL. The close sends its rent straight
 * to the treasury rather than back through the wallet, so the SOL arithmetic
 * never has to reason about money arriving mid-transaction.
 *
 * The wallet is the fee payer and the sole signer. Nothing else signs, which is
 * what makes "never let one wallet pay for another" structurally true here.
 */
async function sendSweep(args: {
  rpc: ReclaimRpc;
  wallet: Keypair;
  ata: PublicKey;
  treasury: PublicKey;
  treasuryAta: PublicKey;
  mint: PublicKey;
  plan: ReclaimPlan;
}): Promise<string> {
  const transaction = new Transaction();

  if (args.plan.usdcToSweep > 0n) {
    transaction.add(
      transferCheckedInstruction({
        source: args.ata,
        destination: args.treasuryAta,
        mint: args.mint,
        authority: args.wallet.publicKey,
        amount: args.plan.usdcToSweep,
        decimals: USDC_DECIMALS,
      }),
    );
  }
  if (args.plan.closeTokenAccount) {
    transaction.add(
      closeAccountInstruction({
        account: args.ata,
        destination: args.treasury,
        owner: args.wallet.publicKey,
      }),
    );
  }
  if (args.plan.lamportsToSweep > 0n) {
    transaction.add(
      SystemProgram.transfer({
        fromPubkey: args.wallet.publicKey,
        toPubkey: args.treasury,
        lamports: args.plan.lamportsToSweep,
      }),
    );
  }

  const { blockhash, lastValidBlockHeight } = await args.rpc.getLatestBlockhash();
  transaction.recentBlockhash = blockhash;
  transaction.feePayer = args.wallet.publicKey;

  const signature = await args.rpc.sendTransaction(transaction, [args.wallet]);
  const confirmation = await args.rpc.confirmTransaction({
    signature,
    blockhash,
    lastValidBlockHeight,
  });
  if (confirmation.value.err) {
    throw new ReclaimError(
      `Transaction ${signature} failed: ${JSON.stringify(confirmation.value.err)}`,
    );
  }
  return signature;
}

// ---------------------------------------------------------------------------
// Reporting
// ---------------------------------------------------------------------------

/** One line per wallet, plus totals. What the CLI prints. */
export function formatReclaimReport(summary: ReclaimSummary): string[] {
  const lines: string[] = [];
  lines.push("");
  lines.push(
    summary.dryRun
      ? "Lethe faucet reclaim — DRY RUN, nothing moved"
      : "Lethe faucet reclaim — executed",
  );
  lines.push("");
  lines.push(`  network       ${summary.network}`);
  lines.push(`  treasury      ${summary.treasury}`);
  lines.push(`  wallets       ${summary.wallets.length}`);
  lines.push("");

  for (const wallet of summary.wallets) {
    const tag = wallet.address
      ? `${wallet.address.slice(0, 4)}…${wallet.address.slice(-4)}`
      : "(unreadable)";
    lines.push(`  ${wallet.status.toUpperCase().padEnd(8)} ${tag}  ${wallet.path}`);
    lines.push(
      `           found  ${baseUnitsToUsdc(wallet.usdcFound)} USDC, ` +
        `${formatSol(wallet.solFound)} SOL`,
    );
    if (wallet.status === "swept" || wallet.status === "planned") {
      lines.push(
        `           ${wallet.status === "swept" ? "swept " : "would "} ` +
          `${baseUnitsToUsdc(wallet.usdcSwept)} USDC, ${formatSol(wallet.solSwept)} SOL` +
          `${wallet.closedTokenAccount ? `, + ${formatSol(wallet.rentRecovered)} SOL of rent (account closed)` : ""}`,
      );
    }
    if (wallet.signature) lines.push(`           signature ${wallet.signature}`);
    for (const note of wallet.notes) lines.push(`           skipped: ${note}`);
    lines.push("");
  }

  const { totals } = summary;
  lines.push(
    `  ${summary.dryRun ? "would recover" : "recovered"}  ` +
      `${baseUnitsToUsdc(totals.usdcSwept)} USDC + ` +
      `${formatSol(totals.solSwept + totals.rentRecovered)} SOL ` +
      `from ${totals.walletsSwept} wallet(s)`,
  );
  lines.push(`  skipped ${totals.walletsSkipped}, failed ${totals.walletsFailed}`);
  lines.push("");
  if (summary.dryRun) {
    lines.push("  Nothing moved. Re-run with --execute to actually sweep.");
    lines.push("");
  }
  return lines;
}

function sum(
  wallets: ReclaimWalletResult[],
  pick: (wallet: ReclaimWalletResult) => bigint,
): bigint {
  return wallets.reduce((total, wallet) => total + pick(wallet), 0n);
}

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
