# Architecture

## The idea in one paragraph

Funding a Hyperliquid account from Solana is a public act: the bridge transaction
permanently links your funding wallet to your trading address. Lethe inserts a
**confidential hop** before the bridge. USDC enters a MagicBlock Private Ephemeral
Rollup — a rollup whose execution happens inside an Intel TDX enclave — moves to a
different wallet _inside_ that enclave, and exits from the new wallet. The wallet that
bridges to Hyperliquid is not the wallet that funded the deposit, and no on-chain
transaction connects them. The destination never enters a Solana transaction at all: it
travels in an encrypted intent to the orchestrator, which drives the rest of the
pipeline.

## The seven steps

```mermaid
sequenceDiagram
    participant U as User
    participant O as Orchestrator<br/>(Intel TDX, ADR-0009)
    participant PER as Private Ephemeral Rollup<br/>(Intel TDX)
    participant F as Fresh wallet<br/>(orchestrator-held)
    participant S as Solana / CCTP V2
    participant R as Relay<br/>(HyperCore)
    participant HC as User's HyperCore account

    Note over U,PER: STEP 1 — DEPOSIT (public)
    U->>PER: deposit USDC, private: true

    Note over U,O: STEP 2 — INTENT (off-chain, ECIES-encrypted)
    U->>O: { destination (encrypted), amount }
    O->>O: derive fresh keypair, reserve a relay
    O->>O: PREFLIGHT the destination
    O-->>U: freshWallet pubkey, flowId, quote

    Note over PER: STEP 3 — REDISTRIBUTE (invisible)
    U->>PER: confidential transfer → fresh wallet

    Note over O,HC: STEPS 4–7 — the orchestrator drives
    O->>F: 4 · UNSHIELD to the base layer
    F->>S: 5 · depositForBurnWithHook(domain 19, hook → relay)
    S->>R: Circle attests, forwarder credits the relay
    O->>R: 6 · POLL until credited
    R->>HC: 7 · FORWARD via usdSend
```

|   # | Step         | Who signs    | Mechanism                                                             | Visible on chain                            |
| --: | ------------ | ------------ | --------------------------------------------------------------------- | ------------------------------------------- |
|   1 | DEPOSIT      | user         | `POST /v1/spl/deposit`, `private: true`, cluster `*-private`          | **Yes.** The user deposited _amount_        |
|   2 | INTENT       | —            | ECIES to an enclave-derived key, over HTTPS                           | **No.** Never in a transaction              |
|   3 | REDISTRIBUTE | user         | `POST /v1/spl/transfer`, `visibility: "private"`, ephemeral→ephemeral | **No.** State commitment only               |
|   4 | UNSHIELD     | orchestrator | `POST /v1/spl/withdraw`                                               | **Yes.** The fresh wallet withdrew _amount_ |
|   5 | BRIDGE       | orchestrator | `depositForBurnWithHook` → domain 19 + `cctp-forward`                 | **Yes.** Fresh wallet → relay               |
|   6 | POLL         | —            | Hyperliquid `clearinghouseState`                                      | —                                           |
|   7 | FORWARD      | orchestrator | `usdSend`, EIP-712                                                    | HyperCore-internal                          |

**The user signs two transactions, in one wallet approval.** Steps 1 and 3, and nothing
else. They are built together by the orchestrator and signed in a single
`signAllTransactions` popup, then submitted in order — **two transactions on chain, one
approval.** Merging them into one Solana transaction would publish the A→F edge and
destroy the only privacy property the product has; see
[ADR-0010](adr/0010-four-on-chain-transactions-is-the-floor.md), which also records why
steps 4 and 5 may not be merged. A third approval means you have drifted back to the
retired four-leg design — re-read
[ADR-0008](adr/0008-adopt-the-orchestrated-seven-step-pipeline.md).

**Four on-chain transactions is the floor.** Steps 1, 3 and 4 are fee-paid by MagicBlock's
gasless relay; step 5 is fee-paid by our sponsor. Nothing below four is reachable without
either leaking the edge or spending a third party's fee budget.

