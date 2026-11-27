/**
 * The seven-step pipeline orchestrator.
 *
 *   DEPOSIT → INTENT → REDISTRIBUTE → UNSHIELD → BRIDGE → POLL → FORWARD
 *
 * Everything about sequencing, guardrails, and failure reporting lives here. The
 * client packages know how to talk to one external system each; this module
 * knows the order and the rules.
 *
 * ## Design
 *
 * The flow is a sequence of discrete, individually resumable steps. Each step
 * reports progress through `onProgress` so a CLI or UI can render it live, and
 * each failure throws a `PartialFlowError` that names exactly where the funds
 * are. That matters more than it sounds: a flow that dies after REDISTRIBUTE has USDC
 * sitting in the fresh wallet's private balance, which is completely safe but invisible
 * unless we say so.
 *
 * ## Why PREFLIGHT comes first and not last
 *
 * It is cheap, it needs no funds, and it is the only check that prevents an
 * unrecoverable loss. Running it before we move anything means a bad recipient
 * costs the user nothing instead of everything.
 */

import { Connection, type Keypair, type PublicKey } from "@solana/web3.js";
import {
  MAGICBLOCK_FEES,
  MIN_FLOW_AMOUNT,
  USDC_MINT,
  baseUnitsToUsdc,
  type Network,
  type LetheConfig,
} from "@lethe/config";
import { MagicBlockClient, type BuiltTransaction } from "@lethe/magicblock";
import { preflightRecipient, type PreflightProof } from "@lethe/hyperliquid";
import { buildBridgePlan, quoteFees, type BridgePlan } from "@lethe/cctp";
import {
  GuardrailError,
  StepError,
  PartialFlowError,
  PreflightError,
  type Step,
} from "./errors.js";
import { assertWalletBUnfunded, resolveWalletB, type WalletB } from "./wallet.js";

// ---------------------------------------------------------------------------
// Progress reporting
// ---------------------------------------------------------------------------

export type StepStatus = "started" | "succeeded" | "failed" | "skipped";

export interface ProgressEvent {
  step: Step;
  status: StepStatus;
  message: string;
  /** Transaction signature, when the step produced one. */
  signature?: string;
  /** Extra detail for a UI to render. Never contains a private key. */
  detail?: Record<string, unknown>;
}

export type ProgressHandler = (event: ProgressEvent) => void;

// ---------------------------------------------------------------------------
// Inputs and outputs
// ---------------------------------------------------------------------------

export interface FlowInput {
  config: LetheConfig;
  /** Gross amount to move, in USDC base units. */
  amount: bigint;
  /** Wallet A — the funded wallet. Loaded by the caller so core never reads a path. */
  walletA: Keypair;
  /** Destination HyperCore account. Overrides `config.hyperliquidRecipient`. */
  recipient?: string;
  /** Directory to back a generated wallet B up to. */
  freshWalletBackupDir?: string;
  onProgress?: ProgressHandler;
  /**
   * Submit a signed transaction and return its signature.
   *
   * Injected rather than constructed here so that the CLI, the web app, and the
   * spikes can each supply their own submission path (and so tests can supply a
   * fake). `sendTo` tells you whether to submit to the base layer or the rollup.
   */
  submit: (tx: BuiltTransaction, signers: Keypair[]) => Promise<string>;
  /**
   * Read an account's SOL balance, in lamports.
   *
   * Used for exactly one thing: the `assertWalletBUnfunded` gas-leak guard. The
   * default reads `config.solanaRpcUrl` through a `Connection`; it is injectable
   * so the guard can be exercised offline and so a caller that already holds a
   * `Connection` does not open a second one.
   *
   * It is NOT optional in the sense that matters — omitting it gets you the
   * real network read, never a skipped check.
   */
  getLamportBalance?: LamportBalanceReader;
}

/** Reads an account's SOL balance in lamports. See `FlowInput.getLamportBalance`. */
export type LamportBalanceReader = (pubkey: PublicKey) => Promise<bigint>;

