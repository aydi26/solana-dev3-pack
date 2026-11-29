# CONTEXT.md

Engineering context for anyone working in this repository. Read it completely before
touching code. It exists so that a new contributor is productive in one read instead of
ten greps.

## What this project is

**Lethe** — private USDC deposits from Solana to Hyperliquid.

A user funds a Hyperliquid (HyperCore) account without creating a public on-chain link
between their funding wallet and their trading address. The mechanism is a confidential
hop inside a MagicBlock Private Ephemeral Rollup (Intel TDX enclave) between two
Solana wallets, followed by a Circle CCTP V2 bridge with a `cctp-forward` hook.

Built for the **Dev3pack Global Hackathon** (Solana University Hackathon), main event
**27–29 November 2026**. Target track: _Best App Overall on Solana_.

## The premise — read this before anything else

**The user is funding their own Hyperliquid account.** A trader wants the account they
already trade from to stop being publicly attached to their funding wallet.

So the destination **always exists**, is already activated, and pays no new-account fee.
Earlier versions of these docs treated "the destination might not exist" as a central
problem. It is not the product. PREFLIGHT is now a typo catcher, not a blocker.

What is genuinely new in the pipeline is the **relay** account, and that is the one
Circle will refuse until it exists on mainnet. The constraint bites in the opposite
direction from what you would expect.

## The seven steps — learn this vocabulary

Every doc, commit, branch, and function name uses these words. Use them too. They mirror
the pipeline this project's design derives from; see
`docs/adr/0008-adopt-the-orchestrated-seven-step-pipeline.md`.

|   # | Step             | Who acts               | Implementation                                                                   | Owner                  |
| --: | ---------------- | ---------------------- | -------------------------------------------------------------------------------- | ---------------------- |
|   1 | **DEPOSIT**      | user                   | `POST /v1/spl/deposit`, `private: true`, cluster `*-private`                     | `packages/magicblock`  |
|   2 | **INTENT**       | user then orchestrator | `{ destination, amount }` over TLS; orchestrator returns the fresh wallet pubkey | `apps/orchestrator`    |
|   3 | **REDISTRIBUTE** | user                   | `POST /v1/spl/transfer`, `visibility: "private"`, ephemeral to ephemeral         | `packages/magicblock`  |
|   4 | **UNSHIELD**     | orchestrator           | `POST /v1/spl/withdraw` signed by the fresh wallet                               | `packages/magicblock`  |
|   5 | **BRIDGE**       | orchestrator           | `depositForBurnWithHook` to domain 19, hook names the **relay**                  | `packages/cctp`        |
|   6 | **POLL**         | orchestrator           | `waitForCredit` on the relay HyperCore account                                   | `packages/hyperliquid` |
|   7 | **FORWARD**      | orchestrator           | `usdSend` relay to the user destination                                          | `packages/hyperliquid` |

Plus the gate that precedes the burn:

| **PREFLIGHT** | Verify the HyperCore recipient exists | `packages/hyperliquid` |

**On the CCTP route the user signs exactly two transactions — steps 1 and 3 — in exactly
one wallet approval.** (The devnet filler route of
[ADR-0011](docs/adr/0011-filler-settlement-route-for-devnet.md) folds 1 and 3 into a
single MagicBlock private `base → base` transfer, so the user signs one; the paragraphs
below are about CCTP.) The orchestrator builds both, the browser signs them with
`signAllTransactions`, and they are submitted in order. Everything after is the
orchestrator's. If you find yourself adding a third approval, you have drifted back to the
old four-leg design; stop and re-read ADR-0008.

**On the CCTP route, four on-chain transactions is the floor and it is not negotiable.** Steps 1 and 3 stay
two separate Solana transactions: merging them puts the A→F edge in one transaction, and
that edge is the entire product. Steps 4 and 5 stay separate too: the withdraw is built
and fee-paid by MagicBlock's gasless relay, so appending our burn would spend their fee
budget and take the burn's fee payer out of our control — voiding what the
`mustNotPayFees` guard in `apps/orchestrator/src/solana.ts` exists to protect. Both
refusals are recorded in
`docs/adr/0010-four-on-chain-transactions-is-the-floor.md`. Read it before proposing any
reduction.

**UNSHIELD has no counterpart in the original design.** It exists because a confidential
rollup balance must reach the base layer before CCTP can burn it. A platform tax, not a
design choice.

## Non-negotiable rules

1. **Never name any prior art or predecessor project in this repository.** Not in code,
   comments, commit messages, docs, branch names, or PR descriptions. This project
   stands on its own. If you are tempted to write "based on X" — don't.

