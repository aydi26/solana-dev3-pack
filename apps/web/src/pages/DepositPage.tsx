/**
 * The one screen.
 *
 * Form on the left, the observer-versus-reality diff on the right, both on
 * screen at once. The diff is the pitch, so it is never a step the user has to
 * navigate to — it reacts to the amount as it is typed.
 *
 * Steps 1–3 of the build order need no wallet and no funds: the preflight
 * check, the fee breakdown and the diff all work on a cold load.
 *
 * Two pieces of state are lifted to here rather than owned by the widget, for
 * the same reason: the diff on the right has to show the same numbers and the
 * same step as the form on the left. The run itself lives in the widget — this
 * component only passes its progress across.
 */

import { useState } from "react";
import BridgeWidget from "../components/BridgeWidget.js";
import ObserverView from "../components/ObserverView.js";
import type { FeeBreakdown } from "../lib/fees.js";
import type { LiveFlow } from "../lib/pipeline.js";

export default function DepositPage() {
  const [breakdown, setBreakdown] = useState<FeeBreakdown | null>(null);
  const [live, setLive] = useState<LiveFlow | null>(null);

  return (
    <div className="deposit-stage">
      <BridgeWidget onBreakdownChange={setBreakdown} onFlowChange={setLive} />
      <ObserverView breakdown={breakdown} live={live} />
    </div>
  );
}
