/**
 * Typed errors.
 *
 * Every failure says which LEG it happened on. During a live demo, "it broke" is
 * useless and "UNSHIELD failed: insufficient private balance" is actionable.
 *
 * Never throw a bare string or a plain Error from this package.
 */

/** The four legs, plus the gate that precedes the fourth. */
export type Leg = "preflight" | "shield" | "hop" | "unshield" | "bridge";

export class SilentRailError extends Error {
  override readonly name: string = "SilentRailError";
  constructor(
    message: string,
    readonly leg: Leg,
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
    return `${this.name} [${this.leg.toUpperCase()}]: ${this.message}${hint}`;
  }
}

/** The recipient check did not pass. Nothing has been spent. Always recoverable. */
export class PreflightError extends SilentRailError {
  override readonly name = "PreflightError";
  constructor(message: string, hint?: string) {
    super(message, "preflight", { recoverable: true, ...(hint ? { hint } : {}) });
  }
}

/** A leg's transaction failed to build or submit. */
export class LegError extends SilentRailError {
  override readonly name = "LegError";
}

/**
 * The flow stopped partway with funds in an intermediate location.
 *
 * Not necessarily lost — USDC sitting in B's private balance after a failed
 * UNSHIELD is perfectly safe, it just needs a retry. `where` tells the user and
 * the CLI exactly what to resume.
 */
export class PartialFlowError extends SilentRailError {
  override readonly name = "PartialFlowError";
  constructor(
    message: string,
    leg: Leg,
    readonly where: {
      location: "wallet-a" | "a-private" | "b-private" | "wallet-b" | "in-flight-cctp";
      amount: bigint;
      /** Keypair file we wrote wallet B to, if it was generated this run. */
      walletBBackupPath?: string;
    },
    options: { cause?: unknown; hint?: string } = {},
  ) {
    super(message, leg, { ...options, recoverable: true });
  }
}

/** A configured guardrail refused the operation. */
export class GuardrailError extends SilentRailError {
  override readonly name = "GuardrailError";
}
