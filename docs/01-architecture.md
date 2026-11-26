# Architecture

## The idea in one paragraph

Funding a Hyperliquid account from Solana is a public act: the bridge transaction
permanently links your funding wallet to your trading address. SilentRail inserts a
**confidential hop** before the bridge. USDC enters a MagicBlock Private Ephemeral
Rollup — a rollup whose execution happens inside an Intel TDX enclave — moves to a
different wallet _inside_ that enclave, and exits from the new wallet. The wallet that
bridges to Hyperliquid is not the wallet that funded the deposit, and no on-chain
transaction connects them.

## The four legs

```mermaid
sequenceDiagram
    participant A as Wallet A (funded)
    participant PER as Private Ephemeral Rollup<br/>(Intel TDX)
    participant B as Wallet B (fresh)
    participant S as Solana / CCTP V2
    participant F as CctpForwarder<br/>(HyperEVM)
    participant HC as HyperCore

    Note over A,HC: PREFLIGHT — before anything moves
    A->>HC: does the recipient exist?
    HC-->>A: userExists: true

    Note over A,PER: LEG 1 — SHIELD (public)
    A->>PER: deposit USDC, private: true

    Note over PER: LEG 2 — HOP (invisible)
    PER->>PER: A_priv → B_priv, inside the enclave

    Note over PER,B: LEG 3 — UNSHIELD (public)
    PER->>B: withdraw USDC to B's token account

    Note over B,HC: LEG 4 — BRIDGE (public)
    B->>S: depositForBurnWithHook(domain 19, hook)
    S->>F: Circle attests, mints to the forwarder
    F->>HC: CoreDepositWallet credits the recipient
```

| Leg | Name      | Mechanism                                                             | Visible on chain              |
| --: | --------- | --------------------------------------------------------------------- | ----------------------------- |
|   0 | PREFLIGHT | Hyperliquid `preTransferCheck` info query                             | n/a — a read                  |
|   1 | SHIELD    | `POST /v1/spl/deposit`, `private: true`, cluster `*-private`          | **Yes.** A deposited _amount_ |
|   2 | HOP       | `POST /v1/spl/transfer`, `visibility: "private"`, ephemeral→ephemeral | **No.** State commitment only |
|   3 | UNSHIELD  | `POST /v1/spl/withdraw`, signed by B                                  | **Yes.** B withdrew _amount_  |
|   4 | BRIDGE    | Solana `depositForBurnWithHook` → domain 19 + `cctp-forward` hook     | **Yes.** B → Hyperliquid      |

The chain of custody is public at both ends and **broken in the middle**. An observer
sees "A put 500 into a pool" and "B took 500 out of a pool", with no edge between them.

How strong that break is depends on the pool's anonymity set and on five side channels.
That is the subject of [the privacy model](02-privacy-model.md), and it is the part you
must read before claiming anything.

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
warns verbatim that incorrect values result in permanently stuck funds. The user's
HyperCore address travels inside `hookData` and nowhere else.

**There is no revert path.** The forwarder is a second hop that happens after
settlement. A deposit aimed at a HyperCore account that does not exist **fails
silently** — no error, no event, no refund. Hence PREFLIGHT, and hence the fact that
`buildBridgePlan` requires a `PreflightProof` it cannot be tricked into accepting.

## Package layout and dependency direction

```
                    apps/cli          apps/web
                        │                 │
                        └────────┬────────┘
                                 ▼
                        packages/core
                      (orchestration, guardrails,
                       wallet lifecycle, errors)
                                 │
              ┌──────────────────┼──────────────────┐
              ▼                  ▼                  ▼
     packages/magicblock   packages/cctp   packages/hyperliquid
      (legs 1–3)            (leg 4)          (preflight)
              └──────────────────┼──────────────────┘
                                 ▼
                         packages/config
                  (verified constants, env, money math)
```

**Dependencies point inward only.** Each client package wraps exactly one external
system and is independently testable offline with an injected `fetch`. `core` is the
only place that knows the order of the legs. **A client package must never import
`core`** — if you feel the urge, the logic belongs in `core`.

`config` depends on nothing and imports no SDK, so it stays trivially usable from a
browser bundle.

## What lives where

