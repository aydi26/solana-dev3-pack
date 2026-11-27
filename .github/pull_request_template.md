# What

<!-- One or two sentences. What does this PR do? -->

## Why

<!-- What problem does it solve? Link the issue: Closes #__ -->

## Step

<!-- Which step of the pipeline does this touch? Delete the ones that don't apply.
     These are the seven names used everywhere in the repo — see CONTEXT.md. -->

- [ ] 1 DEPOSIT — the user deposits into the Private Ephemeral Rollup
- [ ] 2 INTENT — the destination reaches the orchestrator, off-chain
- [ ] 3 REDISTRIBUTE — confidential transfer to the fresh wallet, inside the enclave
- [ ] 4 UNSHIELD — the fresh wallet withdraws to the Solana base layer
- [ ] 5 BRIDGE — CCTP V2 burn with `cctp-forward` hook, naming the relay
- [ ] 6 POLL — wait for HyperCore to credit the relay
- [ ] 7 FORWARD — `usdSend` from the relay to the user's own account
- [ ] PREFLIGHT — recipient-existence safety check
- [ ] None / cross-cutting (tooling, docs, CI)

**Does this change how many transactions reach a chain, or how many times the user's
wallet is asked to sign?** Four on-chain transactions is the floor and one approval is the
ceiling — see [ADR-0010](../docs/adr/0010-four-on-chain-transactions-is-the-floor.md)
before answering yes.

## Fund safety

<!-- Required. Answer both, even if the answer is "no". -->

**Can this change lose, strand, or misroute USDC?**

**Does every code path that reaches `depositForBurnWithHook` still pass `preflight` first?**

> Reminder: CCTP deposits to a HyperCore address that does not exist fail _silently_.
> `mintRecipient` and `destinationCaller` must both be the `CctpForwarder` address on
> HyperEVM — never the user's address.

## Privacy impact

<!-- Required. "No privacy impact" is a fine answer when it's true — but say it on purpose. -->

**Does this create, or make inferable, any link between wallet A and the fresh wallet?**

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
