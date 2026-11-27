/**
 * `depositForBurnWithHook` instruction assembly.
 *
 * Three things are being guarded here, in order of how expensive they are to
 * get wrong:
 *
 *   1. **The account list.** Asserted against the vendored IDL — name for name,
 *      in order, with the same signer and writable flags. The IDL is Circle's,
 *      so this is a conformance test, not a restatement of our own code.
 *
 *   2. **The fee payer is separable from the burn authority.** `owner` must be a
 *      non-writable signer and the sponsor must be the writable one. This is
 *      ADR-0004 expressed as a byte-level assertion; if it ever flips, wallet B
 *      would need SOL and the privacy property would be gone.
 *
 *   3. **The payload layout.** `destination_caller` sits between
 *      `mint_recipient` and `max_fee`. Circle's own TypeScript example passes
 *      the fields in a different order (harmless under Anchor, fatal for a
 *      hand-rolled encoder), so every field is checked at its offset.
 *
 * All offline. No `Connection`, no RPC, no keypair files.
 */

import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { CCTP_DOMAIN, CCTP_FINALITY, CCTP_FORWARDER_HYPEREVM, USDC_MINT } from "@lethe/config";
import { evmAddressToSolanaPubkey, solanaPubkeyToEvmAddress } from "./address.js";
import {
  BridgeError,
  DEPOSIT_FOR_BURN_WITH_HOOK_ACCOUNT_ORDER,
  DEPOSIT_FOR_BURN_WITH_HOOK_DISCRIMINATOR,
  DEPOSIT_FOR_BURN_WITH_HOOK_LAYOUT,
  buildBridgePlan,
  buildDepositForBurnWithHookAccountMetas,
  buildDepositForBurnWithHookInstruction,
  encodeDepositForBurnWithHookData,
  type BridgePlan,
  type DepositForBurnWithHookAccounts,
  type PreflightProof,
} from "./bridge.js";
import { decodeForwardHookData } from "./hook-data.js";
import { idlInstruction } from "./idl/index.js";
import {
  MESSAGE_TRANSMITTER_V2_PROGRAM_ID,
  SYSTEM_PROGRAM_ID,
  TOKEN_MESSENGER_MINTER_V2_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  associatedTokenAddress,
  deriveDepositForBurnPdas,
} from "./pdas.js";

// --- Fixtures ---------------------------------------------------------------

/** Wallet B — the fresh keypair that owns the USDC and authorises the burn. */
const WALLET_B = new PublicKey("8vCrmdQMi8ArbwUNHgdEwHsjwPtUsGxPK3SvTJ6yfJ5G");
/** The sponsor — pays the transaction fee and the event-account rent. */
const SPONSOR = new PublicKey("3xToA8mmXtRpczZQZ6v2oBWiEtjrv5Yn6s7bvGBoe7Ac");
/** The throwaway keypair MessageTransmitterV2 allocates MessageSent into. */
const EVENT_DATA = new PublicKey("9pQ8pBgHaR9hmCCxdrzQQLBm1tQeTuRWpaJRMYW1EzKB");
const HYPERCORE_RECIPIENT = "0x1111111111111111111111111111111111111111";

const PASSED: PreflightProof = { recipientExists: true, checkedAt: "2026-11-27T00:00:00Z" };

function plan(overrides: Partial<BridgePlan> = {}): BridgePlan {
  return {
    ...buildBridgePlan({
      network: "devnet",
      amount: 10_000_000n,
      owner: WALLET_B,
      hyperCoreRecipient: HYPERCORE_RECIPIENT,
      feeQuote: {
        finalityThreshold: CCTP_FINALITY.FAST,
        protocolFeeBps: 1,
        forwardFee: 216_109n,
        raw: { finalityThreshold: CCTP_FINALITY.FAST, minimumFee: 1 },
      },
      preflight: PASSED,
    }),
    ...overrides,
  };
}

function accounts(
  overrides: Partial<DepositForBurnWithHookAccounts> = {},
): DepositForBurnWithHookAccounts {
  return { feePayer: SPONSOR, messageSentEventData: EVENT_DATA, ...overrides };
}

// --- 1. Conformance with Circle's IDL --------------------------------------

