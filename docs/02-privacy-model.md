# Privacy model

Read this before making any privacy claim about Lethe — in a README, a demo, a
pitch, or a conversation. Overclaiming is the one failure mode that matters more than a
bug: a user who believes they are anonymous and is not has been actively harmed by us.

**The honest one-liner:** _Lethe removes the on-chain link between the wallet you
fund from and the Hyperliquid account you trade from. It does not make you anonymous, and
it does not remove us from the trust boundary._

---

## 1. What we actually hide

| Fact                                           | Before     | After                        |
| ---------------------------------------------- | ---------- | ---------------------------- |
| Wallet A funded a Hyperliquid deposit          | public     | public                       |
| A fresh wallet bridged to Hyperliquid          | public     | public                       |
| **A and the fresh wallet are the same person** | **public** | **hidden**                   |
| Amount of the A→fresh transfer                 | public     | hidden                       |
| Timing of the A→fresh transfer                 | public     | hidden                       |
| Existence of a transfer between A and fresh    | public     | hidden                       |
| **The destination HyperCore account**          | **public** | **hidden — by design only⚠** |

⚠ **The last row is written in code and not yet demonstrated on a chain.** Updated
2026-11-27. What changed: the orchestrator's step 5 now passes the **relay** as
`hyperCoreRecipient` and preflights the relay rather than the user's account
(`FlowEngine.stepBridge`), so on that path the destination travels only in the intent and
in the step 7 `usdSend`, exactly as
[ADR-0008](adr/0008-adopt-the-orchestrated-seven-step-pipeline.md) intended.

Two reasons that is not yet a property you may claim:

1. **No burn has landed.** The burn is wired and simulated, never submitted (**OQ-2**). A
   row in this table describes what an observer sees, and no observer has seen anything.
2. **The other path still leaks it.** `packages/core/src/flow.ts` and
   `apps/cli/src/commands/plan.ts` — what `cli plan` and `cli run` use — still pass the
   **user's own** destination. Anything built or demonstrated through the CLI puts the
   destination in `hookData`, exactly as in the four-leg flow.

So: **do not describe the destination as hidden**, and when demonstrating from the CLI,
say that it is visible. §7's third list states the exact condition that unlocks the
sentence.

Even once it is hidden on Solana, it remains visible to Hyperliquid and to us — see §2.

Everything in this section up to §7 describes the **CCTP route**. The devnet **filler
route** ([ADR-0011](adr/0011-filler-settlement-route-for-devnet.md)) moves money
differently and has its own observer picture, trust party and claims: see §8.

DEPOSIT (step 1) and UNSHIELD (step 4) are both public, by necessity — they cross the
boundary between Solana and the rollup. What is hidden is the **edge** between them.

```
What an observer sees:                  What happened:

  A ──deposit──▶ [ pool ]                A ──deposit──▶ [ pool ]
                                                           │
                 [ pool ] ──withdraw──▶ F                  └──▶ F
                                         │                      │
                                         └──bridge──▶ relay     └──bridge──▶ relay
                                                                              │
  "Someone put 500 in. Someone else                            usdSend ───────┘
   took 500 out and bridged it to a                              │
   relay that serves everybody."                                 ▼
                                                           A's own account

                                       "A funded the account they trade from."
```

The `usdSend` is HyperCore-internal, so it is invisible on Solana — but not to
Hyperliquid, who see both sides of it. §6 says exactly who can see what.

## 2. Trust assumptions

We own the orchestration and the safety rails. We own **none** of the cryptography.
Every privacy property rests on someone else's system behaving as documented — and, now,
on our own orchestrator behaving.

