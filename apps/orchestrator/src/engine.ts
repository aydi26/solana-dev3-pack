/**
 * The flow engine — steps 4 to 7.
 *
 *   4 UNSHIELD  fresh wallet withdraws its private balance to the base layer
 *   5 BRIDGE    fresh wallet burns via CCTP, hook names the relay
 *   6 POLL      wait for HyperCore to credit the relay
 *   7 FORWARD   `usdSend` from the relay to the user's own account
 *
 * The user signed step 3, so we cannot know it happened — we have to look. The
 * gate sits immediately before the burn and reads the **base layer**: see
 * `assertFreshWalletFunded`.
 *
 * ## The two rules this file is built around
 *
 * **Persist before you act.** Every step claims itself in the store — a
 * `started` record hits the disk — *before* the external call. So "did we
 * already do this?" is answerable after a crash instead of guessed at.
 *
 * **Idempotent step execution.** `start` called twice must not bridge twice.
 * Two independent guards: an in-memory driver map, so a second HTTP call joins
 * the running flow rather than spawning a second one; and the store's
 * `claimStep`, so even a second *process* cannot re-run a step that already
 * succeeded. A step that was started and never finished comes back `in-doubt`
 * and the flow halts — because the alternative is burning the same USDC twice.
 *
 * ## What is reused
 *
 * Every step is now a call into a client package: `@lethe/magicblock` for 4,
 * `@lethe/cctp` for 5, `@lethe/hyperliquid` for 6 and 7. All of them are
 * imported **statically**. That is deliberate and it is the lesson of a real
 * bug: step 7 used to resolve `usdSend` through a dynamic `import()` behind a
 * hand-written function type, and the cast that made it compile hid a field
 * named `privateKeyHex` being handed to a parameter named `privateKey` — a
 * call that would have failed at run time, on the last step, with the user's
 * USDC already sitting in the relay. A static import makes that class of drift
 * a `pnpm typecheck` failure instead.
 *
 * Nothing is stubbed silently: a flow that reports success for a step it did
 * not perform would leave the user's money somewhere while the UI says "done".
 */

import {
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  type TransactionInstruction,
} from "@solana/web3.js";
import { USDC_MINT, baseUnitsToUsdc, type Network } from "@lethe/config";
import { MagicBlockClient } from "@lethe/magicblock";
import {
  associatedTokenAddress,
  buildBridgePlan,
  quoteFees,
  buildDepositForBurnWithHookInstruction,
} from "@lethe/cctp";
import type { BridgePlan } from "@lethe/cctp";
import {
  getAccountValue,
  preflightRecipient,
  usdSend,
  waitForCredit,
  type UsdSendOptions,
} from "@lethe/hyperliquid";
import { LetheError, StepError, type FundsLocation, type Step } from "@lethe/core";
import type { OrchestratorConfig, Settlement } from "./config.js";
import { flowConflict, flowNotFound } from "./errors.js";
import type { OrchestratorKeys, RelaySigner } from "./keys.js";
import { describe, logger } from "./log.js";
import { encodeBase58, signBuiltTransaction } from "./solana.js";
import {
  buildSettlementTransaction,
  committedToOtherFlows,
  fillerPreflight,
  waitForDelivery,
} from "./filler.js";
import {
  configuredSettlement,
  isDirectDelivery,
  settlementOf,
  stepSafety,
  type FlowRecord,
  type FlowStore,
} from "./store.js";

type AssertAssignable<T extends U, U> = T;

/**
 * What the orchestrator hands to step 7.
 *
 * Kept as a named type so the field list is readable at the call site, but it
 * is no longer a *guess* at another package's contract: the two assertions
 * below make the compiler check it against the real `usdSend`. The field is
 * `privateKey` because that is what `UsdSendOptions` calls it — it was
 * `privateKeyHex` here for a while and nothing caught it.
 */
export interface UsdSendRequest {
  network: Network;
  /** secp256k1 private key of the relay that holds the funds, hex. */
  privateKey: string;
  /** The user's HyperCore account. */
  destination: string;
  /** Amount in USDC base units. */
  amount: bigint;
}

export type UsdSendFn = (request: UsdSendRequest) => Promise<{ status: string }>;

/** Compile-time proof that what we build is something `usdSend` accepts. */
export type UsdSendRequestIsAcceptedByHyperliquid = AssertAssignable<
  UsdSendRequest,
  UsdSendOptions
>;

/** Compile-time proof that the real `usdSend` still satisfies our contract. */
export type UsdSendFnIsSatisfiedByHyperliquid = AssertAssignable<typeof usdSend, UsdSendFn>;

/**
 * The slice of `@solana/web3.js`'s `Connection` the engine uses.
 *
 * Narrow for the same reason `FaucetRpc` is: a unit test fakes four methods
 * instead of a hundred, and the assertion below is a compile-time proof that a
 * real `Connection` still fits. This is the only base-layer client on the
 * money path — steps 1–4 all go through MagicBlock.
 */
export interface EngineRpc {
  getLatestBlockhash(): Promise<{ blockhash: string; lastValidBlockHeight: number }>;
  getTokenAccountBalance(address: PublicKey): Promise<{ value: { amount: string } }>;
  sendRawTransaction(raw: Buffer): Promise<string>;
  confirmTransaction(strategy: {
    signature: string;
    blockhash: string;
    lastValidBlockHeight: number;
  }): Promise<{ value: { err: unknown } }>;
}

/** Compile-time assertion: a real `Connection` is an `EngineRpc`. */
export type EngineRpcIsSatisfiedByConnection = AssertAssignable<Connection, EngineRpc>;

export interface EngineDeps {
  config: OrchestratorConfig;
  keys: OrchestratorKeys;
  store: FlowStore;
  /**
   * Base-layer RPC. Defaults to a `Connection` on `config.solanaRpcUrl`;
   * injected by tests, which must stay offline (CONTEXT.md, Conventions).
   */
  rpc?: EngineRpc;
}

