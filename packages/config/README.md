# @lethe/config

Verified external constants and environment parsing. **Depends on nothing.**

## What this package owns

- Every address, program ID, domain ID, endpoint, and fee constant we rely on —
  each with a `@source` comment and a confidence level (`addresses.ts`).
- Parsing and validating the environment into a `LetheConfig` (`env.ts`).
- Exact integer conversion between whole USDC and base units.

## What it deliberately does not do

No network calls. No Solana or EVM SDK imports. No business logic. This package
must stay trivially importable from anywhere, including a browser bundle.

## The rule

**If a constant is not in `addresses.ts` with a source, it does not exist.**

Adding one is a three-step change, all in the same PR:

1. Find the authoritative vendor page.
2. Add it to [`docs/06-external-references.md`](../../docs/06-external-references.md).
3. Add the constant here with `@source` and `@confidence`.

This is not bureaucracy. A wrong CCTP forwarder address permanently strands funds,
and the only defence is being able to re-check where a number came from at 2 a.m.

## Confidence levels

- `VERIFIED` — read directly from the vendor's docs or from chain state.
- `UNVERIFIED` — plausible, not yet confirmed. **Must** be re-checked before a run.
  Every `UNVERIFIED` constant has a matching ❓ in
  [`docs/03-open-questions.md`](../../docs/03-open-questions.md).

Currently `UNVERIFIED`: the **testnet** `CctpForwarder` address on HyperEVM (**OQ-3**) —
and note that **OQ-3 was attempted on 2026-11-27 and could not be completed**, because the
HyperEVM testnet RPC did not answer. An `UNVERIFIED` that has survived an attempt is worse
than one nobody has tried; it needs a different route (another RPC, or an explorer API),
not another reading of the same page.

**Currently missing entirely:** the constants
[ADR-0009](../../docs/adr/0009-run-the-orchestrator-in-a-tee.md) introduces — the Solana
confidential-compute verifier program id, the attestation mode, the dstack simulator
endpoint. They are quoted in the ADR and the root README but are not in `addresses.ts`,
which by the rule above makes them guesses. Add them here, with sources, before any code
depends on them. Tracked in
[external references](../../docs/06-external-references.md#orchestrator-tee).

## Money handling

Amounts are always `bigint` in base units. USDC has 6 decimals, so 1 USDC is
`1_000_000n`.

```ts
import { usdcToBaseUnits, baseUnitsToUsdc } from "@lethe/config";

usdcToBaseUnits("10.5"); // 10_500_000n
baseUnitsToUsdc(10_500_000n); // "10.5"
```

Conversion happens **only at the edges** — CLI input, UI display. Never in the
middle of a flow. `parseFloat` on an amount is an eslint error in this repo.

## Networks are triples, not strings

`Network` is `"devnet" | "mainnet"`, and selecting one picks three things at once:
a Solana cluster, a Circle environment (sandbox vs production Iris), and a
Hyperliquid environment (testnet vs mainnet API). They are bundled because mixing
them produces transfers that silently go nowhere.

```ts
import { loadConfig, USDC_MINT, IRIS_API_URL, HYPERLIQUID_API_URL } from "@lethe/config";

const cfg = loadConfig();
USDC_MINT[cfg.network];
IRIS_API_URL[cfg.network];
HYPERLIQUID_API_URL[cfg.network];
```

## Mainnet is double-locked

`devnet` is the default and, for now, the only supported target — mainnet is out of scope
until **OQ-6** has an answer. The locks exist anyway:

`LETHE_NETWORK=mainnet` is not sufficient. `LETHE_ALLOW_MAINNET=true`
is also required, and `loadConfig` throws without it. Two switches, because one
is too easy to leave flipped from a previous session.

`LETHE_MAX_AMOUNT_USDC` is a third guard: a hard ceiling on any single
transfer, so a misplaced decimal cannot drain the demo wallet. It defaults to 10 USDC.

`MIN_FLOW_AMOUNT` is the floor: 5 USDC, because the fee stack takes roughly 1.84 USDC and
a smaller transfer delivers crumbs that read as a bug.
