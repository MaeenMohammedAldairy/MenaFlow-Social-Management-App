import assert from "node:assert/strict";
import test from "node:test";

const {
  DEFAULT_VISION_GROUPING_QUOTA_PAUSE_MS,
  VISION_GROUPING_CALL_RETRY_MS,
  VISION_GROUPING_QUOTA_PAUSE_ENV_KEY,
  isVisionGroupingQuotaError,
  isVisionGroupingShareSpent,
  planVisionGroupingCallFailure,
  resolveVisionGroupingQuotaPauseMs,
} = await import("./whatsapp-vision-grouping-policy.ts");

const now = new Date("2026-12-08T21:32:35.000Z");

/** The error the meter throws, with the class name the logger would print. */
function quotaError(used = 12, limit = 12) {
  const error = new Error("SUBSCRIPTION_LIMIT_REACHED:aiGenerations");
  error.name = "SubscriptionAiQuotaError";
  return Object.assign(error, { used, limit });
}

test("a spent quota is told apart from a provider fault", () => {
  assert.equal(isVisionGroupingQuotaError(quotaError()), true);
  // A copy that kept only the message is still the same refusal.
  assert.equal(
    isVisionGroupingQuotaError(
      new Error("SUBSCRIPTION_LIMIT_REACHED:aiGenerations"),
    ),
    true,
  );
  assert.equal(isVisionGroupingQuotaError(new Error("OPENAI_HTTP_429")), false);
  assert.equal(
    isVisionGroupingQuotaError(new Error("PRODUCT_EXTRACTION_INVALID_JSON")),
    false,
  );
  assert.equal(isVisionGroupingQuotaError(null), false);
  assert.equal(isVisionGroupingQuotaError(undefined), false);
  assert.equal(
    isVisionGroupingQuotaError("SUBSCRIPTION_LIMIT_REACHED:aiGenerations"),
    false,
  );
});

test("a spent quota waits for the next period, not for a quarter of an hour", () => {
  const plan = planVisionGroupingCallFailure({
    error: quotaError(40, 40),
    now,
  });
  assert.equal(plan.kind, "quota_pause");
  assert.equal(
    plan.retryAt.getTime(),
    now.getTime() + DEFAULT_VISION_GROUPING_QUOTA_PAUSE_MS,
  );
  assert.equal(plan.quota?.used, 40);
  assert.equal(plan.quota?.shareLimit, 40);
});

test("a quota refusal that carried no numbers still plans the pause", () => {
  const plan = planVisionGroupingCallFailure({
    error: new Error("SUBSCRIPTION_LIMIT_REACHED:aiGenerations"),
    now,
  });
  assert.equal(plan.kind, "quota_pause");
  assert.equal(plan.quota, null);
});

test("an ordinary fault is retried in fifteen minutes", () => {
  const plan = planVisionGroupingCallFailure({
    error: new Error("OPENAI_HTTP_429"),
    now,
  });
  assert.equal(plan.kind, "retry");
  assert.equal(
    plan.retryAt.getTime(),
    now.getTime() + VISION_GROUPING_CALL_RETRY_MS,
  );
  assert.equal("quota" in plan, false);
});

test("the quota pause is tunable but never shorter than five minutes", () => {
  assert.equal(
    resolveVisionGroupingQuotaPauseMs({
      [VISION_GROUPING_QUOTA_PAUSE_ENV_KEY]: "60000",
    }),
    5 * 60_000,
  );
  assert.equal(
    resolveVisionGroupingQuotaPauseMs({
      [VISION_GROUPING_QUOTA_PAUSE_ENV_KEY]: "7200000",
    }),
    2 * 60 * 60_000,
  );
  assert.equal(
    resolveVisionGroupingQuotaPauseMs({
      [VISION_GROUPING_QUOTA_PAUSE_ENV_KEY]: "soon",
    }),
    DEFAULT_VISION_GROUPING_QUOTA_PAUSE_MS,
  );
  assert.equal(
    resolveVisionGroupingQuotaPauseMs({}),
    DEFAULT_VISION_GROUPING_QUOTA_PAUSE_MS,
  );
});

test("the counters say the share is spent exactly when usage has reached it", () => {
  // Nothing read is nothing decided.
  assert.equal(isVisionGroupingShareSpent(null), false);
  assert.equal(
    isVisionGroupingShareSpent({ used: 99, shareLimit: 100 }),
    false,
  );
  // The meter takes a unit only while `used < limit`: at the limit it refuses.
  assert.equal(
    isVisionGroupingShareSpent({ used: 100, shareLimit: 100 }),
    true,
  );
  assert.equal(
    isVisionGroupingShareSpent({ used: 210, shareLimit: 100 }),
    true,
  );
  // A share of zero disables metered vision calls, as it does at the meter.
  assert.equal(isVisionGroupingShareSpent({ used: 0, shareLimit: 0 }), true);
});

test("automatic grouping rollout is stable, nested and fails closed on invalid settings", async () => {
  const { allowsAutomaticGrouping: allow } =
    await import("./whatsapp-vision-grouping-policy.ts");
  const groups = Array.from({ length: 200 }, (_, i) => ({
    workspaceId: "ws",
    instanceName: "inst",
    groupId: `g-${i}`,
  }));
  const selected = groups.filter((g) => allow(g, "10"));
  assert.ok(selected.length > 0 && selected.length < 60);
  assert.ok(selected.every((g) => allow({ ...g }, "10") && allow(g, "25")));
  for (const p of ["0", "-1", "101", "abc", "0.5"])
    assert.ok(groups.every((g) => !allow(g, p)));
  assert.ok(groups.every((g) => allow(g, "") && allow(g, "100")));
});

test("an unattempted provider call retries at the earliest cooldown deadline", async () => {
  const { AiProvidersCoolingDownError } =
    await import("./ai-provider-fallback.ts");
  const retryAt = now.getTime() + 90_000;
  const plan = planVisionGroupingCallFailure({
    error: new AiProvidersCoolingDownError("OPENAI_HTTP_429", retryAt),
    now,
  });
  assert.equal(plan.kind, "retry");
  assert.equal(plan.retryAt.getTime(), retryAt);
  const expired = planVisionGroupingCallFailure({
    error: new AiProvidersCoolingDownError(
      "OPENAI_HTTP_429",
      now.getTime() - 1,
    ),
    now,
  });
  assert.equal(expired.retryAt.getTime(), now.getTime() + 1000);
});
