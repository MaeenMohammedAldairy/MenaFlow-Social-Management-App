import {
  GenerateAiContentBody,
  GenerateAiContentResponse,
} from "@workspace/api-zod";
import { Router, type IRouter } from "express";
import { requestOwnerId } from "../lib/owner-access";
import { requireWorkspace, requestWorkspaceId } from "../lib/workspace-context";
import {
  callMeteredAiProvider,
  SubscriptionAiQuotaError,
  textAiProviderOptions,
} from "../lib/metered-ai-provider.ts";
import {
  errorPayload,
  errorStatus,
  subscriptionDenial,
} from "../lib/subscription-denial.ts";
import {
  classifyAiRouteError,
  sanitizeAiGeneratedPostDraft,
} from "../lib/ai-route-error.ts";

const router: IRouter = Router();

const toneLabels: Record<string, string> = {
  professional: "احترافي وواضح",
  friendly: "ودود وقريب من الجمهور",
  promotional: "تسويقي من دون مبالغة",
  concise: "مختصر ومباشر",
};

function buildPrompt(input: {
  idea: string;
  businessContext?: string;
  tone: string;
  channel: string;
}): string {
  const platformLimit =
    input.channel === "whatsapp"
      ? "اجعله مناسباً لرسالة واتساب قصيرة."
      : input.channel === "instagram"
        ? "اجعله مناسباً لمنشور إنستغرام مع افتتاحية جذابة."
        : "اجعله مناسباً لمنشور فيسبوك واضح ومفيد.";

  return [
    "اكتب مسودة منشور تسويقي بالعربية الفصحى السهلة، لجمهور عربي في منطقة الشرق الأوسط وشمال أفريقيا.",
    "اكتب نص المنشور فقط، من دون شرح أو علامات تنسيق أو ادعاءات غير مذكورة.",
    "لا تختلق أسعارًا أو خصومات أو روابط أو أرقام تواصل غير مذكورة في الفكرة أو معلومات النشاط.",
    platformLimit,
    `النبرة: ${toneLabels[input.tone] ?? toneLabels.professional}.`,
    `الفكرة: ${input.idea.trim()}`,
    input.businessContext?.trim()
      ? `معلومات النشاط: ${input.businessContext.trim()}`
      : "",
  ]
    .filter(Boolean)
    .join("\n");
}


router.post("/ai/content", requireWorkspace, async (req, res): Promise<void> => {
  const userId = requestOwnerId(req);
  if (!userId) {
    res.status(401).json({ error: "سجّل الدخول أولاً." });
    return;
  }

  const parsed = GenerateAiContentBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "تحقق من الفكرة والقناة والنبرة المختارة." });
    return;
  }

  const workspaceId = requestWorkspaceId(req);
  const { idea, businessContext, provider, tone, channel } = parsed.data;
  const prompt = buildPrompt({ idea, businessContext, tone, channel });
  const abortController = new AbortController();
  const handleClose = () => {
    if (!res.writableEnded) abortController.abort();
  };
  res.on("close", handleClose);
  try {
    let draft: ReturnType<typeof GenerateAiContentResponse.parse> | undefined;
    await callMeteredAiProvider(workspaceId, {
      preferredProvider: provider === "gemini" ? "gemini" : undefined,
      ...textAiProviderOptions({
        system: "أنت مساعد كتابة تسويقية. التزم بالتعليمات واكتب بالعربية فقط.",
        user: prompt,
      }),
      temperature: 0.7,
      maxTokens: 700,
      timeoutMs: 30_000,
      signal: abortController.signal,
    }, (generated) => {
      // Validate the actual response inside the refundable reservation.
      abortController.signal.throwIfAborted();
      const content = sanitizeAiGeneratedPostDraft(generated.content);
      if (!content) throw new Error("AI_EMPTY_RESPONSE");
      draft = GenerateAiContentResponse.parse({
        content,
        provider: generated.provider,
        model: generated.model,
      });
    });
    if (abortController.signal.aborted || res.writableEnded) return;
    res.json(draft);
  } catch (error) {
    if (abortController.signal.aborted || res.writableEnded) return;
    if (error instanceof SubscriptionAiQuotaError) {
      const denial = subscriptionDenial("aiGenerations", {
        used: error.used,
        limit: error.limit,
      });
      res.status(denial.status).json(denial.body);
      return;
    }
    const message = error instanceof Error ? error.message : "";
    if (message.startsWith("AI model")) {
      const code = "AI_MODEL_NAME_INVALID";
      req.log.warn({ provider, reason: "model_config" }, "AI content generation failed");
      res.status(errorStatus(code)).json(
        errorPayload(
          code,
          "إعداد نموذج الذكاء الاصطناعي غير صالح. راجع إعدادات الخدمة.",
        ),
      );
      return;
    }
    const classified = classifyAiRouteError(
      error,
      "تعذّر إنشاء المحتوى الآن. أعد المحاولة بعد قليل.",
    );
    const code = classified.reason.startsWith("MISSING_")
      ? "MISSING_AI_PROVIDER_KEY"
      : "AI_PROVIDER_ERROR";
    req.log.warn(
      { provider, reason: classified.reason },
      "AI content generation failed",
    );
    res
      .status(classified.status)
      .json(errorPayload(code, classified.message));
  } finally {
    res.off("close", handleClose);
  }
});

export default router;
