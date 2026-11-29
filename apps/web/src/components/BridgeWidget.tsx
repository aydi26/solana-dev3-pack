/**
 * The deposit form, and the only place a transfer starts.
 *
 * Ported structure and class names from the reference design, with the EVM
 * contract calls replaced by the Lethe packages:
 *
 *   `tryPreflightRecipient`  @lethe/hyperliquid   — the gate before any burn
 *   `quoteFees`              @lethe/cctp          — live Circle fee quote
 *   `buildBridgePlan`        @lethe/cctp          — the validated burn plan
 *   `usdcToBaseUnits`        @lethe/config        — parsing, never a float
 *   `useFlowRun`             ./hooks              — steps 1–3, then polling
 *
 * Four things about this component are load-bearing and should survive any
 * redesign:
 *
 *   1. The destination field is checked against Hyperliquid on blur, and a
 *      refusal is rendered as a refusal. CCTP deposits to a HyperCore account
 *      that does not exist fail silently — the money is burned and credited
 *      nowhere. The UI must visibly stop that, not warn about it.
 *   2. The headline number is the *credited* amount. Never the gross. A user
 *      who is shown 10 and receives 8.78 stops trusting the product.
 *   3. Amounts are `bigint` base units from the input parser to the renderer.
 *   4. The notice about what this screen does and who holds what is the FIRST
 *      thing in the widget. It used to appear only once everything else had
 *      passed, so the reward for connecting a wallet, typing an address and
 *      reading a correct fee breakdown was being told what the product really
 *      is. Honesty that arrives after thirty seconds of work reads as a bait
 *      and switch; the same sentence at the top reads as candour. Do not move
 *      it back down.
 *
 * The burn plan stays between the fee breakdown and the deposit button on
 * purpose. `mintRecipient` and `destinationCaller` decide whether the funds
 * arrive or are permanently stuck (CONTEXT.md rule 3), so the one click that
 * commits real USDC sits behind a panel that shows them.
 */

import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { buildBridgePlan, type BridgePlan } from "@lethe/cctp";
import { HYPERCORE_DEX, MIN_FLOW_AMOUNT, baseUnitsToUsdc, usdcToBaseUnits } from "@lethe/config";
import { quoteAgeSeconds, useFeeQuote } from "../hooks/useFeeQuote.js";
import { useFlowRun, type FlowRun } from "../hooks/useFlowRun.js";
import { usePreflight } from "../hooks/usePreflight.js";
import { buildFeeBreakdown, buildFillerBreakdown, type FeeBreakdown } from "../lib/fees.js";
import { validateAmount } from "../lib/fees.js";
import { MAX_AMOUNT, NETWORK } from "../lib/network.js";
import { chainPinnedSigner } from "../wallet/chainSigner.js";
import type { FlowSigner } from "../lib/orchestrator.js";
import { stepsFor, type LiveFlow } from "../lib/pipeline.js";
import { FILLER_DIRECT, FILLER_FEE, SETTLEMENT } from "../lib/settlement.js";
import { ArrowDownIcon, HyperliquidLogo, SolanaLogo, UsdcLogo, WalletIcon } from "./Logos.js";
import "./BridgeWidget.css";

/** The filler route has no Circle quote, no burn plan and one signature. */
const FILLER = SETTLEMENT === "filler";
const STEPS = stepsFor(SETTLEMENT, FILLER_DIRECT);

/**
 * The slider is deferred.
 *
 * It is the app's only remaining importer of `motion` once the menu is split
 * out — 131 kB for one control, and a control that is already secondary to the
 * text field above it. Everything that makes this screen worth looking at (the
 * live Circle quote, PREFLIGHT, the fee breakdown) renders without it, so it
 * must not be in front of them in the download queue. Its row keeps its height
 * while the chunk is in flight, so nothing below it moves when it arrives.
 */
const ElasticSlider = lazy(() => import("./ElasticSlider.jsx"));

/** Only digits and at most six decimals. USDC has six. */
const AMOUNT_PATTERN = /^[0-9]*\.?[0-9]{0,6}$/;

function parseAmount(raw: string): bigint {
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed === ".") return 0n;
  try {
    return usdcToBaseUnits(trimmed);
  } catch {
    return 0n;
  }
}

function shortenHex(value: string): string {
  return value.length <= 14 ? value : `${value.slice(0, 8)}…${value.slice(-6)}`;
}

