/**
 * ai-provider.ts
 *
 * Shared HTTP dispatch layer for OpenAI and Gemini.
 * All business-specific prompt building stays in the calling modules;
 * only the low-level network calls and model-name validation live here.
 *
 * Usage pattern:
 *   const result = await callAiProvider({
 *     openAiMessages: [...],           // when you need OpenAI chat format
 *     geminiContents: [...],           // when you need Gemini generateContent format
 *     geminiSystemInstruction: "...",  // optional Gemini system prompt
 *     temperature: 0.3,
 *     maxTokens: 800,
 *     timeoutMs: 20_000,
 *   });
 *   // result.content — raw text from the model
 *   // result.model   — resolved model name (for logging)
 */

import { logger } from "./logger.ts";
import {
  validateAiImages,
  type AiImage,
} from "./ai-image-validation.ts";
import {
  AiProvidersCoolingDownError,
  applyProviderCooldown,
  coolingDownRetryAt,
  describeAiProviderPlan,
  emptyAiProviderCooldowns,
  planAiProviders,
  type AiProviderCooldowns,
  type AiProviderName,
} from "./ai-provider-fallback.ts";

export type OpenAiMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

export type GeminiPart = { text: string };

export type GeminiResponseFormat = {
  text: {
    mimeType: string;
    schema?: Record<string, unknown>;
  };
};

export {
  MAX_AI_IMAGE_BASE64_LENGTH,
  MAX_AI_IMAGES_PER_CALL,
  validateAiImages,
  type AiImage,
} from "./ai-image-validation.ts";

export type AiProviderOptions = {
  /** Messages in OpenAI chat-completions format. Required when calling OpenAI. */
  openAiMessages?: OpenAiMessage[];
  /** Structured response format for OpenAI (e.g. { type: "json_object" }). */
  openAiResponseFormat?: Record<string, unknown>;
  /** Contents array for Gemini generateContent. Required when calling Gemini. */
  geminiContents?: Array<{ parts: GeminiPart[] }>;
  /** System instruction text for Gemini (separate from contents). */
  geminiSystemInstruction?: string;
  /** Gemini response format for generateContent. */
  geminiResponseFormat?: GeminiResponseFormat;
  /**
   * Optional inline images for vision-capable callers. Omit to keep the call
   * text-only, which is the default for every existing feature.
   */
  images?: AiImage[];
  /** Model override for this call; validated like the environment default. */
  openAiModel?: string;
  /** Model override for this call; validated like the environment default. */
  geminiModel?: string;
  /**
   * When true, prevents Gemini from silently downgrading to
   * `gemini-flash-lite-latest` on transient errors so high-precision tasks
   * (e.g. structured Arabic product extraction) either fail over to OpenAI or
   * retry the full model instead of returning truncated JSON/facts.
   */
  disableGeminiLiteFallback?: boolean;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  /** Optional caller abort signal (e.g. closed HTTP response) combined with `timeoutMs`. */
  signal?: AbortSignal;
};

export type AiProviderCallOptions = AiProviderOptions & {
  preferredProvider?: AiProviderName;
  /**
   * Attempt a provider even while it is inside its throttle cooldown. Use for
   * an explicit merchant-triggered retry, never for background workers.
   */
  ignoreProviderCooldowns?: boolean;
};

export type AiTokenUsage = {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
};

export type AiProviderResult = {
  content: string;
  model: string;
  provider: "openai" | "gemini";
  /**
   * Provider-reported token usage when the response carried it. Until Phase 0
   * this was parsed by nobody and dropped, so extraction cost could only be
   * counted in calls. Optional: callers that never read it are unaffected.
   */
  usage?: AiTokenUsage;
};

/**
 * Normalize a provider `usage` object (OpenAI snake_case or Gemini
 * `usageMetadata` camelCase) into one shape. Unknown or non-finite fields are
 * omitted rather than coerced — a fabricated zero would read as free.
 */
