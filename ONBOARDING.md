# Onboarding — everything that is not in the repo

You are joining **Lethe**: private USDC deposits from Solana to Hyperliquid. The repo
documents the design well. This file documents what the repo _cannot_ tell you — the
credentials, the lead times, and the list of things that are currently broken so you do
not spend an hour debugging a healthy dependency.

Read [`CONTEXT.md`](CONTEXT.md) first for the architecture. Read this for the setup.

For **amounts, costs and lead times** — how much devnet USDC, how much real money, how
many hours before each item is usable, and what fails without it — see
[`docs/09-funding.md`](docs/09-funding.md). This file says who gets what and what is
currently broken; that one is the shopping list. Keep the numbers in one place: if you
find yourself editing an amount here, edit it there instead.

---

## Hour one: start the slow things

**Three items on this list have lead times measured in hours or days. Nothing else
matters until they are moving.** Start them before you install anything.

|   # | What                                               | Lead time               | Why it blocks                                                                                                                                                            |
| --: | -------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
|   1 | **Repo access**                                    | 1 min                   | The repo is **private**. Ask the owner for access, or for `gh repo edit --visibility public`. Blocks literally everything, including a judge reading it.                 |
|   2 | **Devnet USDC**                                    | **2–24 h** ← worst item | [`faucet.circle.com`](https://faucet.circle.com), Solana Devnet. **20 USDC per request, one request every 2 hours.** The refill rate is the constraint, not the balance. |
|   3 | **A pre-activated relay on Hyperliquid _mainnet_** | **hours, real money**   | 1 USDC of real USDC, via the Hyperliquid UI. See below — this is the item most likely to kill the demo.                                                                  |

### Why the relay needs mainnet money for a devnet test

This is the single least intuitive constraint in the project, so it is worth stating twice.

Circle's CCTP forwarding service **refuses deposits to HyperCore accounts it cannot find
on Hyperliquid mainnet** — even on testnet. Our own relay account is the only genuinely
new account in the pipeline, so it is the one that gets refused. Activating it costs 1 USDC
of real money and cannot be rushed.

The runbook says it plainly: _"Forgetting this is the most likely cause of a failed run."_

The user's own destination account does not have this problem, because under the project's
premise they are funding an account they already trade from. That premise is what makes the
rest of the demo simple.

---

## Everything you must be given

|   # | Item                                                                                         | Who gets it                | Time            | Notes                                                                                |
| --: | -------------------------------------------------------------------------------------------- | -------------------------- | --------------- | ------------------------------------------------------------------------------------ |
|   1 | Repo access                                                                                  | owner                      | 1 min           | Currently private                                                                    |
|   2 | Devnet wallet A: ~2 SOL + ≥25 devnet USDC                                                    | you                        | 2–24 h          | See below — `solana airdrop` is **dead**                                             |
|   3 | A paid Solana devnet RPC key (Helius / Triton / QuickNode)                                   | one of us                  | 10–30 min       | Two reasons, not one                                                                 |
|   4 | The relay HyperCore account: address **and** its secp256k1 key                               | whoever holds mainnet USDC | hours           | Real money. Start today.                                                             |
|   5 | ~2 USDC on a HyperCore account for the OQ-5 spike                                            | same holder                | hours           | Without it step 7 stays unverified                                                   |
|   6 | A devnet sponsor fee-payer keypair, funded **from a source unrelated to wallet A**           | you                        | 30 min after #3 | Non-negotiable, see below                                                            |
|   7 | A faucet treasury keypair, seeded, held **outside** the repo                                 | you                        | gated by #2     | Hot wallet. Play money only. Two tools refill it — see below.                        |
|   8 | The presenter's own HyperCore destination address                                            | presenter                  | instant         | Already exists on mainnet                                                            |
|   9 | A Phala Cloud account + CLI credentials                                                      | one of us                  | 30 min–hours    | Only for the TDX deploy, which the roadmap marks droppable                           |
|  10 | Venue facts: projector resolution, wired internet or not, the hotspot, the presenting laptop | team lead                  | 1 day           | The rehearsal checklist assumes a tested recording and a hotspot; neither is a given |

### `solana airdrop` does not work. Do not waste time on it.

```
410 Gone — "The RPC faucet is closed on this cluster.
            Request test SOL at https://faucet.solana.com"
```

The public devnet RPC closed its faucet. Use [`faucet.solana.com`](https://faucet.solana.com).
Only paid providers still answer `requestAirdrop` — which is the **second** reason to get
the RPC key in item #3, alongside not being rate-limited live during the demo.

### Two ways the faucet treasury refills itself

Item #2 is the worst lead time on the list, so do not plan on walking to
[`faucet.circle.com`](https://faucet.circle.com) every two hours.

```bash
pnpm faucet:status                                    # balance, claims served, what is left
pnpm faucet:reclaim --dir .lethe/wallets              # dry run: what a sweep would recover
pnpm faucet:reclaim --dir .lethe/wallets --execute    # actually sweep it back
```

It will not guess where your wallets are: with no `--dir` and no file names it prints
usage and exits 0. `--dir` expands to that directory's immediate `*.json` children and no
deeper — "sweep everything under here" is how you accidentally sweep a real keypair that
happened to be filed nearby.

**`faucet:reclaim` is usually the cheapest source of devnet USDC there is**, because
devnet USDC is not consumed by testing. Only the step 5 CCTP burn destroys it, so every
run that stops earlier — most of them, since the UI and steps 1–4 are what you iterate on
— leaves its USDC in a wallet whose keypair is already on disk. The sweep sends it back,
closes the emptied token account for its rent, and returns surplus SOL. Dry run by
default; `--execute` is the only thing that moves anything; devnet only, and that guard is
a product requirement rather than hygiene — a sweep writes a public transaction linking
each test wallet to the treasury, which on mainnet is exactly the edge this product
exists to remove.

The second is the **top-up bot**, off by default, which pulls from Circle's authenticated
API instead of their web page. It needs `CIRCLE_API_KEY` _and_ a Circle account upgraded
to mainnet — a plain testnet account answers 403 to every key. If you would rather not
attach a payment method, reclaim plus the web faucet is a complete answer. See the
`LETHE_FAUCET_TOPUP_*` block in `.env.example`.

### Why the sponsor must not come from wallet A

An `A → sponsor → fresh wallet` chain is just a slower `A → fresh wallet`, and it rebuilds
exactly the public link the entire product exists to remove. Fund the sponsor from a
separate source. If a judge checks one thing on chain, it will be this.

### What you do _not_ need, which saves you time

- **No MagicBlock API key.** `MAGICBLOCK_BEARER_TOKEN` is obtained by the
  challenge → sign → login handshake. Leave it empty.
- **No Circle API key.** The Iris fee endpoint is unauthenticated — verified on both
  sandbox and production. (A Circle key is _only_ needed for the optional faucet top-up
  bot, which also requires upgrading the Circle account to mainnet.)
- **No EVM RPC key.**

---

## Setup

```bash
corepack enable                 # pnpm 9.12.0 is pinned via packageManager
pnpm install
cp .env.example .env            # read the comments; they are the real docs
pnpm verify                     # should be green
```

### The one variable that will stop you

In the default `mock` TEE mode the orchestrator **refuses to boot without
`LETHE_TEE_MOCK_SEED`**:

```
[lethe] error Orchestrator failed to start: Mock mode needs a mockSeed.
              Set LETHE_TEE_MOCK_SEED, or use the simulator.
```

Set it to anything — it seeds a deterministic fake of the enclave's key derivation so a
local run is reproducible. It is not a secret and not a key.

```bash
LETHE_TEE_MODE=mock
LETHE_TEE_MOCK_SEED=dev
```

`.env.example` now documents this and the rest of the orchestrator-only block at the
bottom of the file. It did not until recently, and the reason is worth knowing because it
is a pattern: the CI check that keeps `.env.example` honest only looked at
`packages/config`, so documenting an orchestrator variable _failed the build_, and the one
variable that blocks a first boot appeared in no markdown file in the repo. The check now
covers the orchestrator too. If a guard ever makes your documentation worse, the guard is
pointed the wrong way.

### Run the orchestrator — Docker is optional

**You do not need Docker to develop on this project.** Nothing in the day-to-day loop
requires it. Pick a row and go:

| Mode          | How to run it                                                                             | Docker?             | What it gives you                                                             |
| ------------- | ----------------------------------------------------------------------------------------- | ------------------- | ----------------------------------------------------------------------------- |
| **mock**      | `pnpm orchestrator`                                                                       | **no**              | Everything but real key protection. Keys from a seed. The fastest loop.       |
| **mock**      | `pnpm build && node apps/orchestrator/dist/index.js`                                      | **no**              | Same, on the compiled path — the one the image and the CVM use. CI runs this. |
| **simulator** | `docker compose -f apps/orchestrator/docker-compose.yml up --build`                       | yes                 | Real dstack SDK calls against a fake enclave.                                 |
| **simulator** | the simulator binary on `:8090`, then `pnpm orchestrator` with `LETHE_TEE_MODE=simulator` | **no**              | Same as above, no container.                                                  |
| **dstack**    | `phala deploy -c apps/orchestrator/dstack-compose.yml`                                    | **yes, inherently** | A real Intel TDX CVM and a verifiable attestation.                            |

```bash
# the whole stack, no container anywhere
pnpm orchestrator              # :8787, LETHE_TEE_MODE=mock + LETHE_TEE_MOCK_SEED
pnpm --filter @lethe/web dev   # :5173, talks to the above
```

**That pair is the product path**, and the only one that can complete a flow: the browser
gets steps 1 and 3 from the orchestrator, signs both in one popup, and the orchestrator
drives 4–7. For step 5 it also needs a sponsor keypair with devnet SOL
(`LETHE_SPONSOR_KEYPAIR` or `LETHE_SPONSOR_KEYPAIR_PATH`) — without one the burn refuses
with "nothing can pay for the burn transaction", which is the correct refusal and an
annoying surprise. `pnpm cli run` is **not** the product path; its bridge submission is
still a stub.

The simulator also ships as a **standalone binary** —
[`Leechael/tappd-simulator`](https://github.com/Leechael/tappd-simulator) releases, macOS
arm64 and Linux x86_64 — listening on `:8090`, which is exactly the endpoint
`tee.ts` passes by default. So the simulator does not require Docker either; the compose
file is a convenience, not the only route.

**Only the Phala deploy genuinely needs Docker**, and that is not a workaround: the image
_is_ the thing TDX measures, and the measurement is the attestation. No image, no proof.
The roadmap marks that deploy droppable, so a Docker-free machine can still build, test
and demo the whole pipeline.

#### The one thing mock mode does not give you

`mock` derives keys from `LETHE_TEE_MOCK_SEED`, so the depositor-to-destination mapping is
readable by whoever runs the process. The orchestrator says so at boot and `/v1/health`
reports `hardwareBacked: false`. `config.ts` refuses mainnet outright in any mode but
`dstack`, so you cannot ship this by accident — but do not describe a mock-mode run to a
judge as private.

### The web app

```bash
cp apps/web/.env.example apps/web/.env.local     # BEFORE building
pnpm --filter @lethe/web dev
```

Copy the env file first. Otherwise `http://localhost:8787` and a public rate-limited RPC
get baked into the bundle — `VITE_*` variables are inlined at build time, so whatever is
set when you build is what ships. See [`docs/08-deploy.md`](docs/08-deploy.md), which also
explains why an RPC **API key must never** go in `VITE_SOLANA_RPC_URL`.

---

## Known broken. Do not debug these.

Every one of these was a real defect we diagnosed. Most are now fixed; the table keeps
them because you may read an older branch, an older doc, or a stale screenshot and wonder.
**Only the `open` rows are still true.**

| What you would see                                                 | Why                                                                                                                                                                                                                                                                                                                   | Status       |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| A live run stops before the burn                                   | **No longer the state of the code.** The login 422 was taken off the money path (the pre-burn gate reads the Solana base layer now) and the burn is assembled and submitted. What is true instead: **no live run has happened at all**, so the first one will be the first execution of `submitBridge` and `usdSend`. | **fixed**    |
| `POST /v1/spl/login` returns **422**                               | Real, measured 2026-11-27, and still unexplained (OQ-1). It now blocks only `getPrivateBalance` — showing a user their rollup balance, and the anonymity-set number. Nothing on the money path needs a token.                                                                                                         | **open**     |
| `pnpm cli doctor` reports MagicBlock unreachable and exits 1       | It polled `/v1/spl/health`, which 404s. The probe is `/health`. Fixed in #10.                                                                                                                                                                                                                                         | **fixed**    |
| `pnpm --filter @lethe/orchestrator start` → `ERR_MODULE_NOT_FOUND` | All five workspace packages exported `./src/index.ts`, so a compiled `dist/index.js` could not resolve them. Fixed in #9; CI now boots the built artifact every push.                                                                                                                                                 | **fixed**    |
| The faucet button shows `Faucet returned 404`                      | `POST /v1/faucet` was never registered — the module exported neither name the server's hook probes for. Fixed in #11, and CI asserts the route registers.                                                                                                                                                             | **fixed**    |
| The faucet button shows `unexpected body` after it delivered USDC  | The web client required `solSignature` to be a string; the orchestrator returns `null` whenever the SOL leg is skipped, which is the default path. Fixed in #11.                                                                                                                                                      | **fixed**    |
| `/resources` and `/team` 404 on refresh                            | No SPA rewrite on the static host. `vercel.json` fixes this for Vercel.                                                                                                                                                                                                                                               | **fixed**    |
| The money widget is unusable on a phone                            | `BridgeWidget.css` had no media query at all. Fixed in #12; usable at 390×844 and keyboard-reachable.                                                                                                                                                                                                                 | **fixed**    |
| Mobile wallet connect does nothing                                 | Only the Phantom and Solflare browser extensions were registered. Mobile Wallet Adapter added in #12.                                                                                                                                                                                                                 | **fixed**    |
| The wallet picker opens behind the deposit card                    | The header's `backdrop-filter` made it a stacking context, so the modal it renders was painted under the page. Fixed in #23 (`z-index` on `.app-header`).                                                                                                                                                             | **fixed**    |
| Phantom: `Unexpected error (code -32603)` right after approving    | A Phantom account created with **Google, Apple or email login** (seedless) cannot sign a v0 transaction with an address lookup table, and MagicBlock's transfer uses one. Open upstream as phantom/docs#540. Use a recovery-phrase or imported-key account, or Solflare. The page names this cause since #24.         | **upstream** |
| PREFLIGHT says your own address would eat your funds               | `tryPreflightRecipient` collapsed a timeout and a genuine refusal into the same result, so a dropped packet read as a verdict. Fixed in #12 — transport failures now                                                                                                                                                  | **fixed**    |
|                                                                    | report `unavailable` with a retry, and only a real refusal says `refused`.                                                                                                                                                                                                                                            |              |

### One thing that is not a bug

`pnpm build:web` **refuses** without `VITE_LETHE_ORCHESTRATOR_URL`. That is deliberate:
Vite inlines the variable at build time, so a bundle built without it has nowhere to send
a faucet or INTENT call, and the failure would surface to whoever opened the deployed
link. Set the variable, or use `pnpm --filter @lethe/web dev` locally. Root `pnpm build`
skips the web app entirely, so it never needs the variable.

---

## The vocabulary. Learn it before writing code.

Every function, branch, commit and doc uses these seven words. Saying "leg" marks you as
not having read `CONTEXT.md`.

```
1 DEPOSIT       user deposits USDC into the private rollup          user signs
2 INTENT        user tells the orchestrator the destination         off-chain
3 REDISTRIBUTE  confidential transfer to a fresh wallet, in TDX     user signs
4 UNSHIELD      fresh wallet withdraws to the Solana base layer     orchestrator
5 BRIDGE        CCTP burn with a cctp-forward hook                  orchestrator
6 POLL          wait for HyperCore to credit                        orchestrator
7 FORWARD       usdSend from the relay to the user's account        orchestrator
```

Plus **PREFLIGHT**, which is not a step but gates the burn.

**The user signs exactly two transactions, in one approval.** The orchestrator builds
steps 1 and 3, the browser signs both with `signAllTransactions`, and they are submitted
in order. If you find yourself adding a third prompt, you have drifted back to an older
design — stop and read
[`ADR-0008`](docs/adr/0008-adopt-the-orchestrated-seven-step-pipeline.md).

**And do not try to make it fewer transactions.** Four on-chain transactions is the
floor: merging steps 1 and 3 publishes the A→F edge that is the entire product, and
merging steps 4 and 5 makes MagicBlock's gasless relay pay for our CCTP burn. Both
refusals, with the code that enforces them, are in
[`ADR-0010`](docs/adr/0010-four-on-chain-transactions-is-the-floor.md). It is the first
"obvious improvement" a new reader proposes.

### Three traps the vocabulary hides

**Four different things are called USDC.** Getting these confused costs an afternoon.

```
1. SPL on Solana devnet          4zMMC9…ncDU      what we burn
2. ERC-20 on HyperEVM testnet    0x2B3370eE…D8Ab  what CCTP mints
3. A HyperCore balance           not a contract    where you trade
4. USDC2 on Arbitrum Sepolia     0x1baAbB…334d5   Hyperliquid's own bridge, NOT our route
```

**HyperEVM → HyperCore is not a bridge.** They are two layers of the same L1.
`CoreDepositWallet` crosses them, and it takes a `destinationDex` argument — `0` for perps,
`4294967295` for spot. Those are exactly the values our 56 bytes of hook data carry.

**Failure on the HyperCore side is silent by design.** A CCTP deposit to an account that
does not exist is not rejected; it simply never arrives, with no revert and no event. That
is why PREFLIGHT is a compile-time requirement on the burn path rather than a convention —
`buildBridgePlan` will not compile without a proof that only `preflightRecipient` can mint.

---

## How we work

- **Branch per feature.** `<type>/<scope>-<slug>`. No pushes to `main`.
- **PR with the template**, and fill the fund-safety and privacy boxes honestly. "No
  impact" is a fine answer when true.
- **CI must be green.** It runs three jobs and, as of this morning, it actually works —
  the first 14 runs in the repo's history all died in under 15 seconds at the same line.
  Note branch protection is unavailable on this plan, so green-before-merge is discipline,
  not a gate.
- **Pick a territory and stay in it.** Six parallel branches that could not see each other
  produced 34 distinct defects, clustered almost entirely at the files they shared. If you
  need a change outside your area, ask the owner.
- **A spike result only counts if the raw output is pasted into
  [`docs/03-open-questions.md`](docs/03-open-questions.md) in the same PR.** Documentation
  alone never promotes a ❓. That file is the most valuable one in the repo precisely
  because its statuses have been earned.

### Run the free spikes first

In this order, cheapest first:

```bash
pnpm spike spikes/03-verify-forwarder.ts      # 2 min, free — prevents an unrecoverable loss
pnpm spike spikes/02-cctp-fees-quote.ts       # free, already resolved OQ-4
pnpm spike spikes/05-hypercore-usdsend.ts     # needs ~2 USDC on HyperCore
pnpm spike spikes/01-magicblock-devnet-roundtrip.ts   # needs devnet funds
pnpm spike spikes/04-solana-to-hypercore.ts   # needs devnet funds; simulates before burning
```

Two notes before you run them. **Spike 03 was attempted on 2026-11-27 and could not
reach `rpc.hyperliquid-testnet.xyz/evm` at all** (HTTP 000) — you may need a different
HyperEVM testnet RPC or an explorer API, and until it passes the testnet forwarder address
is unverified. **Spike 05 is more urgent than its cost suggests**: step 7 now calls
`usdSend` for real, so if nobody runs the spike, the first live FORWARD happens with a
user's money sitting in the relay.

---

## What will actually break on stage

Ranked by probability × visibility, not by how severe the label looks.

**1. A judge opens an explorer on wallet A and finds the link you said was not there.**
This is now the top risk, and it is the cheapest to fix. The flow's transactions are clean
— verified on chain, every run — but the rehearsal accounts carry **9 transactions naming
both wallet A and the filler**, from recycling scarce devnet USDC between tests. An
observer cannot distinguish that from the real thing, and
[`docs/09-funding.md`](docs/09-funding.md) itself predicts that if a judge checks one
thing on chain, it will be this. Mitigation: **present from a wallet A the filler has
never paid**, and never recycle into it. Ten minutes.
[Privacy model §3.6](docs/02-privacy-model.md).

**1b. Demoing the wrong route.** The **filler** route has completed real flows; the
**CCTP** route has never completed one and would submit its first burn on stage. Set
`LETHE_SETTLEMENT=filler` and `VITE_LETHE_SETTLEMENT=filler` deliberately — the page
refuses a mismatch, so a half-set pair fails loudly rather than quietly, which is the good
outcome. Spike 03 (the testnet forwarder) **was attempted and could not reach the RPC**, so
`mintRecipient` is still pointed at an unverified address; that is one more reason the CCTP
route is not the demo.

**2. A judge clicks the faucet button, or the deposit button, and gets a red error.** The
faucet's three defects were fixed in #11 and the page now has a second interactive path —
connect, review the plan, deposit — whose failure modes have only ever been exercised
against fakes. Mitigation: seed the treasury and check `pnpm faucet:status` on the
presenting machine, on the venue network, within the hour before presenting; keep both
faucet tabs open as the manual fallback; and click through a full deposit yourself first,
because the retry button is deliberately hidden once anything has been submitted (a retry
after a submitted deposit would be a **second deposit**).

**3. The network.** A large bundle on a conference hotspot — see
[`apps/web/README.md`](apps/web/README.md) for the current size — plus three uncached
third-party calls with no timeout or retry in the web layer, and now a 2.5 s poll against
the orchestrator for the duration of a run. Mitigation: pre-load the page and connect the
wallet before walking up — `autoConnect` is on, so a warm tab survives. Test the hotspot
with the **built** bundle, not with `vite dev`.

---

## Things we have not done

**No phone has opened this app.** The **desktop** production build has now been driven end
to end in a real browser, through a complete filler flow. The mobile breakpoint has only
ever been checked statically.

**No mainnet anything**, and that is deliberate: **OQ-6** has no answer, `usdSend` refuses
mainnet by design, and the filler route refuses it at config load.

**The orchestrator has never run on real TDX.** `isHardwareBacked` is false everywhere, so
whoever operates the process can read the depositor→destination mapping. Do not describe a
`mock`-mode run as protected by hardware.

**The browser does not encrypt the destination.** The orchestrator can decrypt an ECIES
intent; `apps/web` has no ECIES dependency, so the destination crosses as plaintext over
TLS. This is a port that was never done, not a problem without a solution.

If you do one favour on your first day: run it on a phone, click everything, and write down
what you see.
