// Optional: local Unix-socket PostgreSQL only; never point this at production.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mock, test } from "node:test";
import pg from "pg";
import {
  pgConnectionOptions,
  pgTestOptions,
} from "./test-support/pg-test-harness.mjs";
import { drizzle } from "drizzle-orm/node-postgres";
import {
  pgTable,
  text,
  boolean,
  integer,
  timestamp,
} from "drizzle-orm/pg-core";

test(
  "concurrent selection saves serialize and a legacy save preserves the committed setting",
  pgTestOptions({ timeout: 15000 }),
  async () => {
    const schema = `selection_test_${randomUUID().replaceAll("-", "")}`;
    const admin = new pg.Client(pgConnectionOptions());
    await admin.connect();
    await admin.query(`CREATE SCHEMA "${schema}"`);
    const pool = new pg.Pool(
      pgConnectionOptions({
        application_name: schema,
        options: `-c search_path=${schema}`,
      }),
    );
    const selections = pgTable("mena_whatsapp_group_selections", {
      id: text("id"),
      ownerId: text("owner_id"),
      workspaceId: text("workspace_id"),
      instanceName: text("instance_name"),
      groupId: text("group_id"),
      groupJid: text("group_jid"),
      groupName: text("group_name"),
      selected: boolean("selected"),
      productAutoExtract: boolean("product_auto_extract"),
      canPublish: boolean("can_publish"),
      participantRole: text("participant_role"),
      announcementOnly: boolean("announcement_only"),
      participantCount: integer("participant_count"),
      verifiedAt: timestamp("verified_at", { withTimezone: true }),
      updatedAt: timestamp("updated_at", { withTimezone: true }),
    });
    const mockDb = mock.module("@workspace/db", {
      namedExports: {
        db: drizzle(pool),
        menaWhatsAppGroupSelections: selections,
      },
    });
    const lock = await pool.connect();
    try {
      await pool.query(`CREATE TABLE mena_whatsapp_group_selections (
      id text PRIMARY KEY, owner_id text, workspace_id text, instance_name text, group_id text, group_jid text,
      group_name text, selected boolean, product_auto_extract boolean, can_publish boolean, participant_role text,
      announcement_only boolean, participant_count integer, verified_at timestamptz, updated_at timestamptz
    )`);
      const { saveWhatsAppGroupSelections } =
        await import("./whatsapp-group-selection-save.ts");
      const input = {
        workspaceId: "ws",
        instanceName: "instance",
        ownerId: "owner",
        groups: [{ groupId: "g", groupJid: "g@wa", name: "Group" }],
        verifiedAt: new Date(),
      };
      await saveWhatsAppGroupSelections({ ...input, autoJids: [] });
      await saveWhatsAppGroupSelections({
        ...input,
        workspaceId: "other",
        autoJids: ["g@wa"],
      });
      await lock.query("BEGIN");
      await lock.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        ["whatsapp-group-selections:ws:instance"],
      );
      const enabled = saveWhatsAppGroupSelections({
        ...input,
        autoJids: ["g@wa"],
      });
      async function waitForBlocked(count) {
        for (let i = 0; i < 100; i++) {
          const result = await admin.query(
            "SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name = $1 AND wait_event_type = 'Lock' AND query LIKE '%pg_advisory_xact_lock%'",
            [schema],
          );
          if (result.rows[0].n >= count) return;
          await new Promise((resolve) => {
            setTimeout(resolve, 20);
          });
        }
        assert.fail(`expected ${count} blocked save(s)`);
      }
      await waitForBlocked(1);
      const legacy = saveWhatsAppGroupSelections(input);
      await waitForBlocked(2);
      await lock.query("COMMIT");
      assert.equal((await enabled).get("g@wa"), true);
      assert.equal((await legacy).get("g@wa"), true);
      const stored = await pool.query(
        "SELECT workspace_id, product_auto_extract FROM mena_whatsapp_group_selections ORDER BY workspace_id",
      );
      assert.deepEqual(stored.rows, [
        { workspace_id: "other", product_auto_extract: true },
        { workspace_id: "ws", product_auto_extract: true },
      ]);
      const extended = await saveWhatsAppGroupSelections({
        ...input,
        groups: [
          ...input.groups,
          { groupId: "new", groupJid: "new@wa", name: "New" },
        ],
      });
      assert.equal(extended.get("g@wa"), true);
      // Manual first (see whatsapp-group-selection-defaults.ts): a group first
      // appearing in a list-free save takes the documented default rather than
      // turning automatic extraction on for a group nobody turned it on for.
      // `g@wa` keeps the `true` it already had, because omitting the list means
      // «retain existing settings» — only a brand-new group reads the default.
      assert.equal(extended.get("new@wa"), false);
      await pool.query(
        "ALTER TABLE mena_whatsapp_group_selections ADD CONSTRAINT fail_insert CHECK (group_jid <> 'bad@wa')",
      );
      await assert.rejects(
        saveWhatsAppGroupSelections({
          ...input,
          groups: [{ groupId: "bad", groupJid: "bad@wa", name: "bad" }],
        }),
      );
      assert.equal(
        (
          await pool.query(
            "SELECT count(*)::int AS n FROM mena_whatsapp_group_selections WHERE workspace_id = 'ws' ",
          )
        ).rows[0].n,
        2,
        "failed replacement rolls back deletion",
      );
    } finally {
      await lock.query("ROLLBACK").catch(() => {});
      lock.release();
      mockDb.restore();
      await pool.end();
      await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
      await admin.end();
    }
  },
);
