/**
 * Steps 1 and 3 — the two transactions the **user** signs, proxied.
 *
 *   POST /v1/flows/:flowId/transactions   build them, hand them back unsigned
 *   POST /v1/flows/:flowId/submit         submit them, DEPOSIT first
 *
 * ## Why the browser does not call MagicBlock directly
 *
 * Two reasons, and neither is convenience. The CORS policy on
 * `payments.magicblock.app` is unverified, and a CORS failure discovered on
 * demo day is unrecoverable — there is no flag to flip in a deployed bundle.
 * And keeping the endpoint server-side means the shipped bundle contains no
 * third-party base URL at all, so a reader of the JavaScript learns nothing
 * about which API the private hop runs on.
 *
 * The orchestrator was already the only process that knows `cluster`, `mint`
 * and the per-flow amounts, so proxying adds one hop and no new knowledge: the
 * two transactions are built from the flow record, which this service wrote
 * itself at step 2.
 *
 * ## What this module must never do
 *
 * **It never signs either transaction.** Both are authorised by wallet A, the
 * user's funded wallet, and the orchestrator does not hold it — see
 * `config.ts`, "Why this does not call loadConfig". The flow here is
 * build → return → user signs in the browser → submit.
 *
 * It also never merges them. Step 1 and step 3 are two transactions on chain
 * because a single transaction carrying both legs would publish the A→F edge
 * and destroy the only privacy property the product has (ADR-0008). One wallet
 * popup is achieved in the browser with `signAllTransactions`, not here.
 */

import { Connection, PublicKey } from "@solana/web3.js";
import { MAGICBLOCK_FEES, USDC_MINT, baseUnitsToUsdc } from "@lethe/config";
import type { BalanceLocation, BuiltTransaction } from "@lethe/magicblock";
import { MagicBlockClient, MagicBlockError } from "@lethe/magicblock";
import { LetheError } from "@lethe/core";
import type { OrchestratorConfig } from "./config.js";
import { ApiError, flowConflict, flowNotFound, invalidRequest } from "./errors.js";
import { describe, logger } from "./log.js";
import {
  configuredSettlement,
  isDirectDelivery,
  settlementOf,
  type FlowRecord,
  type FlowStore,
} from "./store.js";
import { assertDoesNotNameFresh, directFlowInFlight, transactionId } from "./filler.js";
import { directBusy } from "./intent.js";
import { associatedTokenAddress } from "./faucet.js";

/** The two steps the user signs. Deliberately not a `Step` — only these two. */
export type UserStep = "deposit" | "redistribute";

/** Everything the browser needs to sign and nothing it does not. */
export interface UserTransaction {
  step: UserStep;
  /** `legacy` or `v0` — which deserialiser the browser must use. */
  version: BuiltTransaction["version"];
  transactionBase64: string;
  /** Base layer or rollup. Passed through so the client can label the step. */
  sendTo: BalanceLocation;
  /** Addresses whose signatures are required. Expect exactly wallet A. */
  requiredSigners: string[];
  /** Base units as a decimal string, so JSON never rounds it. */
  amount: string;
  /**
   * The blockhash this transaction is pinned to, when MagicBlock reports one.
   *
   * Surfaced because the REDISTRIBUTE is signed *before* the DEPOSIT lands, so
   * it is the one transaction in this system whose blockhash can expire while
   * it waits. See `isBlockhashExpiry` below.
   */
  recentBlockhash?: string;
  lastValidBlockHeight?: number;
}

export interface UserTransactionsResponse {
  flowId: string;
  /** The fresh wallet step 3 transfers to. Already known from `/v1/intent`. */
  freshWallet: string;
  /** Echoed so a client can assert it asked about the wallet it has connected. */
  depositor: string;
  /**
   * What still needs signing, in execution order.
   *
   * Usually two entries. One entry — the REDISTRIBUTE alone — when the DEPOSIT
   * has already been submitted, which is exactly the blockhash-expiry retry
   * path: asking for a second DEPOSIT signature there would deposit twice.
   */
  transactions: UserTransaction[];
}

export interface SubmitResponse {
  flowId: string;
  /** Signature of the step 1 DEPOSIT, whether submitted now or earlier. */
  deposit: string;
  /** Signature of the step 3 REDISTRIBUTE. */
  redistribute: string;
  /** False when the DEPOSIT was already on chain from an earlier attempt. */
  depositSubmittedNow: boolean;
}

/**
 * The subset of `MagicBlockClient` these two routes use.
 *
 * Narrowed to three methods so a test can supply a fake without a network, and
 * so it is visible at a glance that this module cannot read a private balance
 * (which needs the bearer token whose handshake is still OQ-1) or build a
 * withdraw (step 4, the engine's job).
 */
export interface MagicBlockUserClient {
  buildDeposit(request: {
    owner: string;
    amount: number;
    mint: string;
    gasless?: boolean;
  }): Promise<BuiltTransaction>;
  buildPrivateTransfer(request: {
    from: string;
    to: string;
    amount: number;
    mint: string;
    gasless?: boolean;
    fromBalance?: BalanceLocation;
    toBalance?: BalanceLocation;
    minDelayMs?: string;
    maxDelayMs?: string;
  }): Promise<BuiltTransaction>;
  sendTransaction(
    transactionBase64: string,
    sendTo: BalanceLocation,
  ): Promise<{ signature: string }>;
}

