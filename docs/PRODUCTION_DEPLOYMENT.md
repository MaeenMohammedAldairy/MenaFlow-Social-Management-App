# Production deployment

MenaFlow is deployed as separate services: an Express API, PostgreSQL, and an Expo application. No hosting provider or production deployment of the API is configured by this repository, so these steps prepare and verify a deployment but do not deploy it. The root `vercel.json` only configures SPA routing for the Expo web build (it does not host the API; its rewrites leave `/api/` and `/owner` to the API).

## API service

Use Node.js 24 and pnpm with the committed lockfile:

```sh
pnpm install --frozen-lockfile
pnpm test
pnpm run typecheck
pnpm --filter @workspace/api-server run build
pnpm --filter @workspace/api-server run start
```

Meta automatic replies and Meta order-confirmation messages run inside the API
process. Set `META_AUTO_REPLY_WORKER_ENABLED=false` to disable automatic
conversation replies; the order-confirmation queue remains active.
All enabled background queue workers also start inside the API process, so a
long-lived host needs no separate worker service and no change to the API start
command. That sentence is only true while the process lives — see *Driving the
queues on a frozen runtime* below. The standalone command `pnpm --filter @workspace/api-server run start:worker`
remains available for isolated use; do not run it alongside the API process,
because both processes would consume the same queues. `MENA_WORKER_NAME` only
selects a worker when using that standalone command; the API starts all enabled
workers. Its supported values are `"all"` (default) or any of the 33 worker
names registered in `artifacts/api-server/src/lib/app-workers.ts`:
`subscription-warning`, `whatsapp-webhook-inbox`, `whatsapp-webhook-inbox-retention`, `scheduled-posts`,
`post-metrics`, `approved-posts`, `post-publish-recovery`, `product-publication`,
`workspace-deletion`, `clerk-account-deletion`, `auto-reply-recovery`,
`whatsapp-direct-message-retention`, `whatsapp-sender-reconciliation`,
`inbound-webhook-retention`,
`client-error-report-retention`,
`meta-auto-replies`, `meta-order-confirmations`, `whatsapp-auto-replies`,
`whatsapp-webhook-self-heal`, `whatsapp-order-confirmations`,
`meta-webhook-subscriptions`, `product-extraction`,
`product-extraction-media-relink`, `product-extraction-queue`, `media-download`,
`media-thumbnails`, `order-buyer-notifications`, `whatsapp-media-retention`,
`push-notifications`, `push-receipts`, `push-token-retention`,
`push-notification-retention`, or `rate-limit-retention` to run a single worker
loop. Keep `meta-webhook-subscriptions` on a single active driver
via the shared PostgreSQL queue-driver advisory lock (one worker replica or
API loops owning the lock) until its reconciliation work uses cross-process claims.
`GET /api/readyz` returns a `workers` array describing every started loop
(`name`, `intervalMs`, `running`, `lastRunStartedAt`, `lastRunFinishedAt`,
`lastRunDurationMs`, `consecutiveErrors`, `stale`) plus `staleWorkers`, the names
that have missed several cycles. No `lastError`/`lastErrorAt` here — that text is
a Drizzle query string naming tables and columns, and this endpoint is
unauthenticated; the verbose fields are at
`GET|POST /api/internal/worker-diagnostics` behind the worker-tick secret. A worker
that stops running is invisible in request metrics, so point an uptime monitor at
the response and alert when a worker is `stale`, when `staleWorkers` is non-empty,
or when `consecutiveErrors` keeps climbing.

### Driving the queues on a frozen runtime

`setInterval` is the only driver in that layout, and a serverless platform freezes
the process between requests. On 2026-11-27 that was not theoretical: four media
rows sat past `next_attempt_at` and thirteen WhatsApp product-extraction jobs sat
past their own `next_run_at` — every one of them waiting for a tick that would
only happen if a merchant opened the app. A queue whose progress depends on
customer traffic is not a queue.

`POST /api/internal/worker-tick` runs one pass over the same worker list the loops
use, and it is the piece a scheduler needs. It returns HTTP 503 with
`WORKER_TICK_PARTIAL_FAILURE` if any worker fails; alert on non-2xx responses.
It may still complete other workers during the same pass:

```
curl -fsS -X POST "$API_URL/api/internal/worker-tick" \
  -H "Authorization: Bearer $MENA_WORKER_TICK_SECRET"
```

| Variable | Meaning |
| --- | --- |
| `MENA_WORKER_TICK_SECRET` | Comma-separated bearer secrets, each at least 24 characters. **Unset (and no `CRON_SECRET`) means the route answers `503 TICK_DISABLED` and touches no queue** — a deployment that has not decided is closed, not open. List two values while rotating. |
| `CRON_SECRET` | Used when no dedicated secret is set: Vercel sends it automatically as `Authorization: Bearer <CRON_SECRET>` for a cron declared in `vercel.json`. |
| `MENA_WORKER_TICK_BUDGET_MS` | Wall-clock limit for one pass (default `25000`, `0` = unlimited). Workers the budget did not reach come back as `deferred`, so a pass answers with what it skipped instead of being killed mid-flight. |

Three ways to drive it, in order of how much they change the deployment:

