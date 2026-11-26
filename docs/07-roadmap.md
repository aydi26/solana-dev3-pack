# Roadmap

Three days. 27–29 November 2026. Prioritised by what kills the project if it is missing.

---

## Priority order, and why

**Risk first, features second.** Four [open questions](03-open-questions.md) are
unresolved, and OQ-2 (can we land a CCTP burn from Solana at all?) can invalidate the
whole approach. Discovering that on day three is fatal; discovering it on day one leaves
time for the Arbitrum fallback.

So: **retire the unknowns before building anything that depends on them.**

The cheapest unknown, OQ-4, was already retired during preparation — it was one HTTP GET. Apply the same instinct to the rest: do the free check before the expensive one.

---

## Day 1 (27 Nov) — retire the unknowns

Goal by end of day: **we know whether the architecture works.**

| #   | Task                                                    | Why                                                                       | Blocks             |
| --- | ------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------ |
| 1   | **Spike OQ-4** — capture Circle's fee response          | One GET. Reconciles `IrisFeeEntry` with reality.                          | fee math           |
| 2   | **Spike OQ-3** — verify the testnet forwarder           | Two minutes; prevents an unrecoverable loss                               | any testnet bridge |
| 3   | **Spike OQ-1** — MagicBlock devnet round trip           | Legs 1–3 are 75% of the product                                           | everything         |
| 4   | **Spike OQ-2** — `depositForBurnWithHook` from Solana   | The highest-risk unknown. If it fails we pivot to Arbitrum.               | leg 4              |
| 5   | **Spike OQ-5** — HyperCore `usdSend` to a fresh address | Gates ADR-0007. Cheap, and it could collapse the two demo paths into one. | leg 4 design       |
| 6   | Activate the demo Hyperliquid account                   | Needed by the runbook; trivial but easy to forget                         | the demo           |
| 7   | Paid RPC endpoint configured                            | Public endpoints will rate-limit the demo                                 | the demo           |

**Two decision points, both at the end of day 1. Neither can wait until day 3.**

**If OQ-2 is ❌** — switch to the Arbitrum route (Solana → Arbitrum plain CCTP, then
Arbitrum → HyperCore with `CctpExtension`). Better documented, one more hop, same privacy
property, and per the OQ-4 measurement marginally _cheaper_ per transfer. The hop happens
before the bridge either way.

**If OQ-5 is ✅** — adopt [ADR-0007](adr/0007-two-hop-destination-via-hypercore-transfer.md):
bridge to a relay account we pre-activate, then `usdSend` to the user's destination. Three
benefits at once: the silent-failure class leaves the CCTP leg, the user's destination
stops being published on Solana, and the runbook's two demo paths become one. Costs a
custody hop, which means amending the custody claims in the README and the privacy model
— do that in the same PR.

Spikes 2, 3 and 5 are independent and cheap; 1 and 4 can run in parallel with them if
there are two of you.

---

## Day 2 (28 Nov) — make it work, then make it visible

Goal by end of day: **one successful end-to-end run, and a UI that shows it.**

| #   | Task                                               | Why                                                                                                                         |
| --- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| 1   | Implement `buildDepositForBurnWithHookInstruction` | Port from Circle's `examples/v2/solana.ts`. Do not re-derive the PDAs.                                                      |
| 2   | Sponsor fee payer for the bridge transaction       | Wallet B has no SOL and A must never fund it                                                                                |
| 3   | Route `sendTo: "ephemeral"` correctly              | Blocked on OQ-1                                                                                                             |
| 4   | **First successful end-to-end run on devnet**      | The milestone that matters                                                                                                  |
| 5   | `cli rescue` — withdraw a stranded private balance | **Required before any mainnet run.** Without it, a failed flow can leave funds unreachable in practice.                     |
| 6   | **Demo UI, steps 1–3**                             | Preflight input, fee breakdown, the two-column observer-vs-reality view. See [`apps/web/README.md`](../apps/web/README.md). |
| 7   | Amount rounding to coarse denominations            | Cheap mitigation for [privacy model §3.2](02-privacy-model.md); also a good talking point                                   |

### The TEE is day 2, and it is cheap

[ADR-0009](adr/0009-run-the-orchestrator-in-a-tee.md) is accepted: the orchestrator ships
as a container to an Intel TDX confidential VM (Phala Cloud / dstack). It is **additive,
not a rewrite**, provided you build step 1 above with key loading behind a single
interface.

