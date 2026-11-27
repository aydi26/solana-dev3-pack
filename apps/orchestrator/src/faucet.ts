/**
 * `POST /v1/faucet` — one button, both tokens.
 *
 * Testing Lethe needs two things a new wallet does not have: devnet SOL to pay
 * fees, and devnet USDC to move. Getting them used to mean an airdrop command
 * plus a trip to a web faucet. This endpoint is the whole errand.
 *
 * ## Why a treasury wallet and not a mint
 *
 * Circle holds the mint authority for devnet USDC, so **we cannot mint it**. The
 * faucet dispenses from a pre-funded treasury wallet seeded from
 * https://faucet.circle.com — by hand, or by the top-up bot in
 * `faucet-topup.ts` once an operator has a Circle API key. That treasury is a
 * finite pot, which is why every successful response reports `remaining` — the
 * UI can show it draining, and the operator can see the end coming.
 *
 * What goes back into the pot comes from `faucet-reclaim.ts`: devnet USDC is
 * not *consumed* by testing, only moved, so most of what this endpoint hands
 * out is recoverable.
 *
 * SOL is the easy half: devnet gives it away. `requestAirdrop` costs the
 * treasury nothing, which is also why it is the leg allowed to fail.
 *
 * ## Partial success is a success
 *
 * Devnet airdrops are rate-limited upstream and *will* refuse sometimes. A
 * refusal must not cost the user their USDC, so the two legs are independent:
 * the SOL leg is best-effort and reports what happened in `sol` / `solSignature`
 * / `solNote`, while the USDC leg is the one that decides the status code. If
 * the recipient already holds enough SOL, the airdrop is skipped rather than
 * wasted.
 *
 * ## Devnet only
 *
 * Hard guard. The mainnet USDC mint does not appear anywhere in this file, and a
 * handler built for any network other than `devnet` answers 503 to everything
 * without so much as reading the treasury key.
 *
 * ## The treasury key
 *
 * A hot wallet holding real-ish funds. It is loaded through
 * `@lethe/core`'s single `loadKeypair` entry point (see the README's note on
 * ADR-0009), never logged, and never named in an HTTP response — not even in an
 * error, where an address would be a gift to anyone looking for a wallet with a
 * balance and a known owner.
 *
 * ## What the log may say
 *
 * Everything here goes through `./log.js`, and **no log line names the
 * claimant**. `redact` strips `0x` addresses and long hex blobs but a Solana
 * base58 pubkey survives it, so the rule has to be kept by not writing the
 * address in the first place — not even a four-and-four abbreviation of it. A
 * claimant tag plus a timestamp is a mapping from a wallet to a session, which
 * is the one thing this service exists not to record. Counts and balances are
 * what an operator actually needs; those are logged in full.
 */

import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, open, rename, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import {
  Connection,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  type Keypair,
  type Signer,
} from "@solana/web3.js";
import {
  FAUCET,
  LAMPORTS_PER_SOL,
  SOLANA_SIGNATURE_FEE_LAMPORTS,
  SOL_DECIMALS,
  SPL_TOKEN_ACCOUNT_RENT_LAMPORTS,
  SPL_TOKEN_IX,
  SPL_TOKEN_PROGRAMS,
  USDC_DECIMALS,
  USDC_MINT,
  baseUnitsToUsdc,
  loadFaucetConfig,
  type Network,
} from "@lethe/config";
import { expandPath, loadKeypair } from "@lethe/core";
import type { OrchestratorConfig } from "./config.js";
import { describe, logger } from "./log.js";
import type { FaucetRegistrar, Router } from "./server.js";

// ---------------------------------------------------------------------------
// Wire contract
// ---------------------------------------------------------------------------

/** Request body. Deliberately `unknown` — the handler validates it. */
export interface FaucetRequestBody {
  address?: unknown;
}

export type FaucetErrorCode =
  /** The body did not carry a usable Solana pubkey. Nothing was attempted. */
  | "invalid_address"
  /** This address already claimed inside the cooldown window. */
  | "rate_limited"
  /** The treasury cannot cover a claim. `remaining` says how much is left. */
  | "treasury_empty"
  /** Operator setup is incomplete — no treasury keypair, or it is unreadable. */
  | "treasury_unconfigured"
  /** This deployment is not on devnet. The faucet does not exist here. */
  | "faucet_disabled"
  /** The USDC transfer was attempted and did not land. Safe to retry. */
  | "transfer_failed";

export interface FaucetSuccessBody {
  /** SOL actually sent, in whole SOL. `"0"` when the airdrop was skipped or refused. */
  sol: string;
  /** USDC sent, in whole USDC. */
  usdc: string;
  /** Airdrop signature, or `null` when the SOL leg did not run. */
  solSignature: string | null;
  /** Transfer signature. Always present on a 200. */
  usdcSignature: string;
  /** Treasury USDC left after this claim, floored to whole USDC. */
  remaining: string;
  /** True when this claim had to create the recipient's token account. */
  ataCreated: boolean;
  /** Why the SOL leg did not run, when it did not. Human-readable, not a code. */
  solNote?: string;
}

export interface FaucetErrorBody {
  error: FaucetErrorCode;
  /** Present on `rate_limited`. */
  retryAfterSeconds?: number;
  /** Present on `treasury_empty`: treasury USDC left, floored to whole USDC. */
  remaining?: string;
  /** Present on `treasury_empty`: which balance ran out. For operators. */
  reason?: "usdc" | "sol";
}