export function normalizeAiTokenUsage(raw: unknown): AiTokenUsage | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const pick = (...keys: string[]): number | undefined => {
    for (const key of keys) {
      const value = record[key];
      if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
        return value;
      }
    }
    return undefined;
  };
  const promptTokens = pick("prompt_tokens", "promptTokenCount", "promptTokens");
  const completionTokens = pick(
    "completion_tokens",
    "candidatesTokenCount",
    "completionTokens",
  );
  const totalTokens =
    pick("total_tokens", "totalTokenCount", "totalTokens") ??
    (promptTokens !== undefined && completionTokens !== undefined
      ? promptTokens + completionTokens
      : undefined);
  if (
    promptTokens === undefined &&
    completionTokens === undefined &&
    totalTokens === undefined
  ) {
    return undefined;
  }
  return {
    ...(promptTokens !== undefined ? { promptTokens } : {}),
    ...(completionTokens !== undefined ? { completionTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
  };
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

export function validateModelName(
  raw: string | undefined,
  fallback: string,
): string {
  const model = raw?.trim() || fallback;
  if (!/^[a-zA-Z0-9._-]+$/.test(model)) {
    throw new Error("AI_MODEL_NAME_INVALID");
  }
  return model;
}

function normalizeGeminiResponseMimeType(mimeType: string): string {
  switch (mimeType.trim().toLowerCase()) {
    case "application/json":
      return "application/json";
    case "text/plain":
      return "text/plain";
    default:
      throw new Error("GEMINI_RESPONSE_MIME_TYPE_UNSUPPORTED");
  }
}

const GEMINI_TYPE_NAMES: Record<string, string> = {
  object: "OBJECT",
  array: "ARRAY",
  string: "STRING",
  number: "NUMBER",
  integer: "INTEGER",
  boolean: "BOOLEAN",
};

/**
 * Converts standard JSON Schema (as shared with OpenAI `json_schema`) into the
 * OpenAPI 3.0 subset Gemini `generationConfig.responseSchema` accepts:
 * uppercase type names, `nullable: true` instead of `anyOf: [T, {type:"null"}]`,
 * and no `additionalProperties` / `$schema`. Map-valued properties (an object
 * schema with no fixed `properties`, e.g. `evidence_spans`) are omitted because
 * Gemini cannot express arbitrary-key maps; callers treat those as optional.
 * Returns `undefined` when the node itself must be omitted.
 */
export function toGeminiResponseSchema(
  schema: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const union = (schema.anyOf ?? schema.oneOf) as unknown;
  if (Array.isArray(union)) {
    const nonNull = union.filter(
      (branch) =>
        branch &&
        typeof branch === "object" &&
        (branch as Record<string, unknown>).type !== "null",
    );
    const hasNull = nonNull.length < union.length;
    if (hasNull && nonNull.length === 1 && nonNull[0] && typeof nonNull[0] === "object") {
      const converted = toGeminiResponseSchema({
        ...(nonNull[0] as Record<string, unknown>),
        ...(typeof schema.description === "string" ? { description: schema.description } : {}),
      });
      return converted ? { ...converted, nullable: true } : undefined;
    }
    throw new Error("GEMINI_RESPONSE_SCHEMA_UNSUPPORTED_UNION");
  }

  const rawType = schema.type;
  let nullable = schema.nullable === true;
  let typeValue: unknown = rawType;
  if (Array.isArray(typeValue)) {
    const nonNull = typeValue.filter((entry) => entry !== "null");
    nullable = nullable || nonNull.length < typeValue.length;
    typeValue = nonNull[0];
  }

  let geminiType: string | undefined;
  if (typeof typeValue === "string") {
    geminiType =
      GEMINI_TYPE_NAMES[typeValue.toLowerCase()] ??
      (Object.values(GEMINI_TYPE_NAMES).includes(typeValue.toUpperCase())
        ? typeValue.toUpperCase()
        : undefined);
    if (!geminiType) throw new Error("GEMINI_RESPONSE_SCHEMA_UNSUPPORTED_TYPE");
  }

  const out: Record<string, unknown> = {};
  if (geminiType) out.type = geminiType;
  if (nullable) out.nullable = true;
  for (const key of ["description", "format"] as const) {
    if (typeof schema[key] === "string") out[key] = schema[key];
  }
  if (Array.isArray(schema.enum)) out.enum = schema.enum;
  for (const key of ["minItems", "maxItems"] as const) {
    if (typeof schema[key] === "number") out[key] = schema[key];
  }

  if (geminiType === "OBJECT" || (!geminiType && schema.properties)) {
    const properties = schema.properties as Record<string, Record<string, unknown>> | undefined;
    if (!properties || typeof properties !== "object") {
      // Arbitrary-key map: Gemini responseSchema cannot represent it.
      return undefined;
    }
    const convertedProps: Record<string, unknown> = {};
    for (const [name, child] of Object.entries(properties)) {
      if (!child || typeof child !== "object") continue;
      const converted = toGeminiResponseSchema(child);
      if (converted) convertedProps[name] = converted;
    }
    if (Object.keys(convertedProps).length === 0) return undefined;
    out.properties = convertedProps;
    const required = Array.isArray(schema.required)
      ? schema.required.filter(
          (name): name is string => typeof name === "string" && name in convertedProps,
        )
      : [];
    if (required.length > 0) out.required = required;
    out.propertyOrdering = Object.keys(convertedProps);
  }

  if (geminiType === "ARRAY") {
    if (!schema.items || typeof schema.items !== "object" || Array.isArray(schema.items)) {
      throw new Error("GEMINI_RESPONSE_SCHEMA_ITEMS_REQUIRED");
    }
    const items = toGeminiResponseSchema(schema.items as Record<string, unknown>);
    if (!items) throw new Error("GEMINI_RESPONSE_SCHEMA_UNSUPPORTED_ITEMS");
    out.items = items;
  }

  return out;
}

export function openAiUsesMaxCompletionTokens(model: string): boolean {
  return /^(?:gpt-5|o\d)/i.test(model);
}

export function openAiRestrictsTemperature(model: string): boolean {
  if (/^o\d/i.test(model)) return true;
  // gpt-5 / gpt-5-mini / gpt-5-nano reasoning variants only accept default
  // temperature (1); `-chat` variants accept custom temperature.
  return /^gpt-5/i.test(model) && !/-chat(?:-|$)/i.test(model);
}

function isMediaUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value.replace(/[),.;!?]+$/, ""));
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase();
  return (
    /\.(?:avif|bmp|gif|heic|heif|jpe?g|m4v|mkv|mov|mp4|mpeg|mpg|png|svg|webm|webp)$/i.test(url.pathname) ||
    /(?:^|\.)((?:fbcdn\.net)|(?:cdninstagram\.com)|(?:fbsbx\.com)|(?:mmg\.whatsapp\.net))$/.test(host) ||
    /\/(?:storage\/v1\/object|product-media|whatsapp-media|media|attachments?)(?:\/|$)/i.test(url.pathname)
  );
}

