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

/**
 * The filler route, in the same seven slots.
 *
 * The step keys are the orchestrator's and do not change; only what each slot
 * means does. Steps 1 and 3 are ONE signed transaction here — a MagicBlock
 * private transfer, base → base — so the user signs once, not twice.
 */
export const FILLER_STEPS: readonly StepDescriptor[] = [
  {
    key: "deposit",
    index: 1,
    label: "DEPOSIT",
    actor: "you",
    detail:
      "You sign once. Your USDC goes into MagicBlock's vault — the fresh wallet is not named.",
  },
  {
    key: "intent",
    index: 2,
    label: "INTENT",
    actor: "orchestrator",
    detail: "Your destination goes to the orchestrator. It returns a fresh wallet.",
  },
  {
    key: "redistribute",
    index: 3,
    label: "REDISTRIBUTE",
    actor: "you",
    detail: "The same signature. MagicBlock's enclave routes the transfer to the fresh wallet.",
  },
  {
    key: "unshield",
    index: 4,
    label: "DELIVER",
    actor: "orchestrator",
    detail: "MagicBlock's validator delivers to the fresh wallet — your wallet is not named.",
  },
  {
    key: "bridge",
    index: 5,
    label: "SETTLE",
    actor: "orchestrator",
    detail: "The fresh wallet repays the filler on Solana. The sponsor pays the fee.",
  },
  {
    key: "poll",
    index: 6,
    label: "INVENTORY",
    actor: "orchestrator",
    detail: "Check the filler can pay the fill out of its Hyperliquid balance.",
  },
  {
    key: "forward",
    index: 7,
    label: "FORWARD",
    actor: "orchestrator",
    detail: "The filler sends the amount to the account you trade from, inside Hyperliquid.",
  },
] as const;

/**
 * Filler route with direct delivery: MagicBlock pays the filler itself, so
 * there is no fresh wallet and no SETTLE. Six steps, renumbered.
 */
export const FILLER_DIRECT_STEPS: readonly StepDescriptor[] = FILLER_STEPS.filter(
  (step) => step.key !== "bridge",
).map((step, position) => {
  const detail: Partial<Record<StepKey, string>> = {
    deposit: "You sign once. Your USDC goes into MagicBlock's vault — the filler is not named.",
    intent: "Your destination goes to the orchestrator, which checks the filler can pay it.",
    redistribute: "The same signature. MagicBlock routes the transfer to the filler.",
    unshield:
      "MagicBlock's validator pays the filler on Solana in a transaction that does not name you.",
  };
  return { ...step, index: position + 1, detail: detail[step.key] ?? step.detail };
});

export function stepsFor(settlement: "cctp" | "filler", direct = false): readonly StepDescriptor[] {
  if (settlement !== "filler") return STEPS;
  return direct ? FILLER_DIRECT_STEPS : FILLER_STEPS;
}

/**
 * A flow as `GET /v1/flows/:flowId` describes it, reduced to what the pipeline
 * display needs.
 *
 * Structural rather than imported from `orchestrator.ts` so this module stays a
 * pure copy-and-vocabulary module with no transport in it.
 */
export interface LiveFlow {
  /** The step the orchestrator is on. `preflight` is the gate inside INTENT. */
  step: StepKey | "preflight";
  status: "running" | "done" | "failed";
  /** Step name → signature. `deposit` and `redistribute` land here first. */
  signatures: Record<string, string>;
}

/** Steps 4–7, the ones the engine drives strictly in order. */
const ENGINE_STEPS: readonly StepKey[] = ["unshield", "bridge", "poll", "forward"] as const;

/**
 * Turn one polled flow into a status per row.
 *
 * ## Why this is not a single index comparison
 *
 * The display order is the repo's vocabulary — DEPOSIT, INTENT, REDISTRIBUTE —
 * and the execution order is not: INTENT runs *first*, because the step 3
 * transfer is addressed to the fresh wallet INTENT issues. On top of that, the
 * flow record sits at `step: "intent"` for the whole time the user is signing,
 * so a positional read would show DEPOSIT as either pending or completed
 * regardless of whether the user had approved anything.
 *
 * So steps 1 and 3 are read off `signatures`, which is the only record of what
 * the user actually approved, and only steps 4–7 are positional.
 *
 * `step === "forward" && status === "done"` is the signal that the USDC reached
 * the user — not `fundsLocation`, which has no terminal value. See
 * `apps/orchestrator/src/server.ts`, `toStatusBody`.
 */