export type FaucetResult =
  { status: 200; body: FaucetSuccessBody } | { status: 400 | 429 | 503; body: FaucetErrorBody };

/** What the HTTP layer calls. Takes a parsed JSON body, returns status + body. */
export type FaucetHandler = (body: unknown) => Promise<FaucetResult>;

// ---------------------------------------------------------------------------
// Injected ports
// ---------------------------------------------------------------------------

/**
 * The slice of `@solana/web3.js`'s `Connection` the faucet uses.
 *
 * Narrow on purpose: a fake in a unit test implements six methods instead of a
 * hundred, and `FaucetRpcIsSatisfiedByConnection` below is a compile-time proof
 * that a real `Connection` still fits.
 */
export interface FaucetRpc {
  getBalance(address: PublicKey): Promise<number>;
  requestAirdrop(address: PublicKey, lamports: number): Promise<string>;
  getAccountInfo(address: PublicKey): Promise<{ owner: PublicKey } | null>;
  getTokenAccountBalance(address: PublicKey): Promise<{ value: { amount: string } }>;
  getLatestBlockhash(): Promise<{ blockhash: string; lastValidBlockHeight: number }>;
  sendTransaction(transaction: Transaction, signers: Signer[]): Promise<string>;
  confirmTransaction(strategy: {
    signature: string;
    blockhash: string;
    lastValidBlockHeight: number;
  }): Promise<{ value: { err: unknown } }>;
}

type AssertAssignable<T extends U, U> = T;

/**
 * Compile-time assertion: a real `Connection` is a `FaucetRpc`.
 *
 * If a web3.js upgrade changes one of those six signatures, `pnpm typecheck`
 * fails here rather than at 2 a.m. against a live cluster.
 */
export type FaucetRpcIsSatisfiedByConnection = AssertAssignable<Connection, FaucetRpc>;

/** What we remember about an address. One record per address, nothing else. */
export interface FaucetClaimRecord {
  /** Epoch milliseconds of the most recent claim attempt that got as far as reserving. */
  at: number;
  /** How many claims this address has been served. */
  count: number;
  /** Total USDC sent to this address, in base units, as a string. */
  usdc: string;
}

export interface FaucetStoreStats {
  /** Distinct addresses served. */
  addresses: number;
  /** Total claims served. */
  claimsServed: number;
  /** Total USDC dispensed, in base units. */
  usdcDispensed: bigint;
}

/**
 * The outcome of `FaucetStore.reserve`.
 *
 * `granted` carries the record as it was *before* the reservation, because
 * every failure path after this point has to put it back exactly — see the
 * rollbacks in `handleFaucet`.
 */
export type FaucetReservation =
  | { granted: true; previous: FaucetClaimRecord | null; at: number }
  | { granted: false; retryAfterSeconds: number };

/**
 * Durable claim storage.
 *
 * Four methods, because the rate limit needs exactly one fact per address and
 * anything richer is a schema to migrate. `write(address, null)` deletes.
 *
 * ## Why `reserve` exists and `read` + `write` is not enough
 *
 * The cooldown is a check followed by an action, and between them the handler
 * awaits two RPC round trips. Read-then-write across an `await` is a TOCTOU
 * race: N concurrent requests for one address all read the same "no claim yet",
 * all pass the cooldown, and all get served. On a shared devnet treasury that
 * is the difference between a faucet and a drain.
 *
 * So the compare and the write are one indivisible operation owned by the
 * store, which is the only thing that can make them indivisible.
 */
export interface FaucetStore {
  read(address: string): Promise<FaucetClaimRecord | null>;
  /**
   * Claim the cooldown slot for `address`, atomically.
   *
   * Compares `now` against the stored claim and, if the window has passed,
   * writes the reservation before returning — so a second caller racing the
   * first sees the reservation, not the state before it.
   */
  reserve(address: string, cooldownMs: number, now: number): Promise<FaucetReservation>;
  write(address: string, record: FaucetClaimRecord | null): Promise<void>;
  stats(): Promise<FaucetStoreStats>;
}

/**
 * The cooldown decision, in one place, so both stores cannot disagree.
 *
 * `elapsed` is clamped at zero. An unclamped subtraction turns a clock that
 * moved backwards — an NTP correction, a container resumed from a snapshot, a
 * hand-edited claim file — into a *negative* elapsed time, and `negative <
 * cooldownMs` is true, so the old `elapsed >= 0 &&` guard let that case fall
 * through the rate limit and grant a free claim. Clamped, a backwards clock
 * reads as "no time has passed", which refuses. Refusing on a broken clock is
 * the safe direction: the user waits, the treasury does not drain.
 */
export function decideReservation(
  previous: FaucetClaimRecord | null,
  cooldownMs: number,
  now: number,
): FaucetReservation {
  if (previous) {
    const elapsed = Math.max(0, now - previous.at);
    if (elapsed < cooldownMs) {
      const retryAfterSeconds = Math.max(1, Math.ceil((cooldownMs - elapsed) / 1000));
      return { granted: false, retryAfterSeconds };
    }
  }
  return { granted: true, previous, at: now };
}

