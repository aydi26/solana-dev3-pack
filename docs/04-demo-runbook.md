# Demo runbook

For 29 November 2026. Read it fully before the day, not on the day.

**Devnet is the path.** Mainnet is out of scope until **OQ-6** has an answer; its
guidance is kept at the bottom, demoted deliberately, not deleted.

---

## Before you plan a run at all

**Demo the filler route.** It is the one that has completed real flows. Everything in this
table is about choosing it deliberately rather than falling back to it on stage.

| Gate                                             | State                                                       | Consequence                                                                         |
| ------------------------------------------------ | ----------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| **Clean wallet A** ([§3.6](02-privacy-model.md)) | ⬜ **not done — the rehearsal wallet is dirty**             | **9 transactions name both A and the filler.** A judge on an explorer sees the edge |
| Filler route end to end                          | ✅ complete flows, devnet → HL testnet, 6.5 s direct        | This is the demo. Rehearse it once more on the day                                  |
| Step 7 `usdSend` (**OQ-5**)                      | ✅ accepted repeatedly; destination credited                | Proven. Two traps: perp balance, and the destination must exist                     |
| Private round trip (**OQ-1**)                    | ⏳ DEPOSIT lands; **`ephemeral → ephemeral` fails** (`0x1`) | The CCTP route cannot run. The filler route does not use that hop                   |
| Step 5 burn (**OQ-2**)                           | ⏳ built and simulated clean on devnet; **never submitted** | Do not demo CCTP. A live run would submit for the first time on stage               |
| Testnet `CctpForwarder` (**OQ-3**)               | ❓ UNVERIFIED — a live check could not reach the RPC        | **Do not run any testnet bridge.** Moot on the filler route, which never burns      |
| Filler inventory + destination activated         | ⬜ check on the day                                         | INVENTORY reads zero and the flow stops at step 6 with the USDC at the filler       |
| Escape hatch (**OQ-6**)                          | ❓ open (durable resume done; redeploy case not)            | Blocks mainnet, full stop. Applies to the filler too — it is custodial              |
| Hardware attestation                             | ⬜ `isHardwareBacked` false                                 | **Do not say "hardware-protected".** Whoever runs the process reads the mapping     |

**The first row is the one to act on, and it is ten minutes.** The flow's transactions are
clean — re-verified on chain on 2026-11-29, every run, lookup-table addresses resolved and
checked along with the static keys. The _accounts_
are not: recycling scarce devnet USDC wrote 8 `filler → A` transfers of 5 USDC each, plus
one dust transfer. Nothing in the pipeline did that, and an observer cannot tell the
difference. **Rehearse and present from a wallet A the filler has never paid**, and never
recycle into it.

**What changed since this file was first written.** The blockers used to be missing
functions, then missing runs; now they are a missing _rehearsal_ on clean accounts. The
first execution of `usdSend` has already happened, off stage, which was the point. The
first execution of `submitBridge` still has not — so it must not happen during the
presentation, which is an argument for demoing the filler route rather than a caveat
about it.

**Script the narration to the route you are running.** "It works end to end" is true of
the filler route and false of CCTP; see [privacy model §7](02-privacy-model.md), which
holds the exact sentences.

---

## The premise that makes this simple

**The user is funding their own Hyperliquid account.** A trader wants the account they
already trade from to stop being publicly attached to their funding wallet.

So the destination always exists, is always already activated, and never pays
Hyperliquid's 1 USDC new-account fee. Circle's testnet rule — that the recipient must
exist on Hyperliquid **mainnet** — is satisfied by the presenter's own real account.

**There is therefore one demo, not two.** An earlier version of this runbook split into a
mainnet path and a testnet path because it assumed the destination might be a
never-before-seen address. That is not the product. Devnet is a faithful rehearsal of the
real thing, not a concession.

What you demonstrate is **not** "the destination is brand new". It is: _this account was
funded, and nothing on chain says by whom._

Two constraints still apply and still matter:

- **Testnet transfers are capped at 1000 USDC** by Circle.
- **The relay account is the one thing that is new**, and Circle will refuse a deposit to
  it until it exists on Hyperliquid **mainnet** — even during a devnet rehearsal.
  Pre-activate it once, before the event, with real USDC. This is the inverse of the
  problem the old runbook worried about, and it is the one that can actually bite you.

---

## The demo — devnet, free

**What it proves:** the confidential hop, for real, with the presenter's own Hyperliquid
account as the destination. Which is the actual use case, so nothing is staged.

