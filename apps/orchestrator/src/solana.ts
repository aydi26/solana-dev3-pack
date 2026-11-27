/**
 * Signing and submission helpers for the two Solana transactions the
 * orchestrator produces (steps 4 and 5).
 *
 * The MagicBlock API is "build, don't send": every mutating endpoint returns an
 * unsigned base64 transaction plus the signers it needs. So the shape of this
 * module is: deserialise, sign, re-serialise, hand back to the caller to submit.
 *
 * Includes a small base58 encoder. `@solana/web3.js` does not export one, and
 * the challenge/login handshake needs a base58 *signature* (64 bytes), which
 * `PublicKey.toBase58` cannot produce because it only accepts 32. Twenty lines
 * of pure arithmetic beats adding a dependency to this service, and it is unit
 * tested against `Keypair.publicKey.toBase58()`.
 */

import { Transaction, VersionedTransaction, type Keypair } from "@solana/web3.js";
import type { BuiltTransaction } from "@lethe/magicblock";
import { ed25519 } from "@noble/curves/ed25519";
import { StepError, type Step } from "@lethe/core";

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** Bitcoin-flavoured base58, the encoding Solana uses for keys and signatures. */
export function encodeBase58(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";

  const digits: number[] = [];
  for (const byte of bytes) {
    let carry = byte;
    for (let index = 0; index < digits.length; index += 1) {
      carry += (digits[index] ?? 0) * 256;
      digits[index] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }

  let out = "";
  // Leading zero bytes are significant and encode as "1".
  for (const byte of bytes) {
    if (byte !== 0) break;
    out += "1";
  }
  for (let index = digits.length - 1; index >= 0; index -= 1) {
    out += BASE58_ALPHABET[digits[index] ?? 0];
  }
  return out;
}

/**
 * Sign an arbitrary message with a Solana keypair and return base58.
 *
 * Used for the MagicBlock challenge → sign → login handshake. We sign the UTF-8
 * bytes of the challenge string; whether the API expects raw bytes instead is
 * **OQ-1** and unresolved, so a 401 from `login` means "we guessed the encoding
 * wrong", not "the balance is zero".
 */
export function signMessageBase58(keypair: Keypair, message: string): string {
  // A Solana secret key is seed(32) || publicKey(32); ed25519 wants the seed.
  const seed = keypair.secretKey.slice(0, 32);
  return encodeBase58(ed25519.sign(new TextEncoder().encode(message), seed));
}

/**
 * Sign a built transaction and return it base64-encoded, ready to submit.
 *
 * Refuses when the fee payer is one of the signers' own fresh wallets. That is
 * requirement 5 enforced rather than asserted: the fresh wallet has no SOL, has
 * never had any, and must never be given any — so a transaction that expects it
 * to pay is a bug that would either fail on chain or, worse, be "fixed" later by
 * someone sending it SOL and destroying the privacy property. See ADR-0004.
 */
export function signBuiltTransaction(
  built: BuiltTransaction,
  signers: Keypair[],
  options: { step: Step; mustNotPayFees?: string },
): string {
  const raw = Buffer.from(built.transactionBase64, "base64");

  try {
    if (built.version === "v0") {
      const transaction = VersionedTransaction.deserialize(raw);
      const feePayer = transaction.message.staticAccountKeys[0]?.toBase58();
      assertNotFeePayer(feePayer, options);
      transaction.sign(signers);
      return Buffer.from(transaction.serialize()).toString("base64");
    }

    const transaction = Transaction.from(raw);
    assertNotFeePayer(transaction.feePayer?.toBase58(), options);
    transaction.partialSign(...signers);
    return transaction.serialize({ requireAllSignatures: false }).toString("base64");
  } catch (cause) {
    if (cause instanceof StepError) throw cause;
    throw new StepError(
      `Could not sign the ${built.kind} transaction: ${cause instanceof Error ? cause.message : String(cause)}`,
      options.step,
      { cause },
    );
  }
}

function assertNotFeePayer(
  feePayer: string | undefined,
  options: { step: Step; mustNotPayFees?: string },
): void {
  if (!options.mustNotPayFees || !feePayer) return;
  if (feePayer === options.mustNotPayFees) {
    throw new StepError(
      "The fresh wallet is the fee payer on this transaction. It holds no SOL and must " +
        "never be funded — the orchestrator pays for everything it signs.",
      options.step,
      {
        recoverable: true,
        hint:
          "Use gasless mode so MagicBlock's relay pays, or set the sponsor as fee payer. " +
          "See docs/adr/0004-fresh-recipient-wallet-strategy.md.",
      },
    );
  }
}
