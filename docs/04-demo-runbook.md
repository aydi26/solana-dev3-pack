# Demo runbook

For 29 November 2026. Read it fully before the day, not on the day.

---

## The premise that makes this simple

**The user is funding their own Hyperliquid account.** A trader wants the account they
already trade from to stop being publicly attached to their funding wallet.

So the destination always exists, is always already activated, and never pays
Hyperliquid's 1 USDC new-account fee. Circle's testnet rule — that the recipient must
exist on Hyperliquid **mainnet** — is satisfied by the presenter's own real account.

**There is therefore one demo, not two.** An earlier version of this runbook split into a
mainnet path and a testnet path because it assumed the destination might be a
never-before-seen address. That is not the product. Testnet is a faithful rehearsal, and
mainnet is the same thing with real money.

What you demonstrate is **not** "the destination is brand new". It is: _this account was
funded, and nothing on chain says by whom._

Two constraints still apply and still matter:

- **Testnet transfers are capped at 1000 USDC** by Circle.
- **The relay account is the one thing that is new**, and Circle will refuse a deposit to
  it until it exists on mainnet. Pre-activate it once, before the event — see the
  checklist. This is the inverse of the problem the old runbook worried about, and it is
  the one that can actually bite you.

---

## The demo — mainnet, ~$10

**What it proves:** the whole pipeline, for real, with the presenter's own Hyperliquid
account as the destination. Which is the actual use case, so nothing is staged.

**Cost:** about $10 plus fees. Small enough that nobody worries, large enough that the
credited amount is visible on screen.

Rehearse the same thing on testnet first. It is a faithful rehearsal now — same
destination, same rules — just free and capped at 1000 USDC.

### Preparation (do this before the 29th)

- [ ] Fund wallet A with **$12 USDC** and ~0.05 SOL on Solana mainnet.
- [ ] Fund the sponsor fee payer with ~0.05 SOL. **Not from wallet A** — see below.
- [ ] **Pre-activate the relay account.** This is the one account in the pipeline that is
      new, and Circle refuses deposits to accounts that do not exist on Hyperliquid
      mainnet. Deposit a small amount to it through the Hyperliquid UI, on **mainnet**,
      even if you are rehearsing on testnet. Forgetting this is the most likely cause of
      a failed run.
- [ ] Record the destination — **your own HyperCore account**. Run
      `pnpm cli preflight --recipient 0x… --network mainnet` and confirm green.
- [ ] Dry run: `pnpm cli plan --recipient 0x… --amount 10 --network mainnet`. Check the
      hook data and the credited amount.
- [ ] Settle **OQ-6** — the escape hatch. If the orchestrator dies between steps 3 and 7,
      real USDC is stranded in a keypair the user has never seen. Do not run on mainnet
      without an answer.
- [ ] Do a **full rehearsal with $1** the day before. Not a dry run — a real run.
- [ ] Screen-record the rehearsal. If the live network fails, you still have a demo.

### Critical: do not fund the sponsor or the relay from wallet A

Wallet A must have **no on-chain relationship** with the sponsor or the relay, because
both are publicly linked to the fresh wallet. An `A → sponsor → fresh` chain is just a
slower `A → fresh` and reconstructs the link you are on stage to claim you broke. Fund
them from a separate source.

If someone in the audience checks, this is what they will check.

### Running it

```bash
export SILENTRAIL_NETWORK=mainnet
export SILENTRAIL_ALLOW_MAINNET=true
export SILENTRAIL_MAX_AMOUNT_USDC=12

pnpm cli doctor
pnpm cli preflight --recipient 0xYourHyperliquidAddress
pnpm cli plan --recipient 0xYourHyperliquidAddress --amount 10
pnpm cli run  --recipient 0xYourHyperliquidAddress --amount 10
```

### What to show on screen

Order matters. The last step is the proof; everything before it is the setup.

1. **Your Hyperliquid account.** Its deposit history. "This is where I trade. Today it is
   funded from a wallet anyone can connect to me."
