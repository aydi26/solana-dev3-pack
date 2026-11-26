<div align="center">

# SilentRail

**Private USDC deposits from Solana to Hyperliquid.**

Fund the Hyperliquid account you already trade from, without the funding wallet becoming
publicly attached to it. You sign twice; an orchestrator does the rest.

[Architecture](docs/01-architecture.md) · [Privacy model](docs/02-privacy-model.md) · [Open questions](docs/03-open-questions.md) · [Demo runbook](docs/04-demo-runbook.md) · [Contributing](CONTRIBUTING.md)

</div>

---

## The problem

Funding your own Hyperliquid account is a public act. You bridge USDC from Solana, and
the deposit transaction permanently links your funding wallet to your trading address.
Anyone can read it: your position sizes, your entry timing, your total exposure — all
attributable to the wallet that paid for them.

This matters to real users:

- **Traders** get front-run and copy-traded the moment their address is identified.
- **Funds and market makers** leak strategy and size to competitors.
- **Payroll and treasury operations** expose counterparties and amounts.

The usual answer — "use a CEX in the middle" — trades privacy for custody, KYC, and a
withdrawal queue. We remove the KYC and the queue. Custody is the honest caveat: the
orchestrator holds your funds for the few minutes between steps 3 and 7.

## What SilentRail does

SilentRail moves USDC through a **hardware-isolated private rollup** on Solana before it
ever touches the bridge. The wallet you fund from and the wallet that bridges to
Hyperliquid are different keys, and the transfer between them happens inside an Intel TDX
enclave where neither the amount nor the recipient is published.

You tell an **orchestrator** where the money should land — off-chain, so the destination
never enters a transaction — and it drives everything after the confidential transfer.

```mermaid
flowchart LR
    A["Your wallet"] -->|"1 · DEPOSIT"| PER
    A -.->|"2 · INTENT<br/>destination, off-chain"| O["Orchestrator"]
    subgraph PER["Private Ephemeral Rollup — Intel TDX enclave"]
        direction LR
        PA["your private balance"] -->|"3 · REDISTRIBUTE<br/>confidential"| PB["fresh wallet's<br/>private balance"]
    end
    PER -->|"4 · UNSHIELD"| F["Fresh wallet<br/>(orchestrator-held)"]
    F -->|"5 · BRIDGE<br/>CCTP V2 + hook"| R["Relay<br/>(HyperCore)"]
    R -->|"7 · FORWARD<br/>usdSend"| HC["Your HyperCore<br/>account"]
    O -.-> F
    O -.-> R
```

|   # | Step                                                   | Who acts     | Public on-chain?                  |
| --: | ------------------------------------------------------ | ------------ | --------------------------------- |
|   1 | **Deposit** USDC into the private rollup               | you          | Yes — amount and your wallet      |
|   2 | **Intent**: tell the orchestrator where the money goes | you          | **No** — never in a transaction   |
|   3 | **Redistribute** to a fresh wallet, inside the enclave | you          | **No** — only a state commitment  |
|   4 | **Unshield** the fresh wallet to the Solana base layer | orchestrator | Yes — amount and the fresh wallet |
|   5 | **Bridge** via CCTP V2 to a relay on HyperCore         | orchestrator | Yes — fresh wallet → relay        |
|   6 | **Poll** until the relay is credited                   | orchestrator | —                                 |
|   7 | **Forward** from the relay to your account             | orchestrator | HyperCore-internal                |

**You sign twice** — steps 1 and 3. The rest is the orchestrator's job.

The chain of custody is public at each end and **broken in the middle**. An observer sees
"someone put 500 USDC into a shared pool" and "a relay credited an account 500 USDC",
with no on-chain edge connecting them. Your destination address never appears in a Solana
transaction at all.

The strength of that break depends on the pool's anonymity set and on a handful of side
channels we take seriously — read [the privacy model](docs/02-privacy-model.md) before
claiming anything stronger.

## Why this is non-trivial

**1. The fresh wallet has no gas.** A brand-new keypair with zero SOL has to sign two
transactions. If your wallet funds it, we have re-created the public link the whole flow
exists to break. The orchestrator owns the fresh wallet and pays for it, which dissolves
the problem — see [ADR-0004](docs/adr/0004-fresh-recipient-wallet-strategy.md).

**2. CCTP deposits to a HyperCore account that does not exist fail silently.** No revert,
no event, no refund. Your own account exists, so this is a typo catcher rather than a
blocker — but a typo is exactly the input that triggers it, so `preflight` is a hard
requirement on every path to a burn. The account that _is_ new is the **relay**, which is
why it is pre-activated.

