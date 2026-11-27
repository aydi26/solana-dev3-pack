# ADR-0004 · Wallet B is fresh, unfunded, and sponsor-paid

**Status:** Accepted
**Date:** 2026-11-26

> **This is the decision the product hinges on.** If you read one ADR, read this one.
> It is also the decision most likely to be accidentally undone by a reasonable-looking
> change.
>
> **Amended by [ADR-0008](0008-adopt-the-orchestrated-seven-step-pipeline.md), which
> changed who performs the steps.** The rule below — _the user's wallet never funds the
> fresh wallet_ — survives intact and is now automatic, because the orchestrator owns the
> fresh wallet and is simply paying for its own transaction. Translate as you read:
> "wallet B" is the fresh wallet, derived and held by the orchestrator; the leg table is
> steps 1, 3, 4 and 5; and the user signs only steps 1 and 3.
>
> One claim here is **no longer true**: the flow is not self-custodial. Custody moves to
> the orchestrator at step 3. See [the privacy model](../02-privacy-model.md).
>
> **The lever this ADR rests on has now been exercised, 2026-11-27.** A devnet
> `simulateTransaction` of the real `depositForBurnWithHook` — fee payer
> `GxVQ1n7DXnb…`, burn authority `75AjMdh7Gn1T…`, two different accounts — returned
> `err: null` in 44,232 compute units. **A sponsor fee payer distinct from the burn
> authority is accepted by this instruction's account layout**, which was the open
> question that could have forced the user's wallet to fund the fresh wallet. Evidence in
> [OQ-2](../03-open-questions.md#oq-2--can-we-build-and-land-depositforburnwithhook-from-solana-).
> `FlowEngine.submitBridge` implements it and asserts the fresh wallet is never the fee
> payer; no burn has landed yet.

## Context

The flow needs two wallets:

- **Wallet A** — the user's funded wallet. Performs SHIELD. Publicly known.
- **Wallet B** — receives the private HOP, then performs UNSHIELD and BRIDGE.

For the product to mean anything, **there must be no public on-chain link between A and
B.** That is the entire value proposition.

But wallet B must sign two Solana transactions, and **Solana transactions cost SOL.** A
freshly generated keypair has none.

The obvious fix is to send wallet B some SOL. And the obvious source is wallet A.

**That single transaction destroys the product.**

```
A ──0.01 SOL──▶ B        ← public, permanent, trivially discoverable
A ──deposit───▶ [pool]
    [pool] ───▶ B
B ──bridge────▶ HyperCore

Observer: "A funded B. A and B are the same person. The pool changed nothing."
```

Every privacy measure upstream — the enclave, the confidential transfer, the whole
architecture — is undone by one 0.01 SOL transfer. The cryptography is irrelevant if the
gas payment reconstructs the edge.

This is not a hypothetical failure mode. It is the single most natural thing for a
developer to do when a transaction fails with "insufficient funds for fee", and it fails
_silently_ in the sense that nothing breaks — the flow works perfectly and provides no
privacy.

## Decision

**Wallet B is generated fresh for every run, holds zero SOL, and never receives any.**

Fees are paid by sponsors that are not wallet A:

| Leg          | Who signs | Who pays                    | Mechanism                                         |
| ------------ | --------- | --------------------------- | ------------------------------------------------- |
| 1 · SHIELD   | wallet A  | wallet A                    | normal — A is public anyway                       |
| 2 · HOP      | wallet A  | MagicBlock sponsor          | `gasless: true`, 0.2 USDC                         |
| 3 · UNSHIELD | wallet B  | MagicBlock sponsor          | `gasless: true`, fee from the ephemeral balance   |
| 4 · BRIDGE   | wallet B  | dedicated sponsor fee payer | Solana lets the fee payer differ from the signers |

Leg 4 is the key insight: **on Solana, the fee payer need not be a signer of the
instruction.** Wallet B can authorise a burn of its own USDC while a completely separate
account pays for the transaction. No SOL ever reaches B.

### Sponsoring the gas IS the service

This is not a workaround for an awkward constraint. **Providing the gas is a core part
of what Lethe offers**, and it should be described that way in the product and the
pitch.

A fresh, unfunded wallet is the only kind of wallet that gives you real privacy — and it
is also, without help, completely unusable. Every other approach to funding it
reintroduces a link: the user's own wallet (the link we are removing), an exchange
withdrawal (KYC and manual work), a faucet (devnet only). The gas sponsor is what makes
a genuinely fresh wallet _work_. Remove it and the product is a thought experiment.

So the service is two things, not one:

1. a confidential hop between two wallets, and
2. **the gas that lets the destination wallet exist at all.**

### Fee payer, not funding — the distinction matters

There are two ways to "provide the gas", and only one is correct.

|     | Mechanism                                       | On-chain footprint                                                                                                     |
| --- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| ❌  | Sponsor sends SOL to B, B pays its own fee      | **Two** transactions: `sponsor → B`, then B's transaction. Leaves SOL dust in B. Requires guessing the fee in advance. |
| ✅  | Sponsor is the **fee payer** on B's transaction | **One** transaction, co-signed by B (as burn authority) and the sponsor (as fee payer). No SOL ever touches B.         |

Both publicly link the sponsor to B, which is fine — see below. But the fee-payer form is
strictly better: half the transactions, no dust, no fee estimation, and nothing for a
future `assertWalletBUnfunded` check to trip over.

Concretely: build the transaction with `feePayer = sponsor.publicKey`, have wallet B sign
as the instruction's authority, have the sponsor sign as fee payer, submit. This is the
standard Solana relayer pattern.

One operational consequence: **the sponsor must be online to co-sign.** For the hackathon
it is a local keypair, which is trivial. For a real deployment it is a signing service,
and that service sees every wallet B — the same trust position MagicBlock already holds
for legs 1–3.

### Open: who pays the sponsor?

Sponsoring gas costs SOL, and **we cannot bill wallet B in SOL — it has none.** That is
the whole point. So the sponsor's cost has to come out of the USDC in flight, which is
exactly what MagicBlock does with its flat 0.2 USDC relay fee.

For leg 4 we currently subsidise it: the sponsor spends SOL and recovers nothing. Fine
for a demo with a local keypair; not a product. The fix is to deduct a gas allowance from
the USDC during the HOP or UNSHIELD, before wallet B ever needs it — but that is a day-3+
concern and is **not** on the hackathon critical path. Recorded here so nobody rediscovers
it as a surprise.

### Enforcement, not convention

A rule this easy to break needs mechanical defences:

1. **`checkGuardrails` refuses to start** if neither gasless mode nor a sponsor fee payer
   is configured. There is no third option, and "wallet A pays" is not on the list.
2. **`assertWalletBUnfunded` throws** if wallet B holds _any_ lamports. A fresh keypair
   has zero; any balance means somebody funded it, and we cannot tell from here whether
   that somebody was A — so we refuse. This catches a manual `solana transfer` by a tired
   human at 3 a.m.
3. **`cli doctor` reports the fee strategy** as a named check, so a misconfiguration is
   visible before a run, not during one.
4. **A fresh keypair every run** by default. `LETHE_WALLET_B_KEYPAIR_PATH` exists
   only for debugging; reuse accumulates a history that can be correlated across flows.
5. **Generated keypairs are backed up** to `.lethe/wallets/` (gitignored). A flow
   that dies after the HOP leaves funds in a private balance whose key existed only in
   memory — unrecoverable for an extremely silly reason.

## Consequences

**Good.** The privacy property actually holds. Wallet B has no on-chain history
whatsoever before its withdrawal — which is the most legible possible proof during a
demo: open an explorer, show an address created four minutes ago, show that nothing
connects it to wallet A.

**The sponsor is publicly linked to every wallet B it pays for.** This sounds like a leak
and is in fact the point: being linked to _all_ of them reveals nothing about _which_ A
maps to _which_ B. The sponsor is an anonymity set. The more flows it sponsors, the
better that set gets.

**The sponsor must not be linked to wallet A.** An `A → sponsor → B` chain is just a
slower `A → B`. So:

- Never fund the sponsor from wallet A.
- In production, the sponsor is shared infrastructure serving many users — which is
  exactly where its anonymity-set property comes from.
- [The runbook](../04-demo-runbook.md) calls this out as a pre-demo checklist item,
  because it is what a sceptical judge will check.

**Costs.**

- 0.2 USDC per gasless operation. Up to 0.6 USDC across three legs — material on a small
  transfer, which is why `checkGuardrails` enforces the 0.5 USDC minimum.
- One more funded wallet to operate.
- Depends on MagicBlock's gasless mode working on devnet — [OQ-1](../03-open-questions.md).
- If the sponsor runs dry mid-flow, the run fails at leg 3 or 4. Funds stay safe
  (`b-private` or `wallet-b`) but the flow stalls. `doctor` checks the sponsor balance.

## Alternatives considered

**Fund wallet B from wallet A.** Destroys the product. Not a trade-off; a bug.

**Fund wallet B from a CEX withdrawal.** Works — CEX withdrawals are a large anonymity
set. Rejected because it requires the user to have a KYC'd exchange account and to do
manual work per flow, which is most of what we are trying to remove.

**Fund wallet B from a faucet.** Devnet only. No mainnet path, so it cannot be the
design.

**Have wallet B withdraw a little USDC and swap it for SOL.** Adds a swap, a DEX
interaction, and more public transactions from B. Does not solve the bootstrap: B needs
SOL to perform the swap in the first place.

**Durable nonces or a fee-payer relayer service of our own.** The right answer at scale
and over-engineering for three days. MagicBlock's gasless mode plus a sponsor keypair
already achieves it.

**Let wallet B be a wallet the user already controls.** Removes the gas problem entirely
— and removes the privacy, because any wallet with history has a funding source that
leads somewhere. The freshness _is_ the feature.
