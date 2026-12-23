import assert from "node:assert/strict";
import test from "node:test";
import {
  buildGeminiRequestBody,
  buildOpenAiRequestBody,
  callAiProvider,
} from "./ai-provider.ts";

test("keeps Gemini prompts text-only and removes media links and data URIs", () => {
  const body = buildGeminiRequestBody({
    geminiContents: [
      {
        parts: [
          {
            text: "شاهد https://cdn.example.test/photo.jpg?token=secret data:image/png;base64,AAAA",
          },
        ],
      },
    ],
    geminiSystemInstruction: "تعليمات نصية",
  });
  const serialized = JSON.stringify(body);

  assert.match(serialized, /شاهد/);
  assert.match(serialized, /\[media link omitted\]/);
  assert.match(serialized, /\[media omitted\]/);
  assert.doesNotMatch(serialized, /photo\.jpg|data:image\/png|AAAA/);
  assert.doesNotMatch(serialized, /inlineData|image_url/);
});

test("rejects non-text Gemini parts at the provider boundary", () => {
  assert.throws(
    () =>
      buildGeminiRequestBody({
        geminiContents: [
          {
            parts: [{ inlineData: { mimeType: "image/png", data: "AAAA" } }],
          },
        ],
      }),
    { message: "AI_TEXT_ONLY_CONTENT_REQUIRED" },
  );
});