describe("account list conforms to the vendored TokenMessengerMinterV2 IDL", () => {
  const idl = idlInstruction("deposit_for_burn_with_hook");

  it("declares the same accounts, in the same order", () => {
    expect([...DEPOSIT_FOR_BURN_WITH_HOOK_ACCOUNT_ORDER]).toEqual(idl.accounts.map((a) => a.name));
    // 16 declared accounts plus the two #[event_cpi] appends.
    expect(idl.accounts).toHaveLength(18);
  });

  it("emits metas whose signer/writable flags match the IDL exactly", () => {
    const metas = buildDepositForBurnWithHookAccountMetas(plan(), accounts());
    expect(metas).toHaveLength(idl.accounts.length);

    const ours = metas.map((m) => ({
      name: m.name,
      signer: m.isSigner,
      writable: m.isWritable,
    }));
    const theirs = idl.accounts.map((a) => ({
      name: a.name,
      signer: a.signer === true,
      writable: a.writable === true,
    }));
    expect(ours).toEqual(theirs);
  });

  it("uses the program addresses the IDL pins", () => {
    const pinned = (name: string) => idl.accounts.find((a) => a.name === name)?.address;
    expect(pinned("message_transmitter_program")).toBe(
      MESSAGE_TRANSMITTER_V2_PROGRAM_ID.toBase58(),
    );
    expect(pinned("token_messenger_minter_program")).toBe(
      TOKEN_MESSENGER_MINTER_V2_PROGRAM_ID.toBase58(),
    );
    expect(pinned("token_program")).toBe(TOKEN_PROGRAM_ID.toBase58());
    expect(pinned("system_program")).toBe(SYSTEM_PROGRAM_ID.toBase58());

    const metas = buildDepositForBurnWithHookAccountMetas(plan(), accounts());
    for (const name of [
      "message_transmitter_program",
      "token_messenger_minter_program",
      "token_program",
      "system_program",
    ] as const) {
      expect(metas.find((m) => m.name === name)?.pubkey.toBase58()).toBe(pinned(name));
    }
  });

  it("uses the discriminator from the IDL, and it is the Anchor hash", () => {
    expect([...DEPOSIT_FOR_BURN_WITH_HOOK_DISCRIMINATOR]).toEqual(idl.discriminator);
    const hashed = createHash("sha256")
      .update("global:deposit_for_burn_with_hook")
      .digest()
      .subarray(0, 8);
    expect([...DEPOSIT_FOR_BURN_WITH_HOOK_DISCRIMINATOR]).toEqual([...hashed]);
  });
});

// --- 2. Account resolution --------------------------------------------------

describe("account resolution", () => {
  const pdas = deriveDepositForBurnPdas({
    burnTokenMint: new PublicKey(USDC_MINT.devnet),
    destinationDomain: CCTP_DOMAIN.HYPEREVM,
    owner: WALLET_B,
  });

  it("maps every slot to the right address", () => {
    const metas = buildDepositForBurnWithHookAccountMetas(plan(), accounts());
    const at = (name: string) => metas.find((m) => m.name === name)!.pubkey;

    expect(at("owner").equals(WALLET_B)).toBe(true);
    expect(at("event_rent_payer").equals(SPONSOR)).toBe(true);
    expect(at("sender_authority_pda").equals(pdas.senderAuthority.publicKey)).toBe(true);
    expect(
      at("burn_token_account").equals(
        associatedTokenAddress(WALLET_B, new PublicKey(USDC_MINT.devnet)),
      ),
    ).toBe(true);
    expect(at("denylist_account").equals(pdas.denylistAccount.publicKey)).toBe(true);
    expect(at("message_transmitter").equals(pdas.messageTransmitter.publicKey)).toBe(true);
    expect(at("token_messenger").equals(pdas.tokenMessenger.publicKey)).toBe(true);
    expect(at("remote_token_messenger").equals(pdas.remoteTokenMessenger.publicKey)).toBe(true);
    expect(at("token_minter").equals(pdas.tokenMinter.publicKey)).toBe(true);
    expect(at("local_token").equals(pdas.localToken.publicKey)).toBe(true);
    expect(at("burn_token_mint").toBase58()).toBe(USDC_MINT.devnet);
    expect(at("message_sent_event_data").equals(EVENT_DATA)).toBe(true);
    expect(at("event_authority").equals(pdas.eventAuthority.publicKey)).toBe(true);
    // #[event_cpi]'s `program` slot is the program itself, duplicating the
    // token_messenger_minter_program slot. That duplication is correct.
    expect(at("program").equals(TOKEN_MESSENGER_MINTER_V2_PROGRAM_ID)).toBe(true);
    expect(at("program").equals(at("token_messenger_minter_program"))).toBe(true);
  });

  it("seeds denylist_account by the BURN AUTHORITY, not the fee payer", () => {
    const metas = buildDepositForBurnWithHookAccountMetas(plan(), accounts());
    const denylist = metas.find((m) => m.name === "denylist_account")!.pubkey;
    expect(denylist.equals(pdas.denylistAccount.publicKey)).toBe(true);

    // Swapping the sponsor must not move it.
    const other = buildDepositForBurnWithHookAccountMetas(
      plan(),
      accounts({ feePayer: new PublicKey("11111111111111111111111111111112") }),
    );
    expect(other.find((m) => m.name === "denylist_account")!.pubkey.equals(denylist)).toBe(true);
  });

  it("defaults burn_token_account to the owner's ATA and allows an override", () => {
    const custom = new PublicKey("FwdLaPbjvZJZTdrVDRvRKLQBmLDLWwpvkHaGdgpGVFWn");
    const metas = buildDepositForBurnWithHookAccountMetas(
      plan(),
      accounts({ burnTokenAccount: custom }),
    );
    expect(metas.find((m) => m.name === "burn_token_account")!.pubkey.equals(custom)).toBe(true);
  });

  it("tracks the destination domain into remote_token_messenger", () => {
    // If someone ever repoints the plan at another domain, the PDA must follow.
    const metas = buildDepositForBurnWithHookAccountMetas(
      plan({ destinationDomain: CCTP_DOMAIN.ARBITRUM }),
      accounts(),
    );
    expect(metas.find((m) => m.name === "remote_token_messenger")!.pubkey.toBase58()).toBe(
      "53NSDvEXmUixWSsCQF5rnTxcKdihq19WXNaZFXrX3ojf",
    );
  });
});

