# @lethe/web — demo UI

The judge-facing interface. Two columns: what a chain observer sees, and what
actually happened. That contrast is the pitch; everything else is chrome.

```bash
pnpm install
cp apps/web/.env.example apps/web/.env.local   # then edit
pnpm --filter @lethe/web dev                   # http://localhost:5173
pnpm --filter @lethe/web build
```

## Why it matters

The judging surface for a privacy product is **legibility**. A terminal log
proves the flow works; it does not make anyone _feel_ the privacy. The UI's job
is to show, side by side, what an observer sees versus what actually happened.

## Stack — and why it is not Next.js

| Choice    | Value                                                      | Why                                                                   |
| --------- | ---------------------------------------------------------- | --------------------------------------------------------------------- |
| Framework | **Vite 5 + React 18**                                      | See below                                                             |
| Routing   | `react-router-dom`                                         | Three routes, no server rendering needed                              |
| Wallet    | `@solana/wallet-adapter-react` + Phantom, Solflare, Mobile | Phantom and Solflare extensions, plus Mobile Wallet Adapter           |
| Styling   | Plain CSS, ported design system                            | The visual identity came as hand-written CSS; Tailwind would fight it |
| State     | React state only                                           | No store needed                                                       |
| Animation | `motion`, `gsap`, `ogl`                                    | Came with the ported components                                       |

**The earlier spec in this file called for Next.js 15 and Tailwind. It is not
what shipped, deliberately.**

The visual identity was ported wholesale from an existing Vite + React design —
the Satoshi typeface, the Plasma WebGL background, the staggered menu, the
profile cards, the docs layout, and roughly 2,500 lines of hand-written CSS.
Porting Vite to Vite is a copy; porting Vite to Next.js App Router means
rewriting every component for the server/client boundary, re-homing fonts
through `next/font`, and rebuilding the CSS pipeline. On a three-day build that
trade is not close. Next.js buys server rendering and image optimisation, and
this app needs neither: it is a single-page tool with no SEO surface and no
server of its own.

There is also a privacy argument. A Next.js deploy puts a server between the
user and the app, which is one more place a transfer amount could be logged.
A Vite build is static files. Nothing to log.

Tailwind went for the same reason: the design arrived as CSS and rewriting it as
utility classes would have been pure risk for no gain.

Hosting is still any static host. `pnpm --filter @lethe/web build` produces
`dist/`.

## The screen

```
┌────────────────────────────────┬──────────────────────────────────────────┐
│  Deposit               DEVNET  │  The link, and where it goes             │
├────────────────────────────────┤  ───────────────────────────────         │
│  From   USDC · Solana devnet   │  WHAT AN OBSERVER SEES │ WHAT HAPPENS    │
│                ↓               │  ──────────────────────┼──────────────   │
│  To     USDC · HyperCore perps │  deposit to pool   10  │ 1. DEPOSIT  10  │
│                                │  (nothing on chain)    │ 2. INTENT       │
│  Send   [ 10.000000 ]  MIN MAX │  (nothing on chain)    │ 3. REDISTRIBUTE │
│         ●────────────○         │  pool → unknown  9.4   │ 4. UNSHIELD     │
│                                │  that wallet burned    │ 5. BRIDGE       │
│  To     [ 0x… HyperCore ]      │  relay credited        │ 6. POLL         │
│         ✓ exists on mainnet    │  relay sent onward     │ 7. FORWARD      │
│         ! pays 1 USDC to open  │                        │                 │
│                                │  "Two unrelated        │ "Both wallets   │
│  ╔══════════════════════════╗  │   wallets."            │  are yours."    │
│  ║  8.161390 USDC credited  ║  │                                          │
│  ╚══════════════════════════╝  │  ▸ What this does not hide               │
│  in 10 · fees 0.838610 ·       │                                          │
│  activation 1 · credited 8.16  │                                          │
│   [ Review plan ] then         │                                          │
│   [ Deposit 10 USDC ]          │                                          │
└────────────────────────────────┴──────────────────────────────────────────┘
```

## What is built

