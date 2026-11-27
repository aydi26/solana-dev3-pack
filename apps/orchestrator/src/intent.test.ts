/**
 * Request validation for step 2. Offline: PREFLIGHT and the fee quote are
 * network calls and live in `spikes/`, so what is tested here is everything
 * that must be rejected *before* a packet leaves the process.
 */

import { describe, expect, it } from "vitest";
import { parseIntentBody } from "./intent.js";
import { ApiError } from "./errors.js";

const ADDRESS = "0x1111111111111111111111111111111111111111";

describe("parseIntentBody", () => {
  it("accepts the documented request", () => {
    expect(
      parseIntentBody({ destination: ADDRESS, amount: "25000000", network: "devnet" }),
    ).toEqual({ destination: ADDRESS, amount: "25000000", network: "devnet" });
  });

  it("accepts a ciphertext in place of an address", () => {
    const ciphertext = `0x${"ab".repeat(90)}`;
    expect(
      parseIntentBody({ destination: ciphertext, amount: "5000000", network: "devnet" })
        .destination,
    ).toBe(ciphertext);
  });

  it("rejects a non-object body", () => {
    expect(() => parseIntentBody("nope")).toThrow(ApiError);
    expect(() => parseIntentBody(null)).toThrow(/JSON object/);
  });

  it("rejects a missing or blank destination", () => {
    expect(() => parseIntentBody({ amount: "5000000", network: "devnet" })).toThrow(/destination/);
    expect(() =>
      parseIntentBody({ destination: "   ", amount: "5000000", network: "devnet" }),
    ).toThrow(/destination/);
  });

  it("rejects an amount that is not an integer string of base units", () => {
    // Money is an integer in base units everywhere in this system. A float here
    // is the bug the repo's lint rule against parseFloat exists to prevent.
    for (const amount of [5, "5.0", "5e6", "", "-5", "0x5", "five"]) {
      expect(() => parseIntentBody({ destination: ADDRESS, amount, network: "devnet" })).toThrow(
        /base units/,
      );
    }
  });

  it("rejects an unknown network", () => {
    expect(() =>
      parseIntentBody({ destination: ADDRESS, amount: "5000000", network: "testnet" }),
    ).toThrow(/devnet/);
  });

  it("trims the destination, because a trailing newline from a shell is common", () => {
    expect(
      parseIntentBody({ destination: `${ADDRESS}\n`, amount: "5000000", network: "devnet" })
        .destination,
    ).toBe(ADDRESS);
  });

  it("reports a 400 with a machine-readable code", () => {
    try {
      parseIntentBody({});
    } catch (cause) {
      expect(cause).toBeInstanceOf(ApiError);
      expect((cause as ApiError).status).toBe(400);
      expect((cause as ApiError).code).toBe("invalid_request");
      expect((cause as ApiError).toBody().reason).toMatch(/destination/);
    }
  });
});
