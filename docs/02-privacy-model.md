# Privacy model

Read this before making any privacy claim about SilentRail — in a README, a demo, a
pitch, or a conversation. Overclaiming is the one failure mode that matters more than a
bug: a user who believes they are anonymous and is not has been actively harmed by us.

**The honest one-liner:** _SilentRail removes the on-chain link between the wallet you
fund from and the Hyperliquid account you trade from. It does not make you anonymous, and
it does not remove us from the trust boundary._

---

## 1. What we actually hide

| Fact                                    | Before     | After      |
| --------------------------------------- | ---------- | ---------- |
| Wallet A funded a Hyperliquid deposit   | public     | public     |
| Wallet B deposited to Hyperliquid       | public     | public     |
| **A and B are the same person**         | **public** | **hidden** |
| Amount of the A→B transfer              | public     | hidden     |
| Timing of the A→B transfer              | public     | hidden     |
| Existence of a transfer between A and B | public     | hidden     |

The deposit (leg 1) and the withdrawal (leg 3) are both public, by necessity — they
cross the boundary between Solana and the rollup. What is hidden is the **edge** between
them.

```
Observer's view:                     Reality:

  A ──deposit──▶ [ pool ]              A ──deposit──▶ [ pool ]
                                                        │
                 [ pool ] ──withdraw──▶ B               └──▶ B
                                        │
                                        └──bridge──▶ HyperCore

  "Someone put 500 in.                "A put 500 in and
   Someone took 500 out.               took it out as B."
   No way to connect them."
```

## 2. Trust assumptions

We own the orchestration and the safety rails. We own **none** of the cryptography.
We own the orchestration and the safety rails. We own **none** of the cryptography.
Every privacy property rests on someone else's system behaving as documented — and, now,
on our own orchestrator behaving.

| We trust             | For                                                                | If it fails                                                                                         |
| -------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| **Our orchestrator** | Steps 2 and 4-7; holding the fresh wallet; not logging the mapping | **It can link every depositor to every destination, and it holds the funds between steps 3 and 7.** |
| **Intel TDX**        | Hardware confidentiality of the enclave                            | Step 3 is visible to whoever broke it. Full linkability.                                            |
| **MagicBlock**       | Operating the PER honestly; not logging plaintext state            | They can link every depositor to its fresh wallet.                                                  |
| **Circle**           | Attestation and forwarding                                         | Transfers stall or are censored. The link is unaffected.                                            |
| **Hyperliquid**      | Crediting the right account                                        | Funds misrouted. Privacy unaffected.                                                                |
| **Solana**           | Settlement                                                         | Everything stops.                                                                                   |

### Our orchestrator is the weakest link, and it is ours

It goes at the top of the table because it is the component we control and the one with
the least protection.

The orchestrator receives the destination in the clear at step 2 and holds the fresh
wallet's key through step 7. It therefore **knows exactly what the chain does not**: which
depositor corresponds to which Hyperliquid account.

The design this project derives from solved that — its orchestrator ran inside an SGX
enclave, so even its own operator could not read the mapping. **Ours does not.** MagicBlock's
TDX protects the rollup's execution, not our Node process, and no Solana-ecosystem
equivalent of an arbitrary key-holding enclave service was found on this timeline.

So the honest statement is: _you are trusting us not to log the mapping, and not to lose
your funds in the few minutes we hold them._ The mitigations are policy, not cryptography
— no mapping in logs, no telemetry, no error-reporting SaaS, a fresh keypair per flow
discarded afterwards. Real, and weaker than a proof.

[ADR-0009](adr/0009-run-the-orchestrator-in-a-tee.md) closes this, and is **accepted**:
ship the orchestrator as a container to an Intel TDX confidential VM (Phala Cloud /
dstack), terminate TLS **inside** the enclave so the destination is confidential in
transit as well as at rest, derive the per-flow keypair in-enclave, supply the relay key
as a sealed secret, and publish an on-chain attestation of the measurement with the Solana
Foundation's confidential-compute verifier. Roughly a day, and it turns this section from
"trust us" into "check the measurement".

**Until it ships, this paragraph is the truth and nothing in a pitch may contradict it.**
When it ships, rewrite this section — do not simply delete it: a TEE moves the trust, it
does not remove it. The honest version afterwards is "the mapping is hardware-protected
and the code holding it is verifiable on chain", with the side-channel and
published-build caveats intact.

### Custody

**Between steps 3 and 7 the funds sit in a wallet only the orchestrator holds.** The user
cannot recover them alone. If the orchestrator dies mid-flow, they need us.

