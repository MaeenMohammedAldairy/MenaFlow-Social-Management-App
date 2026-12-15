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
  "simultaneous Meta and WhatsApp allocations cannot exceed the plan's channel limit",
  pgTestOptions({ timeout: 30000 }),
  async (t) => {
    const name = `channel_alloc_${randomUUID().replaceAll("-", "")}`;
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
    for (const table of [
      schema.workspaceSubscriptions,
      schema.menaMetaConnections,
      schema.menaWhatsAppConnections,
    ]) {
      const config = getTableConfig(table);
      await pool.query(
        `CREATE TABLE "${config.name}" (${config.columns.map((c) => `"${c.name}" ${c.getSQLType()}`).join(", ")})`,
      );
    }
    await pool.query(
      "INSERT INTO mena_workspace_subscriptions (id, workspace_id, plan_id, status) VALUES ('s', 'ws', 'free', 'active')",
    );
    const dbMock = mock.module("@workspace/db", {
      namedExports: { ...schema, db: drizzle(pool) },
    });
    const storeMock = mock.module("./entitlement-store.ts", {
      namedExports: { ensureSubscription: async () => {} },
    });
    // The real free plan is unlimited (plan-catalog.ts), so the limit these
    // assertions were written for is supplied by a catalogue mock: the channel
    // mechanism itself is what this test exercises, and it is identical for any
    // plan capped at two channels.
    const catalog = await import("./plan-catalog.ts");
    const cappedFree = {
      ...catalog.freePlan,
      limits: { postsCreated: 10, aiGenerations: 10, channels: 2 },
    };
    const catalogMock = mock.module("./plan-catalog.ts", {
      namedExports: {
        ...catalog,
        subscriptionPlans: catalog.subscriptionPlans.map((plan) =>
          plan.id === "free" ? cappedFree : plan,
        ),
        freePlan: cappedFree,
        planOrFree: (planId) =>
          catalog.isPlanId(planId) && planId !== "free"
            ? catalog.subscriptionPlans.find((plan) => plan.id === planId)
            : cappedFree,
      },
    });
    t.after(() => {
      dbMock.restore();
      storeMock.restore();
      catalogMock.restore();
    });
    const { allocateChannel } = await import("./channel-allocation.ts");
    const [meta, whatsapp] = await Promise.all([
      allocateChannel(
        "ws",
        { kind: "meta", includesInstagram: true },
        async (tx) => {
          await tx.insert(schema.menaMetaConnections).values({
            ownerId: "owner",
            workspaceId: "ws",
            pageId: "page",
            pageName: "Page",
            encryptedPageAccessToken: "token",
            instagramUserId: "ig",
          });
        },
      ),
      allocateChannel("ws", { kind: "whatsapp" }, async (tx) => {
        await tx.insert(schema.menaWhatsAppConnections).values({
          ownerId: "owner",
          workspaceId: "ws",
          instanceName: "instance",
        });
      }),
    ]);
    assert.equal([meta, whatsapp].filter((entry) => entry.allowed).length, 1);
    const result = await pool.query(
      "SELECT (SELECT count(*) FROM mena_meta_connections) AS meta, (SELECT count(*) FROM mena_whatsapp_connections) AS whatsapp",
    );
    assert.equal(
      Number(result.rows[0].meta) + Number(result.rows[0].whatsapp),
      1,
    );

    await pool.query(
      "INSERT INTO mena_workspace_subscriptions (id, workspace_id, plan_id, status) VALUES ('s2', 'ws2', 'free', 'active'), ('s3', 'ws3', 'free', 'active')",
    );
    await assert.rejects(
      allocateChannel("ws2", { kind: "whatsapp" }, async (tx) => {
        await tx.insert(schema.menaWhatsAppConnections).values({
          ownerId: "owner",
          workspaceId: "ws2",
          instanceName: "rollback",
        });
        throw new Error("save failed");
      }),
      /save failed/,
    );
    assert.equal(
      (
        await pool.query(
          "SELECT count(*)::int AS n FROM mena_whatsapp_connections WHERE workspace_id = 'ws2'",
        )
      ).rows[0].n,
      0,
    );
    const retry = await allocateChannel(
      "ws2",
      { kind: "whatsapp" },
      async (tx) => {
        await tx
          .insert(schema.menaWhatsAppConnections)
          .values({ ownerId: "owner", workspaceId: "ws2", instanceName: "ok" });
      },
    );
    assert.equal(retry.allowed, true);

    await pool.query(
      "INSERT INTO mena_meta_connections (owner_id, workspace_id, page_id, instagram_user_id) VALUES ('owner', 'ws3', 'page3', 'ig3')",
    );
    await pool.query(
      "INSERT INTO mena_whatsapp_connections (owner_id, workspace_id, instance_name) VALUES ('owner', 'ws3', 'instance3')",
    );
    assert.equal(
      (
        await allocateChannel(
          "ws3",
          { kind: "whatsapp" },
          async () => "reconnected",
        )
      ).allowed,
      true,
    );
    assert.equal(
      (
        await allocateChannel(
          "ws3",
          { kind: "meta", includesInstagram: true },
          async () => {},
        )
      ).allowed,
      false,
    );
  },
);