test("rejects non-text OpenAI messages before making a provider request", async () => {
  const previousOpenAiKey = process.env.OPENAI_API_KEY;
  const previousGeminiKey = process.env.GEMINI_API_KEY;
  const originalFetch = globalThis.fetch;
  let fetchCalled = false;

  process.env.OPENAI_API_KEY = "test-openai-key";
  delete process.env.GEMINI_API_KEY;
  globalThis.fetch = async () => {
    fetchCalled = true;
    throw new Error("provider should not be called");
  };

  try {
    await assert.rejects(
      callAiProvider({
        openAiMessages: [
          {
            role: "user",
            content: [
              {
                type: "image_url",
                image_url: { url: "https://example.test/a.jpg" },
              },
            ],
          },
        ],
      }),
      { message: "AI_TEXT_ONLY_CONTENT_REQUIRED" },
    );
    assert.equal(fetchCalled, false);
  } finally {
    globalThis.fetch = originalFetch;
    if (previousOpenAiKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousOpenAiKey;
    if (previousGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previousGeminiKey;
  }
});

test("attaches inline images only through the images option", () => {
  const body = buildGeminiRequestBody({
    geminiContents: [{ parts: [{ text: "ما المنتج في الصورة؟" }] }],
    images: [{ mimeType: "image/jpeg", dataBase64: "QUJD" }],
  });
  const parts = body.contents[0].parts;
  assert.equal(parts.length, 2);
  assert.deepEqual(parts[0], { text: "ما المنتج في الصورة؟" });
  assert.deepEqual(parts[1], {
    inlineData: { mimeType: "image/jpeg", data: "QUJD" },
  });
});

test("keeps the Gemini body text-only when no image is passed", () => {
  const body = buildGeminiRequestBody({
    geminiContents: [
      { parts: [{ text: "أول" }] },
      { parts: [{ text: "ثانٍ" }] },
    ],
  });
  assert.deepEqual(body.contents, [
    { parts: [{ text: "أول" }] },
    { parts: [{ text: "ثانٍ" }] },
  ]);
});

test("appends images to the last OpenAI turn as data URLs", () => {
  const body = buildOpenAiRequestBody({
    openAiMessages: [
      { role: "system", content: "تعليمات" },
      { role: "user", content: "صف المنتج" },
    ],
    images: [{ mimeType: "image/png", dataBase64: "QUJD" }],
  });
  assert.equal(body.messages.length, 2);
  assert.equal(body.messages[0].content, "تعليمات");
  assert.deepEqual(body.messages[1].content, [
    { type: "text", text: "صف المنتج" },
    { type: "image_url", image_url: { url: "data:image/png;base64,QUJD" } },
  ]);
});

test("rejects unsupported, oversized and malformed images", () => {
  assert.throws(
    () =>
      buildOpenAiRequestBody({
        openAiMessages: [{ role: "user", content: "x" }],
        images: [{ mimeType: "image/gif", dataBase64: "QUJD" }],
      }),
    { message: "AI_IMAGE_MIME_UNSUPPORTED" },
  );
  assert.throws(
    () =>
      buildGeminiRequestBody({
        geminiContents: [{ parts: [{ text: "x" }] }],
        images: [{ mimeType: "image/jpeg", dataBase64: "not base64!" }],
      }),
    { message: "AI_IMAGE_DATA_INVALID" },
  );
  assert.throws(
    () =>
      buildGeminiRequestBody({
        geminiContents: [{ parts: [{ text: "x" }] }],
        images: Array.from({ length: 5 }, () => ({
          mimeType: "image/jpeg",
          dataBase64: "QUJD",
        })),
      }),
    { message: "AI_TOO_MANY_IMAGES" },
  );
});

test("sanitizes media links in the text turn of a vision call", () => {
  const body = buildGeminiRequestBody({
    geminiContents: [
      {
        parts: [
          { text: "الصورة على https://cdn.example.test/a.jpg?token=secret" },
        ],
      },
    ],
    images: [{ mimeType: "image/jpeg", dataBase64: "QUJD" }],
  });
  const serialized = JSON.stringify(body);
  assert.match(serialized, /\[media link omitted\]/);
  assert.doesNotMatch(serialized, /token=secret/);
});

test("per-call model overrides win over the environment defaults", () => {
  const previousOpenAiModel = process.env.OPENAI_MODEL;
  const previousGeminiModel = process.env.GEMINI_MODEL;
  process.env.OPENAI_MODEL = "gpt-4o-mini";
  process.env.GEMINI_MODEL = "gemini-2.5-flash";
  try {
    assert.equal(
      buildOpenAiRequestBody({
        openAiMessages: [{ role: "user", content: "x" }],
        openAiModel: "gpt-4o",
      }).model,
      "gpt-4o",
    );
    assert.equal(
      buildOpenAiRequestBody({
        openAiMessages: [{ role: "user", content: "x" }],
      }).model,
      "gpt-4o-mini",
    );
    assert.throws(
      () =>
        buildOpenAiRequestBody({
          openAiMessages: [{ role: "user", content: "x" }],
          openAiModel: "gpt-4o;rm -rf",
        }),
      { message: "AI_MODEL_NAME_INVALID" },
    );
    assert.equal(
      buildGeminiRequestBody({
        geminiContents: [{ parts: [{ text: "x" }] }],
        geminiModel: "gemini-2.5-pro",
      }).generationConfig.temperature,
      0.5,
    );
  } finally {
    if (previousOpenAiModel === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = previousOpenAiModel;
    if (previousGeminiModel === undefined) delete process.env.GEMINI_MODEL;
    else process.env.GEMINI_MODEL = previousGeminiModel;
  }
});

test("Gemini structured output uses responseMimeType and a valid Gemini responseSchema", async () => {
  const { toGeminiResponseSchema } = await import("./ai-provider.ts");
  const body = buildGeminiRequestBody({
    geminiContents: [{ parts: [{ text: "استخرج" }] }],
    geminiResponseFormat: {
      text: {
        mimeType: "application/json",
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            name: { anyOf: [{ type: "string" }, { type: "null" }] },
            tags: { type: "array", items: { type: "string" } },
            count: { type: ["integer", "null"] },
            spans: { type: "object", additionalProperties: { type: "string" } },
          },
          required: ["name", "tags", "spans"],
        },
      },
    },
    temperature: 0,
    maxTokens: 500,
  });
  assert.deepEqual(body.generationConfig, {
    temperature: 0,
    maxOutputTokens: 500,
    responseMimeType: "application/json",
    responseSchema: {
      type: "OBJECT",
      properties: {
        name: { type: "STRING", nullable: true },
        tags: { type: "ARRAY", items: { type: "STRING" } },
        count: { type: "INTEGER", nullable: true },
      },
      required: ["name", "tags"],
      propertyOrdering: ["name", "tags", "count"],
    },
  });
  assert.doesNotMatch(
    JSON.stringify(body),
    /responseFormat|APPLICATION_JSON|additionalProperties|anyOf/,
  );
  assert.throws(
    () =>
      toGeminiResponseSchema({
        anyOf: [{ type: "string" }, { type: "number" }],
      }),
    /GEMINI_RESPONSE_SCHEMA_UNSUPPORTED_UNION/,
  );
});

test("OpenAI reasoning and gpt-5 models omit temperature and use max_completion_tokens", () => {
  for (const model of [
    "gpt-5",
    "gpt-5-mini",
    "gpt-5.2",
    "o3-mini",
    "o4-mini",
    "o1",
  ]) {
    const body = buildOpenAiRequestBody({
      openAiModel: model,
      openAiMessages: [{ role: "user", content: "مرحبا" }],
      temperature: 0.2,
      maxTokens: 900,
    });
    assert.equal(body.model, model);
    assert.equal(body.max_completion_tokens, 900, model);
    assert.equal("max_tokens" in body, false, model);
    assert.equal("temperature" in body, false, model);
  }
  for (const model of ["gpt-4o-mini", "gpt-4.1-mini", "gpt-5-chat-latest"]) {
    const body = buildOpenAiRequestBody({
      openAiModel: model,
      openAiMessages: [{ role: "user", content: "مرحبا" }],
      temperature: 0.3,
      maxTokens: 700,
    });
    if (model === "gpt-5-chat-latest") {
      assert.equal(body.max_completion_tokens, 700);
    } else {
      assert.equal(body.max_tokens, 700);
    }
    assert.equal(body.temperature, 0.3, model);
  }
});

test("cooldown refusal exposes its deadline without making another request", async () => {
  const { resetAiProviderCooldowns } = await import("./ai-provider.ts");
  const { planVisionGroupingCallFailure } =
    await import("./whatsapp-vision-grouping-policy.ts");
  const oldOpen = process.env.OPENAI_API_KEY;
  const oldGemini = process.env.GEMINI_API_KEY;
  const oldCooldown = process.env.AI_PROVIDER_COOLDOWN_MS;
  const originalFetch = globalThis.fetch;
  let calls = 0;
  try {
    resetAiProviderCooldowns();
    process.env.OPENAI_API_KEY = "test-key";
    delete process.env.GEMINI_API_KEY;
    process.env.AI_PROVIDER_COOLDOWN_MS = "90000";
    globalThis.fetch = async () => {
      calls++;
      return new Response(null, { status: 429 });
    };
    const options = { openAiMessages: [{ role: "user", content: "test" }] };
    await assert.rejects(callAiProvider(options), {
      message: "OPENAI_HTTP_429",
    });
    await assert.rejects(callAiProvider(options), (error) => {
      assert.equal(error.name, "AiProvidersCoolingDownError");
      assert.equal(error.message, "OPENAI_HTTP_429");
      const plan = planVisionGroupingCallFailure({ error });
      assert.equal(plan.kind, "retry");
      assert.equal(plan.retryAt.getTime(), error.retryAtMs);
      assert.ok(
        error.retryAtMs > Date.now() && error.retryAtMs <= Date.now() + 90_000,
      );
      return true;
    });
    assert.equal(calls, 1);
  } finally {
    resetAiProviderCooldowns();
    globalThis.fetch = originalFetch;
    if (oldOpen === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = oldOpen;
    if (oldGemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = oldGemini;
    if (oldCooldown === undefined) delete process.env.AI_PROVIDER_COOLDOWN_MS;
    else process.env.AI_PROVIDER_COOLDOWN_MS = oldCooldown;
  }
});

test("provider isolation: an OpenAI 429 cools OpenAI alone and Gemini answers", async () => {
  const { aiProviderCooldownSnapshot, resetAiProviderCooldowns } =
    await import("./ai-provider.ts");
  const oldOpen = process.env.OPENAI_API_KEY;
  const oldGemini = process.env.GEMINI_API_KEY;
  const oldCooldown = process.env.AI_PROVIDER_COOLDOWN_MS;
  const oldOrder = process.env.AI_PROVIDER_ORDER;
  const originalFetch = globalThis.fetch;
  const hosts = [];
  try {
    resetAiProviderCooldowns();
    process.env.OPENAI_API_KEY = "test-key";
    process.env.GEMINI_API_KEY = "test-key";
    process.env.AI_PROVIDER_COOLDOWN_MS = "90000";
    // This scenario isolates an OpenAI-first failure; the default order is
    // Gemini-first, so pin the old order for the duration of the test.
    process.env.AI_PROVIDER_ORDER = "openai,gemini";
    globalThis.fetch = async (url) => {
      const host = new URL(String(url)).host;
      hosts.push(host);
      if (host === "api.openai.com") {
        return new Response(null, { status: 429 });
      }
      return Response.json({
        candidates: [
          {
            content: { parts: [{ text: "gemini answer" }] },
            finishReason: "STOP",
          },
        ],
      });
    };
    const options = {
      openAiMessages: [{ role: "user", content: "test" }],
      geminiContents: [{ parts: [{ text: "test" }] }],
    };
    const result = await callAiProvider(options);
    assert.equal(result.provider, "gemini");
    assert.equal(result.content, "gemini answer");

    // The 429 marked OpenAI only: its streak and window moved, Gemini's did
    // not, and the very next call skips OpenAI without burning a request.
    let snapshot = aiProviderCooldownSnapshot();
    assert.equal(snapshot.openai.coolingDown, true);
    assert.equal(snapshot.openai.failureStreak, 1);
    assert.equal(snapshot.openai.lastReason, "OPENAI_HTTP_429");
    assert.equal(snapshot.gemini.coolingDown, false);
    assert.equal(snapshot.gemini.failureStreak, 0);
    assert.equal(snapshot.gemini.lastReason, null);

    hosts.length = 0;
    const second = await callAiProvider(options);
    assert.equal(second.provider, "gemini");
    assert.deepEqual(hosts, ["generativelanguage.googleapis.com"]);
    snapshot = aiProviderCooldownSnapshot();
    assert.equal(snapshot.openai.failureStreak, 1);
    assert.equal(snapshot.gemini.failureStreak, 0);
  } finally {
    resetAiProviderCooldowns();
    globalThis.fetch = originalFetch;
    if (oldOpen === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = oldOpen;
    if (oldGemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = oldGemini;
    if (oldCooldown === undefined) delete process.env.AI_PROVIDER_COOLDOWN_MS;
    else process.env.AI_PROVIDER_COOLDOWN_MS = oldCooldown;
    if (oldOrder === undefined) delete process.env.AI_PROVIDER_ORDER;
    else process.env.AI_PROVIDER_ORDER = oldOrder;
  }
});

test("provider isolation: a Gemini credential failure cools Gemini alone and OpenAI answers", async () => {
  const { aiProviderCooldownSnapshot, resetAiProviderCooldowns } =
    await import("./ai-provider.ts");
  const oldOpen = process.env.OPENAI_API_KEY;
  const oldGemini = process.env.GEMINI_API_KEY;
  const oldCooldown = process.env.AI_PROVIDER_COOLDOWN_MS;
  const originalFetch = globalThis.fetch;
  try {
    resetAiProviderCooldowns();
    process.env.OPENAI_API_KEY = "test-key";
    process.env.GEMINI_API_KEY = "bad-key";
    process.env.AI_PROVIDER_COOLDOWN_MS = "90000";
    globalThis.fetch = async (url) => {
      const host = new URL(String(url)).host;
      if (host === "generativelanguage.googleapis.com") {
        return new Response(null, { status: 401 });
      }
      return Response.json({
        choices: [
          { message: { content: "openai answer" }, finish_reason: "stop" },
        ],
      });
    };
    const result = await callAiProvider({
      openAiMessages: [{ role: "user", content: "test" }],
      geminiContents: [{ parts: [{ text: "test" }] }],
      preferredProvider: "gemini",
      allowProviderFallback: true,
    });
    assert.equal(result.provider, "openai");
    assert.equal(result.content, "openai answer");

    const snapshot = aiProviderCooldownSnapshot();
    assert.equal(snapshot.gemini.coolingDown, true);
    assert.equal(snapshot.gemini.failureStreak, 1);
    assert.equal(snapshot.gemini.lastReason, "GEMINI_HTTP_401");
    // Credential windows are the long ones (6x base), and they stay Gemini's.
    assert.ok(snapshot.gemini.remainingMs > 90_000);
    assert.equal(snapshot.openai.coolingDown, false);
    assert.equal(snapshot.openai.failureStreak, 0);
    assert.equal(snapshot.openai.lastReason, null);
  } finally {
    resetAiProviderCooldowns();
    globalThis.fetch = originalFetch;
    if (oldOpen === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = oldOpen;
    if (oldGemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = oldGemini;
    if (oldCooldown === undefined) delete process.env.AI_PROVIDER_COOLDOWN_MS;
    else process.env.AI_PROVIDER_COOLDOWN_MS = oldCooldown;
  }
});
