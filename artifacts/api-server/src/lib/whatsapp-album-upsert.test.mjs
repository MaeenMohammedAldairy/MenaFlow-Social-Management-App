import assert from "node:assert/strict";
import test from "node:test";
import { pathToFileURL } from "node:url";
import {
  pgTestOptions,
  resolvePgTestTarget,
} from "./test-support/pg-test-harness.mjs";
import { sql } from "drizzle-orm";
import { integer, pgTable, PgDialect, text } from "drizzle-orm/pg-core";
import { whatsappAlbumUpsertValues } from "./whatsapp-album-upsert.ts";

const album = pgTable("whatsapp_album_upsert_test", {
  id: text("id").primaryKey(),
  mediaGroupId: text("media_group_id"),
  mediaGroupSource: text("media_group_source"),
  mediaGroupExpectedCount: integer("media_group_expected_count"),
  mediaGroupIndex: integer("media_group_index"),
});
const dialect = new PgDialect();
const incoming = (id, source, count, index) => ({
  mediaGroupId: id,
  mediaGroupSource: source,
  mediaGroupExpectedCount: count,
  mediaGroupIndex: index,
});

function upsert(values) {
  const next = whatsappAlbumUpsertValues(album, values);
  return dialect.sqlToQuery(sql`
    INSERT INTO ${album} (id, media_group_id, media_group_source, media_group_expected_count, media_group_index)
    VALUES ('row', ${values.mediaGroupId}, ${values.mediaGroupSource}, ${values.mediaGroupExpectedCount}, ${values.mediaGroupIndex})
    ON CONFLICT (id) DO UPDATE SET
      media_group_id = ${next.mediaGroupId},
      media_group_source = ${next.mediaGroupSource},
      media_group_expected_count = ${next.mediaGroupExpectedCount},
      media_group_index = ${next.mediaGroupIndex}
    RETURNING media_group_id, media_group_source, media_group_expected_count, media_group_index
  `);
}

test("album update statements compile as parameterized PostgreSQL", () => {
  const compiled = upsert(incoming("not-sql';--", null, 5, 2));
  assert.ok(!compiled.sql.includes("not-sql';--"));
  assert.ok(compiled.params.includes("not-sql';--"));
  assert.match(compiled.sql, /IS DISTINCT FROM/);
});

// Opt in with an isolated PostgreSQL database or a local PGlite module path.
// Only a connection-local temporary table is created; no application data is touched.
const target = resolvePgTestTarget();
const pglitePath = target?.pglitePath;
test(
  "PostgreSQL preserves confirmed album identity on conflicting deliveries",
  {
    skip: pgTestOptions().skip,
  },
  async () => {
    let client;
    let close;
    if (pglitePath) {
      const { PGlite } = await import(pathToFileURL(pglitePath).href);
      client = new PGlite();
      close = () => client.close();
    } else {
      const { Client } = await import("pg");
      const { pglitePath: _unused, ...serverOptions } = target;
      client = new Client(serverOptions);
      await client.connect();
      close = () => client.end();
    }
    try {
      await client.query(`CREATE TEMPORARY TABLE whatsapp_album_upsert_test (
      id text PRIMARY KEY, media_group_id text, media_group_source text,
      media_group_expected_count integer, media_group_index integer
    )`);
      const save = async (row) => {
        const query = upsert(row);
        const result = await client.query(query.sql, query.params);
        return result.rows[0];
      };
      const reset = () => client.query("TRUNCATE whatsapp_album_upsert_test");
      const expected = (id, source, count, index) => ({
        media_group_id: id,
        media_group_source: source,
        media_group_expected_count: count,
        media_group_index: index,
      });
      const confirmed = incoming("album-a", "protocol_association", 3, 1);

      await save(confirmed);
      assert.deepEqual(
        await save(incoming("album-b", null, 9, 7)),
        expected("album-a", "protocol_association", 3, 1),
      );
      assert.deepEqual(
        await save(incoming("album-b", "protocol_association", 9, 7)),
        expected("album-a", "protocol_association", 3, 1),
      );
      assert.deepEqual(
        await save(incoming("album-a", null, 4, 2)),
        expected("album-a", "protocol_association", 4, 2),
      );
      assert.deepEqual(
        await save(incoming(null, null, null, null)),
        expected("album-a", "protocol_association", 4, 2),
      );

      await reset();
      await save(incoming("legacy", null, 9, 7));
      assert.deepEqual(
        await save(incoming("album-a", "protocol_association", 3, 1)),
        expected("album-a", "protocol_association", 3, 1),
      );
      assert.deepEqual(
        await save(confirmed),
        expected("album-a", "protocol_association", 3, 1),
      );

      await reset();
      await save(incoming(null, "protocol_association", 2, 0));
      assert.deepEqual(
        await save(incoming("marker", null, 2, 0)),
        expected("marker", null, 2, 0),
      );
    } finally {
      await close();
    }
  },
);
