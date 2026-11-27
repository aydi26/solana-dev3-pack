/**
 * Connect button and wallet picker.
 *
 * The markup and class names are the ported design, unchanged. Only the data
 * behind them moved: `useWallet()` from `@solana/wallet-adapter-react` instead
 * of an EVM hook stack.
 *
 * The status dot carries a different meaning here than in the design it came
 * from. There is no chain to be on the wrong one of — Solana devnet is devnet.
 * It turns red when the build is NOT on a private MagicBlock cluster, because
 * that is the failure the user actually needs to see. See
 * docs/02-privacy-model.md §4.
 *
 * Both overlays are real dialogs: `role="dialog"`, `aria-modal`, Escape closes,
 * focus moves in on open and back to the trigger on close. Before that, tabbing
 * past the connect button walked straight through the open modal into the page
 * behind it, which is the single most common keyboard-accessibility defect in a
 * wallet UI and the first thing anyone testing with a keyboard hits.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { WalletReadyState, type Adapter } from "@solana/wallet-adapter-base";
import { IS_PRIVATE_CLUSTER } from "../lib/network.js";
import "./ConnectButton.css";

/** Base58 is long. Show the ends, which is what people recognise. */
export function shortenPubkey(value: string): string {
  return value.length <= 12 ? value : `${value.slice(0, 6)}…${value.slice(-4)}`;
}

/**
 * Make an overlay behave like a dialog: Escape closes it, Tab cycles inside it,
 * focus lands on the first control on open and returns to whatever opened it.
 *
 * Deliberately local rather than a dependency. Two overlays need it and the
 * whole contract is twenty lines; `focus-trap-react` is 9 kB of bundle for the
 * same behaviour, and bundle size is a judged property of this build.
 */
function useDialogBehaviour(open: boolean, onClose: () => void) {
  const panel = useRef<HTMLDivElement | null>(null);
  const restoreTo = useRef<Element | null>(null);

  useEffect(() => {
    if (!open) return;
    restoreTo.current = document.activeElement;

    const focusables = () =>
      Array.from(
        panel.current?.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      ).filter((element) => !element.hasAttribute("disabled"));

    focusables()[0]?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== "Tab") return;

      const items = focusables();
      const first = items[0];
      const last = items[items.length - 1];
      if (!first || !last) return;

      // Wrap at both ends so focus cannot leave the dialog for the page behind.
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      const previous = restoreTo.current;
      if (previous instanceof HTMLElement && document.contains(previous)) previous.focus();
    };
  }, [open, onClose]);

  return panel;
}

