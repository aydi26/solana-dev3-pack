/**
 * Filler settlement — the testnet route from Solana to HyperCore that does not
 * depend on Circle.
 *
 * ## Why this exists
 *
 * The CCTP route needs its hook recipient (the relay) to exist on Hyperliquid
 * **mainnet**, even when bridging on testnet — Circle refuses anything else, and
 * silently. A team without a funded mainnet Hyperliquid account cannot run the
 * CCTP route at all. The filler route needs nothing on mainnet.
 *
 * ## The shape
 *
 *   1+3  the user signs ONE MagicBlock private transfer, base → base,
 *        `visibility: "private"`: wallet A → fresh wallet F. MagicBlock routes it
 *        through the TEE-backed rollup and its own validator delivers to F.
 *        Measured on devnet 2026-11-28: A's transaction does not contain F, and
 *        the delivery transaction does not contain A.
 *   4    wait until F holds the USDC on the Solana base layer.
 *   5    SETTLE — F pays the filler's Solana settlement address. The sponsor is
 *        the fee payer, so F still never holds SOL (ADR-0004).
 *   6    check the filler's HyperCore inventory covers the fill.
 *   7    FORWARD — the filler `usdSend`s the net amount to the user's
 *        destination on HyperCore, from its own inventory.
 *
 * The step names are kept, so the flow record, the API and the UI are shared
 * with the CCTP route. What an observer can link:
 *
 *   - Solana:    A → MagicBlock vault        (A's transaction; F absent)
 *                vault → F                   (validator's transaction; A absent)
 *                F → filler                  (sponsor-paid)
 *   - HyperCore: filler → destination
 *
 * A and the destination never share a transaction. The same honest limits as
 * the relay apply: the filler sees the mapping, and amount and timing can be
 * correlated unless delays are used.
 *
 * Devnet only. The filler is custodial between SETTLE and FORWARD, exactly like
 * the relay is between POLL and FORWARD; OQ-6 applies unchanged.
 */

import {
  PublicKey,
  Transaction,
  VersionedTransaction,
  type Keypair,
  type TransactionInstruction,
} from "@solana/web3.js";
import { USDC_DECIMALS, USDC_MINT, baseUnitsToUsdc, type Network } from "@lethe/config";
import {
  decimalUsdcToBaseUnits,
  infoRequest,
  preTransferCheck,
  type ClearinghouseState,
} from "@lethe/hyperliquid";
import { StepError } from "@lethe/core";
import {
  associatedTokenAddress,
  createAtaIdempotentInstruction,
  transferCheckedInstruction,
} from "./faucet.js";
import { encodeBase58 } from "./solana.js";
import type { FlowRecord } from "./store.js";

export type { Settlement } from "./config.js";

export interface FillerQuote {
  /** No CCTP burn, so no burn fee ceiling. Kept for the shared record shape. */
  maxFee: string;
  /** What the filler forwards: the amount minus the filler's fee. */
  netAmount: string;
  /** What lands on the destination. Equal to netAmount for an existing account. */
  estimatedCredited: string;
}

/** The filler's price. Flat, in base units, never a float. */
export function fillerQuote(amount: bigint, fillerFee: bigint): FillerQuote {
  if (fillerFee >= amount) {
    throw new StepError(
      `The filler fee (${baseUnitsToUsdc(fillerFee)} USDC) is not below the amount ` +
        `(${baseUnitsToUsdc(amount)} USDC). Nothing would arrive.`,
      "intent",
    );
  }
  const net = amount - fillerFee;
  return { maxFee: "0", netAmount: net.toString(), estimatedCredited: net.toString() };
}

// ---------------------------------------------------------------------------
// HyperCore checks
// ---------------------------------------------------------------------------

export interface FillerPreflightOptions {
  network: Network;
  destination: string;
  filler: string;
  netAmount: bigint;
  /** Inventory already owed to other flows. See `committedToOtherFlows`. */
  committed?: bigint;
  /**
   * Devnet escape hatch: report "not ready" instead of refusing, so the Solana
   * half can be exercised before the filler has inventory or the destination
   * has been activated. FORWARD re-checks both and refuses, leaving the USDC
   * with the filler — play money on devnet, and ignored everywhere else.
   */
  allowUnready: boolean;
  fetchImpl?: typeof fetch;
}

export interface FillerPreflightResult {
  destinationExists: boolean;
  inventory: bigint;
  funded: boolean;
  /** Why the HyperCore side cannot complete yet. Empty when it can. */
  warnings: string[];
}

