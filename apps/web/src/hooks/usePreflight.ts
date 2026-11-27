/**
 * PREFLIGHT, as a React hook.
 *
 * The gate that precedes the burn. CCTP deposits to a HyperCore account that
 * does not exist fail **silently** — no revert, no event, the USDC is burned on
 * Solana and credited nowhere. There is no refund path, so the only defence is
 * to ask Hyperliquid before we commit.
 *
 * The hook wraps `tryPreflightRecipient`, the non-throwing variant, because the
 * UI wants to render a status rather than crash. The `ok: false` branch must
 * never be fed into a bridge plan: `buildBridgePlan` demands a `PreflightProof`
 * and only the throwing variant produces one.
 *
 * See CONTEXT.md rule 2 and packages/hyperliquid/src/info.ts.
 */

import { useCallback, useRef, useState } from "react";
import { tryPreflightRecipient, type PreflightProof } from "@lethe/hyperliquid";
import { NETWORK } from "../lib/network.js";

export type PreflightState =
  | { status: "idle" }
  | { status: "checking"; address: string }
  | { status: "malformed"; address: string; reason: string }
  | { status: "refused"; address: string; reason: string }
  | { status: "passed"; address: string; proof: PreflightProof };

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** Shared so `reset` on every keystroke does not churn a new object. */
const IDLE: PreflightState = { status: "idle" };

export function usePreflight() {
  const [state, setState] = useState<PreflightState>(IDLE);
  // Guards against a slow answer for an address the user has already replaced.
  const latest = useRef(0);

  const reset = useCallback(() => {
    latest.current += 1;
    setState(IDLE);
  }, []);

  const check = useCallback(async (raw: string) => {
    const address = raw.trim();
    const token = ++latest.current;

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

    setState({ status: "checking", address });

    const result = await tryPreflightRecipient({ network: NETWORK, address });
    if (token !== latest.current) return;

    if (result.ok) {
      setState({ status: "passed", address, proof: result.proof });
    } else {
      setState({ status: "refused", address, reason: result.reason });
    }
  }, []);

  return { state, check, reset };
}

/** `true` only when the burn is allowed to proceed. */
export function preflightPassed(
  state: PreflightState,
): state is { status: "passed"; address: string; proof: PreflightProof } {
  return state.status === "passed";
}
