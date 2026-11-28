# ADR-0010 · Four on-chain transactions is the floor; one wallet approval is the ceiling

**Status:** Accepted — for the CCTP route. The devnet filler route
([ADR-0011](0011-filler-settlement-route-for-devnet.md)) merges steps 1 and 3 into one
`base → base` private transfer, which this ADR's argument does not cover.
**Date:** 2026-11-27

> Records a decision that was already load-bearing in the code and nowhere in the docs.
> It exists because both halves of it look like obvious inefficiencies to a reader who
> has not been told why they are there, and one of them is the whole product.

## Context

The pipeline of [ADR-0008](0008-adopt-the-orchestrated-seven-step-pipeline.md) puts four
transactions on Solana:

|   # | Step             | Signed by                           | Fee paid by        |
| --: | ---------------- | ----------------------------------- | ------------------ |
|   1 | **DEPOSIT**      | the user's wallet A                 | MagicBlock's relay |
|   3 | **REDISTRIBUTE** | the user's wallet A                 | MagicBlock's relay |
|   4 | **UNSHIELD**     | the fresh wallet                    | MagicBlock's relay |
|   5 | **BRIDGE**       | fresh wallet + sponsor + event data | **our sponsor**    |

Steps 2, 6 and 7 touch no chain. So four transactions, two of which the user approves.

Two reductions suggest themselves to anyone looking at that table, and both arrive with a
plausible argument attached:

**"Merge 1 and 3."** Both are authorised by wallet A, seconds apart, and merging them
would halve the user's signing burden and remove a failure window.

**"Merge 4 and 5."** Both are authorised by the fresh wallet, and a withdraw immediately
followed by a burn of the same balance is naturally one atomic action — which would also
remove the moment where USDC sits in a visible base-layer account.

Both are wrong, for different reasons, and the second one is wrong in a way that is
invisible until you read who pays. Meanwhile the real UX cost — **two wallet popups** —
has a solution that costs neither.

## Decision

### Four on-chain transactions is the floor. Do not reduce it.

**Steps 1 and 3 must not be merged.** A single Solana transaction signed by wallet A that
both deposits into the pool and transfers to the fresh wallet puts the **A → F edge inside
one transaction**, in the clear, permanently. That edge is the only thing this product
hides. Everything else in the repo — the TDX rollup, the sponsor fee payer, the relay, the
`assertWalletBUnfunded` check, ADR-0004's entire rule — exists to keep that edge off the
chain. Merging the two steps publishes it in the name of saving a signature.

The two transactions stay separate **on chain**, and the privacy property is exactly the
separation. It is not a sequencing detail; it is the deliverable.

**Steps 4 and 5 must not be merged.** The withdraw is _built by MagicBlock_ and fee-paid
by **their** gasless relay: `buildWithdraw({ gasless: true, feeBalance: "ephemeral" })`
returns an unsigned transaction whose fee payer is the relay, not us. Appending our CCTP
burn to that transaction would therefore make **MagicBlock's sponsor pay for our burn** —
helping ourselves to a third party's fee budget — and it would hand the fresh wallet's
burn to a transaction whose fee payer we do not control.

It would also void a guard that is in the code for this exact class of mistake.
`signBuiltTransaction(..., { mustNotPayFees: fresh.publicKey.toBase58() })` in
[`apps/orchestrator/src/solana.ts`](../../apps/orchestrator/src/solana.ts) refuses to sign
any built transaction whose fee payer is the fresh wallet, because the fresh wallet holds
no SOL and must never be given any (ADR-0004). A merged 4+5 transaction has a fee payer
that is neither the fresh wallet nor our sponsor, so the guard would pass while the
invariant it protects — _the orchestrator pays for everything it signs_ — quietly stopped
holding.

The burn therefore gets its own transaction, built by us, with **our sponsor as fee
payer**, signed by sponsor + fresh wallet + the throwaway `messageSentEventData` keypair.
That is `FlowEngine.submitBridge` in
[`apps/orchestrator/src/engine.ts`](../../apps/orchestrator/src/engine.ts), and it asserts
the fee payer is not the fresh wallet rather than trusting the shape of the function.

### The user-facing count drops from two signatures to one approval

The thing worth optimising was never the transaction count — it was the number of times a
wallet interrupts the user. That goes from two to **one**, without merging anything:

1. `POST /v1/flows/:flowId/transactions` builds **both** transactions server-side and
   returns them base64, each with its `version`, `sendTo`, `requiredSigners` and
   blockhash.
