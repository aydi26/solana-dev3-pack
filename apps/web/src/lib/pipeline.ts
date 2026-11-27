/**
 * The seven steps, as the UI describes them.
 *
 * The vocabulary is fixed by CONTEXT.md and every doc in the repo uses it:
 * DEPOSIT, INTENT, REDISTRIBUTE, UNSHIELD, BRIDGE, POLL, FORWARD, with
 * PREFLIGHT as the gate that precedes the burn. Do not rename them here.
 *
 * The user signs exactly twice — DEPOSIT and REDISTRIBUTE. Everything after is
 * the orchestrator's work.
 *
 * This module also owns the two-column diff: what a chain observer can see
 * versus what actually happened. Those two lists are the product. The claims in
 * them are constrained by docs/02-privacy-model.md §7 — "private" is allowed
 * with qualification, "anonymous", "untraceable" and "zero-knowledge" are not.
 */

import { baseUnitsToUsdc } from "@lethe/config";
import type { FeeBreakdown } from "./fees.js";

export type StepKey =
  "deposit" | "intent" | "redistribute" | "unshield" | "bridge" | "poll" | "forward";

export type StepStatus = "pending" | "active" | "completed" | "failed";

export interface StepDescriptor {
  key: StepKey;
  /** Step number as used everywhere else in the repo. */
  index: number;
  label: string;
  /** Who puts their name on it. */
  actor: "you" | "orchestrator";
  /** One line, shown while the step is active. */
  detail: string;
}

export const STEPS: readonly StepDescriptor[] = [
  {
    key: "deposit",
    index: 1,
    label: "DEPOSIT",
    actor: "you",
    detail: "You sign. USDC moves from your wallet into the confidential rollup.",
  },
  {
    key: "intent",
    index: 2,
    label: "INTENT",
    actor: "orchestrator",
    detail: "Your destination goes to the orchestrator over TLS. It returns a fresh wallet.",
  },
  {
    key: "redistribute",
    index: 3,
    label: "REDISTRIBUTE",
    actor: "you",
    detail: "You sign again. The hop to the fresh wallet executes inside the enclave.",
  },
  {
    key: "unshield",
    index: 4,
    label: "UNSHIELD",
    actor: "orchestrator",
    detail: "The fresh wallet withdraws to the Solana base layer so CCTP can burn it.",
  },
  {
    key: "bridge",
    index: 5,
    label: "BRIDGE",
    actor: "orchestrator",
    detail: "Circle CCTP burn with a cctp-forward hook naming the relay account.",
  },
  {
    key: "poll",
    index: 6,
    label: "POLL",
    actor: "orchestrator",
    detail: "Wait for the relay account to be credited on HyperCore.",
  },
  {
    key: "forward",
    index: 7,
    label: "FORWARD",
    actor: "orchestrator",
    detail: "The relay sends the balance on to the account you trade from.",
  },
] as const;

export interface DiffRow {
  /** Left column: what is visible on chain. `null` renders the hidden slot. */
  observer: { text: string; amount?: string } | null;
  /** Right column: what actually took place. */
  reality: { text: string; amount?: string };
  /** Which pipeline step this row belongs to, for highlighting during a run. */
  step: StepKey;
}

/**
 * Build the observer-versus-reality rows for a given fee breakdown.
 *
 * Amounts come from the breakdown so the two columns agree with the footer. Pass
 * `null` before an amount has been entered and the rows render without numbers.
 */
export function buildDiffRows(breakdown: FeeBreakdown | null): DiffRow[] {
  const usdc = (value: bigint) => `${baseUnitsToUsdc(value)} USDC`;

  return [
    {
      step: "deposit",
      observer: {
        text: "Your wallet deposited into the shared private pool",
        ...(breakdown ? { amount: usdc(breakdown.gross) } : {}),
      },
      reality: {
        text: "Your wallet deposited into the shared private pool",
        ...(breakdown ? { amount: usdc(breakdown.gross) } : {}),
      },
    },
    {
      step: "intent",
      observer: null,
      reality: { text: "The orchestrator issued a fresh wallet for this transfer" },
    },
    {
      step: "redistribute",
      observer: null,
      reality: {
        text: "Your wallet transferred to the fresh wallet inside the enclave",
        ...(breakdown ? { amount: usdc(breakdown.afterHop) } : {}),
      },
    },
    {
      step: "unshield",
      observer: {
        text: "The pool released funds to a wallet nobody had seen before",
        ...(breakdown ? { amount: usdc(breakdown.bridgeAmount) } : {}),
      },
      reality: {
        text: "The fresh wallet withdrew to the Solana base layer",
        ...(breakdown ? { amount: usdc(breakdown.bridgeAmount) } : {}),
      },
    },
    {
      step: "bridge",
      observer: {
        text: "That wallet burned USDC through Circle CCTP",
        ...(breakdown ? { amount: usdc(breakdown.bridgeAmount) } : {}),
      },
      reality: {
        text: "The fresh wallet burned USDC, hook naming the relay",
        ...(breakdown ? { amount: usdc(breakdown.bridgeAmount) } : {}),
      },
    },
    {
      step: "poll",
      observer: { text: "A relay account on HyperCore was credited" },
      reality: {
        text: "The relay account was credited",
        ...(breakdown ? { amount: usdc(breakdown.netAmount) } : {}),
      },
    },
    {
      step: "forward",
      observer: {
        text: "The relay sent a balance onward inside Hyperliquid",
        ...(breakdown ? { amount: usdc(breakdown.credited) } : {}),
      },
      reality: {
        text: "Your trading account was credited",
        ...(breakdown ? { amount: usdc(breakdown.credited) } : {}),
      },
    },
  ];
}

/**
 * The conclusion under each column. This is the sentence a judge remembers, so
 * it is the sentence most tightly bound to the privacy model.
 */
export const DIFF_CONCLUSION = {
  observer:
    "Two unrelated wallets touched the same public pool. " +
    "Nothing on chain connects the one that deposited to the one that bridged.",
  reality: "Both wallets are yours. The transfer between them was never published on chain.",
} as const;

/** The caveats that must travel with the diff. Never ship the diff without them. */
export const DIFF_CAVEATS: readonly string[] = [
  "Your deposit into the pool is public, and identifiable as a Lethe deposit.",
  "Hyperliquid sees your account, its balance, and both sides of the step 7 transfer out of the relay. The CCTP hook names the relay rather than you, so that edge stays off Solana — not off Hyperliquid's books.",
  "Deposit and withdrawal amounts are public. Only the hop between them is hidden.",
  "A deposit and a withdrawal of the same size, seconds apart, correlate. A live demo is the worst case for that.",
  "The orchestrator is told your destination and holds the fresh wallet's key. You are trusting us not to log it.",
] as const;
