/**
 * SPIKE 05 — Does a HyperCore-internal usdSend reach a fresh address?
 *
 * Question:  Can `usdSend` from an account we control credit a destination that
 *            Circle's CCTP forwarding service would refuse — i.e. an address
 *            that does not exist on Hyperliquid mainnet?
 * Answers:   OQ-5, which gates ADR-0007
 * Cost:      ~2 USDC on HyperCore
 * Needs:     an EVM keypair with a HyperCore balance (EIP-712 signing)
 *
 * Success:   we know definitively whether `usdSend` relaxes the existence
 *            constraint, or merely turns a silent failure into a readable error.
 *
 * ---------------------------------------------------------------------------
 * WHY THIS IS WORTH MORE THAN IT LOOKS
 *
 * If `usdSend` can credit a fresh address, then ADR-0007 becomes viable and we
 * get three things at once:
 *
 *   1. the silent-failure class disappears from the CCTP leg — we bridge to a
 *      relay account we pre-activated, which always exists;
 *   2. the user's destination stops appearing on Solana. Today it is encoded in
 *      hookData inside a PUBLIC Solana transaction, so the destination is public
 *      even though the A->B link is not. This is a real privacy gap we have not
 *      advertised and should not;
 *   3. the two demo paths in docs/04-demo-runbook.md collapse into one, because
 *      a genuinely fresh destination becomes demonstrable on testnet.
 *
 * If it cannot, we learn that too, and ADR-0007 gets rejected in favour of
 * keeping ADR-0003 — at the cost of nothing but this script.
 *
 * Note the asymmetry worth testing for: even a `usdSend` that REFUSES a fresh
 * address is an improvement, because it returns {"status":"err"} instead of
 * burning the funds silently. Record which of the two outcomes we got.
 *
 * ---------------------------------------------------------------------------
 * RE-SCOPED 2026-11-26 — two destinations, one script
 *
 * ADR-0008 made step 7 part of the pipeline regardless of the answer above: the
 * relay forwards to the user's own account, which exists. So this spike now
 * runs either of two experiments, depending on one env var:
 *
 *   HYPERCORE_USDSEND_DESTINATION=0x...   the re-scoped OQ-5: forward to an
 *                                         account that EXISTS (your own). Runs
 *                                         the product path, gate included.
 *   (unset)                               the original question: probe a
 *                                         derived address Hyperliquid has never
 *                                         seen. Bypasses the gate on purpose,
 *                                         because the gate's prediction is
 *                                         exactly what is under test.
 *
 * Run the existing-destination one first. It is the one on the critical path.
 *
 * ---------------------------------------------------------------------------
 * EIP-712 PARAMETERS
 *
 * Testnet: chainId 421614, signatureChainId "0x66eee", hyperliquidChain "Testnet"
 *
 * `signatureChainId` turned out NOT to be a network selector — Hyperliquid's own
 * SDK hardcodes "0x66eee" on both networks and comments that it "can be any
 * chain". What pins the environment is `hyperliquidChain`. The only invariant is
 * domain.chainId === Number(signatureChainId), which `usdSendDomain` enforces by
 * deriving one from the other. See packages/hyperliquid/src/usdsend.ts.
 *
 * Mainnet is refused by `usdSend` until a mainnet run is recorded. Not because
 * the encoding is unknown, but because nothing here has ever run there and OQ-6
 * is open.
 *
 * Run: pnpm spike spikes/05-hypercore-usdsend.ts
 */

import "dotenv/config";
import { HYPERLIQUID_API_URL, baseUnitsToUsdc } from "@lethe/config";
import {
  getAccountValue,
  keccak256,
  postExchange,
  preTransferCheck,
  privateKeyToAddress,
  signUsdSend,
  toHex,
  tryPreflightRecipient,
  usdSend,
  waitForCredit,
  UsdSendFailedError,
} from "@lethe/hyperliquid";

const NETWORK = "devnet" as const; // Hyperliquid testnet
const AMOUNT = 1_000_000n; // 1 USDC in base units
const API = HYPERLIQUID_API_URL[NETWORK];

// An EVM private key whose HyperCore account holds a couple of USDC.
// NOT a Solana keypair — usdSend needs a secp256k1 EIP-712 signature.
const privateKey = process.env.HYPERCORE_EVM_PRIVATE_KEY;

