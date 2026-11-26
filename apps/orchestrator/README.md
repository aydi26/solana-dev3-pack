# @silentrail/orchestrator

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

Three endpoints. Keep it this small.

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
`FundsLocation` union `@silentrail/core` already defines. The UI polls this.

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
import { MagicBlockClient } from "@silentrail/magicblock"; // 4 UNSHIELD
import { buildBridgePlan, quoteFees } from "@silentrail/cctp"; // 5 BRIDGE
import { waitForCredit } from "@silentrail/hyperliquid"; // 6 POLL
import { preflightRecipient } from "@silentrail/hyperliquid"; // PREFLIGHT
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
