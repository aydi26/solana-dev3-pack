# What

<!-- One or two sentences. What does this PR do? -->

## Why

<!-- What problem does it solve? Link the issue: Closes #__ -->

## Leg

<!-- Which leg of the flow does this touch? Delete the ones that don't apply. -->

- [ ] SHIELD — wallet A deposits into the Private Ephemeral Rollup
- [ ] HOP — confidential A → B transfer inside the enclave
- [ ] UNSHIELD — wallet B withdraws to the Solana base layer
- [ ] BRIDGE — CCTP V2 burn with `cctp-forward` hook to HyperCore
- [ ] PREFLIGHT — recipient-existence safety check
- [ ] None / cross-cutting (tooling, docs, CI)

## Fund safety

<!-- Required. Answer both, even if the answer is "no". -->

**Can this change lose, strand, or misroute USDC?**

**Does every code path that reaches `depositForBurnWithHook` still pass `preflight` first?**

> Reminder: CCTP deposits to a HyperCore address that does not exist fail _silently_.
> `mintRecipient` and `destinationCaller` must both be the `CctpForwarder` address on
> HyperEVM — never the user's address.

## Privacy impact

<!-- Required. "No privacy impact" is a fine answer when it's true — but say it on purpose. -->

**Does this create, or make inferable, any link between wallet A and wallet B?**

<!-- Consider: on-chain transactions, gas payment, timing correlation, amount
     correlation, log output, API request metadata, UI telemetry. -->

**Does this change a claim in `docs/02-privacy-model.md`?** If yes, that doc is updated
in this PR.

## Verification

<!-- How do you know this works? Be specific. -->

- [ ] `pnpm verify` passes locally
- [ ] New pure logic has unit tests
- [ ] Tested against devnet / testnet — paste signatures or output below
- [ ] Not network-tested (explain why that's acceptable)

```
<!-- transaction signatures, CLI output, API responses -->
```

## Docs

- [ ] No doc change needed
- [ ] `docs/03-open-questions.md` updated (a ❓ moved, with evidence)
- [ ] `docs/06-external-references.md` updated (new source cited)
- [ ] `docs/02-privacy-model.md` updated (trust assumption changed)
- [ ] New ADR added under `docs/adr/` (a decision was made)
- [ ] `.env.example` updated (new env var)
- [ ] `CONTEXT.md` "Known traps" updated (we learned something painful)

## Checklist

- [ ] Branch name follows `<type>/<scope>-<slug>`
- [ ] Commits follow Conventional Commits
- [ ] No secrets, keypairs, or `.env` committed
- [ ] No reference to any predecessor or prior-art project anywhere in the diff
- [ ] Amounts are integers in base units, not floats
