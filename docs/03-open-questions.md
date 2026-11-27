# Open questions

**The most important document in this repository for planning.**

Things we do not know. Each has a matching spike that settles it with a real network
experiment. Until a spike has run, the answer is **not** known — documentation alone
does not count, because every one of these is a case where the docs are silent,
ambiguous, or describe a path nobody has walked end to end.

## How to use this file

- ❓ **unknown** — a spike is needed. Do not build on it, do not pitch it.
- ✅ **confirmed** — a spike ran and it works. Evidence pasted below.
- ❌ **refuted** — a spike ran and it does not work. Fallback documented.
- ⏳ **partial** — it half worked. Say exactly which half.

Rules:

1. **Only a spike changes a status.** Reading a doc page more carefully does not.
2. **Paste the raw evidence.** Signatures, response bodies, error text. A claim with no
   output is still ❓.
3. **Date every change.** `YYYY-MM-DD`.
4. **Report partial results as partial.** A spike that half-worked gets ⏳, not ✅.
5. **Update this file in the same PR as the spike.**

Status as of **2026-11-26**: **six ❓, one ✅.**

OQ-4 is retired — see [Resolved](#resolved).

The list grew as the design got more faithful, which is the system working rather than
failing: OQ-5 came from studying how this problem was solved before, OQ-6 from
[ADR-0008](adr/0008-adopt-the-orchestrated-seven-step-pipeline.md) handing custody to the
orchestrator, and OQ-7 from [ADR-0009](adr/0009-run-the-orchestrator-in-a-tee.md) putting
that orchestrator in an enclave.

Day-1 work, cheapest first: **OQ-3** and **OQ-7** are free and take minutes. **OQ-5** needs
~2 USDC. **OQ-1** and **OQ-2** need devnet funds and are the two that can reshape the plan.
**OQ-6** is not a spike at all — it is a design decision, and it blocks any mainnet run.

---

## OQ-1 · Does a full private round trip work on Solana devnet? ❓

**Question.** Can we complete DEPOSIT → REDISTRIBUTE → UNSHIELD on `devnet-private` with devnet
USDC, and does the private balance actually become invisible on chain?

**Why it gates everything.** This is steps 1, 3 and 4 — most of the product. If the
private cluster is mainnet-only in practice, or devnet USDC is not supported by the
PER, the entire devnet development path collapses and we are forced onto mainnet for all
testing.

**Sub-questions, all unanswered:**

- Does `cluster: "devnet-private"` accept devnet USDC
  (`4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`)?
- Where do transactions with `sendTo: "ephemeral"` actually go? The API returns the
  field but we have not confirmed the rollup RPC endpoint. **This blocks the submission
  path in `apps/cli/src/commands/run.ts`.**
- Does `gasless: true` work on devnet, and is the 0.2 USDC relay fee charged in devnet
  USDC?
- Does the challenge → sign → login handshake work, and what exactly do we sign — raw
  bytes or a UTF-8 string?
- What are the real SOL costs, versus the documented ~0.00454 SOL on devnet?
- **How many other participants are in the pool?** This is the anonymity-set number
  from [privacy model §3.4](02-privacy-model.md). Without it we cannot honestly
  describe how private the hop is.

**Spike.** [`spikes/01-magicblock-devnet-roundtrip.ts`](../spikes/README.md)

**Fallback if ❌.** Run everything on mainnet with small amounts. Expensive and slow to
iterate; would reshape the whole plan. Know this early.

**Result.** _Not yet run._

---

## OQ-2 · Can we build and land `depositForBurnWithHook` from Solana? ❓

**Question.** Can we construct a valid CCTP V2 `depositForBurnWithHook` instruction on
Solana, with a `cctp-forward` hook, that actually credits a HyperCore account?

**Why it gates everything.** This is step 5. Without it there is no product, only a
private transfer between two wallets.

**What we know.** Circle documents the route (Solana domain 5 → HyperEVM domain 19), the
hook layout, and the parameters. `buildBridgePlan` implements all of the validated
logic, and `hook-data.test.ts` asserts the byte layout against Circle's spec.

**What we do not know.** Whether the assembled instruction works. Specifically:

- The exact PDA seeds for `remote_token_messenger` at destination domain 19.
- Whether the IDL on chain matches what Circle's example repo expects.
- Whether a **sponsor fee payer** can pay for a transaction whose burn authority is the
  fresh wallet. (Standard on Solana, but untested in this instruction's account layout —
  and it is non-negotiable for us, see [ADR-0004](adr/0004-fresh-recipient-wallet-strategy.md).)
- Whether `maxFee` computed from the Iris quote is accepted in practice.
- End-to-end latency: Circle claims 15–30 seconds for a fast transfer.

**Spike.** [`spikes/04-solana-to-hypercore.ts`](../spikes/README.md)

**Fallback if ❌.** Route via Arbitrum: Solana → Arbitrum by plain CCTP, then Arbitrum →
HyperCore using `CctpExtension`, which is the better-documented path with a full worked
example. Costs an extra hop and an EVM wallet, and adds a visible intermediate step —
but it preserves the privacy property, because the hop happens before the bridge either
way.

**Result.** _Not yet run._

---

## OQ-3 · Is the testnet `CctpForwarder` address correct? ❓

**Question.** Is `0x02e39ECb8368b41bF68FF99ff351aC9864e5E2a2` the `CctpForwarder` on
HyperEVM **testnet**?

**Why it matters disproportionately.** A wrong forwarder address means
`mintRecipient` and `destinationCaller` point somewhere that cannot handle the hook,
and **the funds are permanently stuck.** There is no recovery. This is a two-minute
check that prevents an unrecoverable loss.

**Provenance.** Taken from Circle's _Arbitrum Sepolia → HyperCore_ how-to, not from a
reference page. Plausible and probably right — but "probably" is not a standard we apply
to an address that can eat the demo budget.

The mainnet address `0xb21D281DEdb17AE5B501F6AA8256fe38C4e45757` is better sourced and
marked VERIFIED.

**Spike.** [`spikes/03-verify-forwarder.ts`](../spikes/README.md) — read Circle's
reference page, then confirm the contract exists and looks like a forwarder on a
HyperEVM testnet explorer.

**Do not run any testnet bridge until this is ✅.**

**Result.** _Not yet run._

---

## OQ-5 · Does `usdSend` work from our relay to the user's destination? ❓

**Re-scoped 2026-11-26.** This question used to ask whether `usdSend` could reach an
address that _does not exist_. That scenario was retired: under
[ADR-0008](adr/0008-adopt-the-orchestrated-seven-step-pipeline.md)'s premise the
destination is the user's own trading account, so it exists. What remains is the plumbing
for step 7, which is still unverified and still on the critical path.

**Question.** Can the orchestrator's relay account perform a `usdSend` to the user's
existing HyperCore account, and what are the mechanics?

**Why it matters.** Step 7 of the pipeline. Without it the flow stops at the relay with
the user's USDC in it — the worst possible place.

**Sub-questions:**

- Does the EIP-712 payload below produce an accepted signature? (This is the fiddly part;
  a malformed typed-data hash fails opaquely.)
- What is the EIP-712 domain for **mainnet**? `chainId` 421614 and
  `signatureChainId: "0x66eee"` are the testnet values, and `hyperliquidChain` switches
  between `"Testnet"` and `"Mainnet"`. **Do not guess the mainnet pair.**
- Is there a fee on `usdSend`? `preTransferCheck` returns a `fee` field — what is it in
  practice, and does it come out of the transferred amount?
- Is there a minimum transfer, or a rate limit we would hit while rotating a relay pool?
- How quickly does the destination's `clearinghouseState` reflect the credit?

**Experiment.** Pure Hyperliquid, no Solana:

1. Fund an EVM-keyed HyperCore account with ~2 USDC (the relay stand-in).
2. `preTransferCheck` your own existing HL account; expect `userExists: true`.
3. `usdSend` 1 USDC to it. Record the response verbatim.
4. Poll `clearinghouseState` and time the credit.

**Spike.** [`spikes/05-hypercore-usdsend.ts`](../spikes/README.md). Needs an EVM keypair
and ~2 USDC on HyperCore. Run it day 1.

**Fallback if ❌.** Drop steps 6–7 and have step 5 name the user's destination directly in
`hookData`. One-line change, no relay, no EVM signer, no second service. The cost is a
specific, nameable leak — an observer learns that account X was funded through the pool
and for how much — not the whole privacy property. See ADR-0008, "the relay pool, and the
irony of it".

**Result.** _Not yet run._

---

## OQ-6 · What is the escape hatch when the orchestrator dies mid-flow? ❓

**Question.** After the user signs the REDISTRIBUTE at step 3, the funds sit in a wallet
only the orchestrator holds. If the orchestrator crashes, loses its keys, or is simply
restarted at the wrong moment — how does the user get their money back?

**Why this is the sharpest gap in the design.** The original implementation had an answer:
its vault contract tracked `deposits[msg.sender]` and exposed `emergencyWithdraw()`, so a
user could always reclaim if the enclave was down. We dropped the vault (ADR-0008,
"what we chose not to port"), so we dropped the escape hatch with it and have not replaced
it.

**A mainnet demo without an answer here is irresponsible**, and that is not a
hypothetical: a crash between steps 3 and 7 strands real USDC in a keypair the user has
never seen.

**Partly answered 2026-11-26 by ADR-0009.** Per-flow key derivation at
`lethe/orchestrator/fresh-wallet/<flowId>` makes the fresh wallet deterministic in
`(enclave measurement, flowId)`. So **there is no keypair to persist and none to lose**: a
crash and restart re-derives the identical key, and resuming needs only the flow id and
the destination. That removes the worst version of this problem — the one where a secret
existed solely in a dead process's memory.

What remains open is the case where the enclave _measurement_ changes (a redeploy) or the
orchestrator is gone for good. Hence the candidates below, and hence the hard rule: **do
not redeploy while flows are in flight.**

**Candidate answers, cheapest first:**

1. **Durable state + resume.** The orchestrator persists every flow (amount, destination,
   step reached, flow id) before acting, and resumes on restart. Thanks to per-flow
   derivation this no longer has to persist a key — which is what makes it cheap _and_
   safe. Solves the crash case, not the lost-measurement case. Should exist regardless.
2. **Escrow the fresh keypair with the user.** Return the encrypted fresh secret key to
   the user at step 2 so they can always recover unilaterally. Removes the custody risk
   entirely — but hands the user a key the orchestrator also holds, which weakens the
   "the user never sees it" property and gives them something to leak.
3. **Timeout refund.** If a flow does not reach step 7 within _N_ minutes, the
   orchestrator sends the funds back to the depositor. Clean, but it _re-links A and B_ —
   the refund transaction is exactly the edge the product exists to remove. Only
   acceptable as an explicit, user-acknowledged failure mode.
4. **Port the vault to Anchor.** The faithful answer. Post-hackathon.

(1) is mandatory. (2) versus (3) is a genuine design decision with a privacy trade-off,
and it should be made deliberately rather than by default.

**Not a spike — a design decision.** It needs no network experiment, only a choice and an
implementation. Settle it before the first mainnet run, which per
[the roadmap](07-roadmap.md) is day 3.

**Result.** _Open._

---

## OQ-7 · Do TEE-derived keys survive a redeploy? ❓

**Question.** On Phala Cloud (and on Marlin Oyster), is a key derived inside the enclave
stable across a redeploy of changed code — or is it bound to the enclave measurement and
therefore different after every build?

**Why this one can lose funds.** It gates
[ADR-0009](adr/0009-run-the-orchestrator-in-a-tee.md), but more sharply: **the relay is a
pre-activated, funded HyperCore account.** If its key is derived from the measurement,
then every code change orphans the relay _and the USDC sitting in it_. You would push a
one-line fix and lose an account that cost 1 USDC and a day of lead time to activate.

Marlin's documentation already says this outright for Oyster: change any part of the
enclave and the image ID changes, which breaks key derivation. Phala's per-app derivation
appears to work the same way by design. **Assume the answer is "no, they do not survive"
until measured.**

**The design that avoids the problem** — and the reason this is an open _question_ rather
than a blocker:

| Key                  | Lifetime               | Source                                   |
| -------------------- | ---------------------- | ---------------------------------------- |
| Fresh Solana keypair | one flow               | derive in-enclave; nothing to persist    |
| Relay EVM key        | must survive redeploys | **sealed app secret**, not a derived key |

So the answer only changes _how we supply the relay key_, not whether ADR-0009 is viable —
and ADR-0009 is now accepted with the sealed-secret choice already made. **A sealed secret
survives redeploys by construction**, because it is supplied at deploy time rather than
derived from the image, while still being unreadable outside the enclave. That is also why
the earlier implementation used an app-developer secret for its long-lived key instead of
deriving one.

Confirm it anyway. Getting it backwards is the single most likely way to lose funds while
adopting the ADR, and the confirmation costs one trivial deployment.

**Experiment.** No funds needed:

1. Deploy a trivial container to Phala that prints its derived public key.
2. Record it.
3. Change one byte of the container, redeploy, print again.
4. Same key or different? Then repeat for a key supplied as a sealed secret.

**Result.** _Not yet run._

---

## Resolved

### OQ-4 · What is the real shape of Circle's fee response? ✅

**Resolved 2026-11-26** by `spikes/02-cctp-fees-quote.ts`.

**Question.** What exactly does
`GET /v2/burn/USDC/fees/5/19?forward=true&hyperCoreDeposit=true` return?

**Answer: every assumption was correct.** `IrisFeeEntry` and `selectFeeQuote` in
`packages/cctp/src/fees.ts` are confirmed against the live API — both sandbox and
production.

| Assumption                                                   | Verdict                                     |
| ------------------------------------------------------------ | ------------------------------------------- |
| Response is an array of entries keyed by `finalityThreshold` | ✅ confirmed — 2 entries, 1000 and 2000     |
| `minimumFee` is basis points                                 | ✅ confirmed — `1` on fast, `0` on standard |
| `forwardFee` is absolute USDC base units                     | ✅ confirmed                                |
| `forwardFee` has `low`/`med`/`high` on route 5→19            | ✅ confirmed                                |

Raw bodies, verbatim:

```
GET https://iris-api-sandbox.circle.com/v2/burn/USDC/fees/5/19?forward=true&hyperCoreDeposit=true
HTTP 200
[{"finalityThreshold":1000,"minimumFee":1,"forwardFee":{"low":225083,"med":236066,"high":247049}},
 {"finalityThreshold":2000,"minimumFee":0,"forwardFee":{"low":225083,"med":236066,"high":247049}}]

GET https://iris-api.circle.com/v2/burn/USDC/fees/5/19?forward=true&hyperCoreDeposit=true
HTTP 200
[{"finalityThreshold":1000,"minimumFee":1,"forwardFee":{"low":225087,"med":236070,"high":247053}},
 {"finalityThreshold":2000,"minimumFee":0,"forwardFee":{"low":225087,"med":236070,"high":247053}}]

GET https://iris-api.circle.com/v2/burn/USDC/fees/3/19?forward=true&hyperCoreDeposit=true
HTTP 200
[{"finalityThreshold":1000,"minimumFee":0,"forwardFee":{"low":200000,"med":200000,"high":200000}},
 {"finalityThreshold":2000,"minimumFee":0,"forwardFee":{"low":200000,"med":200000,"high":200000}}]
```

`selectFeeQuote(body, 1000, "med")` parsed all three correctly and `computeMaxFee`
returned `237070n` for 10 USDC on mainnet.

**Three things we learned beyond the question:**

1. **The real forward fee is ~0.236 USDC, not the 0.216 in Circle's worked example.**
   Our example-derived test value was stale. Fees are dynamic — never hardcode one, and
   do not show a user a figure that did not come from a live quote.
2. **Sandbox and production fees are within 4 base units of each other.** Devnet is a
   faithful rehearsal _for fee estimation_, which makes `cli quote` trustworthy on
   devnet.
3. **The Solana route carries a 1 bp protocol fee that the Arbitrum route does not**
   (`minimumFee: 1` vs `0`), and its forward fee is higher (~0.236 vs a flat 0.200). So
   the Arbitrum fallback in [OQ-2](#oq-2--can-we-build-and-land-depositforburnwithhook-from-solana-)
   is marginally _cheaper_ per transfer — it costs an extra hop and an EVM wallet, not
   extra fees. Worth knowing if we have to pivot.

**Still worth re-running** before the demo: fees are dynamic and `low`/`med`/`high`
spread about 10%. `pnpm cli quote` is the one-liner.

---

When another entry resolves, move it here with its date and evidence rather than
deleting it. A record of what we checked and how is worth more than a short file.

---

## Things that are known, for contrast

These are **not** open questions. They are confirmed from primary documentation and
should not be re-litigated:

| Fact                                                                    | Source                           |
| ----------------------------------------------------------------------- | -------------------------------- |
| Solana → HyperCore via CCTP V2 is an officially documented route        | Circle how-to                    |
| `mintRecipient` and `destinationCaller` must both be `CctpForwarder`    | Circle, with an explicit warning |
| CCTP deposits to a non-existent HyperCore account fail **silently**     | Circle                           |
| On testnet, the recipient must already exist on Hyperliquid **mainnet** | Circle                           |
| Testnet transfers are capped at 1000 USDC                               | Circle                           |
| New HyperCore accounts pay a one-time 1 USDC activation fee             | Circle                           |
| The `cctp-forward` hook byte layout                                     | Circle, reproduced in our tests  |
| MagicBlock Private Payments supports devnet and mainnet in beta         | MagicBlock                       |
| Devnet USDC mint is `4zMMC9…ncDU`                                       | Circle                           |
| Only `*-private` clusters execute in the TEE                            | MagicBlock                       |
| Gasless mode charges 0.2 USDC and needs ≥ 0.5 tokens                    | MagicBlock                       |

Full citations in [external references](06-external-references.md).
