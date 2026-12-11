/**
 * Pins the index state of the migration chain, so the change that created three
 * indexes outside version control cannot quietly disappear again.
 *
 * The story: on 2026-12-09 three foreign-key indexes were created on the live
 * project as version `20261209223347_performance_and_fk_indexes` with no file
 * here. Nothing failed — the migration replay only reads this directory, and the
 * Drizzle drift gate compares Drizzle with a snapshot generated from Drizzle, so
 * indexes have never been visible to a CI gate at all.
 *
 * What this file does, and does not, do:
 * - It asserts the out-of-band migration exists and still declares exactly the
 *   three indexes the live database has. Deleting or editing that file fails.
 * - It records the foreign keys that still have no usable index, measured by
 *   replaying the whole chain on a scratch database on 2026-12-10. That list is
 *   documentation of a known gap, not a measured assertion: the fix needs a
 *   decision about each table's hot query, so it is not smuggled into this one.
 *   Re-measure by replaying the chain whenever the schema changes.
 * - It does not talk to PostgreSQL. The migration-history test covers ordering
 *   and provenance; this one covers the indexes.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { migrationFiles } from "./test-support/migration-checks.mjs";

/**
 * Foreign keys with no usable index, as measured by replaying the whole chain on
 * a scratch database (PGlite, `pg_constraint` + `pg_index` with a leading-column
 * prefix match) on 2026-12-10. An entry lists the referencing columns in
 * constraint order; the list is ordered by table, then columns.
 */
const UNINDEXED_FOREIGN_KEYS = [
  "mena_meta_auto_reply_jobs inbox_item_id",
  "mena_oauth_states workspace_id",
  "mena_order_items product_id, workspace_id",
  "mena_post_activity_events post_id",
  "mena_post_metric_snapshots publication_id, workspace_id",
  "mena_product_change_proposals product_id, workspace_id",
  "mena_product_extraction_sources message_id",
  "mena_product_extraction_suggestions product_id",
  "mena_product_publication_jobs post_id",
  "mena_push_receipts notification_id",
  "mena_webhook_idempotency workspace_id",
  "mena_whatsapp_content_associations left_message_id",
  "mena_whatsapp_content_associations right_message_id",
  "mena_whatsapp_group_selections owner_id, workspace_id",
  "mena_whatsapp_link_candidates candidate_message_id",
  "mena_whatsapp_link_candidates source_message_id",
  "mena_whatsapp_message_media group_id, instance_name, workspace_id",
  "mena_whatsapp_messages group_id, instance_name, workspace_id",
  "mena_whatsapp_order_intakes product_id, workspace_id",
];

/**
 * The indexes `20261209223347_performance_and_fk_indexes` exists for. Each is
 * named here so that the migration cannot go missing again without a failure
 * that says why it matters.
 */
const INDEXES_FROM_THE_OUT_OF_BAND_MIGRATION = [
  {
    index: "mena_whatsapp_bundle_member_overrides_message_fk_idx",
    table: "mena_whatsapp_bundle_member_overrides",
    column: "message_id",
  },
  {
    index: "mena_whatsapp_image_fingerprints_media_fk_idx",
    table: "mena_whatsapp_image_fingerprints",
    column: "media_id",
  },
  {
    index: "mena_whatsapp_product_extraction_job_message_fk_idx",
    table: "mena_whatsapp_product_extraction_jobs",
    column: "message_id",
  },
];

test("the recorded gaps are well formed and do not repeat", () => {
  for (const entry of UNINDEXED_FOREIGN_KEYS) {
    assert.match(
      entry,
      /^mena_[a-z0-9_]+ [a-z0-9_]+(, [a-z0-9_]+)*$/,
      `entry should read "table column[, column]": ${entry}`,
    );
  }
  assert.equal(
    new Set(UNINDEXED_FOREIGN_KEYS).size,
    UNINDEXED_FOREIGN_KEYS.length,
    "a foreign key is listed twice",
  );
  // A list is only a gate if it is ordered, so a new entry shows up as a diff
  // next to the ones it belongs with instead of being appended by habit.
  assert.deepEqual(UNINDEXED_FOREIGN_KEYS, [...UNINDEXED_FOREIGN_KEYS].sort());
});

test("each out-of-band index is declared in the migration named after it", () => {
  const files = migrationFiles();
  const migration = files.find(
    ({ name }) => name === "20261209223347_performance_and_fk_indexes.sql",
  );
  assert.ok(
    migration,
    "20261209223347_performance_and_fk_indexes.sql is missing from " +
      "supabase/migrations. The live project counts that version as applied, " +
      "so deleting the file recreates the drift it was written to close.",
  );

  for (const {
    index,
    table,
    column,
  } of INDEXES_FROM_THE_OUT_OF_BAND_MIGRATION) {
    assert.match(
      migration.sql,
      new RegExp(
        `CREATE INDEX IF NOT EXISTS ${index}\\s+ON public\\.${table} USING btree \\(${column}\\)`,
      ),
      `${migration.name} no longer creates ${index} on ${table} (${column}). ` +
        "The live database has it, so removing it from the file makes the " +
        "repository describe a database that does not exist.",
    );
  }
});

test("a later migration does not quietly re-create them", () => {
  const duplicates = migrationFiles()
    .filter(({ name }) => !name.startsWith("20261209223347"))
    .flatMap(({ name, sql }) =>
      INDEXES_FROM_THE_OUT_OF_BAND_MIGRATION.filter(({ index }) =>
        sql.includes(`CREATE INDEX IF NOT EXISTS ${index}`),
      ).map(({ index }) => `${name} creates ${index}`),
    );

  assert.deepEqual(
    duplicates,
    [],
    "the same index is created by two migrations. One of them should go, so a " +
      "future reader can still tell which change introduced it.",
  );
});
