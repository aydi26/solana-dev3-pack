/**
 * PDA derivations for CCTP V2.
 *
 * These tests pin addresses rather than re-deriving logic, because a PDA helper
 * that is wrong in the same way as its test is worthless. Every expected value
 * below was read off the chain, not computed by this code:
 *
 * ```
 * $ node check.mjs              # getAccountInfo against both clusters
 *
 * devnet
 *   message_transmitter       W1k5ijkaSTo5iA5zChNpfzcy796fLhkBxfmJuR8W8HU  len=225  owner=CCTPV2Sm4Ad…
 *   token_messenger           AawthJCGRmggpfv9MMWV6Jmo9cue4gL9wUZgRBShg58W  len=177  owner=CCTPV2vPZJS…
 *   token_minter              E1bQJ8eMMn3zmeSewW3HQ8zmJr7KR75JonbwAtWx2bux  len=74   owner=CCTPV2vPZJS…
 *   local_token (devnet USDC) 7MwmWTK2R9Na6rnoSAEt5gytFmSZj9WLVdazvxvru9AU  len=130  owner=CCTPV2vPZJS…
 *   remote_token_messenger 19 3WG7G3vPxz4a6bdBb9Xic2YL4QM84ru1YcVYskcweVHY  len=44   owner=CCTPV2vPZJS…
 *                                 domain=19  tokenMessenger=0x…8fe6b999dc680ccfdd5bf7eb0974218be2542daa
 *   sender_authority          45hzrGLQ2EGo1Ln7QpXjDwb589GDQ9H2aEXXw6ds6BFE  MISSING (expected)
 *   __event_authority         6TCCnJ9R1m1RXFzyoH7GYH2J6NJDtZaUvfipPuLWxHNd  MISSING (expected)
 *
 * mainnet — identical except:
 *   local_token (mainnet USDC) CRBBbuLCyrkQy4dCTHxqstSmDQv4ajBeUVb9qUdMVaP1 len=130
 *   remote_token_messenger 19  domain=19  tokenMessenger=0x…28b5a0e9c621a5badaa536219b3a228c8168cf5d
 *
 * TokenMessenger.authority_bump = 254 on both clusters, matching the canonical
 * bump derived here — so `sender_authority_pda` is right even though the
 * account is never allocated.
 * ```
 *
 * The decisive line is `domain=19` decoded out of the account that lives at the
 * address derived from the seed `"19"`. That is the on-chain proof that the
 * destination-domain seed is a decimal ASCII string, which was the single most
 * likely thing to be wrong in this whole package.
 *
 * Recorded 2026-11-27 against api.devnet.solana.com and api.mainnet-beta.solana.com.
 * The tests themselves are offline — they only check that this code reproduces
 * those addresses.
 */

import { describe, expect, it } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { CCTP_DOMAIN, CCTP_SOLANA_PROGRAMS, USDC_MINT } from "@lethe/config";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  CCTP_PDA_SEEDS,
  MESSAGE_SENT_LAYOUT,
  MESSAGE_TRANSMITTER_V2_PROGRAM_ID,
  PdaError,
  TOKEN_MESSENGER_MINTER_V2_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  associatedTokenAddress,
  denylistAccountPda,
  deriveDepositForBurnPdas,
  localTokenPda,
  messageSentEventAccountSize,
  messageTransmitterPda,
  remoteTokenMessengerPda,
  senderAuthorityPda,
  tokenMessengerEventAuthorityPda,
  tokenMessengerPda,
  tokenMinterPda,
} from "./pdas.js";

const DEVNET_USDC = new PublicKey(USDC_MINT.devnet);
const MAINNET_USDC = new PublicKey(USDC_MINT.mainnet);
const OWNER = new PublicKey("11111111111111111111111111111112");

