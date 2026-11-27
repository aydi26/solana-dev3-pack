# ADR-0002 · Use MagicBlock Private Ephemeral Rollups for the confidential hop

**Status:** Accepted
**Date:** 2026-11-26

> **Written in the four-leg vocabulary.** "SHIELD / HOP / UNSHIELD" below are steps 1, 3
> and 4 of the seven-step pipeline in
> [ADR-0008](0008-adopt-the-orchestrated-seven-step-pipeline.md); the mapping is in
> [the ADR index](README.md). The choice of MagicBlock's Private Payments API on the
> `*-private` clusters is unchanged. What changed is that the orchestrator, not the user,
> signs the withdraw — and with it, custody. The "self-custody" framing in the
> alternatives section below describes the flow as it was, not as it is.

## Context

The product needs one thing to work: a USDC transfer between two Solana wallets whose
**amount and recipient are not published on chain**. Everything else is plumbing.

Options on Solana as of November 2026:

- **MagicBlock Private Ephemeral Rollups** — ERs executing inside Intel TDX enclaves.
  Shipped a hosted Private Payments API on mainnet in March 2026, with devnet support.
- **SPL Token-2022 confidential transfers** — native, ZK-based amount hiding.
- **Helius Privacy Rings** and similar emerging primitives.
- **Build our own** mixer or shielded pool.

Constraints that dominate the choice: three days, a working REST API matters more than
elegance, and we need devnet support to iterate without spending real money.

## Decision

Use **MagicBlock's Private Payments API** on the `*-private` clusters for the HOP.

Specifically:

- `POST /v1/spl/deposit` with `private: true` for SHIELD.
- `POST /v1/spl/transfer` with `visibility: "private"` and `ephemeral → ephemeral` for
  HOP.
- `POST /v1/spl/withdraw` for UNSHIELD.
- Cluster `devnet-private` / `mainnet-private` — **never** the public variants.

## Consequences

**Good.**

- A hosted REST API returning unsigned transactions. No on-chain program to write, no
  audit surface, no keys leaving the machine. For a three-day build this is decisive.
- Devnet support, so we can iterate without real money.
- `gasless: true` lets wallet B transact without ever holding SOL — which turns out to
  be _structural_ rather than convenient. See
  [ADR-0004](0004-fresh-recipient-wallet-strategy.md).
- Hides amount **and** recipient, not just amount. Confidential transfers hide only the
  amount, which would leave the A→B edge fully visible and defeat the entire product.

**Costs, and they are real.**

- **MagicBlock is inside the trust boundary.** They operate the validator and their API
  sees both sides of the hop in plaintext. This is a trusted-operator model, not a
  trustless one.
- **Intel TDX is hardware privacy.** Attestation proves the right code ran; it is not a
  mathematical guarantee, and TDX has published side-channel research against it.
- **Beta.** Documented behaviour may not match reality — the whole reason
  [OQ-1](../03-open-questions.md) exists.
- **Silent downgrade risk.** A `visibility: "private"` transfer on a _public_ cluster
  succeeds and is fully visible. Nothing errors. This is the most dangerous bug class in
  a privacy product, and we mitigate it structurally: private cluster by default,
  `buildPrivateTransfer` throws on a public cluster, `isPrivate` exposed and logged.

**We must say so.** [The privacy model](../02-privacy-model.md) states the trust
assumptions plainly and forbids the words "zero-knowledge", "anonymous", and
"trustless". Choosing a TEE is a legitimate engineering trade-off; describing it as
something stronger is not.

## Alternatives considered

**SPL Token-2022 confidential transfers.** Native, ZK-based, no trusted operator —
genuinely stronger cryptography. **Rejected because it hides the amount but not the
recipient.** The A→B edge would stay fully visible on chain, which is the exact thing we
are removing. Wrong primitive, not a weaker one.

**Helius Privacy Rings and similar.** Less mature documentation at the time of choosing,
and no clear devnet path on our timeline. Worth revisiting after the hackathon.

**Build our own shielded pool.** Three days. A privacy primitive we wrote ourselves
would be worse than one we trust someone else to have reviewed, and the audit surface
would make the project irresponsible to demo with real money.

**A CEX in the middle.** Works, and is what people actually do. Rejected because it
trades self-custody, KYC, and a withdrawal queue for the privacy — the thing we are
trying to avoid having to trade.