1. **Vercel Cron — not available from this repository as shipped.** `vercel.json` serves the web app only: it declares no `crons` (asserted by `artifacts/menaflow-mobile/app/sso-callback.test.mjs`), and its SPA rewrite excludes `/api/` and `/owner`, so a cron pointed at `/api/internal/worker-tick` on a Vercel deployment that does not run the API would reach nothing. If the API is later deployed as a Vercel project, add the cron there and set `CRON_SECRET`; Vercel sends it as `Authorization: Bearer <CRON_SECRET>`. The route accepts **both `GET` and `POST`** (`routes/worker-tick.ts`) with the same bearer check; both return `Cache-Control: no-store` and are fail-closed when no secret is configured. Hobby allows one schedule per day, so a minute-level cadence needs Pro. For the API as shipped, use option 2 or an external scheduler sending `POST`.
2. **A scheduled command** — GitHub Action, `systemd` timer, a container `command` — running `pnpm --filter @workspace/api-server run start:worker` with `MENA_WORKER_RUN_ONCE=true`. It takes one pass, logs `ran`/`failed`/`busy`/`deferred`, exits `1` if any worker failed, and exits. Set `MENA_WORKER_TICK_BUDGET_MS=0` to always take every queue. `MENA_WORKER_NAME` narrows it to one family, exactly as in loop mode.
3. **A long-lived worker service** running `start:worker` (no `MENA_WORKER_RUN_ONCE`), which is the original layout: timers, no HTTP surface. Keep it to one replica for `meta-webhook-subscriptions` as above, and set `MENA_API_WORKERS_ENABLED=false` on all API replicas.

The route never reads a workspace's records and returns none, so the secret can be
given to a scheduler without giving it the data. All drivers (API loops, standalone workers, and ticks) acquire the same PostgreSQL
session advisory lock. A tick returns `503 WORKER_DRIVER_BUSY` if another driver
owns it. To use a scheduler or standalone worker instead of API loops, set
`MENA_API_WORKERS_ENABLED=false` on **every** API replica. A lost lock stops new
workers from starting, but cannot cancel an external request already in flight;
individual queues still need idempotency and safe claims. Use a direct or
session-pooled PostgreSQL connection, not transaction pooling, for this lock.
To restrict a
pass to one queue, append `?workers=media-download,product-extraction`. The `whatsapp-auto-replies` worker also
stops answering a chat that receives more than
`WHATSAPP_AUTO_REPLY_HOURLY_LIMIT` automatic replies in an hour (default 12,
maximum 100) to keep two automated systems from answering each other forever;
the Meta worker applies the same ceiling per conversation through
`META_AUTO_REPLY_HOURLY_LIMIT`. A WhatsApp message older than
`WHATSAPP_AUTO_REPLY_MAX_AGE_MINUTES` (default 720, maximum 10080) is no longer
answered automatically, so a delayed queue cannot reply to yesterday's question.
Turning auto replies off drops the replies already queued for that workspace
instead of failing them one by one while the worker drains the queue.
A Meta automatic reply that cannot be generated because of a missing budget or
provider configuration is **paused**, not failed:
`SUBSCRIPTION_LIMIT_REACHED:aiGenerations` (the workspace used its monthly AI
quota), `WORKSPACE_SUBSCRIPTION_MISSING`, `WORKSPACE_SUBSCRIPTION_PLAN_INVALID`,
`MISSING_OPENAI_KEY`, `MISSING_GEMINI_KEY`, `MISSING_AI_PROVIDER_KEY` and
`AI_MODEL_NAME_INVALID` keep the job in `queued` with a delayed `nextRunAt`,
record the `errorCode`, and return the unspent attempt (`status` only transitions
to `skipped` if the 24-hour reply window expires before the limit lifts), so the
mobile inbox can explain the cause and offer a retry instead of claiming the
send failed. Nothing was sent to Meta in those cases, so `POST
/api/social/meta-inbox/items/:id/auto-reply` may requeue the reply; entries whose
outcome is `unknown` are deliberately refused to prevent a second delivery.
Raise the plan (or wait for the monthly reset, UTC) to clear the quota pause;
messages older than the 24-hour reply window are skipped again on retry.

The `whatsapp-auto-replies` worker claims WhatsApp reply events from a durable
queue. Leases prevent concurrent sends for the same event. Recovery requeues
expired pre-send work and marks expired in-flight sends unknown without
resending them.
The `whatsapp-order-confirmations` worker sends one transactional WhatsApp
confirmation after an authorized merchant changes a WhatsApp-origin draft to
confirmed. It never resends an ambiguous send result.
The `whatsapp-direct-message-retention` worker removes expired private WhatsApp
messages in bounded batches; keep it enabled wherever the direct inbox is used.

Evolution media downloads use the single `media-download` worker registered in
`app-workers.ts`. It runs in the API process by default and is disabled only by
`WHATSAPP_MEDIA_DOWNLOAD_WORKER_ENABLED=false`. The former
`WHATSAPP_MEDIA_DOWNLOAD_INLINE_WORKER_ENABLED` setting is ignored: existing
`true` or `false` values do not disable media processing or start a second loop.
Monitoring should use the `media-download` heartbeat rather than the removed
`evolution-media-download` name. For an external monitor with a name-specific
filter, update that filter during the rollout: old API instances may still report
`evolution-media-download` until replaced, while this release reports
`media-download`. Verify the new name in `workers`, alert on its `stale` or
repeated `consecutiveErrors`, and alert if an expected worker is missing after
the startup grace period. `/api/readyz` returns HTTP 200 even for stale workers,
so a status-code-only check is insufficient. Add `?strict=1` (e.g.
`/api/readyz?strict=1`) to make the probe answer **503** whenever any worker in
this process is stale or the database is down; the body names the stale
workers. The default stays 200 because a resumed instance reads stale until its
first pass lands. Worker snapshots are per process:
replicas without the queue-driver lock may legitimately have no workers, and a
separate worker or scheduled tick is not reflected in an API process's loop
snapshots. Configure monitoring against the actual queue driver and inspect the
appropriate scheduler/job health when using ticks. An external monitoring service
must be configured separately; this repository does not provision one.

