# @lethe/orchestrator

**Steps 2 and 4–7 of the pipeline**, and the builder of steps 1 and 3 for the browser.
The component that makes this a product rather than a sequence of manual transactions.

**It has moved USDC — on one of its two routes.** With `LETHE_SETTLEMENT=filler` the engine
has driven complete flows on devnet, paying a destination on Hyperliquid testnet from a
single user signature ([ADR-0011](../../docs/adr/0011-filler-settlement-route-for-devnet.md),
[ADR-0012](../../docs/adr/0012-filler-direct-delivery.md)). With the default
`LETHE_SETTLEMENT=cctp` **no flow has ever completed**: step 3 fails on devnet (**OQ-1**)
and no burn has landed (**OQ-2**).

So where this file describes the CCTP path, read "wired, not live-verified". The evidence
that exists, and what is still missing, is in
[`docs/03-open-questions.md`](../../docs/03-open-questions.md).

**`isHardwareBacked` is false everywhere this runs today**, which means whoever operates
this process can read the depositor→destination mapping. Do not describe a `mock`-mode run
as protected by hardware.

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

The user signs two transactions in **one** wallet approval — this service builds both of
them, see `POST /v1/flows/:flowId/transactions` below. Everything else happens here.

They stay two transactions on chain, and steps 4 and 5 stay two more. That is four, it is
the floor, and
[ADR-0010](../../docs/adr/0010-four-on-chain-transactions-is-the-floor.md) records why
each merge is refused.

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

Five pipeline endpoints plus a devnet-only faucet. Keep it this small.

| Endpoint                              | Step          | Implementation                                         |
| ------------------------------------- | ------------- | ------------------------------------------------------ |
| `POST /v1/intent`                     | 2             | [`src/intent.ts`](src/intent.ts)                       |
| `POST /v1/flows/:flowId/transactions` | builds 1 + 3  | [`src/user-transactions.ts`](src/user-transactions.ts) |
| `POST /v1/flows/:flowId/submit`       | submits 1 + 3 | same                                                   |
| `POST /v1/flows/:flowId/start`        | 4–7           | [`src/engine.ts`](src/engine.ts)                       |
| `GET /v1/flows/:flowId`               | status        | [`src/store.ts`](src/store.ts)                         |
| `POST /v1/faucet`                     | —             | [`src/faucet.ts`](src/faucet.ts)                       |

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

### `POST /v1/flows/:flowId/transactions` — build steps 1 and 3

```jsonc
// request
{ "depositor": "7Kq2…" }               // wallet A, base58 — the only signer of both

// response
{
  "flowId": "f_01J…",
  "freshWallet": "7Kq2…",
  "depositor": "7Kq2…",
  "transactions": [
    {
      "step": "deposit",               // step 1
      "version": "legacy",             // or "v0" — which deserialiser to use
      "transactionBase64": "…",
      "sendTo": "base",
      "requiredSigners": ["7Kq2…"],
      "amount": "5600000",             // base units, as a string
      "recentBlockhash": "…",
    },
    { "step": "redistribute" },        // step 3, same shape
  ]
}
```

Built from the flow record, never from the request: the step 3 transfer is addressed to
the `freshWallet` the record holds, so a client cannot redirect it. **Usually two
entries, sometimes one** — the DEPOSIT is omitted once its signature is on the record,
because returning it again on the retry path below would deposit the user's USDC twice.

The browser is deliberately not allowed to call `payments.magicblock.app` itself: that
CORS policy is unverified and a CORS failure on demo day cannot be fixed in a shipped
bundle, and proxying keeps any third-party base URL out of the JavaScript visitors
download. Implementation: [`src/user-transactions.ts`](src/user-transactions.ts).

### `POST /v1/flows/:flowId/submit` — submit them, DEPOSIT first

```jsonc
// request — `deposit` is optional ONLY on the retry path below
{ "deposit": "<signed base64>", "redistribute": "<signed base64>" }

// 200
{ "flowId": "f_01J…", "deposit": "sig…", "redistribute": "sig…", "depositSubmittedNow": true }
```

