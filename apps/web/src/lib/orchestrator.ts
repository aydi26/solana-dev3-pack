/**
 * Typed client for the Lethe orchestrator's HTTP surface.
 *
 * Only the devnet faucet is wired up here. Steps 2–7 of the pipeline belong to
 * the orchestrator and the CLI; the browser never holds a key and never signs
 * on anyone's behalf.
 *
 * Nothing in this module logs a request or a response body. The orchestrator is
 * told the destination in the clear at INTENT (see docs/02-privacy-model.md §2)
 * and that is already the weakest link in the system — the browser must not
 * widen it by writing amounts or addresses to the console.
 */

import { ORCHESTRATOR_URL } from "./network.js";

/** Successful `POST /v1/faucet` body. All amounts are decimal strings. */
export interface FaucetSuccess {
  /** SOL sent, as a decimal string, e.g. `"0.1"`. */
  sol: string;
  /** USDC sent, as a decimal string, e.g. `"25"`. */
  usdc: string;
  solSignature: string;
  usdcSignature: string;
  /** USDC left in the shared treasury, as a decimal string, e.g. `"475"`. */
  remaining: string;
}

export type FaucetResult =
  | { kind: "ok"; data: FaucetSuccess }
  /** HTTP 429 — this address already drew from the pot. */
  | { kind: "rate_limited"; retryAfterSeconds: number }
  /** HTTP 503 — the shared pot is dry. Nothing the user can do. */
  | { kind: "treasury_empty" }
  /** Anything else: a network failure, a 4xx we did not plan for, a bad body. */
  | { kind: "error"; message: string };

interface FaucetErrorBody {
  error?: string;
  retryAfterSeconds?: number;
}

function isFaucetSuccess(body: unknown): body is FaucetSuccess {
  if (typeof body !== "object" || body === null) return false;
  const b = body as Record<string, unknown>;
  return (
    typeof b.sol === "string" &&
    typeof b.usdc === "string" &&
    typeof b.remaining === "string" &&
    typeof b.solSignature === "string" &&
    typeof b.usdcSignature === "string"
  );
}

/**
 * Ask the orchestrator's devnet faucet for SOL and USDC.
 *
 * Contract, fixed with the orchestrator author:
 *
 * ```
 * POST {ORCHESTRATOR_URL}/v1/faucet
 *   body  { "address": "<solana pubkey base58>" }
 *   200   { "sol": "0.1", "usdc": "25",
 *           "solSignature": "...", "usdcSignature": "...", "remaining": "475" }
 *   429   { "error": "rate_limited", "retryAfterSeconds": 3600 }
 *   503   { "error": "treasury_empty" }
 * ```
 *
 * Never throws. The caller renders a state, not a stack trace.
 */
export async function requestFaucet(address: string): Promise<FaucetResult> {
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
    return { kind: "treasury_empty" };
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
