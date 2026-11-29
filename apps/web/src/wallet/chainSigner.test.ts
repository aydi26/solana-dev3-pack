import { describe, expect, it } from "vitest";
import { Keypair, MessageV0, SystemProgram, VersionedTransaction } from "@solana/web3.js";
import type { Transaction } from "@solana/web3.js";
import type { Adapter } from "@solana/wallet-adapter-base";
import { chainFor, chainPinnedSigner } from "./chainSigner.js";

const USER = Keypair.generate();

function v0(): VersionedTransaction {
  const message = MessageV0.compile({
    payerKey: USER.publicKey,
    recentBlockhash: "11111111111111111111111111111111",
    instructions: [
      SystemProgram.transfer({ fromPubkey: USER.publicKey, toPubkey: USER.publicKey, lamports: 1 }),
    ],
  });
  return new VersionedTransaction(message);
}

/** A Wallet Standard wallet as the adapter exposes it on `.wallet`. */
function standardAdapter(seen: { chain?: string }[]): Adapter {
  const account = { address: USER.publicKey.toBase58(), features: ["solana:signTransaction"] };
  return {
    wallet: {
      accounts: [account],
      features: {
        "solana:signTransaction": {
          signTransaction: async (...inputs: { transaction: Uint8Array; chain?: string }[]) =>
            inputs.map((input) => {
              seen.push({ chain: input.chain });
              const transaction = VersionedTransaction.deserialize(input.transaction);
              transaction.sign([USER]);
              return { signedTransaction: transaction.serialize() };
            }),
        },
      },
    },
  } as unknown as Adapter;
}

describe("chainPinnedSigner", () => {
  it("names the build's chain to the wallet", async () => {
    const seen: { chain?: string }[] = [];
    const sign = chainPinnedSigner(standardAdapter(seen), USER.publicKey, "devnet");
    expect(sign).not.toBeNull();

    const signed = await sign!(v0());

    expect(seen).toEqual([{ chain: "solana:devnet" }]);
    expect(signed).toBeInstanceOf(VersionedTransaction);
    expect(signed.signatures[0]?.some((byte) => byte !== 0)).toBe(true);
  });

  it("is null for an adapter that is not a Wallet Standard one", () => {
    const legacy = { signTransaction: async (t: Transaction) => t } as unknown as Adapter;
    expect(chainPinnedSigner(legacy, USER.publicKey, "devnet")).toBeNull();
    expect(chainPinnedSigner(null, USER.publicKey, "devnet")).toBeNull();
  });

  it("refuses when the connected account has left the wallet", async () => {
    const adapter = standardAdapter([]);
    const sign = chainPinnedSigner(adapter, Keypair.generate().publicKey, "devnet");
    await expect(sign!(v0())).rejects.toThrow(/no longer available/);
  });

  it("maps the network to its Wallet Standard chain", () => {
    expect(chainFor("devnet")).toBe("solana:devnet");
    expect(chainFor("mainnet")).toBe("solana:mainnet");
  });
});
