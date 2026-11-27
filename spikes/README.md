# Spikes

Throwaway scripts that each answer **one** question from
[`docs/03-open-questions.md`](../docs/03-open-questions.md) by hitting a real network.

Spikes are first-class work, not cheating. The unknowns are the project's real risk;
retiring one is worth more than a feature.

**As of 2026-11-27 they are the _only_ remaining risk.** Every step of the pipeline is
written and wired; not one has run against a live network. So these five scripts are no
longer the thing you do before building — they are the thing that is left.

## Run them in this order

Cheapest first. Each one unblocks real work.

| #   | Spike                                                                    | Answers  | Cost           | Needs                                         | State                                        |
| --- | ------------------------------------------------------------------------ | -------- | -------------- | --------------------------------------------- | -------------------------------------------- |
| 1   | [`01-magicblock-devnet-roundtrip.ts`](01-magicblock-devnet-roundtrip.ts) | **OQ-1** | ~5 devnet USDC | devnet SOL + USDC                             | ❓ never run                                 |
| 2   | [`02-cctp-fees-quote.ts`](02-cctp-fees-quote.ts)                         | **OQ-4** | free           | nothing                                       | ✅ resolved 2026-11-26                       |
| 3   | [`03-verify-forwarder.ts`](03-verify-forwarder.ts)                       | **OQ-3** | free           | a reachable HyperEVM testnet RPC              | ❓ attempted; the RPC did not answer         |
| 4   | [`04-solana-to-hypercore.ts`](04-solana-to-hypercore.ts)                 | **OQ-2** | ~2 USDC        | a preflight-green recipient, a funded sponsor | ⏳ simulation clean, no burn landed          |
| 5   | [`05-hypercore-usdsend.ts`](05-hypercore-usdsend.ts)                     | **OQ-5** | ~2 USDC        | an EVM key with HyperCore balance             | ⏳ signature confirmed, no transfer accepted |

Run **3 first** — it is free, and until it passes the testnet forwarder address that
`mintRecipient` points at is unverified, which is the one failure mode here that cannot be
undone. Then **5**, which is now more urgent than its cost suggests: step 7 calls `usdSend`
for real, so skipping the spike means the first live FORWARD happens with a user's money in
the relay. Then 1 and 4; they can go in parallel if there are two of you.

```bash
pnpm spike spikes/02-cctp-fees-quote.ts
pnpm spike spikes/03-verify-forwarder.ts
pnpm spike spikes/01-magicblock-devnet-roundtrip.ts
pnpm spike spikes/04-solana-to-hypercore.ts
```

## The workflow — all five steps

1. Branch `spike/<slug>`.
2. Run the script.
3. **Capture the raw output.** Signatures, response bodies, error text. Write it to
   `spikes/out/` (gitignored) or paste it into the PR.
4. **Update `docs/03-open-questions.md`:** flip ❓ → ✅ / ❌ / ⏳, paste the evidence,
   date it.
5. PR with the output in the description.

**Step 4 is the deliverable.** A spike that ran but left the open-questions doc
untouched has produced nothing — the knowledge is in one person's terminal scrollback
and will be gone by tomorrow.

## Rules

**Spike code is held to a lower standard.** Hardcoded values, `console.log`, no error
handling, no tests. They are excluded from eslint and never run in CI. Do not refactor
them; do not import them from packages.

**Spike _reporting_ is held to a higher standard.** A spike that half-worked gets ⏳ and
a precise description of which half. Do not round a partial result up to a clean one —
that is how a team discovers on day three that something "working" never worked.

**Never run a spike against mainnet without reading
[the runbook](../docs/04-demo-runbook.md).** Spikes have no guardrails. That is the
point, and it is also why they are dangerous.

## Prerequisites

```bash
cp .env.example .env     # fill it in
pnpm install
pnpm cli doctor          # confirm connectivity before blaming a spike
```

Spike 05 additionally needs an **EVM** key (secp256k1) whose HyperCore testnet account
holds ~2 USDC, for the EIP-712 signature:

```bash
HYPERCORE_EVM_PRIVATE_KEY=0x...   # spike-only, not in .env.example
```

It is deliberately absent from `.env.example`: CI asserts that every variable there is
read by `packages/config`, and this one is read only by a spike. The production equivalent
already exists and is a different thing — the orchestrator reads the relay's signing key
from `LETHE_RELAY_EVM_KEY_SEALED`, index-aligned with `LETHE_RELAY_POOL`, and under
[ADR-0009](../docs/adr/0009-run-the-orchestrator-in-a-tee.md) it is a **sealed secret,
never a derived key** (OQ-7). Do not reuse a spike key as a relay key.

Devnet funds:

```bash
# `solana airdrop` is DEAD on the public devnet RPC — 410 Gone.
# SOL:  https://faucet.solana.com, or a provider endpoint that serves requestAirdrop
# USDC: https://faucet.circle.com  (mint 4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU)
# or:   pnpm faucet:reclaim --dir .lethe/wallets --execute   # sweep earlier test wallets
```

Spike 04 additionally needs a **funded sponsor keypair**
(`LETHE_SPONSOR_KEYPAIR` / `LETHE_SPONSOR_KEYPAIR_PATH`) with devnet SOL, because the
burn's fee payer must not be the fresh wallet. That is the ADR-0004 lever and the thing
OQ-2 still has to prove on a landed transaction.

## Writing a new spike

Copy the shape of an existing one. Each starts with a header comment stating:

- the **question**, as a yes/no or a single measurable value
- which **OQ** it answers
- what it **costs** and what it **needs**
- what **success** looks like, concretely

If you cannot write that header, the spike is not scoped tightly enough. One question
per spike.
