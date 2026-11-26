/**
 * SPIKE 01 — Does a full private round trip work on Solana devnet?
 *
 * Question:  Can we complete SHIELD -> HOP -> UNSHIELD on `devnet-private` with
 *            devnet USDC, and is the hop genuinely invisible on chain?
 * Answers:   OQ-1
 * Cost:      ~5 devnet USDC + some devnet SOL
 * Needs:     SOLANA_KEYPAIR_PATH funded with devnet SOL and devnet USDC
 *
 * Success:   all three legs land, wallet B ends up holding USDC on devnet, and
 *            NO transaction on chain links wallet A to wallet B.
 *
 * This is legs 1-3 — three quarters of the product. If the private cluster does
 * not work on devnet, the whole devnet development path collapses and we are
 * forced onto mainnet for every iteration. Find out now.
 *
 * Sub-questions to answer while you are in here (all part of OQ-1):
 *   - does devnet-private accept the devnet USDC mint?
 *   - where does `sendTo: "ephemeral"` actually go?  <-- blocks the CLI submit path
 *   - does gasless work on devnet, and in which token is the 0.2 fee charged?
 *   - what exactly does the login handshake want us to sign?
 *   - what are the REAL SOL costs vs the documented ~0.00454?
 *   - HOW MANY OTHER PARTICIPANTS ARE IN THE POOL?  <-- the anonymity-set number
 *     from docs/02-privacy-model.md §3.4. We cannot honestly describe how private
 *     the hop is without it.
 *
 * Run: pnpm spike spikes/01-magicblock-devnet-roundtrip.ts
 */

import "dotenv/config";
import { Connection, Keypair, Transaction, VersionedTransaction } from "@solana/web3.js";
import { USDC_MINT } from "@silentrail/config";
import { MagicBlockClient, type BuiltTransaction } from "@silentrail/magicblock";
import { loadKeypair, saveKeypair } from "@silentrail/core";

const AMOUNT = 5_000_000; // 5 USDC in base units
const GASLESS = true;

const mint = USDC_MINT.devnet;
const rpc = process.env.SOLANA_RPC_URL ?? "https://api.devnet.solana.com";
const connection = new Connection(rpc, "confirmed");

const walletA = loadKeypair(process.env.SOLANA_KEYPAIR_PATH ?? "~/.config/solana/id.json");

// Fresh wallet B, backed up immediately. If a leg fails after the HOP, this file
// is the only way to reach the funds.
const walletB = Keypair.generate();
const backupPath = saveKeypair(
  walletB,
  `spikes/out/spike01-wallet-b-${walletB.publicKey.toBase58().slice(0, 8)}.json`,
);

const client = new MagicBlockClient({ network: "devnet" });

console.log("=".repeat(78));
console.log("SPIKE 01 · MagicBlock devnet private round trip");
console.log("=".repeat(78));
console.log(`rpc:        ${rpc}`);
console.log(`cluster:    ${client.activeCluster}  (isPrivate=${client.isPrivate})`);
console.log(`mint:       ${mint}`);
console.log(`amount:     ${AMOUNT} base units (${AMOUNT / 1e6} USDC)`);
console.log(`gasless:    ${GASLESS}`);
console.log(`wallet A:   ${walletA.publicKey.toBase58()}`);
console.log(`wallet B:   ${walletB.publicKey.toBase58()}`);
console.log(`B keypair:  ${backupPath}`);
console.log();

if (!client.isPrivate) {
  console.log("✗ ABORT — cluster is not the TEE-backed private rollup.");
  process.exit(1);
}

// --- sanity ----------------------------------------------------------------
const solA = await connection.getBalance(walletA.publicKey);
console.log(`A SOL:      ${(solA / 1e9).toFixed(6)}`);
if (solA === 0) {
  console.log("✗ ABORT — wallet A has no SOL. Run: solana airdrop 2 --url devnet");
  process.exit(1);
}

try {
  console.log("health:    ", JSON.stringify(await client.health()));
} catch (error) {
  console.log(`health:     FAILED — ${error instanceof Error ? error.message : error}`);
}

try {
  const balance = await client.getBalance(walletA.publicKey.toBase58(), mint);
  console.log(`A USDC:     ${JSON.stringify(balance)}`);
} catch (error) {
  console.log(`A USDC:     FAILED — ${error instanceof Error ? error.message : error}`);
  console.log("            Get devnet USDC at https://faucet.circle.com");
}

/** Sign and submit. Note which destination each leg actually needs. */
async function submit(built: BuiltTransaction, signers: Keypair[], label: string): Promise<string> {
  console.log(`\n  built ${label}:`);
  console.log(`    kind=${built.kind} version=${built.version} sendTo=${built.sendTo}`);
  console.log(`    requiredSigners=${JSON.stringify(built.requiredSigners)}`);
  console.log(`    instructionCount=${built.instructionCount ?? "?"}`);

  // OPEN QUESTION, right here: sendTo === "ephemeral" means the rollup RPC, not
  // the base-layer connection. We do not yet know that endpoint. Note what
  // happens when you submit an ephemeral transaction to the base RPC — that
  // answer unblocks apps/cli/src/commands/run.ts.
  if (built.sendTo === "ephemeral") {
    console.log("    !! sendTo=ephemeral — submitting to the BASE rpc anyway.");
    console.log("    !! Record whether this succeeds. This is the OQ-1 sub-question");
    console.log("    !! that blocks the CLI submission path.");
  }

  const raw = Buffer.from(built.transactionBase64, "base64");
  if (built.version === "v0") {
    const tx = VersionedTransaction.deserialize(raw);
    tx.sign(signers);
    return connection.sendTransaction(tx, { skipPreflight: false });
  }
  const tx = Transaction.from(raw);
  tx.sign(...signers);
  return connection.sendRawTransaction(tx.serialize(), { skipPreflight: false });
}

