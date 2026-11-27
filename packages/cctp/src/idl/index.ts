/**
 * Vendored Anchor IDL for `TokenMessengerMinterV2`.
 *
 * `token_messenger_minter_v2.json` is Circle's own published IDL, copied
 * verbatim (prettier reformats the whitespace; no key, value, or ordering is
 * changed). It is here for two reasons:
 *
 *   1. It documents the authoritative account order and the exact Borsh field
 *      order of `DepositForBurnWithHookParams`. The TypeScript example in
 *      Circle's repo passes an *object literal* whose key order differs from
 *      the on-chain struct — harmless for Anchor, fatal for a hand-rolled
 *      encoder. The IDL, not the example, is the source of truth.
 *
 *   2. It is a test oracle. `instruction.test.ts` asserts that the account
 *      list we emit matches `deposit_for_burn_with_hook` in this file — name
 *      for name, in order, with the same signer/writable flags — so a future
 *      IDL refresh that changes the layout fails the suite instead of
 *      stranding money.
 *
 * We deliberately do NOT depend on `@coral-xyz/anchor`. The instruction is a
 * fixed 18-account list and a 156-byte Borsh payload; hand-encoding it keeps
 * this package dependency-light and keeps every test offline. The IDL stays as
 * the thing we check ourselves against.
 *
 * @source https://github.com/circlefin/solana-cctp-contracts — `examples/target/idl/token_messenger_minter_v2.json`
 * @source https://github.com/circlefin/solana-cctp-contracts — `programs/v2/token-messenger-minter-v2/src/`
 * @license Apache-2.0, Copyright (c) 2025 Circle Internet Financial LTD
 * @confidence VERIFIED — program address, discriminator and PDA seeds in this
 *             file were cross-checked against the Rust sources and against the
 *             live accounts on Solana devnet and mainnet. See `pdas.ts`.
 */

import TOKEN_MESSENGER_MINTER_V2_IDL from "./token_messenger_minter_v2.json";

export { TOKEN_MESSENGER_MINTER_V2_IDL };

/** Minimal shape of the bits of the IDL we actually read. */
export interface IdlAccountEntry {
  name: string;
  writable?: boolean;
  signer?: boolean;
  address?: string;
}

export interface IdlInstructionEntry {
  name: string;
  discriminator: number[];
  accounts: IdlAccountEntry[];
}

/** Look up an instruction in the vendored IDL. Throws if the name is unknown. */
export function idlInstruction(name: string): IdlInstructionEntry {
  const found = (TOKEN_MESSENGER_MINTER_V2_IDL.instructions as IdlInstructionEntry[]).find(
    (ix) => ix.name === name,
  );
  if (!found) {
    throw new Error(`No instruction "${name}" in the vendored TokenMessengerMinterV2 IDL.`);
  }
  return found;
}