| Build step                    | State | Notes                                                                                          |
| ----------------------------- | ----- | ---------------------------------------------------------------------------------------------- |
| 1. Preflight input            | done  | Checks on blur, renders the verdict inline, refuses visibly                                    |
| 2. Fee breakdown              | done  | Live `quoteFees`, five lines, net amount as the headline                                       |
| 3. Observer-vs-reality view   | done  | Always on screen; a labelled dry run until a real flow takes it over                           |
| 4. Wallet connect + faucet    | done  | Phantom/Solflare, faucet posts to the orchestrator                                             |
| 5. Team, resources, nav       | done  | Ported design, Lethe content                                                                   |
| 6. Steps 1–3 from the browser | done  | One `signAllTransactions` popup, submitted through the orchestrator                            |
| Execution of steps 4–7        | done  | Driven by the orchestrator's engine. ✅ complete flows on the filler route; ⬜ never on CCTP   |
| 7. Filler route + direct      | done  | `VITE_LETHE_SETTLEMENT`, `VITE_LETHE_FILLER_DIRECT`; refuses a mismatch read from `/v1/health` |

The burn plan is built with `buildBridgePlan` — the same function the CLI uses —
so the UI inherits every invariant: preflight proof required, EVM address
required, amount sanity, and "something must actually arrive". Reviewing it is
the confirm step: `mintRecipient` and `destinationCaller` decide between
"credited" and "permanently stuck", so the one click that spends real USDC sits
behind a panel that shows them.

`startFlow` in `lib/orchestrator.ts` then runs the part the user takes part in:
`POST /v1/intent`, `POST /v1/flows/:id/transactions`, **one**
`signAllTransactions` covering steps 1 and 3, `POST /v1/flows/:id/submit`,
`POST /v1/flows/:id/start`. Two transactions on chain, one approval — merging
them into a single Solana transaction would publish the A→F edge and destroy
the only privacy property this product has (ADR-0008). A wallet without
`signAllTransactions` falls back to two prompts and the UI says so rather than
quietly asking twice.

**No MagicBlock call is made from the browser.** The orchestrator builds and
submits both transactions. Its CORS policy is unverified, a CORS failure on
demo day cannot be fixed in a shipped bundle, and proxying keeps any
third-party base URL out of the JavaScript visitors download.

Steps 4–7 are polled from `GET /v1/flows/:flowId` every 2.5 s and drive the
same timeline the dry run drives — `stepStatuses` in `lib/pipeline.ts` maps one
flow record onto a status per row.

**Whether that walk reaches the end is now an open question rather than a known
stop.** The two blockers this file used to name are gone: the engine's pre-burn
check reads the Solana base layer instead of the rollup's private balance, so
the MagicBlock login 422 (**OQ-1**) is off the path, and `submitBridge` is
implemented. What remains is that **nothing has ever run**: steps 1–4 have never
executed on `devnet-private` (OQ-1), no burn has landed (OQ-2) and no `usdSend`
has been accepted (OQ-5). So the UI must keep rendering failure well, because
the first real run is also the first test.

When a step does fail, the UI renders the engine's own message — which names
where the USDC is and who can reach it — and offers a retry **only** when
nothing was submitted (`nothingWasSubmitted`), because a retry is a new intent
and a new intent after a submitted deposit is a second deposit. The banner at the
top of the widget says the pipeline is unproven **before** anyone signs; keep it
honest as the open questions close.

## Layout