function sanitizeAiText(value: string): string {
  return value
    .replace(/data:(?:image|video)\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+/gi, "[media omitted]")
    .replace(/https?:\/\/[^\s<>"']+/gi, (url) =>
      isMediaUrl(url) ? "[media link omitted]" : url,
    );
}

function textOnlyGeminiContents(
  contents: Array<{ parts: GeminiPart[] }> | undefined,
): Array<{ parts: GeminiPart[] }> {
  return (contents ?? []).map((content) => ({
    parts: content.parts.map((part) => {
      if (
        !part ||
        typeof part !== "object" ||
        typeof part.text !== "string" ||
        Object.keys(part).some((key) => key !== "text")
      ) {
        throw new Error("AI_TEXT_ONLY_CONTENT_REQUIRED");
      }
      return { text: sanitizeAiText(part.text) };
    }),
  }));
}

function textOnlyOpenAiMessages(messages: OpenAiMessage[] | undefined): OpenAiMessage[] {
  return (messages ?? []).map((message) => {
    if (!message || typeof message.content !== "string") {
      throw new Error("AI_TEXT_ONLY_CONTENT_REQUIRED");
    }
    return { ...message, content: sanitizeAiText(message.content) };
  });
}

/**
 * Appends validated inline images to the last user turn. Text parts keep going
 * through `textOnlyGeminiContents`, so a caller cannot smuggle an image in by
 * adding a key to a part: images are only accepted through `options.images`.
 */
export function geminiContentsWithImages(
  contents: Array<{ parts: GeminiPart[] }>,
  images: readonly AiImage[],
): Array<{
  parts: Array<GeminiPart | { inlineData: { mimeType: string; data: string } }>;
}> {
  if (images.length === 0) return contents;
  const target = contents.length - 1;
  return contents.map((content, index) =>
    index === target
      ? {
          parts: [
            ...content.parts,
            ...images.map((image) => ({
              inlineData: { mimeType: image.mimeType, data: image.dataBase64 },
            })),
          ],
        }
      : { parts: [...content.parts] },
  );
}

export function buildGeminiRequestBody(
  options: AiProviderOptions,
): Record<string, unknown> {
  const geminiContents = geminiContentsWithImages(
    textOnlyGeminiContents(options.geminiContents),
    validateAiImages(options.images),
  );
  const responseMimeType = options.geminiResponseFormat
    ? normalizeGeminiResponseMimeType(options.geminiResponseFormat.text.mimeType)
    : undefined;
  const responseSchema =
    options.geminiResponseFormat?.text.schema &&
    responseMimeType === "application/json"
      ? toGeminiResponseSchema(options.geminiResponseFormat.text.schema)
      : undefined;
  const body: Record<string, unknown> = {
    contents: geminiContents,
    generationConfig: {
      temperature: options.temperature ?? 0.5,
      maxOutputTokens: options.maxTokens ?? 700,
      ...(responseMimeType ? { responseMimeType } : {}),
      ...(responseSchema ? { responseSchema } : {}),
    },
  };
  if (options.geminiSystemInstruction) {
    body.systemInstruction = {
      parts: [{ text: sanitizeAiText(options.geminiSystemInstruction) }],
    };
  }
  return body;
}

/**
 * OpenAI chat body builder. Exported so the vision shape and the model pinning
 * can be asserted without a network call.
 */
export function openAiMessagesWithImages(
  messages: OpenAiMessage[],
  images: readonly AiImage[],
): Array<{ role: OpenAiMessage["role"]; content: unknown }> {
  if (images.length === 0) return messages;
  const target = messages.length - 1;
  return messages.map((message, index) =>
    index === target
      ? {
          role: message.role,
          content: [
            { type: "text", text: message.content },
            ...images.map((image) => ({
              type: "image_url",
              image_url: { url: `data:${image.mimeType};base64,${image.dataBase64}` },
            })),
          ],
        }
      : message,
  );
}

export function buildOpenAiRequestBody(
  options: AiProviderOptions,
): Record<string, unknown> {
  const model = validateModelName(
    options.openAiModel ?? process.env.OPENAI_MODEL,
    "gpt-4o-mini",
  );
  const images = validateAiImages(options.images);
  const messages = openAiMessagesWithImages(
    textOnlyOpenAiMessages(options.openAiMessages),
    images,
  );
  const tokenParam = openAiUsesMaxCompletionTokens(model)
    ? "max_completion_tokens"
    : "max_tokens";
  const body: Record<string, unknown> = {
    model,
    messages,
    ...(openAiRestrictsTemperature(model)
      ? {}
      : { temperature: options.temperature ?? 0.5 }),
    [tokenParam]: options.maxTokens ?? 700,
  };
  if (options.openAiResponseFormat) {
    body.response_format = options.openAiResponseFormat;
  }
  return body;
}

async function callOpenAI(
  options: AiProviderOptions,
): Promise<AiProviderResult> {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error("MISSING_OPENAI_KEY");
  if (!options.openAiMessages?.length)
    throw new Error("OPENAI_MESSAGES_REQUIRED");

  const body = buildOpenAiRequestBody(options);
  const model = String(body.model);

  const timeoutSignal = AbortSignal.timeout(options.timeoutMs ?? 30_000);
  const signal = options.signal
    ? AbortSignal.any([options.signal, timeoutSignal])
    : timeoutSignal;

  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal,
  });

  if (!response.ok) throw new Error(`OPENAI_HTTP_${response.status}`);

  const payload = (await response.json()) as {
    choices?: Array<{
      message?: { content?: string | null };
      finish_reason?: string | null;
    }>;
    usage?: unknown;
  };
  const choice = payload.choices?.[0];
  if (choice?.finish_reason === "length")
    throw new Error("OPENAI_INCOMPLETE_RESPONSE");
  const content = choice?.message?.content?.trim();
  if (!content) throw new Error("OPENAI_EMPTY_RESPONSE");
  return {
    content,
    model,
    provider: "openai",
    usage: normalizeAiTokenUsage(payload.usage),
  };
}