/**
 * Where each user-signed step is routed. The browser posts back only the
 * signed bytes, so the router destination is fixed per step rather than read
 * from the build. Both values were observed on the live API on 2026-11-28: a
 * gasless DEPOSIT builds with `sendTo: "base"`, a private TRANSFER with
 * `sendTo: "ephemeral"`.
 */
const SEND_TO: Record<UserStep, BalanceLocation> = {
  deposit: "base",
  redistribute: "ephemeral",
};

/**
 * The transaction is on chain and it failed. Distinct from "still unconfirmed",
 * because a failed transaction moved nothing and may safely be signed again,
 * while an unconfirmed one may yet land and must not be.
 */
export class TransactionFailedOnChain extends Error {
  override readonly name = "TransactionFailedOnChain";
}

/** Wait for the DEPOSIT to be on chain. Injected so tests stay offline. */
export type ConfirmDeposit = (signature: string) => Promise<void>;

export interface UserTransactionDeps {
  config: OrchestratorConfig;
  store: FlowStore;
  /** Overridden in tests. Defaults to a per-call `MagicBlockClient`. */
  client?: MagicBlockUserClient;
  /** Overridden in tests. Defaults to polling `config.solanaRpcUrl`. */
  confirmDeposit?: ConfirmDeposit;
  /**
   * Filler route: an address lookup table's addresses, so the privacy check
   * sees every account the user's transaction names. Overridden in tests.
   */
  resolveLookupTable?: (table: PublicKey) => Promise<PublicKey[]>;
  /**
   * Filler route: the depositor's USDC (base units) and SOL (lamports) on the
   * base layer, read before the transfer is built. Overridden in tests.
   */
  readDepositorFunds?: (owner: PublicKey) => Promise<{ usdc: bigint; lamports: number }>;
  /** Direct delivery: the filler's USDC balance on Solana. Overridden in tests. */
  readFillerUsdc?: (owner: PublicKey) => Promise<bigint>;
}

// ---------------------------------------------------------------------------
// Amounts
// ---------------------------------------------------------------------------

/**
 * How many gasless relay charges one flow pays: DEPOSIT, REDISTRIBUTE,
 * UNSHIELD. The same three counted in CONTEXT.md "Known traps" and in
 * `apps/web/src/lib/fees.ts`; an app may not import another app, so the
 * derivation is repeated and the constant it derives from is not.
 */
export const GASLESS_LEGS = 3n;

export interface StepAmounts {
  /** What step 1 moves from wallet A into the rollup. */
  deposit: bigint;
  /** What step 3 moves from A's private balance to the fresh wallet. */
  redistribute: bigint;
}

/**
 * Work out what each user-signed transaction has to move.
 *
 * `record.amount` is **the amount the orchestrator withdraws at step 4 and
 * burns at step 5** — `engine.ts` passes it straight to `buildWithdraw` and
 * `buildBridgePlan`, and `verifyRedistribute` refuses to continue unless the
 * fresh wallet's private balance has reached it. So the two legs in front of
 * the bridge have to arrive *over*-funded by exactly the relay fees they will
 * be charged, or step 4 comes up 0.2 USDC short with the user's money already
 * inside the rollup.
 *
 * The model: each gasless leg is charged one flat `GASLESS_RELAY_FEE` out of
 * the rollup balance. DEPOSIT therefore funds all three charges, REDISTRIBUTE
 * passes on the two that are still owed, and step 4 spends the last one via
 * `feeBalance: "ephemeral"` (which is why the fresh wallet never needs SOL —
 * CONTEXT.md rule 4).
 *
 * **UNVERIFIED**: whether MagicBlock deducts a gasless transfer's charge from
 * the transferred amount or from the sender's residual balance is not
 * established by a spike — the fee itself is documented, the deduction side is
 * not. If it is the other way round, the fresh wallet ends up 0.2 USDC heavier
 * or lighter than planned; lighter means step 4 fails *recoverably*, with the
 * funds still in the fresh wallet's private balance and nothing burned.
 */
export function planStepAmounts(options: { amount: bigint; gasless: boolean }): StepAmounts {
  const { amount, gasless } = options;
  if (!gasless) return { deposit: amount, redistribute: amount };

  const fee = MAGICBLOCK_FEES.GASLESS_RELAY_FEE;
  return {
    deposit: amount + fee * GASLESS_LEGS,
    // One charge has been taken by the DEPOSIT already; two remain.
    redistribute: amount + fee * (GASLESS_LEGS - 1n),
  };
}

// ---------------------------------------------------------------------------
// Request bodies
// ---------------------------------------------------------------------------

const BASE58_PUBKEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export interface TransactionsRequest {
  /** Wallet A, base58. The depositor, and the only signer of both. */
  depositor: string;
}

/**
 * Parse `POST /v1/flows/:flowId/transactions`.
 *
 * The curve check is the one that earns its place: an off-curve address is a
 * program-derived account that nobody can sign for, so building a deposit for
 * it produces a transaction that can never be submitted — and the user would
 * find that out at the wallet popup rather than here.
 */