2. **`preflight` gates every burn.** CCTP deposits to a HyperCore address that does not
   exist fail _silently_ — no revert, no error, funds gone. Any code path that reaches
   `depositForBurnWithHook` must have passed a successful account-existence check first.
   There is no "skip for speed" flag. If you add one, you have introduced a
   fund-loss bug.

3. **`mintRecipient` and `destinationCaller` are both the `CctpForwarder` address on
   HyperEVM — never the user's address.** Circle's docs carry an explicit warning:
   incorrect values result in permanently stuck funds. The user's HyperCore address
   goes inside `hookData`, nowhere else.

4. **Never let wallet A pay for wallet B.** Not SOL for gas, not rent, not an ATA
   creation. A single funding transaction from A to B destroys the entire privacy
   property of the product. See `docs/adr/0004-fresh-recipient-wallet-strategy.md`.

5. **Sourced numbers only.** Fees, addresses, domain IDs, and limits live in
   `packages/config` with a source comment. If you need a constant that is not there,
   find the authoritative page, add it to `docs/06-external-references.md`, then add the
   constant. Do not inline a magic number.

6. **Mark unverified claims as unverified.** `docs/03-open-questions.md` tracks what we
   do not know. Four items there require network experiments. Do not downgrade a ❓ to a
   ✅ on the basis of documentation alone — only a successful run of the matching spike
   does that, and the spike output goes in the doc.

7. **A per-flow privacy property is not a ledger property.** Every privacy claim in this
   repo is about the transactions a flow creates. An observer reads **account histories**,
   so anything else that moves USDC between two accounts in a flow — a refund, a sweep, a
   faucet top-up, recycling test funds — writes the edge the flow was careful not to
   write, and is indistinguishable from it. Before claiming what is on chain, **sweep the
   accounts**; before writing an operational convenience that touches two accounts in a
   flow, check it against this rule. This is not hypothetical: it happened, on 2026-11-28,
   and it is recorded as [privacy model §3.6](docs/02-privacy-model.md). Keep the scope in
   the sentence — "no transaction **in the flow** names both" — or verify the stronger one.

8. **Name the route.** There are two settlement routes and they are not equally real. The
   **filler** route (`LETHE_SETTLEMENT=filler`, devnet) has completed flows end to end; the
   **CCTP** route has never completed one. "It works end to end" is true of the first and
   false of the second, so an unqualified version is an overclaim.

## Architecture in one paragraph

TypeScript pnpm monorepo. `packages/config` holds verified constants and env parsing and
depends on nothing. `packages/magicblock`, `packages/cctp`, and `packages/hyperliquid`
are thin, independently testable clients over one external system each, and depend only
on `config`. `packages/core` owns the shared vocabulary — typed errors, funds locations,
guardrails — and an earlier local `runFlow` that still sequences PREFLIGHT and steps 1,
3, 4 and 5 for the CLI. **`apps/orchestrator` is where the pipeline actually lives**: it
builds steps 1 and 3 for the browser, drives 4–7 in `src/engine.ts`, and persists every
flow before acting. `apps/cli` is the diagnostic entry point (`doctor`, `preflight`,
`quote`, `plan`); `apps/web` is the judge-facing UI and the one place a complete flow
starts. Dependencies point inward only — a client package must never import `core`.

## Where to look first

| Question                         | File                             |
| -------------------------------- | -------------------------------- |
| What are we building and why     | `README.md`                      |
| How the legs fit together        | `docs/01-architecture.md`        |
| What privacy we actually provide | `docs/02-privacy-model.md`       |
| What we don't know yet           | `docs/03-open-questions.md`      |
| How to run the demo              | `docs/04-demo-runbook.md`        |
| Unfamiliar term                  | `docs/05-glossary.md`            |
| Where a number came from         | `docs/06-external-references.md` |
| What to build when               | `docs/07-roadmap.md`             |
| What must be funded, and by when | `docs/09-funding.md`             |
| Why a decision was made          | `docs/adr/`                      |
| Git workflow                     | `CONTRIBUTING.md`                |

## Known traps

Things that have already cost us time or would have. Check this list before debugging.

- **Devnet USDC is not mainnet USDC.** Devnet mint is
  `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`. The MagicBlock API defaults to the
  _mainnet_ mint if you omit `mint`, even when `cluster` is `devnet`. Always pass `mint`
  explicitly.
- **`cluster` must be `devnet-private` / `mainnet-private`, not `devnet` / `mainnet`,
  for anything confidential.** The plain clusters run on a public ER — same API, no
  privacy. This is a silent downgrade, not an error.