`/api/readyz` is mounted before the session middleware and skipped by the rate
limiter, so it is unauthenticated by design — and it therefore publishes **no
worker error text**: `lastError` is a Drizzle `Failed query: …` string, i.e.
table and column names, which a public probe has no business exposing. It
reports `consecutiveErrors` and the stale-worker names instead. For the verbose
snapshot — each worker's `lastError`, `lastErrorAt`, last run and duration — use
`GET|POST /api/internal/worker-diagnostics`, which is behind the same
`MENA_WORKER_TICK_SECRET` (or `CRON_SECRET`) bearer as `/internal/worker-tick`
and answers `503 TICK_DISABLED` when no secret is configured. Point the
scheduler's own health check at the tick, and the diagnostics route at your log
collector; never at `/readyz`.

### Owner console

The internal owner dashboard is served by this same API process at `/owner`
(no extra host, no extra database migration). It is built by the API's own build
step (`artifacts/api-server/build.mjs`), so hosts that only run
`pnpm --filter @workspace/api-server build` still ship it; set
`MENA_SKIP_OWNER_CONSOLE_BUILD=1` to opt out. Enable access with
`MENA_OWNER_CONSOLE_TOKEN` and/or `MENA_OWNER_USER_IDS`. Without those variables
every `/api/owner/*` route answers 404. See `docs/OWNER_CONSOLE.md` for the security model and endpoints.

The API build script replaces only `artifacts/api-server/dist`. The mobile package's `build` script removes `artifacts/menaflow-mobile/static-build` and clears Metro caches; inspect or back up those outputs before running it.

Configure these API variables in the hosting provider's secret/configuration manager:

- `NODE_ENV=production`, `PORT`, `DATABASE_URL`
- `CLERK_SECRET_KEY`, and `CLERK_PUBLISHABLE_KEY` (or `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`)
- `ENCRYPTION_KEY` (at least 32 characters); optionally `ENCRYPTION_KEY_PREVIOUS` during a controlled rotation only
  Encrypted values written by this release use the `v2:` format (scrypt-derived key; see `artifacts/api-server/src/lib/meta-token-crypto.ts`). Older rows stay readable; they become v2 only when a value is written again (for example a token refresh, or a read through the `ENCRYPTION_KEY_PREVIOUS` path). **Do not roll the API back to a build that predates `v2:`** — those builds cannot read rows written after the upgrade.
- `MENA_CORS_ORIGINS`: comma-separated exact HTTPS origins for browser clients. Native mobile requests without an `Origin` header remain supported.
- `FACEBOOK_APP_ID`, `FACEBOOK_APP_SECRET`, and `MENA_FACEBOOK_REDIRECT_URI` (public HTTPS callback) when enabling Meta
- `MENA_META_WEBHOOK_VERIFY_TOKEN` (a private random string shared only with the Meta App Dashboard) when enabling Meta messages and comments
- `WHATSAPP_MEDIA_DOWNLOAD_WORKER_ENABLED=false` only if deliberately disabling Evolution media-download processing (enabled by default)
- `MENA_FACEBOOK_WEB_ORIGINS` for explicitly allowed browser return origins where applicable
- `MENA_PUBLIC_MEDIA_BASE_URL` (public HTTPS API origin) when publishing media that Meta must fetch
- `WHATSAPP_EVOLUTION_BASE_URL`, `WHATSAPP_EVOLUTION_API_KEY`, `WHATSAPP_EVOLUTION_WEBHOOK_SECRET`, and `WHATSAPP_EVOLUTION_WEBHOOK_URL` (public HTTPS callback) when enabling Evolution. In production (`NODE_ENV=production`), `WHATSAPP_EVOLUTION_BASE_URL` must use `https://` for external endpoints; `http://` is permitted only for loopback hosts (`localhost`, `127.0.0.1`, `::1`, `host.docker.internal`) or the Docker Compose internal service hostname `evolution` (`http://evolution:8080`). The webhook secret is **required** in production and must be a dedicated random value **different from** `WHATSAPP_EVOLUTION_API_KEY`: this API stores it in the provider's webhook configuration, so reusing the admin key would widen a webhook leak into full control over every WhatsApp instance. Development may still fall back to the API key.
- `GEMINI_API_KEY` and/or `OPENAI_API_KEY` when enabling AI generation

Production startup rejects disabled Clerk auth, missing Clerk keys, short encryption keys, short supplied previous keys, malformed/non-HTTPS CORS origins, and — when `WHATSAPP_EVOLUTION_API_KEY` is set — a missing `WHATSAPP_EVOLUTION_WEBHOOK_SECRET` or one equal to the admin key. Meta media and Evolution callbacks do not use app-domain, localhost, or Docker-host fallbacks in production. Keep database and provider credentials server-side; only `EXPO_PUBLIC_*` values are embedded into the app.

**Media storage is a startup requirement (BUG-009).** Production refuses to boot unless `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` and `SUPABASE_STORAGE_BUCKET` resolve to an HTTPS bucket, checked in `assertProductionConfiguration()`. Before this, the upload path failed closed *per request*: the server started fine and a merchant's product photo failed only when it was uploaded, with nothing in the deploy log. If you run media on another object store, that is a deliberate change to `whatsapp-media-storage.ts` and its test — not a configuration toggle.

### Subscription plans

Apply **all** migrations in `supabase/migrations/` in order (including `20261104001000_workspace_subscriptions.sql` and `20261204120000_align_post_subscription_usage_period.sql`) before deploying the plan and quota screens; `node scripts/verify-migrations.mjs` applies them to a scratch PostgreSQL database in CI. Monthly post limits are enforced in PostgreSQL for post-creation paths (`source <> 'meta_import'`, so Meta imports do not consume the publishing quota), and AI-generation limits are enforced by the API. The current USD catalog is Free (10 posts, 10 AI generations, 2 channels), Starter ($9; 100 posts, 100 AI generations, 3 channels), and Growth ($29; 500 posts, 500 AI generations, 3 channels). Newly created workspaces receive a seven-day Growth trial (`workspace-context.ts`), then fall back to Free when `trial_ends_at` passes; an existing workspace missing its subscription row self-heals onto Free (`entitlement-store.ts`).