The chain of custody is public at both ends and **broken in the middle**. An observer sees
"someone deposited into a shared pool" and "a relay credited an account", with no on-chain
edge between them — and the destination address never appears in a Solana transaction at
all.

**That last clause is now true of the orchestrator's code and still false of the CLI's.**
`FlowEngine.stepBridge` passes `record.relay` as `hyperCoreRecipient` and preflights the
**relay**, so on that path the destination appears only in the intent and in the step 7
`usdSend`. The legacy `runFlow` path — `packages/core/src/flow.ts` and
`apps/cli/src/commands/plan.ts` — still passes the user's own destination, so a plan or a
`cli run` still puts it in `hookData`. Neither path has landed a burn, so **no observed
CCTP transaction has yet carried either value.** Until one has, do not claim the
destination is hidden _on this route_ — see [privacy model §7](02-privacy-model.md), which
states the precise condition.

**On the filler route the clause is measured rather than argued**, because that route has
no `hookData` and no burn at all: the destination exists only in the intent and in the
HyperCore `usdSend`, and the Solana leg is a private transfer that never names it. That is
the one place where "the destination never appears in a Solana transaction" is currently a
statement about the record rather than about the code.

How strong the break is depends on the pool's anonymity set, on the orchestrator not
leaking the mapping it is given in step 2, and on five side channels. That is the subject
of [the privacy model](02-privacy-model.md), which you must read before claiming anything.

### What is actually built

**This document describes the CCTP route, which is wired end to end and has never
completed a run.** A second route — the **filler** route — was added on 2026-11-28 and is
the one that works. It is not a variant of the table below; it replaces the settlement
leg. See [ADR-0011](adr/0011-filler-settlement-route-for-devnet.md),
[ADR-0012](adr/0012-filler-direct-delivery.md) and
[privacy model §8](02-privacy-model.md), and read this section knowing which route is
which.

|   # | Step, CCTP route | Code                                                    | Live evidence                                                  |
| --: | ---------------- | ------------------------------------------------------- | -------------------------------------------------------------- |
|   1 | DEPOSIT          | ✅ built by the orchestrator, signed in the browser     | ✅ lands on `devnet-private`; devnet USDC accepted             |
|   2 | INTENT           | ✅ `POST /v1/intent`, preflights before returning       | ⏳ runs; the destination is **not** encrypted by the browser   |
|   3 | REDISTRIBUTE     | ✅ built by the orchestrator, same approval as step 1   | ❌ **fails on devnet** — `custom program error: 0x1`, **OQ-1** |
|   4 | UNSHIELD         | ✅ `FlowEngine.stepUnshield`, gasless                   | ⬜ never reached — step 3 fails first                          |
|   5 | BRIDGE           | ✅ instruction + `submitBridge`, sponsor pays           | ⏳ devnet simulation clean; **no burn** — **OQ-2**             |
|   6 | POLL             | ✅ `waitForCredit` on the relay                         | ⬜ nothing to poll yet                                         |
|   7 | FORWARD          | ✅ static `usdSend`, contract pinned by type assertions | ✅ **accepted on HL testnet** via the filler route — **OQ-5**  |

**Step 3 is the one that matters.** The confidential `ephemeral → ephemeral` hop — the
whole reason this product exists — does not execute on devnet: the depositor's private
balance reads 0 after a landed DEPOSIT. That is why the filler route exists, and why it
uses MagicBlock's private **`base → base`** transfer instead, which does work and was
measured to split into A→vault and validator→recipient with neither transaction naming the
other party.

So the honest summary of this document: **the architecture below is the design, verified in
code and unverified on a chain past step 1.** The architecture that has moved money is in
ADR-0011 and ADR-0012.

Step 2 is the one asymmetry worth stating twice: the orchestrator can decrypt an ECIES
intent, and **the browser does not encrypt one** — `apps/web` has no ECIES dependency — so
the destination currently arrives as plaintext over TLS. See
[privacy model §2](02-privacy-model.md).

Two paths exist, and only one of them is complete:

- **[`apps/orchestrator`](../apps/orchestrator/README.md) + [`apps/web`](../apps/web/README.md)**
  — the product path. Builds steps 1 and 3 for the browser, drives 4–7 itself, names the
  relay in `hookData`. Holds custody from step 3 onward and does **not** yet run in an
  enclave.
- **`packages/core`'s `runFlow` + `apps/cli`** — the earlier local path. Sequences
  PREFLIGHT, 1, 3, 4 and 5, but its `submitBridge` is still a stub that throws, and it
  passes the user's destination rather than a relay. Useful for `doctor`, `preflight`,
  `quote` and `plan`; **`cli run` cannot complete a flow.**

### Why UNSHIELD exists

It has no counterpart in the design this derives from, where the pool held spendable
ERC-20 tokens directly. On Solana the confidential balance lives _inside_ the rollup and
must be withdrawn to the base layer before CCTP can burn it. A platform tax, not a design
choice.

### The fresh wallet is a pair

Step 5 needs an ed25519 Solana keypair to sign the burn. Step 7 needs a secp256k1 EVM key
to sign the EIP-712 `usdSend`. So each flow uses two keys:

- a **Solana keypair**, derived per flow at `lethe/orchestrator/fresh-wallet/<flowId>` —
  receives the redistribute, unshields, burns;
- an **EVM key**, drawn from the pre-activated relay pool — owns the HyperCore account
  that receives the bridge, and signs the forward.

Both are held only by the orchestrator. Neither is ever shown to the user.

### Where the keys come from, and why it differs

Per [ADR-0009](adr/0009-run-the-orchestrator-in-a-tee.md), this distinction can lose
funds:

| Key                  | Source                 | Why                                                                                                     |
| -------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------- |
| Fresh Solana keypair | **derived in-enclave** | Ephemeral. Deterministic in `(measurement, flowId)`, so a restart re-derives it instead of losing it.   |
| Intent encryption    | **derived in-enclave** | At `lethe/orchestrator/intent-encryption`; exists nowhere else, so only the enclave can read an intent. |
| Relay EVM key        | **sealed app secret**  | Must survive redeploys. Derive it and every code change orphans a funded HyperCore account.             |

**Never derive the relay key.** Derivation is bound to the enclave measurement, and the
relay is pre-activated and funded.

Three TEE modes share one code path: `mock` (deterministic keys from a seed, unit tests),
`simulator` (real SDK, fake hardware, where you develop), `dstack` (real Intel TDX).
`isHardwareBacked` is true only in `dstack`. **Two of the three modes provide no privacy
at all**, so gate anything touching real funds on it and surface it in the UI.

## Why the bridge is two hops

CCTP has no Hyperliquid domain. HyperCore is not an EVM chain you can mint to.

So Circle's forwarding service does it in two steps:

1. CCTP burns USDC on Solana (domain 5) and mints on **HyperEVM** (domain 19) to the
   `CctpForwarder` contract.
2. The forwarder reads the `cctp-forward` hook and calls `CoreDepositWallet` to credit
   the intended account on **HyperCore**.

Two consequences that dominate the implementation:

**The CCTP message is addressed to the forwarder, not the user.** Both `mintRecipient`
and `destinationCaller` must be the `CctpForwarder` address. Circle's documentation
warns verbatim that incorrect values result in permanently stuck funds. The relay's
HyperCore address travels inside `hookData` and nowhere else.

**There is no revert path.** The forwarder is a second hop that happens after
settlement. A deposit aimed at a HyperCore account that does not exist **fails
silently** — no error, no event, no refund. Hence PREFLIGHT, and hence the fact that
`buildBridgePlan` requires a `PreflightProof` it cannot be tricked into accepting.

## Package layout and dependency direction

```
            apps/cli        apps/web        apps/orchestrator
                │               │             (steps 2, 4–7,
                └───────┬───────┘              TDX client)
                        ▼                           │
                 packages/core ◀────────────────────┘
               (step sequencing, guardrails,
                wallet lifecycle, errors)
                        │
       ┌────────────────┼────────────────┐
       ▼                ▼                ▼
packages/magicblock  packages/cctp  packages/hyperliquid
 (steps 1, 3, 4)      (step 5)       (PREFLIGHT, step 6)
       └────────────────┼────────────────┘
                        ▼
                packages/config
         (verified constants, env, money math)
```

