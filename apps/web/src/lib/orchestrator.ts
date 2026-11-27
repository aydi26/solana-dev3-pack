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

import { ORCHESTRATOR_CONFIGURED, ORCHESTRATOR_URL } from "./network.js";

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
