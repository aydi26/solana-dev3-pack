/**
 * The flow engine — steps 4 to 7.
 *
 *   4 UNSHIELD  fresh wallet withdraws its private balance to the base layer
 *   5 BRIDGE    fresh wallet burns via CCTP, hook names the relay
 *   6 POLL      wait for HyperCore to credit the relay
 *   7 FORWARD   `usdSend` from the relay to the user's own account
 *
 * Preceded by a verification of step 3: the user signed the redistribute, so we
 * check the funds actually arrived before we start spending on their behalf.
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
 * ## What is reused and what is still missing
 *
 * Steps 4 and 6 use `@lethe/magicblock` and `@lethe/hyperliquid` as they are.
 * Step 5's safety-critical half (`buildBridgePlan` — fees, hook encoding,
 * forwarder addressing, every fund-loss invariant) is also reused as is; only
 * the Anchor instruction assembly is outstanding, tracked as **OQ-2**. Step 7
 * needs an EIP-712 `usdSend` signer, tracked as **OQ-5**. Both are owned by
 * other packages, both are called here as if they exist, and both raise a typed
 * `StepNotImplementedError` naming the step until they land. Nothing is stubbed
 * silently: a flow that reports success for a step it did not perform would
 * leave the user's money somewhere while the UI says "done".
 */

