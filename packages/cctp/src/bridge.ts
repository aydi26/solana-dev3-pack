/**
 * STEP 5 — BRIDGE.
 *
 * Wallet B burns USDC on Solana via CCTP V2 `depositForBurnWithHook`, targeting
 * HyperEVM (domain 19) with a `cctp-forward` hook that credits a HyperCore
 * account.
 *
 * This module splits into two halves on purpose:
 *
 *   1. `buildBridgePlan` — ALL the safety-critical logic. Fee quoting, hook
 *      encoding, address conversion, amount validation, and the invariants that
 *      stop us burning USDC into a hole. Fully implemented and tested.
 *
 *   2. `buildDepositForBurnWithHookInstruction` — mechanical plumbing that
 *      turns a plan into a Solana `TransactionInstruction`. The account list,
 *      the metas and the Borsh layout are ported from Circle's own program
 *      sources and IDL; see `pdas.ts` and `src/idl/`.
 *
 * The split exists so the dangerous part is reviewable and testable without a
 * network, and so the remaining work is mechanical rather than judgement-laden.
 *
 * ## What has actually been verified, and what has not — OQ-2
 *
 * VERIFIED (devnet, 2026-11-27, read-only `simulateTransaction` with
 * `sigVerify: false` — nothing signed, nothing burned):
 *
 * ```
 * burn authority (owner) 75AjMdh7Gn1TLigfze541AVJGJ4TyqBEaRZk3pozfBza
 * fee payer / sponsor    GxVQ1n7DXnb1iU94CvWuxZQFM56Cj5bk5UpWg7T3Xu2d  <- A DIFFERENT ACCOUNT
 * amount / maxFee        2_000_000 / 216_309 base units
 * err                    null
 * units consumed         44232
 *
 *   Program CCTPV2vPZJS…invoke [1]
 *   Program log: Instruction: DepositForBurnWithHook
 *   Program Tokenkeg… invoke [2]                 <- the burn
 *   Program CCTPV2Sm4Ad… invoke [2]
 *   Program log: Instruction: SendMessage
 *   Program 1111111111… invoke [3]               <- MessageSent allocation
 *   Program CCTPV2vPZJS… invoke [2]              <- #[event_cpi] self-CPI
 *   Program CCTPV2vPZJS… consumed 44232 of 200000 compute units
 *   Program CCTPV2vPZJS… success
 * ```
 *
 * That settles the parts of OQ-2 a unit test cannot reach: the 18-account
 * layout is accepted, every PDA resolves, the Borsh payload decodes, the
 * Iris-quoted `maxFee` clears the on-chain `min_fee` (which reads 0 on both
 * clusters), and — the one that mattered most for ADR-0004 — **a sponsor fee
 * payer distinct from the burn authority works.** The run also succeeded with
 * `burnTokenAccount` left to the default ATA derivation.
 *
 * STILL UNVERIFIED. A successful simulation is not a landed transfer:
 *
 *   - No burn has been submitted. Latency, Iris attestation, and whether the
 *     `cctp-forward` hook actually credits HyperCore are all untested.
 *   - The testnet `CctpForwarder` address is still UNVERIFIED (OQ-3) and it is
 *     what `mintRecipient` and `destinationCaller` point at.
 *   - The denylist check cannot be evaluated offline for a wallet B that does
 *     not exist yet.
 *
 * Run `spikes/04-solana-to-hypercore.ts` to close the rest. 44232 compute units
 * is comfortably inside the 200k default, so no compute-budget instruction is
 * needed.
 *
 * @source https://developers.circle.com/cctp/howtos/transfer-usdc-from-solana-to-hypercore
 */

