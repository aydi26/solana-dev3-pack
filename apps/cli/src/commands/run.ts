/**
 * `cli run` — execute the flow.
 *
 * The only command that moves money. It confirms first, reports every leg live,
 * and on failure tells you exactly where the funds are.
 */

import type { Keypair } from "@solana/web3.js";
import { Connection, Transaction, VersionedTransaction } from "@solana/web3.js";
import { type SilentRailConfig } from "@silentrail/config";
import {
  PartialFlowError,
  SilentRailError,
  loadKeypair,
  runFlow,
  type ProgressEvent,
} from "@silentrail/core";
import type { BuiltTransaction } from "@silentrail/magicblock";
import type { Args } from "../index.js";
import { bad, confirm, fail, heading, info, ok, usdc, warn } from "../ui.js";

/** Where generated wallet B keypairs are written. Gitignored. */
const WALLET_B_BACKUP_DIR = ".silentrail/wallets";

export async function run(config: SilentRailConfig, args: Args): Promise<void> {
  const recipient = args.recipient ?? config.hyperliquidRecipient;
  if (!recipient) fail("No recipient. Pass --recipient 0x... or set HYPERLIQUID_RECIPIENT.");
  if (!args.amount) fail("No amount. Pass --amount 5.");

  const amount = args.amount;
  const walletA = loadKeypair(config.walletAKeypairPath);
  const connection = new Connection(config.solanaRpcUrl, "confirmed");

  heading("About to run");
  info("network", config.network);
  info("amount", usdc(amount));
  info("from", walletA.publicKey.toBase58());
  info("to", `HyperCore ${recipient}`);
  info("fee strategy", config.gasless ? "gasless (MagicBlock sponsor)" : "sponsor fee payer");

  if (config.network === "mainnet") {
    console.log();
    warn("MAINNET. This spends real USDC and cannot be undone.");
  }

  if (!args.yes && !(await confirm("Proceed?"))) {
    console.log("\n  Aborted. Nothing was spent.");
    return;
  }

  heading("Flow");

  try {
    const result = await runFlow({
      config,
      amount,
      walletA,
      recipient,
      freshWalletBackupDir: WALLET_B_BACKUP_DIR,
      onProgress: render,
      submit: (tx, signers) => submit(connection, tx, signers),
    });

    heading("Done");
    ok(`${usdc(result.estimatedCredited)} expected on HyperCore ${result.recipient}`);
    info("wallet A", result.walletA);
    info("wallet B", result.walletB);
    if (result.freshWalletBackupPath) info("wallet B keypair", result.freshWalletBackupPath);
    for (const [leg, signature] of Object.entries(result.signatures)) {
      if (signature) info(leg, signature);
    }

    console.log();
    console.log("  There is no public on-chain edge between wallet A and wallet B.");
    console.log("  Read docs/02-privacy-model.md for what that does and does not mean.");
  } catch (error) {
    heading("Failed");

    if (error instanceof PartialFlowError) {
      bad(error.message);
      console.log();
      info("funds are at", error.where.location);
      info("amount", usdc(error.where.amount));
      if (error.where.freshWalletBackupPath) {
        info("wallet B keypair", error.where.freshWalletBackupPath);
        console.log();
        warn("KEEP THAT KEYPAIR FILE. It is the only way to reach the funds.");
      }
      if (error.hint) {
        console.log();
        console.log(`  → ${error.hint}`);
      }
    } else if (error instanceof SilentRailError) {
      bad(error.toString());
    } else {
      bad(error instanceof Error ? error.message : String(error));
    }

    process.exitCode = 1;
  }
}

/** Render progress events as they arrive. Same source the web UI will use. */
function render(event: ProgressEvent): void {
  const label = event.step.toUpperCase().padEnd(10);
  switch (event.status) {
    case "started":
      console.log(`  · ${label} ${event.message}`);
      break;
    case "succeeded":
      ok(`${label} ${event.message}${event.signature ? `\n             ${event.signature}` : ""}`);
      break;
    case "failed":
      bad(`${label} ${event.message}`);
      break;
    case "skipped":
      console.log(`  ⋯ ${label} ${event.message}`);
      break;
  }
}

/**
 * Sign and submit a transaction built by the MagicBlock API.
 *
 * `sendTo` decides the destination: `base` means the Solana RPC, `ephemeral`
 * means the rollup's own RPC via MagicBlock's router. Submitting to the wrong
 * one does not error — the transaction simply goes nowhere.
 *
 * TODO(step:deposit): route `sendTo: "ephemeral"` through
 * `MagicBlockClient.sendTransaction` once the rollup RPC endpoint is confirmed
 * in spike 01. Today everything goes to the base RPC, which is correct for
 * deposits and withdrawals but not for in-rollup transfers.
 */
async function submit(
  connection: Connection,
  built: BuiltTransaction,
  signers: Keypair[],
): Promise<string> {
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
