/**
 * `cli plan` — dry run.
 *
 * Runs PREFLIGHT, quotes fees, and builds the full bridge plan including the
 * encoded hook data. Signs nothing, submits nothing, moves nothing.
 *
 * This is the command to run before a demo and the command to paste into a PR
 * when you change anything in `@lethe/cctp`. It shows exactly what would
 * go on chain.
 */

import { buildBridgePlan, decodeForwardHookData, quoteFees } from "@lethe/cctp";
import { preflightRecipient } from "@lethe/hyperliquid";
import { usdcToBaseUnits, type LetheConfig } from "@lethe/config";
import { loadKeypair, resolveWalletB } from "@lethe/core";
import type { Args } from "../index.js";
import { fail, heading, info, ok, usdc, warn } from "../ui.js";

export async function plan(config: LetheConfig, args: Args): Promise<void> {
  const recipient = args.recipient ?? config.hyperliquidRecipient;
  if (!recipient) fail("No recipient. Pass --recipient 0x... or set HYPERLIQUID_RECIPIENT.");

  const amount = args.amount ?? usdcToBaseUnits("10");

  // PREFLIGHT first, exactly as the real flow does. Throws if the recipient
  // cannot receive, which is the point.
  const proof = await preflightRecipient({ network: config.network, address: recipient });

  const feeQuote = await quoteFees({ network: config.network });

  // A throwaway wallet B — this is a dry run, so it is never used for anything.
  const walletB = config.walletBKeypairPath
    ? { keypair: loadKeypair(config.walletBKeypairPath), fresh: false }
    : resolveWalletB();

  const bridgePlan = buildBridgePlan({
    network: config.network,
    amount,
    owner: walletB.keypair.publicKey,
    hyperCoreRecipient: recipient,
    destinationDex: config.destinationDex,
    feeQuote,
    preflight: proof,
    recipientIsNew: proof.recipientIsNew,
  });

  if (args.json) {
    console.log(
      JSON.stringify(
        {
          ...bridgePlan,
          burnToken: bridgePlan.burnToken.toBase58(),
          owner: bridgePlan.owner.toBase58(),
          mintRecipient: bridgePlan.mintRecipient.toBase58(),
          destinationCaller: bridgePlan.destinationCaller.toBase58(),
          amount: bridgePlan.amount.toString(),
          maxFee: bridgePlan.maxFee.toString(),
          summary: Object.fromEntries(
            Object.entries(bridgePlan.summary).map(([k, v]) => [
              k,
              typeof v === "bigint" ? v.toString() : v,
            ]),
          ),
        },
        null,
        2,
      ),
    );
    return;
  }

  heading("Preflight");
  ok(`${recipient} exists on Hyperliquid ${proof.checkedAgainst}`);
  if (proof.recipientIsNew) warn("Fresh account — will pay the 1 USDC activation fee");

  // The seven-step names, and the seven-step NUMBERS. This output used to print
  // the retired four-leg vocabulary (SHIELD/HOP/UNSHIELD/BRIDGE) numbered 1-4,
  // so its "4 · BRIDGE" was step 5 — and the demo runbook puts this command on
  // screen. CONTEXT.md rule: the seven names, everywhere, with their own
  // numbers. This path has no relay, so steps 2, 6 and 7 do not appear.
  heading("Flow");
  info("1 · DEPOSIT", `wallet A deposits ${usdc(amount)} into the private rollup`);
  info("3 · REDISTRIBUTE", `A → ${walletB.keypair.publicKey.toBase58()} inside the enclave`);
  info("4 · UNSHIELD", "the fresh wallet withdraws to Solana");
  info("5 · BRIDGE", `the fresh wallet burns via CCTP → HyperCore ${recipient}`);
  if (walletB.fresh) {
    console.log();
    warn("Wallet B above is a throwaway for this dry run. A real run generates its own.");
  }

  heading("Bridge transaction");
  info("burn token", bridgePlan.burnToken.toBase58());
  info("burn authority", bridgePlan.owner.toBase58());
  info("destination domain", `${bridgePlan.destinationDomain} (HyperEVM)`);
  info("mintRecipient", `${bridgePlan.summary.forwarder}  ← CctpForwarder, NOT the user`);
  info("destinationCaller", `${bridgePlan.summary.forwarder}  ← same, deliberately`);
  info("maxFee", usdc(bridgePlan.maxFee));
  info("minFinalityThreshold", `${bridgePlan.minFinalityThreshold} (fast)`);

  heading("Hook data");
  console.log(`  ${bridgePlan.hookData}`);
  const decoded = decodeForwardHookData(bridgePlan.hookData);
  info("magic", decoded.magic);
  info("version", String(decoded.version));
  info("dataLength", `${decoded.dataLength} bytes`);
  info("hyperCore recipient", decoded.hyperCoreMintRecipient ?? "(none)");
  info("destination", bridgePlan.summary.destination);

  heading("Money");
  info("in", usdc(bridgePlan.summary.grossAmount));
  info("cctp protocol fee", `${bridgePlan.summary.protocolFeeBps} bp`);
  info("cctp forward fee", usdc(bridgePlan.summary.forwardFee));
  info("arrives on HyperEVM", usdc(bridgePlan.summary.netAmount));
  info("hyperliquid activation", usdc(bridgePlan.summary.activationFee));
  info("credited on HyperCore", usdc(bridgePlan.summary.estimatedCredited));

  console.log();
  console.log("  Dry run. Nothing was signed, submitted, or spent.");
}