import { PublicKey, TransactionInstruction, type AccountMeta } from "@solana/web3.js";
import {
  CCTP_DOMAIN,
  CCTP_FINALITY,
  CCTP_FORWARDER_HYPEREVM,
  HYPERCORE_ACTIVATION_FEE,
  HYPERCORE_DEX,
  HYPERCORE_TESTNET_MAX,
  USDC_MINT,
  type Network,
} from "@lethe/config";
import { evmAddressToSolanaPubkey } from "./address.js";
import { computeMaxFee, netAmountAfterFees, type FeeQuote } from "./fees.js";
import { encodeForwardHookData, isEvmAddress } from "./hook-data.js";
import {
  associatedTokenAddress,
  deriveDepositForBurnPdas,
  MESSAGE_TRANSMITTER_V2_PROGRAM_ID,
  SYSTEM_PROGRAM_ID,
  TOKEN_MESSENGER_MINTER_V2_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "./pdas.js";

export class BridgeError extends Error {
  override readonly name = "BridgeError";
}

/**
 * Proof that the PREFLIGHT check ran and passed.
 *
 * Typed as a literal `true` so that a caller cannot pass a boolean they happen
 * to have lying around — the type system makes "I checked" explicit.
 */
export interface PreflightProof {
  recipientExists: true;
  checkedAt: string;
}

export interface BridgePlanInput {
  network: Network;
  /** Gross amount to burn, in USDC base units. */
  amount: bigint;
  /** Wallet B — the fresh keypair that owns the USDC and signs the burn. */
  owner: PublicKey;
  /** Destination HyperCore account, a 20-byte EVM address. */
  hyperCoreRecipient: string;
  /** Which HyperCore balance to credit. 0 = perps, 0xFFFFFFFF = spot. */
  destinationDex?: number;
  /** Quote from `quoteFees`. */
  feeQuote: FeeQuote;
  /**
   * Result of the PREFLIGHT check. **Required.**
   *
   * CCTP deposits to a HyperCore address Hyperliquid has never seen fail
   * SILENTLY — no revert, no error event, funds gone. There is no bypass flag
   * and there must never be one. See CONTEXT.md rule 2.
   */
  preflight: PreflightProof;
  /** Whether the recipient is a brand-new HyperCore account (pays activation fee). */
  recipientIsNew?: boolean;
}

/**
 * A fully validated, ready-to-sign bridge plan.
 *
 * If you hold a `BridgePlan`, the dangerous decisions have already been made
 * correctly.
 */
export interface BridgePlan {
  readonly network: Network;
  /** USDC mint on Solana for this network. */
  readonly burnToken: PublicKey;
  /** Gross amount burned, in base units. */
  readonly amount: bigint;
  /** Wallet B, the burn authority. */
  readonly owner: PublicKey;
  /** CCTP destination domain. Always HyperEVM for this flow. */
  readonly destinationDomain: number;
  /**
   * `CctpForwarder` on HyperEVM, as a 32-byte key.
   *
   * CRITICAL: both `mintRecipient` and `destinationCaller` are this value, NOT
   * the user's address. Circle's docs warn verbatim that "incorrect values
   * result in permanently stuck funds."
   */
  readonly mintRecipient: PublicKey;
  readonly destinationCaller: PublicKey;
  /** Maximum fee the sender commits to, in base units. */
  readonly maxFee: bigint;
  /** 1000 = Fast Transfer. */
  readonly minFinalityThreshold: number;
  /** `cctp-forward` payload carrying the HyperCore recipient and dex. */
  readonly hookData: string;
  /** Human-facing breakdown — show this before asking anyone to sign. */
  readonly summary: BridgeSummary;
}

export interface BridgeSummary {
  grossAmount: bigint;
  protocolFeeBps: number;
  forwardFee: bigint;
  maxFee: bigint;
  /** Amount arriving on HyperEVM, before Hyperliquid's activation fee. */
  netAmount: bigint;
  /** Activation fee charged by Hyperliquid for a brand-new account. */
  activationFee: bigint;
  /** What the user should actually see credited on HyperCore. */
  estimatedCredited: bigint;
  hyperCoreRecipient: string;
  destination: "perps" | "spot";
  /** The forwarder address this plan targets, for display and audit. */
  forwarder: string;
}

/**
 * Validate everything and assemble a `BridgePlan`.
 *
 * Throws rather than warns. A loud failure here is cheap; a silent one costs the
 * whole transfer.
 */
export function buildBridgePlan(input: BridgePlanInput): BridgePlan {
  const {
    network,
    amount,
    owner,
    hyperCoreRecipient,
    destinationDex = HYPERCORE_DEX.PERPS,
    feeQuote,
    preflight,
    recipientIsNew = false,
  } = input;

  // --- Invariant 1: preflight must have passed. ----------------------------
  // Deposits to a non-existent HyperCore account fail silently. This is the
  // single most important check in the codebase.
  if (preflight?.recipientExists !== true) {
    throw new BridgeError(
      "PREFLIGHT has not confirmed the HyperCore recipient exists. Refusing to burn. " +
        "CCTP deposits to a non-existent HyperCore account fail silently and the funds " +
        "are unrecoverable. Run the preflight check first.",
    );
  }

  // --- Invariant 2: the recipient is a real EVM address. -------------------
  if (!isEvmAddress(hyperCoreRecipient)) {
    throw new BridgeError(
      `hyperCoreRecipient must be a 20-byte 0x address, got "${hyperCoreRecipient}".`,
    );
  }

  // --- Invariant 3: amount sanity. -----------------------------------------
  if (amount <= 0n) {
    throw new BridgeError(`Amount must be positive, got ${amount}.`);
  }
  if (network === "devnet" && amount > HYPERCORE_TESTNET_MAX) {
    throw new BridgeError(
      `Circle caps testnet HyperCore transfers at ${HYPERCORE_TESTNET_MAX} base units; got ${amount}.`,
    );
  }

  const maxFee = computeMaxFee(amount, feeQuote);
  const netAmount = netAmountAfterFees(amount, maxFee);

  // --- Invariant 4: something must actually arrive. ------------------------
  // A fresh HyperCore account pays Hyperliquid a one-time 1 USDC activation fee
  // that no CCTP quote accounts for. Depositing exactly 1 USDC to a new account
  // credits zero, which looks like a failure to the user.
  const activationFee = recipientIsNew ? HYPERCORE_ACTIVATION_FEE : 0n;
  const estimatedCredited = netAmount - activationFee;
  if (estimatedCredited <= 0n) {
    throw new BridgeError(
      `Nothing would be credited: net ${netAmount} base units minus Hyperliquid's ` +
        `${activationFee} activation fee for a new account. Increase the amount.`,
    );
  }

  const forwarder = CCTP_FORWARDER_HYPEREVM[network];
  const forwarderKey = evmAddressToSolanaPubkey(forwarder);
  const hookData = encodeForwardHookData({
    hyperCoreMintRecipient: hyperCoreRecipient,
    hyperCoreDestinationDex: destinationDex,
  });

  return {
    network,
    burnToken: new PublicKey(USDC_MINT[network]),
    amount,
    owner,
    destinationDomain: CCTP_DOMAIN.HYPEREVM,
    // Deliberately the same value twice. See the doc comment on these fields.
    mintRecipient: forwarderKey,
    destinationCaller: forwarderKey,
    maxFee,
    minFinalityThreshold: CCTP_FINALITY.FAST,
    hookData,
    summary: {
      grossAmount: amount,
      protocolFeeBps: feeQuote.protocolFeeBps,
      forwardFee: feeQuote.forwardFee,
      maxFee,
      netAmount,
      activationFee,
      estimatedCredited,
      hyperCoreRecipient,
      destination: destinationDex === HYPERCORE_DEX.SPOT ? "spot" : "perps",
      forwarder,
    },
  };
}

// ===========================================================================
// depositForBurnWithHook — the instruction
// ===========================================================================

/**
 * Anchor discriminator for `deposit_for_burn_with_hook`.
 *
 * `sha256("global:deposit_for_burn_with_hook")[0..8]`. Taken from the vendored
 * IDL and independently recomputed in `instruction.test.ts`, so a typo here
 * cannot survive the suite.
 *
 * @source packages/cctp/src/idl/token_messenger_minter_v2.json
 */
export const DEPOSIT_FOR_BURN_WITH_HOOK_DISCRIMINATOR = Uint8Array.from([
  111, 245, 62, 131, 204, 108, 223, 155,
]);

/**
 * Byte offsets of the instruction payload, for assertions and for anyone
 * reading a transaction dump.
 *
 * `DepositForBurnWithHookParams` is `#[repr(C)]` in Circle's program and the
 * comment above it reads "Do not reorder parameters fields". Note the order:
 * `destination_caller` sits BEFORE `max_fee`.
 *
 * ```
 * offset | bytes | field
 * -------|-------|---------------------------------
 *      0 |     8 | discriminator
 *      8 |     8 | amount                   u64 LE
 *     16 |     4 | destination_domain       u32 LE
 *     20 |    32 | mint_recipient           pubkey
 *     52 |    32 | destination_caller       pubkey
 *     84 |     8 | max_fee                  u64 LE
 *     92 |     4 | min_finality_threshold   u32 LE
 *     96 |     4 | hook_data length         u32 LE
 *    100 |     n | hook_data
 * ```
 *
 * Circle's own TypeScript example passes an object literal with the keys in a
 * *different* order (`maxFee`, `minFinalityThreshold`, then
 * `destinationCaller`). Anchor reorders by IDL, so the example is correct and
 * the key order there is meaningless — but copying that order into a
 * hand-rolled encoder would swap `destinationCaller` with `maxFee` and
 * `minFinalityThreshold`, producing a message addressed to a caller derived
 * from a fee. That is why the layout is pinned here and asserted in tests.
 *
 * @source https://github.com/circlefin/solana-cctp-contracts/blob/master/programs/v2/token-messenger-minter-v2/src/token_messenger_v2/instructions/deposit_for_burn_with_hook.rs
 */
export const DEPOSIT_FOR_BURN_WITH_HOOK_LAYOUT = {
  DISCRIMINATOR: 0,
  AMOUNT: 8,
  DESTINATION_DOMAIN: 16,
  MINT_RECIPIENT: 20,
  DESTINATION_CALLER: 52,
  MAX_FEE: 84,
  MIN_FINALITY_THRESHOLD: 92,
  HOOK_DATA_LENGTH: 96,
  HOOK_DATA: 100,
} as const;

/** Names of the 18 accounts, in the order the program expects them. */
export const DEPOSIT_FOR_BURN_WITH_HOOK_ACCOUNT_ORDER = [
  "owner",
  "event_rent_payer",
  "sender_authority_pda",
  "burn_token_account",
  "denylist_account",
  "message_transmitter",
  "token_messenger",
  "remote_token_messenger",
  "token_minter",
  "local_token",
  "burn_token_mint",
  "message_sent_event_data",
  "message_transmitter_program",
  "token_messenger_minter_program",
  "token_program",
  "system_program",
  "event_authority",
  "program",
] as const;

/** An `AccountMeta` tagged with its IDL name, so tests can read like the IDL. */
export interface NamedAccountMeta extends AccountMeta {
  name: (typeof DEPOSIT_FOR_BURN_WITH_HOOK_ACCOUNT_ORDER)[number];
}

export interface DepositForBurnWithHookAccounts {
  /**
   * THE SPONSOR. Pays the transaction fee and the rent for the `MessageSent`
   * event account.
   *
   * This is deliberately a separate parameter from `plan.owner`. Wallet B is a
   * fresh keypair holding zero SOL, and wallet A must never fund it — a single
   * SOL transfer from A to B links them publicly and destroys the product's
   * privacy property. Solana lets any account pay for a transaction another
   * account authorises, which is exactly the lever we need.
   *
   * Note what this is NOT: the sponsor does not *send SOL to* wallet B. It is
   * the fee payer on wallet B's transaction.
   *
   * @see docs/adr/0004-fresh-recipient-wallet-strategy.md
   */
  feePayer: PublicKey;
  /**
   * A fresh, uninitialized, non-PDA address that must co-sign the transaction.
   *
   * `MessageTransmitterV2` allocates the `MessageSent` account here, with
   * `feePayer` paying its rent. Generate a throwaway `Keypair`, add it to the
   * signer set, and keep the pubkey: the rent is reclaimable later with
   * `reclaim_event_account`, and the pubkey is how you find the message.
   *
   * Use `messageSentEventAccountSize(hookBytes)` from `pdas.ts` to size the
   * rent before funding the sponsor.
   */
  messageSentEventData: PublicKey;
  /**
   * The USDC token account being burned from. Defaults to `plan.owner`'s
   * associated token account for `plan.burnToken`.
   *
   * Override only if wallet B holds its USDC somewhere other than its ATA. The
   * program checks `burn_token_account.owner == owner` and
   * `burn_token_account.mint == burn_token_mint`, so a wrong value fails loudly
   * rather than silently.
   */
  burnTokenAccount?: PublicKey;
}

const ZERO_KEY = new PublicKey(new Uint8Array(32));
const U64_MAX = (1n << 64n) - 1n;

const isUint32 = (value: number): boolean =>
  Number.isInteger(value) && value >= 0 && value <= 0xffffffff;

function hookDataBytes(hookData: string): Buffer {
  const hex = hookData.startsWith("0x") ? hookData.slice(2) : hookData;
  if (hex.length === 0) {
    // The program does `require_gt!(params.hook_data.len(), 0)`. An empty hook
    // would also mean the forwarder has nothing to forward to.
    throw new BridgeError("hookData is empty; depositForBurnWithHook requires a non-empty hook.");
  }
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
    throw new BridgeError(`hookData is not an even-length hex string: "${hookData}".`);
  }
  return Buffer.from(hex, "hex");
}