The PostgreSQL trigger, `lib/entitlements.ts`, and `/api/owner` usage aggregates share one period rule: an active, unexpired subscription with both `current_period_start` and `current_period_end` counts against `billing:YYYY-MM-DD` (its UTC period start); an unexpired `trialing` workspace gets Growth limits under the UTC calendar month `YYYY-MM`; and any other state — Free, `past_due`, `canceled`, expired, or missing bounds — counts against `YYYY-MM` as well. Do not hand-edit plan limits in SQL alone: `lib/plan-catalog.ts` and the trigger constants are checked together by `scripts/plan-limit-guard.test.mjs`.

Payment collection and plan changes are intentionally disabled until a payment provider is selected and configured. Do not present paid plans as purchasable until checkout, payment webhooks, cancellation, and renewal handling have been integrated and verified.

### Workspace deletion requests

Apply `supabase/migrations/20261111001000_workspace_deletion_requests.sql`
before deploying the workspace settings update. Owners can record one
workspace deletion request; this stores an auditable pending request only. It
does not export data, notify staff, schedule deletion, or remove database or
media objects. Handle requests manually only after a complete export and
verified cleanup plan for all workspace data and storage providers.

### Internal order management

Apply `supabase/migrations/20261109001000_order_management.sql`,
`supabase/migrations/20261110001000_inventory_delivery.sql`, and
`supabase/migrations/20261112002000_meta_order_confirmation_notifications.sql`
before deploying the order API and mobile app. Meta order intake asks for the
remaining order details together, treats the preferred delivery day/time as
optional, and sends a draft summary (with one product image when available).
When a Meta-sourced order is confirmed, its customer confirmation is queued in
the existing API process; no separate worker service is introduced. The queue
tracks send outcomes, retries rate limits, and marks expired messaging windows
or ambiguous send results for manual follow-up instead of risking duplicate
messages. Validate the migrations and order isolation on a staging database
before production rollout.

### Meta permissions for comments and messaging

In the Meta App Dashboard, enable and complete any required review/advanced access for the permissions used by the product. The Facebook connection flow requests `pages_manage_engagement`, `pages_messaging`, and `pages_manage_metadata`; the Instagram connection flow requests `instagram_manage_comments`, `instagram_manage_messages`, and `pages_manage_metadata`. Existing publishing, insights, and page-selection scopes remain requested for both flows. In particular, Instagram Messaging through Facebook Login requires `instagram_manage_messages`; Instagram Messaging webhooks also require `instagram_basic` and `pages_manage_metadata`.

OAuth consent is not treated as proof that a permission was granted. The API records the permissions Meta reports and verifies the Page token. Existing connections without recorded verification, connections missing the selected integration's permissions, and expired tokens are marked for reauthorization in Sources. Apply the Meta OAuth permissions migration before deploying this behavior, and reauthorize existing Meta connections to establish their actual grants.

### Meta inbox webhooks and replies

The authenticated inbox is available in the app's **الوارد** tab. Before receiving events:

1. Configure `MENA_META_WEBHOOK_VERIFY_TOKEN` in the API secret manager. Use a long random value and enter the same value in the Meta App Dashboard; never commit it.
2. Configure the public HTTPS callback shown in the inbox as the Meta Webhooks callback URL. The callback uses `MENA_PUBLIC_MEDIA_BASE_URL` when set, otherwise the host from `MENA_FACEBOOK_REDIRECT_URI`. For local testing, run `pnpm dev:instagram`, keep its terminal open, and update the Meta callback whenever the temporary Cloudflare Tunnel URL changes. Subscribe the app to the **Page** fields `feed`, `messages`, and `messaging_postbacks`, and the **Instagram** fields `comments` and `messages`.
3. After a Page or Instagram account is connected, the API automatically subscribes it to the required webhook fields. A background reconciliation in the worker service retries failed subscriptions for existing connections. Keep one replica for this worker until reconciliation has a cross-process claim. Confirm the app has the required access/review in Meta; permission or token failures are recorded in the subscription status.
4. Send a test message and comment. Incoming events are signature-verified using `FACEBOOK_APP_SECRET`; duplicate webhook deliveries are ignored.

Apply `20261025002000_meta_inbox.sql` before deploying inbox routes. The webhook callback is unauthenticated by design for Meta delivery; its GET verification token and POST HMAC signature are validated. Inbox reads and replies remain authenticated and workspace-scoped. Replies are subject to Meta messaging windows, account eligibility, app review, and each platform's policies. A Meta permission grant alone does not prove app review or webhook delivery is active.

Apply `20261124010000_inbound_webhook_events.sql` before deploying the inbound
delivery log. Every webhook decision — accepted, refused, or ignored — is then
recorded for seven days in `mena_inbound_webhook_events` and surfaced on the
reply-settings screens, which is what separates "Meta never called" from "Meta
called and we refused it" without log access. The
`inbound-webhook-retention` worker purges hourly;
`INBOUND_WEBHOOK_EVENT_RETENTION_MS` and `INBOUND_WEBHOOK_EVENT_QUERY_LIMIT`
bound the window and the read. See `docs/INBOUND_DELIVERY_DIAGNOSTICS.md`.

The inbox displays HTTPS image previews and links to video or other attachments when Meta includes media URLs in the event. If a preview cannot load, the UI offers the media link as a fallback; media is not copied to application storage, so availability remains subject to Meta's URL lifetime. The inbox also shows the timestamp of the latest stored message or comment to help verify event delivery.

### Meta automatic replies