export interface StartResult {
  flowId: string;
  /** The step the engine is driving towards. */
  step: Step;
  /** False when this call joined a flow that was already running. */
  started: boolean;
}

export class FlowEngine {
  private readonly drivers = new Map<string, Promise<void>>();
  private connection: EngineRpc | null = null;

  constructor(private readonly deps: EngineDeps) {}

  /**
   * Kick off steps 4–7. Idempotent.
   *
   * Returns immediately — the pipeline takes a minute or two and the UI polls
   * `GET /v1/flows/:flowId`. A second call while the first is running joins it
   * rather than starting a parallel driver.
   */
  start(flowId: string): StartResult {
    const record = this.deps.store.get(flowId);
    if (!record) throw flowNotFound(flowId);

    if (record.status === "done") {
      return { flowId, step: record.step, started: false };
    }
    if (record.status === "failed") {
      throw flowConflict(
        `Flow ${flowId} failed at ${record.step}: ${record.error ?? "unknown reason"}. ` +
          "It will not be restarted automatically — the funds are at " +
          `"${record.fundsLocation}" and a step that may have already submitted must not ` +
          "be replayed blind.",
        record.step,
      );
    }
    if (this.drivers.has(flowId)) {
      // Report the step being driven towards, not the one momentarily in hand,
      // so two calls a second apart give the same answer.
      return { flowId, step: this.nextStep(record), started: false };
    }
    this.assertDrivable(record);

    const next = this.nextStep(record);
    const driver = this.drive(flowId).finally(() => this.drivers.delete(flowId));
    this.drivers.set(flowId, driver);
    // The driver owns its own failures; it records them in the store. An
    // unhandled rejection here would take the whole process down.
    driver.catch(() => undefined);

    return { flowId, step: next, started: true };
  }

  /**
   * Resume everything that was mid-flight when the process stopped.
   *
   * Called once at boot. This is the other half of "persist before you act" —
   * persistence with no resume is just a log file.
   */
  async resumeAll(): Promise<void> {
    const pending = this.deps.store.list().filter((record) => record.status === "running");
    if (pending.length === 0) return;

    logger.info(`Resuming ${pending.length} flow(s) left running by a previous process.`);

    for (const record of pending) {
      // Flows that never got past the intent are waiting on the *user* to sign
      // the redistribute. Resuming them would drive steps 4–7 against an empty
      // wallet; leave them to be started by the client. Except a filler flow
      // whose transfer is already on record: the process may have died between
      // persisting the signature and answering the submit, and step 4 — a wait —
      // is safe to run whether or not the transfer landed.
      if (record.step === "intent" && !fundsAreMoving(record, this.deps.store)) continue;
      // Another route's flow: leave it running for an orchestrator that runs
      // that route, rather than failing a flow nothing is wrong with.
      if (settlementOf(record) !== configuredSettlement(this.deps.config)) {
        logger.warn(
          `Not resuming ${record.flowId}: it runs on the ${settlementOf(record)} route. ` +
            `Restart with LETHE_SETTLEMENT=${settlementOf(record)} to drive it.`,
        );
        continue;
      }

      try {
        this.start(record.flowId);
      } catch (cause) {
        const reason = describe(cause);
        logger.flowError(record.flowId, record.step, `Cannot resume: ${reason}`);
        await this.deps.store.failStep(record.flowId, record.step, reason);
      }
    }
  }

  /**
   * Re-drive a FAILED flow from the step it failed at — only when that step is
   * a read that is safe to repeat.
   *
   * Exists for the failures that are waiting on something outside the flow:
   * the filler topped up, MagicBlock's delivery arriving late, Circle's
   * attestation outliving the poll window. A step that submits something
   * (`once`) is never reopened here: "it failed" may mean "it may have moved",
   * and that needs a human with an explorer, not an endpoint.
   */
  async resume(flowId: string): Promise<StartResult> {
    // A driver that just failed the flow is only removed once its promise
    // settles. Wait for it, so a resume right after a failure sees the failure
    // rather than a phantom run.
    await this.drivers.get(flowId)?.catch(() => undefined);
    const record = this.deps.store.get(flowId);
    if (!record) throw flowNotFound(flowId);
    if (record.status !== "failed") return this.start(flowId);

    const route = settlementOf(record);
    const driven = ["unshield", "bridge", "poll", "forward"].includes(record.step);
    if (!driven || stepSafety(record.step, route) !== "repeatable") {
      throw flowConflict(
        `Flow ${flowId} failed at ${record.step}, which submits a transaction. It may have ` +
          "landed, so it is not retried automatically — check it on an explorer first.",
        record.step,
      );
    }
    // Refuse before reopening, never after.
    this.assertDrivable(record);
    logger.flow(flowId, record.step, "Resuming a failed flow at a repeatable step.");
    // `reopen` updates the in-memory record before its first await, so a second
    // resume arriving meanwhile sees `running` and joins the driver.
    await this.deps.store.reopen(flowId);
    return this.start(flowId);
  }

