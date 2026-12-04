# Project structure

## Workspace map

The repository is a pnpm workspace. Its current package boundaries are:

| Path                        | Package                       | Responsibility                                                                    |
| --------------------------- | ----------------------------- | --------------------------------------------------------------------------------- |
| `artifacts/api-server`      | `@workspace/api-server`       | Express 5 API, Clerk auth + Clerk proxy allowlist, background workers, `/owner` host |
| `artifacts/menaflow-mobile` | `@workspace/menaflow-mobile`  | Expo Router client for iOS, Android, and web                                       |
| `artifacts/owner-console`   | `@workspace/owner-console`    | Read-only Vite SPA for project owners, served by the API at `/owner`               |
| `lib/api-spec`              | `@workspace/api-spec`         | `openapi.yaml` source contract and Orval code-generation command                   |
| `lib/api-zod`               | `@workspace/api-zod`          | Generated Zod request/response schemas shared by server and client                 |
| `lib/api-client-react`      | `@workspace/api-client-react` | Generated API client, React Query hooks, and origin-scoped auth (`custom-fetch.ts`) |
| `lib/db`                    | `@workspace/db`               | Native-ESM Drizzle schema, PostgreSQL pool, Supabase/development DB host guard     |
| `lib/legal`                 | `@workspace/legal`            | Versioned privacy/terms/data-deletion copy shared by legal pages                   |
| `scripts/` (root)           | — (not a package)             | Operational Node scripts, `dev.mjs`, backups, and deploy/quota/migration guards    |
| `supabase/migrations/`      | — (not a package)             | Ordered SQL migrations — the only DDL applied to the database                      |

## Entry points and dependencies

- The API starts at `artifacts/api-server/src/index.ts`, creates the Express application in `src/app.ts`, and mounts the health and feature routers from `src/routes/index.ts`.
- API feature routes live in `src/routes/`. `social.ts` handles social connection status, WhatsApp pairing, group selections, and disconnect; `whatsapp-messages.ts` handles WhatsApp group-message and media endpoints; `whatsapp-sync.ts` owns synchronization status/settings and webhook HTTP handlers. `whatsapp-groups.ts` owns the connected-group listing endpoint and connection validation used by group routes; `whatsapp-auto-replies.ts` handles WhatsApp auto-reply settings and testing; `whatsapp-route-errors.ts` centralizes Evolution error responses and `whatsapp-route-utils.ts` contains shared request-value parsing. `meta.ts` owns Meta OAuth/connect/disconnect handlers; post endpoints are split across `posts.ts` (composition root), `posts-read.ts`, `posts-write.ts` (`POST /posts` + `PATCH /posts/:id` guarded by `post-write-policy.ts`), `posts-workflow.ts`, `posts-publishing.ts` (manual publish, approve-before-publish, Facebook verification), and `posts-domain.ts` (auto-publish queue + readiness via `lib/post-readiness.ts`); product endpoints are split across `product-management.ts` (CRUD, `/import-post`, `POST /social/products/:id/verify`), `product-publishing.ts`, `product-extractions.ts`, `product-catalog.ts`, `product-media.ts`, and `product-post-text.ts`; `owner.ts` serves the owner console API under `/api/owner`; `ai.ts` and `access.ts` cover AI and access-related endpoints.
- Backend integration and domain logic belongs in `artifacts/api-server/src/lib/`. Current focused modules include Meta OAuth/media/publishing helpers and WhatsApp pairing, group normalization, message scoping, album association, media download, synchronization and webhook processing in `whatsapp-sync.ts`. The automatic message-to-post pipeline (`whatsapp-marketing*.ts`, the `whatsapp-marketing` worker, `POST /posts/process-whatsapp-backlog` and `POST /posts/from-message`) was removed on 2026-11-30: it was disabled by default, nothing in the mobile app called it, and every synced group message still wrote a `mena_content_jobs` row that no worker consumed. Group messages reach posts only through the product extraction → review → publish pipeline Inbound delivery is its own concern: `inbound-webhook-diagnostics.ts` names every webhook outcome, `inbound-delivery-log.ts` (with `inbound-delivery-log-policy.ts` for its bounds) records them for a few days, and `inbound-diagnostics.ts` turns those records into the issues the reply-settings screens show.
- The mobile entry is `artifacts/menaflow-mobile/app/_layout.tsx`; filesystem routes are in `app/`, shared UI in `components/`, and app-level state in `context/`. The Sources route keeps the Meta/WhatsApp connection and synchronization flows in `app/(tabs)/sources.tsx`, while `components/sources/SourcesConnectionsPanel.tsx` and `components/sources/WhatsAppSyncStatusPanel.tsx` own the platform-connection and sync-status views. The Content route keeps screen state and actions in `app/(tabs)/content.tsx`, delegates grouped post rendering to `components/content/ContentPostList.tsx` and edit/publish dialogs to `components/content/ContentPostDialogs.tsx`, and uses `lib/content-utils.ts` for post and media display helpers.
- Pure view-data transformations specific to a mobile feature can live beside the app in `artifacts/menaflow-mobile/lib/`; for example, `source-message-groups.ts` groups WhatsApp messages and media for the Sources screen. Content feature helpers belong in `lib/content-utils.ts`. Focused feature UI such as the WhatsApp group-message card belongs under `components/sources/`, while post list, dialog, and shared content styles live under `components/content/`. Keep feature-specific logic there rather than importing server modules into the client.
- `lib/api-spec` is the source contract. Generated schemas in `lib/api-zod` and the client in `lib/api-client-react` are consumed by the server and mobile app respectively. Regenerate those outputs through the API-spec package rather than editing generated files by hand.
- `lib/db` owns database schemas and connection setup. Server routes/services depend on this package; client packages should not.