// --- 3. The fee payer / burn authority split (ADR-0004) --------------------

describe("the fee payer is the sponsor, not the burn authority", () => {
  it("accepts a fee payer different from plan.owner", () => {
    const ix = buildDepositForBurnWithHookInstruction(plan(), accounts());
    expect(ix.keys[0]!.pubkey.equals(WALLET_B)).toBe(true);
    expect(ix.keys[1]!.pubkey.equals(SPONSOR)).toBe(true);
    expect(SPONSOR.equals(WALLET_B)).toBe(false);
  });

  it("marks the burn authority as a NON-WRITABLE signer", () => {
    // The crux of ADR-0004. A read-only signer needs no lamports, so wallet B
    // can authorise a burn while holding exactly zero SOL and wallet A never
    // has to fund it. If this ever becomes writable, the privacy property dies.
    const owner = buildDepositForBurnWithHookInstruction(plan(), accounts()).keys[0]!;
    expect(owner.isSigner).toBe(true);
    expect(owner.isWritable).toBe(false);
  });

  it("marks the sponsor as the writable rent payer", () => {
    const sponsor = buildDepositForBurnWithHookInstruction(plan(), accounts()).keys[1]!;
    expect(sponsor.isSigner).toBe(true);
    expect(sponsor.isWritable).toBe(true);
  });

  it("produces a transaction whose only writable signer is the sponsor", () => {
    // Compiling the message is the real proof: Solana itself decides who is
    // debited, and the answer must be the sponsor alone.
    const tx = new Transaction({
      feePayer: SPONSOR,
      blockhash: "11111111111111111111111111111111",
      lastValidBlockHeight: 1,
    }).add(buildDepositForBurnWithHookInstruction(plan(), accounts()));

    const message = tx.compileMessage();
    const writableSigners = message.accountKeys
      .slice(0, message.header.numRequiredSignatures - message.header.numReadonlySignedAccounts)
      .map((k) => k.toBase58());

    expect(writableSigners).toContain(SPONSOR.toBase58());
    expect(writableSigners).toContain(EVENT_DATA.toBase58());
    expect(writableSigners).not.toContain(WALLET_B.toBase58());

    // Wallet B still signs — it just never pays.
    const signers = message.accountKeys
      .slice(0, message.header.numRequiredSignatures)
      .map((k) => k.toBase58());
    expect(signers).toContain(WALLET_B.toBase58());
    expect(message.header.numRequiredSignatures).toBe(3);
  });

  it("requires a fee payer and an event-data account", () => {
    expect(() =>
      buildDepositForBurnWithHookInstruction(plan(), {
        messageSentEventData: EVENT_DATA,
      } as unknown as DepositForBurnWithHookAccounts),
    ).toThrow(/feePayer is required/);
    expect(() =>
      buildDepositForBurnWithHookInstruction(plan(), {
        feePayer: SPONSOR,
      } as unknown as DepositForBurnWithHookAccounts),
    ).toThrow(/messageSentEventData is required/);
  });

  it("refuses to reuse the fee payer or the owner as the event-data account", () => {
    expect(() =>
      buildDepositForBurnWithHookInstruction(plan(), accounts({ messageSentEventData: SPONSOR })),
    ).toThrow(/throwaway keypair/);
    expect(() =>
      buildDepositForBurnWithHookInstruction(plan(), accounts({ messageSentEventData: WALLET_B })),
    ).toThrow(/throwaway keypair/);
  });
});