/** Default lamport reader: a plain `getBalance` against the configured RPC. */
export function rpcLamportBalanceReader(rpcUrl: string): LamportBalanceReader {
  const connection = new Connection(rpcUrl, "confirmed");
  return async (pubkey) => BigInt(await connection.getBalance(pubkey));
}

/**
 * The gas-leak guard, wired.
 *
 * `assertWalletBUnfunded` is the fourth of the four mitigations
 * docs/02-privacy-model.md §3.1 lists for "the big one" — a public `A → fresh`
 * SOL transfer that voids every other privacy measure in the product. ADR-0004
 * calls it "the single most natural thing for a developer to do, and it
 * silently destroys the product". The other three mitigations are live; this
 * one existed, was exported, was documented in four places, and was called from
 * nowhere.
 *
 * It runs before anything moves, so a tripped guard costs the user nothing.
 *
 * ## It fails closed
 *
 * If the balance cannot be read we refuse rather than continue. The alternative
 * is a privacy guard that any RPC hiccup silently disables, which is the
 * failure mode this whole repository is shaped to avoid.
 */
export async function guardFreshWalletUnfunded(
  walletBPubkey: PublicKey,
  readBalance: LamportBalanceReader,
): Promise<void> {
  const address = walletBPubkey.toBase58();

  let lamports: bigint;
  try {
    lamports = await readBalance(walletBPubkey);
  } catch (cause) {
    throw new GuardrailError(
      `Cannot read wallet B's (${address}) SOL balance, so the gas-leak guard cannot run: ` +
        `${cause instanceof Error ? cause.message : String(cause)}`,
      "redistribute",
      {
        cause,
        hint:
          "Refusing to continue without this check. A funded wallet B means a public A→B " +
          "link and no privacy at all. Fix SOLANA_RPC_URL and run again. " +
          "See docs/adr/0004-fresh-recipient-wallet-strategy.md.",
      },
    );
  }

  assertWalletBUnfunded(lamports, address);
}

export interface FlowResult {
  network: Network;
  amount: bigint;
  walletA: string;
  walletB: string;
  freshWalletBackupPath?: string;
  recipient: string;
  preflight: PreflightProof;
  signatures: {
    deposit?: string;
    redistribute?: string;
    unshield?: string;
    bridge?: string;
    forward?: string;
  };
  bridgePlan: BridgePlan;
  /** What the user should expect to see credited on HyperCore. */
  estimatedCredited: bigint;
}

// ---------------------------------------------------------------------------
// Guardrails
// ---------------------------------------------------------------------------

/**
 * Checks that run before anything moves. All of them are cheap; all of them
 * prevent an expensive mistake.
 */
export function checkGuardrails(config: LetheConfig, amount: bigint): void {
  if (amount <= 0n) {
    throw new GuardrailError(`Amount must be positive, got ${amount}.`, "deposit");
  }

  if (amount > config.maxAmount) {
    throw new GuardrailError(
      `Amount ${baseUnitsToUsdc(amount)} USDC exceeds the configured ceiling of ` +
        `${baseUnitsToUsdc(config.maxAmount)} USDC.`,
      "deposit",
      { hint: "Raise LETHE_MAX_AMOUNT_USDC if this is deliberate." },
    );
  }

  if (config.network === "mainnet" && !config.allowMainnet) {
    throw new GuardrailError("Mainnet run requested without LETHE_ALLOW_MAINNET=true.", "deposit", {
      hint: "Read docs/04-demo-runbook.md. Mainnet runs move real money.",
    });
  }

  // Gasless mode is how wallet B operates without ever being funded by A. If it
  // is off, something has to pay B's fees, and the only acceptable answer is a
  // dedicated sponsor — never wallet A.
  if (!config.gasless && !config.feePayerKeypairPath) {
    throw new GuardrailError(
      "Gasless mode is off and no sponsor fee payer is configured. Wallet B is a fresh " +
        "keypair with no SOL, and wallet A must never fund it.",
      "redistribute",
      {
        hint:
          "Set LETHE_GASLESS=true, or provide LETHE_FEE_PAYER_KEYPAIR_PATH. " +
          "See docs/adr/0004-fresh-recipient-wallet-strategy.md.",
      },
    );
  }

  if (config.gasless && amount < MAGICBLOCK_FEES.GASLESS_MIN_AMOUNT) {
    throw new GuardrailError(
      `Gasless mode requires at least ${baseUnitsToUsdc(MAGICBLOCK_FEES.GASLESS_MIN_AMOUNT)} USDC, ` +
        `got ${baseUnitsToUsdc(amount)}.`,
      "deposit",
    );
  }

  // The fee stack across the pipeline floors out around 1.84 USDC. Below MIN_FLOW_AMOUNT
  // the transfer technically works but delivers so little that the user assumes a bug.
  // `buildBridgePlan` already refuses a transfer that would credit zero; this catches
  // the merely pointless ones earlier, with a message that explains the arithmetic.
  if (amount < MIN_FLOW_AMOUNT) {
    throw new GuardrailError(
      `${baseUnitsToUsdc(amount)} USDC is below the ${baseUnitsToUsdc(MIN_FLOW_AMOUNT)} USDC ` +
        "minimum for this flow. Fees across the four legs total roughly 1.84 USDC " +
        "(3 × 0.2 gasless relay, ~0.237 CCTP, 1.0 Hyperliquid activation for a new account), " +
        "so a smaller transfer delivers almost nothing.",
      "deposit",
      { hint: "Send at least 5 USDC, or lower MIN_FLOW_AMOUNT if you are deliberately testing." },
    );
  }
}