export function stepStatuses(flow: LiveFlow): Record<StepKey, StepStatus> {
  const failed = flow.status === "failed";
  // PREFLIGHT has no row: it runs inside INTENT and shares its fate.
  const current: StepKey = flow.step === "preflight" ? "intent" : flow.step;

  const out: Record<StepKey, StepStatus> = {
    deposit: "pending",
    // The flow record exists, so step 2 answered. Nothing else can be true.
    intent: "completed",
    redistribute: "pending",
    unshield: "pending",
    bridge: "pending",
    poll: "pending",
    forward: "pending",
  };

  if (flow.signatures.deposit) out.deposit = "completed";
  if (flow.signatures.redistribute) out.redistribute = "completed";

  if (current === "intent") {
    if (failed) out.intent = "failed";
    // Whichever of the two user signatures is still outstanding is the live
    // one. The orchestrator cannot tell us that — it only knows it is waiting.
    else if (out.deposit === "pending") out.deposit = "active";
    else if (out.redistribute === "pending") out.redistribute = "active";
    return out;
  }

  if (current === "deposit" || current === "redistribute") {
    // Only a browser-side stop reports one of these as current: the engine
    // never sets them. See `useFlowRun`, which synthesises it so a declined or
    // expired signature highlights the step it happened on.
    out[current] = failed ? "failed" : "active";
    return out;
  }

  // Steps 1 and 3 are behind anything the engine is driving: `engine.start`
  // is called after the REDISTRIBUTE is submitted, and `requireSignableFlow`
  // refuses to build either transaction once the flow is past step 3.
  out.deposit = "completed";
  out.redistribute = "completed";

  const index = ENGINE_STEPS.indexOf(current);
  ENGINE_STEPS.forEach((key, position) => {
    if (position < index) out[key] = "completed";
    else if (position > index) out[key] = "pending";
    else if (failed) out[key] = "failed";
    else out[key] = flow.status === "done" ? "completed" : "active";
  });

  return out;
}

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
export function buildDiffRows(
  breakdown: FeeBreakdown | null,
  settlement: "cctp" | "filler" = "cctp",
  direct = false,
): DiffRow[] {
  const usdc = (value: bigint) => `${baseUnitsToUsdc(value)} USDC`;
  if (settlement === "filler" && direct) return buildFillerDirectDiffRows(breakdown, usdc);
  if (settlement === "filler") return buildFillerDiffRows(breakdown, usdc);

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

function buildFillerDiffRows(
  breakdown: FeeBreakdown | null,
  usdc: (value: bigint) => string,
): DiffRow[] {
  const sent = breakdown ? { amount: usdc(breakdown.walletDebit ?? breakdown.gross) } : {};
  const moved = breakdown ? { amount: usdc(breakdown.gross) } : {};
  const credited = breakdown ? { amount: usdc(breakdown.credited) } : {};
  return [
    {
      step: "deposit",
      observer: { text: "Your wallet paid into MagicBlock's shared vault", ...sent },
      reality: { text: "Your wallet signed one private transfer", ...sent },
    },
    {
      step: "intent",
      observer: null,
      reality: { text: "The orchestrator issued a fresh wallet for this transfer" },
    },
    {
      step: "redistribute",
      observer: null,
      reality: { text: "The enclave routed it to the fresh wallet", ...moved },
    },
    {
      step: "unshield",
      observer: { text: "MagicBlock's vault paid a wallet nobody had seen before", ...moved },
      reality: { text: "The fresh wallet received your transfer", ...moved },
    },
    {
      step: "bridge",
      observer: { text: "That wallet paid a market maker on Solana", ...moved },
      reality: { text: "The fresh wallet repaid the filler", ...moved },
    },
    {
      step: "poll",
      observer: null,
      reality: { text: "The filler's Hyperliquid balance covered the fill" },
    },
    {
      step: "forward",
      observer: { text: "The market maker paid an account inside Hyperliquid", ...credited },
      reality: { text: "Your trading account was credited", ...credited },
    },
  ];
}

function buildFillerDirectDiffRows(
  breakdown: FeeBreakdown | null,
  usdc: (value: bigint) => string,
): DiffRow[] {
  const sent = breakdown ? { amount: usdc(breakdown.walletDebit ?? breakdown.gross) } : {};
  const moved = breakdown ? { amount: usdc(breakdown.gross) } : {};
  const credited = breakdown ? { amount: usdc(breakdown.credited) } : {};
  return [
    {
      step: "deposit",
      observer: { text: "Your wallet paid into MagicBlock's shared vault", ...sent },
      reality: { text: "Your wallet signed one private transfer", ...sent },
    },
    {
      step: "intent",
      observer: null,
      reality: { text: "The orchestrator checked the filler could pay your account" },
    },
    {
      step: "redistribute",
      observer: null,
      reality: { text: "MagicBlock routed it to the filler", ...moved },
    },
    {
      step: "unshield",
      observer: { text: "MagicBlock's vault paid a market maker on Solana", ...moved },
      reality: { text: "The filler received your transfer", ...moved },
    },
    {
      step: "poll",
      observer: null,
      reality: { text: "The filler's Hyperliquid balance covered the fill" },
    },
    {
      step: "forward",
      observer: { text: "The market maker paid an account inside Hyperliquid", ...credited },
      reality: { text: "Your trading account was credited", ...credited },
    },
  ];
}

export const FILLER_DIRECT_DIFF_CONCLUSION = {
  observer:
    "Your wallet paid a shared vault; the vault paid a market maker that everyone uses. " +
    "No transaction names both you and the market maker, and nothing on Solana names your " +
    "Hyperliquid account.",
  reality:
    "The market maker was paying you. The link exists only inside MagicBlock and the orchestrator.",
} as const;

export const FILLER_DIRECT_DIFF_CAVEATS: readonly string[] = [
  "Your payment into MagicBlock's vault is public, and identifiable as a private transfer.",
  "The filler is paid by the vault and pays your account. You are trusting it, as you would the relay.",
  "Amounts are public on both sides. The same amount, seconds apart, correlates — a live demo is the worst case for that.",
  "The orchestrator is told your destination. On devnet its keys are not in a real enclave.",
  "Devnet and Hyperliquid testnet only. Nothing here moves real money.",
] as const;

export const FILLER_DIFF_CONCLUSION = {
  observer:
    "Your wallet paid a shared vault; a stranger's wallet was paid by it. " +
    "No transaction names both, and nothing on Solana names your Hyperliquid account.",
  reality:
    "Both are yours. The link between them only exists inside the enclave and the orchestrator.",
} as const;

export const FILLER_DIFF_CAVEATS: readonly string[] = [
  "Your payment into MagicBlock's vault is public, and identifiable as a private transfer.",
  "The filler sees both sides: it is repaid by the fresh wallet and pays your account. You are trusting it, as you would the relay.",
  "Amounts are public on both sides. The same amount, seconds apart, correlates — a live demo is the worst case for that.",
  "The orchestrator is told your destination and holds the fresh wallet's key. On devnet its keys are not in a real enclave.",
  "Devnet and Hyperliquid testnet only. Nothing here moves real money.",
] as const;

export function diffCopyFor(
  settlement: "cctp" | "filler",
  direct = false,
): {
  conclusion: { observer: string; reality: string };
  caveats: readonly string[];
} {
  if (settlement === "filler" && direct) {
    return { conclusion: FILLER_DIRECT_DIFF_CONCLUSION, caveats: FILLER_DIRECT_DIFF_CAVEATS };
  }
  return settlement === "filler"
    ? { conclusion: FILLER_DIFF_CONCLUSION, caveats: FILLER_DIFF_CAVEATS }
    : { conclusion: DIFF_CONCLUSION, caveats: DIFF_CAVEATS };
}
