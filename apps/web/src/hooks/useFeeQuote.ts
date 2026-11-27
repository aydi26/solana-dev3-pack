/**
 * Live Circle fee quote, fetched once and refreshed on demand.
 *
 * `quoteFees` hits the Iris API, which answers with a protocol rate in basis
 * points and a flat forwarding fee in USDC base units. The rate is per-route,
 * not per-amount, so one quote serves every amount the user types — there is no
 * need to re-fetch on every keystroke.
 */

import { useCallback, useEffect, useState } from "react";
import { quoteFees, type FeeQuote } from "@lethe/cctp";
import { NETWORK } from "../lib/network.js";

export type QuoteState =
  | { status: "loading" }
  | { status: "ready"; quote: FeeQuote; fetchedAt: number }
  | { status: "error"; message: string };

export function useFeeQuote() {
  const [state, setState] = useState<QuoteState>({ status: "loading" });

  const refresh = useCallback(async () => {
    setState({ status: "loading" });
    try {
      const quote = await quoteFees({ network: NETWORK });
      setState({ status: "ready", quote, fetchedAt: Date.now() });
    } catch (error) {
      setState({
        status: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { state, refresh };
}