// ---------------------------------------------------------------------------
// The flow
// ---------------------------------------------------------------------------

export async function runFlow(input: FlowInput): Promise<FlowResult> {
  const { config, amount, walletA, onProgress = () => {}, submit } = input;
  const report = (event: ProgressEvent) => onProgress(event);

  const recipient = input.recipient ?? config.hyperliquidRecipient;
  if (!recipient) {
    throw new PreflightError(
      "No HyperCore recipient given.",
      "Set HYPERLIQUID_RECIPIENT in .env or pass --recipient.",
    );
  }

  checkGuardrails(config, amount);

  const mint = USDC_MINT[config.network];
  const client = new MagicBlockClient({ network: config.network });
  const signatures: FlowResult["signatures"] = {};

  // -------------------------------------------------------------------------
  // PREFLIGHT — before anything moves.
  // -------------------------------------------------------------------------
  report({ step: "preflight", status: "started", message: `Checking ${recipient} on HyperCore` });

  let preflight: PreflightProof;
  try {
    preflight = await preflightRecipient({ network: config.network, address: recipient });
  } catch (cause) {
    report({
      step: "preflight",
      status: "failed",
      message: cause instanceof Error ? cause.message : String(cause),
    });
    throw new PreflightError(
      cause instanceof Error ? cause.message : String(cause),
      "Nothing has been spent. Fix the recipient and run again.",
    );
  }

  report({
    step: "preflight",
    status: "succeeded",
    message: `Recipient exists on Hyperliquid ${preflight.checkedAgainst}`,
    detail: { recipientIsNew: preflight.recipientIsNew },
  });

  // -------------------------------------------------------------------------
  // Quote and plan the bridge NOW, before moving funds.
  //
  // The plan is what tells us whether the whole flow can succeed — fees, the
  // activation fee, the testnet cap. Discovering at step 5 that the amount is too
  // small to deliver anything, with USDC already sitting in wallet B, is a bad
  // afternoon. So we fail here instead.
  // -------------------------------------------------------------------------
  const walletB: WalletB = resolveWalletB({
    keypairPath: config.walletBKeypairPath,
    ...(input.freshWalletBackupDir ? { backupDir: input.freshWalletBackupDir } : {}),
  });

  if (walletB.fresh) {
    report({
      step: "redistribute",
      status: "started",
      message: `Generated fresh wallet B: ${walletB.keypair.publicKey.toBase58()}`,
      detail: { backupPath: walletB.backupPath },
    });
  }

  // -------------------------------------------------------------------------
  // The gas-leak guard, gating REDISTRIBUTE.
  //
  // It runs here rather than immediately before the hop because here nothing
  // has moved yet: a wallet B that somebody funded by hand costs the user a
  // refusal instead of a dead flow with USDC in the pool. See §3.1 of
  // docs/02-privacy-model.md and ADR-0004.
  // -------------------------------------------------------------------------
  const readBalance = input.getLamportBalance ?? rpcLamportBalanceReader(config.solanaRpcUrl);
  try {
    await guardFreshWalletUnfunded(walletB.keypair.publicKey, readBalance);
  } catch (cause) {
    report({ step: "redistribute", status: "failed", message: describe(cause) });
    throw cause;
  }

  const feeQuote = await quoteFees({ network: config.network });
  const bridgePlan = buildBridgePlan({
    network: config.network,
    amount,
    owner: walletB.keypair.publicKey,
    hyperCoreRecipient: recipient,
    destinationDex: config.destinationDex,
    feeQuote,
    preflight,
    recipientIsNew: preflight.recipientIsNew,
  });

  report({
    step: "bridge",
    status: "skipped",
    message:
      `Planned: ${baseUnitsToUsdc(amount)} USDC in, ` +
      `${baseUnitsToUsdc(bridgePlan.summary.estimatedCredited)} USDC expected on HyperCore`,
    detail: { summary: bridgePlan.summary },
  });

  const base = {
    freshWalletBackupPath: walletB.backupPath,
  };

  // -------------------------------------------------------------------------
  // STEP 1 — DEPOSIT. The user deposits into the private rollup. Public.
  // -------------------------------------------------------------------------
  report({
    step: "deposit",
    status: "started",
    message: `Depositing ${baseUnitsToUsdc(amount)} USDC`,
  });
  try {
    // No `private: true` here — the client pins it, and `DepositRequest` no
    // longer accepts it. Passing it from the call site was the hole: whatever a
    // caller passed won the spread.
    const tx = await client.buildDeposit({
      owner: walletA.publicKey.toBase58(),
      amount: Number(amount),
      mint,
      gasless: config.gasless,
    });
    signatures.deposit = await submit(tx, [walletA]);
  } catch (cause) {
    report({ step: "deposit", status: "failed", message: describe(cause) });
    // Nothing moved — A still holds everything.
    throw new StepError(`SHIELD failed: ${describe(cause)}`, "deposit", {
      cause,
      hint: "Funds are still in wallet A. Safe to retry.",
    });
  }
  report({
    step: "deposit",
    status: "succeeded",
    message: "Deposited into the private rollup",
    signature: signatures.deposit,
  });

  // -------------------------------------------------------------------------
  // STEP 3 — REDISTRIBUTE. The confidential transfer. The one that matters.
  // -------------------------------------------------------------------------
  report({ step: "redistribute", status: "started", message: "Transferring inside the enclave" });
  try {
    const tx = await client.buildPrivateTransfer({
      from: walletA.publicKey.toBase58(),
      to: walletB.keypair.publicKey.toBase58(),
      mint,
      amount: Number(amount),
      gasless: config.gasless,
    });
    signatures.redistribute = await submit(tx, [walletA]);
  } catch (cause) {
    report({ step: "redistribute", status: "failed", message: describe(cause) });
    throw new PartialFlowError(
      `HOP failed: ${describe(cause)}`,
      "redistribute",
      { location: "pool", amount, ...base },
      {
        cause,
        hint:
          "Funds are in wallet A's private balance inside the rollup. " +
          "Withdraw them back to A with `pnpm cli rescue --owner A`, or retry the hop.",
      },
    );
  }
  report({
    step: "redistribute",
    status: "succeeded",
    message: `Transferred to ${walletB.keypair.publicKey.toBase58()} — not visible on chain`,
    signature: signatures.redistribute,
  });

  // -------------------------------------------------------------------------
  // STEP 4 — UNSHIELD. Orchestrator withdraws the fresh wallet to the base layer.
  // -------------------------------------------------------------------------
  report({ step: "unshield", status: "started", message: "Withdrawing to wallet B on Solana" });
  try {
    const tx = await client.buildWithdraw({
      owner: walletB.keypair.publicKey.toBase58(),
      mint,
      amount: Number(amount),
      gasless: config.gasless,
      // With gasless, take the relay fee from the rollup balance — wallet B has
      // no SOL and must not be given any.
      feeBalance: "ephemeral",
    });
    signatures.unshield = await submit(tx, [walletB.keypair]);
  } catch (cause) {
    report({ step: "unshield", status: "failed", message: describe(cause) });
    throw new PartialFlowError(
      `UNSHIELD failed: ${describe(cause)}`,
      "unshield",
      { location: "fresh-private", amount, ...base },
      {
        cause,
        hint:
          "Funds are safe in wallet B's private balance. " +
          `Keep the wallet B keypair${walletB.backupPath ? ` (${walletB.backupPath})` : ""} and retry.`,
      },
    );
  }
  report({
    step: "unshield",
    status: "succeeded",
    message: "Wallet B now holds USDC on Solana",
    signature: signatures.unshield,
  });

  // -------------------------------------------------------------------------
  // STEP 5 — BRIDGE. The fresh wallet burns via CCTP towards the relay.
  // -------------------------------------------------------------------------
  report({ step: "bridge", status: "started", message: `Bridging to HyperCore ${recipient}` });
  try {
    // TODO(step:bridge): the plan above is fully validated — fees, hook data,
    // forwarder addressing, and every fund-safety invariant — and the CCTP
    // instruction builder exists (OQ-2). What is still missing is the sponsor
    // wiring and the transaction assembly, which live in `submitBridge` below.
    //
    // The fee payer MUST be the sponsor keypair, never walletB. Wallet B holds
    // no SOL and must never be funded by wallet A.
    // See docs/adr/0004-fresh-recipient-wallet-strategy.md.
    signatures.bridge = await submitBridge(bridgePlan, submit);
  } catch (cause) {
    report({ step: "bridge", status: "failed", message: describe(cause) });
    throw new PartialFlowError(
      `BRIDGE failed: ${describe(cause)}`,
      "bridge",
      { location: "fresh-wallet", amount, ...base },
      {
        cause,
        hint:
          "Funds are in wallet B on Solana, fully under your control. Nothing has been " +
          "burned, so no USDC is at risk. Retry once the bridge leg is implemented.",
      },
    );
  }
  report({
    step: "bridge",
    status: "succeeded",
    message: `Burned on Solana, forwarding to HyperCore ${recipient}`,
    signature: signatures.bridge,
  });

  return {
    network: config.network,
    amount,
    walletA: walletA.publicKey.toBase58(),
    walletB: walletB.keypair.publicKey.toBase58(),
    freshWalletBackupPath: walletB.backupPath,
    recipient,
    preflight,
    signatures,
    bridgePlan,
    estimatedCredited: bridgePlan.summary.estimatedCredited,
  };
}

