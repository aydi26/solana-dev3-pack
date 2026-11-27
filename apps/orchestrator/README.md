# @lethe/orchestrator

**Steps 2 and 4–7 of the pipeline.** The component that makes this a product rather than
a sequence of manual transactions.

**Not built yet.** This README is the spec. Day 1–2 work, and it is on the critical path.

## What it is

In the design this project derives from, one component sat behind a confidentiality
boundary, generated a fresh wallet, moved the user's funds to it, gave it gas, bridged
it, waited for the credit, and forwarded to the real destination. The user performed
exactly one action: the deposit.

This is that component.

```
            ┌─── user ───┐                    ┌──────── orchestrator ────────┐
            │            │                    │                              │
  1 DEPOSIT │ ──────────▶│ private rollup     │                              │
            │            │                    │                              │
  2 INTENT  │ ──────────────────────────────▶ │ generate fresh Solana keypair│
            │            │                    │ reserve a relay from the pool│
            │ ◀────────────────────────────── │ return fresh pubkey + flowId │
            │            │                    │                              │
  3 REDIST. │ ──────────▶│ fresh wallet       │                              │
            └────────────┘   (inside TDX)     │                              │
                                              │ 4 UNSHIELD  fresh → Solana   │
                                              │ 5 BRIDGE    CCTP → relay     │
                                              │ 6 POLL      waitForCredit    │
                                              │ 7 FORWARD   usdSend → dest   │
                                              └──────────────────────────────┘
```

The user signs twice. Everything else happens here.

## Why it holds custody, and why that is uncomfortable

After step 3, the USDC sits in a wallet **only the orchestrator holds the key to**. The
user cannot recover it alone.

The original design had the same shape but a better answer: its funds sat in a vault
contract that tracked `deposits[msg.sender]`, so a user could always reclaim via
`emergencyWithdraw()` if the orchestrator was down. We have no vault, so we have no
escape hatch — tracked as **OQ-6**, and **a mainnet run without an answer is
irresponsible.**

The original also ran inside an SGX enclave, so even its operator could not read the
depositor→destination mapping. **This orchestrator is a plainly trusted server.** That is
a real step down from the design we are porting, and
[the privacy model](../../docs/02-privacy-model.md) says so in those words. Do not paper
over it in a pitch; say it and say what would fix it.

[ADR-0009](../../docs/adr/0009-run-the-orchestrator-in-a-tee.md) is what fixes it — and it
changes how you should build this service even before it ships:

**Keep key loading behind one interface.** Today keys come from env vars; under ADR-0009
the fresh keypair is derived inside the enclave and the relay key arrives as a sealed
secret. If there is exactly one function that returns the keys, that migration is an
afternoon. If key loading is scattered, it is a rewrite.

**Do not derive the relay key from the enclave measurement** when you get there. TEE
derivation binds keys to the image ID, so a code change would orphan the pre-activated,
funded relay account. The fresh keypair wants derivation; the relay key wants a sealed
secret. See **OQ-7**.

## API

Three pipeline endpoints plus a devnet-only faucet. Keep it this small.

### `POST /v1/intent` — step 2

```jsonc
// request
{ "destination": "0x…", "amount": "5000000", "network": "devnet" }

// response
{
  "flowId": "f_01J…",
  "freshWallet": "7Kq2…",     // Solana pubkey — the user redistributes to this
  "relay": "0x…",             // which relay will receive the bridge, for display
  "expiresAt": "2026-11-27T12:34:56Z",
  "quote": { "maxFee": "237070", "estimatedCredited": "4762930" }
}
```

Runs PREFLIGHT on `destination` **before** returning. A refusal here costs the user
nothing; a refusal after step 3 costs them a recovery.

### `POST /v1/flows/:flowId/start` — kicks off steps 4–7

Called once the user has submitted the redistribute. The orchestrator verifies the fresh
wallet's private balance actually arrived, then drives the rest.

### `GET /v1/flows/:flowId` — status

Returns the current step, signatures so far, and the funds location — the same
`FundsLocation` union `@lethe/core` already defines. The UI polls this.

### `POST /v1/faucet` — devnet test funds

Not part of the pipeline. It exists so that trying Lethe does not begin with an
errand: a new wallet needs devnet SOL for fees and devnet USDC to move, and this
endpoint is both, from one button.

