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

Status as of **2026-11-29**: **four ❓, one ⏳, two ✅.** OQ-5 is confirmed on Hyperliquid
testnet by the filler route ([ADR-0011](adr/0011-filler-settlement-route-for-devnet.md)).

**Independent on-chain re-verification, 2026-11-29.** Every signature this file and the
filler ADRs cite was re-fetched from the devnet RPC rather than re-read from the diff, and
45 transactions across wallet A's and the filler's histories were swept. Three outcomes,
and the third was not expected:

1. **Every documented measurement holds.** `-5.005` from A (amount + MagicBlock's 0.1%
   fee), 4 539 280 lamports + 5 000 fee (the quoted 0.00454 SOL), the delivery's fee payer
   is MagicBlock's validator, SETTLE's fee payer is the sponsor with F merely co-signing,
   and the direct run is 3 s / 9 slots exactly as ADR-0012 states.
2. **The per-flow privacy property holds on chain, on every run** — not just the two that
   were published. There were **more runs than the docs claim** (at least 8), all clean.
   The check included the addresses behind MagicBlock's **address lookup table**, which
   the transfer does use: roughly half the accounts a transfer touches are not in its
   static key list, so reading only those keys would miss a leak. See
   [privacy model §8](02-privacy-model.md), which also records the measurement mistake
   that first reported the table as absent.
3. **The ledger carries an edge the flow does not.** 9 transactions name both wallet A and
   the filler — 8 of them `filler → A`, 5 USDC, sponsor-paid, from recycling devnet USDC
   between rehearsals. **Not a pipeline defect; an operational one**, now recorded as
   [privacy model §3.6](02-privacy-model.md) with the mitigation. It is the single thing
   most likely to break the demo's on-chain story, and it is a ten-minute fix: rehearse
   from a wallet A that has never been refunded.

The lesson for this file: **a swept account history is evidence; a passing flow is not.**
Pasting a signature proves the transaction; it does not prove the account's history around
it, and an observer reads the history.

