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
 * before the orchestrator is wired up. It states plainly that no funds move.
 */

import { useCallback, useEffect, useState } from "react";
import {
  DIFF_CAVEATS,
  DIFF_CONCLUSION,
  STEPS,
  buildDiffRows,
  type StepKey,
  type StepStatus,
} from "../lib/pipeline.js";
import type { FeeBreakdown } from "../lib/fees.js";
import { EyeIcon, ShieldIcon } from "./Logos.js";
import "./ObserverView.css";

const STEP_MS = 900;

export default function ObserverView({ breakdown }: { breakdown: FeeBreakdown | null }) {
  const rows = buildDiffRows(breakdown);
  /** -1 = not started, 0..n-1 = that step is active, n = finished. */
  const [cursor, setCursor] = useState(-1);
  const [playing, setPlaying] = useState(false);

  // One interval, owned by an effect, torn down on unmount or pause.
  useEffect(() => {
    if (!playing) return;
    const id = setInterval(() => setCursor((previous) => previous + 1), STEP_MS);
    return () => clearInterval(id);
  }, [playing]);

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

  const statusFor = (step: StepKey): StepStatus => {
    if (cursor < 0) return "pending";
    const index = STEPS.findIndex((s) => s.key === step);
    if (index < cursor) return "completed";
    if (index === cursor) return "active";
    return "pending";
  };

  const done = cursor >= STEPS.length;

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
          {cursor < 0 ? (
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
        {cursor < 0
          ? "Walkthrough not started."
          : done
            ? "Walkthrough finished."
            : `Step ${cursor + 1} of ${STEPS.length}: ${STEPS[cursor]?.label ?? ""}.`}
      </p>

      <div className="observer-dryrun">
        Dry run. Nothing is signed, nothing moves, no funds are at risk — this is the shape of the
        flow, with your amounts in it.
      </div>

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
