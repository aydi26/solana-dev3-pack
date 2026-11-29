# Roadmap

Three days. 27–29 November 2026. Prioritised by what kills the project if it is missing.

**Target: one successful end-to-end run on devnet.** Mainnet is out of scope until
**OQ-6** has an answer — see [the runbook](04-demo-runbook.md).

---

## Priority order, and why

**Risk first, features second.** The [open questions](03-open-questions.md) are
unresolved, and OQ-2 (can we land a CCTP burn from Solana at all?) can invalidate the
whole approach. Discovering that on day three is fatal; discovering it on day one leaves
time for the Arbitrum fallback.

So: **retire the unknowns before building anything that depends on them.**

The cheapest unknown, OQ-4, was already retired during preparation — it was one HTTP GET.
Apply the same instinct to the rest: do the free check before the expensive one. **OQ-3**
and **OQ-7** are the next two freebies.

**Status note, 2026-11-29 — the headline goal is met, by a route this plan did not
foresee.** The definition of success below is "one successful end-to-end run on devnet,
recorded". That exists: several of them, on the **filler route**
([ADR-0011](adr/0011-filler-settlement-route-for-devnet.md),
[ADR-0012](adr/0012-filler-direct-delivery.md)), Solana devnet → Hyperliquid testnet, one
signature, 6.5 s on the direct variant. Re-verified against the devnet ledger on
2026-11-29.

**What this plan got wrong, usefully.** It assumed the unknowns would gate the code. The
opposite happened: the code landed first, and then the spikes revealed that **the planned
route does not work** — the CCTP route's `ephemeral → ephemeral` REDISTRIBUTE fails on
devnet (OQ-1) and needs a Hyperliquid _mainnet_ account nobody had. The filler route was
not in any version of this document. It exists because running the spikes forced a
redesign on day 2, which is exactly what "retire the unknowns before building on them" was
supposed to buy, arriving later than hoped and still in time.

**So read the tables below as a record, not a plan.** The remaining critical path on day 3
is rehearsal and narration, plus one ten-minute operational fix:
[privacy model §3.6](02-privacy-model.md) — rehearse from a wallet A the filler has never
paid, or the demo's on-chain story has a direct `filler → A` edge in it.

---

## Day 1 (27 Nov) — retire the unknowns

Goal by end of day: **we know whether the architecture works.**

| #   | Task                                                  | Outcome                                                                                                                                                                    |
| --- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Spike OQ-3** — verify the testnet forwarder         | ❓ **still open.** Attempted; `rpc.hyperliquid-testnet.xyz/evm` answered HTTP 000. Now moot for the demo — the filler route never burns — and still blocks any CCTP bridge |
| 2   | **Spike OQ-7** — do TEE-derived keys survive redeploy | ❓ **not run.** Mitigated by design (relay key is a sealed secret, not derived), so it never became blocking                                                               |
| 3   | **Spike OQ-1** — MagicBlock devnet round trip         | ⏳ **partly answered, and it reshaped the project.** DEPOSIT lands, devnet USDC accepted, the login 422 was ours and is fixed. **`ephemeral → ephemeral` fails (`0x1`)**   |
| 4   | **Spike OQ-2** — land a burn, not a simulation        | ⏳ **no burn landed.** Simulation stays clean. Superseded for the demo by the filler route                                                                                 |
| 5   | **Spike OQ-5** — `usdSend` from a relay stand-in      | ✅ **confirmed on HL testnet.** Accepted repeatedly; destination credited. Two traps found: `usdSend` spends the **perp** balance, and the destination must already exist  |
| 6   | **Pre-activate the relay on Hyperliquid mainnet**     | ⬜ **not done, and no longer needed for the demo** — the filler route needs nothing on mainnet. Still required before any CCTP run                                         |
| 7   | Paid RPC endpoint configured                          | ⬜ open. Public devnet held up through the rehearsals, but it is the obvious thing to throttle live                                                                        |
| 8   | **Decide OQ-6** — the escape hatch                    | ❓ **undecided, and still gates mainnet entirely.** Durable store + resume is implemented; the lost-measurement and orchestrator-gone cases are not                        |

