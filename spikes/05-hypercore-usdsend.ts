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
 * EIP-712 PARAMETERS
 *
 * Testnet: chainId 421614, signatureChainId "0x66eee", hyperliquidChain "Testnet"
 * Mainnet: hyperliquidChain "Mainnet" — the chainId/signatureChainId pair for
 *          mainnet is itself one of the sub-questions. Do not guess it.
 *
 * Run: pnpm spike spikes/05-hypercore-usdsend.ts
 */

import "dotenv/config";
import { HYPERLIQUID_API_URL } from "@silentrail/config";
import { getAccountValue, preTransferCheck, tryPreflightRecipient } from "@silentrail/hyperliquid";

const NETWORK = "devnet" as const; // Hyperliquid testnet
const AMOUNT_USD = "1";
const API = HYPERLIQUID_API_URL[NETWORK];

// An EVM private key whose HyperCore account holds a couple of USDC.
// NOT a Solana keypair — usdSend needs a secp256k1 EIP-712 signature.
const privateKey = process.env.HYPERCORE_EVM_PRIVATE_KEY;

console.log("=".repeat(78));
console.log("SPIKE 05 · HyperCore usdSend to a fresh address");
console.log("=".repeat(78));
console.log(`api:     ${API}`);
console.log(`amount:  ${AMOUNT_USD} USDC`);

if (!privateKey) {
  console.log();
  console.log("✗ Set HYPERCORE_EVM_PRIVATE_KEY in .env.");
  console.log();
  console.log("  This must be an EVM key (secp256k1) whose HyperCore account holds");
  console.log("  ~2 USDC on testnet. It is NOT one of the Solana keypairs, and it is");
  console.log("  needed only for this spike — ADR-0007's relay signer, if we adopt it.");
  console.log();
  console.log("  Testnet USDC: https://app.hyperliquid-testnet.xyz  (faucet in the UI)");
  process.exit(1);
}

// Deliberately NOT using a wallet library: ethers/viem are not dependencies of
// this repo (we are Solana-side) and adding one for a spike is the wrong trade.
// Derive the address and sign with @noble, which @solana/web3.js already pulls in.
const { secp256k1 } = await import("@noble/curves/secp256k1");
const { keccak_256 } = await import("@noble/hashes/sha3");

const privBytes = Buffer.from(privateKey.replace(/^0x/, ""), "hex");
const pubUncompressed = secp256k1.getPublicKey(privBytes, false).slice(1);
const sender = `0x${Buffer.from(keccak_256(pubUncompressed)).subarray(12).toString("hex")}`;

// A destination Hyperliquid has certainly never seen.
const fresh = `0x${Buffer.from(keccak_256(Buffer.from(`silentrail-spike-05-${sender}`)))
  .subarray(12)
  .toString("hex")}`;

console.log(`sender:  ${sender}`);
console.log(`fresh:   ${fresh}`);

// --- Baseline ---------------------------------------------------------------
console.log(`\n${"-".repeat(78)}`);
console.log("BASELINE");
console.log("-".repeat(78));

const senderBalance = await getAccountValue(sender, { network: NETWORK });
console.log(`  sender balance: ${Number(senderBalance) / 1e6} USDC`);
if (senderBalance < 2_000_000n) {
  console.log("  ✗ Need at least 2 USDC on the sender's HyperCore account.");
  process.exit(1);
}

const freshCheck = await preTransferCheck(fresh, { network: NETWORK });
console.log(`  fresh preTransferCheck: ${JSON.stringify(freshCheck)}`);
if (freshCheck.userExists) {
  console.log("  ! Unexpected: the 'fresh' address already exists. Change the seed.");
  process.exit(1);
}
console.log("  ✓ confirmed: destination does NOT exist on Hyperliquid");

// Does our own PREFLIGHT refuse it? It should — that is the whole point.
const viaPreflight = await tryPreflightRecipient({ network: NETWORK, address: fresh });
console.log(`  our PREFLIGHT verdict: ${viaPreflight.ok ? "PASS (!!)" : "REFUSE (expected)"}`);

// --- usdSend ----------------------------------------------------------------
console.log(`\n${"-".repeat(78)}`);
console.log("USDSEND — the experiment");
console.log("-".repeat(78));

const time = Date.now();
const action = {
  type: "usdSend",
  hyperliquidChain: "Testnet",
  signatureChainId: "0x66eee",
  destination: fresh,
  amount: AMOUNT_USD,
  time,
};

const domain = {
  name: "HyperliquidSignTransaction",
  version: "1",
  chainId: 421614,
  verifyingContract: "0x0000000000000000000000000000000000000000",
};

const types = {
  "HyperliquidTransaction:UsdSend": [
    { name: "hyperliquidChain", type: "string" },
    { name: "destination", type: "string" },
    { name: "amount", type: "string" },
    { name: "time", type: "uint64" },
  ],
};

console.log(`  action: ${JSON.stringify(action)}`);
console.log();
console.log("  TODO: sign the EIP-712 payload above and POST it to /exchange.");
console.log();
console.log("  The typed-data hash is keccak256(0x1901 || domainSeparator || structHash).");
console.log("  Hand-rolling EIP-712 encoding is fiddly and easy to get subtly wrong, so");
console.log("  either:");
console.log("    a) pnpm add -w ethers   and use wallet.signTypedData(domain, types, msg)");
console.log("       — one dev dependency, used only by this spike; or");
console.log("    b) sign it with cast:  cast wallet sign --private-key $KEY --data '<json>'");
console.log();
console.log("  Then POST:");
console.log(`    { action, nonce: ${time}, signature: { r, s, v } }`);
console.log(`    -> ${API}/exchange`);
console.log();
console.log("  domain: " + JSON.stringify(domain));
console.log("  types:  " + JSON.stringify(types));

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