export function parseTransactionsBody(body: unknown): TransactionsRequest {
  if (typeof body !== "object" || body === null) {
    throw invalidRequest("Expected a JSON object with { depositor }.");
  }
  const depositor = (body as Record<string, unknown>).depositor;
  if (typeof depositor !== "string" || !BASE58_PUBKEY.test(depositor.trim())) {
    throw invalidRequest(
      "`depositor` must be the base58 Solana pubkey of the wallet that will sign both " +
        "transactions — the wallet the user has connected.",
    );
  }

  const trimmed = depositor.trim();
  let key: PublicKey;
  try {
    key = new PublicKey(trimmed);
  } catch (cause) {
    throw invalidRequest(`\`depositor\` is not a Solana pubkey: ${describe(cause)}`);
  }
  if (key.equals(PublicKey.default) || !PublicKey.isOnCurve(key.toBytes())) {
    throw invalidRequest(
      "`depositor` is not an address anyone can sign for (off-curve or the zero address). " +
        "Both of these transactions need wallet A's signature.",
    );
  }

  return { depositor: trimmed };
}

export interface SubmitRequest {
  /** The signed step 1, base64. Absent only on the retry path. */
  deposit?: string;
  /** The signed step 3, base64. Always required. */
  redistribute: string;
}

/** A base64 transaction, loose enough to accept both padded and unpadded. */
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

export function parseSubmitBody(body: unknown): SubmitRequest {
  if (typeof body !== "object" || body === null) {
    throw invalidRequest("Expected a JSON object with { deposit, redistribute }.");
  }
  const candidate = body as Record<string, unknown>;

  const redistribute = requireBase64(candidate.redistribute, "redistribute");
  if (candidate.deposit === undefined || candidate.deposit === null) {
    // Legal only when the DEPOSIT already has a signature in the store; the
    // handler, which can see the record, is what enforces that.
    return { redistribute };
  }
  return { deposit: requireBase64(candidate.deposit, "deposit"), redistribute };
}

function requireBase64(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "" || !BASE64.test(value.trim())) {
    throw invalidRequest(
      `\`${field}\` must be the signed transaction, base64-encoded, exactly as it was ` +
        "returned by POST /v1/flows/:flowId/transactions and then signed by the wallet.",
    );
  }
  return value.trim();
}

// ---------------------------------------------------------------------------
// Build
// ---------------------------------------------------------------------------

export async function buildUserTransactions(
  flowId: string,
  body: unknown,
  deps: UserTransactionDeps,
): Promise<UserTransactionsResponse> {
  const { depositor } = parseTransactionsBody(body);
  const record = requireSignableFlow(flowId, deps);
  const client = deps.client ?? magicblock(deps.config);

  if (settlementOf(record) === "filler") {
    return buildFillerTransaction(record, depositor, client, deps);
  }

  const amounts = planStepAmounts({
    amount: BigInt(record.amount),
    gasless: deps.config.gasless,
  });
  const mint = USDC_MINT[record.network];
  const transactions: UserTransaction[] = [];

  // The DEPOSIT is skipped once it has a signature. Returning it anyway would
  // invite a second deposit on the retry path below, and a double deposit is
  // the user's money, not ours.
  if (!record.signatures.deposit) {
    const deposit = await client.buildDeposit({
      owner: depositor,
      amount: Number(amounts.deposit),
      mint,
      gasless: deps.config.gasless,
    });
    transactions.push(toUserTransaction("deposit", deposit, amounts.deposit));
  }

  const redistribute = await client.buildPrivateTransfer({
    from: depositor,
    to: record.freshWallet,
    amount: Number(amounts.redistribute),
    mint,
    gasless: deps.config.gasless,
  });
  transactions.push(toUserTransaction("redistribute", redistribute, amounts.redistribute));

  logger.flow(flowId, "intent", "Built the transactions the user has to sign.", {
    steps: transactions.map((transaction) => transaction.step).join(", "),
    deposit: baseUnitsToUsdc(amounts.deposit),
    redistribute: baseUnitsToUsdc(amounts.redistribute),
  });

  return {
    flowId,
    freshWallet: record.freshWallet,
    depositor,
    transactions,
  };
}

/**
 * Filler route: ONE transaction, A → F, MagicBlock private transfer base → base.
 *
 * Labelled `redistribute` because it is step 3 — the confidential A→F edge —
 * and the client already knows how to sign and submit a REDISTRIBUTE alone. It
 * does the DEPOSIT's job too (A's USDC enters MagicBlock's vault), which is why
 * there is no separate step 1 here. Measured on devnet 2026-11-28: A's
 * transaction does not list F, and the delivery transaction does not list A.
 *
 * Not gasless: a base → base transfer is a plain Solana transaction from A, and
 * A pays its own fee in SOL like any other. The fresh wallet still holds none.
 * MagicBlock adds its privacy fee on top, so F receives exactly `amount`.
 */
