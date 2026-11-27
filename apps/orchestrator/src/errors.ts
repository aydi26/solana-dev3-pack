/**
 * Typed errors for the orchestrator, carrying the HTTP shape with them.
 *
 * Every error says which **step** it belongs to — that is `LetheError`'s
 * contract and it is why we subclass rather than throw plain objects. On top of
 * that, an `ApiError` also knows its status and its machine-readable `code`, so
 * the HTTP layer never has to guess and never has to map error *messages* onto
 * statuses.
 *
 * The response body is always `{ "error": <code>, "reason": <message> }`.
 * `reason` is the full explanatory text, because these messages are the only
 * thing standing between a user and an unrecoverable mistake — see
 * `PreflightFailedError`'s message in `@lethe/hyperliquid`, which explains the
 * silent-failure trap in four sentences. Truncating that to "bad request"
 * would be actively harmful.
 *
 * Note on what is safe to return: the reason may contain the user's own
 * destination address, which is fine — they sent it to us. The *logs* are where
 * that must not appear, and `log.ts` enforces it there.
 */

import { LetheError, type Step } from "@lethe/core";

/** Error codes the HTTP layer can emit. The frontend may switch on these. */
export type ApiErrorCode =
  /** The body was missing, malformed, or a field had the wrong shape. */
  | "invalid_request"
  /** PREFLIGHT refused. Nothing was spent. */
  | "preflight_failed"
  /** `network` is not one we will operate on right now. */
  | "network_unsupported"
  /** A configured guardrail (amount floor/ceiling, relay pool) refused. */
  | "guardrail_failed"
  /** Keys are not hardware-backed and the request involves real funds. */
  | "hardware_not_backed"
  /** No such flow. */
  | "flow_not_found"
  /** The flow exists but cannot accept this request in its current state. */
  | "flow_conflict"
  /**
   * The step 3 REDISTRIBUTE went stale before it could be submitted.
   *
   * Its own code because it is the one failure on the user-signed path that is
   * fixed by a signature rather than by a human: the transfer is signed before
   * the deposit is submitted (that is what buys the single wallet popup), so a
   * slow deposit can outlive the blockhash. No money has moved anywhere it
   * cannot move back from. A client switches on this to ask for one more
   * signature instead of showing a failure.
   */
  | "blockhash_expired"
  /**
   * The step 1 DEPOSIT was submitted but did not confirm in time, so step 3 was
   * deliberately not submitted. The deposit may yet land — check the signature
   * before deciding anything.
   */
  | "deposit_unconfirmed"
  /** A pipeline step is not implemented yet. */
  | "not_implemented"
  /** Anything we failed to classify. */
  | "internal_error";

export class ApiError extends LetheError {
  override readonly name: string = "ApiError";

  constructor(
    readonly status: number,
    readonly code: ApiErrorCode,
    message: string,
    step: Step,
    options: { cause?: unknown; recoverable?: boolean; hint?: string } = {},
  ) {
    super(message, step, options);
  }

  /** The exact body shape the frontend is coded against. */
  toBody(): { error: ApiErrorCode; reason: string } {
    return { error: this.code, reason: this.message };
  }
}

export function invalidRequest(message: string, step: Step = "intent"): ApiError {
  return new ApiError(400, "invalid_request", message, step);
}

export function guardrailFailed(message: string, step: Step = "intent", hint?: string): ApiError {
  return new ApiError(400, "guardrail_failed", message, step, hint ? { hint } : {});
}

export function flowNotFound(flowId: string): ApiError {
  return new ApiError(404, "flow_not_found", `No flow with id ${flowId}.`, "intent");
}

export function flowConflict(message: string, step: Step): ApiError {
  return new ApiError(409, "flow_conflict", message, step);
}

/**
 * A step whose implementation is owned by another package and has not landed.
 *
 * Thrown rather than silently skipped. A privacy product that reports success
 * for a step it did not perform is worse than one that refuses to run: the
 * funds would be sitting somewhere while the UI says "done".
 */
export class StepNotImplementedError extends ApiError {
  override readonly name = "StepNotImplementedError";

  constructor(step: Step, what: string, hint: string, cause?: unknown) {
    super(501, "not_implemented", what, step, { hint, recoverable: true, cause });
  }
}
