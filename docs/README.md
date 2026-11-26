# Documentation

Read in this order if you are new. Jump straight to §3 if you are picking up work.

| #   | Document                                            | Read it when                                             |
| --- | --------------------------------------------------- | -------------------------------------------------------- |
| —   | [Project README](../README.md)                      | You want to know what this is                            |
| —   | [CLAUDE.md](../CLAUDE.md)                           | You are an AI agent, or you want the rules in one page   |
| 1   | [Architecture](01-architecture.md)                  | You need to know how the legs fit together               |
| 2   | [Privacy model](02-privacy-model.md)                | **Before you claim anything about privacy**              |
| 3   | [Open questions](03-open-questions.md)              | **Before you plan work** — four unknowns gate everything |
| 4   | [Demo runbook](04-demo-runbook.md)                  | Before 29 November, and before any mainnet run           |
| 5   | [Glossary](05-glossary.md)                          | A term is unfamiliar                                     |
| 6   | [External references](06-external-references.md)    | You need to know where a number came from                |
| 7   | [Roadmap](07-roadmap.md)                            | You are deciding what to build next                      |
| —   | [ADRs](adr/)                                        | You want to know why a decision was made                 |
| —   | [apps/orchestrator](../apps/orchestrator/README.md) | You are building steps 2 and 4–7                         |

## Start with ADR-0008

[ADR-0008](adr/0008-adopt-the-orchestrated-seven-step-pipeline.md) defines the seven-step
pipeline the whole repository is organised around, and the premise that governs it: **the
user is funding their own Hyperliquid account.** Several earlier docs were written before
that premise was explicit and treated "the destination might not exist" as a central
problem. It is not. If you find a doc that still does, it is stale — fix it.

## The two documents that stop mistakes

**[Open questions](03-open-questions.md)** — four things we do not know, each with a
matching spike. Anything marked ❓ is not a known quantity. Do not write it into a
pitch, a README, or a plan until the spike has run and the result is recorded there.

**[Privacy model](02-privacy-model.md)** — what the flow actually hides, and the five
side channels that can undo it. This is a privacy product; overclaiming is the one
failure mode that matters more than a bug.

## Keeping docs honest

Docs drift from code within hours on a hackathon timeline. Two mechanisms fight that:

1. **Same-PR rule.** If a change alters a verified constant, a trust assumption, or the
   shape of the flow, the matching doc changes in the same PR. Enforced by the
   [PR template](../.github/pull_request_template.md) checklist.
2. **Sourced constants.** Every address and fee in
   [`packages/config`](../packages/config/src/addresses.ts) carries a `@source` and a
   confidence level, cross-referenced in
   [external references](06-external-references.md). A number with no source is a guess
   and should be treated as one.
