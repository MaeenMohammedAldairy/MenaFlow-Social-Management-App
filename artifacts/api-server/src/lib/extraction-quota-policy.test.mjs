import assert from "node:assert/strict";
import test from "node:test";

const {
  DEFAULT_EXTRACTION_QUOTA_PAUSE_MS,
  EXTRACTION_STORAGE_QUOTA_PAUSE_MS,
  EXTRACTION_BASE_RETRY_DELAY_MS,
  EXTRACTION_COOLING_DOWN_MIN_DELAY_MS,
  EXTRACTION_GATEWAY_MAX_ATTEMPTS,
  EXTRACTION_GATEWAY_RETRY_BASE_MS,
  EXTRACTION_MAX_ATTEMPTS,
  EXTRACTION_MAX_RETRY_DELAY_MS,
  EXTRACTION_PROVIDER_BACKOFF_BASE_MS,
  EXTRACTION_PROVIDER_BACKOFF_MAX_MS,
  EXTRACTION_PROVIDER_MAX_ATTEMPTS,
  extractCoolingDownRetryAtMs,
  extractionProviderBackoffDelayMs,
  isGatewayProviderFailureReason,
  isProviderAuthFailureReason,
  isQuotaExhaustedReason,
  isStorageQuotaExhaustedReason,
  isTransientProviderFailureReason,
  resolveExtractionQuotaPauseMs,
  extractionRetryDelayMs,
  planExtractionFailure,
  estimateExtractionQuota,
} = await import("./extraction-quota-policy.ts");

const now = new Date("2026-11-22T10:00:00.000Z");

test("the quota reason is recognised with its meter suffix", () => {
  assert.equal(
    isQuotaExhaustedReason("SUBSCRIPTION_LIMIT_REACHED:aiGenerations"),
    true,
  );
  assert.equal(isQuotaExhaustedReason("SUBSCRIPTION_LIMIT_REACHED"), true);
  assert.equal(
    isQuotaExhaustedReason("  SUBSCRIPTION_LIMIT_REACHED:postsCreated"),
    true,
  );
  assert.equal(isQuotaExhaustedReason("OPENAI_HTTP_429"), false);
  assert.equal(
    isQuotaExhaustedReason("PRODUCT_EXTRACTION_INVALID_JSON"),
    false,
  );
  assert.equal(isQuotaExhaustedReason(null), false);
  assert.equal(isQuotaExhaustedReason(undefined), false);
});

test("an exhausted quota keeps the job pending and returns its attempt", () => {
  const plan = planExtractionFailure({
    reason: "SUBSCRIPTION_LIMIT_REACHED:aiGenerations",
    attempts: 1,
    now,
  });
  assert.equal(plan.kind, "quota_pause");
  assert.equal(plan.status, "pending");
  assert.equal(plan.consumeAttempt, false);
  assert.equal(plan.pauseWorkspaceQueue, true);
  assert.equal(
    plan.nextRunAt.getTime(),
    now.getTime() + DEFAULT_EXTRACTION_QUOTA_PAUSE_MS,
  );
});

test("a storage-quota refusal (402) parks pending, refunds the attempt, and pauses the workspace", () => {
  for (const reason of [
    "PRODUCT_VISION_MEDIA_READ_FAILED:READ_HTTP_402",
    "SUPABASE_STORAGE_READ_HTTP_402",
    "SUPABASE_STORAGE_SIGN_HTTP_402",
    "SUPABASE_STORAGE_UPLOAD_HTTP_402",
  ]) {
    assert.equal(isStorageQuotaExhaustedReason(reason), true, reason);
    const plan = planExtractionFailure({
      reason,
      attempts: EXTRACTION_MAX_ATTEMPTS,
      now,
    });
    assert.equal(plan.kind, "storage_pause", reason);
    assert.equal(plan.status, "pending", reason);
    assert.equal(plan.consumeAttempt, false, reason);
    assert.equal(plan.pauseWorkspaceQueue, true, reason);
    assert.equal(
      plan.nextRunAt.getTime(),
      now.getTime() + EXTRACTION_STORAGE_QUOTA_PAUSE_MS,
      reason,
    );
  }
  // Neighbours that are not the org quota keep their existing plans.
  assert.equal(
    isStorageQuotaExhaustedReason(
      "PRODUCT_VISION_MEDIA_READ_FAILED:READ_HTTP_500",
    ),
    false,
  );
  assert.equal(
    isStorageQuotaExhaustedReason("SUPABASE_STORAGE_READ_HTTP_404"),
    false,
  );
  assert.equal(isStorageQuotaExhaustedReason(null), false);
});

