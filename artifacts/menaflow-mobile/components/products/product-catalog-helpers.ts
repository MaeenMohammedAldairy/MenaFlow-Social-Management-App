import {
  draftFromExtraction,
  type ProductDraft,
} from "@/hooks/use-product-editor-workflow";
import type { ProductExtractionSuggestion } from "@/lib/product-catalog-api";
import { reviewSourcePreviews } from "@/lib/product-review-editor-media";
import { formatUserErrorMessage } from "@/lib/user-error-message";

export const MAX_SELECTED_PRODUCTS = 50;

export const senderRoleLabels: Record<
  "all" | "merchant" | "customer" | "unknown",
  string
> = {
  all: "كل المصادر",
  merchant: "التاجر",
  customer: "العميل",
  unknown: "غير معروف",
};

/**
 * The draft a one-tap approval creates from a suggestion (always a draft; the
 * server refuses any other status on this endpoint).
 */
export function catalogDraftFromSuggestion(
  suggestion: ProductExtractionSuggestion,
): ProductDraft {
  return {
    ...draftFromExtraction(suggestion),
    mediaUrls: reviewSourcePreviews(suggestion.sources).map(
      (preview) => preview.id,
    ),
  };
}

export const NOT_PRODUCT_FILTER_NOTE =
  "رسائل لم يجد فيها الاستخراج منتجًا، وليست عمل مراجعة. راجعها عند الحاجة فقط.";

export function catalogLoadErrorMessage(error: unknown): string {
  return formatUserErrorMessage(
    error,
    "تعذر تحميل بيانات المنتجات. تحقق من اتصال الإنترنت ثم أعد المحاولة.",
  );
}
