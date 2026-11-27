# ADR-0003 · Use CCTP V2 with a `cctp-forward` hook for the Hyperliquid leg

**Status:** Accepted
**Date:** 2026-11-26

> **The mechanism stands; two details below are superseded.** "The Hyperliquid leg" is
> step 5, BRIDGE, of [ADR-0008](0008-adopt-the-orchestrated-seven-step-pipeline.md)'s
> pipeline, and "wallet B" is the orchestrator-held fresh wallet.
>
> - The hook now names the **relay**, not the user's HyperCore address. The destination
>   is reached by a HyperCore-internal `usdSend` at step 7 and appears in no Solana
>   transaction.
> - The closing claim that **"testnet is not a faithful rehearsal"** and that the runbook
>   therefore "has two paths" is **no longer true.** Under ADR-0008's premise the
>   destination is the user's own existing mainnet account, so Circle's
>   mainnet-existence rule is satisfied for free. See
>   [the runbook](../04-demo-runbook.md).
>
> Everything about CCTP V2, the forwarder addressing, the fee stack, and the
> silent-failure risk is unchanged.

## Context

Wallet B holds USDC on Solana and needs to credit a HyperCore (Hyperliquid) account.

The structural problem: **HyperCore is not an EVM chain.** CCTP has no HyperCore domain
and cannot mint to it. Hyperliquid's trading engine sits behind HyperEVM, which _is_ a
CCTP domain (19).

Circle solved this with a forwarding service:

1. CCTP burns USDC on the source chain and mints on HyperEVM to a `CctpForwarder`
   contract.
2. The forwarder reads a `cctp-forward` hook from the message and calls
   `CoreDepositWallet` to credit the intended HyperCore account.

Circle documents Solana (domain 5) → HyperCore explicitly, so this is a supported route
rather than something we are improvising.

## Decision

Bridge with **CCTP V2 `depositForBurnWithHook`** from Solana, destination domain 19,
carrying a `cctp-forward` hook that names the HyperCore recipient.

- `minFinalityThreshold: 1000` (Fast Transfer) — seconds rather than minutes, for 1 bp.
- `mintRecipient` **and** `destinationCaller` are both the `CctpForwarder` address.
- The user's HyperCore address lives **only** inside `hookData`.
- `maxFee` is computed from a live Iris quote, with the protocol fee rounded **up**.

## Consequences

**Good.**

- Native USDC. No wrapped asset, no bridge liquidity risk, no third-party bridge trust.
- **A single transaction on the source chain.** Wallet B signs once. It needs no gas
  token on HyperEVM and no EVM wallet at all — which matters enormously, because wallet
  B is a throwaway Solana keypair and giving it an EVM identity would be another
  correlatable artifact.
- Officially documented route, with a reference implementation to port.
- 15–30 seconds, which is demo-compatible.

**Costs.**

- **Two hops means no revert path.** The forwarder acts after settlement. A deposit to a
  non-existent HyperCore account **fails silently** — no error, no event, no refund.
  This single property forces [ADR-0006](0006-preflight-is-mandatory.md) and shapes the
  product's entire safety story.
- **A wrong forwarder address strands funds permanently.** Circle warns about this
  verbatim. We mitigate structurally: `buildBridgePlan` sets both fields itself and the
  caller cannot override them; a test asserts the user's address never appears in
  either.
- **Fixed-offset hook encoding.** Not ABI encoding. Off by one byte and the forwarder
  cannot parse the payload. Mitigated by offset-by-offset unit tests against Circle's
  published layout.
- **Three separate fees** plus Hyperliquid's 1 USDC activation charge, which appears in
  no CCTP quote. `buildBridgePlan` subtracts it and refuses a transfer that would credit
  zero.
- **Testnet is not a faithful rehearsal.** Circle's sandbox refuses recipients that do
  not exist on Hyperliquid _mainnet_ and caps transfers at 1000 USDC. A genuinely fresh
  address cannot be demonstrated on testnet. This is why
  [the runbook](../04-demo-runbook.md) has two paths.

## Alternatives considered

**Solana → Arbitrum → HyperCore.** Plain CCTP to Arbitrum, then Arbitrum → HyperCore via
`CctpExtension`. Better documented, with a complete worked example including
EIP-3009 authorisation.

Rejected as the primary path because it needs an **EVM wallet for wallet B** — a second
identity, a second gas problem, and another correlatable artifact. One source-chain
transaction is both simpler and more private.

**Kept as the explicit fallback for [OQ-2](../03-open-questions.md).** If
`depositForBurnWithHook` from Solana cannot be made to work on day 1, we switch to this
without redesigning anything: the privacy hop happens before the bridge either way.

**Hyperliquid's own bridge contract.** Requires USDC already on Arbitrum, so it inherits
the EVM-wallet problem without CCTP's native-mint benefit.

**A third-party bridge aggregator.** Adds a trusted intermediary with full visibility of
the B → Hyperliquid leg, and bridge-liquidity risk, in exchange for convenience we do
not need.

**Standard Transfer (`minFinalityThreshold: 2000`).** Free, but waits for hard finality.
Wrong trade for a 90-second demo; worth exposing as a user option later.
