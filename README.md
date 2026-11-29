# {Lethe}

Private USDC deposits from Solana to Hyperliquid, via MagicBlock TDX + Circle CCTP V2.

> Cross the river. The link doesn't follow.

## How It Works

```mermaid
flowchart LR
    classDef sol fill:#2D3748,stroke:#9945FF,stroke-width:2px,color:white
    classDef tee fill:#1A202C,stroke:#F59E0B,stroke-width:2px,stroke-dasharray: 5 5,color:white
    classDef hl fill:#064E3B,stroke:#10B981,stroke-width:2px,color:white
    classDef user fill:#4A5568,stroke:white,color:white

    subgraph Solana [Solana]
        User(Your Wallet):::user
        Pool[Private Ephemeral Rollup]:::sol
        Fresh[Fresh Wallet]:::sol
    end

    subgraph Enclave [Intel TDX Enclave]
        Intent(Encrypted Intent):::tee
        Logic{Orchestrator}:::tee
        Keys[Derived Keys]:::tee
    end

    subgraph Hyperliquid [Hyperliquid]
        Relay[Relay Account]:::hl
        Dest(Your HL Account):::hl
    end

    User -- "1. Deposit USDC" --> Pool
    User -. "2. Encrypted Intent" .-> Intent

    Intent --> Logic
    Logic -- "derive" --> Keys
    Keys -- "3. Redistribute" --> Fresh

    Fresh -- "5. CCTP + hook" --> Relay
    Relay -- "7. usdSend" --> Dest
```

**There are two routes to HyperCore, and only one of them has ever run.** The diagram
above is the **CCTP route** — the mainnet design. A second route, added for devnet, is
the one that works today:

| Route                                          | State                                                                                                          |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| **Filler** (devnet, `LETHE_SETTLEMENT=filler`) | ✅ **runs end to end.** Solana devnet → Hyperliquid testnet, one wallet approval, **6.5 s** signature → credit |
| **CCTP** (the mainnet design, default)         | ⬜ wired end to end, **never completed a run.** Blocked by **OQ-1** and **OQ-2**                               |

The filler route folds steps 1 and 3 into a single MagicBlock private `base → base`
transfer and replaces the burn with a **filler** — an account that pays your destination
on Hyperliquid from its own inventory and is repaid on Solana. See
[ADR-0011](docs/adr/0011-filler-settlement-route-for-devnet.md) and
[ADR-0012](docs/adr/0012-filler-direct-delivery.md), which measures the three-transaction
direct variant.

The CCTP route's two blockers are specific: its `ephemeral → ephemeral` REDISTRIBUTE
fails on devnet with `custom program error: 0x1` (**OQ-1**), and no burn has ever landed
(**OQ-2**). Both are measured, not assumed.

**Privacy guarantee, as designed**: an on-chain observer sees two disconnected halves and
**cannot link** your funding wallet to your trading account. The destination is
ECIES-encrypted to a key that exists only inside the enclave, so nobody on the path can
read it — not a proxy, not the host, not us.

**Privacy guarantee, as observed — filler route, devnet, 2026-11-28.** This is the column
that counts, and it is now non-empty:

- **No transaction in the flow names both your wallet and the recipient.** Your
  transaction names you and MagicBlock's vault; the delivery is paid by MagicBlock's own
  validator and does not name you. Verified on chain across every run — **including the
  addresses behind the address lookup table**, which the transfer does use, so the check
  covers the accounts that are not visible in the static key list. Enforced in code too:
  the orchestrator **refuses** a transaction from MagicBlock that names the recipient,
  resolving its lookup table to do so.
- **Nothing on Solana names the destination.** On this route there is no `hookData` and no
  burn, so the destination exists only in the intent and in the HyperCore `usdSend`.

Four caveats, and none of them is small:

- **The ledger is not the flow.** Recycling scarce devnet USDC between test runs wrote
  **9 transactions that name both wallet A and the filler** (`filler → A`, 5 USDC, out of
  band). The flow's own transactions are clean; the account histories are not. **Demo from
  a wallet A that has never been refunded** — [privacy model §3.6](docs/02-privacy-model.md).
- **The destination is not encrypted in transit yet.** The orchestrator can decrypt an
  ECIES intent; `apps/web` has no ECIES dependency, so the destination arrives as
  plaintext over TLS.
- **No hardware.** `isHardwareBacked` is false everywhere this runs today, so whoever
  operates the process can read the depositor→destination mapping.
- **`pnpm cli plan` and `pnpm cli run` still name your destination** in `hookData`. The
  CLI uses the earlier local path, which never got a relay. If you demo from the CLI, the
  destination is public.

