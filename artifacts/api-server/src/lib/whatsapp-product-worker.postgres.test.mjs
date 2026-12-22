// Real Drizzle queries and PostgreSQL transactions in an isolated schema. The
// fixture derives columns from the production Drizzle schema but deliberately
// does not reproduce every production constraint/migration. AI is stubbed.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mock, test } from "node:test";
import pg from "pg";
import {
  pgConnectionOptions,
  pgTestOptions,
} from "./test-support/pg-test-harness.mjs";
import { drizzle } from "drizzle-orm/node-postgres";
import { getTableConfig } from "drizzle-orm/pg-core";
import { build } from "esbuild";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

test(
  "two workers read a bundle once and a failed rerun preserves the previous suggestion",
  pgTestOptions({ timeout: 20000 }),
  async () => {
    const schemaName = `worker_test_${randomUUID().replaceAll("-", "")}`;
    const admin = new pg.Client(pgConnectionOptions());
    await admin.connect();
    await admin.query(`CREATE SCHEMA "${schemaName}"`);
    const pool = new pg.Pool(
      pgConnectionOptions({
        application_name: schemaName,
        options: `-c search_path=${schemaName}`,
      }),
    );
    const tableNames = [
      "menaWhatsAppBundleMemberOverrides",
      "menaWhatsAppGroupSelections",
      "menaWhatsAppGroups",
      "menaWhatsAppMessageMedia",
      "menaWhatsAppMessages",
      "menaWhatsAppContentAssociations",
      "menaWhatsAppSenders",
      "menaProductExtractionEvents",
      "menaProductMatchCandidates",
      "menaProductSuppliers",
      "menaProductSupplierGroupMemberships",
      "menaProductSupplierOffers",
      "productExtractionSources",
      "productExtractionSuggestions",
      "products",
      "whatsappProductExtractionJobs",
      "workspaces",
    ];
    const mocks = [];
    const temp = await mkdtemp(
      path.join(
        path.dirname(fileURLToPath(import.meta.url)),
        ".worker-pg-test-",
      ),
    );
    let releaseModel = () => {};
    try {
      // The repo's schema imports omit extensions; bundle them for Node's test runner.
      const bundle = await build({
        entryPoints: [path.resolve("lib/db/src/schema/index.ts")],
        bundle: true,
        packages: "external",
        platform: "node",
        format: "esm",
        write: false,
        logLevel: "silent",
      });
      const schemaFile = path.join(temp, "schema.mjs");
      await writeFile(schemaFile, bundle.outputFiles[0].contents);
      const schema = await import(pathToFileURL(schemaFile).href);
      for (const key of tableNames) {
        const config = getTableConfig(schema[key]);
        const columns = config.columns.map((column) => {
          const defaults = ["created_at", "updated_at", "next_run_at"].includes(
            column.name,
          )
            ? " DEFAULT now()"
            : column.name === "request_generation"
              ? " DEFAULT 0"
              : "";
          return `"${column.name}" ${column.getSQLType()}${defaults}`;
        });
        await pool.query(
          `CREATE TABLE "${config.name}" (${columns.join(", ")})`,
        );
      }
      await pool.query(`CREATE UNIQUE INDEX job_id_key ON mena_whatsapp_product_extraction_jobs (id);
      CREATE UNIQUE INDEX job_message_key ON mena_whatsapp_product_extraction_jobs (workspace_id, message_id);
      INSERT INTO mena_whatsapp_messages (id, owner_id, workspace_id, instance_name, group_id, group_jid, remote_message_id, message_status, text_body, media_available, media_download_status, message_timestamp, created_at)
        VALUES ('name', 'owner', 'ws', 'instance', 'g', 'g@wa', 'r1', 'received', 'Watch', false, 'not_required', now(), now()),
               ('price', 'owner', 'ws', 'instance', 'g', 'g@wa', 'r2', 'received', 'Price 100 SAR', false, 'not_required', now(), now());
      INSERT INTO mena_whatsapp_content_associations (id, owner_id, workspace_id, instance_name, group_id, left_message_id, right_message_id, decision, content_bundle_id, decided_by, created_at)
        VALUES ('edge', 'owner', 'ws', 'instance', 'g', 'name', 'price', 'accepted', 'bundle', 'owner', now());
      INSERT INTO mena_whatsapp_product_extraction_jobs (id, owner_id, workspace_id, message_id, status, stage, attempts, request_generation, claim_token, ruleset_version, idempotency_key, next_run_at, created_at, updated_at)
        VALUES ('ja', 'owner', 'ws', 'name', 'processing', 'received', 1, 0, 'ta', 'v1', 'ia', now(), now(), now()),
               ('jb', 'owner', 'ws', 'price', 'processing', 'received', 1, 0, 'tb', 'v1', 'ib', now(), now(), now());
    `);
      const orm = drizzle(pool);
      mocks.push(
        mock.module("@workspace/db", {
          namedExports: { ...schema, db: orm, pool },
        }),
      );
      // Source resolution must use the approval transaction, including its own
      // uncommitted source and media rows; selected IDs are filtered before cap.
      const { resolveWhatsAppSourceMediaIds } =
        await import("./product-source-media.ts");
      await assert.rejects(
        orm.transaction(async (transaction) => {
          const { sql } = await import("drizzle-orm");
          await transaction.execute(
            sql`INSERT INTO mena_whatsapp_messages (id, workspace_id, instance_name, group_id, group_jid, message_timestamp, created_at) VALUES ('preview-msg', 'ws', 'inst', 'g', 'g@g.us', now(), now()), ('other-msg', 'other', 'inst', 'g', 'g@g.us', now(), now())`,
          );
          await transaction.execute(
            sql`INSERT INTO mena_product_extraction_sources (workspace_id, suggestion_id, message_id) VALUES ('ws', 'preview-suggestion', 'preview-msg'), ('other', 'preview-suggestion', 'other-msg')`,
          );
          await transaction.execute(
            sql`INSERT INTO mena_whatsapp_message_media (id, workspace_id, instance_name, group_id, group_jid, message_id, media_index, download_status, created_at) SELECT 'media-' || n, 'ws', 'inst', 'g', 'g@g.us', 'preview-msg', n, 'stored', now() FROM generate_series(0, 24) n`,
          );
          await transaction.execute(
            sql`INSERT INTO mena_whatsapp_message_media (id, workspace_id, instance_name, group_id, group_jid, message_id, media_index, download_status, created_at) VALUES ('foreign', 'other', 'inst', 'g', 'g@g.us', 'other-msg', 0, 'stored', now()), ('pending', 'ws', 'inst', 'g', 'g@g.us', 'preview-msg', 30, 'pending', now())`,
          );
          const args = {
            workspaceId: "ws",
            suggestionId: "preview-suggestion",
            transaction,
          };
          assert.equal((await resolveWhatsAppSourceMediaIds(args)).length, 20);
          assert.deepEqual(
            await resolveWhatsAppSourceMediaIds({
              ...args,
              candidateMediaIds: ["media-24", "foreign", "pending"],
            }),
            ["media-24"],
          );
          assert.deepEqual(
            await resolveWhatsAppSourceMediaIds({
              ...args,
              candidateMediaIds: [],
            }),
            [],
          );
          throw new Error("rollback-source-test");
        }),
        /rollback-source-test/,
      );
      const extraction = await import("./product-extraction.ts");
      const { emptyProductFacts } = await import("./product-facts.ts");
      let entered;
      const started = new Promise((resolve) => {
        entered = resolve;
      });
      const gate = new Promise((resolve) => {
        releaseModel = resolve;
      });
      let waitForModel = () => gate;
      let calls = 0;
      let failModel = false;
      mocks.push(
        mock.module("./product-extraction.ts", {
          namedExports: {
            ...extraction,
            extractWhatsAppProductCandidates: async (_workspace, sources) => {
              calls++;
              if (failModel) throw new Error("SIMULATED_AI_FAILURE");
              entered();
              await waitForModel();
              return {
                model: "test",
                promptVersion: "test",
                rawResponse: "{}",
                nonProductMessageIds: [],
                candidates: [
                  {
                    classification: "product",
                    sourceMessageIds: sources.map((item) => item.id),
                    data: {
                      name: "Watch",
                      description: "Watch",
                      price: "100",
                      currency: "SAR",
                      availability: "in_stock",
                      sku: null,
                      aliases: [],
                      priceStatus: "confirmed",
                      rawPriceText: "100 SAR",
                    },
                    evidence: { name: "Watch", price: "100", currency: "SAR" },
                    facts: emptyProductFacts(),
                    confidence: { name: 0.95, price: 0.9, currency: 0.9 },
                    complete: true,
                  },
                ],
              };
            },
          },
        }),
      );
      mocks.push(
        mock.module("./product-intake-service.ts", {
          namedExports: { recordExtractionEvent: async () => {} },
        }),
      );
      mocks.push(
        mock.module("./product-vision-extraction.ts", {
          namedExports: {
            MAX_VISION_SOURCE_BYTES: 12 * 1024 * 1024,
            visionProductExtractionEnabled: () => false,
            visionMediaStorageLocator: () => null,
            extractProductCandidatesFromImages: async () => null,
            prepareVisionImage: async () => null,
            readStoredVisionMedia: async () => null,
            readStoredVisionMediaEntry: async () => null,
            selectVisionMedia: () => [],
            selectVisionMediaEntries: () => [],
            VISION_READ_FAILED_EVENT: "EXTRACTION_VISION_READ_FAILED",
            totalVisionReadFailure: (input) =>
              input.stored > 0 && input.used === 0 && input.readFailures > 0
                ? {
                    kind: "UNKNOWN",
                    reason: String(input.firstReadFailureReason ?? "").slice(
                      0,
                      160,
                    ),
                  }
                : null,
          },
        }),
      );
      mocks.push(
        mock.module("./logger.ts", {
          namedExports: {
            logger: { info() {}, warn() {}, error() {}, debug() {} },
          },
        }),
      );
      const {
        processProductExtractionJob,
        queueUnprocessedWhatsAppProductMessages,
        requeueWhatsAppProductBundle,
        relinkCompletedExtractionMedia,
      } = await import("./whatsapp-product-extraction.ts");
      const { reopenWhatsAppProductExtractionGroup } =
        await import("./whatsapp-product-group-reopen.ts");
      // A late-media sweep cannot undo a reviewed empty or partial selection,
      // including legacy approvals without any selection metadata.
      await pool.query(`
      INSERT INTO mena_products (id, workspace_id, media_urls) VALUES
        ('reviewed-empty','ws','[]'), ('reviewed-partial','ws','["chosen"]');
      INSERT INTO mena_product_extraction_suggestions (id, workspace_id, status, product_id, extracted_data) VALUES
        ('reviewed-a','ws','draft_created','reviewed-empty','{}'),
        ('reviewed-b','ws','draft_created','reviewed-partial','{"createdProductIds":["reviewed-partial","other-size"]}');
      INSERT INTO mena_product_extraction_sources (workspace_id, suggestion_id, message_id) VALUES
        ('ws','reviewed-a','name'), ('ws','reviewed-b','name');
      INSERT INTO mena_whatsapp_message_media (id, workspace_id, message_id, group_id, group_jid, download_status, media_index, created_at)
        VALUES ('late-photo','ws','name','g','g@g.us','stored',0,now());
    `);
      assert.equal(await relinkCompletedExtractionMedia(), 0);
      assert.deepEqual(
        (
          await pool.query("SELECT media_urls FROM mena_products ORDER BY id")
        ).rows.map((row) => row.media_urls),
        [[], ["chosen"]],
      );
      await pool.query(`DELETE FROM mena_product_extraction_sources WHERE suggestion_id IN ('reviewed-a','reviewed-b');
      DELETE FROM mena_product_extraction_suggestions WHERE id IN ('reviewed-a','reviewed-b');
      DELETE FROM mena_products WHERE id IN ('reviewed-empty','reviewed-partial');
      DELETE FROM mena_whatsapp_message_media WHERE id='late-photo';`);
      const getJob = async (id) =>
        (
          await orm
            .select()
            .from(schema.whatsappProductExtractionJobs)
            .where(
              (await import("drizzle-orm")).eq(
                schema.whatsappProductExtractionJobs.id,
                id,
              ),
            )
        )[0];
      const first = processProductExtractionJob(await getJob("ja"));
      await Promise.race([
        started,
        first.then(() => {
          throw new Error("first worker exited before AI");
        }),
      ]);
      await processProductExtractionJob(await getJob("jb"));
      assert.equal((await getJob("jb")).status, "pending");
      assert.equal(calls, 1);
      releaseModel();
      await first;
      let suggestions = await pool.query(
        "SELECT id, status, extracted_data, product_id FROM mena_product_extraction_suggestions",
      );
      assert.equal(suggestions.rowCount, 1);
      assert.equal(suggestions.rows[0].status, "review");
      assert.equal(suggestions.rows[0].product_id, null);
      assert.deepEqual(
        [...suggestions.rows[0].extracted_data.analyzed_message_ids].sort(),
        ["name", "price"],
      );
      assert.equal(
        (await pool.query("SELECT count(*)::int AS n FROM mena_products"))
          .rows[0].n,
        0,
      );
      await pool.query(
        "UPDATE mena_whatsapp_product_extraction_jobs SET status = 'processing', claim_token = 'tb2' WHERE id = 'jb'",
      );
      await processProductExtractionJob(await getJob("jb"));
      assert.equal(calls, 1);
      assert.equal((await getJob("jb")).reasonCode, "SKIPPED_ALREADY_COVERED");
      const reopened = await reopenWhatsAppProductExtractionGroup({
        workspaceId: "ws",
        messageIds: ["name", "price"],
        reason: "manual_reprocess",
      });
      assert.equal(reopened.reopened, 2);
      await pool.query(
        "UPDATE mena_whatsapp_product_extraction_jobs SET status = 'processing', claim_token = 'retry' WHERE id = 'ja'",
      );
      failModel = true;
      await assert.rejects(
        processProductExtractionJob(await getJob("ja")),
        /SIMULATED_AI_FAILURE/,
      );
      suggestions = await pool.query(
        "SELECT id, status, product_id FROM mena_product_extraction_suggestions",
      );
      assert.equal(suggestions.rowCount, 1);
      assert.equal(
        suggestions.rows[0].status,
        "review",
        "previous suggestion survives a failed model call",
      );
      assert.equal(suggestions.rows[0].product_id, null);
      // Simulate the queue's failure transition, then change the requested
      // generation while the next model call is running. The stale answer must
      // not supersede the old review, and the new request must remain queued.
      await pool.query(
        "UPDATE mena_whatsapp_product_extraction_jobs SET status = 'failed', claim_token = NULL WHERE id = 'ja'",
      );
      await reopenWhatsAppProductExtractionGroup({
        workspaceId: "ws",
        messageIds: ["name", "price"],
        reason: "manual_reprocess",
      });
      await pool.query(
        "UPDATE mena_whatsapp_product_extraction_jobs SET status = 'processing', claim_token = 'old-claim' WHERE id = 'ja'",
      );
      failModel = false;
      let enteredAgain;
      const startedAgain = new Promise((resolve) => {
        enteredAgain = resolve;
      });
      const gateAgain = new Promise((resolve) => {
        releaseModel = resolve;
      });
      entered = enteredAgain;
      waitForModel = () => gateAgain;
      const staleRun = processProductExtractionJob(await getJob("ja"));
      await Promise.race([
        startedAgain,
        staleRun.then(() => {
          throw new Error("rerun exited before AI");
        }),
      ]);
      const bumped = await reopenWhatsAppProductExtractionGroup({
        workspaceId: "ws",
        messageIds: ["name", "price"],
        reason: "manual_reprocess",
      });
      assert.equal(bumped.deferred, 1);
      releaseModel();
      await staleRun;
      assert.equal((await getJob("ja")).status, "pending");
      assert.equal(
        (
          await pool.query(
            "SELECT count(*)::int AS n FROM mena_product_extraction_suggestions WHERE status = 'review'",
          )
        ).rows[0].n,
        1,
      );
      assert.equal(
        (
          await pool.query(
            "SELECT count(*)::int AS n FROM mena_product_extraction_suggestions",
          )
        ).rows[0].n,
        1,
      );
      await pool.query(
        "UPDATE mena_whatsapp_product_extraction_jobs SET status = 'processing', claim_token = 'new-claim' WHERE id = 'ja'",
      );
      waitForModel = async () => {};
      await processProductExtractionJob(await getJob("ja"));
      const versions = await pool.query(
        "SELECT status, product_id FROM mena_product_extraction_suggestions ORDER BY version",
      );
      assert.deepEqual(versions.rows, [
        { status: "superseded", product_id: null },
        { status: "review", product_id: null },
      ]);
      assert.equal(
        (await pool.query("SELECT count(*)::int AS n FROM mena_products"))
          .rows[0].n,
        0,
      );
      // A persistence error after the supersede UPDATE must roll back both steps.
      await reopenWhatsAppProductExtractionGroup({
        workspaceId: "ws",
        messageIds: ["name", "price"],
        reason: "manual_reprocess",
      });
      await pool.query(`CREATE FUNCTION reject_suggestion_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'simulated persistence failure'; END $$;
      CREATE TRIGGER reject_suggestion BEFORE INSERT ON mena_product_extraction_suggestions FOR EACH ROW EXECUTE FUNCTION reject_suggestion_insert();
      UPDATE mena_whatsapp_product_extraction_jobs SET status = 'processing', claim_token = 'persist-fail' WHERE id = 'ja';`);
      await assert.rejects(
        processProductExtractionJob(await getJob("ja")),
        (error) =>
          /simulated persistence failure/.test(
            error.cause?.message ?? error.message,
          ),
      );
      const afterFailure = await pool.query(
        "SELECT status, product_id FROM mena_product_extraction_suggestions ORDER BY version",
      );
      assert.deepEqual(
        afterFailure.rows,
        versions.rows,
        "failed transaction must retain the previous review and its history",
      );

      // A request from the text member must reset a failed photo on another
      // member; scheduling and both media updates must commit or roll back together.
      await pool.query(`
      DROP TRIGGER reject_suggestion ON mena_product_extraction_suggestions;
      UPDATE mena_whatsapp_product_extraction_jobs SET status = 'complete', claim_token = NULL;
      INSERT INTO mena_whatsapp_groups (id, workspace_id, instance_name) VALUES ('g', 'ws', 'instance');
      INSERT INTO mena_whatsapp_group_selections (id, workspace_id, instance_name, group_id, selected, product_auto_extract) VALUES ('sel', 'ws', 'instance', 'g', true, false);
      UPDATE mena_whatsapp_messages SET media_available = true, media_download_status = 'failed', source_media_payload = '[{}]'::jsonb WHERE id = 'price';
      INSERT INTO mena_whatsapp_message_media (id, workspace_id, instance_name, group_id, message_id, download_status, download_attempts) VALUES ('photo', 'ws', 'instance', 'g', 'price', 'failed', 5);
      CREATE FUNCTION reject_media_reset() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'simulated media reset failure'; END $$;
      CREATE TRIGGER reject_media BEFORE UPDATE ON mena_whatsapp_message_media FOR EACH ROW EXECUTE FUNCTION reject_media_reset();
    `);
      await assert.rejects(
        queueUnprocessedWhatsAppProductMessages("ws", "name"),
        (error) =>
          /simulated media reset failure/.test(
            error.cause?.message ?? error.message,
          ),
      );
      assert.equal((await getJob("ja")).status, "complete");
      assert.equal((await getJob("jb")).status, "complete");
      assert.equal(
        (
          await pool.query(
            "SELECT media_download_status FROM mena_whatsapp_messages WHERE id = 'price'",
          )
        ).rows[0].media_download_status,
        "failed",
      );
      await pool.query(
        "DROP TRIGGER reject_media ON mena_whatsapp_message_media",
      );
      assert.equal(
        await queueUnprocessedWhatsAppProductMessages("ws", "name"),
        2,
      );
      assert.equal((await getJob("ja")).status, "pending");
      assert.equal(
        (
          await pool.query(
            "SELECT media_download_status FROM mena_whatsapp_messages WHERE id = 'price'",
          )
        ).rows[0].media_download_status,
        "pending",
      );
      assert.deepEqual(
        (
          await pool.query(
            "SELECT download_status, download_attempts FROM mena_whatsapp_message_media WHERE id = 'photo'",
          )
        ).rows[0],
        { download_status: "pending", download_attempts: 0 },
      );
      // A duplicate press while the group is queued must not reset media again.
      await pool.query(
        "UPDATE mena_whatsapp_messages SET media_download_status = 'failed' WHERE id = 'price'",
      );
      assert.equal(
        await queueUnprocessedWhatsAppProductMessages("ws", "name"),
        0,
      );
      assert.equal(
        (
          await pool.query(
            "SELECT media_download_status FROM mena_whatsapp_messages WHERE id = 'price'",
          )
        ).rows[0].media_download_status,
        "failed",
      );
      await pool.query(`UPDATE mena_whatsapp_messages SET media_download_status = 'pending' WHERE id = 'price';
      UPDATE mena_whatsapp_product_extraction_jobs SET status = 'processing', stage = 'received', claim_token = 'wait-media' WHERE id = 'ja'`);
      const callsBeforeWait = calls;
      await processProductExtractionJob(await getJob("ja"));
      assert.equal((await getJob("ja")).status, "waiting_media");
      assert.equal(calls, callsBeforeWait);
      assert.equal(
        (
          await pool.query(
            "SELECT count(*)::int AS n FROM mena_product_extraction_suggestions WHERE status = 'review'",
          )
        ).rows[0].n,
        1,
      );
      await pool.query(`UPDATE mena_whatsapp_messages SET media_download_status = 'stored' WHERE id = 'price';
      UPDATE mena_whatsapp_message_media SET download_status = 'stored' WHERE id = 'photo';
      UPDATE mena_whatsapp_product_extraction_jobs SET status = 'processing', stage = 'received', claim_token = 'media-ready' WHERE id = 'ja'`);
      await processProductExtractionJob(await getJob("ja"));
      assert.equal(calls, callsBeforeWait + 1);
      assert.equal((await getJob("ja")).status, "complete");
      assert.equal(
        (
          await pool.query(
            "SELECT count(*)::int AS n FROM mena_product_extraction_suggestions WHERE status = 'review'",
          )
        ).rows[0].n,
        1,
      );

      // The worker reads history while an approval/dismissal holds a row lock.
      // After waiting it must re-read, not supersede the merchant's new decision.
      for (const decision of ["approve", "dismiss"]) {
        const previous = (
          await pool.query(
            "SELECT id FROM mena_product_extraction_suggestions WHERE status IN ('review', 'possible_duplicate') ORDER BY version DESC LIMIT 1",
          )
        ).rows[0];
        assert.ok(previous, `missing suggestion for ${decision} race`);
        await pool.query(
          "UPDATE mena_whatsapp_product_extraction_jobs SET status='processing', stage='received', claim_token=$1, ruleset_version=$2, idempotency_key=$3 WHERE id='ja'",
          [
            `race-${decision}`,
            decision === "approve" ? "v900" : "v901",
            `race-${decision}`,
          ],
        );
        let modelEntered;
        const modelStarted = new Promise((resolve) => {
          modelEntered = resolve;
        });
        let releaseRace;
        const raceGate = new Promise((resolve) => {
          releaseRace = resolve;
        });
        entered = modelEntered;
        waitForModel = () => raceGate;
        const worker = processProductExtractionJob(await getJob("ja"));
        await Promise.race([
          modelStarted,
          worker.then(() => {
            throw Error("worker did not reach model");
          }),
        ]);
        const merchant = await pool.connect();
        try {
          await merchant.query("BEGIN");
          if (decision === "approve") {
            await merchant.query(
              "INSERT INTO mena_products (id, workspace_id, name, normalized_name, aliases) VALUES ('approved-product', 'ws', 'Watch', 'watch', '[]'::jsonb)",
            );
            await merchant.query(
              "UPDATE mena_product_extraction_suggestions SET status='draft_created', product_id='approved-product' WHERE id=$1",
              [previous.id],
            );
          } else {
            await merchant.query(
              "UPDATE mena_product_extraction_suggestions SET status='dismissed' WHERE id=$1",
              [previous.id],
            );
          }
          releaseRace();
          let blocked = false;
          for (let i = 0; i < 100; i++) {
            const activity = await admin.query(
              "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name=$1 AND wait_event_type='Lock' AND query LIKE '%mena_product_extraction_suggestions%' AND query LIKE '%for update%') AS waiting",
              [schemaName],
            );
            if (activity.rows[0].waiting) {
              blocked = true;
              break;
            }
            await new Promise((resolve) => {
              setTimeout(resolve, 20);
            });
          }
          assert.ok(blocked, `worker did not wait for ${decision} row lock`);
          await merchant.query("COMMIT");
          await worker;
        } finally {
          releaseRace();
          await merchant.query("ROLLBACK").catch(() => {});
          merchant.release();
        }
        const preserved = (
          await pool.query(
            "SELECT status, product_id FROM mena_product_extraction_suggestions WHERE id=$1",
            [previous.id],
          )
        ).rows[0];
        assert.deepEqual(
          preserved,
          decision === "approve"
            ? { status: "draft_created", product_id: "approved-product" }
            : { status: "dismissed", product_id: null },
        );
        const newest = (
          await pool.query(
            "SELECT status, product_id FROM mena_product_extraction_suggestions ORDER BY version DESC LIMIT 1",
          )
        ).rows[0];
        assert.deepEqual(newest, {
          status: "possible_duplicate",
          product_id: null,
        });
        assert.equal(
          (await pool.query("SELECT count(*)::int AS n FROM mena_products"))
            .rows[0].n,
          1,
        );
      }

      // A non-carrier album member replies to an external message. Either human
      // decision must wake the carrier's existing request; only acceptance joins
      // the external message. No AI call occurs while the reply is unresolved.
      const { decideWhatsAppContentAssociation } =
        await import("./whatsapp-content-associations.ts");
      for (const decision of ["accepted", "rejected", "manual"]) {
        const prefix = `reply-${decision}`,
          groupId = `group-${decision}`;
        await pool.query(
          "INSERT INTO mena_whatsapp_groups (id,workspace_id,instance_name) VALUES ($1,'ws','instance')",
          [groupId],
        );
        await pool.query(
          "INSERT INTO mena_whatsapp_group_selections (id,workspace_id,instance_name,group_id,selected,product_auto_extract) VALUES ($1,'ws','instance',$2,true,false)",
          [`${prefix}-sel`, groupId],
        );
        await pool.query(
          `INSERT INTO mena_whatsapp_messages
        (id,owner_id,workspace_id,instance_name,group_id,group_jid,remote_message_id,sender_id,message_status,text_body,media_available,media_download_status,message_timestamp,created_at,media_group_id,media_group_source,reply_to_remote_id)
        VALUES ($1,'owner','ws','instance',$4,'g@wa',$5,'seller','received','Watch',false,'not_required',now()-interval '22 seconds',now()-interval '22 seconds',NULL,NULL,NULL),
          ($2,'owner','ws','instance',$4,'g@wa',$6,'seller','received','Price 100 SAR',false,'not_required',now()-interval '21 seconds',now()-interval '21 seconds','album','protocol_association',NULL),
          ($3,'owner','ws','instance',$4,'g@wa',$7,'seller','received','Black',false,'not_required',now()-interval '20 seconds',now()-interval '20 seconds','album','protocol_association',$5)`,
          [
            `${prefix}-name`,
            `${prefix}-carrier`,
            `${prefix}-reply`,
            groupId,
            `${prefix}-rn`,
            `${prefix}-rc`,
            `${prefix}-rr`,
          ],
        );
        const carrierJob = `${prefix}-job`;
        await pool.query(
          `INSERT INTO mena_whatsapp_product_extraction_jobs
        (id,owner_id,workspace_id,message_id,status,stage,attempts,request_generation,claim_token,ruleset_version,idempotency_key,next_run_at,created_at,updated_at)
        VALUES ($1,'owner','ws',$2,'processing','received',1,0,'reply-claim','v1',$1,now(),now()-interval '1 minute',now())`,
          [carrierJob, `${prefix}-carrier`],
        );
        const before = calls;
        if (decision === "manual") {
          await pool.query(
            "UPDATE mena_whatsapp_group_selections SET link_automation='manual' WHERE group_id=$1",
            [groupId],
          );
          await processProductExtractionJob(await getJob(carrierJob));
          assert.notEqual(
            (await getJob(carrierJob)).status,
            "waiting_association",
          );
          assert.equal(calls, before + 1);
          continue;
        }
        await processProductExtractionJob(await getJob(carrierJob));
        assert.equal((await getJob(carrierJob)).status, "waiting_association");
        assert.equal(calls, before);
        await decideWhatsAppContentAssociation({
          workspaceId: "ws",
          decidedBy: "owner",
          firstMessageId: `${prefix}-name`,
          secondMessageId: `${prefix}-reply`,
          decision,
        });
        assert.equal(
          (await getJob(carrierJob)).status,
          "pending",
          `carrier not woken after ${decision}`,
        );
        await pool.query(
          "UPDATE mena_whatsapp_product_extraction_jobs SET status='processing',stage='received',claim_token='reply-retry' WHERE id=$1",
          [carrierJob],
        );
        entered = () => {};
        waitForModel = async () => {};
        await processProductExtractionJob(await getJob(carrierJob));
        assert.equal(calls, before + 1);
        const [created] = (
          await pool.query(
            "SELECT extracted_data FROM mena_product_extraction_suggestions WHERE workspace_id='ws' AND extracted_data->'analyzed_message_ids' ? $1 ORDER BY version DESC LIMIT 1",
            [`${prefix}-carrier`],
          )
        ).rows;
        assert.deepEqual(
          [...created.extracted_data.analyzed_message_ids].sort(),
          (decision === "accepted"
            ? [`${prefix}-name`, `${prefix}-carrier`, `${prefix}-reply`]
            : [`${prefix}-carrier`, `${prefix}-reply`]
          ).sort(),
        );
      }

      // A link committed after a sibling already reached the model must bump
      // that sibling's generation, so the old-group answer cannot be persisted.
      await pool.query(`INSERT INTO mena_whatsapp_groups (id,workspace_id,instance_name) VALUES ('race-group','ws','instance');
      INSERT INTO mena_whatsapp_group_selections (id,workspace_id,instance_name,group_id,selected,product_auto_extract) VALUES ('race-sel','ws','instance','race-group',true,false);
      INSERT INTO mena_whatsapp_messages (id,owner_id,workspace_id,instance_name,group_id,group_jid,remote_message_id,sender_id,message_status,text_body,media_available,media_download_status,message_timestamp,created_at,media_group_id,media_group_source)
      VALUES ('race-name','owner','ws','instance','race-group','race@wa','race-rn','seller','received','Watch',false,'not_required',now()-interval '1 minute',now()-interval '1 minute',NULL,NULL),
        ('race-carrier','owner','ws','instance','race-group','race@wa','race-rc','seller','received','Price 100 SAR',false,'not_required',now()-interval '1 minute',now()-interval '1 minute','race-album','protocol_association'),
        ('race-reply','owner','ws','instance','race-group','race@wa','race-rr','seller','received','Black',false,'not_required',now()-interval '1 minute',now()-interval '1 minute','race-album','protocol_association');
      INSERT INTO mena_whatsapp_product_extraction_jobs (id,owner_id,workspace_id,message_id,status,stage,attempts,request_generation,claim_token,ruleset_version,idempotency_key,next_run_at,created_at,updated_at)
      VALUES ('race-carrier-job','owner','ws','race-carrier','processing','received',1,0,'race-claim','v1','race-idempotency',now(),now()-interval '1 minute',now());`);
      let modelEntered;
      const modelStarted = new Promise((resolve) => {
        modelEntered = resolve;
      });
      let releaseOld;
      const oldGate = new Promise((resolve) => {
        releaseOld = resolve;
      });
      entered = modelEntered;
      waitForModel = () => oldGate;
      const running = processProductExtractionJob(
        await getJob("race-carrier-job"),
      );
      await Promise.race([
        modelStarted,
        running.then(() => {
          throw Error("race worker did not reach model");
        }),
      ]);
      try {
        await decideWhatsAppContentAssociation({
          workspaceId: "ws",
          decidedBy: "owner",
          firstMessageId: "race-name",
          secondMessageId: "race-reply",
          decision: "accepted",
        });
        assert.equal((await getJob("race-carrier-job")).requestGeneration, 1);
      } finally {
        releaseOld();
      }
      await running;
      assert.equal((await getJob("race-carrier-job")).status, "pending");
      assert.equal(
        (
          await pool.query(
            "SELECT count(*)::int AS n FROM mena_product_extraction_suggestions WHERE extracted_data->'analyzed_message_ids' ? 'race-carrier'",
          )
        ).rows[0].n,
        0,
      );
      await pool.query(
        "UPDATE mena_whatsapp_product_extraction_jobs SET status='processing',stage='received',claim_token='race-fresh' WHERE id='race-carrier-job'",
      );
      entered = () => {};
      waitForModel = async () => {};
      await processProductExtractionJob(await getJob("race-carrier-job"));
      const raceSuggestion = (
        await pool.query(
          "SELECT extracted_data FROM mena_product_extraction_suggestions WHERE extracted_data->'analyzed_message_ids' ? 'race-carrier'",
        )
      ).rows[0];
      assert.deepEqual(
        [...raceSuggestion.extracted_data.analyzed_message_ids].sort(),
        ["race-name", "race-carrier", "race-reply"].sort(),
      );

      // A late or replaced media row invalidates the stored snapshot on the next
      // queued request, even when the job's idempotency key was reused.
      await pool.query(`INSERT INTO mena_whatsapp_message_media
      (id, workspace_id, message_id, media_index, media_type, mime_type, download_status, sha256, size_bytes, storage_provider, storage_key, storage_path, created_at, updated_at)
      VALUES ('race-photo','ws','race-carrier',0,'image','image/jpeg','stored','sha-a',100,'local','key','/path',now(),now());
      UPDATE mena_whatsapp_product_extraction_jobs SET status='processing', stage='received', claim_token='race-media', idempotency_key='race-idempotency' WHERE id='race-carrier-job';`);
      const beforeMedia = calls;
      await processProductExtractionJob(await getJob("race-carrier-job"));
      assert.equal(calls, beforeMedia + 1);
      const afterMedia = (
        await pool.query(
          "SELECT extracted_data FROM mena_product_extraction_suggestions WHERE extracted_data->'analyzed_message_ids' ? 'race-carrier' ORDER BY version DESC LIMIT 1",
        )
      ).rows[0];
      assert.notEqual(
        afterMedia.extracted_data.analyzed_media_fingerprint,
        raceSuggestion.extracted_data.analyzed_media_fingerprint,
      );

      // A completed download only wakes the media gate, not a separate unresolved
      // association/history gate, for both the downloading message and siblings.
      await pool.query(`UPDATE mena_whatsapp_product_extraction_jobs SET status='waiting_association', last_error='WHATSAPP_BUNDLE_HISTORY_CONFLICT' WHERE id='ja';
      UPDATE mena_whatsapp_product_extraction_jobs SET status='waiting_media', last_error='WHATSAPP_MEDIA_PENDING' WHERE id='jb'`);
      await requeueWhatsAppProductBundle("ws", "name");
      assert.equal((await getJob("ja")).status, "waiting_association");
      assert.equal(
        (await getJob("ja")).lastError,
        "WHATSAPP_BUNDLE_HISTORY_CONFLICT",
      );
      assert.equal((await getJob("jb")).status, "pending");
      await pool.query(`UPDATE mena_whatsapp_product_extraction_jobs SET status='waiting_media', last_error='WHATSAPP_MEDIA_PENDING' WHERE id='ja';
      UPDATE mena_whatsapp_product_extraction_jobs SET status='waiting_association', last_error='WHATSAPP_CONTENT_ASSOCIATION_REQUIRES_REVIEW' WHERE id='jb'`);
      await requeueWhatsAppProductBundle("ws", "name");
      assert.equal((await getJob("ja")).status, "pending");
      assert.equal((await getJob("jb")).status, "waiting_association");
      assert.equal(
        (await getJob("jb")).lastError,
        "WHATSAPP_CONTENT_ASSOCIATION_REQUIRES_REVIEW",
      );
    } finally {
      releaseModel();
      for (const item of mocks.reverse()) item.restore();
      await pool.end();
      await rm(temp, { recursive: true, force: true });
      await admin.query(`DROP SCHEMA "${schemaName}" CASCADE`);
      await admin.end();
    }
  },
);
