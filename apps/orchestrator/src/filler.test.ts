/**
 * The filler route's building blocks. Offline: Hyperliquid is a stubbed
 * `fetch`, the base layer a fake RPC.
 */

import { Keypair, PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { USDC_MINT } from "@lethe/config";
import { StepError } from "@lethe/core";
import { associatedTokenAddress } from "./faucet.js";
import {
  buildSettlementTransaction,
  fillerPreflight,
  fillerQuote,
  waitForDelivery,
} from "./filler.js";

const DESTINATION = "0x1111111111111111111111111111111111111111";
const FILLER = "0x2222222222222222222222222222222222222222";

/** Answers Hyperliquid info requests from a table. Records what was asked. */
function hyperliquid(state: { exists: boolean; accountValue: string; sanctioned?: boolean }) {
  const asked: { url: string; body: Record<string, unknown> }[] = [];
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    asked.push({ url: String(url), body });
    const answer =
      body.type === "preTransferCheck"
        ? {
            userExists: state.exists,
            isSanctioned: state.sanctioned ?? false,
            fee: "1.0",
            userHasSentTx: false,
          }
        : // What a usdSend can move. Account value is deliberately different.
          { marginSummary: { accountValue: "999.0" }, withdrawable: state.accountValue };
    return new Response(JSON.stringify(answer), { status: 200 });
  }) as typeof fetch;
  return { fetchImpl, asked };
}

describe("fillerQuote", () => {
  it("forwards the amount minus the flat fee, with no CCTP fee", () => {
    expect(fillerQuote(5_000_000n, 100_000n)).toEqual({
      maxFee: "0",
      netAmount: "4900000",
      estimatedCredited: "4900000",
    });
  });

  it("refuses a fee that leaves nothing to forward", () => {
    expect(() => fillerQuote(5_000_000n, 5_000_000n)).toThrow(StepError);
  });
});

