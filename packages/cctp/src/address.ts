/**
 * Address conversion between Solana base58 and the 32-byte values CCTP expects.
 *
 * CCTP is chain-agnostic: every address in a message is a `bytes32`. An EVM
 * address is 20 bytes, so it is LEFT-padded with 12 zero bytes. A Solana pubkey
 * is already 32 bytes, so it maps directly.
 *
 * @source https://developers.circle.com/cctp/references/solana-programs
 */

import { PublicKey } from "@solana/web3.js";
import { isEvmAddress } from "./hook-data.js";

export class AddressError extends Error {
  override readonly name = "AddressError";
}

/**
 * Convert an EVM address to the 32-byte `PublicKey` form that the Solana CCTP
 * program accepts for `mintRecipient` and `destinationCaller`.
 *
 * Left-pads with 12 zero bytes, matching Circle's documented conversion.
 *
 * This is how the `CctpForwarder` contract address on HyperEVM gets passed into
 * a Solana instruction. Getting it wrong strands funds permanently, so the
 * input is validated rather than coerced.
 */
export function evmAddressToSolanaPubkey(address: string): PublicKey {
  if (!isEvmAddress(address)) {
    throw new AddressError(`Expected a 20-byte 0x address, got "${address}".`);
  }
  const hex = address.slice(2).toLowerCase();
  // 12 zero bytes of left padding + 20 address bytes = 32 bytes.
  return new PublicKey(Buffer.from(`${"00".repeat(12)}${hex}`, "hex"));
}

/** Convert a 32-byte Solana pubkey to its `0x` hex form, for CCTP message fields. */
export function solanaPubkeyToHex(pubkey: PublicKey | string): string {
  const key = typeof pubkey === "string" ? new PublicKey(pubkey) : pubkey;
  return `0x${Buffer.from(key.toBytes()).toString("hex")}`;
}

/**
 * Recover an EVM address from a 32-byte CCTP field.
 *
 * Throws if the top 12 bytes are not zero — that would mean the field holds a
 * genuine 32-byte key (a Solana address) rather than a padded EVM one, and
 * silently truncating it would hide a real bug.
 */
export function solanaPubkeyToEvmAddress(pubkey: PublicKey | string): string {
  const key = typeof pubkey === "string" ? new PublicKey(pubkey) : pubkey;
  const bytes = key.toBytes();
  const padding = bytes.subarray(0, 12);
  if (padding.some((b) => b !== 0)) {
    throw new AddressError(
      `Not a padded EVM address: the first 12 bytes are non-zero (${Buffer.from(padding).toString("hex")}). ` +
        "This looks like a real 32-byte key.",
    );
  }
  return `0x${Buffer.from(bytes.subarray(12)).toString("hex")}`;
}
