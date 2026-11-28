/**
 * WHAT AN OBSERVER SEES  |  WHAT ACTUALLY HAPPENS
 *
 * This component is the product. Everything else on the screen is chrome.
 *
 * A terminal log proves the flow works; it does not make anyone *feel* the
 * privacy. Two columns, same timeline, with the rows that have no left-hand
 * counterpart rendered as a visible gap — that is the pitch, and it is what a
 * judge remembers.
 *
 * Two rules govern the copy in here:
 *
 *   1. docs/02-privacy-model.md §7. "Removes the on-chain link" is allowed.
 *      "Anonymous", "untraceable" and "zero-knowledge" are not, and "private"
 *      never appears unqualified.
 *   2. The caveats ship with the diff, always, on the same screen. A diff
 *      without them overclaims, and overclaiming is worse than a bug.
 *
 * The timeline can be played as a labelled dry run so the contrast is legible
 * before anything is signed. It states plainly that no funds move.
 *
 * Once a real transfer is running, `live` takes the timeline over: the same
 * rows, the same rail, driven by `GET /v1/flows/:flowId` instead of by a
 * `setInterval`. The dry-run banner is replaced rather than hidden, because a
 * walkthrough and a live run look identical on this rail and the difference is
 * whether the user's money is moving.
 */

import { useCallback, useEffect, useState } from "react";
import {
  buildDiffRows,
  diffCopyFor,
  stepStatuses,
  stepsFor,
  type LiveFlow,
  type StepKey,
  type StepStatus,
} from "../lib/pipeline.js";
import type { FeeBreakdown } from "../lib/fees.js";
import { FILLER_DIRECT, SETTLEMENT } from "../lib/settlement.js";
import { EyeIcon, ShieldIcon } from "./Logos.js";
import "./ObserverView.css";

const STEP_MS = 900;

/** This build's route decides the rail's labels and the diff's copy. */
const STEPS = stepsFor(SETTLEMENT, FILLER_DIRECT);
const { conclusion: DIFF_CONCLUSION, caveats: DIFF_CAVEATS } = diffCopyFor(
  SETTLEMENT,
  FILLER_DIRECT,
);