- **Private-balance reads need a bearer token, and nothing else does.**
  `GET /v1/spl/private-balance` requires the challenge → sign → login handshake; a 401
  there means you skipped it, not that the balance is zero. **`POST /v1/spl/login`
  answered 422 against the live API on 2026-11-27** (OQ-1), which is why the pipeline no
  longer reads a private balance anywhere on the money path: the pre-burn gate in
  `engine.ts` reads the fresh wallet's **base-layer** token account instead. Do not put
  an authenticated call back on the path to a transfer. What the 422 still blocks is
  showing a user their rollup balance, and the anonymity-set number.
- **Testnet HyperCore recipients must already exist on Hyperliquid _mainnet_.** Circle's
  sandbox quote endpoint rejects addresses it cannot find on mainnet, and caps testnet
  transfers at 1000 USDC. A fresh address therefore cannot be demoed on testnet. This is
  the core reason the runbook has two paths.
- **New HyperCore accounts pay a one-time 1 USDC activation fee**, charged by Hyperliquid,
  not Circle. Budget for it; a 1.00 USDC deposit to a fresh account nets zero.
- **Hook data is a fixed-layout hex string, not ABI encoding.** Do not reach for
  `encodeAbiParameters`. The layout is byte-positional and documented in
  `packages/cctp/src/hook-data.ts`. Tests assert exact offsets.
- **`hyperCoreDestinationDex` defaults to `0` = perps balance.** Spot is `4294967295`.
  Depositing to the wrong one is recoverable but confusing in a live demo.
- **Wallet B needs a fee payer for the bridge transaction.** Solana lets a different
  account pay, which is the whole trick — see ADR-0004. Note the distinction: the sponsor
  is the **fee payer on B's transaction**, it does not _send SOL to_ B. Sending SOL works
  but costs an extra public transaction and leaves dust.
- **Which address lands in `hookData` depends on which path you ran.** The orchestrator
  passes `record.relay` and preflights the relay, so the destination stays off Solana
  there. `packages/core`'s `runFlow` and `apps/cli/src/commands/plan.ts` still pass the
  **user's** destination, so anything you demo from the CLI publishes it. And no burn has
  landed on either path, so neither value has ever been observed on chain — do not
  describe the destination as private yet. `docs/02-privacy-model.md` §7 holds the exact
  wording that is allowed.
- **Minimum transfer is 5 USDC** (`MIN_FLOW_AMOUNT`). The four-leg fee stack floors out
  near 1.84 USDC, so smaller transfers "work" and deliver crumbs, which reads as a bug.

## Conventions

- **Language**: all code, comments, docs, commits, and PRs in **English**.
- **Commits**: Conventional Commits, scoped by package — `feat(cctp): …`, `fix(core): …`,
  `docs(adr): …`, `chore(ci): …`, `spike(hyperliquid): …`.
- **Branches**: `<type>/<scope>-<short-slug>` — `feat/cctp-hook-data`,
  `spike/magicblock-devnet-roundtrip`.
- **No pushes to `main`.** Ever. PR + one approval + green CI.
- **Money is always an integer in base units** (`bigint` or `number` of micro-USDC).
  Never a float. Convert for display only, at the edge, in the CLI or UI.
- **Errors are typed.** Throw `LetheError` subclasses from `packages/core`, never
  bare strings. A caught error must say which leg failed.
- **Tests**: `vitest`. Pure logic (encoding, parsing, fee math) is unit-tested and must
  stay offline. Network calls live in `spikes/` and are never part of CI.

## How to make a change

1. Read the relevant doc section and the package README.
2. Branch from an up-to-date `main`.
3. Small commits, conventional messages.
4. `pnpm verify` locally before pushing — typecheck, lint, `format:check` and
   tests, in the same order CI runs them. Running the four by hand and omitting
   `format:check` is how a branch arrives red.
5. Open a PR using the template; fill in the privacy-impact box honestly.
6. If the change alters a trust assumption, the privacy model, or a verified constant,
   update the matching doc **in the same PR**. Docs drifting from code is the failure
   mode this repo is structured to prevent.

## What not to do

- Do not add a dependency without saying why in the PR description. Bundle size and
  audit surface both matter; this handles other people's money.
- Do not refactor across package boundaries in a PR that also changes behaviour.
- Do not commit a `.env`, a keypair, a seed phrase, or a bearer token. `.gitignore`
  covers the obvious paths, but it is not a safety net you should be testing.
- Do not write speculative abstraction. This is a three-day build. One concrete
  implementation beats an extensible one.
- Do not claim the flow works end-to-end until a spike says it does.
