# @lethe/magicblock

**STEPS 1, 3 and 4.** Typed client for the MagicBlock Private Payments API — DEPOSIT,
REDISTRIBUTE and UNSHIELD. The user signs 1 and 3; the orchestrator signs 4.

## The model

MagicBlock runs **Private Ephemeral Rollups (PERs)**: short-lived rollups whose
execution happens inside an **Intel TDX** secure enclave. Transactions run with
hardware-enforced confidentiality, and only a state commitment settles back to Solana.

For us that means a USDC transfer between two wallets can happen with neither the
amount nor the recipient appearing on chain.

```
Solana base layer              Private Ephemeral Rollup (Intel TDX)
─────────────────              ───────────────────────────────────
 A: 500 USDC      ──deposit──▶  A_priv: 500          (step 1, user signs)
                                     │  transfer     (step 3, user signs)
                                     ▼               invisible on chain
 fresh: 500 USDC  ◀──withdraw──  fresh_priv: 500     (step 4, orchestrator)
```

Deposit and withdraw are public. The transfer between them is not. **That asymmetry
is the entire product** — read [the privacy model](../../docs/02-privacy-model.md)
for what it does and does not buy you.

## Two traps this client exists to prevent

### 1. The silent privacy downgrade

The API accepts four cluster values. Only two of them are private:

| Cluster                             | Executes in TDX?             |
| ----------------------------------- | ---------------------------- |
| `mainnet-private`, `devnet-private` | **Yes**                      |
| `mainnet`, `devnet`                 | No — public ephemeral rollup |

A `visibility: "private"` transfer submitted to a _public_ cluster **succeeds**. It is
simply not private. Nothing errors; you just have no privacy and no way to tell.

So this client:

- defaults to the `-private` cluster,
- exposes `client.isPrivate` and `client.activeCluster` so you can log and assert it,
- **throws** from `buildPrivateTransfer` if the cluster is public.

`usePublicCluster: true` exists for measuring the non-private path in a spike. Nothing
in the product flow should set it.

### 2. The mainnet mint on devnet

`mint` is optional upstream and **defaults to the mainnet USDC address even when
`cluster` is a devnet one.** The result is not an error — it is an empty balance and
twenty minutes of confusion.

`mint` is therefore **required** in our types. A runtime mystery becomes a compile
error.

## Build, don't send

Every mutating endpoint returns an **unsigned** base64 transaction plus the signers it
needs:

```ts
{
  kind: "deposit",
  version: "legacy",
  transactionBase64: "...",
  sendTo: "base",            // submit to the base layer or the rollup
  requiredSigners: ["<wallet>"]
}
```

This client never signs and never holds a key. Signing lives in
[`@lethe/core`](../core/README.md). `sendTo` tells you where to submit — getting
it wrong means the transaction goes nowhere.

## API

```ts
import { MagicBlockClient } from "@lethe/magicblock";
import { USDC_MINT } from "@lethe/config";

const client = new MagicBlockClient({ network: "devnet" });
const mint = USDC_MINT.devnet;

// STEP 1 — DEPOSIT (the user signs)
const deposit = await client.buildDeposit({
  owner: walletA.publicKey.toBase58(),
  amount: 500_000_000, // base units
  mint,
  gasless: true,
});

// STEP 3 — REDISTRIBUTE (the user signs; throws if the cluster is not private)
const redistribute = await client.buildPrivateTransfer({
  from: walletA.publicKey.toBase58(),
  to: freshWallet.publicKey.toBase58(),
  mint,
  amount: 500_000_000,
  // visibility/fromBalance/toBalance default correctly — override deliberately only
});

// STEP 4 — UNSHIELD (the orchestrator signs, with the fresh wallet's key)
const unshield = await client.buildWithdraw({
  owner: freshWallet.publicKey.toBase58(),
  mint,
  amount: 500_000_000,
  gasless: true,
  feeBalance: "ephemeral",
});
```

### Private-balance reads need auth

```ts
await client.authenticate(pubkey, (challenge) => signWithWallet(challenge));
const balance = await client.getPrivateBalance(pubkey, mint);
```

A 401 on `getPrivateBalance` means the handshake was skipped, **not** that the balance
is zero. The client throws a clear error rather than returning zero, because "your
money is gone" and "you forgot to log in" must never look alike.

**This is the only call in the package that requires a token**, and as of 2026-11-27 it is
the only one nothing on the money path makes. `POST /v1/spl/login` answered **422** against
the live API (**OQ-1**, unexplained), so the orchestrator's pre-burn check was moved to a
Solana base-layer token-account read — same account the burn debits, no bearer token. The
client attaches an authorization header only when a token exists, so `deposit`, `transfer`,
`withdraw` and `sendTransaction` are unaffected either way.

What the 422 still blocks: **showing a user their rollup balance**, the anonymity-set
number in [privacy model §3.4](../../docs/02-privacy-model.md), and a `rescue` command that
would need to read a stranded private balance first. Do not put an authenticated call back
on the path to a transfer in order to work around it.

## Gasless mode — why it matters here

`gasless: true` makes MagicBlock's sponsor pay the transaction fee instead of the
wallet's own SOL.

For most apps this is a convenience. For Lethe it is **structural**: the fresh wallet
has zero SOL, and if the user's wallet funds it we have re-created the exact public link
the whole flow exists to break. Gasless mode lets the fresh wallet operate without ever
being funded by the user.

See [ADR-0004](../../docs/adr/0004-fresh-recipient-wallet-strategy.md).

|                              | Cost                                       |
| ---------------------------- | ------------------------------------------ |
| Gasless relay fee            | flat **0.2 USDC/USDT** per operation       |
| Gasless minimum amount       | **0.5 tokens**                             |
| Private transfer privacy fee | **0.1%** of the amount, in tokens          |
| Setup charge per transfer    | ~0.00204 SOL mainnet / ~0.00454 SOL devnet |

Constants live in `MAGICBLOCK_FEES` in [`@lethe/config`](../config/README.md).
The SOL figures are documented approximations worth re-measuring in spike 01.

## Endpoints covered

| Endpoint                  | Method                 | Step             |
| ------------------------- | ---------------------- | ---------------- |
| `/v1/spl/deposit`         | `buildDeposit`         | 1 · DEPOSIT      |
| `/v1/spl/transfer`        | `buildPrivateTransfer` | 3 · REDISTRIBUTE |
| `/v1/spl/withdraw`        | `buildWithdraw`        | 4 · UNSHIELD     |
| `/v1/spl/balance`         | `getBalance`           | —                |
| `/v1/spl/private-balance` | `getPrivateBalance`    | —                |
| `/v1/spl/challenge`       | `getChallenge`         | auth             |
| `/v1/spl/login`           | `login`                | auth             |
| `/v1/transaction/send`    | `sendTransaction`      | —                |
| `/v1/spl/health`          | `health`               | `cli doctor`     |

Not yet wrapped: `/v1/spl/stealth-pool`. Stealth handles would break
sender↔recipient linkability at the API layer as well as on chain — a genuine privacy
upgrade, listed as a stretch goal in [the roadmap](../../docs/07-roadmap.md).

## Tests

```bash
pnpm vitest run packages/magicblock
```

Offline — `fetch` is injected. The tests that matter assert the privacy defaults:
private cluster by default, `ephemeral → ephemeral` on REDISTRIBUTE, and a hard throw
when a "private" transfer would run on a public cluster.
