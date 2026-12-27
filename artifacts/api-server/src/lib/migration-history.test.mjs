/**
 * The applied history and `supabase/migrations/` must describe the same database.
 *
 * On 2026-12-09 three foreign-key indexes were created on the live project
 * the production Supabase project as version `20261209223347_performance_and_fk_indexes`
 * while no file for them existed here. Nothing failed: `verify-migrations.mjs`
 * only replays this directory, and the Drizzle drift gate compares Drizzle with
 * a snapshot generated from Drizzle, so indexes have never been visible to a
 * CI gate at all. The difference was found by reading the live catalog, which is
 * not something a person does every week.
 *
 * This test makes history a checked artifact instead. It compares the version
 * history recorded on the live project (below) against what this directory can
 * produce, so a migration applied out of band — or a file written with a prefix
 * that the live project cannot already be counting — fails here.
 *
 * The snapshot is deliberately a literal list rather than a network call: CI has
 * no database credentials, and a test that silently passes when it cannot reach
 * Supabase is the same unguarded state as today. Update `LIVE_MIGRATION_HISTORY`
 * in the same change that applies a migration to the live project; the failure
 * message names the exact edit.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  migrationFiles,
  MIGRATIONS_DIR,
} from "./test-support/migration-checks.mjs";

/**
 * Every row of `supabase_migrations.schema_migrations` on the live project, in
 * application order, as `version:name`. Read on 2026-12-10, plus
 * `20261211003654_operator_audit_events` and the subsequent account-deletion,
 * subscription-warning, and auto-reply-decision migrations confirmed against
 * production on 2026-12-11. The out-of-band inbox/auto-reply index migration,
 * the analytics publication-date repair and its durability guard were verified
 * against `supabase_migrations.schema_migrations` on 2026-12-11 as well.
 *
 * The four 2026-12-26 files were applied to the live project on 2026-12-27,
 * in filename order, through the Supabase migration runner. It stamps its own
 * version, so each is mapped in `APPLIED_UNDER_ANOTHER_VERSION` below.
 */