/**
 * Re-check the fund-safety invariants at instruction-build time.
 *
 * `buildBridgePlan` already enforces these. Doing it again costs microseconds
 * and catches a hand-assembled or mutated plan, which is the only way a wrong
 * `mintRecipient` could reach the chain. Cheap paranoia on the one code path
 * where a mistake is unrecoverable.
 */
function assertPlanIsSafeToBurn(plan: BridgePlan): void {
  // CONTEXT.md rule 3 / README "three ways to lose funds" #1.
  if (plan.mintRecipient.equals(ZERO_KEY) || plan.destinationCaller.equals(ZERO_KEY)) {
    throw new BridgeError(
      "mintRecipient and destinationCaller must be set. The program rejects a default " +
        "mintRecipient, and a default destinationCaller would let anyone relay the message.",
    );
  }
  if (!plan.mintRecipient.equals(plan.destinationCaller)) {
    throw new BridgeError(
      "mintRecipient and destinationCaller must be the SAME CctpForwarder address on " +
        "HyperEVM. Circle's documentation warns that incorrect values result in " +
        "permanently stuck funds. Build the plan with buildBridgePlan; do not hand-assemble it.",
    );
  }
  // Equal to each other is not enough — they must equal the RIGHT address. Two
  // copies of the user's own HyperCore address would pass the check above and
  // strand the funds, and a mainnet forwarder on a devnet plan would too. This
  // is the last check before a burn and the failure is unrecoverable, so it
  // compares against the sourced constant rather than trusting the plan.
  const expectedForwarder = CCTP_FORWARDER_HYPEREVM[plan.network];
  if (!expectedForwarder) {
    throw new BridgeError(
      `No CctpForwarder address is configured for network "${plan.network}". ` +
        "Refusing to burn against an unknown forwarder.",
    );
  }
  if (!plan.mintRecipient.equals(evmAddressToSolanaPubkey(expectedForwarder))) {
    throw new BridgeError(
      `mintRecipient must be the CctpForwarder for ${plan.network} (${expectedForwarder}), ` +
        `got ${plan.mintRecipient.toBase58()}. Circle's documentation warns that incorrect ` +
        "values result in permanently stuck funds, and the user's HyperCore address belongs " +
        "in hookData and nowhere else. Build the plan with buildBridgePlan.",
    );
  }
  if (plan.amount <= 0n || plan.amount > U64_MAX) {
    throw new BridgeError(`amount must be a positive u64, got ${plan.amount}.`);
  }
  if (plan.maxFee < 0n || plan.maxFee > U64_MAX) {
    throw new BridgeError(`maxFee must be a u64, got ${plan.maxFee}.`);
  }
  // Mirrors `require_gt!(amount, max_fee)` in deposit_for_burn_helper. Strictly
  // greater, not equal — a burn that is entirely fee is rejected on chain.
  if (plan.amount <= plan.maxFee) {
    throw new BridgeError(
      `amount (${plan.amount}) must be strictly greater than maxFee (${plan.maxFee}); ` +
        "the program rejects MaxFeeMustBeLessThanAmount.",
    );
  }
  if (!isUint32(plan.destinationDomain)) {
    throw new BridgeError(`destinationDomain must be a uint32, got ${plan.destinationDomain}.`);
  }
  if (!isUint32(plan.minFinalityThreshold)) {
    throw new BridgeError(
      `minFinalityThreshold must be a uint32, got ${plan.minFinalityThreshold}.`,
    );
  }
}

