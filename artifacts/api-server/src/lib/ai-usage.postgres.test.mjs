import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mock, test } from "node:test";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import {
  applyMigrationsToSchema,
  ensureVanillaPgShims,
  pgConnectionOptions,
  pgTestOptions,
} from "./test-support/pg-test-harness.mjs";

test(
  "meter charges only the requested feature, preserves old usage and enforces both ceilings under contention",
  pgTestOptions({ timeout: 30000 }),
  async (t) => {
    const schema = `ai_usage_${randomUUID().replaceAll("-", "")}`;
    const admin = new pg.Client(pgConnectionOptions());
    await admin.connect();
    const pool = new pg.Pool(
      pgConnectionOptions({ options: `-c search_path=${schema}` }),
    );
    t.after(async () => {
      await pool.end();
      await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await admin.end();
    });
    await ensureVanillaPgShims(admin);
    await applyMigrationsToSchema(admin, schema);
    const tables = await import("@workspace/db/schema");
    const alerts = [];
    t.mock.module("@workspace/db", {
      namedExports: { ...tables, db: drizzle(pool) },
    });
    t.mock.module("./push-notifications.ts", {
      namedExports: {
        notifyQuotaExhausted: async (event) => alerts.push(event),
        notifySubscriptionWarning: async () => {},
      },
    });
    t.mock.module("./ai-provider.ts", {
      namedExports: {
        callAiProvider: async () => ({ content: "test" }),
        // metered-ai-provider re-exports the read-only snapshot; the mock
        // must provide it or module linking fails before any meter runs.
        aiProviderCooldownSnapshot: () => ({
          openai: {
            coolingDown: false,
            remainingMs: 0,
            lastReason: null,
            failureStreak: 0,
          },
          gemini: {
            coolingDown: false,
            remainingMs: 0,
            lastReason: null,
            failureStreak: 0,
          },
        }),
      },
    });
    const previous = process.env.AI_VISION_GROUPING_MAX_QUOTA_SHARE;
    process.env.AI_VISION_GROUPING_MAX_QUOTA_SHARE = "0.2";
    t.after(() => {
      if (previous === undefined)
        delete process.env.AI_VISION_GROUPING_MAX_QUOTA_SHARE;
      else process.env.AI_VISION_GROUPING_MAX_QUOTA_SHARE = previous;
    });
    const {
      consumeSubscriptionUsage,
      getSubscriptionOverview,
      releaseSubscriptionUsage,
    } = await import("./subscriptions.ts");
    const { callMeteredAiProvider } = await import("./metered-ai-provider.ts");
    const { readVisionGroupingQuotaState } =
      await import("./whatsapp-vision-quota-pause.ts");
    await pool.query(`INSERT INTO mena_workspaces (id,name,created_by) VALUES ('ws','Example','owner'),('other','Other','owner');
    INSERT INTO mena_workspace_subscriptions (id,workspace_id,plan_id,status,trial_ends_at,vision_quota_paused_until)
    VALUES ('sub','ws','growth','trialing',now()+interval '1 day',now()+interval '1 hour')`);
    const { periodKey } = await getSubscriptionOverview("ws");
    await pool.query(
      `INSERT INTO mena_workspace_subscription_usage(workspace_id,period_key,ai_generations) VALUES ('ws',$1,137),('ws','old',22)`,
      [periodKey],
    );
    assert.deepEqual(await readVisionGroupingQuotaState("ws", 0.2), {
      pausedUntil: null,
      headroom: { used: 0, shareLimit: 100 },
    });
    for (const purpose of [
      "auto_reply",
      "product_extraction",
      "content",
      "vision_grouping",
    ]) {
      await callMeteredAiProvider("ws", {}, undefined, { purpose });
      await assert.rejects(
        callMeteredAiProvider(
          "ws",
          {},
          () => {
            throw new Error("invalid");
          },
          { purpose },
        ),
        /invalid/,
      );
    }
    const overview = await getSubscriptionOverview("ws");
    assert.equal(overview.usage.aiGenerations, 141);
    assert.deepEqual(overview.usage.aiBreakdown, {
      visionGrouping: 1,
      visionLimit: 100,
      unclassified: 137,
      autoReply: 1,
      productExtraction: 1,
      content: 1,
      remaining: 359,
    });
    await releaseSubscriptionUsage(
      "ws",
      "aiGenerations",
      "old",
      "vision_grouping",
    );
    assert.equal(
      (
        await pool.query(
          `SELECT ai_generations FROM mena_workspace_subscription_usage WHERE period_key='old'`,
        )
      ).rows[0].ai_generations,
      22,
    );
    await pool.query(
      `UPDATE mena_workspace_subscription_usage SET ai_generations=239, ai_vision_grouping=99 WHERE workspace_id='ws' AND period_key=$1`,
      [periodKey],
    );
    const reserve = (purpose) =>
      consumeSubscriptionUsage("ws", "aiGenerations", { purpose });
    const race = await Promise.all(
      Array.from({ length: 8 }, () => reserve("vision_grouping")),
    );
    assert.equal(race.filter((r) => r.allowed).length, 1);
    assert.ok(
      race
        .filter((r) => !r.allowed)
        .every((r) => r.used === 100 && r.limit === 100),
    );
    assert.equal(alerts.length, 0);
    assert.equal((await reserve("auto_reply")).allowed, true);
    assert.equal(
      (
        await consumeSubscriptionUsage("other", "aiGenerations", {
          purpose: "vision_grouping",
        })
      ).allowed,
      true,
    );
    await pool.query(
      `UPDATE mena_workspace_subscription_usage SET ai_generations=499, ai_vision_grouping=95 WHERE workspace_id='ws' AND period_key=$1`,
      [periodKey],
    );
    const last = await Promise.all(
      ["content", "product_extraction", "vision_grouping", "auto_reply"].map(
        reserve,
      ),
    );
    assert.equal(last.filter((r) => r.allowed).length, 1);
    assert.equal(
      (await getSubscriptionOverview("ws")).usage.aiGenerations,
      500,
    );
    assert.equal(
      (await readVisionGroupingQuotaState("ws", 0.2)).headroom.shareLimit,
      500,
    );
    assert.ok(alerts.length > 0);
  },
);