test("the quota pause applies on the last attempt too, so it never fails the job", () => {
  const plan = planExtractionFailure({
    reason: "SUBSCRIPTION_LIMIT_REACHED:aiGenerations",
    attempts: EXTRACTION_MAX_ATTEMPTS,
    now,
  });
  assert.equal(plan.status, "pending");
  assert.equal(plan.consumeAttempt, false);
});

test("ordinary faults retry with exponential backoff", () => {
  const delays = [1, 2, 3, 4].map(
    (attempts) =>
      planExtractionFailure({
        reason: "PRODUCT_EXTRACTION_INVALID_JSON",
        attempts,
        now,
      }).nextRunAt.getTime() - now.getTime(),
  );
  assert.deepEqual(delays, [
    EXTRACTION_BASE_RETRY_DELAY_MS,
    60_000,
    120_000,
    240_000,
  ]);
  for (const plan of [1, 2, 3].map((attempts) =>
    planExtractionFailure({ reason: "OPENAI_HTTP_500", attempts, now }),
  )) {
    assert.equal(plan.kind, "retry");
    assert.equal(plan.status, "pending");
    assert.equal(plan.consumeAttempt, true);
    assert.equal(plan.pauseWorkspaceQueue, false);
  }
});

test("a total vision read failure retries on the ordinary ladder, then exhausts", () => {
  // Stored photos whose reads all failed are a transient-infrastructure
  // fault, not an auth fault and not a quota pause: it must neither fail
  // fast (a storage blip would lose the offer) nor park the workspace.
  const reason = "PRODUCT_VISION_MEDIA_READ_FAILED:READ_HTTP_503";
  assert.equal(isProviderAuthFailureReason(reason), false);
  const retry = planExtractionFailure({ reason, attempts: 1, now });
  assert.equal(retry.kind, "retry");
  assert.equal(retry.status, "pending");
  assert.equal(retry.consumeAttempt, true);
  assert.equal(retry.pauseWorkspaceQueue, false);
  const exhausted = planExtractionFailure({
    reason,
    attempts: EXTRACTION_MAX_ATTEMPTS,
    now,
  });
  assert.equal(exhausted.kind, "attempts_exhausted");
  assert.equal(exhausted.status, "failed");
});

test("the backoff is capped at an hour", () => {
  assert.equal(extractionRetryDelayMs(1), 30_000);
  assert.equal(extractionRetryDelayMs(10), EXTRACTION_MAX_RETRY_DELAY_MS);
  assert.equal(extractionRetryDelayMs(0), EXTRACTION_BASE_RETRY_DELAY_MS);
});

test("the fifth failed attempt fails the job", () => {
  const plan = planExtractionFailure({
    reason: "PRODUCT_EXTRACTION_INVALID_JSON",
    attempts: EXTRACTION_MAX_ATTEMPTS,
    now,
  });
  assert.equal(plan.kind, "attempts_exhausted");
  assert.equal(plan.status, "failed");
  assert.equal(plan.nextRunAt.getTime(), now.getTime());
});

test("the attempt ceiling is configurable", () => {
  const plan = planExtractionFailure({
    reason: "PRODUCT_EXTRACTION_INVALID_JSON",
    attempts: 2,
    now,
    maxAttempts: 2,
  });
  assert.equal(plan.status, "failed");
});