| Step                                                                 | Effort     | Drop if short?                                      |
| -------------------------------------------------------------------- | ---------- | --------------------------------------------------- |
| Deploy the same container to Phala Cloud                             | ~1h        | **No** — without it the pitch is "trust our server" |
| Fresh keypair → in-enclave derivation; relay key → **sealed secret** | ~2h        | No                                                  |
| Solana attestation (Mode A) + published measurement                  | half a day | **Yes**                                             |

Two things to get right, both in the ADR:

- **TLS must terminate inside the CVM.** A proxy in front that decrypts first destroys
  the whole point — the destination would arrive in plaintext outside the enclave.
- **Never derive the relay key from the enclave measurement.** It would orphan a
  pre-activated, funded HyperCore account on every code change. Sealed secret, not
  derivation.

### Why the UI is day 2, not day 3

The judging surface for a privacy product is **legibility**. A terminal log proves the
flow works; it does not make anyone _feel_ it. The two-column diff — what an observer
sees versus what happened — is the pitch.

And UI steps 1–3 need no wallet and no funds, so they can be built while leg 4 is still
blocked. That makes them the correct parallel work for a second person on day 1.

---

## Day 3 (29 Nov) — rehearse, record, present

Goal: **a demo that cannot fail, because it has already succeeded twice.**

| #   | Task                                                        |
| --- | ----------------------------------------------------------- |
| 1   | **Full $1 mainnet rehearsal.** A real run, not a dry run.   |
| 2   | **Screen-record it.** Tested on the presentation machine.   |
| 3   | Walk [the runbook](04-demo-runbook.md) checklist end to end |
| 4   | Wallet B keypair backups verified, explorer tabs pre-opened |
| 5   | Rehearse the _narration_, including the honest limits       |
| 6   | Finalise README and submission                              |
| 7   | Present                                                     |

**Do not write code on day 3** beyond fixing something the rehearsal breaks. The
marginal feature is worth less than a rehearsed demo.

### Rehearse the limits out loud

> "This is not anonymity. I used a privacy tool and that is public. And because I ran
> the whole flow in sixty seconds for the demo, the amounts and timing line up — which
> is the one way you could still correlate them."

Volunteering this reads as competent. Getting caught overclaiming does not recover.
Practice saying it as fluently as the pitch.

---

## Stretch goals, in value order

Only after an end-to-end run and a working UI.

| Goal                                         | Why it is worth more than it looks                                                                                                                                                                                                                                                  |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Stealth handles** (`/v1/spl/stealth-pool`) | Closes [privacy model §3.5](02-privacy-model.md) — the API operator currently sees both wallets. The only stretch goal that _strengthens the privacy claim_ rather than polishing it.                                                                                               |
| **Anonymity-set display**                    | "Currently sharing this pool with N others" is honest, concrete, and a better answer than a vague privacy claim. Needs the OQ-1 measurement.                                                                                                                                        |
| **Configurable delay**                       | Mitigates timing correlation. At odds with a live demo, so make it a setting with a visible trade-off.                                                                                                                                                                              |
| **Mobile layout**                            | Solana Mobile track, Seeker phones. A responsive single column is most of the way there.                                                                                                                                                                                            |
| **Shareable receipt**                        | Shows the broken link, with nothing identifying in the URL. Good for judges who look after the demo.                                                                                                                                                                                |
| **Magic Actions**                            | Could let the enclave trigger the CCTP burn directly, collapsing legs 3 and 4 and removing the public UNSHIELD entirely. **Architecturally the most interesting idea in the project** — and far too speculative for a three-day build. Write it up as future work; do not start it. |

---

## Explicitly not doing

Saying no on day 0 is cheaper than saying no on day 2.

- **A smart contract of our own.** We compose existing infrastructure. A custom program
  is audit surface we cannot cover in three days.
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

1. **One successful end-to-end run on mainnet, recorded.** Everything else is
   commentary.
2. A UI that makes the privacy property legible to someone who has never heard of CCTP.
3. An honest privacy model we can defend under questioning.
4. Four open questions resolved and documented.
5. A repo a stranger can clone and run.

If only (1) happens, we have a real demo. If (2)–(5) happen without (1), we have a
slideshow.