async function buildFillerTransaction(
  record: FlowRecord,
  depositor: string,
  client: MagicBlockUserClient,
  deps: UserTransactionDeps,
): Promise<UserTransactionsResponse> {
  const { config } = deps;
  const amount = BigInt(record.amount);
  await assertDepositorCanPay(record, depositor, deps);
  const direct = isDirectDelivery(record);
  if (direct) {
    const busy = directFlowInFlight(deps.store.list(), record.flowId);
    if (busy) throw directBusy(busy);
  }
  const recipient = recipientOf(record, config);
  const built = await client.buildPrivateTransfer({
    from: depositor,
    to: recipient,
    amount: Number(amount),
    mint: USDC_MINT[record.network],
    fromBalance: "base",
    toBalance: "base",
    ...(config.privateMaxDelayMs > 0
      ? { minDelayMs: "0", maxDelayMs: String(config.privateMaxDelayMs) }
      : {}),
  });
  if (built.sendTo !== "base") {
    // A base → base transfer that MagicBlock routes into the rollup is not the
    // transaction this route was measured with. Refuse rather than guess.
    throw new ApiError(
      502,
      "internal_error",
      `MagicBlock built the private transfer for "${built.sendTo}", expected "base".`,
      "redistribute",
      { recoverable: true },
    );
  }

  try {
    await assertDoesNotNameFresh({
      transactionBase64: built.transactionBase64,
      requiredSigners: built.requiredSigners,
      depositor,
      // Direct delivery: the filler is the recipient, and must not be named either.
      fresh: recipient,
      network: record.network,
      resolveLookupTable: deps.resolveLookupTable ?? lookupTablesOn(config.solanaRpcUrl),
    });
  } catch (cause) {
    throw new ApiError(502, "internal_error", describe(cause), "redistribute", {
      cause,
      recoverable: true,
      hint: "Nothing has been signed. This is a refusal on our side, not a wallet problem.",
    });
  }

  logger.flow(record.flowId, "intent", "Built the private transfer the user has to sign.", {
    amount: baseUnitsToUsdc(amount),
    route: "filler",
  });

  return {
    flowId: record.flowId,
    freshWallet: record.freshWallet,
    depositor,
    transactions: [toUserTransaction("redistribute", built, amount)],
  };
}

function toUserTransaction(
  step: UserStep,
  built: BuiltTransaction,
  amount: bigint,
): UserTransaction {
  return {
    step,
    version: built.version,
    transactionBase64: built.transactionBase64,
    sendTo: built.sendTo,
    requiredSigners: built.requiredSigners,
    amount: amount.toString(),
    ...(built.recentBlockhash ? { recentBlockhash: built.recentBlockhash } : {}),
    ...(built.lastValidBlockHeight === undefined
      ? {}
      : { lastValidBlockHeight: built.lastValidBlockHeight }),
  };
}

// ---------------------------------------------------------------------------
// Submit
// ---------------------------------------------------------------------------

/**
 * Submit the two signed transactions, DEPOSIT first.
 *
 * The order is not a preference. The REDISTRIBUTE moves A's *private rollup
 * balance*, which does not exist until the DEPOSIT has landed — submitted early
 * it fails with an insufficient-balance error that reads, to anyone watching, as
 * "the product is broken". So we wait for the deposit to confirm on the base
 * layer before the transfer goes anywhere.
 *
 * Both signatures are written into the flow record as they are obtained, which
 * is the same "persist before you act" rule the engine runs on: if the
 * REDISTRIBUTE fails, the next attempt must know the DEPOSIT already happened.
 */
export async function submitUserTransactions(
  flowId: string,
  body: unknown,
  deps: UserTransactionDeps,
): Promise<SubmitResponse> {
  const request = parseSubmitBody(body);
  const record = requireSignableFlow(flowId, deps);
  const { store } = deps;
  const client = deps.client ?? magicblock(deps.config);
  const confirm = deps.confirmDeposit ?? confirmOnBaseLayer(deps.config.solanaRpcUrl);

  if (settlementOf(record) === "filler") {
    return submitFillerTransaction(flowId, request, {
      client,
      confirm,
      store,
      config: deps.config,
      ...(deps.readFillerUsdc ? { readFillerUsdc: deps.readFillerUsdc } : {}),
    });
  }

  const alreadyDeposited = record.signatures.deposit;
  if (alreadyDeposited && request.deposit) {
    throw flowConflict(
      `Flow ${flowId} already deposited at step 1 (${alreadyDeposited}). Refusing a second ` +
        "DEPOSIT — that would move the user's USDC into the rollup twice. Request the " +
        "transactions again: the response will contain the REDISTRIBUTE alone.",
      "deposit",
    );
  }
  if (!alreadyDeposited && !request.deposit) {
    throw invalidRequest(
      `Flow ${flowId} has no step 1 signature yet, so \`deposit\` is required. A ` +
        "REDISTRIBUTE on its own would move a private balance that does not exist.",
      "deposit",
    );
  }

  let depositSignature = alreadyDeposited;
  if (request.deposit) {
    const signature = await send(client, request.deposit, "deposit", flowId);
    // Written before the confirmation wait, not after: if the wait times out,
    // the next attempt has to know this deposit happened. Same rule as the
    // engine's — persist before you act.
    await store.update(flowId, (next) => {
      next.signatures.deposit = signature;
    });
    logger.flow(flowId, "deposit", "DEPOSIT submitted; waiting for it to land.", { signature });
    await confirmOrExplain(confirm, signature, flowId);
    depositSignature = signature;
  }

  const redistributeSignature = await send(client, request.redistribute, "redistribute", flowId);
  await store.update(flowId, (next) => {
    next.signatures.redistribute = redistributeSignature;
  });

  logger.flow(flowId, "redistribute", "REDISTRIBUTE submitted. Steps 1 and 3 are done.", {
    signature: redistributeSignature,
  });

  if (!depositSignature) {
    // Unreachable: the guards above refuse a body without `deposit` unless the
    // record already carried the signature. Stated rather than cast, so a
    // future edit to those guards fails here instead of returning `undefined`
    // as a deposit signature.
    throw new ApiError(
      500,
      "internal_error",
      `Flow ${flowId} submitted a REDISTRIBUTE with no DEPOSIT signature on record.`,
      "deposit",
    );
  }

  return {
    flowId,
    deposit: depositSignature,
    redistribute: redistributeSignature,
    depositSubmittedNow: request.deposit !== undefined,
  };
}