| We trust             | For                                                                                     | If it fails                                                                                         |
| -------------------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| **Our orchestrator** | Steps 2 and 4–7; holding the fresh wallet; not logging the mapping                      | **It can link every depositor to every destination, and it holds the funds between steps 3 and 7.** |
| **Intel TDX**        | Hardware confidentiality of the rollup, and of our CVM once it ships                    | Step 3 is visible to whoever broke it. Full linkability.                                            |
| **MagicBlock**       | Operating the PER honestly; not logging plaintext state                                 | They can link every depositor to its fresh wallet.                                                  |
| **Phala**            | Operating the TDX host once [ADR-0009](adr/0009-run-the-orchestrator-in-a-tee.md) ships | They cannot read the enclave, but they can refuse to run it. Liveness, not confidentiality.         |
| **Circle**           | Attestation and forwarding                                                              | Transfers stall or are censored. The link is unaffected.                                            |
| **Hyperliquid**      | Crediting the right account                                                             | Funds misrouted. Privacy unaffected.                                                                |
| **Solana**           | Settlement                                                                              | Everything stops.                                                                                   |
| **The filler** (§8)  | Filler route only: paying the destination from its HyperCore inventory                  | It sees the fresh wallet and the destination, and holds the user's USDC between SETTLE and FORWARD. |

### Our orchestrator is the weakest link, and it is ours

It goes at the top of the table because it is the component we control and the one with
the least protection.

The orchestrator receives the destination in the clear at step 2 and holds the fresh
wallet's key through step 7. It therefore **knows exactly what the chain does not**: which
depositor corresponds to which Hyperliquid account.

The design this project derives from solved that — its orchestrator ran inside an SGX
enclave, so even its own operator could not read the mapping. **Ours does not yet.**
MagicBlock's TDX protects the rollup's execution, not our Node process.

So the honest statement today is: _you are trusting us not to log the mapping, and not to
lose your funds in the few minutes we hold them._ The mitigations are policy, not
cryptography — no mapping in logs, no telemetry, no error-reporting SaaS, a per-flow
keypair discarded afterwards. Real, and weaker than a proof.

[ADR-0009](adr/0009-run-the-orchestrator-in-a-tee.md) closes this and is **accepted**:
ship the orchestrator as a container to an Intel TDX confidential VM (Phala Cloud /
dstack), have the client **ECIES-encrypt the destination** to a secp256k1 key derived at
`lethe/orchestrator/intent-encryption` and existing nowhere else, derive the per-flow
keypair in-enclave, supply the relay key as a sealed secret, and publish an on-chain
attestation of the measurement with the Solana Foundation's confidential-compute verifier.

Accepted is not shipped. Where it stands:

| Piece                                 | State                                                                 |
| ------------------------------------- | --------------------------------------------------------------------- |
| TDX client — derivation, ECIES, quote | ✅ `apps/orchestrator/src/tee.ts`, three modes                        |
| Orchestrator service that uses it     | ✅ exists; drives steps 2 and 4–7 (wired, not live-verified)          |
| Deployed to a real TDX CVM            | ⬜ not deployed; `isHardwareBacked` is false everywhere it runs today |
| On-chain attestation (Mode A)         | ⬜ devnet-only verifier, explicitly not production-ready              |

The service existing makes this section **more** load-bearing, not less: there is now a
process that really does receive destinations and really does hold fresh-wallet keys, and
it is not in an enclave. One guard is worth naming because it is the only mechanical
defence: `stepBridge` refuses a **mainnet** burn unless
`keys.provenance.freshWallet === "tee-derived"`, so a mock-mode or simulator-mode process
cannot move real money even if someone sets every other variable.

**Until the orchestrator actually runs in `dstack` mode on real hardware, the paragraph
above is the truth and nothing in a pitch, README, or demo script may contradict it.** A
privacy product that is silently not private is the worst failure mode available to us,
and two of the three TEE modes provide no privacy at all.

When it does ship, rewrite this section — do not simply delete it: a TEE moves the trust,
it does not remove it. The honest version afterwards is "the mapping is hardware-protected
and the code holding it is verifiable on chain", with the side-channel and
published-build caveats intact, and with Phala added as the host we depend on for
liveness.

