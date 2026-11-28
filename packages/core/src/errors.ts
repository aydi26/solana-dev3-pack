/**
 * Typed errors.
 *
 * Every failure says which LEG it happened on. During a live demo, "it broke" is
 * useless and "UNSHIELD failed: insufficient private balance" is actionable.
 *
 * Never throw a bare string or a plain Error from this package.
 */

/**
 * The seven pipeline steps, plus the gate that precedes the bridge.
 *
 * Steps 1–3 are signed by the user; 4–7 are driven by the orchestrator. See
 * docs/adr/0008-adopt-the-orchestrated-seven-step-pipeline.md.
 */
export type Step =
  | "preflight"
  /** 1 · user deposits USDC into the private rollup. Public. */
  | "deposit"
  /** 2 · user submits { destination, amount } to the orchestrator. Off-chain. */
  | "intent"
  /** 3 · confidential rollup transfer, pool → fresh wallet, inside TDX. */
  | "redistribute"
  /** 4 · orchestrator withdraws the fresh wallet's balance to the base layer. */
  | "unshield"
  /** 5 · orchestrator burns via CCTP towards the relay's HyperCore account. */
  | "bridge"
  /** 6 · orchestrator waits for HyperCore to credit the relay. */
  | "poll"
  /** 7 · orchestrator `usdSend`s from the relay to the user's destination. */
  | "forward";

/**
 * @deprecated The four-leg vocabulary was replaced by the seven-step pipeline in
 * ADR-0008. Kept as an alias so older call sites keep compiling; do not use it in
 * new code.
 */
export type Leg = Step;

export class LetheError extends Error {
  override readonly name: string = "LetheError";
  constructor(
    message: string,
    readonly step: Step,
    readonly options: { cause?: unknown; recoverable?: boolean; hint?: string } = {},
  ) {
    super(message);
    if (options.cause != null) this.cause = options.cause;
  }

  /**
   * Whether the funds are still safely recoverable by the user.
   *
   * `false` means money may be stuck and a human needs to look. Used by the CLI
   * to decide between "try again" and "stop and read this".
   */
  get recoverable(): boolean {
    return this.options.recoverable ?? true;
  }

  /** What the user should do next, if we know. */
  get hint(): string | undefined {
    return this.options.hint;
  }

  override toString(): string {
    const hint = this.hint ? `\n  → ${this.hint}` : "";
    return `${this.name} [${this.step.toUpperCase()}]: ${this.message}${hint}`;
  }
}

/** The recipient check did not pass. Nothing has been spent. Always recoverable. */
export class PreflightError extends LetheError {
  override readonly name = "PreflightError";
  constructor(message: string, hint?: string) {
    super(message, "preflight", { recoverable: true, ...(hint ? { hint } : {}) });
  }
}

/** A step's transaction failed to build or submit. */
export class StepError extends LetheError {
  override readonly name = "StepError";
}

/** @deprecated Renamed to `StepError` in ADR-0008. */
export const LegError = StepError;

/**
 * Where the USDC is sitting when a flow stops partway.
 *
 * Ordered along the pipeline. Everything up to `fresh-wallet` is recoverable by
 * replaying a step; `relay` and `in-flight-cctp` need the orchestrator.
 */
export type FundsLocation =
  /** Untouched. Nothing was spent. */
  | "wallet-a"
  /** In the user's own private rollup balance. The user can withdraw it. */
  | "pool"
  /** In the fresh wallet's private rollup balance. Needs the orchestrator's key. */
  | "fresh-private"
  /** In the fresh wallet on the Solana base layer. Needs the orchestrator's key. */
  | "fresh-wallet"
  /** Burned on Solana, awaiting Circle's attestation. Pending, not lost. */
  | "in-flight-cctp"
  /** Credited to the relay's HyperCore account, awaiting the forward. */
  | "relay"
  /**
   * Filler route: between the user's private transfer and its delivery — in
   * MagicBlock's vault, or still in wallet A if the transfer never landed.
   * Which one is answered by the user's transaction signature.
   */
  | "magicblock-vault"
  /**
   * Filler route: paid to the filler's Solana account at SETTLE. The filler owes
   * the destination the fill on HyperCore.
   */
  | "filler-solana";

/**
 * The flow stopped partway with funds in an intermediate location.
 *
 * Not necessarily lost — USDC sitting in the fresh wallet's private balance after
 * a failed UNSHIELD is perfectly safe, it just needs a retry. `where` tells the
 * user and the CLI exactly what to resume.
 *
 * Note which locations the *user* can recover from alone: only `wallet-a` and
 * `pool`. From `fresh-private` onwards the orchestrator holds the key, which is
 * the custody trade-off ADR-0008 accepted and OQ-6 has to answer.
 */
export class PartialFlowError extends LetheError {
  override readonly name = "PartialFlowError";
  constructor(
    message: string,
    step: Step,
    readonly where: {
      location: FundsLocation;
      amount: bigint;
      /** Flow id, so the orchestrator can resume it. */
      flowId?: string;
      /** Keypair file the fresh wallet was written to, if one was persisted. */
      freshWalletBackupPath?: string;
    },
    options: { cause?: unknown; hint?: string } = {},
  ) {
    super(message, step, { ...options, recoverable: true });
  }

  /** True when the user can recover without the orchestrator. */
  get userCanRecover(): boolean {
    return this.where.location === "wallet-a" || this.where.location === "pool";
  }
}

/** A configured guardrail refused the operation. */
export class GuardrailError extends LetheError {
  override readonly name = "GuardrailError";
}
