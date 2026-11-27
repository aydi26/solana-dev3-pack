/**
 * Program-derived addresses for CCTP V2 on Solana.
 *
 * PORTED, NOT RE-DERIVED. Every seed below comes from one of two authoritative
 * places and was then checked against the live accounts on chain:
 *
 *   - Circle's reference example, `examples/utils.ts` → `getDepositForBurnPdas`
 *     and `examples/v2/utilsV2.ts`.
 *   - The Anchor constraints in Circle's own program sources, which are what
 *     the runtime actually enforces.
 *
 * ## The seed that was most likely to be wrong
 *
 * `remote_token_messenger` is seeded by the destination domain rendered as a
 * **decimal ASCII string**, not as a `u32`. For HyperEVM (domain 19) the second
 * seed is therefore the two bytes `0x31 0x39` — `"19"`.
 *
 * ```rust
 * seeds = [b"remote_token_messenger", params.domain.to_string().as_bytes()]
 * ```
 *
 * A `u32` LE encoding — the intuitive guess — produces a completely different
 * address, and the burn would fail with `AccountNotInitialized` (not with
 * anything that says "wrong seed"). This is settled, not assumed: see
 * `pdas.test.ts`, which pins the resulting address, and the on-chain evidence
 * recorded there.
 *
 * ## Seed table
 *
 * | account                  | program               | seeds                                  |
 * | ------------------------ | --------------------- | -------------------------------------- |
 * | `message_transmitter`    | MessageTransmitterV2  | `["message_transmitter"]`              |
 * | `token_messenger`        | TokenMessengerMinterV2| `["token_messenger"]`                  |
 * | `token_minter`           | TokenMessengerMinterV2| `["token_minter"]`                     |
 * | `sender_authority_pda`   | TokenMessengerMinterV2| `["sender_authority"]`                 |
 * | `local_token`            | TokenMessengerMinterV2| `["local_token", mint]`                |
 * | `remote_token_messenger` | TokenMessengerMinterV2| `["remote_token_messenger", "<dom>"]`  |
 * | `denylist_account`       | TokenMessengerMinterV2| `["denylist_account", owner]`          |
 * | `event_authority`        | TokenMessengerMinterV2| `["__event_authority"]`                |
 *
 * `sender_authority_pda`, `denylist_account` and `event_authority` are
 * **expected not to exist** as allocated accounts:
 *
 *   - `sender_authority_pda` is an empty PDA used only as a CPI signer. The
 *     program reads its bump from `token_messenger.authority_bump`, which on
 *     devnet and mainnet equals the canonical bump this module derives (254).
 *   - `event_authority` is Anchor's `#[event_cpi]` self-CPI signer, likewise
 *     never allocated.
 *   - `denylist_account` existing is precisely what marks an account as
 *     denylisted. The burn requires its data length to be zero, i.e. absent.
 *
 * @source https://github.com/circlefin/solana-cctp-contracts/blob/master/examples/utils.ts
 * @source https://github.com/circlefin/solana-cctp-contracts/blob/master/examples/v2/solana.ts
 * @source https://github.com/circlefin/solana-cctp-contracts/blob/master/programs/v2/token-messenger-minter-v2/src/token_messenger_v2/instructions/add_remote_token_messenger.rs
 * @source https://developers.circle.com/cctp/references/solana-programs
 */

import { PublicKey } from "@solana/web3.js";
import { CCTP_SOLANA_PROGRAMS } from "@lethe/config";

export class PdaError extends Error {
  override readonly name = "PdaError";
}

// ---------------------------------------------------------------------------
// Program IDs
// ---------------------------------------------------------------------------

/**
 * `MessageTransmitterV2`. Same address on devnet and mainnet.
 *
 * @source @lethe/config · pinned in the vendored IDL as the required address of
 *         the `message_transmitter_program` account.
 */
export const MESSAGE_TRANSMITTER_V2_PROGRAM_ID = new PublicKey(
  CCTP_SOLANA_PROGRAMS.MESSAGE_TRANSMITTER_V2,
);