export default function BridgeWidget({
  onBreakdownChange,
  onFlowChange,
}: {
  /** Lifted so the observer-versus-reality panel can render the same numbers. */
  onBreakdownChange?: (breakdown: FeeBreakdown | null) => void;
  /** Lifted so the same panel can light up the step the transfer is really on. */
  onFlowChange?: (live: LiveFlow | null) => void;
}) {
  const { connected, publicKey, signTransaction, signAllTransactions, wallet } = useWallet();
  const { state: quoteState, refresh: refreshQuote } = useFeeQuote();
  const {
    state: preflight,
    check: runPreflight,
    reset: resetPreflight,
    cancel: cancelPreflight,
  } = usePreflight();
  const { run, start: startRun, reset: resetRun } = useFlowRun();

  const [amountInput, setAmountInput] = useState("");
  const [destination, setDestination] = useState("");
  const [showRecipient, setShowRecipient] = useState(true);
  const [showPlan, setShowPlan] = useState(false);

  const amount = parseAmount(amountInput);
  const amountProblem = validateAmount(amount, NETWORK, MAX_AMOUNT, SETTLEMENT);

  // Whole-USDC bounds for the slider. Integer division on bigints, so no float
  // ever touches an amount.
  const minWhole = Number(MIN_FLOW_AMOUNT / 1_000_000n);
  const maxWhole = Number(MAX_AMOUNT / 1_000_000n);
  const wholeAmount = amount > 0n ? Number(amount / 1_000_000n) : minWhole;

  const recipientIsNew = preflight.status === "passed" ? preflight.proof.recipientIsNew : false;

  // The last quote that landed, whether or not the most recent attempt did. A
  // rate that is a few seconds old beats an empty panel, so a failed refresh
  // degrades the breakdown to "stale, here is a refresh button" rather than
  // blanking it. `quoteIsStale` drives that affordance.
  const quote = quoteState.quote;
  const quoteIsStale = quote !== null && quoteState.error !== null;
  const quoteNeverLanded = quote === null;
  // Recomputed per render rather than on a timer. It only needs to be honest
  // when the stale banner is on screen, and a ticking clock next to a failure
  // is noise.
  const quoteAge = quoteAgeSeconds(quoteState);

  // --- Fee breakdown ------------------------------------------------------
  const breakdownResult = useMemo(():
    { ok: true; value: FeeBreakdown } | { ok: false; reason: string | null } => {
    if (amount <= 0n) return { ok: false, reason: null };
    if (amountProblem) return { ok: false, reason: amountProblem };
    if (FILLER) {
      try {
        return { ok: true, value: buildFillerBreakdown({ gross: amount, fillerFee: FILLER_FEE }) };
      } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : String(error) };
      }
    }
    if (quote === null) return { ok: false, reason: null };
    try {
      return {
        ok: true,
        value: buildFeeBreakdown({ gross: amount, quote, recipientIsNew }),
      };
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : String(error) };
    }
  }, [quote, amount, amountProblem, recipientIsNew]);

  const breakdown = breakdownResult.ok ? breakdownResult.value : null;

  useEffect(() => {
    onBreakdownChange?.(breakdown);
  }, [breakdown, onBreakdownChange]);

  // --- The burn plan ------------------------------------------------------
  // Built with the same function the CLI uses, so the UI inherits every
  // invariant: preflight proof required, EVM address required, amount sanity,
  // and "something must actually arrive".
  const plan = useMemo(():
    { ok: true; value: BridgePlan } | { ok: false; reason: string } | null => {
    if (FILLER) return null;
    if (!breakdown || preflight.status !== "passed" || !publicKey) return null;
    if (quote === null) return null;
    try {
      return {
        ok: true,
        value: buildBridgePlan({
          network: NETWORK,
          amount: breakdown.bridgeAmount,
          // The real burn is signed by the fresh wallet the orchestrator issues
          // at INTENT. The connected key stands in here only so the plan's
          // safety-critical fields can be shown before anyone commits.
          owner: publicKey,
          hyperCoreRecipient: preflight.address,
          destinationDex: HYPERCORE_DEX.PERPS,
          feeQuote: quote,
          preflight: preflight.proof,
          recipientIsNew,
        }),
      };
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : String(error) };
    }
  }, [breakdown, preflight, publicKey, quote, recipientIsNew]);

  const handleAmountChange = useCallback((raw: string) => {
    if (AMOUNT_PATTERN.test(raw)) setAmountInput(raw);
  }, []);

  const handleDestinationChange = useCallback(
    (raw: string) => {
      setDestination(raw);
      resetPreflight();
      setShowPlan(false);
    },
    [resetPreflight],
  );

  const readyToSend =
    breakdown !== null &&
    preflight.status === "passed" &&
    connected &&
    (FILLER || plan?.ok === true);

  // --- The run ------------------------------------------------------------
  // The diff on the right renders the same steps, so its highlight comes from
  // the same object rather than from a second poll of the same endpoint.
  useEffect(() => {
    onFlowChange?.(run.live);
  }, [run.live, onFlowChange]);

  /**
   * The adapter slice `startFlow` needs, or `null` when no wallet can sign.
   *
   * Both methods are optional on the adapter and `signAllTransactions` is
   * genuinely missing from some wallets — that is the whole reason `startFlow`
   * has a two-popup fallback, so they are forwarded exactly as they arrive
   * instead of being asserted into existence.
   */
  const signer = useMemo((): FlowSigner | null => {
    if (!publicKey) return null;
    // Name the chain to the wallet: see wallet/chainSigner.ts for the failure
    // this prevents (Phantom, -32603, after the user approved).
    const pinned = chainPinnedSigner(wallet?.adapter, publicKey, NETWORK);
    const sign = pinned ?? signTransaction;
    return {
      publicKey,
      ...(sign ? { signTransaction: sign } : {}),
      ...(signAllTransactions ? { signAllTransactions } : {}),
    };
  }, [publicKey, signTransaction, signAllTransactions, wallet]);

  const handleDeposit = useCallback(() => {
    if (!signer || !breakdown || preflight.status !== "passed") return;
    void startRun({
      // `bridgeAmount`, not `gross`. The orchestrator's `amount` is what it
      // withdraws at step 4 and burns at step 5; `planStepAmounts` adds the
      // three gasless relay charges back on top to size the DEPOSIT. Sending
      // the gross here would make the user's wallet pay the relay fees twice —
      // once in the amount they typed and once in the deposit built from it.
      amount: breakdown.bridgeAmount,
      // Plaintext, which the privacy model already states (docs/02-privacy-model.md
      // §2): the orchestrator is told the destination. ECIES to the key at
      // GET /v1/health is the follow-up, and until it ships nothing here may
      // imply the destination is hidden from us.
      destination: preflight.address,
      network: NETWORK,
      wallet: signer,
      // Exact on the filler route (amount minus a flat fee), so the page's
      // figure can be held against the intent's. The CCTP figure is an
      // estimate with a different rounding, and is not compared.
      ...(FILLER ? { expectedCredited: breakdown.credited } : {}),
    });
  }, [signer, breakdown, preflight, startRun]);

  /** The step the run is on, for the button label. */
  const runningStep =
    run.live && run.phase === "running"
      ? STEPS.find((step) => step.key === run.live?.step)
      : undefined;

  // --- Action button ------------------------------------------------------
  // Every branch that waits on a third party is reachable from here with one
  // click: a failed quote retries, a stalled check cancels. There is no state
  // in this machine whose only exit is a page reload.
  const button = (() => {
    // A started run outranks every form state below: the amount and the
    // destination are committed to a flow the orchestrator is already driving,
    // and re-reading the form would offer a second transfer on top of it.
    if (run.phase === "signing")
      return {
        text: run.signedSeparately ? "Approve both prompts…" : "Waiting for your wallet…",
        disabled: true,
        variant: "secondary",
      };
    if (run.phase === "running")
      return {
        text: runningStep ? `Running — step ${runningStep.index} ${runningStep.label}` : "Running…",
        disabled: true,
        variant: "secondary",
      };
    if (run.phase === "done")
      return {
        text: "Credited · start another transfer",
        disabled: false,
        variant: "secondary",
        onClick: () => {
          resetRun();
          setAmountInput("");
          setShowPlan(false);
        },
      };
    if (run.phase === "failed")
      return run.retryable
        ? {
            // Safe only because nothing was submitted — `useFlowRun` works that
            // out, and a retry here means a *new* intent.
            text: "Nothing moved — try again",
            disabled: false,
            variant: "primary",
            onClick: handleDeposit,
          }
        : { text: "Stopped — read the message above", disabled: true, variant: "secondary" };

    if (amount <= 0n) return { text: "Enter an amount", disabled: true, variant: "secondary" };
    if (amountProblem) return { text: amountProblem, disabled: true, variant: "secondary" };
    if (!FILLER && quoteNeverLanded && quoteState.loading)
      return { text: "Quoting fees…", disabled: true, variant: "secondary" };
    if (!FILLER && quoteNeverLanded)
      return {
        text: "Fee quote failed — retry",
        disabled: false,
        variant: "secondary",
        onClick: () => void refreshQuote(),
      };
    if (destination.trim() === "")
      return { text: "Enter a HyperCore address", disabled: true, variant: "secondary" };
    if (preflight.status === "checking")
      return {
        text: "Checking the destination… cancel",
        disabled: false,
        variant: "secondary",
        onClick: cancelPreflight,
      };
    if (preflight.status === "unavailable")
      return {
        text: "Destination check failed — retry",
        disabled: false,
        variant: "secondary",
        onClick: () => void runPreflight(destination),
      };
    if (preflight.status === "malformed" || preflight.status === "refused")
      return { text: "Destination refused", disabled: true, variant: "secondary" };
    if (preflight.status === "idle")
      return {
        text: "Check the destination",
        disabled: false,
        variant: "secondary",
        onClick: () => void runPreflight(destination),
      };
    if (!breakdown)
      return {
        text: breakdownResult.ok
          ? "Enter an amount"
          : (breakdownResult.reason ?? "Enter an amount"),
        disabled: true,
        variant: "secondary",
      };
    if (plan && !plan.ok) return { text: "Plan refused", disabled: true, variant: "secondary" };
    if (!connected)
      return { text: "Connect a wallet to continue", disabled: true, variant: "secondary" };
    if (!signer) return { text: "This wallet cannot sign", disabled: true, variant: "secondary" };
    // The burn plan is the confirm step. `mintRecipient` and
    // `destinationCaller` decide between "credited" and "permanently stuck"
    // (CONTEXT.md rule 3), so the click that spends real USDC is behind them.
    if (!FILLER && !showPlan)
      return {
        text: "Review the burn plan",
        disabled: false,
        variant: "primary",
        onClick: () => setShowPlan(true),
      };
    return {
      text: FILLER
        ? `Send ${baseUnitsToUsdc(breakdown.gross)} USDC privately`
        : `Deposit ${baseUnitsToUsdc(breakdown.gross)} USDC`,
      disabled: false,
      variant: "primary",
      onClick: handleDeposit,
    };
  })();

  return (
    <div className="bridge-widget">
      <div className="bridge-header">
        <div className="bridge-header-left">
          <span className="bridge-title">Deposit</span>
        </div>
        <span className="bridge-route-path-tag">{NETWORK.toUpperCase()}</span>
      </div>

      <div className="bridge-body">
        {/* WHAT THIS SCREEN DOES — first, not last. See the module doc, point 4. */}
        <div className="bridge-honesty" role="note">
          <strong className="bridge-honesty-title">
            {FILLER
              ? "One signature from you. Solana in, Hyperliquid out."
              : "One signature from you. Two transactions on chain."}
          </strong>
          {FILLER && FILLER_DIRECT ? (
            <span className="bridge-honesty-body">
              It asks Hyperliquid testnet whether your destination exists, then asks your wallet
              once for a MagicBlock private transfer to the filler. Your transaction pays
              MagicBlock&apos;s vault and does not name the filler; MagicBlock&apos;s validator pays
              the filler in a transaction that does not name you, and the filler pays your
              Hyperliquid account out of its own balance. Three transactions in all, one of them
              yours. The orchestrator and the filler know both ends; amounts and timing are public.
              Devnet and Hyperliquid testnet only.
              {readyToSend && (
                <span className="bridge-honesty-ready"> Everything below checks out.</span>
              )}
            </span>
          ) : FILLER ? (
            <span className="bridge-honesty-body">
              It asks Hyperliquid testnet whether your destination exists, then asks your wallet
              once for a MagicBlock private transfer to a fresh wallet the orchestrator issues. Your
              transaction pays MagicBlock&apos;s vault and does not name the fresh wallet;
              MagicBlock&apos;s validator delivers to it in a transaction that does not name you.
              The fresh wallet repays a filler on Solana, and the filler pays your Hyperliquid
              account out of its own balance. The orchestrator and the filler know both ends;
              amounts and timing are public. Devnet and Hyperliquid testnet only.
              {readyToSend && (
                <span className="bridge-honesty-ready"> Everything below checks out.</span>
              )}
            </span>
          ) : (
            <span className="bridge-honesty-body">
              It quotes Circle live, asks Hyperliquid whether your destination exists, builds the
              exact burn plan, then asks your wallet once — that approval covers step 1 and step 3,
              which stay separate transactions because merging them would publish the link this
              product exists to remove. The orchestrator takes it from there; it is told your
              destination and it holds the fresh wallet&apos;s key. Every step is written and{" "}
              <strong>none of them has run on a live network before</strong> — no deposit on the
              private cluster, no CCTP burn landed, no transfer accepted by Hyperliquid. If it
              stops, it stops with your USDC in the fresh wallet, which only the orchestrator can
              move, and this screen says where and what to do.
              {readyToSend && (
                <span className="bridge-honesty-ready"> Everything below checks out.</span>
              )}
            </span>
          )}
        </div>

        {/* FROM */}
        <div className="bridge-card">
          <div className="bridge-card-content">
            <div className="bridge-card-label">From</div>
            <div className="bridge-card-header">
              <div className="bridge-badge">
                <div className="bridge-badge-token">
                  <UsdcLogo size={40} />
                </div>
                <div className="bridge-badge-chain">
                  <SolanaLogo size={18} />
                </div>
              </div>
              <div className="bridge-card-text">
                <span className="bridge-card-title">USDC</span>
                <span className="bridge-card-subtitle">
                  Solana {NETWORK === "devnet" ? "devnet" : "mainnet"}
                </span>
              </div>
            </div>
          </div>
        </div>

        <div className="bridge-swap-wrapper">
          <div className="bridge-swap-pill">
            <ArrowDownIcon />
          </div>
        </div>

        {/* TO */}
        <div className="bridge-card bridge-card-dest">
          <div className="bridge-card-content">
            <div className="bridge-card-label">To</div>
            <div className="bridge-card-header">
              <div className="bridge-badge">
                <div className="bridge-badge-token">
                  <UsdcLogo size={40} />
                </div>
                <div className="bridge-badge-chain">
                  <HyperliquidLogo size={18} />
                </div>
              </div>
              <div className="bridge-card-text">
                <span className="bridge-card-title">USDC</span>
                <span className="bridge-card-subtitle">Hyperliquid · HyperCore perps</span>
              </div>
            </div>
          </div>
        </div>

        {/* AMOUNT */}
        <div className="bridge-send-card">
          <div className="bridge-send-header">
            <span className="bridge-send-label">Send</span>
            <span style={{ fontSize: 12, color: "#636366" }}>
              {baseUnitsToUsdc(MIN_FLOW_AMOUNT)}–{baseUnitsToUsdc(MAX_AMOUNT)} USDC
            </span>
          </div>
          <div className="bridge-send-body">
            <div className="bridge-badge small">
              <div className="bridge-badge-token">
                <UsdcLogo size={32} />
              </div>
              <div className="bridge-badge-chain">
                <SolanaLogo size={14} />
              </div>
            </div>
            <div className="bridge-send-input-area">
              <input
                type="text"
                inputMode="decimal"
                className="bridge-send-input"
                value={amountInput}
                onChange={(event) => handleAmountChange(event.target.value)}
                placeholder="0"
                aria-label="Amount in USDC"
              />
              <div className="bridge-send-helper">
                <span className="bridge-send-usd">
                  {amount > 0n ? `${baseUnitsToUsdc(amount)} USDC in` : "0.00 USDC in"}
                </span>
                <span className="bridge-send-balance">
                  <button
                    className="bridge-send-max"
                    onClick={() => setAmountInput(baseUnitsToUsdc(MIN_FLOW_AMOUNT))}
                  >
                    MIN
                  </button>
                  <button
                    className="bridge-send-max"
                    onClick={() => setAmountInput(baseUnitsToUsdc(MAX_AMOUNT))}
                  >
                    MAX
                  </button>
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Whole-USDC slider. Coarse by design: amounts that many people share
            are harder to correlate than a precise one. Typing an exact figure
            is still allowed, it is just not the path of least resistance. */}
        <div className="bridge-gas-slider">
          <Suspense fallback={null}>
            <ElasticSlider
              defaultValue={wholeAmount}
              startingValue={minWhole}
              maxValue={maxWhole}
              isStepped
              stepSize={1}
              label="Amount in whole USDC"
              leftIcon={
                <span className="bridge-slider-edge" aria-hidden="true">
                  {minWhole}
                </span>
              }
              rightIcon={
                <span className="bridge-slider-edge" aria-hidden="true">
                  {maxWhole}
                </span>
              }
              onChange={(whole: number) => setAmountInput(String(whole))}
            />
          </Suspense>
        </div>

        {/* DESTINATION + PREFLIGHT */}
        <div className={`bridge-recipient-area ${showRecipient ? "open" : ""}`}>
          <div className="bridge-recipient-card">
            <div className="bridge-recipient-header">
              <WalletIcon />
              <span className="bridge-recipient-title">Your Hyperliquid account</span>
            </div>
            <input
              type="text"
              className="bridge-recipient-input"
              value={destination}
              onChange={(event) => handleDestinationChange(event.target.value)}
              onBlur={() => void runPreflight(destination)}
              placeholder="0x… the HyperCore address you trade from"
              spellCheck={false}
              aria-label="HyperCore destination address"
            />

            {preflight.status === "checking" && (
              <div className="preflight preflight-checking" role="status">
                <span className="step-spinner small" aria-hidden="true" />
                <span>Asking Hyperliquid whether this account exists…</span>
                <button type="button" className="preflight-action" onClick={cancelPreflight}>
                  Cancel
                </button>
              </div>
            )}

            {/* Not a verdict on the address — the network, not Hyperliquid, is
                what failed. Rendered in a different key from a refusal on
                purpose, with the retry attached. */}
            {preflight.status === "unavailable" && (
              <div className="preflight preflight-unknown" role="status">
                <strong>Could not reach Hyperliquid.</strong>
                <span className="preflight-reason">{preflight.reason}</span>
                <span className="preflight-reason">
                  This says nothing about your address — it has not been checked yet, and nothing
                  can proceed until it has.
                </span>
                <button
                  type="button"
                  className="preflight-action"
                  onClick={() => void runPreflight(destination)}
                >
                  Check again
                </button>
              </div>
            )}

            {preflight.status === "malformed" && (
              <div className="preflight preflight-bad" role="alert">
                <strong>Not an address.</strong> {preflight.reason}
              </div>
            )}

            {preflight.status === "refused" && (
              <div className="preflight preflight-bad" role="alert">
                <strong>
                  {FILLER
                    ? "Refused — Hyperliquid does not know this account."
                    : "Refused — this would eat your funds."}
                </strong>
                <span className="preflight-reason">{preflight.reason}</span>
              </div>
            )}

            {preflight.status === "passed" && (
              <div className="preflight preflight-good" role="status">
                <strong>Exists on Hyperliquid {preflight.proof.checkedAgainst}.</strong>
                <span className="preflight-reason">
                  Checked at {new Date(preflight.proof.checkedAt).toLocaleTimeString()}
                  {preflight.proof.recipientIsNew
                    ? " · this account has never transacted, so Hyperliquid will take its one-time 1 USDC activation fee"
                    : " · no activation fee"}
                </span>
              </div>
            )}

            {preflight.status === "idle" && destination.trim() !== "" && (
              <div className="preflight preflight-idle">
                Not checked yet. Leave the field to run the check.
              </div>
            )}
          </div>
        </div>

        {/* HEADLINE + FEES */}
        {breakdown && (
          <div className="bridge-route-card">
            <div className="bridge-route-receive">
              <div className="bridge-route-receive-left">
                <div className="bridge-badge small">
                  <div className="bridge-badge-token">
                    <UsdcLogo size={32} />
                  </div>
                  <div className="bridge-badge-chain">
                    <HyperliquidLogo size={14} />
                  </div>
                </div>
                <div className="bridge-route-receive-info">
                  <span className="bridge-route-receive-amount">
                    {baseUnitsToUsdc(breakdown.credited)} USDC
                  </span>
                  <span className="bridge-route-receive-chain">
                    credited to your trading account
                  </span>
                </div>
              </div>
            </div>

            <div className="bridge-route-divider" />

            <div className="bridge-info">
              <div className="bridge-info-row">
                <span className="bridge-info-label">You send</span>
                <span className="bridge-info-value">{baseUnitsToUsdc(breakdown.gross)}</span>
              </div>
              {breakdown.route === "filler" ? (
                <>
                  <div className="bridge-info-row">
                    <span className="bridge-info-label">
                      MagicBlock privacy fee · 0.1%, paid on top from your wallet
                    </span>
                    <span className="bridge-info-value">
                      +{baseUnitsToUsdc(breakdown.privacyFee ?? 0n)}
                    </span>
                  </div>
                  <div className="bridge-info-row">
                    <span className="bridge-info-label">Filler fee</span>
                    <span className="bridge-info-value">
                      −{baseUnitsToUsdc(breakdown.fillerFee ?? 0n)}
                    </span>
                  </div>
                  <div className="bridge-info-row">
                    <span className="bridge-info-label">Leaves your wallet</span>
                    <span className="bridge-info-value">
                      {baseUnitsToUsdc(breakdown.walletDebit ?? breakdown.gross)} · plus SOL fees
                    </span>
                  </div>
                </>
              ) : (
                <>
                  <div className="bridge-info-row">
                    <span className="bridge-info-label">
                      Rollup relay · 3 legs, gasless so the fresh wallet never holds SOL
                    </span>
                    <span className="bridge-info-value">
                      −{baseUnitsToUsdc(breakdown.relayFees)}
                    </span>
                  </div>
                  <div className="bridge-info-row">
                    <span className="bridge-info-label">
                      Circle CCTP · {breakdown.protocolFeeBps} bp protocol + forwarding
                    </span>
                    <span className="bridge-info-value">−{baseUnitsToUsdc(breakdown.maxFee)}</span>
                  </div>
                  <div className="bridge-info-row">
                    <span className="bridge-info-label">
                      Hyperliquid activation {breakdown.activationFee === 0n ? "· not owed" : ""}
                    </span>
                    <span className="bridge-info-value">
                      −{baseUnitsToUsdc(breakdown.activationFee)}
                    </span>
                  </div>
                </>
              )}
              <div className="bridge-info-row">
                <span className="bridge-info-label">
                  <strong>Credited</strong>
                </span>
                <span className="bridge-info-value">
                  <strong>{baseUnitsToUsdc(breakdown.credited)}</strong>
                </span>
              </div>
            </div>

            <div className="bridge-route-path">
              <div className="bridge-route-path-meta">
                <span className="bridge-route-meta-item">
                  in {baseUnitsToUsdc(breakdown.gross)}
                </span>
                <span className="bridge-route-meta-sep" />
                <span className="bridge-route-meta-item">
                  fees {baseUnitsToUsdc(breakdown.totalFees - breakdown.activationFee)}
                </span>
                <span className="bridge-route-meta-sep" />
                <span className="bridge-route-meta-item">
                  activation {baseUnitsToUsdc(breakdown.activationFee)}
                </span>
                <span className="bridge-route-meta-sep" />
                <span className="bridge-route-meta-item">
                  credited {baseUnitsToUsdc(breakdown.credited)}
                </span>
              </div>
            </div>
          </div>
        )}

        {!breakdownResult.ok && breakdownResult.reason && (
          <div className="bridge-error-msg" role="alert">
            {breakdownResult.reason}
          </div>
        )}

        {/* A stale quote with a refresh beats a blank panel: the Circle rate is
            per-route and moves slowly, so the numbers above are still the right
            shape. The age is stated so nobody has to guess. */}
        {!FILLER && quoteIsStale && (
          <div className="bridge-stale" role="status">
            <span>
              Fee quote is {quoteAge === null ? "stale" : `${quoteAge}s old`} — the last refresh
              failed. {quoteState.error}
            </span>
            <button
              type="button"
              className="bridge-stale-action"
              onClick={() => void refreshQuote()}
              disabled={quoteState.loading}
            >
              {quoteState.loading ? "Refreshing…" : "Refresh"}
            </button>
          </div>
        )}

        {!FILLER && quoteNeverLanded && !quoteState.loading && (
          <div className="bridge-error-msg" role="alert">
            Could not reach Circle for a fee quote. {quoteState.error}
            <button
              type="button"
              className="bridge-stale-action"
              onClick={() => void refreshQuote()}
            >
              Retry
            </button>
          </div>
        )}

        {/* BURN PLAN */}
        {showPlan && plan?.ok && (
          <BurnPlanPanel plan={plan.value} onHide={() => setShowPlan(false)} />
        )}
        {plan && !plan.ok && <div className="bridge-error-msg">{plan.reason}</div>}

        {/* THE RUN */}
        <RunPanel run={run} />

        <div className="bridge-actions">
          <button
            className={`bridge-btn ${button.variant}`}
            disabled={button.disabled}
            onClick={button.onClick}
          >
            {button.text}
          </button>
          <button
            className={`bridge-wallet-btn ${showRecipient ? "active" : ""}`}
            onClick={() => setShowRecipient((open) => !open)}
            title={showRecipient ? "Hide the destination field" : "Show the destination field"}
            aria-label={showRecipient ? "Hide the destination field" : "Show the destination field"}
            aria-expanded={showRecipient}
          >
            <WalletIcon />
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * What the run is doing, and what it means for the money.
 *
 * Three states, three different colours, because they are three different
 * things to a user: waiting on them, waiting on the pipeline, and stopped. The
 * last one splits again on `retryable` — "nothing moved" and "something was
 * submitted" cannot share a sentence, because only one of them may be followed
 * by a second attempt. A retry after a submitted deposit is a second deposit.
 */