[`docs/02-privacy-model.md` §7](docs/02-privacy-model.md) keeps a ledger of every claim
and the exact thing that has to happen before we are allowed to make it. Read it before
saying anything about privacy.

## Step-by-Step Flow

```
You (Solana)                   Orchestrator (Intel TDX)             Hyperliquid
┌──────────────────────┐    ┌─────────────────────────────┐    ┌──────────────────────┐
│                      │    │                             │    │                      │
│  1. Deposit to pool  │───>│  2. Decrypt intent          │    │                      │
│     (public)         │    │     Derive fresh keypair    │    │                      │
│                      │    │                             │    │                      │
│  2. Submit intent    │    │  4. Unshield to base layer  │    │                      │
│     (ECIES-encrypted │    │  5. depositForBurnWithHook  │───>│  6. Relay credited   │
│      destination)    │    │     domain 19 + hook        │    │                      │
│                      │    │                             │    │                      │
│  3. Redistribute     │───>│  7. usdSend ───────────────────── │> Your HL account    │
│     (inside TDX)     │    │                             │    │                      │
└──────────────────────┘    └─────────────────────────────┘    └──────────────────────┘

You approve once:  one popup covers step 1 and step 3.  The orchestrator does 4-7.
                   Two transactions on chain, deliberately — merging them would
                   publish the edge this whole thing exists to hide (ADR-0010).

On-chain trace:  Pool ──> FreshWallet ──> Relay      (destination never appears)
On Hyperliquid:  Relay ──> Your Account              (shared relay, no attribution)
```

The fresh wallet is derived inside the enclave from `(measurement, flowId)` and never
reused. Every flow gets a different wallet, so deposits cannot be correlated with
destinations — and because derivation is deterministic, a crashed orchestrator re-derives
the same key on restart instead of losing your funds.

## Architecture

| Component        | Stack                                                           |
| ---------------- | --------------------------------------------------------------- |
| Confidential hop | MagicBlock Private Payments, Intel TDX                          |
| Orchestrator     | Node 20 + TypeScript, Phala dstack CVM (Intel TDX)              |
| Intent privacy   | ECIES to an enclave-derived secp256k1 key (`eciesjs`)           |
| Settlement       | **filler** (devnet, runs) or **CCTP** (mainnet design, default) |
| Bridge, CCTP     | Circle CCTP V2 `depositForBurnWithHook`, `cctp-forward` hook    |
| Final hop        | Hyperliquid `usdSend`, EIP-712                                  |
| Attestation      | `@phala/dstack-sdk` TDX quote + Solana on-chain verifier        |
| CLI              | Dependency-free arg parsing, `tsx`                              |

No custom on-chain program. Lethe composes existing infrastructure and owns the
orchestration, the safety rails, and the UX — see
[ADR-0005](docs/adr/0005-typescript-monorepo.md).

## External Contracts

| Contract                      | Network          | Address                                                   |
| ----------------------------- | ---------------- | --------------------------------------------------------- |
| USDC                          | Solana mainnet   | `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`            |
| USDC                          | Solana devnet    | `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`            |
| TokenMessengerMinterV2        | Solana           | `CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe`            |
| MessageTransmitterV2          | Solana           | `CCTPV2Sm4AdWt5296sk4P66VBZ7bEhcARwFaaS9YPbeC`            |
| CctpForwarder                 | HyperEVM mainnet | `0xb21D281DEdb17AE5B501F6AA8256fe38C4e45757`              |
| CctpForwarder                 | HyperEVM testnet | `0x02e39ECb8368b41bF68FF99ff351aC9864e5E2a2` ⚠ unverified |
| Confidential Compute verifier | Solana devnet    | `EKfHCTnsbRQfURsdmzkmuoxUx7DVt8WsQ5X7t49ZZZh`             |

Every address carries its source and a confidence level in
[`packages/config/src/addresses.ts`](packages/config/src/addresses.ts). A number with no
source there is a guess.

## Features

- **No on-chain link, measured** — on the filler route, no transaction in the flow names both your wallet and the recipient, and nothing on Solana names the destination. Verified on devnet, and refused in code if MagicBlock ever changes that
- **One wallet approval** — a single signature covers the whole flow; the orchestrator drives the rest
- **Two settlement routes, one code path** — `filler` for devnet (needs nothing on Hyperliquid mainnet), `cctp` for the mainnet design. The flow record, API and UI are shared
- **Encrypted intent** — the orchestrator decrypts an ECIES destination with an enclave-only key. The browser does not encrypt yet, so today this protects at rest, not in transit
- **Hardware-backed orchestration** — Intel TDX via Phala dstack; keys derived in-enclave, relay key supplied as a sealed secret. **Not yet deployed**
- **Silent-failure guard** — CCTP deposits to a non-existent HyperCore account are unrecoverable, so `preflight` is a compile-time requirement on the burn path, not a convention
- **Fund-safety discipline in code** — every signature is persisted before its transaction is sent, so an ambiguous failure never offers the user a second transfer; steps that submit are never retried automatically
- **Three TEE modes** — `mock` for unit tests, `simulator` for local dev, `dstack` for production, all on one code path

