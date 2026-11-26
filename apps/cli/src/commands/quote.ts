/**
 * `cli quote` — what will the bridge leg cost?
 *
 * Hits Circle's Iris API for a live quote and prints the breakdown. No funds
 * move; nothing is signed.
 *
 * Also doubles as the fastest way to see whether Circle's fee response shape
 * matches what `@silentrail/cctp` expects — pass --json and compare against
 * `IrisFeeEntry` — the check that retired OQ-4. Worth re-running before a demo:
 * fees are dynamic and the low/med/high tiers span about 10%.
 */

import { computeMaxFee, netAmountAfterFees, quoteFees } from "@silentrail/cctp";
import {
  HYPERCORE_ACTIVATION_FEE,
  usdcToBaseUnits,
  type SilentRailConfig,
} from "@silentrail/config";
import type { Args } from "../index.js";
import { heading, info, usdc, warn } from "../ui.js";

export async function quote(config: SilentRailConfig, args: Args): Promise<void> {
  const amount = args.amount ?? usdcToBaseUnits("10");
  const feeQuote = await quoteFees({ network: config.network });
  const maxFee = computeMaxFee(amount, feeQuote);
  const net = netAmountAfterFees(amount, maxFee);

  if (args.json) {
    console.log(
      JSON.stringify(
        {
          network: config.network,
          amount: amount.toString(),
          protocolFeeBps: feeQuote.protocolFeeBps,
          forwardFee: feeQuote.forwardFee.toString(),
          maxFee: maxFee.toString(),
          netAmount: net.toString(),
          raw: feeQuote.raw,
        },
        null,
        2,
      ),
    );
    return;
  }

  heading(`CCTP quote · Solana (domain 5) → HyperEVM (domain 19)`);
  info("amount", usdc(amount));
  info("finality", `${feeQuote.finalityThreshold} (fast transfer)`);
  info("protocol fee", `${feeQuote.protocolFeeBps} bp`);
  info("forward fee", usdc(feeQuote.forwardFee));
  info("maxFee committed", usdc(maxFee));
  info("arrives on HyperEVM", usdc(net));

  console.log();
  console.log("  Hyperliquid charges a separate one-time activation fee of");
  console.log(`  ${usdc(HYPERCORE_ACTIVATION_FEE)} on a brand-new HyperCore account.`);
  console.log(`  Fresh account → credited ${usdc(net - HYPERCORE_ACTIVATION_FEE)}`);
  console.log(`  Existing account → credited ${usdc(net)}`);

  if (config.network === "devnet") {
    console.log();
    warn("Testnet transfers are capped at 1000 USDC by Circle.");
  }
}
