/**
 * `cli doctor` — can we reach everything?
 *
 * Run this first, always. Four external systems have to cooperate for the flow
 * to work; finding out which one is down takes ten seconds here and twenty
 * minutes in the middle of a demo.
 *
 * Never throws. It reports, then exits non-zero if anything is broken.
 */

import { Connection } from "@solana/web3.js";
import {
  CCTP_FORWARDER_HYPEREVM,
  CCTP_SOLANA_PROGRAMS,
  HYPERLIQUID_API_URL,
  IRIS_API_URL,
  USDC_MINT,
  baseUnitsToUsdc,
  type SilentRailConfig,
} from "@silentrail/config";
import { MagicBlockClient } from "@silentrail/magicblock";
import { quoteFees } from "@silentrail/cctp";
import { infoRequest } from "@silentrail/hyperliquid";
import { PublicKey } from "@solana/web3.js";
import { expandPath, loadKeypair } from "@silentrail/core";
import type { Args } from "../index.js";
import { bad, heading, info, ok, warn } from "../ui.js";

type Check = { name: string; status: "ok" | "fail" | "warn"; detail: string };

export async function doctor(config: SilentRailConfig, args: Args): Promise<void> {
  const checks: Check[] = [];

  const record = async (name: string, fn: () => Promise<string>): Promise<void> => {
    try {
      checks.push({ name, status: "ok", detail: await fn() });
    } catch (error) {
      checks.push({
        name,
        status: "fail",
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  };

  // --- Solana -------------------------------------------------------------
  await record("Solana RPC", async () => {
    const connection = new Connection(config.solanaRpcUrl, "confirmed");
    const version = await connection.getVersion();
    return `${config.solanaRpcUrl} · solana-core ${version["solana-core"]}`;
  });

  await record("USDC mint exists", async () => {
    const connection = new Connection(config.solanaRpcUrl, "confirmed");
    const mint = USDC_MINT[config.network];
    const account = await connection.getAccountInfo(new PublicKey(mint));
    if (!account) throw new Error(`${mint} not found on ${config.network}`);
    return mint;
  });

  await record("CCTP programs deployed", async () => {
    const connection = new Connection(config.solanaRpcUrl, "confirmed");
    const ids = Object.values(CCTP_SOLANA_PROGRAMS);
    const infos = await connection.getMultipleAccountsInfo(ids.map((id) => new PublicKey(id)));
    const missing = ids.filter((_, i) => !infos[i]);
    if (missing.length) throw new Error(`not found: ${missing.join(", ")}`);
    return `${ids.length} programs present`;
  });

  // --- Wallet A -----------------------------------------------------------
  await record("Wallet A keypair", async () => {
    const keypair = loadKeypair(config.walletAKeypairPath);
    const connection = new Connection(config.solanaRpcUrl, "confirmed");
    const lamports = await connection.getBalance(keypair.publicKey);
    if (lamports === 0) {
      throw new Error(
        `${keypair.publicKey.toBase58()} has 0 SOL. ` +
          (config.network === "devnet" ? "Run: solana airdrop 2 --url devnet" : "Fund it."),
      );
    }
    return `${keypair.publicKey.toBase58()} · ${(lamports / 1e9).toFixed(4)} SOL`;
  });

  // --- Sponsor ------------------------------------------------------------
  if (config.gasless) {
    checks.push({
      name: "Fee strategy",
      status: "ok",
      detail: "gasless — MagicBlock's sponsor pays legs 1-3 (0.2 USDC relay fee each)",
    });
  } else if (config.feePayerKeypairPath) {
    await record("Sponsor fee payer", async () => {
      const keypair = loadKeypair(config.feePayerKeypairPath as string);
      const connection = new Connection(config.solanaRpcUrl, "confirmed");
      const lamports = await connection.getBalance(keypair.publicKey);
      if (lamports === 0) throw new Error(`${keypair.publicKey.toBase58()} has 0 SOL`);
      return `${keypair.publicKey.toBase58()} · ${(lamports / 1e9).toFixed(4)} SOL`;
    });
  } else {
    checks.push({
      name: "Fee strategy",
      status: "fail",
      detail:
        "neither gasless nor a sponsor fee payer is configured — wallet B would have no " +
        "way to pay fees, and wallet A must never fund it (ADR-0004)",
    });
  }

  // --- MagicBlock ---------------------------------------------------------
  await record("MagicBlock Private Payments", async () => {
    const client = new MagicBlockClient({
      network: config.network,
      baseUrl: config.magicblockPaymentsUrl,
    });
    await client.health();
    if (!client.isPrivate) {
      throw new Error(`cluster "${client.activeCluster}" is NOT the TEE-backed private rollup`);
    }
    return `${config.magicblockPaymentsUrl} · cluster ${client.activeCluster}`;
  });

  // --- Circle -------------------------------------------------------------
  await record("Circle Iris fee quote", async () => {
    const feeQuote = await quoteFees({ network: config.network });
    return (
      `${IRIS_API_URL[config.network]} · ${feeQuote.protocolFeeBps} bp + ` +
      `${baseUnitsToUsdc(feeQuote.forwardFee)} USDC forward`
    );
  });

  // --- Hyperliquid --------------------------------------------------------
  await record("Hyperliquid info API", async () => {
    // `meta` is a cheap, unauthenticated read that proves reachability.
    await infoRequest<unknown>({ type: "meta" }, { network: "mainnet" });
    return `${HYPERLIQUID_API_URL.mainnet}/info (preflight always queries mainnet)`;
  });

  // --- Recipient ----------------------------------------------------------
  if (config.hyperliquidRecipient) {
    checks.push({
      name: "Recipient configured",
      status: "ok",
      detail: `${config.hyperliquidRecipient} → ${config.destinationDex === 0 ? "perps" : "spot"}`,
    });
  } else {
    checks.push({
      name: "Recipient configured",
      status: "warn",
      detail: "HYPERLIQUID_RECIPIENT is unset — pass --recipient per command",
    });
  }

  // --- Output -------------------------------------------------------------
  if (args.json) {
    console.log(JSON.stringify({ network: config.network, checks }, null, 2));
  } else {
    heading("Environment");
    info("network", config.network);
    info("solana rpc", config.solanaRpcUrl);
    info("usdc mint", USDC_MINT[config.network]);
    info("cctp forwarder", CCTP_FORWARDER_HYPEREVM[config.network]);
    info("max amount", `${baseUnitsToUsdc(config.maxAmount)} USDC`);

    heading("Checks");
    for (const check of checks) {
      const line = `${check.name.padEnd(30)} ${check.detail}`;
      if (check.status === "ok") ok(line);
      else if (check.status === "warn") warn(line);
      else bad(line);
    }

    if (config.network === "devnet") {
      heading("Reminder");
      console.log("  On devnet, PREFLIGHT checks the recipient against Hyperliquid MAINNET.");
      console.log("  Circle refuses testnet recipients that do not exist on mainnet, so a");
      console.log("  genuinely fresh address cannot be demoed on testnet at all.");
      console.log("  See docs/04-demo-runbook.md.");
    }

    // Surface the one unverified constant every time, so nobody forgets.
    if (config.network === "devnet") {
      warn(
        `testnet CctpForwarder ${CCTP_FORWARDER_HYPEREVM.devnet} is UNVERIFIED — ` +
          "confirm it before a run (OQ-3)",
      );
    }

    console.log();
    console.log(`  keypair path: ${expandPath(config.walletAKeypairPath)}`);
  }

  if (checks.some((c) => c.status === "fail")) process.exitCode = 1;
}