/**
 * Build the bridge instruction, wrap it in a transaction, and submit it.
 *
 * Separate function so that the sponsor-pays-fees detail has one obvious home
 * rather than being buried in the middle of `runFlow`.
 *
 * TODO(step:bridge): the instruction builder now exists — see
 * `buildDepositForBurnWithHookInstruction` in packages/cctp/src/bridge.ts. What
 * is still missing here is the sponsor wiring:
 *
 *   const eventData = Keypair.generate();
 *   const ix = buildDepositForBurnWithHookInstruction(plan, {
 *     feePayer: sponsor.publicKey,              // from config.feePayerKeypairPath
 *     messageSentEventData: eventData.publicKey,
 *   });
 *
 * then assemble a VersionedTransaction with the SPONSOR as fee payer, sign with
 * [sponsor, walletB.keypair, eventData], and route it through `submit`. Wallet B
 * is the burn authority and nothing else; it must never be the fee payer.
 * See docs/adr/0004-fresh-recipient-wallet-strategy.md.
 */
async function submitBridge(_plan: BridgePlan, _submit: FlowInput["submit"]): Promise<string> {
  throw new StepError("Bridge submission is not implemented yet.", "bridge", {
    hint: "See the TODO in packages/core/src/flow.ts and OQ-2 in docs/03-open-questions.md.",
  });
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