/** The record a granted reservation writes: the claim is counted before it is served. */
function reservedRecord(previous: FaucetClaimRecord | null, at: number): FaucetClaimRecord {
  return { at, count: (previous?.count ?? 0) + 1, usdc: previous?.usdc ?? "0" };
}

export interface FaucetDeps {
  /** Anything but `devnet` disables the faucet outright. */
  network: Network;
  rpc: FaucetRpc;
  store: FaucetStore;
  /**
   * Returns the treasury keypair. Called lazily on the first claim and cached,
   * so a deployment with no treasury answers 503 instead of failing to boot.
   *
   * Throw `FaucetSetupError` from here when the key is missing or unreadable.
   */
  treasury: () => Keypair;
  /** Defaults to `FAUCET.COOLDOWN_SECONDS`. */
  cooldownSeconds?: number;
  /**
   * USDC per claim in base units. Defaults to `FAUCET.USDC_AMOUNT` (10 USDC),
   * overridable with `LETHE_FAUCET_USDC_AMOUNT`.
   *
   * It was a hard-wired 25 — five times `MIN_FLOW_AMOUNT`, which funded five
   * minimum test flows per claim and turned a 500 USDC pot into 20 claims. The
   * supply side is the constraint on a devnet faucet, so sizing a claim against
   * the smallest useful test rather than the largest is the cheaper mistake.
   */
  usdcAmount?: bigint;
  /**
   * Let the treasury send SOL itself when `requestAirdrop` is refused. Default
   * `false`.
   *
   * Needed because Solana's public devnet RPC no longer serves airdrops — see
   * `planSolLeg`. With this off, a deployment on `api.devnet.solana.com`
   * delivers USDC and `sol: "0"`. With it on, every claim also costs the
   * treasury 0.1 SOL, which turns SOL from a rounding error into a balance the
   * operator has to watch. Both are defensible; the default is the one that
   * cannot drain anything.
   */
  solFallback?: boolean;
  /** Injected for tests. Defaults to `Date.now`. */
  now?: () => number;
  /** Injected for tests. Defaults to `logger.info` from `./log.js`. */
  log?: (message: string) => void;
}

/** Operator setup is wrong. Never carries a key, a path, or an address to the wire. */
export class FaucetSetupError extends Error {
  override readonly name = "FaucetSetupError";
}

// ---------------------------------------------------------------------------
// Address validation
// ---------------------------------------------------------------------------

const BASE58_PUBKEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/**
 * Parse a recipient pubkey, or return `null`.
 *
 * Three gates, cheapest first: base58 alphabet and length, then `PublicKey`
 * construction, then the ed25519 curve check. The curve check matters — an
 * off-curve address is a program-derived account that nobody can sign for, so
 * funding it would burn a claim and strand the USDC. Refusing is kinder.
 */
export function parseFaucetAddress(value: unknown): PublicKey | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!BASE58_PUBKEY.test(trimmed)) return null;

  let key: PublicKey;
  try {
    key = new PublicKey(trimmed);
  } catch {
    return null;
  }

  if (key.equals(PublicKey.default)) return null;
  try {
    if (!PublicKey.isOnCurve(key.toBytes())) return null;
  } catch {
    return null;
  }
  return key;
}

// ---------------------------------------------------------------------------
// SPL instruction building
// ---------------------------------------------------------------------------

const TOKEN_PROGRAM_ID = new PublicKey(SPL_TOKEN_PROGRAMS.TOKEN);
const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey(SPL_TOKEN_PROGRAMS.ASSOCIATED_TOKEN);

/** Derive an associated token account address. Standard seeds, standard order. */
export function associatedTokenAddress(owner: PublicKey, mint: PublicKey): PublicKey {
  const [address] = PublicKey.findProgramAddressSync(
    [owner.toBytes(), TOKEN_PROGRAM_ID.toBytes(), mint.toBytes()],
    ASSOCIATED_TOKEN_PROGRAM_ID,
  );
  return address;
}

/**
 * ATA program `CreateIdempotent`.
 *
 * `payer` is the treasury, which is the point: a first-time user has no token
 * account and no SOL to pay the rent for one, and that must not be their
 * problem. ~0.00204 SOL of rent per new address, out of the treasury.
 */