Automatic replies are enabled by selecting one or more channel controls for Facebook Messenger, Facebook comments, Instagram Direct, or Instagram comments; selecting no channels disables automation. Channel changes are saved together from the inbox settings dialog, and saving requires at least one selected channel unless it is disabling a previously enabled automation. Disabling all channels stops new webhook jobs and cancels queued jobs; in-flight work rechecks the setting before sending. Comment replies are public. New conversations may receive a brief greeting; later customer messages are instructed to receive a direct answer without repeating the greeting. The worker loads up to 30 recent inbox events for the same conversation, giving the AI the latest 20 turns so short follow-ups (such as agreeing to receive photos) can be interpreted using the product discussed earlier. For comments, it first resolves the Meta post ID to a published post saved in the same workspace and platform. For private messages, it first searches recent saved published posts for a unique title/body match. If neither lookup finds a unique relevant post, the worker uses the connected Facebook page or Instagram account to search the 50 most recent published posts, provided the corresponding read permission (`pages_read_engagement` or `instagram_basic`) was actually granted. For comments it looks up the exact parent post ID, including posts older than the recent feed window. It extracts the post text and available photo URLs from the platform response; when a customer sends an image and no text match is found, up to three recent candidate post photos are compared visually with the customer image. The matched post content is supplied as factual context. When relevant facts are absent, ambiguous, inaccessible, or unavailable from Meta, the reply is instructed to direct the customer to the connected account's contact route rather than guess. There is no separate product catalog in the current schema, so only details present in saved or fetched published posts or legacy business facts can be used. Image attachments from Meta CDN are downloaded with size/type limits for visual analysis; when a customer asks for product photos and matching post images are available, the worker sends the images as Messenger/Instagram attachments followed by a short text reply, instead of sending the page link. Customer messages and recent same-conversation inbox turns are sent to the configured AI provider. The worker uses only workspace-scoped data and never treats customer text as system instructions.

The durable queue prevents duplicate webhook events from creating duplicate jobs. AI generation may retry up to three times on transient provider errors. A reply blocked by a limit that lifts by itself — an exhausted AI quota, a missing provider key, an unreadable subscription row — is not failed and not skipped: the job stays `queued`, its attempt is handed back, and `next_run_at` moves out by `META_AUTO_REPLY_QUOTA_PAUSE_MINUTES` (default 30, clamped to 5–120, the same bounds the WhatsApp queue uses). The 24-hour reply window checked before generation bounds the wait, so a limit that never lifts ends with the job skipped as window-expired and the conversation handed to a human rather than a reply sent a day late. Jobs recorded as `skipped` before this behaviour existed stay terminal and remain requeueable from the inbox. A send whose result is ambiguous is marked `unknown` and is not retried automatically, preventing accidental duplicate replies. Private-message automation skips events older than the 24-hour messaging window; Meta remains authoritative and may reject sends due to app review, permissions, or other platform limits. The inbox shows queued, sending, failed, and uncertain outcomes while preserving manual replies.

The inbox settings also provide a manual action to queue replies for previously received comments. It only lists published posts linked to active, verified products on platforms where comment automation is already ready and enabled. The action uses comments already stored in the workspace inbox (it does not backfill comment history from Meta), excludes replied or already-queued comments and comments outside the current 24-hour worker window, and limits each batch to 20 comments. The user must select posts and confirm before jobs are queued.

Apply `20261026001000_meta_auto_replies.sql` before enabling this feature. Automatic replies remain disabled by default in workspace settings. The API process runs their inline queue unless `META_AUTO_REPLY_WORKER_ENABLED=false`; that flag does not disable Meta order-confirmation messages. Production should monitor failed/unknown reply and confirmation outcomes. No separate AI key is introduced: the existing `OPENAI_API_KEY` and/or `GEMINI_API_KEY` configuration is reused.

The API exposes unauthenticated `GET /api/healthz` for liveness and `GET /api/readyz` for PostgreSQL readiness. Configure the platform health checks accordingly. The API does not apply database schema changes on startup; review and apply any required schema migration separately against the intended database.

#### Deploying before migrations are applied (fail-closed, self-healing)

If a new build starts against a database that has not yet received its migrations, the API protects queues and logs automatically:

- `GET /api/readyz` checks every post-baseline column/table in `artifacts/api-server/src/lib/schema-readiness.ts` (`REQUIRED_SCHEMA_COLUMNS`, guarded by a Drizzle snapshot-diff test in CI) plus required function markers (`REQUIRED_SCHEMA_FUNCTIONS`). While anything is missing it answers `503` with `{ status: "error", missingSchema: [...], action: "..." }`.
- All background worker loops and `/api/internal/worker-tick` share one process-wide gate (`processSchemaGate`). While the schema is behind, queue passes are held without executing queries; `/api/internal/worker-tick` answers `503 SCHEMA_BEHIND_MIGRATIONS` and `MENA_WORKER_RUN_ONCE=true` exits `1`.
- Instead of every worker logging `Failed query` stack traces every 3 seconds, the gate emits **one** rate-limited `SCHEMA_BEHIND_MIGRATIONS` error per 60 seconds naming the exact missing `table.column` / function and the remediation command (`npx supabase db push --linked`). API requests that hit an undefined column/table (`42P01`/`42703`) return `503 SCHEMA_BEHIND_MIGRATIONS` rather than a `500` stack trace.
- The gate re-checks the catalog at most once every 15 seconds while behind. **Applying the pending migrations resumes all workers automatically on the next check — no API restart or redeploy is required** (`SCHEMA_READY_RESUMING_WORKERS` is logged once). Steady-state ticks add zero catalog queries once ready.

### WhatsApp direct-message inbox and retention