| Concern                                      | Home                                |
| -------------------------------------------- | ----------------------------------- |
| Addresses, domains, fees, endpoints          | `packages/config/src/addresses.ts`  |
| Env parsing, USDC ↔ base units               | `packages/config/src/env.ts`        |
| Deposit / transfer / withdraw                | `packages/magicblock/src/client.ts` |
| Hook-data encoding                           | `packages/cctp/src/hook-data.ts`    |
| Fee quoting and `maxFee` math                | `packages/cctp/src/fees.ts`         |
| Bridge validation and invariants             | `packages/cctp/src/bridge.ts`       |
| Recipient existence check                    | `packages/hyperliquid/src/info.ts`  |
| Leg sequencing, guardrails                   | `packages/core/src/flow.ts`         |
| Wallet B lifecycle, the A-never-funds-B rule | `packages/core/src/wallet.ts`       |
| Typed errors that name the leg               | `packages/core/src/errors.ts`       |

## The split in `packages/cctp`

The bridge module is deliberately cut in two:

- **`buildBridgePlan`** holds every judgement call: fee math, hook encoding, forwarder
  addressing, the testnet cap, the activation fee, and the preflight gate. Pure,
  offline, fully unit-tested.
- **`buildDepositForBurnWithHookInstruction`** is mechanical Anchor plumbing.

So the dangerous part is reviewable without a network, and the remaining work is
transcription rather than design. Only the second half is unimplemented.

## Fee stack

Four parties take a cut. Users should see all of them.

| Where       | What                                          | Amount                    |
| ----------- | --------------------------------------------- | ------------------------- |
| MagicBlock  | privacy fee on a private transfer             | 0.1% of amount            |
| MagicBlock  | gasless relay fee, per operation              | flat 0.2 USDC             |
| Circle      | CCTP protocol fee (fast transfer from Solana) | 1 bp                      |
| Circle      | forwarding fee (HyperEVM gas)                 | ~0.20–0.25 USDC, dynamic  |
| Hyperliquid | one-time account activation                   | 1 USDC, new accounts only |

The activation fee is the trap: it is charged by Hyperliquid, appears in no CCTP quote,
and means a 1 USDC deposit to a fresh account credits exactly zero. `buildBridgePlan`
subtracts it and refuses a transfer that would deliver nothing.

## The gas problem

Wallet B is a freshly generated keypair with zero SOL. It has to sign two transactions:
the UNSHIELD and the BRIDGE.

If wallet A sends it SOL, there is now a public A→B transaction and the entire flow was
pointless. This is the sharpest constraint in the design, and the answer is in
[ADR-0004](adr/0004-fresh-recipient-wallet-strategy.md):

- Legs 1–3 use MagicBlock's **gasless** mode — its sponsor pays, for a 0.2 USDC fee.
- Leg 4 uses a **dedicated sponsor fee payer**. Solana lets one account pay for a
  transaction another account signs.

The sponsor is publicly linked to every wallet B it sponsors. That is fine, and it is
the point: being linked to all of them says nothing about which A maps to which B.

## Network triples

A "network" is three things chosen together, because mixing them produces transfers
that silently go nowhere:

| `SILENTRAIL_NETWORK` | Solana       | Circle             | Hyperliquid |
| -------------------- | ------------ | ------------------ | ----------- |
| `devnet`             | devnet       | `iris-api-sandbox` | testnet     |
| `mainnet`            | mainnet-beta | `iris-api`         | mainnet     |

**One deliberate exception:** PREFLIGHT always queries Hyperliquid **mainnet**, even on
a devnet run, because Circle's sandbox refuses recipients that do not exist on mainnet.
This is the constraint that makes a genuinely fresh address undemonstrable on testnet,
and the reason [the runbook](04-demo-runbook.md) has two paths.

## Known gaps

| Gap                                          | Tracking |
| -------------------------------------------- | -------- |
| `depositForBurnWithHook` instruction builder | **OQ-2** |
| `sendTo: "ephemeral"` submission routing     | **OQ-1** |
| Testnet `CctpForwarder` address unverified   | **OQ-3** |

| `rescue` command for stranded private balances | [roadmap](07-roadmap.md) |
| Demo UI | [`apps/web/README.md`](../apps/web/README.md) |