OQ-4 is retired — see [Resolved](#resolved).

**What the wiring work of 2026-11-27 changed, and what it did not.** The orchestrator now
drives steps 4–7 for real: step 5 assembles and submits the burn, step 7 calls `usdSend`
statically, and the pre-burn gate reads the Solana base layer instead of the rollup's
private balance. None of that promotes a ❓ on its own — **code is not evidence**
([CONTEXT.md](../CONTEXT.md) rule 6). What it changed is _which_ unknown blocks what:

| Question | Moved to       | Because                                                                            |
| -------- | -------------- | ---------------------------------------------------------------------------------- |
| OQ-1     | ❓ (re-scoped) | Its auth sub-question left the money path entirely; the round trip itself did not. |
| OQ-2     | ⏳             | A devnet `simulateTransaction` of the real instruction passed. No burn has landed. |
| OQ-5     | ⏳             | The signature is server-confirmed. No transfer has been accepted.                  |
| OQ-3     | ❓             | Worse than before: a live check was attempted on 2026-11-27 and **could not run**. |

The list grew as the design got more faithful, which is the system working rather than
failing: OQ-5 came from studying how this problem was solved before, OQ-6 from
[ADR-0008](adr/0008-adopt-the-orchestrated-seven-step-pipeline.md) handing custody to the
orchestrator, and OQ-7 from [ADR-0009](adr/0009-run-the-orchestrator-in-a-tee.md) putting
that orchestrator in an enclave.

Day-1 work, cheapest first: **OQ-3** and **OQ-7** are free and take minutes. **OQ-5** needs
~2 USDC. **OQ-1** and **OQ-2** need devnet funds and are the two that can reshape the plan.
**OQ-6** is not a spike at all — it is a design decision, and it blocks any mainnet run.

Every remaining item is now a **run**, not a feature. There is no unwritten function
behind any of them; what is missing is a transaction on a ledger and the output pasted
below it.

---

## OQ-1 · Does a full private round trip work on Solana devnet? ❓

**Question.** Can we complete DEPOSIT → REDISTRIBUTE → UNSHIELD on `devnet-private` with devnet
USDC, and does the private balance actually become invisible on chain?

**Why it gates everything.** This is steps 1, 3 and 4 — most of the product. If the
private cluster is mainnet-only in practice, or devnet USDC is not supported by the
PER, the entire devnet development path collapses and we are forced onto mainnet for all
testing.

**Re-scoped 2026-11-27.** The question is unchanged; what changed is that **one of its
sub-questions left the money path.** The orchestrator used to verify step 3 by reading
the rollup-side private balance, which needs the challenge → sign → login handshake, so
the pipeline's only auth-gated call sat on the critical path of every transfer. That check
is gone: `assertFreshWalletFunded` in
[`apps/orchestrator/src/engine.ts`](../apps/orchestrator/src/engine.ts) reads
`getTokenAccountBalance` on the **Solana base layer** instead — the same account the burn
debits, derived with the same `associatedTokenAddress` the instruction builder uses.

So be precise about what the login 422 blocks and what it does not:

| Still blocked by the handshake                                             | Not blocked                                          |
| -------------------------------------------------------------------------- | ---------------------------------------------------- |
| `getPrivateBalance` — the only way to **show a user their rollup balance** | Steps 1, 3 and 4 (`deposit`, `transfer`, `withdraw`) |
| The anonymity-set number in [privacy model §3.4](02-privacy-model.md)      | The pre-burn gate, which is a Solana RPC call        |
| A `rescue` command that needs to read a stranded private balance first     | Everything in steps 5–7                              |

`packages/magicblock/src/client.ts` attaches an authorization header only when a bearer
token exists, and `getPrivateBalance` is the single call that hard-requires one. **No
money-moving call in the pipeline needs a token.** That is a structural claim about which
calls carry a header — not evidence that steps 1–4 work.

**Sub-questions. The first four still block the first end-to-end run:**

- Does `cluster: "devnet-private"` accept devnet USDC
  (`4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`)?
- Where do transactions with `sendTo: "ephemeral"` actually go? The API returns the
  field but we have not confirmed the rollup RPC endpoint. **This blocks the submission
  path in `apps/cli/src/commands/run.ts`**, and the orchestrator's own submit path makes
  the same assumption in `apps/orchestrator/src/user-transactions.ts`.
- Does `gasless: true` work on devnet, and is the 0.2 USDC relay fee charged in devnet
  USDC?
- What are the real SOL costs, versus the documented ~0.00454 SOL on devnet?
- _(off the money path, see above)_ Does the challenge → sign → login handshake work, and
  what exactly do we sign — raw bytes or a UTF-8 string?
- **How many other participants are in the pool?** This is the anonymity-set number
  from [privacy model §3.4](02-privacy-model.md). Without it we cannot honestly
  describe how private the hop is.

**Spike.** [`spikes/01-magicblock-devnet-roundtrip.ts`](../spikes/README.md)

**Fallback if ❌.** Run everything on mainnet with small amounts. Expensive and slow to
iterate; would reshape the whole plan. Know this early.

**Result.** _Partly answered on 2026-11-28 — see below._ On 2026-11-27,
`POST /v1/spl/login` answered **HTTP 422** against the live API, which is why the
handshake was taken off the money path rather than debugged. The 2026-11-28 run found the
cause (ours) and made the handshake succeed; what remains open is the CCTP route's
`ephemeral → ephemeral` REDISTRIBUTE, which still fails.

**Measured on devnet, 2026-11-28** (raw outputs kept locally, not committed):

- **The login 422 was ours.** `POST /v1/spl/login` wants `{ pubkey, challenge, signature,
cluster }`; the client omitted `challenge`. With it, the handshake succeeds — the UTF-8
  challenge string is what gets signed, ed25519, base58 signature. Three other request
  shapes were wrong in the same client and are fixed: `/v1/transaction/send` takes
  `{ transactionBase64, sendTo }`, and the balance endpoints take `address`, not `owner`.
- **Devnet USDC is accepted** on `devnet-private`, and a DEPOSIT lands.
- **The `ephemeral → ephemeral` REDISTRIBUTE fails** with `custom program error: 0x1`: the
  depositor's private balance reads 0 after a landed DEPOSIT. 5 devnet USDC are stuck in
  that deposit. Unresolved — the CCTP route's steps 1 → 3 do not run as built.
- **The private `base → base` transfer works**, and is what the filler route uses
  ([ADR-0011](adr/0011-filler-settlement-route-for-devnet.md)). The sender's transaction
  does not list the recipient; the validator's delivery, a few slots later, does not list
  the sender; the recipient never holds SOL. The 0.1% privacy fee is charged on top.
- **End to end on the filler route, 2026-11-28:** wallet A → fresh wallet F (5 USDC,
  private) → delivery → settlement F → filler, in about six seconds, stopping at step 6
  because the filler had no HyperCore inventory yet. Hyperliquid testnet recovered the
  filler's address from our `usdSend` signature and refused only for want of a deposit.

---

## OQ-2 · Can we build and land `depositForBurnWithHook` from Solana? ⏳

**Partial as of 2026-11-27.** The _build_ half is answered by a network experiment. The
_land_ half is not, and it is the half that moves money.

**Question.** Can we construct a valid CCTP V2 `depositForBurnWithHook` instruction on
Solana, with a `cctp-forward` hook, that actually credits a HyperCore account?

**Why it gates everything.** This is step 5. Without it there is no product, only a
private transfer between two wallets.

**What we know.** Circle documents the route (Solana domain 5 → HyperEVM domain 19), the
hook layout, and the parameters. `buildBridgePlan` implements all of the validated
logic, and `hook-data.test.ts` asserts the byte layout against Circle's spec.

### Answered — devnet `simulateTransaction`, 2026-11-27

`buildDepositForBurnWithHookInstruction` in `packages/cctp/src/bridge.ts` is implemented,
and a read-only simulation of the real instruction (`sigVerify: false` — nothing signed,
nothing burned) returned:

```
burn authority (owner) 75AjMdh7Gn1TLigfze541AVJGJ4TyqBEaRZk3pozfBza
fee payer / sponsor    GxVQ1n7DXnb1iU94CvWuxZQFM56Cj5bk5UpWg7T3Xu2d  <- A DIFFERENT ACCOUNT
amount / maxFee        2_000_000 / 216_309 base units
err                    null
units consumed         44232

  Program CCTPV2vPZJS…invoke [1]
  Program log: Instruction: DepositForBurnWithHook
  Program Tokenkeg… invoke [2]                 <- the burn
  Program CCTPV2Sm4Ad… invoke [2]
  Program log: Instruction: SendMessage
  Program 1111111111… invoke [3]               <- MessageSent allocation
  Program CCTPV2vPZJS… invoke [2]              <- #[event_cpi] self-CPI
  Program CCTPV2vPZJS… consumed 44232 of 200000 compute units
  Program CCTPV2vPZJS… success
```

That settles four of the five sub-questions below: the 18-account layout is accepted,
every PDA resolves (including `remote_token_messenger` at domain 19), the Borsh payload
decodes, the Iris-quoted `maxFee` clears the on-chain `min_fee`, and — the one that
matters most for [ADR-0004](adr/0004-fresh-recipient-wallet-strategy.md) — **a sponsor fee
payer distinct from the burn authority is accepted by this account layout.**

### Still unanswered — nothing has been burned

- **No burn has been submitted.** `FlowEngine.submitBridge` assembles the transaction
  (legacy message, sponsor as fee payer, signed by sponsor + fresh wallet +
  `messageSentEventData`) and sends it. It is **wired, not live-verified**: every
  assertion on it runs against an injected fake RPC.
- Whether the real 18-account legacy message fits the transaction size limit in practice.
- Whether the `cctp-forward` hook actually credits HyperCore, which is the question the
  whole step exists to answer.
- Whether the Iris attestation arrives, and the end-to-end latency: Circle claims 15–30
  seconds for a fast transfer.
- The testnet forwarder the message points at is **OQ-3**, which got worse rather than
  better.

**What would close it.** One landed burn on devnet: a signature, its compute usage, and
the HyperCore balance before and after, pasted here. Fund a devnet sponsor keypair, set
`LETHE_SPONSOR_KEYPAIR` / `LETHE_SPONSOR_KEYPAIR_PATH`, and run a real step 5.

**Spike.** [`spikes/04-solana-to-hypercore.ts`](../spikes/README.md)

**Fallback if ❌.** Route via Arbitrum: Solana → Arbitrum by plain CCTP, then Arbitrum →
HyperCore using `CctpExtension`, which is the better-documented path with a full worked
example. Costs an extra hop and an EVM wallet, and adds a visible intermediate step —
but it preserves the privacy property, because the hop happens before the bridge either
way.

**Result.** ⏳ Instruction simulated clean on devnet 2026-11-27, evidence above. **No burn
landed.**

---

## OQ-3 · Is the testnet `CctpForwarder` address correct? ❓

**Question.** Is `0x02e39ECb8368b41bF68FF99ff351aC9864e5E2a2` the `CctpForwarder` on
HyperEVM **testnet**?

**2026-11-27: an attempt was made and it failed to run.** Not refuted, not confirmed —
unreachable. The check needs a HyperEVM testnet JSON-RPC, and
`https://rpc.hyperliquid-testnet.xyz/evm` returned **HTTP 000** (no response at all: no
status line, so this is a connection or DNS failure, not a 4xx from the node) from the
machine that tried. So:

> **The testnet HyperEVM side of this route is doc-sourced and has never been confirmed
> against a live chain.** That covers the testnet `CctpForwarder` in
> `packages/config/src/addresses.ts` (`@confidence testnet UNVERIFIED`) and the
> `CoreDepositWallet` it calls, which we hold no constant for at all — we take Circle's
> word that the forwarder reaches it. Reading a documentation page more carefully does not
> change this, and the last attempt could not read the chain at all.

Record it as what it is: an **open operational risk**, not a paperwork item. It is the
cheapest unknown on this list and the only one whose failure mode is _unrecoverable loss_
rather than a retry, and it is still open after an attempt. Treat the next attempt as
blocking, and budget for the RPC itself being the problem:

- try an alternative HyperEVM testnet RPC, or a block explorer's API;
- if nothing answers, **do not run a testnet bridge at all** — a burn aimed at a
  forwarder address nobody has verified is the single most expensive mistake available in
  this repo.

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

**Result.** ❓ Attempted 2026-11-27, **could not reach**
`rpc.hyperliquid-testnet.xyz/evm` (HTTP 000). The testnet HyperEVM addressing remains
doc-sourced.

---

## OQ-5 · Does `usdSend` work from our relay to the user's destination? ✅

**Confirmed on Hyperliquid testnet, 2026-11-28.** The filler route uses the same code and
the same key slot: `usdSend` from the account in `LETHE_RELAY_POOL` to a destination it
did not create, for a flow that started in a Solana wallet. Accepted three times that day
(5 USDC each; destination `withdrawable` 1 → 6 → 11 → 16). Two prerequisites the runbook now
states: `usdSend` draws on the **perp** balance, so a sender funded in spot needs a
`usdClassTransfer` first, and the destination must already exist on Hyperliquid. Not
observed on mainnet, where the CCTP route would run it.

**Partial as of 2026-11-27.** The hard part — the hand-rolled EIP-712 digest — is
confirmed by Hyperliquid's own server. The transfer itself has never been accepted.

**Re-scoped 2026-11-26.** This question used to ask whether `usdSend` could reach an
address that _does not exist_. That scenario was retired: under
[ADR-0008](adr/0008-adopt-the-orchestrated-seven-step-pipeline.md)'s premise the
destination is the user's own trading account, so it exists. What remained was the plumbing
for step 7 — which has since been written, and is still on the critical path because it
has never moved money.

**Question.** Can the orchestrator's relay account perform a `usdSend` to the user's
existing HyperCore account, and what are the mechanics?

**Why it matters.** Step 7 of the pipeline. Without it the flow stops at the relay with
the user's USDC in it — the worst possible place.

### Answered — the signature, server-confirmed

`packages/hyperliquid/src/usdsend.ts` exists (706 lines, exported as `usdSend`, with
`usdsend.test.ts` beside it) and the orchestrator calls it at step 7 through a **static
import**, with two exported type assertions pinning our request shape to the real
`UsdSendOptions`. The digest is pinned three ways offline — against Hyperliquid's
published `test_sign_usd_transfer_action` vector from their Python SDK (same key, same
`r`, `s`, `v`), by recovering the signer's address from our own digest, and against the
published `EIP712Domain` type hash.

And it is confirmed by the other side. A `usdSend` signed with a random unfunded key,
posted to testnet, came back:

```
{"status":"err","response":"Must deposit before performing actions.
                            User: 0xc32ced09f5a5eadffa849637dd592c5235f80a67"}
```

That address is the one we derived from the key **locally**. Hyperliquid recovered our
signer from our digest, so the domain, the type hash, the struct hash, the `0x1901`
prefix, the 27/28 convention and the zero-padded `r`/`s` are all agreed on by the server.
An unfunded key can only ever be refused, so this probe is free and worth repeating
whenever the encoding is touched.

**What this does not establish:** nothing about a transfer that is _accepted_. A refusal
proves the signature parsed; it does not prove a credited destination, a fee, or a
latency.

### Still unanswered

- Is there a fee on `usdSend` in practice, and does it come out of the transferred
  amount? `preTransferCheck` returns a `fee` field; nobody has compared it to a real
  before/after balance.
- How quickly does the destination's `clearinghouseState` reflect the credit?
- Is there a minimum transfer, or a rate limit we would hit while rotating a relay pool?
- The **mainnet** EIP-712 domain. `chainId` 421614 and `signatureChainId: "0x66eee"` are
  the **testnet** values, and `hyperliquidChain` switches between `"Testnet"` and
  `"Mainnet"`. **Do not guess the mainnet pair.** `usdSend` refuses mainnet by design
  until a run is recorded here, so this stays unknown on purpose rather than by accident.

**What would close it.** Run `spikes/05-hypercore-usdsend.ts` with a funded testnet relay
and paste the `/exchange` response plus the timed credit. Do it **before** the first live
FORWARD: the orchestrator now calls `usdSend` for real, so otherwise the first real
invocation happens with a user's money sitting in the relay.

The original sub-question — _does the EIP-712 payload produce an accepted signature?_ — is
the one that is answered. It was also the one most likely to cost a day, because a wrong
digest fails opaquely.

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
irony of it". Note that this is now a code change rather than a code omission: step 5
currently passes `record.relay` as `hyperCoreRecipient`, and the fallback is to pass
`record.destination` instead.

**Result.** ⏳ `usdSend` implemented and its signature server-confirmed (evidence above).
**No transfer accepted; no fee or latency measured.**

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

1. **Durable state + resume.** ✅ **Implemented 2026-11-27** — and it is the only part of
   OQ-6 that is. `apps/orchestrator/src/store.ts` writes a flow record (amount,
   destination, relay, step reached, signatures) before each step, `FlowEngine.resumeAll`
   re-drives everything left `running` at boot, and `claimStep` makes a second process
   unable to repeat a step that already succeeded. A step that was started and never
   recorded an outcome comes back `in-doubt` and **halts the flow for a human** rather
   than retrying, because the alternative is burning the same USDC twice. Per-flow
   derivation means no key is persisted. _Wired, not live-verified_ against a real crash
   mid-burn. Solves the crash case, not the lost-measurement case.
2. **Escrow the fresh keypair with the user.** Return the encrypted fresh secret key to
   the user at step 2 so they can always recover unilaterally. Removes the custody risk
   entirely — but hands the user a key the orchestrator also holds, which weakens the
   "the user never sees it" property and gives them something to leak.
3. **Timeout refund.** If a flow does not reach step 7 within _N_ minutes, the
   orchestrator sends the funds back to the depositor. Clean, but it _re-links A and B_ —
   the refund transaction is exactly the edge the product exists to remove. Only
   acceptable as an explicit, user-acknowledged failure mode.
4. **Port the vault to Anchor.** The faithful answer. Post-hackathon.

(1) was mandatory and is now in place. **(2) versus (3) is the live question**, and it is
a genuine design decision with a privacy trade-off that should be made deliberately
rather than by default.

**Not a spike — a design decision.** It needs no network experiment, only a choice and an
implementation. Settle it before the first mainnet run, which per
[the roadmap](07-roadmap.md) is day 3.

**Result.** _Open — narrowed._ Candidate (1) implemented; the redeploy and
orchestrator-gone-for-good cases have no answer, so this still blocks mainnet.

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
