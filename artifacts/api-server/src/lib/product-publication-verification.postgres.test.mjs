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
  "Facebook verification updates product job and post atomically with a workspace and version guard",
  pgTestOptions({ timeout: 30000 }),
  async (t) => {
    const schemaName = `publication_verify_${randomUUID().replaceAll("-", "")}`;
    const admin = new pg.Client(pgConnectionOptions());
    await admin.connect();
    await admin.query(`CREATE SCHEMA "${schemaName}"`);
    const pool = new pg.Pool(
      pgConnectionOptions({ options: `-c search_path=${schemaName}` }),
    );
    t.after(async () => {
      await pool.end();
      await admin.query(`DROP SCHEMA "${schemaName}" CASCADE`);
      await admin.end();
    });
    const schema = await import("@workspace/db/schema");
    for (const table of [schema.posts, schema.productPublicationJobs]) {
      const config = getTableConfig(table);
      await pool.query(
        `CREATE TABLE "${config.name}" (${config.columns.map((c) => `"${c.name}" ${c.getSQLType()}`).join(", ")})`,
      );
    }
    const dbMock = mock.module("@workspace/db", {
      namedExports: { ...schema, db: drizzle(pool) },
    });
    t.after(() => dbMock.restore());
    const { saveFacebookVerification } =
      await import("./product-publication-verification.ts");
    const date = new Date("2026-12-01T00:00:00Z");
    await pool.query(
      `INSERT INTO mena_posts (id, workspace_id, status, updated_at, publish_results) VALUES ('p', 'ws', 'failed', $1, '{"facebook":{"status":"unknown"}}')`,
      [date],
    );
    await pool.query(
      `INSERT INTO mena_product_publication_jobs (id, workspace_id, post_id, channel, status, last_error) VALUES ('j', 'ws', 'p', 'facebook', 'action_required', 'META_RESPONSE_MISSING_POST_ID'), ('other', 'other-ws', 'p', 'facebook', 'action_required', 'PUBLISH_RESULT_UNCERTAIN')`,
    );
    const input = {
      postId: "p",
      workspaceId: "ws",
      previousUpdatedAt: date,
      publishResults: { facebook: { status: "published", postId: "external" } },
      postStatus: "published",
      postError: null,
      verification: "found",
      permalink: "https://example.com/post",
    };
    assert.equal(
      await saveFacebookVerification({
        ...input,
        previousUpdatedAt: new Date("2020-01-01Z"),
      }),
      null,
    );
    const saved = await saveFacebookVerification(input);
    assert.equal(saved.status, "published");
    const jobs = (
      await pool.query(
        "SELECT id, status, last_error, permalink FROM mena_product_publication_jobs ORDER BY id",
      )
    ).rows;
    assert.deepEqual(jobs[0], {
      id: "j",
      status: "published",
      last_error: null,
      permalink: "https://example.com/post",
    });
    assert.equal(jobs[1].status, "action_required");
    assert.equal(await saveFacebookVerification(input), null);

    await pool.query(
      `INSERT INTO mena_posts (id, workspace_id, status, updated_at, publish_results) VALUES ('p2', 'ws', 'failed', $1, '{"facebook":{"status":"publishing"}}')`,
      [date],
    );
    await pool.query(
      `INSERT INTO mena_product_publication_jobs (id, workspace_id, post_id, channel, status, last_error) VALUES ('j2', 'ws', 'p2', 'facebook', 'action_required', 'PUBLISH_RESULT_UNCERTAIN')`,
    );
    await saveFacebookVerification({
      ...input,
      postId: "p2",
      postStatus: "failed",
      postError: "not found",
      publishResults: { facebook: { status: "failed" } },
      verification: "not-found",
      permalink: null,
    });
    const job = (
      await pool.query(
        "SELECT status, last_error FROM mena_product_publication_jobs WHERE id = 'j2'",
      )
    ).rows[0];
    assert.deepEqual(job, {
      status: "failed",
      last_error: "FACEBOOK_POST_NOT_FOUND_AFTER_VERIFICATION",
    });

    await pool.query(
      `INSERT INTO mena_posts (id, workspace_id, status, updated_at, publish_results) VALUES ('p3', 'ws', 'failed', $1, '{"facebook":{"status":"unknown"}}')`,
      [date],
    );
    await pool.query(
      `INSERT INTO mena_product_publication_jobs (id, workspace_id, post_id, channel, status, last_error) VALUES ('j3', 'ws', 'p3', 'facebook', 'action_required', 'PUBLISH_RESULT_UNCERTAIN')`,
    );
    await pool.query(`CREATE FUNCTION reject_job_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.id = 'j3' THEN RAISE EXCEPTION 'simulated job failure'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER reject_update BEFORE UPDATE ON mena_product_publication_jobs FOR EACH ROW EXECUTE FUNCTION reject_job_update()`);
    await assert.rejects(saveFacebookVerification({ ...input, postId: "p3" }));
    const unchanged = (
      await pool.query(
        "SELECT status, publish_results FROM mena_posts WHERE id = 'p3'",
      )
    ).rows[0];
    assert.equal(unchanged.status, "failed");
    assert.equal(unchanged.publish_results.facebook.status, "unknown");
  },
);