Implementation: [`src/faucet.ts`](src/faucet.ts). Tests:
[`src/faucet.test.ts`](src/faucet.test.ts) — 50 of them, all offline.

```jsonc
// request
{ "address": "7Kq2…" }                 // Solana pubkey, base58

// 200
{
  "sol": "0.1",                        // SOL actually sent; "0" if the leg was skipped
  "usdc": "25",
  "solSignature": "…",                 // null when the SOL leg did not run
  "usdcSignature": "…",                // always present on a 200
  "remaining": "475",                  // treasury USDC left, floored to whole USDC
  "ataCreated": true,                  // we created the recipient's token account
  "solNote": "skipped: already holds 1.4 SOL", // only when solSignature is null
}
```

Errors. The status code is the contract; `error` is the detail.

| Status | `error`                 | Meaning                                                              |
| -----: | ----------------------- | -------------------------------------------------------------------- |
|    400 | `invalid_address`       | Not a usable Solana pubkey. Nothing was attempted.                   |
|    429 | `rate_limited`          | Already claimed. Carries `retryAfterSeconds`.                        |
|    503 | `treasury_empty`        | Cannot cover a claim. Carries `remaining` and `reason: usdc \| sol`. |
|    503 | `transfer_failed`       | The USDC transfer did not land. The claim is not burned; retry.      |
|    503 | `treasury_unconfigured` | Operator setup incomplete. Not the user's fault.                     |
|    503 | `faucet_disabled`       | This deployment is not on devnet.                                    |

A client only needs to branch on 400 / 429 / 503. Every 503 means "the faucet is
down right now"; the three codes are there so the operator knows which thing to
fix.

#### Why a treasury wallet and not a mint