**The decision point this table was built around fired, and the answer was neither branch
that was written down.** The plan said: if OQ-2 fails, switch to Arbitrum; if OQ-5 fails,
drop the relay. What actually happened is that **OQ-1 failed** — the hop before the bridge
— and the fix was to replace the whole settlement leg with a filler, keeping the private
transfer that does work (`base → base`). Worth remembering next time: the pre-written
fallbacks covered the risks that were legible, and the one that bit was the step everybody
assumed was the safe part.

**Two decision points, both at the end of day 1. Neither can wait until day 3.**

**If OQ-2 is ❌** — switch to the Arbitrum route (Solana → Arbitrum plain CCTP, then
Arbitrum → HyperCore with `CctpExtension`). Better documented, one more hop, same privacy
property, and per the OQ-4 measurement marginally _cheaper_ per transfer. The hop happens
before the bridge either way.

**If OQ-5 is ❌** — drop steps 6 and 7. Step 5 names the user's destination directly in
`hookData`: no relay, no pool, no EVM signer, no second service. It is still a one-line
change, now in the other direction — `stepBridge` passes `record.relay` today and would
pass `record.destination` instead.
The cost is one specific, nameable leak — an observer learns that account X was funded
through the pool, and for how much — not the whole privacy property. See
[ADR-0008](adr/0008-adopt-the-orchestrated-seven-step-pipeline.md), "the relay pool, and
the irony of it".

Note what this decision is **not**: adopting
[ADR-0007](adr/0007-two-hop-destination-via-hypercore-transfer.md). The relay is already
part of the pipeline under ADR-0008, which superseded 0007. OQ-5 verifies step 7's
plumbing; it does not re-open the architecture.

Spikes 3, 5 and 7 are independent and cheap; 1 and 2 can run in parallel with them if
there are two of you.

---

## Day 2 (28 Nov) — make it work, then make it visible

Goal by end of day: **one successful end-to-end run on devnet, and a UI that shows it.**

| #   | Task                                               | State                                                                                              |
| --- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| 1   | Implement `buildDepositForBurnWithHookInstruction` | ✅ done; ported, not re-derived. Devnet simulation clean, **no burn landed**.                      |
| 2   | Sponsor fee payer for the bridge transaction       | ✅ done in `FlowEngine.submitBridge`, with the fresh-wallet-is-not-fee-payer assertion             |
| 3   | Route `sendTo: "ephemeral"` correctly              | ⬜ still blocked on OQ-1 — nobody has confirmed where those transactions go                        |
| 4   | **Orchestrator service — steps 2, 6, 7**           | ✅ done, plus 4, 5 and the durable flow store. Wired, not live-verified.                           |
| 5   | **First successful end-to-end run on devnet**      | ✅ **done, on the filler route.** Several runs, devnet → HL testnet, one signature, 6.5 s          |
| 6   | `cli rescue` — withdraw a stranded private balance | ⬜ still open, and now has a concrete claimant: 5 devnet USDC are stuck in the failed CCTP deposit |
| 7   | **Demo UI, steps 1–3**                             | ✅ done — one-popup deposit, live pipeline view, retry only when nothing was submitted             |
| 8   | Amount rounding to coarse denominations            | ⬜ **not done, and it is the cheapest privacy win left.** [§3.2](02-privacy-model.md)              |

**Row 5 is met and rows 3, 6 and 8 are not.** Row 3 is moot on the filler route, which
never asks MagicBlock to route into the rollup — the orchestrator refuses a transfer whose
`sendTo` is not `base`, rather than guessing. Rows 6 and 8 are genuine gaps, and row 8 is
the one worth the remaining time: standardised amounts are a validation constraint, not an
architecture change, and they close the side channel the demo is most exposed to.

**One more thing landed on day 2 that this plan never listed**: a production bundle fix.
The `vendor-misc` and `vendor-web3` chunks imported each other, so the deployed page died
on load with "Cannot access 'x' before initialization" while `vite dev` — which does not
split chunks — looked fine. Worth internalising: **the dev server is not the artefact you
present.** Check the production build on the presenting machine.

### The TEE is day 2, and it is cheap