**Cost:** nothing on Solana. The one real expense is pre-activating the relay on
Hyperliquid mainnet (1 USDC, once, before the event).

**What devnet is faithful about:** fee estimation. Sandbox and production Iris quotes
agreed to within 4 base units when measured — see
[OQ-4's evidence](03-open-questions.md#resolved) — so `pnpm cli quote` is trustworthy on
devnet.

### Preparation (do this before the 29th)

- [ ] `solana airdrop 2 --url devnet` and devnet USDC from Circle's faucet
      (mint `4zMMC9…ncDU`). **Devnet USDC is not mainnet USDC**; always pass `mint`.
- [ ] Fund the sponsor fee payer with devnet SOL. **Not from wallet A** — see below.
- [ ] **Pre-activate the relay account on Hyperliquid _mainnet_.** This is the one
      account in the pipeline that is new, and Circle refuses deposits to accounts that
      do not exist on mainnet — regardless of which network you are rehearsing on.
      Deposit a small amount to it through the Hyperliquid UI. Forgetting this is the
      most likely cause of a failed run.
- [ ] Record the destination — **your own HyperCore account**. Run
      `pnpm cli preflight --recipient 0x… --network devnet` and confirm green. It will
      report that it checked **mainnet**; that is correct, not a bug.
- [ ] **Resolve OQ-3.** The testnet `CctpForwarder` address is UNVERIFIED, and a wrong
      forwarder strands even test funds and wastes an afternoon. Two-minute check.
- [ ] Dry run: `pnpm cli plan --recipient 0x… --amount 10 --network devnet`. Check the
      hook data and the credited amount.
- [ ] Fund the sponsor and do a **full rehearsal** the day before. Not a dry run — a real
      devnet run. Every step is wired now, so the rehearsal is the **first execution** of
      `submitBridge` and of `usdSend` against a live network. Expect it to find something;
      that is what it is for. Record the burn signature and the compute usage in
      [open questions](03-open-questions.md) per [CONTEXT.md](../CONTEXT.md) rule 6.
- [ ] Screen-record the rehearsal. If the live network fails, you still have a demo.
- [ ] Check the demo wallet exposes `signAllTransactions`, so the one-popup narration is
      true on the machine you present from.

### Critical: do not fund the sponsor or the relay from wallet A

Wallet A must have **no on-chain relationship** with the sponsor or the relay, because
both are publicly linked to the fresh wallet. An `A → sponsor → fresh` chain is just a
slower `A → fresh` and reconstructs the link you are on stage to claim you broke. Fund
them from a separate source.

If someone in the audience checks, this is what they will check.

### Running it

Check the systems from the terminal, then run the flow in the browser. **`pnpm cli run`
is not the demo path** — it uses the earlier local sequencing in `packages/core`, whose
bridge submission is still a stub, so it cannot complete a flow regardless of the network.

```bash
export LETHE_NETWORK=devnet
export LETHE_MAX_AMOUNT_USDC=12

pnpm cli doctor                                                   # four systems, ten seconds
pnpm cli preflight --recipient 0xYourHyperliquidAddress           # typo catcher
pnpm cli plan --recipient 0xYourHyperliquidAddress --amount 10    # dry run, signs nothing
```

`--network devnet` on each command overrides `.env`, so you can switch without editing a
file mid-presentation. `devnet` is also the default if `LETHE_NETWORK` is unset.

Then the flow itself:

```bash
pnpm orchestrator              # :8787 — steps 2 and 4–7, needs LETHE_TEE_MOCK_SEED
pnpm --filter @lethe/web dev   # :5173 — connect wallet, review the plan, deposit
```

The UI asks for **one** wallet approval covering steps 1 and 3, submits them in order, and
then polls `GET /v1/flows/:id` while the orchestrator drives 4–7. Two things to know
before you narrate it:

- **A wallet without `signAllTransactions` will ask twice**, and the UI says so rather
  than prompting silently. Check your demo wallet beforehand so the narration matches.
- If step 3's blockhash expires while step 1 confirms, the UI asks for one more signature
  and submits the REDISTRIBUTE alone. That is the designed path, not a failure — see
  [ADR-0010](adr/0010-four-on-chain-transactions-is-the-floor.md).

### What to show on screen

Order matters. The last step is the proof; everything before it is the setup.

1. **Your Hyperliquid account.** Its deposit history. "This is where I trade. Today it is
   funded from a wallet anyone can connect to me."
2. **Wallet A on a Solana explorer.** Its full history. "This is me."
3. **Run the flow.** Narrate the seven steps as they appear. **One approval** covers the
   deposit and the redistribute — two transactions, one popup, and say why they are two:
   putting them in one transaction would publish the link you are on stage to claim you
   broke. Everything after that is the orchestrator's.
4. **The fresh wallet on the explorer.** Created minutes ago. Took USDC out of a pool.
   **Nothing connects it to wallet A.**
5. **Your Hyperliquid account again.** The balance went up. The deposit came from the
   relay, same as everyone else's. _(Recording, until a burn and a forward have actually
   landed once — OQ-2 and OQ-5.)_