The order is not a preference. The REDISTRIBUTE moves wallet A's private rollup balance,
which does not exist until the DEPOSIT has landed, so the deposit is submitted, confirmed
on the base layer (45 s budget), and only then is the transfer sent. Both signatures are
written to the record as they are obtained — persist before you act.

Two refusals carry their own codes because a client fixes them with a signature rather
than with a human:

| Status | `error`               | What it means and what to do                                                                                                                                            |
| -----: | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|    409 | `blockhash_expired`   | Step 3 went stale while step 1 confirmed. Nothing moved twice. Ask for the transactions again — the response carries the REDISTRIBUTE alone — sign it, submit it alone. |
|    504 | `deposit_unconfirmed` | Step 1 was submitted and did not confirm in time; step 3 was deliberately not sent. Check the signature before deciding anything.                                       |
|    409 | `flow_conflict`       | Already past step 3, expired, failed, or a second DEPOSIT for a flow that has one.                                                                                      |

### `POST /v1/flows/:flowId/start` — kicks off steps 4–7

Called once the user has submitted the redistribute. The orchestrator drives steps 4–7,
and immediately before the burn it checks that the fresh wallet really holds the USDC —
on the **base layer**, in the associated token account `depositForBurnWithHook` debits.

That check used to read the rollup-side private balance instead, which needs the
challenge → sign → login handshake and so put the pipeline's only auth-gated call on the
critical path of every transfer (**OQ-1**; `POST /v1/spl/login` answered 422 on
2026-11-27). The base-layer read needs no bearer token and catches a failed UNSHIELD as
well as a missing REDISTRIBUTE.

### `GET /v1/flows/:flowId` — status

Returns the current step, signatures so far, and the funds location — the same
`FundsLocation` union `@lethe/core` already defines. The UI polls this.

### `POST /v1/faucet` — devnet test funds

Not part of the pipeline. It exists so that trying Lethe does not begin with an
errand: a new wallet needs devnet SOL for fees and devnet USDC to move, and this
endpoint is both, from one button.

Implementation: [`src/faucet.ts`](src/faucet.ts). Tests:
[`src/faucet.test.ts`](src/faucet.test.ts) — 68 of them, all offline.

```jsonc
// request
{ "address": "7Kq2…" }                 // Solana pubkey, base58

// 200
{
  "sol": "0.1",                        // SOL actually sent; "0" if the leg was skipped
  "usdc": "10",                        // LETHE_FAUCET_USDC_AMOUNT; 10 by default
  "solSignature": "…",                 // null when the SOL leg did not run
  "usdcSignature": "…",                // always present on a 200
  "remaining": "490",                  // treasury USDC left, floored to whole USDC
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
The faucet transfers from a pre-funded treasury wallet. That pot is finite, which
is why every success reports `remaining` — the UI can show it draining.

Three things put USDC into it, in ascending order of how much work they are:

| Source                                                   | What it costs you                     |
| -------------------------------------------------------- | ------------------------------------- |
| [`pnpm faucet:reclaim`](#pnpm-faucetreclaim---recycling) | one command, no account               |
| [the top-up bot](#the-top-up-bot)                        | a Circle API key, upgraded to mainnet |
| [faucet.circle.com](https://faucet.circle.com) by hand   | a browser visit every two hours       |

**Reclaim first.** Devnet USDC is not consumed by testing, so most of what the
faucet hands out is still sitting in a wallet whose keypair you already have.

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
- **A claim is 10 USDC, not 25.** `MIN_FLOW_AMOUNT` is 5, so 10 is two complete
  minimum flows with headroom — or one plus the 1 USDC HyperCore activation fee
  and change. The old 25 funded five minimum flows per claim, which made a
  500 USDC pot 20 claims instead of 50. Override with
  `LETHE_FAUCET_USDC_AMOUNT`.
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
  per claim          10 USDC + 0.1 SOL, once per address per 3600s
  SOL source         cluster airdrop only — 0.00204428 SOL per claim

  SOL balance        1.98 SOL
  USDC balance       190 USDC

  claims served      1 to 1 address(es)
  USDC dispensed     10 USDC

  claims remaining   ~19   (limited by USDC)
                       USDC covers 19, SOL covers 966

Top-up bot

  target             200 USDC — skips while the treasury is at or above it
  cadence            one attempt per 8640s at most (floor 3600s, Circle published 10/day/account)
  state file         /home/me/lethe/.lethe/faucet-topup.json

  last attempt       2026-11-27T09:14:02.511Z
  last claim         2026-11-27T09:14:02.511Z
  next eligible      2026-11-27T11:38:02.511Z
  total claimed      20 USDC over 1 drip(s)
  last X-Request-Id  6f1a4c2e-0b3d-4e5f-8a9b-1c2d3e4f5a6b

Refill by hand

  USDC  pnpm faucet:reclaim --dir .lethe/wallets
        Sweep spent test wallets back. Devnet USDC is not consumed by
        testing — only the step 5 burn destroys it — so this is usually
        the cheapest source there is. Dry run by default.

        https://faucet.circle.com → Solana Devnet → the treasury pubkey
        20 USDC per request, one every 2 hours per address. At 10 USDC per
        claim that is 2 claims per request.
  SOL   https://faucet.solana.com → paste the treasury pubkey
        `solana airdrop` against the public devnet RPC is no longer served,
        and Circle's web faucet does not dispense native SOL at all.
```

