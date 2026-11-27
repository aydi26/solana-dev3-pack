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
 * WHAT IS BUILT, AND WHAT IS STILL UNPROVEN
 *
 * `buildBridgePlan` does all the validated judgement: fee quoting, hook
 * encoding, forwarder addressing, every fund-safety invariant.
 *
 * `buildDepositForBurnWithHookInstruction` now assembles the real instruction.
 * Its 18 accounts, their signer/writable flags, and the Borsh payload layout
 * are ported from Circle's own program sources and IDL, and the PDAs are
 * pinned against the live programs on devnet and mainnet:
 *
 *   - IDL vendored at packages/cctp/src/idl/token_messenger_minter_v2.json
 *     (from github.com/circlefin/solana-cctp-contracts)
 *   - PDA derivations in packages/cctp/src/pdas.ts, with the seed table and
 *     the on-chain evidence in packages/cctp/src/pdas.test.ts
 *   - remote_token_messenger is seeded by the DESTINATION DOMAIN rendered as a
 *     DECIMAL ASCII STRING — "19", two bytes. Confirmed by reading domain=19
 *     out of the account that lives at that address on both clusters.
 *
 * ALREADY CONFIRMED by a read-only devnet simulateTransaction on 2026-11-27
 * (nothing signed, nothing burned — see the module doc comment in
 * packages/cctp/src/bridge.ts for the full program log):
 *
 *   - err: null, 44232 of 200000 compute units. No compute-budget ix needed.
 *   - All 18 accounts accepted, every PDA resolved, the Borsh payload decoded.
 *   - A SPONSOR FEE PAYER DISTINCT FROM THE BURN AUTHORITY WORKS. That was the
 *     non-negotiable one (ADR-0004) and the hardest sub-question of OQ-2.
 *   - The Iris-quoted maxFee cleared the on-chain min_fee (which reads 0).
 *
 * What only a real run can settle, and this spike is for:
 *
 *   1. Does a submitted burn confirm, and with what signature?
 *   2. FEE PAYER IS THE SPONSOR, NOT THE BURN AUTHORITY. Wallet B holds no SOL
 *      and wallet A must never fund it. See docs/adr/0004-*.md. Set
 *      LETHE_FEE_PAYER_KEYPAIR_PATH to a SECOND, funded keypair to repeat that
 *      check against a real submission rather than a simulation.
 *   3. Does Circle attest it, and does the cctp-forward hook actually credit
 *      HyperCore? This is the part no simulation can reach.
 *   4. End-to-end latency to the HyperCore credit.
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
 *   - The run SIMULATES before it submits and aborts if simulation fails. Set
 *     LETHE_SPIKE_DRY_RUN=1 to stop after the simulation and burn nothing.
 *
 * Run: pnpm spike spikes/04-solana-to-hypercore.ts
 */

import "dotenv/config";
import { Connection, Keypair, Transaction, type TransactionInstruction } from "@solana/web3.js";
import { CCTP_DOMAIN, CCTP_FORWARDER_HYPEREVM, USDC_MINT, type Network } from "@lethe/config";
import {
  associatedTokenAddress,
  buildBridgePlan,
  buildDepositForBurnWithHookAccountMetas,
  buildDepositForBurnWithHookInstruction,
  decodeForwardHookData,
  messageSentEventAccountSize,
  quoteFees,
} from "@lethe/cctp";
import { getAccountValue, preflightRecipient, waitForCredit } from "@lethe/hyperliquid";
import { loadKeypair } from "@lethe/core";

const AMOUNT = 2_000_000n; // 2 USDC
const network = (process.env.LETHE_NETWORK ?? "devnet") as Network;
const recipient = process.env.HYPERLIQUID_RECIPIENT;
const dryRun = process.env.LETHE_SPIKE_DRY_RUN === "1";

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

// THE FEE PAYER IS THE SPONSOR. In the real flow wallet B holds zero SOL and
// wallet A must never fund it (ADR-0004), so the sponsor is a separate keypair
// that pays the transaction fee and the MessageSent rent. Using a distinct key
// here is also the only way this run answers that part of OQ-2.
const sponsorPath = process.env.LETHE_FEE_PAYER_KEYPAIR_PATH;
const sponsor = sponsorPath ? loadKeypair(sponsorPath) : wallet;
const sponsorIsSeparate = !sponsor.publicKey.equals(wallet.publicKey);