6. **Wallet A's history one more time.** A single deposit into the pool. No transfer to
   the fresh wallet, no SOL to it — nothing.

**Step 6 is the proof.** It is the absence of a transaction, which is a hard thing to
show, so slow down and say what you are _not_ seeing.

### Say this out loud

The narration below describes the pipeline with the relay in place. The orchestrator's
burn does name the relay, so **the relay sentence is allowed if and only if you are
demonstrating the orchestrator path and a burn has actually landed.** Two cases where it
is not:

- **No burn has landed yet.** Then say "the burn is built to name a shared relay; we have
  not landed one yet" — not "the destination never appears on chain".
- **You are showing `cli plan` or `cli run`.** That path still puts your destination in
  `hookData`. Cut the relay sentence and say the destination is visible.

> "I just funded my own trading account. On chain you can see that someone put ten
> dollars into a shared pool, and that my account received ten dollars from a relay that
> serves everybody. The transfer in between ran inside an Intel TDX enclave, so it is not
> published. Nothing links my funding wallet to my trading account."

And then, immediately:

> "This is not anonymity. Using a privacy tool is itself public. And because I ran the
> whole thing in sixty seconds for the demo, the amounts and the timing line up — which
> is the one way you could still correlate them. In real use you would round the amount
> and wait."

**Say the second part.** It is a better answer than whatever a judge was about to ask, and
a privacy project that volunteers its own limits reads as competent rather than naive. A
project that overclaims and gets caught does not recover.

If asked where the trust sits, do not reach for a reassuring answer. Say it plainly:

> "Three places. MagicBlock runs the rollup enclave. Our orchestrator holds the fresh
> wallet between steps three and seven, so it is custodial for those few minutes. And the
> earlier implementation this derives from ran that orchestrator inside SGX; ADR-0009
> takes us there on Intel TDX and is accepted, but it is not deployed yet — so today you
> are trusting us not to log the mapping. That is the honest weak point."

Do not say "hardware-protected", "verifiable on chain", or "nobody can read the
destination" until the orchestrator actually runs in `dstack` mode. See
[privacy model §7](02-privacy-model.md).

---

## The filler route — devnet, no Hyperliquid mainnet account needed

The CCTP route needs a relay that exists on Hyperliquid **mainnet**. If nobody on the team
has one, run the filler route instead ([ADR-0011](adr/0011-filler-settlement-route-for-devnet.md)).
The user signs once; the destination is paid on Hyperliquid **testnet** by the filler.

1. **Keys.** The filler's HyperCore key goes in `LETHE_RELAY_POOL` /
   `LETHE_RELAY_EVM_KEY_SEALED`. Generate a Solana keypair for the filler's settlement
   account and put its pubkey in `LETHE_FILLER_SOLANA_ADDRESS` — only the pubkey; the
   orchestrator never needs that key.
2. **Fund the filler on Hyperliquid testnet** with more USDC than the demo will move. The
   testnet faucet only serves addresses that have deposited on mainnet, so this usually
   means a teammate sending testnet USDC to the filler with `usdSend`. **`usdSend` spends
   the perp balance (`withdrawable`)**: USDC that arrived in spot needs a
   `usdClassTransfer` with `toPerp: true` first, or INVENTORY reads zero.
3. **Activate the destination** on Hyperliquid testnet: it must have held a balance there,
   because `usdSend` refuses an account it has never seen. One small send from the filler
   does it; Hyperliquid keeps 1 USDC of the first one as the activation fee.
4. **Sponsor SOL.** The sponsor pays every settlement and the filler's token-account rent
   (~0.002 SOL the first time).