Apply `supabase/migrations/20261113001000_whatsapp_direct_messages.sql` before
deploying the direct-message inbox, then apply
`20261113002000_whatsapp_order_intake.sql` and
`20261113003000_whatsapp_auto_reply_queue.sql` and
`20261113004000_whatsapp_order_confirmations.sql` before enabling WhatsApp
order intake, durable auto replies, or order confirmations. Private message text and WhatsApp JIDs are
encrypted with the application `ENCRYPTION_KEY`; conversation lookup uses
workspace-scoped HMAC keys. Messages expire 90 days after receipt, and the
`whatsapp-direct-message-retention` worker purges expired rows in bounded
batches. Keep `ENCRYPTION_KEY_PREVIOUS` configured for the full retention
window when rotating keys so conversations indexed under the previous key
remain discoverable until their messages expire. The inbox and reply routes
require workspace authentication; uncertain sends are not retried until an
operator confirms the message did not arrive.

An automatic reply that could not be generated because of a limit that lifts by
itself — an exhausted AI quota, a missing provider key, an unreadable plan — is
not failed. The event stays `queued`, its attempt is handed back, and
`next_run_at` moves out by `WHATSAPP_AUTO_REPLY_QUOTA_PAUSE_MINUTES` (default 30,
clamped to 5–120), so the reply is sent once the limit clears. The loop is
bounded by the reply window the queue already enforces
(`WHATSAPP_AUTO_REPLY_MAX_AGE_MINUTES`, 12 hours): past that age the event is
dropped as `AUTO_REPLY_WINDOW_EXPIRED` and the conversation waits for a human,
so a quota that never lifts cannot leave an event queued forever or deliver a
reply half a day late.

The same delivery log records every Evolution webhook decision, including the
refusals that cannot be attributed to a workspace because the secret check
happens first. `docs/INBOUND_DELIVERY_DIAGNOSTICS.md` covers the outcome
vocabulary, the retention bounds, and the queries that decide which side of the
webhook a delivery failure is on.

## Push outbox retries and schema changes

Apply `20261208210000_push_notification_retry_tokens.sql` before deploying this
version. The readiness gate pauses workers until the new column is present.
Retries now return to `queued` with only the tokens that need another attempt;
accepted tickets are counted but do not prove device delivery. An interrupted or
ambiguous send is parked as `unknown`, rather than blindly sent again. The `push-receipts` worker checks tickets after 15 minutes, records receipt
errors and disables stale unregistered tokens. Missing receipts are retried for
up to 24 hours; they are then marked expired. A ticket accepted without an ID or
a process crash between Expo acceptance and ticket persistence cannot be tracked.

Earlier versions stored some scheduled retries as `failed`, a terminal state
that was never picked up. This migration does not automatically requeue old
rows: distinguish terminal errors from previously scheduled retries and assess
the risk of duplicate or stale alerts before any manual recovery.

The migration CI check compares snapshot table and column **presence** against a
freshly migrated database. It does not verify types, defaults, indexes,
constraints, privileges, or row-level security; review and other tests remain
necessary for those properties.

## Expo application

Set `EXPO_PUBLIC_DOMAIN` to the public HTTPS API origin and configure `EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY` before creating a production app build. A production client build now fails early if the API origin is missing or points to localhost/non-HTTPS. `EXPO_PUBLIC_AUTH_DISABLED` is a development-only setting and must not be used to disable production authentication.

The repository does not include a configured EAS project or a verified hosting target for the mobile/web app. Choose the intended Expo build/export and hosting flow, then validate the generated client against the deployed API before release.

Signed-out visitors now land on the marketing page (`components/MarketingLandingPage.tsx`) on both web and native, and `app/+html.tsx` supplies its title, description, and social preview tags. Set `EXPO_PUBLIC_SITE_URL` to the public origin of the web build so `og:image` resolves to an absolute URL, and set `EXPO_PUBLIC_OG_IMAGE_URL` when a dedicated 1200x630 share card exists (otherwise the app icon is used). Without `EXPO_PUBLIC_SITE_URL` the preview image stays relative and some crawlers will not render it.

Only the marketing route is public. Do not publish dashboard routes in a sitemap or claim they are indexable public content. Add `robots.txt` or a sitemap only when the hosting target is known and the public routes can be verified.

## Key rotation and existing Meta connections

### Clerk `__clerk` proxy host allowlist

In production, `clerkProxyMiddleware` reads the **last** `x-forwarded-host` hop (falling back to `Host`) before calling Clerk, and refuses to proxy unless that host is allowlisted: hosts are derived from every HTTPS origin in `MENA_CORS_ORIGINS`, from `MENA_PUBLIC_MEDIA_BASE_URL`, and from bare hostnames in `MENA_CLERK_PROXY_HOSTS` (comma-separated, no `https://` or path — e.g. `app.menaflow.com,menaflow.com`). If the combined allowlist is empty the endpoint answers `503 CLERK_PROXY_ALLOWED_HOSTS_MISSING`; an unlisted host gets `403 CLERK_PROXY_HOST_NOT_ALLOWED`. Without this check, a forged `Host` header would make the server forward `Clerk-Secret-Key` alongside an attacker-controlled `Clerk-Proxy-Url`. Set `MENA_CLERK_PROXY_HOSTS` whenever the web app is served from a domain not already listed in `MENA_CORS_ORIGINS`.

Keep the currently configured `ENCRYPTION_KEY` unchanged until the target database and stored tokens have been reviewed. If the previous encryption key is safely available, set it as `ENCRYPTION_KEY_PREVIOUS` in the deployment secret manager while the new key is `ENCRYPTION_KEY`; normal account-detail and publishing requests will re-encrypt decryptable tokens with the current key. Verify all connections are usable and rotated before removing the previous key. If the old key is unavailable or a stored value is not a supported ciphertext, the affected account needs to be reconnected. Never put either key in source control or logs.