  /**
   * Every reason not to drive a flow that is not `done`, `failed` or already
   * being driven. Shared by `start` and `resume`, so `resume` can refuse
   * BEFORE it reopens a failed flow — a reopened flow that `start` then
   * refuses would sit at `running` with no driver.
   */
  private assertDrivable(record: FlowRecord): void {
    const { flowId } = record;
    if (settlementOf(record) !== configuredSettlement(this.deps.config)) {
      // Driving a flow down the route it was not quoted for would settle a CCTP
      // flow to the filler, or burn a filler flow towards an address that was
      // only ever checked on testnet.
      throw flowConflict(
        `Flow ${flowId} was created on the ${settlementOf(record)} route and this ` +
          `orchestrator runs ${configuredSettlement(this.deps.config)}. Restart it with ` +
          `LETHE_SETTLEMENT=${settlementOf(record)} to drive this flow.`,
        record.step,
      );
    }

    const inDoubt = this.deps.store.inDoubtStep(flowId);
    if (inDoubt) {
      throw flowConflict(
        `Flow ${flowId} has a ${inDoubt.step} that was started at ${inDoubt.startedAt} and ` +
          "never recorded an outcome. Replaying it could move the same funds twice, so it " +
          "needs a human. Check the chain for that step before resuming.",
        inDoubt.step,
      );
    }

    if (!fundsAreMoving(record, this.deps.store) && Date.now() > Date.parse(record.expiresAt)) {
      throw flowConflict(
        `Flow ${flowId} expired at ${record.expiresAt}. Create a new intent — the fresh ` +
          "wallet for an expired flow should not be redistributed to.",
        "intent",
      );
    }
  }

  /** Which step runs next, given what already succeeded. */
  private nextStep(record: FlowRecord): Step {
    const { store } = this.deps;
    if (!store.hasSucceeded(record.flowId, "unshield")) return "unshield";
    if (!isDirectDelivery(record) && !store.hasSucceeded(record.flowId, "bridge")) return "bridge";
    if (!store.hasSucceeded(record.flowId, "poll")) return "poll";
    return "forward";
  }

  // -------------------------------------------------------------------------
  // The pipeline
  // -------------------------------------------------------------------------

  /**
   * Run the pipeline. `protected` so a test can substitute a controlled
   * implementation and assert that two `start` calls produce exactly one
   * driver — which is requirement 7 and not something to verify by reading.
   */
  protected async drive(flowId: string): Promise<void> {
    const { store } = this.deps;

    try {
      const route = settlementOf(this.requireFlow(flowId));
      if (route === "filler") {
        await this.stepAwaitDelivery(flowId);
        // Direct delivery lands on the filler itself: there is nothing to settle.
        if (!isDirectDelivery(this.requireFlow(flowId))) await this.stepSettle(flowId);
        await this.stepCheckInventory(flowId);
      } else {
        await this.stepUnshield(flowId);
        await this.stepBridge(flowId);
        await this.stepPoll(flowId);
      }
      await this.stepForward(flowId);

      const record = store.get(flowId);
      logger.flow(flowId, "forward", "Flow complete.", {
        credited: record ? baseUnitsToUsdc(BigInt(record.quote.estimatedCredited)) : undefined,
      });
    } catch (cause) {
      const step = cause instanceof LetheError ? cause.step : (store.get(flowId)?.step ?? "intent");
      const reason = describe(cause);
      logger.flowError(flowId, step, reason);
      const record = store.get(flowId);
      await store.failStep(
        flowId,
        step,
        reason,
        fundsLocationFor(step, record ? settlementOf(record) : "cctp"),
      );
    }
  }

  /**
   * The gate before the burn: does the fresh wallet really hold the USDC?
   *
   * Replaces a rollup-side private-balance read. That read needed the
   * challenge → sign → login handshake (**OQ-1**). It answered 422 on
   * 2026-11-27 because our client omitted `challenge`, and works since — but it
   * would still put the only auth-gated calls in the pipeline on the critical
   * path of every transfer. Nothing else in steps 1–7 needs a bearer token.
   *
   * Reading the base layer is better evidence anyway, not just cheaper:
   *
   *   - It is the **same account the burn debits**, derived with the same
   *     `associatedTokenAddress` that `buildDepositForBurnWithHookInstruction`
   *     uses. A rollup number can be right while the withdraw is still settling.
   *   - It therefore catches a failed or partial UNSHIELD as well as a missing
   *     REDISTRIBUTE, which is what the old check was really after.
   *
   * Called from inside `stepBridge`, after the claim, so there is no path to
   * `depositForBurnWithHook` that skips it and so a resume that re-enters at
   * POLL does not re-read a wallet the burn has already emptied.
   *
   * `protected` for the same reason `drive` is: a test reaches it without a
   * MagicBlock server in the way.
   */
  protected async assertFreshWalletFunded(
    flowId: string,
    record: FlowRecord,
    fresh: Keypair,
  ): Promise<void> {
    const mint = new PublicKey(USDC_MINT[record.network]);
    const ata = associatedTokenAddress(fresh.publicKey, mint);
    const amount = BigInt(record.amount);

    const filler = settlementOf(record) === "filler";
    const untouched = filler ? "Nothing has been settled." : "Nothing has been burned.";
    logger.flow(
      flowId,
      "bridge",
      `Checking the fresh wallet's base-layer USDC before ${filler ? "settling" : "burning"}.`,
    );

    let balance: bigint;
    try {
      const { value } = await this.rpc().getTokenAccountBalance(ata);
      balance = BigInt(value.amount);
    } catch (cause) {
      // An ATA that was never created makes the RPC *throw*, not return zero.
      // That is exactly what "the withdraw never landed" looks like from here,
      // so it must not be swallowed into a generic bridge failure.
      throw new StepError(
        `Could not read the fresh wallet's USDC token account ${ata.toBase58()} on the ` +
          `Solana base layer: ${describe(cause)}`,
        "bridge",
        {
          cause,
          recoverable: true,
          hint:
            `${untouched} A missing token account means step 4 ` +
            `${filler ? "" : "(UNSHIELD) "}did not deliver` +
            (filler
              ? ". "
              : ", usually because step 3 was never signed — submit the confidential " +
                "transfer to the fresh wallet and start the flow again. ") +
            "Otherwise check that SOLANA_RPC_URL points at the same cluster as LETHE_NETWORK.",
        },
      );
    }

    if (balance < amount) {
      throw new StepError(
        `The fresh wallet holds ${baseUnitsToUsdc(balance)} USDC on the base layer but the ` +
          `intent was for ${baseUnitsToUsdc(amount)} USDC. Refusing to ` +
          `${filler ? "settle" : "burn"} a short balance.`,
        "bridge",
        {
          recoverable: true,
          hint: filler
            ? `${untouched} Whatever arrived is still in the fresh wallet, which needs an ` +
              "operator: this flow does not resume on its own."
            : "Nothing has been burned and whatever did arrive is still in the fresh wallet. " +
              "If step 3 (the confidential transfer to the fresh wallet) was never signed, " +
              "submit it and start the flow again; if it was, step 4 (UNSHIELD) is still " +
              "settling, so retry in a moment.",
        },
      );
    }

    logger.flow(flowId, "bridge", "Fresh wallet is funded on the base layer.", {
      balance: balance.toString(),
    });
  }