Note what ECIES buys over the TLS-terminates-in-the-CVM construction the first draft of
ADR-0009 specified: the ciphertext can cross any number of untrusted hops, so the
guarantee no longer depends on deployment topology. One load balancer added later cannot
quietly put the destination in plaintext outside the enclave.

**Only half of that is in use.** The orchestrator can decrypt an ECIES intent —
`tee.decryptDestination` and the gate in `intent.ts` that refuses a plaintext destination
once `isHardwareBacked` is true — but **the browser does not encrypt one.** `apps/web`
pulls in no ECIES library, so today a destination arrives as plaintext over TLS and the
refusal does not fire, because no deployment is hardware-backed. Both halves have to be
true at once before the §7 sentence about nobody on the path reading the destination
unlocks; do not read the paragraph above as a description of the live flow.

### Custody

**Between steps 3 and 7 the funds sit in a wallet only the orchestrator holds.** The user
cannot recover them alone. If the orchestrator dies mid-flow, they need us.

That is a regression against both the retired four-leg flow (self-custodial throughout)
and the earlier implementation this derives from (a vault contract with an
`emergencyWithdraw()` the user could always call). We have neither. **OQ-6** has to answer
it, and a mainnet run without an answer is irresponsible.

Per-flow key derivation (ADR-0009) removes the worst version of the problem — a crash
re-derives the identical fresh keypair instead of losing it — but not the case where the
enclave measurement changes or the orchestrator is gone for good. **Do not redeploy while
flows are in flight.**

Nothing in this repo may describe Lethe as self-custodial, and
`packages/core`'s `PartialFlowError.userCanRecover` is true for exactly two of six funds
locations: `wallet-a` and `pool`.

### Circle is not swappable, and that matters on mainnet

**Hyperliquid's legacy Bridge2 is deprecated. CCTP is the sanctioned deposit rail.**
Recorded 2026-11-27.

Read that as a trust statement, not a trivium. It means there is **no second rail** to
fall back to if Circle stalls, censors a transfer, or changes the forwarder: the row above
that says "Circle · transfers stall or are censored · the link is unaffected" describes a
liveness failure with no alternative route, and on **mainnet** that is the only way the
user's money reaches HyperCore. Three consequences worth stating before someone proposes
otherwise:

- **Do not design a Bridge2 fallback.** A deprecated bridge is a worse place to put real
  money than a stalled flow, and routing around Circle would mean a different `hookData`
  contract and a different set of addresses, verified for neither network.
- The **Arbitrum fallback in [OQ-2](03-open-questions.md)** is a fallback _within_ CCTP
  (Solana → Arbitrum → HyperCore), not away from it. It changes the hop count, not the
  trust boundary.
- The **relay must be pre-activated on Hyperliquid mainnet** precisely because Circle's
  forwarding service enforces mainnet existence. That requirement comes with the
  sanctioned rail; it is not a devnet quirk we could engineer away.

Privacy impact: none directly — Circle already sees the fresh wallet and the relay, and
nothing more. The honest framing for a judge who asks "what if Circle says no?" is
"the transfer stalls, the funds are recoverable from wherever the flow record says they
are, and there is no alternative bridge we would be willing to use."

Two of the remaining assumptions deserve emphasis:

**MagicBlock is a trusted operator, not a trustless protocol.** TDX attestation proves
that the code running in the enclave is the code that was supposed to run. It does not
prove the operator cannot see inputs through some other path, and it does not remove
them from the trust boundary. This is a materially weaker guarantee than a zero-knowledge
system, and we say so.

**TEE privacy is hardware privacy.** Intel TDX has had published side-channel and
attack research. "Inside an enclave" means "inside a boundary that a well-resourced
attacker has, historically, sometimes crossed". It is a real and useful guarantee. It
is not a mathematical one.

## 3. Side channels — how this gets broken in practice

The cryptography is not the weak point. These are.

### 3.1 The gas leak — **the big one**