## Project Structure

```
lethe/
├── apps/
│   ├── cli/                # doctor, preflight, quote, plan, run (run stops at step 5)
│   ├── orchestrator/       # steps 2 and 4-7, builds 1 and 3 + the TDX client
│   │   ├── src/filler.ts         # the devnet route: quote, inventory, settle, guards
│   │   ├── Dockerfile
│   │   ├── docker-compose.yml    # local dstack simulator
│   │   └── dstack-compose.yml    # Phala Cloud deployment
│   └── web/                # demo UI — one-popup deposit, live pipeline view
│       └── src/lib/settlement.ts # which route this build drives
├── packages/
│   ├── config/             # verified addresses, env, money math
│   ├── magicblock/         # Private Payments client (deposit, transfer, withdraw)
│   ├── cctp/               # hook encoding, fee quotes, bridge plan (step 5)
│   ├── hyperliquid/        # preflight, usdSend, credit polling (steps 6, 7)
│   └── core/               # pipeline sequencing, guardrails, typed errors
├── spikes/                 # one network experiment per open question
└── docs/                   # architecture, privacy model, ADRs, runbook
```

## Quick Start

```bash
pnpm install
cp .env.example .env        # every variable is documented inline
pnpm verify                 # typecheck + lint + offline tests

pnpm cli doctor             # can we reach every external system?
pnpm cli preflight --recipient 0xYourHyperliquidAddress
pnpm cli quote --amount 10
pnpm cli plan --recipient 0xYourHyperliquidAddress --amount 10   # dry run
```

The actual flow runs through the orchestrator and the UI, not `cli run` — one wallet
popup covers the whole flow, and the orchestrator drives the rest:

```bash
pnpm orchestrator              # :8787  (needs LETHE_TEE_MODE=mock + LETHE_TEE_MOCK_SEED)
pnpm --filter @lethe/web dev   # :5173  talks to the above
```

**To run the route that actually works**, set the filler route on both sides — they must
agree, and the page refuses a mismatch it reads from `GET /v1/health`:

```bash
LETHE_SETTLEMENT=filler        LETHE_FILLER_DIRECT=true        # orchestrator
VITE_LETHE_SETTLEMENT=filler   VITE_LETHE_FILLER_DIRECT=true   # web
```