Read-only; signs nothing, and never reads `CIRCLE_API_KEY` at all. `--json` for
scripting. Lives in [`src/faucet-status.ts`](src/faucet-status.ts) rather than
`apps/cli` because it is an orchestrator operations tool, not part of the demo
flow.

### The top-up bot

An optional loop inside this process that refills the treasury from Circle's
authenticated faucet API, so that assembling a pot is not two days of visiting a
web page every two hours.

Implementation: [`src/faucet-topup.ts`](src/faucet-topup.ts). Tests:
[`src/faucet-topup.test.ts`](src/faucet-topup.test.ts) — 42, all offline,
`fetch` injected.

```http
POST https://api.circle.com/v1/faucet/drips
Authorization: Bearer <PREFIX:ID:SECRET>
X-Request-Id: <uuid v4>
Content-Type: application/json

{ "address": "<treasury pubkey base58>", "blockchain": "SOL-DEVNET",
  "usdc": true, "native": true }

204 No Content   success, empty body, X-Request-Id header
400              { "code": <int>, "message": "<string>" }, X-Request-Id header
403              in practice: the account has not been upgraded to mainnet
```

`native: true` matters more than it looks. `requestAirdrop` answers 410 on the
public devnet RPC, **and Circle's web faucet dispenses no native SOL at all** —
its Solana entry offers USDC and EURC only. This endpoint is therefore the only
programmatic source of devnet SOL we have. It is a thin one: 0.01 SOL per drip
against the 0.1 a claim hands out, so SOL still mostly comes from
[faucet.solana.com](https://faucet.solana.com).

#### You need a Circle API key, and the key needs an upgraded account

Circle's own page says it plainly: **"Calling the `/v1/faucet/drips` API requires
upgrading to mainnet."** A plain testnet developer account answers **403** to
this endpoint with any key — restricted, standard, or absent — even though only
400 is documented. That is the single most likely thing to go wrong, so the bot
says so in the failure message rather than leaving you to find out.

What the upgrade actually involves, from Circle's own (since-deleted)
documentation:

> Within your Circle Developer Account, click **UPGRADE TO PROD**. You'll be
> directed to select whether you want to upgrade **as an individual or a
> business**. […] Confirm personal information; Pricing and payment; Account
> security; Accept Terms! Once your information is submitted, you'll receive
> access to Circle's Production environment **within minutes**.

So: **not onerous.** No legal entity required — individual is an explicit
option — no business website, no application form, no review period. It does ask
for personal information and a payment method, and new users are sanctions-
screened. Circle Wallets pricing is free below 1000 monthly active wallets, so a
faucet bot costs nothing: you are attaching a card, not spending on it.

If you would rather not hand Circle a payment method for a devnet convenience,
that is a reasonable call. `pnpm faucet:reclaim` plus the web faucet needs no
account at all and recovers more USDC than the bot pulls in. Leave
`CIRCLE_API_KEY` empty and the bot logs one line at boot explaining itself.

#### The rate limit, as far as it can be established

| Claim                                            | Status                                 |
| ------------------------------------------------ | -------------------------------------- |
| Ten requests per developer **account** per 24 h  | documented, then **deleted** by Circle |
| ~20 USDC + 0.01 SOL per drip on `SOL-DEVNET`     | same deleted page                      |
| A 429 response for this endpoint                 | **not** declared in Circle's spec      |
| A `Retry-After` header anywhere in Circle's docs | **zero** occurrences                   |
| "5–10 claims per day per key"                    | hearsay; no first-party source         |

Note the unit on the real figure: per _account_, not per key and not per
address. Rotating keys inside one account buys nothing, and requesting to
several addresses you control draws on the same budget.

The live API reference states no limit at all. So the bot is built for a limit
it cannot see:

- **Default interval 8640s** = `86400 / 10`, the published budget spread evenly.
- **Hard floor 3600s.** `LETHE_FAUCET_TOPUP_INTERVAL_SECONDS` can raise it and
  cannot lower it; a smaller value is clamped up rather than rejected, because a
  config typo must not be able to produce a request loop.
- **`Retry-After` honoured** when present, clamped up to the floor. It probably
  never will be present.
- **Exponential backoff on every refusal, including 400.** A 400 means Circle
  refused on the merits, and hammering that is abuse rather than resilience.
- **Stops after `LETHE_FAUCET_TOPUP_MAX_FAILURES`** (default 5) and says why.

#### Boundaries it does not cross

- **It never touches the captcha on `faucet.circle.com`.** No browser, no
  captcha-solving service, no HTML scraping, no fallback of any kind. That
  captcha is an anti-abuse control on a shared free resource; the authenticated
  API is the sanctioned path, and when the API is unavailable the bot **reports
  and stops**. If a change to this module starts to look like a workaround for
  the captcha, the answer is still "report and stop".
- **It never claims when it does not need to.** The treasury balance is read
  first and a balance at or above `LETHE_FAUCET_TOPUP_TARGET_USDC` skips the
  drip entirely. A faucet claim you did not need is one someone else could have
  had.
- **It never logs the key**, not even truncated, and it is not in the state file
  either. There are tests for both.
- **It never holds key material.** It needs the treasury _pubkey_: it reads a
  balance and asks Circle to send money to an address. No signing, so no
  keypair.
- **Devnet only.** Hard guard, like the handler.

#### Durable state

`.lethe/faucet-topup.json`, atomic writes, the same pattern as the claim store
and the flow store. Last attempt, last success, next eligible attempt,
consecutive failures, drips, total claimed, last `X-Request-Id`, last error.

The cooldown lives in that file rather than in memory, which is the whole point:
a process that forgets its cooldown on restart is a process that asks Circle for
money every time you edit a source file. `pnpm faucet:status` reads the same
file.

`totalClaimedUsdc` is `drips × 20 USDC` — **expected, not measured.** A 204
carries no body, so the bot cannot know what arrived; the treasury balance on
the next pass is the truth, and `faucet:status` prints both next to each other.

#### Wiring

Started last in the boot sequence, after the socket opens, because an operator
convenience that talks to a third party must never delay the moment the pipeline
accepts work.

```ts
const topupBot = startDevnetTopupBot({
  network: config.network,
  solanaRpcUrl: config.solanaRpcUrl,
});
// returns null — with a logged reason — when it is not going to run
```

### `pnpm faucet:reclaim` — recycling

**Devnet USDC is not consumed by testing.** Steps 1–4 move it: wallet A's
balance becomes an ephemeral balance, becomes a different ephemeral balance,
becomes wallet B's base-layer balance. Only **step 5, the CCTP burn, actually
destroys it.** So every test run that stops before the burn — which is most of
them, because the UI and steps 1–4 are what you iterate on — leaves its USDC
sitting in a wallet B whose keypair is already on disk at `.lethe/wallets/`.

Recovering that is worth more than the top-up bot. 20 USDC every two hours is a
trickle; one reclaim pass over a day's testing is most of a pot back.

Implementation: [`src/faucet-reclaim.ts`](src/faucet-reclaim.ts), CLI in
[`src/faucet-reclaim-cli.ts`](src/faucet-reclaim-cli.ts). Tests:
[`src/faucet-reclaim.test.ts`](src/faucet-reclaim.test.ts) — 28, all offline.

```bash
pnpm faucet:reclaim --dir .lethe/wallets             # dry run — the default
pnpm faucet:reclaim --dir .lethe/wallets --execute   # actually sweep
pnpm faucet:reclaim ./wallet-b-7Kq2mN4x.json --execute
```

| Option                  | Effect                                                            |
| ----------------------- | ----------------------------------------------------------------- |
| `--dir <path>`          | sweep the immediate `*.json` children of `<path>`. Not recursive. |
| `--execute`, `--yes`    | actually move funds. Without it, nothing moves.                   |
| `--dry-run`             | the default, stated explicitly for scripts.                       |
| `--keep-token-accounts` | leave emptied token accounts open, forgoing their rent.           |
| `--json`                | machine-readable output.                                          |

What it does per wallet, in one transaction: `TransferChecked` the USDC to the
treasury's token account, `CloseAccount` the now-empty ATA with its ~0.00204 SOL
of rent going straight to the treasury, then `SystemProgram.transfer` the surplus
SOL. One transaction per wallet, not one for all of them — a wallet can only sign
for itself, and batching would let one bad account fail the whole pass.

#### The five rules it is built to

1. **Dry run by default.** Nothing moves without `--execute`. The default output
   is a plan, which is also the only sensible thing to read before letting
   something sweep eight wallets.
2. **It never touches a wallet it was not given.** Paths and directories come
   from the command line. There is no filesystem scan and no walking up from the
   cwd. A named directory expands to its immediate `*.json` children and no
   deeper — "sweep everything under here" is how you accidentally sweep a real
   keypair that happened to be filed nearby.
3. **Each wallet pays its own way.** The wallet being swept is the fee payer and
   the sole signer, so rule 4 of [`CONTEXT.md`](../../CONTEXT.md) holds by
   construction rather than by review.
4. **The rent-exempt minimum is respected.** The SOL sweep leaves the wallet at
   `getMinimumBalanceForRentExemption(0)` plus two signature fees of headroom,
   never at zero. Below that threshold it sweeps nothing and says so; dust under
   four signature fees is left alone unless the transaction is happening anyway
   for the USDC, in which case the fee is already sunk and the surplus rides
   along free.
5. **A token account is closed only when it is empty** — and the SPL program
   enforces that independently of anything this code believes, so a short
   transfer reverts the whole transaction rather than stranding a remainder in a
   dead account.

#### Devnet only, and this one is not just hygiene

A sweep writes a **public** transaction from wallet B to the treasury. On devnet
that is play money and nobody cares. On mainnet it would be a privacy leak: it
links every swept wallet B to one well-known address, which is precisely the
edge this product exists not to create. See
[ADR-0004](../../docs/adr/0004-fresh-recipient-wallet-strategy.md) and
[the privacy model](../../docs/02-privacy-model.md). The guard is a product
requirement, not a formality.

#### What it reports

Per wallet: what was found, what was swept, and what was skipped with the
reason. A wallet with no token account is skipped cleanly. A keypair that will
not load is skipped, not fatal. A sweep that fails is reported against that
wallet and the pass continues; the exit code is non-zero so a script notices.

### What the operator has to provide

Per claim the treasury spends **10 USDC** and either ~0.00204 SOL (airdrop path:
transfer fee plus token-account rent) or ~0.102 SOL (fallback path).

| Resource    | Where it comes from                                           | Rate                                           | 1 claim costs    |
| ----------- | ------------------------------------------------------------- | ---------------------------------------------- | ---------------- |
| devnet USDC | `pnpm faucet:reclaim`                                         | whatever testing left behind                   | **~0 net**       |
| devnet USDC | `/v1/faucet/drips` via the bot                                | 20 USDC per drip, ~10 drips/day/account        | **0.5 drips**    |
| devnet USDC | [faucet.circle.com](https://faucet.circle.com), Solana Devnet | 20 USDC per request, one request per 2 h       | **0.5 requests** |
| devnet SOL  | [faucet.solana.com](https://faucet.solana.com)                | 2 requests per 8 h, more with a GitHub sign-in | ~0.002 or ~0.102 |

#### Hand-seeding, if that is all you have

20 USDC every two hours, 10 USDC per claim — so **one request buys two claims**,
and one hour of cooldown buys one. That is half of what the old 25 USDC claim
cost:

| Treasury USDC | Claims | Circle requests | Wall-clock to assemble | Was (at 25/claim) |
| ------------: | -----: | --------------: | ---------------------- | ----------------- |
|            50 |      5 |               3 | ~4 h                   | 2 claims          |
|           100 |     10 |               5 | ~8 h                   | 4 claims          |
|           200 |     20 |              10 | ~18 h                  | 8 claims          |
|           500 |     50 |              25 | ~48 h                  | 20 claims         |

#### How much seed USDC we actually need

With 10 USDC claims **and** recycling, the question changes shape. The treasury
no longer has to cover every test that will ever run — only the USDC in flight at
any moment, plus whatever genuinely burns:

```
seed = (claims in flight at once × 10) + (end-to-end burns before the next refill × 10)
```

Everything in the first term comes back the moment you run reclaim, because
steps 1–4 move USDC rather than consuming it. Only the second term is a real
expense, and it is one 10 USDC claim per _successful_ step-5 burn.

So for a realistic hackathon shape — up to ten wallets funded at once, five full
end-to-end demos between refills:

| Need                               | USDC | Circle requests | Wall-clock |
| ---------------------------------- | ---: | --------------: | ---------- |
| 10 claims in flight, recycled      |  100 |               5 | ~8 h       |
| \+ 5 real burns of headroom        |  150 |               8 | ~14 h      |
| comfortable, rarely think about it |  200 |              10 | ~18 h      |

**150 USDC is the number**, against 500 before this change. Eight web-faucet
requests instead of twenty-five, and well under one day of the bot's published
allowance. The UI-and-steps-1–4 work that makes up most of the testing is
self-sustaining: run `pnpm faucet:reclaim --execute` at the end of a session and
the pot comes back.

SOL is comfortable either way: 2 SOL is ~980 claims on the airdrop path, ~19 on
the fallback path, and reclaim returns most of it. One or two visits to the
Solana faucet covers it.

Setup, once:

```bash
# 1. a dedicated keypair, outside the repo
solana-keygen new -o ~/.config/solana/lethe-faucet-treasury.json
solana-keygen pubkey ~/.config/solana/lethe-faucet-treasury.json   # copy this

# 2. SOL — https://faucet.solana.com, paste the pubkey.
#    `solana airdrop` against the public devnet RPC is no longer served.

# 3. USDC — https://faucet.circle.com, chain "Solana Devnet", same pubkey.
#    20 USDC per request, every 2 hours. Eight requests is 150 USDC, which is
#    enough — see the arithmetic above.

# 4. point the orchestrator at it
echo 'LETHE_FAUCET_TREASURY_KEYPAIR_PATH=~/.config/solana/lethe-faucet-treasury.json' >> .env

# 5. optional: let the bot keep it topped up. Needs a Circle account upgraded
#    to mainnet — see "You need a Circle API key" above.
# echo 'LETHE_FAUCET_TOPUP_ENABLED=true' >> .env
# echo 'CIRCLE_API_KEY=…' >> .env

# 6. confirm
pnpm faucet:status

# 7. at the end of a testing session, put it back
pnpm faucet:reclaim --dir .lethe/wallets            # look first
pnpm faucet:reclaim --dir .lethe/wallets --execute
```

The operator learns it has run dry four ways: `pnpm faucet:status` prints a
`DRY` warning at zero and `LOW` under five claims; the server logs
`treasury holds … USDC, a claim needs 10 … Refill it` on every refusal, naming
reclaim first; the top-up bot's state says whether it is still trying; and the
UI's `remaining` counts down to `0` in front of the user.

## Non-negotiable requirements

1. **Persist before you act.** Write the flow record — amount, destination, relay, step
   reached, signatures — to durable storage _before_ each step, and resume on restart.
   This is OQ-6 candidate (1) and it is mandatory, not optional. A crash between steps 3
   and 7 must be recoverable. _Implemented in [`src/store.ts`](src/store.ts) +
   `FlowEngine.resumeAll`; never tested against a real crash mid-burn._ Note what is
   **not** persisted: the fresh keypair, because it is re-derived from `(measurement,
flowId)`.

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
   external action on `flowId` + step. _Two independent guards implemented: an in-memory
   driver map, so a second HTTP call joins the running flow; and the store's `claimStep`,
   so even a second process cannot re-run a succeeded step._ The same rule governs the
   client side of steps 1 and 3: the DEPOSIT is dropped from the rebuilt response once its
   signature is on the record, because a retry that re-deposits is the one mistake the
   user pays for twice.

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
import { buildDepositForBurnWithHookInstruction } from "@lethe/cctp"; // 5 BRIDGE
import { associatedTokenAddress } from "@lethe/cctp"; // the pre-burn gate
import { waitForCredit } from "@lethe/hyperliquid"; // 6 POLL
import { usdSend } from "@lethe/hyperliquid"; // 7 FORWARD
import { preflightRecipient } from "@lethe/hyperliquid"; // PREFLIGHT
```

All of them are imported **statically**, including `usdSend`. Resolving step 7 through a
dynamic `import()` behind a hand-written function type is how a field named
`privateKeyHex` came to be handed to a parameter named `privateKey`: it compiled, and it
would have thrown on the last step of the pipeline with the user's USDC already in the
relay. A static import makes that a `pnpm typecheck` failure.

What still has no on-chain evidence is not the code but the runs: **OQ-2** (a burn that
lands, not just a clean `simulateTransaction`) and **OQ-5** (a `usdSend` Hyperliquid
accepts). Both are spikes, not missing functions.

## Build order — all four steps are done

1. ✅ `POST /v1/intent` with PREFLIGHT and keypair generation. No funds move.
2. ✅ Durable flow store + resume, with `claimStep` so a second process cannot repeat a
   step and an `in-doubt` state that halts rather than replays. This is OQ-6's candidate
   (1).
3. ✅ Steps 4 and 6, on the existing client code.
4. ✅ Steps 5 and 7. What they are waiting on is spike evidence (**OQ-2**, **OQ-5**), not
   more code.

**So the remaining work in this directory is not code.** It is: fund a sponsor, run a
devnet flow, paste the output in
[`docs/03-open-questions.md`](../../docs/03-open-questions.md). Until then every claim
here is "wired, not live-verified", and the two places that would surprise you first are
`submitBridge` (never sent a transaction to a cluster) and `stepForward` (never reached
Hyperliquid).

## The cut line

If time runs out, **steps 6–7 are the first thing to drop**: have step 5 name the user's
destination directly in `hookData`. No relay, no pool, no EVM signer, no second key.

The cost is one specific, nameable leak — an observer learns that the destination account
was funded through the pool, and for how much — not the whole privacy property. See
ADR-0008, "the relay pool, and the irony of it". Know this trade before the night of the
28th, not during it.