**3. The orchestrator holds your funds between steps 3 and 7.** This is the real cost of
the design, and it is not hidden: see
[ADR-0008](docs/adr/0008-adopt-the-orchestrated-seven-step-pipeline.md) and
**OQ-6**, which has to answer what happens if it dies mid-flow.

## Repository layout

```
silentrail/
├── apps/
│   ├── cli/              # Driver for the demo and the spikes
│   ├── orchestrator/     # Steps 2 and 4-7 — the service (see its README)
│   └── web/              # Demo UI (Day 2 — see apps/web/README.md)
├── packages/
│   ├── config/           # Verified addresses, domains, clusters, env parsing
│   ├── magicblock/       # Typed client for the Private Payments API
│   ├── cctp/             # Hook-data encoding, fee quotes, depositForBurnWithHook
│   ├── hyperliquid/      # Info API client — account existence preflight
│   └── core/             # Pipeline sequencing, guardrails, typed errors
├── spikes/               # Throwaway scripts that resolve one open question each
├── docs/                 # Architecture, privacy model, ADRs, runbooks
└── .github/              # CI, PR template, issue templates
```

Every package has its own README explaining what it owns and what it deliberately
does not. Start with [`packages/core`](packages/core/README.md) to see the flow,
[`packages/cctp`](packages/cctp/README.md) for the trickiest code.

## Getting started

Requirements: **Node 20+**, **pnpm 9+**, and a Solana keypair with devnet SOL.

```bash
pnpm install
cp .env.example .env     # then fill it in — see the comments in that file
pnpm typecheck
pnpm test
```

Check that your environment can reach every external dependency:

```bash
pnpm cli doctor
```

Then run the preflight guardrail against a Hyperliquid address:

```bash
pnpm cli preflight --recipient 0xYourHyperliquidAddress --network testnet
```

`doctor` and `preflight` are the two commands that must work before anything else
does. If they pass, the rest of the flow is a matter of plumbing.

## Status

This repository is in **preparation phase**. What exists today:

- ✅ Verified constants for every external contract, program, and endpoint
- ✅ Hook-data encoder for the HyperCore forward hook, with tests against Circle's spec
- ✅ Hyperliquid account-existence preflight
- ✅ Typed MagicBlock Private Payments client covering the endpoints we need
- ✅ Circle's fee-response shape verified against the live API (both environments)
- 🚧 Solana `depositForBurnWithHook` transaction builder — needs the Anchor IDL wired up
- 🚧 End-to-end pipeline — the orchestrator service is specced, not written
  ([apps/orchestrator](apps/orchestrator/README.md))
- ⬜ Demo UI
- ❓ Four open questions that require network experiments to settle — see [docs/03-open-questions.md](docs/03-open-questions.md)

Anything marked ❓ is **not** a known quantity. Do not write it into a pitch deck
until the matching spike in [`spikes/`](spikes/README.md) has run and the open-questions
doc has been updated with the result.

## Working on this

Read [CONTRIBUTING.md](CONTRIBUTING.md). Short version: branch, small PR, green CI,
one reviewer. Nobody pushes to `main`. During the hackathon the review SLA is
15 minutes, not a day — the process is there to catch mistakes under time pressure,
not to slow anyone down.

## External dependencies

SilentRail is a composition of other people's infrastructure. We own the orchestration,
the safety rails, and the UX; we own none of the cryptography.

| Dependency                           | Role                                    | Trust assumption                                                                                         |
| ------------------------------------ | --------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| MagicBlock Private Ephemeral Rollups | Confidential execution of step 3        | Intel TDX attestation; MagicBlock operates the validator                                                 |
| Circle CCTP V2                       | Native USDC burn/mint across domains    | Circle's attestation service and forwarding relayer                                                      |
| Hyperliquid HyperCore                | Destination account and balance credit  | Hyperliquid protocol                                                                                     |
| Solana                               | Settlement layer for steps 1, 3, 4, 5   | —                                                                                                        |
| **Our orchestrator**                 | Steps 2 and 4–7; holds the fresh wallet | **A trusted server, not an enclave. The weakest link in the design, and we say so rather than bury it.** |

Every claim we make about these is sourced in
[docs/06-external-references.md](docs/06-external-references.md), with the exact page
it came from and our confidence level. If a number in this repo has no source there,
treat it as a guess.

## License

MIT — see [LICENSE](LICENSE).
