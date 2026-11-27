import { secp256k1 } from "@noble/curves/secp256k1";
import { keccak_256 } from "@noble/hashes/sha3";
import { describe, expect, it, vi } from "vitest";

import { PreflightFailedError } from "./info.js";
import {
  EIP712_DOMAIN_TYPE_STRING,
  USD_SEND_SIGNATURE_CHAIN_ID,
  USD_SEND_TYPE_STRING,
  UsdSendFailedError,
  buildUsdSendAction,
  eip712DomainSeparator,
  keccak256,
  postExchange,
  privateKeyToAddress,
  signDigest,
  signUsdSend,
  toHex,
  usdSend,
  usdSendDigest,
  usdSendDomain,
  usdSendStructHash,
  usdSendTypeHash,
  type UsdSendMessage,
} from "./usdsend.js";

/**
 * The published known-answer vector.
 *
 * `test_sign_usd_transfer_action` from Hyperliquid's own Python SDK, which
 * signs through `eth_account` — i.e. a battle-tested EIP-712 implementation
 * that is not ours. If our hand-rolled encoding is off by a single byte, the
 * signature below cannot match, so this one assertion covers the type hash,
 * the domain separator, the struct hash, the digest, the low-s normalisation
 * and the 27/28 recovery convention at once.
 *
 * The SDK calls `sign_usd_transfer_action(wallet, message, False)`, and
 * `sign_user_signed_action` fills in `hyperliquidChain: "Testnet"` (False =
 * testnet) and `signatureChainId: "0x66eee"`, from which `user_signed_payload`
 * derives `chainId = int("0x66eee", 16) = 421614`.
 *
 * @source https://github.com/hyperliquid-dex/hyperliquid-python-sdk/blob/master/tests/signing_test.py
 * @source https://github.com/hyperliquid-dex/hyperliquid-python-sdk/blob/master/hyperliquid/utils/signing.py
 */
const VECTOR = {
  privateKey: "0x0123456789012345678901234567890123456789012345678901234567890123",
  address: "0x14791697260e4c9a71f18484c9f997b308e59325",
  message: {
    hyperliquidChain: "Testnet",
    destination: "0x5e9ee1089755c3435139848e47e6635505d5a13a",
    amount: "1",
    time: 1687816341423,
  } satisfies UsdSendMessage,
  signature: {
    r: "0x637b37dd731507cdd24f46532ca8ba6eec616952c56218baeff04144e4a77073",
    s: "0x11a6a24900e6e314136d2592e2f8d502cd89b7c15b198e1bee043c9589f9fad7",
    v: 27,
  },
} as const;

const DESTINATION = "0x5e9ee1089755c3435139848e47e6635505d5a13a";

/** Returns a fetch stub that answers `/exchange` with `body`. */
function stubExchange(body: unknown, init: ResponseInit = { status: 200 }) {
  return vi.fn(async () => new Response(JSON.stringify(body), init)) as unknown as typeof fetch;
}

/** Answers `preTransferCheck` then `/exchange`, in that order. */
function stubFlow(check: unknown, exchange: unknown) {
  let call = 0;
  const calls: { url: string; body: unknown }[] = [];
  const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) as unknown });
    const payload = call++ === 0 ? check : exchange;
    return new Response(JSON.stringify(payload), { status: 200 });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

const EXISTS = { userExists: true, isSanctioned: false, fee: "0.0", userHasSentTx: true };

describe("keccak256", () => {
  it("is the Ethereum keccak, not NIST SHA3", () => {
    // Universally published vector. SHA3-256("") would be
    // 0xa7ffc6f8bf1ed766...; a mix-up between the two is otherwise invisible.
    expect(toHex(keccak256(new Uint8Array(0)))).toBe(
      "0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470",
    );
  });
});

