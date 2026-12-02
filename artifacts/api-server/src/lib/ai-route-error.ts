/**
 * Shared merchant-facing Arabic classification for AI upstream errors across
 * auto-reply and product-extraction routes.
 *
 * Technical failure reasons stay in server logs — never expose vendor names
 * (OpenAI/Gemini), internal service names, or raw provider HTTP codes to users.
 */
export function classifyAiRouteError(
  error: unknown,
  fallbackMessage = "تعذّر إكمال طلب الذكاء الاصطناعي الآن. أعد المحاولة بعد قليل.",
): { status: 502 | 503; message: string; reason: string } {
  const reason =
    error instanceof Error && error.message.trim()
      ? error.message.trim()
      : "AI_REQUEST_FAILED";

  if (reason.startsWith("MISSING_")) {
    return {
      status: 503,
      message:
        "خدمة الذكاء الاصطناعي غير متاحة حاليًا. تواصل مع الدعم الفني أو حاول لاحقًا.",
      reason,
    };
  }

  if (/HTTP_(401|403)/.test(reason)) {
    return {
      status: 502,
      message:
        "تعذّر التحقق من صلاحية خدمة الذكاء الاصطناعي حاليًا. حاول لاحقًا أو تواصل مع الدعم الفني.",
      reason,
    };
  }

  if (/HTTP_429/.test(reason)) {
    return {
      status: 502,
      message:
        "تشهد خدمة الذكاء الاصطناعي ضغطًا مؤقتًا الآن. أعد المحاولة بعد قليل.",
      reason,
    };
  }

  if (/HTTP_5\d\d/.test(reason)) {
    return {
      status: 502,
      message:
        "خدمة الذكاء الاصطناعي غير متاحة مؤقتًا. أعد المحاولة بعد قليل.",
      reason,
    };
  }

  if (/fetch failed|NETWORK|TIMEOUT|TimeoutError|AbortError/i.test(reason)) {
    return {
      status: 502,
      message:
        "تعذّر الاتصال بخدمة الذكاء الاصطناعي حاليًا. أعد المحاولة بعد قليل.",
      reason,
    };
  }

  if (/INCOMPLETE_RESPONSE/.test(reason)) {
    return {
      status: 502,
      message:
        "لم يكتمل الرد من خدمة الذكاء الاصطناعي، لذلك لم يُعتمد. أعد المحاولة.",
      reason,
    };
  }

  if (reason.startsWith("PRODUCT_EXTRACTION_")) {
    return {
      status: 502,
      message:
        "تعذّر التحقق من البيانات المستخرجة. أعد المحاولة أو أدخل البيانات يدويًا.",
      reason,
    };
  }

  return {
    status: 502,
    message: fallbackMessage,
    reason,
  };
}

/**
 * Cleans accidental markdown code fences or outer quotation marks that LLMs
 * occasionally wrap around generated Arabic social post copy.
 */
export function sanitizeAiGeneratedPostDraft(raw: string): string {
  let text = raw.trim();
  const fenced = text.match(/^```(?:[a-zA-Z0-9_-]+)?\s*\n([\s\S]*?)\n?```$/);
  if (fenced) {
    text = fenced[1].trim();
  }
  if (
    (text.startsWith('"') && text.endsWith('"')) ||
    (text.startsWith("«") && text.endsWith("»")) ||
    (text.startsWith("“") && text.endsWith("”"))
  ) {
    const unwrapped = text.slice(1, -1).trim();
    if (unwrapped.length > 0) {
      text = unwrapped;
    }
  }
  return text;
}
