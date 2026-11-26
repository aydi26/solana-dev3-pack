import { describe, expect, it } from "vitest";
import { PublicKey } from "@solana/web3.js";
import {
  evmAddressToSolanaPubkey,
  solanaPubkeyToEvmAddress,
  solanaPubkeyToHex,
} from "./address.js";

const FORWARDER_MAINNET = "0xb21d281dedb17ae5b501f6aa8256fe38c4e45757";

describe("evmAddressToSolanaPubkey", () => {
  it("left-pads to 32 bytes with 12 zero bytes", () => {
    const key = evmAddressToSolanaPubkey(FORWARDER_MAINNET);
    const bytes = key.toBytes();
    expect(bytes).toHaveLength(32);
    expect([...bytes.subarray(0, 12)]).toEqual(Array(12).fill(0));
    expect(Buffer.from(bytes.subarray(12)).toString("hex")).toBe(FORWARDER_MAINNET.slice(2));
  });

  it("is case-insensitive on input", () => {
    expect(evmAddressToSolanaPubkey(FORWARDER_MAINNET.toUpperCase().replace("0X", "0x"))).toEqual(
      evmAddressToSolanaPubkey(FORWARDER_MAINNET),
    );
  });

  it("rejects a malformed address rather than producing a wrong key", () => {
    for (const bad of ["0x", "0xdeadbeef", FORWARDER_MAINNET.slice(2), "not-an-address"]) {
      expect(() => evmAddressToSolanaPubkey(bad)).toThrow(/20-byte 0x address/);
    }
  });
});

describe("solanaPubkeyToEvmAddress", () => {
  it("round-trips", () => {
    expect(solanaPubkeyToEvmAddress(evmAddressToSolanaPubkey(FORWARDER_MAINNET))).toBe(
      FORWARDER_MAINNET,
    );
  });

  it("refuses to truncate a real 32-byte key", () => {
    // USDC mainnet mint — a genuine Solana key, not a padded EVM address.
    const mint = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
    expect(() => solanaPubkeyToEvmAddress(mint)).toThrow(/first 12 bytes are non-zero/);
  });
});

describe("solanaPubkeyToHex", () => {
  it("produces 32 bytes of 0x hex", () => {
    const hex = solanaPubkeyToHex("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
    expect(hex).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it("accepts a PublicKey or a base58 string interchangeably", () => {
    const base58 = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
    expect(solanaPubkeyToHex(base58)).toBe(solanaPubkeyToHex(new PublicKey(base58)));
  });
});
