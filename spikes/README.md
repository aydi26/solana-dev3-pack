# Spikes

Throwaway scripts that each answer **one** question from
[`docs/03-open-questions.md`](../docs/03-open-questions.md) by hitting a real network.

Spikes are first-class work, not cheating. The four unknowns are the project's real
risk; retiring one is worth more than a feature.

## Run them in this order

Cheapest first. Each one unblocks real work.

| #   | Spike                                                                    | Answers  | Cost           | Needs                             |
| --- | ------------------------------------------------------------------------ | -------- | -------------- | --------------------------------- |
| 1   | [`01-magicblock-devnet-roundtrip.ts`](01-magicblock-devnet-roundtrip.ts) | **OQ-1** | ~5 devnet USDC | devnet SOL + USDC                 |
| 2   | [`02-cctp-fees-quote.ts`](02-cctp-fees-quote.ts)                         | **OQ-4** | free           | nothing                           |
| 3   | [`03-verify-forwarder.ts`](03-verify-forwarder.ts)                       | **OQ-3** | free           | nothing                           |
| 4   | [`04-solana-to-hypercore.ts`](04-solana-to-hypercore.ts)                 | **OQ-2** | ~2 USDC        | a preflight-green recipient       |
| 5   | [`05-hypercore-usdsend.ts`](05-hypercore-usdsend.ts)                     | **OQ-5** | ~2 USDC        | an EVM key with HyperCore balance |

Actually run **2 and 3 first** — they are free and take two minutes between them. Then
1 and 4, which can go in parallel if there are two of you; they do not interact.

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
read by `packages/config`, and this one is read only by a spike. If ADR-0007 is accepted
it graduates into real config, and _then_ it belongs in both places.

Devnet funds:

```bash
solana airdrop 2 --url devnet
# devnet USDC: https://faucet.circle.com  (mint 4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU)
```

## Writing a new spike

Copy the shape of an existing one. Each starts with a header comment stating:

- the **question**, as a yes/no or a single measurable value
- which **OQ** it answers
- what it **costs** and what it **needs**
- what **success** looks like, concretely

If you cannot write that header, the spike is not scoped tightly enough. One question
per spike.
