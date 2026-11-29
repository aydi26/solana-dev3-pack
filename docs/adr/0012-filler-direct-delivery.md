# ADR-0012 · Direct delivery to the filler: three transactions, not four

**Status:** Accepted
**Date:** 2026-11-28

> Amends [ADR-0011](0011-filler-settlement-route-for-devnet.md). Selected with
> `LETHE_FILLER_DIRECT=true` (and `VITE_LETHE_FILLER_DIRECT=true` on the page). The
> fresh-wallet variant stays available and is still the default.

## Context

On the filler route of ADR-0011, MagicBlock delivers the user's private transfer to a
fresh wallet F, and F immediately pays the filler (SETTLE). Measured on devnet on
2026-11-28, F's whole on-chain life is two transactions three seconds apart: the
delivery in, the settlement out, always to the same filler.

That hop buys no unlinkability. An observer who follows the vault's delivery to F sees
F pay the filler two seconds later, for the same amount; the fresh wallet is a waypoint,
not a mixer. What F did provide is bookkeeping: a token account unique to the flow, so
"the delivery arrived" is "F's balance reached the amount", unambiguous with any number
of flows in parallel.

It also cost: one more Solana transaction, a sponsor paying its fee, a second key held by
the orchestrator with the user's funds behind it between delivery and SETTLE, and about
2.5 seconds.

## Decision

**MagicBlock delivers straight to the filler's Solana account.** No fresh wallet is
funded, there is no SETTLE, and the sponsor is not involved. The route is:

| #   | Transaction                    | Signed by              | Names                           |
| --- | ------------------------------ | ---------------------- | ------------------------------- |
| 1   | A → MagicBlock vault           | the user (one popup)   | A and the vault, not the filler |
| 2   | vault → filler (delivery)      | MagicBlock             | the vault and the filler, not A |
| 3   | filler → destination `usdSend` | the filler (HyperCore) | the filler and the destination  |

**Telling deliveries apart.** The filler's account is shared, so an absolute balance
proves nothing. Before the user's transaction is sent, the orchestrator reads the filler's
USDC balance and persists it on the flow (`fillerBaseline`). Step 4 waits for
`baseline + amount`. A flow without a recorded baseline fails rather than guess.

**One direct flow in flight.** Two deliveries in flight at once would each see the
other's. A direct flow whose transfer is signed and not yet delivered blocks a second
one with `409 flow_conflict`, before anything is built or signed. The wait is a few
seconds; for a demo that is no cost. A deployment with real concurrency would need a
per-flow tag MagicBlock does not offer today, or the fresh-wallet variant.

**The same refusal as before, aimed at the filler.** The orchestrator refuses a
transaction from MagicBlock that names the recipient (now the filler) or its token
account, lookup tables included.

## Consequences

**Measured, devnet and Hyperliquid testnet, 2026-11-28, one 5 USDC flow each:**

| Variant      | Transactions               | User signatures | Signature → credit |
| ------------ | -------------------------- | --------------- | ------------------ |
| Fresh wallet | 4 (3 Solana + 1 HyperCore) | 1               | 8.9 s              |
| Direct       | 3 (2 Solana + 1 HyperCore) | 1               | 6.5 s              |

Direct run: A's transaction
`3eL5NkiMyMRPZDMqdtujNDvWj2gUuNC9WWCVMW3Rq2NpbtCwKW3qW6iXHR3AvteEpKdecDP2fQvoGPbCwSAcayJR`
(slot 527286496); MagicBlock's delivery to the filler
`5QQgpSKkaXQAwCEesmUE6zUu7aNJBT1DHrjvpbhx8PZiRsJJfRs28QXJQnpSGJZtW45xLDXn14UBBabXFBknkSW5`
(slot 527286505, fee payer MagicBlock's validator, does not name A); the filler's
`usdSend` on Hyperliquid testnet 3.9 s later, destination 11 → 16 USDC. The user paid
0.00454 SOL.

**Fewer parties hold the funds.** Between delivery and FORWARD the USDC sits with the
filler, exactly as before after SETTLE; the window where it sat behind an orchestrator-held
fresh-wallet key is gone.

**Privacy is unchanged against an on-chain observer.** **No transaction the flow creates**
names both A and the filler, and nothing on Solana names the destination — the same claim
as ADR-0011 with "the filler" in place of "the fresh wallet", and the same scope: it is
about the flow's transactions, not the accounts' histories
([privacy model §3.6](../02-privacy-model.md)). Amounts and timing correlate exactly as
much as before: they did not depend on F.

**And the anonymity set of a direct flow is 1 by construction.** One flow runs at a time,
so during a demo there is nothing else in the window to be confused with. That is a cost
of this ADR, not a pre-existing condition, and it belongs in the narration.

**What it gives up.** Concurrency, as above. And the request that builds the transfer now
names A and the filler, which is a known Lethe address; it named A and F before, and F was
shown paying the filler seconds later, so MagicBlock learns nothing it could not already.

**Three is the floor for this route.** One user transaction is the minimum (the user must
move the funds); MagicBlock's delivery is how its private transfer works (ADR-0011); and
the payout happens on a different chain. Fewer would mean the user's transaction paying
the filler directly, which names both and is the link this product removes.