```
src/
  App.tsx                     shell: background, header, routes, footer
  main.tsx                    entry; installs the Buffer shim web3.js needs
  lib/
    network.ts                network, active cluster, RPC, orchestrator URL, caps
    settlement.ts             cctp or filler route, direct delivery, filler fee
    fees.ts                   the fee stack, assembled from the packages
    http.ts                   fetch with a timeout
    orchestrator.ts           typed orchestrator client: faucet, startFlow, status,
                              signing, and the wallet-error wording
    pipeline.ts               the steps per route, the diff rows, and stepStatuses
  hooks/
    usePreflight.ts           PREFLIGHT as a hook
    useFeeQuote.ts            live Circle quote
    useFlowRun.ts             one transfer as state: intent, signature, then polling
  wallet/
    WalletProviders.tsx       connection + wallet adapter
    chainSigner.ts            signs with `chain: "solana:devnet"` named
  pages/
    DepositPage.tsx           the deposit screen: widget + observer view
    ResourcesPage.jsx         /resources, the docs layout
    TeamPage.jsx              /team, MEET THE TEAM
  components/
    BridgeWidget.tsx          the deposit form          (rewritten for Solana)
    ObserverView.tsx          the two-column diff       (new)
    ConnectButton.tsx         header wallet control     (ported look, useWallet)
    FaucetButton.tsx          devnet faucet             (ported look, our endpoint)
    ClusterBadge.tsx          which cluster is active   (new)
    Logos.tsx                 USDC, Solana, Hyperliquid marks
    Plasma.jsx                WebGL background         ╮
    StaggeredMenu.jsx         nav drawer               ├ ported verbatim,
    ElasticSlider.jsx         amount slider            │ plain JSX on purpose
    ProfileCard.jsx           team card                ╯
  assets/   fonts/            Satoshi, the marks, the avatars
```

The animation-heavy components stay `.jsx` rather than being converted to
TypeScript. They are pure presentation with no money in them, and keeping them
byte-near the design they came from is worth more than typing their props.
`allowJs` in `tsconfig.json` lets the TypeScript entry points import them.

`apps/web` is **not** referenced from the root `tsconfig.json`, so
`pnpm typecheck` at the root does not build it. Run `pnpm --filter @lethe/web
typecheck` for this app. That separation is deliberate: the root build is a
project-references graph for Node packages, and a DOM/JSX app does not belong in
it.

## Hard rules

These are not style preferences. Breaking one is a bug report.

- **Never log or render a private key, a seed, or a bearer token.** Not to the
  console, not to an error boundary. The faucet endpoint returns transaction
  signatures and even those are not logged — a signature is a permanent public
  handle on the wallet that received the funds.
- **No telemetry, no analytics, no error reporting service.** A privacy product
  that phones home with transfer amounts is a joke. Errors render to the user.
  `vite.config.ts` has no source-map upload and `build.sourcemap` is off.
- **No server-side key handling.** All signing happens in the user's wallet.
  There is no backend here that could hold a key.
- **Show the net amount, never the gross**, as the headline number. Users who
  see 10 and get 8.78 stop trusting the product.
- **Surface which cluster is active.** `ClusterBadge` is in the header on every
  screen and turns red with "no confidentiality" if the build is not on a
  `-private` cluster. See [the privacy model](../../docs/02-privacy-model.md) §4
  — a `visibility: "private"` transfer on a public cluster succeeds and is fully
  visible. Silent absence of the property the user came for is the worst class
  of bug here.
- **Amounts are `bigint` base units everywhere except the final render.**
  `usdcToBaseUnits` parses, `baseUnitsToUsdc` renders, nothing in between is a
  number. The repo's ESLint config bans `parseFloat` for exactly this reason.
- **Devnet only.** There is no network switcher and
  `VITE_LETHE_NETWORK=mainnet` falls back to devnet rather than quietly moving
  real money.

## Copy rules

Every claim on screen is bounded by
[the privacy model](../../docs/02-privacy-model.md) §7.

**Allowed:** "removes the on-chain link between your funding wallet and your
Hyperliquid deposit"; "the transfer between your two wallets executes inside an
Intel TDX enclave and is not published on chain".

**Forbidden:** "anonymous", "untraceable", "zero-knowledge", and "private"
standing on its own without a qualifier.

`ObserverView` ships the caveats on the same screen as the diff, under "What
this does not hide". A diff without them overclaims, and the caveats include the
uncomfortable ones: the deposit into the pool is public and identifiable, amounts
are public at both ends, a live demo is the worst case for timing correlation,
and the orchestrator is told the destination in the clear. The CCTP hook now
names the relay rather than the user — `DIFF_CAVEATS` says so, and says that
this keeps the edge off Solana and **not** off Hyperliquid's books. Keep that
wording: no burn has landed yet, so the strong form of the claim is still
forbidden by [privacy model §7](../../docs/02-privacy-model.md).

## Reuse, do not reimplement

