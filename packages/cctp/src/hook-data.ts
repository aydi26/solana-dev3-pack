/**
 * `cctp-forward` hook data encoding for HyperCore deposits.
 *
 * This is the byte-exact payload that tells Circle's `CctpForwarder` contract on
 * HyperEVM to push a freshly minted USDC balance into a HyperCore account.
 *
 * It is NOT ABI encoding. Do not reach for `encodeAbiParameters` — the layout is
 * fixed-offset and positional:
 *
 * ```
 * offset (hex chars) | bytes | field                    | type
 * -------------------|-------|--------------------------|--------
 *   0 –  47          |  24   | magicBytes               | bytes24   "cctp-forward" + zero padding
 *  48 –  55          |   4   | version                  | uint32    always 0
 *  56 –  63          |   4   | dataLength               | uint32    0x18 (24) when a recipient follows, else 0
 *  64 – 103          |  20   | hyperCoreMintRecipient   | address   EVM address of the HyperCore account
 * 104 – 111          |   4   | hyperCoreDestinationDex  | uint32    0 = perps, 0xFFFFFFFF = spot
 * ```
 *
 * @source https://developers.circle.com/cctp/howtos/transfer-usdc-from-solana-to-hypercore
 * @source https://developers.circle.com/cctp/howtos/transfer-usdc-from-arbitrum-to-hypercore
 */

import { CCTP_FORWARD_MAGIC, HYPERCORE_DEX } from "@silentrail/config";

export class HookDataError extends Error {
  override readonly name = "HookDataError";
}

/** Byte offsets, in hex characters (two per byte), for assertions and tests. */
export const HOOK_DATA_LAYOUT = {
  MAGIC: { start: 0, end: 48 },
  VERSION: { start: 48, end: 56 },
  DATA_LENGTH: { start: 56, end: 64 },
  RECIPIENT: { start: 64, end: 104 },
  DEX: { start: 104, end: 112 },
} as const;

/** Length in hex characters of a hook payload with a recipient (56 bytes). */
export const HOOK_DATA_LENGTH_WITH_RECIPIENT = 112;
/** Length in hex characters of a bare hook payload, no recipient (32 bytes). */
export const HOOK_DATA_LENGTH_BARE = 64;

export interface ForwardHookOptions {
  /**
   * The HyperCore account to credit, as a 20-byte EVM address.
   *
   * Omit to produce a bare forward hook, which lets the forwarder fall back to
   * the message's own mint recipient. We always pass it explicitly — the bare
   * form is supported for completeness, not used by SilentRail.
   */
  hyperCoreMintRecipient?: string;
  /**
   * Which HyperCore balance to credit. Defaults to perps, matching the
   * protocol default.
   */
  hyperCoreDestinationDex?: number;
}

/**
 * Encode the `hookData` argument for `depositForBurnWithHook`.
 *
 * @returns a `0x`-prefixed hex string
 *
 * @example
 * encodeForwardHookData({ hyperCoreMintRecipient: "0x1234...abcd" })
 */
export function encodeForwardHookData(options: ForwardHookOptions = {}): string {
  const { hyperCoreMintRecipient, hyperCoreDestinationDex = HYPERCORE_DEX.PERPS } = options;

  // 24-byte magic: ASCII "cctp-forward" then zero-padded to the right.
  const magicHex = Buffer.from(CCTP_FORWARD_MAGIC, "utf-8")
    .toString("hex")
    .padEnd(HOOK_DATA_LAYOUT.MAGIC.end, "0");

  const version = "00000000";

  if (hyperCoreMintRecipient == null) {
    // No recipient payload: dataLength is zero and the message ends here.
    return `0x${magicHex}${version}00000000`;
  }

  if (!isEvmAddress(hyperCoreMintRecipient)) {
    throw new HookDataError(
      `hyperCoreMintRecipient must be a 20-byte 0x address, got "${hyperCoreMintRecipient}".`,
    );
  }

  if (
    !Number.isInteger(hyperCoreDestinationDex) ||
    hyperCoreDestinationDex < 0 ||
    hyperCoreDestinationDex > 0xffffffff
  ) {
    throw new HookDataError(
      `hyperCoreDestinationDex must be a uint32, got ${hyperCoreDestinationDex}.`,
    );
  }

  // 0x18 == 24 == the number of bytes that follow (20 address + 4 dex).
  const dataLength = "00000018";
  const address = hyperCoreMintRecipient.slice(2).toLowerCase();
  const dex = (hyperCoreDestinationDex >>> 0).toString(16).padStart(8, "0");

  return `0x${magicHex}${version}${dataLength}${address}${dex}`;
}

/**
 * Decode a hook payload back into its fields.
 *
 * Exists so that the CLI and the UI can show a human what they are about to
 * sign, and so that a spike can assert on what actually went on chain. Round-trip
 * tested against `encodeForwardHookData`.
 */
export function decodeForwardHookData(hookData: string): {
  magic: string;
  version: number;
  dataLength: number;
  hyperCoreMintRecipient: string | null;
  hyperCoreDestinationDex: number | null;
} {
  const hex = hookData.startsWith("0x") ? hookData.slice(2) : hookData;

  if (hex.length !== HOOK_DATA_LENGTH_BARE && hex.length !== HOOK_DATA_LENGTH_WITH_RECIPIENT) {
    throw new HookDataError(
      `Unexpected hook data length: ${hex.length} hex chars. ` +
        `Expected ${HOOK_DATA_LENGTH_BARE} (bare) or ${HOOK_DATA_LENGTH_WITH_RECIPIENT} (with recipient).`,
    );
  }

  const slice = (f: { start: number; end: number }) => hex.slice(f.start, f.end);

  const magic = Buffer.from(slice(HOOK_DATA_LAYOUT.MAGIC), "hex")
    .toString("utf-8")
    .replace(/\0+$/, "");
  const version = Number.parseInt(slice(HOOK_DATA_LAYOUT.VERSION), 16);
  const dataLength = Number.parseInt(slice(HOOK_DATA_LAYOUT.DATA_LENGTH), 16);

  if (dataLength === 0) {
    return {
      magic,
      version,
      dataLength,
      hyperCoreMintRecipient: null,
      hyperCoreDestinationDex: null,
    };
  }

  return {
    magic,
    version,
    dataLength,
    hyperCoreMintRecipient: `0x${slice(HOOK_DATA_LAYOUT.RECIPIENT)}`,
    hyperCoreDestinationDex: Number.parseInt(slice(HOOK_DATA_LAYOUT.DEX), 16),
  };
}

/** True for a well-formed 20-byte hex address. Case-insensitive, no checksum check. */
export function isEvmAddress(value: string): boolean {
  return /^0x[0-9a-fA-F]{40}$/.test(value);
}
