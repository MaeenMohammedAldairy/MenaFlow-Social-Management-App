// The wake path was shipped without a test: the only existing test for this
// module covers save concurrency and per-group settings, and its schema does not
// even create `mena_whatsapp_messages`. That left the one behaviour a merchant
// feels — «I chose the group, why are its photos still not readable?» — asserted
// nowhere. These behaviours pin it against a real PostgreSQL.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import pg from "pg";
import {
  pgConnectionOptions,
  pgTestOptions,
} from "./test-support/pg-test-harness.mjs";

const BEHAVIOURS = [
  "a chosen group's dormant media wakes, while an unchosen group's stays dormant",
  "waking respects the 21-day upstream window instead of reviving expired photos",
  "a deleted or already-stored photo is never woken",
  "waking is scoped to the workspace and instance that saved the selection",
];

test(
  "selection save wakes the media of the group it just chose",
  pgTestOptions({ timeout: 30000 }),
  async (t) => {
    const schema = `wake_test_${randomUUID().replaceAll("-", "")}`;
    const admin = new pg.Client(pgConnectionOptions());
    await admin.connect();
    await admin.query(`CREATE SCHEMA "${schema}"`);
    const scoped = {
      ...pgConnectionOptions(),
      options: `-c search_path=${schema}`,
    };
    const pool = new pg.Pool(scoped);

    const selected = "group-chosen";
    const unselected = "group-other";
    const otherInstance = "instance-other";
    const workspace = "ws-wake";

    await pool.query(`
      CREATE TABLE mena_whatsapp_group_selections (
        id text PRIMARY KEY, owner_id text, workspace_id text, instance_name text,
        group_id text, group_jid text, group_name text, selected boolean,
        product_auto_extract boolean, can_publish boolean, participant_role text,
        announcement_only boolean, participant_count integer,
        verified_at timestamptz, updated_at timestamptz
      );
      CREATE TABLE mena_whatsapp_groups (
        id text PRIMARY KEY, workspace_id text, instance_name text,
        parent_group_id text
      );
      CREATE TABLE mena_whatsapp_messages (
        id text PRIMARY KEY, workspace_id text, instance_name text,
        group_id text, media_available boolean, media_download_status text,
        message_status text, message_timestamp timestamptz,
        text_body text, caption text, updated_at timestamptz
      );
    `);

    const insertMessage = async ({
      id,
      groupId = selected,
      instance = "instance-main",
      downloadStatus = "not_required",
      available = true,
      status = "received",
      ageDays = 1,
      ws = workspace,
    }) => {
      await pool.query(
        `INSERT INTO mena_whatsapp_messages
           (id, workspace_id, instance_name, group_id, media_available,
            media_download_status, message_status, message_timestamp, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7, now() - ($8 || ' days')::interval, now())`,
        [
          id,
          ws,
          instance,
          groupId,
          available,
          downloadStatus,
          status,
          String(ageDays),
        ],
      );
    };

    const statusOf = async (id) =>
      (
        await pool.query(
          `SELECT media_download_status FROM mena_whatsapp_messages WHERE id = $1`,
          [id],
        )
      ).rows[0]?.media_download_status;

    const step = async (name, fn) => {
      try {
        await fn();
      } catch (error) {
        error.message = `${name}: ${error.message}`;
        throw error;
      }
    };

    // The module imports `@workspace/db` at module scope, so it must be mocked
    // with explicit named exports before the import resolves. The wake path runs
    // through `transaction.execute(sql...)`, which the real drizzle client gives
    // us, so no query builder is stubbed here.
    const { drizzle } = await import("drizzle-orm/node-postgres");
    const pgCore = await import("drizzle-orm/pg-core");
    const { pgTable, text, boolean, integer, timestamp } = pgCore;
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
    const { mock } = await import("node:test");
    mock.module("@workspace/db", {
      namedExports: {
        db: drizzle(pool),
        menaWhatsAppGroupSelections: selections,
      },
    });
    const { saveWhatsAppGroupSelections } =
      await import("./whatsapp-group-selection-save.ts");

    try {
      await step(BEHAVIOURS[0], async () => {
        await insertMessage({ id: "chosen-1" });
        await insertMessage({ id: "other-1", groupId: unselected });
        assert.equal(await statusOf("chosen-1"), "not_required");

        await saveWhatsAppGroupSelections({
          workspaceId: workspace,
          instanceName: "instance-main",
          ownerId: "owner",
          groups: [
            { groupId: selected, groupJid: "chosen@g.us", name: "Chosen" },
          ],
          autoJids: [],
          verifiedAt: new Date(),
        });

        assert.equal(
          await statusOf("chosen-1"),
          "pending",
          "choosing a group must make its photos downloadable",
        );
        assert.equal(
          await statusOf("other-1"),
          "not_required",
          "an unchosen group must stay dormant — waking it would download what the merchant never asked for",
        );
      });

      await step(BEHAVIOURS[1], async () => {
        // WhatsApp expires media upstream at roughly 21 days. A photo inside
        // that window can still be fetched; one outside it cannot, so waking it
        // would only produce a failed download row.
        await insertMessage({ id: "fresh", ageDays: 20 });
        await insertMessage({ id: "expired", ageDays: 22 });

        await saveWhatsAppGroupSelections({
          workspaceId: workspace,
          instanceName: "instance-main",
          ownerId: "owner",
          groups: [
            { groupId: selected, groupJid: "chosen@g.us", name: "Chosen" },
          ],
          autoJids: [],
          verifiedAt: new Date(),
        });

        assert.equal(await statusOf("fresh"), "pending");
        assert.equal(
          await statusOf("expired"),
          "not_required",
          "a photo past the upstream window must not be revived into a doomed download",
        );
      });

      await step(BEHAVIOURS[2], async () => {
        await insertMessage({ id: "deleted-photo", status: "deleted" });
        await insertMessage({ id: "already-stored", downloadStatus: "stored" });
        await insertMessage({ id: "no-media", available: false });

        await saveWhatsAppGroupSelections({
          workspaceId: workspace,
          instanceName: "instance-main",
          ownerId: "owner",
          groups: [
            { groupId: selected, groupJid: "chosen@g.us", name: "Chosen" },
          ],
          autoJids: [],
          verifiedAt: new Date(),
        });

        assert.equal(
          await statusOf("deleted-photo"),
          "not_required",
          "a deleted message has no photo left to fetch",
        );
        assert.equal(
          await statusOf("already-stored"),
          "stored",
          "a stored photo must keep its status, not be re-queued",
        );
        assert.equal(
          await statusOf("no-media"),
          "not_required",
          "a text-only message has nothing to download",
        );
      });

      await step(BEHAVIOURS[3], async () => {
        await insertMessage({ id: "other-instance", instance: otherInstance });
        await insertMessage({ id: "other-workspace", ws: "ws-other" });

        await saveWhatsAppGroupSelections({
          workspaceId: workspace,
          instanceName: "instance-main",
          ownerId: "owner",
          groups: [
            { groupId: selected, groupJid: "chosen@g.us", name: "Chosen" },
          ],
          autoJids: [],
          verifiedAt: new Date(),
        });

        assert.equal(
          await statusOf("other-instance"),
          "not_required",
          "one connection's selection must not wake another connection's media",
        );
        assert.equal(
          await statusOf("other-workspace"),
          "not_required",
          "a selection must never reach across workspaces",
        );
      });
    } finally {
      mock.reset();
      await pool.end();
      await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
      await admin.end();
    }
  },
);
