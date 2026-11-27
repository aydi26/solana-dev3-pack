/**
 * The one screen.
 *
 * Form on the left, the observer-versus-reality diff on the right, both on
 * screen at once. The diff is the pitch, so it is never a step the user has to
 * navigate to — it reacts to the amount as it is typed.
 *
 * Steps 1–3 of the build order need no wallet and no funds: the preflight
 * check, the fee breakdown and the diff all work on a cold load.
 */

import { useState } from "react";
import BridgeWidget from "./BridgeWidget.js";
import ObserverView from "./ObserverView.js";
import type { FeeBreakdown } from "../lib/fees.js";

export default function DepositPage() {
  const [breakdown, setBreakdown] = useState<FeeBreakdown | null>(null);

  return (
    <div className="deposit-stage">
      <BridgeWidget onBreakdownChange={setBreakdown} />
      <ObserverView breakdown={breakdown} />
    </div>
  );
}
