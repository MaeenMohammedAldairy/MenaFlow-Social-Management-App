import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { build } from "esbuild";
import express from "express";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import {
  applyMigrationsToSchema,
  pgConnectionOptions,
  pgTestOptions,
} from "../lib/test-support/pg-test-harness.mjs";

/**
 * The self-service plan switch against the real migration chain: the widened
 * audit CHECK, the locked transaction, the audit row, and the period rules —
 * the parts a unit test of `computePlanChange` cannot see.
 */
test(
  "owner switches plans through the route: audit, period kept, member refused",
  pgTestOptions({ timeout: 60000 }),
  async (t) => {
    const schemaName = `plan_change_${randomUUID().replaceAll("-", "")}`;
    const admin = new pg.Client(pgConnectionOptions());
    await admin.connect();
    const pool = new pg.Pool(
      pgConnectionOptions({ options: `-c search_path=${schemaName}` }),
    );
    const dir = await mkdtemp(`${import.meta.dirname}/.plan-change-test-`);
    t.after(async () => {
      delete globalThis.planChangeTest;
      await pool.end();
      await admin.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
      await admin.end();
      await rm(dir, { recursive: true, force: true });
    });
    await applyMigrationsToSchema(admin, schemaName);

    const context = {
      userId: "u1",
      workspaceId: "w1",
      workspaceName: "W",
      role: "owner",
    };
    globalThis.planChangeTest = { context, db: drizzle(pool) };
    const overrides = {
      "@workspace/db": `export * from '@workspace/db/schema'; export const {db} = globalThis.planChangeTest;`,
      "workspace-context": `export const requireWorkspace = (q, r, n) => n();
        export const requestWorkspaceContext = () => globalThis.planChangeTest.context;
        export const requestWorkspaceId = () => globalThis.planChangeTest.context.workspaceId;`,
      logger: `export const logger = {info(){}, warn(){}, debug(){}, error(){}};`,
      "push-notifications": `export const notifyQuotaExhausted = async () => {};
        export const notifySubscriptionWarning = async () => {};`,
    };

    await pool.query(
      "INSERT INTO mena_workspaces (id, name, created_by) VALUES ('w1', 'W', 'u1')",
    );
    await pool.query(
      `INSERT INTO mena_workspace_subscriptions
         (id, workspace_id, plan_id, status, trial_ends_at,
          current_period_start, current_period_end, payment_provider, provider_subscription_id)
       VALUES ('subscription:w1', 'w1', 'growth', 'active', NULL,
               '2026-12-01T00:00:00Z', '2027-01-01T00:00:00Z', 'manual', 'receipt-42')`,
    );
    // The growth bucket the downgrade below must keep warning against.
    await pool.query(
      `INSERT INTO mena_workspace_subscription_usage
         (workspace_id, period_key, posts_created, ai_generations)
       VALUES ('w1', 'billing:2026-12-01', 500, 480)`,
    );

    const bundle = await build({
      stdin: {
        contents: `export {default as route} from './subscriptions.ts';`,
        resolveDir: import.meta.dirname,
      },
      bundle: true,
      packages: "external",
      format: "esm",
      platform: "node",
      write: false,
      logLevel: "silent",
      plugins: [
        {
          name: "plan-change",
          setup(b) {
            b.onResolve({ filter: /.*/ }, (args) => {
              const key =
                args.path === "@workspace/db"
                  ? args.path
                  : args.path.split("/").at(-1).replace(/\.ts$/, "");
              if (overrides[key]) return { path: key, namespace: "mock" };
            });
            b.onLoad({ filter: /.*/, namespace: "mock" }, (args) => ({
              contents: overrides[args.path],
              resolveDir: import.meta.dirname,
            }));
          },
        },
      ],
    });
    await writeFile(`${dir}/bundle.mjs`, bundle.outputFiles[0].contents);
    const { route } = await import(`${dir}/bundle.mjs`);

    const app = express();
    app.use(express.json());
    app.use("/api", route);
    const server = app.listen(0, "127.0.0.1");
    t.after(() => server.close());
    await new Promise((resolve) => {
      server.once("listening", resolve);
    });
    const base = `http://127.0.0.1:${server.address().port}/api`;
    const post = (body) =>
      fetch(`${base}/subscription/plan`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    // A member sees no switch affordance and is refused server-side too.
    context.role = "member";
    const memberView = await (await fetch(`${base}/subscription`)).json();
    assert.equal(memberView.canManagePlan, false);
    const refused = await post({ planId: "starter" });
    assert.equal(refused.status, 403);
    assert.equal((await refused.json()).code, "PLAN_CHANGE_FORBIDDEN");
    assert.equal(
      (await pool.query("SELECT * FROM mena_operator_audit_events")).rowCount,
      0,
      "a refused switch must leave no trace",
    );

    context.role = "owner";
    const ownerView = await (await fetch(`${base}/subscription`)).json();
    assert.equal(ownerView.canManagePlan, true);
    assert.equal(ownerView.planId, "growth");

    const unknown = await post({ planId: "enterprise" });
    assert.equal(unknown.status, 422);
    assert.equal((await unknown.json()).code, "PLAN_UNKNOWN");

    const same = await post({ planId: "growth" });
    assert.equal(same.status, 409);
    assert.equal((await same.json()).code, "PLAN_ALREADY_ACTIVE");

    await pool.query(`
      INSERT INTO mena_whatsapp_messages
        (id, owner_id, workspace_id, instance_name, group_jid, remote_message_id, message_type)
      VALUES ('quota-message', 'u1', 'w1', 'instance', 'group', 'remote-message', 'imageMessage');
      INSERT INTO mena_whatsapp_product_extraction_jobs
        (id, owner_id, workspace_id, message_id, status, stage, reason_code, last_error, next_run_at)
      VALUES ('quota-job', 'u1', 'w1', 'quota-message', 'pending', 'extraction', 'PAUSED_AI_QUOTA',
              'SUBSCRIPTION_LIMIT_REACHED:aiGenerations', now() + interval '6 hours');
    `);
    // Downgrade inside the open period: period and provider marks survive,
    // the over-limit usage is reported instead of refused.
    const down = await post({ planId: "starter" });
    const downBody = await down.json();
    assert.equal(down.status, 200, JSON.stringify(downBody));
    assert.deepEqual(downBody, {
      ok: true,
      planId: "starter",
      usageExceedsNewLimit: true,
    });
    const afterDown = await pool.query(
      "SELECT plan_id, status, current_period_start, current_period_end, payment_provider, provider_subscription_id FROM mena_workspace_subscriptions WHERE workspace_id = 'w1'",
    );
    assert.deepEqual(afterDown.rows[0], {
      plan_id: "starter",
      status: "active",
      current_period_start: new Date("2026-12-01T00:00:00.000Z"),
      current_period_end: new Date("2027-01-01T00:00:00.000Z"),
      payment_provider: "manual",
      provider_subscription_id: "receipt-42",
    });
    const [audit] = (
      await pool.query(
        "SELECT action, actor, before, after FROM mena_operator_audit_events",
      )
    ).rows;
    // The insert above is also the proof that the widened CHECK accepts the
    // new action on the real migration chain.
    assert.equal(audit.action, "plan.self_change");
    assert.equal(audit.actor, "workspace:u1");
    assert.equal(audit.before.planId, "growth");
    assert.equal(audit.after.planId, "starter");
    assert.equal(
      (
        await pool.query(
          "SELECT reason_code FROM mena_whatsapp_product_extraction_jobs WHERE id='quota-job'",
        )
      ).rows[0].reason_code,
      "PAUSED_AI_QUOTA",
      "over-limit downgrade keeps pause",
    );

    // Trial to free: row becomes plainly free and reads land in the calendar
    // bucket, so the billing usage above stops counting.
    await pool.query(
      `UPDATE mena_workspace_subscriptions
          SET plan_id = 'growth', status = 'trialing',
              trial_ends_at = now() + interval '3 days',
              current_period_start = NULL, current_period_end = NULL,
              payment_provider = NULL, provider_subscription_id = NULL
        WHERE workspace_id = 'w1'`,
    );
    const toFree = await post({ planId: "free" });
    const toFreeBody = await toFree.json();
    assert.equal(toFree.status, 200, JSON.stringify(toFreeBody));
    assert.deepEqual(toFreeBody, {
      ok: true,
      planId: "free",
      usageExceedsNewLimit: false,
    });
    const afterFree = await pool.query(
      "SELECT plan_id, status, trial_ends_at, current_period_start, current_period_end, payment_provider FROM mena_workspace_subscriptions WHERE workspace_id = 'w1'",
    );
    assert.deepEqual(afterFree.rows[0], {
      plan_id: "free",
      status: "active",
      trial_ends_at: null,
      current_period_start: null,
      current_period_end: null,
      payment_provider: null,
    });
    const recovered = (
      await pool.query(
        "SELECT reason_code, last_error, next_run_at <= now() AS due FROM mena_whatsapp_product_extraction_jobs WHERE id='quota-job'",
      )
    ).rows[0];
    assert.deepEqual(recovered, {
      reason_code: null,
      last_error: null,
      due: true,
    });
    const freeView = await (await fetch(`${base}/subscription`)).json();
    assert.equal(freeView.planId, "free");
    assert.equal(freeView.canManagePlan, true);
    assert.equal(freeView.usage.postsCreated, 0, "fresh calendar bucket");

    const freeAgain = await post({ planId: "free" });
    assert.equal(freeAgain.status, 409);
    assert.equal((await freeAgain.json()).code, "PLAN_ALREADY_ACTIVE");

    // A free workspace cannot grant itself a paid plan: there is no payment
    // provider in this deployment, so the refusal is the default.
    const unpaid = await post({ planId: "starter" });
    assert.equal(unpaid.status, 402);
    assert.equal((await unpaid.json()).code, "PLAN_PAID_REQUIRES_PAYMENT");
    assert.equal(
      (await pool.query("SELECT * FROM mena_operator_audit_events")).rowCount,
      2,
      "a refused switch leaves no trace",
    );

    // The operator's explicit opt-in restores the self-service month.
    process.env.MENA_ENABLE_SELF_SERVICE_PAID_PLANS = "1";
    t.after(() => delete process.env.MENA_ENABLE_SELF_SERVICE_PAID_PLANS);
    const paid = await post({ planId: "starter" });
    const paidBody = await paid.json();
    assert.equal(paid.status, 200, JSON.stringify(paidBody));
    assert.equal(paidBody.planId, "starter");
    const paidRow = await pool.query(
      "SELECT plan_id, payment_provider, current_period_start FROM mena_workspace_subscriptions WHERE workspace_id = 'w1'",
    );
    assert.equal(paidRow.rows[0].plan_id, "starter");
    assert.equal(paidRow.rows[0].payment_provider, "self_service");
    assert.notEqual(paidRow.rows[0].current_period_start, null);

    assert.equal(
      (await pool.query("SELECT * FROM mena_operator_audit_events")).rowCount,
      3,
      "exactly one audit row per applied switch",
    );
  },
);