**Dependencies point inward only.** Each client package wraps exactly one external
system and is independently testable offline with an injected `fetch`. `core` is the
only place that knows the order of the steps. **A client package must never import
`core`** — if you feel the urge, the logic belongs in `core`.

`config` depends on nothing and imports no SDK, so it stays trivially usable from a
browser bundle.

## What lives where

| Concern                                        | Home                                         |
| ---------------------------------------------- | -------------------------------------------- |
| Addresses, domains, fees, endpoints            | `packages/config/src/addresses.ts`           |
| Env parsing, USDC ↔ base units                 | `packages/config/src/env.ts`                 |
| Deposit / transfer / withdraw                  | `packages/magicblock/src/client.ts`          |
| Hook-data encoding                             | `packages/cctp/src/hook-data.ts`             |
| Fee quoting and `maxFee` math                  | `packages/cctp/src/fees.ts`                  |
| Bridge validation and invariants               | `packages/cctp/src/bridge.ts`                |
| Recipient existence check                      | `packages/hyperliquid/src/info.ts`           |
| Credit polling                                 | `packages/hyperliquid/src/credit.ts`         |
| Step sequencing, guardrails (local path)       | `packages/core/src/flow.ts`                  |
| Steps 4–7 as the orchestrator drives them      | `apps/orchestrator/src/engine.ts`            |
| Building steps 1 and 3 for the browser         | `apps/orchestrator/src/user-transactions.ts` |
| Durable flow records, step claims, resume      | `apps/orchestrator/src/store.ts`             |
| Fresh-wallet lifecycle, the never-funded rule  | `packages/core/src/wallet.ts`                |
| Typed errors that name the step                | `packages/core/src/errors.ts`                |
| Key derivation, intent decryption, attestation | `apps/orchestrator/src/tee.ts`               |

## The split in `packages/cctp`

The bridge module is deliberately cut in two:

- **`buildBridgePlan`** holds every judgement call: fee math, hook encoding, forwarder
  addressing, the testnet cap, the activation fee, and the preflight gate. Pure,
  offline, fully unit-tested.
- **`buildDepositForBurnWithHookInstruction`** is mechanical Anchor plumbing — account
  metas and the Borsh layout, ported from Circle's program sources rather than guessed.

So the dangerous part is reviewable without a network. **Both halves are implemented**;
the second one has been exercised by a devnet `simulateTransaction` (18 accounts, every
PDA resolved, `err: null`, 44,232 CU) and by nothing stronger — see **OQ-2**.

## Fee stack

Three parties take five cuts. Users should see all of them.

| Where       | What                                          | Amount                        |
| ----------- | --------------------------------------------- | ----------------------------- |
| MagicBlock  | privacy fee on a private transfer             | 0.1% of amount                |
| MagicBlock  | gasless relay fee, per operation              | flat 0.2 USDC                 |
| Circle      | CCTP protocol fee (fast transfer from Solana) | 1 bp                          |
| Circle      | forwarding fee (HyperEVM gas)                 | ~0.24 USDC measured, dynamic  |
| Hyperliquid | one-time account activation                   | 1 USDC, **new accounts only** |

