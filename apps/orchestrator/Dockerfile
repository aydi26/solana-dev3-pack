# Multi-stage so the shipped image carries no toolchain.
#
# The image hash is part of the enclave measurement, so **keep this file
# deterministic**. A non-reproducible build makes the published attestation
# unverifiable by anyone but us, which defeats the point — see ADR-0009
# requirement 3.
#
# Determinism has one consequence worth spelling out, because it was violated
# here for six merges: every compiled artifact in the final stage must come
# from `--from=builder`, never from the build context. `dist/` is gitignored,
# so a clean clone has none — a context COPY therefore bakes whatever happened
# to be on the developer's disk, or nothing at all.
#
# `.dockerignore` at the repo root is load-bearing for the same reason. Without
# it the context COPYs overlay the install layer with the host's pnpm
# `node_modules` — every entry a symlink to an absolute host path — and
# `tsc --build` then finds every project "up to date" and compiles nothing.
FROM node:20-alpine AS builder
WORKDIR /app

RUN corepack enable

# Workspace manifests first, so a source-only change does not reinstall.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json tsconfig.json ./
COPY packages/config/package.json      ./packages/config/
COPY packages/magicblock/package.json  ./packages/magicblock/
COPY packages/cctp/package.json        ./packages/cctp/
COPY packages/hyperliquid/package.json ./packages/hyperliquid/
COPY packages/core/package.json        ./packages/core/
COPY apps/orchestrator/package.json    ./apps/orchestrator/
RUN pnpm install --frozen-lockfile --filter @lethe/orchestrator...

COPY packages/ ./packages/
COPY apps/orchestrator/ ./apps/orchestrator/
# `tsc --build` walks apps/orchestrator/tsconfig.json's project references, so
# this one command emits dist/ for all five packages as well.
RUN pnpm --filter @lethe/orchestrator build

FROM node:20-alpine
WORKDIR /app
RUN corepack enable

# Manifests only — the same set as the builder, so --frozen-lockfile can
# resolve every `workspace:*` link.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/config/package.json      ./packages/config/
COPY packages/magicblock/package.json  ./packages/magicblock/
COPY packages/cctp/package.json        ./packages/cctp/
COPY packages/hyperliquid/package.json ./packages/hyperliquid/
COPY packages/core/package.json        ./packages/core/
COPY apps/orchestrator/package.json    ./apps/orchestrator/
RUN pnpm install --frozen-lockfile --prod --filter @lethe/orchestrator...

# Compiled output, from the builder. Each @lethe/* manifest resolves its
# `import` condition to ./dist/index.js, so these are what Node actually loads;
# no src/ and no toolchain reach the image.
COPY --from=builder /app/packages/config/dist      ./packages/config/dist
COPY --from=builder /app/packages/magicblock/dist  ./packages/magicblock/dist
COPY --from=builder /app/packages/cctp/dist        ./packages/cctp/dist
COPY --from=builder /app/packages/hyperliquid/dist ./packages/hyperliquid/dist
COPY --from=builder /app/packages/core/dist        ./packages/core/dist
COPY --from=builder /app/apps/orchestrator/dist    ./apps/orchestrator/dist

# The flow store is the only path this process writes, and it must be writable
# *after* the privilege drop below: /app belongs to root, so a relative default
# of .lethe/flows would make FlowStore.open fail with EACCES at boot.
ENV LETHE_FLOW_STORE_DIR=/app/.lethe/flows
RUN mkdir -p /app/.lethe/flows && chown -R node:node /app/.lethe

# Run unprivileged. The enclave protects us from the host, not from ourselves.
USER node

EXPOSE 8787
CMD ["node", "apps/orchestrator/dist/index.js"]