The fresh wallet has zero SOL and must sign two transactions (UNSHIELD and BRIDGE). If
the user's wallet sends it SOL, there is now a permanent, public `A → fresh` transaction
and **every other privacy measure in this project is void**.

This is not a hypothetical. It is the single most natural thing for a developer to do,
and it silently destroys the product.

**Mitigation, implemented:**

- Steps 1, 3 and 4 use MagicBlock's gasless relay. The sponsor pays; the fresh wallet
  never holds SOL.
- Step 5 uses a dedicated sponsor as Solana fee payer. The fresh wallet signs; the
  sponsor pays.
- `checkGuardrails` refuses to start if neither is configured.
- `assertWalletBUnfunded` throws if the fresh wallet has any SOL balance at all —
  catching a manual `solana transfer` by a tired human.
- In the orchestrator, `signBuiltTransaction(..., { mustNotPayFees })` **refuses to sign**
  any MagicBlock-built transaction whose fee payer is the fresh wallet, and
  `submitBridge` asserts the same before the burn. Enforced at the two points where it
  could be broken, rather than reviewed for.
- Step 5 is a separate transaction from step 4 for this reason among others — merging
  them would hand the burn to a fee payer we do not control. See
  [ADR-0010](adr/0010-four-on-chain-transactions-is-the-floor.md).

ADR-0008 made this structurally easier rather than harder: the orchestrator owns the
fresh wallet, so paying its fees is no longer a privacy question at all. The rule that
survives is narrower and absolute — **the user's wallet never funds the fresh wallet, and
never funds the sponsor either.** An `A → sponsor → fresh` chain is just a slower
`A → fresh`.

The sponsor is publicly linked to _every_ fresh wallet it sponsors. That is intentional:
being linked to all of them reveals nothing about which depositor corresponds to which
fresh wallet. The sponsor is an anonymity set, not a leak.

See [ADR-0004](adr/0004-fresh-recipient-wallet-strategy.md), whose four-leg fee table
predates the seven steps but whose rule is unchanged.

### 3.2 Amount correlation

If you deposit exactly 487.23 USDC and 487.23 USDC is withdrawn eleven seconds later,
the link is obvious to anyone looking. The hop being invisible does not help when the
endpoints match.

**Status: not mitigated.** Options, in order of cost:

- Round amounts to a coarse denomination (1, 5, 10, 50, 100 USDC), so many flows share
  the same shape.
- Split a transfer across several hops.
- Leave a residual balance in the private pool rather than withdrawing exactly what was
  deposited.

Rounding is cheap and should ship. Tracked in [the roadmap](07-roadmap.md).

### 3.3 Timing correlation

A withdrawal eleven seconds after a deposit is a link. A withdrawal eleven hours later,
among dozens of others, is not.

**Status: not mitigated.** The demo necessarily runs the whole flow in under a minute,
which is the _worst case_ for timing privacy. We should say that out loud when
presenting rather than let anyone assume otherwise.

Mitigation is a user-configurable delay, which is at odds with a live demo. The honest
framing: _the mechanism is sound; the demo configuration is maximally correlatable._

### 3.4 Anonymity-set size

The privacy of a shielded pool is the number of other people in it. If Lethe is
the only user of a MagicBlock private pool at a given moment, the "pool" has one member
and hides nothing.

**Status: unmeasured, and the honest weak point.** We do not currently know the size of
the anonymity set, and we must not claim strong privacy without it.

Action: measure concurrent pool participants during spike 01 and report the number.
A UI that displays "currently sharing this pool with N others" is both honest and a
better demo than a vague privacy claim.

### 3.5 Metadata at the API layer

The MagicBlock Private Payments API sees both sides of the hop. The request that builds
the private transfer names wallet A and the fresh wallet in plaintext HTTP, and the IP address
making both requests is the same.

TDX protects the on-chain state. It does not protect the API request that precedes it.