describe("fillerPreflight", () => {
  const base = { network: "devnet" as const, destination: DESTINATION, filler: FILLER };

  it("passes when the destination exists and the filler can pay", async () => {
    const { fetchImpl, asked } = hyperliquid({ exists: true, accountValue: "50.0" });
    const result = await fillerPreflight({
      ...base,
      netAmount: 5_000_000n,
      allowUnready: false,
      fetchImpl,
    });
    expect(result).toMatchObject({ destinationExists: true, funded: true, warnings: [] });
    expect(result.inventory).toBe(50_000_000n);
    // Testnet, not mainnet: the filler pays on the network we run on.
    expect(asked.every((request) => request.url.includes("testnet"))).toBe(true);
    // The filler is the real sender, so it is the `source` of the check.
    expect(asked[0]?.body).toMatchObject({ user: DESTINATION, source: FILLER });
  });

  it("refuses a destination Hyperliquid has never seen, before anyone signs", async () => {
    const { fetchImpl } = hyperliquid({ exists: false, accountValue: "50.0" });
    await expect(
      fillerPreflight({ ...base, netAmount: 5_000_000n, allowUnready: false, fetchImpl }),
    ).rejects.toThrow(/does not exist on Hyperliquid testnet/);
  });

  it("refuses a fill the filler cannot pay", async () => {
    const { fetchImpl } = hyperliquid({ exists: true, accountValue: "4.99" });
    await expect(
      fillerPreflight({ ...base, netAmount: 5_000_000n, allowUnready: false, fetchImpl }),
    ).rejects.toThrow(/can send 4.99 USDC/);
  });

  it("downgrades both to warnings on devnet when allowed", async () => {
    const { fetchImpl } = hyperliquid({ exists: false, accountValue: "0.0" });
    const result = await fillerPreflight({
      ...base,
      netAmount: 5_000_000n,
      allowUnready: true,
      fetchImpl,
    });
    expect(result.funded).toBe(false);
    expect(result.destinationExists).toBe(false);
    expect(result.warnings).toHaveLength(2);
  });

  it("never relaxes on mainnet", async () => {
    const { fetchImpl } = hyperliquid({ exists: false, accountValue: "0.0" });
    await expect(
      fillerPreflight({
        ...base,
        network: "mainnet",
        netAmount: 5_000_000n,
        allowUnready: true,
        fetchImpl,
      }),
    ).rejects.toThrow(StepError);
  });

  it("refuses a sanctioned destination even when relaxed", async () => {
    const { fetchImpl } = hyperliquid({ exists: true, accountValue: "50.0", sanctioned: true });
    await expect(
      fillerPreflight({ ...base, netAmount: 5_000_000n, allowUnready: true, fetchImpl }),
    ).rejects.toThrow(/sanctioned/);
  });

  it("refuses the filler as its own destination", async () => {
    const { fetchImpl } = hyperliquid({ exists: true, accountValue: "50.0" });
    await expect(
      fillerPreflight({
        ...base,
        destination: FILLER.toUpperCase().replace("0X", "0x"),
        netAmount: 5_000_000n,
        allowUnready: false,
        fetchImpl,
      }),
    ).rejects.toThrow(/filler's own/);
  });
});

describe("waitForDelivery", () => {
  const owner = Keypair.generate().publicKey;
  const ata = associatedTokenAddress(owner, new PublicKey(USDC_MINT.devnet));
  const sleep = () => Promise.resolve();

  it("treats a missing token account as not delivered yet, then returns the balance", async () => {
    const answers: (string | Error)[] = [new Error("could not find account"), "0", "5000000"];
    const asked: string[] = [];
    const rpc = {
      getTokenAccountBalance: async (address: PublicKey) => {
        asked.push(address.toBase58());
        const next = answers.shift() ?? "5000000";
        if (next instanceof Error) throw next;
        return { value: { amount: next } };
      },
    };
    const balance = await waitForDelivery({
      rpc,
      owner,
      network: "devnet",
      amount: 5_000_000n,
      timeoutMs: 1_000,
      intervalMs: 10,
      sleep,
    });
    expect(balance).toBe(5_000_000n);
    // The fresh wallet's USDC ATA, which is what the settlement debits.
    expect(new Set(asked)).toEqual(new Set([ata.toBase58()]));
  });

  it("gives up with a recoverable step 4 error that says where the money is", async () => {
    const rpc = { getTokenAccountBalance: async () => ({ value: { amount: "1000000" } }) };
    const failure = await waitForDelivery({
      rpc,
      owner,
      network: "devnet",
      amount: 5_000_000n,
      timeoutMs: 30,
      intervalMs: 10,
      sleep,
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(StepError);
    expect((failure as StepError).step).toBe("unshield");
    expect((failure as StepError).message).toMatch(/holds 1 USDC/);
    expect((failure as StepError).recoverable).toBe(true);
  });
});

describe("buildSettlementTransaction", () => {
  const fresh = Keypair.generate();
  const sponsor = Keypair.generate();
  const filler = Keypair.generate().publicKey;
  const mint = new PublicKey(USDC_MINT.devnet);
  const args = {
    network: "devnet" as const,
    fresh: fresh.publicKey,
    sponsor: sponsor.publicKey,
    filler,
    amount: 5_000_000n,
    recentBlockhash: Keypair.generate().publicKey.toBase58(),
  };

  it("makes the sponsor the fee payer, so the fresh wallet never needs SOL (ADR-0004)", () => {
    const transaction = buildSettlementTransaction(args);
    expect(transaction.feePayer?.equals(sponsor.publicKey)).toBe(true);
  });

  it("moves exactly the amount from the fresh wallet's ATA to the filler's", () => {
    const transaction = buildSettlementTransaction(args);
    const [createAta, transfer] = transaction.instructions;

    // The filler's ATA is created idempotently, paid by the sponsor.
    expect(createAta?.keys[0]?.pubkey.equals(sponsor.publicKey)).toBe(true);
    expect(createAta?.keys[1]?.pubkey.equals(associatedTokenAddress(filler, mint))).toBe(true);

    expect(transfer?.keys[0]?.pubkey.equals(associatedTokenAddress(fresh.publicKey, mint))).toBe(
      true,
    );
    expect(transfer?.keys[2]?.pubkey.equals(associatedTokenAddress(filler, mint))).toBe(true);
    expect(transfer?.keys[3]?.pubkey.equals(fresh.publicKey)).toBe(true);
    expect(transfer?.keys[3]?.isSigner).toBe(true);
    expect(transfer?.data.readBigUInt64LE(1)).toBe(5_000_000n);
    expect(transfer?.data.readUInt8(9)).toBe(6);
  });

  it("is signable by exactly the sponsor and the fresh wallet", () => {
    const transaction = buildSettlementTransaction(args);
    transaction.sign(sponsor, fresh);
    expect(transaction.verifySignatures()).toBe(true);
    expect(transaction.signatures.map((entry) => entry.publicKey.toBase58()).sort()).toEqual(
      [sponsor.publicKey.toBase58(), fresh.publicKey.toBase58()].sort(),
    );
  });

  it("refuses a fresh wallet paying for its own settlement", () => {
    expect(() => buildSettlementTransaction({ ...args, sponsor: fresh.publicKey })).toThrow(
      StepError,
    );
  });
});