export function createAtaIdempotentInstruction(args: {
  payer: PublicKey;
  owner: PublicKey;
  mint: PublicKey;
  ata: PublicKey;
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: ASSOCIATED_TOKEN_PROGRAM_ID,
    keys: [
      { pubkey: args.payer, isSigner: true, isWritable: true },
      { pubkey: args.ata, isSigner: false, isWritable: true },
      { pubkey: args.owner, isSigner: false, isWritable: false },
      { pubkey: args.mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([SPL_TOKEN_IX.ATA_CREATE_IDEMPOTENT]),
  });
}

/**
 * SPL Token `TransferChecked`.
 *
 * Data layout: `[12, amount u64 little-endian, decimals u8]`. The mint and the
 * decimals are inputs the program verifies, so this instruction cannot move a
 * token other than the one named.
 */
export function transferCheckedInstruction(args: {
  source: PublicKey;
  destination: PublicKey;
  mint: PublicKey;
  authority: PublicKey;
  amount: bigint;
  decimals: number;
}): TransactionInstruction {
  const data = Buffer.alloc(10);
  data.writeUInt8(SPL_TOKEN_IX.TRANSFER_CHECKED, 0);
  data.writeBigUInt64LE(args.amount, 1);
  data.writeUInt8(args.decimals, 9);

  return new TransactionInstruction({
    programId: TOKEN_PROGRAM_ID,
    keys: [
      { pubkey: args.source, isSigner: false, isWritable: true },
      { pubkey: args.mint, isSigner: false, isWritable: false },
      { pubkey: args.destination, isSigner: false, isWritable: true },
      { pubkey: args.authority, isSigner: true, isWritable: false },
    ],
    data,
  });
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

/** Whole USDC, floored. `remaining` is a headline number, not an accounting one. */
export function wholeUsdc(baseUnits: bigint): string {
  const floored = baseUnits < 0n ? 0n : baseUnits / 1_000_000n;
  return floored.toString();
}

/** Lamports to a trimmed decimal SOL string. Display only. */
export function formatSol(lamports: bigint): string {
  const whole = lamports / LAMPORTS_PER_SOL;
  const frac = (lamports % LAMPORTS_PER_SOL)
    .toString()
    .padStart(SOL_DECIMALS, "0")
    .replace(/0+$/, "");
  return `${whole}${frac ? `.${frac}` : ""}`;
}

/** What one more claim costs the treasury in SOL, in lamports. */
export const CLAIM_SOL_COST_LAMPORTS =
  SPL_TOKEN_ACCOUNT_RENT_LAMPORTS + SOLANA_SIGNATURE_FEE_LAMPORTS;

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

/**
 * Build the `POST /v1/faucet` handler.
 *
 * Everything external is injected, so the whole thing is unit-testable offline.
 * The HTTP layer owns routing, JSON parsing, and writing `status` / `body` to
 * the response; it owns nothing else.
 */
export function createFaucetHandler(deps: FaucetDeps): FaucetHandler {
  const log = deps.log ?? ((message: string) => logger.info(message));
  const now = deps.now ?? (() => Date.now());
  const cooldownMs = (deps.cooldownSeconds ?? FAUCET.COOLDOWN_SECONDS) * 1000;
  const usdcAmount = deps.usdcAmount ?? FAUCET.USDC_AMOUNT;

  // The hard guard. Built once, so a non-devnet deployment never even reaches
  // the code that can move funds.
  if (deps.network !== "devnet") {
    log(`[faucet] disabled: network is "${deps.network}". The faucet is devnet-only.`);
    return async () => ({ status: 503, body: { error: "faucet_disabled" } });
  }

  // Devnet mint, named literally. The mainnet mint is not reachable from here.
  const mint = new PublicKey(USDC_MINT.devnet);

  let treasuryCache: Keypair | null = null;
  function treasury(): Keypair {
    if (!treasuryCache) treasuryCache = deps.treasury();
    return treasuryCache;
  }

  return async function handleFaucet(body: unknown): Promise<FaucetResult> {
    const recipient = parseFaucetAddress((body as FaucetRequestBody | null)?.address);
    if (!recipient) {
      return { status: 400, body: { error: "invalid_address" } };
    }
    const address = recipient.toBase58();

    let treasuryKeypair: Keypair;
    try {
      treasuryKeypair = treasury();
    } catch (cause) {
      // Operator-facing detail stays in the log; the wire gets a bare code.
      log(`[faucet] treasury unavailable — ${describe(cause)}`);
      return { status: 503, body: { error: "treasury_unconfigured" } };
    }

    // Reserve first, read balances second. The reservation is the only thing
    // standing between one address and N concurrent claims, and it has to be
    // taken before the first `await` that follows the cooldown decision —
    // otherwise the window between the check and the write is exactly as wide
    // as two RPC round trips. Every refusal below therefore has to hand the
    // reservation back, which is what `release` is for.
    const reservation = await deps.store.reserve(address, cooldownMs, now());
    if (!reservation.granted) {
      return {
        status: 429,
        body: { error: "rate_limited", retryAfterSeconds: reservation.retryAfterSeconds },
      };
    }
    const { previous, at: reservedAt } = reservation;

    /**
     * Give the claim back. Restores the previous record *exactly* — wiping it
     * would also wipe an older legitimate claim, and `null` is a real value
     * here meaning "this address has never claimed".
     */
    const release = () => deps.store.write(address, previous);

    const treasuryAta = associatedTokenAddress(treasuryKeypair.publicKey, mint);
    const treasuryUsdc = await readTokenBalance(deps.rpc, treasuryAta, log);
    if (treasuryUsdc < usdcAmount) {
      await release();
      // No claimant tag — a base58 pubkey survives `redact`, so the only way to
      // keep it out of the log is not to write it.
      log(
        `[faucet] refused a claim: treasury holds ${baseUnitsToUsdc(treasuryUsdc)} USDC, ` +
          `a claim needs ${baseUnitsToUsdc(usdcAmount)}. Refill it: run \`pnpm faucet:reclaim\` ` +
          "to sweep spent test wallets back, enable LETHE_FAUCET_TOPUP_ENABLED, or seed it by " +
          "hand at https://faucet.circle.com.",
      );
      return {
        status: 503,
        body: { error: "treasury_empty", remaining: wholeUsdc(treasuryUsdc), reason: "usdc" },
      };
    }

    // The treasury pays the transfer fee and, for a first-time address, the
    // rent on a new token account. Out of SOL is just as fatal as out of USDC,
    // and far more confusing when it surfaces as a failed transaction.
    const treasurySol = BigInt(await deps.rpc.getBalance(treasuryKeypair.publicKey));
    if (treasurySol < CLAIM_SOL_COST_LAMPORTS) {
      await release();
      log(
        `[faucet] refused a claim: treasury holds ${formatSol(treasurySol)} SOL, ` +
          `a claim needs at least ${formatSol(CLAIM_SOL_COST_LAMPORTS)}. ` +
          `Top it up at https://faucet.solana.com.`,
      );
      return {
        status: 503,
        body: { error: "treasury_empty", remaining: wholeUsdc(treasuryUsdc), reason: "sol" },
      };
    }

    // Decided before the transaction is built, because a fallback top-up rides
    // along inside it rather than costing a second signature.
    const solLeg = await planSolLeg({
      rpc: deps.rpc,
      recipient,
      fallbackAllowed:
        (deps.solFallback ?? false) && treasurySol >= CLAIM_SOL_COST_LAMPORTS + FAUCET.SOL_LAMPORTS,
    });

    let usdcSignature: string;
    let ataCreated: boolean;
    try {
      const transfer = await transferUsdc({
        rpc: deps.rpc,
        treasury: treasuryKeypair,
        treasuryAta,
        recipient,
        mint,
        amount: usdcAmount,
        solTopUpLamports: solLeg.fallback ? FAUCET.SOL_LAMPORTS : 0n,
      });
      usdcSignature = transfer.signature;
      ataCreated = transfer.ataCreated;
    } catch (cause) {
      // The user got nothing they asked for, so they keep their claim. A
      // successful airdrop above is not rolled back; it cost the treasury
      // nothing and the next attempt will skip it.
      await release();
      log(`[faucet] a USDC transfer failed — ${describe(cause)}`);
      return {
        status: 503,
        body: { error: "transfer_failed", remaining: wholeUsdc(treasuryUsdc) },
      };
    }

    // A fallback top-up shares the transfer's signature: one transaction
    // delivered both, so there is only one thing to point the user at.
    if (solLeg.fallback) solLeg.signature = usdcSignature;

    await deps.store.write(address, {
      at: reservedAt,
      count: (previous?.count ?? 0) + 1,
      usdc: (BigInt(previous?.usdc ?? "0") + usdcAmount).toString(),
    });

    const remaining = treasuryUsdc - usdcAmount;
    log(
      `[faucet] served a claim: ${baseUnitsToUsdc(usdcAmount)} USDC` +
        `${solLeg.signature ? ` + ${formatSol(solLeg.sent)} SOL` : " (no SOL)"}` +
        `${ataCreated ? " + new token account" : ""}. ${wholeUsdc(remaining)} USDC left.`,
    );

    return {
      status: 200,
      body: {
        sol: formatSol(solLeg.sent),
        usdc: baseUnitsToUsdc(usdcAmount),
        solSignature: solLeg.signature,
        usdcSignature,
        remaining: wholeUsdc(remaining),
        ataCreated,
        ...(solLeg.note ? { solNote: solLeg.note } : {}),
      },
    };
  };
}

// ---------------------------------------------------------------------------
// Legs
// ---------------------------------------------------------------------------

interface SolLeg {
  signature: string | null;
  sent: bigint;
  note?: string;
  /** True when the treasury must send the SOL itself, inside the USDC transaction. */
  fallback: boolean;
}

/**
 * Decide and, where possible, execute the SOL leg. Never throws.
 *
 * Three outcomes:
 *
 *   skip     — the recipient already holds enough. Devnet's airdrop budget is
 *              shared by the whole cluster; not spending it on wallets that do
 *              not need it is what keeps the faucet working for the ones that do.
 *   airdrop  — `requestAirdrop` succeeded. Returned unconfirmed on purpose:
 *              confirmation would cost the user a spinner for a leg they can
 *              watch in an explorer, and the USDC leg is the one that matters.
 *   fallback — the airdrop was refused and the treasury has been authorised to
 *              send SOL itself. Off by default; see `solFallback`.
 *
 * The refusal path is the common one, not the exceptional one. Solana's public
 * devnet RPC no longer serves airdrops at all, and only providers that opt in
 * (Helius, QuickNode, Triton) do — so a deployment on
 * `api.devnet.solana.com` should expect every airdrop to fail and either point
 * `SOLANA_RPC_URL` at a provider or turn the fallback on.
 */
async function planSolLeg(args: {
  rpc: FaucetRpc;
  recipient: PublicKey;
  fallbackAllowed: boolean;
}): Promise<SolLeg> {
  let balance = 0n;
  try {
    balance = BigInt(await args.rpc.getBalance(args.recipient));
  } catch {
    // Treat an unreadable balance as zero and try the airdrop anyway. The worst
    // case is a refused airdrop, which is already a handled outcome.
    balance = 0n;
  }

  if (balance >= FAUCET.SOL_SUFFICIENT_LAMPORTS) {
    return {
      signature: null,
      sent: 0n,
      note: `skipped: already holds ${formatSol(balance)} SOL`,
      fallback: false,
    };
  }

  try {
    const signature = await args.rpc.requestAirdrop(args.recipient, Number(FAUCET.SOL_LAMPORTS));
    return { signature, sent: FAUCET.SOL_LAMPORTS, fallback: false };
  } catch (cause) {
    if (args.fallbackAllowed) {
      // The signature is filled in by the caller: the top-up rides inside the
      // USDC transaction, so both legs share one.
      return { signature: null, sent: FAUCET.SOL_LAMPORTS, fallback: true };
    }
    return {
      signature: null,
      sent: 0n,
      fallback: false,
      note:
        `devnet airdrop unavailable (${describe(cause)}) — ` +
        "get SOL at https://faucet.solana.com, or set LETHE_FAUCET_SOL_FALLBACK=true " +
        "to have the treasury send it",
    };
  }
}

/**
 * Transfer USDC from the treasury to the recipient's ATA, creating the ATA if it
 * is missing and optionally topping the recipient up with SOL.
 *
 * One transaction, so either the user ends up with a funded token account —
 * and, where the fallback applies, the SOL to use it — or nothing happened at
 * all. No half-states to reconcile.
 */
async function transferUsdc(args: {
  rpc: FaucetRpc;
  treasury: Keypair;
  treasuryAta: PublicKey;
  recipient: PublicKey;
  mint: PublicKey;
  amount: bigint;
  /** Lamports to send alongside the USDC. `0n` for the normal airdrop path. */
  solTopUpLamports: bigint;
}): Promise<{ signature: string; ataCreated: boolean }> {
  const recipientAta = associatedTokenAddress(args.recipient, args.mint);
  const existing = await args.rpc.getAccountInfo(recipientAta);

  if (existing && !existing.owner.equals(TOKEN_PROGRAM_ID)) {
    throw new Error(
      "The recipient's associated token account address is occupied by a non-token account. " +
        "This should be impossible for a derived address; do not transfer into it.",
    );
  }
  const ataCreated = existing === null;

  const transaction = new Transaction();
  if (ataCreated) {
    transaction.add(
      createAtaIdempotentInstruction({
        payer: args.treasury.publicKey,
        owner: args.recipient,
        mint: args.mint,
        ata: recipientAta,
      }),
    );
  }
  transaction.add(
    transferCheckedInstruction({
      source: args.treasuryAta,
      destination: recipientAta,
      mint: args.mint,
      authority: args.treasury.publicKey,
      amount: args.amount,
      decimals: USDC_DECIMALS,
    }),
  );
  if (args.solTopUpLamports > 0n) {
    transaction.add(
      SystemProgram.transfer({
        fromPubkey: args.treasury.publicKey,
        toPubkey: args.recipient,
        lamports: args.solTopUpLamports,
      }),
    );
  }

  const { blockhash, lastValidBlockHeight } = await args.rpc.getLatestBlockhash();
  transaction.recentBlockhash = blockhash;
  transaction.feePayer = args.treasury.publicKey;

  const signature = await args.rpc.sendTransaction(transaction, [args.treasury]);
  const confirmation = await args.rpc.confirmTransaction({
    signature,
    blockhash,
    lastValidBlockHeight,
  });
  if (confirmation.value.err) {
    throw new Error(`Transaction ${signature} failed: ${JSON.stringify(confirmation.value.err)}`);
  }

  return { signature, ataCreated };
}

/**
 * Read an SPL token balance, treating "cannot read" as zero.
 *
 * `getTokenAccountBalance` throws when the account does not exist, which is the
 * normal state of a treasury nobody has seeded yet. An RPC outage lands in the
 * same branch and shows the user "faucet is dry" instead of a stack trace,
 * which is the right thing to show either way — but it is logged, because the
 * two have very different fixes.
 */
async function readTokenBalance(
  rpc: FaucetRpc,
  ata: PublicKey,
  log: (message: string) => void,
): Promise<bigint> {
  try {
    const { value } = await rpc.getTokenAccountBalance(ata);
    return BigInt(value.amount);
  } catch (cause) {
    log(`[faucet] could not read the treasury USDC balance — ${describe(cause)}`);
    return 0n;
  }
}

// ---------------------------------------------------------------------------
// Durable claim store
// ---------------------------------------------------------------------------

interface StoreFile {
  version: 1;
  claims: Record<string, FaucetClaimRecord>;
}

/**
 * Claim store backed by a JSON file with atomic writes.
 *
 * Same approach as the flow store: write a temporary file, **fsync it**, then
 * `rename` it over the target. `rename` is atomic on POSIX and replaces the
 * destination on Windows, so a crash mid-write leaves the previous file intact
 * rather than a truncated one — and the `fsync` is the half people skip,
 * without which `rename` can land before the data does and a power loss leaves
 * a correctly-named empty file. An empty claim file reads as "nobody has ever
 * claimed", which hands every address a second claim.
 *
 * Writes are serialised through a promise chain so two concurrent claims cannot
 * read-modify-write over each other. `reserve` runs its compare *inside* that
 * chain, which is what makes the cooldown race-free.
 *
 * SQLite would be better and is not needed. The requirement is *durable*, not
 * *scalable* — and a faucet whose entire state is one readable JSON file is a
 * faucet an operator can debug.
 */
export class JsonFaucetStore implements FaucetStore {
  private cache: StoreFile | null = null;
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly path: string) {}

  async read(address: string): Promise<FaucetClaimRecord | null> {
    return this.load().claims[address] ?? null;
  }

  /**
   * Compare-and-set the cooldown slot, inside the serialising chain.
   *
   * The whole read-decide-write runs as one link, so a concurrent `reserve` for
   * the same address is queued behind the completed write rather than racing
   * the read. A refusal still joins the queue — it just does not persist
   * anything — because answering 429 before the winner's write has landed would
   * reintroduce the race it exists to close.
   */
  async reserve(address: string, cooldownMs: number, now: number): Promise<FaucetReservation> {
    return this.enqueue(async () => {
      const file = this.load();
      const decision = decideReservation(file.claims[address] ?? null, cooldownMs, now);
      if (!decision.granted) return decision;

      file.claims[address] = reservedRecord(decision.previous, decision.at);
      await this.persist(file);
      return decision;
    });
  }

  async write(address: string, record: FaucetClaimRecord | null): Promise<void> {
    return this.enqueue(async () => {
      const file = this.load();
      if (record) {
        file.claims[address] = record;
      } else {
        delete file.claims[address];
      }
      await this.persist(file);
    });
  }

  /**
   * Append one unit of work to the serialising chain and hand back its result.
   *
   * The chain itself is kept `void` and failure-free: a rejected write must not
   * poison every later one, so the error goes to the caller and the queue
   * continues.
   */
  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work);
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async stats(): Promise<FaucetStoreStats> {
    const records = Object.values(this.load().claims);
    return {
      addresses: records.length,
      claimsServed: records.reduce((total, record) => total + record.count, 0),
      usdcDispensed: records.reduce((total, record) => total + BigInt(record.usdc), 0n),
    };
  }

  private load(): StoreFile {
    if (this.cache) return this.cache;
    const resolved = expandPath(this.path);
    try {
      const parsed = JSON.parse(readFileSync(resolved, "utf-8")) as Partial<StoreFile>;
      this.cache = { version: 1, claims: parsed.claims ?? {} };
    } catch {
      // No file yet, or an unreadable one. Starting from empty is correct for
      // the first case; for the second, refusing to serve would be worse than
      // handing out one extra claim on a devnet faucet.
      this.cache = { version: 1, claims: {} };
    }
    return this.cache;
  }

  /**
   * Write to a temporary file, `fsync`, `rename`.
   *
   * The temporary name carries a UUID as well as the pid, so two processes
   * pointed at the same store path cannot collide on it. `0o600` is kept: the
   * file is a list of addresses and the amounts they received, which is nobody
   * else's business on a shared host.
   */
  private async persist(file: StoreFile): Promise<void> {
    const resolved = expandPath(this.path);
    await mkdir(dirname(resolved), { recursive: true });

    const temporary = `${resolved}.${process.pid}.${randomUUID()}.tmp`;
    const handle = await open(temporary, "w", 0o600);
    try {
      await handle.writeFile(`${JSON.stringify(file, null, 2)}\n`, "utf-8");
      await handle.sync();
    } finally {
      await handle.close();
    }

    try {
      await rename(temporary, resolved);
    } catch (cause) {
      await unlink(temporary).catch(() => undefined);
      throw cause;
    }
    this.cache = file;
  }
}

