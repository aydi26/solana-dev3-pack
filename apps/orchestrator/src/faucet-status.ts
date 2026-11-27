#!/usr/bin/env node
/**
 * `pnpm faucet:status` — is the faucet going to work, and for how much longer?
 *
 * The faucet dispenses from a finite pot that only a human can refill, so the
 * operator needs one command that answers three questions: what is in the
 * treasury, how many claims that buys, and which balance runs out first.
 *
 * Read-only. It signs nothing, moves nothing, and never prints key material.
 */

import "dotenv/config";
import { Connection, PublicKey, type Keypair } from "@solana/web3.js";
import {
  FAUCET,
  SOLANA_RPC_DEFAULT,
  USDC_MINT,
  baseUnitsToUsdc,
  loadFaucetConfig,
  type Network,
} from "@lethe/config";
import { expandPath } from "@lethe/core";
import {
  CLAIM_SOL_COST_LAMPORTS,
  FaucetSetupError,
  JsonFaucetStore,
  associatedTokenAddress,
  formatSol,
  loadFaucetTreasury,
} from "./faucet.js";

/**
 * Lamports to leave alone, so the treasury can always pay for the claim it is
 * part-way through. Two claims' worth.
 */
const SOL_RESERVE_LAMPORTS = CLAIM_SOL_COST_LAMPORTS * 2n;