The intended dependency direction is:

```text
mobile app ──> api-client-react ──> api-zod
API server ──> api-zod
API server ──> db
api-spec ──> generated api-client-react and api-zod
```

Keep generated API contracts and database access at their existing package boundaries. Add shared code only when it has multiple real consumers and does not pull server-only secrets or dependencies into the mobile bundle.

## Environment configuration

- The root `.env` is the local configuration source. `.env.example` documents supported variables using placeholders; never copy secrets into it.
- Keep server credentials (database URL, provider secrets, encryption keys, Evolution credentials) server-side. Only Expo variables intentionally prefixed with `EXPO_PUBLIC_` belong in the client build.
- The DB package resolves the root `.env` from supported workspace-relative locations when `DATABASE_URL` is not already set. Operational scripts also load the root environment before connecting.
- Deployment/build systems may inject environment variables directly. Expo public variables are embedded at build time and therefore need to be set in the environment used for that build.
- Meta token encryption uses `ENCRYPTION_KEY`. During a controlled key rotation, `ENCRYPTION_KEY_PREVIOUS` may be supplied through the deployment secret manager; tokens are re-encrypted with the current key when used by account-detail or publishing requests. Remove the previous key after verifying every affected connection has rotated. Never restore the removed source-code key as a fallback. `META_GRAPH_VERSION` is the preferred Meta Graph API version setting; `VITE_META_GRAPH_VERSION` and `FACEBOOK_GRAPH_VERSION` remain supported as legacy aliases.
- **Historical note — Meta crypto verification (2026-10-16):** a fresh read-only check loaded `DATABASE_URL` from the repository-root `.env` (no inherited database setting in the verification process) while `NODE_ENV` was `development`. The configured endpoint hostname classified as loopback/private, but PostgreSQL reported a non-private server address; the database name did not identify itself as development/test. This is consistent with a local/private proxy or forwarding path to a remote database, but does not prove that explanation or identify the target as development, staging, or production. Therefore the earlier report's description of the checked records as definitively “local” was unsupported, and the separate claim that the exact prior check definitively targeted a remote database cannot be reconstructed: its temporary script and connection diagnostics were not retained. The target environment remains unverified.
- **Historical note — Meta crypto verification (2026-10-19):** read-only checks again found three connection rows: two ciphertexts parse as the supported `IV:tag:ciphertext` format and decrypt with the currently configured key; one does not parse as that format. The prior-key environment variable was not configured, and no stored token was printed or changed. The nonconforming value cannot be classified as an old-key ciphertext; if it does not match a documented encoding or a securely available previous key, that connection will need to be reconnected. The database target remains unverified as development, staging, or production; do not run a bulk migration or delete data based on this snapshot.

