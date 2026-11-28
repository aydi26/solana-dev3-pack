# @lethe/core

The shared vocabulary of the pipeline — typed errors that name a step, the
`FundsLocation` union, the guardrails, the fresh-wallet rule — plus `runFlow`, an
**earlier local sequencing** of the Solana half that the CLI still uses.

**Where the pipeline actually runs is [`apps/orchestrator`](../../apps/orchestrator/README.md).**
It imports this package's errors and locations, and sequences the steps itself in
`src/engine.ts`, because it also owns steps 2, 6 and 7 and the durable flow store.
`runFlow` here stops at the bridge submission — see
[What is not implemented](#what-is-not-implemented) — so read this README for the rules and
the error contract, not as a description of the live path.

## What this package covers

The pipeline is seven steps
([ADR-0008](../../docs/adr/0008-adopt-the-orchestrated-seven-step-pipeline.md)). `runFlow`
drives the Solana half:

```
PREFLIGHT → 1 DEPOSIT → 3 REDISTRIBUTE → 4 UNSHIELD → 5 BRIDGE
```

| Step           | What                                                      | Who signs                        | Public? | Here?                                               |
| -------------- | --------------------------------------------------------- | -------------------------------- | ------- | --------------------------------------------------- |
| PREFLIGHT      | Confirm the HyperCore recipient exists                    | nobody                           | —       | ✅                                                  |
| 1 DEPOSIT      | The user deposits USDC into the private rollup            | wallet A                         | yes     | ✅                                                  |
| 2 INTENT       | The user sends the encrypted destination                  | nobody                           | **no**  | ⬜ `apps/orchestrator`                              |
| 3 REDISTRIBUTE | Pool balance → the fresh wallet's balance, inside the TEE | wallet A                         | **no**  | ✅                                                  |
| 4 UNSHIELD     | The fresh wallet withdraws to the Solana base layer       | fresh wallet                     | yes     | ✅                                                  |
| 5 BRIDGE       | CCTP burn with the `cctp-forward` hook, naming the relay  | fresh wallet (sponsor pays fees) | yes     | 🚧 plan only — `submitBridge` is a stub             |
| 6 POLL         | Wait for HyperCore to credit the relay                    | nobody                           | —       | ⬜ `@lethe/hyperliquid`                             |
| 7 FORWARD      | `usdSend` from the relay to the user's account            | relay key                        | HC-only | ⬜ `@lethe/hyperliquid`, driven by the orchestrator |

Steps 2, 6 and 7 belong to [`apps/orchestrator`](../../apps/orchestrator/README.md), which
now drives 4–7 for real. **`runFlow` here does not**, and will not be extended to: the
orchestrator path supersedes it.

One consequence worth stating plainly: `runFlow` passes the **user's own** destination to
`buildBridgePlan`, not a relay, because it has no relay pool. So anything planned or run
through this package (and therefore through `apps/cli`) encodes the destination in
`hookData` in a public Solana transaction, exactly as in the four-leg flow. The
orchestrator passes `record.relay` instead. Neither has landed a burn, so nothing here may
describe the destination as hidden — [privacy model §7](../../docs/02-privacy-model.md).

`Leg` and `LegError` remain as deprecated aliases of `Step` and `StepError` so older call
sites keep compiling. Do not use them in new code.

## Why PREFLIGHT runs first

It is cheap, needs no funds, and is the only check that prevents an unrecoverable
loss. Running it before anything moves means a bad recipient costs the user **nothing**
instead of everything.

Under ADR-0008's premise the destination is an account the user already trades from, so
PREFLIGHT is a typo catcher rather than a product blocker — and a typo is exactly the
input that triggers the silent, unrecoverable failure. The gate stays.

The bridge **plan** is also built up front, right after preflight — before any funds
move. That is deliberate. Discovering at step 5 that the amount is too small to deliver
anything after fees, with USDC already parked in the fresh wallet, is a bad afternoon. The
plan surfaces fees, the 1 USDC activation fee, and the testnet cap while retreating is
still free.

## Failures name where the money is

Every step failure throws a `PartialFlowError` carrying a `where.location`:

| Location           | What it means                                                                          | Who can recover it                                              |
| ------------------ | -------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `wallet-a`         | Nothing moved                                                                          | **The user** — retry freely                                     |
| `pool`             | In the user's own private rollup balance                                               | **The user** — withdraw, or retry step 3                        |
| `fresh-private`    | In the fresh wallet's private balance                                                  | The orchestrator — it holds the key                             |
| `fresh-wallet`     | In the fresh wallet on Solana                                                          | The orchestrator — nothing burned                               |
| `in-flight-cctp`   | Burned, awaiting Circle's attestation                                                  | Nobody yet — pending, not lost                                  |
| `relay`            | Credited to the relay, awaiting step 7                                                 | The orchestrator — re-drive the `usdSend`                       |
| `magicblock-vault` | Filler route: in MagicBlock's vault, or still in wallet A if the transfer never landed | MagicBlock delivers it; `POST /v1/flows/:id/resume` waits again |
| `filler-solana`    | Filler route: paid to the filler on Solana, fill owed on HyperCore                     | The filler — top it up, then `resume`                           |

`PartialFlowError.userCanRecover` is true for exactly the first two. **That is the custody
trade-off ADR-0008 accepted**, and the reason **OQ-6** — the escape hatch when the
orchestrator dies mid-flow — blocks any mainnet run.

This is not decoration. During a live demo, "it failed" is useless; "your USDC is in the
fresh wallet's private balance, the orchestrator holds the key, here is the flow id" is
the difference between a recoverable hiccup and losing the money.

`where.flowId` is what resumes a flow. Because the orchestrator derives the fresh keypair
at `lethe/orchestrator/fresh-wallet/<flowId>`, a restart re-derives the identical key —
so the flow id, not a secret on disk, is the thing that must survive
([ADR-0009](../../docs/adr/0009-run-the-orchestrator-in-a-tee.md)).
`where.freshWalletBackupPath` is the local-development equivalent, for flows run without
an enclave.

## The rule `wallet.ts` enforces

**The user's wallet must never fund the fresh wallet.**

One SOL transfer from A to the fresh wallet is a permanent, public edge linking the
funding wallet to the trading wallet — exactly what the product exists to prevent. No
amount of confidential execution upstream survives it.

ADR-0008 made this easier rather than harder: the orchestrator owns the fresh wallet, so
paying its fees is just the orchestrator paying for its own transaction. The fresh wallet
is still generated with zero SOL and stays that way:

- Steps 1, 3 and 4 use MagicBlock's **gasless** relay (sponsor pays, 0.2 USDC fee).
- Step 5 uses a **dedicated sponsor fee payer** — Solana lets a different account pay
  for a transaction, which is the whole trick.

`checkGuardrails` refuses to start if neither is configured.
`assertWalletBUnfunded` catches a manual `solana transfer` run by a tired human.

The sponsor wallet is publicly linked to _every_ fresh wallet it sponsors — which is
fine, and is the point: being linked to all of them reveals nothing about which depositor
corresponds to which fresh wallet. **The sponsor must never be funded from wallet A
either**; `A → sponsor → fresh` is just a slower `A → fresh`. See
[ADR-0004](../../docs/adr/0004-fresh-recipient-wallet-strategy.md).

## Guardrails

`checkGuardrails(config, amount)` runs before anything moves:

1. Amount is positive.
2. Amount is within `LETHE_MAX_AMOUNT_USDC` — stops a misplaced decimal from
   draining the demo wallet.
3. Mainnet requires `LETHE_ALLOW_MAINNET=true`.
4. Either gasless mode or a sponsor fee payer is configured.
5. Gasless mode's 0.5 USDC minimum is respected.
6. Amount is at least `MIN_FLOW_AMOUNT` (5 USDC) — the fee stack floors out near
   1.84 USDC, so smaller transfers deliver crumbs and read as a bug.

All six are unit-tested. Adding a guardrail without a test is an incomplete PR.

## Progress events

`runFlow` reports every step through `onProgress`, so the CLI and the web UI render the
same thing from the same source:

```ts
await runFlow({
  config,
  amount: usdcToBaseUnits("5"),
  walletA,
  submit,
  onProgress: ({ step, status, message, signature }) => {
    console.log(`[${step}] ${status}: ${message}`, signature ?? "");
  },
});
```

`step` is one of the seven step names plus `preflight`; `status` is
`started | succeeded | failed | skipped`. `detail` may carry anything a UI needs. It
**never** contains a private key — if you add a field, check that.

## `submit` is injected

`runFlow` does not construct an RPC connection. The caller supplies:

```ts
submit: (tx: BuiltTransaction, signers: Keypair[]) => Promise<string>;
```

So the CLI, the web app, and the spikes each bring their own submission path, and tests
bring a fake. `tx.sendTo` tells you whether to submit to the Solana base layer or the
rollup RPC — getting it wrong sends the transaction nowhere (**OQ-1**).

## What is not implemented

**`submitBridge` in `src/flow.ts` throws** — "Bridge submission is not implemented yet." —
and that is the only missing piece in `runFlow`. The reason has changed:
`buildDepositForBurnWithHookInstruction` in [`@lethe/cctp`](../cctp/README.md) **exists**
and simulates clean on devnet, so this is no longer blocked on **OQ-2**. What is missing is
the local transaction assembly: sponsor as fee payer, fresh wallet as burn authority, plus
the throwaway `messageSentEventData` signer.

That assembly **does** exist, in `FlowEngine.submitBridge` in
[`apps/orchestrator/src/engine.ts`](../../apps/orchestrator/src/engine.ts). Before porting
it back here, ask whether the CLI should drive a flow at all: the orchestrator holds the
relay pool, the flow store and the keys, and a second implementation of an irreversible
burn is a second thing to get wrong.

Steps 2, 6 and 7 are not here at all, by design — they are the orchestrator's.

## Dependency direction

```
core → cctp, magicblock, hyperliquid → config
```

Inward only. **A client package must never import `core`.** If you feel the urge, the
logic belongs in `core` instead.