export default function ConnectButton() {
  const { publicKey, connected, connecting, wallets, select, disconnect } = useWallet();
  const [showWalletPicker, setShowWalletPicker] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [isManualConnect, setIsManualConnect] = useState(false);
  const hasShownConfirm = useRef(false);

  // The "welcome back" card appears only on an automatic reconnect, never
  // straight after the user clicked Connect themselves.
  useEffect(() => {
    if (connected && !hasShownConfirm.current && !isManualConnect) {
      setShowConfirm(true);
      hasShownConfirm.current = true;
    }
    if (connected && isManualConnect) {
      hasShownConfirm.current = true;
      setIsManualConnect(false);
    }
  }, [connected, isManualConnect]);

  const installed = wallets.filter(
    (w) =>
      w.readyState === WalletReadyState.Installed || w.readyState === WalletReadyState.Loadable,
  );
  const choices = installed.length > 0 ? installed : wallets;

  const handleSelect = useCallback(
    (adapter: Adapter) => {
      setIsManualConnect(true);
      // `select` triggers the connection; `autoConnect` on the provider does
      // the rest. Calling `connect()` as well races the adapter.
      select(adapter.name);
      setShowWalletPicker(false);
    },
    [select],
  );

  const handleConnectClick = useCallback(() => {
    setIsManualConnect(true);
    const only = choices.length === 1 ? choices[0] : undefined;
    if (only) {
      handleSelect(only.adapter);
    } else {
      setShowWalletPicker(true);
    }
  }, [choices, handleSelect]);

  const handleDisconnect = useCallback(() => {
    void disconnect();
  }, [disconnect]);

  const closePicker = useCallback(() => setShowWalletPicker(false), []);
  const dismissConfirm = useCallback(() => setShowConfirm(false), []);
  const pickerRef = useDialogBehaviour(showWalletPicker, closePicker);
  const confirmRef = useDialogBehaviour(showConfirm, dismissConfirm);

  if (connecting) {
    return (
      <div className="connect-wrapper">
        <button
          onClick={() => {
            handleDisconnect();
            setShowWalletPicker(false);
          }}
          className="connect-btn connecting"
        >
          <div className="connect-spinner" />
          Connecting...
          <span className="connect-cancel">Cancel</span>
        </button>
      </div>
    );
  }

  if (connected && publicKey) {
    const address = publicKey.toBase58();
    return (
      <div className="connect-wrapper">
        <div className="connect-connected">
          <div className="connect-address">
            {/* The dot is the only indicator of cluster confidentiality in this
                control, and colour alone is not an accessible signal. The
                status text next to it carries the same fact in words. */}
            <div
              className={`connect-dot ${IS_PRIVATE_CLUSTER ? "" : "wrong"}`}
              aria-hidden="true"
            />
            <span className="connect-addr-text">{shortenPubkey(address)}</span>
            <span className="connect-sr-only" role="status">
              {IS_PRIVATE_CLUSTER
                ? "Connected, confidential cluster active"
                : "Connected, but this build is NOT on a private cluster"}
            </span>
          </div>
          <button onClick={handleDisconnect} className="connect-disconnect-btn">
            Disconnect
          </button>
        </div>

        {showConfirm && (
          <>
            <div
              className="wallet-picker-overlay"
              aria-hidden="true"
              onClick={() => {
                handleDisconnect();
                setShowConfirm(false);
              }}
            />
            <div
              className="connect-confirm"
              ref={confirmRef}
              role="dialog"
              aria-modal="true"
              aria-label="Wallet reconnected"
            >
              <div className="connect-confirm-icon" aria-hidden="true">
                <div className="connect-confirm-dot" />
              </div>
              <div className="connect-confirm-title">Welcome back</div>
              <div className="connect-confirm-addr">{shortenPubkey(address)}</div>
              <div className="connect-confirm-text">
                Your wallet is still connected. Stay connected?
              </div>
              <div className="connect-confirm-actions">
                <button className="connect-confirm-btn stay" onClick={() => setShowConfirm(false)}>
                  Stay Connected
                </button>
                <button
                  className="connect-confirm-btn leave"
                  onClick={() => {
                    handleDisconnect();
                    setShowConfirm(false);
                  }}
                >
                  Disconnect
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="connect-wrapper">
      <button
        onClick={handleConnectClick}
        className="connect-btn primary"
        aria-haspopup="dialog"
        aria-expanded={showWalletPicker}
      >
        Connect Wallet
      </button>

      {showWalletPicker && (
        <>
          <div className="wallet-picker-overlay" aria-hidden="true" onClick={closePicker} />
          <div
            className="wallet-picker"
            ref={pickerRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="wallet-picker-title"
          >
            <div className="wallet-picker-header">
              <span className="wallet-picker-title" id="wallet-picker-title">
                Connect Wallet
              </span>
              <button className="wallet-picker-close" onClick={closePicker} aria-label="Close">
                <svg
                  viewBox="0 0 24 24"
                  fill="currentColor"
                  width="18"
                  height="18"
                  aria-hidden="true"
                  focusable="false"
                >
                  <path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z" />
                </svg>
              </button>
            </div>
            <div className="wallet-picker-list">
              {choices.map(({ adapter }) => (
                <button
                  key={adapter.name}
                  className="wallet-picker-item"
                  onClick={() => handleSelect(adapter)}
                >
                  {/* The name is rendered beside it, so the icon is decorative. */}
                  {adapter.icon ? (
                    <img src={adapter.icon} alt="" className="wallet-picker-icon" />
                  ) : (
                    <div className="wallet-picker-icon-fallback" aria-hidden="true">
                      {adapter.name.charAt(0)}
                    </div>
                  )}
                  <span className="wallet-picker-name">{adapter.name}</span>
                  <svg
                    className="wallet-picker-arrow"
                    viewBox="0 0 24 24"
                    fill="currentColor"
                    aria-hidden="true"
                    focusable="false"
                  >
                    <path d="M8.59 16.59L13.17 12 8.59 7.41 10 6l6 6-6 6z" />
                  </svg>
                </button>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
