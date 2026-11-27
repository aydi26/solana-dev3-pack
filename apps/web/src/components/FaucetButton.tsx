/**
 * Devnet faucet.
 *
 * The animated droplet, the spinner, the `+N USDC` success state and the
 * three-second reset are the ported design. What changed is where the tokens
 * come from: instead of calling a mint function on a contract, this POSTs to
 * our own orchestrator, which sends SOL and USDC out of a shared devnet
 * treasury.
 *
 * The wire contract lives in `../lib/orchestrator.ts`; this file renders it.
 *
 * The treasury is a shared pot, so `remaining` is rendered next to the button.
 * People should be able to watch it drain and take only what they need. The
 * number comes from the response — including on a refusal, where it is often
 * *not* zero, because the faucet also gives up when it runs out of SOL to pay
 * fees with and hundreds of USDC can be sitting there unspendable.
 *
 * ## The SOL leg usually does not run, and that is not a failure
 *
 * Two of the three SOL outcomes deliver no SOL: the wallet already had enough,
 * or devnet refused the airdrop (the public RPC always does). Both are fine —
 * the USDC is what the claim is for — but silence would read as a bug, so
 * `solNote` is shown and left on screen after the success state resets. It is
 * the only place a user finds out which of the two happened.
 *
 * Transaction signatures are returned by the endpoint but deliberately not
 * logged — a signature is a permanent public handle on the wallet that received
 * the funds, and the console is not the place to leave one lying around.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { motion, useAnimation } from "motion/react";
import { useWallet } from "@solana/wallet-adapter-react";
import {
  formatRetryAfter,
  requestFaucet,
  type FaucetEmptyReason,
  type FaucetSuccess,
} from "../lib/orchestrator.js";
import "./FaucetButton.css";

const DropletIcon = ({ size = 16 }: { size?: number }) => {
  const controls = useAnimation();

  const handleMouseEnter = useCallback(() => {
    void controls.start("animate");
  }, [controls]);

  const handleMouseLeave = useCallback(() => {
    void controls.start("normal");
  }, [controls]);

  return (
    <div className="droplet-icon" onMouseEnter={handleMouseEnter} onMouseLeave={handleMouseLeave}>
      <svg
        fill="none"
        height={size}
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        viewBox="0 0 24 24"
        width={size}
        xmlns="http://www.w3.org/2000/svg"
      >
        <motion.path
          animate={controls}
          d="M12 22a7 7 0 0 0 7-7c0-2-1-3.9-3-5.5s-3.5-4-4-6.5c-.5 2.5-2 4.9-4 6.5C6 11.1 5 13 5 15a7 7 0 0 0 7 7z"
          transition={{ duration: 0.6, delay: 0.2 }}
          variants={{
            normal: { pathLength: 1, opacity: 1, pathOffset: 0 },
            animate: { pathLength: [0, 1], opacity: [0, 1], pathOffset: [1, 0] },
          }}
        />
      </svg>
    </div>
  );
};

const CheckIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
    <path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z" />
  </svg>
);

type Status =
  | { kind: "idle" }
  | { kind: "pending" }
  | { kind: "granted"; data: FaucetSuccess }
  | { kind: "rate_limited"; retryAfterSeconds: number }
  /** The pot ran out. `reason` says which balance, when the endpoint said. */
  | { kind: "treasury_empty"; reason: FaucetEmptyReason | null }
  /** No treasury key on this deployment — an operator problem, not a dry pot. */
  | { kind: "treasury_unconfigured" }
  /** Not a devnet build. The faucet does not exist here at all. */
  | { kind: "faucet_disabled" }
  /** The transfer was attempted and did not land. Retrying costs nothing. */
  | { kind: "transfer_failed" }
  | { kind: "invalid_address" }
  | { kind: "error"; message: string };