/**
 * `TokenMessengerMinterV2`. Same address on devnet and mainnet.
 *
 * @source @lethe/config · equals `address` in the vendored IDL.
 */
export const TOKEN_MESSENGER_MINTER_V2_PROGRAM_ID = new PublicKey(
  CCTP_SOLANA_PROGRAMS.TOKEN_MESSENGER_MINTER_V2,
);

/**
 * Classic SPL Token program.
 *
 * CCTP V2 pins this: the vendored IDL declares `token_program` with a fixed
 * `address`, so a **Token-2022 mint cannot be burned through CCTP V2 on
 * Solana**. Both USDC mints we use are classic SPL Token mints, so this is a
 * non-issue in practice — but it is the reason we never reach for
 * `TOKEN_2022_PROGRAM_ID` here.
 *
 * @source the vendored IDL, `deposit_for_burn_with_hook` → `token_program.address`
 * @confidence VERIFIED — asserted against the IDL in `instruction.test.ts`.
 */
export const TOKEN_PROGRAM_ID = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");

/**
 * SPL Associated Token Account program. Used only to derive the owner's USDC
 * account; the CCTP instruction itself never references it.
 *
 * @source https://spl.solana.com/associated-token-account
 * @confidence VERIFIED
 */
export const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey(
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
);

/** The System program, for the `system_program` account slot. */
export const SYSTEM_PROGRAM_ID = new PublicKey("11111111111111111111111111111111");

// ---------------------------------------------------------------------------
// Seeds
// ---------------------------------------------------------------------------

/**
 * PDA seed strings, exactly as they appear in Circle's Anchor constraints.
 *
 * Exported so tests can assert on the literal bytes rather than only on the
 * resulting addresses.
 */
export const CCTP_PDA_SEEDS = {
  MESSAGE_TRANSMITTER: "message_transmitter",
  TOKEN_MESSENGER: "token_messenger",
  TOKEN_MINTER: "token_minter",
  SENDER_AUTHORITY: "sender_authority",
  LOCAL_TOKEN: "local_token",
  REMOTE_TOKEN_MESSENGER: "remote_token_messenger",
  DENYLIST_ACCOUNT: "denylist_account",
  /** Anchor's `#[event_cpi]` authority. Two leading underscores are required. */
  EVENT_AUTHORITY: "__event_authority",
} as const;

const utf8 = (value: string): Buffer => Buffer.from(value, "utf-8");

function derive(seeds: Array<Buffer | Uint8Array>, programId: PublicKey): DerivedAddress {
  const [publicKey, bump] = PublicKey.findProgramAddressSync(seeds, programId);
  return { publicKey, bump };
}

export interface DerivedAddress {
  publicKey: PublicKey;
  bump: number;
}

// ---------------------------------------------------------------------------
// Individual derivations
// ---------------------------------------------------------------------------

/** `MessageTransmitter` state account on `MessageTransmitterV2`. */
export function messageTransmitterPda(): DerivedAddress {
  return derive([utf8(CCTP_PDA_SEEDS.MESSAGE_TRANSMITTER)], MESSAGE_TRANSMITTER_V2_PROGRAM_ID);
}

/** `TokenMessenger` state account. */
export function tokenMessengerPda(): DerivedAddress {
  return derive([utf8(CCTP_PDA_SEEDS.TOKEN_MESSENGER)], TOKEN_MESSENGER_MINTER_V2_PROGRAM_ID);
}

/** `TokenMinter` state account. Read-only in a burn; it is the burn authority. */
export function tokenMinterPda(): DerivedAddress {
  return derive([utf8(CCTP_PDA_SEEDS.TOKEN_MINTER)], TOKEN_MESSENGER_MINTER_V2_PROGRAM_ID);
}

/**
 * Empty PDA that proves to `MessageTransmitterV2` that `sendMessage` was
 * invoked by `TokenMessengerMinterV2`. Never allocated.
 */
export function senderAuthorityPda(): DerivedAddress {
  return derive([utf8(CCTP_PDA_SEEDS.SENDER_AUTHORITY)], TOKEN_MESSENGER_MINTER_V2_PROGRAM_ID);
}