  /** Step 4 — UNSHIELD. Gasless, so the fresh wallet never needs SOL. */
  private async stepUnshield(flowId: string): Promise<void> {
    const { store, config } = this.deps;
    const record = this.requireFlow(flowId);

    const claim = await this.claimOrSkip(flowId, "unshield");
    if (!claim) return;

    const fresh = await this.deps.keys.freshWallet(flowId);
    const client = this.magicblock();
    const amount = BigInt(record.amount);

    logger.flow(
      flowId,
      "unshield",
      `Withdrawing ${baseUnitsToUsdc(amount)} USDC to the base layer.`,
    );

    const built = await client.buildWithdraw({
      owner: fresh.publicKey.toBase58(),
      mint: USDC_MINT[record.network],
      amount: Number(amount),
      gasless: config.gasless,
      // With gasless, the relay fee comes out of the rollup balance. The fresh
      // wallet has no SOL and must not be given any.
      feeBalance: "ephemeral",
    });

    const signed = signBuiltTransaction(built, [fresh], {
      step: "unshield",
      mustNotPayFees: fresh.publicKey.toBase58(),
    });
    const { signature } = await client.sendTransaction(signed, built.sendTo);

    await store.completeStep(flowId, "unshield", { signature, fundsLocation: "fresh-wallet" });
    logger.flow(flowId, "unshield", "Fresh wallet now holds USDC on Solana.", { signature });
  }

  /**
   * Step 5 — BRIDGE. The irreversible one.
   *
   * Order matters here and it is not arbitrary:
   *
   *   0. Check the fresh wallet's **base-layer** balance. It is the account the
   *      burn debits, and burning a short balance is not recoverable.
   *   1. PREFLIGHT the **relay**, not the destination. The relay is what goes
   *      into `hookData`, and a CCTP deposit to a HyperCore account Hyperliquid
   *      has never seen fails *silently* — no revert, no event, funds gone.
   *      `buildBridgePlan` demands the proof as a type, so there is no bypass.
   *   2. Capture and persist the relay's balance *before* burning, because step
   *      6 waits for an increase and a reused relay never starts at zero.
   *   3. Only then build and submit.
   */
  private async stepBridge(flowId: string): Promise<void> {
    const { store, keys } = this.deps;
    const record = this.requireFlow(flowId);

    const claim = await this.claimOrSkip(flowId, "bridge");
    if (!claim) return;

    // Requirement 7, a second time, at the one door that cannot be reopened.
    // `/v1/intent` already refuses mainnet without hardware-backed keys, but a
    // burn is irreversible and this check costs a comparison.
    if (record.network === "mainnet" && keys.provenance.freshWallet !== "tee-derived") {
      throw new StepError(
        "Refusing to burn real USDC: the per-flow keys are not hardware-backed, so the " +
          "depositor-to-destination mapping is readable by whoever runs this process.",
        "bridge",
        {
          recoverable: true,
          hint:
            "The funds are in the fresh wallet on Solana and nothing has been burned. " +
            "Deploy to a real Intel TDX confidential VM (LETHE_TEE_MODE=dstack).",
        },
      );
    }

    const sponsor = keys.sponsor;
    if (!sponsor) {
      throw new StepError(
        "No sponsor keypair is configured, so nothing can pay for the burn transaction. " +
          "The orchestrator is the fee payer for everything it signs; the fresh wallet " +
          "holds no SOL and the user's wallet must never fund it.",
        "bridge",
        {
          recoverable: true,
          hint: "Set LETHE_SPONSOR_KEYPAIR or LETHE_SPONSOR_KEYPAIR_PATH.",
        },
      );
    }

    const fresh = await keys.freshWallet(flowId);
    const amount = BigInt(record.amount);

    await this.assertFreshWalletFunded(flowId, record, fresh);

    const proof = await preflightRecipient({ network: record.network, address: record.relay });
    const feeQuote = await quoteFees({ network: record.network });
    const plan = buildBridgePlan({
      network: record.network,
      amount,
      owner: fresh.publicKey,
      // The RELAY, never the user's destination. The destination travels in the
      // step 7 `usdSend`, which keeps it off the Solana record entirely.
      hyperCoreRecipient: record.relay,
      destinationDex: record.destinationDex,
      feeQuote,
      preflight: proof,
      recipientIsNew: proof.recipientIsNew,
    });

    const baseline = await getAccountValue(record.relay, { network: record.network });
    await store.update(flowId, (next) => {
      next.relayBaseline = baseline.toString();
      next.quote = {
        maxFee: plan.maxFee.toString(),
        netAmount: plan.summary.netAmount.toString(),
        estimatedCredited: plan.summary.estimatedCredited.toString(),
      };
    });

    logger.flow(flowId, "bridge", `Burning ${baseUnitsToUsdc(amount)} USDC via CCTP.`, {
      maxFee: plan.maxFee,
      netAmount: plan.summary.netAmount,
    });

    // Fresh per burn: the CCTP program allocates its MessageSent account at this
    // address, so reusing one would collide with the previous burn.
    const messageSentEventData = Keypair.generate();
    const instruction = buildBridgeInstruction(
      plan,
      sponsor.publicKey,
      messageSentEventData.publicKey,
    );
    const signature = await this.submitBridge(
      instruction,
      plan,
      sponsor,
      fresh,
      messageSentEventData,
    );

    await store.completeStep(flowId, "bridge", { signature, fundsLocation: "in-flight-cctp" });
    logger.flow(flowId, "bridge", "Burned on Solana; Circle is attesting.", { signature });
  }