/** In-memory store. For tests, and for a deployment that may forget on restart. */
export class MemoryFaucetStore implements FaucetStore {
  private readonly claims = new Map<string, FaucetClaimRecord>();

  async read(address: string): Promise<FaucetClaimRecord | null> {
    return this.claims.get(address) ?? null;
  }

  /**
   * Compare-and-set, trivially atomic.
   *
   * There is no `await` between the read and the write, so the whole body runs
   * in one turn of the event loop and nothing can interleave with it. That is
   * the property `JsonFaucetStore.reserve` has to work for, not a shortcut.
   */
  async reserve(address: string, cooldownMs: number, now: number): Promise<FaucetReservation> {
    const decision = decideReservation(this.claims.get(address) ?? null, cooldownMs, now);
    if (decision.granted) {
      this.claims.set(address, reservedRecord(decision.previous, decision.at));
    }
    return decision;
  }

  async write(address: string, record: FaucetClaimRecord | null): Promise<void> {
    if (record) this.claims.set(address, record);
    else this.claims.delete(address);
  }

  async stats(): Promise<FaucetStoreStats> {
    const records = [...this.claims.values()];
    return {
      addresses: records.length,
      claimsServed: records.reduce((total, record) => total + record.count, 0),
      usdcDispensed: records.reduce((total, record) => total + BigInt(record.usdc), 0n),
    };
  }
}