/** `LocalToken` for a burn mint — holds the burn limits and the custody bump. */
export function localTokenPda(burnTokenMint: PublicKey): DerivedAddress {
  return derive(
    [utf8(CCTP_PDA_SEEDS.LOCAL_TOKEN), burnTokenMint.toBuffer()],
    TOKEN_MESSENGER_MINTER_V2_PROGRAM_ID,
  );
}

/**
 * `RemoteTokenMessenger` for a destination domain.
 *
 * THE SEED IS THE DOMAIN AS A DECIMAL ASCII STRING. Domain 19 → `"19"`, two
 * bytes. Not a `u32`, in either endianness. See the module doc comment.
 */
export function remoteTokenMessengerPda(destinationDomain: number): DerivedAddress {
  if (
    !Number.isInteger(destinationDomain) ||
    destinationDomain < 0 ||
    destinationDomain > 0xffffffff
  ) {
    throw new PdaError(`destinationDomain must be a uint32, got ${destinationDomain}.`);
  }
  return derive(
    [utf8(CCTP_PDA_SEEDS.REMOTE_TOKEN_MESSENGER), utf8(destinationDomain.toString(10))],
    TOKEN_MESSENGER_MINTER_V2_PROGRAM_ID,
  );
}

/**
 * Denylist marker for an account.
 *
 * The burn succeeds only if this address holds **zero bytes** — in practice,
 * only if it does not exist. We cannot check that offline; the burn simply
 * fails with `DenylistedAccount` if the address has been listed. Seeded by the
 * burn authority (wallet B), not by the fee payer.
 */
export function denylistAccountPda(owner: PublicKey): DerivedAddress {
  return derive(
    [utf8(CCTP_PDA_SEEDS.DENYLIST_ACCOUNT), owner.toBuffer()],
    TOKEN_MESSENGER_MINTER_V2_PROGRAM_ID,
  );
}

/** Anchor `#[event_cpi]` authority on `TokenMessengerMinterV2`. Never allocated. */
export function tokenMessengerEventAuthorityPda(): DerivedAddress {
  return derive([utf8(CCTP_PDA_SEEDS.EVENT_AUTHORITY)], TOKEN_MESSENGER_MINTER_V2_PROGRAM_ID);
}

/**
 * Associated token account for `(owner, mint)` under the classic SPL Token
 * program.
 *
 * Hand-derived so this package does not need `@solana/spl-token`. It is the
 * standard three-seed derivation and is round-trip asserted in `pdas.test.ts`.
 *
 * @source https://spl.solana.com/associated-token-account
 */
export function associatedTokenAddress(owner: PublicKey, mint: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [owner.toBuffer(), TOKEN_PROGRAM_ID.toBuffer(), mint.toBuffer()],
    ASSOCIATED_TOKEN_PROGRAM_ID,
  )[0];
}

// ---------------------------------------------------------------------------
// Bundle
// ---------------------------------------------------------------------------

export interface DepositForBurnPdaInput {
  /** The mint being burned — USDC for this network. */
  burnTokenMint: PublicKey;
  /** CCTP destination domain. 19 for HyperEVM. */
  destinationDomain: number;
  /** The burn authority (wallet B). Seeds `denylist_account`. */
  owner: PublicKey;
}

export interface DepositForBurnPdas {
  messageTransmitter: DerivedAddress;
  tokenMessenger: DerivedAddress;
  tokenMinter: DerivedAddress;
  senderAuthority: DerivedAddress;
  localToken: DerivedAddress;
  remoteTokenMessenger: DerivedAddress;
  denylistAccount: DerivedAddress;
  eventAuthority: DerivedAddress;
}

/**
 * Every PDA `depositForBurn` / `depositForBurnWithHook` needs, in one call.
 *
 * Pure and offline — no RPC, no `Connection`. Mirrors
 * `getDepositForBurnPdasV2` in Circle's reference example, plus the two
 * accounts Anchor resolves implicitly there (`denylist_account` and the
 * `#[event_cpi]` authority) and which a hand-built instruction must supply.
 */