  /**
   * Assemble and submit the burn transaction.
   *
   * A legacy `Transaction`, not a v0 one: the burn resolves eighteen accounts
   * and needs no address lookup table, so a legacy message carries it with room
   * to spare, and `signBuiltTransaction` already speaks legacy for step 4.
   *
   * Three signers, each for a different reason:
   *
   *   - **sponsor** — fee payer and `event_rent_payer`. ADR-0004: the fresh
   *     wallet holds zero SOL and must never be funded, because one SOL
   *     transfer into it rebuilds the public A→F edge this pipeline exists to
   *     remove. The assertion below is that rule expressed in code rather than
   *     in a comment; if the shape of this function ever changes, it is what
   *     breaks.
   *   - **fresh** — the burn authority. `plan.owner` is checked against it, so
   *     a plan built for a different wallet cannot be signed by this one.
   *   - **messageSentEventData** — the CCTP program allocates its `MessageSent`
   *     account at this address, so it has to co-sign its own creation.
   *
   * `protected` so the signer set and the fee payer can be asserted offline,
   * which is the only way those invariants get checked without burning money.
   */
  protected async submitBridge(
    instruction: TransactionInstruction,
    plan: BridgePlan,
    sponsor: Keypair,
    fresh: Keypair,
    messageSentEventData: Keypair,
  ): Promise<string> {
    const transaction = new Transaction();
    transaction.feePayer = sponsor.publicKey;
    if (transaction.feePayer.equals(fresh.publicKey)) {
      throw new StepError("The fresh wallet cannot pay for its own burn.", "bridge");
    }
    if (!plan.owner.equals(fresh.publicKey)) {
      // Signing a plan built for another wallet would burn against a hook and a
      // fee quote that were never checked for this flow.
      throw new StepError(
        "The bridge plan names a different burn authority than the fresh wallet this flow " +
          "is signing with. Refusing to submit.",
        "bridge",
      );
    }
    transaction.add(instruction);

    const rpc = this.rpc();
    // Fetched last, so the window between "blockhash" and "submitted" is as
    // short as the code allows.
    const { blockhash, lastValidBlockHeight } = await rpc.getLatestBlockhash();
    transaction.recentBlockhash = blockhash;
    transaction.sign(sponsor, fresh, messageSentEventData);

    let signature: string;
    try {
      signature = await rpc.sendRawTransaction(transaction.serialize());
    } catch (cause) {
      // A rejected send never reached the ledger, so the USDC is untouched.
      // Saying so is the difference between a retry and a panic.
      throw new StepError(`The RPC refused the burn transaction: ${describe(cause)}`, "bridge", {
        cause,
        recoverable: true,
        hint:
          "Nothing was burned — the funds are still in the fresh wallet on Solana. A " +
          "blockhash-expired or insufficient-sponsor-SOL failure arrives this way; check " +
          `the sponsor's balance.${OPERATOR_ONLY}`,
      });
    }

    let confirmation: { value: { err: unknown } };
    try {
      confirmation = await rpc.confirmTransaction({ signature, blockhash, lastValidBlockHeight });
    } catch (cause) {
      // The send succeeded and only the *confirmation* is unknown, so this is
      // the one failure in the file where the money may already have moved.
      // `start` refuses to re-drive a failed flow, which is what keeps the
      // retry out of a human's hands here — do not soften that to recoverable.
      throw new StepError(
        `Lost track of burn transaction ${signature}: ${describe(cause)}`,
        "bridge",
        {
          cause,
          // `recoverable` defaults to true, and true is wrong here: the CLI
          // renders it as "try again", which is the one thing nobody should do.
          recoverable: false,
          hint:
            "It may have landed. Look the signature up on an explorer before doing anything " +
            "else: if it succeeded, the USDC is in flight and the flow needs resuming from " +
            "POLL, and replaying the burn would burn the same balance twice.",
        },
      );
    }

    if (confirmation.value.err) {
      // Confirmed as failed is the good kind of bad news: the transaction is on
      // chain, it reverted, and nothing was burned.
      throw new StepError(
        `The burn transaction ${signature} failed on chain: ${JSON.stringify(confirmation.value.err)}`,
        "bridge",
        {
          recoverable: true,
          hint:
            "No USDC was burned — a failed Solana transaction moves nothing but the fee, " +
            "which the sponsor paid. Inspect the signature on an explorer before retrying.",
        },
      );
    }

    return signature;
  }

  /** Step 6 — POLL. Read-only, so safe to repeat. */
  private async stepPoll(flowId: string): Promise<void> {
    const { store } = this.deps;
    const record = this.requireFlow(flowId);

    const claim = await this.claimOrSkip(flowId, "poll");
    if (!claim) return;

    const expected = BigInt(record.quote.netAmount);
    const baseline = BigInt(record.relayBaseline ?? "0");

    logger.flow(
      flowId,
      "poll",
      `Waiting for HyperCore to credit ${baseUnitsToUsdc(expected)} USDC.`,
    );

    const result = await waitForCredit({
      network: record.network,
      address: record.relay,
      expected,
      baseline,
      onPoll: ({ attempt, elapsedMs }) => {
        logger.flow(flowId, "poll", "Still waiting.", { attempt, elapsedMs });
      },
    });

    if (!result.credited) {
      throw new StepError(
        `HyperCore has not credited the relay after ${result.elapsedMs}ms ` +
          `(${result.attempts} polls, saw +${baseUnitsToUsdc(result.delta)} USDC of ` +
          `${baseUnitsToUsdc(expected)}). Circle may still be attesting.`,
        "poll",
        {
          recoverable: true,
          hint:
            "Not necessarily lost: the burn succeeded and the attestation can take longer " +
            "than the poll window. POST /v1/flows/:flowId/resume polls again from this step.",
        },
      );
    }

    await store.completeStep(flowId, "poll", {
      fundsLocation: "relay",
      detail: `credited +${result.delta}`,
    });
    logger.flow(flowId, "poll", "Relay credited.", { delta: result.delta });
  }

