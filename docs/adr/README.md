# Architecture Decision Records

Short documents recording **why** a decision was made, so nobody re-litigates it at 2
a.m. on day two.

| #                                                          | Decision                                                          | Status             |
| ---------------------------------------------------------- | ----------------------------------------------------------------- | ------------------ |
| [0001](0001-record-architecture-decisions.md)              | Record architecture decisions                                     | Accepted           |
| [0002](0002-magicblock-per-for-private-leg.md)             | Use MagicBlock Private Ephemeral Rollups for the confidential hop | Accepted           |
| [0003](0003-cctp-v2-hook-for-hyperliquid-leg.md)           | Use CCTP V2 with a `cctp-forward` hook for the Hyperliquid leg    | Accepted           |
| [0004](0004-fresh-recipient-wallet-strategy.md)            | **Wallet B is fresh, unfunded, and sponsor-paid**                 | Accepted           |
| [0005](0005-typescript-monorepo.md)                        | TypeScript pnpm monorepo, no custom on-chain program              | Accepted           |
| [0006](0006-preflight-is-mandatory.md)                     | PREFLIGHT is a type-level requirement, not a convention           | Accepted           |
| [0007](0007-two-hop-destination-via-hypercore-transfer.md) | Reach the final destination with a HyperCore-internal transfer    | Superseded by 0008 |
| [0008](0008-adopt-the-orchestrated-seven-step-pipeline.md) | **Adopt the orchestrated seven-step pipeline**                    | Accepted           |
| [0009](0009-run-the-orchestrator-in-a-tee.md)              | Run the orchestrator in a TDX confidential VM, attested on Solana | Accepted           |

**Start with [0004](0004-fresh-recipient-wallet-strategy.md).** It is the decision the
whole product hinges on, and the one most likely to be accidentally undone by a
well-meaning change.

**Then read [0008](0008-adopt-the-orchestrated-seven-step-pipeline.md).** It defines the
seven-step pipeline the whole repo is organised around, and it is the most recent and
most consequential decision. 0007 is kept only as a record of being wrong about why the
relay was needed — read 0008 instead.

**Then [0009](0009-run-the-orchestrator-in-a-tee.md)**, which closes the trust gap 0008
opened: the orchestrator runs in an Intel TDX confidential VM and is attested on Solana.
Read its key-placement table before touching any key handling — deriving the relay key
from the enclave measurement would orphan a funded account on every code change.

## When to write one

When you make a choice that:

- a reasonable person would make differently,
- is expensive to reverse,
- or will be questioned later ("why don't we just…").

Not for every choice. A library version bump is not an ADR. "We trust a TEE operator
rather than using zero-knowledge proofs" is.

## Format

```markdown
# ADR-NNNN · Title

**Status:** Proposed | Accepted | Superseded by ADR-MMMM
**Date:** YYYY-MM-DD

## Context

What is true that forces a decision?

## Decision

What we are doing.

## Consequences

What this buys us, what it costs, and what it rules out.

## Alternatives considered

What we rejected and why. Be fair to the alternatives — a strawman is useless later.
```

ADRs are **append-only**. Do not edit an accepted one to reflect a new decision; write a
new ADR and mark the old one superseded. The value is the trail, not the current state.