// --- 4. Payload encoding ---------------------------------------------------

describe("instruction data encoding", () => {
  const at = DEPOSIT_FOR_BURN_WITH_HOOK_LAYOUT;

  it("is 156 bytes for Lethe's 56-byte forward hook", () => {
    expect(encodeDepositForBurnWithHookData(plan())).toHaveLength(156);
  });

  it("writes each field at its documented offset", () => {
    const p = plan();
    const data = encodeDepositForBurnWithHookData(p);

    expect([...data.subarray(at.DISCRIMINATOR, at.AMOUNT)]).toEqual([
      ...DEPOSIT_FOR_BURN_WITH_HOOK_DISCRIMINATOR,
    ]);
    expect(data.readBigUInt64LE(at.AMOUNT)).toBe(10_000_000n);
    expect(data.readUInt32LE(at.DESTINATION_DOMAIN)).toBe(CCTP_DOMAIN.HYPEREVM);
    expect(new PublicKey(data.subarray(at.MINT_RECIPIENT, at.DESTINATION_CALLER)).toBase58()).toBe(
      p.mintRecipient.toBase58(),
    );
    expect(new PublicKey(data.subarray(at.DESTINATION_CALLER, at.MAX_FEE)).toBase58()).toBe(
      p.destinationCaller.toBase58(),
    );
    expect(data.readBigUInt64LE(at.MAX_FEE)).toBe(p.maxFee);
    expect(data.readUInt32LE(at.MIN_FINALITY_THRESHOLD)).toBe(CCTP_FINALITY.FAST);
    expect(data.readUInt32LE(at.HOOK_DATA_LENGTH)).toBe(56);
    expect(`0x${data.subarray(at.HOOK_DATA).toString("hex")}`).toBe(p.hookData);
  });

  it("puts destination_caller BEFORE max_fee, as #[repr(C)] requires", () => {
    // The trap: Circle's example object literal lists maxFee and
    // minFinalityThreshold before destinationCaller. Anchor reorders by IDL; a
    // hand-rolled encoder does not. If this assertion ever fails, the message
    // is being addressed to a "caller" made of fee bytes.
    expect(at.DESTINATION_CALLER).toBeLessThan(at.MAX_FEE);

    const maxFee = 9_876_543n;
    const feeBytes = Buffer.alloc(8);
    feeBytes.writeBigUInt64LE(maxFee);

    const data = encodeDepositForBurnWithHookData(plan({ maxFee }));
    expect(data.subarray(at.MAX_FEE, at.MAX_FEE + 8).equals(feeBytes)).toBe(true);
    // The 8 bytes at DESTINATION_CALLER must still be key material, not the fee.
    expect(data.subarray(at.DESTINATION_CALLER, at.DESTINATION_CALLER + 8).equals(feeBytes)).toBe(
      false,
    );
  });

  it("round-trips the hook data the forwarder will parse", () => {
    const p = plan();
    const data = encodeDepositForBurnWithHookData(p);
    const hook = decodeForwardHookData(`0x${data.subarray(at.HOOK_DATA).toString("hex")}`);
    expect(hook.magic).toBe("cctp-forward");
    expect(hook.hyperCoreMintRecipient).toBe(HYPERCORE_RECIPIENT);
    expect(hook.hyperCoreDestinationDex).toBe(0);
  });

  it("length-prefixes hook_data as a Borsh Vec<u8>", () => {
    const data = encodeDepositForBurnWithHookData(plan({ hookData: "0xdeadbeef" }));
    expect(data.readUInt32LE(at.HOOK_DATA_LENGTH)).toBe(4);
    expect(data).toHaveLength(104);
    expect(data.subarray(at.HOOK_DATA).toString("hex")).toBe("deadbeef");
  });
});

