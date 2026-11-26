import { describe, expect, it } from "vitest";
import { HYPERCORE_DEX } from "@silentrail/config";
import {
  HOOK_DATA_LAYOUT,
  HOOK_DATA_LENGTH_BARE,
  HOOK_DATA_LENGTH_WITH_RECIPIENT,
  decodeForwardHookData,
  encodeForwardHookData,
  isEvmAddress,
} from "./hook-data.js";

const RECIPIENT = "0x1111111111111111111111111111111111111111";

/**
 * These assertions encode Circle's documented byte layout. If one of them fails
 * after a refactor, the refactor is wrong — not the test. A malformed hook sends
 * USDC to a forwarder that cannot interpret it, which strands the funds.
 */
describe("encodeForwardHookData — layout", () => {
  const hex = encodeForwardHookData({ hyperCoreMintRecipient: RECIPIENT }).slice(2);

  it("is 56 bytes when a recipient is present", () => {
    expect(hex).toHaveLength(HOOK_DATA_LENGTH_WITH_RECIPIENT);
  });

  it("starts with 24 bytes of magic: ascii 'cctp-forward' right-padded with zeros", () => {
    const magicField = hex.slice(HOOK_DATA_LAYOUT.MAGIC.start, HOOK_DATA_LAYOUT.MAGIC.end);
    expect(magicField).toBe("636374702d666f7277617264" + "0".repeat(24));
    expect(Buffer.from(magicField, "hex").toString("utf-8").replace(/\0+$/, "")).toBe(
      "cctp-forward",
    );
  });

  it("has version 0", () => {
    expect(hex.slice(HOOK_DATA_LAYOUT.VERSION.start, HOOK_DATA_LAYOUT.VERSION.end)).toBe(
      "00000000",
    );
  });

  it("declares dataLength 0x18 = 24 bytes (20 address + 4 dex)", () => {
    expect(hex.slice(HOOK_DATA_LAYOUT.DATA_LENGTH.start, HOOK_DATA_LAYOUT.DATA_LENGTH.end)).toBe(
      "00000018",
    );
  });

  it("places the recipient address at bytes 32..51", () => {
    expect(hex.slice(HOOK_DATA_LAYOUT.RECIPIENT.start, HOOK_DATA_LAYOUT.RECIPIENT.end)).toBe(
      RECIPIENT.slice(2),
    );
  });

  it("lowercases the recipient", () => {
    const mixed = "0xAbCdEf0123456789aBcDeF0123456789AbCdEf01";
    const encoded = encodeForwardHookData({ hyperCoreMintRecipient: mixed }).slice(2);
    expect(encoded.slice(HOOK_DATA_LAYOUT.RECIPIENT.start, HOOK_DATA_LAYOUT.RECIPIENT.end)).toBe(
      mixed.slice(2).toLowerCase(),
    );
  });
});

describe("encodeForwardHookData — destination dex", () => {
  it("defaults to perps (0)", () => {
    const hex = encodeForwardHookData({ hyperCoreMintRecipient: RECIPIENT }).slice(2);
    expect(hex.slice(HOOK_DATA_LAYOUT.DEX.start, HOOK_DATA_LAYOUT.DEX.end)).toBe("00000000");
  });

  it("encodes spot as uint32 max", () => {
    const hex = encodeForwardHookData({
      hyperCoreMintRecipient: RECIPIENT,
      hyperCoreDestinationDex: HYPERCORE_DEX.SPOT,
    }).slice(2);
    expect(hex.slice(HOOK_DATA_LAYOUT.DEX.start, HOOK_DATA_LAYOUT.DEX.end)).toBe("ffffffff");
  });

  it("rejects a dex outside uint32", () => {
    expect(() =>
      encodeForwardHookData({ hyperCoreMintRecipient: RECIPIENT, hyperCoreDestinationDex: -1 }),
    ).toThrow(/uint32/);
    expect(() =>
      encodeForwardHookData({
        hyperCoreMintRecipient: RECIPIENT,
        hyperCoreDestinationDex: 0x1_0000_0000,
      }),
    ).toThrow(/uint32/);
  });
});

describe("encodeForwardHookData — bare form", () => {
  it("is 32 bytes with dataLength 0 when no recipient is given", () => {
    const hex = encodeForwardHookData().slice(2);
    expect(hex).toHaveLength(HOOK_DATA_LENGTH_BARE);
    expect(hex.slice(HOOK_DATA_LAYOUT.DATA_LENGTH.start, HOOK_DATA_LAYOUT.DATA_LENGTH.end)).toBe(
      "00000000",
    );
  });
});

describe("encodeForwardHookData — validation", () => {
  it("rejects a malformed recipient rather than encoding garbage", () => {
    for (const bad of ["0x", "0xdeadbeef", "1111111111111111111111111111111111111111", "0xZZ"]) {
      expect(() => encodeForwardHookData({ hyperCoreMintRecipient: bad })).toThrow(
        /20-byte 0x address/,
      );
    }
  });
});

describe("decodeForwardHookData", () => {
  it("round-trips a recipient payload", () => {
    const encoded = encodeForwardHookData({
      hyperCoreMintRecipient: RECIPIENT,
      hyperCoreDestinationDex: HYPERCORE_DEX.SPOT,
    });
    expect(decodeForwardHookData(encoded)).toEqual({
      magic: "cctp-forward",
      version: 0,
      dataLength: 24,
      hyperCoreMintRecipient: RECIPIENT,
      hyperCoreDestinationDex: HYPERCORE_DEX.SPOT,
    });
  });

  it("round-trips the bare payload", () => {
    expect(decodeForwardHookData(encodeForwardHookData())).toEqual({
      magic: "cctp-forward",
      version: 0,
      dataLength: 0,
      hyperCoreMintRecipient: null,
      hyperCoreDestinationDex: null,
    });
  });

  it("accepts input without the 0x prefix", () => {
    const encoded = encodeForwardHookData({ hyperCoreMintRecipient: RECIPIENT });
    expect(decodeForwardHookData(encoded.slice(2))).toEqual(decodeForwardHookData(encoded));
  });

  it("rejects an unexpected length", () => {
    expect(() => decodeForwardHookData("0xdeadbeef")).toThrow(/Unexpected hook data length/);
  });
});

describe("isEvmAddress", () => {
  it("accepts valid addresses in any case", () => {
    expect(isEvmAddress(RECIPIENT)).toBe(true);
    expect(isEvmAddress("0xAbCdEf0123456789aBcDeF0123456789AbCdEf01")).toBe(true);
  });

  it("rejects everything else", () => {
    for (const bad of ["", "0x", "0x123", RECIPIENT.slice(2), `${RECIPIENT}00`]) {
      expect(isEvmAddress(bad)).toBe(false);
    }
  });
});