**Partially mitigated by MagicBlock's stealth-handle feature** (`/v1/spl/stealth-pool`),
which maps a handle to a key so the sender never names the recipient directly. Not yet
wrapped in our client — a genuine privacy upgrade and the highest-value stretch goal in
[the roadmap](07-roadmap.md).

Not mitigated: the shared network origin. A user wanting protection from the API
operator needs separate network paths for the two calls, which we do not provide.

### 3.6 Out-of-band transfers — **measured, and the one that bit us**

Every claim in this document is about **the transactions the flow creates**. An observer
does not read flows; they read **account histories**. Anything else that ever moves USDC
between two accounts in the flow writes the edge the flow was careful not to write, and it
is indistinguishable from the real thing.

**Status: observed on devnet, 2026-11-28/29.** A sweep of wallet A's and the filler's
devnet histories found **9 transactions that name both** — 8 of them `filler → A` for
exactly 5 USDC, paid by the sponsor, each landing 2–3 minutes after a flow; plus one dust
transfer `A → filler` signed by A. None of them came from the pipeline. They came from
**recycling test funds**, because devnet USDC arrives at 20 USDC per two hours
([funding](09-funding.md)) and reusing it is the only way to rehearse more than four times.

The flow's own transactions were clean in every one of those runs. The ledger was not. An
observer needs no amount or timing correlation here — there is a direct transfer.

**Mitigations, and the first one is not optional for a demo:**

- **Demo from a wallet A that has never received anything from the filler**, and never
  recycle into it. This is a ten-minute operational change and it restores the property
  on the ledger as well as in the flow.
- If funds must be recycled, route them through an account unrelated to A. `filler → X → A`
  is only better than `filler → A` if X is never a depositor.
- On mainnet this stops being a rehearsal convenience and becomes the rule: a refund path
  that pays A back **re-links A and the destination**, which is why the timeout-refund
  candidate in [OQ-6](03-open-questions.md) is listed as privacy-destroying rather than
  merely imperfect.

The general lesson, worth stating because it generalises past this instance: **a privacy
property that holds per-flow does not compose.** Every operational convenience that
touches two accounts in the flow has to be checked against it, including sweeps, refunds,
top-ups and faucet claims.

## 4. The silent-downgrade failure mode

MagicBlock exposes four clusters. Only `mainnet-private` and `devnet-private` execute in
TDX. A `visibility: "private"` transfer submitted to a _public_ cluster **succeeds and
is fully visible**. Nothing errors. You simply have no privacy and no signal that you
lack it.

This is the most dangerous class of bug in a privacy product: silent absence of the
property the user came for.

**Mitigations, implemented:**

- The client defaults to the private cluster.
- `buildPrivateTransfer` **throws** if the active cluster is public.
- `client.isPrivate` and `client.activeCluster` are public, logged by `cli doctor`, and
  required to be surfaced in the UI.
- A unit test asserts the throw.

## 5. What we explicitly do not provide

Say these plainly rather than letting anyone infer otherwise.

- **Not anonymity.** Wallet A is still publicly known to have used a privacy tool.
- **Not custody-free.** The orchestrator holds the funds between steps 3 and 7, and the
  user cannot recover them alone from step 3 onward. See §2 and **OQ-6**.
- **Not protection from us.** We are told the destination at step 2. Until ADR-0009
  ships, that is policy-protected, not hardware-protected.
- **Not protection from Hyperliquid.** Hyperliquid sees the HyperCore account, its
  balance, every trade it makes, and both sides of the `usdSend` from the relay.
- **Not protection from a compromised TEE.** See §2.
- **Not protection from MagicBlock.** They are inside the trust boundary.
- **Not plausible deniability about using Lethe.** The deposit into the pool is
  public and identifiable as such.
- **Not regulatory cover.** This is a privacy tool, not a compliance product.
  Hyperliquid's own sanctions screening still applies — and our preflight checks
  `isSanctioned` and refuses.
- **Not amount privacy end to end.** Deposit and withdrawal amounts are public; only
  the hop between them is hidden.
