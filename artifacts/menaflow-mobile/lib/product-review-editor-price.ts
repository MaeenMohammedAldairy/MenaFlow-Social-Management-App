/** Keep an extracted number visible even when its currency needs review. */
export function extractionEditorPrice(candidate: {
  price?: string | null;
  currency?: string | null;
}): { price: string | null; currency: string | null } {
  return { price: candidate.price ?? null, currency: candidate.currency ?? null };
}

/** Cases that need a merchant correction before creating the product draft. */
export function extractionRequiresEditor(suggestion: {
  status: string;
  extractedData: { name: string | null; price: string | null; currency: string | null };
}): boolean {
  const { name, price, currency } = suggestion.extractedData;
  return suggestion.status === "possible_duplicate" || !name?.trim() || Boolean(price && !currency?.trim());
}

/** Give the merchant a decision, not a confidence score. */
export function extractionReviewDecision(suggestion: Parameters<typeof extractionRequiresEditor>[0]): string {
  const { name, price, currency } = suggestion.extractedData;
  if (suggestion.status === "possible_duplicate") return "قارن بمنتج موجود قبل إنشاء مسودة جديدة.";
  if (!name?.trim()) return "أكمل اسم المنتج.";
  if (price && !currency?.trim()) return "حدّد عملة السعر.";
  if (!price?.trim()) return "السعر غير مستخرج؛ راجع المصدر قبل اعتماد المنتج.";
  return "تحقّق من البيانات قبل حفظ المسودة.";
}

type Suggestion = Parameters<typeof extractionReviewDecision>[0] & { classification: string };

export function productReviewSummary(suggestion: Suggestion, amount: string | null) {
  if (suggestion.classification !== "product") {
    return { title: "لم يُستخرج منتج من الرسالة", price: null, decision: null, action: "عرض التفاصيل" };
  }
  const { name, currency } = suggestion.extractedData;
  const requiresReview = suggestion.status === "review" || suggestion.status === "possible_duplicate";
  return {
    title: name?.trim() || "اقتراح منتج بدون اسم",
    price: amount ? `${amount}${currency?.trim() ? "" : " · العملة غير مذكورة"}` : "السعر غير مستخرج",
    decision: requiresReview ? extractionReviewDecision(suggestion) : null,
    action: suggestion.status === "possible_duplicate"
      ? "مقارنة بمنتج موجود"
      : requiresReview ? "مراجعة الاقتراح" : "عرض التفاصيل",
  };
}

export type ReviewQueueSuggestion = {
  classification: string;
  status: string;
  sourceMediaPreviewsComplete?: boolean;
  mediaState?: string | null;
  extractedData: {
    name: string | null;
    price: string | null;
    currency: string | null;
    availability?: string | null;
    priceStatus?: string | null;
    priceOptions?: unknown;
  };
  sources?: ReadonlyArray<{
    mediaPreviews?: ReadonlyArray<unknown>;
  }>;
};

/**
 * The exact condition the expanded card uses to offer "اعتماد سريع في الكتالوج".
 * Keep this the single source of truth for both the card and the queue summary.
 */
export function canQuickApproveProductSuggestion(
  suggestion: ReviewQueueSuggestion,
): boolean {
  return (
    suggestion.classification === "product" &&
    suggestion.status === "review" &&
    !extractionRequiresEditor(suggestion) &&
    suggestion.sourceMediaPreviewsComplete === true &&
    Boolean(suggestion.extractedData.name?.trim())
  );
}

/**
 * A stricter subset for the one-tap queue action. Quick approval may legitimately
 * leave an unknown availability or an empty price for the merchant to finish
 * later, but a row advertised as "ready for bulk approval" must not: it should
 * describe a complete catalog product, with a grounded single price, a currency,
 * an availability answer, and at least one source photo/video that can be
 * attached. An ambiguous or unquoted price stays a human decision.
 */
export function canBulkApproveProductSuggestion(
  suggestion: ReviewQueueSuggestion,
): boolean {
  if (!canQuickApproveProductSuggestion(suggestion)) return false;
  const { price, currency, availability, priceStatus, priceOptions } =
    suggestion.extractedData;
  const hasMedia = (suggestion.sources ?? []).some(
    (source) => (source.mediaPreviews?.length ?? 0) > 0,
  );
  const hasSeveralPrices = Array.isArray(priceOptions) && priceOptions.length > 1;
  const mediaWasRead =
    !suggestion.mediaState ||
    suggestion.mediaState === "included" ||
    suggestion.mediaState === "not_applicable";
  return (
    Boolean(price?.trim()) &&
    Boolean(currency?.trim()) &&
    priceStatus === "confirmed" &&
    !hasSeveralPrices &&
    Boolean(availability && availability !== "unknown") &&
    hasMedia &&
    mediaWasRead
  );
}

export function bulkApprovableProductSuggestions<T extends ReviewQueueSuggestion>(
  suggestions: readonly T[],
): T[] {
  return suggestions.filter(canBulkApproveProductSuggestion);
}
