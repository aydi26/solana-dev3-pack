# ADR-0008 · Adopt the orchestrated seven-step pipeline

**Status:** Accepted
**Date:** 2026-11-26

> **This ADR replaces the user-signs-everything flow** described in the first version of
> [ADR-0004](0004-fresh-recipient-wallet-strategy.md) and
> [ADR-0006](0006-preflight-is-mandatory.md). Those remain accurate about _why_ the fresh
> wallet must not be funded by the user and _why_ preflight is mandatory; this ADR changes
> _who performs the steps_.
>
> **Two of its costs were answered afterwards by
> [ADR-0009](0009-run-the-orchestrator-in-a-tee.md):** "the orchestrator is not in an
> enclave" (below) and the "run the orchestrator inside a TEE" alternative dismissed at
> the end of this document. ADR-0009 found an option on this timeline — Phala Cloud /
> dstack on Intel TDX, attested on Solana — and is accepted. Read it before acting on
> either passage. It is **not yet deployed**, so the custody and trust costs listed here
> are still the truth today.
>
> **One count below has been refined by
> [ADR-0010](0010-four-on-chain-transactions-is-the-floor.md) (2026-11-27).** "The user
> signs two things" remains exactly true of the **chain** — steps 1 and 3 are two separate
> Solana transactions and merging them would publish the A→F edge — but the user now
> approves them in **one** wallet popup, via `signAllTransactions`. Read "signs twice"
> below as "two transactions, one approval". ADR-0010 also records why steps 4 and 5 may
> not be merged, which this ADR never stated.

## Premise: the user is paying themselves

This governs everything below, so it goes first.

**The destination is the user's own HyperCore account.** The use case is a trader who
wants to fund the account they already trade from, without the funding wallet becoming
publicly attached to it. Payroll and treasury variants exist, but the core flow is
self-to-self.

Three consequences, each of which retires a problem the earlier design treated as
central:

| Earlier concern                                         | Under this premise                                                                                                                                      |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "The destination may not exist on HyperCore"            | **It exists.** The user already trades from it.                                                                                                         |
| "Hyperliquid charges 1 USDC to activate a new account"  | **Not charged.** The account is not new.                                                                                                                |
| "A fresh destination cannot be demonstrated on testnet" | **Not a real scenario.** The honest demo uses the presenter's own account, which exists on mainnet and is therefore accepted by Circle's testnet quote. |

PREFLIGHT does not become pointless — it still catches a mistyped address, and a typo is
exactly the input that triggers an unrecoverable silent failure. But it moves from
_product blocker_ to _safety net_, and the
[runbook](../04-demo-runbook.md)'s two-demo-path problem **dissolves**: the testnet path
is now fully honest rather than a concession.

What does **not** go away is the privacy reason for the forward step. If the bridge names
the user's HyperCore account directly, an observer sees "a wallet that exited the privacy
pool deposited _N_ USDC into account X". They cannot tell which depositor that was, which
is the property we want — but they can tell that X was funded through the pool, and for
how much. Routing through a relay and forwarding internally removes even that.

## Context

The project's design derives from a working implementation of the same idea on a
different stack: an EVM vault contract, a confidential orchestrator running in a
hardware enclave, and a two-hop destination. That implementation shipped and worked
end to end.

The first version of this repository reinterpreted the idea as a **four-leg,
user-signed flow**: the user signs a deposit, a confidential transfer to a wallet they
generate, a withdrawal, and a bridge. Self-custodial throughout, no service to operate.

That reinterpretation lost three things that were load-bearing in the original:

1. **The intent.** In the original, the user submits the destination _to the
   confidential component_, encrypted. It never appears in a transaction the user signs.
   In the four-leg flow the destination is encoded in `hookData` inside a public Solana
   transaction — so the A↔B link is hidden but **the destination is not**. That is a real
   privacy regression, and it was not advertised.