describe("program IDs", () => {
  it("matches the addresses in @lethe/config", () => {
    expect(MESSAGE_TRANSMITTER_V2_PROGRAM_ID.toBase58()).toBe(
      CCTP_SOLANA_PROGRAMS.MESSAGE_TRANSMITTER_V2,
    );
    expect(TOKEN_MESSENGER_MINTER_V2_PROGRAM_ID.toBase58()).toBe(
      CCTP_SOLANA_PROGRAMS.TOKEN_MESSENGER_MINTER_V2,
    );
  });

  it("uses the classic SPL Token program, not Token-2022", () => {
    // CCTP V2's IDL pins token_program to this address. Asserted again against
    // the vendored IDL in instruction.test.ts.
    expect(TOKEN_PROGRAM_ID.toBase58()).toBe("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
    expect(ASSOCIATED_TOKEN_PROGRAM_ID.toBase58()).toBe(
      "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
    );
  });
});

describe("PDAs pinned against the live programs", () => {
  it("derives message_transmitter", () => {
    expect(messageTransmitterPda().publicKey.toBase58()).toBe(
      "W1k5ijkaSTo5iA5zChNpfzcy796fLhkBxfmJuR8W8HU",
    );
  });

  it("derives token_messenger and token_minter", () => {
    expect(tokenMessengerPda().publicKey.toBase58()).toBe(
      "AawthJCGRmggpfv9MMWV6Jmo9cue4gL9wUZgRBShg58W",
    );
    expect(tokenMinterPda().publicKey.toBase58()).toBe(
      "E1bQJ8eMMn3zmeSewW3HQ8zmJr7KR75JonbwAtWx2bux",
    );
  });

  it("derives sender_authority with the bump the program stores", () => {
    const pda = senderAuthorityPda();
    expect(pda.publicKey.toBase58()).toBe("45hzrGLQ2EGo1Ln7QpXjDwb589GDQ9H2aEXXw6ds6BFE");
    // TokenMessenger.authority_bump read from chain on both clusters. The
    // program validates the PDA with `bump = token_messenger.authority_bump`,
    // so a mismatch here would be a hard failure at burn time.
    expect(pda.bump).toBe(254);
  });

  it("derives local_token per mint", () => {
    expect(localTokenPda(DEVNET_USDC).publicKey.toBase58()).toBe(
      "7MwmWTK2R9Na6rnoSAEt5gytFmSZj9WLVdazvxvru9AU",
    );
    expect(localTokenPda(MAINNET_USDC).publicKey.toBase58()).toBe(
      "CRBBbuLCyrkQy4dCTHxqstSmDQv4ajBeUVb9qUdMVaP1",
    );
  });

  it("derives the __event_authority that #[event_cpi] requires", () => {
    expect(tokenMessengerEventAuthorityPda().publicKey.toBase58()).toBe(
      "6TCCnJ9R1m1RXFzyoH7GYH2J6NJDtZaUvfipPuLWxHNd",
    );
  });

  it("seeds denylist_account by the burn authority", () => {
    expect(denylistAccountPda(OWNER).publicKey.toBase58()).toBe(
      "5Vtfctiap8BkojJCe3G3vCvxXPj9At7TiM9DCsAwptnB",
    );
    // Different owner, different marker — the seed really is the owner.
    expect(denylistAccountPda(DEVNET_USDC).publicKey.toBase58()).not.toBe(
      denylistAccountPda(OWNER).publicKey.toBase58(),
    );
  });
});

describe("remote_token_messenger — the seed most likely to be wrong", () => {
  it("derives the account that actually holds domain=19 on chain", () => {
    expect(remoteTokenMessengerPda(CCTP_DOMAIN.HYPEREVM).publicKey.toBase58()).toBe(
      "3WG7G3vPxz4a6bdBb9Xic2YL4QM84ru1YcVYskcweVHY",
    );
  });

  it("seeds with the domain as a DECIMAL ASCII STRING, not a u32", () => {
    // This is the whole point. Spelling it out so that a future refactor to
    // "cleaner" numeric seeds fails loudly instead of producing an address that
    // simply does not exist.
    const expected = PublicKey.findProgramAddressSync(
      [
        Buffer.from(CCTP_PDA_SEEDS.REMOTE_TOKEN_MESSENGER, "utf-8"),
        Buffer.from("19", "utf-8"), // 0x31 0x39
      ],
      TOKEN_MESSENGER_MINTER_V2_PROGRAM_ID,
    )[0];
    expect(remoteTokenMessengerPda(19).publicKey.equals(expected)).toBe(true);

    const u32le = Buffer.alloc(4);
    u32le.writeUInt32LE(19);
    const wrong = PublicKey.findProgramAddressSync(
      [Buffer.from(CCTP_PDA_SEEDS.REMOTE_TOKEN_MESSENGER, "utf-8"), u32le],
      TOKEN_MESSENGER_MINTER_V2_PROGRAM_ID,
    )[0];
    expect(remoteTokenMessengerPda(19).publicKey.equals(wrong)).toBe(false);
  });

  it("derives distinct accounts for other domains, matching the chain", () => {
    // Pinned from the same on-chain sweep; they prove the string seeding is not
    // a coincidence of domain 19.
    expect(remoteTokenMessengerPda(CCTP_DOMAIN.ETHEREUM).publicKey.toBase58()).toBe(
      "3EzN2mcmdfSNGXRCAixSpTteK6ywdmFDZZWvkMnznFt9",
    );
    expect(remoteTokenMessengerPda(CCTP_DOMAIN.ARBITRUM).publicKey.toBase58()).toBe(
      "53NSDvEXmUixWSsCQF5rnTxcKdihq19WXNaZFXrX3ojf",
    );
  });

  it("rejects a domain that is not a uint32", () => {
    expect(() => remoteTokenMessengerPda(-1)).toThrow(PdaError);
    expect(() => remoteTokenMessengerPda(1.5)).toThrow(/uint32/);
    expect(() => remoteTokenMessengerPda(0x1_0000_0000)).toThrow(/uint32/);
  });
});

describe("associatedTokenAddress", () => {
  it("reproduces an ATA the cluster agrees with", () => {
    // Circle's CCTP fee recipient on devnet, and the USDC token account the
    // cluster reports for it via getTokenAccountsByOwner. Checked 2026-11-27.
    expect(
      associatedTokenAddress(
        new PublicKey("AYG63YgrKLbp9B23ntcRemU8kSD7rZ7cNFGDo8DbEfTd"),
        DEVNET_USDC,
      ).toBase58(),
    ).toBe("2cDia1Ga9XDBGWVyFmaqiE7FKMDEtcy3xoRCW7B7S4es");

    // Same, on mainnet.
    expect(
      associatedTokenAddress(
        new PublicKey("4BPnUzFDibVcWQ5zzixGodRUHwqDxHYpUPdPYus3Bn56"),
        MAINNET_USDC,
      ).toBase58(),
    ).toBe("6zNSMmZGMhNyqZMHkx2L63DLuqh5qoqBhaQJPJD7Fvt3");
  });

  it("depends on both owner and mint", () => {
    expect(associatedTokenAddress(OWNER, DEVNET_USDC).toBase58()).not.toBe(
      associatedTokenAddress(OWNER, MAINNET_USDC).toBase58(),
    );
  });
});

describe("deriveDepositForBurnPdas", () => {
  it("returns every account the instruction needs", () => {
    const pdas = deriveDepositForBurnPdas({
      burnTokenMint: DEVNET_USDC,
      destinationDomain: CCTP_DOMAIN.HYPEREVM,
      owner: OWNER,
    });

    expect(Object.keys(pdas).sort()).toEqual(
      [
        "denylistAccount",
        "eventAuthority",
        "localToken",
        "messageTransmitter",
        "remoteTokenMessenger",
        "senderAuthority",
        "tokenMessenger",
        "tokenMinter",
      ].sort(),
    );

    expect(pdas.remoteTokenMessenger.publicKey.toBase58()).toBe(
      "3WG7G3vPxz4a6bdBb9Xic2YL4QM84ru1YcVYskcweVHY",
    );
    expect(pdas.localToken.publicKey.toBase58()).toBe(
      "7MwmWTK2R9Na6rnoSAEt5gytFmSZj9WLVdazvxvru9AU",
    );
  });

  it("is pure — same input, same output, no network", () => {
    const input = {
      burnTokenMint: DEVNET_USDC,
      destinationDomain: CCTP_DOMAIN.HYPEREVM,
      owner: OWNER,
    };
    const a = deriveDepositForBurnPdas(input);
    const b = deriveDepositForBurnPdas(input);
    expect(a.denylistAccount.publicKey.equals(b.denylistAccount.publicKey)).toBe(true);
  });
});

describe("messageSentEventAccountSize", () => {
  it("sizes Lethe's 56-byte forward hook at 484 bytes", () => {
    // 52 envelope + 148 message header + 228 burn-message header + 56 hook.
    expect(messageSentEventAccountSize(56)).toBe(484);
    expect(
      MESSAGE_SENT_LAYOUT.ENVELOPE +
        MESSAGE_SENT_LAYOUT.MESSAGE_HEADER +
        MESSAGE_SENT_LAYOUT.BURN_MESSAGE_HEADER,
    ).toBe(428);
  });

  it("grows one byte per hook byte", () => {
    expect(messageSentEventAccountSize(57) - messageSentEventAccountSize(56)).toBe(1);
    expect(messageSentEventAccountSize(0)).toBe(428);
  });

  it("rejects a nonsense length", () => {
    expect(() => messageSentEventAccountSize(-1)).toThrow(PdaError);
    expect(() => messageSentEventAccountSize(1.5)).toThrow(/non-negative integer/);
  });
});
