import { Keypair } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { encodeBase58, signMessageBase58 } from "./solana.js";

describe("encodeBase58", () => {
  it("agrees with @solana/web3.js on real public keys", () => {
    // The oracle: web3.js already knows the right answer for 32 bytes, so the
    // encoder is checked against it rather than against hand-written vectors.
    for (let index = 0; index < 50; index += 1) {
      const keypair = Keypair.generate();
      expect(encodeBase58(keypair.publicKey.toBytes())).toBe(keypair.publicKey.toBase58());
    }
  });

  it("encodes leading zero bytes as leading ones", () => {
    expect(encodeBase58(new Uint8Array([0, 0, 1]))).toBe("112");
  });

  it("handles the empty input", () => {
    expect(encodeBase58(new Uint8Array())).toBe("");
  });

  it("encodes a 64-byte value, which PublicKey cannot", () => {
    const signature = signMessageBase58(Keypair.generate(), "challenge");
    // 64 bytes of base58 is 86–88 characters.
    expect(signature.length).toBeGreaterThanOrEqual(86);
    expect(signature.length).toBeLessThanOrEqual(88);
    expect(signature).toMatch(/^[1-9A-HJ-NP-Za-km-z]+$/);
  });
});

describe("signMessageBase58", () => {
  it("is deterministic for the same key and message", () => {
    const keypair = Keypair.generate();
    expect(signMessageBase58(keypair, "abc")).toBe(signMessageBase58(keypair, "abc"));
  });

  it("differs for a different message", () => {
    const keypair = Keypair.generate();
    expect(signMessageBase58(keypair, "abc")).not.toBe(signMessageBase58(keypair, "abd"));
  });
});
