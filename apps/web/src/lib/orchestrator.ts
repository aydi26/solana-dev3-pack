/**
 * Typed client for the Lethe orchestrator's HTTP surface.
 *
 * Two things live here: the devnet faucet, and `startFlow` — steps 1 to 3,
 * which are the only ones the user takes part in. Steps 4 to 7 are the
 * orchestrator's and the browser only polls them.
 *
 * **The browser still holds no key.** It signs with the user's own wallet
 * through the adapter and never sees a secret; everything it sends is a
 * transaction the orchestrator built and the user approved.
 *
 * ## Why every MagicBlock call goes through the orchestrator
 *
 * `payments.magicblock.app` is never contacted from here. Its CORS policy is
 * unverified and a CORS failure on demo day cannot be fixed in a shipped
 * bundle; and proxying keeps any third-party base URL out of the JavaScript we
 * hand to visitors. The orchestrator builds both transactions and submits both,
 * so this module's job is: ask, sign, hand back.
 *
 * Nothing in this module logs a request or a response body. The orchestrator is
 * told the destination in the clear at INTENT (see docs/02-privacy-model.md §2)
 * and that is already the weakest link in the system — the browser must not
 * widen it by writing amounts or addresses to the console.
 */

import { Transaction, VersionedTransaction, type PublicKey } from "@solana/web3.js";
import type { Network } from "@lethe/config";
import { ORCHESTRATOR_CONFIGURED, ORCHESTRATOR_URL } from "./network.js";
import type { Settlement } from "./settlement.js";

/** Successful `POST /v1/faucet` body. All amounts are decimal strings. */
export interface FaucetSuccess {
  /** SOL sent, as a decimal string, e.g. `"0.1"`. `"0"` when the SOL leg did not run. */
  sol: string;
  /** USDC sent, as a decimal string, e.g. `"25"`. */
  usdc: string;
  /**
   * Airdrop signature, or `null` when the SOL leg did not run.
   *
   * **`null` is the common case, not the exceptional one.** The orchestrator
   * skips the airdrop for any wallet that already holds 0.05 SOL, and the
   * public devnet RPC refuses `requestAirdrop` outright (HTTP 410). So a claim
   * that delivered USDC perfectly well usually has no SOL signature, and a
   * client that insists on a string here rejects its own success. When it is
   * `null`, `solNote` says why.
   */
  solSignature: string | null;
  usdcSignature: string;
  /** USDC left in the shared treasury, as a decimal string, e.g. `"475"`. */
  remaining: string;
  /** True when this claim had to create the wallet's USDC token account. */
  ataCreated: boolean;
  /** Why the SOL leg did not run, when it did not. Prose, not a code. */
  solNote?: string;
}

/** Which treasury balance ran out, when the orchestrator says one did. */
export type FaucetEmptyReason = "usdc" | "sol";

export type FaucetResult =
  | { kind: "ok"; data: FaucetSuccess }
  /** HTTP 429 — this address already drew from the pot. */
  | { kind: "rate_limited"; retryAfterSeconds: number }
  /**
   * HTTP 503 `treasury_empty` — the shared pot ran out. Nothing the user can do.
   *
   * `remaining` is what is actually left, which is not necessarily zero: the
   * faucet also refuses when it is out of *SOL* to pay fees and rent, and in
   * that case there can be hundreds of USDC sitting there unspendable.
   */
  | { kind: "treasury_empty"; remaining: string | null; reason: FaucetEmptyReason | null }
  /** HTTP 503 `treasury_unconfigured` — the operator never set a treasury key. */
  | { kind: "treasury_unconfigured" }
  /** HTTP 503 `faucet_disabled` — this deployment is not on devnet. */
  | { kind: "faucet_disabled" }
  /** HTTP 503 `transfer_failed` — the transfer did not land. Retrying is free. */
  | { kind: "transfer_failed" }
  /** HTTP 400 — the address we sent was not a usable Solana pubkey. */
  | { kind: "invalid_address" }
  /** Anything else: a network failure, a status we did not plan for, a bad body. */
  | { kind: "error"; message: string };

interface FaucetErrorBody {
  error?: string;
  retryAfterSeconds?: number;
  remaining?: string;
  reason?: string;
}

function isFaucetSuccess(body: unknown): body is FaucetSuccess {
  if (typeof body !== "object" || body === null) return false;
  const b = body as Record<string, unknown>;
  return (
    typeof b.sol === "string" &&
    typeof b.usdc === "string" &&
    typeof b.remaining === "string" &&
    typeof b.usdcSignature === "string" &&
    typeof b.ataCreated === "boolean" &&
    (b.solSignature === null || typeof b.solSignature === "string") &&
    (b.solNote === undefined || typeof b.solNote === "string")
  );
}

