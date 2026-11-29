# Funding and credentials

Everything that must be **funded** or **credentialed** before the pipeline can run end to
end. A shopping list, not an argument.

Written for the repo owner, 48 hours out. [`ONBOARDING.md`](../ONBOARDING.md) says who
gets each item and what is currently broken; this file says **how much, what it costs,
how long it takes, and what fails without it.** Where the two overlap, onboarding is the
narrative and this is the invoice.

**Short version.** Nothing in this project deploys a contract, so nothing needs a
deployment faucet. What needs funding is **three Solana keypairs and one HyperCore
account.** Everything on devnet is free and rate-limited instead of priced.

**Updated 2026-11-29 — the real-money item is no longer required for a demo.** This page
was written for the CCTP route, whose relay must exist on Hyperliquid **mainnet** before
Circle will deposit to it. The **filler route** ([ADR-0011](adr/0011-filler-settlement-route-for-devnet.md))
needs nothing on mainnet: a filler funded on Hyperliquid **testnet** and a destination that
exists there. Since that is the route that actually runs, read items 1–3 below as
**required for CCTP, optional for the demo.** The testnet funding has its own trap worth
repeating: the testnet faucet only serves addresses that have deposited on mainnet, so in
practice a teammate sends testnet USDC with `usdSend` — and `usdSend` spends the **perp**
balance, so USDC that lands in spot needs a `usdClassTransfer` first or INVENTORY reads
zero.

**And one non-monetary prerequisite that is now the most important line on this page:**
rehearse from a **wallet A the filler has never paid**. The scarcity documented below is
exactly what caused the team to recycle USDC back to wallet A, which wrote 9 transactions
linking the two accounts and contradicts the product's central claim on the ledger. See
[privacy model §3.6](02-privacy-model.md). Budgeting a fresh funded wallet A per rehearsal
is the cost of keeping that claim true.

---

## The list

Cost column: **free** means no money at all; **real** means mainnet funds leave your
wallet. Lead time is wall clock before you can use the thing, not effort.

| #   | Item                                 | Variable                             | Amount                           | Cost     | Lead time       | What breaks without it                                                      |
| --- | ------------------------------------ | ------------------------------------ | -------------------------------- | -------- | --------------- | --------------------------------------------------------------------------- |
| 1   | **Relay** activated on HL _mainnet_  | `LETHE_RELAY_POOL`                   | **1 USDC**, once                 | **real** | **hours**       | Circle refuses the hook **silently**. Funds gone, no revert. Worst item.    |
| 2   | Relay secp256k1 key                  | `LETHE_RELAY_EVM_KEY_SEALED`         | —                                | free     | with #1         | Step 7 refuses, so USDC stops at the relay — only its key can move it.      |
| 3   | ~2 USDC on a HyperCore account       | —                                    | **~2 USDC**                      | **real** | **hours**       | OQ-5 stays ❓ and the first live FORWARD is with a user's money.            |
| 4   | Wallet A devnet USDC                 | —                                    | ≥ 25 USDC                        | free     | **2–24 h**      | Steps 1–3 cannot start. Slowest free item.                                  |
| 5   | Wallet A devnet SOL                  | `SOLANA_KEYPAIR_PATH`                | ~2 SOL                           | free     | 10 min          | Steps 1 and 3 cannot pay the ~0.00454 SOL/transfer setup charge.            |
| 6   | **Gas sponsor** keypair + devnet SOL | `LETHE_SPONSOR_KEYPAIR[_PATH]`       | 0.5–2 SOL, **not from wallet A** | free     | 10 min after #8 | Step 5 throws at `BRIDGE`; funds sit in the fresh wallet. Recoverable.      |
| 7   | Faucet treasury keypair + float      | `LETHE_FAUCET_TREASURY_KEYPAIR_PATH` | **150 USDC** + 2 SOL             | free     | **~14 h**       | `POST /v1/faucet` answers 503 and the one button a judge clicks goes red.   |
| 8   | Paid devnet RPC endpoint             | `SOLANA_RPC_URL`                     | free tier                        | free     | 10–30 min       | Rate-limited live, and the faucet's SOL leg can never work (410).           |
| 9   | Presenter's HyperCore destination    | `HYPERLIQUID_RECIPIENT`              | —                                | free     | instant         | Nothing to credit. Must already exist on HL mainnet — it does; it is yours. |
| 10  | Mock TEE seed                        | `LETHE_TEE_MOCK_SEED`                | any string                       | free     | 1 s             | The orchestrator **refuses to boot**. First thing that stops you.           |
| 11  | Circle API key _(optional)_          | `CIRCLE_API_KEY`                     | —                                | free\*   | ~30 min         | No automatic treasury top-up. Hand-seeding still works. \*card on file.     |
| 12  | Phala Cloud account _(optional)_     | `LETHE_TEE_MODE=dstack`              | CVM hosting                      | **real** | 30 min–hours    | `hardwareBacked: false`, mainnet refused, no "hardware-protected" claim.    |
| 13  | Web build origin _(deploy only)_     | `VITE_LETHE_ORCHESTRATOR_URL`        | —                                | free     | 1 min           | `pnpm build:web` refuses by design. See [deploy](08-deploy.md).             |