## Tests and build commands

- `pnpm dev` runs the API server and Expo dev server together via `scripts/dev.mjs` (`pnpm dev -- --api` or `--mobile` for one side).
- `pnpm lint` runs ESLint across the server, shared libraries, operational scripts, mobile app, and owner console, including core correctness rules (`no-undef` on JS/MJS), targeted `@typescript-eslint` rules, `react-hooks/rules-of-hooks`, `react-hooks/exhaustive-deps`, and a 3,800-code-line ceiling on frontend `.tsx` files.
- `pnpm test` runs every `*.test.mjs` under `node --test` with native type stripping — server unit/route tests, real-PG suites, mobile `lib/` tests, owner-console unit and jsdom component tests (`test-support/register-tsx.mjs`), and root deployment/quota guards.
- PostgreSQL suites (`*.postgres.test.mjs`, `lib/subscription-trigger.postgres.test.mjs`, `routes/product-extractions.test.mjs`, `lib/whatsapp-album-upsert.test.mjs`) use `lib/test-support/pg-test-harness.mjs`. Locally they skip when no `MENAFLOW_TEST_DATABASE_URL` / `TEST_DATABASE_URL` / loopback `DATABASE_URL` is reachable; set `MENAFLOW_REQUIRE_PG=true` to fail instead of skipping. CI runs them against `postgres:16-alpine` and fails if any PG test skips.
- `pnpm run typecheck` runs `tsc --build` for `lib/*` followed by `tsc --noEmit` in each `artifacts/*` package.
- `pnpm build` runs typechecking followed by package builds: API esbuild bundle + owner-console Vite build + non-destructive Expo web export to `artifacts/menaflow-mobile/dist/`. The destructive native Expo Go bundler (deletes `static-build/` and spawns Metro) is separate: `pnpm --filter @workspace/menaflow-mobile run build:static` (requires `EXPO_PUBLIC_DOMAIN`).

## Repository-specific notes

- `artifacts/` is the configured location for deployable applications, not disposable generated output.
- Deployment: `Dockerfile` + `compose.yml` + `.env.production.example` define one API process and the WhatsApp bridge; the database and media stay on Supabase (the code refuses other hosts). `scripts/db-backup.mjs` takes, verifies and restores backups; `scripts/deploy-contract.test.mjs` keeps the definition honest. The API takes a PostgreSQL advisory lock (`lib/queue-driver-lock.ts`) before starting any worker, so two processes can never consume the same queue.
- `artifacts/mockup-sandbox` (a standalone Vite design sandbox deployed to Vercel) was removed on 2026-11-30: every feature was being designed twice and parts of the previews never reached the app. Design is reviewed in the real app on a device; `docs/CONTENT_POSTS_*.md` still describe the previews as historical references.
- `lib/` contains active workspace packages and generated API contract outputs.
- `.agents/` contains owner-scope guidance for coding agents; retain it as project instructions, not runtime application code.
- The API's configured app-domain fallbacks for Meta callbacks, signed media, and Evolution webhooks are development-only. Those production integrations require explicitly configured public HTTPS origins.
- Mobile design system (2026-12-03 UI/UX review): color tokens live in `constants/colors.ts`; the scheme-independent **typography / spacing / radius scales** live in `constants/design.ts`. Shared primitives — `AppSheet` (bottom sheet), `AppChip` (selectable chip), `AppImage` (remote image with fallback) — live in `components/` and are the migration targets for the hand-rolled Modals, chips, and image fallbacks. New UI should use the scales and primitives; existing screens migrate when touched, not in a bulk rewrite. The mobile app is **portrait-locked** (`app.json` `orientation: "portrait"`) even with `supportsTablet: true`, so the ≥1024px side-navigation rail only appears on wide web, never on iPad — a deliberate phone-first decision.
