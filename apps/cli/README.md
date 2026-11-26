# @silentrail/cli

The primary entry point. Drives the demo, the debugging, and the spikes.

Dependency-free argument parsing on purpose — one fewer install to go wrong at 3 a.m.,
and the surface is too small for a framework to earn its keep.

## Commands, in the order you should run them

```bash
pnpm cli doctor                                       # 1. can we reach everything?
pnpm cli preflight --recipient 0x...                  # 2. can the recipient receive?
pnpm cli quote --amount 10                            # 3. what will it cost?
pnpm cli plan --recipient 0x... --amount 10           # 4. dry run, signs nothing
pnpm cli run --recipient 0x... --amount 10            # 5. the only one that moves money
```

Every command takes `--network devnet|mainnet` (overrides `.env`, so you can switch
without editing a file mid-presentation) and `--json`.

### `doctor`

Checks all four external systems plus your wallets:

- Solana RPC reachable and reporting a version
- The network's USDC mint exists on chain
- Both CCTP V2 programs are deployed
- Wallet A loads and holds SOL
- A fee strategy is configured — gasless or a sponsor (never wallet A funding B)
- MagicBlock Private Payments responds **and the cluster is the private one**
- Circle Iris returns a fee quote
- Hyperliquid info API responds

Never throws; reports everything, then exits non-zero if anything failed. **Run this
first, always.** Finding out which of four systems is down takes ten seconds here and
twenty minutes mid-demo.

### `preflight`

The safety check, standalone. Free, needs no funds, and the only thing standing between
a wrong address and permanently burned USDC.

Tells you whether the account exists, whether it is sanctioned, and whether it still
owes Hyperliquid's one-time 1 USDC activation fee.

On devnet it reports that it checked **mainnet** — correct, not a bug. See
[`@silentrail/hyperliquid`](../../packages/hyperliquid/README.md).

### `quote`

Live Circle fee breakdown. Also the fastest way to compare Circle's actual response
shape against what `@silentrail/cctp` expects — `--json` prints `raw`. That check retired OQ-4; re-run it before a demo because fees are dynamic.

### `plan`

Full dry run: preflight, quote, bridge plan, and the decoded hook data. Signs nothing.

**Run this before every demo, and paste its output into any PR that touches
`@silentrail/cctp`.** It shows exactly what would go on chain, including the assertion
that `mintRecipient` is the forwarder and not the user.

### `run`

The only command that moves money.

- Prints a summary and asks for confirmation. `--yes` skips the prompt.
- Non-interactive stdin answers **no**, never yes — a default-yes would eventually burn
  real USDC unattended.
- Reports every leg live.
- On failure, prints **where the funds are** and the wallet B keypair path.

Generated wallet B keypairs are written to `.silentrail/wallets/` (gitignored). **If a
run fails after the HOP, that file is the only way to reach the funds.** Do not delete
it.

## Reading a failure

```
Failed
──────
  ✗ UNSHIELD failed: insufficient private balance

  funds are at           b-private
  amount                 5.000000 USDC
  wallet B keypair       .silentrail/wallets/wallet-b-7Kq2mN4x.json

  ! KEEP THAT KEYPAIR FILE. It is the only way to reach the funds.

  → Funds are safe in wallet B's private balance. Keep the wallet B keypair and retry.
```

`funds are at` is the field that matters. The mapping is documented in
[`@silentrail/core`](../../packages/core/README.md).

## Not implemented

- `run` fails at the BRIDGE leg — see **OQ-2**. Everything up to it is wired, and the
  failure is clean: funds sit in wallet B on Solana, nothing burned.
- `rescue` — a command to withdraw a stranded private balance back to its owner. Needed
  before any mainnet run. Tracked in [the roadmap](../../docs/07-roadmap.md).
- `sendTo: "ephemeral"` routing. Everything currently goes to the base RPC, which is
  right for deposits and withdrawals but not for in-rollup transfers. Blocked on
  spike 01.