describe("EIP-712 encoding", () => {
  it("encodes the type strings exactly as Hyperliquid declares them", () => {
    expect(USD_SEND_TYPE_STRING).toBe(
      "HyperliquidTransaction:UsdSend(string hyperliquidChain,string destination,string amount,uint64 time)",
    );
    expect(EIP712_DOMAIN_TYPE_STRING).toBe(
      "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)",
    );
  });

  it("derives the EIP712Domain type hash published across EIP-712 libraries", () => {
    // keccak256("EIP712Domain(string name,string version,uint256 chainId,address
    // verifyingContract)") — the EIP712_DOMAIN_TYPEHASH constant hardcoded in
    // Solady, solbase, OpenZeppelin's EIP712 and others. Independent of us.
    expect(toHex(keccak256(new TextEncoder().encode(EIP712_DOMAIN_TYPE_STRING)))).toBe(
      "0x8b73c3c69bb8fe3d512ecc4cf759cc79239f7b179b0ffacaa9a75d522b39400f",
    );
  });

  it("pins the usdSend type hash", () => {
    expect(toHex(usdSendTypeHash())).toBe(
      "0xc7410964737e2180e258d649f23f74a49460432fecbd94688103ecc63fb66b4c",
    );
  });

  it("pins the testnet domain separator", () => {
    expect(toHex(eip712DomainSeparator(usdSendDomain()))).toBe(
      "0xfeb1393ca4412a4ca577bd51d04f0a77033514c602f4d0a11490fb95f7428df6",
    );
  });

  it("pins the struct hash and the digest for the published vector", () => {
    expect(toHex(usdSendStructHash(VECTOR.message))).toBe(
      "0xe81f1691f350bb9a59d2b40b3d16c9526a8f93407dd72bcb9ea95e291a5de6da",
    );
    expect(toHex(usdSendDigest(VECTOR.message, usdSendDomain()))).toBe(
      "0xcacf7585cc49ca60c6c5fb3001e226c0ca03c46252c893eea574c78907b7cebe",
    );
  });

  it("derives chainId from signatureChainId rather than taking both", () => {
    expect(usdSendDomain()).toEqual({
      name: "HyperliquidSignTransaction",
      version: "1",
      chainId: 421614,
      verifyingContract: "0x0000000000000000000000000000000000000000",
    });
    expect(USD_SEND_SIGNATURE_CHAIN_ID).toBe("0x66eee");
    // The frontend's value. Accepted because the only rule is that the domain
    // and the action agree — it is not a network selector.
    expect(usdSendDomain("0xa4b1").chainId).toBe(42161);
  });

  it("rejects a signatureChainId that is not a hex chain id", () => {
    for (const bad of ["66eee", "0x", "", "0xzz", "421614"]) {
      expect(() => usdSendDomain(bad)).toThrow(/signatureChainId/);
    }
  });

  it("changes the digest when the environment string changes", () => {
    // hyperliquidChain is the replay guard: the same transfer on mainnet must
    // not produce a signature that is valid on testnet.
    const mainnet = usdSendDigest(
      { ...VECTOR.message, hyperliquidChain: "Mainnet" },
      usdSendDomain(),
    );
    expect(toHex(mainnet)).not.toBe(toHex(usdSendDigest(VECTOR.message, usdSendDomain())));
  });

  it("hashes the destination as a string, so casing matters", () => {
    const upper = usdSendDigest(
      { ...VECTOR.message, destination: DESTINATION.toUpperCase().replace("0X", "0x") },
      usdSendDomain(),
    );
    expect(toHex(upper)).not.toBe(toHex(usdSendDigest(VECTOR.message, usdSendDomain())));
  });

  it("refuses a nonsensical time", () => {
    expect(() => usdSendStructHash({ ...VECTOR.message, time: 0 })).toThrow(/positive integer/);
    expect(() => usdSendStructHash({ ...VECTOR.message, time: 1.5 })).toThrow(/positive integer/);
  });
});

describe("signing", () => {
  it("reproduces the published Python SDK signature byte for byte", () => {
    const digest = usdSendDigest(VECTOR.message, usdSendDomain());
    expect(signDigest(digest, VECTOR.privateKey)).toEqual(VECTOR.signature);
  });

  it("derives the signer address from the key", () => {
    expect(privateKeyToAddress(VECTOR.privateKey)).toBe(VECTOR.address);
    // Tolerates a key given without the 0x prefix.
    expect(privateKeyToAddress(VECTOR.privateKey.slice(2))).toBe(VECTOR.address);
  });

  it("produces a signature that recovers to the signer", () => {
    // Independent of the vector and of our own signing path: recovery proves
    // that the digest we computed is the digest the signature commits to.
    const digest = usdSendDigest(VECTOR.message, usdSendDomain());
    const { r, s, v } = VECTOR.signature;
    const recovered = secp256k1.Signature.fromBytes(
      new Uint8Array([...hexBytes(r), ...hexBytes(s)]),
      "compact",
    )
      .addRecoveryBit(v - 27)
      .recoverPublicKey(digest)
      .toBytes(false)
      .slice(1);
    expect(toHex(keccak_256(recovered).slice(12))).toBe(VECTOR.address);
  });

  it("rejects anything that is not a 32-byte secp256k1 key", () => {
    for (const bad of ["", "0x", "0xdeadbeef", `${VECTOR.privateKey}00`, "not-a-key"]) {
      expect(() => privateKeyToAddress(bad)).toThrow(/32-byte secp256k1 private key/);
    }
  });

  it("rejects a digest that is not 32 bytes", () => {
    expect(() => signDigest(new Uint8Array(31), VECTOR.privateKey)).toThrow(/32-byte digest/);
  });
});