export default function ObserverView({
  breakdown,
  live = null,
}: {
  breakdown: FeeBreakdown | null;
  /** A real transfer in progress. When set, it drives the rail. */
  live?: LiveFlow | null;
}) {
  const rows = buildDiffRows(breakdown, SETTLEMENT, FILLER_DIRECT);
  /** -1 = not started, 0..n-1 = that step is active, n = finished. */
  const [cursor, setCursor] = useState(-1);
  const [playing, setPlaying] = useState(false);

  // One interval, owned by an effect, torn down on unmount or pause.
  useEffect(() => {
    if (!playing) return;
    const id = setInterval(() => setCursor((previous) => previous + 1), STEP_MS);
    return () => clearInterval(id);
  }, [playing]);

  // A real transfer outranks the walkthrough. Leaving both running would show
  // two different steps as active on the same rail.
  useEffect(() => {
    if (live) setPlaying(false);
  }, [live]);

  useEffect(() => {
    if (cursor >= STEPS.length) setPlaying(false);
  }, [cursor]);

  const play = useCallback(() => {
    setCursor(0);
    setPlaying(true);
  }, []);

  const stop = useCallback(() => setPlaying(false), []);

  const reset = useCallback(() => {
    setPlaying(false);
    setCursor(-1);
  }, []);

  const liveStatuses = live ? stepStatuses(live) : null;

  const statusFor = (step: StepKey): StepStatus => {
    if (liveStatuses) return liveStatuses[step];
    if (cursor < 0) return "pending";
    const index = STEPS.findIndex((s) => s.key === step);
    if (index < cursor) return "completed";
    if (index === cursor) return "active";
    return "pending";
  };

  // The conclusions are revealed at the end of a walkthrough and at the end of
  // a real run. `step === "forward" && status === "done"` is the only signal
  // that the USDC reached the user — `fundsLocation` has no terminal value.
  const done = live ? live.step === "forward" && live.status === "done" : cursor >= STEPS.length;

  const liveStep = live ? STEPS.find((step) => statusFor(step.key) === "active") : undefined;

  return (
    <section className="observer">
      <header className="observer-header">
        <div>
          <h2 className="observer-title">The link, and where it goes</h2>
          <p className="observer-subtitle">
            Same transfer, two points of view. The gaps on the left are the point.
          </p>
        </div>
        <div className="observer-controls">
          {/* No walkthrough control during a real transfer: the rail is already
              showing something truer than the walkthrough could. */}
          {live ? null : cursor < 0 ? (
            <button className="observer-play" onClick={play}>
              Play the flow
            </button>
          ) : (
            <button className="observer-play ghost" onClick={playing ? stop : reset}>
              {playing ? "Pause" : "Reset"}
            </button>
          )}
        </div>
      </header>

      {/* The step the walkthrough is on, announced rather than only highlighted
          — the highlight is a colour change on a rail dot, which is exactly the
          kind of signal a screen reader gets nothing from. */}
      <p className="observer-sr-only" role="status">
        {live
          ? done
            ? "Transfer complete."
            : liveStep
              ? `Running step ${liveStep.index} of ${STEPS.length}: ${liveStep.label}.`
              : `Transfer stopped at ${live.step}.`
          : cursor < 0
            ? "Walkthrough not started."
            : done
              ? "Walkthrough finished."
              : `Step ${cursor + 1} of ${STEPS.length}: ${STEPS[cursor]?.label ?? ""}.`}
      </p>

      {live ? (
        <div className="observer-dryrun">
          {live.status === "failed"
            ? "This transfer stopped. The form says where, and what it means for your funds."
            : done
              ? "This transfer is finished. Every row below actually happened."
              : "Live transfer. Your funds are moving — every row below is a real step, polled from the orchestrator."}
        </div>
      ) : (
        <div className="observer-dryrun">
          Dry run. Nothing is signed, nothing moves, no funds are at risk — this is the shape of the
          flow, with your amounts in it.
        </div>
      )}

      <div className="observer-columns">
        <div className="observer-col observer-col-left">
          <div className="observer-col-head">
            <EyeIcon size={14} />
            <span>What an observer sees</span>
          </div>
        </div>
        <div className="observer-col observer-col-right">
          <div className="observer-col-head accent">
            <ShieldIcon size={14} />
            <span>What actually happens</span>
          </div>
        </div>
      </div>

      <ol
        className="observer-rows"
        aria-label="The seven steps, as an observer sees them and as they are"
      >
        {rows.map((row) => {
          const descriptor = STEPS.find((s) => s.key === row.step);
          const status = statusFor(row.step);
          return (
            <li key={row.step} className={`observer-row ${status}`}>
              <div className="observer-cell left">
                {row.observer ? (
                  <>
                    <span className="observer-cell-text">{row.observer.text}</span>
                    {row.observer.amount && (
                      <span className="observer-cell-amount">{row.observer.amount}</span>
                    )}
                  </>
                ) : (
                  <span className="observer-cell-blank">nothing on chain</span>
                )}
              </div>

              <div className="observer-rail" aria-hidden="true">
                <span className={`observer-rail-dot ${status}`} />
              </div>

              <div className="observer-cell right">
                <span className="observer-step-tag">
                  {descriptor ? `${descriptor.index}. ${descriptor.label}` : row.step}
                </span>
                <span className="observer-cell-text">{row.reality.text}</span>
                {row.reality.amount && (
                  <span className="observer-cell-amount accent">{row.reality.amount}</span>
                )}
              </div>
            </li>
          );
        })}
      </ol>

      <div className={`observer-conclusions ${done ? "revealed" : ""}`}>
        <div className="observer-conclusion">
          <span className="observer-conclusion-label">Observer concludes</span>
          <p>{DIFF_CONCLUSION.observer}</p>
        </div>
        <div className="observer-conclusion accent">
          <span className="observer-conclusion-label">What is true</span>
          <p>{DIFF_CONCLUSION.reality}</p>
        </div>
      </div>

      <details className="observer-caveats">
        <summary>What this does not hide</summary>
        <ul>
          {DIFF_CAVEATS.map((caveat) => (
            <li key={caveat}>{caveat}</li>
          ))}
        </ul>
        <p className="observer-caveats-foot">
          Lethe removes the on-chain link between the wallet you fund from and the Hyperliquid
          account you trade from. It does not make you anonymous, and it does not remove us from the
          trust boundary.
        </p>
      </details>
    </section>
  );
}
