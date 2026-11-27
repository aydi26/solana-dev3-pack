/**
 * Live Circle fee quote, fetched once and refreshable on demand.
 *
 * `quoteFees` hits the Iris API, which answers with a protocol rate in basis
 * points and a flat forwarding fee in USDC base units. The rate is per-route,
 * not per-amount, so one quote serves every amount the user types — there is no
 * need to re-fetch on every keystroke.
 *
 * Two rules, both learned the hard way:
 *
 *   1. **The request has a deadline.** `fetch` does not, so a slow Iris used to
 *      leave the widget on "Quoting fees…" with a disabled button for as long
 *      as the venue's network felt like it. See `lib/http.ts`.
 *   2. **A stale quote is kept.** Once a quote has landed, a later failure does
 *      not blank the fee breakdown; it marks it stale and offers a refresh. The
 *      rate is per-route and moves slowly, so an eight-second-old answer is far
 *      more useful than an empty panel, and the age is on screen either way.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { quoteFees, type FeeQuote } from "@lethe/cctp";
import { NETWORK } from "../lib/network.js";
import { describeRequestError, fetchWithTimeout, isAbort } from "../lib/http.js";

export interface QuoteState {
  /** The last quote that succeeded, or `null` if none ever has. */
  quote: FeeQuote | null;
  /** When `quote` was fetched, as `Date.now()`. `null` with no quote. */
  fetchedAt: number | null;
  /** A request is in flight. The first one renders as a spinner, later ones not. */
  loading: boolean;
  /** Why the last attempt failed. A non-null `quote` alongside this is stale. */
  error: string | null;
}

const INITIAL: QuoteState = { quote: null, fetchedAt: null, loading: true, error: null };

export function useFeeQuote() {
  const [state, setState] = useState<QuoteState>(INITIAL);
  // Bumped on every refresh so a slow answer cannot overwrite a newer one, and
  // aborted on unmount so a backgrounded tab is not still waiting on Circle.
  const attempt = useRef(0);
  const inFlight = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    const token = ++attempt.current;
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;

    setState((previous) => ({ ...previous, loading: true, error: null }));

    try {
      const quote = await quoteFees({
        network: NETWORK,
        fetchImpl: fetchWithTimeout(undefined, controller.signal),
      });
      if (token !== attempt.current) return;
      setState({ quote, fetchedAt: Date.now(), loading: false, error: null });
    } catch (error) {
      if (token !== attempt.current || isAbort(error)) return;
      setState((previous) => ({
        ...previous,
        loading: false,
        error: describeRequestError(error, "Circle's fee API"),
      }));
    }
  }, []);

  useEffect(() => {
    void refresh();
    return () => inFlight.current?.abort();
  }, [refresh]);

  return { state, refresh };
}

/** Age of the quote in whole seconds, or `null` if there is no quote. */
export function quoteAgeSeconds(state: QuoteState, now: number = Date.now()): number | null {
  if (state.fetchedAt === null) return null;
  return Math.max(0, Math.floor((now - state.fetchedAt) / 1000));
}