- **Not a demonstrated CCTP pipeline.** Every step is wired. On the CCTP route no burn
  has landed (**OQ-1**, **OQ-2**). The filler route has run end to end on devnet and
  Hyperliquid testnet (2026-11-28, §8) — testnet, not mainnet, and with a filler we
  operate. "It works" is available for that route on those networks, and only there.

## 6. Threat model summary

| Adversary                                                      | Can they link the depositor to the destination?                 |
| -------------------------------------------------------------- | --------------------------------------------------------------- |
| Blockchain observer, chain-analysis firm                       | **No**, absent amount or timing correlation                     |
| Hyperliquid                                                    | No — they see the relay and your account, not the depositor     |
| Circle                                                         | No — they see the fresh wallet to the relay only                |
| Phala (the TDX host, once ADR-0009 ships)                      | No — but they see that the enclave called Hyperliquid, and when |
| MagicBlock (the API operator)                                  | **Yes** — both wallets are in the request                       |
| **Us, the orchestrator operator**                              | **Yes** — we are told the destination in step 2                 |
| An attacker who breaks Intel TDX                               | **Yes**                                                         |
| Someone who notices 487.23 in and 487.23 out, 11 seconds apart | **Yes**                                                         |
| The filler (filler route, §8)                                  | No — it sees the fresh wallet and the destination, not wallet A |

The bottom four rows are the real risk surface. Two are addressable by us (stealth
handles, amount rounding, delay), one becomes hardware-protected when ADR-0009 ships,
and one is not addressable at all.

## 7. Claims we are allowed to make

This section is the authority. Every other doc, slide, and demo script is checked
against it.

**Fine:**

- "Removes the on-chain link between your funding wallet and your Hyperliquid deposit."
- "The transfer between your two wallets executes inside an Intel TDX enclave and is not
  published on chain."
- "The orchestrator holds your funds between steps 3 and 7." — say this before anyone
  asks.
- "A TEE is hardware isolation, not a proof."

**Not fine:**

- "Anonymous." ✗
- "Untraceable." ✗
- "Zero-knowledge." ✗ — it is a TEE, which is a different and weaker guarantee.
- "Private" without qualification. ✗
- Any claim about anonymity-set size before §3.4 is measured. ✗

**Not fine _yet_** — true only after the matching work ships, and forbidden until then:

| Sentence                                                              | Unlocked by                                                                                                                                                        |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **"The destination address never appears in a Solana transaction."**  | **A landed burn whose `hookData` names the relay.** The orchestrator's code does name it; no burn exists (**OQ-2**), and the CLI path still names the destination. |
| "The mapping is hardware-protected; we cannot read it."               | The orchestrator running in `dstack` mode on real TDX                                                                                                              |
| "Nobody on the path can read the destination — not the host, not us." | The same, plus ECIES intents in the live flow                                                                                                                      |
| "You can verify the measurement on Solana."                           | Attestation Mode A, shipped and devnet-verified                                                                                                                    |
| "It works end to end." — **of the CCTP route**                        | One completed CCTP flow. Still blocked: **OQ-1**'s `ephemeral → ephemeral` failure and **OQ-2**'s missing burn. **Unlocked for the filler route only** — see §8.   |
| "Deposits are unlinkable in practice."                                | **OQ-1**'s anonymity-set measurement. Unchanged by the filler route, and the direct variant's set is **1**.                                                        |
| "No transaction on Solana names both your wallet and the recipient."  | A swept account history. True of every flow's transactions; **false of the rehearsal accounts** (§3.6). Scope the sentence or check the accounts.                  |

**Two rows moved on 2026-11-28/29, and the movement is the point of this table.**

"It works end to end" is now **true of the filler route and still false of CCTP** — so the
sentence is only sayable with the route named. A completed filler flow says nothing about a
burn that has never landed.