/**
 * The checks that protect the user before they sign anything.
 *
 * Both run against the network the filler actually sends on (`devnet` maps to
 * Hyperliquid testnet), not mainnet — there is no Circle in this route, so the
 * mainnet-existence rule that PREFLIGHT enforces for CCTP does not apply.
 *
 *   - **The destination must exist.** `usdSend` is gated on existence and has
 *     no bypass; refusing here, before the user signs, is cheaper than refusing
 *     at step 7 with their USDC already at the filler.
 *   - **The filler must hold the inventory.** A fill the filler cannot pay is a
 *     flow that strands the user's money at the filler.
 */
export async function fillerPreflight(
  options: FillerPreflightOptions,
): Promise<FillerPreflightResult> {
  const { network, destination, filler, netAmount, fetchImpl } = options;
  const relaxed = options.allowUnready && network === "devnet";
  const info = { network, ...(fetchImpl ? { fetchImpl } : {}) };
  const where = network === "devnet" ? "Hyperliquid testnet" : "Hyperliquid mainnet";
  const warnings: string[] = [];

  if (destination.toLowerCase() === filler.toLowerCase()) {
    throw new StepError(
      "The destination is the filler's own HyperCore account. Nothing would move.",
      "preflight",
    );
  }

  const check = await preTransferCheck(destination, { ...info, source: filler });
  if (check.isSanctioned) {
    throw new StepError(`Hyperliquid reports ${destination} as sanctioned.`, "preflight");
  }
  if (!check.userExists) {
    const message =
      `${destination} does not exist on ${where}. The filler pays out with usdSend, ` +
      "which refuses an account Hyperliquid has never seen.";
    if (!relaxed) {
      throw new StepError(message, "preflight", {
        recoverable: true,
        hint:
          "Use a HyperCore account that has held a balance on this network, or activate it " +
          "first with a small transfer.",
      });
    }
    warnings.push(message);
  }

  const committed = options.committed ?? 0n;
  const inventory = await fillerInventory(filler, info);
  const free = inventory > committed ? inventory - committed : 0n;
  const funded = free >= netAmount;
  if (!funded) {
    const message =
      `The filler can send ${baseUnitsToUsdc(inventory)} USDC on HyperCore` +
      (committed > 0n
        ? `, ${baseUnitsToUsdc(committed)} USDC of it owed to other transfers,`
        : "") +
      ` and this transfer needs ${baseUnitsToUsdc(netAmount)} USDC.`;
    if (!relaxed) {
      throw new StepError(message, "preflight", {
        recoverable: true,
        hint: "Top up the filler's HyperCore account, then try again.",
      });
    }
    warnings.push(message);
  }

  return { destinationExists: check.userExists, inventory, funded, warnings };
}

/**
 * What the filler can actually `usdSend`, in base units.
 *
 * `withdrawable`, not `marginSummary.accountValue`: account value includes
 * unrealised PnL and margin locked by open positions, none of which a transfer
 * can move.
 */
export async function fillerInventory(
  filler: string,
  options: { network: Network; fetchImpl?: typeof fetch },
): Promise<bigint> {
  const state = await infoRequest<ClearinghouseState>(
    { type: "clearinghouseState", user: filler },
    options,
  );
  const raw = state?.withdrawable;
  return raw == null ? 0n : decimalUsdcToBaseUnits(raw);
}

/**
 * Inventory the filler already owes, so concurrent flows are not all promised
 * the same balance.
 *
 * Counted: other filler-route flows that are `running`, whose user has signed
 * the private transfer, and that have not been forwarded. Not counted: failed
 * flows — a flow stopped at step 6 is settled by hand or re-enters the queue
 * with `resume`, and a reservation nothing can release would block every
 * later intent (a rehearsal with LETHE_FILLER_ALLOW_UNREADY leaves exactly
 * such flows behind).
 *
 * With `ahead` set — step 6 — only flows created before it count: first come,
 * first served. Counting later flows as well makes two over-committed flows
 * refuse each other indefinitely. At INTENT (`ahead` a flow id) every pending
 * flow counts, because the new one is last in the queue.
 */
export function committedToOtherFlows(
  records: FlowRecord[],
  ahead: string | Pick<FlowRecord, "flowId" | "createdAt">,
): bigint {
  const self = typeof ahead === "string" ? { flowId: ahead, createdAt: null } : ahead;
  let total = 0n;
  for (const record of records) {
    if (record.flowId === self.flowId) continue;
    if ((record.settlement ?? "cctp") !== "filler") continue;
    if (record.status !== "running" || !record.signatures.redistribute) continue;
    const forwarded = record.steps.some(
      (entry) => entry.step === "forward" && entry.phase === "succeeded",
    );
    if (forwarded) continue;
    if (
      self.createdAt !== null &&
      !isAhead(record, self as Pick<FlowRecord, "flowId" | "createdAt">)
    ) {
      continue;
    }
    total += BigInt(record.quote.netAmount);
  }
  return total;
}

