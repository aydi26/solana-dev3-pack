/**
 * Sign with the chain named, not guessed.
 *
 * `StandardWalletAdapter.signTransaction` calls the wallet's
 * `solana:signTransaction` feature WITHOUT a `chain`, so the wallet falls back
 * to whatever network its own settings point at. Our transaction is a devnet
 * v0 transaction with an address lookup table that exists on devnet only
 * (checked 2026-11-29: absent on testnet and mainnet). A wallet left on
 * mainnet cannot resolve the table and Phantom answers `-32603 Unexpected
 * error` after the user has approved — which is what a teammate hit live.
 *
 * The Wallet Standard input takes an optional `chain` for exactly this. This
 * module calls the feature directly with the build's chain, and falls back to
 * the adapter's own method for wallets that are not Wallet Standard ones.
 */

import { VersionedTransaction, type PublicKey, type Transaction } from "@solana/web3.js";
import type { Adapter } from "@solana/wallet-adapter-base";
import type { Network } from "@lethe/config";

type AnyTransaction = Transaction | VersionedTransaction;

interface StandardAccount {
  address: string;
  features: readonly string[];
}

interface SignTransactionFeature {
  signTransaction(
    ...inputs: { account: StandardAccount; transaction: Uint8Array; chain?: string }[]
  ): Promise<readonly { signedTransaction: Uint8Array }[]>;
}

interface StandardWalletLike {
  accounts: readonly StandardAccount[];
  features: Record<string, unknown>;
}

const SIGN_TRANSACTION = "solana:signTransaction";

export function chainFor(network: Network): string {
  return network === "mainnet" ? "solana:mainnet" : "solana:devnet";
}

/**
 * A `signTransaction` that names the chain, or `null` when the adapter is not
 * a Wallet Standard one (the caller then keeps the adapter's own method).
 *
 * Versioned transactions only: a legacy transaction carries no lookup table,
 * so the chain does not change how it is read, and the adapter's own path is
 * kept for it.
 */
export function chainPinnedSigner(
  adapter: Adapter | null | undefined,
  publicKey: PublicKey,
  network: Network,
): (<T extends AnyTransaction>(transaction: T) => Promise<T>) | null {
  const standard = (adapter as { wallet?: StandardWalletLike } | null | undefined)?.wallet;
  const feature = standard?.features?.[SIGN_TRANSACTION] as SignTransactionFeature | undefined;
  if (!standard || !feature || typeof feature.signTransaction !== "function") return null;

  const chain = chainFor(network);
  return async <T extends AnyTransaction>(transaction: T): Promise<T> => {
    if (!(transaction instanceof VersionedTransaction)) {
      const own = adapter && "signTransaction" in adapter ? adapter.signTransaction : undefined;
      if (typeof own !== "function") throw new Error("This wallet cannot sign a transaction.");
      return (await own.call(adapter, transaction)) as T;
    }
    const account = standard.accounts.find((entry) => entry.address === publicKey.toBase58());
    if (!account) throw new Error("The connected account is no longer available in the wallet.");
    const [output] = await feature.signTransaction({
      account,
      transaction: transaction.serialize(),
      chain,
    });
    if (!output) throw new Error("The wallet returned no signed transaction.");
    return VersionedTransaction.deserialize(output.signedTransaction) as T;
  };
}
