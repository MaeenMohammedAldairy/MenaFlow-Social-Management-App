import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_AI_PROVIDER_COOLDOWN_MS,
  applyProviderCooldown,
  describeAiProviderPlan,
  emptyAiProviderCooldowns,
  isProviderCoolingDown,
  isThrottledProviderReason,
  planAiProviders,
  providerCooldownMs,
  providerCooldownRemainingMs,
  resolvePurposeModelOverrides,
} from "./ai-provider-fallback.ts";

const now = Date.parse("2026-11-24T03:00:00.000Z");

test("quota and credential failures are throttled, transient ones are not", () => {
  assert.equal(isThrottledProviderReason("OPENAI_HTTP_429"), true);
  assert.equal(isThrottledProviderReason("GEMINI_HTTP_429"), true);
  assert.equal(isThrottledProviderReason("OPENAI_HTTP_401"), true);
  assert.equal(
    isThrottledProviderReason("SUBSCRIPTION_LIMIT_REACHED:aiGenerations"),
    true,
  );
  assert.equal(isThrottledProviderReason("OPENAI_HTTP_500"), false);
  assert.equal(isThrottledProviderReason("GEMINI_EMPTY_RESPONSE"), false);
  assert.equal(isThrottledProviderReason(undefined), false);
});

test("cooldown length follows the configured window and is longer for bad credentials", () => {
  assert.equal(
    providerCooldownMs("OPENAI_HTTP_429", {}),
    DEFAULT_AI_PROVIDER_COOLDOWN_MS,
  );
  assert.equal(
    providerCooldownMs("OPENAI_HTTP_429", { AI_PROVIDER_COOLDOWN_MS: "60000" }),
    60_000,
  );
  assert.equal(
    providerCooldownMs("OPENAI_HTTP_401", { AI_PROVIDER_COOLDOWN_MS: "60000" }),
    360_000,
  );
  assert.equal(providerCooldownMs("GEMINI_HTTP_500", {}), 0);
  assert.equal(
    providerCooldownMs("OPENAI_HTTP_429", { AI_PROVIDER_COOLDOWN_MS: "abc" }),
    DEFAULT_AI_PROVIDER_COOLDOWN_MS,
  );
});

test("applying a cooldown never mutates the input state and never shortens a window", () => {
  const cooled = applyProviderCooldown(
    emptyAiProviderCooldowns,
    "openai",
    "OPENAI_HTTP_429",
    now,
    {},
  );
  assert.deepEqual(emptyAiProviderCooldowns, { openai: 0, gemini: 0 });
  assert.equal(cooled.openai, now + DEFAULT_AI_PROVIDER_COOLDOWN_MS);
  assert.equal(isProviderCoolingDown(cooled, "openai", now), true);
  assert.equal(isProviderCoolingDown(cooled, "gemini", now), false);
  assert.equal(
    providerCooldownRemainingMs(cooled, "openai", now + 60_000),
    DEFAULT_AI_PROVIDER_COOLDOWN_MS - 60_000,
  );

  const shorter = applyProviderCooldown(
    cooled,
    "openai",
    "OPENAI_HTTP_429",
    now + 1000,
    {
      AI_PROVIDER_COOLDOWN_MS: "1000",
    },
  );
  assert.equal(shorter.openai, cooled.openai);

  const unrelated = applyProviderCooldown(
    cooled,
    "openai",
    "OPENAI_HTTP_500",
    now,
    {},
  );
  assert.deepEqual(unrelated, cooled);
});

test("the plan tries Gemini first and OpenAI second when both are usable", () => {
  const plan = planAiProviders({
    openAiKeyPresent: true,
    geminiKeyPresent: true,
    cooldowns: emptyAiProviderCooldowns,
    now,
  });
  assert.deepEqual(plan.order, ["gemini", "openai"]);
  assert.deepEqual(plan.skipped, []);
});

test("providerOrder overrides the default order and ignores junk tokens", () => {
  const base = {
    openAiKeyPresent: true,
    geminiKeyPresent: true,
    cooldowns: emptyAiProviderCooldowns,
    now,
  };
  assert.deepEqual(
    planAiProviders({ ...base, providerOrder: "openai,gemini" }).order,
    ["openai", "gemini"],
  );
  assert.deepEqual(
    planAiProviders({ ...base, providerOrder: " bogus , GEMINI " }).order,
    ["gemini"],
  );
  // An explicit preferred provider still wins over the configured order.
  assert.deepEqual(
    planAiProviders({
      ...base,
      providerOrder: "gemini,openai",
      preferredProvider: "openai",
    }).order,
    ["openai"],
  );
});