The forwarding fee is quoted live and spreads ~10% across `low`/`med`/`high`; never
hardcode one — see [OQ-4's evidence](03-open-questions.md#resolved).

**Who pays the activation fee is the part that moved.** Under ADR-0008's premise the
user's destination is an account they already trade from, so it is not new and pays
nothing. The **relay** is the one genuinely new account in the pipeline, and it is
pre-activated once, out of band, before any flow runs. `buildBridgePlan` still subtracts
the fee whenever `recipientIsNew` is set and refuses a transfer that would deliver
nothing — the guard belongs there, because a mistyped destination can still land on an
address Hyperliquid has never seen.

**Minimum flow is 5 USDC** (`MIN_FLOW_AMOUNT`). The fee stack floors out near 1.84 USDC,
so smaller transfers "work" and deliver crumbs, which reads as a bug.

## Who pays for gas

The fresh wallet is generated with zero SOL and has to sign two transactions: the
UNSHIELD and the BRIDGE.

[ADR-0004](adr/0004-fresh-recipient-wallet-strategy.md)'s rule is absolute: **the user's
wallet must never fund the fresh wallet.** One public SOL transfer reconstructs exactly
the edge the product removes.

Under ADR-0008 the orchestrator owns the fresh wallet, so this stopped being a dilemma
and became bookkeeping — the orchestrator is paying for its own transaction:

- Steps 1, 3 and 4 use MagicBlock's **gasless** mode — its sponsor pays, for a 0.2 USDC
  fee.
- Step 5 uses a **dedicated sponsor fee payer**. Solana lets one account pay for a
  transaction another account signs.

The sponsor is publicly linked to every fresh wallet it sponsors. That is fine, and it is
the point: being linked to all of them says nothing about which depositor maps to which
fresh wallet. What must stay true is that the sponsor is never funded from the user's
wallet — an `A → sponsor → fresh` chain is just a slower `A → fresh`.

## Network triples

A "network" is three things chosen together, because mixing them produces transfers
that silently go nowhere:

| `LETHE_NETWORK`      | Solana       | Circle             | Hyperliquid |
| -------------------- | ------------ | ------------------ | ----------- |
| `devnet` _(default)_ | devnet       | `iris-api-sandbox` | testnet     |
| `mainnet`            | mainnet-beta | `iris-api`         | mainnet     |

Mainnet is double-locked: `LETHE_ALLOW_MAINNET=true` is also required, and it is out of
scope until **OQ-6** has an answer. See [the runbook](04-demo-runbook.md).

**One deliberate exception:** PREFLIGHT always queries Hyperliquid **mainnet**, even on
a devnet run, because Circle's sandbox refuses recipients that do not exist on mainnet.
This used to be presented as the constraint that made the demo awkward. It is not: the
destination is the presenter's own mainnet account, so the rule is satisfied for free.
Where it genuinely bites is the **relay**, which must be pre-activated on Hyperliquid
mainnet before Circle will deposit to it — even during a testnet rehearsal.

## Known gaps

All of these are **runs and decisions, not unwritten code** — except the last two rows.

| Gap                                                            | Tracking                                                          |
| -------------------------------------------------------------- | ----------------------------------------------------------------- |
| **`ephemeral → ephemeral` REDISTRIBUTE fails on devnet**       | **OQ-1** ❌ — the CCTP route's step 3; blocks that route entirely |
| No landed CCTP burn (the instruction is built)                 | **OQ-2** ⏳                                                       |
| Testnet `CctpForwarder` **unverifiable so far**                | **OQ-3** — a live check was attempted and could not reach the RPC |
| No escape hatch if the orchestrator dies                       | **OQ-6** — blocks any mainnet run, on **both** routes             |
| TEE-derived keys across a redeploy                             | **OQ-7**                                                          |
| Orchestrator not deployed to TDX; `isHardwareBacked` false     | [ADR-0009](adr/0009-run-the-orchestrator-in-a-tee.md)             |
| **The browser does not ECIES-encrypt the destination**         | [privacy model §2](02-privacy-model.md) — plaintext over TLS      |
| **Amounts and timing are uncorrelated by nothing**             | [§3.2, §3.3](02-privacy-model.md) — standardised amounts not done |
| **Anonymity set unmeasured; 1 on the direct filler variant**   | [§3.4](02-privacy-model.md)                                       |
| **Out-of-band refunds re-link A and the filler on the ledger** | [§3.6](02-privacy-model.md) — operational, ten-minute fix         |
| `rescue` command for stranded private balances                 | [roadmap](07-roadmap.md) — 5 devnet USDC are currently stuck      |
| `packages/core`'s `submitBridge` still a stub                  | [`packages/core/README.md`](../packages/core/README.md)           |
| Filler route is custodial and devnet-only by design            | [ADR-0011](adr/0011-filler-settlement-route-for-devnet.md)        |
