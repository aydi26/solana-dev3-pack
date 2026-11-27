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

**The user signs twice.** Steps 1 and 3, and nothing else. A third signature means you
have drifted back to the retired four-leg design — re-read
[ADR-0008](adr/0008-adopt-the-orchestrated-seven-step-pipeline.md).

The chain of custody is public at both ends and **broken in the middle**. An observer sees
"someone deposited into a shared pool" and "a relay credited an account", with no on-chain
edge between them — and the destination address never appears in a Solana transaction at
all.

**That last clause describes the design, not the current code.** There is no relay in the
implementation: `packages/core/src/flow.ts` and `apps/cli/src/commands/plan.ts` pass the
user's own destination as `hyperCoreRecipient`, so today it still ends up in `hookData`
inside a public Solana burn. Steps 6 and 7 are what move it off chain, and neither
exists. Do not claim the destination is hidden until they do — see
[privacy model §7](02-privacy-model.md).

How strong the break is depends on the pool's anonymity set, on the orchestrator not
leaking the mapping it is given in step 2, and on five side channels. That is the subject
of [the privacy model](02-privacy-model.md), which you must read before claiming anything.

### What is actually built

The pipeline **does not run end to end.** Where each step stands:

|   # | Step         | State                                                           |
| --: | ------------ | --------------------------------------------------------------- |
|   1 | DEPOSIT      | ✅ client + flow sequencing in `packages/core`                  |
|   2 | INTENT       | 🚧 TDX client exists; no orchestrator service to receive it     |
|   3 | REDISTRIBUTE | ✅ client + flow sequencing                                     |
|   4 | UNSHIELD     | ✅ client + flow sequencing                                     |
|   5 | BRIDGE       | 🚧 plan fully validated; instruction assembly throws — **OQ-2** |
|   6 | POLL         | ✅ `waitForCredit` in `packages/hyperliquid`                    |
|   7 | FORWARD      | ⬜ `usdSend` unimplemented and unverified — **OQ-5**            |

`packages/core` sequences PREFLIGHT, 1, 3, 4 and 5. Steps 2, 6 and 7 belong to
[`apps/orchestrator`](../apps/orchestrator/README.md), which holds custody from step 3
onward and does **not** yet run in an enclave.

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

| Concern                                        | Home                                 |
| ---------------------------------------------- | ------------------------------------ |
| Addresses, domains, fees, endpoints            | `packages/config/src/addresses.ts`   |
| Env parsing, USDC ↔ base units                 | `packages/config/src/env.ts`         |
| Deposit / transfer / withdraw                  | `packages/magicblock/src/client.ts`  |
| Hook-data encoding                             | `packages/cctp/src/hook-data.ts`     |
| Fee quoting and `maxFee` math                  | `packages/cctp/src/fees.ts`          |
| Bridge validation and invariants               | `packages/cctp/src/bridge.ts`        |
| Recipient existence check                      | `packages/hyperliquid/src/info.ts`   |
| Credit polling                                 | `packages/hyperliquid/src/credit.ts` |
| Step sequencing, guardrails                    | `packages/core/src/flow.ts`          |
| Fresh-wallet lifecycle, the never-funded rule  | `packages/core/src/wallet.ts`        |
| Typed errors that name the step                | `packages/core/src/errors.ts`        |
| Key derivation, intent decryption, attestation | `apps/orchestrator/src/tee.ts`       |

## The split in `packages/cctp`

The bridge module is deliberately cut in two:

- **`buildBridgePlan`** holds every judgement call: fee math, hook encoding, forwarder
  addressing, the testnet cap, the activation fee, and the preflight gate. Pure,
  offline, fully unit-tested.
- **`buildDepositForBurnWithHookInstruction`** is mechanical Anchor plumbing.

So the dangerous part is reviewable without a network, and the remaining work is
transcription rather than design. Only the second half is unimplemented.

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

| Gap                                            | Tracking                                              |
| ---------------------------------------------- | ----------------------------------------------------- |
| `depositForBurnWithHook` instruction builder   | **OQ-2**                                              |
| `sendTo: "ephemeral"` submission routing       | **OQ-1**                                              |
| Testnet `CctpForwarder` address unverified     | **OQ-3**                                              |
| `usdSend` from the relay (step 7)              | **OQ-5**                                              |
| No escape hatch if the orchestrator dies       | **OQ-6** — blocks any mainnet run                     |
| TEE-derived keys across a redeploy             | **OQ-7**                                              |
| Orchestrator service, and deploying it to TDX  | [ADR-0009](adr/0009-run-the-orchestrator-in-a-tee.md) |
| `rescue` command for stranded private balances | [roadmap](07-roadmap.md)                              |
| Demo UI                                        | [`apps/web/README.md`](../apps/web/README.md)         |