/**
 * Encode the `DepositForBurnWithHookParams` payload, discriminator included.
 *
 * Exported so a test can assert each field at its documented offset rather than
 * comparing one opaque blob.
 */
export function encodeDepositForBurnWithHookData(plan: BridgePlan): Buffer {
  assertPlanIsSafeToBurn(plan);
  const hook = hookDataBytes(plan.hookData);

  const data = Buffer.alloc(DEPOSIT_FOR_BURN_WITH_HOOK_LAYOUT.HOOK_DATA + hook.length);
  const at = DEPOSIT_FOR_BURN_WITH_HOOK_LAYOUT;

  Buffer.from(DEPOSIT_FOR_BURN_WITH_HOOK_DISCRIMINATOR).copy(data, at.DISCRIMINATOR);
  data.writeBigUInt64LE(plan.amount, at.AMOUNT);
  data.writeUInt32LE(plan.destinationDomain, at.DESTINATION_DOMAIN);
  Buffer.from(plan.mintRecipient.toBytes()).copy(data, at.MINT_RECIPIENT);
  Buffer.from(plan.destinationCaller.toBytes()).copy(data, at.DESTINATION_CALLER);
  data.writeBigUInt64LE(plan.maxFee, at.MAX_FEE);
  data.writeUInt32LE(plan.minFinalityThreshold, at.MIN_FINALITY_THRESHOLD);
  // Borsh `Vec<u8>` — u32 LE length prefix, then the bytes.
  data.writeUInt32LE(hook.length, at.HOOK_DATA_LENGTH);
  hook.copy(data, at.HOOK_DATA);

  return data;
}