test("the quota pause is configurable but floored", () => {
  assert.equal(
    resolveExtractionQuotaPauseMs({}),
    DEFAULT_EXTRACTION_QUOTA_PAUSE_MS,
  );
  assert.equal(
    resolveExtractionQuotaPauseMs({
      PRODUCT_EXTRACTION_QUOTA_PAUSE_MS: "3600000",
    }),
    3_600_000,
  );
  // Below the floor a misconfiguration would hammer the metered provider, so
  // the value is raised to five minutes rather than honoured.
  assert.equal(
    resolveExtractionQuotaPauseMs({
      PRODUCT_EXTRACTION_QUOTA_PAUSE_MS: "1000",
    }),
    300_000,
  );
  assert.equal(
    resolveExtractionQuotaPauseMs({ PRODUCT_EXTRACTION_QUOTA_PAUSE_MS: "abc" }),
    DEFAULT_EXTRACTION_QUOTA_PAUSE_MS,
  );
  const plan = planExtractionFailure({
    reason: "SUBSCRIPTION_LIMIT_REACHED:aiGenerations",
    attempts: 1,
    now,
    quotaPauseMs: 90_000,
  });
  assert.equal(plan.nextRunAt.getTime(), now.getTime() + 90_000);
});

test("a batch estimate reports what fits in the remaining quota", () => {
  const estimate = estimateExtractionQuota({
    messages: 200,
    used: 190,
    limit: 200,
  });
  assert.equal(estimate.remaining, 10);
  assert.equal(estimate.estimatedGenerations, 200);
  assert.equal(estimate.worstCaseGenerations, 400);
  assert.equal(estimate.fitsWithinQuota, false);
  assert.equal(estimate.messagesWithinQuota, 10);
});

test("an estimate never goes negative when usage already exceeds the limit", () => {
  const estimate = estimateExtractionQuota({
    messages: 5,
    used: 250,
    limit: 200,
  });
  assert.equal(estimate.remaining, 0);
  assert.equal(estimate.messagesWithinQuota, 0);
  assert.equal(estimate.fitsWithinQuota, false);
});

test("an estimate tolerates nonsense input", () => {
  const estimate = estimateExtractionQuota({
    messages: -3,
    used: NaN,
    limit: 10,
  });
  assert.equal(estimate.messages, 0);
  assert.equal(estimate.used, 0);
  assert.equal(estimate.remaining, 10);
  assert.equal(estimate.fitsWithinQuota, true);
});

test("transient 429/503/cooldown reasons are distinct from subscription quota exhaustion", () => {
  for (const reason of [
    "OPENAI_HTTP_429",
    "GEMINI_HTTP_429",
    "OPENAI_HTTP_503",
    "GEMINI_HTTP_503",
    "GEMINI_429",
    "OPENAI_503",
    "AI_PROVIDER_COOLING_DOWN",
    "  GEMINI_HTTP_503  ",
  ]) {
    assert.equal(isTransientProviderFailureReason(reason), true, reason);
    assert.equal(isQuotaExhaustedReason(reason), false, reason);
  }
  for (const reason of [
    "SUBSCRIPTION_LIMIT_REACHED:aiGenerations",
    "OPENAI_HTTP_401",
    "OPENAI_HTTP_403",
    "OPENAI_HTTP_500",
    "PRODUCT_EXTRACTION_INVALID_JSON",
    "DATABASE_ERROR:22P02",
    "",
    null,
    undefined,
  ]) {
    assert.equal(
      isTransientProviderFailureReason(reason),
      false,
      String(reason),
    );
  }
});