/**
 * Direct delivery: another direct flow whose transfer is signed and not yet
 * seen delivered, or `null`.
 *
 * Direct flows share one receiving account, so step 4 can only tell a
 * delivery apart by "the balance rose by the amount since the baseline". Two
 * in flight at once would each see the other's delivery. One at a time is the
 * rule that keeps that unambiguous; the wait is a few seconds.
 */
export function directFlowInFlight(records: FlowRecord[], exceptFlowId: string): string | null {
  for (const record of records) {
    if (record.flowId === exceptFlowId) continue;
    if ((record.settlement ?? "cctp") !== "filler" || record.fillerDelivery !== "direct") continue;
    if (record.status !== "running" || !record.signatures.redistribute) continue;
    const delivered = record.steps.some(
      (entry) => entry.step === "unshield" && entry.phase === "succeeded",
    );
    if (!delivered) return record.flowId;
  }
  return null;
}

function isAhead(
  record: Pick<FlowRecord, "flowId" | "createdAt">,
  self: Pick<FlowRecord, "flowId" | "createdAt">,
): boolean {
  if (record.createdAt !== self.createdAt) return record.createdAt < self.createdAt;
  return record.flowId < self.flowId;
}

// ---------------------------------------------------------------------------
// Solana side
// ---------------------------------------------------------------------------

/** The slice of `Connection` the delivery wait needs. */
export interface DeliveryRpc {
  getTokenAccountBalance(address: PublicKey): Promise<{ value: { amount: string } }>;
}

/**
 * Wait until the fresh wallet holds `amount` on the base layer.
 *
 * MagicBlock's validator delivers asynchronously — 5 slots after the user's
 * transaction in the devnet measurement, longer when the private transfer asks
 * for a delay. The ATA does not exist until the delivery creates it, and the
 * RPC throws for a missing account, so a throw here means "not yet", not
 * "failed".
 */
export async function waitForDelivery(options: {
  rpc: DeliveryRpc;
  owner: PublicKey;
  network: Network;
  amount: bigint;
  timeoutMs: number;
  intervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /**
   * Direct delivery: the owner's balance before the transfer. The wait is for
   * `baseline + amount`, because the filler's account already holds USDC.
   */
  baseline?: bigint;
  /** For the error message. Defaults to "The fresh wallet". */
  who?: string;
}): Promise<bigint> {
  const { rpc, owner, network, timeoutMs } = options;
  const baseline = options.baseline ?? 0n;
  const amount = options.amount + baseline;
  const who = options.who ?? "The fresh wallet";
  const intervalMs = options.intervalMs ?? 3000;
  const sleep = options.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const ata = associatedTokenAddress(owner, new PublicKey(USDC_MINT[network]));

  let last = 0n;
  for (let waited = 0; waited <= timeoutMs; waited += intervalMs) {
    try {
      last = BigInt((await rpc.getTokenAccountBalance(ata)).value.amount);
      if (last >= amount) return last;
    } catch {
      // Not created yet. Keep waiting.
    }
    await sleep(intervalMs);
  }

  throw new StepError(
    `${who} holds ${baseUnitsToUsdc(last)} USDC after ${Math.round(timeoutMs / 1000)}s` +
      (baseline > 0n ? ` (${baseUnitsToUsdc(baseline)} USDC before the transfer)` : "") +
      `; the private transfer was for ${baseUnitsToUsdc(options.amount)} USDC.`,
    "unshield",
    {
      recoverable: true,
      hint:
        "MagicBlock's delivery is asynchronous. If the private transfer landed, the USDC " +
        "will arrive: POST /v1/flows/:flowId/resume waits again. If it never landed, the " +
        "USDC is still in the user's wallet.",
    },
  );
}

/**
 * SETTLE: the fresh wallet pays the filler on Solana.
 *
 * Signers: the sponsor (fee payer, and payer of the filler's token account the
 * first time) and the fresh wallet (token authority). The fresh wallet is never
 * the fee payer — the assertion is ADR-0004 in code.
 */