// Optional: the re-scoped experiment. An account that already exists — yours.
const configuredDestination = process.env.HYPERCORE_USDSEND_DESTINATION?.trim();

console.log("=".repeat(78));
console.log("SPIKE 05 · HyperCore usdSend");
console.log("=".repeat(78));
console.log(`api:     ${API}`);
console.log(`amount:  ${baseUnitsToUsdc(AMOUNT)} USDC`);

if (!privateKey) {
  console.log();
  console.log("✗ Set HYPERCORE_EVM_PRIVATE_KEY in .env.");
  console.log();
  console.log("  This must be an EVM key (secp256k1) whose HyperCore account holds");
  console.log("  ~2 USDC on testnet. It is NOT one of the Solana keypairs — it is the");
  console.log("  relay signer from ADR-0008 step 7.");
  console.log();
  console.log("  Optional: HYPERCORE_USDSEND_DESTINATION=0x... to forward to an account");
  console.log("  that already exists (the re-scoped OQ-5). Unset probes a fresh address.");
  console.log();
  console.log("  Testnet USDC: https://app.hyperliquid-testnet.xyz  (faucet in the UI)");
  process.exit(1);
}

const sender = privateKeyToAddress(privateKey);

// A destination Hyperliquid has certainly never seen, used when no existing
// account is configured.
const fresh = toHex(keccak256(new TextEncoder().encode(`lethe-spike-05-${sender}`)).slice(12));

const destination = (configuredDestination ?? fresh).toLowerCase();
const probingFresh = !configuredDestination;

console.log(`sender:  ${sender}`);
console.log(
  `dest:    ${destination}  ${probingFresh ? "(derived, expected fresh)" : "(configured)"}`,
);

// --- Baseline ---------------------------------------------------------------
console.log(`\n${"-".repeat(78)}`);
console.log("BASELINE");
console.log("-".repeat(78));

const senderBalance = await getAccountValue(sender, { network: NETWORK });
console.log(`  sender balance: ${baseUnitsToUsdc(senderBalance)} USDC`);
if (senderBalance < 2_000_000n) {
  console.log("  ✗ Need at least 2 USDC on the sender's HyperCore account.");
  process.exit(1);
}

const destinationBaseline = await getAccountValue(destination, { network: NETWORK });
console.log(`  dest baseline:  ${baseUnitsToUsdc(destinationBaseline)} USDC`);

// Note the `source`: with a real sender the `fee` field is meaningful, which is
// one of OQ-5's sub-questions.
const check = await preTransferCheck(destination, { network: NETWORK, source: sender });
console.log(`  dest preTransferCheck: ${JSON.stringify(check)}`);

if (probingFresh && check.userExists) {
  console.log("  ! Unexpected: the 'fresh' address already exists. Change the seed.");
  process.exit(1);
}
if (!probingFresh && !check.userExists) {
  console.log("  ✗ The configured destination does not exist on Hyperliquid testnet.");
  console.log("    Activate it in the testnet UI, or unset the var to probe a fresh one.");
  process.exit(1);
}
console.log(
  probingFresh
    ? "  ✓ confirmed: destination does NOT exist on Hyperliquid"
    : "  ✓ confirmed: destination exists",
);

// Does our own PREFLIGHT refuse it? Informational: PREFLIGHT answers the CCTP
// question (existence on MAINNET), which is not the question usdSend asks.
const viaPreflight = await tryPreflightRecipient({ network: NETWORK, address: destination });
console.log(`  CCTP PREFLIGHT verdict (mainnet-routed): ${viaPreflight.ok ? "PASS" : "REFUSE"}`);

// --- usdSend ----------------------------------------------------------------
console.log(`\n${"-".repeat(78)}`);
console.log("USDSEND — the experiment");
console.log("-".repeat(78));

let raw: unknown;
let accepted = false;