const LIVE_MIGRATION_HISTORY = [
  "20261019000000:initial_schema",
  "20261019001000:lock_down_app_tables",
  "20261020000000:workspace_onboarding",
  "20261020002000:social_accounts_setup",
  "20261021001000:whatsapp_auto_replies",
  "20261021002000:whatsapp_customer_messaging",
  "20261021003000:whatsapp_media_sync_settings",
  "20261021004000:whatsapp_media_download_tracking",
  "20261021005000:whatsapp_campaign_messaging",
  "20261022001000:remove_customer_messaging",
  "20261022002000:whatsapp_media_storage_provider",
  "20261024000000:whatsapp_group_identity",
  "20261025001000:meta_oauth_permissions",
  "20261025002000:meta_inbox",
  "20261026001000:meta_auto_replies",
  "20261027001000:whatsapp_content_associations",
  "20261029001000:meta_inbox_reply_reservations",
  "20261030001000:product_catalog",
  "20261030002000:whatsapp_product_extraction",
  "20261101001000:meta_connection_exclusive_ownership",
  "20261102001000:unified_product_workflow",
  "20261104001000:workspace_subscriptions",
  "20261109001000:order_management",
  "20261110001000:inventory_delivery",
  "20261111001000:workspace_deletion_requests",
  "20261111002000:whatsapp_cloud_foundation",
  "20261111003000:whatsapp_cloud_webhook_events",
  "20261111004000:whatsapp_cloud_conversations",
  "20261111005000:meta_order_intake",
  "20261112001000:remove_whatsapp_cloud",
  "20261112002000:meta_order_confirmation_notifications",
  "20261113001000:whatsapp_direct_messages",
  "20261113002000:whatsapp_order_intake",
  "20261113003000:whatsapp_auto_reply_queue",
  "20261113004000:whatsapp_order_confirmations",
  "20261122001000:push_notifications",
  "20261123175609:workspace_business_type",
  "20261123182921:post_scheduling",
  "20261123185720:workspace_deletion_worker",
  "20261123202411:workspace_country",
  "20261124010000:inbound_webhook_events",
  "20261124020000:product_intake_rebuild",
  "20261125001000:whatsapp_connection_workspace_tenant",
  "20261125002000:drop_onboarding_social_accounts_completed",
  "20261126000000:whatsapp_phone_digits_ownership",
  "20261126010000:whatsapp_persistent_opt_out",
  "20261126020000:whatsapp_direct_message_media",
  "20261126030000:whatsapp_direct_message_sender_name",
  "20261127000000:product_extraction_simplification",
  "20261128000000:product_extraction_job_generation",
  "20261128010000:whatsapp_group_product_auto_extract",
  "20261130000000:whatsapp_webhook_inbox",
  "20261130120000:drop_mena_content_jobs",
  "20261130162258:whatsapp_webhook_inbox",
  "20261204000000:whatsapp_image_fingerprints",
  "20261204010000:product_post_text",
  "20261204010130:whatsapp_image_fingerprints",
  "20261204010335:drop_mena_content_jobs",
  "20261204120000:align_post_subscription_usage_period",
  "20261204130000:whatsapp_link_review_pipeline",
  "20261204140000:order_return_media_dlq",
  "20261204183945:product_post_text",
  "20261206000000:product_extraction_dismiss_recovery",
  "20261207000359:product_cost_price",
  "20261207000406:post_metrics",
  "20261207010000:deny_by_default_client_role_policies",
  "20261207231249:meta_auto_reply_tested_hash",
  "20261208202313:meta_order_intake_idempotency",
  "20261208202326:buyer_notification_leases",
  "20261208202333:meta_reply_scheduling_outbox",
  "20261208210000:push_notification_retry_tokens",
  "20261208220000:shared_rate_limit_counters",
  "20261208221000:expo_push_receipts",
  "20261209172332:vision_grouping_quota_pause",
  "20261209183347:client_error_reports",
  "20261209201727:post_analytics_history",
  "20261209211208:extraction_album_completion_reasons",
  "20261209213944:extraction_album_member_deleted_reason",
  "20261209214235:extraction_album_media_unknown_reason",
  "20261209221926:extraction_album_orphan_reason",
  "20261209223347:performance_and_fk_indexes",
  "20261211003654:operator_audit_events",
  "20261211014712:clerk_account_deletion_jobs",
  "20261211021235:subscription_warning_notifications",
  "20261211031130:auto_reply_decision",
  "20261211053614:inbox_and_auto_reply_query_indexes",
  "20261211054627:restore_publication_publish_dates",
  "20261211142532:guard_publication_publish_dates",
  "20261212185117:defer_product_publication_post_fk",
  "20261212202926:ai_usage_by_purpose",
  "20261213005941:whatsapp_bundle_choices",
  "20261213221656:whatsapp_shared_instance",
  "20261214002144:whatsapp_fk_on_update_cascade",
  "20261214003601:whatsapp_group_fk_on_update_cascade",
  "20261214120000:unlimited_free_plan",
  "20261214164500:plan_self_change_audit",
  "20261215001800:search_and_sort_indexes",
  "20261215002654:queue_index_and_dedupe_cleanup",
  "20261215230708:whatsapp_association_queue",
  "20261215230723:whatsapp_association_claim",
  "20261217161949:whatsapp_shared_instance_unique_indexes",
  "20261217162011:whatsapp_message_media_constraints",
  "20261217162021:whatsapp_direct_delete_status_checks",
  "20261217164752:whatsapp_drop_legacy_owner_unique_indexes",
  "20261221195747:whatsapp_group_status_tristate",
  "20261221234509:extraction_suggestion_complete",
  "20261222002948:product_suppliers_offers",
  "20261222012901:whatsapp_connection_status_check",
  "20261222193624:whatsapp_connection_unlinked_at",
  "20261222193629:group_auto_extract_default_on",
  "20261222193644:product_regional_prices",
  "20261223223450:whatsapp_provider_edited_at",
  "20261227213025:whatsapp_association_evidence",
  "20261227213044:extraction_association_pending_reason",
  "20261227213054:extraction_media_expired_reason",
  "20261227213104:attribute_numeric_lid_messages",
  "20261227213935:replace_numeric_lid_display_names",
];