/**
 * Filler route: submit the single A → F private transfer.
 *
 * It is a base-layer transaction, so it is confirmed like the DEPOSIT is, and
 * recorded as both step 1 and step 3 — it is both. A `deposit` field means a
 * client built for the two-transaction route; refuse it rather than send it.
 */
async function submitFillerTransaction(
  flowId: string,
  request: SubmitRequest,
  deps: {
    client: MagicBlockUserClient;
    confirm: ConfirmDeposit;
    store: FlowStore;
    config: OrchestratorConfig;
    readFillerUsdc?: (owner: PublicKey) => Promise<bigint>;
  },
): Promise<SubmitResponse> {
  if (request.deposit) {
    throw invalidRequest(
      "This orchestrator runs the filler route: one private transfer, no separate DEPOSIT. " +
        "Submit `redistribute` alone, as returned by POST /v1/flows/:flowId/transactions.",
      "deposit",
    );
  }

  // Persist before you act. The id is in the signed bytes, so the record says
  // "a transfer may be in flight" before the bytes leave this process — a send
  // that reaches Solana and loses its answer must not leave the flow signable.
  const pending = transactionId(request.redistribute);
  const clear = () =>
    deps.store.update(flowId, (next) => {
      delete next.signatures.deposit;
      delete next.signatures.redistribute;
      next.fundsLocation = "wallet-a";
    });

  // Direct delivery: the baseline step 4 measures the delivery against, read
  // and persisted BEFORE the transfer can land — afterwards it would already
  // include it. And never two direct flows in flight (`directFlowInFlight`).
  const record = deps.store.get(flowId);
  const reserve = async () => {
    let baseline: bigint | null = null;
    if (record && isDirectDelivery(record)) {
      if (!pending) {
        throw new ApiError(
          400,
          "invalid_request",
          "The signed transfer carries no signature. Nothing was sent.",
          "redistribute",
        );
      }
      const busy = directFlowInFlight(deps.store.list(), flowId);
      if (busy) throw directBusy(busy);
      const filler = new PublicKey(recipientOf(record, deps.config));
      try {
        baseline = await (
          deps.readFillerUsdc ?? usdcBalanceOn(deps.config.solanaRpcUrl, record.network)
        )(filler);
      } catch (cause) {
        throw new ApiError(
          502,
          "internal_error",
          `Could not read the filler's USDC balance on Solana: ${describe(cause)}. Nothing ` +
            "was sent; submit again.",
          "redistribute",
          { cause, recoverable: true },
        );
      }
    }

    if (pending || baseline !== null) {
      await deps.store.update(flowId, (next) => {
        if (baseline !== null) next.fillerBaseline = baseline.toString();
        if (pending) {
          next.signatures.deposit = pending;
          next.signatures.redistribute = pending;
          next.fundsLocation = "magicblock-vault";
        }
      });
    }
  };
  // Check, baseline and persist under one gate: two direct submits arriving
  // together would otherwise both pass the in-flight check before either
  // recorded its signature, and each could take the other's delivery.
  if (record && isDirectDelivery(record)) await underDirectGate(reserve);
  else await reserve();

  let signature: string;
  try {
    signature = await send(deps.client, request.redistribute, "redistribute", flowId, "base");
  } catch (cause) {
    if (isBlockhashRefusal(cause)) {
      await clear();
      throw new ApiError(
        409,
        "blockhash_expired",
        `The private transfer expired before it could be sent: ${describe(cause)}`,
        "redistribute",
        {
          cause,
          recoverable: true,
          hint: "Nothing moved — the USDC is still in your wallet. Sign a fresh transfer.",
        },
      );
    }
    if (!pending || wasRefusedOutright(cause)) {
      // MagicBlock answered 4xx: it validated and rejected, nothing went out.
      if (pending) await clear();
      throw cause;
    }
    // A timeout, a 5xx, a dropped connection: it may have gone out. Never
    // offer a second signature for that; the engine's delivery wait decides.
    logger.warn(
      `[filler] ${flowId}: the send of ${pending} failed ambiguously (${describe(cause)}). ` +
        "Keeping the signature and handing over to the engine.",
    );
    signature = pending;
  }

  await deps.store.update(flowId, (next) => {
    next.signatures.deposit = signature;
    next.signatures.redistribute = signature;
    next.fundsLocation = "magicblock-vault";
  });
  logger.flow(flowId, "redistribute", "Private transfer submitted; waiting for it to land.", {
    signature,
  });

  try {
    await deps.confirm(signature);
  } catch (cause) {
    if (cause instanceof TransactionFailedOnChain) {
      // On chain and failed: nothing moved, so the flow is signable again.
      await clear();
      throw new ApiError(
        502,
        "internal_error",
        `The private transfer ${signature} failed on chain: ${describe(cause)}`,
        "redistribute",
        {
          cause,
          recoverable: true,
          hint: "Nothing moved — the USDC is still in your wallet. Sign the transfer again.",
        },
      );
    }
    // Unconfirmed is not failed: it may still land, so it is never re-signed.
    // The engine's delivery wait is the authoritative check, so hand over.
    logger.warn(
      `[filler] ${flowId}: ${signature} not confirmed yet (${describe(cause)}). Handing over ` +
        "to the engine, whose delivery wait decides.",
    );
  }

  return { flowId, deposit: signature, redistribute: signature, depositSubmittedNow: true };
}

