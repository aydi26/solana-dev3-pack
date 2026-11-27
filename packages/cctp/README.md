# @lethe/cctp

**STEP 5 — BRIDGE.** Everything needed to burn USDC on Solana and have it land in a
HyperCore account. Driven by the orchestrator, not the user.

This is the most dangerous package in the repo. A mistake here does not throw an
error — it permanently strands money. Read this file before changing anything in it.

## The three ways to lose funds here

### 1. Sending `mintRecipient` a wallet address

CCTP to HyperCore is a **two-hop** transfer: Solana burns → Circle mints on HyperEVM →
the `CctpForwarder` contract pushes the balance into HyperCore.

That means the CCTP message is addressed to the **forwarder**, never to an account. Both
`mintRecipient` and `destinationCaller` must be `CctpForwarder` on HyperEVM. Circle's
own documentation carries the warning verbatim:

> `mintRecipient` and `destinationCaller` must both point to the CctpForwarder address
> on HyperEVM. Incorrect values result in permanently stuck funds.

The HyperCore address being credited travels inside `hookData` and nowhere else.
`buildBridgePlan` enforces this structurally — it sets both fields itself and the
caller cannot override them. There is a test asserting the recipient's address never
appears in either field.

Note which address that is meant to be. Under
[ADR-0008](../../docs/adr/0008-adopt-the-orchestrated-seven-step-pipeline.md) the hook
names the **relay**, an account the orchestrator operates — not the user's destination,
which is reached by a HyperCore-internal `usdSend` at step 7 and therefore never touches
Solana.

**One caller does that now, and one does not.** `buildBridgePlan` takes whatever
`hyperCoreRecipient` it is given:

| Caller                                              | Passes                     | Consequence                              |
| --------------------------------------------------- | -------------------------- | ---------------------------------------- |
| `FlowEngine.stepBridge` (`apps/orchestrator`)       | `record.relay`             | the destination stays off Solana         |
| `packages/core/src/flow.ts`, `apps/cli/.../plan.ts` | the **user's** destination | the destination is encoded in `hookData` |

The orchestrator also preflights the **relay** rather than the destination, which is the
account the hook actually credits. Note that neither caller has landed a burn, so no
`hookData` has reached a chain either way — do not describe the destination as hidden
([privacy model §7](../../docs/02-privacy-model.md)).

### 2. Burning towards a HyperCore account that does not exist

Circle's forwarding service does not revert on an unknown recipient. It **fails
silently**. No error, no event, no refund.

`buildBridgePlan` therefore requires a `PreflightProof` — a value only
[`@lethe/hyperliquid`](../hyperliquid/README.md) produces, and only after a
successful account-existence query. The field is typed as a literal `true`, so you
cannot satisfy it with a boolean you happen to have.

**There is no bypass flag. Do not add one.**

### 3. Mis-encoding `hookData`

The forward hook is a fixed-offset byte layout, not ABI encoding. Off by one byte and
the forwarder cannot parse it.

```
offset (hex chars) | bytes | field                   | value
-------------------|-------|-------------------------|------------------------------
  0 –  47          |  24   | magicBytes              | "cctp-forward" + zero padding
 48 –  55          |   4   | version                 | 0
 56 –  63          |   4   | dataLength              | 0x18 (24), or 0 if no recipient
 64 – 103          |  20   | hyperCoreMintRecipient  | the credited EVM address, lowercased
104 – 111          |   4   | hyperCoreDestinationDex | 0 = perps, 0xFFFFFFFF = spot
```

`hook-data.test.ts` asserts every one of those offsets. **If a test there fails after
your refactor, the refactor is wrong, not the test.**

## Fee model

`depositForBurnWithHook` takes a `maxFee` the sender commits to up front. Under-commit
and the transfer is rejected or silently downgraded to the slow path.

Two components, both from Circle's Iris API:

| Component      | Shape                                                  | Fast Transfer from Solana |
| -------------- | ------------------------------------------------------ | ------------------------- |
| Protocol fee   | basis points on the amount (`minimumFee`)              | 1 bp = 0.01%              |
| Forwarding fee | flat, in USDC base units (`forwardFee.{low,med,high}`) | dynamic, ~0.20–0.25 USDC  |

```
maxFee = ceil(amount × bps / 10_000) + forwardFee
```

The protocol fee rounds **up**. Rounding down risks rejection; rounding up costs at
most one base unit — a millionth of a dollar.

Circle's worked example for 10 USDC Solana → HyperCore, reproduced as a unit test
fixture:

```
protocol  0.001000 USDC   (1 bp of 10)
forward   0.216109 USDC   (dynamic — Circle's example figure)
maxFee    0.217109 USDC
net       9.782891 USDC
```