describe("buildUsdSendAction", () => {
  it("converts base units to the decimal string at the edge", () => {
    const action = buildUsdSendAction({
      network: "devnet",
      destination: DESTINATION,
      amount: 1_000_000n,
      time: VECTOR.message.time,
    });
    expect(action).toEqual({
      type: "usdSend",
      hyperliquidChain: "Testnet",
      signatureChainId: "0x66eee",
      destination: DESTINATION,
      amount: "1",
      time: VECTOR.message.time,
    });
  });

  it("formats fractional amounts without a float", () => {
    const amounts: [bigint, string][] = [
      [1_500_000n, "1.5"],
      [1_234_567n, "1.234567"],
      [1n, "0.000001"],
      [4_999_999_999n, "4999.999999"],
    ];
    for (const [base, decimal] of amounts) {
      expect(
        buildUsdSendAction({ network: "devnet", destination: DESTINATION, amount: base }).amount,
      ).toBe(decimal);
    }
  });

  it("lowercases the destination before it is signed", () => {
    const action = buildUsdSendAction({
      network: "devnet",
      destination: "0x5E9EE1089755C3435139848E47E6635505D5A13A",
      amount: 1_000_000n,
    });
    expect(action.destination).toBe(DESTINATION);
  });

  it("names the environment from the network", () => {
    expect(
      buildUsdSendAction({ network: "mainnet", destination: DESTINATION, amount: 1_000_000n })
        .hyperliquidChain,
    ).toBe("Mainnet");
  });

  it("refuses a non-address destination and a non-positive amount", () => {
    expect(() =>
      buildUsdSendAction({ network: "devnet", destination: "0xdeadbeef", amount: 1_000_000n }),
    ).toThrow(/20-byte 0x address/);
    expect(() =>
      buildUsdSendAction({ network: "devnet", destination: DESTINATION, amount: 0n }),
    ).toThrow(/must be positive/);
    expect(() =>
      buildUsdSendAction({ network: "devnet", destination: DESTINATION, amount: -1n }),
    ).toThrow(/must be positive/);
  });
});

describe("signUsdSend", () => {
  it("builds the exact /exchange body, with nonce equal to time", () => {
    const signed = signUsdSend({
      network: "devnet",
      destination: DESTINATION,
      amount: 1_000_000n,
      time: VECTOR.message.time,
      privateKey: VECTOR.privateKey,
    });

    expect(signed.request).toEqual({
      action: {
        type: "usdSend",
        hyperliquidChain: "Testnet",
        signatureChainId: "0x66eee",
        destination: DESTINATION,
        amount: "1",
        time: VECTOR.message.time,
      },
      nonce: VECTOR.message.time,
      signature: VECTOR.signature,
    });
    expect(signed.sender).toBe(VECTOR.address);
    expect(signed.digest).toBe(
      "0xcacf7585cc49ca60c6c5fb3001e226c0ca03c46252c893eea574c78907b7cebe",
    );
  });

  it("defaults the nonce to now", () => {
    const before = Date.now();
    const signed = signUsdSend({
      network: "devnet",
      destination: DESTINATION,
      amount: 5_000_000n,
      privateKey: VECTOR.privateKey,
    });
    expect(signed.request.nonce).toBeGreaterThanOrEqual(before);
    expect(signed.request.nonce).toBe(signed.request.action.time);
  });
});

describe("postExchange", () => {
  const request = () =>
    signUsdSend({
      network: "devnet",
      destination: DESTINATION,
      amount: 1_000_000n,
      time: VECTOR.message.time,
      privateKey: VECTOR.privateKey,
    }).request;

  it("posts to the testnet exchange endpoint", async () => {
    const fetchImpl = stubExchange({ status: "ok", response: { type: "default" } });
    const raw = await postExchange(request(), { network: "devnet", fetchImpl });

    expect(raw).toEqual({ status: "ok", response: { type: "default" } });
    const [url, init] = vi.mocked(fetchImpl).mock.calls[0]!;
    expect(url).toBe("https://api.hyperliquid-testnet.xyz/exchange");
    expect(JSON.parse(String((init as RequestInit).body))).toEqual(request());
  });

  it("surfaces an HTTP failure with the body attached", async () => {
    const fetchImpl = stubExchange("nope", { status: 422, statusText: "Unprocessable" });
    await expect(postExchange(request(), { network: "devnet", fetchImpl })).rejects.toThrow(
      /422 Unprocessable.*type=usdSend/s,
    );
  });

  it("warns about double-sending when the request times out", async () => {
    const fetchImpl = vi.fn(async () => {
      const error = new Error("aborted");
      error.name = "AbortError";
      throw error;
    }) as unknown as typeof fetch;
    await expect(
      postExchange(request(), { network: "devnet", fetchImpl, timeoutMs: 5 }),
    ).rejects.toThrow(/may still have been accepted/);
  });

  it("does not pretend a non-JSON body is a response", async () => {
    const fetchImpl = vi.fn(
      async () => new Response("<html>502</html>", { status: 200 }),
    ) as unknown as typeof fetch;
    await expect(postExchange(request(), { network: "devnet", fetchImpl })).rejects.toThrow(
      /non-JSON body/,
    );
  });
});

