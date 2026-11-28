/**
 * PREFLIGHT, as a React hook.
 *
 * The gate that precedes the burn. CCTP deposits to a HyperCore account that
 * does not exist fail **silently** — no revert, no event, the USDC is burned on
 * Solana and credited nowhere. There is no refund path, so the only defence is
 * to ask Hyperliquid before we commit.
 *
 * Hyperliquid's API is not ours and not on the venue's network, so the check
 * carries a deadline, a retry and a cancel. A `checking` state with no way out
 * is the same dead end as a permanent spinner on the fee quote — see
 * `lib/http.ts`.
 *
 * It calls `preflightRecipient`, the throwing variant, rather than
 * `tryPreflightRecipient`. The non-throwing one collapses *every* failure into
 * `{ ok: false, reason }`, including a timeout and an unreachable host — which
 * would render "this would eat your funds" at a judge whose hotspot simply
 * dropped a packet. A refusal is a verdict about the address and must look like
 * one; a transport failure says nothing about the address and is reported as
 * `unavailable` with a retry. Only `PreflightFailedError` is a verdict.
 *
 * Either way there is no `PreflightProof` without a pass, and `buildBridgePlan`
 * demands one, so no state here can reach a burn except `passed`.
 *
 * See CONTEXT.md rule 2 and packages/hyperliquid/src/info.ts.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { PreflightFailedError, preflightRecipient, type PreflightProof } from "@lethe/hyperliquid";
import { NETWORK } from "../lib/network.js";
import { SETTLEMENT } from "../lib/settlement.js";
import {
  BROWSER_REQUEST_TIMEOUT_MS,
  describeRequestError,
  fetchWithTimeout,
  isAbort,
} from "../lib/http.js";

export type PreflightState =
  | { status: "idle" }
  | { status: "checking"; address: string }
  | { status: "malformed"; address: string; reason: string }
  | { status: "refused"; address: string; reason: string }
  | { status: "unavailable"; address: string; reason: string }
  | { status: "passed"; address: string; proof: PreflightProof };

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** Shared so `reset` on every keystroke does not churn a new object. */
const IDLE: PreflightState = { status: "idle" };

export function usePreflight() {
  const [state, setState] = useState<PreflightState>(IDLE);
  // Guards against a slow answer for an address the user has already replaced.
  const latest = useRef(0);
  const inFlight = useRef<AbortController | null>(null);

  const reset = useCallback(() => {
    latest.current += 1;
    inFlight.current?.abort();
    setState(IDLE);
  }, []);

  const check = useCallback(async (raw: string) => {
    const address = raw.trim();
    const token = ++latest.current;
    inFlight.current?.abort();

    if (address === "") {
      setState(IDLE);
      return;
    }

    // Caught locally so a typo gets an instant answer instead of a round trip.
    if (!EVM_ADDRESS.test(address)) {
      setState({
        status: "malformed",
        address,
        reason:
          "A HyperCore account is a 20-byte 0x address — 42 characters. " +
          "This is not one, so there is nothing to check yet.",
      });
      return;
    }

    const controller = new AbortController();
    inFlight.current = controller;
    setState({ status: "checking", address });

    try {
      const proof = await preflightRecipient({
        network: NETWORK,
        address,
        // The filler route has no Circle in it: the filler pays with usdSend on
        // the network we run on, so existence is checked there. The CCTP route
        // keeps the mainnet check Circle enforces.
        queryOwnNetwork: SETTLEMENT === "filler",
        timeoutMs: BROWSER_REQUEST_TIMEOUT_MS,
        fetchImpl: fetchWithTimeout(BROWSER_REQUEST_TIMEOUT_MS, controller.signal),
      });
      if (token !== latest.current) return;
      setState({ status: "passed", address, proof });
    } catch (error) {
      if (token !== latest.current || isAbort(error)) return;

      if (error instanceof PreflightFailedError) {
        setState({
          status: "refused",
          address,
          reason: SETTLEMENT === "filler" ? fillerRefusal(address, error) : error.message,
        });
        return;
      }

      setState({
        status: "unavailable",
        address,
        reason: describeRequestError(error, "Hyperliquid's info API"),
      });
    }
  }, []);

  /** Abandon an in-flight check and go back to idle. The user's escape hatch. */
  const cancel = useCallback(() => {
    latest.current += 1;
    inFlight.current?.abort();
    setState(IDLE);
  }, []);

  useEffect(() => () => inFlight.current?.abort(), []);

  return { state, check, reset, cancel };
}

/** `true` only when the burn is allowed to proceed. */
export function preflightPassed(
  state: PreflightState,
): state is { status: "passed"; address: string; proof: PreflightProof } {
  return state.status === "passed";
}

/**
 * The CCTP refusal text talks about a silent burn, which cannot happen on the
 * filler route: nothing is signed until this passes, and usdSend refuses an
 * unknown account loudly. Say what is actually true here.
 */
function fillerRefusal(address: string, error: PreflightFailedError): string {
  const { check } = error.detail;
  // No check means the address itself was refused (malformed): keep that text.
  if (check === null) return error.message;
  if (check.isSanctioned) return `${address} is flagged as sanctioned by Hyperliquid.`;
  return (
    `${address} does not exist on Hyperliquid ${NETWORK === "devnet" ? "testnet" : "mainnet"}. ` +
    "The filler pays out inside Hyperliquid, which refuses an account it has never seen. " +
    "Use an account that has held a balance there. Nothing has been signed."
  );
}
