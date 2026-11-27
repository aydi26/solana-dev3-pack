/**
 * Which cluster is active, on every screen.
 *
 * MagicBlock exposes `devnet` and `devnet-private` behind the same API. A
 * `visibility: "private"` transfer sent to the public one **succeeds and is
 * fully visible** — nothing errors, you simply have no privacy and no signal
 * that you lack it. That is the most dangerous class of bug in a privacy
 * product, so the active cluster is never hidden behind a menu.
 *
 * See docs/02-privacy-model.md §4.
 */

import { ACTIVE_CLUSTER, IS_PRIVATE_CLUSTER } from "../lib/network.js";
import { ShieldIcon } from "./Logos.js";
import "./ClusterBadge.css";

export default function ClusterBadge() {
  return (
    <div
      className={`cluster-badge ${IS_PRIVATE_CLUSTER ? "private" : "public"}`}
      title={
        IS_PRIVATE_CLUSTER
          ? "Confidential execution: the hop runs inside an Intel TDX enclave."
          : "This build is on a PUBLIC cluster. The hop between your wallets would be visible."
      }
    >
      <ShieldIcon size={13} />
      <span className="cluster-badge-text">{ACTIVE_CLUSTER}</span>
      {!IS_PRIVATE_CLUSTER && <span className="cluster-badge-warn">no confidentiality</span>}
    </div>
  );
}