/**
 * Submit one transaction and translate a failure into something actionable.
 *
 * ## The blockhash case, and why it gets its own code
 *
 * The REDISTRIBUTE is signed *before* the DEPOSIT is submitted — that is the
 * whole point of the single wallet popup — so it sits unsent while the deposit
 * confirms. Solana blockhashes are valid for about 150 slots, roughly a minute,
 * and a slow deposit can outlive that. The transfer then fails for a reason
 * that has nothing to do with the user, their balance or their money, and the
 * only fix is one more signature over a freshly built transaction.
 *
 * A client cannot be asked to pattern-match prose for that, so it is surfaced
 * as `blockhash_expired` and nothing else uses that code. The money is
 * untouched: the USDC is in wallet A's private rollup balance and the retry
 * costs a signature.
 */
async function send(
  client: MagicBlockUserClient,
  transactionBase64: string,
  step: UserStep,
  flowId: string,
  sendTo: BalanceLocation = SEND_TO[step],
): Promise<string> {
  try {
    const { signature } = await client.sendTransaction(transactionBase64, sendTo);
    return signature;
  } catch (cause) {
    const reason = describe(cause);
    if (step === "redistribute" && isBlockhashExpiry(reason)) {
      throw new ApiError(
        409,
        "blockhash_expired",
        `The step 3 REDISTRIBUTE expired before it could be submitted: ${reason}`,
        "redistribute",
        {
          cause,
          recoverable: true,
          hint:
            "Nothing is lost — the USDC is in the depositor's private rollup balance and the " +
            "DEPOSIT is on chain. Ask POST /v1/flows/" +
            flowId +
            "/transactions for a fresh REDISTRIBUTE, have the wallet sign that one, and " +
            "submit it alone.",
        },
      );
    }
    throw new ApiError(
      502,
      "internal_error",
      `MagicBlock refused the step ${step === "deposit" ? "1 DEPOSIT" : "3 REDISTRIBUTE"}: ` +
        reason,
      step,
      { cause, recoverable: true },
    );
  }
}

/** `send` already classified this as a stale blockhash. Nothing was broadcast. */
function isBlockhashRefusal(cause: unknown): boolean {
  return cause instanceof ApiError && cause.code === "blockhash_expired";
}

/**
 * Statuses that mean MagicBlock rejected the request without forwarding it:
 * malformed, unauthorised, unknown route, too large, failed validation, rate
 * limited. Not 408 or 409: a timeout or a conflict can be answered after the
 * transaction went out, and an ambiguous send must never be offered again.
 */
const REFUSED_BEFORE_BROADCAST = new Set([400, 401, 403, 404, 413, 422, 429]);

/**
 * MagicBlock rejected the send before broadcasting it. Anything else — a
 * timeout, a 5xx, a 408/409, a network error — is ambiguous.
 */
function wasRefusedOutright(cause: unknown): boolean {
  const inner = cause instanceof LetheError ? cause.options.cause : cause;
  return (
    inner instanceof MagicBlockError &&
    inner.status !== undefined &&
    REFUSED_BEFORE_BROADCAST.has(inner.status)
  );
}

/**
 * Lamports the depositor must hold to pay its own transaction: the fee plus
 * the rent of the accounts MagicBlock's transfer creates. Measured on devnet:
 * 0.00454 SOL for a wallet that has deposited before (5 accounts, 2026-11-28),
 * 0.00955 SOL for a wallet's first deposit through Phantom (8 accounts and a
 * 0.00063 SOL priority fee, 2026-11-29). Sized for the first one, with margin.
 */
const MIN_DEPOSITOR_LAMPORTS = 12_000_000;

/**
 * Refuse to build a transfer the depositor cannot pay for.
 *
 * Not cosmetic. MagicBlock answers an underfunded transfer with a 502 at send
 * time, which is indistinguishable from a send that may have gone out — so the
 * flow keeps the signature, waits out the delivery window and fails at step 4,
 * three minutes later, for a reason that was knowable before the user signed.
 */