**The one wallet you must never fund: the fresh wallet.** It is derived per flow
(`lethe/orchestrator/fresh-wallet/<flowId>`), holds no SOL, and the sponsor pays for it.
Sending it a lamport from anywhere — least of all wallet A — is the single change that
destroys the product's only privacy property. [CONTEXT.md rule 4](../CONTEXT.md),
[ADR-0004](adr/0004-fresh-recipient-wallet-strategy.md).

---

## "Do the contracts need faucets?" — no, and there are no contracts

Asked directly, answered directly: **this project deploys nothing on chain.** There is no
Anchor program, no Rust, no `programs/` directory, no IDL of ours, no upgrade authority,
no program rent to pay and no deployment to fund. Every program the pipeline touches is
already deployed and maintained by someone else:

| Program                                          | Who deployed it | Where                                              |
| ------------------------------------------------ | --------------- | -------------------------------------------------- |
| `MessageTransmitterV2`, `TokenMessengerMinterV2` | Circle          | Solana mainnet and devnet, same IDs                |
| SPL Token, Associated Token Account              | Solana          | every cluster                                      |
| `CctpForwarder` → `CoreDepositWallet`            | Circle          | HyperEVM (**testnet address is OQ-3, UNVERIFIED**) |
| Private Payments / the PER enclave               | MagicBlock      | a hosted HTTP API, not a program we call           |

So the money question is not "can I afford to deploy" — it is "are the three Solana
wallets and the one relay account topped up": **wallet A, the gas sponsor, the faucet
treasury, and the relay.** A devnet SOL faucet buys transaction fees and account rent,
nothing else.

