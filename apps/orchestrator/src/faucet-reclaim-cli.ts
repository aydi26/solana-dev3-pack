#!/usr/bin/env node
/**
 * `pnpm faucet:reclaim` — the command around `faucet-reclaim.ts`.
 *
 * Argument parsing, a human-readable report, and an exit code. The sweeping
 * logic, the arithmetic, and the safety rules all live in the module next door;
 * this file is deliberately thin so that none of them are only reachable through
 * a shell.
 *
 * **Dry run is the default.** `--execute` is the only way to move anything, and
 * it is a word rather than a flag like `-f` because the difference between
 * "show me" and "do it" should not be one keystroke.
 */

import "dotenv/config";
import type { PublicKey } from "@solana/web3.js";
import { Connection } from "@solana/web3.js";
import { SOLANA_RPC_DEFAULT, baseUnitsToUsdc, loadFaucetConfig, type Network } from "@lethe/config";
import { FaucetSetupError, formatSol, loadFaucetTreasury } from "./faucet.js";
import {
  ReclaimError,
  collectKeypairPaths,
  formatReclaimReport,
  reclaimWallets,
} from "./faucet-reclaim.js";

/** Where the CLI already backs up generated wallet B keypairs. */
const DEFAULT_WALLET_DIR = ".lethe/wallets";

interface Args {
  files: string[];
  directories: string[];
  execute: boolean;
  closeTokenAccounts: boolean;
  json: boolean;
  help: boolean;
}

export function parseArgs(argv: string[]): Args {
  const args: Args = {
    files: [],
    directories: [],
    execute: false,
    closeTokenAccounts: true,
    json: false,
    help: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument == null) continue;

    switch (argument) {
      case "--execute":
      case "--yes":
        args.execute = true;
        break;
      case "--dry-run":
        args.execute = false;
        break;
      case "--keep-token-accounts":
        args.closeTokenAccounts = false;
        break;
      case "--json":
        args.json = true;
        break;
      case "-h":
      case "--help":
        args.help = true;
        break;
      case "--dir": {
        const value = argv[index + 1];
        if (!value || value.startsWith("-")) {
          throw new ReclaimError("--dir needs a directory, e.g. --dir .lethe/wallets");
        }
        args.directories.push(value);
        index += 1;
        break;
      }
      default:
        if (argument.startsWith("--dir=")) {
          args.directories.push(argument.slice("--dir=".length));
        } else if (argument.startsWith("-")) {
          throw new ReclaimError(`Unknown option "${argument}". Try --help.`);
        } else {
          args.files.push(argument);
        }
    }
  }

  return args;
}

function usage(): void {
  console.log(`
pnpm faucet:reclaim — sweep devnet USDC and surplus SOL from spent test wallets
                      back into the faucet treasury.

Usage
  pnpm faucet:reclaim --dir ${DEFAULT_WALLET_DIR}            # dry run (default)
  pnpm faucet:reclaim --dir ${DEFAULT_WALLET_DIR} --execute  # actually sweep
  pnpm faucet:reclaim ./wallet-b-7Kq2mN4x.json --execute

Options
  --dir <path>             sweep the immediate *.json children of <path>.
                           Not recursive, and nothing is discovered without it.
  --execute, --yes         actually move funds. Without this, nothing moves.
  --dry-run                the default; stated explicitly for scripts.
  --keep-token-accounts    do not close emptied token accounts. Costs you the
                           ~0.00204 SOL of rent each one holds.
  --json                   machine-readable output.
  -h, --help               this.

Why this exists
  Devnet USDC is not consumed by testing. Steps 1-4 move it between wallets;
  only the step 5 burn destroys it. So most test runs leave their USDC sitting
  in a wallet B whose keypair is already on disk, and recovering it is worth
  more than any faucet.

Safety
  Dry run by default. Only the wallets you name are touched -- there is no
  filesystem scan. Each wallet signs and pays for its own sweep. The SOL sweep
  leaves the rent-exempt minimum behind. Devnet only: on mainnet a sweep would
  publicly link every test wallet to one address.
`);
}

async function main(): Promise<number> {
  let args: Args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (cause) {
    console.error(cause instanceof Error ? cause.message : String(cause));
    return 2;
  }

  if (args.help) {
    usage();
    return 0;
  }

  const network = (process.env.LETHE_NETWORK?.trim() || "devnet").toLowerCase() as Network;
  const config = loadFaucetConfig();

  if (args.files.length === 0 && args.directories.length === 0) {
    console.error("");
    console.error("Nothing to sweep: name keypair files, or a directory with --dir.");
    console.error("");
    console.error(`  pnpm faucet:reclaim --dir ${DEFAULT_WALLET_DIR}`);
    console.error("");
    console.error("Nothing is discovered automatically. --help explains why.");
    console.error("");
    return 2;
  }

  let treasuryPubkey: PublicKey;
  try {
    treasuryPubkey = loadFaucetTreasury(config.treasuryKeypairPath).publicKey;
  } catch (cause) {
    if (!(cause instanceof FaucetSetupError)) throw cause;
    console.error(`\n${cause.message}\n`);
    console.error("Reclaim sweeps *into* the treasury, so it needs to know which one.\n");
    return 1;
  }

  let keypairPaths: string[];
  try {
    keypairPaths = collectKeypairPaths({
      files: args.files,
      directories: args.directories,
    });
  } catch (cause) {
    console.error(cause instanceof Error ? cause.message : String(cause));
    return 2;
  }

  const rpcUrl = process.env.SOLANA_RPC_URL?.trim() || SOLANA_RPC_DEFAULT.devnet;
  const connection = new Connection(rpcUrl, "confirmed");

  let summary;
  try {
    summary = await reclaimWallets({
      network,
      rpc: connection,
      treasury: treasuryPubkey,
      keypairPaths,
      dryRun: !args.execute,
      closeTokenAccounts: args.closeTokenAccounts,
      log: (message) => {
        if (!args.json) console.log(message);
      },
    });
  } catch (cause) {
    if (!(cause instanceof ReclaimError)) throw cause;
    console.error(`\n${cause.message}\n`);
    return 1;
  }

  if (args.json) {
    console.log(
      JSON.stringify(
        {
          ...summary,
          wallets: summary.wallets.map((wallet) => ({
            ...wallet,
            usdcFound: baseUnitsToUsdc(wallet.usdcFound),
            usdcSwept: baseUnitsToUsdc(wallet.usdcSwept),
            solFound: formatSol(wallet.solFound),
            solSwept: formatSol(wallet.solSwept),
            rentRecovered: formatSol(wallet.rentRecovered),
          })),
          totals: {
            ...summary.totals,
            usdcSwept: baseUnitsToUsdc(summary.totals.usdcSwept),
            solSwept: formatSol(summary.totals.solSwept),
            rentRecovered: formatSol(summary.totals.rentRecovered),
          },
        },
        null,
        2,
      ),
    );
  } else {
    for (const line of formatReclaimReport(summary)) console.log(line);
  }

  // A failed wallet is worth a non-zero exit so a script notices, but the pass
  // itself ran: the other wallets were swept and the report says which.
  return summary.totals.walletsFailed > 0 ? 1 : 0;
}

// `process.exitCode` rather than `process.exit`: forcing an exit while the RPC
// client's HTTP agent is still tearing down trips a libuv assertion on Windows.
main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    console.error(`faucet:reclaim failed — ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  });