**The first row stays forbidden.** It used to be false in the code; it is now true in the
code and unobserved on chain, because no burn exists. A claim about what an observer sees
is settled by a transaction, never by a diff. The sentence allowed instead — "the burn is
built to name a relay, and we have not landed one yet" — is longer, true, and survives a
judge opening an explorer. Note that on the **filler route** the destination genuinely
never reaches Solana, because that route has no `hookData` and no burn at all; §8 states
that one as measured.

### One carve-out: the product name and tagline

"Lethe — private USDC deposits from Solana to Hyperliquid" uses "private" without
qualification, which the rule above forbids everywhere else. That is deliberate and it is
the only exemption: a product name cannot carry a disclaimer, and "private deposits" names
a category the reader already understands.

**The exemption covers the name and the one-line tagline. Nothing else.** Body copy, UI
strings, slide text and spoken narration are all bound by the lists above. If you find
yourself wanting a second exemption, you are about to overclaim.
The first row was in the "fine" list until 2026-11-27 and is the one most likely to be
said by accident, because ADR-0008 and the root README both describe it as a property of
the design. It is a property of the design. It is not yet a property of the software.

If a sentence in this repo, a slide, or a demo script violates the second or third list,
fix the sentence.

## 8. The filler route (devnet)

[ADR-0011](adr/0011-filler-settlement-route-for-devnet.md) adds a second route for
devnet, selected with `LETHE_SETTLEMENT=filler`. It replaces the deposit, the rollup hop
and the CCTP burn with one MagicBlock private `base → base` transfer, and replaces CCTP
with a **filler**: an account that pays the destination on Hyperliquid **testnet** from its
own inventory and is repaid on Solana. Devnet only — the orchestrator refuses it on
mainnet.

### What an observer sees

Measured on devnet on 2026-11-28, over several runs (signatures in the PR that added the
route):

```
Solana:       A ──▶ MagicBlock vault            A's transaction: names A and the vault, not F
              vault ──▶ F                       paid by MagicBlock's validator; does not name A
              F ──▶ filler                      paid by our sponsor; F holds 0 SOL throughout
HyperCore:    filler ──usdSend──▶ destination   seconds later, on Hyperliquid testnet
```

End to end, first observed the same day: from A's signature to a `usdSend` accepted on
Hyperliquid testnet in about 9 s, one signature from the user.

**Direct delivery** ([ADR-0012](adr/0012-filler-direct-delivery.md),
`LETHE_FILLER_DIRECT=true`) drops F and the settlement:

```
Solana:       A ──▶ MagicBlock vault            A's transaction: names A and the vault, not the filler
              vault ──▶ filler                  paid by MagicBlock's validator; does not name A
HyperCore:    filler ──usdSend──▶ destination   3.9 s later
```

Measured once, 2026-11-28: 6.5 s from signature to credit, three transactions. F bought
no unlinkability on its own — it paid the filler the same amount two seconds after it was
paid — so removing it changes nothing an observer can learn; what changes is that direct
flows run one at a time (ADR-0012).

**No transaction the flow creates names both A and F** (direct: A and the filler), and
nothing on Solana names the destination. That is what the route buys. It is checked twice:
once on chain (above), and once in code, before every signature — the orchestrator refuses
a transaction from MagicBlock that names F or F's token account, address lookup tables
included, or that asks for any signer but A. A change on MagicBlock's side becomes a
refusal, not a silent leak. Re-verified against devnet on 2026-11-29 across every run on
record.

**The lookup table is the part worth being precise about**, because it is where a leak
would be easiest to miss. MagicBlock's transfer is a **v0 transaction that does use an
address lookup table** (`E26JGdRsdKkGe6oRU4Un24agZjBF2Bg9z1ctfZByETRo` on devnet: 11
writable, 5 readonly). So about half the accounts the transaction touches do not appear in
its static key list, and a check that read only those keys would pass while the table
named the recipient. The 2026-11-29 sweep resolved the table and checked the loaded
addresses as well — the recipient was absent from all of them. `accountsNamed` in
[`filler.ts`](../apps/orchestrator/src/filler.ts) does the same resolution before every
signature, and throws rather than passing if a table entry cannot be read.

