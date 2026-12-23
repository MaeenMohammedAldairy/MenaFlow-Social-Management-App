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
    const provider = t.mock.fn(async () => ({ content: "test" }));
    t.mock.module("./ai-provider.ts", {
      namedExports: {
        callAiProvider: provider,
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
    const { callMeteredAiProvider, SubscriptionAiQuotaError } =
      await import("./metered-ai-provider.ts");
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

    await t.test(
      "async rejection after renewal refunds only the original workspace and period",
      async () => {
        const before = await getSubscriptionOverview("other");
        await assert.rejects(
          callMeteredAiProvider(
            "other",
            {},
            async () => {
              await pool.query(`UPDATE mena_workspace_subscriptions
            SET status='active', plan_id='growth', current_period_start=now()-interval '1 hour',
                current_period_end=now()+interval '30 days'
            WHERE workspace_id='other'`);
              // An independent successful call already exists in the new period.
              await callMeteredAiProvider("other", {}, undefined, {
                purpose: "auto_reply",
              });
              throw new Error("REJECTED_AFTER_RENEWAL");
            },
            { purpose: "auto_reply" },
          ),
          /REJECTED_AFTER_RENEWAL/,
        );
        const after = await getSubscriptionOverview("other");
        assert.notEqual(after.periodKey, before.periodKey);
        assert.equal(after.usage.aiGenerations, 1);
        assert.equal(after.usage.aiBreakdown.autoReply, 1);
        const { rows } = await pool.query(
          `SELECT ai_generations, ai_auto_reply FROM mena_workspace_subscription_usage
        WHERE workspace_id='other' AND period_key=$1`,
          [before.periodKey],
        );
        assert.equal(rows[0].ai_generations, before.usage.aiGenerations);
        assert.equal(rows[0].ai_auto_reply, before.usage.aiBreakdown.autoReply);
        assert.equal(
          (await getSubscriptionOverview("ws")).usage.aiGenerations,
          500,
        );
      },
    );

    await t.test(
      "only the winner of the last unit reaches the provider",
      async () => {
        await pool.query(
          `UPDATE mena_workspace_subscription_usage SET ai_generations=499 WHERE workspace_id='ws' AND period_key=$1`,
          [periodKey],
        );
        provider.mock.resetCalls();
        const results = await Promise.allSettled(
          ["content", "auto_reply", "product_extraction"].map((purpose) =>
            callMeteredAiProvider("ws", {}, undefined, { purpose }),
          ),
        );
        assert.equal(provider.mock.callCount(), 1);
        assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
        for (const result of results) {
          if (result.status === "rejected")
            assert.ok(result.reason instanceof SubscriptionAiQuotaError);
        }
        assert.equal(
          (await getSubscriptionOverview("ws")).usage.aiGenerations,
          500,
        );
      },
    );
    await t.test(
      "invalid follow-up evidence refunds the last auto-reply unit",
      async () => {
        const { attemptAutoReplyFollowUpUnderstanding } =
          await import("./meta-auto-reply.ts");
        await pool.query(
          `UPDATE mena_workspace_subscription_usage SET ai_generations=499 WHERE workspace_id='ws' AND period_key=$1`,
          [periodKey],
        );
        const before = (await getSubscriptionOverview("ws")).usage;
        provider.mock.resetCalls();
        provider.mock.mockImplementation(async () => ({ content: "{}" }));
        const analysis = await attemptAutoReplyFollowUpUnderstanding({
          workspaceId: "ws",
          turns: [
            { role: "customer", text: "دفاية فليم" },
            { role: "business", text: "نعم" },
            { role: "customer", text: "طيب كم سعره؟" },
          ],
        });
        assert.equal(analysis, null);
        assert.equal(provider.mock.callCount(), 1);
        const after = (await getSubscriptionOverview("ws")).usage;
        assert.equal(after.aiGenerations, 499);
        assert.equal(after.aiBreakdown.autoReply, before.aiBreakdown.autoReply);
      },
    );
    await t.test(
      "a refused draft leaves the last unit for correction; a withheld correction is refunded",
      async () => {
        const { generateWhatsAppAutoReplyDecision } =
          await import("./whatsapp-auto-reply.ts");
        const { generateMetaAutoReplyDecision } =
          await import("./meta-auto-reply.ts");
        const settings = {
          language: "ar",
          tone: "friendly_professional",
          instructions: "",
        };
        const product = {
          name: "دفاية فليم",
          sku: "HEATER-17",
          price: "6500",
          currency: "YER",
          availability: "in_stock",
          availableQuantity: 3,
          verifiedAt: "2026-11-01T00:00:00.000Z",
        };
        const ask = "كم سعر الدفاية؟";
        for (const generate of [
          () =>
            generateWhatsAppAutoReplyDecision("ws", ask, settings, [], product),
          () =>
            generateMetaAutoReplyDecision({
              workspaceId: "ws",
              context: [{ role: "customer", text: ask }],
              post: null,
              contactInfo: "",
              pageBusinessInfo: null,
              customerRequestedImages: false,
              productImagesWillBeSent: false,
              isFirstCustomerMessage: true,
              platform: "facebook",
              kind: "message",
              settings,
              matchingProduct: product,
            }),
        ]) {
          await pool.query(
            `UPDATE mena_workspace_subscription_usage SET ai_generations=499 WHERE workspace_id='ws' AND period_key=$1`,
            [periodKey],
          );
          const before = (await getSubscriptionOverview("ws")).usage.aiBreakdown
            .autoReply;
          for (const valid of [false, true]) {
            const answers = [
              "السعر 5200 ريال.",
              valid ? "السعر 6500 ريال." : "السعر 7000 ريال.",
            ];
            provider.mock.mockImplementation(async () => ({
              content: answers.shift(),
            }));
            const decision = await generate();
            assert.equal(answers.length, 0);
            assert.equal(decision.decision, valid ? "corrected" : "withheld");
            const { usage } = await getSubscriptionOverview("ws");
            assert.equal(usage.aiGenerations, valid ? 500 : 499);
            assert.equal(usage.aiBreakdown.autoReply, before + Number(valid));
          }
        }
      },
    );
  },
);
