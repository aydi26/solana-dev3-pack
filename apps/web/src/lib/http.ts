/**
 * Timeouts for the third-party calls the browser makes directly.
 *
 * Three external systems are reachable from this bundle: Circle's Iris API for
 * the fee quote, Hyperliquid's info API for PREFLIGHT, and a Solana RPC for
 * balances. None of them is ours, and none of them is on the demo venue's
 * network. `fetch` has no default timeout, so without this module a slow
 * endpoint leaves the widget on a spinner with a disabled button and no way
 * forward — which on a conference hotspot is the likely case, not the edge one.
 *
 * All four endpoints answer with `access-control-allow-origin: *`, so these are
 * genuine direct calls and there is no proxy in the path to add its own budget.
 */

/**
 * How long a quote or a preflight may take before we give the user the choice
 * back.
 *
 * Eight seconds. Long enough that a cold Iris response on a congested hotspot
 * still lands, short enough that nobody watching a demo decides the app is
 * broken. The packages default to 10s internally; this is deliberately tighter,
 * because a browser has a person waiting in front of it.
 */
export const BROWSER_REQUEST_TIMEOUT_MS = 8_000;

export class RequestTimeoutError extends Error {
  override readonly name = "RequestTimeoutError";
}

/**
 * Wrap `fetch` so every request it makes aborts after `timeoutMs`.
 *
 * Returned as a `typeof fetch` so it can be handed straight to the packages'
 * `fetchImpl` option — `quoteFees` and `tryPreflightRecipient` both take one,
 * which keeps the timeout policy in the UI where the waiting human is, and out
 * of the clients.
 *
 * An external `signal` passed by the caller still works: whichever fires first
 * wins, so a component unmounting cancels the request even inside the budget.
 */
export function fetchWithTimeout(
  timeoutMs: number = BROWSER_REQUEST_TIMEOUT_MS,
  outerSignal?: AbortSignal,
): typeof fetch {
  return async (input, init) => {
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(new RequestTimeoutError(`Timed out after ${timeoutMs}ms.`)),
      timeoutMs,
    );

    const upstream = [outerSignal, init?.signal].filter(
      (signal): signal is AbortSignal => signal != null,
    );
    const listeners = upstream.map((signal) => {
      // Already aborted before we got here — propagate immediately rather than
      // waiting for an event that has been and gone.
      if (signal.aborted) controller.abort(signal.reason);
      const handler = () => controller.abort(signal.reason);
      signal.addEventListener("abort", handler, { once: true });
      return { signal, handler };
    });

    try {
      return await fetch(input, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
      for (const { signal, handler } of listeners) {
        signal.removeEventListener("abort", handler);
      }
    }
  };
}

/** `true` when this error is the caller walking away rather than a failure. */
export function isAbort(error: unknown): boolean {
  if (error instanceof RequestTimeoutError) return false;
  if (error instanceof DOMException && error.name === "AbortError") return true;
  return error instanceof Error && error.name === "AbortError";
}

/**
 * One sentence a non-engineer can act on.
 *
 * The underlying message is appended rather than swallowed, because "it failed"
 * with no detail is the thing that makes a demo unrecoverable.
 */
export function describeRequestError(error: unknown, what: string): string {
  const detail = error instanceof Error ? error.message : String(error);

  if (error instanceof RequestTimeoutError || /timed out|abort/i.test(detail)) {
    return `${what} did not answer in ${BROWSER_REQUEST_TIMEOUT_MS / 1000}s. The network here may be slow — retry.`;
  }
  if (/failed to fetch|networkerror|load failed/i.test(detail)) {
    return `${what} is unreachable from this network. Check the connection and retry.`;
  }
  return `${what} refused the request: ${detail}`;
}