An earlier version of this paragraph said the transactions used **no** lookup tables. That
was wrong, and it was an artefact of how it was measured: the RPC's `jsonParsed` encoding
inlines the loaded addresses into `accountKeys` and leaves `meta.loadedAddresses` empty,
so a table that is in use reads as absent. The privacy conclusion was unaffected — the
inlined set was the set that got checked — but the stated reason for it was not true.
Measure with `encoding: "json"` if you want to see `addressTableLookups` directly.

> **Read the scope of that sentence precisely: it is about the transactions the flow
> creates, not about the accounts' histories.** On the devnet accounts used for the
> 2026-11-28 rehearsals the property is **false of the ledger** — out-of-band recycling
> wrote 9 transactions naming both A and the filler. See **§3.6**, which is the side
> channel this route is most likely to be broken by in practice, and the reason a demo
> must use a wallet A that has never been refunded.

### What it does not hide

- **Amounts, on both legs.** A pays the vault the amount plus a 0.1% privacy fee; the
  vault pays F (direct: the filler) the amount; F pays the filler the amount; the filler pays the destination
  the amount minus a flat fee (0 by default). §3.2 applies with more force than on the
  CCTP route: every hop carries the same number, and the HyperCore leg is public on
  Hyperliquid's ledger.
- **Timing.** MagicBlock's delivery lands seconds after A's transaction (4 slots without a
  delay window, 38 with a 20-second one), and the rest of the flow follows within seconds.
  `LETHE_PRIVATE_MAX_DELAY_SECONDS` asks MagicBlock for a random delivery delay, which
  blurs the A → F step only. §3.3 applies unchanged: the demo configuration is maximally
  correlatable.
- **The API request.** The request that builds the private transfer names A and F
  (§3.5), exactly as on the CCTP route.
- **Use of the tool.** A visibly paid MagicBlock's vault.

### Who is trusted, in addition to §2

- **The filler** sees F (it is paid by it) and the destination (it pays it). It does not
  see A on chain; with direct delivery it is paid by MagicBlock's vault, and the API
  request that builds the transfer names A and the filler. It **holds the user's USDC**
  between SETTLE (direct: the delivery) and FORWARD — the same custody window
  the relay has on the CCTP route, and **OQ-6** applies unchanged. In this build the
  filler's HyperCore key sits in the orchestrator's relay slot, so the filler is operated
  by us, and the orchestrator already knows the full mapping (§2).
- **MagicBlock** matches A's payment to the vault with the delivery to F. They can link
  the two, as on the CCTP route.

### Claims for this route

On top of §7, which still binds every sentence:

- Fine: "On the filler route, **no transaction in the flow** names both your wallet and
  the fresh wallet." — measured. The qualifier is load-bearing; see the next entry.
- **Not fine without checking the accounts first:** "No transaction on Solana names both."
  ✗ That is a claim about the ledger, and §3.6 recorded it being false on the rehearsal
  accounts. It is only sayable from accounts you have swept and found clean.
- Fine: "The fresh wallet never holds SOL; our sponsor pays its only transaction." —
  measured, fee payer verified on chain.
- Fine: "The filler holds your USDC between the settlement and the payout." — say it
  before anyone asks.
- Not fine: "The amount is hidden", or any sentence implying the hops cannot be matched
  by amount and timing. ✗
- Fine: "It works end to end on devnet and Hyperliquid testnet, in under ten seconds,
  with one signature." — measured 2026-11-28, both variants.
- Fine, direct delivery: "**No transaction in the flow** names both your wallet and the
  filler."
- Not fine: "The pool hides you." ✗ The anonymity set is unmeasured (§3.4), and on the
  direct variant only one flow runs at a time, so during a demo it is **1**.
- Not fine: "It works on mainnet." The route is refused there. ✗