export function deriveDepositForBurnPdas(input: DepositForBurnPdaInput): DepositForBurnPdas {
  const { burnTokenMint, destinationDomain, owner } = input;
  return {
    messageTransmitter: messageTransmitterPda(),
    tokenMessenger: tokenMessengerPda(),
    tokenMinter: tokenMinterPda(),
    senderAuthority: senderAuthorityPda(),
    localToken: localTokenPda(burnTokenMint),
    remoteTokenMessenger: remoteTokenMessengerPda(destinationDomain),
    denylistAccount: denylistAccountPda(owner),
    eventAuthority: tokenMessengerEventAuthorityPda(),
  };
}

// ---------------------------------------------------------------------------
// MessageSent event account sizing
// ---------------------------------------------------------------------------

/**
 * Byte layout constants for the `MessageSent` account that
 * `depositForBurnWithHook` allocates through the `MessageTransmitterV2` CPI.
 *
 * The sponsor pays rent for this account, so the orchestrator needs to know how
 * big it is before it funds anything. Derived from Circle's Rust:
 *
 * ```
 * MessageSent::len(body) = 8 (discriminator)
 *                        + 45 (INIT_SPACE: 32 pubkey + 8 i64 + 4+1 vec@max_len(1))
 *                        - 1  (the max_len(1) placeholder byte)
 *                        + Message::serialized_len(body)
 * Message::serialized_len(body)      = 148 + body
 * BurnMessage::serialized_len(hook)  = 228 + hook        <- body is a burn message
 * ```
 *
 * @source https://github.com/circlefin/solana-cctp-contracts/blob/master/programs/v2/message-transmitter-v2/src/events.rs
 * @source https://github.com/circlefin/solana-cctp-contracts/blob/master/programs/v2/message-transmitter-v2/src/message.rs
 * @source https://github.com/circlefin/solana-cctp-contracts/blob/master/programs/v2/token-messenger-minter-v2/src/token_messenger_v2/burn_message.rs
 */
export const MESSAGE_SENT_LAYOUT = {
  /** Anchor discriminator + `MessageSent::INIT_SPACE` - 1. */
  ENVELOPE: 8 + 45 - 1,
  /** `Message::MESSAGE_BODY_INDEX`. */
  MESSAGE_HEADER: 148,
  /** `BurnMessage::HOOK_DATA_INDEX`. */
  BURN_MESSAGE_HEADER: 228,
} as const;

/**
 * Size in bytes of the `message_sent_event_data` account for a burn carrying
 * `hookDataByteLength` bytes of hook data.
 *
 * Lethe's forward hook is 56 bytes, so the account is 484 bytes. Feed this to
 * `connection.getMinimumBalanceForRentExemption()` to get the rent the sponsor
 * must hold — we deliberately do not hardcode a lamport figure, because the
 * cluster is the authority on rent.
 *
 * CONFIRMED against devnet on 2026-11-27 by reading the post-simulation account
 * back out of `simulateTransaction`: the program allocated exactly 484 bytes
 * and funded it with 3_108_960 lamports (~0.0031 SOL), which is what
 * `getMinimumBalanceForRentExemption(484)` returns. The sponsor needs that plus
 * the transaction fee, and nothing else.
 *
 * The rent is reclaimable after the message is attested, via
 * `MessageTransmitterV2::reclaim_event_account`.
 */
export function messageSentEventAccountSize(hookDataByteLength: number): number {
  if (!Number.isInteger(hookDataByteLength) || hookDataByteLength < 0) {
    throw new PdaError(
      `hookDataByteLength must be a non-negative integer, got ${hookDataByteLength}.`,
    );
  }
  return (
    MESSAGE_SENT_LAYOUT.ENVELOPE +
    MESSAGE_SENT_LAYOUT.MESSAGE_HEADER +
    MESSAGE_SENT_LAYOUT.BURN_MESSAGE_HEADER +
    hookDataByteLength
  );
}