5. **Switches.** Orchestrator: `LETHE_SETTLEMENT=filler`. Web:
   `VITE_LETHE_SETTLEMENT=filler`. Recommended: `LETHE_FILLER_DIRECT=true` and
   `VITE_LETHE_FILLER_DIRECT=true` — MagicBlock delivers straight to the filler, three
   transactions instead of four ([ADR-0012](adr/0012-filler-direct-delivery.md)); one
   direct flow runs at a time, so do not start a second tab mid-flow. Optional:
   `LETHE_PRIVATE_MAX_DELAY_SECONDS` for a random delivery delay, `LETHE_FILLER_FEE_USDC`
   (mirror it in `VITE_LETHE_FILLER_FEE_USDC`).
   **The user's wallet** needs the amount plus MagicBlock's 0.1% fee in USDC, and 0.012
   SOL (a first deposit costs about 0.0095, later ones 0.0045); the orchestrator refuses to build the transfer otherwise, before any popup.
6. **Before step 2 is done,** `LETHE_FILLER_ALLOW_UNREADY=true` lets you run the Solana half:
   the flow stops at step 6 with the USDC at the filler on Solana (`filler-solana`). Once
   the filler is funded and the destination active, `POST /v1/flows/:flowId/resume`
   completes it — step 6 is a read, so it is safe to repeat. A flow left failed there
   reserves nothing; its 5 USDC sit with the filler on Solana until you resume it or
   settle it by hand. Set the switch back to `false` for the demo, so a missing inventory
   is refused before anyone signs.
7. **The page and the orchestrator must agree.** The page reads the route from
   `GET /v1/health` before the intent and refuses a mismatch; it also refuses an intent
   that quotes less than the page displayed.

What to show: the user's transaction on the explorer lists only their wallet and
MagicBlock's vault; the fresh wallet's history starts with a delivery paid by MagicBlock's
validator that does not list the user; the settlement is paid by the sponsor; the fresh
wallet holds 0 SOL. With direct delivery: the filler's token account receives a delivery
paid by MagicBlock's validator that does not list the user, and its `usdSend` to the
destination appears on Hyperliquid testnet seconds later.

Measured 2026-11-28, 5 USDC, one signature:

| Transaction                                      | Fresh wallet (4 tx) | Direct (3 tx)  |
| ------------------------------------------------ | ------------------- | -------------- |
| A → MagicBlock vault (the user)                  | t = 0               | t = 0          |
| vault → F / → filler (delivery)                  | +3 s (11 slots)     | +3 s (9 slots) |
| F → filler (SETTLE)                              | +2 s                | —              |
| filler → destination `usdSend`                   | +2.4 s              | +3.9 s         |
| Signature → done, as the orchestrator records it | 8.9 s               | 6.5 s          |

The user pays 0.0045 SOL for their transaction either way (0.0095 on a wallet's first
deposit, which creates three more MagicBlock accounts).

