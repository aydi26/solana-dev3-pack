# ADR-0011 · A filler settlement route for devnet, alongside CCTP

**Status:** Accepted
**Date:** 2026-11-28

> [ADR-0012](0012-filler-direct-delivery.md) adds a direct-delivery variant that drops the
> fresh wallet and SETTLE (three transactions instead of four). This ADR still describes
> the default, fresh-wallet variant.
>
> Adds a second route from Solana to HyperCore, selected with `LETHE_SETTLEMENT=filler`.
> The CCTP route of [ADR-0008](0008-adopt-the-orchestrated-seven-step-pipeline.md) is
> unchanged and stays the default.

## Context

The CCTP route cannot be run by a team without a funded Hyperliquid **mainnet** account:
Circle refuses a hook recipient that does not exist on mainnet, even on testnet
([ADR-0006](0006-preflight-is-mandatory.md), [OQ-3](../03-open-questions.md)). The relay
therefore has to be activated with real USDC before a single devnet transfer can run.

Two facts measured on devnet on 2026-11-28 made another route possible:

1. The REDISTRIBUTE as built — `ephemeral → ephemeral` after a DEPOSIT — failed with
   `custom program error: 0x1`: the depositor's private balance read 0 after the deposit.
   See [OQ-1](../03-open-questions.md).
2. MagicBlock's documented **private transfer, `base → base`, `visibility: "private"`**
   works. A 2 USDC transfer A → B debited 2.002 from A (0.1% privacy fee on top), and:
   - A's transaction lists A and MagicBlock's vault, **not B**;
   - the delivery, five slots later, is paid by MagicBlock's validator and lists the vault
     and B, **not A**;
   - B never held SOL.

## Decision

Add a **filler** route. A filler is a market maker that holds USDC on HyperCore, pays the
user's destination from that inventory, and is repaid on Solana.

| Step slot            | Filler route                                                       | Signed by                   | Fee paid by          |
| -------------------- | ------------------------------------------------------------------ | --------------------------- | -------------------- |
| 1 + 3                | ONE MagicBlock private transfer, A → fresh wallet F, `base → base` | wallet A                    | wallet A (SOL)       |
| 4 `unshield`         | wait for MagicBlock's delivery to F (read-only)                    | —                           | MagicBlock validator |
| 5 `bridge` (SETTLE)  | F → filler's Solana account (`LETHE_FILLER_SOLANA_ADDRESS`)        | F + sponsor                 | **our sponsor**      |
| 6 `poll` (INVENTORY) | the filler's HyperCore balance covers the fill (read-only)         | —                           | —                    |
| 7 `forward`          | `usdSend` filler → destination on Hyperliquid testnet              | filler EVM key (relay slot) | —                    |

The step keys, the flow record, the API and the store are shared with the CCTP route. The
filler's HyperCore key lives in the relay slot (`LETHE_RELAY_POOL` /
`LETHE_RELAY_EVM_KEY_SEALED`), because it plays the relay's role at step 7.

Guards, all in code:

- Devnet only (`loadOrchestratorConfig` refuses mainnet).
- Before the user signs, the destination must exist on Hyperliquid testnet and the filler
  must hold the net amount. `LETHE_FILLER_ALLOW_UNREADY=true` downgrades both to warnings
  on devnet only, so the Solana half can be exercised before the filler is funded; step 6
  re-checks both and stops the flow there, with the USDC at the filler on Solana.
- The filler's inventory is read as `withdrawable` (what a `usdSend` can move). The net
  amounts of other running filler flows that are signed but not forwarded are subtracted,
  first come, first served: at INTENT every such flow counts; at step 6 only the ones
  created earlier, so two over-committed flows cannot block each other. A failed flow
  holds no reservation — otherwise a rehearsal would block the demo with nothing to
  release it.
- The user's transaction is checked before it reaches the wallet: it must ask for A's
  signature alone and must not name F or F's token account, lookup tables included. A
  change on MagicBlock's side becomes a refusal instead of a silent leak.
- The route is written on the flow record at INTENT. An orchestrator restarted with the
  other `LETHE_SETTLEMENT` refuses to build, submit or drive that flow, and leaves it
  running for one that matches.
- Every signature is persisted before its transaction is sent. A send that fails
  ambiguously keeps the signature, so the user is never offered a second transfer.
- F never holds SOL: the sponsor pays the settlement and the filler's token-account rent.
- A transfer that failed on chain is signable again; one that is merely unconfirmed is not.

Recovery. Steps 4 and 6 are reads. A crash during either is resumed on restart — so is
a crash between recording the user's transfer and answering the submit — and a failure
at either (a late delivery, a filler not yet topped up) is re-driven with
`POST /v1/flows/:flowId/resume`, even after the intent's TTL, because the user has
already signed. Step 5 (SETTLE) and step 7 (`usdSend`) submit something: a failure there
is never retried, by `start` or by `resume`. It needs manual intervention — check the
explorer, then finish or refund by hand; there is no endpoint for it. Where the money is: `magicblock-vault` until the delivery is seen,
`fresh-wallet` until SETTLE lands, `filler-solana` from then until the forward.

## Consequences

**What [ADR-0010](0010-four-on-chain-transactions-is-the-floor.md) says still holds for
CCTP.** Its argument against merging 1 and 3 is about an `ephemeral → ephemeral` hop,
where a merged transaction would name A and F together. The private `base → base`
transfer does not: MagicBlock splits it into A's payment to the vault and the validator's
delivery, measured above. The filler route has three Solana transactions (A's, the
delivery, the settlement) and one HyperCore action.

**What an observer sees.** A paid MagicBlock's vault. The vault paid a new wallet. That
wallet paid the filler. The filler paid an account on HyperCore. **No transaction the flow
creates** names both A and F, and nothing on Solana names the destination.

> **Scope correction, 2026-11-29.** The sentence above originally read "No transaction
> names both A and F", which is a claim about the **ledger** and is stronger than what was
> measured. A sweep of the rehearsal accounts found 9 transactions naming both — all from
> out-of-band recycling of scarce devnet USDC, none from the pipeline. The per-flow
> property holds and was re-verified on chain; the ledger property requires swept
> accounts. See [privacy model §3.6](../02-privacy-model.md).

**What it costs in trust.** The filler sees both ends and holds the user's USDC between
SETTLE and FORWARD — the same custody window the relay has between POLL and FORWARD
([OQ-6](../03-open-questions.md) applies unchanged). On devnet the orchestrator runs in
mock TEE mode, so it can read the mapping too.

**What it does not fix.** Amounts are public on both sides and the timing is close.
`LETHE_PRIVATE_MAX_DELAY_SECONDS` asks MagicBlock for a random delivery delay, which blurs
the A → F timing; it does nothing for the amount.

**What it needs to run.** USDC on the filler's Hyperliquid testnet account, and a
destination that exists there. Neither needs mainnet.
