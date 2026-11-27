/**
 * `fetchWithTimeout` is the only thing standing between a slow third party and
 * a widget stuck on a spinner, so it is tested rather than trusted.
 *
 * Offline, like every test in this repo: `globalThis.fetch` is replaced with a
 * promise that never settles, or one that rejects, and the assertions are about
 * what the wrapper does with it. Nothing here touches a network.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BROWSER_REQUEST_TIMEOUT_MS,
  RequestTimeoutError,
  describeRequestError,
  fetchWithTimeout,
  isAbort,
} from "./http.js";

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.useRealTimers();
});

/** A `fetch` that hangs until its signal aborts, then rejects like the real one. */
function hangingFetch(): typeof fetch {
  return ((_input: unknown, init?: RequestInit) =>
    new Promise((_resolve, reject) => {
      const signal = init?.signal;
      if (!signal) return;
      if (signal.aborted) {
        reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
        return;
      }
      signal.addEventListener(
        "abort",
        () => reject(signal.reason ?? new DOMException("Aborted", "AbortError")),
        { once: true },
      );
    })) as unknown as typeof fetch;
}

describe("fetchWithTimeout", () => {
  it("aborts a request that outlives its budget", async () => {
    vi.useFakeTimers();
    globalThis.fetch = hangingFetch();

    const pending = fetchWithTimeout(5_000)("https://example.invalid");
    const assertion = expect(pending).rejects.toBeInstanceOf(RequestTimeoutError);

    await vi.advanceTimersByTimeAsync(5_000);
    await assertion;
  });

  it("leaves a request that answers inside the budget alone", async () => {
    const response = new Response("{}", { status: 200 });
    globalThis.fetch = vi.fn(async () => response) as unknown as typeof fetch;

    await expect(fetchWithTimeout(5_000)("https://example.invalid")).resolves.toBe(response);
  });

  it("propagates an outer signal that has already aborted", async () => {
    globalThis.fetch = hangingFetch();

    const controller = new AbortController();
    controller.abort();

    // No timers advanced: the abort must land immediately, not after the budget.
    await expect(
      fetchWithTimeout(60_000, controller.signal)("https://example.invalid"),
    ).rejects.toBeDefined();
  });

  it("propagates an outer signal that aborts mid-flight", async () => {
    globalThis.fetch = hangingFetch();

    const controller = new AbortController();
    const pending = fetchWithTimeout(60_000, controller.signal)("https://example.invalid");
    controller.abort();

    await expect(pending).rejects.toBeDefined();
  });

  it("defaults to the browser budget", () => {
    expect(BROWSER_REQUEST_TIMEOUT_MS).toBe(8_000);
  });
});

describe("isAbort", () => {
  it("treats a user or unmount abort as a non-failure", () => {
    expect(isAbort(new DOMException("Aborted", "AbortError"))).toBe(true);
  });

  it("does not treat a timeout as an abort", () => {
    // A timeout is implemented with an AbortController, but it is a failure the
    // user must see, not a cancellation to swallow silently.
    expect(isAbort(new RequestTimeoutError("Timed out after 8000ms."))).toBe(false);
  });

  it("does not treat an ordinary error as an abort", () => {
    expect(isAbort(new TypeError("Failed to fetch"))).toBe(false);
  });
});

describe("describeRequestError", () => {
  it("names the budget when the request timed out", () => {
    const message = describeRequestError(
      new RequestTimeoutError("Timed out after 8000ms."),
      "Iris",
    );
    expect(message).toContain("Iris");
    expect(message).toContain("8s");
    expect(message).toContain("retry");
  });

  it("recognises a timeout the client package has already wrapped", () => {
    // `packages/hyperliquid` catches its own AbortError and rethrows a
    // HyperliquidError whose message says "timed out after 8000ms".
    const wrapped = new Error("Hyperliquid info request timed out after 8000ms (https://…)");
    expect(describeRequestError(wrapped, "Hyperliquid's info API")).toContain("retry");
  });

  it("distinguishes an unreachable host from a refusal", () => {
    expect(describeRequestError(new TypeError("Failed to fetch"), "Iris")).toContain("unreachable");
    expect(describeRequestError(new Error("400 Bad Request"), "Iris")).toContain("400 Bad Request");
  });
});