export function buildSettlementTransaction(args: {
  network: Network;
  fresh: PublicKey;
  sponsor: PublicKey;
  filler: PublicKey;
  amount: bigint;
  recentBlockhash: string;
}): Transaction {
  const { network, fresh, sponsor, filler, amount, recentBlockhash } = args;
  if (sponsor.equals(fresh)) {
    throw new StepError("The fresh wallet cannot pay for its own settlement.", "bridge");
  }
  const mint = new PublicKey(USDC_MINT[network]);
  const source = associatedTokenAddress(fresh, mint);
  const destination = associatedTokenAddress(filler, mint);

  const instructions: TransactionInstruction[] = [
    createAtaIdempotentInstruction({ payer: sponsor, owner: filler, mint, ata: destination }),
    transferCheckedInstruction({
      source,
      destination,
      mint,
      authority: fresh,
      amount,
      decimals: USDC_DECIMALS,
    }),
  ];

  const transaction = new Transaction({ feePayer: sponsor, recentBlockhash });
  transaction.add(...instructions);
  return transaction;
}

export function signSettlement(transaction: Transaction, sponsor: Keypair, fresh: Keypair): Buffer {
  transaction.sign(sponsor, fresh);
  return transaction.serialize();
}

// ---------------------------------------------------------------------------
// The user's transaction
// ---------------------------------------------------------------------------

/**
 * The transaction id of a signed transaction: its first signature, the fee
 * payer's. `null` when that slot is still empty (someone co-signs after us) or
 * the bytes do not parse — then the id is only known once it is sent.
 *
 * Read from the bytes so it can be persisted BEFORE the send: if the send
 * reaches Solana and the answer is lost, the record must already say a
 * transfer may be in flight, or the user would be offered a second one.
 */
export function transactionId(transactionBase64: string): string | null {
  const bytes = Buffer.from(transactionBase64, "base64");
  let first: Uint8Array | undefined;
  try {
    first = VersionedTransaction.deserialize(bytes).signatures[0];
  } catch {
    try {
      first = Transaction.from(bytes).signatures[0]?.signature ?? undefined;
    } catch {
      return null;
    }
  }
  if (!first || first.every((byte) => byte === 0)) return null;
  return encodeBase58(first);
}

/**
 * Every account a built transaction names, address lookup tables included.
 *
 * MagicBlock's private transfer is a v0 transaction with a lookup table, so a
 * check of the static keys alone could pass while the table names the fresh
 * wallet. `resolveLookupTable` returns a table's addresses; it is injected so
 * tests stay offline.
 */
export async function accountsNamed(
  transactionBase64: string,
  resolveLookupTable: (table: PublicKey) => Promise<PublicKey[]>,
): Promise<PublicKey[]> {
  const bytes = Buffer.from(transactionBase64, "base64");
  let message;
  try {
    message = VersionedTransaction.deserialize(bytes).message;
  } catch {
    return Transaction.from(bytes).compileMessage().accountKeys;
  }
  const named = [...message.staticAccountKeys];
  for (const lookup of message.addressTableLookups) {
    const addresses = await resolveLookupTable(lookup.accountKey);
    for (const index of [...lookup.writableIndexes, ...lookup.readonlyIndexes]) {
      const address = addresses[index];
      if (!address) {
        throw new Error(
          `Lookup table ${lookup.accountKey.toBase58()} has no entry ${index}; cannot verify.`,
        );
      }
      named.push(address);
    }
  }
  return named;
}

/**
 * The privacy property of the filler route, checked on every transaction
 * before the user is asked to sign it: the user's transaction must not name
 * the fresh wallet or its token account. Measured to hold on 2026-11-28; this
 * makes a change on MagicBlock's side a refusal instead of a silent leak.
 */
export async function assertDoesNotNameFresh(args: {
  transactionBase64: string;
  requiredSigners: string[];
  depositor: string;
  fresh: string;
  network: Network;
  resolveLookupTable: (table: PublicKey) => Promise<PublicKey[]>;
}): Promise<void> {
  const { transactionBase64, requiredSigners, depositor, fresh, network } = args;
  if (requiredSigners.length !== 1 || requiredSigners[0] !== depositor) {
    throw new StepError(
      `The private transfer asks for signatures from [${requiredSigners.join(", ")}]; only ` +
        "the depositor's was expected. Refusing to hand it to the wallet.",
      "redistribute",
    );
  }
  const freshKey = new PublicKey(fresh);
  const forbidden = [freshKey, associatedTokenAddress(freshKey, new PublicKey(USDC_MINT[network]))];
  const named = await accountsNamed(transactionBase64, args.resolveLookupTable);
  const leak = named.find((key) => forbidden.some((bad) => bad.equals(key)));
  if (leak) {
    throw new StepError(
      `The private transfer MagicBlock built names ${leak.toBase58()}, the recipient or its ` +
        "token account. Signing it would publish the link this route exists to hide. Refusing.",
      "redistribute",
    );
  }
}