2. **The orchestrator.** In the original, one component generates the fresh wallet, moves
   the funds to it, gives it gas, bridges it, waits, and forwards. The user performs
   exactly one action: the deposit. The four-leg flow pushes all of that onto the user,
   which is both worse UX and worse privacy — every signature the user produces is
   another artifact tied to their key.

3. **The two-hop destination.** The original bridged to a wallet _it_ controlled and then
   performed a HyperCore-internal transfer to the real destination. That is what keeps the
   destination off the source chain, and it is what sidesteps the forwarding service's
   existence requirement.

The decision is to go back to the original shape.

## Decision

Adopt the original's pipeline, step for step, adapted to Solana only where the platform
forces it.

|   # | Step             | Who acts            | Mechanism                                                                                                      | Public?            |
| --: | ---------------- | ------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------ |
|   1 | **DEPOSIT**      | user                | deposit USDC into the private rollup, min 5 USDC                                                               | yes                |
|   2 | **INTENT**       | user → orchestrator | `{ destination, amount }` over TLS; orchestrator generates the fresh wallet pair and returns its Solana pubkey | **no**             |
|   3 | **REDISTRIBUTE** | user                | confidential rollup transfer, pool → fresh wallet, inside TDX                                                  | **no**             |
|   4 | **UNSHIELD**     | orchestrator        | fresh wallet withdraws to the Solana base layer, gasless                                                       | yes                |
|   5 | **BRIDGE**       | orchestrator        | fresh wallet burns via CCTP V2; `cctp-forward` names the **relay** (see below)                                 | yes                |
|   6 | **POLL**         | orchestrator        | `waitForCredit` on the relay's HyperCore account                                                               | —                  |
|   7 | **FORWARD**      | orchestrator        | `usdSend` from the relay → the user's own account                                                              | HyperCore-internal |

The user signs **two** things: the deposit and the redistribute. Everything after step 3
is the orchestrator's job, exactly as in the original.

### Why seven steps and not six

The original's vault held real ERC-20 USDC, so `redistribute` moved spendable tokens
directly. On Solana the confidential balance lives _inside_ the rollup and must be
withdrawn to the base layer before CCTP can burn it. **UNSHIELD is a platform tax, not a
design choice.** It is the one step with no counterpart in the original.

### The fresh wallet is a pair

The original's fresh wallet was a single EVM keypair that burned on Arbitrum _and_ signed
the EIP-712 `usdSend`. On Solana those are two different curves, so the orchestrator
generates two keys per flow:

- a **Solana keypair** — receives the redistribute, performs UNSHIELD and the CCTP burn;
- an **EVM key** — owns the HyperCore account that receives the bridge, and signs the
  `usdSend` in step 7. **Drawn from the pre-activated relay pool, not generated**, for
  the reason in "the relay pool" below.

Both are held only by the orchestrator and neither is ever shown to the user. The Solana
half is generated per flow and discarded; the EVM half is rotated.

### What we chose not to port

**The vault contract.** The earlier implementation held funds in an on-chain vault that
tracked each depositor's balance, and gave the orchestrator a role to move funds out of
it. We use the MagicBlock private rollup as
the pool instead, so **there is no custom Solana program** — see
[ADR-0005](0005-typescript-monorepo.md), whose reasoning this choice confirms rather than
contradicts.

The consequence is that the authority for step 3 differs: the original's orchestrator
pulled funds from the vault under a privileged on-chain role; ours cannot, so **the user signs
the redistribute** into the orchestrator's fresh wallet. Same on-chain effect, same
confidentiality, different signer.

## Consequences

**What we regain.**

- **The destination leaves the public record entirely.** It travels in the intent and in
  the `usdSend`, never in a Solana transaction. This is the single biggest privacy gain
  over the four-leg flow.
- **The user signs twice instead of four times.** Fewer artifacts tied to their key, and
  a far better demo. _(Since 2026-11-27 those two signatures are collected in a single
  wallet approval — two transactions, one popup. See
  [ADR-0010](0010-four-on-chain-transactions-is-the-floor.md).)_
