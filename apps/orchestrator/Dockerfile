# Multi-stage so the shipped image carries no toolchain.
#
# The image hash is part of the enclave measurement, so **keep this file
# deterministic**. A non-reproducible build makes the published attestation
# unverifiable by anyone but us, which defeats the point — see ADR-0009
# requirement 3.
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
RUN pnpm --filter @lethe/orchestrator build

FROM node:20-alpine
WORKDIR /app
RUN corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/ ./packages/
COPY apps/orchestrator/package.json ./apps/orchestrator/
RUN pnpm install --frozen-lockfile --prod --filter @lethe/orchestrator...

COPY --from=builder /app/apps/orchestrator/dist ./apps/orchestrator/dist

# Run unprivileged. The enclave protects us from the host, not from ourselves.
USER node

EXPOSE 8787
CMD ["node", "apps/orchestrator/dist/index.js"]