async function assertDepositorCanPay(
  record: FlowRecord,
  depositor: string,
  deps: UserTransactionDeps,
): Promise<void> {
  const amount = BigInt(record.amount);
  const fee = (amount * BigInt(MAGICBLOCK_FEES.PRIVACY_FEE_BPS) + 9_999n) / 10_000n;
  const needed = amount + fee;
  const read =
    deps.readDepositorFunds ?? depositorFundsOn(deps.config.solanaRpcUrl, record.network);

  let funds: { usdc: bigint; lamports: number };
  try {
    funds = await read(new PublicKey(depositor));
  } catch (cause) {
    throw new ApiError(
      502,
      "internal_error",
      `Could not read ${depositor}'s balances on Solana: ${describe(cause)}. Nothing has been ` +
        "signed; try again.",
      "redistribute",
      { cause, recoverable: true },
    );
  }
  if (funds.usdc < needed) {
    throw new ApiError(
      400,
      "guardrail_failed",
      `${depositor} holds ${baseUnitsToUsdc(funds.usdc)} USDC and this transfer takes ` +
        `${baseUnitsToUsdc(needed)} (${baseUnitsToUsdc(amount)} plus MagicBlock's ` +
        `${baseUnitsToUsdc(fee)} privacy fee). Nothing has been signed.`,
      "redistribute",
      { recoverable: true, hint: "Top up the wallet, or send less." },
    );
  }
  if (funds.lamports < MIN_DEPOSITOR_LAMPORTS) {
    throw new ApiError(
      400,
      "guardrail_failed",
      `${depositor} holds ${funds.lamports / 1e9} SOL, not enough to pay its own transaction ` +
        "fee. Nothing has been signed.",
      "redistribute",
      {
        recoverable: true,
        hint: "Add 0.02 SOL to the wallet; a first transfer costs about 0.0095 SOL.",
      },
    );
  }
}

function depositorFundsOn(
  rpcUrl: string,
  network: FlowRecord["network"],
): (owner: PublicKey) => Promise<{ usdc: bigint; lamports: number }> {
  return async (owner) => {
    const connection = new Connection(rpcUrl, "confirmed");
    const ata = associatedTokenAddress(owner, new PublicKey(USDC_MINT[network]));
    const [lamports, usdc] = await Promise.all([
      connection.getBalance(owner),
      connection
        .getTokenAccountBalance(ata)
        .then(({ value }) => BigInt(value.amount))
        // No token account is a balance of zero, not an error.
        .catch((cause: unknown) => {
          if (/could not find account|Invalid param/i.test(describe(cause))) return 0n;
          throw cause;
        }),
    ]);
    return { usdc, lamports };
  };
}

/**
 * Serialises the direct-delivery reservation in this process. One orchestrator
 * process owns the flow store, so an in-process gate is the whole story.
 */
let directGate: Promise<unknown> = Promise.resolve();
function underDirectGate<T>(task: () => Promise<T>): Promise<T> {
  const run = directGate.then(task, task);
  directGate = run.catch(() => undefined);
  return run;
}

/**
 * Who MagicBlock delivers to: the fresh wallet, or — direct delivery — the
 * filler's Solana account.
 */
function recipientOf(record: FlowRecord, config: OrchestratorConfig): string {
  if (!isDirectDelivery(record)) return record.freshWallet;
  if (!config.fillerSolanaAddress) {
    throw new ApiError(500, "internal_error", "LETHE_FILLER_SOLANA_ADDRESS is not set.", "intent");
  }
  return config.fillerSolanaAddress;
}

/** An owner's USDC balance on the base layer; no token account reads as 0. */
function usdcBalanceOn(
  rpcUrl: string,
  network: FlowRecord["network"],
): (owner: PublicKey) => Promise<bigint> {
  return async (owner) => {
    const ata = associatedTokenAddress(owner, new PublicKey(USDC_MINT[network]));
    try {
      const { value } = await new Connection(rpcUrl, "confirmed").getTokenAccountBalance(ata);
      return BigInt(value.amount);
    } catch (cause) {
      if (/could not find account|Invalid param/i.test(describe(cause))) return 0n;
      throw cause;
    }
  };
}

/** Address lookup tables, read from the base layer. */
function lookupTablesOn(rpcUrl: string): (table: PublicKey) => Promise<PublicKey[]> {
  return async (table) => {
    const { value } = await new Connection(rpcUrl, "confirmed").getAddressLookupTable(table);
    if (!value) throw new Error(`Address lookup table ${table.toBase58()} not found.`);
    return value.state.addresses;
  };
}

/**
 * Does this failure mean "the blockhash went stale", rather than anything about
 * the money?
 *
 * Matched on text because the failure arrives as an RPC error string through
 * two hops (Solana → MagicBlock → us) and there is no code to switch on. All
 * three phrasings have been seen from Solana RPC; matching loosely is the safe
 * direction, since a false positive asks for one extra signature and a false
 * negative shows the user a 502 they can do nothing about.
 */
export function isBlockhashExpiry(reason: string): boolean {
  return /blockhash not found|block height exceeded|transaction has expired|blockhashnotfound/i.test(
    reason,
  );
}

async function confirmOrExplain(
  confirm: ConfirmDeposit,
  signature: string,
  flowId: string,
): Promise<void> {
  try {
    await confirm(signature);
  } catch (cause) {
    throw new ApiError(
      504,
      "deposit_unconfirmed",
      `The step 1 DEPOSIT (${signature}) did not confirm, so the step 3 REDISTRIBUTE was not ` +
        `submitted: ${describe(cause)}`,
      "deposit",
      {
        cause,
        recoverable: true,
        hint:
          "Check the signature on an explorer. If it landed, request the transactions for " +
          `flow ${flowId} again — the response will contain the REDISTRIBUTE alone — and ` +
          "submit that. The deposit is not repeated.",
      },
    );
  }
}

