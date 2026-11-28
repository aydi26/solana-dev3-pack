# Architecture Decision Records

Short documents recording **why** a decision was made, so nobody re-litigates it at 2
a.m. on day two.

| #                                                          | Decision                                                                                                                        | Status                        |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| [0001](0001-record-architecture-decisions.md)              | Record architecture decisions                                                                                                   | Accepted                      |
| [0002](0002-magicblock-per-for-private-leg.md)             | Use MagicBlock Private Ephemeral Rollups for the confidential hop                                                               | Accepted                      |
| [0003](0003-cctp-v2-hook-for-hyperliquid-leg.md)           | Use CCTP V2 with a `cctp-forward` hook for the Hyperliquid leg                                                                  | Accepted — mechanism only¹    |
| [0004](0004-fresh-recipient-wallet-strategy.md)            | **Wallet B is fresh, unfunded, and sponsor-paid**                                                                               | Accepted — rule only¹         |
| [0005](0005-typescript-monorepo.md)                        | TypeScript pnpm monorepo, no custom on-chain program                                                                            | Accepted                      |
| [0006](0006-preflight-is-mandatory.md)                     | PREFLIGHT is a type-level requirement, not a convention                                                                         | Accepted — mechanism only¹    |
| [0007](0007-two-hop-destination-via-hypercore-transfer.md) | Reach the final destination with a HyperCore-internal transfer                                                                  | Superseded by 0008            |
| [0008](0008-adopt-the-orchestrated-seven-step-pipeline.md) | **Adopt the orchestrated seven-step pipeline**                                                                                  | Accepted                      |
| [0009](0009-run-the-orchestrator-in-a-tee.md)              | Run the orchestrator in a TDX confidential VM, attested on Solana                                                               | Accepted, **not yet shipped** |
| [0010](0010-four-on-chain-transactions-is-the-floor.md)    | **Four on-chain transactions is the floor; one wallet approval**                                                                | Accepted                      |
| [0011](0011-filler-settlement-route-for-devnet.md)         | **A filler settlement route for devnet, alongside CCTP** — one private transfer, settle on Solana, pay from HyperCore inventory | Accepted                      |
| [0012](0012-filler-direct-delivery.md)                     | **Direct delivery to the filler: three transactions, not four**                                                                 | Accepted                      |

¹ ADR-0008 changed _who performs the steps_. 0003, 0004 and 0006 remain accurate about
their mechanism and their rule; their flow descriptions do not. Each carries a banner
saying so.

**Titles and filenames are left as written.** They are the record, and 0002–0007 predate
the seven-step vocabulary — so "the Hyperliquid leg" in 0003's title means step 5, and
"wallet B" in 0004's means the fresh wallet. The mapping is below.

**Start with [0004](0004-fresh-recipient-wallet-strategy.md).** It is the decision the
whole product hinges on, and the one most likely to be accidentally undone by a
well-meaning change.

**Then read [0008](0008-adopt-the-orchestrated-seven-step-pipeline.md).** It defines the
seven-step pipeline the whole repo is organised around, and the premise that governs it:
the user is funding their own Hyperliquid account. 0007 is kept only as a record of being
wrong about why the relay was needed — read 0008 instead.

**Then [0009](0009-run-the-orchestrator-in-a-tee.md)**, which closes the trust gap 0008
opened: the orchestrator runs in an Intel TDX confidential VM and is attested on Solana.
Read its key-placement table before touching any key handling — deriving the relay key
from the enclave measurement would orphan a funded account on every code change. Note
its **Amendment**: the destination is ECIES-encrypted to an enclave-derived key, which
supersedes the original TLS-terminates-in-the-CVM requirement.

**0009 is accepted, not deployed.** The decision is made, the TDX client exists, and the
orchestrator service it describes now exists too — but it does not yet run in an enclave.
Read [privacy model §2](../02-privacy-model.md) before describing anything as
hardware-protected.

**Read [0010](0010-four-on-chain-transactions-is-the-floor.md) before you try to make the
flow cheaper.** It records why the pipeline puts four transactions on Solana and why
neither of the two obvious merges is allowed: merging steps 1 and 3 publishes the A→F edge
the product exists to hide, and merging steps 4 and 5 spends MagicBlock's fee budget on
our burn. It also records how the user-facing count went from two signatures to one
approval without touching either.

## Vocabulary: four legs became seven steps

ADRs 0002–0007 were written before [ADR-0008](0008-adopt-the-orchestrated-seven-step-pipeline.md)
and use the retired **SHIELD / HOP / UNSHIELD / BRIDGE** names. They are kept in their
original wording — append-only is the point — so translate as you read:

| Old leg      | New step           | Also changed                                             |
| ------------ | ------------------ | -------------------------------------------------------- |
| 1 · SHIELD   | 1 · DEPOSIT        | —                                                        |
| 2 · HOP      | 3 · REDISTRIBUTE   | preceded by 2 · INTENT, which had no four-leg equivalent |
| 3 · UNSHIELD | 4 · UNSHIELD       | signed by the orchestrator, not the user                 |
| 4 · BRIDGE   | 5 · BRIDGE         | targets the **relay**, then 6 · POLL and 7 · FORWARD     |
| "wallet B"   | "the fresh wallet" | derived and held by the orchestrator, never the user     |

Two claims recur in the older ADRs and are **no longer true**: that the flow is
self-custodial, and that a genuinely fresh destination cannot be demonstrated on testnet
(so "the runbook has two paths"). ADR-0008's premise retired both.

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
