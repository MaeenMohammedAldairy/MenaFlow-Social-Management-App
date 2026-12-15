import assert from "node:assert/strict";
import test from "node:test";
import {
  subscriptionPlans,
  TRIAL_PLAN_ID,
} from "../artifacts/api-server/src/lib/plan-catalog.ts";
import { readMigrationFiles } from "../artifacts/api-server/src/lib/test-support/pg-test-harness.mjs";

/**
 * Static guard: monthly post limits live in two places — `plan-catalog.ts`
 * (read by `resolveEntitlements`) and the `mena_enforce_post_subscription_limit()`
 * PL/pgSQL trigger (which actually admits `mena_posts` inserts). If they drift,
 * the app tells a merchant they have quota left while PostgreSQL rejects the
 * insert, or vice versa.
 */

function latestTriggerSql() {
  const migrations = readMigrationFiles();
  const withTrigger = migrations.filter(({ sql }) =>
    /CREATE OR REPLACE FUNCTION public\.mena_enforce_post_subscription_limit\(\)/i.test(
      sql,
    ),
  );
  assert.ok(
    withTrigger.length >= 1,
    "no migration defines mena_enforce_post_subscription_limit",
  );
  const latest = withTrigger.at(-1);
  const match = latest.sql.match(
    /CREATE OR REPLACE FUNCTION public\.mena_enforce_post_subscription_limit\(\)[\s\S]*?\$\$;\s*CREATE TRIGGER/i,
  );
  return { file: latest.name, sql: match ? match[0] : latest.sql };
}

test("PostgreSQL post-quota limits match plan-catalog.ts in the latest trigger definition", () => {
  const { file, sql } = latestTriggerSql();
  const caseBlock = sql.match(
    /post_limit\s*:=\s*CASE\s+effective_plan\s*([\s\S]*?)END;/i,
  );
  assert.ok(caseBlock, `post_limit CASE block not found in ${file}`);
  const limits = Object.fromEntries(
    [...caseBlock[1].matchAll(/WHEN\s+'(starter|growth)'\s+THEN\s+(\d+)/g)].map(
      ([, plan, limit]) => [plan, Number(limit)],
    ),
  );
  const elseLimit = Number(caseBlock[1].match(/ELSE\s+(\d+)/)?.[1]);
  assert.ok(Number.isInteger(elseLimit), `ELSE limit not found in ${file}`);

  for (const plan of subscriptionPlans) {
    const expected = plan.id === "free" ? elseLimit : limits[plan.id];
    assert.equal(
      expected,
      plan.limits.postsCreated,
      `${plan.id} post limit differs between plan-catalog.ts and ${file}`,
    );
  }
  assert.match(sql, /effective_plan\s*:=\s*'growth'/);
  assert.equal(
    limits[TRIAL_PLAN_ID],
    subscriptionPlans.find((p) => p.id === TRIAL_PLAN_ID).limits.postsCreated,
  );
});

test("the trigger skips quota accounting for imported Meta posts", () => {
  const { file, sql } = latestTriggerSql();
  assert.match(
    sql,
    /IF\s+NEW\.source_type\s*=\s*'meta_import'\s+THEN\s+RETURN NEW;/i,
    `${file} must not charge monthly post quota for meta_import rows`,
  );
});
