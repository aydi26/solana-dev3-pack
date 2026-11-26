# ADR-0007 · Reach the final destination with a HyperCore-internal transfer

**Status:** Superseded by [ADR-0008](0008-adopt-the-orchestrated-seven-step-pipeline.md)
**Date:** 2026-11-26

> **Kept for the record, not for guidance.** The two-hop destination is now part of the
> pipeline (steps 5–7 of ADR-0008), so the _conclusion_ survives — but the reasoning
> below is wrong in one important way, and the record of being wrong is more useful than
> a quiet edit.
>
> This ADR argued that the relay was needed because **the user's destination might not
> exist on HyperCore**. It does exist: the user is funding the account they already trade
> from. See ADR-0008's premise.
>
> The relay survives for a different and narrower reason — it stops an observer from
> learning that a specific HyperCore account was funded through the pool — and it is now
> needed for the _intermediate_ account rather than the destination, which is the exact
> inverse of the problem stated here.
>
> Read [ADR-0008](0008-adopt-the-orchestrated-seven-step-pipeline.md) instead.

## Context

[ADR-0003](0003-cctp-v2-hook-for-hyperliquid-leg.md) puts the **user's final HyperCore
address** directly in the `cctp-forward` hook. One Solana transaction, funds land on the
user's account. Simple, and it is what the current code does.

It inherits two problems from Circle's forwarding service, both documented in
[open questions](../03-open-questions.md) and the
[runbook](../04-demo-runbook.md):

1. **A deposit to a HyperCore account that does not exist fails silently.** No revert,
   no event, no refund.
2. **On testnet, the recipient must already exist on Hyperliquid _mainnet_.** So a
   genuinely fresh destination — the most legible possible proof of the privacy property
   — cannot be demonstrated on testnet at all.

Both constraints belong to the **CCTP forwarding service**, not to Hyperliquid. That
distinction turns out to matter, and we only noticed it by looking at how the problem
has been solved before.

Hyperliquid has its own internal transfer action, `usdSend`: an EIP-712-signed message
posted to `/exchange` that moves USDC between two HyperCore accounts. It is not a bridge
deposit, it does not involve Circle, and it **returns `{"status":"err", ...}` on failure
rather than failing silently.**

## Decision

Split the destination into two hops:

```
  current:   Solana burn ──cctp-forward(user)──▶ HyperCore: user

  proposed:  Solana burn ──cctp-forward(relay)──▶ HyperCore: relay
                                                        │
                                                        └─usdSend──▶ user
```

1. **CCTP leg** targets a **relay account we operate on HyperCore** — pre-activated
   once, permanently existing, fully under our control.
2. **HyperCore leg** is a `usdSend` from the relay to the user's destination.

The Solana side is unchanged: still one transaction, still `depositForBurnWithHook`,
still domain 19, still the `CctpForwarder` as `mintRecipient` and `destinationCaller`.
Only the address inside `hookData` changes.

## Consequences

**What this buys us.**

- **The silent-failure class disappears from the CCTP leg.** The relay account always
  exists, so the burn can never be aimed at a void. `usdSend` either succeeds or returns
  an error we can read and act on.
- **A genuinely fresh destination becomes demonstrable on testnet.** Circle's
  mainnet-existence rule applies to the relay, which we have pre-activated. The user's
  address is reached by an HL-internal transfer, outside Circle's rules. **This collapses
  the two demo paths in the runbook into one.**
- **The user's destination never appears on Solana.** Today it is encoded in `hookData`
  in a public Solana transaction — so the destination is public even though the A↔B link
  is not. After this change, the Solana side reveals only our relay. That is a real
  privacy gain we do not currently have, and it is arguably more valuable than the demo
  convenience.
- **The relay is an anonymity set**, exactly like the gas sponsor in
  [ADR-0004](0004-fresh-recipient-wallet-strategy.md): linked to every destination it
  serves, therefore informative about none of them.

**What it costs.**

- **A second custody hop.** USDC sits in the relay between the two legs. It is brief and
  under our control, but it is custody, and the self-custody-throughout claim in
  [the privacy model](../02-privacy-model.md) **must be amended** if this ships. Not
  optional — that claim is currently in the README.
- **A new trust position for us.** The relay operator sees every
  `(relay-deposit → destination)` mapping. We would know what the on-chain observer does
  not. Mitigations: do not log it, and prefer per-flow relay accounts over one shared
  account if the activation cost allows.
- **A liveness dependency.** If the relay is down or out of funds, the user's USDC is
  stranded in the relay. This needs the equivalent of an emergency withdrawal — a
  documented path for the user to recover, or for us to re-drive the `usdSend`. Nothing
  in the current design covers it.
- **Another signer to operate.** The relay's key signs EIP-712 messages, so it is a
  second always-online service alongside the gas sponsor.
- **`usdSend` may have its own existence rule.** Hyperliquid's `preTransferCheck`
  endpoint — which we already use for PREFLIGHT — exists precisely to pre-flight
  `usdSend`. So the destination may still need to exist, just with a readable error
  instead of a silent loss. **This is the open question that gates the whole ADR.**

**Status is Proposed, not Accepted,** because the central claim — that `usdSend` relaxes
the existence constraint — is unverified. See **OQ-5**. If it turns out `usdSend` has the
same requirement, the demo benefit evaporates and only the
destination-not-on-Solana privacy gain remains. That is still worth having, but it would
no longer justify the custody hop on its own, and this ADR should then be rejected in
favour of keeping ADR-0003 as is.

## Alternatives considered

**Keep ADR-0003 unchanged.** Simpler, one hop, genuinely self-custodial, no relay to
operate. The cost is the silent-failure risk (mitigated but not eliminated by PREFLIGHT),
a destination that is public on Solana, and two demo paths instead of one. **This remains
the fallback and the current implementation.**

**Use Hyperliquid's own bridge contract instead of CCTP.** Avoids Circle's forwarding
rules entirely. Rejected for the reason in ADR-0003: it needs USDC on Arbitrum and
therefore an EVM wallet for wallet B — a second identity and a second gas problem,
which is precisely what the single-Solana-transaction design avoids.

**Make the relay a fresh account per flow.** Better privacy than a shared relay: no
single account accumulates the destination mapping. Costs 1 USDC in Hyperliquid
activation fees _per flow_, and each fresh relay reintroduces the existence problem the
change was meant to solve. Rejected — a shared, pre-activated relay is the point.

**Have wallet B do the `usdSend` itself** after the CCTP deposit credits it. No relay, no
extra custody, and wallet B already exists in the flow. But wallet B is a Solana keypair
and `usdSend` needs an **EIP-712 secp256k1 signature** — so wallet B would need an EVM
identity, which is the objection that killed the Arbitrum route. Worth re-examining only
if we ever derive a secp256k1 key for wallet B, which is its own privacy question.
