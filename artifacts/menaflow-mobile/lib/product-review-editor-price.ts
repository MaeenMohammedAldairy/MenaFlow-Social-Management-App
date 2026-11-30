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