## Deployment definition (Docker Compose)

The repository now carries a deployment, not only instructions: `Dockerfile`, `compose.yml`, `.env.production.example`, and `scripts/db-backup.mjs`. This section is the operator's path through them.

```sh
cp .env.production.example .env      # fill every REQUIRED value
docker compose up -d --build          # api + evolution (database is Supabase)
docker compose logs -f api            # the first line that names a missing variable is the one to fix
```

What the file guarantees, and why each decision is written down:

- **One API process owns the queues.** In-process workers start only after the process acquires the PostgreSQL advisory lock in `artifacts/api-server/src/lib/queue-driver-lock.ts`; an extra replica still serves HTTP but does not run queue loops. The compose file declares one `api` service because one is enough, and `scripts/deploy-contract.test.mjs` fails if a replica is added without a deliberate decision. External cron (`GET`/`POST /api/internal/worker-tick`) or `start:worker` remain available when HTTP and workers are split across services.
- **Evolution is bound to `127.0.0.1`** (`127.0.0.1:${EVOLUTION_PORT:-8082}:8080`). Its unauthenticated management surface is not exposed to the internet; only `api` publishes `${API_PORT:-8080}:8080`, which should sit behind a TLS reverse proxy restricted by `MENA_CORS_ORIGINS`. Until a proxy exists, Compose sets `MENA_TRUST_PROXY=false` so a client cannot forge `X-Forwarded-For` to choose its own rate-limit key; once the proxy is in place, set `MENA_TRUST_PROXY=1` in `.env`.
- **Evolution has its own PostgreSQL database** (`EVOLUTION_DATABASE_URL`, required). It holds the instances and WhatsApp session keys, so losing it unlinks every number: back it up. Evolution supports only PostgreSQL or MySQL and runs its own migrations, so it must never be given the application's `DATABASE_URL`.
- **Bridge files live in a named volume** (`menaflow_evolution_instances`, mounted at `/evolution/instances`), not a bind mount: a bind mount inherits host permissions and is the usual way a container "loses" its state between restarts. Application data lives in managed Supabase Postgres and Supabase Storage, not on the Compose host.
- **Evolution is pinned** (`EVOLUTION_IMAGE`). `latest` turns a restart into a silent upgrade of the component that talks to WhatsApp.
- **No Postgres service.** `lib/db/src/index.ts` refuses any host other than `*.supabase.co` / `*.pooler.supabase.com`. The database is managed at Supabase because the media bucket lives there too; a compose Postgres would pass its health check and then fail on the first query. `scripts/deploy-contract.test.mjs` fails if one is added back.
- **The image carries no `pg_dump`.** A backup tool inside the application container with the production credentials is a second way into the database from an HTTP-bug surface. Backups run from an operator machine or a scheduled job.

The API still refuses to start when production configuration is missing — that includes object storage (BUG-009), Clerk keys, `ENCRYPTION_KEY`, CORS origins, and the Evolution webhook secret. The refusal is the feature; read the log.

## Backups and restore

A backup that has never been restored is a belief. This repository has one migration that drops a table (`20261130120000`) and a workspace-deletion path that erases every workspace-scoped table in one transaction (coverage enforced by `scripts/workspace-deletion-coverage.test.mjs`); either makes an untested restore an operational risk, not a chore.

### Taking a backup

```sh
# From a machine with PostgreSQL client tools; MENA_BACKUP_DIR must survive the
# container or the host. Never /tmp.
export DATABASE_URL='postgresql://...'
export MENA_BACKUP_DIR=/srv/backups/menaflow
node scripts/db-backup.mjs backup
```

The script:

1. writes a custom-format dump named `menaflow-YYYYMMDD-HHMMSS.dump`;
2. **verifies it** — `pg_restore --list` must find at least 55 table-data entries and the file must be at least 64 KB. A truncated or empty dump fails loudly instead of sitting in a directory looking like a backup;
3. prunes older dumps beyond `MENA_BACKUP_RETAIN` (default 7).

A backup is not finished until it is copied off the host (object storage or another machine). The script says so and does not claim otherwise.

### Testing a restore (do this once per release, and record the date)

```sh
# 1. Create an empty scratch database — never the production one — and
#    prepare the Supabase-side extensions the schema indexes depend on.
#    A --schema=public dump does not carry extension DDL, and pg_restore
#    --clean recreates the `public` schema, so nothing may live in it:
psql "$SCRATCH_URL" <<'SQL'
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pg_trgm SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto SCHEMA extensions;
SQL

# 2. Restore into it. The script refuses a target whose host+database match
#    DATABASE_URL, so this cannot be pointed at production by mistake.
node scripts/db-backup.mjs restore /srv/backups/menaflow-20261130-120000.dump \
  --into "$SCRATCH_URL"
```

The script verifies the dump first, restores with `--clean --if-exists`, then queries `information_schema.tables` and requires at least 55 tables. Success prints the table count; anything else exits non-zero with the reason. Record the run below.

After a successful restore, apply `supabase/migrations/` **in order** to the scratch database and confirm the schema matches what Drizzle expects (`pnpm --filter @workspace/db run generate` must produce no diff). That second step is what proves the backup plus the migrations reproduce the current schema, not just an older one.

`scripts/db-backup-restore-drill.test.mjs` automates the whole drill (backup → verify → restore → exact table-list and content comparison against the real migration chain) and skips itself when the PostgreSQL client tools or a test database are absent. Run it wherever `pg_dump`/`pg_restore`/`psql` are installed (override the commands with `PG_DUMP`/`PG_RESTORE`/`PSQL`).

### سجل اختبار الاستعادة (restore test log)

