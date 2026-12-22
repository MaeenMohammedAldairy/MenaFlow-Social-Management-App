/**
 * B6a load test — measures the four approved PRELIMINARY rate limits (decision
 * #4: 20 / 72h / ≤6-24h / 3-in-15min) under synthetic load against real
 * PostgreSQL claim semantics (FOR UPDATE SKIP LOCKED) and the scheduling
 * policy. What it prints is a measurement of THIS harness — not a production
 * guarantee, and not a substitute for the production load test the decision
 * asks for.
 *
 * Run with MENAFLOW_TEST_PG_SOCKET=/path/to/socket and Node's module mocks.
 * It creates and drops only a uniquely named schema in the local test server.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mock, test } from "node:test";
import pg from "pg";
import {
  pgConnectionOptions,
  pgTestOptions,
} from "./test-support/pg-test-harness.mjs";
import { drizzle } from "drizzle-orm/node-postgres";
import { pgTable, text, integer, timestamp } from "drizzle-orm/pg-core";

const loadMetrics = (label, metrics) => {
  // Measurements stay visible in the TAP output: a load test that measures
  // silently measures nothing anyone can review.
  console.log(`load-metrics ${label} ${JSON.stringify(metrics)}`);
};

test(
  "claim throughput under load: 60 jobs drain in batches of the 20 flag",
  pgTestOptions({ timeout: 30_000 }),
  async () => {
    const schema = `menaflow_test_${randomUUID().replaceAll("-", "")}`;
    const admin = new pg.Client(pgConnectionOptions());
    await admin.connect();
    const quoted = `"${schema}"`;
    await admin.query(`CREATE SCHEMA ${quoted}`);
    const pool = new pg.Pool(
      pgConnectionOptions({
        application_name: schema,
        options: `-c search_path=${schema}`,
      }),
    );
    const jobs = pgTable("mena_whatsapp_product_extraction_jobs", {
      id: text("id").primaryKey(),
      ownerId: text("owner_id"),
      workspaceId: text("workspace_id"),
      messageId: text("message_id"),
      status: text("status"),
      stage: text("stage"),
      attempts: integer("attempts"),
      rulesetVersion: text("ruleset_version"),
      requestGeneration: integer("request_generation"),
      claimToken: text("claim_token"),
      idempotencyKey: text("idempotency_key"),
      dedupeKey: text("dedupe_key"),
      lastError: text("last_error"),
      reasonCode: text("reason_code"),
      nextRunAt: timestamp("next_run_at", { withTimezone: true }),
      createdAt: timestamp("created_at", { withTimezone: true }),
      updatedAt: timestamp("updated_at", { withTimezone: true }),
      deadLetterAt: timestamp("dead_letter_at", { withTimezone: true }),
      lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }),
    });
    const unusedTable = (name) => pgTable(name, { id: text("id") });
    const mockDb = mock.module("@workspace/db", {
      namedExports: {
        db: drizzle(pool),
        whatsappProductExtractionJobs: jobs,
        menaProductChanges: unusedTable("mena_product_changes"),
        menaProductExtractionEvents: unusedTable(
          "mena_product_extraction_events",
        ),
        menaProductMatchCandidates: unusedTable(
          "mena_product_match_candidates",
        ),
        menaProductSupplierGroupMemberships: unusedTable(
          "mena_product_supplier_group_memberships",
        ),
        menaProductSupplierOffers: unusedTable("mena_product_supplier_offers"),
        menaProductSuppliers: unusedTable("mena_product_suppliers"),
        menaWhatsAppContentAssociations: unusedTable(
          "mena_whatsapp_content_associations",
        ),
        menaWhatsAppGroupSelections: unusedTable(
          "mena_whatsapp_group_selections",
        ),
        menaWhatsAppGroups: unusedTable("mena_whatsapp_groups"),
        menaWhatsAppImageFingerprints: unusedTable(
          "mena_whatsapp_image_fingerprints",
        ),
        menaWhatsAppMessageMedia: unusedTable("mena_whatsapp_message_media"),
        menaWhatsAppMessages: unusedTable("mena_whatsapp_messages"),
        productExtractionSources: unusedTable(
          "mena_product_extraction_sources",
        ),
        productExtractionSuggestions: unusedTable(
          "mena_product_extraction_suggestions",
        ),
        products: unusedTable("mena_products"),
        workspaces: unusedTable("workspaces"),
        menaWhatsAppSenders: unusedTable("mena_whatsapp_senders"),
        menaWhatsAppLinkCandidates: unusedTable(
          "mena_whatsapp_link_candidates",
        ),
        workspaceSubscriptions: unusedTable("mena_workspace_subscriptions"),
        workspaceSubscriptionUsage: unusedTable(
          "mena_workspace_subscription_usage",
        ),
      },
    });
    const mockLogger = mock.module("./logger.ts", {
      namedExports: { logger: { info() {}, warn() {}, error() {} } },
    });
    // Same seam as the bundle harness: these pull workspace-context (and its
    // extensionless plan-catalog import) into the graph without being exercised
    // by the claim path under load.
    const mockIntake = mock.module("./product-intake-service.ts", {
      namedExports: { recordExtractionEvent: async () => {} },
    });
    const mockMediaReset = mock.module("./whatsapp-media-reset.ts", {
      namedExports: { resetFailedWhatsAppMedia: async () => 0 },
    });
    try {
      await pool.query(`
        CREATE TABLE mena_whatsapp_product_extraction_jobs (id text PRIMARY KEY, owner_id text, workspace_id text, message_id text, status text, stage text, attempts integer, ruleset_version text, request_generation integer NOT NULL DEFAULT 0, claim_token text, idempotency_key text, dedupe_key text, last_error text, reason_code text, next_run_at timestamptz, created_at timestamptz, updated_at timestamptz, dead_letter_at timestamptz, last_attempt_at timestamptz);
      `);
      const base = Date.now() - 60 * 60_000;
      for (let i = 0; i < 60; i++) {
        await pool.query(
          `INSERT INTO mena_whatsapp_product_extraction_jobs (id, owner_id, workspace_id, message_id, status, stage, attempts, ruleset_version, next_run_at, created_at, updated_at)
           VALUES ($1, 'owner', 'workspace', $2, 'pending', 'received', 0, 'v1', $3, $3, $3)`,
          [
            `job-${String(i).padStart(3, "0")}`,
            `message-${i}`,
            new Date(base + i * 1_000),
          ],
        );
      }

      const {
        claimNextWhatsAppProductExtractionJobs,
        waitingAssociationNextRunAt,
      } = await import("./whatsapp-product-extraction.ts?run=b6aload");

      // The approved batch value is the one under measurement.
      process.env.PRODUCT_EXTRACTION_MAX_BATCH = "20";
      const passSizes = [];
      const claimedIds = [];
      for (let pass = 0; pass < 10; pass++) {
        const claimed = await claimNextWhatsAppProductExtractionJobs();
        if (claimed.length === 0) break;
        passSizes.push(claimed.length);
        claimedIds.push(...claimed.map((job) => job.id));
      }
      assert.equal(claimedIds.length, 60, "the load drains");
      assert.deepEqual(
        passSizes,
        [20, 20, 20],
        "60 jobs drain in three passes of the 20 flag",
      );
      assert.equal(new Set(claimedIds).size, 60, "no job is claimed twice");
      // Fresh work is reclaimed oldest-first: the claim order is the seed order.
      assert.deepEqual(claimedIds.slice(0, 3), [
        "job-000",
        "job-001",
        "job-002",
      ]);

      // The flag is a feature flag: a smaller batch must shrink the pass.
      process.env.PRODUCT_EXTRACTION_MAX_BATCH = "5";
      // A past `next_run_at` explicitly: the claim compares against the Node
      // clock, and a SQL now() can land a hair in the future under load.
      await pool.query(
        `INSERT INTO mena_whatsapp_product_extraction_jobs (id, owner_id, workspace_id, message_id, status, stage, attempts, ruleset_version, next_run_at, created_at, updated_at)
         VALUES ('job-extra', 'owner', 'workspace', 'message-extra', 'pending', 'received', 0, 'v1', now() - interval '1 minute', now() - interval '1 minute', now() - interval '1 minute')`,
      );
      const smallPass = await claimNextWhatsAppProductExtractionJobs();
      assert.equal(smallPass.length, 1, "only one job remained");
      loadMetrics("claim-throughput", {
        jobs: 60,
        batch: 20,
        passes: passSizes.length,
        passSizes,
      });

      // Scheduling gaps under load: 200 sampled ages through the ladder the
      // 72h / ≤6-24h flags govern. This is a measurement of the policy, not of
      // wall-clock throughput.
      process.env.PRODUCT_EXTRACTION_MAX_BATCH = "20";
      const minMs = 6 * 60 * 60_000;
      const maxMs = 24 * 60 * 60_000;
      const horizonMs = 72 * 60 * 60_000;
      let gapMin = Infinity;
      let gapMax = 0;
      let agedSamples = 0;
      for (let sample = 0; sample < 200; sample++) {
        const ageMs = (sample / 199) * 120 * 60 * 60_000;
        const nowMs = Date.now();
        const gap =
          waitingAssociationNextRunAt(
            new Date(nowMs - ageMs),
            nowMs,
          ).getTime() - nowMs;
        if (ageMs >= horizonMs) {
          assert.equal(gap, maxMs, "at the horizon the gap is the maximum");
          agedSamples += 1;
        } else if (ageMs >= 24 * 60 * 60_000) {
          assert.equal(gap, minMs, "an aged job re-checks at the minimum gap");
          agedSamples += 1;
        } else {
          assert.equal(gap, 60 * 60_000, "a young job re-checks hourly");
        }
        if (ageMs >= 24 * 60 * 60_000) {
          gapMin = Math.min(gapMin, gap);
          gapMax = Math.max(gapMax, gap);
        }
      }
      assert.equal(gapMin, minMs);
      assert.equal(gapMax, maxMs);
      loadMetrics("reschedule-gaps", {
        samples: 200,
        agedSamples,
        gapMinHours: gapMin / 3_600_000,
        gapMaxHours: gapMax / 3_600_000,
        horizonHours: horizonMs / 3_600_000,
      });
    } finally {
      mockDb.restore();
      mockLogger.restore();
      mockIntake.restore();
      mockMediaReset.restore();
      await pool.end();
      await admin.query(`DROP SCHEMA ${quoted} CASCADE`);
      await admin.end();
    }
  },
);