async function main(): Promise<number> {
  const json = process.argv.includes("--json");
  const network = (process.env.LETHE_NETWORK?.trim() || "devnet").toLowerCase() as Network;
  const config = loadFaucetConfig();

  if (network !== "devnet") {
    report(json, { error: "faucet_disabled", network });
    if (!json) {
      console.error(`The faucet is devnet-only and LETHE_NETWORK is "${network}". Nothing to do.`);
    }
    return 1;
  }

  let treasury: Keypair;
  try {
    treasury = loadFaucetTreasury(config.treasuryKeypairPath);
  } catch (cause) {
    if (!(cause instanceof FaucetSetupError)) throw cause;
    report(json, { error: "treasury_unconfigured", message: cause.message });
    if (!json) {
      console.error(`\n${cause.message}\n`);
      console.error("Create and fund one:\n");
      console.error("  1. solana-keygen new -o ~/.config/solana/lethe-faucet-treasury.json");
      console.error("     solana-keygen pubkey ~/.config/solana/lethe-faucet-treasury.json");
      console.error("");
      console.error("  2. SOL   https://faucet.solana.com  — paste that pubkey.");
      console.error("           `solana airdrop` is no longer served by the public devnet RPC.");
      console.error("");
      console.error("  3. USDC  https://faucet.circle.com  — chain Solana Devnet, same pubkey.");
      console.error("           20 USDC per request, one request every 2 hours. A claim costs");
      console.error(
        `           ${FAUCET.USDC_AMOUNT / 1_000_000n} USDC, so budget ~1.25 requests per claim you want.`,
      );
      console.error("\n  4. then set in .env:");
      console.error(
        "       LETHE_FAUCET_TREASURY_KEYPAIR_PATH=~/.config/solana/lethe-faucet-treasury.json\n",
      );
    }
    return 1;
  }

  const rpcUrl = process.env.SOLANA_RPC_URL?.trim() || SOLANA_RPC_DEFAULT.devnet;
  const connection = new Connection(rpcUrl, "confirmed");
  // Devnet mint, named explicitly. `USDC_MINT.mainnet` is unreachable from here.
  const treasuryAta = associatedTokenAddress(treasury.publicKey, new PublicKey(USDC_MINT.devnet));

  const [lamports, usdc, stats] = await Promise.all([
    connection.getBalance(treasury.publicKey).then(BigInt),
    readUsdc(connection, treasuryAta),
    new JsonFaucetStore(config.storePath).stats(),
  ]);

  // Worst case, every remaining claim creates a token account, so every claim
  // costs rent as well as a fee. Better to understate the pot than to promise
  // claims that fail halfway.
  //
  // With the fallback on, a claim can also cost 0.1 SOL of top-up, which is
  // fifty times the fee-and-rent figure and turns SOL into a balance that
  // genuinely runs out.
  const solPerClaim = config.solFallback
    ? CLAIM_SOL_COST_LAMPORTS + FAUCET.SOL_LAMPORTS
    : CLAIM_SOL_COST_LAMPORTS;
  const spendableSol = lamports > SOL_RESERVE_LAMPORTS ? lamports - SOL_RESERVE_LAMPORTS : 0n;
  const claimsFromUsdc = usdc / FAUCET.USDC_AMOUNT;
  const claimsFromSol = spendableSol / solPerClaim;
  const claimsRemaining = claimsFromUsdc < claimsFromSol ? claimsFromUsdc : claimsFromSol;
  const bottleneck = claimsFromUsdc <= claimsFromSol ? "usdc" : "sol";

  if (json) {
    report(true, {
      network,
      rpcUrl,
      treasury: treasury.publicKey.toBase58(),
      storePath: expandPath(config.storePath),
      cooldownSeconds: config.cooldownSeconds,
      solFallback: config.solFallback,
      sol: formatSol(lamports),
      usdc: baseUnitsToUsdc(usdc),
      claimsServed: stats.claimsServed,
      addressesServed: stats.addresses,
      usdcDispensed: baseUnitsToUsdc(stats.usdcDispensed),
      claimsRemaining: Number(claimsRemaining),
      bottleneck,
    });
    return 0;
  }

  const perClaim = `${baseUnitsToUsdc(FAUCET.USDC_AMOUNT)} USDC + ${formatSol(FAUCET.SOL_LAMPORTS)} SOL`;

  console.log("");
  console.log("Lethe devnet faucet — treasury status");
  console.log("");
  console.log(`  network            devnet`);
  console.log(`  rpc                ${rpcUrl}`);
  console.log(`  treasury           ${treasury.publicKey.toBase58()}`);
  console.log(`  claim store        ${expandPath(config.storePath)}`);
  console.log(`  per claim          ${perClaim}, once per address per ${config.cooldownSeconds}s`);
  console.log(
    `  SOL source         ${
      config.solFallback
        ? `treasury fallback ON — ${formatSol(solPerClaim)} SOL per claim`
        : `cluster airdrop only — ${formatSol(solPerClaim)} SOL per claim`
    }`,
  );
  console.log("");
  console.log(`  SOL balance        ${formatSol(lamports)} SOL`);
  console.log(`  USDC balance       ${baseUnitsToUsdc(usdc)} USDC`);
  console.log("");
  console.log(`  claims served      ${stats.claimsServed} to ${stats.addresses} address(es)`);
  console.log(`  USDC dispensed     ${baseUnitsToUsdc(stats.usdcDispensed)} USDC`);
  console.log("");
  console.log(
    `  claims remaining   ~${claimsRemaining}   (limited by ${bottleneck.toUpperCase()})`,
  );
  console.log(`                       USDC covers ${claimsFromUsdc}, SOL covers ${claimsFromSol}`);
  console.log("");

  if (claimsRemaining === 0n) {
    console.log("  ⚠  DRY — POST /v1/faucet is answering 503. Top up before the demo.");
    console.log("");
  } else if (claimsRemaining < 5n) {
    console.log(`  ⚠  LOW — ${claimsRemaining} claim(s) left.`);
    console.log("");
  }

  console.log("Top up");
  console.log("");
  console.log("  USDC  https://faucet.circle.com → Solana Devnet → paste the treasury pubkey");
  console.log("        20 USDC per request, one request every 2 hours per address.");
  console.log(
    `        ${FAUCET.USDC_AMOUNT / 1_000_000n} USDC per claim, so one claim costs 1.25 requests.`,
  );
  console.log("  SOL   https://faucet.solana.com → paste the treasury pubkey");
  console.log("        `solana airdrop` against the public devnet RPC is no longer served.");
  console.log("");

  return 0;
}

async function readUsdc(connection: Connection, ata: PublicKey): Promise<bigint> {
  try {
    const { value } = await connection.getTokenAccountBalance(ata);
    return BigInt(value.amount);
  } catch {
    // No token account yet — nobody has sent this treasury any USDC.
    return 0n;
  }
}

function report(json: boolean, payload: Record<string, unknown>): void {
  if (json) console.log(JSON.stringify(payload, null, 2));
}

// `process.exitCode` rather than `process.exit`: forcing an exit while the RPC
// client's HTTP agent is still tearing down trips a libuv assertion on Windows,
// which turns a clean "the faucet is dry" report into a crash.
main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    console.error(`faucet:status failed — ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  });