That is a regression against both the earlier four-step design (self-custodial throughout)
and the original this derives from (a vault contract with an `emergencyWithdraw()` the
user could always call). We have neither. **OQ-6** has to answer it, and a mainnet run
without an answer is irresponsible.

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

Wallet B is a fresh keypair with zero SOL. It must sign two transactions. If wallet A
sends it SOL, there is now a permanent, public `A → B` transaction and **every other
privacy measure in this project is void**.

This is not a hypothetical. It is the single most natural thing for a developer to do,
and it silently destroys the product.

**Mitigation, implemented:**

- Legs 1–3 use MagicBlock's gasless relay. The sponsor pays; B never holds SOL.
- Leg 4 uses a dedicated sponsor as Solana fee payer. B signs; the sponsor pays.
- `checkGuardrails` refuses to start if neither is configured.
- `assertWalletBUnfunded` throws if B has any SOL balance at all — catching a manual
  `solana transfer` by a tired human.

The sponsor is publicly linked to _every_ B it sponsors. That is intentional: being
linked to all of them reveals nothing about which A corresponds to which B. The sponsor
is an anonymity set, not a leak.

See [ADR-0004](adr/0004-fresh-recipient-wallet-strategy.md).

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

The privacy of a shielded pool is the number of other people in it. If SilentRail is
the only user of a MagicBlock private pool at a given moment, the "pool" has one member
and hides nothing.

**Status: unmeasured, and the honest weak point.** We do not currently know the size of
the anonymity set, and we must not claim strong privacy without it.

Action: measure concurrent pool participants during spike 01 and report the number.
A UI that displays "currently sharing this pool with N others" is both honest and a
better demo than a vague privacy claim.

### 3.5 Metadata at the API layer

The MagicBlock Private Payments API sees both sides of the hop. The request that builds
the private transfer names wallet A and wallet B in plaintext HTTP, and the IP address
making both requests is the same.

TDX protects the on-chain state. It does not protect the API request that precedes it.

**Partially mitigated by MagicBlock's stealth-handle feature** (`/v1/spl/stealth-pool`),
which maps a handle to a key so the sender never names the recipient directly. Not yet
wrapped in our client — a genuine privacy upgrade and the highest-value stretch goal in
[the roadmap](07-roadmap.md).

Not mitigated: the shared network origin. A user wanting protection from the API
operator needs separate network paths for the two calls, which we do not provide.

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
- **Not protection from Hyperliquid.** Hyperliquid sees the HyperCore account, its
  balance, and every trade it makes.
- **Not protection from a compromised TEE.** See §2.
- **Not protection from MagicBlock.** They are inside the trust boundary.
- **Not plausible deniability about using SilentRail.** The deposit into the pool is
  public and identifiable as such.
- **Not regulatory cover.** This is a self-custody privacy tool, not a compliance
  product. Hyperliquid's own sanctions screening still applies — and our preflight
  checks `isSanctioned` and refuses.
- **Not amount privacy end to end.** Deposit and withdrawal amounts are public; only
  the hop between them is hidden.

## 6. Threat model summary

| Adversary                                                      | Can they link the depositor to the destination?  |
| -------------------------------------------------------------- | ------------------------------------------------ |
| Blockchain observer, chain-analysis firm                       | **No**, absent amount or timing correlation      |
| Hyperliquid                                                    | No — they see the relay and your account         |
| Circle                                                         | No — they see the fresh wallet to the relay only |
| MagicBlock (the API operator)                                  | **Yes** — both wallets are in the request        |
| **Us, the orchestrator operator**                              | **Yes** — we are told the destination in step 2  |
| An attacker who breaks Intel TDX                               | **Yes**                                          |
| Someone who notices 487.23 in and 487.23 out, 11 seconds apart | **Yes**                                          |

The bottom three rows are the real risk surface. Two of them are addressable by us
(stealth handles, amount rounding, delay) and one is not.

## 7. Claims we are allowed to make

**Fine:**

- "Removes the on-chain link between your funding wallet and your Hyperliquid deposit."
- "The transfer between your two wallets executes inside an Intel TDX enclave and is not
  published on chain."
- "The destination address never appears in a Solana transaction."

**Not fine:**

- "Anonymous." ✗
- "Untraceable." ✗
- "Zero-knowledge." ✗ — it is a TEE, which is a different and weaker guarantee.
- "Private" without qualification. ✗
- Any claim about anonymity-set size before §3.4 is measured. ✗

If a sentence in this repo, a slide, or a demo script violates the second list, fix the
sentence.
