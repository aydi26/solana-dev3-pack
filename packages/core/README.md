# @silentrail/core

Flow orchestration. The client packages each know how to talk to one external system;
this package knows **the order and the rules**.

## The flow

```
PREFLIGHT → SHIELD → HOP → UNSHIELD → BRIDGE
```

| Step      | What                                                          | Who signs                    | Public? |
| --------- | ------------------------------------------------------------- | ---------------------------- | ------- |
| PREFLIGHT | Confirm the HyperCore recipient exists                        | nobody                       | —       |
| SHIELD    | A deposits USDC into the private rollup                       | wallet A                     | yes     |
| HOP       | A's private balance → B's private balance, inside the enclave | wallet A                     | **no**  |
| UNSHIELD  | B withdraws to its own Solana token account                   | wallet B                     | yes     |
| BRIDGE    | B burns via CCTP with the `cctp-forward` hook                 | wallet B (sponsor pays fees) | yes     |

## Why PREFLIGHT runs first

It is cheap, needs no funds, and is the only check that prevents an unrecoverable
loss. Running it before anything moves means a bad recipient costs the user **nothing**
instead of everything.

The bridge **plan** is also built up front, right after preflight — before any funds
move. That is deliberate. Discovering at leg 4 that the amount is too small to deliver
anything after fees, with USDC already parked in wallet B, is a bad afternoon. The plan
surfaces fees, the 1 USDC activation fee, and the testnet cap while retreating is still
free.

## Failures name where the money is

Every leg failure throws a `PartialFlowError` carrying a `where.location`:

| Location         | What it means                 | Is the money safe?                             |
| ---------------- | ----------------------------- | ---------------------------------------------- |
| `wallet-a`       | Nothing moved                 | Yes — retry freely                             |
| `a-private`      | In A's private rollup balance | Yes — withdraw back to A, or retry the hop     |
| `b-private`      | In B's private rollup balance | Yes — **keep the wallet B keypair** and retry  |
| `wallet-b`       | In B on Solana                | Yes — fully under your control, nothing burned |
| `in-flight-cctp` | Burned, awaiting attestation  | Pending, not lost                              |

This is not decoration. During a live demo, "it failed" is useless; "your USDC is in
wallet B's private balance, here is the keypair path, run `cli rescue`" is the
difference between a recoverable hiccup and losing the money.

`PartialFlowError.where.walletBBackupPath` is the single most important field in this
package. A flow that dies after the HOP leaves funds in a private balance whose key
existed only in memory — unrecoverable for a silly reason — unless we persisted it.

## The rule `wallet.ts` enforces

**Wallet A must never fund wallet B.**

One SOL transfer from A to B is a permanent, public edge linking the funding wallet to
the trading wallet — exactly what the product exists to prevent. No amount of
confidential execution upstream survives it.

Wallet B is therefore generated with zero SOL and stays that way:

- Legs 1–3 use MagicBlock's **gasless** relay (sponsor pays, 0.2 USDC fee).
- Leg 4 uses a **dedicated sponsor fee payer** — Solana lets a different account pay
  for a transaction, which is the whole trick.

`checkGuardrails` refuses to start if neither is configured.
`assertWalletBUnfunded` catches a manual `solana transfer` run by a tired human.

The sponsor wallet is publicly linked to _every_ wallet B it sponsors — which is fine,
and is the point: being linked to all of them reveals nothing about which A corresponds
to which B. See
[ADR-0004](../../docs/adr/0004-fresh-recipient-wallet-strategy.md).

## Guardrails

`checkGuardrails(config, amount)` runs before anything moves:

1. Amount is positive.
2. Amount is within `SILENTRAIL_MAX_AMOUNT_USDC` — stops a misplaced decimal from
   draining the demo wallet.
3. Mainnet requires `SILENTRAIL_ALLOW_MAINNET=true`.
4. Either gasless mode or a sponsor fee payer is configured.
5. Gasless mode's 0.5 USDC minimum is respected.

All five are unit-tested. Adding a guardrail without a test is an incomplete PR.

## Progress events

`runFlow` reports every step through `onProgress`, so the CLI and the web UI render the
same thing from the same source:

```ts
await runFlow({
  config,
  amount: usdcToBaseUnits("5"),
  walletA,
  submit,
  onProgress: ({ leg, status, message, signature }) => {
    console.log(`[${leg}] ${status}: ${message}`, signature ?? "");
  },
});
```

`detail` may carry anything a UI needs. It **never** contains a private key — if you
add a field, check that.

## `submit` is injected

`runFlow` does not construct an RPC connection. The caller supplies:

```ts
submit: (tx: BuiltTransaction, signers: Keypair[]) => Promise<string>;
```

So the CLI, the web app, and the spikes each bring their own submission path, and tests
bring a fake. `tx.sendTo` tells you whether to submit to the Solana base layer or the
rollup RPC — getting it wrong sends the transaction nowhere.

## What is not implemented

`BRIDGE` throws. `buildDepositForBurnWithHookInstruction` in
[`@silentrail/cctp`](../cctp/README.md) needs the Anchor plumbing, and `submitBridge`
here needs to assemble a transaction with the **sponsor** as fee payer and wallet B as
burn authority.

Everything before it is wired. Tracked as **OQ-2** in
[`docs/03-open-questions.md`](../../docs/03-open-questions.md).

## Dependency direction

```
core → cctp, magicblock, hyperliquid → config
```

Inward only. **A client package must never import `core`.** If you feel the urge, the
logic belongs in `core` instead.