It needs a filler funded on Hyperliquid **testnet** and a destination that exists there —
no mainnet account anywhere. The full setup, including the two traps that make the
inventory read zero, is in [the runbook](docs/04-demo-runbook.md#the-filler-route--devnet-no-hyperliquid-mainnet-account-needed).

`pnpm cli run` still stops at step 5: it uses the earlier local path in
`packages/core`, whose bridge submission is a stub. See
[`apps/cli/README.md`](apps/cli/README.md).

Orchestrator, against the local dstack simulator:

```bash
docker compose -f apps/orchestrator/docker-compose.yml up --build
```

Deploy to a real Intel TDX enclave:

```bash
phala deploy -n lethe-orchestrator -c apps/orchestrator/dstack-compose.yml --wait
phala verify <cvm-id>
```

## Status

**Written ≠ observed.** The second column is the only one that is a claim. As of
**2026-11-29** it is no longer empty: the filler route has completed real flows, and the
CCTP route still has not.

| Written                                                                      | Observed on a live network                                                |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| ✅ Verified constants for every external contract, program and endpoint      | ✅ Circle's fee API, both environments (**OQ-4**)                         |
| ✅ Fee quoting and `maxFee` math                                             | ✅ matched live quotes to within 4 base units                             |
| ✅ **Filler route — one private transfer, settle, inventory check, forward** | ✅ **end to end, devnet → HL testnet, 6.5 s, several runs**               |
| ✅ `usdSend` for step 7, called statically, contract pinned by the compiler  | ✅ **accepted on HL testnet; destination credited** (**OQ-5**)            |
| ✅ MagicBlock private `base → base` transfer                                 | ✅ delivered by MagicBlock's validator, recipient absent from A's tx      |
| ✅ Demo UI — one-popup deposit, live pipeline view, devnet faucet            | ✅ production build driven end to end in a real browser                   |
| ✅ Phantom signs the deposit (direct filler route)                           | ✅ **live, by hand, 2026-11-29**: 3 transactions, ~7 s, destination +5    |
| ✅ MagicBlock `devnet-private` DEPOSIT                                       | ✅ lands, devnet USDC accepted                                            |
| ✅ `cctp-forward` hook encoder, asserted offset-by-offset against the spec   | —                                                                         |
| ✅ Preflight gate, typed so the burn path cannot compile without it          | —                                                                         |
| ✅ `depositForBurnWithHook` instruction assembly                             | ⏳ devnet simulation clean, **no burn landed** (**OQ-2**)                 |
| ✅ CCTP route — `ephemeral → ephemeral` REDISTRIBUTE                         | ❌ **fails on devnet** (`custom program error: 0x1`) — **OQ-1**           |
| ✅ TDX client — key derivation, intent decryption, attestation               | ⬜ **never run on real hardware**; `isHardwareBacked` false everywhere    |
| ✅ ECIES intent decryption, orchestrator side                                | ⬜ the browser does not encrypt — plaintext over TLS                      |
| ✅ HyperCore credit polling                                                  | ⬜ CCTP route only; nothing to poll yet                                   |
| —                                                                            | ❓ **four open questions** remain: **OQ-1**, **OQ-3**, **OQ-6**, **OQ-7** |

Anything ❓ or ⏳ is **not** a known quantity. It does not go in a pitch until the matching
spike has run and [docs/03-open-questions.md](docs/03-open-questions.md) records the raw
output. A merged pull request is not a result.

**Wallets.** A Phantom account created with Google, Apple or email login cannot sign the
deposit: Phantom's seedless signer rejects any v0 transaction with an address lookup
table, which MagicBlock's transfer uses (phantom/docs#540, open). Use a recovery-phrase or
imported-key Phantom account, or Solflare. The page says so if it happens.

**What the first end-to-end run did not unlock.** Mainnet is still out of scope: **OQ-6**
(no escape hatch if the orchestrator dies mid-flow) blocks it, `usdSend` refuses mainnet by
design, and the filler route refuses mainnet at config load. **OQ-3** — the unverified
testnet `CctpForwarder` — is untouched by the filler route because that route never burns,
and remains the one unknown whose failure mode is unrecoverable loss.

## What Lethe Is Not

A privacy product that overclaims is worse than one that underdelivers, so:

- **Not anonymity.** Using Lethe is itself public.
- **Not zero-knowledge.** It is a TEE — hardware isolation, a different and weaker
  guarantee than a proof.
- **Not trustless.** MagicBlock, Circle, Intel, our own orchestrator — and on the filler
  route the **filler**, which sees both ends — are all inside the trust boundary.
- **Not custody-free.** The orchestrator holds your funds between steps 3 and 7; on the
  filler route the filler holds them between delivery and forward. **OQ-6** applies to
  both and has no answer.
- **Not hardware-protected.** `isHardwareBacked` is false everywhere this runs today. Two
  of the three TEE modes provide no privacy at all.
- **Not amount- or timing-private.** Every hop carries the same number, seconds apart. The
  mechanism is sound; the demo configuration is maximally correlatable, and the anonymity
  set has never been measured. On the direct variant it is **1** — one flow runs at a time.
- **Not demonstrated on mainnet, and not on the CCTP route.** One route has run, on
  devnet, against Hyperliquid testnet. No burn has ever landed and no mainnet flow exists.

The full version, including the side channels that can undo the flow and the exact
sentences we are allowed to say, is in
[docs/02-privacy-model.md](docs/02-privacy-model.md). Read it before making any claim.

## Docs

| Doc                                                   | Read it when                               |
| ----------------------------------------------------- | ------------------------------------------ |
| [Architecture](docs/01-architecture.md)               | You need the seven steps and how they fit  |
| [Privacy model](docs/02-privacy-model.md)             | **Before claiming anything about privacy** |
| [Open questions](docs/03-open-questions.md)           | **Before planning work**                   |
| [Demo runbook](docs/04-demo-runbook.md)               | Before any mainnet run                     |
| [Glossary](docs/05-glossary.md)                       | A term is unfamiliar                       |
| [External references](docs/06-external-references.md) | You need a number's source                 |
| [Roadmap](docs/07-roadmap.md)                         | Deciding what to build next                |
| [ADRs](docs/adr/)                                     | Wondering why a decision was made          |
| [Contributing](CONTRIBUTING.md)                       | Branching, PRs, spikes                     |

## Team

- _TBD_

---

Built for the Dev3pack Global Hackathon.
