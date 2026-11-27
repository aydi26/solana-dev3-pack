# Deploying

Two deployables, with very different risk profiles.

|                     | What                      | Where                   | State                                                                                    |
| ------------------- | ------------------------- | ----------------------- | ---------------------------------------------------------------------------------------- |
| `apps/web`          | Static Vite bundle        | Vercel                  | **Ready** — `vercel.json` is committed                                                   |
| `apps/orchestrator` | Node service holding keys | Phala Cloud (Intel TDX) | **Blocked** — see [the packaging blocker](#the-orchestrator-cannot-be-containerised-yet) |

---

## The web app on Vercel

`vercel.json` at the repo root configures everything. Import the repo in Vercel and
**leave Root Directory empty** — the config builds from the monorepo root, which is what
lets pnpm resolve the three `@lethe/*` workspace dependencies.

```json
"installCommand": "pnpm install --frozen-lockfile",
"buildCommand":   "pnpm --filter @lethe/web build",
"outputDirectory": "apps/web/dist"
```

Verified locally against a clean frozen install: 878 modules, ~9.5s, no absolute paths
in the bundle.

### Why the rewrite is not optional

```json
"rewrites": [{ "source": "/(.*)", "destination": "/" }]
```

The app uses `BrowserRouter` with `/resources` and `/team`. Without this, **every refresh
on a sub-route and every shared link returns 404 from the static host.** A judge who
follows a link to `/team` sees a Vercel error page. One line, and it is the single
cheapest demo save in this document.

### Headers, and why these ones

`Referrer-Policy: no-referrer` matters more here than in a typical app. The browser calls
three third parties directly — Circle's Iris fee endpoint, Hyperliquid's info API, and a
Solana RPC. Without it, each of those requests carries the page URL in `Referer`. The URL
is not secret, but a privacy product should not be in the business of volunteering
metadata it does not need to send.

`X-Frame-Options: DENY` stops the UI being framed by a lookalike that reads what the user
types into the destination field.

No CSP yet. One is worth adding, but the WebGL shader, the wallet adapters and the
inlined font CSS all need auditing against it first, and a CSP that breaks wallet connect
during a demo is worse than no CSP. Tracked as follow-up.

---

## `VITE_*` variables are public. Read this before setting them.

Vite **inlines** `import.meta.env.VITE_*` into the bundle at build time. Every one of
these ends up in JavaScript served to anyone who loads the page:

| Variable                      | Safe to publish?                   |
| ----------------------------- | ---------------------------------- |
| `VITE_LETHE_NETWORK`          | yes                                |
| `VITE_LETHE_ORCHESTRATOR_URL` | yes — it is a public endpoint      |
| `VITE_LETHE_PRIVATE_CLUSTER`  | yes                                |
| `VITE_LETHE_MAX_AMOUNT_USDC`  | yes                                |
| `VITE_SOLANA_RPC_URL`         | **only if it contains no API key** |

**Do not put a Helius, Triton or QuickNode key in `VITE_SOLANA_RPC_URL`.** It will be
readable in the bundle and anyone can spend your quota. There is no way to hide it — this
is a property of static builds, not a configuration mistake you can fix later.

The chosen resolution: **a public RPC endpoint for the browser, the paid key for the CLI
and the orchestrator.** The browser only needs the RPC to display balances, so a
rate-limited public endpoint is adequate, and it creates no collection point. The
alternative — proxying RPC through the orchestrator — would put a server in the request
path, which `apps/web/README.md` forbids for exactly the reason you would expect.

Set the five variables in Vercel's dashboard under Settings → Environment Variables, for
Production and Preview. Then **verify what actually shipped**:

```bash
grep -o 'https://[^"]*' apps/web/dist/assets/*.js | sort -u
```

If a key appears there, rotate it.

---

## Pre-deploy checklist

- [ ] The five `VITE_*` variables set in Vercel, with **no API key** in the RPC URL
- [ ] `pnpm --filter @lethe/web build` green locally
- [ ] `grep` for leaked keys in `dist/assets/*.js` (command above)
- [ ] A sub-route tested on the deployed URL — load `/team`, then **hard-refresh it**
- [ ] The orchestrator URL points at something that is actually running, or the faucet
      button shows a network error to every visitor
- [ ] Opened on a phone. The money widget has no mobile breakpoint yet; know what it
      looks like before a judge does.

---

## The orchestrator cannot be containerised yet

`node apps/orchestrator/dist/index.js` does not start, so the `Dockerfile` `CMD`,
`pnpm --filter @lethe/orchestrator start`, and any Phala deploy all fail at the first
import.

**Cause.** All five workspace packages declare their entry point as TypeScript source:

```json
"main":    "./src/index.ts",
"exports": { ".": "./src/index.ts" }
```

So a compiled `dist/index.js` resolves `@lethe/config` to a `.ts` file. Node cannot load
it:

```
$ node apps/orchestrator/dist/index.js
Error [ERR_MODULE_NOT_FOUND]: Cannot find module
  '.../packages/config/src/addresses.js'
  imported from '.../packages/config/src/index.ts'
```

On the `node:20-alpine` the Dockerfile pins it fails one step earlier, with
`ERR_UNKNOWN_FILE_EXTENSION ".ts"` — Node 20 has no type stripping at all.

**Why it survived six merges.** `pnpm verify` typechecks, lints and tests. It never
_executes_ a built artifact, and CI never ran at all. Meanwhile `tsx` resolves TypeScript
happily, so the service works all day in development:

```bash
npx tsx apps/orchestrator/src/index.ts   # binds :8787, healthy
```

**The fix**, in three parts, none individually sufficient:

1. Dual entry points in all five `packages/*/package.json` — `import`/`types` on
   `./dist/`, a `development` condition keeping `./src/index.ts` for tsx, vitest and vite.
2. `apps/orchestrator/Dockerfile` must `COPY --from=builder /app/packages ./packages`. It
   currently copies `packages/` from the **build context**, and `dist/` is gitignored, so
   a clean clone bakes sources only.
3. A `.dockerignore`. Without one, `COPY` overlays the install layer with the host's
   `node_modules` — every entry of which is a symlink to an absolute host path — and
   bakes whatever stray `dist/` happens to be on the developer's disk. That also voids
   the build determinism the Dockerfile's own header requires for the enclave
   measurement.

**Until then, run it with `tsx`.** `docker compose -f apps/orchestrator/docker-compose.yml up`
is the documented development path and uses the dstack simulator.

---

## Phala Cloud, when the container builds

Per [ADR-0009](adr/0009-run-the-orchestrator-in-a-tee.md):

```bash
phala deploy -n lethe-orchestrator \
  -c apps/orchestrator/dstack-compose.yml \
  -e apps/orchestrator/.env.sealed --wait

phala cvms attestation
phala verify <cvm-id>
```

Two rules from that ADR that silently void the privacy if broken:

- **No secret in `dstack-compose.yml`.** The compose hash is public and part of the
  measurement. Secrets go through dstack's encrypted env management, sealed to the
  enclave.
- **Never derive the relay key.** Derivation binds to the enclave measurement, so a code
  change would orphan a pre-activated, funded HyperCore account. Sealed secret, not
  derived key — see **OQ-7**.

And: **do not redeploy while flows are in flight.** A new measurement re-derives every
per-flow key, and anything mid-pipeline becomes unreachable. Drain first.