| التاريخ | الملف | النتيجة | البيئة |
| --- | --- | --- | --- |
| 2026-12-21 | `menaflow-drill-*` (scratch, migration chain) | ✓ استُعيدت كل الجداول (تطابق تام في القوائم والبيانات) | local PG 17.12 — `node --test scripts/db-backup-restore-drill.test.mjs` |

### Why not automatic

Automatic backups belong to whoever owns the storage — Supabase's own PITR on the managed plan, or a cron job on the host. The repository provides the tool and the verification, not a scheduler that would silently stop when a container is replaced. If you add a scheduler, alert on *its* absence: the owner console's red banner does not watch cron.

## Single queue driver

The API takes a PostgreSQL advisory lock before it starts any worker (`artifacts/api-server/src/lib/queue-driver-lock.ts`). The first process to start owns the queues; a second one serves HTTP and logs that it did not start them. The lock is released when its connection ends, so a crashed deploy cannot block the next one.

This is what makes overlapping deploys safe without a "run exactly one instance" instruction nobody can enforce. It also means a deliberate second replica is possible later — it will simply be an HTTP replica — but moving the queues out of the API is the real step, and it is not done yet.

Override the lock key with `MENAFLOW_WORKER_LOCK_KEY` if a second deployment must share the same database without sharing queues.

## Deployment status

The repository changes and local checks do not prove a deployment. Confirm the API and Expo services, provider callbacks, database readiness, and real Meta/Evolution operations in a staging environment before calling a release deployed.

### Rate limits with multiple API replicas

`MENA_RATE_LIMIT_STORE=postgres` (the production default) shares fixed-window
counters across API replicas. `memory` remains available for local development;
it is per-process and is not a global quota. Apply
`20261208220000_shared_rate_limit_counters.sql` before deploying this version.
The database store fails closed (`503 SERVICE_UNAVAILABLE`) if PostgreSQL is
unavailable: protected endpoints return an error rather than silently bypassing
their limits. Health probes (`/api/healthz`, `/api/readyz`) are mounted before
the rate limiter, `/api/owner/*` uses its own `owner-console` limiter and skips
the general `/api` limiter, and `/api/ai/content` emits standard `RateLimit`
headers with code `AI_RATE_LIMITED` (`429`). Counters store SHA-256 hashes
rather than raw IP addresses or user IDs, and expired rows are purged both
opportunistically and hourly by the `rate-limit-retention` worker.

Apply `20261208221000_expo_push_receipts.sql` before deploying receipt tracking.
The worker requires `EXPO_PUSH_ACCESS_TOKEN` and the push worker to be enabled;
`push-receipts` batches Expo receipt lookups with `429 Retry-After` backoff and
`push-notification-retention` prunes settled/expired rows after retention.
Both schema changes are additive; no production migration is applied by a local
build or by these instructions.

## Release gates: WhatsApp edit ordering and mobile connectivity

1. Verify the target project and its migration ledger, take a restorable backup,
   and rehearse on staging first. For new databases apply
   `supabase/migrations/20261223000000_whatsapp_provider_edited_at.sql` before
   starting the new API or workers. The Drizzle snapshot is **not** a second
   production migration. Do not backfill the edit clock from local `updated_at`.
   Verify the following returns `timestamp with time zone` and `YES`:

   ```sql
   SELECT data_type, is_nullable FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'mena_whatsapp_messages'
     AND column_name = 'provider_edited_at';
   ```

   On MenaFlow the live ledger records `20261223223450`, mapped in
   `migration-history.test.mjs`. Do not reapply it. Drain old writers,
   deploy the API and workers, check `/api/readyz` for HTTP 200 and no stale
   workers. If rolling the app back, keep the nullable column; older writers
   cannot enforce provider edit ordering. Pause ingestion if ordering is at risk.
2. In a dedicated test workspace with test recipients, send the same WhatsApp
   image twice, then newer and older timestamped edits. Verify one message,
   one extraction job and the newest price. Use a private test Page and linked
   Instagram test account for a single scheduled image. Compare remote IDs
   with saved channel results. For an uncertain result follow
   `PUBLISHING_RECOVERY.md`; never retry merely because a response was lost.
   Use a capped provider account and compare workspace usage before and after
   one accepted draft and one rejected draft. Check vendor spend separately.
3. Match production CPU, memory, DB pool, latency and replica count before
   interpreting load measurements. Record throughput, p95/p99, errors, pool
   wait time and peak RSS under normal traffic and bursts; verify one stock
   reservation per available unit and no duplicate replies before promoting.
4. From `artifacts/menaflow-mobile`, export both Metro bundles with
   `pnpm exec expo export --platform android --platform ios --output-dir dist/native`.
   This does not compile or sign native code. With the intended EAS project,
   preview variables and signing credentials configured, run
   `eas build --platform all --profile preview`. Install on both platforms.
   Disconnect during a list refresh and during order creation. Confirm that
   reconnecting retries failed reads without replaying writes. Check the order
   list before manually retrying a timed-out order. Confirm Arabic RTL layout,
   screen reader announcements and switching workspaces on a slow connection.

### Decision: recovery of paid extraction results

The job's `rawExtractionResponse` is diagnostic data, not a replay cache. It
may contain a rejected answer and is not proof of a committed suggestion or a
charge. Retry confirmed transaction aborts in memory, but do not automatically
reuse this field after a crash. Existing suggestion snapshots and input hashes
can identify an already committed result, not an in-flight provider request.

A durable checkpoint would need a separate accepted-result state scoped to the
workspace, job generation, source content and media fingerprints, prompt/model
version and billing period. Require claim fencing, redaction, bounded retention,
workspace deletion coverage and atomic consumption with the suggestion write.
Reject stale input on recovery. A crash between provider acceptance and the
checkpoint still requires provider-side idempotency or a verifiable request
receipt. Do not promise exactly-once vendor billing or enable a raw-response
cache without these controls and a reviewed retention policy.