// --- 5. Fund-safety invariants re-checked at build time -------------------

describe("fund-safety invariants", () => {
  it("keeps the user's HyperCore address out of mintRecipient and destinationCaller", () => {
    const p = plan();
    const data = encodeDepositForBurnWithHookData(p);
    const at = DEPOSIT_FOR_BURN_WITH_HOOK_LAYOUT;

    const forwarder = CCTP_FORWARDER_HYPEREVM.devnet.toLowerCase();
    const mintRecipient = new PublicKey(data.subarray(at.MINT_RECIPIENT, at.DESTINATION_CALLER));
    const destinationCaller = new PublicKey(data.subarray(at.DESTINATION_CALLER, at.MAX_FEE));

    expect(solanaPubkeyToEvmAddress(mintRecipient)).toBe(forwarder);
    expect(solanaPubkeyToEvmAddress(destinationCaller)).toBe(forwarder);
    expect(solanaPubkeyToEvmAddress(mintRecipient)).not.toBe(HYPERCORE_RECIPIENT.toLowerCase());

    // The user's address appears exactly once in the whole payload: inside the
    // hook. Count the occurrences to be sure.
    const needle = HYPERCORE_RECIPIENT.slice(2).toLowerCase();
    const hex = data.toString("hex");
    expect(hex.split(needle).length - 1).toBe(1);
    expect(hex.indexOf(needle)).toBeGreaterThanOrEqual(at.HOOK_DATA * 2);
  });

  it("refuses a plan whose mintRecipient and destinationCaller disagree", () => {
    expect(() =>
      encodeDepositForBurnWithHookData(
        plan({ destinationCaller: new PublicKey("11111111111111111111111111111112") }),
      ),
    ).toThrow(/same CctpForwarder address/i);
  });

  it("refuses a zeroed mintRecipient or destinationCaller", () => {
    const zero = new PublicKey(new Uint8Array(32));
    expect(() =>
      encodeDepositForBurnWithHookData(plan({ mintRecipient: zero, destinationCaller: zero })),
    ).toThrow(/must be set/);
  });

  it("refuses a plan whose mintRecipient is not the forwarder for its network", () => {
    // Agreeing with each other is not enough — they must be the RIGHT address.
    // Two copies of the user's own HyperCore address pass the equality check and
    // strand the funds permanently, which is exactly Circle's documented
    // warning. This is the last check before a burn.
    const userAsKey = evmAddressToSolanaPubkey(HYPERCORE_RECIPIENT);
    expect(() =>
      encodeDepositForBurnWithHookData(
        plan({ mintRecipient: userAsKey, destinationCaller: userAsKey }),
      ),
    ).toThrow(/must be the CctpForwarder for devnet/);
  });

  it("refuses the mainnet forwarder on a devnet plan, and vice versa", () => {
    // A cross-network forwarder is self-consistent, non-zero, and wrong.
    const mainnetKey = evmAddressToSolanaPubkey(CCTP_FORWARDER_HYPEREVM.mainnet);
    expect(() =>
      encodeDepositForBurnWithHookData(
        plan({ mintRecipient: mainnetKey, destinationCaller: mainnetKey }),
      ),
    ).toThrow(/must be the CctpForwarder for devnet/);

    const devnetKey = evmAddressToSolanaPubkey(CCTP_FORWARDER_HYPEREVM.devnet);
    expect(() =>
      encodeDepositForBurnWithHookData(
        plan({ network: "mainnet", mintRecipient: devnetKey, destinationCaller: devnetKey }),
      ),
    ).toThrow(/must be the CctpForwarder for mainnet/);
  });

  it("refuses a plan whose network has no configured forwarder", () => {
    expect(() =>
      encodeDepositForBurnWithHookData(plan({ network: "sepolia" as unknown as "devnet" })),
    ).toThrow(/No CctpForwarder address is configured/);
  });

  it("refuses an amount that does not exceed maxFee", () => {
    // Mirrors `require_gt!(amount, max_fee)` on chain — strictly greater.
    expect(() => encodeDepositForBurnWithHookData(plan({ maxFee: 10_000_000n }))).toThrow(
      /strictly greater/,
    );
    expect(() => encodeDepositForBurnWithHookData(plan({ maxFee: 10_000_001n }))).toThrow(
      BridgeError,
    );
  });

  it("refuses an empty or malformed hook", () => {
    // `require_gt!(params.hook_data.len(), 0)` — depositForBurnWithHook is not
    // depositForBurn, and an empty hook means the forwarder has no destination.
    expect(() => encodeDepositForBurnWithHookData(plan({ hookData: "0x" }))).toThrow(/empty/);
    expect(() => encodeDepositForBurnWithHookData(plan({ hookData: "0xabc" }))).toThrow(
      /even-length hex/,
    );
    expect(() => encodeDepositForBurnWithHookData(plan({ hookData: "0xzz" }))).toThrow(
      /even-length hex/,
    );
  });

  it("refuses a non-positive amount", () => {
    expect(() => encodeDepositForBurnWithHookData(plan({ amount: 0n }))).toThrow(/positive u64/);
  });
});

