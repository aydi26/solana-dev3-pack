<div align="center">

# SilentRail

**Private USDC deposits from Solana to Hyperliquid.**

Deposit from a Solana wallet, land on Hyperliquid under an address that has no on-chain
link to you. One flow, four legs, zero public trail between origin and destination.

[Architecture](docs/01-architecture.md) · [Privacy model](docs/02-privacy-model.md) · [Open questions](docs/03-open-questions.md) · [Demo runbook](docs/04-demo-runbook.md) · [Contributing](CONTRIBUTING.md)

</div>

---

## The problem

Funding a Hyperliquid account today is a public act. You bridge USDC from Solana,
and the deposit transaction permanently links your funding wallet to your trading
address. Anyone can read it: your position sizes, your entry timing, your total
exposure — all attributable to the wallet that paid for them.

This matters to real users:

- **Traders** get front-run and copy-traded the moment their address is identified.
- **Funds and market makers** leak strategy and size to competitors.
- **Payroll and treasury operations** expose counterparties and amounts.

The usual answer — "use a CEX in the middle" — trades privacy for custody, KYC, and
a withdrawal queue. We want the privacy without giving up self-custody.

## What SilentRail does

SilentRail moves USDC through a **hardware-isolated private rollup** on Solana before
it ever touches the bridge. The wallet that funds the deposit and the wallet that
bridges to Hyperliquid are different keys, and the transfer between them happens
inside an Intel TDX enclave where neither amount nor recipient is published.

```mermaid
flowchart LR
    A["Wallet A<br/>(your funded wallet)"] -->|"1 · SHIELD<br/>public deposit"| PER
    subgraph PER["Private Ephemeral Rollup — Intel TDX enclave"]
        direction LR
        PA["A's private balance"] -->|"2 · HOP<br/>confidential transfer"| PB["B's private balance"]
    end
    PER -->|"3 · UNSHIELD<br/>withdraw to base layer"| B["Wallet B<br/>(fresh keypair)"]
    B -->|"4 · BRIDGE<br/>CCTP V2 + cctp-forward hook"| HC["HyperCore account<br/>(Hyperliquid)"]
```

| Leg | Name         | What happens                                                                              | Public on-chain?                                                  |
| --: | ------------ | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
|   1 | **Shield**   | Wallet A deposits USDC into the Private Ephemeral Rollup (PER)                            | Yes — amount and A are visible                                    |
|   2 | **Hop**      | A's private balance moves to B's private balance inside the enclave                       | **No** — executes in TDX, only a state commitment lands on Solana |
|   3 | **Unshield** | Wallet B withdraws USDC to its own Solana token account                                   | Yes — amount and B are visible                                    |
|   4 | **Bridge**   | Wallet B burns USDC via CCTP V2 with a `cctp-forward` hook, crediting a HyperCore account | Yes — B → Hyperliquid is visible                                  |

The chain of custody is public at each end and **broken in the middle**. An observer
sees "A put 500 USDC into a shared pool" and "B took 500 USDC out of a shared pool",
with no on-chain edge connecting the two. The strength of that break is entirely a
function of the pool's anonymity set and of a handful of side channels we take
seriously — read [the privacy model](docs/02-privacy-model.md) before claiming anything
stronger than that.

## Why this is non-trivial

Three things make this harder than "bridge twice":

**1. Fresh wallets have no gas.** Wallet B is a brand-new keypair with zero SOL. If
wallet A funds it, we have just re-created the public link we spent the whole flow
breaking. See [ADR-0004](docs/adr/0004-fresh-recipient-wallet-strategy.md) for how we
close this — it is the single most important design decision in the project.

**2. CCTP transfers to a non-existent HyperCore account fail silently.** Circle's
forwarding service refuses, or worse accepts and strands, deposits aimed at an
address Hyperliquid has never seen. There is no revert to catch. We treat this as a
first-class safety requirement: `preflight` **must** pass before any burn. SilentRail
refuses to send USDC into a hole.

**3. Testnet is not a faithful rehearsal.** On testnet, Circle's quote endpoint
rejects recipients that do not already exist on Hyperliquid **mainnet**. A genuinely
fresh address cannot be demonstrated on testnet at all. We plan for this explicitly
with two demo paths — see [the demo runbook](docs/04-demo-runbook.md).

## Repository layout

```
silentrail/
├── apps/
│   ├── cli/              # Driver for the demo and the spikes — the primary entry point
│   └── web/              # Demo UI (Day 2 — see apps/web/README.md)
├── packages/
│   ├── config/           # Verified addresses, domains, clusters, env parsing
│   ├── magicblock/       # Typed client for the Private Payments API
│   ├── cctp/             # Hook-data encoding, fee quotes, depositForBurnWithHook
│   ├── hyperliquid/      # Info API client — account existence preflight
│   └── core/             # Flow orchestration: shield → hop → unshield → bridge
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
- 🚧 End-to-end flow orchestration
- ⬜ Demo UI
- ❓ Three open questions that require network experiments to settle — see [docs/03-open-questions.md](docs/03-open-questions.md)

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

| Dependency                           | Role                                   | Trust assumption                                         |
| ------------------------------------ | -------------------------------------- | -------------------------------------------------------- |
| MagicBlock Private Ephemeral Rollups | Confidential execution of the hop      | Intel TDX attestation; MagicBlock operates the validator |
| Circle CCTP V2                       | Native USDC burn/mint across domains   | Circle's attestation service and forwarding relayer      |
| Hyperliquid HyperCore                | Destination account and balance credit | Hyperliquid protocol                                     |
| Solana                               | Settlement layer for legs 1, 3, 4      | —                                                        |

Every claim we make about these is sourced in
[docs/06-external-references.md](docs/06-external-references.md), with the exact page
it came from and our confidence level. If a number in this repo has no source there,
treat it as a guess.

## License

MIT — see [LICENSE](LICENSE).
