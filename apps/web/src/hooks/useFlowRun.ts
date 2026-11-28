/**
 * One transfer, as React state: run steps 1–3, then poll steps 4–7.
 *
 * `startFlow` in `lib/orchestrator.ts` owns the sequence and the recoveries;
 * this hook owns what the screen knows about it. The split matters because the
 * interesting part — the single wallet popup, the blockhash retry — is testable
 * offline in `lib/`, and nothing here needs a DOM to be trusted.
 *
 * ## Why the polling stops when it does
 *
 * A flow ends in one of three ways and each one has to end the interval:
 * `status: "done"`, `status: "failed"`, or a 404 because the orchestrator's
 * store was wiped between a reload and a poll. A `setInterval` that survives
 * all three is a request every few seconds for as long as the tab is open, at a
 * venue, against a process we also want responsive for the next demo.
 *
 * Nothing in here logs. The orchestrator is already told the destination at
 * INTENT (docs/02-privacy-model.md §2) and a console line would put the
 * amount and the fresh wallet somewhere a screen-share can read them.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { Network } from "@lethe/config";
import {
  fetchFlowStatus,
  nothingWasSubmitted,
  startFlow,
  type FlowEvent,
  type FlowSigner,
  type FlowStatusResponse,
  type StartFlowResult,
} from "../lib/orchestrator.js";
import type { LiveFlow } from "../lib/pipeline.js";
import { FILLER_DIRECT, SETTLEMENT } from "../lib/settlement.js";

/** How often the UI asks the orchestrator where the money is. */
export const POLL_INTERVAL_MS = 2_500;

export type FlowPhase =
  /** Nothing has been started. */
  | "idle"
  /** Steps 1–3: INTENT, the wallet popup, the two submissions. */
  | "signing"
  /** The engine has steps 4–7 and we are polling. */
  | "running"
  /** Step 7 landed. The USDC is in the user's HyperCore account. */
  | "done"
  /** It stopped. `error` says where, and `retryable` says whether to offer it. */
  | "failed";

export interface FlowRun {
  phase: FlowPhase;
  flowId: string | null;
  /** Latest polled body. `null` until the first poll lands. */
  flow: FlowStatusResponse | null;
  /** Pipeline statuses for the diff. `null` while nothing has started. */
  live: LiveFlow | null;
  /** What is happening right now, in one line. Shown, not logged. */
  note: string | null;
  error: string | null;
  /** Whether offering "try again" is safe — see `nothingWasSubmitted`. */
  retryable: boolean;
  /** True when the wallet could not batch and the user was asked twice. */
  signedSeparately: boolean;
}

const IDLE: FlowRun = {
  phase: "idle",
  flowId: null,
  flow: null,
  live: null,
  note: null,
  error: null,
  retryable: true,
  signedSeparately: false,
};

export interface RunOptions {
  amount: bigint;
  destination: string;
  network: Network;
  wallet: FlowSigner;
  /** What the page showed as credited; an intent quoting less is refused. */
  expectedCredited?: bigint;
}

/**
 * Narration, per event.
 *
 * The two that are not cosmetic:
 *
 *   `two-popups`  — a wallet that cannot batch asks twice. A UI that promised
 *                   one signature and silently asks for two looks like it is
 *                   doing something it did not say, so it says it.
 *   `resigning`   — the step 3 transfer was signed before the deposit was
 *                   submitted (that is what buys the single popup), so its
 *                   blockhash can expire while the deposit confirms. The user
 *                   gets asked once more; they are told why, and told that
 *                   nothing moved twice.
 */
function describeEvent(event: FlowEvent): string | null {
  switch (event.type) {
    case "intent":
      return FILLER_DIRECT
        ? "The orchestrator accepted the transfer; the filler can pay it."
        : "The orchestrator issued a fresh wallet for this transfer.";
    case "built":
      return "Waiting for your wallet…";
    case "one-popup":
      return event.count === 1
        ? `One approval: a single private transfer to the ${FILLER_DIRECT ? "filler" : "fresh wallet"}.`
        : `One approval covers both transactions (${event.count}).`;
    case "two-popups":
      return event.reason;
    case "submitting":
      return SETTLEMENT === "filler"
        ? "Submitting the private transfer."
        : "Submitting the deposit, then the confidential transfer once it lands.";
    case "submitted":
      return SETTLEMENT === "filler"
        ? "The private transfer is submitted. MagicBlock delivers it to the " +
            (FILLER_DIRECT ? "filler." : "fresh wallet.")
        : "Steps 1 and 3 are on chain.";
    case "resigning":
      return (
        (SETTLEMENT === "filler"
          ? "The transfer expired before it was sent — nothing moved, and one more signature " +
            "sends a fresh one. "
          : "The transfer went stale while the deposit confirmed — nothing moved twice, and " +
            "one more signature sends it. ") + event.reason
      );
    case "started":
      return "The orchestrator has taken over steps 4 to 7.";
    default:
      return null;
  }
}