function asEmptyReason(value: unknown): FaucetEmptyReason | null {
  return value === "usdc" || value === "sol" ? value : null;
}

/**
 * Ask the orchestrator's devnet faucet for SOL and USDC.
 *
 * Contract, fixed with the orchestrator author:
 *
 * ```
 * POST {ORCHESTRATOR_URL}/v1/faucet
 *   body  { "address": "<solana pubkey base58>" }
 *   200   { "sol": "0.1", "usdc": "25", "solSignature": "..." | null,
 *           "usdcSignature": "...", "remaining": "475", "ataCreated": false,
 *           "solNote"?: "skipped: already holds 0.07 SOL" }
 *   400   { "error": "invalid_address" }
 *   429   { "error": "rate_limited", "retryAfterSeconds": 3600 }
 *   503   { "error": "treasury_empty", "remaining": "500", "reason": "sol" }
 *       | { "error": "treasury_unconfigured" }
 *       | { "error": "faucet_disabled" }
 *       | { "error": "transfer_failed", "remaining": "475" }
 * ```
 *
 * The four 503s mean four different things and only one of them is "the pot is
 * empty", so they are kept apart rather than collapsed — telling someone the
 * treasury is dry when the real problem is a missing operator key sends them to
 * ask the wrong person for the wrong thing.
 *
 * Never throws. The caller renders a state, not a stack trace.
 */
