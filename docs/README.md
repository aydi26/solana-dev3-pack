# Documentation

Read in this order if you are new. Jump straight to §3 if you are picking up work.

| #   | Document                                            | Read it when                                                           |
| --- | --------------------------------------------------- | ---------------------------------------------------------------------- |
| —   | [Project README](../README.md)                      | You want to know what this is                                          |
| —   | [CONTEXT.md](../CONTEXT.md)                         | You want every rule and known trap in one page                         |
| 1   | [Architecture](01-architecture.md)                  | You need the seven steps and how they fit together                     |
| 2   | [Privacy model](02-privacy-model.md)                | **Before you claim anything about privacy**                            |
| 3   | [Open questions](03-open-questions.md)              | **Before you plan work** — what gates everything is now runs, not code |
| 4   | [Demo runbook](04-demo-runbook.md)                  | Before any run, devnet or otherwise                                    |
| 5   | [Glossary](05-glossary.md)                          | A term is unfamiliar                                                   |
| 6   | [External references](06-external-references.md)    | You need to know where a number came from                              |
| 7   | [Roadmap](07-roadmap.md)                            | You are deciding what to build next                                    |
| 8   | [Deploy](08-deploy.md)                              | You are shipping the web app or the orchestrator                       |
| 9   | [Funding and credentials](09-funding.md)            | **Before a demo** — what must be funded, and by when                   |
| —   | [ADRs](adr/)                                        | You want to know why a decision was made                               |
| —   | [apps/orchestrator](../apps/orchestrator/README.md) | You are building steps 2 and 4–7                                       |

## The state of the pipeline, in one line

**Two routes. The filler route runs end to end on devnet; the CCTP route never has.**

- **Filler** (`LETHE_SETTLEMENT=filler`, devnet) — ✅ completed flows, Solana devnet →
  Hyperliquid testnet, one signature, 6.5 s on the direct variant, re-verified against the
  ledger on 2026-11-29. [ADR-0011](adr/0011-filler-settlement-route-for-devnet.md),
  [ADR-0012](adr/0012-filler-direct-delivery.md).
- **CCTP** (default, the mainnet design) — ⬜ wired, never completed. Its
  `ephemeral → ephemeral` REDISTRIBUTE fails on devnet (**OQ-1**) and no burn has landed
  (**OQ-2**).

So **"it works end to end" is only sayable with the route named.** Devnet is the only
supported target; mainnet is gated on **OQ-6** for both routes. Four unknowns remain:
**OQ-1**, **OQ-3**, **OQ-6**, **OQ-7**. No doc here may read otherwise.

And one property that is true per-flow but **false of the rehearsal accounts**: see
[privacy model §3.6](02-privacy-model.md) before claiming anything about what is on chain.

Say **"wired, not live-verified"** and name what would verify it. "It works" is a
different sentence from "the code is complete", and only the second one is available.

Three consequences that are easy to state wrongly:

- **The orchestrator does not run in an enclave yet.** It exists, which makes that
  sentence more important rather than less.
- **The destination stays out of the burn on the orchestrator path only.** `cli plan` and
  `cli run` still pass the user's own destination into `hookData`.
- **No observer has seen anything either way**, because nothing has been submitted.

[Privacy model §7](02-privacy-model.md) lists which sentences those facts forbid.

## Start with ADR-0008, then ADR-0009

Two decisions reshaped everything, in this order:

| ADR                                                            | What it changed                                                                                                      |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| [0008](adr/0008-adopt-the-orchestrated-seven-step-pipeline.md) | Replaced the four-leg user-signed flow with the **seven-step orchestrated pipeline**. Custody moved to us at step 3. |
| [0009](adr/0009-run-the-orchestrator-in-a-tee.md)              | Put that orchestrator in an **Intel TDX confidential VM** and ECIES-encrypted the intent to an enclave-derived key.  |

ADR-0008 also made the premise explicit: **the user is funding their own Hyperliquid
account.** The destination therefore always exists, PREFLIGHT is a typo catcher rather
than a product blocker, and the existence rule bites on the **relay** instead — the
inverse of the problem earlier docs worried about. If you find a doc that still treats
"the destination might not exist" as current, it is stale; fix it.

ADR-0009 is **accepted, not shipped**. The decision is made, the TDX client exists, and
the orchestrator it describes now exists — but it does not yet run in an enclave. Until it
does, [privacy model §2](02-privacy-model.md) is the truth and nothing may contradict it.

**Then [ADR-0010](adr/0010-four-on-chain-transactions-is-the-floor.md)**, which records
why the pipeline puts four transactions on Solana and refuses to put fewer: merging steps
1 and 3 would publish the A→F edge, and merging steps 4 and 5 would spend MagicBlock's fee
budget on our burn. It also records how the user-facing count became one approval. Read it
before anyone proposes making the flow "simpler".

## The two documents that stop mistakes

**[Open questions](03-open-questions.md)** — the things we do not know, each with a
matching spike. Anything marked ❓ or ⏳ is not a known quantity. Do not write it into a
pitch, a README, or a plan until the spike has run and the result is recorded there. A
merged pull request is not a result; two entries are ⏳ precisely because code landed and
evidence did not.

**[Privacy model](02-privacy-model.md)** — what the flow actually hides, and the five
side channels that can undo it. §7 is the list of sentences we are allowed to use. This
is a privacy product; overclaiming is the one failure mode that matters more than a bug.

## Keeping docs honest

Docs drift from code within hours on a hackathon timeline. Three mechanisms fight that:

1. **Same-PR rule.** If a change alters a verified constant, a trust assumption, or the
   shape of the flow, the matching doc changes in the same PR. Enforced by the
   [PR template](../.github/pull_request_template.md) checklist.
2. **Sourced constants.** Every address and fee in
   [`packages/config`](../packages/config/src/addresses.ts) carries a `@source` and a
   confidence level, cross-referenced in
   [external references](06-external-references.md). A number with no source is a guess
   and should be treated as one.
3. **One vocabulary.** The seven steps in [the glossary](05-glossary.md) are the only
   names for the pipeline. ADRs 0002–0007 predate them and are kept in their original
   wording as a record — see [the ADR index](adr/README.md) for the mapping.