async function callGeminiModel(
  modelName: string,
  geminiKey: string,
  options: AiProviderOptions,
): Promise<{ content: string; usage?: AiTokenUsage }> {
  const geminiBody = buildGeminiRequestBody(options);

  const timeoutSignal = AbortSignal.timeout(options.timeoutMs ?? 30_000);
  const signal = options.signal
    ? AbortSignal.any([options.signal, timeoutSignal])
    : timeoutSignal;

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent`,
    {
      method: "POST",
      headers: {
        "x-goog-api-key": geminiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(geminiBody),
      signal,
    },
  );

  if (!response.ok) throw new Error(`GEMINI_HTTP_${response.status}`);

  const payload = (await response.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
      finishReason?: string;
    }>;
    usageMetadata?: unknown;
  };
  const candidate = payload.candidates?.[0];
  if (candidate?.finishReason === "MAX_TOKENS")
    throw new Error("GEMINI_INCOMPLETE_RESPONSE");
  const content = candidate?.content?.parts
    ?.map((p) => p.text ?? "")
    .join("")
    .trim();
  if (!content) throw new Error("GEMINI_EMPTY_RESPONSE");
  return { content, usage: normalizeAiTokenUsage(payload.usageMetadata) };
}

async function callGemini(
  options: AiProviderOptions,
): Promise<AiProviderResult> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error("MISSING_GEMINI_KEY");
  if (!options.geminiContents?.length && !options.geminiSystemInstruction) {
    throw new Error("GEMINI_CONTENTS_REQUIRED");
  }

  const preferredModel = validateModelName(
    options.geminiModel ?? process.env.GEMINI_MODEL,
    "gemini-2.5-flash",
  );
  const fallbackModel = "gemini-flash-lite-latest";
  const models = options.disableGeminiLiteFallback
    ? [preferredModel]
    : [...new Set([preferredModel, fallbackModel])];

  let lastError: Error = new Error("GEMINI_EMPTY_RESPONSE");
  for (const model of models) {
    if (options.signal?.aborted) {
      throw options.signal.reason instanceof Error
        ? options.signal.reason
        : new DOMException("The operation was aborted.", "AbortError");
    }
    try {
      const { content, usage } = await callGeminiModel(model, key, options);
      return { content, model, provider: "gemini", usage };
    } catch (error) {
      if (options.signal?.aborted) throw error;
      lastError =
        error instanceof Error ? error : new Error("GEMINI_REQUEST_FAILED");
      const retryable =
        lastError.name === "TypeError" ||
        lastError.name === "TimeoutError" ||
        lastError.message === "GEMINI_EMPTY_RESPONSE" ||
        lastError.message === "GEMINI_INCOMPLETE_RESPONSE" ||
        /GEMINI_HTTP_(404|429|500|502|503|504)/.test(lastError.message);
      if (model !== models.at(-1) && retryable) {
        logger.warn(
          {
            failedModel: model,
            reason: lastError.message,
          },
          "Gemini model unavailable; trying fallback",
        );
        continue;
      }
      throw lastError;
    }
  }
  throw lastError;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Process-wide throttle state. A provider that answers `429` (or rejects the
 * key) is not asked again until its cooldown expires, so a queue of fifty jobs
 * costs one failed request instead of fifty.
 */
const providerCooldowns: AiProviderCooldowns = { ...emptyAiProviderCooldowns };
const lastProviderFailure: Partial<Record<AiProviderName, string>> = {};

/** Clears the throttle state. Used by tests and by an operator retry endpoint. */
export function resetAiProviderCooldowns(): void {
  providerCooldowns.openai = 0;
  providerCooldowns.gemini = 0;
  delete lastProviderFailure.openai;
  delete lastProviderFailure.gemini;
}

/** Read-only view of the throttle state, for diagnostics endpoints and tests. */
export function aiProviderCooldownSnapshot(now: number = Date.now()): Record<
  AiProviderName,
  { coolingDown: boolean; remainingMs: number; lastReason: string | null }
> {
  const snapshot = (provider: AiProviderName) => ({
    coolingDown: providerCooldowns[provider] > now,
    remainingMs: Math.max(0, providerCooldowns[provider] - now),
    lastReason: lastProviderFailure[provider] ?? null,
  });
  return { openai: snapshot("openai"), gemini: snapshot("gemini") };
}

const providerCallers: Record<
  AiProviderName,
  (options: AiProviderOptions) => Promise<AiProviderResult>
> = {
  openai: callOpenAI,
  gemini: callGemini,
};

/**
 * Calls the configured AI provider (OpenAI first, Gemini as fallback).
 * The caller can force a specific provider by passing `preferredProvider`,
 * which is honoured unless that provider is inside its throttle cooldown.
 */
export async function callAiProvider(
  options: AiProviderCallOptions,
): Promise<AiProviderResult> {
  const now = Date.now();
  const plan = planAiProviders({
    openAiKeyPresent: Boolean(process.env.OPENAI_API_KEY),
    geminiKeyPresent: Boolean(process.env.GEMINI_API_KEY),
    preferredProvider: options.preferredProvider,
    cooldowns: providerCooldowns,
    now,
    ignoreCooldowns: options.ignoreProviderCooldowns,
  });

  if (plan.order.length === 0) {
    if (
      plan.skipped.length === 2 &&
      plan.skipped.every((item) => item.reason === "MISSING_KEY")
    ) {
      throw new Error("MISSING_AI_PROVIDER_KEY");
    }
    // Everything that has a key is throttled: surface the reason that put it
    // there so existing error-to-message mapping keeps working.
    const throttled = plan.skipped.find((item) =>
      item.reason.startsWith("COOLING_DOWN"),
    );
    const reason = throttled
      ? lastProviderFailure[throttled.provider]
      : undefined;
    logger.warn(
      { plan: describeAiProviderPlan(plan) },
      "No AI provider attempted; all configured providers are cooling down",
    );
    const retryAtMs = coolingDownRetryAt(plan, providerCooldowns, now);
    if (retryAtMs !== null) {
      throw new AiProvidersCoolingDownError(reason ?? "AI_PROVIDER_COOLING_DOWN", retryAtMs);
    }
    throw new Error(reason ?? "AI_PROVIDER_COOLING_DOWN");
  }

  if (plan.skipped.length) {
    logger.info(
      { plan: describeAiProviderPlan(plan) },
      "AI provider plan adjusted",
    );
  }

  let lastError: Error = new Error("AI_PROVIDER_UNAVAILABLE");
  for (const provider of plan.order) {
    if (options.signal?.aborted) {
      throw options.signal.reason instanceof Error
        ? options.signal.reason
        : new DOMException("The operation was aborted.", "AbortError");
    }
    try {
      return await providerCallers[provider](options);
    } catch (error) {
      if (options.signal?.aborted) {
        throw error;
      }
      lastError =
        error instanceof Error ? error : new Error("AI_PROVIDER_REQUEST_FAILED");
      lastProviderFailure[provider] = lastError.message;
      const remaining = plan.order.slice(plan.order.indexOf(provider) + 1);
      Object.assign(
        providerCooldowns,
        applyProviderCooldown(providerCooldowns, provider, lastError.message, Date.now()),
      );
      if (remaining.length === 0) throw lastError;
      logger.warn(
        {
          provider,
          reason: lastError.message,
          next: remaining[0],
          cooldownRemainingMs: Math.max(0, providerCooldowns[provider] - Date.now()),
        },
        "AI provider failed; trying fallback",
      );
    }
  }
  throw lastError;
}