2. **Wallet A on a Solana explorer.** Its full history. "This is me."
3. **Run the flow.** Narrate the seven steps as they appear. You sign twice — the deposit
   and the redistribute. Everything after that is the orchestrator.
4. **The fresh wallet on the explorer.** Created minutes ago. Took USDC out of a pool.
   Bridged. **Nothing connects it to wallet A.**
5. **Your Hyperliquid account again.** The balance went up. The deposit came from the
   relay, same as everyone else's.
6. **Wallet A's history one more time.** A single deposit into the pool. No transfer to
   the fresh wallet, no SOL to it — nothing.

**Step 6 is the proof.** It is the absence of a transaction, which is a hard thing to
show, so slow down and say what you are _not_ seeing.

### Say this out loud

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

> "Two places. MagicBlock runs the enclave, and our orchestrator holds the fresh wallet
> between steps three and seven. The original design we derived this from ran that
> orchestrator inside SGX; ours does not yet, and that is the honest weak point."

### Testnet rehearsal

Same commands, same destination, free. The only differences: Circle's 1000 USDC cap, and
**resolve OQ-3 first** — the testnet `CctpForwarder` address is still UNVERIFIED, and a
wrong forwarder strands even test funds and wastes an afternoon.

```bash
pnpm cli doctor --network devnet
pnpm cli preflight --recipient 0xYourHyperliquidAddress --network devnet
pnpm cli run --recipient 0xYourHyperliquidAddress --amount 10 --network devnet
```

Needs `solana airdrop 2 --url devnet` and devnet USDC from Circle's faucet
(mint `4zMMC9…ncDU`).

---

## Rehearsal checklist — the day before

- [ ] `pnpm verify` green
- [ ] `pnpm cli doctor` green on **both** networks
- [ ] Full $1 mainnet rehearsal completed, end to end
- [ ] Screen recording captured and **tested on the presentation machine**
- [ ] Destination Hyperliquid account activated and preflight-green
- [ ] Sponsor funded, **from a source unrelated to wallet A**
- [ ] A dedicated paid RPC endpoint configured — public endpoints will rate-limit you
      live, and it will look like your bug
- [ ] `SILENTRAIL_MAX_AMOUNT_USDC` set to just above the demo amount
- [ ] Explorer tabs pre-opened for wallet A, wallet B, and the Hyperliquid account
- [ ] Phone hotspot ready
- [ ] `.silentrail/wallets/` writable, and you know what a `PartialFlowError` looks like

## If it fails live

1. **Read the `funds are at` line.** It tells you whether anything is at risk. In every
   failure mode except an in-flight CCTP burn, the money is fine.
2. **Say what happened.** "The withdrawal leg failed; the funds are sitting in the
   private balance and here is the keypair." Composure under a live failure reads better
   than a flawless run — every judge has watched a demo die.
3. **Cut to the recording.** Do not debug on stage. You have ninety seconds, not ten
   minutes.
4. **Do not retry with a larger amount.** Ever.

## Hard rules

- Never run with `SILENTRAIL_ALLOW_MAINNET=true` set in a committed file.
- Never set `SILENTRAIL_MAX_AMOUNT_USDC` above what is in the wallet.
- Never delete `.silentrail/wallets/` before confirming funds arrived.
- Never fund wallet B from wallet A. Not even one lamport. Not even to "just test".
- Never claim anonymity. See [privacy model §7](02-privacy-model.md).

---

## Timeline

| When                 | What                             |
| -------------------- | -------------------------------- |
| 2 – 27 Nov 2026      | Preparation phase (where we are) |
| **27 – 29 Nov 2026** | **Main event**                   |
| 29 Nov 2026          | Demo and judging                 |
| from 7 Dec 2026      | Accelerator phase                |

Track: **Best App Overall on Solana** ($10,000+). A responsive single-column layout also
puts the Solana Mobile track (Seeker phones) within reach — see
[`apps/web/README.md`](../apps/web/README.md).
