/**
 * SPIKE 04 — Can we land a CCTP burn from Solana into HyperCore?
 *
 * Question:  Can we build a valid `depositForBurnWithHook` on Solana, with a
 *            cctp-forward hook, that actually credits a HyperCore account?
 * Answers:   OQ-2
 * Cost:      ~2 USDC
 * Needs:     a preflight-green HyperCore recipient; USDC on the wallet
 *
 * Success:   USDC appears on the HyperCore account within ~30 seconds.
 *
 * THE HIGHEST-RISK UNKNOWN IN THE PROJECT.
 *
 * This is leg 4. Without it there is no product, only a private transfer between
 * two wallets. If it cannot be made to work, we pivot to the Arbitrum route:
 * Solana -> Arbitrum by plain CCTP, then Arbitrum -> HyperCore with
 * CctpExtension. Same privacy property (the hop happens before the bridge
 * either way), one more step, much better documented.
 *
 * MAKE THAT CALL ON DAY 1, NOT DAY 3.
 *
 * ---------------------------------------------------------------------------
 * WHAT IS MISSING, AND WHERE TO GET IT
 *
 * `buildBridgePlan` already does all the validated work: fee quoting, hook
 * encoding, forwarder addressing, every fund-safety invariant. This spike runs
 * it and prints the result, which is useful on its own.
 *
 * What does not exist is the Anchor instruction. To finish it:
 *
 *   1. Get the IDL for TokenMessengerMinterV2
 *      (CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe):
 *        anchor idl fetch CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe \
 *          --provider.cluster devnet > spikes/out/token-messenger-v2.json
 *      or vendor it from github.com/circlefin/solana-cctp-contracts
 *
 *   2. PORT, DO NOT RE-DERIVE, from Circle's reference example:
 *      github.com/circlefin/solana-cctp-contracts/blob/master/examples/v2/solana.ts
 *      PDAs needed: token_messenger, remote_token_messenger (seeded by the
 *      DESTINATION DOMAIN — 19 here, the part most likely to be wrong),
 *      token_minter, local_token, message_transmitter,
 *      message_sent_event_data, denylist_account.
 *
 *   3. FEE PAYER IS THE SPONSOR, NOT THE BURN AUTHORITY. Wallet B holds no SOL
 *      and wallet A must never fund it. See docs/adr/0004-*.md. Confirming that
 *      a separate fee payer works with this instruction's account layout is
 *      itself part of OQ-2.
 *
 * ---------------------------------------------------------------------------
 * SAFETY — read before running
 *
 * Spikes have no guardrails. This one burns real USDC with no undo.
 *
 *   - PREFLIGHT must be green. A non-existent recipient fails SILENTLY.
 *   - OQ-3 must be resolved first. A wrong forwarder address strands funds
 *     permanently. Run spike 03.
 *   - Use the smallest amount that clears the fees and the 1 USDC activation
 *     charge. 2 USDC to an existing account is plenty.
 *
 * Run: pnpm spike spikes/04-solana-to-hypercore.ts
 */

import "dotenv/config";
import { Connection } from "@solana/web3.js";
import { CCTP_DOMAIN, CCTP_FORWARDER_HYPEREVM, USDC_MINT, type Network } from "@silentrail/config";
import { buildBridgePlan, decodeForwardHookData, quoteFees } from "@silentrail/cctp";
import { preflightRecipient } from "@silentrail/hyperliquid";
import { loadKeypair } from "@silentrail/core";

const AMOUNT = 2_000_000n; // 2 USDC
const network = (process.env.SILENTRAIL_NETWORK ?? "devnet") as Network;
const recipient = process.env.HYPERLIQUID_RECIPIENT;

if (!recipient) {
  console.log("✗ Set HYPERLIQUID_RECIPIENT in .env first.");
  process.exit(1);
}

const connection = new Connection(
  process.env.SOLANA_RPC_URL ?? "https://api.devnet.solana.com",
  "confirmed",
);
// Using wallet A directly — this spike tests the BRIDGE leg in isolation, not
// the privacy flow. In the real flow this is wallet B.
const wallet = loadKeypair(process.env.SOLANA_KEYPAIR_PATH ?? "~/.config/solana/id.json");

console.log("=".repeat(78));
console.log("SPIKE 04 · Solana -> HyperCore via CCTP V2");
console.log("=".repeat(78));
console.log(`network:     ${network}`);
console.log(`source:      domain ${CCTP_DOMAIN.SOLANA} (Solana)`);
console.log(`destination: domain ${CCTP_DOMAIN.HYPEREVM} (HyperEVM)`);
console.log(`forwarder:   ${CCTP_FORWARDER_HYPEREVM[network]}`);
console.log(`mint:        ${USDC_MINT[network]}`);
console.log(`wallet:      ${wallet.publicKey.toBase58()}`);
console.log(`recipient:   ${recipient}`);
console.log(`amount:      ${AMOUNT} base units (${Number(AMOUNT) / 1e6} USDC)`);

