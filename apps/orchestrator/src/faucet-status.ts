#!/usr/bin/env node
/**
 * `pnpm faucet:status` — is the faucet going to work, and for how much longer?
 *
 * The faucet dispenses from a finite pot, so the operator needs one command that
 * answers three questions: what is in the treasury, how many claims that buys,
 * and which balance runs out first.
 *
 * Since the pot has two automatic sources — the top-up bot pulling from Circle's
 * API and `pnpm faucet:reclaim` sweeping spent test wallets back — it also
 * reports where the bot has got to: last claim, next eligible attempt, total
 * claimed, and why it stopped if it has.
 *
 * Read-only. It signs nothing, moves nothing, and never prints key material —
 * including the Circle API key, which this command does not even read.
 */

import "dotenv/config";
import { Connection, PublicKey, type Keypair } from "@solana/web3.js";
import {
  CIRCLE_FAUCET,
  FAUCET,
  FAUCET_TOPUP,
  SOLANA_RPC_DEFAULT,
  USDC_MINT,
  baseUnitsToUsdc,
  loadFaucetConfig,
  type FaucetConfig,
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
import { JsonFaucetTopupStore, type FaucetTopupState } from "./faucet-topup.js";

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
      console.error(
        `           ${CIRCLE_FAUCET.USDC_PER_DRIP / 1_000_000n} USDC per request, one request every ` +
          `${CIRCLE_FAUCET.WEB_COOLDOWN_SECONDS / 3600} hours. A claim costs`,
      );
      console.error(
        `           ${FAUCET.USDC_AMOUNT / 1_000_000n} USDC, so one request is ` +
          `${CIRCLE_FAUCET.USDC_PER_DRIP / FAUCET.USDC_AMOUNT} claims.`,
      );
      console.error("           Or set CIRCLE_API_KEY + LETHE_FAUCET_TOPUP_ENABLED=true and let");
      console.error("           the top-up bot do it. See apps/orchestrator/README.md.");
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

  const [lamports, usdc, stats, topup] = await Promise.all([
    connection.getBalance(treasury.publicKey).then(BigInt),
    readUsdc(connection, treasuryAta),
    new JsonFaucetStore(config.storePath).stats(),
    new JsonFaucetTopupStore(config.topup.statePath).read(),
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
  const claimsFromUsdc = usdc / config.usdcAmount;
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
      usdcPerClaim: baseUnitsToUsdc(config.usdcAmount),
      solFallback: config.solFallback,
      topup: {
        enabled: config.topup.enabled,
        keyPresent: config.topup.apiKey != null,
        targetUsdc: baseUnitsToUsdc(config.topup.targetUsdc),
        intervalSeconds: config.topup.intervalSeconds,
        statePath: expandPath(config.topup.statePath),
        lastAttemptAt: isoOrNull(topup.lastAttemptAt),
        lastSuccessAt: isoOrNull(topup.lastSuccessAt),
        nextEligibleAt: isoOrNull(topup.nextEligibleAt),
        consecutiveFailures: topup.consecutiveFailures,
        drips: topup.drips,
        totalClaimedUsdc: baseUnitsToUsdc(BigInt(topup.totalClaimedUsdc)),
        lastRequestId: topup.lastRequestId,
        lastError: topup.lastError,
        stoppedReason: topup.stoppedReason,
      },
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

  const perClaim = `${baseUnitsToUsdc(config.usdcAmount)} USDC + ${formatSol(FAUCET.SOL_LAMPORTS)} SOL`;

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

  console.log("Top-up bot");
  console.log("");
  for (const line of formatTopupStatus(config.topup, topup)) console.log(line);
  console.log("");

  console.log("Refill by hand");
  console.log("");
  console.log("  USDC  pnpm faucet:reclaim --dir .lethe/wallets");
  console.log("        Sweep spent test wallets back. Devnet USDC is not consumed by");
  console.log("        testing — only the step 5 burn destroys it — so this is usually");
  console.log("        the cheapest source there is. Dry run by default.");
  console.log("");
  console.log("        https://faucet.circle.com → Solana Devnet → the treasury pubkey");
  console.log(
    `        ${CIRCLE_FAUCET.USDC_PER_DRIP / 1_000_000n} USDC per request, one every ` +
      `${CIRCLE_FAUCET.WEB_COOLDOWN_SECONDS / 3600} hours per address. At ` +
      `${baseUnitsToUsdc(config.usdcAmount)} USDC per claim that is ` +
      `${CIRCLE_FAUCET.USDC_PER_DRIP / config.usdcAmount} claims per request.`,
  );
  console.log("  SOL   https://faucet.solana.com → paste the treasury pubkey");
  console.log("        `solana airdrop` against the public devnet RPC is no longer served,");
  console.log("        and Circle's web faucet does not dispense native SOL at all.");
  console.log("");

  return 0;
}

/**
 * The bot's state, in the four lines an operator actually asks for: is it on,
 * when did it last get money, when may it try again, and how much has it pulled.
 *
 * Deliberately never prints the API key, or its length, or whether it looks
 * well-formed — only whether one is present at all.
 */
function formatTopupStatus(config: FaucetConfig["topup"], state: FaucetTopupState): string[] {
  if (!config.enabled) {
    return [
      "  off                LETHE_FAUCET_TOPUP_ENABLED is not true.",
      "                     Needs a Circle API key too, and /v1/faucet/drips needs the",
      "                     Circle account upgraded to mainnet. See the README.",
    ];
  }
  if (!config.apiKey) {
    return [
      "  off                enabled, but CIRCLE_API_KEY is not set.",
      "                     /v1/faucet/drips requires the Circle account to be upgraded",
      "                     to mainnet before any key works. See the README.",
    ];
  }

  const lines = [
    `  target             ${baseUnitsToUsdc(config.targetUsdc)} USDC — skips while the treasury is at or above it`,
    `  cadence            one attempt per ${config.intervalSeconds}s at most ` +
      `(floor ${FAUCET_TOPUP.MIN_INTERVAL_SECONDS}s, Circle published ${CIRCLE_FAUCET.DAILY_REQUEST_LIMIT}/day/account)`,
    `  state file         ${expandPath(config.statePath)}`,
    "",
    `  last attempt       ${isoOrNull(state.lastAttemptAt) ?? "never"}`,
    `  last claim         ${isoOrNull(state.lastSuccessAt) ?? "never"}`,
    `  next eligible      ${isoOrNull(state.nextEligibleAt) ?? "now"}`,
    `  total claimed      ${baseUnitsToUsdc(BigInt(state.totalClaimedUsdc))} USDC over ${state.drips} drip(s)`,
  ];
  if (state.consecutiveFailures > 0) {
    lines.push(
      `  failures           ${state.consecutiveFailures} of ${config.maxConsecutiveFailures} in a row`,
    );
  }
  if (state.lastRequestId) lines.push(`  last X-Request-Id  ${state.lastRequestId}`);
  if (state.lastError) lines.push(`  last error         ${state.lastError}`);
  if (state.stoppedReason) {
    lines.push("");
    lines.push(`  ⚠  STOPPED — ${state.stoppedReason}`);
  }
  return lines;
}

/** Epoch ms to an ISO string, or `null`. */
function isoOrNull(at: number | null): string | null {
  return at == null ? null : new Date(at).toISOString();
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
