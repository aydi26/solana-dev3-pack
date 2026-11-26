# Demo runbook

For 29 November 2026. Read it fully before the day, not on the day.

---

## The constraint that shapes everything

**On testnet, Circle refuses HyperCore recipients that do not already exist on
Hyperliquid mainnet.** Verbatim from Circle's documentation: the recipient address must
already exist on HyperCore mainnet, transfers to non-existent addresses "fail silently",
and testnet transfers are capped at 1000 USDC.

The consequence is sharp: **a genuinely fresh HyperCore address cannot be demonstrated
on testnet at all.** The one thing that most visibly proves the privacy property — "look,
the destination has no history whatsoever" — is exactly the thing testnet forbids.

So there are two demo paths. Pick deliberately, and know what each one concedes.

---

## Path A — mainnet, ~$10 (recommended)

**What it proves:** the whole thing, for real, including a fresh destination.

**Cost:** about $10 plus fees. The headline number is small enough that nobody worries
and large enough to clear the 1 USDC activation fee with visible change.

### Preparation (do this before the 29th)

- [ ] Fund wallet A with **$12 USDC** and ~0.05 SOL on Solana mainnet.
- [ ] Fund the sponsor fee payer with ~0.05 SOL. **Not from wallet A** — see below.
- [ ] Create a Hyperliquid account for the destination and **activate it** with a small
      deposit through the Hyperliquid UI. It must exist before the demo; activating it
      live is a 60-second detour that will feel like ten minutes.
- [ ] Record its address. Run `pnpm cli preflight --recipient 0x… --network mainnet` and
      confirm green.
- [ ] Dry run: `pnpm cli plan --recipient 0x… --amount 10 --network mainnet`. Check the
      hook data and the credited amount.
- [ ] Do a **full rehearsal with $1** the day before. Not a dry run — a real run.
- [ ] Screen-record the rehearsal. If the live network fails, you still have a demo.

### Critical: do not fund the sponsor from wallet A

Wallet A must have **no on-chain relationship** with the sponsor, because the sponsor
is publicly linked to wallet B. An `A → sponsor → B` chain is just a slower version of
`A → B` and reconstructs the link you are on stage to claim you broke. Fund the sponsor
from a separate source.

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

1. **Wallet A on a Solana explorer.** Its full history. "This is me."
2. **The destination on Hyperliquid.** Nearly empty. "This is where the money lands."
3. **Run the flow.** Narrate each leg as it appears.
4. **Wallet B on the explorer.** Created minutes ago. Received USDC from a pool.
   Bridged to Hyperliquid. **No transaction connects it to wallet A.**
5. **Wallet A's history again.** The deposit into the pool. Nothing else. No transfer to
   B, no SOL to B — nothing.

Step 5 is the proof. Step 4 is the setup. Do not rush either.

### Say this out loud

> "The hop between my two wallets ran inside an Intel TDX enclave, so it is not on
> chain. What you can see is that I put ten dollars into a shared pool and that a
> different wallet took ten dollars out. There is no transaction linking them."

And then, immediately:

> "This is not anonymity. I used a privacy tool and that is public. And because I ran
> the whole flow in sixty seconds for the demo, the amounts and the timing line up —
> which is the one way you could still correlate them. In real use you would round the
> amount and wait."

**Say the second part.** It is a better answer than whatever a judge was about to ask,
and a privacy project that volunteers its own limits reads as competent rather than
naive. A project that overclaims and gets caught does not recover.

---

## Path B — testnet, with a pre-activated address

**What it proves:** the mechanism. **What it concedes:** the fresh destination.

**Cost:** nothing.

### Preparation

- [ ] Devnet SOL in wallet A: `solana airdrop 2 --url devnet`
- [ ] Devnet USDC from Circle's faucet (mint `4zMMC9…ncDU`)
- [ ] **A HyperCore address that already exists on Hyperliquid mainnet.** This is the
      concession — the destination has a mainnet history.
- [ ] **Resolve OQ-3 first.** The testnet `CctpForwarder` address is UNVERIFIED. Do not
      bridge on testnet until it is confirmed; a wrong forwarder strands funds, even
      test funds, and wastes an afternoon.
- [ ] Keep the amount under 1000 USDC (Circle's testnet cap).

```bash
pnpm cli doctor --network devnet
pnpm cli preflight --recipient 0xPreactivatedAddress --network devnet
pnpm cli run --recipient 0xPreactivatedAddress --amount 10 --network devnet
```

### Be straight about the concession

> "This is testnet, so Circle requires the destination to already exist on mainnet.
> Wallet B — the sender — is still freshly generated, which is the part that matters.
> On mainnet the destination can be brand new too, and we have a recording of that."

Do not let a judge discover the caveat. Lead with it.

---

## Recommendation

**Path A, with a Path B fallback and a recording of both.**

The fresh destination is the most legible proof the product works, and $10 is a
rounding error against a demo that lands. Path B exists for the case where mainnet
misbehaves on the day.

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