describe("usdSend", () => {
  const base = {
    network: "devnet" as const,
    destination: DESTINATION,
    amount: 1_000_000n,
    time: VECTOR.message.time,
    privateKey: VECTOR.privateKey,
  };

  it("checks the destination against the sending network, naming the real source", async () => {
    const { fetchImpl, calls } = stubFlow(EXISTS, { status: "ok", response: { type: "default" } });
    const result = await usdSend({ ...base, fetchImpl });

    // preTransferCheck first, on testnet — not on mainnet, which is what
    // preflightRecipient would have done for the CCTP leg.
    expect(calls[0]).toEqual({
      url: "https://api.hyperliquid-testnet.xyz/info",
      body: { type: "preTransferCheck", user: DESTINATION, source: VECTOR.address },
    });
    expect(calls[1]!.url).toBe("https://api.hyperliquid-testnet.xyz/exchange");

    expect(result.status).toBe("ok");
    expect(result.raw).toEqual({ status: "ok", response: { type: "default" } });
    expect(result.sender).toBe(VECTOR.address);
    expect(result.destination).toBe(DESTINATION);
    expect(result.amount).toBe(1_000_000n);
    expect(result.check).toEqual(EXISTS);
    expect(result.request.signature).toEqual(VECTOR.signature);
  });

  it("refuses a destination that does not exist, before posting anything", async () => {
    const { fetchImpl, calls } = stubFlow({ ...EXISTS, userExists: false }, { status: "ok" });
    await expect(usdSend({ ...base, fetchImpl })).rejects.toThrow(PreflightFailedError);
    expect(calls).toHaveLength(1);
  });

  it("refuses a sanctioned destination", async () => {
    const { fetchImpl, calls } = stubFlow({ ...EXISTS, isSanctioned: true }, { status: "ok" });
    await expect(usdSend({ ...base, fetchImpl })).rejects.toThrow(/sanctioned/);
    expect(calls).toHaveLength(1);
  });

  it("refuses to forward the relay to itself", async () => {
    const { fetchImpl, calls } = stubFlow(EXISTS, { status: "ok" });
    await expect(
      usdSend({ ...base, destination: VECTOR.address.toUpperCase(), fetchImpl }),
    ).rejects.toThrow(/to itself/);
    expect(calls).toHaveLength(0);
  });

  it('turns {"status":"err"} into a typed error with the message intact', async () => {
    // Verbatim from a real testnet /exchange rejection — see the note on
    // "server-confirmed" in usdsend.ts. The address in it is the signer the
    // server recovered, which is why the text must never be swallowed.
    const observed = {
      status: "err",
      response: `Must deposit before performing actions. User: ${VECTOR.address}`,
    };
    const { fetchImpl } = stubFlow(EXISTS, observed);

    const error = await usdSend({ ...base, fetchImpl }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UsdSendFailedError);
    const failure = error as UsdSendFailedError;
    expect(failure.message).toContain("Must deposit before performing actions");
    expect(failure.message).toContain(VECTOR.address);
    // The raw envelope survives for the caller to log verbatim.
    expect(failure.detail.raw).toEqual(observed);
    expect(failure.detail.sender).toBe(VECTOR.address);
    expect(failure.detail.request.nonce).toBe(VECTOR.message.time);
    expect(failure.detail.digest).toBe(
      "0xcacf7585cc49ca60c6c5fb3001e226c0ca03c46252c893eea574c78907b7cebe",
    );
  });

  it("treats an unrecognised envelope as a failure, not a success", async () => {
    const { fetchImpl } = stubFlow(EXISTS, { response: { type: "default" } });
    await expect(usdSend({ ...base, fetchImpl })).rejects.toThrow(UsdSendFailedError);
  });

  it("refuses mainnet until a mainnet run is recorded", async () => {
    const { fetchImpl, calls } = stubFlow(EXISTS, { status: "ok" });
    await expect(usdSend({ ...base, network: "mainnet", fetchImpl })).rejects.toThrow(
      /testnet-only/,
    );
    expect(calls).toHaveLength(0);
  });
});

function hexBytes(hex: string): Uint8Array {
  const clean = hex.slice(2);
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}