**That forward figure is stale as a real number.** The live API returned ~0.236 USDC when
measured — see [OQ-4's evidence](../../docs/03-open-questions.md#resolved). It stays in
the test because a fixture needs a fixed value; never show a user a fee that did not come
from a live quote.

Then, separately, **Hyperliquid charges a one-time 1 USDC activation fee** on a
brand-new HyperCore account. No CCTP quote includes it. `buildBridgePlan` subtracts it
when `recipientIsNew` is set, and refuses the transfer outright if the recipient would be
credited zero — which is exactly what a naive 1 USDC deposit to a fresh account does.

In the current pipeline that case should not arise: the hook names the pre-activated
**relay**, and the user's own destination is not new either. The guard stays because a
mistyped address can still land on an account Hyperliquid has never seen.

## API

```ts
import { quoteFees, buildBridgePlan } from "@lethe/cctp";
import { preflightRecipient } from "@lethe/hyperliquid";

// 1. PREFLIGHT — mandatory. Throws if the account does not exist.
const preflight = await preflightRecipient({ network, address: recipient });

// 2. Quote.
const feeQuote = await quoteFees({ network });

// 3. Plan. Every invariant is checked here; nothing is signed yet.
const plan = buildBridgePlan({
  network,
  amount: 10_000_000n, // base units, always
  owner: freshWallet.publicKey, // burn authority
  hyperCoreRecipient: recipient, // today the user's address; should be the relay
  feeQuote,
  preflight,
  recipientIsNew: false, // pre-activated relay, or the user's own account
});

console.log(plan.summary); // show this to the user BEFORE they sign

// 4. Instruction. Implemented. The fee payer is a SEPARATE parameter from plan.owner.
const eventData = Keypair.generate(); // fresh per burn — see below
const ix = buildDepositForBurnWithHookInstruction(plan, {
  feePayer: sponsor.publicKey,
  messageSentEventData: eventData.publicKey,
});
const tx = new Transaction({ feePayer: sponsor.publicKey }).add(ix);
tx.sign(sponsor, freshWallet, eventData); // three signers, three reasons
```

The deliberate split: **all judgement lives in `buildBridgePlan`**, which is pure and
fully unit-tested offline. The instruction builder is mechanical Anchor plumbing — account
metas and the Borsh layout ported from Circle's own program sources, not re-derived.

Three things about that call that are easy to get wrong:

- **The fee payer is the sponsor, not `plan.owner`.** It is a separate parameter for that
  reason. The fresh wallet holds zero SOL and the user's wallet must never fund it — see
  [ADR-0004](../../docs/adr/0004-fresh-recipient-wallet-strategy.md). `owner` appears as a
  non-writable signer; the sponsor appears as `event_rent_payer`, writable.
- **`messageSentEventData` must be a fresh keypair per burn**, and must co-sign. The CCTP
  program allocates its `MessageSent` account at that address, so reusing one collides
  with the previous burn.
- **No compute-budget instruction is needed.** The whole burn measured 44,232 of the
  200,000 default compute units in devnet simulation.

## What is verified, and what is not

`buildDepositForBurnWithHookInstruction` is **implemented**. A read-only devnet
`simulateTransaction` (`sigVerify: false`, nothing signed, nothing burned) returned
`err: null` in 44,232 CU, with the 18-account layout accepted, every PDA resolved, the
Borsh payload decoded, and — the one that mattered for ADR-0004 — **a sponsor fee payer
distinct from the burn authority accepted.** The full log is in the module doc comment of
[`src/bridge.ts`](src/bridge.ts) and in
[OQ-2](../../docs/03-open-questions.md#oq-2--can-we-build-and-land-depositforburnwithhook-from-solana-).

**A clean simulation is not a landed burn.** Still unverified: whether a submitted burn
lands, whether Iris attests, whether the `cctp-forward` hook actually credits HyperCore,
and the end-to-end latency. `FlowEngine.submitBridge` in `apps/orchestrator` assembles and
sends the transaction; it has never been run against a cluster.

Tracked as **OQ-2** (⏳ partial) in
[`docs/03-open-questions.md`](../../docs/03-open-questions.md).

## Unverified constants

The **testnet** `CctpForwarder` address (`0x02e39…E2a2`) came from Circle's
Arbitrum-Sepolia how-to rather than from a reference page. The `CoreDepositWallet` it
calls is doc-sourced in the same way and we hold no constant for it at all. Re-confirm on
a HyperEVM testnet explorer before any run — **OQ-3**.

**That check was attempted on 2026-11-27 and could not be completed:**
`https://rpc.hyperliquid-testnet.xyz/evm` did not answer at all (HTTP 000, a connection
failure rather than a node error). So these addresses are still doc-sourced, and they are
what `mintRecipient` and `destinationCaller` point at — the one mistake in this package
whose failure mode is permanent loss. Find a working RPC or an explorer API, then run
`spikes/03-verify-forwarder.ts`. Until then, **do not run a testnet bridge.**

## Constants

| Name                     | Value                                          | Source confidence |
| ------------------------ | ---------------------------------------------- | ----------------- |
| Solana CCTP domain       | 5                                              | VERIFIED          |
| HyperEVM CCTP domain     | 19                                             | VERIFIED          |
| `MessageTransmitterV2`   | `CCTPV2Sm4AdWt5296sk4P66VBZ7bEhcARwFaaS9YPbeC` | VERIFIED          |
| `TokenMessengerMinterV2` | `CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe` | VERIFIED          |
| `CctpForwarder` mainnet  | `0xb21D281DEdb17AE5B501F6AA8256fe38C4e45757`   | VERIFIED          |
| `CctpForwarder` testnet  | `0x02e39ECb8368b41bF68FF99ff351aC9864e5E2a2`   | **UNVERIFIED**    |
| Fast Transfer threshold  | 1000                                           | VERIFIED          |
| Testnet transfer cap     | 1000 USDC                                      | VERIFIED          |

All live in [`@lethe/config`](../config/README.md) with inline sources.

## Tests

```bash
pnpm vitest run packages/cctp
```

Offline and deterministic — byte layouts, fee arithmetic, address padding, and the
fund-safety invariants. Network behaviour is exercised in
[`spikes/`](../../spikes/README.md), never in CI.