test("transient 429/503 failures back off slowly, postpone the workspace queue, and stop at the ceiling", () => {
  const delays = [1, 2, 3, 4, 5, 6, 7].map((attempts) =>
    extractionProviderBackoffDelayMs(attempts),
  );
  assert.deepEqual(delays, [
    EXTRACTION_PROVIDER_BACKOFF_BASE_MS,
    30 * 60_000,
    60 * 60_000,
    2 * 60 * 60_000,
    4 * 60 * 60_000,
    EXTRACTION_PROVIDER_BACKOFF_MAX_MS,
    EXTRACTION_PROVIDER_BACKOFF_MAX_MS,
  ]);

  const first = planExtractionFailure({
    reason: "OPENAI_HTTP_429",
    attempts: 1,
    now,
  });
  assert.equal(first.kind, "provider_backoff");
  assert.equal(first.status, "pending");
  assert.equal(first.consumeAttempt, true);
  assert.equal(first.pauseWorkspaceQueue, true);
  assert.equal(
    first.nextRunAt.getTime(),
    now.getTime() + EXTRACTION_PROVIDER_BACKOFF_BASE_MS,
  );

  // Survives past the ordinary 5-attempt cap without failing prematurely.
  const fifth = planExtractionFailure({
    reason: "GEMINI_HTTP_503",
    attempts: EXTRACTION_MAX_ATTEMPTS,
    now,
  });
  assert.equal(fifth.kind, "provider_backoff");
  assert.equal(fifth.status, "pending");

  // Hard ceiling prevents endless looping when the upstream never recovers.
  const exhausted = planExtractionFailure({
    reason: "OPENAI_HTTP_429",
    attempts: EXTRACTION_PROVIDER_MAX_ATTEMPTS,
    now,
  });
  assert.equal(exhausted.kind, "attempts_exhausted");
  assert.equal(exhausted.status, "failed");
  assert.equal(exhausted.pauseWorkspaceQueue, false);
});

test("AiProvidersCoolingDownError defers to its deadline without burning an attempt, and respects ceiling", () => {
  const futureMs = now.getTime() + 5 * 60_000;
  const coolingError = Object.assign(new Error("OPENAI_HTTP_429"), {
    name: "AiProvidersCoolingDownError",
    retryAtMs: futureMs,
  });
  assert.equal(extractCoolingDownRetryAtMs(coolingError), futureMs);
  assert.equal(extractCoolingDownRetryAtMs(new Error("OPENAI_HTTP_429")), null);

  const plan = planExtractionFailure({
    reason: "OPENAI_HTTP_429",
    attempts: 2,
    now,
    coolingDownRetryAtMs: futureMs,
  });
  assert.equal(plan.kind, "provider_backoff");
  assert.equal(plan.status, "pending");
  assert.equal(plan.consumeAttempt, false);
  assert.equal(plan.pauseWorkspaceQueue, true);
  assert.equal(plan.nextRunAt.getTime(), futureMs);

  // Near-past cooldown deadlines are floored so the worker does not spin.
  const floored = planExtractionFailure({
    reason: "OPENAI_HTTP_429",
    attempts: 2,
    now,
    coolingDownRetryAtMs: now.getTime() - 10_000,
  });
  assert.equal(
    floored.nextRunAt.getTime(),
    now.getTime() + EXTRACTION_COOLING_DOWN_MIN_DELAY_MS,
  );

  // Even a synthetic cooldown cannot loop past the provider attempt ceiling.
  const capped = planExtractionFailure({
    reason: "OPENAI_HTTP_429",
    attempts: EXTRACTION_PROVIDER_MAX_ATTEMPTS + 1,
    now,
    coolingDownRetryAtMs: futureMs,
  });
  assert.equal(capped.kind, "attempts_exhausted");
  assert.equal(capped.status, "failed");
});