// ---------------------------------------------------------------------------
// Production wiring
// ---------------------------------------------------------------------------

/**
 * Load the treasury keypair.
 *
 * Routed through `@lethe/core`'s `loadKeypair` so there stays exactly one place
 * in this service that turns a path into a key — the migration ADR-0009 asks
 * for. Every failure becomes a `FaucetSetupError` whose message tells the
 * operator what to do, and none of them mention the key material.
 */
export function loadFaucetTreasury(keypairPath: string | null): Keypair {
  if (!keypairPath) {
    throw new FaucetSetupError(
      "LETHE_FAUCET_TREASURY_KEYPAIR_PATH is not set, so there is no faucet treasury. " +
        "See the POST /v1/faucet section of apps/orchestrator/README.md for the setup steps.",
    );
  }
  try {
    return loadKeypair(keypairPath);
  } catch (cause) {
    throw new FaucetSetupError(
      `Cannot load the faucet treasury keypair from ${expandPath(keypairPath)}. ` +
        "Expected a Solana CLI keypair file (a JSON array of 64 bytes), outside this repo tree.",
      { cause },
    );
  }
}

export interface DevnetFaucetOptions {
  rpc: FaucetRpc;
  /** Defaults to `loadFaucetConfig(process.env)`. */
  env?: NodeJS.ProcessEnv;
  /** Defaults to `devnet`. Anything else disables the faucet. */
  network?: Network;
  log?: (message: string) => void;
}

