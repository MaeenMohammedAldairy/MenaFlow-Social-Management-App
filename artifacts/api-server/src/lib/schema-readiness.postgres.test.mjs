/**
 * Reproduces the 2026-12-05 Render/Supabase drift incident against real DDL:
 * 1. Database is migrated only through `20261204010000_product_post_text` (the
 *    exact state production was in while `1c40e76` ran).
 * 2. `/api/readyz` returns 503 naming the missing columns/tables + quota function.
 * 3. Background loops hold without running and emit ONE rate-limited
 *    `SCHEMA_BEHIND_MIGRATIONS` error — zero `Failed query` stack storms.
 * 4. Applying the remaining migrations flips `/api/readyz` to 200 and the SAME running
 *    loops resume on their next recheck without a process restart.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import express from "express";
import { mock, test } from "node:test";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import "./test-support/ts-extension-hooks.mjs";
import {
  ensureVanillaPgShims,
  pgConnectionOptions,
  pgTestOptions,
  readMigrationFiles,
} from "./test-support/pg-test-harness.mjs";

const CUTOFF = "20261204010000_product_post_text.sql";

async function applyFiles(client, schemaName, files) {
  for (const { name, sql } of files) {
    const scoped = sql
      .replaceAll("storage.buckets", `"${schemaName}".storage_buckets`)
      .replace(
        /\bREVOKE\s+ALL\s+[\s\S]*?FROM\s+(?:anon\s*,\s*authenticated|authenticated\s*,\s*anon)\s*;/gi,
        "",
      )
      .replaceAll('"public".', `"${schemaName}".`)
      .replaceAll("public.", `"${schemaName}".`);
    await client.query(scoped);
  }
}

test(
  "schema gate + /readyz pause queues while migrations are missing and self-heal after applying them",
  pgTestOptions({ timeout: 60_000 }),
  async (t) => {
    const schemaName = `schema_gate_${randomUUID().replaceAll("-", "")}`;
    const admin = new pg.Client(pgConnectionOptions());
    await admin.connect();
    const pool = new pg.Pool(
      pgConnectionOptions({
        application_name: schemaName,
        options: `-c search_path=${schemaName}`,
      }),
    );
    let server;

    t.after(async () => {
      if (server) {
        server.close();
        await once(server, "close");
      }
      await pool.end();
      await admin.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
      await admin.end();
    });

    await ensureVanillaPgShims(admin);
    await admin.query(`CREATE SCHEMA "${schemaName}"`);
    await admin.query(
      `CREATE TABLE "${schemaName}".storage_buckets (id text PRIMARY KEY, name text NOT NULL, public boolean NOT NULL DEFAULT false)`,
    );
    await admin.query(`SET search_path TO "${schemaName}"`);
    const allFiles = readMigrationFiles();
    const pre56 = allFiles.filter(({ name }) => name <= CUTOFF);
    const appliedAfterCutoff = allFiles.filter(({ name }) => name > CUTOFF);
    // The paused phase applies this list, then the recovery step applies
    // `appliedAfterCutoff` — so the assertion and what actually runs cannot
    // drift apart.
    // The DDL inside a migration is idempotent by file name (`IF NOT EXISTS`,
    // `DROP CONSTRAINT IF EXISTS`), which means two files whose names collide on
    // order (a file checked in under a later prefix than the version Supabase
    // stamped) still converge whether or not one is applied twice.
    assert.deepEqual(
      appliedAfterCutoff.map(({ name }) => name),
      [
        "20261204010130_whatsapp_image_fingerprints.sql",
        "20261204010335_drop_mena_content_jobs.sql",
        "20261204120000_align_post_subscription_usage_period.sql",
        "20261204130000_whatsapp_link_review_pipeline.sql",
        "20261204140000_order_return_media_dlq.sql",
        "20261204183945_product_post_text.sql",
        "20261206000000_product_extraction_dismiss_recovery.sql",
        // These product-cost and post-metrics migrations are also past the
        // cutoff. The recovery step applies them, so the gate must name them as
        // missing during the paused phase. Keep the list exact: a new
        // post-cutoff migration without a schema sentinel must fail this test.
        "20261207000359_product_cost_price.sql",
        "20261207000406_post_metrics.sql",
        "20261207010000_deny_by_default_client_role_policies.sql",
        "20261207231249_meta_auto_reply_tested_hash.sql",
        "20261208202313_meta_order_intake_idempotency.sql",
        "20261208202326_buyer_notification_leases.sql",
        "20261208202333_meta_reply_scheduling_outbox.sql",
        "20261208210000_push_notification_retry_tokens.sql",
        "20261208220000_shared_rate_limit_counters.sql",
        "20261208221000_expo_push_receipts.sql",
        "20261208230000_vision_grouping_quota_pause.sql",
        // Crash reporting and post analytics also add post-cutoff migrations.
        // Pin the current crash-reporting filename after its rename so this
        // assertion tracks the files applied by the recovery step.
        "20261209183347_client_error_reports.sql",
        "20261209201727_post_analytics_history.sql",
        // Three FK indexes that were applied to the live project out of band and
        // had no file in this repository. This list is ordered by REPOSITORY FILE
        // NAME, not by live version, so the file sits here even though the live
        // project records it after the two above. Listed for the same reason as
        // the rest: a post-cutoff migration the gate does not name could slip
        // past it.
        "20261209223347_performance_and_fk_indexes.sql",
        // Widens the extraction reason CHECK. Listed for the same reason as the
        // rest: a migration added past the cutoff without a sentinel would
        // otherwise slip past the gate unnoticed.
        "20261210090000_extraction_album_completion_reasons.sql",
        // Names the deleted-album-member ending so the card stops calling a
        // deletion a deadline. Same rule: pinned here or it slips past the gate.
        "20261210120000_extraction_album_member_deleted_reason.sql",
        // Names the third incomplete ending — a failed download of ours — so an
        // album read from a partial fetch says «retry the media», not «the album
        // is whole». Pinned for the same reason as the two above it.
        "20261210140000_extraction_album_media_unknown_reason.sql",
        // Names the orphaned-photo ending, which used to be stored as a message
        // type that nothing ever read. Pinned for the same reason: the gate must
        // name a table this migration adds or widens.
        "20261210160000_extraction_album_orphan_reason.sql",
        // The operator audit ledger written by the manual plan-activation route.
        // Applied to the live project as version `20261211003654`.
        "20261211003654_operator_audit_events.sql",
        // Durable Clerk account-deletion outbox. Applied to the live project as
        // version `20261211014712`, so the file sorts after operator audit.
        "20261211014712_clerk_account_deletion_jobs.sql",
        // Allows subscription-warning events in the push outbox. The CHECK is
        // rewritten again by the file below with `auto_reply_draft` added, so
        // whichever of the two is applied last (all are applied in file-name
        // order here) leaves the same superset behind.
        "20261211021235_subscription_warning_notifications.sql",
        // Adds the auto-reply decision telemetry columns and widens the same
        // outbox CHECK to include `auto_reply_draft`.
        "20261211031130_auto_reply_decision.sql",
        // Adds the inbox/auto-reply query indexes that were applied to the
        // live project out of band and checked into the repository with the
        // analytics publish-date repair. Pinned for the same reason: the gate
        // must name every post-cutoff file the recovery step applies.
        "20261211053614_inbox_and_auto_reply_query_indexes.sql",
        // Restores NULL publication dates from publish_succeeded events.
        "20261211054627_restore_publication_publish_dates.sql",
        // Prevents an UPDATE from erasing a known publication date.
        "20261211142532_guard_publication_publish_dates.sql",
        "20261212185117_defer_product_publication_post_fk.sql",
        "20261212202926_ai_usage_by_purpose.sql",
        "20261213005941_whatsapp_bundle_choices.sql",
        // Drops the exclusive phone-ownership index for the shared-instance
        // model (one Evolution instance per phone, shared across workspaces).
        "20261213210000_whatsapp_shared_instance.sql",
        // Recreates FK constraints with ON UPDATE CASCADE so instance_name
        // renames propagate to child tables (groups, messages, media).
        "20261213220000_whatsapp_fk_on_update_cascade.sql",
        // Extends the CASCADE to the second-level children that reference
        // mena_whatsapp_groups (selections, messages, media, senders, …) so
        // the instance_name rename propagates through groups to its children.
        "20261214003601_whatsapp_group_fk_on_update_cascade.sql",
        // Replaces the post-quota trigger body so the free plan's ceiling is
        // the unlimited sentinel. Same rule: pinned here or it slips past the
        // gate unnoticed.
        "20261214120000_unlimited_free_plan.sql",
        // Widens the operator-audit CHECK so the self-service plan switch can
        // append `plan.self_change` rows.
        "20261214164500_plan_self_change_audit.sql",
        // Trigram search indexes and message group sort index (applied live on
        // Supabase as 20261215001800).
        "20261215001800_search_and_sort_indexes.sql",
        // Media-worker due-queue partial index and duplicate auto-reply index
        // cleanup (applied live on Supabase as 20261215002654).
        "20261215002654_queue_index_and_dedupe_cleanup.sql",
        "20261215230708_whatsapp_association_queue.sql",
        "20261215230723_whatsapp_association_claim.sql",
        // Stage 3 Batch 2 (H4): workspace-scoped unique indexes under shared
        // Evolution instances, composite message/media FK & CHECK constraints,
        // and widened DM deletion status CHECK constraints.
        "20261216000100_whatsapp_shared_instance_unique_indexes.sql",
        "20261216000200_whatsapp_message_media_constraints.sql",
        "20261216000300_whatsapp_direct_delete_status_checks.sql",
        // Stage 3 H4-a Contract: drops the five legacy owner-scoped unique
        // indexes retained during Expand once workspace-scoped replacements exist.
        "20261216000400_whatsapp_drop_legacy_owner_unique_indexes.sql",
        // M1 group trust tri-state (B1a): status lifecycle columns, the
        // transition audit table, and the grandfathering update.
        "20261217120000_whatsapp_group_status_tristate.sql",
        // Persists the extraction completeness licence as its own column so
        // review filters do not recompute it from extracted_data.
        "20261221210000_extraction_suggestion_complete.sql",
        // Workspace product suppliers, group memberships and supplier offers
        // (applied live as 20261222002948 after review).
        "20261222001000_product_suppliers_offers.sql",
        // Connection lifecycle CHECK on mena_whatsapp_connections.status
        // (applied live as 20261222012901 after review).
        "20261222013000_whatsapp_connection_status_check.sql",
        // Records when a connection was deliberately unlinked
        // (applied live as 20261222193624). Sentinel: unlinked_at.
        "20261222014000_whatsapp_connection_unlinked_at.sql",
        // Automatic extraction default ON for newly selected groups
        // (applied live as 20261222193629). Default-only change; the
        // product_auto_extract column itself predates the cutoff.
        "20261222015000_group_auto_extract_default_on.sql",
        // Native north/south regional prices on products
        // (applied live as 20261222193644). Sentinels: price_north et al.
        "20261222016000_product_regional_prices.sql",
        "20261223000000_whatsapp_provider_edited_at.sql",
        // The evidence behind an automatic link (rule, confidence, the readable
        // reasoning) as its own columns, so a link can be explained without
        // re-deriving it. Applied live as 20261227213025.
        // Sentinels: mena_whatsapp_content_associations.evidence/confidence/rule.
        "20261226120000_whatsapp_association_evidence.sql",
        // Names the two endings that were being misreported: a bundle still
        // waiting on the 48 h association SLA, and media whose download window
        // closed. Both widen the extraction reason CHECK, so the gate has to
        // name them here or they slip past unnoticed.
        // Applied live as 20261227213044 and 20261227213054.
        "20261226150000_extraction_association_pending_reason.sql",
        "20261226160000_extraction_media_expired_reason.sql",
        // Backfills: attribute a numeric-LID message to the sender row the
        // registry already knows, then replace the number used as a display name
        // with the registry's name. No DDL — past the cutoff only because they
        // arrived after it, and they still must be listed so the recovery step
        // and this assertion cannot drift apart.
        // Applied live as 20261227213104 and 20261227213935.
        "20261226170000_attribute_numeric_lid_messages.sql",
        "20261226180000_replace_numeric_lid_display_names.sql",
      ],
    );
    await applyFiles(admin, schemaName, pre56);
    await admin.query("SET search_path TO public");

    const realDbSchema = await import("@workspace/db/schema");
    const dbMock = mock.module("@workspace/db", {
      namedExports: {
        ...realDbSchema,
        db: drizzle(pool),
        pool,
      },
    });
    t.after(() => {
      dbMock.restore();
    });

    const {
      createSchemaGate,
      findMissingSchemaRequirements,
      processSchemaGate,
    } = await import("./schema-readiness.ts");
    const { runAppWorkersOnce } = await import("./app-workers.ts");
    const { startBackgroundWorkerLoop } =
      await import("./background-worker-loop.ts");
    const { default: healthRouter } = await import("../routes/health.ts");

    const app = express();
    app.use("/api", healthRouter);
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    // --- Phase 1: database behind the latest migrations ---
    const missingBefore = await findMissingSchemaRequirements();
    for (const expected of [
      "mena_whatsapp_messages.provider_edited_at",
      // The automatic-link evidence columns: a database that predates them
      // cannot say why something was linked, so the gate must hold the workers.
      "mena_whatsapp_content_associations.evidence",
      "mena_whatsapp_content_associations.confidence",
      "mena_whatsapp_content_associations.rule",
      "mena_product_extraction_suggestions.dismissed_from_status",
      "mena_whatsapp_webhook_inbox.dead_lettered_at",
      "mena_whatsapp_group_selections.link_automation",
      "mena_whatsapp_message_media.thumbnail_lease_expires_at",
      "mena_whatsapp_direct_message_media.thumbnail_lease_expires_at",
      "mena_order_events.buyer_notify_next_attempt_at",
      "mena_order_delivery_events.buyer_notify_next_attempt_at",
      "mena_order_events.buyer_notify_status",
      "mena_order_delivery_events.buyer_notify_lease_expires_at",
      "mena_meta_inbox_items.auto_reply_scheduling_pending",
      "mena_meta_order_intakes.client_request_id",
      "mena_push_notification_outbox.retry_tokens",
      "mena_push_receipts.ticket_id",
      "mena_rate_limit_counters.key_hash",
      "mena_whatsapp_senders.id",
      "mena_whatsapp_link_candidates.id",
      "mena_whatsapp_bundle_member_overrides.id",
      "mena_whatsapp_bundle_member_overrides.moved_to_bundle_id",
      "mena_workspace_subscriptions.vision_quota_paused_until",
      "mena_workspace_subscription_usage.ai_vision_grouping",
      "mena_workspace_subscription_usage.ai_product_extraction",
      "mena_workspace_subscription_usage.ai_auto_reply",
      "mena_workspace_subscription_usage.ai_content",
      "function:mena_enforce_post_subscription_limit(billing-period)",
      "function:mena_enforce_post_subscription_limit(unlimited-free)",
      "function:mena_post_publications_keep_published_at",
      "constraint:mena_push_notification_outbox_event_type_check(subscription_warning)",
      "constraint:mena_operator_audit_events_action_check(plan.self_change)",
      "constraint:mena_product_publication_jobs_post_id_fkey(initially_deferred)",
      "constraint:mena_whatsapp_message_media_message_fk",
      "constraint:mena_whatsapp_messages_status_check(deleted)",
      "constraint:mena_whatsapp_messages_media_download_status_check(not_required)",
      "constraint:mena_whatsapp_message_media_download_status_check(not_required)",
      "constraint:mena_whatsapp_message_media_index_check(media_index)",
      "constraint:mena_whatsapp_message_media_attempts_check(download_attempts)",
      "constraint:mena_whatsapp_direct_messages_status_check(deleted)",
      "constraint:mena_whatsapp_direct_media_status_check(not_required)",
      "index:mena_whatsapp_sync_states_workspace_instance_group_jid_key",
      "index:mena_whatsapp_messages_ws_instance_group_jid_remote_id_key",
      "index:mena_whatsapp_messages_ws_instance_group_id_remote_id_key",
      "index:mena_whatsapp_message_media_ws_inst_jid_msg_idx_type_key",
      "index:mena_whatsapp_message_media_ws_inst_gid_msg_idx_type_key",
      "index:mena_whatsapp_messages_id_workspace_instance_key",
      "index:mena_whatsapp_message_media_msg_ws_inst_idx",
    ]) {
      assert.ok(
        missingBefore.includes(expected),
        `expected ${expected} in missing list; got ${missingBefore.join(", ")}`,
      );
    }

    processSchemaGate.invalidate();
    const notReady = await fetch(`${baseUrl}/api/readyz`);
    assert.equal(notReady.status, 503);
    // Repeated probes within the recheck window answer from cache (503).
    const notReadyAgain = await fetch(`${baseUrl}/api/readyz`);
    assert.equal(notReadyAgain.status, 503);
    const notReadyBody = await notReady.json();
    assert.equal(notReadyBody.status, "error");
    assert.ok(
      notReadyBody.missingSchema.includes(
        "mena_whatsapp_webhook_inbox.dead_lettered_at",
      ),
    );
    assert.match(notReadyBody.action, /supabase db push/);

    let clock = Date.now();
    let runCount = 0;
    let workerErrorLogs = 0;
    const gateErrors = [];
    const gateInfos = [];
    const gate = createSchemaGate({
      probe: findMissingSchemaRequirements,
      now: () => clock,
      recheckMs: 50,
      logIntervalMs: 60_000,
      logError: (fields) => gateErrors.push(fields),
      logInfo: (fields) => gateInfos.push(fields),
    });

    const loops = [
      "whatsapp-webhook-inbox",
      "media-thumbnails",
      "order-buyer-notifications",
    ].map((name) =>
      startBackgroundWorkerLoop(
        `gate-pg-${name}`,
        async () => {
          runCount += 1;
          return 0;
        },
        () => {
          workerErrorLogs += 1;
        },
        20,
        false,
        {
          beforeRun: () => gate.shouldRun(),
          holdRetryMs: 20,
        },
      ),
    );
    t.after(async () => {
      await Promise.all(loops.map((loop) => loop.stop()));
    });

    // A manual/cron pass is also refused cleanly instead of throwing 24 errors.
    const heldPass = await runAppWorkersOnce({ only: ["scheduled-posts"] });
    assert.deepEqual(heldPass.ran, []);
    assert.deepEqual(heldPass.failed, []);
    assert.ok(
      heldPass.schemaBehind.includes(
        "mena_whatsapp_webhook_inbox.dead_lettered_at",
      ),
    );

    await new Promise((resolve) => {
      setTimeout(resolve, 120);
    });
    assert.equal(
      runCount,
      0,
      "no queue pass may run while migrations are missing",
    );
    assert.equal(workerErrorLogs, 0, "no per-worker Failed query logs");
    assert.equal(
      gateErrors.length,
      1,
      "one shared SCHEMA_BEHIND_MIGRATIONS log",
    );
    assert.equal(gateErrors[0].event, "SCHEMA_BEHIND_MIGRATIONS");

    // --- Phase 2: DBA applies the remaining migrations while the process stays up ---
    await admin.query(`SET search_path TO "${schemaName}"`);
    await applyFiles(admin, schemaName, appliedAfterCutoff);
    await admin.query("SET search_path TO public");
    clock += 60;
    await new Promise((resolve) => {
      setTimeout(resolve, 100);
    });
    assert.ok(runCount >= 3, "all three loops resumed without restart");
    assert.equal(gateInfos.length, 1);
    assert.equal(gateInfos[0].event, "SCHEMA_READY_RESUMING_WORKERS");

    assert.deepEqual(await findMissingSchemaRequirements(), []);
    processSchemaGate.invalidate();
    const ready = await fetch(`${baseUrl}/api/readyz`);
    assert.equal(ready.status, 200);
    const readyBody = await ready.json();
    assert.equal(readyBody.status, "ok");
    assert.ok(Array.isArray(readyBody.workers));

    // --- Phase 3: degrading any required H4 index or constraint flips /api/readyz ---
    // back to 503; restoring it flips /api/readyz back to 200.
    // Note: indisready=false is verified via the SQL predicate assertion in
    // schema-readiness.test.mjs because standard PostgreSQL forbids updating
    // pg_catalog.pg_index.indisready without allow_system_table_mods=on.
    const targetIdx =
      "mena_whatsapp_messages_ws_instance_group_id_remote_id_key";
    const expectNotReady = async (expectedLabel, step) => {
      const missingNow = await findMissingSchemaRequirements();
      assert.ok(
        missingNow.includes(expectedLabel),
        `${step}: expected ${expectedLabel} in ${JSON.stringify(missingNow)}`,
      );
      processSchemaGate.invalidate();
      const res = await fetch(`${baseUrl}/api/readyz`);
      assert.equal(res.status, 503, `${step}: expected /api/readyz 503`);
    };
    const restoreTargetIdx = async () => {
      await admin.query(`DROP INDEX IF EXISTS "${schemaName}"."${targetIdx}"`);
      await admin.query(
        `CREATE UNIQUE INDEX "${targetIdx}" ON "${schemaName}"."mena_whatsapp_messages" (workspace_id, instance_name, group_id, remote_message_id)`,
      );
    };

    // 3a. Missing unique index
    await admin.query(`DROP INDEX "${schemaName}"."${targetIdx}"`);
    await expectNotReady(`index:${targetIdx}`, "missing H4-a unique index");

    // 3b. Non-unique index with the same name and columns
    await admin.query(
      `CREATE INDEX "${targetIdx}" ON "${schemaName}"."mena_whatsapp_messages" (workspace_id, instance_name, group_id, remote_message_id)`,
    );
    await expectNotReady(`index:${targetIdx}`, "non-unique H4-a index");

    // 3c. Unique index with wrong column order
    await admin.query(`DROP INDEX "${schemaName}"."${targetIdx}"`);
    await admin.query(
      `CREATE UNIQUE INDEX "${targetIdx}" ON "${schemaName}"."mena_whatsapp_messages" (workspace_id, instance_name, remote_message_id, group_id)`,
    );
    await expectNotReady(`index:${targetIdx}`, "wrong column order H4-a index");

    // 3d. Partial unique index (indpred IS NOT NULL)
    await admin.query(`DROP INDEX "${schemaName}"."${targetIdx}"`);
    await admin.query(
      `CREATE UNIQUE INDEX "${targetIdx}" ON "${schemaName}"."mena_whatsapp_messages" (workspace_id, instance_name, group_id, remote_message_id) WHERE group_id IS NOT NULL`,
    );
    await expectNotReady(`index:${targetIdx}`, "partial H4-a unique index");

    // 3e. Real INVALID unique index (indisvalid = false) produced by
    // CREATE UNIQUE INDEX CONCURRENTLY failing on duplicate rows outside a tx.
    const dupWs = randomUUID();
    const dupGrp = `grp-readyz-${randomUUID()}`;
    const dupInst = "inst-readyz-invalid";
    await admin.query(`DROP INDEX "${schemaName}"."${targetIdx}"`);
    await admin.query(
      `DROP INDEX "${schemaName}"."mena_whatsapp_messages_ws_instance_group_jid_remote_id_key"`,
    );
    await admin.query(
      `INSERT INTO "${schemaName}"."mena_workspaces" (id, name, created_by) VALUES ($1, 'RZ', 'owner-rz')`,
      [dupWs],
    );
    await admin.query(
      `INSERT INTO "${schemaName}"."mena_whatsapp_connections" (owner_id, workspace_id, instance_name, status, auto_sync_enabled) VALUES ('owner-rz', $1, $2, 'connected', true)`,
      [dupWs, dupInst],
    );
    await admin.query(
      `INSERT INTO "${schemaName}"."mena_whatsapp_groups" (id, owner_id, workspace_id, instance_name, kind, name) VALUES ($1, 'owner-rz', $2, $3, 'group', 'RZ')`,
      [dupGrp, dupWs, dupInst],
    );
    for (const suffix of ["a", "b"]) {
      await admin.query(
        `INSERT INTO "${schemaName}"."mena_whatsapp_messages"
         (id, owner_id, workspace_id, instance_name, group_jid, group_id, remote_message_id, message_type)
         VALUES ($1, 'owner-rz', $2, $3, '1203@g.us', $4, 'DUP-REMOTE', 'text')`,
        [`msg-rz-${suffix}-${randomUUID()}`, dupWs, dupInst, dupGrp],
      );
    }
    const concurrentClient = new pg.Client(pgConnectionOptions());
    await concurrentClient.connect();
    try {
      await assert.rejects(
        () =>
          concurrentClient.query(
            `CREATE UNIQUE INDEX CONCURRENTLY "${targetIdx}" ON "${schemaName}"."mena_whatsapp_messages" (workspace_id, instance_name, group_id, remote_message_id)`,
          ),
        (err) => err?.code === "23505",
      );
    } finally {
      await concurrentClient.end();
    }
    const invalidRow = (
      await admin.query(
        `SELECT ix.indisvalid, ix.indisready FROM pg_index ix
         JOIN pg_class i ON i.oid = ix.indexrelid
         JOIN pg_class t ON t.oid = ix.indrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         WHERE n.nspname = $1 AND i.relname = $2`,
        [schemaName, targetIdx],
      )
    ).rows[0];
    assert.equal(
      invalidRow?.indisvalid,
      false,
      "index must be genuinely invalid in pg_index",
    );
    await expectNotReady(
      `index:${targetIdx}`,
      "invalid (indisvalid=false) H4-a unique index",
    );

    // Clean duplicates and restore the two message unique indexes.
    await admin.query(
      `DELETE FROM "${schemaName}"."mena_whatsapp_messages" WHERE workspace_id = $1`,
      [dupWs],
    );
    await restoreTargetIdx();
    await admin.query(
      `CREATE UNIQUE INDEX "mena_whatsapp_messages_ws_instance_group_jid_remote_id_key" ON "${schemaName}"."mena_whatsapp_messages" (workspace_id, instance_name, group_jid, remote_message_id)`,
    );

    // 3f. Missing or UNIQUE supporting child FK index (must be non-unique)
    await admin.query(
      `DROP INDEX "${schemaName}"."mena_whatsapp_message_media_msg_ws_inst_idx"`,
    );
    await expectNotReady(
      "index:mena_whatsapp_message_media_msg_ws_inst_idx",
      "missing H4-b child FK index",
    );
    await admin.query(
      `CREATE UNIQUE INDEX "mena_whatsapp_message_media_msg_ws_inst_idx" ON "${schemaName}"."mena_whatsapp_message_media" (message_id, workspace_id, instance_name)`,
    );
    await expectNotReady(
      "index:mena_whatsapp_message_media_msg_ws_inst_idx",
      "unique H4-b child FK index must be rejected",
    );
    const mig000200 = appliedAfterCutoff.find(
      (f) => f.name === "20261216000200_whatsapp_message_media_constraints.sql",
    );
    assert.ok(mig000200, "000200 migration file present");
    await assert.rejects(
      () =>
        admin.query(
          mig000200.sql
            .replaceAll('"public".', `"${schemaName}".`)
            .replaceAll("public.", `"${schemaName}".`),
        ),
      /mena_whatsapp_message_media_msg_ws_inst_idx/,
      "re-running 000200 must reject a UNIQUE child FK index",
    );
    await admin.query(
      `DROP INDEX "${schemaName}"."mena_whatsapp_message_media_msg_ws_inst_idx"`,
    );
    await admin.query(
      `CREATE INDEX "mena_whatsapp_message_media_msg_ws_inst_idx" ON "${schemaName}"."mena_whatsapp_message_media" (message_id, workspace_id, instance_name)`,
    );

    // 3g. Missing, wrong-target, wrong-columns, wrong-actions, or NOT VALID composite FK
    const dropMessageFk = () =>
      admin.query(
        `ALTER TABLE "${schemaName}"."mena_whatsapp_message_media" DROP CONSTRAINT "mena_whatsapp_message_media_message_fk"`,
      );
    await dropMessageFk();
    await expectNotReady(
      "constraint:mena_whatsapp_message_media_message_fk",
      "missing H4-b composite FK",
    );
    // Wrong referenced table (mena_whatsapp_groups instead of mena_whatsapp_messages)
    await admin.query(
      `ALTER TABLE "${schemaName}"."mena_whatsapp_message_media"
       ADD CONSTRAINT "mena_whatsapp_message_media_message_fk"
       FOREIGN KEY (group_id, workspace_id, instance_name)
       REFERENCES "${schemaName}"."mena_whatsapp_groups" (id, workspace_id, instance_name)
       ON DELETE RESTRICT ON UPDATE CASCADE`,
    );
    await expectNotReady(
      "constraint:mena_whatsapp_message_media_message_fk",
      "FK with wrong referenced table",
    );
    await dropMessageFk();
    // Wrong column order on the right table
    await admin.query(
      `CREATE UNIQUE INDEX "tmp_msg_ws_id_inst_key" ON "${schemaName}"."mena_whatsapp_messages" (workspace_id, id, instance_name)`,
    );
    await admin.query(
      `ALTER TABLE "${schemaName}"."mena_whatsapp_message_media"
       ADD CONSTRAINT "mena_whatsapp_message_media_message_fk"
       FOREIGN KEY (workspace_id, message_id, instance_name)
       REFERENCES "${schemaName}"."mena_whatsapp_messages" (workspace_id, id, instance_name)
       ON DELETE RESTRICT ON UPDATE CASCADE`,
    );
    await expectNotReady(
      "constraint:mena_whatsapp_message_media_message_fk",
      "FK with wrong column order",
    );
    await dropMessageFk();
    await admin.query(`DROP INDEX "${schemaName}"."tmp_msg_ws_id_inst_key"`);
    // Wrong ON DELETE / ON UPDATE actions
    await admin.query(
      `ALTER TABLE "${schemaName}"."mena_whatsapp_message_media"
       ADD CONSTRAINT "mena_whatsapp_message_media_message_fk"
       FOREIGN KEY (message_id, workspace_id, instance_name)
       REFERENCES "${schemaName}"."mena_whatsapp_messages" (id, workspace_id, instance_name)
       ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await expectNotReady(
      "constraint:mena_whatsapp_message_media_message_fk",
      "FK with wrong ON DELETE/ON UPDATE actions",
    );
    await dropMessageFk();
    // NOT VALID FK
    await admin.query(
      `ALTER TABLE "${schemaName}"."mena_whatsapp_message_media"
       ADD CONSTRAINT "mena_whatsapp_message_media_message_fk"
       FOREIGN KEY (message_id, workspace_id, instance_name)
       REFERENCES "${schemaName}"."mena_whatsapp_messages" (id, workspace_id, instance_name)
       ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID`,
    );
    await expectNotReady(
      "constraint:mena_whatsapp_message_media_message_fk",
      "NOT VALID H4-b composite FK",
    );
    await admin.query(
      `ALTER TABLE "${schemaName}"."mena_whatsapp_message_media" VALIDATE CONSTRAINT "mena_whatsapp_message_media_message_fk"`,
    );

    // 3h. Weakened, inverted, narrowed, extra-value, or NOT VALID CHECK constraints
    for (const [badExpr, label] of [
      ["media_index >= -10", "weaker non-negative CHECK (media_index >= -10)"],
      ["media_index >= 10", "narrowed non-negative CHECK (media_index >= 10)"],
      ["media_index IS NOT NULL", "IS NOT NULL instead of >= 0 CHECK"],
    ]) {
      await admin.query(
        `ALTER TABLE "${schemaName}"."mena_whatsapp_message_media" DROP CONSTRAINT "mena_whatsapp_message_media_index_check"`,
      );
      await admin.query(
        `ALTER TABLE "${schemaName}"."mena_whatsapp_message_media"
         ADD CONSTRAINT "mena_whatsapp_message_media_index_check" CHECK (${badExpr})`,
      );
      await expectNotReady(
        "constraint:mena_whatsapp_message_media_index_check(media_index)",
        label,
      );
    }
    await admin.query(
      `ALTER TABLE "${schemaName}"."mena_whatsapp_message_media" DROP CONSTRAINT "mena_whatsapp_message_media_index_check"`,
    );
    await admin.query(
      `ALTER TABLE "${schemaName}"."mena_whatsapp_message_media"
       ADD CONSTRAINT "mena_whatsapp_message_media_index_check" CHECK (media_index >= 0) NOT VALID`,
    );
    await expectNotReady(
      "constraint:mena_whatsapp_message_media_index_check(media_index)",
      "NOT VALID non-negative CHECK",
    );
    await admin.query(
      `ALTER TABLE "${schemaName}"."mena_whatsapp_message_media" VALIDATE CONSTRAINT "mena_whatsapp_message_media_index_check"`,
    );

    for (const [badExpr, label] of [
      [
        "message_status IN ('received', 'deleted', 'bogus')",
        "weaker enum CHECK with extra allowed value",
      ],
      ["message_status <> 'deleted'", "inverted enum CHECK"],
      [
        "message_status IN ('received', 'deleted') OR true",
        "tautology-weakened enum CHECK",
      ],
    ]) {
      await admin.query(
        `ALTER TABLE "${schemaName}"."mena_whatsapp_messages" DROP CONSTRAINT "mena_whatsapp_messages_status_check"`,
      );
      await admin.query(
        `ALTER TABLE "${schemaName}"."mena_whatsapp_messages"
         ADD CONSTRAINT "mena_whatsapp_messages_status_check" CHECK (${badExpr})`,
      );
      await expectNotReady(
        "constraint:mena_whatsapp_messages_status_check(deleted)",
        label,
      );
    }
    // Reordered equivalent enum CHECK must still be accepted (order-insensitive).
    await admin.query(
      `ALTER TABLE "${schemaName}"."mena_whatsapp_messages" DROP CONSTRAINT "mena_whatsapp_messages_status_check"`,
    );
    await admin.query(
      `ALTER TABLE "${schemaName}"."mena_whatsapp_messages"
       ADD CONSTRAINT "mena_whatsapp_messages_status_check" CHECK (message_status IN ('deleted', 'received'))`,
    );
    assert.deepEqual(await findMissingSchemaRequirements(), []);
    // NOT VALID enum CHECK must be rejected.
    await admin.query(
      `ALTER TABLE "${schemaName}"."mena_whatsapp_messages" DROP CONSTRAINT "mena_whatsapp_messages_status_check"`,
    );
    await admin.query(
      `ALTER TABLE "${schemaName}"."mena_whatsapp_messages"
       ADD CONSTRAINT "mena_whatsapp_messages_status_check" CHECK (message_status IN ('received', 'deleted')) NOT VALID`,
    );
    await expectNotReady(
      "constraint:mena_whatsapp_messages_status_check(deleted)",
      "NOT VALID enum CHECK",
    );
    await admin.query(
      `ALTER TABLE "${schemaName}"."mena_whatsapp_messages" VALIDATE CONSTRAINT "mena_whatsapp_messages_status_check"`,
    );

    // Outdated H4-c CHECK constraint (status without 'deleted')
    await admin.query(
      `ALTER TABLE "${schemaName}"."mena_whatsapp_direct_messages" DROP CONSTRAINT "mena_whatsapp_direct_messages_status_check"`,
    );
    await admin.query(
      `ALTER TABLE "${schemaName}"."mena_whatsapp_direct_messages"
       ADD CONSTRAINT "mena_whatsapp_direct_messages_status_check"
       CHECK (status IN ('received', 'sending', 'sent', 'failed', 'unknown'))`,
    );
    await expectNotReady(
      "constraint:mena_whatsapp_direct_messages_status_check(deleted)",
      "outdated H4-c direct message status CHECK without deleted",
    );
    await admin.query(
      `ALTER TABLE "${schemaName}"."mena_whatsapp_direct_messages" DROP CONSTRAINT "mena_whatsapp_direct_messages_status_check"`,
    );
    await admin.query(
      `ALTER TABLE "${schemaName}"."mena_whatsapp_direct_messages"
       ADD CONSTRAINT "mena_whatsapp_direct_messages_status_check"
       CHECK (status IN ('received', 'sending', 'sent', 'failed', 'unknown', 'deleted'))`,
    );

    assert.deepEqual(await findMissingSchemaRequirements(), []);
    processSchemaGate.invalidate();
    const readyRestored = await fetch(`${baseUrl}/api/readyz`);
    assert.equal(readyRestored.status, 200);
    const readyRestoredBody = await readyRestored.json();
    assert.equal(readyRestoredBody.status, "ok");
  },
);