```ts
import { tryPreflightRecipient } from "@lethe/hyperliquid";
import { quoteFees, computeMaxFee, netAmountAfterFees, buildBridgePlan } from "@lethe/cctp";
import { baseUnitsToUsdc, usdcToBaseUnits } from "@lethe/config";
```

If you find yourself re-deriving a fee, a domain ID, or hook data in a
component, stop — that logic belongs in a package. `src/lib/fees.ts` assembles
the stack but invents none of it: every constant in there is imported.

## The faucet contract

`FaucetButton` posts to the orchestrator. This is the contract it was coded
against, agreed with the orchestrator author:

```
POST {VITE_LETHE_ORCHESTRATOR_URL}/v1/faucet
  body   { "address": "<solana pubkey base58>" }

  200    { "sol": "0.1", "usdc": "10",
           "solSignature": null, "usdcSignature": "...", "remaining": "490",
           "ataCreated": true, "solNote": "skipped: already holds 1.4 SOL" }
  429    { "error": "rate_limited", "retryAfterSeconds": 3600 }
  503    { "error": "treasury_empty" }
```

All amounts are decimal strings. **A claim is 10 USDC, not 25** — halved so a
500 USDC pot is 50 claims rather than 20 — and `solSignature` is `null` whenever
the SOL leg was skipped, which is the default path. `remaining` is the USDC left
in the shared treasury and is rendered next to the button, so people can watch it
drain and take only what they need. 429 renders "Already funded, try again in N";
503 renders "Shared treasury is empty". A network failure renders "Could not
reach the orchestrator". The client never throws — `src/lib/orchestrator.ts`
returns a discriminated union and the button renders a state.

The full contract, including the three distinct 503s and why each exists, is in
[`apps/orchestrator/README.md`](../orchestrator/README.md).

## Environment

See [`.env.example`](.env.example). Everything is compiled into the bundle and
therefore public; never put a key or a token in it.

| Variable                      | Default                         | Purpose                            |
| ----------------------------- | ------------------------------- | ---------------------------------- |
| `VITE_LETHE_NETWORK`          | `devnet`                        | Devnet only; mainnet falls back    |
| `VITE_LETHE_PRIVATE_CLUSTER`  | `true`                          | `false` runs on the public cluster |
| `VITE_LETHE_ORCHESTRATOR_URL` | `http://localhost:8787`         | Faucet, intent, flows, status poll |
| `VITE_SOLANA_RPC_URL`         | `https://api.devnet.solana.com` | Wallet adapter connection          |
| `VITE_LETHE_MAX_AMOUNT_USDC`  | `10`                            | Ceiling on a single transfer       |

## Notes for the next person

- Both external APIs the browser calls — Circle's fee endpoint and Hyperliquid's
  info endpoint — send `Access-Control-Allow-Origin: *`, verified against the
  live services. No proxy is needed and none should be added; a proxy would be a
  place to log amounts.
- The JS bundle is ~930 kB raw, ~300 kB gzipped, almost all of it
  `@solana/web3.js` v1. Splitting it is a nice-to-have, not a blocker.
- `@solana/wallet-adapter-wallets` (the aggregate) is **not** used. It drags in
  Ledger, Trezor, a Stellar SDK and a React Native tree whose peer ranges do not
  resolve against React 18, and the install fails on it. The two adapters we
  need are imported from their own packages.
- `main.tsx` assigns `globalThis.Buffer`. `@solana/web3.js` v1 and several
  adapters still reach for Node's `Buffer`; without it a wallet connection
  throws `Buffer is not defined`.
- The left-hand team card renders as an intentional empty placeholder, same
  dimensions and radius as the filled one, so the grid stays balanced until the
  seat is taken.

## Stretch

- Shareable receipt showing the broken link, with no identifying data in the URL.
- Live anonymity-set size for the shared pool — the honest version of "how
  private is this?", and only once §3.4 of the privacy model is measured.
- Coarse denominations as the default input, to blunt amount correlation.
- Mobile layout is a responsive single column and Mobile Wallet Adapter is
  registered, so the Solana Mobile track mostly needs someone to **open it on a
  phone** — which nobody has done.
