# MenaFlow API — production image.
#
# The build follows what CI verifies: pnpm 12.8.1 with the committed lockfile,
# `pnpm run typecheck`, then the esbuild bundle to `artifacts/api-server/dist`.
# The owner console is built into the same bundle by the API's own build step, so
# there is one artifact and one process to run.
#
# The runtime stage carries the bundle plus pruned production node_modules for
# externalized native packages (`sharp` is external in build.mjs and imported at
# startup), and nothing that needs a toolchain: no pnpm, no source tree, no dev
# dependencies. `pg_dump`/`pg_restore` are NOT in this image on purpose — restoring
# a database from inside the application container is how an application container
# becomes a database client with the production credentials. Run
# `scripts/db-backup.mjs` from an operator machine or a scheduled job with its own
# image; see docs/PRODUCTION_DEPLOYMENT.md.

ARG NODE_IMAGE=node:24-bookworm-slim

# ---------------------------------------------------------------------------
# 1. Dependencies + build
# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS build
ENV PNPM_HOME="/pnpm" PATH="/pnpm:$PATH" CI=1
RUN corepack enable && corepack prepare pnpm@12.8.1 --activate
# The lockfile is the contract; a mismatched pnpm rewrites it and breaks CI.
RUN pnpm --version | grep -qx '12\.8\.1'

WORKDIR /app

# Manifests first: the dependency layer survives source edits.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
COPY artifacts/api-server/package.json artifacts/api-server/
COPY artifacts/menaflow-mobile/package.json artifacts/menaflow-mobile/
COPY artifacts/owner-console/package.json artifacts/owner-console/
COPY lib/api-spec/package.json lib/api-spec/
COPY lib/api-zod/package.json lib/api-zod/
COPY lib/api-client-react/package.json lib/api-client-react/
COPY lib/db/package.json lib/db/
COPY lib/legal/package.json lib/legal/
COPY scripts/package.json scripts/

RUN pnpm install --frozen-lockfile

COPY . .

# Same order as .github/workflows/ci.yml: types, then the bundle (which also
# builds the owner console via the API's package script).
RUN pnpm run typecheck
RUN pnpm --filter @workspace/api-server run build

# Prune production-only node_modules without a toolchain. esbuild externalizes
# native modules (`sharp`), so copying `dist` alone fails at boot with
# ERR_MODULE_NOT_FOUND before the listener opens. `scripts/runtime-bundle.test.mjs`
# boots this exact layout in an isolated directory on every `pnpm test`.
RUN pnpm --filter @workspace/api-server deploy --prod /prod/api

# ---------------------------------------------------------------------------
# 2. Runtime
# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime

# Postgres and Evolution are reached over the network, so the image needs no
# database client. A non-root user keeps a container escape from being a host
# escape.
RUN groupadd --system --gid 1001 menaflow \
  && useradd --system --uid 1001 --gid menaflow --create-home menaflow

ENV NODE_ENV=production \
    PORT=8080 \
    MENA_UPLOADS_FALLBACK_ROOT=/data/fallback

WORKDIR /app

# Layout is load-bearing: `app.ts` resolves the console as
# `new URL("../../owner-console/dist", import.meta.url)` from `dist/index.mjs`,
# which is `artifacts/owner-console/dist` in the build stage. Reproduce exactly
# that shape under /app rather than inventing a new env var.
COPY --from=build --chown=menaflow:menaflow /app/artifacts/api-server/dist /app/artifacts/api-server/dist
COPY --from=build --chown=menaflow:menaflow /prod/api/node_modules /app/artifacts/api-server/node_modules
COPY --from=build --chown=menaflow:menaflow /app/artifacts/owner-console/dist /app/artifacts/owner-console/dist

# Local media fallback is development-only; the directory exists so that a
# misconfigured production instance fails at startup validation (BUG-009) with a
# clear message rather than a permission error at upload time.
RUN mkdir -p /data/fallback && chown -R menaflow:menaflow /data

USER menaflow

EXPOSE 8080

# The image is healthy when readiness — database plus the columns the code
# queries — is true. Liveness alone would report a green container in front of a
# database it cannot read.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/readyz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# `node`, not pnpm: all JS is bundled and native externals are pre-installed, and
# a package manager in the entrypoint turns a missing binary into a container that
# restarts forever with a shell error instead of a server log.
CMD ["node", "--enable-source-maps", "/app/artifacts/api-server/dist/index.mjs"]