  // -------------------------------------------------------------------------
  // Filler route (LETHE_SETTLEMENT=filler) — steps 4 to 6. See filler.ts.
  // -------------------------------------------------------------------------

  /**
   * Step 4, filler route — wait for MagicBlock to deliver to the fresh wallet.
   *
   * There is nothing to withdraw: the user's private transfer was base → base,
   * so MagicBlock's own validator delivers onto the base layer. Read-only.
   */
  private async stepAwaitDelivery(flowId: string): Promise<void> {
    const { store, config } = this.deps;
    const record = this.requireFlow(flowId);

    const claim = await this.claimOrSkip(flowId, "unshield");
    if (!claim) return;

    const direct = isDirectDelivery(record);
    const amount = BigInt(record.amount);
    let owner: PublicKey;
    if (direct) {
      if (!config.fillerSolanaAddress || record.fillerBaseline === undefined) {
        // No baseline means the submit never recorded one, so a balance read
        // now could not tell this delivery from the filler's existing USDC.
        throw new StepError(
          "Direct delivery without a recorded filler baseline; cannot tell this delivery apart.",
          "unshield",
          {
            recoverable: false,
            hint: `Check the filler's account for the transfer.${OPERATOR_ONLY}`,
          },
        );
      }
      owner = new PublicKey(config.fillerSolanaAddress);
    } else {
      owner = (await this.deps.keys.freshWallet(flowId)).publicKey;
    }
    logger.flow(
      flowId,
      "unshield",
      `Waiting for the private transfer to deliver ${baseUnitsToUsdc(amount)} USDC` +
        (direct ? " to the filler." : "."),
    );

    const balance = await waitForDelivery({
      rpc: this.rpc(),
      owner,
      network: record.network,
      amount,
      timeoutMs: config.deliveryTimeoutMs,
      ...(direct ? { baseline: BigInt(record.fillerBaseline ?? "0"), who: "The filler" } : {}),
      ...(this.deliveryIntervalMs === undefined ? {} : { intervalMs: this.deliveryIntervalMs }),
    });

    await store.completeStep(flowId, "unshield", {
      fundsLocation: direct ? "filler-solana" : "fresh-wallet",
      detail: `delivered ${balance}`,
    });
    logger.flow(
      flowId,
      "unshield",
      direct
        ? "The filler received the private transfer."
        : "Fresh wallet received the private transfer.",
      { balance: balance.toString() },
    );
  }

  /** Overridden by tests so the delivery wait does not sleep for real. */
  protected deliveryIntervalMs: number | undefined = undefined;

  /**
   * Step 5, filler route — SETTLE: the fresh wallet pays the filler on Solana.
   *
   * The sponsor pays the fee and the filler's token account rent; the fresh
   * wallet only authorises the token transfer, so it still never holds SOL.
   */
  private async stepSettle(flowId: string): Promise<void> {
    const { store, keys, config } = this.deps;
    const record = this.requireFlow(flowId);

    const claim = await this.claimOrSkip(flowId, "bridge");
    if (!claim) return;

    const sponsor = keys.sponsor;
    if (!sponsor) {
      throw new StepError(
        "No sponsor keypair is configured, so nothing can pay for the settlement. The fresh " +
          "wallet holds no SOL and the user's wallet must never fund it.",
        "bridge",
        { recoverable: true, hint: "Set LETHE_SPONSOR_KEYPAIR or LETHE_SPONSOR_KEYPAIR_PATH." },
      );
    }
    if (!config.fillerSolanaAddress) {
      throw new StepError("LETHE_FILLER_SOLANA_ADDRESS is not set.", "bridge", {
        recoverable: true,
        hint: `The USDC is still in the fresh wallet. Set the address and restart.${OPERATOR_ONLY}`,
      });
    }

    const fresh = await keys.freshWallet(flowId);
    const amount = BigInt(record.amount);
    await this.assertFreshWalletFunded(flowId, record, fresh);

    logger.flow(flowId, "bridge", `Settling ${baseUnitsToUsdc(amount)} USDC to the filler.`);

    const rpc = this.rpc();
    const { blockhash, lastValidBlockHeight } = await rpc.getLatestBlockhash();
    const transaction = buildSettlementTransaction({
      network: record.network,
      fresh: fresh.publicKey,
      sponsor: sponsor.publicKey,
      filler: new PublicKey(config.fillerSolanaAddress),
      amount,
      recentBlockhash: blockhash,
    });
    transaction.sign(sponsor, fresh);

    // Persist before you act: if the send lands and its answer is lost, the
    // record already names the transaction to look up on an explorer.
    const pending = encodeBase58(transaction.signature as Uint8Array);
    await store.update(flowId, (next) => {
      next.signatures.bridge = pending;
    });

    let signature: string;
    try {
      signature = await this.sendAndConfirm(
        rpc,
        transaction.serialize(),
        { blockhash, lastValidBlockHeight },
        "settlement",
      );
    } catch (cause) {
      // Refused, or failed on chain: that transaction moved nothing, so the
      // record must not show it as step 5. Lost track (not recoverable): keep it.
      if (cause instanceof StepError && cause.recoverable) {
        await store.update(flowId, (next) => {
          delete next.signatures.bridge;
        });
      }
      throw cause;
    }

    await store.completeStep(flowId, "bridge", { signature, fundsLocation: "filler-solana" });
    logger.flow(flowId, "bridge", "Filler repaid on Solana.", { signature });
  }

