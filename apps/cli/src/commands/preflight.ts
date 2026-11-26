/**
 * `cli preflight` — can this HyperCore account safely receive a deposit?
 *
 * Run this before every demo, against the exact address you plan to use. It is
 * free, it needs no funds, and it is the only thing standing between a wrong
 * address and permanently burned USDC.
 */

import { tryPreflightRecipient } from "@silentrail/hyperliquid";
import { type SilentRailConfig } from "@silentrail/config";
import type { Args } from "../index.js";
import { bad, fail, heading, info, ok, warn } from "../ui.js";

export async function preflight(config: SilentRailConfig, args: Args): Promise<void> {
  const address = args.recipient ?? config.hyperliquidRecipient;
  if (!address) {
    fail("No recipient. Pass --recipient 0x... or set HYPERLIQUID_RECIPIENT in .env.");
  }

  const result = await tryPreflightRecipient({ network: config.network, address });

  if (args.json) {
    console.log(JSON.stringify({ address, network: config.network, result }, null, 2));
    if (!result.ok) process.exitCode = 1;
    return;
  }

  heading(`Preflight · ${address}`);

  if (!result.ok) {
    bad("This account CANNOT safely receive a deposit.");
    console.log();
    console.log(result.reason);
    console.log();
    console.log("  Nothing has been spent. Fix the recipient and try again.");
    process.exitCode = 1;
    return;
  }

  const { proof } = result;
  ok("This account can receive a deposit.");
  info("checked against", `Hyperliquid ${proof.checkedAgainst}`);
  info("checked at", proof.checkedAt);
  info("exists", "yes");
  info("sanctioned", "no");
  info("has sent a tx", proof.raw.userHasSentTx ? "yes" : "no");

  if (proof.recipientIsNew) {
    console.log();
    warn("This account has never transacted, so Hyperliquid will charge a one-time");
    warn("1 USDC activation fee out of the deposit. Budget for it: a 1 USDC deposit");
    warn("to a fresh account credits zero.");
  }

  if (config.network === "devnet") {
    console.log();
    console.log("  Note: the check ran against Hyperliquid MAINNET even though the transfer");
    console.log("  will run on testnet. That is correct — Circle's sandbox refuses");
    console.log("  recipients that do not exist on mainnet. See docs/04-demo-runbook.md.");
  }
}
