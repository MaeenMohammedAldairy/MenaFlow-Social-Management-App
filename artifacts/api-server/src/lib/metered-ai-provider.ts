import { planQuotaApproaching } from "./quota-alert-policy.ts";
import {
  callAiProvider,
  type AiProviderCallOptions,
  type AiProviderOptions,
  type AiProviderResult,
} from "./ai-provider.ts";

/**
 * Read-only per-provider throttle snapshot (strict plan Phase 6 provider
 * isolation). Re-exported here because routes may not import the dispatcher
 * directly; a snapshot charges no quota and calls no model.
 */
export { aiProviderCooldownSnapshot } from "./ai-provider.ts";

/**
 * One text conversation, in both providers' shapes.
 *
 * Every feature that asks the model something in prose — the two automatic
 * replies and the Meta understanding step, product extraction with and without
 * images, the marketing draft, the writing assistant — hands the same pair to
 * OpenAI as two messages and to Gemini as a system instruction plus one user
 * turn. Seven call sites spelled that out separately, which is seven places
 * for the two providers to be told different things.
 *
 * It lives here rather than beside the provider because the lint rule keeps
 * `ai-provider.ts` closed to value imports: this module is the one every metered
 * caller already imports.
 */
export function textAiProviderOptions(input: {
  system: string;
  user: string;
}): Pick<
  AiProviderOptions,
  "openAiMessages" | "geminiContents" | "geminiSystemInstruction"
> {
  return {
    openAiMessages: [
      { role: "system", content: input.system },
      { role: "user", content: input.user },
    ],
    geminiContents: [{ parts: [{ text: input.user }] }],
    geminiSystemInstruction: input.system,
  };
}

export class SubscriptionAiQuotaError extends Error {
  readonly used: number;
  readonly limit: number;

  constructor(used: number, limit: number) {
    super("SUBSCRIPTION_LIMIT_REACHED:aiGenerations");
    this.name = "SubscriptionAiQuotaError";
    this.used = used;
    this.limit = limit;
  }
}

/**
 * What the caller does with an answer before it is worth a unit: it returns
 * normally when the answer is usable, or throws when it is not.
 */
export type AiProviderGuard = (result: AiProviderResult) => void | Promise<void>;

export type AiCallPurpose = "content" | "auto_reply" | "product_extraction" | "vision_grouping";

export { resolveVisionGroupingMaxQuotaShare } from "./entitlements.ts";

export async function callMeteredAiProvider(
  workspaceId: string,
  options: AiProviderCallOptions,
  guard?: AiProviderGuard,
  callMeta?: { purpose?: AiCallPurpose },
): Promise<AiProviderResult> {
  const {
    consumeSubscriptionUsage,
    releaseSubscriptionUsage,
    notifyQuotaApproaching,
  } = await import("./subscriptions.ts");
  const purpose = callMeta?.purpose ?? "content";
  const quota = await consumeSubscriptionUsage(
    workspaceId,
    "aiGenerations",
    { purpose },
  );
  if (!quota.allowed) {
    throw new SubscriptionAiQuotaError(quota.used, quota.limit);
  }

  try {
    const result = await callAiProvider(options);
    // The unit buys a usable answer, not a round-trip. A caller whose answer is
    // refused — a draft naming the wrong price, a post too long for Instagram,
    // JSON that will not parse — raises from here, and the refund happens in the
    // same period the charge was taken from. Guarding outside this function
    // cannot do that: the period key is only known here.
    await guard?.(result);
    if (planQuotaApproaching(quota.used, quota.planLimit)) {
      await notifyQuotaApproaching(workspaceId, "aiGenerations");
    }
    return result;
  } catch (error) {
    await releaseSubscriptionUsage(
      workspaceId,
      "aiGenerations",
      quota.periodKey,
      purpose,
    );
    throw error;
  }
}