- **The gas problem dissolves.** The orchestrator owns the fresh wallet, so funding its
  gas is not a privacy question at all — it is just the orchestrator paying for its own
  transaction. [ADR-0004](0004-fresh-recipient-wallet-strategy.md)'s rule survives in a
  simpler form: _the user's wallet never funds the fresh wallet_, which is now automatic.
- **Step 5's silent-failure risk is controllable.** The bridge targets an account the
  orchestrator owns, not the user's. Combined with a pre-activated relay pool (below),
  PREFLIGHT stops being a hope and becomes a property.

**What it costs — and this is not small.**

- **Custody moves to the orchestrator at step 3.** Once the user signs the redistribute,
  the funds are in a wallet only the orchestrator holds. If it dies mid-flow, the user
  cannot recover without us. **The self-custody claim in the README must be removed**, and
  [the privacy model](../02-privacy-model.md) must gain the orchestrator as a trusted
  component.
- **No `emergencyWithdraw`.** The original's vault tracked `deposits[msg.sender]`, so a
  user could always reclaim if the enclave was down. We have no vault and therefore no
  equivalent. This is the sharpest gap in the design and it is tracked as **OQ-6**. A
  mainnet demo without an answer here is irresponsible.
- **The orchestrator is not in an enclave.** The original ran inside SGX, so even its
  operator could not read the depositor→destination mapping. MagicBlock's TDX protects the
  _rollup's_ execution, not our Node process. **Our orchestrator is a plainly trusted
  server, which is weaker than the original**, and the privacy model must say so in those
  words.
- **Two services to keep alive** — the orchestrator and its EVM signer — where the
  four-leg flow needed none.

### The relay pool, and the irony of it

Here the existence rule bites us from the opposite direction.

Step 5 bridges to the fresh wallet's **own** HyperCore account, which is brand new. The
user's destination exists; the fresh intermediate does not. The original did not hit this
because it used Hyperliquid's own bridge contract, which credits any address — CCTP's
forwarding service does not.

So the one account in this pipeline that cannot receive a CCTP deposit is the one we
created ourselves. The resolution is a **pool of N pre-activated EVM accounts**, rotated
per flow instead of generated per flow:

- activated once, 1 USDC each, permanently existing;
- rotation approximates the original's fresh wallet and stops any single account from
  accumulating the full set of destinations;
- N grows with usage. **N = 1 is enough for a demo**, and the honest framing is then
  "one relay today, rotation next".

The EVM half of the fresh wallet pair therefore comes _from the pool_ rather than being
generated. The Solana half is still generated per flow — nothing constrains it.

**And this is the step worth questioning if time runs short.** Because the user's
destination exists, step 5 _could_ name it directly and steps 6–7 could be dropped
entirely: no relay, no pool, no EVM signer, no second service. The cost is the leak
described in the premise — an observer learns that account X was funded through the pool,
and for how much. That is a materially weaker but still useful product, and it is a
one-line change to `hookData`.

Keep the relay. But know that it is the first thing to cut, and that cutting it costs one
specific, nameable thing rather than the whole privacy property.

This supersedes [ADR-0007](0007-two-hop-destination-via-hypercore-transfer.md), whose
justification rested on the destination _not_ existing.

## Alternatives considered

**Full fidelity: port the vault contract to Anchor.** Gives back the identical custody model,
`emergency_withdraw`, the orchestrator's on-chain authority, and the batch
`redistribute(address[], uint256[])` that enables multi-recipient mixing. Rejected for
the hackathon on schedule risk: a program plus a CCTP CPI from a PDA, written and tested
in three days, on real money, with no program written to date. **This is the right
post-hackathon direction** and the reason this ADR documents the authority difference
rather than hiding it.

**Keep the four-leg user-signed flow.** Strongest custody story, no service to run,
lowest risk — and it was already built. Rejected because it loses the intent, the
orchestrator, and the off-chain destination, which are the design.

**Run the orchestrator inside a TEE.** The faithful answer to the trust gap. No Solana
ecosystem equivalent of an arbitrary key-holding enclave service was identified on this
timeline. Worth revisiting; it would restore the original's strongest property.