// --- 6. The instruction object itself --------------------------------------

describe("buildDepositForBurnWithHookInstruction", () => {
  it("returns a real TransactionInstruction for TokenMessengerMinterV2", () => {
    const ix = buildDepositForBurnWithHookInstruction(plan(), accounts());
    expect(ix.programId.toBase58()).toBe(TOKEN_MESSENGER_MINTER_V2_PROGRAM_ID.toBase58());
    expect(ix.keys).toHaveLength(18);
    expect(ix.data).toHaveLength(156);
    expect(ix.keys.every((k) => k.pubkey instanceof PublicKey)).toBe(true);
    // No stray `name` field leaks into the on-wire metas.
    expect(Object.keys(ix.keys[0]!).sort()).toEqual(["isSigner", "isWritable", "pubkey"]);
  });

  it("goes into a Transaction and compiles", () => {
    // The cheapest proof that web3.js considers the account list well-formed.
    const tx = new Transaction({
      feePayer: SPONSOR,
      blockhash: "11111111111111111111111111111111",
      lastValidBlockHeight: 1,
    }).add(buildDepositForBurnWithHookInstruction(plan(), accounts()));
    expect(() => tx.compileMessage()).not.toThrow();
    expect(tx.compileMessage().instructions).toHaveLength(1);
  });

  it("is deterministic for a given plan", () => {
    const p = plan();
    const a = buildDepositForBurnWithHookInstruction(p, accounts());
    const b = buildDepositForBurnWithHookInstruction(p, accounts());
    expect(a.data.equals(b.data)).toBe(true);
    expect(a.keys.map((k) => k.pubkey.toBase58())).toEqual(b.keys.map((k) => k.pubkey.toBase58()));
  });

  it("works on mainnet, pointing local_token at the mainnet mint", () => {
    const mainnetPlan = buildBridgePlan({
      network: "mainnet",
      amount: 10_000_000n,
      owner: WALLET_B,
      hyperCoreRecipient: HYPERCORE_RECIPIENT,
      feeQuote: {
        finalityThreshold: CCTP_FINALITY.FAST,
        protocolFeeBps: 1,
        forwardFee: 216_109n,
        raw: { finalityThreshold: CCTP_FINALITY.FAST, minimumFee: 1 },
      },
      preflight: PASSED,
    });
    const metas = buildDepositForBurnWithHookAccountMetas(mainnetPlan, accounts());
    expect(metas.find((m) => m.name === "burn_token_mint")!.pubkey.toBase58()).toBe(
      USDC_MINT.mainnet,
    );
    expect(metas.find((m) => m.name === "local_token")!.pubkey.toBase58()).toBe(
      "CRBBbuLCyrkQy4dCTHxqstSmDQv4ajBeUVb9qUdMVaP1",
    );
    // Same program accounts on both clusters.
    expect(metas.find((m) => m.name === "remote_token_messenger")!.pubkey.toBase58()).toBe(
      "3WG7G3vPxz4a6bdBb9Xic2YL4QM84ru1YcVYskcweVHY",
    );
  });

  it("accepts a freshly generated event-data keypair", () => {
    // What the orchestrator actually does.
    const eventData = Keypair.generate();
    const ix = buildDepositForBurnWithHookInstruction(
      plan(),
      accounts({ messageSentEventData: eventData.publicKey }),
    );
    const meta = ix.keys[11]!;
    expect(meta.pubkey.equals(eventData.publicKey)).toBe(true);
    expect(meta.isSigner).toBe(true);
    expect(meta.isWritable).toBe(true);
  });
});