export async function requestFaucet(address: string): Promise<FaucetResult> {
  // A bundle built without VITE_LETHE_ORCHESTRATOR_URL should not exist —
  // `vite.config.ts` refuses to produce one. If it does, the base URL is empty
  // and the request below would become a same-origin POST that 404s, which
  // reads as "the faucet is broken" rather than "the deploy is misconfigured".
  // Say which, so the person who sees it can tell whose problem it is.
  if (!ORCHESTRATOR_CONFIGURED) {
    return {
      kind: "error",
      message:
        "This deployment was built without an orchestrator URL, so the faucet has " +
        "nowhere to call. Set VITE_LETHE_ORCHESTRATOR_URL and redeploy.",
    };
  }

  let response: Response;
  try {
    response = await fetch(`${ORCHESTRATOR_URL}/v1/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ address }),
    });
  } catch {
    return {
      kind: "error",
      message: "Could not reach the orchestrator. Is it running?",
    };
  }

  if (response.status === 429) {
    const body = (await safeJson(response)) as FaucetErrorBody | null;
    const retry =
      typeof body?.retryAfterSeconds === "number" && Number.isFinite(body.retryAfterSeconds)
        ? body.retryAfterSeconds
        : 3600;
    return { kind: "rate_limited", retryAfterSeconds: retry };
  }

  if (response.status === 503) {
    const body = (await safeJson(response)) as FaucetErrorBody | null;
    switch (body?.error) {
      case "treasury_unconfigured":
        return { kind: "treasury_unconfigured" };
      case "faucet_disabled":
        return { kind: "faucet_disabled" };
      case "transfer_failed":
        return { kind: "transfer_failed" };
      default:
        // `treasury_empty`, and anything unrecognised — a dry pot is the
        // likeliest cause of a 503 and the message is safe to show either way.
        return {
          kind: "treasury_empty",
          remaining: typeof body?.remaining === "string" ? body.remaining : null,
          reason: asEmptyReason(body?.reason),
        };
    }
  }

  if (response.status === 400) {
    return { kind: "invalid_address" };
  }

  if (!response.ok) {
    return { kind: "error", message: `Faucet returned ${response.status}.` };
  }

  const body = await safeJson(response);
  if (!isFaucetSuccess(body)) {
    return { kind: "error", message: "Faucet returned an unexpected body." };
  }

  return { kind: "ok", data: body };
}

async function safeJson(response: Response): Promise<unknown> {
  try {
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

/** Human-readable countdown for the 429 case. */
export function formatRetryAfter(seconds: number): string {
  if (seconds < 60) return `${Math.ceil(seconds)}s`;
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round((minutes / 60) * 10) / 10;
  return `${hours}h`;
}

// ---------------------------------------------------------------------------
// Steps 1–3: the part the user signs
// ---------------------------------------------------------------------------

/**
 * Request budgets, per route, in milliseconds.
 *
 * `BROWSER_REQUEST_TIMEOUT_MS` (8s, in `http.ts`) is right for a fee quote and
 * wrong for these: INTENT runs two PREFLIGHT calls and a Circle quote
 * server-side, and SUBMIT deliberately waits for the step 1 DEPOSIT to confirm
 * on Solana before it sends step 3. Aborting that at 8s would leave a deposit
 * on chain and the browser convinced nothing happened — the single worst state
 * available to this flow.
 */
export const INTENT_TIMEOUT_MS = 25_000;
export const BUILD_TIMEOUT_MS = 20_000;
export const SUBMIT_TIMEOUT_MS = 90_000;
export const STATUS_TIMEOUT_MS = 10_000;

/** `POST /v1/intent` — step 2. The orchestrator answers with a fresh wallet. */
export interface IntentResponse {
  flowId: string;
  /** Solana pubkey the step 3 transfer is addressed to. */
  freshWallet: string;
  /** Which pre-activated relay will receive the bridge. For display. */
  relay: string;
  expiresAt: string;
  quote: { maxFee: string; estimatedCredited: string };
}

/** One unsigned transaction, as the orchestrator hands it over. */
export interface UserTransaction {
  step: "deposit" | "redistribute";
  version: "legacy" | "v0";
  transactionBase64: string;
  sendTo: "base" | "ephemeral";
  requiredSigners: string[];
  amount: string;
  recentBlockhash?: string;
  lastValidBlockHeight?: number;
}

export interface UserTransactionsResponse {
  flowId: string;
  freshWallet: string;
  depositor: string;
  transactions: UserTransaction[];
}

export interface SubmitResponse {
  flowId: string;
  deposit: string;
  redistribute: string;
  depositSubmittedNow: boolean;
}

/** `GET /v1/flows/:flowId`. The destination is deliberately absent. */
export interface FlowStatusResponse {
  flowId: string;
  step:
    | "preflight"
    | "deposit"
    | "intent"
    | "redistribute"
    | "unshield"
    | "bridge"
    | "poll"
    | "forward";
  status: "running" | "done" | "failed";
  fundsLocation: string;
  /** Step name → signature. `deposit` and `redistribute` appear as we submit. */
  signatures: Record<string, string>;
  error: string | null;
  amount: string;
  freshWallet: string;
  relay: string;
  quote: { maxFee: string; estimatedCredited: string };
  expiresAt: string;
  updatedAt: string;
}

/** The orchestrator's error body. Shared by every route. */
export interface ApiErrorBody {
  error: string;
  reason: string;
}

/** Either transaction shape MagicBlock may hand back. */
export type AnyTransaction = Transaction | VersionedTransaction;

/**
 * The slice of the wallet adapter this module uses.
 *
 * `signAllTransactions` is optional in the adapter interface and genuinely
 * absent from some wallets, so it is optional here too and the caller is told
 * which path ran. Declared as a structural type rather than importing the
 * adapter's, so this module stays testable without a React context.
 */
export interface FlowSigner {
  publicKey: PublicKey;
  signTransaction?: <T extends AnyTransaction>(transaction: T) => Promise<T>;
  signAllTransactions?: <T extends AnyTransaction>(transactions: T[]) => Promise<T[]>;
}

export interface StartFlowOptions {
  /**
   * The amount to BRIDGE, in USDC base units — not the gross the user typed.
   *
   * This is the figure steps 4 and 5 act on, so it must already have the relay
   * fees deducted; pass `breakdown.bridgeAmount`, never `breakdown.gross`.
   * Passing the gross makes the user pay the gasless relay fees a second time,
   * which is why the field is spelled out rather than left to the name.
   *
   * Never a float — CONTEXT.md conventions.
   */
  amount: bigint;
  /** The user's own HyperCore account. */
  destination: string;
  network: Network;
  wallet: FlowSigner;
  onEvent?: (event: FlowEvent) => void;
  /**
   * The route this build was compiled for. When set, the orchestrator's
   * `GET /v1/health` must report the same one before an intent is created —
   * a CCTP page talking to a filler orchestrator would show the wrong fees and
   * the wrong steps for a transfer the user then signs.
   */
  settlement?: Settlement;
  /** Filler route: whether this build expects direct delivery. Checked like `settlement`. */
  fillerDelivery?: "fresh" | "direct";
  /**
   * What the page told the user will be credited, base units. An intent that
   * quotes less is refused before anything is signed.
   */
  expectedCredited?: bigint;
  /** Injected in tests. Defaults to `globalThis.fetch`. */
  fetchImpl?: typeof fetch;
}

/**
 * What the UI needs to narrate the run.
 *
 * `one-popup` and `two-popups` are not cosmetic: a wallet without
 * `signAllTransactions` makes the user approve twice, and a UI that promised
 * one signature and asked for two looks like it is doing something it did not
 * say. The event exists so the screen can say so instead.
 */
export type FlowEvent =
  | { type: "intent"; flowId: string; freshWallet: string; relay: string }
  | { type: "built"; steps: UserTransaction["step"][] }
  | { type: "one-popup"; count: number }
  | { type: "two-popups"; reason: string }
  | { type: "submitting" }
  | { type: "submitted"; deposit: string; redistribute: string }
  | { type: "resigning"; reason: string }
  | { type: "started" };

/** Where a failed run gave up. Ordered along the sequence. */
export type FlowStage = "config" | "intent" | "build" | "sign" | "submit" | "start";

/**
 * Whether a failure at this stage can be offered a retry button.
 *
 * A retry means a **new intent**, and a new intent means a second DEPOSIT out
 * of the user's wallet. That is only safe while nothing has been submitted:
 * `config`, `intent`, `build` and `sign` all stop before the first
 * `POST /submit`. From `submit` onwards the deposit may be on chain — the
 * orchestrator's own `blockhash_expired` recovery already re-signs in place —
 * so the honest offer is a message, not a button.
 */
export function nothingWasSubmitted(stage: FlowStage): boolean {
  return stage === "config" || stage === "intent" || stage === "build" || stage === "sign";
}

export type StartFlowResult =
  | {
      kind: "ok";
      flowId: string;
      freshWallet: string;
      relay: string;
      deposit: string;
      redistribute: string;
      /** True when the wallet could not batch and the user approved twice. */
      signedSeparately: boolean;
    }
  | {
      kind: "error";
      /** Which part gave up, so the UI can say what did and did not happen. */
      stage: FlowStage;
      message: string;
      /** Present once INTENT succeeded: the flow exists and can be polled. */
      flowId?: string;
      /** The orchestrator's machine-readable code, when it sent one. */
      code?: string;
    };

/**
 * Run steps 1 to 3 from the browser, with one wallet popup.
 *
 *   1. `POST /v1/intent`                       — step 2, no funds move
 *   2. `POST /v1/flows/:id/transactions`       — both transactions, unsigned
 *   3. `signAllTransactions`                   — ONE popup covering 1 and 3
 *   4. `POST /v1/flows/:id/submit`             — deposit first, then the hop
 *   5. `POST /v1/flows/:id/start`              — hands steps 4–7 to the engine
 *
 * Note the order: INTENT is step 2 and runs *before* the deposit is signed,
 * because the step 3 transfer needs the fresh wallet's address and the whole
 * point is to sign both at once. Nothing has moved when INTENT runs, so an
 * early refusal there is free — which is exactly how `intent.ts` is built.
 *
 * The two transactions stay separate on chain. Merging them would put the A→F
 * edge in a single Solana transaction and destroy the only privacy property
 * this product has; `signAllTransactions` buys the single approval without
 * touching that (ADR-0008).
 *
 * Never throws. The caller renders a state, not a stack trace.
 */
export async function startFlow(options: StartFlowOptions): Promise<StartFlowResult> {
  const { amount, destination, network, wallet, onEvent } = options;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);

  if (!ORCHESTRATOR_CONFIGURED) {
    return {
      kind: "error",
      stage: "config",
      message:
        "This deployment was built without an orchestrator URL, so there is nowhere to send " +
        "the transfer. Set VITE_LETHE_ORCHESTRATOR_URL and redeploy.",
    };
  }

  if (options.settlement) {
    const mismatch = await settlementMismatch(
      options.settlement,
      fetchImpl,
      options.fillerDelivery,
    );
    if (mismatch) return { kind: "error", stage: "config", message: mismatch };
  }

  // --- Step 2: INTENT -----------------------------------------------------
  const intent = await post<IntentResponse>(
    "/v1/intent",
    { destination, amount: amount.toString(), network },
    INTENT_TIMEOUT_MS,
    fetchImpl,
  );
  if (!intent.ok) {
    return { kind: "error", stage: "intent", message: intent.reason, code: intent.code };
  }
  const { flowId } = intent.data;
  if (options.expectedCredited !== undefined) {
    const quoted = parseBaseUnits(intent.data.quote?.estimatedCredited);
    if (quoted === null || quoted < options.expectedCredited) {
      return {
        kind: "error",
        stage: "intent",
        flowId,
        message:
          `The orchestrator quoted ${quoted === null ? "nothing" : `${quoted} base units`} to ` +
          `credit, below the ${options.expectedCredited} this page showed you. Nothing has been ` +
          "signed. Reload the page — the page and the orchestrator disagree on the fees.",
      };
    }
  }
  onEvent?.({
    type: "intent",
    flowId,
    freshWallet: intent.data.freshWallet,
    relay: intent.data.relay,
  });

  // --- Steps 1 and 3: build, sign, submit ---------------------------------
  const signed = await signAndSubmit(flowId, wallet, { fetchImpl, onEvent });
  if (signed.kind !== "ok") return { ...signed, flowId };

  // --- Hand over to the engine -------------------------------------------
  const started = await post<{ flowId: string; step: string }>(
    `/v1/flows/${encodeURIComponent(flowId)}/start`,
    {},
    BUILD_TIMEOUT_MS,
    fetchImpl,
  );
  if (!started.ok) {
    return {
      kind: "error",
      stage: "start",
      flowId,
      code: started.code,
      message:
        (signed.deposit === signed.redistribute
          ? `Your private transfer landed (${signed.deposit.slice(0, 8)}…) `
          : `Your two signatures landed (${signed.deposit.slice(0, 8)}…, ` +
            `${signed.redistribute.slice(0, 8)}…) `) +
        `but the orchestrator would not pick the flow up: ${started.reason}`,
    };
  }
  onEvent?.({ type: "started" });

  return {
    kind: "ok",
    flowId,
    freshWallet: intent.data.freshWallet,
    relay: intent.data.relay,
    deposit: signed.deposit,
    redistribute: signed.redistribute,
    signedSeparately: signed.signedSeparately,
  };
}

/**
 * `null` when the orchestrator runs `expected`, else the sentence to show.
 * An orchestrator too old to report a route runs CCTP. One that cannot be
 * reached is left to the intent call, which says so in its own words.
 */
async function settlementMismatch(
  expected: Settlement,
  fetchImpl: typeof fetch,
  expectedDelivery?: "fresh" | "direct",
): Promise<string | null> {
  let reported: unknown;
  let reportedDelivery: unknown;
  try {
    const response = await withTimeout(
      (signal) => fetchImpl(`${ORCHESTRATOR_URL}/v1/health`, { signal }),
      INTENT_TIMEOUT_MS,
    );
    if (!response.ok) return null;
    const body = (await safeJson(response)) as {
      settlement?: unknown;
      fillerDelivery?: unknown;
    } | null;
    reported = body?.settlement ?? "cctp";
    reportedDelivery = body?.fillerDelivery ?? "fresh";
  } catch {
    return null;
  }
  if (reported === expected) {
    if (expected !== "filler" || !expectedDelivery || reportedDelivery === expectedDelivery) {
      return null;
    }
    return (
      `This page was built for ${expectedDelivery} delivery and the orchestrator delivers ` +
      `${String(reportedDelivery)}. Nothing has been signed. Rebuild the page with ` +
      `VITE_LETHE_FILLER_DIRECT=${reportedDelivery === "direct" ? "true" : "false"}.`
    );
  }
  return (
    `This page was built for the ${expected} route and the orchestrator runs ` +
    `${String(reported)}. Nothing has been signed. Rebuild the page with ` +
    `VITE_LETHE_SETTLEMENT=${String(reported)}, or restart the orchestrator with ` +
    `LETHE_SETTLEMENT=${expected}.`
  );
}

function parseBaseUnits(raw: unknown): bigint | null {
  if (typeof raw !== "string" || !/^\d+$/.test(raw)) return null;
  return BigInt(raw);
}

interface SignedAndSubmitted {
  kind: "ok";
  deposit: string;
  redistribute: string;
  signedSeparately: boolean;
}

/**
 * Build, sign and submit the two user transactions, retrying once if the step 3
 * transfer goes stale.
 *
 * ## The failure this function exists to survive
 *
 * The REDISTRIBUTE is signed before the DEPOSIT has even been submitted — that
 * is what makes one popup possible — so it sits in memory while the deposit
 * confirms on Solana. A blockhash is good for roughly a minute. On a slow
 * network the deposit outlives it, and the transfer is then rejected for a
 * reason that has nothing to do with the user or their money: the USDC is in
 * their private rollup balance and the deposit is on chain.
 *
 * The orchestrator reports that as `blockhash_expired` (and a deposit it could
 * not confirm as `deposit_unconfirmed`), both of which are fixed by asking for
 * one more signature over a freshly built transfer. So: re-fetch — the response
 * contains the REDISTRIBUTE alone, because the deposit's signature is on
 * record — sign that one, submit it alone. Once. A second expiry is not a slow
 * network, it is something else, and silently looping would ask a user to
 * approve transactions until one stuck.
 */
async function signAndSubmit(
  flowId: string,
  wallet: FlowSigner,
  context: { fetchImpl: typeof fetch; onEvent?: (event: FlowEvent) => void },
): Promise<SignedAndSubmitted | Extract<StartFlowResult, { kind: "error" }>> {
  const { fetchImpl, onEvent } = context;
  let signedSeparately = false;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const built = await post<UserTransactionsResponse>(
      `/v1/flows/${encodeURIComponent(flowId)}/transactions`,
      { depositor: wallet.publicKey.toBase58() },
      BUILD_TIMEOUT_MS,
      fetchImpl,
    );
    if (!built.ok) {
      return { kind: "error", stage: "build", message: built.reason, code: built.code };
    }

    const transactions = built.data.transactions;
    if (transactions.length === 0) {
      return {
        kind: "error",
        stage: "build",
        message: "The orchestrator returned no transactions to sign.",
      };
    }
    onEvent?.({ type: "built", steps: transactions.map((transaction) => transaction.step) });

    let signatures: Map<UserTransaction["step"], string>;
    try {
      const result = await signTransactions(transactions, wallet, onEvent);
      signatures = result.signed;
      signedSeparately = signedSeparately || result.separately;
    } catch (cause) {
      return {
        kind: "error",
        stage: "sign",
        message: describeWalletError(cause),
      };
    }

    const redistribute = signatures.get("redistribute");
    if (!redistribute) {
      return {
        kind: "error",
        stage: "sign",
        message: "The step 3 transfer was not signed, so there is nothing to submit.",
      };
    }

    onEvent?.({ type: "submitting" });
    const deposit = signatures.get("deposit");
    const submitted = await post<SubmitResponse>(
      `/v1/flows/${encodeURIComponent(flowId)}/submit`,
      deposit ? { deposit, redistribute } : { redistribute },
      SUBMIT_TIMEOUT_MS,
      fetchImpl,
    );

    if (submitted.ok) {
      onEvent?.({
        type: "submitted",
        deposit: submitted.data.deposit,
        redistribute: submitted.data.redistribute,
      });
      return {
        kind: "ok",
        deposit: submitted.data.deposit,
        redistribute: submitted.data.redistribute,
        signedSeparately,
      };
    }

    const resignable =
      submitted.code === "blockhash_expired" || submitted.code === "deposit_unconfirmed";
    if (!resignable || attempt === 1) {
      return { kind: "error", stage: "submit", message: submitted.reason, code: submitted.code };
    }

    // Round two. The deposit is not re-signed: the orchestrator now has its
    // signature, so the rebuilt response carries the transfer on its own.
    onEvent?.({ type: "resigning", reason: submitted.reason });
  }

  return {
    kind: "error",
    stage: "submit",
    message:
      "The transfer expired twice before it could be sent. Nothing moved. Something slower " +
      "than a blockhash is wrong — check the network, then try again.",
  };
}

/**
 * Deserialise, sign, re-serialise.
 *
 * One `signAllTransactions` call when the wallet has it — that is the single
 * popup, and it is the only reason the user-facing signature count is 1 rather
 * than 2. When it is absent we fall back to signing each transaction on its
 * own and report `separately: true` so the UI can explain the second prompt
 * rather than leaving the user to wonder what the first one did.
 */
async function signTransactions(
  transactions: UserTransaction[],
  wallet: FlowSigner,
  onEvent?: (event: FlowEvent) => void,
): Promise<{ signed: Map<UserTransaction["step"], string>; separately: boolean }> {
  const deserialised = transactions.map((transaction) => deserialise(transaction));

  // One transaction (the filler route): `signTransaction` is the plain,
  // universally supported call. Phantom has answered `signAllTransactions` on
  // a single devnet v0 transaction with "Unexpected error" after the user
  // approved — measured 2026-11-29 — so the batch call is kept for batches.
  const [only] = deserialised;
  if (only && deserialised.length === 1 && wallet.signTransaction) {
    onEvent?.({ type: "one-popup", count: 1 });
    try {
      return {
        signed: collect(transactions, [await wallet.signTransaction(only)]),
        separately: false,
      };
    } catch (cause) {
      if (isRefusal(cause) || !wallet.signAllTransactions) throw cause;
      // Fall through to the batch call: one more popup beats a dead end.
    }
  }

  if (wallet.signAllTransactions) {
    onEvent?.({ type: "one-popup", count: deserialised.length });
    try {
      const signed = await wallet.signAllTransactions(deserialised);
      return { signed: collect(transactions, signed), separately: false };
    } catch (cause) {
      // A wallet that fails the batch for its own reasons may still sign one
      // at a time. A refusal is a decision, and is not asked again.
      if (isRefusal(cause) || !wallet.signTransaction || deserialised.length === 1) throw cause;
    }
  }

  if (!wallet.signTransaction) {
    throw new Error(
      "This wallet exposes neither signAllTransactions nor signTransaction, so it cannot " +
        "approve the two transactions this transfer needs.",
    );
  }

  if (deserialised.length > 1) {
    onEvent?.({
      type: "two-popups",
      reason:
        "This wallet cannot approve two transactions at once, so it will ask twice — once " +
        "for the deposit and once for the confidential transfer. Approve both.",
    });
  }

  const signed: AnyTransaction[] = [];
  for (const transaction of deserialised) {
    signed.push(await wallet.signTransaction(transaction));
  }
  return { signed: collect(transactions, signed), separately: deserialised.length > 1 };
}

function collect(
  transactions: UserTransaction[],
  signed: AnyTransaction[],
): Map<UserTransaction["step"], string> {
  const out = new Map<UserTransaction["step"], string>();
  transactions.forEach((transaction, index) => {
    const signedTransaction = signed[index];
    if (!signedTransaction) return;
    out.set(transaction.step, serialise(signedTransaction));
  });
  return out;
}

/**
 * `version` decides the deserialiser, and getting it wrong is not a soft
 * failure: a v0 message read as legacy throws on an unknown instruction index.
 * MagicBlock reports which one it built, so we use that rather than sniffing.
 */
export function deserialise(transaction: UserTransaction): AnyTransaction {
  const bytes = base64ToBytes(transaction.transactionBase64);
  return transaction.version === "v0"
    ? VersionedTransaction.deserialize(bytes)
    : Transaction.from(bytes);
}

/**
 * `requireAllSignatures: false` on the legacy path.
 *
 * In gasless mode MagicBlock's relay is the fee payer and co-signs after us, so
 * at this point the transaction is legitimately missing a signature. The
 * default would throw and read as "your wallet did not sign".
 */
export function serialise(transaction: AnyTransaction): string {
  const bytes =
    transaction instanceof VersionedTransaction
      ? transaction.serialize()
      : transaction.serialize({ requireAllSignatures: false, verifySignatures: false });
  return bytesToBase64(new Uint8Array(bytes));
}

/** `atob`/`btoa` rather than `Buffer`: no polyfill, and it works in both. */
export function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/**
 * Poll the flow.
 *
 * Returns `null` for a flow the orchestrator has never heard of, which happens
 * when its store was wiped between a reload and a poll. The caller stops
 * polling rather than rendering a failure the user cannot act on.
 */
export async function fetchFlowStatus(
  flowId: string,
  options: { fetchImpl?: typeof fetch } = {},
): Promise<
  { kind: "ok"; data: FlowStatusResponse } | { kind: "gone" } | { kind: "error"; message: string }
> {
  if (!ORCHESTRATOR_CONFIGURED) {
    return { kind: "error", message: "No orchestrator URL in this build." };
  }
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);

  let response: Response;
  try {
    response = await withTimeout(
      (signal) =>
        fetchImpl(`${ORCHESTRATOR_URL}/v1/flows/${encodeURIComponent(flowId)}`, { signal }),
      STATUS_TIMEOUT_MS,
    );
  } catch {
    return { kind: "error", message: "Could not reach the orchestrator for a status update." };
  }

  if (response.status === 404) return { kind: "gone" };
  if (!response.ok) return { kind: "error", message: `Status returned ${response.status}.` };

  const body = await safeJson(response);
  if (!isFlowStatus(body)) return { kind: "error", message: "Status returned an unexpected body." };
  return { kind: "ok", data: body };
}

function isFlowStatus(body: unknown): body is FlowStatusResponse {
  if (typeof body !== "object" || body === null) return false;
  const candidate = body as Record<string, unknown>;
  return (
    typeof candidate.flowId === "string" &&
    typeof candidate.step === "string" &&
    typeof candidate.status === "string" &&
    typeof candidate.signatures === "object" &&
    candidate.signatures !== null
  );
}

// ---------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------

type PostResult<T> =
  | { ok: true; data: T }
  /** `code` is the orchestrator's `error` field — the frontend switches on it. */
  | { ok: false; status: number; code?: string; reason: string };

/**
 * POST JSON and normalise the two failure shapes into one.
 *
 * The orchestrator answers every refusal with `{ error, reason }` where
 * `reason` is the full explanatory text — see `apps/orchestrator/src/errors.ts`,
 * which argues at length that truncating those messages is actively harmful.
 * So the reason is passed through verbatim and the UI renders it.
 */
async function post<T>(
  path: string,
  body: unknown,
  timeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<PostResult<T>> {
  let response: Response;
  try {
    response = await withTimeout(
      (signal) =>
        fetchImpl(`${ORCHESTRATOR_URL}${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
          signal,
        }),
      timeoutMs,
    );
  } catch (cause) {
    return {
      ok: false,
      status: 0,
      reason:
        cause instanceof Error && cause.name === "TimeoutError"
          ? `The orchestrator did not answer in ${Math.round(timeoutMs / 1000)}s. ` +
            "It may still be working — check the flow before retrying."
          : "Could not reach the orchestrator. Is it running?",
    };
  }

  const parsed = await safeJson(response);
  if (!response.ok) {
    const error = parsed as Partial<ApiErrorBody> | null;
    return {
      ok: false,
      status: response.status,
      ...(typeof error?.error === "string" ? { code: error.error } : {}),
      reason:
        typeof error?.reason === "string"
          ? error.reason
          : `The orchestrator answered ${response.status}.`,
    };
  }
  if (parsed === null || typeof parsed !== "object") {
    return { ok: false, status: response.status, reason: "The orchestrator sent no body." };
  }
  return { ok: true, data: parsed as T };
}

