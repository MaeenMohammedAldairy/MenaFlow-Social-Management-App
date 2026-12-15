import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mock, test } from "node:test";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { getTableConfig } from "drizzle-orm/pg-core";
import {
  pgConnectionOptions,
  pgTestOptions,
} from "./test-support/pg-test-harness.mjs";

test(
  "concurrent publication requests serialize by workspace and preserve idempotency",
  pgTestOptions({ timeout: 30000 }),
  async (t) => {
    const name = `publication_enqueue_${randomUUID().replaceAll("-", "")}`;
    const admin = new pg.Client(pgConnectionOptions());
    await admin.connect();
    await admin.query(`CREATE SCHEMA "${name}"`);
    const pool = new pg.Pool(
      pgConnectionOptions({ options: `-c search_path=${name}`, max: 8 }),
    );
    t.after(async () => {
      await pool.end();
      await admin.query(`DROP SCHEMA "${name}" CASCADE`);
      await admin.end();
    });
    const schema = await import("@workspace/db/schema");
    const table = getTableConfig(schema.productPublicationJobs);
    await pool.query(
      `CREATE TABLE "${table.name}" (${table.columns.map((c) => `"${c.name}" ${c.getSQLType()}`).join(", ")})`,
    );
    await pool.query(
      `CREATE TABLE mena_posts (id text, workspace_id text, publish_results jsonb)`,
    );
    const dbMock = mock.module("@workspace/db", {
      namedExports: { ...schema, db: drizzle(pool) },
    });
    t.after(() => dbMock.restore());
    const {
      enqueueProductPublications,
      retryProductPublications,
      recoverLegacyQuotaPublications,
    } = await import("./product-publication-enqueue.ts");
    const base = {
      workspaceId: "ws",
      ownerId: "owner",
      createdBy: "owner",
      now: new Date(),
      matrix: [{ productId: "p1", channel: "facebook", accountId: "page" }],
    };
    const [a, b] = await Promise.all([
      enqueueProductPublications({ ...base, requestKey: "request-one" }),
      enqueueProductPublications({ ...base, requestKey: "request-two" }),
    ]);
    assert.deepEqual([a.kind, b.kind].sort(), ["in_flight", "jobs"]);
    assert.equal(
      (
        await pool.query(
          "SELECT count(*)::int AS n FROM mena_product_publication_jobs",
        )
      ).rows[0].n,
      1,
    );
    const existingKey = a.kind === "jobs" ? "request-one" : "request-two";
    const [c, d] = await Promise.all([
      enqueueProductPublications({ ...base, requestKey: existingKey }),
      enqueueProductPublications({ ...base, requestKey: existingKey }),
    ]);
    assert.equal(c.kind, "jobs");
    assert.equal(d.kind, "jobs");
    assert.equal(c.jobs[0].id, d.jobs[0].id);
    const otherWorkspace = await enqueueProductPublications({
      ...base,
      workspaceId: "ws-other",
      requestKey: "request-other",
    });
    assert.equal(otherWorkspace.kind, "jobs");

    await pool.query(
      `INSERT INTO mena_product_publication_jobs (id, workspace_id, request_key, product_id, channel, account_id, status, last_error) VALUES ('failed-job', 'retry-ws', 'old-request', 'p1', 'facebook', 'page', 'failed', 'META_REQUEST_FAILED')`,
    );
    const [retry, fresh] = await Promise.all([
      retryProductPublications("retry-ws", ["failed-job"], new Date()),
      enqueueProductPublications({
        ...base,
        workspaceId: "retry-ws",
        requestKey: "new-request",
      }),
    ]);
    assert.equal(
      [retry, fresh].filter((entry) => entry.kind === "jobs").length,
      1,
    );
    assert.equal(
      [retry, fresh].filter(
        (entry) => entry.kind === "conflict" || entry.kind === "in_flight",
      ).length,
      1,
    );
    assert.equal(
      (
        await pool.query(
          "SELECT count(*)::int AS n FROM mena_product_publication_jobs WHERE workspace_id = 'retry-ws' AND status IN ('queued', 'processing')",
        )
      ).rows[0].n,
      1,
    );
    await pool.query(
      `INSERT INTO mena_product_publication_jobs (id, workspace_id, request_key, product_id, channel, account_id, status, last_error) VALUES ('uncertain-job', 'retry-ws', 'uncertain-request', 'other', 'facebook', 'page', 'action_required', 'PUBLISH_RESULT_UNCERTAIN')`,
    );
    const uncertain = await retryProductPublications(
      "retry-ws",
      ["uncertain-job"],
      new Date(),
    );
    assert.deepEqual(uncertain, { kind: "none", uncertain: true });

    // Older jobs may store a provider-specific reason rather than the canonical
    // marker. The durable post result, not its prose, decides whether retry is safe.
    await pool.query(
      `INSERT INTO mena_posts VALUES ('unknown-post', 'unknown-ws', '{"facebook":{"status":"unknown","reason":"META_GRAPH_NETWORK_FAILED"}}')`,
    );
    await pool.query(
      `INSERT INTO mena_product_publication_jobs (id, workspace_id, request_key, product_id, channel, account_id, status, last_error, post_id) VALUES ('old-unknown', 'unknown-ws', 'old-request', 'p1', 'facebook', 'page', 'action_required', 'META_GRAPH_NETWORK_FAILED', 'unknown-post')`,
    );
    assert.deepEqual(
      await retryProductPublications("unknown-ws", ["old-unknown"], new Date()),
      { kind: "none", uncertain: true },
    );
    assert.equal(
      (
        await enqueueProductPublications({
          ...base,
          workspaceId: "unknown-ws",
          requestKey: "new-request",
        })
      ).kind,
      "uncertain",
    );
    await pool.query(
      `UPDATE mena_posts SET publish_results = '{"facebook":{"status":"failed"}}' WHERE id = 'unknown-post'`,
    );
    assert.equal(
      (
        await enqueueProductPublications({
          ...base,
          workspaceId: "unknown-ws",
          requestKey: "new-request",
        })
      ).kind,
      "jobs",
    );

    await pool.query(`INSERT INTO mena_product_publication_jobs (id, workspace_id, request_key, product_id, channel, account_id, status, last_error) VALUES
    ('old1', 'legacy-ws', 'old1', 'p1', 'facebook', 'page', 'failed', 'SUBSCRIPTION_LIMIT_REACHED:posts'),
    ('old2', 'legacy-ws', 'old2', 'p1', 'facebook', 'page', 'failed', 'SUBSCRIPTION_LIMIT_REACHED:posts'),
    ('old3', 'legacy-ws', 'old3', 'p2', 'facebook', 'page', 'failed', 'SUBSCRIPTION_LIMIT_REACHED:posts')`);
    await Promise.all([
      recoverLegacyQuotaPublications("legacy-ws", new Date()),
      enqueueProductPublications({
        ...base,
        workspaceId: "legacy-ws",
        requestKey: "new-legacy",
      }),
    ]);
    const legacy = (
      await pool.query(
        `SELECT id, status, last_error FROM mena_product_publication_jobs WHERE workspace_id = 'legacy-ws' ORDER BY id`,
      )
    ).rows;
    assert.equal(
      legacy.filter((job) => job.status === "queued" && job.id !== "old3")
        .length,
      1,
    );
    assert.ok(
      legacy.some(
        (job) => job.last_error === "PRODUCT_PUBLICATION_DUPLICATE_IN_FLIGHT",
      ),
    );
    assert.equal(legacy.find((job) => job.id === "old3").status, "queued");
    const duplicate = legacy.find(
      (job) => job.last_error === "PRODUCT_PUBLICATION_DUPLICATE_IN_FLIGHT",
    );
    const forbidden = await retryProductPublications(
      "legacy-ws",
      [duplicate.id],
      new Date(),
    );
    assert.equal(forbidden.kind, "none");
  },
);
