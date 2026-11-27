# Documentation

Read in this order if you are new. Jump straight to §3 if you are picking up work.

| #   | Document                                            | Read it when                                            |
| --- | --------------------------------------------------- | ------------------------------------------------------- |
| —   | [Project README](../README.md)                      | You want to know what this is                           |
| —   | [CLAUDE.md](../CLAUDE.md)                           | You are an AI agent, or you want the rules in one page  |
| 1   | [Architecture](01-architecture.md)                  | You need the seven steps and how they fit together      |
| 2   | [Privacy model](02-privacy-model.md)                | **Before you claim anything about privacy**             |
| 3   | [Open questions](03-open-questions.md)              | **Before you plan work** — six unknowns gate everything |
| 4   | [Demo runbook](04-demo-runbook.md)                  | Before any run, devnet or otherwise                     |
| 5   | [Glossary](05-glossary.md)                          | A term is unfamiliar                                    |
| 6   | [External references](06-external-references.md)    | You need to know where a number came from               |
| 7   | [Roadmap](07-roadmap.md)                            | You are deciding what to build next                     |
| —   | [ADRs](adr/)                                        | You want to know why a decision was made                |
| —   | [apps/orchestrator](../apps/orchestrator/README.md) | You are building steps 2 and 4–7                        |

## The state of the pipeline, in one line

**It does not run end to end yet.** Step 5's instruction assembly is unimplemented
(**OQ-2**) and steps 2, 6 and 7 live in an orchestrator that does not exist. Devnet is
the only supported target; mainnet is gated on **OQ-6**. No doc here may read otherwise.

Two consequences that are easy to state wrongly: **the orchestrator does not run in an
enclave yet**, and **without steps 6 and 7 the user's destination is still public on
Solana**, encoded in `hookData` exactly as in the four-leg flow.
[Privacy model §7](02-privacy-model.md) lists which sentences those two facts forbid.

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

ADR-0009 is **accepted, not shipped**. The decision is made and the TDX client exists;
the orchestrator does not yet run in an enclave. Until it does,
[privacy model §2](02-privacy-model.md) is the truth and nothing may contradict it.

## The two documents that stop mistakes

**[Open questions](03-open-questions.md)** — six things we do not know, each with a
matching spike. Anything marked ❓ is not a known quantity. Do not write it into a
pitch, a README, or a plan until the spike has run and the result is recorded there.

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