function RunPanel({ run }: { run: FlowRun }) {
  if (run.phase === "idle") return null;

  // `run.flow` once polling has answered, `run.live` during the signatures —
  // the record does not exist for the UI's purposes until the first poll.
  const signatures = run.flow?.signatures ?? run.live?.signatures ?? {};
  const rows: [string, string][] = [];
  if (run.flowId) rows.push(["Flow", run.flowId]);
  if (run.flow) rows.push(["Where the funds are", run.flow.fundsLocation]);
  if (signatures.deposit && signatures.deposit === signatures.redistribute) {
    rows.push(["Private transfer", shortenHex(signatures.deposit)]);
  } else {
    if (signatures.deposit) rows.push(["Step 1 DEPOSIT", shortenHex(signatures.deposit)]);
    if (signatures.redistribute) {
      rows.push(["Step 3 REDISTRIBUTE", shortenHex(signatures.redistribute)]);
    }
  }
  if (signatures.bridge && FILLER) rows.push(["Step 5 SETTLE", shortenHex(signatures.bridge)]);

  return (
    <>
      {(run.phase === "signing" || run.phase === "running") && (
        <div className="preflight preflight-checking" role="status">
          <span className="step-spinner small" aria-hidden="true" />
          <span>{run.note ?? "Waiting…"}</span>
        </div>
      )}

      {run.phase === "done" && (
        <div className="preflight preflight-good" role="status">
          <strong>Credited.</strong>
          <span className="preflight-reason">
            {run.note ??
              (FILLER
                ? "Step 7 landed: the filler paid your Hyperliquid account."
                : "Step 7 landed and the relay forwarded the balance.")}
          </span>
        </div>
      )}

      {run.phase === "failed" && (
        <div className="preflight preflight-bad" role="alert">
          <strong>
            {run.retryable
              ? "Nothing moved."
              : "Stopped after a transaction was submitted — do not start a second transfer."}
          </strong>
          <span className="preflight-reason">{run.error}</span>
        </div>
      )}

      {/* Amber, not red: being asked twice is not a failure, it is a wallet
          that cannot batch. Said out loud because the notice above promised
          one signature. */}
      {run.signedSeparately && (
        <div className="preflight preflight-unknown" role="status">
          <strong>Your wallet cannot approve two transactions at once.</strong>
          <span className="preflight-reason">
            So it asked twice. Both are separate transactions on chain either way — that part is the
            design, not the wallet.
          </span>
        </div>
      )}

      {rows.length > 0 && (
        <div className="bridge-result-details">
          {rows.map(([label, value]) => (
            <div className="bridge-result-row" key={label}>
              <span className="label">{label}</span>
              <span className="value" style={{ fontFamily: "monospace", fontSize: 12 }}>
                {value}
              </span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

/**
 * The safety-critical fields of the burn, shown before anyone commits.
 *
 * `mintRecipient` and `destinationCaller` are both the forwarder on HyperEVM,
 * never the user's address — Circle's documentation warns verbatim that
 * incorrect values result in permanently stuck funds. Rendering them side by
 * side makes that invariant checkable by eye.
 */
function BurnPlanPanel({ plan, onHide }: { plan: BridgePlan; onHide: () => void }) {
  const rows: [string, string][] = [
    ["Destination domain", `${plan.destinationDomain} · HyperEVM`],
    ["Forwarder", shortenHex(plan.summary.forwarder)],
    ["mintRecipient", shortenHex(plan.mintRecipient.toBase58())],
    ["destinationCaller", shortenHex(plan.destinationCaller.toBase58())],
    ["maxFee", `${baseUnitsToUsdc(plan.maxFee)} USDC`],
    ["Finality", `${plan.minFinalityThreshold} · fast transfer`],
    ["HyperCore balance", plan.summary.destination],
    ["Hook data", shortenHex(plan.hookData)],
  ];

  return (
    <div className="bridge-result-details">
      <div className="bridge-result-row">
        <span className="label">
          <strong>Burn plan</strong>
        </span>
        <span className="value">validated</span>
      </div>
      {rows.map(([label, value]) => (
        <div className="bridge-result-row" key={label}>
          <span className="label">{label}</span>
          <span className="value" style={{ fontFamily: "monospace", fontSize: 12 }}>
            {value}
          </span>
        </div>
      ))}
      <div className="bridge-result-row">
        <span className="label">Signed by</span>
        <span className="value">the fresh wallet issued at INTENT</span>
      </div>
      <div className="bridge-result-row">
        <span className="label" />
        <button type="button" className="preflight-action" onClick={onHide}>
          Hide the burn plan
        </button>
      </div>
    </div>
  );
}