/**
 * The 18 account metas, in order, each tagged with its IDL name.
 *
 * Exported because the ordering and the signer/writable flags are the part most
 * likely to be wrong, and a test that reads like the IDL is worth more than one
 * that compares base58 strings.
 */
export function buildDepositForBurnWithHookAccountMetas(
  plan: BridgePlan,
  accounts: DepositForBurnWithHookAccounts,
): NamedAccountMeta[] {
  const { feePayer, messageSentEventData } = accounts;
  if (!feePayer) {
    throw new BridgeError(
      "feePayer is required. It is the SPONSOR, not plan.owner — wallet B holds zero SOL " +
        "and must never be funded by the user. See docs/adr/0004-fresh-recipient-wallet-strategy.md.",
    );
  }
  if (!messageSentEventData) {
    throw new BridgeError(
      "messageSentEventData is required: a fresh, uninitialized, non-PDA keypair that " +
        "co-signs the transaction. MessageTransmitterV2 allocates the MessageSent account there.",
    );
  }
  if (messageSentEventData.equals(feePayer) || messageSentEventData.equals(plan.owner)) {
    throw new BridgeError(
      "messageSentEventData must be a throwaway keypair, distinct from the fee payer and " +
        "from the burn authority. The program initialises that account, which would fail " +
        "against an address that already holds data.",
    );
  }

  const burnTokenAccount =
    accounts.burnTokenAccount ?? associatedTokenAddress(plan.owner, plan.burnToken);

  const pdas = deriveDepositForBurnPdas({
    burnTokenMint: plan.burnToken,
    destinationDomain: plan.destinationDomain,
    owner: plan.owner,
  });

  const meta = (
    name: NamedAccountMeta["name"],
    pubkey: PublicKey,
    isSigner: boolean,
    isWritable: boolean,
  ): NamedAccountMeta => ({ name, pubkey, isSigner, isWritable });

  // Order and flags are the IDL's, not ours. `instruction.test.ts` asserts the
  // whole list against src/idl/token_messenger_minter_v2.json.
  return [
    // The burn authority. SIGNER BUT NOT WRITABLE — this is what lets wallet B
    // authorise a burn while holding zero lamports.
    meta("owner", plan.owner, true, false),
    // The sponsor. Writable because it pays rent for message_sent_event_data.
    meta("event_rent_payer", feePayer, true, true),
    meta("sender_authority_pda", pdas.senderAuthority.publicKey, false, false),
    meta("burn_token_account", burnTokenAccount, false, true),
    meta("denylist_account", pdas.denylistAccount.publicKey, false, false),
    meta("message_transmitter", pdas.messageTransmitter.publicKey, false, true),
    meta("token_messenger", pdas.tokenMessenger.publicKey, false, false),
    meta("remote_token_messenger", pdas.remoteTokenMessenger.publicKey, false, false),
    meta("token_minter", pdas.tokenMinter.publicKey, false, false),
    meta("local_token", pdas.localToken.publicKey, false, true),
    meta("burn_token_mint", plan.burnToken, false, true),
    meta("message_sent_event_data", messageSentEventData, true, true),
    meta("message_transmitter_program", MESSAGE_TRANSMITTER_V2_PROGRAM_ID, false, false),
    meta("token_messenger_minter_program", TOKEN_MESSENGER_MINTER_V2_PROGRAM_ID, false, false),
    meta("token_program", TOKEN_PROGRAM_ID, false, false),
    meta("system_program", SYSTEM_PROGRAM_ID, false, false),
    // The two accounts Anchor's #[event_cpi] appends. Circle's example never
    // names them because Anchor resolves them; a hand-built instruction must.
    meta("event_authority", pdas.eventAuthority.publicKey, false, false),
    meta("program", TOKEN_MESSENGER_MINTER_V2_PROGRAM_ID, false, false),
  ];
}

