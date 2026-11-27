# ADR-0006 · PREFLIGHT is a type-level requirement, not a convention

**Status:** Accepted
**Date:** 2026-11-26

> **The type-level mechanism stands; its justification narrowed.**
> [ADR-0008](0008-adopt-the-orchestrated-seven-step-pipeline.md)'s premise — the user is
> funding an account they already trade from — means the destination always exists, so
> PREFLIGHT is a **typo catcher, not a product blocker**. That is not a demotion to a
> convention: a typo is exactly the input that triggers the unrecoverable silent failure
> described below, so every structural defence here still applies.
>
> Translate as you read: "before SHIELD" is before step 1, DEPOSIT; "leg 4" is step 5,
> BRIDGE.

## Context

Circle's documentation, verbatim:

> The recipient address must already exist on HyperCore mainnet.

> Transfers to non-existent addresses fail silently.

"Fail silently" means exactly that. The USDC is burned on Solana. Circle attests. The
forwarder mints on HyperEVM and tries to credit a HyperCore account that does not exist.
There is **no revert, no error event, no refund path, and no recovery.** The money is
gone and nothing anywhere reports a problem.

This is the worst possible failure mode: unrecoverable, silent, and triggered by a
single mistyped character.

Hyperliquid exposes a `preTransferCheck` info endpoint that reports `userExists`. The
check is free, instant, and needs no funds.

So the check must happen. The question is **how to make it impossible to skip.**

A comment saying "always call preflight first" is not an answer. Under time pressure,
someone adds a code path that reaches the burn without it — not maliciously, just by
adding a function that does the obvious thing. The codebase must make that mistake
hard.

## Decision

**Make the preflight result a value that the burn path structurally requires.**

`buildBridgePlan` takes a mandatory `preflight: PreflightProof` parameter:

```ts
export interface PreflightProof {
  recipientExists: true; // the literal `true`, not `boolean`
  checkedAt: string;
}
```

`recipientExists` is typed as the **literal** `true`. A caller cannot satisfy it with a
boolean they happen to have in scope — `recipientExists: someFlag` does not compile.
The only way to obtain a conforming value is from `preflightRecipient`, which produces
it exclusively on a successful existence check and throws otherwise.

Reinforced by:

1. A **runtime check** in `buildBridgePlan` as well, with an explanatory error, because
   TypeScript types vanish at runtime and the CLI parses JSON.
2. **No bypass flag.** No `skipPreflight`, no `force`, no `dangerouslyAllow`. Documented
   in `CLAUDE.md` as rule 2: adding one _is_ a fund-loss bug.
3. A **standalone `cli preflight` command** so the check is cheap to run habitually, and
   a pre-demo checklist item in [the runbook](../04-demo-runbook.md).
4. **PREFLIGHT runs first in the flow** — before SHIELD, not before BRIDGE. A bad
   recipient then costs the user nothing instead of everything.
5. A **unit test** asserting that `buildBridgePlan` throws without a proof. It is the
   most important test in the repository.
6. **`tryPreflightRecipient`** for UI that wants to render a status rather than crash —
   and its failure branch produces no proof, so it cannot leak into a burn.

### The bridge plan is also built before any funds move

`runFlow` builds the full `BridgePlan` right after preflight, before SHIELD. Not because
it has to, but because the plan is what reveals whether the flow can succeed at all —
fees, the 1 USDC activation charge, the testnet cap. Discovering at leg 4 that the amount
is too small to deliver anything, with USDC already sitting in wallet B, is a bad
afternoon. Failing while retreating is still free is better.

## Consequences

**Good.** The unrecoverable failure mode is now unreachable without deliberately
defeating the type system. A new contributor, or an AI agent with no context, cannot
accidentally write the dangerous code path — it does not compile. The error message when
it does fail explains _why_, including the baffling testnet-needs-mainnet rule.

**Costs.**

- Every bridge call needs a network round trip first. Milliseconds, and it runs once per
  flow.
- If Hyperliquid's info API is down, we refuse to bridge. **Correct behaviour** — we
  cannot verify the recipient, so we must not burn. Degrading to "probably fine" would
  defeat the whole design, and `infoRequest` throws rather than defaulting.
- `@lethe/cctp` defines its own minimal `PreflightProof` shape rather than importing
  `@lethe/hyperliquid`, to keep the dependency graph inward-only. The two are
  structurally compatible by design; the hyperliquid version carries extra fields. A
  slight duplication, deliberately chosen over a sideways dependency.

**One residual risk.** `preTransferCheck` returning a malformed response could in
principle be misread. Handled explicitly: a response without a boolean `userExists`
**throws**. It does not default to `false` (a confusing refusal) and certainly not to
`true` (fund loss).

## Alternatives considered

**A comment and a code review habit.** The honest default, and insufficient. Code review
at 3 a.m. on day two does not catch a missing call in a new code path.

**A boolean parameter, `preflightPassed: boolean`.** Trivially satisfied with `true` by
anyone in a hurry. The literal type is the whole point.

**Check inside `buildDepositForBurnWithHookInstruction` instead.** Later is worse: by
then the plan exists and the caller believes they are committed. Checking at plan
construction fails earlier and more cheaply.

**Warn instead of throw.** For a silent, unrecoverable loss, a warning is negligence.
Warnings are for things that might be fine.

**Let the user acknowledge the risk and proceed.** Reasonable for reversible actions.
There is no undo here, and no user is well placed to evaluate "Hyperliquid has never
seen this address" in the moment.
