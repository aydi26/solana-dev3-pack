/**
 * Keypair loading, generation, and the fresh-wallet-B lifecycle.
 *
 * ## The rule this module enforces
 *
 * **Wallet A must never fund wallet B.** A single SOL transfer from A to B is a
 * permanent, public edge in the transaction graph that links the funding wallet
 * to the trading wallet — which is precisely what the product exists to prevent.
 * No amount of confidential execution upstream survives it.
 *
 * So wallet B is generated with zero SOL and stays that way. Its fees are paid
 * by a sponsor: MagicBlock's gasless relay for legs 1–3, and a dedicated fee
 * payer for the Solana bridge transaction.
 *
 * See docs/adr/0004-fresh-recipient-wallet-strategy.md.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { Keypair } from "@solana/web3.js";
import { GuardrailError } from "./errors.js";

/** Expand a leading `~` so `.env` paths behave the way users expect. */
export function expandPath(path: string): string {
  return path.startsWith("~")
    ? resolve(homedir(), path.slice(1).replace(/^[/\\]/, ""))
    : resolve(path);
}

/** Load a Solana CLI keypair file (a JSON array of 64 bytes). */
export function loadKeypair(path: string): Keypair {
  const expanded = expandPath(path);
  let raw: string;
  try {
    raw = readFileSync(expanded, "utf-8");
  } catch (cause) {
    throw new GuardrailError(`Cannot read keypair at ${expanded}.`, "deposit", {
      cause,
      hint: "Check SOLANA_KEYPAIR_PATH in your .env. Keypairs live OUTSIDE this repo.",
    });
  }

  let bytes: number[];
  try {
    bytes = JSON.parse(raw) as number[];
  } catch (cause) {
    throw new GuardrailError(`${expanded} is not a JSON keypair array.`, "deposit", { cause });
  }

  if (!Array.isArray(bytes) || bytes.length !== 64) {
    throw new GuardrailError(
      `${expanded} should contain 64 bytes, found ${Array.isArray(bytes) ? bytes.length : "non-array"}.`,
      "deposit",
    );
  }

  return Keypair.fromSecretKey(Uint8Array.from(bytes));
}

/**
 * Persist a keypair to disk as a Solana CLI JSON array.
 *
 * Used to back up a generated wallet B. Without this, a flow that fails after
 * the HOP leaves USDC in a private balance whose key only existed in memory —
 * unrecoverable for a silly reason.
 */
export function saveKeypair(keypair: Keypair, path: string): string {
  const expanded = expandPath(path);
  mkdirSync(dirname(expanded), { recursive: true });
  writeFileSync(expanded, JSON.stringify([...keypair.secretKey]), { mode: 0o600 });
  return expanded;
}

export interface WalletBOptions {
  /** Reuse a stable B while debugging. Omit to generate a fresh one. */
  keypairPath?: string | null;
  /**
   * Directory to back a generated wallet B up to.
   *
   * Strongly recommended. The backup is gitignored.
   */
  backupDir?: string;
}

export interface WalletB {
  keypair: Keypair;
  /** True when this keypair was generated this run rather than loaded. */
  fresh: boolean;
  /** Where the key was written, if it was generated. Tell the user this path. */
  backupPath?: string;
}

/**
 * Get wallet B: the recipient that unshields and bridges.
 *
 * Generating a new one every run is the intended behaviour, not a convenience —
 * reuse accumulates a history that can be correlated across flows.
 */
export function resolveWalletB(options: WalletBOptions = {}): WalletB {
  if (options.keypairPath) {
    return { keypair: loadKeypair(options.keypairPath), fresh: false };
  }

  const keypair = Keypair.generate();
  if (!options.backupDir) {
    return { keypair, fresh: true };
  }

  const backupPath = saveKeypair(
    keypair,
    `${options.backupDir}/wallet-b-${keypair.publicKey.toBase58().slice(0, 8)}.json`,
  );
  return { keypair, fresh: true, backupPath };
}

/**
 * Assert that wallet B has not been funded by wallet A.
 *
 * Belt-and-braces: nothing in the codebase sends SOL from A to B, but this check
 * catches a manual `solana transfer` run by a tired human at 3 a.m., and it runs
 * before the HOP so we can abort while funds are still only in A's hands.
 *
 * A freshly generated B always has zero SOL and zero history. Any balance at all
 * means somebody funded it, and we cannot tell from here whether that somebody
 * was A — so we refuse.
 */
export function assertWalletBUnfunded(solBalanceLamports: bigint, bPubkey: string): void {
  if (solBalanceLamports > 0n) {
    throw new GuardrailError(
      `Wallet B (${bPubkey}) already holds ${solBalanceLamports} lamports. ` +
        "Refusing to continue: if wallet A funded it, the A→B link is public on chain " +
        "and the privacy property of this flow is void.",
      "redistribute",
      {
        hint:
          "Generate a fresh wallet B (leave SILENTRAIL_WALLET_B_KEYPAIR_PATH empty) and " +
          "use gasless mode plus a sponsor fee payer instead of funding B directly. " +
          "See docs/adr/0004-fresh-recipient-wallet-strategy.md.",
      },
    );
  }
}
