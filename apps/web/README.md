# @silentrail/web — demo UI

**Not built yet.** Day 2 work. This README is the spec so it can be built fast and
without re-litigating decisions.

Deliberately not scaffolded during preparation: a half-broken Next.js app in the repo
costs more than an empty directory with a plan.

## Why it matters

The judging surface for a privacy product is **legibility**. A terminal log proves the
flow works; it does not make anyone _feel_ the privacy. The UI's job is to show, side
by side, what an observer sees versus what actually happened.

That contrast is the pitch. Build it before polishing anything else.

## Decided stack

| Choice    | Value                                                         | Why                                     |
| --------- | ------------------------------------------------------------- | --------------------------------------- |
| Framework | Next.js 15, App Router                                        | Fastest path to a deployable demo       |
| Wallet    | `@solana/wallet-adapter-react`                                | Phantom/Solflare out of the box         |
| Styling   | Tailwind                                                      | No design system to build in three days |
| State     | React state + the `onProgress` stream from `@silentrail/core` | No store needed                         |
| Hosting   | Vercel                                                        | One command                             |

```bash
pnpm create next-app@latest apps/web --ts --tailwind --app --no-src-dir --import-alias "@/*"
```

Then add `@silentrail/core` and `@silentrail/config` as workspace dependencies.

## The one screen

```
┌─────────────────────────────────────────────────────────────┐
│  SilentRail                              [Connect Wallet]   │
├─────────────────────────────────────────────────────────────┤
│  Amount    [  10.00  ] USDC                                 │
│  To        [ 0x…  HyperCore address        ]                │
│            ✓ exists on Hyperliquid mainnet                  │
│            ! fresh account — pays 1 USDC activation fee      │
├─────────────────────────────────────────────────────────────┤
│  WHAT AN OBSERVER SEES    │  WHAT ACTUALLY HAPPENS          │
│  ─────────────────────    │  ──────────────────────         │
│  ✓ A → shared pool  10    │  ✓ A → shared pool        10    │
│    (nothing)              │  ✓ A → B inside enclave   10    │
│  ✓ shared pool → B  10    │  ✓ B → Solana             10    │
│  ✓ B → Hyperliquid  9.78  │  ✓ B → HyperCore         8.78   │
│                           │                                 │
│  No link between A and B  │  A and B are the same user      │
├─────────────────────────────────────────────────────────────┤
│  in 10.00 · fees 0.217109 · activation 1.00 · credited 8.78  │
│                          [ Send ]                            │
└─────────────────────────────────────────────────────────────┘
```

The two-column diff **is** the product. Everything else is chrome.

## Build order

1. **Preflight input.** Address field that calls `tryPreflightRecipient` on blur and
   renders the result inline. This alone is a demoable artifact: it visibly refuses an
   address that would silently eat your money.
2. **Fee breakdown.** Live `quoteFees`, rendered as the four-line summary. Show the
   activation fee — never display a gross number and credit less.
3. **The two-column view**, driven by the `onProgress` event stream.
4. **Wallet connect + execute.**
5. Polish.

Steps 1–3 need no wallet and no funds, so they can be built and shown while the bridge
leg is still blocked on **OQ-2**.

## Hard rules

- **Never log or render a private key, a seed, or a bearer token.** Wallet B's keypair
  must never reach the browser console, an error boundary, or analytics.
- **No telemetry, no analytics, no error reporting service.** A privacy product that
  phones home with transfer amounts is a joke. If you want error visibility, render it
  to the user.
- **No server-side key handling.** All signing happens in the user's wallet. There is
  no backend that could hold a key.
- **Show the net amount, never the gross**, as the headline number. Users who see 10
  and get 8.78 stop trusting the product.
- **Surface which cluster is active.** `client.isPrivate` must be visible in the UI.
  If a build ever runs on a public cluster, the user has a right to know the privacy
  is off.
- Amounts are `bigint` base units everywhere except the final render.

## Reuse, do not reimplement

Everything the UI needs already exists:

```ts
import { tryPreflightRecipient } from "@silentrail/hyperliquid";
import { quoteFees, buildBridgePlan } from "@silentrail/cctp";
import { runFlow, type ProgressEvent } from "@silentrail/core";
import { baseUnitsToUsdc, usdcToBaseUnits } from "@silentrail/config";
```

`runFlow` takes an injected `submit`, so the browser supplies a wallet-adapter version
and the same orchestration code runs in both the CLI and the UI. No duplicated flow
logic. If you find yourself re-deriving fees or hook data in a component, stop — that
logic belongs in a package.

## Stretch

- Shareable receipt showing the broken link, with no identifying data in the URL.
- Live anonymity-set size for the private pool — the honest version of "how private is
  this?" See [the privacy model](../../docs/02-privacy-model.md).
- Mobile layout. The hackathon has a Solana Mobile track and Seeker phones as a prize;
  a responsive single column is most of the way there.