test("auth errors fail immediately, 502/504/unavailable use short retry, and workspaceBackoffUntilMs holds parallel jobs", () => {
  for (const authReason of [
    "OPENAI_HTTP_401",
    "GEMINI_HTTP_403",
    "MISSING_AI_PROVIDER_KEY",
  ]) {
    assert.equal(isProviderAuthFailureReason(authReason), true, authReason);
    const plan = planExtractionFailure({
      reason: authReason,
      attempts: 1,
      now,
      coolingDownRetryAtMs: now.getTime() + 600_000,
    });
    assert.equal(plan.status, "failed", authReason);
    assert.equal(plan.pauseWorkspaceQueue, false, authReason);
    assert.equal(plan.nextRunAt.getTime(), now.getTime(), authReason);
  }

  for (const gwReason of [
    "OPENAI_HTTP_502",
    "GEMINI_HTTP_504",
    "AI_PROVIDER_UNAVAILABLE",
  ]) {
    assert.equal(isGatewayProviderFailureReason(gwReason), true, gwReason);
    const retry = planExtractionFailure({ reason: gwReason, attempts: 1, now });
    assert.equal(retry.kind, "retry", gwReason);
    assert.equal(retry.pauseWorkspaceQueue, false, gwReason);
    assert.equal(
      retry.nextRunAt.getTime(),
      now.getTime() + EXTRACTION_GATEWAY_RETRY_BASE_MS,
    );
    const done = planExtractionFailure({
      reason: gwReason,
      attempts: EXTRACTION_GATEWAY_MAX_ATTEMPTS,
      now,
    });
    assert.equal(done.status, "failed", gwReason);
  }

  // Parallel sibling hitting a shorter cooldown cannot wake before workspaceBackoffUntilMs.
  const workspaceFloor = now.getTime() + 25 * 60_000;
  const sibling = planExtractionFailure({
    reason: "OPENAI_HTTP_503",
    attempts: 1,
    now,
    coolingDownRetryAtMs: now.getTime() + 5 * 60_000,
    workspaceBackoffUntilMs: workspaceFloor,
  });
  assert.equal(sibling.kind, "provider_backoff");
  assert.equal(sibling.consumeAttempt, false);
  assert.equal(sibling.nextRunAt.getTime(), workspaceFloor);

  const direct503 = planExtractionFailure({
    reason: "GEMINI_HTTP_503",
    attempts: 1,
    now,
    workspaceBackoffUntilMs: workspaceFloor,
  });
  assert.equal(direct503.nextRunAt.getTime(), workspaceFloor);
});

test("retry jitter spreads a failed batch instead of rescheduling it as a herd", () => {
  const base = planExtractionFailure({
    reason: "PRODUCT_EXTRACTION_INVALID_JSON",
    attempts: 2,
    now,
  }).nextRunAt.getTime();
  // No randomness injected: the schedule stays exact (the test-suite default).
  assert.equal(base, now.getTime() + 60_000);
  for (const roll of [0, 0.5, 1]) {
    const jittered = planExtractionFailure({
      reason: "PRODUCT_EXTRACTION_INVALID_JSON",
      attempts: 2,
      now,
      random: () => roll,
    }).nextRunAt.getTime();
    // Jitter delays further, never earlier, and by at most the capped spread.
    assert.ok(jittered >= base, `roll ${roll}`);
    assert.ok(jittered <= base + 15_000, `roll ${roll}`);
  }
  const full = planExtractionFailure({
    reason: "PRODUCT_EXTRACTION_INVALID_JSON",
    attempts: 2,
    now,
    random: () => 1,
  }).nextRunAt.getTime();
  assert.equal(full, base + 15_000);
  // Distinct rolls desynchronize siblings that failed in the same batch.
  const a = planExtractionFailure({
    reason: "OPENAI_HTTP_429",
    attempts: 1,
    now,
    random: () => 0.25,
  }).nextRunAt.getTime();
  const b = planExtractionFailure({
    reason: "OPENAI_HTTP_429",
    attempts: 1,
    now,
    random: () => 0.75,
  }).nextRunAt.getTime();
  assert.notEqual(a, b);
});

test("invalid-input database errors fail fast instead of burning the retry ladder", () => {
  const plan = planExtractionFailure({
    reason: "DATABASE_ERROR:22P02",
    attempts: 1,
    now,
  });
  assert.equal(plan.kind, "attempts_exhausted");
  assert.equal(plan.status, "failed");
  assert.equal(plan.nextRunAt.getTime(), now.getTime());
  // Other database errors keep the ordinary retry ladder.
  const other = planExtractionFailure({
    reason: "DATABASE_ERROR:40001",
    attempts: 1,
    now,
  });
  assert.equal(other.kind, "retry");
  assert.equal(other.status, "pending");
});