2. The browser deserialises both and calls the wallet adapter's **`signAllTransactions`**
   once. One popup, two signed transactions.
3. `POST /v1/flows/:flowId/submit` submits the DEPOSIT, persists its signature **before**
   waiting, confirms it on the base layer, and only then submits the REDISTRIBUTE —
   because the rollup balance the transfer moves does not exist until the deposit has
   landed.

Implemented in `startFlow` in
[`apps/web/src/lib/orchestrator.ts`](../../apps/web/src/lib/orchestrator.ts) and
[`apps/orchestrator/src/user-transactions.ts`](../../apps/orchestrator/src/user-transactions.ts).

**Two signatures obtained together, submitted apart.** That ordering is what creates the
one new failure mode, and it is handled rather than hoped about:

| Failure                                            | Code                        | Recovery                                                                  |
| -------------------------------------------------- | --------------------------- | ------------------------------------------------------------------------- |
| Step 3's blockhash expired while step 1 confirmed  | `blockhash_expired` (409)   | Re-fetch — the response carries the REDISTRIBUTE **alone** — sign, submit |
| Step 1 submitted and did not confirm in the budget | `deposit_unconfirmed` (504) | Step 3 was deliberately not sent; check the signature before deciding     |

The expiry path asks for **exactly one** more signature, once, and the DEPOSIT is omitted
from the rebuilt response as soon as its signature is on the flow record — otherwise a
retry would deposit the user's USDC twice. A wallet that does not implement
`signAllTransactions` falls back to two `signTransaction` calls and the UI **says so**
(`two-popups`), because a promise of one approval followed by two prompts reads as a
compromised wallet.

## Consequences

**What it buys.**

- The privacy property survives contact with a UX review. The one-popup flow removes the
  motive that would otherwise make "just merge them" keep coming back.
- The fee story stays legible: MagicBlock's relay pays for the three rollup operations it
  builds, our sponsor pays for the one transaction we build. Nobody is free-riding, and
  ADR-0004's rule is enforced at the only place it can be broken.
- Each on-chain step keeps its own signature in the flow record, so a resume knows
  precisely what landed. A merged transaction would collapse two steps into one unknown
  after a crash.

**What it costs.**

- **Four transaction fees instead of two**, and ~0.2 USDC of MagicBlock relay fee per
  gasless operation. Paid by the sponsor and the rollup balance, never by the user's
  wallet funding anything.
- **A failure window between the two submissions.** Both signatures exist before either is
  submitted, so a blockhash can expire in between. Priced in above; it is two error codes
  and one extra signature in the worst case.
- **The sponsor must be funded with SOL**, and funded from a source unrelated to wallet A
  — `A → sponsor → fresh` is just a slower `A → fresh`.

**What it rules out.** Any future "optimisation" that reduces the on-chain count. If a
proposal lowers it below four, it is either publishing the A→F edge or spending someone
else's fees. Both are refusals, not trade-offs.

## Alternatives considered

**Merge steps 1 and 3 into one Solana transaction.** One signature, one fee, no window.
**Rejected — it destroys the product.** The A→F edge becomes a permanent public record
inside a single transaction. There is no partial version of this: the edge is either on
chain or it is not.

**Merge steps 4 and 5 into one Solana transaction.** Atomic, removes the visible
base-layer balance between withdraw and burn, one fee instead of two. **Rejected:** the
withdraw is built and fee-paid by MagicBlock's gasless relay, so the merged transaction
spends their fee budget on our burn and takes the burn's fee payer out of our control —
voiding the `mustNotPayFees` guard's intent. The visible intermediate balance is also not
much of a leak: the UNSHIELD is public anyway, and it is the fresh wallet's, not wallet
A's. Worth revisiting only if MagicBlock's Magic Actions could trigger the burn from the
rollup side, which is listed as future work in [the roadmap](../07-roadmap.md) and is far
too speculative for this build.

**Keep two popups and change nothing.** Honest and zero work. Rejected because the demo is
the deliverable, the fix is one adapter method, and leaving a visible UX cost next to an
"obvious" merge is how the merge eventually happens.

**Sign once with a durable nonce or a session key, submit later.** Would remove the
blockhash-expiry window entirely. Rejected on scope: a nonce account is one more funded
account and one more thing to get wrong on a three-day build, and the expiry path is two
error codes we already have.

**Have the orchestrator sign steps 1 and 3 on the user's behalf.** Zero popups.
Rejected outright: wallet A is the user's own wallet and the orchestrator must never hold
its key. This is not a trade-off worth a sentence anywhere else in the repo.
