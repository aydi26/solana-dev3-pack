# ADR-0001 · Record architecture decisions

**Status:** Accepted
**Date:** 2026-11-26

## Context

This is a three-day build on unfamiliar infrastructure, with several non-obvious
decisions already made during preparation. Two specific risks:

1. **Re-litigation.** Under time pressure, somebody reasonably asks "why don't we just
   fund wallet B from wallet A?" The answer takes thirty seconds to explain and five
   minutes to reconstruct from scratch. Multiply by every such question.

2. **Accidental undoing.** Some decisions are load-bearing in a way that is invisible in
   the code. A refactor that "simplifies" the fee-payer plumbing can silently destroy
   the product's entire privacy property. A comment helps; a document the reviewer can
   be pointed at helps more.

The project is also worked on in short bursts across days, often by whoever is free, with
no shared memory of the last session. Someone who can read _why_ a constraint exists will
respect it; someone who only sees the constraint will optimise it away.

## Decision

Record significant decisions as numbered ADRs in `docs/adr/`.

- Written when a choice is non-obvious, expensive to reverse, or likely to be
  questioned.
- **Append-only.** A superseded ADR is marked superseded, never edited to reflect the new
  decision.
- Referenced from code comments where the constraint actually bites, so a reader of
  `wallet.ts` finds the reasoning without knowing the docs exist.

## Consequences

**Good.** Decisions survive the people who made them. Code review can point at a
document instead of re-arguing. The PR template can require an ADR when a decision was
made. Whoever picks the work up cold has the reasoning, not just the rules.

**Cost.** Ten minutes per ADR. Acceptable.

**Risk.** ADRs that drift from reality are worse than none, because they are trusted.
Mitigated by append-only discipline and by the PR template's "new ADR added" checkbox.

## Alternatives considered

**Nothing — rely on code comments.** Comments explain local mechanics well and
cross-cutting rationale badly. The A-never-funds-B rule touches five files; it needs one
home.

**A single DECISIONS.md.** Simpler, but it grows into an unreadable wall and invites
editing history rather than appending to it. Numbered files make superseding natural.

**Git commit messages.** Good for the _what_, poor for the _why_ at this altitude, and
nobody reads `git log` when they are tired.
