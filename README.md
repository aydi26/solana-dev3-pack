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

**The diagram above is now what the code does and not yet what has happened.** All seven
steps are wired: the orchestrator builds steps 1 and 3 for the browser, drives 4–7 itself,
and names the relay in the CCTP hook. **No flow has run against a live network** — no burn
has landed and no `usdSend` has been accepted. See [Status](#status), which separates
"written" from "observed", because for a privacy product only the second column is a
claim.

**Privacy guarantee, as designed**: an on-chain observer sees `Pool -> FreshWallet -> Relay`
and `Relay -> Destination`, but **cannot link** your funding wallet to your trading account.
The destination is ECIES-encrypted to a key that exists only inside the enclave, so nobody
on the path can read it — not a proxy, not the host, not us.

**Privacy guarantee, as built today**: the confidential hop is implemented, so the
funding-wallet link is broken **in the code** — and unobserved on chain, because no flow
has yet run against a live network (OQ-1). The destination stays out of the burn **on the
orchestrator path** — step 5 passes the relay, and your account is reached by a HyperCore-internal
`usdSend` at step 7. Two caveats, and neither is small:

- **Nothing has been observed on chain.** The burn is built and simulated, never
  submitted. Until one lands, "the destination never appears on Solana" is a property of
  the code and not of the record.
- **`pnpm cli plan` and `pnpm cli run` still name your destination** in `hookData`. The
  CLI uses the earlier local path, which never got a relay. If you demo from the CLI, the
  destination is public.

[`docs/02-privacy-model.md` §7](docs/02-privacy-model.md) keeps a ledger of every claim
and the exact thing that has to happen before we are allowed to make it. The relevant row
says: a landed burn, not a diff.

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

| Component        | Stack                                                        |
| ---------------- | ------------------------------------------------------------ |
| Confidential hop | MagicBlock Private Ephemeral Rollup, Intel TDX               |
| Orchestrator     | Node 20 + TypeScript, Phala dstack CVM (Intel TDX)           |
| Intent privacy   | ECIES to an enclave-derived secp256k1 key (`eciesjs`)        |
| Bridge           | Circle CCTP V2 `depositForBurnWithHook`, `cctp-forward` hook |
| Final hop        | Hyperliquid `usdSend`, EIP-712                               |
| Attestation      | `@phala/dstack-sdk` TDX quote + Solana on-chain verifier     |
| CLI              | Dependency-free arg parsing, `tsx`                           |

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

- **Unlinkable HL deposits** — deposit to the pool, the enclave redistributes to a fresh wallet, bridges via CCTP, and forwards internally on HyperCore
- **Encrypted intent** — the destination is ECIES-encrypted to an enclave-only key, so it never enters a transaction or a log
- **Hardware-backed orchestration** — Intel TDX via Phala dstack; keys derived in-enclave, relay key supplied as a sealed secret
- **On-chain attestation** — the TDX measurement is verifiable on Solana, so the privacy claim is checkable rather than asserted
- **Silent-failure guard** — CCTP deposits to a non-existent HyperCore account are unrecoverable, so `preflight` is a compile-time requirement on the burn path, not a convention
- **Three TEE modes** — `mock` for unit tests, `simulator` for local dev, `dstack` for production, all on one code path

## Project Structure

```
lethe/
├── apps/
│   ├── cli/                # doctor, preflight, quote, plan, run (run stops at step 5)
│   ├── orchestrator/       # steps 2 and 4-7, builds 1 and 3 + the TDX client
│   │   ├── Dockerfile
│   │   ├── docker-compose.yml    # local dstack simulator
│   │   └── dstack-compose.yml    # Phala Cloud deployment
│   └── web/                # demo UI — one-popup deposit, live pipeline view
├── packages/
│   ├── config/             # verified addresses, env, money math
│   ├── magicblock/         # Private Payments client (steps 1, 3, 4)
│   ├── cctp/               # hook encoding, fee quotes, bridge plan (step 5)
│   ├── hyperliquid/        # preflight + credit polling (steps 6, 7)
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
popup covers steps 1 and 3, and the orchestrator drives 4–7:

```bash
pnpm orchestrator              # :8787  (needs LETHE_TEE_MODE=mock + LETHE_TEE_MOCK_SEED)
pnpm --filter @lethe/web dev   # :5173  talks to the above
```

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

**Written ≠ observed.** The pipeline is wired end to end and **has never completed a run
against a live network.** Both halves of that sentence are load-bearing.

| Written                                                                     | Observed on a live network                                |
| --------------------------------------------------------------------------- | --------------------------------------------------------- |
| ✅ Verified constants for every external contract, program and endpoint     | ✅ Circle's fee API, both environments (**OQ-4**)         |
| ✅ `cctp-forward` hook encoder, asserted offset-by-offset against the spec  | —                                                         |
| ✅ Preflight gate, typed so the burn path cannot compile without it         | —                                                         |
| ✅ Fee quoting and `maxFee` math                                            | ✅ matched live quotes to within 4 base units             |
| ✅ `depositForBurnWithHook` instruction assembly                            | ⏳ devnet simulation clean, **no burn landed** (**OQ-2**) |
| ✅ Orchestrator service — steps 2 and 4–7, durable flow store, resume       | ⬜ no flow has run (**OQ-1**)                             |
| ✅ `usdSend` for step 7, called statically, contract pinned by the compiler | ⏳ signature server-confirmed, **no transfer** (**OQ-5**) |
| ✅ HyperCore credit polling                                                 | ⬜ nothing to poll yet                                    |
| ✅ TDX client — key derivation, intent decryption, attestation              | ⬜ never run on real hardware                             |
| ✅ Demo UI — one-popup deposit, live pipeline view, devnet faucet           | ⬜ nobody has opened it in a real browser                 |
| —                                                                           | ❓ **four open questions** need a network experiment      |

Anything ❓ or ⏳ is **not** a known quantity. It does not go in a pitch until the matching
spike has run and [docs/03-open-questions.md](docs/03-open-questions.md) records the raw
output. A merged pull request is not a result.

The one that would move everything: **a single completed devnet flow with a landed burn.**
It is what OQ-1, OQ-2 and OQ-5 are all waiting on.

## What Lethe Is Not

A privacy product that overclaims is worse than one that underdelivers, so:

- **Not anonymity.** Using Lethe is itself public.
- **Not zero-knowledge.** It is a TEE — hardware isolation, a different and weaker
  guarantee than a proof.
- **Not trustless.** MagicBlock, Circle, Intel and our own orchestrator are all inside
  the trust boundary.
- **Not custody-free.** The orchestrator holds your funds between steps 3 and 7.
- **Not proven destination-private.** The orchestrator's burn names a relay rather than
  your address, so the leak is closed _in the code_ — but no burn has landed, and the CLI
  path still puts your address in the hook. Claim the code, not the chain.
- **Not demonstrated.** Nothing in this repo has moved USDC through all seven steps.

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