**First live run by hand, 2026-11-29.** Phantom (imported-key account), 5 USDC, from the
production build: the user's transaction
`3nt68Btzm54zu4YXTYaxBnpa7Gn9drzKUy5JPUQd8iNga36o2BDntES7VHW2AyEnUUyiVbSFCxCh5C7MjFnDCtD6`
(slot 527414112, does not name the filler); MagicBlock's delivery
`4qX2VeKxvrexTaG6hFak8m14U4Hp4Ti8D4GAFEFspu8yp7P58FFcQ8unxSY1y5REXqsc7TPTSA7y917MXW41Z8Dw`
1 s later (fee payer MagicBlock's validator, does not name the user); the filler's
`usdSend` 5.9 s after delivery. Destination 21 → 26 USDC. Block times are whole seconds,
so the per-transaction figures are ±1 s.

## Rehearsal checklist — the day before

- [ ] `pnpm verify` green
- [ ] `pnpm cli doctor` green on devnet
- [ ] Full devnet rehearsal completed, as far as the pipeline goes
- [ ] Screen recording captured and **tested on the presentation machine**
- [ ] Destination Hyperliquid account preflight-green (checked against mainnet)
- [ ] Relay pre-activated on Hyperliquid mainnet
- [ ] Sponsor funded, **from a source unrelated to wallet A**
- [ ] A dedicated paid RPC endpoint configured — public endpoints will rate-limit you
      live, and it will look like your bug
- [ ] `LETHE_MAX_AMOUNT_USDC` set to just above the demo amount
- [ ] Explorer tabs pre-opened for wallet A, the fresh wallet, and the Hyperliquid account
- [ ] Phone hotspot ready
- [ ] `.lethe/` writable — it holds the flow store the orchestrator resumes from, and
      `.lethe/wallets/` — and you know what a `PartialFlowError` looks like
- [ ] The orchestrator booted with `LETHE_TEE_MOCK_SEED` set, and a sponsor keypair
      configured (`LETHE_SPONSOR_KEYPAIR` / `_PATH`) — without one, step 5 refuses with
      "nothing can pay for the burn transaction"

## If it fails live

1. **Read the `funds are at` line.** It tells you whether anything is at risk. The
   locations and who can recover from each are in
   [`@lethe/core`](../packages/core/README.md) — note that only `wallet-a` and `pool` are
   recoverable by the user alone.
2. **Say what happened.** "The UNSHIELD step failed; the funds are sitting in the fresh
   wallet's private balance and the orchestrator holds the key." Composure under a live
   failure reads better than a flawless run — every judge has watched a demo die.
3. **Cut to the recording.** Do not debug on stage. You have ninety seconds, not ten
   minutes.
4. **Do not retry with a larger amount.** Ever.
5. **`Unexpected error (code -32603)` right after approving in Phantom** means a seedless
   Phantom account (Google, Apple or email login). Nothing moved. Switch to the
   imported-key demo account; Phantom cannot sign a lookup-table transaction from a
   seedless account (phantom/docs#540).

## Hard rules

- Never run with `LETHE_ALLOW_MAINNET=true` set in a committed file.
- Never set `LETHE_MAX_AMOUNT_USDC` above what is in the wallet.
- Never delete `.lethe/wallets/` before confirming funds arrived.
- Never fund the fresh wallet from wallet A. Not even one lamport. Not even to "just
  test".
- Never claim anonymity. See [privacy model §7](02-privacy-model.md).

---

## Later: mainnet

**Out of scope for now.** Kept here so it is ready when the gates clear, not because it
is the plan.

Three things must be true first:

1. **OQ-6 answered** — the escape hatch. A crash between steps 3 and 7 strands real USDC
   in a keypair the user has never seen. A mainnet run without an answer is
   irresponsible.
2. **OQ-2 and OQ-5 resolved** — the pipeline actually completes.
3. **A successful devnet run, recorded.** Mainnet is not where you discover a bug.

Note also that ADR-0009's on-chain attestation uses a **devnet-only, explicitly
not-production-ready** verifier. It must never be presented as securing a mainnet run.

When those clear, the mainnet run is the devnet run with real money:

**Cost:** about $10 plus fees. Small enough that nobody worries, large enough that the
credited amount is visible on screen.

```bash
export LETHE_NETWORK=mainnet
export LETHE_ALLOW_MAINNET=true
export LETHE_MAX_AMOUNT_USDC=12

pnpm cli doctor
pnpm cli preflight --recipient 0xYourHyperliquidAddress
pnpm cli plan --recipient 0xYourHyperliquidAddress --amount 10
# then the flow through the orchestrator + UI, as on devnet
```

Note a second lock you will hit here, deliberately: the engine **refuses a mainnet burn**
unless the per-flow keys are hardware-backed (`keys.provenance.freshWallet ===
"tee-derived"`), because otherwise the depositor-to-destination mapping is readable by
whoever runs the process. A mainnet run therefore implies a real `dstack` deployment, not
just two environment variables. There is also no second rail if Circle stalls —
Hyperliquid's legacy Bridge2 is deprecated; see
[privacy model §2](02-privacy-model.md).

Additional preparation over the devnet path:

- [ ] Fund wallet A with **$12 USDC** and ~0.05 SOL on Solana mainnet.
- [ ] Fund the sponsor fee payer with ~0.05 SOL. **Not from wallet A.**
- [ ] `pnpm cli preflight --recipient 0x… --network mainnet` green.
- [ ] `pnpm cli plan --recipient 0x… --amount 10 --network mainnet` reviewed.
- [ ] A **full rehearsal with $1** the day before. Not a dry run — a real run.
- [ ] `cli rescue` implemented. Without it, a failed flow can leave funds unreachable in
      practice.

---

## Timeline

| When                 | What              |
| -------------------- | ----------------- |
| 2 – 27 Nov 2026      | Preparation phase |
| **27 – 29 Nov 2026** | **Main event**    |
| 29 Nov 2026          | Demo and judging  |
| from 7 Dec 2026      | Accelerator phase |

Track: **Best App Overall on Solana** ($10,000+). A responsive single-column layout also
puts the Solana Mobile track (Seeker phones) within reach — see
[`apps/web/README.md`](../apps/web/README.md).
