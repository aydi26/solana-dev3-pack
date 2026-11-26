# @silentrail/hyperliquid

**PREFLIGHT.** The safety check that gates every burn.

## Why this package exists

One sentence: **CCTP deposits to a HyperCore account that does not exist fail
silently, so we must ask Hyperliquid before we burn anything.**

There is no revert to catch, no event to watch, no refund path. Circle's own
documentation says transfers to non-existent addresses "fail silently". The USDC is
burned on Solana and credited nowhere. The only defence is to check first.

That is the whole job of this package.

## The counter-intuitive part

**On a devnet run, we query the Hyperliquid _mainnet_ API.**

This reads like a bug. It is not. Circle's sandbox quote endpoint refuses recipients
that do not exist on Hyperliquid **mainnet**, regardless of their testnet state. So:

| Transfer runs on                            | Existence checked against | Why                                               |
| ------------------------------------------- | ------------------------- | ------------------------------------------------- |
| Solana devnet + Circle sandbox + HL testnet | Hyperliquid **mainnet**   | Circle enforces mainnet existence even in sandbox |
| Solana mainnet + Circle prod + HL mainnet   | Hyperliquid mainnet       | Same place, no surprise                           |

Checking the testnet API would tell us the wrong thing — it would report "exists" for
an address Circle will still refuse.

This single constraint is why a genuinely fresh address **cannot** be demonstrated on
testnet, and therefore why [the runbook](../../docs/04-demo-runbook.md) has two paths.

`queryOwnNetwork: true` overrides the routing. It exists for spikes that want to
measure testnet behaviour directly. **Never set it in the product flow.**

## API

```ts
import { preflightRecipient, tryPreflightRecipient } from "@silentrail/hyperliquid";

// Throws PreflightFailedError if the recipient cannot safely receive.
const proof = await preflightRecipient({
  network: "devnet",
  address: "0x1111111111111111111111111111111111111111",
});

proof.recipientExists; // true — a literal type, not a boolean
proof.recipientIsNew; // true if the account still owes the 1 USDC activation fee
proof.checkedAgainst; // "mainnet" — what was actually queried
proof.raw; // the full preTransferCheck response
```

`proof` is a `PreflightProof`, and `@silentrail/cctp`'s `buildBridgePlan` **requires**
one. `recipientExists` is typed as the literal `true` rather than `boolean`, so you
cannot satisfy the requirement with an arbitrary boolean you happen to have. The type
system carries the "I checked" guarantee into the burn path.

For UI that wants to render a status rather than crash:

```ts
const result = await tryPreflightRecipient({ network, address });
if (!result.ok) showWarning(result.reason);
```

Never feed the failure branch into a bridge plan.

## What it checks

Via the `preTransferCheck` info endpoint:

| Field           | Our use                                                                                                                   |
| --------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `userExists`    | **The gate.** False → throw, no proof, no burn.                                                                           |
| `isSanctioned`  | Hard stop.                                                                                                                |
| `userHasSentTx` | False → account is fresh → it owes the 1 USDC activation fee, which `@silentrail/cctp` deducts from the displayed credit. |
| `fee`           | Informational.                                                                                                            |

A response missing `userExists` is an error, not a default. Defaulting to `false` would
be a confusing refusal; defaulting to `true` would be fund loss.

## Failure messages are part of the product

When preflight fails, the error text tells the user what to actually do — including
the testnet-needs-mainnet rule, which is otherwise baffling. Do not shorten these
messages. Somebody reading one at 3 a.m. with ten dollars on the line is the audience.

## Waiting for the credit

A successful Solana burn is **not** a successful deposit. The BRIDGE leg ends with USDC
burned and a Circle attestation in flight; whether HyperCore credits the recipient is a
separate question, answered 15–30 seconds later by polling.

```ts
import { getAccountValue, waitForCredit } from "@silentrail/hyperliquid";

const baseline = await getAccountValue(recipient, { network });
// ... run the bridge leg ...
const result = await waitForCredit({
  network,
  address: recipient,
  expected: plan.summary.estimatedCredited,
  baseline, // wait for an INCREASE, not an absolute value
  onPoll: ({ current }) => render(current),
});
```

Two deliberate choices:

**It returns on timeout rather than throwing.** A timeout is genuinely ambiguous — Circle
may still be attesting. Reporting "not visible yet" is honest; throwing would imply the
funds are lost. The caller decides the wording.

**A transport error mid-poll is not a failure.** The API rate-limits; we keep the last
known balance and retry until the real deadline.

`baseline` matters when the destination already has funds: without it, a pre-existing
balance looks like a successful credit.

Note the unit mismatch this module exists to absorb: the info API is a trading API and
returns **decimal strings in whole USDC** (`"9.78"`), while everything in this repo is
`bigint` base units. `decimalUsdcToBaseUnits` converts without ever touching a float, and
**truncates rather than rounds** — over-reporting a balance by one base unit is worse than
under-reporting.

Declaring success at the burn is wrong in both directions. It over-reports when the
forwarding leg fails, and it under-sells a working demo: watching the balance tick up on
the destination is the moment the flow becomes believable to an audience.

## Endpoints

| Network | URL                                        |
| ------- | ------------------------------------------ |
| mainnet | `https://api.hyperliquid.xyz/info`         |
| testnet | `https://api.hyperliquid-testnet.xyz/info` |

Requests are `POST` with a JSON body and a 10-second timeout. A transport failure
throws — it never degrades to "probably fine".

## Tests

```bash
pnpm vitest run packages/hyperliquid
```

Fully offline: `fetch` is injected, so every branch including timeouts and malformed
responses is covered without a network. Real-network behaviour is exercised in
[`spikes/05-hypercore-usdsend.ts`](../../spikes/README.md).
