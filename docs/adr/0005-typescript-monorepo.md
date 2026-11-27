# ADR-0005 · TypeScript pnpm monorepo, no custom on-chain program

**Status:** Accepted
**Date:** 2026-11-26

## Context

Three days, a Solana hackathon, and a product that composes three external systems
(MagicBlock, Circle CCTP, Hyperliquid) plus a wallet and a UI.

Two orthogonal choices to make:

1. **Do we write a Solana program?** It is a Solana hackathon; Rust and Anchor are the
   expected stack.
2. **How is the code organised?**

## Decision

**No custom on-chain program.** Lethe is pure client-side orchestration over
existing infrastructure.

**A TypeScript pnpm monorepo** with one package per external system, one orchestration
package, and apps on top:

```
apps/{cli,web} → packages/core → packages/{magicblock,cctp,hyperliquid} → packages/config
```

Dependencies point **inward only**. A client package must never import `core`.

## Consequences of skipping the program

**Good.**

- **No audit surface.** A program we wrote in three days, handling other people's USDC,
  demoed live with real money, is irresponsible. We would not trust it; nobody should.
- Nothing to deploy, no program upgrade authority to manage, no on-chain state to
  migrate.
- **All the interesting work is the composition.** The hard parts of this project are
  the hook-data byte layout, the silent-failure guardrail, the fee stack, and the gas
  problem from [ADR-0004](0004-fresh-recipient-wallet-strategy.md). None of them need a
  program.
- Everything is testable offline with an injected `fetch`, so CI is fast and
  deterministic.

**Costs.**

- **It is a Solana hackathon, and we are not writing Rust.** A fair objection. The
  answer: the product is a Solana-native privacy primitive composed from Solana
  infrastructure — MagicBlock ERs, SPL tokens, CCTP's Solana programs. Rust is a means,
  not the point. We should be ready to say that clearly, because someone will ask.
- We inherit upstream bugs and cannot patch them.
- `gasless` and the sponsor fee payer are the only fee mechanisms available to us; a
  custom program could have done something cleverer.

**Reconsider if** a judge-facing differentiator genuinely requires on-chain logic — for
instance using Magic Actions to trigger the CCTP burn from inside the enclave, which
would remove the public UNSHIELD step entirely. That is the most architecturally
interesting idea in the project and firmly post-hackathon work. See
[the roadmap](../07-roadmap.md).

**Confirmed, not contradicted, by [ADR-0008](0008-adopt-the-orchestrated-seven-step-pipeline.md):**
the pipeline it adopts uses the MagicBlock private rollup as the pool rather than porting
the earlier implementation's vault contract, so there is still no custom Solana program.
[ADR-0009](0009-run-the-orchestrator-in-a-tee.md) also answers the "no Rust" objection
without softening it: we consume the Solana Foundation's confidential-compute verifier
rather than writing a program.

## Consequences of the monorepo shape

**Good.**

- **One package per external system** means one place to look when something upstream
  breaks, and one place to fix it. During a hackathon, "which of four systems is
  failing?" is the most common question; `cli doctor` answers it because each client is
  separable.
- Each client is independently unit-testable with an injected `fetch`. No network in CI.
- `config` depends on nothing and imports no SDK, so it stays usable from a browser
  bundle.
- Inward-only dependencies mean `core` is the single home for sequencing and guardrails.
  There is no second place for a "is preflight done?" check to hide.
- The CLI and the web app share `runFlow` through an injected `submit`, so there is no
  duplicated flow logic between terminal and browser.

**Costs.**

- More files than a single `src/`. Real, and worth it the first time someone asks "where
  does the fee math live?"
- `tsc --build` project references need the `references` array kept in sync. Annoying
  once, then invisible.
- `workspace:*` versions require pnpm.

## Alternatives considered

**An Anchor program plus a TypeScript client.** The expected hackathon shape. Rejected
because the program would exist to look appropriate rather than to do anything — and it
would carry fund-safety risk for the privilege.

**A single flat TypeScript package.** Fewer files, faster to start. Rejected because the
"which system is broken?" question has no clean answer when all four clients share a
module, and because `config` would end up importing Solana SDKs and become unusable in
the browser.

**Rust CLI plus TypeScript web.** Two implementations of the flow logic, which is two
places for the preflight gate to be forgotten. Not at this timescale.

**Turborepo or Nx.** Caching we do not need at this size. `pnpm -r` and `tsc --build`
are sufficient and have no configuration to debug.