  /**
   * Step 6, filler route — the filler can pay, and the destination can receive.
   * Read-only, so safe to repeat and to resume.
   *
   * The intent checked both, but the inventory is shared between flows and can
   * have been spent since, and `LETHE_FILLER_ALLOW_UNREADY` may have let either
   * through. Failing here — rather than inside the `usdSend` at step 7, which
   * is `once` — is what keeps the flow resumable: the user's USDC is with the
   * filler on Solana, and POST /v1/flows/:flowId/resume picks it up again.
   */
  private async stepCheckInventory(flowId: string): Promise<void> {
    const { store } = this.deps;
    const record = this.requireFlow(flowId);

    const claim = await this.claimOrSkip(flowId, "poll");
    if (!claim) return;

    const needed = BigInt(record.quote.netAmount);
    const check = await fillerPreflight({
      network: record.network,
      destination: record.destination,
      filler: record.relay,
      netAmount: needed,
      // Only flows ahead of this one in the queue: counting later ones too would
      // make two over-committed flows block each other forever.
      committed: committedToOtherFlows(store.list(), record),
      allowUnready: false,
    }).catch((cause: unknown) => {
      throw new StepError(describe(cause), "poll", {
        cause,
        recoverable: true,
        hint:
          "Nothing is lost: the user's USDC is with the filler on Solana. Fix the above " +
          "(top up the filler, or activate the destination on Hyperliquid), then " +
          `POST /v1/flows/${flowId}/resume.`,
      });
    });

    await store.completeStep(flowId, "poll", {
      fundsLocation: "filler-solana",
      detail: `inventory ${check.inventory}`,
    });
    logger.flow(flowId, "poll", "Filler inventory covers the fill.", {
      inventory: check.inventory.toString(),
    });
  }

  /**
   * Send a signed base-layer transaction and wait for it, with the same three
   * failure cases `submitBridge` distinguishes: refused (nothing moved), lost
   * (may have moved — never recoverable), failed on chain (nothing moved).
   */
  private async sendAndConfirm(
    rpc: EngineRpc,
    raw: Buffer,
    window: { blockhash: string; lastValidBlockHeight: number },
    what: string,
  ): Promise<string> {
    let signature: string;
    try {
      signature = await rpc.sendRawTransaction(raw);
    } catch (cause) {
      throw new StepError(`The RPC refused the ${what} transaction: ${describe(cause)}`, "bridge", {
        cause,
        recoverable: true,
        hint:
          "Nothing moved — the USDC is still in the fresh wallet. Check the sponsor's SOL." +
          OPERATOR_ONLY,
      });
    }

    let confirmation: { value: { err: unknown } };
    try {
      confirmation = await rpc.confirmTransaction({ signature, ...window });
    } catch (cause) {
      throw new StepError(
        `Lost track of ${what} transaction ${signature}: ${describe(cause)}`,
        "bridge",
        {
          cause,
          recoverable: false,
          hint: "It may have landed. Look the signature up on an explorer before doing anything else.",
        },
      );
    }
    if (confirmation.value.err) {
      throw new StepError(
        `The ${what} transaction ${signature} failed on chain: ` +
          JSON.stringify(confirmation.value.err),
        "bridge",
        { recoverable: true, hint: `Nothing moved but the sponsor's fee.${OPERATOR_ONLY}` },
      );
    }
    return signature;
  }

  /**
   * Step 7 — FORWARD. `usdSend` from the relay to the user's own account.
   *
   * This is the step that keeps the destination off the Solana record: it is a
   * HyperCore-internal transfer, so the destination appears only here and in
   * the intent. Dropping it is the documented cut line — step 5 would name the
   * destination directly in `hookData` — and the cost is one specific leak: an
   * observer learns that the destination was funded through the pool, and for
   * how much. See ADR-0008, "the relay pool, and the irony of it".
   */
  private async stepForward(flowId: string): Promise<void> {
    const { store, keys } = this.deps;
    const record = this.requireFlow(flowId);

    const claim = await this.claimOrSkip(flowId, "forward");
    if (!claim) return;

    const relay = keys.relays.find((candidate) => candidate.address === record.relay);
    assertRelaySigner(relay, record.relay);

    const amount = BigInt(record.quote.netAmount);

    logger.flow(flowId, "forward", `Forwarding ${baseUnitsToUsdc(amount)} USDC from the relay.`);

    const request: UsdSendRequest = {
      network: record.network,
      // `privateKey`, not `privateKeyHex`: the field name is `usdSend`'s, and
      // getting it wrong used to compile.
      privateKey: relay.privateKeyHex,
      destination: record.destination,
      amount,
    };
    const result = await usdSend(request);

    await store.completeStep(flowId, "forward", {
      fundsLocation: "relay",
      status: "done",
      detail: result.status,
    });
    logger.flow(flowId, "forward", "Forwarded to the user's account.", { status: result.status });
  }

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------

  private requireFlow(flowId: string): FlowRecord {
    const record = this.deps.store.get(flowId);
    if (!record) throw flowNotFound(flowId);
    return record;
  }

  /** Claim a step, or return false when it must be skipped. */
  private async claimOrSkip(flowId: string, step: Step): Promise<boolean> {
    const claim = await this.deps.store.claimStep(flowId, step);
    switch (claim.outcome) {
      case "claimed":
        return true;
      case "already-done":
        logger.flow(flowId, step, "Already done; skipping.", { signature: claim.signature });
        return false;
      case "in-progress":
        logger.flow(flowId, step, "Already in progress; skipping.");
        return false;
      case "in-doubt":
        throw new StepError(
          `${step} was started at ${claim.startedAt} and never recorded an outcome. ` +
            "Replaying it could move the same funds twice, so it needs a human.",
          step,
          { recoverable: true, hint: "Check the chain for that step, then decide." },
        );
    }
  }

