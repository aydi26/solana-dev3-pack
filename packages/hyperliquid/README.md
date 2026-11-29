# @lethe/hyperliquid

**PREFLIGHT, STEP 6 — POLL, and STEP 7 — FORWARD.** The safety check that gates every
burn, the wait that tells you the deposit actually landed, and the transfer that gets the
USDC out of the relay.

| Concern          | Implemented?                                                                           |
| ---------------- | -------------------------------------------------------------------------------------- |
| PREFLIGHT        | ✅ `preflightRecipient`, `tryPreflightRecipient`                                       |
| Step 6 · POLL    | ✅ `waitForCredit`, `getAccountValue`                                                  |
| Step 7 · FORWARD | ✅ `usdSend` — **accepted on Hyperliquid testnet; destination credited** (**OQ-5** ✅) |

Step 7 is the EIP-712 `usdSend` to the user's destination. It lives in
[`src/usdsend.ts`](src/usdsend.ts), is called by the orchestrator through a **static
import**, and its digest is pinned against Hyperliquid's published test vector. **It has
moved money**: accepted repeatedly on testnet via the filler route, which uses this same
code and the same key slot, with the destination's `withdrawable` rising each time.

**Two prerequisites that look like bugs when you hit them**, both found the hard way:

- **`usdSend` spends the perp balance** (`withdrawable`), not spot. USDC that arrived in
  spot needs a `usdClassTransfer` with `toPerp: true` first, or the balance reads zero and
  the sender appears unfunded.
- **The destination must already exist** on the network you are sending on. Hyperliquid
  refuses an account it has never seen, and keeps 1 USDC of the first inbound transfer as
  the activation fee.

Still unmeasured: the **mainnet** EIP-712 domain. `chainId` 421614 and
`signatureChainId: "0x66eee"` are the **testnet** values. `usdSend` refuses mainnet by
design until a run is recorded, so this stays unknown on purpose rather than by accident.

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

**Where this constraint actually bites is the relay.** It used to be presented as the
reason a demo needed two paths: a genuinely fresh destination cannot be shown on testnet.
Under [ADR-0008](../../docs/adr/0008-adopt-the-orchestrated-seven-step-pipeline.md)'s
premise that is not the product — the destination is an account the user already trades
from on mainnet, so the rule is satisfied for free. The **relay** is the one genuinely
new account, and it must be pre-activated on Hyperliquid **mainnet** before Circle will
deposit to it, even during a devnet rehearsal. See
[the runbook](../../docs/04-demo-runbook.md), which now has one path.

`queryOwnNetwork: true` overrides the routing. It exists for spikes that want to
measure testnet behaviour directly. **Never set it in the product flow.**

## API

```ts
import { preflightRecipient, tryPreflightRecipient } from "@lethe/hyperliquid";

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

`proof` is a `PreflightProof`, and `@lethe/cctp`'s `buildBridgePlan` **requires**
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

| Field           | Our use                                                                                                              |
| --------------- | -------------------------------------------------------------------------------------------------------------------- |
| `userExists`    | **The gate.** False → throw, no proof, no burn.                                                                      |
| `isSanctioned`  | Hard stop.                                                                                                           |
| `userHasSentTx` | False → account is fresh → it owes the 1 USDC activation fee, which `@lethe/cctp` deducts from the displayed credit. |
| `fee`           | Informational.                                                                                                       |

A response missing `userExists` is an error, not a default. Defaulting to `false` would
be a confusing refusal; defaulting to `true` would be fund loss.

## Failure messages are part of the product

When preflight fails, the error text tells the user what to actually do — including
the testnet-needs-mainnet rule, which is otherwise baffling. Do not shorten these
messages. Somebody reading one at 3 a.m. with ten dollars on the line is the audience.

## Waiting for the credit — step 6

A successful Solana burn is **not** a successful deposit. Step 5 (BRIDGE) ends with USDC
burned and a Circle attestation in flight; whether HyperCore credits the recipient is a
separate question, answered 15–30 seconds later by polling.

```ts
import { getAccountValue, waitForCredit } from "@lethe/hyperliquid";

const baseline = await getAccountValue(recipient, { network });
// ... run step 5 ...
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

In the seven-step pipeline, poll the **relay** at step 6 and the user's destination after
step 7 — two different accounts, and `baseline` matters for both.

Note the unit mismatch this module exists to absorb: the info API is a trading API and
returns **decimal strings in whole USDC** (`"9.78"`), while everything in this repo is
`bigint` base units. `decimalUsdcToBaseUnits` converts without ever touching a float, and
**truncates rather than rounds** — over-reporting a balance by one base unit is worse than
under-reporting.

Declaring success at the burn is wrong in both directions. It over-reports when the
forwarding step fails, and it under-sells a working demo: watching the balance tick up on
the destination is the moment the flow becomes believable to an audience.

## Forwarding the credit — step 7

Steps 5 and 6 leave the user's USDC in the **relay's** HyperCore account, which is
the worst possible place for it. `usdSend` is what gets it out.

```ts
import { usdSend } from "@lethe/hyperliquid";

const result = await usdSend({
  network: "devnet",
  destination: userAccount, // the account the user trades from
  amount: 5_000_000n, // base units, as everywhere else
  privateKey: relayEvmKey, // secp256k1 — an EVM key, not a Solana keypair
});

result.raw; // the /exchange response, verbatim
result.digest; // the EIP-712 digest that was signed
result.request; // exactly what went on the wire, nonce included
result.check; // the preTransferCheck that gated the send
```