// ---------------------------------------------------------------------------
// Guards
// ---------------------------------------------------------------------------

/** Steps that mean the orchestrator has taken over. Past these, refuse. */
const ORCHESTRATOR_STEPS = ["unshield", "bridge", "poll", "forward"] as const;

/**
 * The flow must exist, still be waiting on the user, and not have expired.
 *
 * A refusal here is free; a refusal after the user has signed costs them a
 * recovery, which is the reasoning `intent.ts` is built around. The three cases
 * are kept apart because they send the reader somewhere different: a wrong id
 * is a client bug, a finished step 3 is a double-submit, and an expiry means
 * start over.
 */
function requireSignableFlow(flowId: string, deps: UserTransactionDeps): FlowRecord {
  const record = deps.store.get(flowId);
  if (!record) throw flowNotFound(flowId);

  if (settlementOf(record) !== configuredSettlement(deps.config)) {
    throw flowConflict(
      `Flow ${flowId} was created on the ${settlementOf(record)} route and this orchestrator ` +
        `runs ${configuredSettlement(deps.config)}. Nothing has been signed; create a new intent.`,
      "intent",
    );
  }

  if (record.signatures.redistribute) {
    throw flowConflict(
      `Flow ${flowId} already has a step 3 REDISTRIBUTE (${record.signatures.redistribute}). ` +
        "Signing it twice would move the deposit to the fresh wallet twice. Poll " +
        `GET /v1/flows/${flowId} for progress instead.`,
      "redistribute",
    );
  }

  if (deps.store.hasSucceeded(flowId, "redistribute") || isOrchestratorStep(record)) {
    throw flowConflict(
      `Flow ${flowId} is at ${record.step} and the orchestrator has taken over — steps 1 and ` +
        "3 are behind it. The user has nothing left to sign.",
      record.step,
    );
  }

  if (record.status === "failed") {
    throw flowConflict(
      `Flow ${flowId} failed at ${record.step}: ${record.error ?? "unknown reason"}. It will ` +
        `not be resumed by signing — the funds are at "${record.fundsLocation}". Create a new ` +
        "intent.",
      record.step,
    );
  }
  if (record.status === "done") {
    throw flowConflict(`Flow ${flowId} is complete. There is nothing left to sign.`, record.step);
  }

  // The expiry exists so nobody redistributes into a fresh wallet the
  // orchestrator has stopped driving. Checked here rather than only in
  // `engine.start`, because by the time `start` is called the money has moved.
  if (Date.now() > Date.parse(record.expiresAt)) {
    throw flowConflict(
      `Flow ${flowId} expired at ${record.expiresAt}. Create a new intent — the fresh wallet ` +
        "for an expired flow should not be redistributed to.",
      "intent",
    );
  }

  return record;
}

function isOrchestratorStep(record: FlowRecord): boolean {
  return (ORCHESTRATOR_STEPS as readonly string[]).includes(record.step);
}

// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------

/**
 * A client per request, matching `engine.ts`.
 *
 * No bearer token is ever set on it: neither route reads a private balance, and
 * a token belongs to one wallet, so a shared instance would mix flows.
 */
function magicblock(config: OrchestratorConfig): MagicBlockClient {
  return new MagicBlockClient({
    network: config.network,
    baseUrl: config.magicblockPaymentsUrl,
  });
}

/** How long the DEPOSIT gets to land before we give the caller the choice back. */
export const DEPOSIT_CONFIRM_TIMEOUT_MS = 45_000;
const DEPOSIT_CONFIRM_INTERVAL_MS = 1_000;

/**
 * Poll the base layer until the deposit is confirmed.
 *
 * `getSignatureStatuses` rather than `confirmTransaction`: the latter wants a
 * blockhash and a last-valid height to build its expiry strategy, and what we
 * hold is a signature MagicBlock's router returned. A bounded poll is also the
 * behaviour we want on a conference network — a websocket subscription that
 * never fires looks identical to a deposit that never landed.
 */
function confirmOnBaseLayer(rpcUrl: string): ConfirmDeposit {
  return async (signature) => {
    const connection = new Connection(rpcUrl, "confirmed");
    const deadline = Date.now() + DEPOSIT_CONFIRM_TIMEOUT_MS;

    for (;;) {
      const { value } = await connection.getSignatureStatuses([signature]);
      const status = value[0];

      if (status?.err) {
        throw new TransactionFailedOnChain(
          `The transaction failed on chain: ${JSON.stringify(status.err)}`,
        );
      }
      if (
        status?.confirmationStatus === "confirmed" ||
        status?.confirmationStatus === "finalized"
      ) {
        return;
      }
      if (Date.now() >= deadline) {
        throw new Error(
          `Still unconfirmed after ${DEPOSIT_CONFIRM_TIMEOUT_MS / 1000}s on ${rpcUrl}.`,
        );
      }
      await delay(DEPOSIT_CONFIRM_INTERVAL_MS);
    }
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