/**
 * Wire a faucet handler from the environment. One call for the HTTP layer:
 *
 * ```ts
 * const handleFaucet = createDevnetFaucet({ rpc: connection, network: config.network });
 * // POST /v1/faucet -> const { status, body } = await handleFaucet(requestBody);
 * ```
 */
export function createDevnetFaucet(options: DevnetFaucetOptions): FaucetHandler {
  const config = loadFaucetConfig(options.env);
  const network = options.network ?? "devnet";
  const log = options.log ?? ((message: string) => logger.info(message));

  if (network === "devnet" && !config.treasuryKeypairPath) {
    log(
      "[faucet] no treasury configured: set LETHE_FAUCET_TREASURY_KEYPAIR_PATH to enable " +
        "POST /v1/faucet. It will answer 503 until then.",
    );
  }

  if (network === "devnet" && config.treasuryKeypairPath && !config.solFallback) {
    // Said at boot rather than discovered by the first user: the public devnet
    // RPC answers `requestAirdrop` with 410, so unless SOLANA_RPC_URL points at
    // a provider that serves airdrops, the SOL leg will report `sol: "0"` every
    // time. `pnpm faucet:status` says the same thing.
    log(
      "[faucet] SOL leg depends on the cluster airdrop. The public devnet RPC no longer " +
        "serves it (410) — point SOLANA_RPC_URL at a provider that does, or set " +
        "LETHE_FAUCET_SOL_FALLBACK=true to pay from the treasury.",
    );
  }

  return createFaucetHandler({
    network,
    rpc: options.rpc,
    store: new JsonFaucetStore(config.storePath),
    treasury: () => loadFaucetTreasury(config.treasuryKeypairPath),
    cooldownSeconds: config.cooldownSeconds,
    usdcAmount: config.usdcAmount,
    solFallback: config.solFallback,
    log,
  });
}