`{"status":"err"}` throws `UsdSendFailedError` with the server's own words in the
message and the envelope in `detail.raw`. That text is the only diagnostic a
rejected action produces — a stale nonce, a thin balance and a bad signature all
arrive the same way — so it is never summarised away.

### Why it does not call `preflightRecipient`

It calls `preTransferCheck` directly and refuses on `userExists: false` or
`isSanctioned: true`. The gate has no bypass. But the preflight above would be the
wrong gate, for three reasons worth stating so nobody "fixes" it:

1. `preflightRecipient` queries the **mainnet** info API on a devnet run, because
   Circle's sandbox enforces mainnet existence. No Circle here — a testnet
   `usdSend` credits a _testnet_ account.
2. It passes the recipient as its own `source`. We have a real sender, and naming
   it is what makes the returned `fee` mean anything.
3. Its failure text explains that a CCTP burn would vanish. True for step 5,
   misleading here: this is a readable error and the relay keeps the funds.

### The EIP-712 part, and how it was verified

`usdSend` is a _user-signed_ action: EIP-712 typed data over secp256k1, POSTed to
`/exchange`. We build the digest by hand — `ethers` and `viem` are both too heavy
for a client that has to stay importable from a browser bundle, and the encoding
is four keccak calls. The price of that is a failure mode with no error message:
a wrong digest yields a valid signature _by some other key_, and the server says
only that that key must deposit first.

So it is pinned three ways, in `usdsend.test.ts`:

| Check                                                                                                                                      | What it rules out                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------- |
| Reproduces the published `test_sign_usd_transfer_action` vector from Hyperliquid's Python SDK — same key, same message, same `r`, `s`, `v` | every encoding error at once, against `eth_account` |
| Recovers the signer's address from that signature and our digest                                                                           | a digest that merely happens to be self-consistent  |
| `keccak256("")` and the `EIP712Domain` type hash published in Solady, solbase and OpenZeppelin                                             | a SHA3-vs-keccak mix-up, a wrong domain type string |

And it is confirmed by the server itself: a `usdSend` signed with a random
unfunded key comes back as `"Must deposit before performing actions. User: 0x…"`
naming **the address we derived locally**. Hyperliquid recovered our signer from
our digest. That probe costs nothing and is worth repeating whenever the encoding
is touched.

### `signatureChainId` is not the network

The one real trap. `signatureChainId` is the chain the _wallet_ thinks it is
signing for; Hyperliquid's own SDK hardcodes `0x66eee` on both networks and
comments that it "can be any chain", while the web frontend sends `0xa4b1`. What
stops a testnet signature replaying on mainnet is `hyperliquidChain`, the string
_inside_ the signed struct. The only invariant is

```
domain.chainId === Number(action.signatureChainId)
```

so `usdSendDomain` derives one from the other rather than letting a caller pass
both and desync them. `hyperliquidChain` comes from `network` and is never taken
from a caller.

**Mainnet throws.** Not because the encoding is unknown — it is network-agnostic
and tested for both — but because nothing here has run on mainnet and OQ-6 is
still open. Record a mainnet run in `docs/03-open-questions.md` before removing
the guard.

### Lower-level pieces

`signUsdSend` builds and signs without touching the network; `postExchange` posts
a signed request and returns the body verbatim. Together they are what a spike
uses to probe a destination the product gate refuses — which is OQ-5's original
question. `postExchange` is never retried: the action carries a nonce, and a
retry after a timeout is indistinguishable from a success we did not see. Re-read
the balance instead.

### Still unverified

Nothing below can be answered without a funded relay account:

- whether `usdSend` charges a fee, and whether it comes out of the transfer —
  `preTransferCheck` returns a `fee` field, and step 7 surfaces it in
  `result.check` without interpreting it. One observation so far: on testnet a
  destination that does **not** exist reports `fee: "1.0"`, which is the
  activation fee, not a transfer fee. What an existing destination reports is
  the number that matters and it needs a funded run;
- whether there is a minimum transfer, so no minimum is enforced;
- the rate limit a rotating relay pool would hit;
- how fast `clearinghouseState` reflects the credit. `spikes/05-hypercore-usdsend.ts`
  measures it with `waitForCredit`.

## Dependencies

`@lethe/config`, plus `@noble/curves` and `@noble/hashes` for step 7's signature.
Both are already in the lockfile via `@solana/web3.js`, both are zero-dependency
and browser-safe, and between them they are ~90 kB against ethers' ~1 MB. The
rule they are an exception to still holds: **no wallet library in this package.**

## Endpoints

| Network | URL                                   |
| ------- | ------------------------------------- |
| mainnet | `https://api.hyperliquid.xyz`         |
| testnet | `https://api.hyperliquid-testnet.xyz` |

`/info` for reads, `/exchange` for `usdSend`. Requests are `POST` with a JSON body
and a 10-second timeout. A transport failure throws — it never degrades to
"probably fine".

## Tests

```bash
pnpm vitest run packages/hyperliquid
```

Fully offline: `fetch` is injected, so every branch including timeouts and malformed
responses is covered without a network. Real-network behaviour is exercised in
[`spikes/05-hypercore-usdsend.ts`](../../spikes/README.md).