Circle holds the mint authority for devnet USDC, so **nothing here can mint it**.
The faucet transfers from a pre-funded treasury wallet that an operator seeds by
hand from [faucet.circle.com](https://faucet.circle.com). That pot is finite,
which is why every success reports `remaining` — the UI can show it draining.

#### The SOL leg usually fails, and that is expected

**Solana's public devnet RPC no longer serves airdrops.** Verified 2026-11-27 by
calling it:

```
410 Gone — "The RPC faucet is closed on this cluster.
            Request test SOL at https://faucet.solana.com"
```

Only providers that opt in to distributing devnet SOL from their own validators —
Helius, QuickNode, Triton — answer `requestAirdrop` at all.

So the SOL leg is best-effort by design, and there are two ways to make it
actually deliver:

1. point `SOLANA_RPC_URL` at a provider devnet endpoint that serves airdrops, or
2. set `LETHE_FAUCET_SOL_FALLBACK=true` and let the treasury send the SOL itself,
   inside the same transaction as the USDC transfer.

Option 2 costs the treasury 0.1 SOL per claim instead of ~0.002, so 2 SOL buys
about 19 claims rather than ~980. It is **off by default**: the default is the
setting that cannot drain anything.

#### Behaviour worth knowing before you wire the UI

- **Partial success is a success.** The two legs are independent: the USDC
  transfer decides the status code, the SOL leg reports itself through `sol` /
  `solSignature` / `solNote`. A refused or skipped airdrop still returns 200 with
  `sol: "0"`.
- **The airdrop is skipped when the recipient already holds ≥ 0.05 SOL.** Devnet's
  airdrop budget is shared by everyone on the cluster; not spending it on wallets
  that do not need it is what keeps the faucet working.
- **With the fallback on, `solSignature` equals `usdcSignature`.** One transaction
  delivered both legs, so there is only one thing to point the user at.
- **The recipient's token account is created if missing, paid by the treasury.** A
  first-time user has no ATA and no SOL to pay its rent, and that must not be
  their problem. `CreateIdempotent` + `TransferChecked` in one transaction, so
  either they end up with a funded token account or nothing happened.
- **The signature returned for SOL is unconfirmed.** The USDC one is confirmed
  before the response. Watching the airdrop land is the client's business.
- **One claim per address per hour, persisted.** A restart does not reset it; the
  claim is written _before_ the transfer and rolled back if the transfer fails.
- **Devnet only, hard guard.** On any other network the handler answers 503 to
  everything and never reads the treasury key. The mainnet USDC mint does not
  appear anywhere in `faucet.ts`.

#### Registering the route

`faucet.ts` exports a handler, not a server. It knows nothing about HTTP.

```ts
import { Connection } from "@solana/web3.js";
import { createDevnetFaucet } from "./faucet.js";

const handleFaucet = createDevnetFaucet({
  rpc: new Connection(config.solanaRpcUrl, "confirmed"),
  network: config.network,
});

// POST /v1/faucet
const { status, body } = await handleFaucet(requestBody);
```

`createDevnetFaucet` reads `LETHE_FAUCET_*` from the environment and builds the
durable store. For tests, use `createFaucetHandler` and inject the `Connection`
and the store directly — `FaucetRpc` is six methods, and a compile-time
assertion in `faucet.ts` proves a real `Connection` satisfies it.

#### The treasury key

A hot wallet holding real-ish funds. The rules it is built to:

- Loaded through `@lethe/core`'s single `loadKeypair` entry point, so the
  ADR-0009 migration has one place to change.
- **Never logged**, in any form.
- **Never named in an HTTP response**, not even an error — an address plus a
  known owner plus a balance is exactly what a scanner is looking for. Operator
  detail goes to the server log; the wire gets a bare code. There is a test for
  this.
- A missing or unreadable key is a 503 with a setup message in the log, not a
  crash and not a boot failure.

#### Operator: `pnpm faucet:status`

```
$ pnpm faucet:status

Lethe devnet faucet — treasury status

  network            devnet
  rpc                https://api.devnet.solana.com
  treasury           9xQe…vT4k
  claim store        /home/me/lethe/.lethe/faucet-claims.json
  per claim          25 USDC + 0.1 SOL, once per address per 3600s
  SOL source         cluster airdrop only — 0.00204428 SOL per claim

  SOL balance        1.98 SOL
  USDC balance       475 USDC

  claims served      1 to 1 address(es)
  USDC dispensed     25 USDC

  claims remaining   ~19   (limited by USDC)
                       USDC covers 19, SOL covers 966

Top up

  USDC  https://faucet.circle.com → Solana Devnet → paste the treasury pubkey
        20 USDC per request, one request every 2 hours per address.
        25 USDC per claim, so one claim costs 1.25 requests.
  SOL   https://faucet.solana.com → paste the treasury pubkey
        `solana airdrop` against the public devnet RPC is no longer served.
```

Read-only; signs nothing. `--json` for scripting. Lives in
[`src/faucet-status.ts`](src/faucet-status.ts) rather than `apps/cli` because it
is an orchestrator operations tool, not part of the demo flow.

#### What the operator has to provide

Per claim the treasury spends **25 USDC** and either ~0.00204 SOL (airdrop path:
transfer fee plus token-account rent) or ~0.102 SOL (fallback path).

| Resource    | Where it comes from                                           | Rate                                           | 1 claim costs     |
| ----------- | ------------------------------------------------------------- | ---------------------------------------------- | ----------------- |
| devnet USDC | [faucet.circle.com](https://faucet.circle.com), Solana Devnet | 20 USDC per request, one request per 2 h       | **1.25 requests** |
| devnet SOL  | [faucet.solana.com](https://faucet.solana.com)                | 2 requests per 8 h, more with a GitHub sign-in | ~0.002 or ~0.102  |

**USDC is what runs dry, and its refill rate is the real constraint.** Circle's
faucet gives 20 USDC every two hours per address, and a claim costs 25 — so each
claim you want available is about 2.5 hours of faucet cooldown. Targets:

| Treasury USDC | Claims | Circle requests | Wall-clock to assemble |
| ------------: | -----: | --------------: | ---------------------- |
|            50 |      2 |               3 | ~4 h                   |
|           200 |      8 |              10 | ~18 h                  |
|           500 |     20 |              25 | ~48 h                  |

**Start seeding early.** If you need a pot faster than that, request to several
addresses you control in parallel and consolidate them into the treasury, or ask
in Circle's Discord — their own FAQ points there for higher limits.

SOL is comfortable either way: 2 SOL is ~980 claims on the airdrop path, ~19 on
the fallback path. One or two visits to the Solana faucet covers it.

Setup, once:

```bash
# 1. a dedicated keypair, outside the repo
solana-keygen new -o ~/.config/solana/lethe-faucet-treasury.json
solana-keygen pubkey ~/.config/solana/lethe-faucet-treasury.json   # copy this

# 2. SOL — https://faucet.solana.com, paste the pubkey.
#    `solana airdrop` against the public devnet RPC is no longer served.

# 3. USDC — https://faucet.circle.com, chain "Solana Devnet", same pubkey.
#    20 USDC per request, every 2 hours. Repeat until `pnpm faucet:status`
#    reports the number of claims you want.

# 4. point the orchestrator at it
echo 'LETHE_FAUCET_TREASURY_KEYPAIR_PATH=~/.config/solana/lethe-faucet-treasury.json' >> .env

# 5. confirm
pnpm faucet:status
```

The operator learns it has run dry three ways: `pnpm faucet:status` prints a
`DRY` warning at zero and `LOW` under five claims; the server logs
`treasury holds … USDC, a claim needs 25 … Top it up` on every refusal; and the
UI's `remaining` counts down to `0` in front of the user.

## Non-negotiable requirements

1. **Persist before you act.** Write the flow record — fresh keypair, amount,
   destination, step reached — to durable storage _before_ each step, and resume on
   restart. This is OQ-6 candidate (1) and it is mandatory, not optional. A crash between
   steps 3 and 7 must be recoverable.

2. **Never log the mapping.** `(depositor, destination)` together in a log line defeats
   the product. Log `flowId` and the step; nothing that pairs an origin with a
   destination. This includes error traces and any crash reporter.

3. **No telemetry, no analytics, no error-reporting SaaS.** A privacy service that phones
   home with transfer metadata is a joke.

4. **Fresh keypair per flow, discarded after.** Never reuse. Reuse accumulates a history
   that links flows to each other.

5. **The relay comes from a pre-activated pool**, never freshly generated — Circle refuses
   CCTP deposits to HyperCore accounts that do not exist on mainnet. Rotate across the
   pool so no single relay accumulates every destination. N = 1 is acceptable for a demo;
   say "rotation is next" rather than implying it already rotates.

6. **The fee payer is the orchestrator**, for every transaction it signs. The user's
   wallet never funds the fresh wallet — that rule from
   [ADR-0004](../../docs/adr/0004-fresh-recipient-wallet-strategy.md) survives, and here
   it is automatic rather than enforced.

7. **Idempotent step execution.** `start` called twice must not bridge twice. Key every
   external action on `flowId` + step.

## Stack

Node 20, `node:http` or Fastify — nothing heavier. Persistence: SQLite via
`node:sqlite`, or a JSON file with atomic writes for the hackathon. The requirement is
_durable_, not _scalable_.

Two keys to hold:

| Key             | Purpose                                                         | Curve         |
| --------------- | --------------------------------------------------------------- | ------------- |
| Solana sponsor  | fee payer for steps 4–5                                         | ed25519       |
| Relay signer(s) | owns the relay HyperCore account, signs the `usdSend` in step 7 | **secp256k1** |

The relay signer is an **EVM** key. `usdSend` needs an EIP-712 signature, which a Solana
keypair cannot produce — see **OQ-5**.

## Reuse, do not reimplement

Everything the orchestrator needs for steps 4–7 already exists:

```ts
import { MagicBlockClient } from "@lethe/magicblock"; // 4 UNSHIELD
import { buildBridgePlan, quoteFees } from "@lethe/cctp"; // 5 BRIDGE
import { waitForCredit } from "@lethe/hyperliquid"; // 6 POLL
import { preflightRecipient } from "@lethe/hyperliquid"; // PREFLIGHT
```

Missing pieces: `buildDepositForBurnWithHookInstruction` (**OQ-2**) and a `usdSend`
signer (**OQ-5**). Both are day-1 spikes.

## Build order

1. `POST /v1/intent` with PREFLIGHT and keypair generation. No funds move; testable
   immediately, and it unblocks the UI.
2. Durable flow store + resume. Before anything touches money.
3. Steps 4 and 6 — both already have working client code.
4. Step 5, once OQ-2 lands.
5. Step 7, once OQ-5 lands.

Steps 1–2 need no network and no funds, so they are the right parallel work while the
spikes are running.

## The cut line

If time runs out, **steps 6–7 are the first thing to drop**: have step 5 name the user's
destination directly in `hookData`. No relay, no pool, no EVM signer, no second key.

The cost is one specific, nameable leak — an observer learns that the destination account
was funded through the pool, and for how much — not the whole privacy property. See
ADR-0008, "the relay pool, and the irony of it". Know this trade before the night of the
28th, not during it.