// ---------------------------------------------------------------------------
// Route registration
// ---------------------------------------------------------------------------

/**
 * What the registrar needs out of the server's `ServerDeps`.
 *
 * Narrower than the real thing on purpose. The faucet has no business with the
 * flow store, the engine or the enclave keys, and naming only the two fields it
 * reads means a unit test can register the route with one object literal
 * instead of five fakes. Parameter contravariance makes the narrow signature
 * assignable to `FaucetRegistrar` all the same —
 * `FaucetRegistrarIsSatisfiedByThisModule` below is the compile-time proof.
 */
export interface FaucetRouteDeps {
  config: Pick<OrchestratorConfig, "network" | "solanaRpcUrl">;
}

/**
 * Register `POST /v1/faucet` on the server's router.
 *
 * This is the name `server.ts` probes for. It is deliberately the only thing
 * either file needs to know about the other: the server owns routing and JSON,
 * this module owns everything that can move a token.
 *
 * The `Connection` is built here rather than passed in because the faucet is
 * the only part of the orchestrator that talks to the base layer directly — the
 * money path goes through MagicBlock — so there is no shared client to borrow.
 * Constructing one is free and opens no socket.
 *
 * **A broken faucet must not stop the orchestrator.** A malformed
 * `LETHE_FAUCET_*` variable throws out of `loadFaucetConfig`, and letting that
 * propagate would take down `/v1/intent` — the actual product — over a devnet
 * convenience. So the failure is logged loudly and the route is still
 * registered, answering `503 treasury_unconfigured`, which is both true and
 * the code an operator already knows how to fix.
 */
export function registerFaucetRoutes(router: Router, deps: FaucetRouteDeps): void {
  const handle = buildFaucetHandler(deps);
  router.post("/v1/faucet", async (ctx) => handle(ctx.body));
}

function buildFaucetHandler(deps: FaucetRouteDeps): FaucetHandler {
  try {
    return createDevnetFaucet({
      rpc: new Connection(deps.config.solanaRpcUrl, "confirmed"),
      network: deps.config.network,
    });
  } catch (cause) {
    logger.warn(
      `[faucet] POST /v1/faucet is registered but cannot serve: ${describe(cause)} ` +
        "Fix the LETHE_FAUCET_* environment and restart; `pnpm faucet:status` diagnoses it.",
    );
    return async () => ({ status: 503, body: { error: "treasury_unconfigured" } });
  }
}

/** Compile-time assertion: this module satisfies the hook `server.ts` looks for. */
export type FaucetRegistrarIsSatisfiedByThisModule = AssertAssignable<
  typeof registerFaucetRoutes,
  FaucetRegistrar
>;