test("a cooling-down OpenAI is skipped without burning a request", () => {
  const cooldowns = applyProviderCooldown(
    emptyAiProviderCooldowns,
    "openai",
    "OPENAI_HTTP_429",
    now,
    {},
  );
  const plan = planAiProviders({
    openAiKeyPresent: true,
    geminiKeyPresent: true,
    cooldowns,
    now: now + 1000,
  });
  assert.deepEqual(plan.order, ["gemini"]);
  assert.equal(plan.skipped.length, 1);
  assert.equal(plan.skipped[0].provider, "openai");
  assert.match(plan.skipped[0].reason, /^COOLING_DOWN_\d+$/);
  assert.match(
    describeAiProviderPlan(plan),
    /attempted=gemini skipped=openai:COOLING_DOWN_/,
  );
});

test("an explicit retry ignores the cooldown window", () => {
  const cooldowns = applyProviderCooldown(
    emptyAiProviderCooldowns,
    "openai",
    "OPENAI_HTTP_429",
    now,
    {},
  );
  const plan = planAiProviders({
    openAiKeyPresent: true,
    geminiKeyPresent: true,
    cooldowns,
    now: now + 1000,
    ignoreCooldowns: true,
  });
  assert.deepEqual(plan.order, ["gemini", "openai"]);
});

test("a preferred provider is not silently replaced while it is usable", () => {
  const plan = planAiProviders({
    openAiKeyPresent: true,
    geminiKeyPresent: true,
    preferredProvider: "gemini",
    cooldowns: emptyAiProviderCooldowns,
    now,
  });
  assert.deepEqual(plan.order, ["gemini"]);
});

test("a preferred provider that is cooling down falls back once", () => {
  const cooldowns = applyProviderCooldown(
    emptyAiProviderCooldowns,
    "gemini",
    "GEMINI_HTTP_429",
    now,
    {},
  );
  const plan = planAiProviders({
    openAiKeyPresent: true,
    geminiKeyPresent: true,
    preferredProvider: "gemini",
    cooldowns,
    now: now + 1000,
  });
  assert.deepEqual(plan.order, ["openai"]);
});

test("missing keys are reported instead of producing an empty silent plan", () => {
  const plan = planAiProviders({
    openAiKeyPresent: false,
    geminiKeyPresent: false,
    cooldowns: emptyAiProviderCooldowns,
    now,
  });
  assert.deepEqual(plan.order, []);
  assert.deepEqual(
    plan.skipped.map((item) => item.reason),
    ["MISSING_KEY", "MISSING_KEY"],
  );
  assert.equal(
    describeAiProviderPlan(plan),
    "attempted=none skipped=gemini:MISSING_KEY,openai:MISSING_KEY",
  );
});

test("purpose model overrides beat the global defaults and are opt-in", () => {
  assert.deepEqual(resolvePurposeModelOverrides("extraction", {}), {});
  assert.deepEqual(
    resolvePurposeModelOverrides("extraction", {
      AI_EXTRACTION_GEMINI_MODEL: "gemini-2.5-pro",
      OPENAI_MODEL: "gpt-4o-mini",
    }),
    { geminiModel: "gemini-2.5-pro" },
  );
  assert.deepEqual(
    resolvePurposeModelOverrides("vision extraction", {
      AI_VISION_EXTRACTION_OPENAI_MODEL: " gpt-4o ",
      AI_VISION_EXTRACTION_GEMINI_MODEL: "gemini-2.5-flash",
    }),
    { openAiModel: "gpt-4o", geminiModel: "gemini-2.5-flash" },
  );
});

test("no-attempt retry considers only configured cooling providers", async () => {
  const { coolingDownRetryAt, AiProvidersCoolingDownError } =
    await import("./ai-provider-fallback.ts");
  const cooldowns = { openai: now + 240_000, gemini: now + 90_000 };
  const plan = planAiProviders({
    openAiKeyPresent: true,
    geminiKeyPresent: true,
    cooldowns,
    now,
  });
  assert.equal(coolingDownRetryAt(plan, cooldowns, now), now + 90_000);
  const one = planAiProviders({
    openAiKeyPresent: true,
    geminiKeyPresent: false,
    cooldowns,
    now,
  });
  assert.equal(coolingDownRetryAt(one, cooldowns, now), now + 240_000);
  const none = planAiProviders({
    openAiKeyPresent: false,
    geminiKeyPresent: false,
    cooldowns,
    now,
  });
  assert.equal(coolingDownRetryAt(none, cooldowns, now), null);
  const available = planAiProviders({
    openAiKeyPresent: true,
    geminiKeyPresent: true,
    cooldowns,
    now: now + 100_000,
  });
  assert.equal(coolingDownRetryAt(available, cooldowns, now + 100_000), null);
  const error = new AiProvidersCoolingDownError(
    "OPENAI_HTTP_429",
    now + 90_000,
  );
  assert.equal(error.message, "OPENAI_HTTP_429");
  assert.equal(error.retryAtMs, now + 90_000);
});