The two consequences worth internalising: **there is no vault contract to withdraw from**
(which is exactly why OQ-6, the escape hatch, is open), and **nothing is recoverable by
redeploying** — the relay is a funded account, not an artefact. See
[OQ-7](03-open-questions.md#oq-7--do-tee-derived-keys-survive-a-redeploy-).

---

## 1–3. The relay, which is the whole real-money budget

**The relay is the only genuinely new account in the pipeline, and it is the one Circle
refuses.** The constraint bites in the direction nobody expects.

```
LETHE_RELAY_POOL=0xRelay1,0xRelay2            # PUBLIC. Safe in a compose file and in a log.
LETHE_RELAY_EVM_KEY_SEALED=<hex1>,<hex2>      # SECRET. Index-aligned with the line above.
```

What to do, in order:

1. Generate a secp256k1 keypair. One is enough — `selectRelay` is honest about N = 1 and
   the framing is "one relay today, rotation next", not "it rotates".
2. **Send 1–2 USDC to that address from an account you already hold on Hyperliquid
   _mainnet_, using the Hyperliquid UI's internal transfer.** That is what activates it.
   Hyperliquid charges a one-time **1 USDC activation fee on the first inbound transfer
   to a new account**, so budget the fee on top of whatever you want the account to hold
   — a 1.00 USDC transfer to a fresh account nets zero (`HYPERCORE_ACTIVATION_FEE`).

   **Use an internal transfer, not a bridge deposit.** The two have different floors and
   mixing them up is how the dollar disappears. An account-to-account transfer on
   Hyperliquid has no minimum beyond the activation fee. A **bridge** deposit has a hard
   5 USDC floor, below which the funds are not credited and are gone — see the Bridge2
   row in [external references](06-external-references.md). So "just test it with 1 USDC"
   is safe on the internal rail and ruinous on the bridge rail. If you have no existing
   Hyperliquid balance to send from, you must first fund one **over** the 5 USDC floor.

3. Put ~2 USDC on a HyperCore account for `spikes/05-hypercore-usdsend.ts`. The relay
   itself is fine. Without this, OQ-5 is unresolved and the first `usdSend` the code ever
   performs happens during a demo with a user's funds in the relay.
4. Set both variables. The counts **must match**: `loadOrchestratorConfig` refuses to boot
   on a mismatch, because entry N of the key list must own address N of the pool and an
   off-by-one strands USDC at a relay you cannot sign for.

### Why a devnet rehearsal needs mainnet money

**On testnet, a CCTP hook recipient must already have state on Hyperliquid _mainnet_, or
Circle fails silently** — no revert, no error, no event, funds gone. That is Circle's own
documented behaviour and it applies regardless of which network you are rehearsing on. It
is why [CONTEXT.md rule 2](../CONTEXT.md) makes PREFLIGHT a compile-time requirement on
the burn path rather than a convention.

Your own destination does not have this problem: under the product's premise you are
funding an account you already trade from. The relay is the account that has never
existed, which is why the one real-money item on this page is the relay and not the user.

### Two ways to lose the relay after paying for it

- **Deriving its key in the enclave.** Never. TEE derivation binds a key to the code
  measurement, so a one-line change produces a different key and orphans a funded,
  activated account. It is supplied as a sealed secret for exactly this reason —
  [ADR-0009](adr/0009-run-the-orchestrator-in-a-tee.md), OQ-7, and the table in
  `apps/orchestrator/src/keys.ts`.
- **Redeploying while a flow is in flight.** Per-flow fresh wallets are derived from the
  measurement too. Drain first.

---

## 4–5. Wallet A — devnet SOL and devnet USDC

The user's funded wallet. Steps 1 and 3 are signed by it; nothing else in the repo may
hold it (`apps/orchestrator/src/config.ts` deliberately does not call `loadConfig`,
because that would require `SOLANA_KEYPAIR_PATH` and turn a confidentiality problem into
a custody one).

| Need        | Amount    | Source                                                        | Rate                                      |
| ----------- | --------- | ------------------------------------------------------------- | ----------------------------------------- |
| devnet SOL  | ~2 SOL    | [faucet.solana.com](https://faucet.solana.com)                | 2 requests / 8 h, more with GitHub        |
| devnet USDC | ≥ 25 USDC | [faucet.circle.com](https://faucet.circle.com), Solana Devnet | **20 USDC / 2 h, per address**            |
| devnet USDC | 10 USDC   | `POST /v1/faucet` — the project's own button                  | one claim / hour / address (configurable) |

**`solana airdrop` is dead on the public devnet RPC** — HTTP 410, "The RPC faucet is
closed on this cluster." Only providers that opt in (Helius, QuickNode, Triton) answer
`requestAirdrop` at all. Do not spend an hour on it.

Sizing: `MIN_FLOW_AMOUNT` is 5 USDC and the devnet fee stack floors out near 1.84 USDC, so
25 USDC is four minimum flows with room to misjudge one. Circle caps testnet HyperCore
transfers at 1000 USDC and `LETHE_MAX_AMOUNT_USDC` defaults to that on devnet (10 on
mainnet), so the cap is not what will stop you.

---

## 6. The gas sponsor, and why it must not be funded from wallet A

```
LETHE_SPONSOR_KEYPAIR_PATH=~/.config/solana/lethe-sponsor.json   # or LETHE_SPONSOR_KEYPAIR, not both
```

**Amount: 0.5–2 devnet SOL.** The real consumption is tiny — a burn transaction carries
three signatures at 5 000 lamports each — so this is a "never think about it again" number
rather than a calculated one.

**Where it must come from: anywhere unrelated to wallet A.** `faucet.solana.com`, pasted
against the sponsor's own pubkey, is both the easiest and the correct answer.

The reason is the entire product. The sponsor is the **fee payer on the fresh wallet's
transaction** — it does not send SOL to the fresh wallet, which would cost an extra public
transaction and leave dust. It is therefore publicly linked to every fresh wallet it ever
sponsors, and that is fine precisely because it is linked to **all** of them: the set
reveals nothing about which A corresponds to which F. Fund it from wallet A and you have
built `A → sponsor → F`, which is a slower `A → F` and reconstructs the one edge the
product exists to remove. **If a judge checks one thing on chain, it will be this.**

Without a sponsor, `stepBridge` throws before building anything: _"No sponsor keypair is
configured, so nothing can pay for the burn transaction."_ The error is recoverable and
the funds sit in the fresh wallet on the base layer — but the demo stops at step 5.

---

## 7. The faucet treasury — a hot wallet, play money only

`POST /v1/faucet` is the only interactive thing on the judge-facing page. It dispenses
from a pre-funded treasury because **Circle holds the mint authority for devnet USDC and
nothing in this repo can mint it.**

```
LETHE_FAUCET_TREASURY_KEYPAIR_PATH=~/.config/solana/lethe-faucet-treasury.json
```

| Need                | Amount         | Why that number                                                                                   |
| ------------------- | -------------- | ------------------------------------------------------------------------------------------------- |
| devnet USDC         | **150 USDC**   | 10 claims in flight (recycled) + 5 real step-5 burns of headroom. 200 if you want to forget it.   |
| devnet SOL          | 2 SOL          | ~0.00204 SOL per claim (token-account rent + fee) ≈ 980 claims — or **~19** on the fallback path. |
| Circle web requests | **8 requests** | 20 USDC per request, one per 2 h → **~14 h of wall clock** to assemble 150 USDC by hand.          |

The dispensed amount is 10 USDC per claim with a 1-hour cooldown per address, both
configurable. **One Circle web request buys exactly two claims.** The supply side is the
binding constraint on a devnet faucet, which is why the claim is sized against the
smallest useful test rather than the largest.

**It is a hot wallet.** The orchestrator signs with it on every claim. Keep it well away
from `SOLANA_KEYPAIR_PATH`, hold nothing you would miss, and run `pnpm faucet:status`
before presenting — on the presenting machine, on the venue network.

### Three refill routes, cheapest first

1. **`pnpm faucet:reclaim --dir .lethe/wallets --execute`** — usually the cheapest source
   of devnet USDC there is. Steps 1–4 **move** USDC rather than consuming it; only the
   step-5 burn destroys it. Every run that stopped earlier left its USDC in a wallet whose
   keypair is already on disk. Dry run by default, devnet only, and that guard is a product
   requirement: a sweep writes a public transaction linking each test wallet to the
   treasury, which on mainnet is the exact edge this product removes.

   **It also contaminates devnet accounts, which is not a lesser problem — it is the same
   problem on the accounts you are about to demo from.** A sweep or a refund that pays
   wallet A writes an `A ↔ filler` edge that an observer cannot distinguish from the
   product failing. Sweep **into the treasury, never into a wallet that will depose
   again**, and keep the presentation's wallet A out of every recycling path.
   [Privacy model §3.6](02-privacy-model.md), and [CONTEXT.md rule 7](../CONTEXT.md).

2. **The web faucet**, 20 USDC every 2 hours, by hand.
3. **The top-up bot** — item 11 below.

The SOL half has one trap worth stating: on `api.devnet.solana.com` the faucet's SOL leg
returns `sol: "0"` every time, because the cluster answers `requestAirdrop` with 410. Two
fixes, and they are not equivalent: point `SOLANA_RPC_URL` at a provider that serves
airdrops (item 8), or set `LETHE_FAUCET_SOL_FALLBACK=true` and let the treasury pay
0.1 SOL per claim — which turns 2 SOL from ~980 claims into ~19. The default is off, which
is the setting that cannot drain anything.

Full arithmetic and the one-time setup script:
[`apps/orchestrator/README.md`](../apps/orchestrator/README.md), "What the operator has to
provide".

---

## 8. A paid devnet RPC endpoint — two reasons, not one

Helius, Triton or QuickNode. The free tier is enough. 10–30 minutes.

1. The public endpoints are rate-limited to the point of being unusable live, and when
   they throttle you mid-demo it looks like your bug.
2. **Only providers that opt in still serve `requestAirdrop`**, so the faucet's SOL leg
   depends on this key unless you accept the treasury-funded fallback above.

Never put a provider API key in `VITE_SOLANA_RPC_URL` — `VITE_*` variables are inlined
into the bundle at build time and ship to every visitor. [Deploy](08-deploy.md) covers it.

---

## 10–13. Credentials that are not money

**`LETHE_TEE_MOCK_SEED`** — required in the default `mock` mode; the orchestrator refuses
to boot without it with `Mock mode needs a mockSeed`. Any string. It is not a secret and
not a key; it seeds a deterministic fake of the enclave's derivation so a local run is
reproducible. It is the first thing that will stop you, and it is free.

**`CIRCLE_API_KEY`** — optional, format `PREFIX:ID:SECRET`, and it has a real
prerequisite: Circle's own documentation says, verbatim, _"Calling the /v1/faucet/drips
API requires upgrading to mainnet."_ **A plain testnet developer account answers 403 to
this endpoint with any key.** The upgrade is console.circle.com → UPGRADE TO PROD,
individual accounts allowed, no business entity, no review period ("within minutes") — but
it asks for a payment method. Wallets pricing is free below 1000 monthly active wallets, so
the bot costs nothing: you are attaching a card, not spending on it. The bot is off by
default, needs `LETHE_FAUCET_TOPUP_ENABLED=true` **and** the key, drips 20 USDC + 0.01 SOL
at a time, respects a published budget of ten requests per developer **account** per 24 h,
has a hard floor of one attempt per hour that config cannot lower, and stops after five
consecutive failures because the likely causes are permanent. If you will not attach a
card, say so and move on: reclaim plus the web faucet is a complete answer and needs no
account at all.

**Phala Cloud** — only for `LETHE_TEE_MODE=dstack`, and the roadmap marks that deploy
droppable. Until it runs there, `/v1/health` reports `hardwareBacked: false`,
`assertSafeToOperate` refuses mainnet outright, and the depositor-to-destination mapping is
readable by whoever runs the process. Do not describe a mock-mode run to a judge as
protected by hardware. CVM hosting costs real money; everything else in this section does
not.

**What you explicitly do _not_ need** — no MagicBlock API key (the bearer token comes from
the challenge → sign → login handshake, and after the `assertFreshWalletFunded` change
nothing on the money path calls `getPrivateBalance`), no Circle key for the Iris fee
endpoint (unauthenticated, verified on sandbox and production), no EVM RPC key, and no
mint authority anywhere.

---

## The floor under any mainnet route

Mainnet is out of scope until OQ-6 has an answer, `usdSend` refuses mainnet by design, and
`config.ts` refuses it in any TEE mode but `dstack`. When those clear, these are the
numbers that bound it:

| Bound                           | Value                      | Consequence of ignoring it                                         |
| ------------------------------- | -------------------------- | ------------------------------------------------------------------ |
| **Hyperliquid Bridge2 minimum** | **5 USDC**                 | **Below it, the deposit is not credited and is lost forever.**     |
| HyperCore activation fee        | 1 USDC, once, new accounts | A 1.00 USDC deposit to a fresh account nets zero.                  |
| Our fee stack floor             | ~1.84 USDC                 | Smaller transfers "work" and deliver crumbs, which reads as a bug. |
| `MIN_FLOW_AMOUNT`               | 5 USDC                     | Refused earlier, with a clearer message.                           |
| Mainnet demo wallet             | ~$12 USDC + ~0.05 SOL      | `LETHE_MAX_AMOUNT_USDC` defaults to 10 on mainnet for this reason. |

Hyperliquid's legacy Bridge2 is **not** our route — CCTP is the sanctioned rail and
Hyperliquid's own documentation calls the legacy bridge deprecated. It is quoted here
anyway for two reasons. It is the hardest floor in the ecosystem, so it bounds any mainnet
path someone might reach for in a hurry, and its failure mode is the instructive one:
**"The minimum deposit amount is 5 USDC. If you send an amount less than this, it will not
be credited and be lost forever."** On a deposit to Hyperliquid, "just test it with 1 USDC
first" is not a cautious move — it is how you lose the dollar. Source and confidence in
[external references](06-external-references.md#hyperliquid).

---

## 48-hour order of operations

Lead time first, money first, convenience last.

1. **Now.** Activate the relay on Hyperliquid mainnet (1 USDC, hours, irreversible lead
   time) and put ~2 USDC on a HyperCore account for spike 05.
2. **Now.** Start the devnet USDC trickle — 20 USDC every 2 hours is the worst rate on this
   page. Treasury first, then wallet A.
3. **Now, 2 minutes, free.** `pnpm spike spikes/03-verify-forwarder.ts`. A wrong forwarder
   address strands even test funds, and OQ-3 is still ❓.
4. **Next 30 minutes.** Provider RPC key; sponsor keypair funded from the web faucet;
   `LETHE_TEE_MOCK_SEED` set; `pnpm verify` green.
5. **Then.** `pnpm spike spikes/05-hypercore-usdsend.ts` to close OQ-5, and a real step 5
   with the funded sponsor to give OQ-2 a landed burn rather than a simulation.
6. **Last.** Decide on the Circle API key. If no, run `pnpm faucet:reclaim --execute` at
   the end of each session instead and stop thinking about it.
7. **Within the hour before presenting.** `pnpm faucet:status` on the presenting machine,
   on the venue network.

Who supplies each item, and the list of things that are known-broken and not worth
debugging: [`ONBOARDING.md`](../ONBOARDING.md). The run itself:
[demo runbook](04-demo-runbook.md).