/**
 * Repository files written ahead of their live application: built and
 * verified locally, applied to the live project by the owner together with
 * the release that needs them. Listed so the "every file is live or mapped"
 * assertion below stays green without pretending the migration ran.
 *
 * Entry shape mirrors APPLIED_UNDER_ANOTHER_VERSION: the file's base name is
 * the key, and the value must be the file's own `-- applied-as:` header line.
 * The test asserts the two agree, so an entry cannot outlive the file it
 * excuses. When a pending migration applies, move it out of this map: into
 * LIVE_MIGRATION_HISTORY under the version Supabase stamped, plus
 * APPLIED_UNDER_ANOTHER_VERSION if that version differs from the file prefix.
 */
const PENDING_LOCAL_MIGRATIONS = {};

/**
 * Repository files that describe a migration the live project already records
 * under a different version, because Supabase stamped it with its own creation
 * timestamp instead of this file's prefix. Each of these files also states the
 * mapping in its header; the assertion below keeps that statement from rotting.
 */
const APPLIED_UNDER_ANOTHER_VERSION = {
  "20261208230000_vision_grouping_quota_pause": "20261209172332",
  "20261210090000_extraction_album_completion_reasons": "20261209211208",
  "20261210120000_extraction_album_member_deleted_reason": "20261209213944",
  "20261210140000_extraction_album_media_unknown_reason": "20261209214235",
  "20261210160000_extraction_album_orphan_reason": "20261209221926",
  "20261213210000_whatsapp_shared_instance": "20261213221656",
  "20261213220000_whatsapp_fk_on_update_cascade": "20261214002144",
  "20261216000100_whatsapp_shared_instance_unique_indexes": "20261217161949",
  "20261216000200_whatsapp_message_media_constraints": "20261217162011",
  "20261216000300_whatsapp_direct_delete_status_checks": "20261217162021",
  "20261216000400_whatsapp_drop_legacy_owner_unique_indexes": "20261217164752",
  "20261217120000_whatsapp_group_status_tristate": "20261221195747",
  "20261221210000_extraction_suggestion_complete": "20261221234509",
  "20261222001000_product_suppliers_offers": "20261222002948",
  "20261222013000_whatsapp_connection_status_check": "20261222012901",
  "20261222014000_whatsapp_connection_unlinked_at": "20261222193624",
  "20261222015000_group_auto_extract_default_on": "20261222193629",
  "20261222016000_product_regional_prices": "20261222193644",
  "20261223000000_whatsapp_provider_edited_at": "20261223223450",
  "20261226120000_whatsapp_association_evidence": "20261227213025",
  "20261226150000_extraction_association_pending_reason": "20261227213044",
  "20261226160000_extraction_media_expired_reason": "20261227213054",
  "20261226170000_attribute_numeric_lid_messages": "20261227213104",
  "20261226180000_replace_numeric_lid_display_names": "20261227213935",
};

const liveByVersion = new Map(
  LIVE_MIGRATION_HISTORY.map((entry) => {
    const [version, name] = entry.split(":");
    return [version, name];
  }),
);