/**
 * One `AbortController` per request.
 *
 * `fetchWithTimeout` in `http.ts` is the equivalent for the packages' `fetchImpl`
 * option; these routes are ours and need their own budgets, so the timeout is
 * applied here instead of being baked into an 8-second default that would abort
 * a deposit confirmation.
 */
async function withTimeout(
  run: (signal: AbortSignal) => Promise<Response>,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new DOMException(`Timed out after ${timeoutMs}ms.`, "TimeoutError")),
    timeoutMs,
  );
  try {
    return await run(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A wallet refusal is not a bug, and must not be rendered as one.
 *
 * Phantom and Solflare both reject with a message containing "reject" or
 * "denied" when the user closes the popup. That is a decision, so it is
 * reported as one.
 */
export function describeWalletError(cause: unknown): string {
  if (isRefusal(cause)) {
    return "You declined the signature, so nothing was submitted and no funds moved.";
  }
  const detail = walletErrorDetail(cause);
  // Phantom answers -32603 "Unexpected error" to any v0 transaction with an
  // address lookup table when the account is a seedless one (Google, Apple or
  // email login): its KMS signer is not sent the resolved table accounts.
  // Open upstream as phantom/docs#540, reproduced here on 2026-11-29. A
  // recovery-phrase or imported-key account in the same extension signs the
  // same transaction, and so does Solflare.
  const hint = /-32603|unexpected error/i.test(detail)
    ? " If this Phantom account was created with Google, Apple or email login, that is a " +
      "known Phantom bug with this kind of transaction: switch to an account with a recovery " +
      "phrase or an imported private key, or use Solflare. Otherwise, check the wallet is on " +
      "Solana devnet."
    : "";
  return `The wallet could not sign: ${detail}${hint}`;
}

function isRefusal(cause: unknown): boolean {
  return /reject|denied|cancell?ed|user closed/i.test(walletErrorDetail(cause));
}

/**
 * The adapter wraps the wallet's own error (`WalletSignTransactionError`
 * keeps it on `.error`), and its message alone is often "Unexpected error".
 * The inner message and code are what tell one failure from another.
 */
function walletErrorDetail(cause: unknown): string {
  // A Wallet Standard feature called directly rejects with the wallet's own
  // `{ code, message }`, which is not an Error and stringifies to nothing useful.
  if (!(cause instanceof Error) && cause && typeof cause === "object") {
    const { message, code } = cause as { message?: unknown; code?: unknown };
    if (typeof message === "string") {
      return code !== undefined ? `${message} (code ${String(code)})` : message;
    }
  }
  const outer = cause instanceof Error ? cause.message : String(cause);
  const inner = (cause as { error?: unknown } | null)?.error;
  if (!inner || typeof inner !== "object") return outer;
  const { message, code } = inner as { message?: unknown; code?: unknown };
  const parts = [
    typeof message === "string" && message !== outer ? message : null,
    code !== undefined ? `code ${String(code)}` : null,
  ].filter(Boolean);
  return parts.length > 0 ? `${outer} (${parts.join(", ")})` : outer;
}