/**
 * Turn a validated plan into a real Solana `TransactionInstruction`.
 *
 * Everything judgement-laden already happened in `buildBridgePlan`: the
 * PREFLIGHT gate, the forwarder addressing, the fee arithmetic, the hook
 * layout. This function is plumbing — but plumbing whose account order and
 * Borsh layout are ported from Circle's program sources rather than guessed.
 *
 * ## The fee payer is the sponsor
 *
 * `accounts.feePayer` is a separate parameter from `plan.owner` on purpose, and
 * the two must usually differ. `owner` appears as `{ isSigner: true,
 * isWritable: false }`; the sponsor appears as `event_rent_payer` with
 * `{ isSigner: true, isWritable: true }`. Set the transaction's `feePayer` to
 * the same sponsor key and wallet B never needs a lamport.
 *
 * Signers required on the transaction: the sponsor, wallet B, and the
 * throwaway `messageSentEventData` keypair.
 *
 * ## What this does NOT do
 *
 * - It does not create wallet B's associated token account. The UNSHIELD step
 *   must have left the USDC in an account wallet B already owns; see
 *   ADR-0004 on why nobody may create it *for* B.
 * - It does not add a compute budget instruction, and does not need one: the
 *   whole burn measured 44,232 of the 200,000 default compute units in devnet
 *   simulation. See the module doc comment for the full log.
 *
 * @example
 * const eventData = Keypair.generate();
 * const ix = buildDepositForBurnWithHookInstruction(plan, {
 *   feePayer: sponsor.publicKey,
 *   messageSentEventData: eventData.publicKey,
 * });
 * const tx = new Transaction({ feePayer: sponsor.publicKey, ... }).add(ix);
 * tx.sign(sponsor, walletB, eventData);
 */
export function buildDepositForBurnWithHookInstruction(
  plan: BridgePlan,
  accounts: DepositForBurnWithHookAccounts,
): TransactionInstruction {
  const data = encodeDepositForBurnWithHookData(plan);
  const keys = buildDepositForBurnWithHookAccountMetas(plan, accounts).map(
    ({ pubkey, isSigner, isWritable }): AccountMeta => ({ pubkey, isSigner, isWritable }),
  );

  return new TransactionInstruction({
    programId: TOKEN_MESSENGER_MINTER_V2_PROGRAM_ID,
    keys,
    data,
  });
}

/** Default destination domain for this flow. Exported for readability at call sites. */
export const BRIDGE_DESTINATION_DOMAIN = CCTP_DOMAIN.HYPEREVM;

/** Default finality threshold for this flow. */
export const BRIDGE_FINALITY = CCTP_FINALITY.FAST;

/** USDC mint on Solana for a given network. */
export function burnTokenFor(network: Network): string {
  return USDC_MINT[network];
}