test("the live history is ordered, unique, and well formed", () => {
  assert.equal(
    new Set(LIVE_MIGRATION_HISTORY.map((entry) => entry.split(":")[0])).size,
    LIVE_MIGRATION_HISTORY.length,
    "a version appears twice in LIVE_MIGRATION_HISTORY",
  );
  const versions = LIVE_MIGRATION_HISTORY.map((entry) => entry.split(":")[0]);
  assert.deepEqual(
    versions,
    [...versions].sort(),
    "history is not in version order",
  );
  for (const entry of LIVE_MIGRATION_HISTORY) {
    assert.match(entry, /^\d{14}:\S+$/, `malformed history entry: ${entry}`);
  }
});

test("every live-recorded version has a file that the directory can produce", () => {
  const filesByVersion = new Map(
    migrationFiles().map(({ name }) => [name.slice(0, 14), name]),
  );
  const claimedByMapping = new Set(
    Object.values(APPLIED_UNDER_ANOTHER_VERSION),
  );

  const missing = [...liveByVersion.keys()].filter(
    (version) => !filesByVersion.has(version) && !claimedByMapping.has(version),
  );

  assert.deepEqual(
    missing.map((version) => `${version}:${liveByVersion.get(version)}`),
    [],
    "the live project records migrations with no file here. Add the missing " +
      "file with the live version prefix (so the live project already counts " +
      "it as applied), or map it in APPLIED_UNDER_ANOTHER_VERSION when the " +
      "file exists under a different prefix.",
  );
});

test("every migration file is either applied live or mapped to the version that was", () => {
  const unmapped = migrationFiles()
    .map(({ name }) => name.replace(/\.sql$/, ""))
    .filter((name) => {
      if (liveByVersion.has(name.slice(0, 14))) return false;
      if (APPLIED_UNDER_ANOTHER_VERSION[name]) return false;
      return !PENDING_LOCAL_MIGRATIONS[name];
    });

  assert.deepEqual(
    unmapped,
    [],
    "these files are not recorded on the live project. Apply them and add " +
      "their version to LIVE_MIGRATION_HISTORY, or — when the live project " +
      "already recorded the same statements under its own timestamp — map " +
      "them in APPLIED_UNDER_ANOTHER_VERSION.",
  );
});

test("each mapped file exists and names the version it was applied as", () => {
  const fileNames = new Set(
    migrationFiles().map(({ name }) => name.replace(/\.sql$/, "")),
  );

  for (const [fileName, liveVersion] of Object.entries(
    APPLIED_UNDER_ANOTHER_VERSION,
  )) {
    assert.ok(
      fileNames.has(fileName),
      `mapped file does not exist: ${fileName}`,
    );
    assert.ok(
      liveByVersion.has(liveVersion),
      `mapped version is not in the live history: ${liveVersion}`,
    );
    const recordedName = liveByVersion.get(liveVersion);
    assert.equal(
      recordedName,
      fileName.slice(15),
      `${fileName} is mapped to ${liveVersion}, but the live project records ` +
        `that version as ${recordedName}`,
    );
  }
});

test("pending local migrations exist, stay out of the live history, and say so in their headers", () => {
  const fileNames = new Set(
    migrationFiles().map(({ name }) => name.replace(/\.sql$/, "")),
  );
  for (const [fileName, declared] of Object.entries(PENDING_LOCAL_MIGRATIONS)) {
    assert.ok(
      fileNames.has(fileName),
      `pending file does not exist: ${fileName}`,
    );
    assert.equal(
      declared,
      fileName,
      `pending entry ${fileName} must declare its own basename`,
    );
    assert.ok(
      !liveByVersion.has(fileName.slice(0, 14)),
      `${fileName} is already in the live history — move it into ` +
        `LIVE_MIGRATION_HISTORY and APPLIED_UNDER_ANOTHER_VERSION`,
    );
    const sql = readFileSync(`${MIGRATIONS_DIR}/${fileName}.sql`, "utf8");
    assert.match(
      sql,
      new RegExp(`^-- applied-as:\\s*${fileName}\\s*$`, "m"),
      `${fileName} must carry its -- applied-as: header so the pending ` +
        `registry cannot silently describe a different file`,
    );
  }
});
