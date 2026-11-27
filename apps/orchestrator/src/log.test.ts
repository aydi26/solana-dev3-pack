/**
 * Requirement 2, as a test rather than a promise.
 *
 * The mapping must never reach a log line. The dangerous value arrives inside
 * error messages written by *other* packages, so the test cases below are the
 * real strings those packages produce.
 */

import { describe, expect, it } from "vitest";
import { formatLine, redact, redactFields } from "./log.js";

const DESTINATION = "0x1a2B3c4D5e6F708192a3B4c5D6e7F8091a2b3C4d";

describe("redact", () => {
  it("strips a HyperCore destination", () => {
    expect(redact(`forwarding to ${DESTINATION} now`)).toBe("forwarding to 0x<redacted> now");
  });

  it("strips the address out of a real PreflightFailedError message", () => {
    const message =
      `${DESTINATION} does not exist on Hyperliquid mainnet. Refusing to bridge.\n\n` +
      "CCTP deposits to a non-existent HyperCore account fail SILENTLY.";
    expect(redact(message)).not.toContain("1a2B3c4D");
    expect(redact(message)).toContain("does not exist on Hyperliquid mainnet");
  });

  it("strips long hex blobs — ciphertexts, private keys, TDX quotes", () => {
    const key = `0x${"ab".repeat(32)}`;
    expect(redact(`relay key ${key}`)).toBe("relay key <redacted>");
  });

  it("leaves a flow id intact, because that is the handle we want", () => {
    const flowId = "f_9f86d081884c7d659a2feaa0c55ad015";
    expect(redact(`driving ${flowId}`)).toContain(flowId);
  });

  it("leaves a base58 Solana signature intact", () => {
    const signature =
      "5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV";
    expect(redact(`submitted ${signature}`)).toContain(signature);
  });
});

describe("redactFields", () => {
  it("withholds a field by name before looking at its value", () => {
    expect(redactFields({ destination: DESTINATION, depositor: "7Kq2abc" })).toEqual({
      destination: "<withheld>",
      depositor: "<withheld>",
    });
  });

  it("keeps the fields the money path actually needs", () => {
    expect(redactFields({ flow: "f_abc", step: "bridge", signature: "sig-1" })).toEqual({
      flow: "f_abc",
      step: "bridge",
      signature: "sig-1",
    });
  });

  it("renders bigint amounts without going through a float", () => {
    expect(redactFields({ amount: 24762930n })).toEqual({ amount: "24762930" });
  });

  it("drops null and undefined rather than printing them", () => {
    expect(redactFields({ a: null, b: undefined, c: 0 })).toEqual({ c: "0" });
  });

  it("reduces an Error to its message", () => {
    expect(redactFields({ cause: new Error(`bad ${DESTINATION}`) })).toEqual({
      cause: "bad 0x<redacted>",
    });
  });
});

describe("formatLine", () => {
  it("cannot pair a depositor with a destination, whatever the caller passes", () => {
    const line = formatLine("info", `moving to ${DESTINATION}`, {
      flow: "f_abc",
      step: "bridge",
      depositor: "7Kq2SomeSolanaWallet",
      destination: DESTINATION,
    });

    expect(line).not.toContain("1a2B3c4D");
    expect(line).not.toContain("7Kq2SomeSolanaWallet");
    expect(line).toContain("flow=f_abc");
    expect(line).toContain("step=bridge");
  });

  it("quotes values containing spaces so the line stays parseable", () => {
    expect(formatLine("info", "hello", { detail: "two words" })).toBe(
      '[lethe] info hello detail="two words"',
    );
  });
});