[ADR-0009](adr/0009-run-the-orchestrator-in-a-tee.md) is accepted: the orchestrator ships
as a container to an Intel TDX confidential VM (Phala Cloud / dstack). It is **additive,
not a rewrite**, provided you build the service with key loading behind a single
interface.

| Step                                                                 | Effort     | Drop if short?                                      |
| -------------------------------------------------------------------- | ---------- | --------------------------------------------------- |
| Deploy the same container to Phala Cloud                             | ~1h        | **No** — without it the pitch is "trust our server" |
| Fresh keypair → in-enclave derivation; relay key → **sealed secret** | ~2h        | No                                                  |
| Solana attestation (Mode A) + published measurement                  | half a day | **Yes**                                             |

Two things to get right, both in the ADR:

- **The destination is ECIES-encrypted to the enclave's derived key, client-side.** This
  supersedes the ADR's original "TLS must terminate inside the CVM" requirement: the
  ciphertext can cross untrusted hops, so no proxy added later can quietly expose the
  destination. Terminate TLS inside the CVM anyway; just do not rely on it.
- **Never derive the relay key from the enclave measurement.** It would orphan a
  pre-activated, funded HyperCore account on every code change. Sealed secret, not
  derivation.

And one thing not to claim until it is deployed: **nothing may describe the mapping as
hardware-protected while the orchestrator still runs as a plain process.** See
[privacy model §7](02-privacy-model.md), third list.

### Why the UI is day 2, not day 3

The judging surface for a privacy product is **legibility**. A terminal log proves the
flow works; it does not make anyone _feel_ it. The two-column diff — what an observer
sees versus what happened — is the pitch.

And UI steps 1–3 need no wallet and no funds, so they can be built while step 5 is still
blocked. That makes them the correct parallel work for a second person on day 1.

The UI must also surface `isHardwareBacked`. Two of the three TEE modes provide no
privacy at all, and a UI that looks identical in all three is a lie by omission.

---

## Day 3 (29 Nov) — rehearse, record, present

Goal: **a demo that cannot fail, because it has already succeeded twice.**

| #   | Task                                                                                       | State           |
| --- | ------------------------------------------------------------------------------------------ | --------------- |
| 0   | **Fresh wallet A, never paid by the filler** ([§3.6](02-privacy-model.md)) — do this first | ⬜ **blocking** |
| 1   | **Full devnet rehearsal** on the filler route, direct variant. A real run, not a dry run   | ⬜              |
| 2   | **Screen-record it.** Tested on the presentation machine, on the **production build**      | ⬜              |
| 3   | Walk [the runbook](04-demo-runbook.md) checklist end to end                                | ⬜              |
| 4   | Explorer tabs pre-opened — A's tx, the delivery, the HL destination                        | ⬜              |
| 5   | Rehearse the _narration_, including the honest limits                                      | ⬜              |
| 6   | Finalise README and submission                                                             | ✅ resynced     |
| 7   | Present                                                                                    | ⬜              |

**Row 0 is first for a reason.** The flow is clean and the rehearsal accounts are not; a
judge who opens wallet A on an explorer sees `filler → A, 5 USDC` before they see anything
the product does. It is the cheapest and highest-leverage task on this page.

**Do not write code on day 3** beyond fixing something the rehearsal breaks. The marginal
feature is worth less than a rehearsed demo. The one exception worth considering is
standardised amounts (day 2, row 8), because it is a validation constraint rather than an
architecture change and it closes the side channel the demo is most exposed to.

A mainnet rehearsal is **not** on this list. It needs OQ-6 answered and a working devnet
run first; the runbook's mainnet section says what else.

### Rehearse the limits out loud

> "No transaction in that flow names both my wallet and the account that paid out — you
> can check it on the explorer, and the orchestrator refuses to even hand the wallet a
> transaction that would. What it does not hide: the amount is the same at every hop, the
> whole thing took six seconds, and I was the only flow in the pool — so amount and timing
> still line up. The mechanism is sound; this configuration is maximally correlatable. And
> the filler sees both ends, so it is not trustless either."

Three things in that paragraph are worth saying in that order: the property, checkable;
the limits, volunteered; the trust assumption, named. It is longer than a slogan and it is
the version that survives the follow-up question.

