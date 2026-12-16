# Supabase database setup

This guide prepares a Supabase PostgreSQL database for the existing MenaFlow API. It does not create a Supabase project, move data, or deploy the API. The app uses Clerk for authentication and connects to PostgreSQL from the API server with `pg` and Drizzle; the database client rejects non-Supabase hosts. Do not put database credentials or Supabase service-role keys in the Expo app.

## 1. Create a free Supabase project

1. Create a project in the Supabase dashboard and choose a region near the API host and expected users.
2. Save the database password in a password manager. Do not put it in Git, a chat, or an Expo `EXPO_PUBLIC_*` variable.
3. Open **Project Settings → Database → Connection string**. For a long-running Node API, choose the **Session pooler** connection string when the API host uses IPv4. Use the direct connection only when the API host supports the project's IPv6 endpoint. Do not use the transaction pooler for this app's persistent `pg` pool.
4. Use the dashboard-provided URI and SSL settings. Supabase database connections require TLS; do not remove `sslmode=require` from the connection URI.

The free database can pause after inactivity and has plan limits. It is suitable for development/staging, but check current Supabase plan limits and backup/restore capabilities before using it for production data.

## 1a. Deploying new code: apply migrations first (or right after)

The API container builds and starts without running DDL. Always push pending repo migrations to the linked project before (or immediately after) a deploy that needs them:

```bash
npx supabase db push --dry-run --linked   # confirm the exact pending files
npx supabase db push --linked
```

If code reaches production before its migrations do, `/api/readyz` returns `503` listing `missingSchema` (`table.column` / `function:...`), all background queues pause automatically, and the server logs one `SCHEMA_BEHIND_MIGRATIONS` error per minute instead of repeating `Failed query` stack traces on every poll. Once `supabase db push --linked` commits, the same running process detects the new columns within ~15 seconds and resumes queues without a restart.

