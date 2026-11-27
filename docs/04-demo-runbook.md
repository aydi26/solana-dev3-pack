# Demo runbook

For 29 November 2026. Read it fully before the day, not on the day.

**Devnet is the path.** Mainnet is out of scope until **OQ-6** has an answer; its
guidance is kept at the bottom, demoted deliberately, not deleted.

---

## Before you plan a run at all

| Gate                                   | State                                        | Consequence                                        |
| -------------------------------------- | -------------------------------------------- | -------------------------------------------------- |
| Step 5 instruction assembly (**OQ-2**) | 🚧 throws `NotImplementedError`              | **A live run stops at BRIDGE.** Nothing is burned. |
| Step 7 `usdSend` (**OQ-5**)            | ⬜ unimplemented, unverified                 | The flow cannot reach the destination yet.         |
| Orchestrator service                   | 🚧 does not exist; steps 2, 6, 7 are unwired | Steps 4–7 are not driven by anything today.        |
| Testnet `CctpForwarder` (**OQ-3**)     | ❓ UNVERIFIED                                | **Do not run any testnet bridge until it is ✅.**  |
| Escape hatch (**OQ-6**)                | ❓ open                                      | Blocks mainnet, full stop.                         |

So the honest plan for the 29th is: **demonstrate the steps that work on devnet, and show
the recording for the rest.** Do not script a narration that implies a complete live run
until one has actually happened. See [privacy model §7](02-privacy-model.md), third list.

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
- [ ] Do a **full rehearsal** the day before. Not a dry run — a real devnet run, as far
      as the pipeline currently goes.
- [ ] Screen-record the rehearsal. If the live network fails, you still have a demo.

### Critical: do not fund the sponsor or the relay from wallet A

Wallet A must have **no on-chain relationship** with the sponsor or the relay, because
both are publicly linked to the fresh wallet. An `A → sponsor → fresh` chain is just a
slower `A → fresh` and reconstructs the link you are on stage to claim you broke. Fund
them from a separate source.

If someone in the audience checks, this is what they will check.

### Running it

```bash
export LETHE_NETWORK=devnet
export LETHE_MAX_AMOUNT_USDC=12

pnpm cli doctor
pnpm cli preflight --recipient 0xYourHyperliquidAddress
pnpm cli plan --recipient 0xYourHyperliquidAddress --amount 10
pnpm cli run  --recipient 0xYourHyperliquidAddress --amount 10
```

`--network devnet` on each command overrides `.env`, so you can switch without editing a
file mid-presentation. `devnet` is also the default if `LETHE_NETWORK` is unset.

### What to show on screen

Order matters. The last step is the proof; everything before it is the setup.

1. **Your Hyperliquid account.** Its deposit history. "This is where I trade. Today it is
   funded from a wallet anyone can connect to me."
2. **Wallet A on a Solana explorer.** Its full history. "This is me."
3. **Run the flow.** Narrate the seven steps as they appear. You sign twice — the deposit
   and the redistribute. Everything after that is the orchestrator's.
4. **The fresh wallet on the explorer.** Created minutes ago. Took USDC out of a pool.
   **Nothing connects it to wallet A.**
5. **Your Hyperliquid account again.** The balance went up. The deposit came from the
   relay, same as everyone else's. _(Recording, until steps 5 and 7 land.)_
6. **Wallet A's history one more time.** A single deposit into the pool. No transfer to
   the fresh wallet, no SOL to it — nothing.

**Step 6 is the proof.** It is the absence of a transaction, which is a hard thing to
show, so slow down and say what you are _not_ seeing.

### Say this out loud

The narration below describes the pipeline with steps 6 and 7 in place. **Until they are,
cut the relay sentence** — without a relay the burn still names your destination in
`hookData`, so an observer can see that your account was funded through the pool and for
how much. The A↔destination link is what is hidden; the destination itself is not yet.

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
- [ ] `.lethe/wallets/` writable, and you know what a `PartialFlowError` looks like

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
pnpm cli run  --recipient 0xYourHyperliquidAddress --amount 10
```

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