/**
 * The one line under the button, per state.
 *
 * Each 503 gets its own sentence because each needs a different reaction: top
 * the pot up, fix the deployment, go somewhere else, or just press the button
 * again. "Shared treasury is empty" for all four is wrong three times out of
 * four and sends people to ask the wrong person.
 */
function noteFor(status: Status): string | null {
  switch (status.kind) {
    case "rate_limited":
      return `Already funded. Try again in ${formatRetryAfter(status.retryAfterSeconds)}.`;
    case "treasury_empty":
      return status.reason === "sol"
        ? "Shared treasury is out of SOL for fees — ask us to top it up."
        : status.reason === "usdc"
          ? "Shared treasury is out of USDC — ask us to top it up."
          : "Shared treasury is empty — ask us to top it up.";
    case "treasury_unconfigured":
      return "Faucet has no treasury configured on this deployment.";
    case "faucet_disabled":
      return "Faucet is devnet-only and this deployment is not on devnet.";
    case "transfer_failed":
      return "The transfer did not land. Nothing was spent — try again.";
    case "invalid_address":
      return "The faucet did not accept this wallet address.";
    case "error":
      return status.message;
    default:
      return null;
  }
}

export default function FaucetButton() {
  const { publicKey, connected } = useWallet();
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  /** Last known treasury balance, kept after the success state resets. */
  const [remaining, setRemaining] = useState<string | null>(null);
  /** Why the SOL leg did not run. Outlives the success state on purpose. */
  const [solNote, setSolNote] = useState<string | null>(null);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (resetTimer.current) clearTimeout(resetTimer.current);
    },
    [],
  );

  const handleClick = useCallback(async () => {
    if (!publicKey) return;
    if (resetTimer.current) clearTimeout(resetTimer.current);
    setStatus({ kind: "pending" });
    setSolNote(null);

    const result = await requestFaucet(publicKey.toBase58());

    switch (result.kind) {
      case "ok":
        setRemaining(result.data.remaining);
        setSolNote(result.data.solNote ?? null);
        setStatus({ kind: "granted", data: result.data });
        resetTimer.current = setTimeout(() => setStatus({ kind: "idle" }), 3000);
        break;
      case "rate_limited":
        setStatus({ kind: "rate_limited", retryAfterSeconds: result.retryAfterSeconds });
        break;
      case "treasury_empty":
        // Not necessarily zero: an out-of-SOL refusal leaves the USDC behind.
        if (result.remaining !== null) setRemaining(result.remaining);
        setStatus({ kind: "treasury_empty", reason: result.reason });
        break;
      case "treasury_unconfigured":
      case "faucet_disabled":
      case "transfer_failed":
      case "invalid_address":
        setStatus({ kind: result.kind });
        break;
      case "error":
        setStatus({ kind: "error", message: result.message });
        break;
    }
  }, [publicKey]);

  if (!connected || !publicKey) return null;

  const loading = status.kind === "pending";
  const success = status.kind === "granted";
  const warning = noteFor(status);

  return (
    <div className="faucet-group">
      <button
        className={`faucet-btn ${success ? "success" : ""} ${loading ? "loading" : ""}`}
        onClick={() => void handleClick()}
        disabled={loading}
        title="Devnet SOL and USDC from the shared Lethe treasury"
      >
        {loading ? (
          <>
            <div className="faucet-spinner" />
            Funding...
          </>
        ) : success ? (
          <>
            <CheckIcon />+{status.data.usdc} USDC
          </>
        ) : (
          <>
            <DropletIcon size={16} />
            Faucet
          </>
        )}
      </button>

      <span className="faucet-note">
        {warning !== null ? (
          <span className="faucet-note-warn">{warning}</span>
        ) : remaining !== null ? (
          <>
            treasury <strong>{remaining}</strong> USDC
          </>
        ) : (
          "shared devnet pot"
        )}
      </span>

      {solNote !== null && (
        <span className="faucet-note faucet-note-sol" title={solNote}>
          SOL: {solNote}
        </span>
      )}
    </div>
  );
}