// --- LEG 1 · SHIELD --------------------------------------------------------
console.log(`\n${"-".repeat(78)}`);
console.log("LEG 1 · SHIELD — wallet A deposits into the private rollup");
console.log("-".repeat(78));
try {
  const built = await client.buildDeposit({
    owner: walletA.publicKey.toBase58(),
    amount: AMOUNT,
    mint,
    private: true,
    gasless: GASLESS,
  });
  const signature = await submit(built, [walletA], "deposit");
  console.log(`  ✓ ${signature}`);
  console.log(`    https://explorer.solana.com/tx/${signature}?cluster=devnet`);
} catch (error) {
  console.log(`  ✗ ${error instanceof Error ? error.message : error}`);
  console.log("\n  SHIELD failed. Nothing moved. Record the error in OQ-1 and stop.");
  process.exit(1);
}

// --- LEG 2 · HOP -----------------------------------------------------------
console.log(`\n${"-".repeat(78)}`);
console.log("LEG 2 · HOP — confidential transfer A -> B inside the enclave");
console.log("-".repeat(78));
try {
  const built = await client.buildPrivateTransfer({
    from: walletA.publicKey.toBase58(),
    to: walletB.publicKey.toBase58(),
    mint,
    amount: AMOUNT,
    gasless: GASLESS,
  });
  const signature = await submit(built, [walletA], "transfer");
  console.log(`  ✓ ${signature}`);
  console.log(`    https://explorer.solana.com/tx/${signature}?cluster=devnet`);
  console.log();
  console.log("  >>> OPEN THAT EXPLORER LINK. The critical check:");
  console.log("  >>> does the transaction reveal wallet B or the amount?");
  console.log("  >>> If either is visible, the privacy claim is wrong and");
  console.log("  >>> docs/02-privacy-model.md must be corrected TODAY.");
} catch (error) {
  console.log(`  ✗ ${error instanceof Error ? error.message : error}`);
  console.log(`\n  HOP failed. Funds are in A's private balance. Keep ${backupPath}.`);
  process.exit(1);
}

// --- LEG 3 · UNSHIELD ------------------------------------------------------
console.log(`\n${"-".repeat(78)}`);
console.log("LEG 3 · UNSHIELD — wallet B withdraws to Solana");
console.log("-".repeat(78));
console.log(`  wallet B SOL: ${await connection.getBalance(walletB.publicKey)} lamports`);
console.log("  (must be 0 — gasless mode means B never needs SOL, and wallet A");
console.log("   must NEVER fund it. See docs/adr/0004-*.md)");
try {
  const built = await client.buildWithdraw({
    owner: walletB.publicKey.toBase58(),
    mint,
    amount: AMOUNT,
    gasless: GASLESS,
    feeBalance: "ephemeral",
  });
  const signature = await submit(built, [walletB], "withdraw");
  console.log(`  ✓ ${signature}`);
  console.log(`    https://explorer.solana.com/tx/${signature}?cluster=devnet`);
} catch (error) {
  console.log(`  ✗ ${error instanceof Error ? error.message : error}`);
  console.log(`\n  UNSHIELD failed. Funds are safe in B's private balance.`);
  console.log(`  KEEP ${backupPath} — it is the only way to reach them.`);
  process.exit(1);
}

// --- Verify ----------------------------------------------------------------
console.log(`\n${"-".repeat(78)}`);
console.log("VERIFY");
console.log("-".repeat(78));
try {
  console.log(
    `  B USDC: ${JSON.stringify(await client.getBalance(walletB.publicKey.toBase58(), mint))}`,
  );
} catch (error) {
  console.log(`  B USDC: FAILED — ${error instanceof Error ? error.message : error}`);
}
const solAAfter = await connection.getBalance(walletA.publicKey);
console.log(
  `  A SOL spent: ${((solA - solAAfter) / 1e9).toFixed(6)} (documented ~0.00454/transfer)`,
);
console.log(`  B SOL:       ${await connection.getBalance(walletB.publicKey)} lamports (expect 0)`);

console.log(`\n${"=".repeat(78)}`);
console.log("Now update docs/03-open-questions.md — OQ-1. Record:");
console.log("  - did all three legs land? paste the signatures");
console.log("  - was wallet B visible in the HOP transaction? (the key question)");
console.log("  - what did sendTo=ephemeral do?");
console.log("  - did gasless work, and in which token was the 0.2 fee charged?");
console.log("  - real SOL cost vs documented");
console.log("  - ANONYMITY SET: how many other participants share this pool?");
console.log(`\nwallet B keypair: ${backupPath}`);
console.log("=".repeat(78));
