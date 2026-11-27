# @lethe/cli

**The diagnostic entry point.** `doctor`, `preflight`, `quote` and `plan` are the fastest
way to check the four external systems and to see exactly what would go on chain.

**It is no longer the demo path.** A complete flow runs through
[`apps/orchestrator`](../orchestrator/README.md) and
[`apps/web`](../web/README.md): the browser signs steps 1 and 3 in one popup and the
orchestrator drives 4–7. `run` here uses the earlier local sequencing in `packages/core`,
whose bridge submission is still a stub, so **`run` cannot complete a flow** — see
[Not implemented](#not-implemented).

Dependency-free argument parsing on purpose — one fewer install to go wrong at 3 a.m.,
and the surface is too small for a framework to earn its keep.

## Commands, in the order you should run them

```bash
pnpm cli doctor                                       # 1. can we reach everything?
pnpm cli preflight --recipient 0x...                  # 2. can the recipient receive?
pnpm cli quote --amount 10                            # 3. what will it cost?
pnpm cli plan --recipient 0x... --amount 10           # 4. dry run, signs nothing
pnpm cli run --recipient 0x... --amount 10            # 5. moves money, stops at step 5
```

Every command takes `--network devnet|mainnet` (overrides `.env`, so you can switch
without editing a file mid-presentation) and `--json`. **`devnet` is the default and the
only supported target** — mainnet additionally needs `LETHE_ALLOW_MAINNET=true` and is
gated on **OQ-6**. See [the runbook](../../docs/04-demo-runbook.md).

The CLI sequences the Solana half — PREFLIGHT and steps 1, 3, 4, 5 — through
`packages/core`'s `runFlow`. Steps 2, 6 and 7 belong to the orchestrator, which now
exists but is not called from here, and `runFlow`'s own bridge submission is a stub. So
**`run` cannot complete a flow**, and that gap is now deliberate rather than pending: the
orchestrator path supersedes it.

One consequence worth knowing before a demo: `plan` and `run` pass the **user's own
destination** as `hyperCoreRecipient`, so anything shown from here puts that address in
`hookData`. The orchestrator passes the relay instead — see
[privacy model §1](../../docs/02-privacy-model.md).

### `doctor`

Checks all four external systems plus your wallets:

- Solana RPC reachable and reporting a version
- The network's USDC mint exists on chain
- Both CCTP V2 programs are deployed
- Wallet A loads and holds SOL
- A fee strategy is configured — gasless or a sponsor (never the user funding the fresh
  wallet)
- MagicBlock Private Payments responds **and the cluster is the private one**
- Circle Iris returns a fee quote
- Hyperliquid info API responds

Never throws; reports everything, then exits non-zero if anything failed. **Run this
first, always.** Finding out which of four systems is down takes ten seconds here and
twenty minutes mid-demo.

### `preflight`

The safety check, standalone. Free, needs no funds, and the only thing standing between
a wrong address and permanently burned USDC. A typo catcher rather than a product
blocker — the destination is an account the user already trades from — and a typo is
exactly the input that triggers the unrecoverable silent failure.

Tells you whether the account exists, whether it is sanctioned, and whether it still
owes Hyperliquid's one-time 1 USDC activation fee.

On devnet it reports that it checked **mainnet** — correct, not a bug. See
[`@lethe/hyperliquid`](../../packages/hyperliquid/README.md).

### `quote`

Live Circle fee breakdown. Also the fastest way to compare Circle's actual response
shape against what `@lethe/cctp` expects — `--json` prints `raw`. That check retired OQ-4; re-run it before a demo because fees are dynamic.

### `plan`

Full dry run: preflight, quote, bridge plan, and the decoded hook data. Signs nothing.

**Run this before every demo, and paste its output into any PR that touches
`@lethe/cctp`.** It shows exactly what would go on chain, including the assertion
that `mintRecipient` is the forwarder and not the user.

### `run`

The only command that moves money.

- Prints a summary and asks for confirmation. `--yes` skips the prompt.
- Non-interactive stdin answers **no**, never yes — a default-yes would eventually burn
  real USDC unattended.
- Reports every step live.
- On failure, prints **where the funds are** and the fresh wallet's keypair path.

Generated fresh-wallet keypairs are written to `.lethe/wallets/` (gitignored). **If a
run fails after REDISTRIBUTE, that file is the only way to reach the funds.** Do not
delete it.

That backup exists because the CLI runs the flow locally, without an enclave. In the
deployed design the orchestrator derives the fresh keypair from
`(measurement, flowId)`, so there is nothing to persist and nothing to lose — see
[ADR-0009](../../docs/adr/0009-run-the-orchestrator-in-a-tee.md).

## Reading a failure

```
Failed
──────
  ✗ UNSHIELD failed: insufficient private balance

  funds are at           fresh-private
  amount                 5.000000 USDC
  wallet B keypair       .lethe/wallets/wallet-b-7Kq2mN4x.json

  ! KEEP THAT KEYPAIR FILE. It is the only way to reach the funds.

  → Funds are safe in wallet B's private balance. Keep the wallet B keypair and retry.
```

`funds are at` is the field that matters. The six locations, and who can recover from
each, are documented in [`@lethe/core`](../../packages/core/README.md) — note that only
`wallet-a` and `pool` are recoverable by the user alone.

The `wallet B` labels above are what the code still prints; the pipeline calls it the
**fresh wallet**.

## Not implemented

- **`run` fails at step 5**, and not for the reason it used to.
  `buildDepositForBurnWithHookInstruction` in `@lethe/cctp` exists and simulates clean on
  devnet; what is missing is `submitBridge` in `packages/core/src/flow.ts`, which still
  throws "Bridge submission is not implemented yet." The equivalent code **does** exist in
  `apps/orchestrator/src/engine.ts`. The failure is clean either way: funds sit in the
  fresh wallet on Solana, nothing burned.
- Steps 2, 6 and 7 are not driven from here at all. They are the orchestrator's, and this
  app does not talk to it — so **no `run` can reach a HyperCore account.** Use the
  orchestrator and the web app for a full flow.
- `rescue` — a command to withdraw a stranded private balance back to its owner. Needed
  before any mainnet run. Tracked in [the roadmap](../../docs/07-roadmap.md).
- `sendTo: "ephemeral"` routing. Everything currently goes to the base RPC, which is
  right for deposits and withdrawals but not for in-rollup transfers. Blocked on
  spike 01 (**OQ-1**).
