/**
 * Waiting for a HyperCore account to actually be credited.
 *
 * Why this exists: a successful Solana burn is not a successful deposit. The
 * BRIDGE leg ends with USDC burned and a Circle attestation in flight; whether
 * HyperCore ever credits the recipient is a separate question, answered 15–30
 * seconds later by polling.
 *
 * Declaring success at the burn is wrong in two directions. It over-reports when
 * the forwarding leg fails, and it under-sells a working demo — watching the
 * balance tick up on the destination is the moment the flow becomes believable
 * to someone in the audience.
 *
 * @source https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint
 */

import { HyperliquidError, infoRequest, type InfoRequestOptions } from "./info.js";

/**
 * Subset of the `clearinghouseState` response we rely on.
 *
 * `accountValue` is a decimal string in whole USDC, not base units — the info
 * API is a trading API and speaks in display units.
 */
export interface ClearinghouseState {
  marginSummary?: {
    accountValue?: string;
    totalRawUsd?: string;
  };
  withdrawable?: string;
}

/** Perps account value, in USDC base units. Zero for an account with no balance. */
export async function getAccountValue(
  address: string,
  options: InfoRequestOptions,
): Promise<bigint> {
  const state = await infoRequest<ClearinghouseState>(
    { type: "clearinghouseState", user: address },
    options,
  );

  const raw = state?.marginSummary?.accountValue;
  if (raw == null) return 0n;

  return decimalUsdcToBaseUnits(raw);
}

/**
 * Parse a decimal USDC string from the Hyperliquid API into base units.
 *
 * The API returns things like `"9.78"` and `"0.0"`. Done with string surgery
 * rather than `Number()` so that a value is never rounded through a float —
 * see CONTEXT.md "Conventions".
 */
export function decimalUsdcToBaseUnits(value: string): bigint {
  const trimmed = value.trim();
  if (!/^-?\d+(\.\d+)?$/.test(trimmed)) {
    throw new HyperliquidError(`Cannot parse "${value}" as a decimal USDC amount.`);
  }

  const negative = trimmed.startsWith("-");
  const [intPart = "0", fracPart = ""] = (negative ? trimmed.slice(1) : trimmed).split(".");
  // Truncate rather than round: the API can return more precision than USDC has,
  // and over-reporting a balance by one base unit is worse than under-reporting.
  const micro = BigInt(intPart + fracPart.padEnd(6, "0").slice(0, 6));
  return negative ? -micro : micro;
}

export interface WaitForCreditOptions extends InfoRequestOptions {
  /** HyperCore account to watch. */
  address: string;
  /** Credit we are waiting for, in USDC base units. */
  expected: bigint;
  /**
   * Balance before the bridge, in base units.
   *
   * Matters when the destination already has funds: we wait for an *increase* of
   * `expected`, not for an absolute value. Defaults to 0.
   */
  baseline?: bigint;
  /** How long to wait in total. Circle quotes 15–30s for a fast transfer. */
  timeoutMs?: number;
  /** Gap between polls. */
  intervalMs?: number;
  /** Called after each poll, so a CLI or UI can show progress rather than hang. */
  onPoll?: (status: { attempt: number; current: bigint; elapsedMs: number }) => void;
  /** Injected for tests. Defaults to real time. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface CreditResult {
  credited: boolean;
  /** Final observed balance, in base units. */
  balance: bigint;
  /** How much it rose from the baseline. */
  delta: bigint;
  attempts: number;
  elapsedMs: number;
}

/**
 * Poll until the destination is credited, or until we give up.
 *
 * Returns rather than throws on timeout. A timeout is genuinely ambiguous —
 * Circle may still be attesting — and reporting "not yet visible" is honest
 * where throwing would imply the funds are lost. The caller decides what to say.
 */
export async function waitForCredit(options: WaitForCreditOptions): Promise<CreditResult> {
  const {
    address,
    expected,
    baseline = 0n,
    timeoutMs = 120_000,
    intervalMs = 5_000,
    onPoll,
    now = () => Date.now(),
    sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    ...request
  } = options;

  if (expected <= 0n) {
    throw new HyperliquidError(`Expected credit must be positive, got ${expected}.`);
  }

  const start = now();
  let attempts = 0;
  let balance = baseline;

  for (;;) {
    attempts += 1;

    // A transport error mid-poll is not a failure of the transfer — the API may
    // simply be rate-limiting us. Keep the last known balance and retry.
    try {
      balance = await getAccountValue(address, request);
    } catch {
      /* ignored on purpose; the timeout is the real deadline */
    }

    const delta = balance - baseline;
    const elapsedMs = now() - start;
    onPoll?.({ attempt: attempts, current: balance, elapsedMs });

    if (delta >= expected) {
      return { credited: true, balance, delta, attempts, elapsedMs };
    }

    if (elapsedMs + intervalMs >= timeoutMs) {
      return { credited: false, balance, delta, attempts, elapsedMs };
    }

    await sleep(intervalMs);
  }
}