export function useFlowRun() {
  const [run, setRun] = useState<FlowRun>(IDLE);

  /** Guards a state write after unmount, and a stale run overwriting a new one. */
  const generation = useRef(0);

  const reset = useCallback(() => {
    generation.current += 1;
    setRun(IDLE);
  }, []);

  const start = useCallback(async (options: RunOptions) => {
    const token = ++generation.current;
    const live = (next: Partial<FlowRun>) => {
      if (token === generation.current) setRun((previous) => ({ ...previous, ...next }));
    };

    live({
      ...IDLE,
      phase: "signing",
      note: "Submitting your intent…",
    });

    // Built up as the events arrive so the pipeline can light up the step the
    // user is on before the orchestrator has a record of it.
    const signatures: Record<string, string> = {};

    const result: StartFlowResult = await startFlow({
      amount: options.amount,
      destination: options.destination,
      network: options.network,
      wallet: options.wallet,
      settlement: SETTLEMENT,
      ...(SETTLEMENT === "filler" ? { fillerDelivery: FILLER_DIRECT ? "direct" : "fresh" } : {}),
      ...(options.expectedCredited === undefined
        ? {}
        : { expectedCredited: options.expectedCredited }),
      onEvent: (event) => {
        if (event.type === "submitted") {
          signatures.deposit = event.deposit;
          signatures.redistribute = event.redistribute;
        }
        live({
          note: describeEvent(event),
          ...(event.type === "intent" ? { flowId: event.flowId } : {}),
          ...(event.type === "two-popups" ? { signedSeparately: true } : {}),
          live: {
            step: "intent",
            status: "running",
            signatures: { ...signatures },
          },
        });
      },
    });

    if (result.kind === "error") {
      // Highlight the step it stopped on rather than the step the orchestrator
      // happens to be recorded at: a declined signature or an expired transfer
      // is about step 1 or step 3, and the record still says `intent`.
      const stopped = signatures.deposit ? "redistribute" : "deposit";
      live({
        phase: "failed",
        ...(result.flowId ? { flowId: result.flowId } : {}),
        note: null,
        error: result.message,
        retryable: nothingWasSubmitted(result.stage),
        live: { step: stopped, status: "failed", signatures: { ...signatures } },
      });
      return;
    }

    live({
      phase: "running",
      flowId: result.flowId,
      signedSeparately: result.signedSeparately,
      retryable: false,
      live: {
        step: "unshield",
        status: "running",
        signatures: { deposit: result.deposit, redistribute: result.redistribute },
      },
    });
  }, []);

  // --- Steps 4–7: poll ------------------------------------------------------
  const flowId = run.flowId;
  const polling = run.phase === "running";

  useEffect(() => {
    if (!polling || !flowId) return;
    let cancelled = false;

    const poll = async () => {
      const status = await fetchFlowStatus(flowId);
      if (cancelled) return;

      if (status.kind === "gone") {
        setRun((previous) => ({
          ...previous,
          phase: "failed",
          note: null,
          error:
            `The orchestrator no longer has flow ${flowId}. Its store was most likely reset. ` +
            "Check the signatures on an explorer before assuming anything about the funds.",
          retryable: false,
        }));
        return;
      }
      if (status.kind === "error") {
        // A failed poll says nothing about the flow, so the phase is left alone
        // and the interval keeps going. A conference network drops packets; the
        // transfer does not stop because of it.
        setRun((previous) => ({ ...previous, note: status.message }));
        return;
      }

      const flow = status.data;
      setRun((previous) => ({
        ...previous,
        flow,
        live: { step: flow.step, status: flow.status, signatures: flow.signatures },
        phase: flow.status === "done" ? "done" : flow.status === "failed" ? "failed" : "running",
        note:
          flow.status === "done"
            ? "Step 7 landed. The relay sent the balance on to your trading account."
            : null,
        error: flow.status === "failed" ? (flow.error ?? "The flow failed.") : null,
        retryable: false,
      }));
    };

    void poll();
    const id = setInterval(() => void poll(), POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [polling, flowId]);

  // A run that is still awaiting the wallet when the component goes away must
  // not write to state afterwards.
  useEffect(
    () => () => {
      generation.current += 1;
    },
    [],
  );

  return { run, start, reset };
}
