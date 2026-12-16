FROM node:24-bookworm AS installer
WORKDIR /app

# Install bun and enable corepack for yarn
RUN corepack enable \
 && npm install -g bun

ARG VERSION
ENV VERSION="${VERSION}" \
    CI=true \
    YARN_NODE_LINKER=node-modules \
    YARN_ENABLE_SCRIPTS=true

# Copy dependency files first for better caching (includes all workspaces)
COPY package.json yarn.lock ./
COPY apps/web/package.json ./apps/web/
COPY apps/electron/package.json ./apps/electron/
COPY apps/admin/package.json ./apps/admin/
COPY packages/actions/package.json ./packages/actions/
COPY packages/analysis/package.json ./packages/analysis/
COPY packages/app-backend/package.json ./packages/app-backend/
COPY packages/app-kit/package.json ./packages/app-kit/
COPY packages/app-ui/package.json ./packages/app-ui/
COPY packages/create-app/package.json ./packages/create-app/
COPY packages/app-host/package.json ./packages/app-host/
COPY packages/app-runtime/package.json ./packages/app-runtime/
COPY packages/app-protocol/package.json ./packages/app-protocol/
COPY packages/app-sdk/package.json ./packages/app-sdk/
COPY packages/artifacts/package.json ./packages/artifacts/
COPY packages/auth-core/package.json ./packages/auth-core/
COPY packages/cli/package.json ./packages/cli/
COPY packages/database/package.json ./packages/database/
COPY packages/data-plane/package.json ./packages/data-plane/
COPY packages/drivers/package.json ./packages/drivers/
COPY packages/ee/package.json ./packages/ee/
COPY packages/export/package.json ./packages/export/
COPY packages/files/package.json ./packages/files/
COPY packages/i18n/package.json ./packages/i18n/
COPY packages/import/package.json ./packages/import/
COPY packages/mcp/package.json ./packages/mcp/
COPY packages/resultset/package.json ./packages/resultset/
COPY packages/schema-compare/package.json ./packages/schema-compare/
COPY packages/server-core/package.json ./packages/server-core/
COPY packages/shared/package.json ./packages/shared/
COPY packages/ui/package.json ./packages/ui/
COPY packages/web-utils/package.json ./packages/web-utils/

# Install dependencies (this layer is cached unless dependency files change)
RUN yarn install --immutable

# Copy source code
COPY . .

# Build application and bootstrap script
ARG DORY_APP_CATALOG_PUBLIC_KEY
ARG DORY_APP_CATALOG_URL
RUN NODE_OPTIONS=--max-old-space-size=4096 yarn run build \
 && rm -f apps/web/.next/standalone/.env apps/web/.next/standalone/.env.local \
 && rm -rf \
    apps/web/.next/standalone/apps/web/__registry__ \
    apps/web/.next/standalone/apps/web/app \
    apps/web/.next/standalone/apps/web/components \
    apps/web/.next/standalone/apps/web/dist-scripts \
    apps/web/.next/standalone/apps/web/hooks \
    apps/web/.next/standalone/apps/web/i18n \
    apps/web/.next/standalone/apps/web/lib \
    apps/web/.next/standalone/apps/web/registry \
    apps/web/.next/standalone/apps/web/scripts \
    apps/web/.next/standalone/apps/web/shared \
    apps/web/.next/standalone/apps/web/components.json \
    apps/web/.next/standalone/apps/web/drizzle.config.ts \
    apps/web/.next/standalone/apps/web/drizzle.pglite.config.ts \
    apps/web/.next/standalone/apps/web/eslint.config.mjs \
    apps/web/.next/standalone/apps/web/instrumentation-client.ts \
    apps/web/.next/standalone/apps/web/instrumentation.ts \
    apps/web/.next/standalone/apps/web/next.config.ts \
    apps/web/.next/standalone/apps/web/postcss.config.mjs \
    apps/web/.next/standalone/apps/web/posthog-setup-report.md \
    apps/web/.next/standalone/apps/web/registry.json \
    apps/web/.next/standalone/apps/web/tsconfig.json \
    apps/web/.next/standalone/apps/web/tsconfig.scripts.json \
    apps/web/.next/standalone/apps/web/vercel.json \
    apps/web/.next/standalone/apps/web/wrangler.toml \
 && find apps/web/.next/standalone/apps/web/.next/server -name '*.nft.json' -delete

FROM node:24-bookworm-slim AS runner

ENV NODE_ENV=production \
    HOSTNAME=0.0.0.0 \
    PORT=3000 \
    DORY_RUNTIME=docker \
    NEXT_PUBLIC_DORY_RUNTIME=docker \
    DORY_APPS_STORAGE_DIR=/app/localdata/apps \
    POSTGRES_MIGRATIONS_DIR=/app/postgres-migrations

# tzdata
RUN apt-get update && apt-get install -y --no-install-recommends tzdata ca-certificates \
 && rm -rf /var/lib/apt/lists/*

RUN mkdir -p /app/localdata/apps && chown -R node:node /app/localdata

# Use built-in node user for security
USER node

WORKDIR /app

COPY --from=installer --chown=node:node /app/apps/web/.next/standalone ./
COPY --from=installer --chown=node:node /app/apps/web/public ./apps/web/public
COPY --from=installer --chown=node:node /app/apps/web/dist-scripts/app-host ./apps/web/dist-scripts/app-host
COPY --from=installer --chown=node:node /app/apps/web/dist-scripts/bootstrap.mjs ./dist-scripts/bootstrap.mjs
COPY --from=installer --chown=node:node /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=installer --chown=node:node /app/packages/database/src/postgres/migrations ./postgres-migrations

EXPOSE 3000
CMD ["sh", "-c", "node dist-scripts/bootstrap.mjs && exec node apps/web/server.js"]
