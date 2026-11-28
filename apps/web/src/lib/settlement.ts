/**
 * Which route this build drives, fixed at build time like the network.
 *
 *   - `cctp`   — the seven-step pipeline through Circle CCTP and a relay.
 *   - `filler` — the devnet route: one MagicBlock private transfer A → fresh
 *                wallet, the fresh wallet repays a filler on Solana, and the
 *                filler pays the destination on Hyperliquid testnet from its
 *                own inventory. See apps/orchestrator/src/filler.ts.
 *
 * Must match the orchestrator's `LETHE_SETTLEMENT`. `startFlow` reads the
 * orchestrator's route from `GET /v1/health` before creating an intent and
 * refuses a mismatch, so nothing is signed against the wrong route.
 */

import { usdcToBaseUnits } from "@lethe/config";

export type Settlement = "cctp" | "filler";

export function parseSettlement(raw: string | undefined): Settlement {
  return (raw ?? "").trim().toLowerCase() === "filler" ? "filler" : "cctp";
}

export const SETTLEMENT: Settlement = parseSettlement(import.meta.env.VITE_LETHE_SETTLEMENT);

/**
 * Parse the filler's flat fee. A malformed value reads as 0 rather than
 * throwing at module load, which would blank the whole page; the intent's
 * quote check in `startFlow` then catches a real disagreement before signing.
 */
export function parseFillerFee(raw: string | undefined): bigint {
  try {
    return usdcToBaseUnits(raw?.trim() || "0");
  } catch {
    console.warn(`[lethe] VITE_LETHE_FILLER_FEE_USDC=${String(raw)} is not an amount; using 0.`);
    return 0n;
  }
}

/**
 * Filler route: MagicBlock delivers straight to the filler, with no fresh
 * wallet and no SETTLE. Mirrors `LETHE_FILLER_DIRECT`; `startFlow` refuses a
 * page and an orchestrator that disagree.
 */
export const FILLER_DIRECT: boolean =
  SETTLEMENT === "filler" &&
  (import.meta.env.VITE_LETHE_FILLER_DIRECT ?? "").trim().toLowerCase() === "true";

/** The filler's flat fee. Mirrors `LETHE_FILLER_FEE_USDC`; default 0. */
export const FILLER_FEE: bigint = parseFillerFee(import.meta.env.VITE_LETHE_FILLER_FEE_USDC);