When adding a column or table in a new migration, add it to `REQUIRED_SCHEMA_COLUMNS` (or a changed function's marker to `REQUIRED_SCHEMA_FUNCTIONS`) in `artifacts/api-server/src/lib/schema-readiness.ts`; `schema-readiness.test.mjs` diffs that map against `lib/db/schema-snapshot/meta/` and fails CI if any post-baseline column is omitted. Never point readiness or migration verification scripts at production, and never use `drizzle-kit push` against Supabase (Drizzle does not model RLS or every SQL-only object and can drop tables).

## 2. Create the schema on a new, empty project

The initial SQL is generated from the current Drizzle schema and is tracked as Supabase migrations:

- `supabase/migrations/20261019000000_initial_schema.sql`
- `supabase/migrations/20261019001000_lock_down_app_tables.sql`
- `supabase/migrations/20261020000000_workspace_onboarding.sql`
- `supabase/migrations/20261020002000_social_accounts_setup.sql`
- `supabase/migrations/20261110001000_inventory_delivery.sql`

The onboarding migration adds a progress table keyed by both user and
workspace. Accounts without a progress row (including existing accounts) are
treated as completed; a new account's workspace and first-slide progress row
are created together. The social-accounts migration adds a separate setup
completion flag, preserving existing accounts as complete while new workspaces
start with both the tour and social-account setup incomplete. Skipping the tour
does not mark social-account setup complete; that flag is saved only when the
user chooses to continue from the social accounts page.
Review and apply this migration through the normal Supabase migration workflow
before deploying an API version that serves the onboarding endpoints.

The second script enables Row Level Security and removes table privileges from Supabase's `anon` and `authenticated` API roles. This app authenticates with Clerk and accesses its tables only through the server, so no Supabase client policies are intended. The API must use a server-only database connection with the required table permissions.

**Every migration that creates a table must carry that lockdown**, either in the same file
or in a later one — `ALTER TABLE public.<table> ENABLE ROW LEVEL SECURITY;` and
`REVOKE ALL ON TABLE public.<table> FROM anon, authenticated;`. A table created without
them is reachable through Supabase's Data API by anyone holding the anon key, and the anon
key is public: it ships inside every mobile and web build. Drizzle cannot express this
(`isRLSEnabled` is `false` for every table in the schema snapshot, including the locked
ones), so no generated artifact and neither CI drift gate will flag its absence.

`scripts/migration-lockdown-guard.test.mjs` enforces it instead, as part of `pnpm test`.
It parses every file in `supabase/migrations/` in filename order, follows each table
through create/drop/re-create, and fails on any table that survives without both
statements. It understands the shapes this repository actually uses — quoted and
unqualified names, `REVOKE ALL ON` without the `TABLE` keyword, one `REVOKE` naming a
comma-separated list of tables, and a lockdown applied by a later migration — ignores
statements that appear only inside a comment or a function body, and skips the 13 WhatsApp
Cloud tables that `20261112001000_remove_whatsapp_cloud.sql` dropped. The detector itself
is tested against planted violations, so a regex that rots fails rather than reporting
"all clear" over an empty list. It also asserts that the migrations leave exactly **43**
tables standing, measured against the live project on 2026-11-24: that number is a
tripwire, not a drift gate, so a migration that adds or removes a table has to update it
deliberately, with the guard's verdict in front of you.

For a new project, link the repository root and review the pending migration list before applying:

```powershell
npx supabase login
npx supabase link --project-ref <PROJECT_REF>
npx supabase db push --dry-run --linked
npx supabase db push --linked
npx supabase db push --dry-run --linked
```

The initial schema and access-control migrations were already applied to the linked project. The onboarding migration was reviewed with a dry run and then applied to the confirmed development database. Review and dry-run the social-accounts migration before applying it to any deployed database. Do not paste or re-run the initial SQL in the SQL Editor for this linked project. The initial migration creates all application tables; never apply it to a database that already contains these tables unless you have reviewed the migration state and schema.

The inventory and delivery migration adds optional per-product stock tracking,
order reservations and shipment deductions, inventory movement history, and
manual delivery/collection tracking. Review and apply it before deploying the
API and mobile changes that read or write these fields.

Do not use `drizzle-kit push --force` against either database. The checked-in SQL files are the reviewed baseline for a new Supabase database and should be evolved as incremental migrations.

Avoid plain `drizzle-kit push` as well. One table is created by a migration but is
deliberately absent from `lib/db/src/schema/*`, because only
`scripts/migrate-whatsapp-group-identities.mjs` touches it and that script issues raw
SQL rather than going through the ORM:

- `mena_whatsapp_group_identity_migration_issues` (from
  `20261024000000_whatsapp_group_identity.sql`)

`push` diffs the Drizzle schema against the live database, so it proposes dropping any
table the schema does not declare — this one included. `generate` is safe: it reads only
`src/schema/*` and never connects, which is why the CI drift gate can run it without a
provisioned database. The consequence is that the drift gate proves the schema and the
generated snapshot agree; it cannot prove that `supabase/migrations/` actually produces
that schema. That second direction needs a real database (see §5).

## 3. Moving data from an existing PostgreSQL database

Schema creation and data transfer are separate operations. Do not copy the local `.env` or upload it to Supabase. Before transferring anything:

1. Establish the exact source database identity and environment. A `localhost` connection string may be a local proxy to another database; verify the actual server/database using a read-only query before assuming it is disposable or development data.
2. Stop API workers and writes to the source for the backup/cutover window.
3. Make and verify a restorable backup. Store it outside the repository, restrict access, and do not commit it.
4. Restore to a dedicated, empty Supabase project/database. Never restore into a database containing data unless a reviewed merge plan exists.
5. Apply the access-control migration after restore, then compare table names and row counts and run application smoke tests before switching API traffic.
6. Keep the original database and backup unchanged until the new deployment is verified and a rollback window has passed.

For a complete logical migration, use PostgreSQL's `pg_dump`/`pg_restore` tools with custom format, `--no-owner`, and `--no-acl`. Use a verified source URL and the Supabase destination URL from your secret manager or a protected shell session; never paste either URL into a checked-in file. Exclude database ownership/ACLs, restore into an empty target, and review role/grant/extension warnings rather than silently retrying with destructive flags. If the source is already on Supabase, use the dashboard's supported backup/restore or migration workflow where available.

MenaFlow also stores WhatsApp media files on the API server's filesystem. Copying PostgreSQL rows does **not** copy those files; the `storage_path` values will not resolve on another host unless the corresponding media files are migrated to persistent storage and the API is updated to use it. Do not remove the source media directory during a database migration.

## 4. Configure the API server

Set `DATABASE_URL` only in the API host's server-side secrets. Use the Supabase URI selected above, with TLS enabled. Keep the current `ENCRYPTION_KEY` available to the API when restoring existing Meta connections: encrypted access tokens cannot be decrypted with a newly generated key. If a documented previous key is available, use the controlled `ENCRYPTION_KEY_PREVIOUS` rotation procedure; do not replace or discard keys during a database move.

Keep these values server-side and separate from mobile build variables:

- `DATABASE_URL`
- `ENCRYPTION_KEY` and, temporarily when needed, `ENCRYPTION_KEY_PREVIOUS`
- Clerk server secret and Meta, Evolution, and AI provider secrets

Only a Clerk **publishable** key and the public HTTPS API origin may be embedded into an Expo build. The mobile app must call the deployed API; it must never connect directly to Supabase.

## 5. Verification and cutover

Before pointing the API at Supabase:

1. Confirm the API host can establish a TLS connection using the chosen connection URI.
2. Confirm all expected `mena_*` tables and foreign keys exist and the app roles cannot read them through Supabase's Data API.
3. Verify row counts and representative workspace relationships against the source backup without logging token values or personal message contents.
4. Start one API instance with the Supabase `DATABASE_URL`, run readiness (`/api/readyz`), and exercise authenticated read/write flows in a staging workspace.
5. Verify a backup can be restored before switching production traffic. Keep a rollback path to the unchanged source.

### Record: verification on a freshly provisioned project (2026-11-22)

All 36 files in `supabase/migrations/` were applied, in filename order, to a new empty
free-tier project (`<redacted-project-ref>`, ap-south-1, PostgreSQL 17.12, `public`
schema empty beforehand). Result, measured from the catalogues rather than assumed:

- **42** `mena_*` tables, **129** indexes, **78** check constraints, **24** unique
  constraints, and the `mena_enforce_post_subscription_limit()` function with its
  `mena_posts_subscription_limit` trigger attached.
- **67** foreign keys: 35 `CASCADE`, 28 `RESTRICT`, 2 `SET NULL`, 2 `NO ACTION`.
  **38** point at `mena_workspaces` — 21 `CASCADE` + 17 `RESTRICT`.
- **Schema agrees with Drizzle in the direction CI cannot check.** A normalized
  inventory of every table's columns, types and nullability hashed identically on the
  live database and in `lib/db/schema-snapshot/meta/0001_snapshot.json`
  (`6cfb4fe5…` over the 41 declared tables), as did the foreign-key inventory
  including referenced tables, columns and delete/update rules (`fcbcce36…`, 67 keys).
  The 42nd live table is the orphan documented in §2.
- **Lockdown holds:** RLS is on for 42/42 tables and neither `anon` nor
  `authenticated` retains any privilege on any of them (§5.2).
- **Storage:** bucket `whatsapp-media` exists with `public = false` (§6).
- **Behaviour, executed rather than read:** 11 assertions passed — a post with no
  subscription row raises `SUBSCRIPTION_CONFIGURATION_MISSING`; ten posts insert on the
  `free` plan; the eleventh raises `SUBSCRIPTION_LIMIT_REACHED:posts`; the usage counter
  reads 10; a duplicate `(workspace_id, event_type, dedupe_key)` in
  `mena_push_notification_outbox` is rejected while the same key under a different
  `event_type` is accepted; invalid outbox `status` and token `platform` values are
  rejected; deleting a workspace is refused while posts reference it (`RESTRICT`) and,
  once they are gone, cascades to the outbox and the subscription. The test rows were
  removed afterwards; all 42 tables hold 0 rows.
- **Migration history was set to the repository's own 36 version/name pairs**
  (`md5 43421b85…`), so `supabase db push --linked` reports nothing pending instead of
  trying to re-apply every file.

One defect was found and fixed by this exercise: `20261122001000_push_notifications.sql`
originally created its two tables without the `ENABLE ROW LEVEL SECURITY` +
`REVOKE … FROM anon, authenticated` pair that every other table-creating migration
carries. Measured before the fix, both tables had RLS off and full `SELECT`/`INSERT`/
`UPDATE`/`DELETE` granted to `anon` — and the anon key is public, because it ships
inside every mobile and web build. That exposed device push tokens, which is enough to
send a merchant arbitrary alerts, plus outbox titles and bodies carrying customer names
and message previews. Note that Drizzle does not model this: `isRLSEnabled` is `false`
for all 41 tables in the snapshot, so RLS lives only in `supabase/migrations/` and no
generated artifact will flag its absence. It is now flagged by
`scripts/migration-lockdown-guard.test.mjs` instead (§2).

### Record: applying `20261124010000_inbound_webhook_events` to the live project (2026-11-24)

The inbound delivery log ("The delivery log" in `docs/INBOUND_DELIVERY_DIAGNOSTICS.md`) was
the first migration since that exercise to add a table, and it was applied to the live
project `<redacted-project-ref>`:

- **The lockdown pair was added to the file first.** `20261124010000_inbound_webhook_events.sql`
  had shipped with its `CREATE TABLE` and four indexes but no
  `ENABLE ROW LEVEL SECURITY` + `REVOKE … FROM anon, authenticated` — the same defect
  class the push-notifications migration had. This time it was caught before it reached
  the database rather than after. What an unlocked copy would have exposed is not message
  text (none is stored) but a map of the deployment's provider configuration: Evolution
  instance names, Meta page and Instagram account ids, which outcome each call hit, and
  whether our own webhook or app secret was the reason it was refused. Write access would
  have been worse — anyone could plant rows that a merchant's diagnostics screen then
  reports as fact. This second occurrence is why the lockdown is now a CI check rather
  than a review habit: `scripts/migration-lockdown-guard.test.mjs` (§2) fails on any
  surviving table without the pair, and was written against both defects as canaries.
- **Applied through the Management API** rather than `supabase db push`: the statements
  were executed directly, then the same version/name pair
  (`20261124010000` / `inbound_webhook_events`) was inserted into
  `supabase_migrations.schema_migrations`, which is what keeps `supabase db push --linked`
  reporting nothing pending. History now holds **41** entries, newest
  `20261124010000`.
- **Measured afterwards from the catalogues:** `public` holds **43** tables and **0** of
  them have RLS off; `anon` and `authenticated` retain **0** privileges on any table in
  the schema; the new table has 9 columns, 5 indexes (the four declared plus its primary
  key), `FOREIGN KEY (workspace_id) REFERENCES mena_workspaces(id) ON DELETE CASCADE`,
  the three-value `platform` check, and no policies — it is server-only by design.
- **Behaviour, executed rather than read:** an insert with a null `workspace_id`
  succeeded; an insert naming `platform = 'telegram'` was rejected (`23514`); a row
  attributed to a real workspace was returned by exactly the query
  `fetchInboundWebhookAttempts()` issues, whose plan reads through the
  `workspace_id`/`platform` indexes rather than scanning the table; and the retention
  purge's oldest-first `SELECT id … WHERE created_at < cutoff … LIMIT 1000` shape ran,
  returning nothing to delete. All test rows were removed afterwards and the table holds
  0 rows.

On a deployment that has not run the migration yet, `fetchInboundWebhookAttempts()` catches
the missing table, warns `INBOUND_WEBHOOK_EVENT_QUERY_FAILED`, and returns an empty list —
the settings screen reports the rest of the diagnostics, and inbound delivery itself is
unaffected because every write to this table is best-effort. Nothing in the API requires
the table to exist before it will serve traffic.

### Record: applying `20261127000000_product_extraction_simplification` to the live project (2026-11-27)

The message → product rebuild (`docs/MESSAGE_TO_PRODUCT_REBUILD_PLAN.md` §22) needed its
schema in place before its code could run, so this migration — columns, not a table — was
applied to `<redacted-project-ref>` through the Management API and recorded as
`20261127000000 / product_extraction_simplification`; history now holds **49** entries and
`supabase db push --linked` has nothing pending. It adds no table, so the §2 lockdown guard
had nothing to require: measured afterwards, **0** `mena_*` tables have RLS off and `anon`
plus `authenticated` retain **0** privileges, unchanged.

Two things were found by reading the live catalogues *before* applying, and both would have
failed the migration as written:

- **`(workspace_id, source_key)` is a UNIQUE CONSTRAINT, not a plain index**
  (`mena_product_extraction_workspace_source_key`, contype `u`). The file said
  `DROP INDEX`, which PostgreSQL refuses for a constraint-backed index — with `IF EXISTS`
  too. It is now `ALTER TABLE … DROP CONSTRAINT`, and the non-unique
  `…_workspace_source_key_idx` keeps the lookup that still needs it. No foreign key points
  at that constraint: the two keys into the suggestions table
  (`mena_product_extraction_source_suggestion_fk`, `mena_product_match_candidates_suggestion_fk`)
  both reference `(workspace_id, id)`.
- **The older chain index contradicted a multi-product group.**
  `mena_product_extraction_version_key` was unique on
  `(workspace_id, previous_suggestion_id, version)` — one row per predecessor — while the
  rebuild lets one group answer with several products at one version, all linking to the
  same predecessor. The second item of such a version would have been refused by the index
  rather than stored, which is the same class of silent write failure that had killed the six
  re-extractions. The index is now unique on `(workspace_id, previous_suggestion_id, version,
  item_index)`, and `whatsapp-product-extraction.ts` links each item to the predecessor of
  its own `item_index` rather than to the group's newest row.

A functional index on the extracted product name was written for the dedup lookup and then
dropped again before it left the file: no statement in the server filters or joins on that
expression (the matcher compares candidate names in memory), so it would only have cost a
write per suggestion. Block 6 of the migration says so, so that it is re-added with its query
and not before.

**Measured afterwards from the catalogues:** 4 new columns on the suggestions
(`group_key` NOT NULL, `item_index` NOT NULL DEFAULT 1, `media_state` NOT NULL DEFAULT
`'not_applicable'`, `prompt_version`), 3 on the jobs (`reason_code`, `prompt_version`,
`raw_extraction_response`), 5 on products (`features`, `specifications`, `accessories`,
`raw_price_text`, `price_status`); the narrow `…_suggestions_status_check` is gone and the
wide `mena_product_extraction_status_check` lists the eight statuses the code writes; 8
indexes now cover the suggestions table. All **47** existing suggestions were backfilled
with `group_key = source_key` — a placeholder, as the file states, because the identity the
server computes hashes the accepted bundle or the album, which SQL cannot reproduce.

**Behaviour, executed rather than read**, in transactions that were rolled back so the table
kept its 47 rows: `status = 'superseded'` now writes, which is exactly what the six
re-extractions could not do; `reason_code = 'SKIPPED_ALREADY_COVERED'` with
`prompt_version = 'v3'` writes on a job; a second item at the same `(workspace, group_key,
version)` with a new `item_index` inserts; and a duplicate of that identity is refused with
`unique_violation` — enforcement, not just room to write. Afterwards: 0 rows in any of the
new statuses, 0 jobs carrying a reason, i.e. the proofs left nothing behind.

**The block-7 queries, run at the moment of applying** — these are the numbers the new
build is measured against, not defects in this migration: **0** jobs updated in the last hour
carried a reason (the deployed code does not write that column yet), **0** groups had more
than one version (a chain starts at the first re-extraction), and product suggestions with a
price read **0 / 12** — the same ratio the audit found, which the whole rebuild exists to
move. Re-run them once the new build has been live an hour: the first two should be non-zero
and the third should stop being zero for the messages that actually quoted a number.

**What still has to happen for the new columns to fill:** deploy the build that writes them.
Until then `reason_code`, `media_state` and `prompt_version` stay at their defaults on new
rows — which is why every one of them is either defaulted or nullable: the deployed
(`v2`-era) code keeps working against this schema unchanged, and the queue can be observed
per version through `GET /api/social/products/extraction-metrics` (§22 of the plan) once the
new build is live.

Creating the Supabase database does not deploy the API or make it publicly reachable. Deploy the API separately on a host with persistent media storage and configure its HTTPS URL, CORS, Clerk, Meta callback, and webhook settings before building the Android app.

## 6. WhatsApp media in Supabase Storage

WhatsApp media is uploaded by the API to a **private** Supabase Storage bucket.
Migration `20261022002000_whatsapp_media_storage_provider.sql` creates the
`whatsapp-media` bucket and ensures it remains private. Do not add public read
policies. The API uses the server-only
`SUPABASE_SERVICE_ROLE_KEY`; it verifies the signed media ID or authenticated
workspace membership before returning a file. Never add the service-role key
to the mobile app or an `EXPO_PUBLIC_*` variable.

Configure these secrets on the API host:

- `SUPABASE_URL`: the Supabase project URL.
- `SUPABASE_SERVICE_ROLE_KEY`: the project's service-role key.
- `SUPABASE_STORAGE_BUCKET`: optional; defaults to `whatsapp-media`.

If you set a custom bucket name, create a private bucket with that name before
deploying; the migration creates only the default bucket.

Apply `supabase/migrations/20261022002000_whatsapp_media_storage_provider.sql`
before deploying the API code. New uploads are saved in the private bucket;
the database keeps the durable object path and `storage_provider`, not a
temporary signed URL. Existing local files continue to work during rollout.

To migrate existing local WhatsApp media, first take a restorable backup of
the API media directory and database, then run a dry run:

```sh
# Dry-run is the default; nothing is uploaded or updated without --apply.
pnpm --filter @workspace/api-server exec node ./scripts/migrate-whatsapp-media-to-supabase.mjs
```

After confirming the eligible record count and configuring the server secrets,
run the same command **with `--apply`** (removing `--dry-run` alone would still
be a dry run): `... migrate-whatsapp-media-to-supabase.mjs --apply`. The script uploads each object and
updates its database record only after the upload succeeds. It never deletes
the local source files; remove those only after verifying media access and
publishing behavior. The thumbnail worker creates small WebP previews
separately and retries records that have not yet received a thumbnail.
When WhatsApp supplies a valid SHA-256 media digest, the API reuses a
previously stored copy within the same workspace instead of downloading it
again; newly downloaded bytes are checked against that digest.

Image preview URLs are signed capabilities with a limited lifetime, generated
only when posts are fetched or a link needs refreshing. The mobile client
caches previews on disk and refreshes both variants shortly before expiry.
Original files remain available for publishing; thumbnail transformations do
not replace or reduce the original. Content listing uses 20-record keyset
pages, and it requests subsequent pages as the user scrolls.

### Migration history reconciliation (2026-12-08)

The production migration history included four later, duplicated applications of
already-recorded migrations. Their versions are retained as documented no-op
bridge files so fresh installations do not replay non-idempotent DDL. The
`product_cost_price` and `post_metrics` files use production's recorded versions
`20261207000359` and `20261207000406`. A database that had applied these files
under the old repository-only versions `20261206010000` / `20261206020000` needs
its own migration-history reconciliation; do not blindly reapply or delete its
history. Production history itself was not edited for this reconciliation.

The remote record `20261207010000` did not retain SQL statements. Its repository
file is a reconstruction of the observed deny policies, not a byte-for-byte
recovery of the original. The `20261207231249` file reproduces the recorded Meta
hash backfill using PostgreSQL's built-in SHA-256. Review policies and data before
using these historical bridges against any other existing database.
