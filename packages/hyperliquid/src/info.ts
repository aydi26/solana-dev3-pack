/**
 * PREFLIGHT — the safety check that gates every burn.
 *
 * Under ADR-0008 the destination is the user's own account, so it exists: this is
 * now a typo catcher rather than a product blocker. A typo is still exactly the
 * input that triggers an unrecoverable silent failure, so the gate stays.
 *
 * Why this module exists, in one sentence: **CCTP deposits to a HyperCore account
 * that does not exist fail silently, so we must check before we burn.**
 *
 * There is no revert to catch, no event to watch, no refund path. Circle's own
 * documentation says transfers to non-existent addresses "fail silently". The
 * only defence is to ask Hyperliquid first.
 *
 * Testnet adds a second, sharper constraint: Circle's sandbox refuses recipients
 * that do not exist on Hyperliquid **mainnet**. So on testnet we query the
 * MAINNET info API even though the transfer itself is a testnet transfer. That
 * looks like a bug when you read it; it is not. See the comment on
 * `preflightRecipient`.
 *
 * @source https://developers.circle.com/cctp/concepts/cctp-on-hypercore
 * @source https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint
 */

import { HYPERLIQUID_API_URL, type Network } from "@lethe/config";

export class HyperliquidError extends Error {
  override readonly name = "HyperliquidError";
}

/**
 * Thrown when the recipient cannot safely receive a deposit.
 *
 * Catching this and proceeding anyway is a fund-loss bug. If you find yourself
 * wanting to, read the module doc again.
 */
export class PreflightFailedError extends Error {
  override readonly name = "PreflightFailedError";
  constructor(
    message: string,
    readonly detail: { address: string; network: Network; check: PreTransferCheck | null },
  ) {
    super(message);
  }
}

/**
 * Response shape of the `preTransferCheck` info endpoint.
 *
 * @source https://www.quicknode.com/docs/hyperliquid/info-endpoints/preTransferCheck
 */
export interface PreTransferCheck {
  /** Whether the destination account already exists on HyperCore. The field we care about. */
  userExists: boolean;
  /** Whether the address is on a sanctions list. A hard stop. */
  isSanctioned: boolean;
  /**
   * Fee Hyperliquid will charge for the transfer, as a decimal string.
   *
   * This is the authoritative activation-fee signal. Live responses carry
   * `"1.0"` exactly when `userExists` is false, and `"0.0"` otherwise. It is
   * optional here because a malformed or older response may omit it — see
   * `deriveRecipientIsNew` for the fallback.
   */
  fee?: string;
  /** Whether the account has ever sent a transaction. */
  userHasSentTx: boolean;
}

/**
 * Decide whether the recipient will be charged Hyperliquid's one-time 1 USDC
 * activation fee.
 *
 * `fee` is the authority: Hyperliquid quotes `"1.0"` exactly when the account
 * does not exist and `"0.0"` when it does, so a positive fee *is* the charge we
 * need to subtract from the bridge plan.
 *
 * `userHasSentTx` used to drive this on its own and it is a pure false
 * positive. An account that exists and has *received* funds but never *sent* a
 * transaction reports `userHasSentTx: false` while owing nothing — and that is
 * the overwhelmingly common case here, because the product's premise is that
 * the user funds an account they already trade from. Deriving from it alone
 * made `buildBridgePlan` deduct an activation fee Hyperliquid will not charge,
 * quoting the user 1 USDC less than they will actually receive.
 *
 * Note also that `preflightRecipient` throws unless `userExists`, so by the
 * time we build a proof the "genuinely new account" case cannot reach us at
 * all; the fee is the only live discriminator left.
 *
 * `userHasSentTx` survives as a fallback for a response that omits `fee`:
 * over-estimating the fee quotes slightly low, which is the safe direction.
 *
 * @source https://www.quicknode.com/docs/hyperliquid/info-endpoints/preTransferCheck
 */
export function deriveRecipientIsNew(check: PreTransferCheck): boolean {
  if (check.fee != null) {
    const fee = Number(check.fee);
    if (Number.isFinite(fee)) return fee > 0;
  }
  return !check.userHasSentTx;
}

/**
 * Proof that preflight ran and passed.
 *
 * `recipientExists` is the literal `true`, not `boolean`, so that
 * `@lethe/cctp` can require this type and a caller cannot satisfy it with
 * an arbitrary boolean. The type system carries the "I checked" guarantee.
 */
export interface PreflightProof {
  recipientExists: true;
  checkedAt: string;
  /** Which network's info API answered. On devnet runs this is `mainnet` — see below. */
  checkedAgainst: Network;
  /**
   * Whether Hyperliquid will charge the one-time 1 USDC activation fee.
   *
   * Drives the deduction in `@lethe/cctp`'s `buildBridgePlan`, so a false
   * positive quotes the user 1 USDC less than they receive. Derived by
   * `deriveRecipientIsNew` from the quoted `fee`.
   */
  recipientIsNew: boolean;
  raw: PreTransferCheck;
}

