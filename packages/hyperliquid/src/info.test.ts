import { describe, expect, it, vi } from "vitest";
import {
  PreflightFailedError,
  deriveRecipientIsNew,
  preflightRecipient,
  tryPreflightRecipient,
  type PreTransferCheck,
} from "./info.js";

const ADDRESS = "0x1111111111111111111111111111111111111111";

function stubFetch(body: Partial<PreTransferCheck>, ok = true) {
  return vi.fn(
    async () =>
      new Response(JSON.stringify(body), {
        status: ok ? 200 : 500,
        headers: { "content-type": "application/json" },
      }),
  ) as unknown as typeof fetch;
}

const EXISTS: PreTransferCheck = {
  userExists: true,
  isSanctioned: false,
  fee: "0.0",
  userHasSentTx: true,
};

describe("preflightRecipient — the gate", () => {
  it("passes for an existing, unsanctioned account", async () => {
    const proof = await preflightRecipient({
      network: "mainnet",
      address: ADDRESS,
      fetchImpl: stubFetch(EXISTS),
    });
    expect(proof.recipientExists).toBe(true);
    expect(proof.recipientIsNew).toBe(false);
    expect(proof.checkedAgainst).toBe("mainnet");
    expect(proof.checkedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("THROWS when the account does not exist", async () => {
    // The most important test in this package. A non-existent recipient must
    // never produce a proof, because CCTP will burn the USDC and credit nobody.
    await expect(
      preflightRecipient({
        network: "mainnet",
        address: ADDRESS,
        fetchImpl: stubFetch({ ...EXISTS, userExists: false }),
      }),
    ).rejects.toThrow(PreflightFailedError);
  });

  it("explains the testnet-needs-mainnet rule in the devnet failure message", async () => {
    await expect(
      preflightRecipient({
        network: "devnet",
        address: ADDRESS,
        fetchImpl: stubFetch({ ...EXISTS, userExists: false }),
      }),
    ).rejects.toThrow(/already exist on Hyperliquid MAINNET/);
  });

  it("throws on a sanctioned address", async () => {
    await expect(
      preflightRecipient({
        network: "mainnet",
        address: ADDRESS,
        fetchImpl: stubFetch({ ...EXISTS, isSanctioned: true }),
      }),
    ).rejects.toThrow(/sanctioned/);
  });

  it("rejects a malformed address without making a request", async () => {
    const fetchImpl = stubFetch(EXISTS);
    await expect(
      preflightRecipient({ network: "mainnet", address: "0xdeadbeef", fetchImpl }),
    ).rejects.toThrow(/20-byte 0x address/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("refuses to infer existence from a malformed response", async () => {
    // A response missing userExists must be an error, never a default of false
    // (which would be a confusing refusal) or true (which would be fund loss).
    await expect(
      preflightRecipient({
        network: "mainnet",
        address: ADDRESS,
        fetchImpl: stubFetch({} as PreTransferCheck),
      }),
    ).rejects.toThrow(/unexpected shape/);
  });

  it("surfaces a transport failure rather than passing", async () => {
    await expect(
      preflightRecipient({
        network: "mainnet",
        address: ADDRESS,
        fetchImpl: stubFetch(EXISTS, false),
      }),
    ).rejects.toThrow(/info request failed/);
  });
});

describe("preflightRecipient — network routing", () => {
  it("queries the MAINNET api even for a devnet transfer", async () => {
    // Circle gates testnet transfers on mainnet existence, so this is correct
    // even though it reads like a bug.
    const fetchImpl = stubFetch(EXISTS);
    const proof = await preflightRecipient({ network: "devnet", address: ADDRESS, fetchImpl });

    expect(proof.checkedAgainst).toBe("mainnet");
    const [url] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string];
    expect(url).toBe("https://api.hyperliquid.xyz/info");
  });

  it("can be pointed at the testnet api for spikes only", async () => {
    const fetchImpl = stubFetch(EXISTS);
    await preflightRecipient({
      network: "devnet",
      address: ADDRESS,
      fetchImpl,
      queryOwnNetwork: true,
    });
    const [url] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string];
    expect(url).toBe("https://api.hyperliquid-testnet.xyz/info");
  });
});

describe("preflightRecipient — activation fee detection", () => {
  it("does NOT flag an existing account that has only ever received", async () => {
    // The regression this pins. `!userHasSentTx` is a pure false positive: an
    // account that exists and has received but never sent reports
    // userHasSentTx:false while owing nothing, and that is the product's whole
    // premise — the user funds the account they already trade from. Deriving
    // from it made buildBridgePlan subtract a 1 USDC fee Hyperliquid will not
    // charge, quoting the user 1 USDC low.
    const proof = await preflightRecipient({
      network: "mainnet",
      address: ADDRESS,
      fetchImpl: stubFetch({
        userExists: true,
        isSanctioned: false,
        fee: "0.0",
        userHasSentTx: false,
      }),
    });
    expect(proof.recipientIsNew).toBe(false);
  });

  it("flags an account Hyperliquid quotes a positive fee for", async () => {
    // `fee` is the authority: live preTransferCheck returns "1.0" exactly when
    // the account does not exist. Drives the deduction in @lethe/cctp.
    const proof = await preflightRecipient({
      network: "mainnet",
      address: ADDRESS,
      fetchImpl: stubFetch({ ...EXISTS, fee: "1.0" }),
    });
    expect(proof.recipientIsNew).toBe(true);
  });

  it("falls back to userHasSentTx only when fee is absent", async () => {
    const proof = await preflightRecipient({
      network: "mainnet",
      address: ADDRESS,
      fetchImpl: stubFetch({ userExists: true, isSanctioned: false, userHasSentTx: false }),
    });
    expect(proof.recipientIsNew).toBe(true);
  });
});

describe("deriveRecipientIsNew", () => {
  const base: PreTransferCheck = EXISTS;

  it("reads the quoted fee in preference to userHasSentTx", () => {
    // Both directions, so neither field can be quietly promoted back.
    expect(deriveRecipientIsNew({ ...base, fee: "1.0", userHasSentTx: true })).toBe(true);
    expect(deriveRecipientIsNew({ ...base, fee: "0.0", userHasSentTx: false })).toBe(false);
  });

  it("treats a zero fee as nothing owed regardless of its spelling", () => {
    expect(deriveRecipientIsNew({ ...base, fee: "0" })).toBe(false);
    expect(deriveRecipientIsNew({ ...base, fee: "0.000000" })).toBe(false);
  });

  it("falls back to userHasSentTx when fee is missing or unparseable", () => {
    expect(
      deriveRecipientIsNew({ userExists: true, isSanctioned: false, userHasSentTx: false }),
    ).toBe(true);
    expect(
      deriveRecipientIsNew({ userExists: true, isSanctioned: false, userHasSentTx: true }),
    ).toBe(false);
    // Over-estimating the fee quotes slightly low, which is the safe direction.
    expect(deriveRecipientIsNew({ ...base, fee: "not-a-number", userHasSentTx: false })).toBe(true);
  });
});

describe("tryPreflightRecipient", () => {
  it("returns ok:false instead of throwing", async () => {
    const result = await tryPreflightRecipient({
      network: "mainnet",
      address: ADDRESS,
      fetchImpl: stubFetch({ ...EXISTS, userExists: false }),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/does not exist/);
  });

  it("returns the proof on success", async () => {
    const result = await tryPreflightRecipient({
      network: "mainnet",
      address: ADDRESS,
      fetchImpl: stubFetch(EXISTS),
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.proof.recipientExists).toBe(true);
  });
});