import { Keypair, Transaction, type PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { USDC_MINT, baseUnitsToUsdc, type Network } from "@lethe/config";
import { MagicBlockClient } from "@lethe/magicblock";
import { buildBridgePlan, quoteFees, buildDepositForBurnWithHookInstruction } from "@lethe/cctp";
import type { BridgePlan } from "@lethe/cctp";
import { getAccountValue, preflightRecipient, waitForCredit } from "@lethe/hyperliquid";
import { LetheError, StepError, type FundsLocation, type Step } from "@lethe/core";
import type { OrchestratorConfig } from "./config.js";
import { StepNotImplementedError, flowConflict, flowNotFound } from "./errors.js";
import type { OrchestratorKeys, RelaySigner } from "./keys.js";
import { describe, logger } from "./log.js";
import { signBuiltTransaction, signMessageBase58 } from "./solana.js";
import type { FlowRecord, FlowStore } from "./store.js";

/**
 * The step 7 signer contract, as the orchestrator expects to find it on
 * `@lethe/hyperliquid`.
 *
 * Written down here rather than guessed at the call site so the package that
 * implements it has a target: a function named `usdSend` taking this request
 * and returning a status. See OQ-5 for the open questions it has to answer —
 * the EIP-712 domain per network, whether there is a fee, and how fast the
 * destination's `clearinghouseState` reflects the credit.
 */
export interface UsdSendRequest {
  network: Network;
  /** secp256k1 private key of the relay that holds the funds, hex. */
  privateKeyHex: string;
  /** The user's HyperCore account. */
  destination: string;
  /** Amount in USDC base units. */
  amount: bigint;
}

export type UsdSendFn = (request: UsdSendRequest) => Promise<{ status: string }>;

export interface EngineDeps {
  config: OrchestratorConfig;
  keys: OrchestratorKeys;
  store: FlowStore;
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

    const inDoubt = this.deps.store.inDoubtStep(flowId);
    if (inDoubt) {
      throw flowConflict(
        `Flow ${flowId} has a ${inDoubt.step} that was started at ${inDoubt.startedAt} and ` +
          "never recorded an outcome. Replaying it could move the same funds twice, so it " +
          "needs a human. Check the chain for that step before resuming.",
        inDoubt.step,
      );
    }

    if (
      !this.deps.store.hasSucceeded(flowId, "unshield") &&
      Date.now() > Date.parse(record.expiresAt)
    ) {
      throw flowConflict(
        `Flow ${flowId} expired at ${record.expiresAt}. Create a new intent — the fresh ` +
          "wallet for an expired flow should not be redistributed to.",
        "intent",
      );
    }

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
      // wallet; leave them to be started by the client.
      if (record.step === "intent") continue;

      try {
        this.start(record.flowId);
      } catch (cause) {
        const reason = describe(cause);
        logger.flowError(record.flowId, record.step, `Cannot resume: ${reason}`);
        await this.deps.store.failStep(record.flowId, record.step, reason);
      }
    }
  }

  /** Which step runs next, given what already succeeded. */
  private nextStep(record: FlowRecord): Step {
    const { store } = this.deps;
    if (!store.hasSucceeded(record.flowId, "unshield")) return "unshield";
    if (!store.hasSucceeded(record.flowId, "bridge")) return "bridge";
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
      await this.verifyRedistribute(flowId);
      await this.stepUnshield(flowId);
      await this.stepBridge(flowId);
      await this.stepPoll(flowId);
      await this.stepForward(flowId);

      const record = store.get(flowId);
      logger.flow(flowId, "forward", "Flow complete.", {
        credited: record ? baseUnitsToUsdc(BigInt(record.quote.estimatedCredited)) : undefined,
      });
    } catch (cause) {
      const step = cause instanceof LetheError ? cause.step : (store.get(flowId)?.step ?? "intent");
      const reason = describe(cause);
      logger.flowError(flowId, step, reason);
      await store.failStep(flowId, step, reason, fundsLocationFor(step));
    }
  }

  /**
   * Step 3 verification: did the redistribute actually arrive?
   *
   * The user signs this one, so we cannot know it happened — we have to look.
   * Spending the orchestrator's SOL and the flow's fee budget on a wallet that
   * holds nothing is the avoidable version of a bad afternoon.
   *
   * A private-balance read needs a bearer token, obtained with the
   * challenge → sign → login handshake. **What exactly gets signed is OQ-1**
   * and unresolved; a 401 here means we guessed the encoding wrong, not that the
   * balance is zero, and the error says so rather than reporting "funds did not
   * arrive".
   */
  private async verifyRedistribute(flowId: string): Promise<void> {
    const { store } = this.deps;
    const record = this.requireFlow(flowId);

    const claim = await store.claimStep(flowId, "redistribute");
    if (claim.outcome !== "claimed") return;

    const fresh = await this.deps.keys.freshWallet(flowId);
    const client = this.magicblock();
    const mint = USDC_MINT[record.network];
    const amount = BigInt(record.amount);

    logger.flow(flowId, "redistribute", "Checking the fresh wallet's private balance.");

    let balance: bigint;
    try {
      await client.authenticate(fresh.publicKey.toBase58(), (challenge) =>
        signMessageBase58(fresh, challenge),
      );
      const result = await client.getPrivateBalance(fresh.publicKey.toBase58(), mint);
      balance = BigInt(result.amount);
    } catch (cause) {
      throw new StepError(
        `Could not read the fresh wallet's private balance: ${describe(cause)}`,
        "redistribute",
        {
          cause,
          recoverable: true,
          hint:
            "A 401 or 422 from /v1/spl/login means the handshake signed the wrong thing — " +
            "that is OQ-1 and still unresolved (observed: 422 Unprocessable Entity against " +
            "the live API on 2026-11-27, signing the challenge as UTF-8 bytes). The funds, " +
            "if they arrived, are safe in the fresh wallet's private balance; retry once " +
            "the handshake is settled.",
        },
      );
    }

    if (balance < amount) {
      throw new StepError(
        `The fresh wallet holds ${baseUnitsToUsdc(balance)} USDC but the intent was for ` +
          `${baseUnitsToUsdc(amount)} USDC. The redistribute has not arrived.`,
        "redistribute",
        {
          recoverable: true,
          hint: "Submit step 3 (the confidential transfer to the fresh wallet), then start again.",
        },
      );
    }

    await store.completeStep(flowId, "redistribute", {
      fundsLocation: "fresh-private",
      detail: `private balance ${balance}`,
    });
    logger.flow(flowId, "redistribute", "Funds are in the fresh wallet's private balance.");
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
    const { signature } = await client.sendTransaction(signed);

    await store.completeStep(flowId, "unshield", { signature, fundsLocation: "fresh-wallet" });
    logger.flow(flowId, "unshield", "Fresh wallet now holds USDC on Solana.", { signature });
  }

  /**
   * Step 5 — BRIDGE. The irreversible one.
   *
   * Order matters here and it is not arbitrary:
   *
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
   * TODO(step:bridge): the sponsor must be the fee payer and the fresh wallet
   * the burn authority — a different account paying is exactly the trick that
   * lets a zero-SOL wallet transact (ADR-0004). Submission needs an RPC client
   * against `config.solanaRpcUrl`; `buildDepositForBurnWithHookInstruction` has
   * to land first (OQ-2) for any of this to be testable, so it is deliberately
   * left as the single remaining gap rather than written blind.
   */
  private async submitBridge(
    _instruction: TransactionInstruction,
    _plan: BridgePlan,
    sponsor: Keypair,
    fresh: Keypair,
    // Unused until submitBridge actually submits, but it MUST co-sign: the CCTP
    // program allocates the MessageSent account at this address.
    _messageSentEventData: Keypair,
  ): Promise<string> {
    // Built so the fee-payer invariant is expressed in code rather than in a
    // comment: if this ever changes shape, the assertion is what breaks.
    const transaction = new Transaction();
    transaction.feePayer = sponsor.publicKey;
    if (transaction.feePayer.equals(fresh.publicKey)) {
      throw new StepError("The fresh wallet cannot pay for its own burn.", "bridge");
    }

    throw new StepNotImplementedError(
      "bridge",
      "The CCTP burn transaction cannot be submitted yet: the instruction builder in " +
        "@lethe/cctp is not implemented (OQ-2), so there is nothing to put in a transaction.",
      "Nothing has been burned and no USDC is at risk — the funds are in the fresh wallet " +
        "on Solana. Retry once buildDepositForBurnWithHookInstruction lands.",
    );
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
            "than the poll window. Start the flow again to resume from this step.",
        },
      );
    }

    await store.completeStep(flowId, "poll", {
      fundsLocation: "relay",
      detail: `credited +${result.delta}`,
    });
    logger.flow(flowId, "poll", "Relay credited.", { delta: result.delta });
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

    const usdSend = await resolveUsdSend();
    const amount = BigInt(record.quote.netAmount);

    logger.flow(flowId, "forward", `Forwarding ${baseUnitsToUsdc(amount)} USDC from the relay.`);

    const result = await usdSend({
      network: record.network,
      privateKeyHex: relay.privateKeyHex,
      destination: record.destination,
      amount,
    });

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
    throw new StepNotImplementedError(
      "bridge",
      `The CCTP burn instruction cannot be built yet: ${describe(cause)}`,
      "Funds are in the fresh wallet on Solana, fully reachable, and nothing has been " +
        "burned. Retry once OQ-2 lands.",
      cause,
    );
  }
}

