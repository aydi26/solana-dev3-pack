/**
 * Devnet faucet.
 *
 * The animated droplet, the spinner, the `+N USDC` success state and the
 * three-second reset are the ported design. What changed is where the tokens
 * come from: instead of calling a mint function on a contract, this POSTs to
 * our own orchestrator, which sends SOL and USDC out of a shared devnet
 * treasury.
 *
 * ```
 * POST {VITE_LETHE_ORCHESTRATOR_URL}/v1/faucet
 *   body  { "address": "<solana pubkey base58>" }
 *   200   { "sol": "0.1", "usdc": "25",
 *           "solSignature": "...", "usdcSignature": "...", "remaining": "475" }
 *   429   { "error": "rate_limited", "retryAfterSeconds": 3600 }
 *   503   { "error": "treasury_empty" }
 * ```
 *
 * The treasury is a shared pot, so `remaining` is rendered next to the button.
 * People should be able to watch it drain and take only what they need.
 *
 * Transaction signatures are returned by the endpoint but deliberately not
 * logged — a signature is a permanent public handle on the wallet that received
 * the funds, and the console is not the place to leave one lying around.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { motion, useAnimation } from "motion/react";
import { useWallet } from "@solana/wallet-adapter-react";
import { formatRetryAfter, requestFaucet, type FaucetSuccess } from "../lib/orchestrator.js";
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
    <div
      className="droplet-icon"
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >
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
  | { kind: "treasury_empty" }
  | { kind: "error"; message: string };

export default function FaucetButton() {
  const { publicKey, connected } = useWallet();
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  /** Last known treasury balance, kept after the success state resets. */
  const [remaining, setRemaining] = useState<string | null>(null);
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

    const result = await requestFaucet(publicKey.toBase58());

    switch (result.kind) {
      case "ok":
        setRemaining(result.data.remaining);
        setStatus({ kind: "granted", data: result.data });
        resetTimer.current = setTimeout(() => setStatus({ kind: "idle" }), 3000);
        break;
      case "rate_limited":
        setStatus({ kind: "rate_limited", retryAfterSeconds: result.retryAfterSeconds });
        break;
      case "treasury_empty":
        setRemaining("0");
        setStatus({ kind: "treasury_empty" });
        break;
      case "error":
        setStatus({ kind: "error", message: result.message });
        break;
    }
  }, [publicKey]);

  if (!connected || !publicKey) return null;

  const loading = status.kind === "pending";
  const success = status.kind === "granted";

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
        {status.kind === "rate_limited" ? (
          <span className="faucet-note-warn">
            Already funded. Try again in {formatRetryAfter(status.retryAfterSeconds)}.
          </span>
        ) : status.kind === "treasury_empty" ? (
          <span className="faucet-note-warn">
            Shared treasury is empty — ask us to top it up.
          </span>
        ) : status.kind === "error" ? (
          <span className="faucet-note-warn">{status.message}</span>
        ) : remaining !== null ? (
          <>
            treasury <strong>{remaining}</strong> USDC
          </>
        ) : (
          "shared devnet pot"
        )}
      </span>
    </div>
  );
}