if (network === "devnet") {
  console.log();
  console.log("!! The testnet forwarder address is UNVERIFIED (OQ-3).");
  console.log("!! Run `pnpm spike spikes/03-verify-forwarder.ts` first.");
  console.log("!! A wrong forwarder strands funds permanently.");
}

// --- PREFLIGHT -------------------------------------------------------------
console.log(`\n${"-".repeat(78)}`);
console.log("PREFLIGHT");
console.log("-".repeat(78));
let proof;
try {
  proof = await preflightRecipient({ network, address: recipient });
  console.log(`  ✓ exists on Hyperliquid ${proof.checkedAgainst}`);
  console.log(`    userHasSentTx=${proof.raw.userHasSentTx} isNew=${proof.recipientIsNew}`);
  console.log(`    raw: ${JSON.stringify(proof.raw)}`);
} catch (error) {
  console.log(`  ✗ ${error instanceof Error ? error.message : error}`);
  console.log("\n  STOP. Burning to this address would lose the USDC silently.");
  process.exit(1);
}

// --- Quote -----------------------------------------------------------------
console.log(`\n${"-".repeat(78)}`);
console.log("FEE QUOTE");
console.log("-".repeat(78));
const feeQuote = await quoteFees({ network });
console.log(`  finalityThreshold: ${feeQuote.finalityThreshold}`);
console.log(`  protocolFeeBps:    ${feeQuote.protocolFeeBps}`);
console.log(`  forwardFee:        ${feeQuote.forwardFee} base units`);
console.log(`  raw:               ${JSON.stringify(feeQuote.raw)}`);

// --- Plan ------------------------------------------------------------------
console.log(`\n${"-".repeat(78)}`);
console.log("BRIDGE PLAN (all validated logic — this part works)");
console.log("-".repeat(78));
const plan = buildBridgePlan({
  network,
  amount: AMOUNT,
  owner: wallet.publicKey,
  hyperCoreRecipient: recipient,
  feeQuote,
  preflight: proof,
  recipientIsNew: proof.recipientIsNew,
});

console.log(`  burnToken:            ${plan.burnToken.toBase58()}`);
console.log(`  owner:                ${plan.owner.toBase58()}`);
console.log(`  destinationDomain:    ${plan.destinationDomain}`);
console.log(`  mintRecipient:        ${plan.mintRecipient.toBase58()}`);
console.log(`  destinationCaller:    ${plan.destinationCaller.toBase58()}`);
console.log(`    (both = forwarder ${plan.summary.forwarder}, NOT the user)`);
console.log(`  maxFee:               ${plan.maxFee}`);
console.log(`  minFinalityThreshold: ${plan.minFinalityThreshold}`);
console.log(`  hookData:             ${plan.hookData}`);
console.log(`  decoded:              ${JSON.stringify(decodeForwardHookData(plan.hookData))}`);
console.log();
console.log(`  in:        ${Number(plan.summary.grossAmount) / 1e6} USDC`);
console.log(`  maxFee:    ${Number(plan.summary.maxFee) / 1e6} USDC`);
console.log(`  net:       ${Number(plan.summary.netAmount) / 1e6} USDC`);
console.log(`  activation:${Number(plan.summary.activationFee) / 1e6} USDC`);
console.log(`  credited:  ${Number(plan.summary.estimatedCredited) / 1e6} USDC`);

// --- Instruction -----------------------------------------------------------
console.log(`\n${"-".repeat(78)}`);
console.log("INSTRUCTION");
console.log("-".repeat(78));
console.log(`  wallet SOL: ${(await connection.getBalance(wallet.publicKey)) / 1e9}`);
console.log();
console.log("  ✗ NOT IMPLEMENTED — this is the whole point of OQ-2.");
console.log();
console.log("  Next steps are in the header comment of this file. Summary:");
console.log("    1. anchor idl fetch CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe");
console.log("    2. port the PDA derivations from circlefin/solana-cctp-contracts");
console.log("       examples/v2/solana.ts — do NOT re-derive them");
console.log("    3. fee payer = sponsor, NOT the burn authority");
console.log("    4. implement buildDepositForBurnWithHookInstruction in");
console.log("       packages/cctp/src/bridge.ts");
console.log("    5. submit, then poll the Hyperliquid info API for the credit");

console.log(`\n${"=".repeat(78)}`);
console.log("Record in docs/03-open-questions.md — OQ-2:");
console.log("  - did the preflight and plan above produce sane values?");
console.log("  - once implemented: did the burn land? signature + latency");
console.log("  - did a SEPARATE fee payer work with this account layout?");
console.log("  - how long until HyperCore showed the credit?");
console.log("  - if it failed: the exact error, so we can judge the Arbitrum pivot");
console.log("=".repeat(78));