test("503 enters standard provider cooldown while 502/504 enter a shorter cooldown", () => {
  assert.equal(isThrottledProviderReason("OPENAI_HTTP_503"), true);
  assert.equal(isThrottledProviderReason("GEMINI_HTTP_503"), true);
  assert.equal(
    providerCooldownMs("OPENAI_HTTP_503", {}),
    DEFAULT_AI_PROVIDER_COOLDOWN_MS,
  );
  assert.equal(providerCooldownMs("OPENAI_HTTP_500", {}), 0);

  const gw502 = providerCooldownMs("OPENAI_HTTP_502", {});
  const gw504 = providerCooldownMs("GEMINI_HTTP_504", {});
  assert.equal(gw502, gw504);
  assert.ok(gw502 >= 15_000 && gw502 < DEFAULT_AI_PROVIDER_COOLDOWN_MS);
  assert.equal(
    providerCooldownMs("OPENAI_HTTP_401", {}),
    DEFAULT_AI_PROVIDER_COOLDOWN_MS * 6,
  );
});

test("allowProviderFallback keeps the other provider behind a preferred one", () => {
  const base = {
    openAiKeyPresent: true,
    geminiKeyPresent: true,
    cooldowns: { openai: 0, gemini: 0 },
    now: 1_000,
  };
  // Default: the preferred provider stands alone.
  assert.deepEqual(
    planAiProviders({ ...base, preferredProvider: "gemini" }).order,
    ["gemini"],
  );
  // Opt-in fallback: the other provider follows within the same call, so a
  // transient 429/503 on the preferred one falls through instead of failing.
  assert.deepEqual(
    planAiProviders({
      ...base,
      preferredProvider: "gemini",
      allowProviderFallback: true,
    }).order,
    ["gemini", "openai"],
  );
  // A cooling preferred provider is skipped; the fallback still serves.
  assert.deepEqual(
    planAiProviders({
      ...base,
      preferredProvider: "gemini",
      allowProviderFallback: true,
      cooldowns: { openai: 0, gemini: 10_000 },
    }).order,
    ["openai"],
  );
});

test("circuit breaker escalates throttle cooldowns with the failure streak, capped", async () => {
  const { providerCooldownMsForStreak, DEFAULT_AI_PROVIDER_COOLDOWN_MS } =
    await import("./ai-provider-fallback.ts");
  const reason = "OPENAI_HTTP_429";
  assert.equal(
    providerCooldownMsForStreak(reason, 0, {}),
    DEFAULT_AI_PROVIDER_COOLDOWN_MS,
  );
  assert.equal(
    providerCooldownMsForStreak(reason, 1, {}),
    DEFAULT_AI_PROVIDER_COOLDOWN_MS,
  );
  assert.equal(
    providerCooldownMsForStreak(reason, 2, {}),
    DEFAULT_AI_PROVIDER_COOLDOWN_MS * 3,
  );
  assert.equal(
    providerCooldownMsForStreak(reason, 3, {}),
    DEFAULT_AI_PROVIDER_COOLDOWN_MS * 9,
  );
  // The cap binds no matter how long the storm runs.
  assert.equal(
    providerCooldownMsForStreak(reason, 12, {}),
    DEFAULT_AI_PROVIDER_COOLDOWN_MS * 9,
  );
  assert.equal(
    providerCooldownMsForStreak(reason, 12, {
      AI_PROVIDER_COOLDOWN_MAX_MS: "600000",
    }),
    600_000,
  );
});

test("circuit breaker leaves credential and gateway windows un-escalated", async () => {
  const { providerCooldownMsForStreak, providerCooldownMs } =
    await import("./ai-provider-fallback.ts");
  for (const reason of [
    "OPENAI_HTTP_401",
    "GEMINI_HTTP_403",
    "OPENAI_HTTP_502",
    "GEMINI_HTTP_504",
  ]) {
    assert.equal(
      providerCooldownMsForStreak(reason, 6, {}),
      providerCooldownMs(reason, {}),
      reason,
    );
  }
  assert.equal(providerCooldownMsForStreak("SOME_OTHER_ERROR", 4, {}), 0);
});