export interface InfoRequestOptions {
  network: Network;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/** POST a request to the Hyperliquid info endpoint. */
export async function infoRequest<T>(
  body: Record<string, unknown>,
  options: InfoRequestOptions,
): Promise<T> {
  const { network, fetchImpl = fetch, timeoutMs = 10_000 } = options;
  const url = `${HYPERLIQUID_API_URL[network]}/info`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new HyperliquidError(
        `Hyperliquid info request failed: ${response.status} ${response.statusText} ` +
          `(${url}, type=${String(body.type)})`,
      );
    }

    return (await response.json()) as T;
  } catch (error) {
    if (error instanceof HyperliquidError) throw error;
    if (error instanceof Error && error.name === "AbortError") {
      throw new HyperliquidError(
        `Hyperliquid info request timed out after ${timeoutMs}ms (${url})`,
      );
    }
    throw new HyperliquidError(
      `Hyperliquid info request errored: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    clearTimeout(timer);
  }
}

/** Raw `preTransferCheck` query. Prefer `preflightRecipient` for the gating decision. */
export async function preTransferCheck(
  address: string,
  options: InfoRequestOptions & { source?: string },
): Promise<PreTransferCheck> {
  const check = await infoRequest<PreTransferCheck>(
    {
      type: "preTransferCheck",
      user: address,
      // `source` is the would-be sender. We have no HyperCore sender — the funds
      // arrive via the CCTP forwarder — so we pass the recipient itself. We read
      // `userExists`, `isSanctioned` and `fee`, none of which depends on source:
      // the fee quoted is the recipient's activation fee, not a sender charge.
      source: options.source ?? address,
    },
    options,
  );

  if (typeof check?.userExists !== "boolean") {
    throw new HyperliquidError(
      `preTransferCheck returned an unexpected shape: ${JSON.stringify(check)}. ` +
        "Refusing to infer existence from a malformed response.",
    );
  }

  return check;
}

export interface PreflightOptions {
  /** The network the TRANSFER will run on. */
  network: Network;
  address: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /**
   * Escape hatch for spikes only: query the network's own API instead of
   * mainnet. Never set this in the product flow — it defeats the check that
   * matters on testnet.
   */
  queryOwnNetwork?: boolean;
}

/**
 * Confirm a HyperCore account can receive a deposit. Throws if it cannot.
 *
 * ## Why devnet queries the mainnet API
 *
 * On testnet, Circle's quote endpoint rejects recipients that do not exist on
 * Hyperliquid **mainnet**. A genuinely fresh address therefore cannot receive a
 * testnet CCTP deposit at all, regardless of its testnet state. Checking the
 * testnet API would tell us the wrong thing — it would say "exists" for an
 * address that Circle will still refuse.
 *
 * So: the transfer runs on testnet, the existence check runs against mainnet.
 * This is the constraint that forces the two demo paths in
 * `docs/04-demo-runbook.md`, and it is the reason this function takes the
 * transfer network and then deliberately ignores it.
 */
export async function preflightRecipient(options: PreflightOptions): Promise<PreflightProof> {
  const { network, address, queryOwnNetwork = false } = options;

  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) {
    throw new PreflightFailedError(
      `"${address}" is not a 20-byte 0x address. A HyperCore recipient must be an EVM address.`,
      { address, network, check: null },
    );
  }

  // See the doc comment above. Testnet transfers are still gated on mainnet
  // existence because that is what Circle enforces.
  const checkedAgainst: Network = queryOwnNetwork ? network : "mainnet";

  const check = await preTransferCheck(address, {
    network: checkedAgainst,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
  });

  if (check.isSanctioned) {
    throw new PreflightFailedError(`${address} is flagged as sanctioned by Hyperliquid.`, {
      address,
      network,
      check,
    });
  }

  if (!check.userExists) {
    throw new PreflightFailedError(
      `${address} does not exist on Hyperliquid ${checkedAgainst}. Refusing to bridge.\n\n` +
        "CCTP deposits to a non-existent HyperCore account fail SILENTLY — the USDC is " +
        "burned on Solana and never credited anywhere.\n\n" +
        (network === "devnet"
          ? "On testnet, Circle requires the recipient to already exist on Hyperliquid " +
            "MAINNET. Use an address you have already activated on mainnet, or run the " +
            "mainnet demo path. See docs/04-demo-runbook.md."
          : "Activate the account first by depositing to it through the Hyperliquid UI, " +
            "or pick an address that has already traded."),
      { address, network, check },
    );
  }

  return {
    recipientExists: true,
    checkedAt: new Date().toISOString(),
    checkedAgainst,
    // Derived from the quoted `fee`, not from `userHasSentTx` — see
    // `deriveRecipientIsNew` for why the latter is a false positive here.
    recipientIsNew: deriveRecipientIsNew(check),
    raw: check,
  };
}

/**
 * Non-throwing variant, for UI that wants to render a status rather than crash.
 *
 * Never feed the `null` branch into a bridge plan — `@lethe/cctp` requires a
 * `PreflightProof`, which only the throwing version produces.
 */
export async function tryPreflightRecipient(
  options: PreflightOptions,
): Promise<{ ok: true; proof: PreflightProof } | { ok: false; reason: string }> {
  try {
    return { ok: true, proof: await preflightRecipient(options) };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}