console.log("=".repeat(78));
console.log("SPIKE 04 · Solana -> HyperCore via CCTP V2");
console.log("=".repeat(78));
console.log(`network:     ${network}`);
console.log(`source:      domain ${CCTP_DOMAIN.SOLANA} (Solana)`);
console.log(`destination: domain ${CCTP_DOMAIN.HYPEREVM} (HyperEVM)`);
console.log(`forwarder:   ${CCTP_FORWARDER_HYPEREVM[network]}`);
console.log(`mint:        ${USDC_MINT[network]}`);
console.log(`burn wallet: ${wallet.publicKey.toBase58()}  (burn authority)`);
console.log(`sponsor:     ${sponsor.publicKey.toBase58()}  (fee payer + rent)`);
console.log(`recipient:   ${recipient}`);
console.log(`amount:      ${AMOUNT} base units (${Number(AMOUNT) / 1e6} USDC)`);
console.log(`mode:        ${dryRun ? "DRY RUN (simulate only)" : "LIVE (will burn USDC)"}`);

if (!sponsorIsSeparate) {
  console.log();
  console.log("!! Sponsor == burn wallet. The run will still work, but it does NOT");
  console.log("!! answer the OQ-2 sub-question 'does a separate fee payer work with");
  console.log("!! this account layout?'. Set LETHE_FEE_PAYER_KEYPAIR_PATH to a second,");
  console.log("!! SOL-funded keypair to settle it.");
}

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

// MessageTransmitterV2 allocates the MessageSent account here. Throwaway
// keypair, must co-sign, rent paid by the SPONSOR. Reclaimable afterwards with
// MessageTransmitterV2::reclaim_event_account.
const eventData = Keypair.generate();
const hookBytes = (plan.hookData.length - 2) / 2;
const eventSize = messageSentEventAccountSize(hookBytes);
const eventRent = await connection.getMinimumBalanceForRentExemption(eventSize);

const burnTokenAccount = associatedTokenAddress(wallet.publicKey, plan.burnToken);

console.log(`  burn token account:   ${burnTokenAccount.toBase58()} (ATA)`);
try {
  const bal = await connection.getTokenAccountBalance(burnTokenAccount);
  console.log(`  USDC balance:         ${bal.value.amount} base units`);
  if (BigInt(bal.value.amount) < AMOUNT) {
    console.log(`  ✗ Not enough USDC. Need ${AMOUNT}.`);
    process.exit(1);
  }
} catch {
  console.log("  ✗ No USDC token account at that address. Fund the wallet first.");
  console.log("    (The real flow relies on UNSHIELD having left USDC in wallet B's ATA;");
  console.log("     nobody may create that account FOR wallet B — see ADR-0004.)");
  process.exit(1);
}

console.log(`  messageSentEventData: ${eventData.publicKey.toBase58()} (throwaway)`);
console.log(`    account size:       ${eventSize} bytes (${hookBytes}-byte hook)`);
console.log(`    rent:               ${eventRent} lamports (${eventRent / 1e9} SOL)`);

const sponsorSol = await connection.getBalance(sponsor.publicKey);
const burnWalletSol = await connection.getBalance(wallet.publicKey);
console.log(`  sponsor SOL:          ${sponsorSol / 1e9}`);
console.log(`  burn wallet SOL:      ${burnWalletSol / 1e9}  (may legitimately be 0)`);
if (sponsorSol < eventRent + 10_000) {
  console.log("  ✗ Sponsor cannot cover the rent plus the transaction fee.");
  process.exit(1);
}