**Say which route.** "It works end to end" is true of the filler route and false of CCTP.
An unqualified version invites a judge to ask about the burn, and there is no burn.

Volunteering this reads as competent. Getting caught overclaiming does not recover.
Practice saying it as fluently as the pitch.

---

## Stretch goals, in value order

Only after an end-to-end run and a working UI.

| Goal                                         | Why it is worth more than it looks                                                                                                                                                                                                                                                   |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Stealth handles** (`/v1/spl/stealth-pool`) | Closes [privacy model §3.5](02-privacy-model.md) — the API operator currently sees both wallets. The only stretch goal that _strengthens the privacy claim_ rather than polishing it.                                                                                                |
| **Anonymity-set display**                    | "Currently sharing this pool with N others" is honest, concrete, and a better answer than a vague privacy claim. Needs the OQ-1 measurement.                                                                                                                                         |
| **Relay rotation (N > 1)**                   | N = 1 is enough for a demo, and the honest framing is "one relay today, rotation next". Rotation stops any single relay accumulating the full set of destinations.                                                                                                                   |
| **Configurable delay**                       | Mitigates timing correlation. At odds with a live demo, so make it a setting with a visible trade-off.                                                                                                                                                                               |
| **Mobile layout**                            | Solana Mobile track, Seeker phones. A responsive single column is most of the way there.                                                                                                                                                                                             |
| **Shareable receipt**                        | Shows the broken link, with nothing identifying in the URL. Good for judges who look after the demo.                                                                                                                                                                                 |
| **Magic Actions**                            | Could let the enclave trigger the CCTP burn directly, collapsing steps 4 and 5 and removing the public UNSHIELD entirely. **Architecturally the most interesting idea in the project** — and far too speculative for a three-day build. Write it up as future work; do not start it. |

---

## Explicitly not doing

Saying no on day 0 is cheaper than saying no on day 2.

- **A mainnet run.** Gated on OQ-6, OQ-2 and OQ-5. Not a stretch goal; a prerequisite
  chain.
- **A smart contract of our own.** We compose existing infrastructure. A custom program
  is audit surface we cannot cover in three days — including porting the earlier
  implementation's vault to Anchor, which is the right post-hackathon direction and the
  wrong three-day one (ADR-0008, "alternatives considered").
- **Multi-chain sources.** Solana only. Adding Ethereum doubles the surface and proves
  nothing new.
- **Withdrawals from Hyperliquid.** Out of scope, and the forwarder does not support
  HyperCore → Solana anyway.
- **Our own relayer or sequencer.** MagicBlock's gasless mode already solves it.
- **A token.** No.
- **Account abstraction, session keys, social login.** Nice, orthogonal, not the point.
- **Extensible abstractions.** One concrete implementation beats a pluggable one at this
  timescale.

---

## Definition of a successful hackathon

Ranked. Each line is worth more than everything below it.

1. ✅ **One successful end-to-end run on devnet, recorded.** Met on the filler route,
   several times, and re-verified against the ledger rather than against the diff. Not met
   on the CCTP route, which is the design the architecture doc leads with — so **say which
   route** whenever this is claimed.
2. ✅ **A UI that makes the privacy property legible.** One approval, a live pipeline view,
   and the production build driven end to end in a real browser.
3. ✅ **An honest privacy model we can defend under questioning** — and it earned its keep:
   §3.6 exists because a sweep found the ledger contradicting a sentence four documents
   were repeating. The model caught the project out, which is the only real test of one.
4. ⏳ **The open questions resolved and documented.** OQ-4 and OQ-5 resolved with pasted
   output; OQ-1 and OQ-2 partial; OQ-3, OQ-6 and OQ-7 still open and honestly marked.
5. ✅ **A repo a stranger can clone and run** — with the filler route documented as the one
   that works and CCTP as the mainnet design that does not yet.

**(1) happened, so there is a real demo rather than a slideshow.** What is left is not
construction: it is rehearsing the narration, including the limits — and the one
operational fix in §3.6, which costs ten minutes and without which the strongest claim in
the pitch is contradicted by the first account history a judge opens.