if (probingFresh) {
  // DELIBERATE GATE BYPASS. `usdSend` refuses a destination that does not
  // exist; that refusal is the behaviour under test, so this branch signs and
  // posts directly. Never do this in the product flow.
  const signed = signUsdSend({
    network: NETWORK,
    destination,
    amount: AMOUNT,
    privateKey,
  });
  console.log(`  action: ${JSON.stringify(signed.request.action)}`);
  console.log(`  digest: ${signed.digest}`);
  console.log(`  sig:    r=${signed.request.signature.r}`);
  console.log(`          s=${signed.request.signature.s} v=${signed.request.signature.v}`);
  console.log("  (gate bypassed on purpose — the destination does not exist)");
  console.log();

  try {
    raw = await postExchange(signed.request, { network: NETWORK });
    accepted = (raw as { status?: string }).status === "ok";
    console.log(`  response (verbatim): ${JSON.stringify(raw)}`);
  } catch (error) {
    // Keep going: the reporting block below is the point of the spike, and an
    // HTTP-level refusal is itself an answer worth writing down.
    console.log(`  ✗ transport/HTTP failure: ${error instanceof Error ? error.message : error}`);
  }
} else {
  try {
    const result = await usdSend({
      network: NETWORK,
      destination,
      amount: AMOUNT,
      privateKey,
    });
    raw = result.raw;
    accepted = true;
    console.log(`  action: ${JSON.stringify(result.request.action)}`);
    console.log(`  digest: ${result.digest}`);
    console.log(`  sig:    r=${result.request.signature.r}`);
    console.log(`          s=${result.request.signature.s} v=${result.request.signature.v}`);
    console.log();
    console.log(`  response (verbatim): ${JSON.stringify(raw)}`);
  } catch (error) {
    if (!(error instanceof UsdSendFailedError)) throw error;
    raw = error.detail.raw;
    console.log(`  response (verbatim): ${JSON.stringify(raw)}`);
    console.log(`  ✗ refused: ${error.message}`);
  }
}

// --- Did it land? -----------------------------------------------------------
console.log(`\n${"-".repeat(78)}`);
console.log("CREDIT — how long until clearinghouseState shows it");
console.log("-".repeat(78));

const started = Date.now();
const credit = await waitForCredit({
  network: NETWORK,
  address: destination,
  expected: 1n, // any increase at all; the exact amount is the fee question
  baseline: destinationBaseline,
  // A rejected action should credit nothing; poll briefly to prove outcome B
  // really is B, then stop. An accepted one gets the full window.
  timeoutMs: accepted ? 60_000 : 15_000,
  intervalMs: 3_000,
  onPoll: ({ attempt, current, elapsedMs }) =>
    console.log(`  poll ${attempt} @ ${elapsedMs}ms: ${baseUnitsToUsdc(current)} USDC`),
});

const senderAfter = await getAccountValue(sender, { network: NETWORK });
const debited = senderBalance - senderAfter;

console.log();
console.log(`  credited:      ${credit.credited ? "YES" : "NOT VISIBLE"}`);
console.log(
  `  delta on dest: ${credit.delta >= 0n ? "+" : ""}${baseUnitsToUsdc(credit.delta)} USDC`,
);
console.log(`  debited sender: ${baseUnitsToUsdc(debited)} USDC`);
console.log(`  fee implied:   ${baseUnitsToUsdc(debited - credit.delta)} USDC`);
console.log(
  `  latency:       ${credit.credited ? `${Date.now() - started}ms` : `>${credit.elapsedMs}ms`}`,
);
console.log(`  accepted:      ${accepted}`);

// --- What to record ---------------------------------------------------------
console.log(`\n${"=".repeat(78)}`);
console.log("Record in docs/03-open-questions.md — OQ-5. The three outcomes:");
console.log();
console.log('  A) {"status":"ok"} AND the fresh address shows a balance');
console.log("     -> usdSend RELAXES the constraint. ADR-0007 is viable. Big win:");
console.log("        one demo path, destination off Solana, no silent-failure class.");
console.log();
console.log('  B) {"status":"err", ...} with a readable message');
console.log("     -> constraint holds, but failure is LOUD not silent. Partial win.");
console.log("        Paste the exact message — PREFLIGHT should learn to predict it.");
console.log("        ADR-0007's demo benefit evaporates; reject it, keep ADR-0003.");
console.log();
console.log('  C) {"status":"ok"} but the balance never appears');
console.log("     -> WORST case: silent failure here too. Document loudly.");
console.log();
console.log("Also record: was the 1 USDC activation fee charged? Check the delta");
console.log("between the sender's debit and the destination's credit.");
console.log("=".repeat(78));