let instruction: TransactionInstruction;
try {
  instruction = buildDepositForBurnWithHookInstruction(plan, {
    feePayer: sponsor.publicKey,
    messageSentEventData: eventData.publicKey,
    burnTokenAccount,
  });
} catch (error) {
  console.log(`  ✗ builder refused: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
}

console.log();
console.log(`  programId: ${instruction.programId.toBase58()}`);
console.log(`  data:      ${instruction.data.length} bytes`);
console.log(`             ${instruction.data.toString("hex")}`);
console.log();
console.log("  accounts (name / signer / writable / address):");
for (const [i, meta] of buildDepositForBurnWithHookAccountMetas(plan, {
  feePayer: sponsor.publicKey,
  messageSentEventData: eventData.publicKey,
  burnTokenAccount,
}).entries()) {
  const flags = `${meta.isSigner ? "S" : "-"}${meta.isWritable ? "W" : "-"}`;
  console.log(
    `   ${String(i).padStart(2)} ${meta.name.padEnd(30)} ${flags}  ${meta.pubkey.toBase58()}`,
  );
}

// --- Simulate --------------------------------------------------------------
// Free, and it reports the exact program error without burning anything. If the
// account layout or a PDA seed is wrong, this is where we find out.
console.log(`\n${"-".repeat(78)}`);
console.log("SIMULATION");
console.log("-".repeat(78));

const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash();
const tx = new Transaction({
  feePayer: sponsor.publicKey,
  blockhash,
  lastValidBlockHeight,
}).add(instruction);
tx.sign(sponsor, wallet, eventData);

const sim = await connection.simulateTransaction(tx);
console.log(`  units consumed: ${sim.value.unitsConsumed ?? "?"}`);
for (const line of sim.value.logs ?? []) console.log(`    ${line}`);
if (sim.value.err) {
  console.log();
  console.log(`  ✗ SIMULATION FAILED: ${JSON.stringify(sim.value.err)}`);
  console.log();
  console.log("  Nothing was burned. Record the error verbatim in OQ-2 and check, in order:");
  console.log("    - AccountNotInitialized on remote_token_messenger -> the domain seed");
  console.log('      (it must be the decimal ASCII string, e.g. "19")');
  console.log("    - InvalidDestinationDomain -> plan.destinationDomain vs the account's domain");
  console.log("    - DenylistedAccount -> the burn authority is denylisted by Circle");
  console.log("    - InsufficientMaxFee -> the Iris quote is below the on-chain min_fee");
  console.log("    - MaxFeeMustBeLessThanAmount -> amount must strictly exceed maxFee");
  console.log("    - ConstraintHasOne / ConstraintRaw on burn_token_account -> wrong ATA");
  console.log("    - a signature error naming the sponsor -> the separate fee payer is the issue");
  process.exit(1);
}
console.log("  ✓ simulation passed");

if (dryRun) {
  console.log("\n  LETHE_SPIKE_DRY_RUN=1 — stopping before the burn. Nothing was spent.");
  process.exit(0);
}

// --- Submit ----------------------------------------------------------------
console.log(`\n${"-".repeat(78)}`);
console.log("SUBMIT — this burns real USDC");
console.log("-".repeat(78));

const startedAt = Date.now();
const baseline = await getAccountValue(recipient, { network });
console.log(`  HyperCore baseline: ${baseline} base units`);

let signature: string;
try {
  signature = await connection.sendRawTransaction(tx.serialize());
  console.log(`  signature: ${signature}`);
  const cluster = network === "devnet" ? "?cluster=devnet" : "";
  console.log(`  explorer:  https://explorer.solana.com/tx/${signature}${cluster}`);
  await connection.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, "confirmed");
  console.log("  ✓ confirmed on Solana");
} catch (error) {
  console.log(`  ✗ submit failed: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
}

// --- Poll ------------------------------------------------------------------
console.log(`\n${"-".repeat(78)}`);
console.log("HYPERCORE CREDIT");
console.log("-".repeat(78));
const result = await waitForCredit({
  network,
  address: recipient,
  expected: plan.summary.estimatedCredited,
  baseline,
  timeoutMs: 180_000,
  onPoll: ({ attempt, current, elapsedMs }) =>
    console.log(`  poll ${attempt}: ${current} base units after ${Math.round(elapsedMs / 1000)}s`),
});
console.log(
  result.credited
    ? `  ✓ credited ${result.delta} base units after ${Math.round(result.elapsedMs / 1000)}s`
    : `  ⏳ not visible after ${Math.round(result.elapsedMs / 1000)}s — Circle may still be attesting`,
);
console.log(`  total elapsed since submit: ${Math.round((Date.now() - startedAt) / 1000)}s`);

console.log(`\n${"=".repeat(78)}`);
console.log("Record in docs/03-open-questions.md — OQ-2:");
console.log(`  - signature:            ${signature}`);
console.log(`  - separate fee payer:   ${sponsorIsSeparate ? "YES — tested" : "NOT tested"}`);
console.log(`  - sponsor:              ${sponsor.publicKey.toBase58()}`);
console.log(`  - burn authority:       ${wallet.publicKey.toBase58()}`);
console.log(`  - maxFee accepted:      ${plan.maxFee} base units (simulation + submit passed)`);
console.log(`  - messageSentEventData: ${eventData.publicKey.toBase58()}`);
console.log(`  - HyperCore credited:   ${result.credited ? `yes, ${result.delta}` : "not yet"}`);
console.log(`  - latency:              ${Math.round(result.elapsedMs / 1000)}s`);
console.log("  - if it failed: the exact error, so we can judge the Arbitrum pivot");
console.log("=".repeat(78));