  /**
   * A MagicBlock client per flow, not one shared instance.
   *
   * The client caches a bearer token, and that token belongs to one fresh
   * wallet. Sharing an instance across flows would mix them — a correctness bug
   * and, since the token identifies a wallet, a privacy one.
   */
  private magicblock(): MagicBlockClient {
    return new MagicBlockClient({
      network: this.deps.config.network,
      baseUrl: this.deps.config.magicblockPaymentsUrl,
    });
  }

  /**
   * The base-layer RPC, built once per engine and only when first needed.
   *
   * Constructing a `Connection` opens no socket, but building it lazily keeps
   * an engine that never reaches step 5 from caring whether `solanaRpcUrl` is
   * reachable — and keeps the offline tests honest, since a test that injects
   * `deps.rpc` never constructs one at all.
   */
  private rpc(): EngineRpc {
    this.connection ??= this.deps.rpc ?? new Connection(this.deps.config.solanaRpcUrl, "confirmed");
    return this.connection;
  }
}

/** Narrow the relay to one that can actually sign, or refuse. */
function assertRelaySigner(
  relay: RelaySigner | undefined,
  address: string,
): asserts relay is RelaySigner & { privateKeyHex: string } {
  if (!relay) {
    throw new StepError(
      `Relay ${address} is no longer in the configured pool, so step 7 cannot sign for it. ` +
        "The USDC is credited to that relay and is not lost.",
      "forward",
      { recoverable: true, hint: "Add the address back to LETHE_RELAY_POOL and retry." },
    );
  }
  if (!relay.privateKeyHex) {
    throw new StepError(
      `No signing key is configured for relay ${address}. The USDC is credited to it and ` +
        "is not lost, but only its key can move it.",
      "forward",
      {
        recoverable: true,
        hint:
          "Supply LETHE_RELAY_EVM_KEY_SEALED, index-aligned with LETHE_RELAY_POOL. Under " +
          "ADR-0009 this is a sealed secret, never a derived key — see OQ-7.",
      },
    );
  }
}

/**
 * Build the CCTP burn instruction.
 *
 * Two accounts come from here rather than from the plan, and both matter:
 *
 * - **`feePayer` is the sponsor, never `plan.owner`.** The fresh wallet holds
 *   zero SOL and the user's wallet must never fund it — one SOL transfer
 *   rebuilds the public edge the whole pipeline exists to remove. Solana lets a
 *   different account pay for a transaction another account authorises, which is
 *   the lever. See docs/adr/0004-fresh-recipient-wallet-strategy.md.
 * - **`messageSentEventData` is a throwaway keypair, fresh per burn.** The CCTP
 *   program allocates its `MessageSent` event account at that address, so it
 *   must be a signer and must not collide with a previous burn. The sponsor pays
 *   its rent.
 */
function buildBridgeInstruction(
  plan: BridgePlan,
  feePayer: PublicKey,
  messageSentEventData: PublicKey,
): TransactionInstruction {
  try {
    return buildDepositForBurnWithHookInstruction(plan, {
      feePayer,
      messageSentEventData,
    });
  } catch (cause) {
    // Not "unimplemented" — the builder landed. A throw here is a real failure
    // in it, and saying otherwise would send the next reader to OQ-2 for a day.
    throw new StepError(`Could not build the CCTP burn instruction: ${describe(cause)}`, "bridge", {
      cause,
      recoverable: true,
      hint:
        "Funds are in the fresh wallet on Solana, fully reachable, and nothing has been " +
        "burned. This is a bug in buildDepositForBurnWithHookInstruction or a plan it " +
        "rejects, not a missing feature — read the cause before retrying.",
    });
  }
}

/**
 * Has the user's money started moving? Then an expired intent is no reason to
 * stop: the TTL guards the moment before anything is signed, not a delivery
 * that arrives late. CCTP: the withdraw has landed. Filler: the user's private
 * transfer is on record — it is the only transaction the user signs.
 */
function fundsAreMoving(record: FlowRecord, store: FlowStore): boolean {
  if (store.hasSucceeded(record.flowId, "unshield")) return true;
  return settlementOf(record) === "filler" && Boolean(record.signatures.redistribute);
}

/** Appended to every hint for a failure at a step `resume` will not reopen. */
const OPERATOR_ONLY =
  " A step that submits a transaction is never retried, by `start` or by `resume`: this " +
  "needs manual intervention — check the explorer, then finish or refund by hand.";

/** Where the money sits when a given step fails. */
function fundsLocationFor(step: Step, settlement: Settlement): FundsLocation | undefined {
  if (settlement === "filler") {
    switch (step) {
      // Delivery not seen: MagicBlock's vault holds it, or — if the user's
      // transfer never landed — wallet A still does. The signature says which.
      case "unshield":
        return "magicblock-vault";
      case "bridge":
        return "fresh-wallet";
      // Settled: the filler holds the user's USDC on Solana and owes the fill.
      case "poll":
      case "forward":
        return "filler-solana";
      default:
        return undefined;
    }
  }
  switch (step) {
    // No step of the pipeline fails as `redistribute` any more — the base-layer
    // gate reports as `bridge`. Kept because a record written by an older
    // process can still be sitting on disk at that step when it is resumed.
    case "redistribute":
      return "pool";
    case "unshield":
      return "fresh-private";
    case "bridge":
      return "fresh-wallet";
    case "poll":
      return "in-flight-cctp";
    case "forward":
      return "relay";
    default:
      return undefined;
  }
}