/**
 * Look up the step 7 signer on `@lethe/hyperliquid`.
 *
 * TODO(step:forward): `usdSend` is being implemented in `packages/hyperliquid`
 * (**OQ-5**). It is resolved at call time rather than imported at the top of
 * this file so that the orchestrator builds and serves `/v1/intent` before it
 * exists — steps 1–2 need no network and no funds, and they are what unblocks
 * the UI. The contract expected is `UsdSendRequest` above.
 */
async function resolveUsdSend(): Promise<UsdSendFn> {
  const module = (await import("@lethe/hyperliquid")) as unknown as Record<string, unknown>;
  const candidate = module.usdSend;

  if (typeof candidate !== "function") {
    throw new StepNotImplementedError(
      "forward",
      "`usdSend` is not exported by @lethe/hyperliquid yet, so the relay cannot forward to " +
        "the user's account. The USDC is credited to the relay and is not lost.",
      "This is OQ-5: the EIP-712 payload, the per-network signature domain, and whether " +
        "there is a transfer fee are all still unverified. Run spikes/05-hypercore-usdsend.ts.",
    );
  }

  return candidate as UsdSendFn;
}

/** Where the money sits when a given step fails. */
function fundsLocationFor(step: Step): FundsLocation | undefined {
  switch (step) {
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
