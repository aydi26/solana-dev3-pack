#!/usr/bin/env node
/**
 * SilentRail CLI — the primary entry point for the demo and for debugging.
 *
 * Deliberately dependency-free argument parsing. One fewer install to go wrong
 * at 3 a.m., and the surface is small enough that a framework would be noise.
 *
 * Commands, in the order you should run them:
 *
 *   doctor      Can we reach every external dependency? Run this first.
 *   preflight   Does the HyperCore recipient exist? Run this second.
 *   quote       What will the bridge cost?
 *   plan        Dry run — build and print the full bridge plan. Signs nothing.
 *   run         Execute the flow.
 */

import "dotenv/config";
import { loadConfig, baseUnitsToUsdc, usdcToBaseUnits } from "@silentrail/config";
import { doctor } from "./commands/doctor.js";
import { plan } from "./commands/plan.js";
import { preflight } from "./commands/preflight.js";
import { quote } from "./commands/quote.js";
import { run } from "./commands/run.js";
import { fail, heading } from "./ui.js";

const USAGE = `
SilentRail — private USDC deposits from Solana to Hyperliquid

Usage: pnpm cli <command> [options]

Commands
  doctor                        Check connectivity to every external dependency
  preflight --recipient <0x..>  Verify a HyperCore account can receive a deposit
  quote [--amount <usdc>]       Show the CCTP fee breakdown for the bridge
  plan --recipient <0x..> --amount <usdc>
                                Dry run: build and print the bridge plan, sign nothing
  run --recipient <0x..> --amount <usdc>
                                Execute the full flow: shield -> hop -> unshield -> bridge

Options
  --recipient <0x...>   Destination HyperCore account (or HYPERLIQUID_RECIPIENT)
  --amount <usdc>       Amount in whole USDC, e.g. 5 or 2.5
  --network <net>       devnet | mainnet (or SILENTRAIL_NETWORK)
  --yes                 Skip the confirmation prompt
  --json                Machine-readable output
  -h, --help            This message

Read docs/04-demo-runbook.md before running against mainnet.
`.trim();

export interface Args {
  command: string;
  recipient?: string;
  amount?: bigint;
  network?: string;
  yes: boolean;
  json: boolean;
  help: boolean;
}

function parseArgs(argv: string[]): Args {
  // A leading flag (`pnpm cli --help`) means no command was given, so don't
  // swallow it as one.
  const hasCommand = argv[0] != null && !argv[0].startsWith("-");
  const command = hasCommand ? (argv[0] as string) : "";
  const rest = hasCommand ? argv.slice(1) : argv;

  const args: Args = { command, yes: false, json: false, help: false };

  for (let i = 0; i < rest.length; i += 1) {
    const flag = rest[i];
    switch (flag) {
      case "--recipient":
        args.recipient = rest[++i];
        break;
      case "--amount": {
        const value = rest[++i];
        if (!value) fail("--amount requires a value, e.g. --amount 5");
        args.amount = usdcToBaseUnits(value);
        break;
      }
      case "--network":
        args.network = rest[++i];
        break;
      case "--yes":
      case "-y":
        args.yes = true;
        break;
      case "--json":
        args.json = true;
        break;
      case "-h":
      case "--help":
        args.help = true;
        break;
      default:
        fail(`Unknown option "${flag}". Run with --help.`);
    }
  }

  return args;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  if (args.help || !args.command || args.command === "help") {
    console.log(USAGE);
    return;
  }

  // --network on the command line wins over .env, so a demo operator can switch
  // without editing a file mid-presentation.
  if (args.network) process.env.SILENTRAIL_NETWORK = args.network;

  const config = loadConfig();

  if (!args.json) {
    heading(`SilentRail · ${config.network}`);
    if (config.network === "mainnet") {
      console.log("  ⚠  MAINNET — this moves real money.");
      console.log(`  ⚠  Per-transfer ceiling: ${baseUnitsToUsdc(config.maxAmount)} USDC\n`);
    }
  }

  switch (args.command) {
    case "doctor":
      await doctor(config, args);
      break;
    case "preflight":
      await preflight(config, args);
      break;
    case "quote":
      await quote(config, args);
      break;
    case "plan":
      await plan(config, args);
      break;
    case "run":
      await run(config, args);
      break;
    default:
      fail(`Unknown command "${args.command}". Run with --help.`);
  }
}

main().catch((error: unknown) => {
  console.error();

  // A missing env var is a setup problem, not a crash. Say so, and point at the
  // file that fixes it — this is the first wall a new contributor hits.
  if (error instanceof Error && error.name === "ConfigError") {
    console.error(`Configuration problem: ${error.message}`);
    console.error();
    console.error("  cp .env.example .env     # then fill it in");
    console.error("  Every variable is documented in .env.example.");
    process.exitCode = 1;
    return;
  }

  console.error(error instanceof Error ? error.toString() : String(error));
  if (error instanceof Error && error.cause) {
    console.error(`  caused by: ${String(error.cause)}`);
  }
  process.exitCode = 1;
});
