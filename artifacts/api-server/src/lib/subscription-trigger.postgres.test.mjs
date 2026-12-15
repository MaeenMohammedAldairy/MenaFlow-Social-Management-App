import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";
import { resolveEntitlements } from "./entitlements.ts";
import { UNLIMITED_PLAN_LIMIT } from "./plan-catalog.ts";
import {
  applyMigrationsToSchema,
  pgConnectionOptions,
  pgTestOptions,
} from "./test-support/pg-test-harness.mjs";

/**
 * End-to-end parity between `resolveEntitlements()` (TypeScript pre-checks and
 * owner usage display) and the real PostgreSQL trigger from supabase/migrations/.
 * Fails against the original split-brain where the app read `billing:YYYY-MM-DD`
 * while the trigger wrote `YYYY-MM`.
 */
test(
  "PostgreSQL post-quota trigger and resolveEntitlements agree on bucket, limit and import exemption",
  pgTestOptions({ timeout: 30_000 }),
  async () => {
    const schema = "sub_trigger_parity";
    const admin = new pg.Client(pgConnectionOptions());
    await admin.connect();
    const pool = new pg.Pool(
      pgConnectionOptions({ options: `-c search_path=${schema}` }),
    );
    try {
      await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await applyMigrationsToSchema(admin, schema);
      const now = new Date();
      const monthStart = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
      );

      const cases = [
        {
          id: "ws_free",
          planId: "free",
          status: "active",
          trialEndsAt: null,
          currentPeriodStart: null,
          currentPeriodEnd: null,
        },
        {
          id: "ws_trial",
          planId: "free",
          status: "trialing",
          trialEndsAt: new Date(now.getTime() + 3 * 86_400_000),
          currentPeriodStart: null,
          currentPeriodEnd: null,
        },
        {
          id: "ws_trial_expired",
          planId: "growth",
          status: "trialing",
          trialEndsAt: new Date(now.getTime() - 86_400_000),
          currentPeriodStart: null,
          currentPeriodEnd: null,
        },
        {
          id: "ws_starter_no_bounds",
          planId: "starter",
          status: "active",
          trialEndsAt: null,
          currentPeriodStart: null,
          currentPeriodEnd: null,
        },
        {
          id: "ws_growth_billing",
          planId: "growth",
          status: "active",
          trialEndsAt: null,
          currentPeriodStart: new Date(monthStart.getTime() - 5 * 86_400_000),
          currentPeriodEnd: new Date(now.getTime() + 25 * 86_400_000),
        },
        {
          id: "ws_starter_billing",
          planId: "starter",
          status: "active",
          trialEndsAt: null,
          currentPeriodStart: monthStart,
          currentPeriodEnd: new Date(now.getTime() + 10 * 86_400_000),
        },
        {
          id: "ws_expired_period",
          planId: "growth",
          status: "active",
          trialEndsAt: null,
          currentPeriodStart: new Date(now.getTime() - 40 * 86_400_000),
          currentPeriodEnd: new Date(now.getTime() - 10 * 86_400_000),
        },
        {
          id: "ws_past_due",
          planId: "growth",
          status: "past_due",
          trialEndsAt: null,
          currentPeriodStart: monthStart,
          currentPeriodEnd: new Date(now.getTime() + 10 * 86_400_000),
        },
      ];

      for (const state of cases) {
        await pool.query(
          "INSERT INTO mena_workspaces (id, name, created_by) VALUES ($1, $1, 'owner')",
          [state.id],
        );
        await pool.query(
          `INSERT INTO mena_workspace_subscriptions
             (id, workspace_id, plan_id, status, trial_ends_at, current_period_start, current_period_end)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            `subscription:${state.id}`,
            state.id,
            state.planId,
            state.status,
            state.trialEndsAt,
            state.currentPeriodStart,
            state.currentPeriodEnd,
          ],
        );
        const expected = resolveEntitlements(state, now);
        const limit = expected.plan.limits.postsCreated;

        // Imported Meta posts never consume monthly quota.
        await pool.query(
          "INSERT INTO mena_posts (id, owner_id, workspace_id, source_type) VALUES ($1, 'owner', $2, 'meta_import')",
          [`${state.id}-import`, state.id],
        );
        let usage = await pool.query(
          "SELECT posts_created FROM mena_workspace_subscription_usage WHERE workspace_id = $1 AND period_key = $2",
          [state.id, expected.periodKey],
        );
        assert.equal(
          usage.rows[0]?.posts_created ?? 0,
          0,
          `${state.id}: meta_import must be free`,
        );

        if (limit >= UNLIMITED_PLAN_LIMIT) {
          // An unlimited plan (the free tier) still counts into its bucket,
          // but no reachable counter refuses an insert: a few posts land, and
          // one past them lands too. Filling to the sentinel is impossible by
          // design, so the ceiling assertion becomes its absence.
          for (let i = 0; i < 3; i += 1) {
            await pool.query(
              "INSERT INTO mena_posts (id, owner_id, workspace_id) VALUES ($1, 'owner', $2)",
              [`${state.id}-p${i}`, state.id],
            );
          }
          usage = await pool.query(
            "SELECT posts_created FROM mena_workspace_subscription_usage WHERE workspace_id = $1 AND period_key = $2",
            [state.id, expected.periodKey],
          );
          assert.equal(
            usage.rows[0]?.posts_created,
            3,
            `${state.id} must count into ${expected.periodKey}`,
          );

          await pool.query(
            "INSERT INTO mena_posts (id, owner_id, workspace_id) VALUES ($1, 'owner', $2)",
            [`${state.id}-over`, state.id],
          );
          usage = await pool.query(
            "SELECT posts_created FROM mena_workspace_subscription_usage WHERE workspace_id = $1 AND period_key = $2",
            [state.id, expected.periodKey],
          );
          assert.equal(
            usage.rows[0]?.posts_created,
            4,
            `${state.id} must not cap an unlimited plan`,
          );
          continue;
        }

        // Fill exactly to the resolved limit in the resolved period bucket.
        for (let i = 0; i < limit; i += 1) {
          await pool.query(
            "INSERT INTO mena_posts (id, owner_id, workspace_id) VALUES ($1, 'owner', $2)",
            [`${state.id}-p${i}`, state.id],
          );
        }
        usage = await pool.query(
          "SELECT posts_created FROM mena_workspace_subscription_usage WHERE workspace_id = $1 AND period_key = $2",
          [state.id, expected.periodKey],
        );
        assert.equal(
          usage.rows[0]?.posts_created,
          limit,
          `${state.id} must count into ${expected.periodKey}`,
        );

        // One past the limit is rejected by PostgreSQL.
        await assert.rejects(
          pool.query(
            "INSERT INTO mena_posts (id, owner_id, workspace_id) VALUES ($1, 'owner', $2)",
            [`${state.id}-over`, state.id],
          ),
          /SUBSCRIPTION_LIMIT_REACHED:posts/,
          `${state.id} must enforce limit ${limit}`,
        );
      }
    } finally {
      await pool.end();
      await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await admin.end();
    }
  },
);
