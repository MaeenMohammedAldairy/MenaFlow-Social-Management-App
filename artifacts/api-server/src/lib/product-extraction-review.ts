/**
 * product-extraction-review.ts
 *
 * One rule for «does this suggestion still need a person, and why».
 *
 * The answer used to be computed twice and differently: the server decided
 * whether a row could become a draft, while the mobile app decided — from its
 * own reading of the same fields — whether to offer «اعتماد سريع» and what
 * sentence to put on the card. The two drifted until a card could promise a
 * one-tap approval the server would refuse, and a generic «تحقّق من البيانات»
 * stood in for every reason a row was waiting.
 *
 * This module owns the rule. The server computes the reasons and sends them
 * with every suggestion; the app shows them and offers quick approval only when
 * the server says there is nothing left to answer.
 *
 * Pure: no database, no model, no side effects.
 */

import {
  productExtractionMediaStateMessage,
  type ProductExtractionMediaState,
} from "./product-extraction-media-policy.ts";

export type ProductReviewField =
  | "name"
  | "price"
  | "currency"
  | "availability"
  | "variant"
  | "media"
  | "description"
  | "source"
  | "sku"
  | "category";

export type ProductReviewReasonCode =
  | "possible_duplicate"
  | "missing_name"
  | "missing_price"
  | "price_unquoted"
  | "price_ambiguous"
  | "choose_variant"
  | "variant_unverified"
  | "missing_currency"
  | "currency_from_country"
  | "missing_availability"
  | "vision_unverified"
  | "media_unreadable"
  | "media_partial"
  | "media_pending"
  | "media_lost"
  | "missing_description"
  | "customer_sender"
  | "generated_sku"
  | "missing_category";

export type ProductReviewReason = {
  code: ProductReviewReasonCode;
  /** The sentence the merchant reads, in their language. */
  message: string;
  /** Which answer the merchant gives; `null` when there is nothing to fill. */
  field: ProductReviewField | null;
  /** True while the draft cannot be created with one tap until this is answered. */
  blocking: boolean;
};

export type ProductReviewInput = {
  classification: string;
  status: string;
  extractedData: {
    name?: string | null;
    category?: string | null;
    description?: string | null;
    price?: string | null;
    currency?: string | null;
    availability?: string | null;
    priceStatus?: string | null;
    priceOptions?: unknown;
    variants?: unknown;
    unverifiedVariants?: boolean;
    currencyDerivedFromCountry?: boolean | null;
    generated_sku?: boolean | null;
  };
  senderRole?: string | null;
  mediaState?: string | null;
  /** Whether every stored source media row could be previewed. */
  sourceMediaPreviewsComplete?: boolean | null;
  /** How many source media rows can be attached to the product. */
  sourceMediaCount?: number;
  /** Image text is model-transcribed, not independently verified. */
  visionUsed?: boolean;
};

function reason(
  code: ProductReviewReasonCode,
  message: string,
  field: ProductReviewField | null,
  blocking: boolean,
): ProductReviewReason {
  return { code, message, field, blocking };
}

function variantCount(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

function mediaReason(
  code: "media_partial" | "media_pending" | "media_lost",
  state: ProductExtractionMediaState,
): ProductReviewReason {
  return reason(code, productExtractionMediaStateMessage(state), "media", true);
}

/**
 * Every reason a suggestion is waiting for a person, most urgent first.
 *
 * A `not_product` row has nothing to approve and returns no reasons: the card
 * already says the message held no product, and a list of missing fields under
 * it would describe a product that does not exist.
 */
export function productReviewReasons(
  input: ProductReviewInput,
): ProductReviewReason[] {
  if (input.classification !== "product") return [];
  const data = input.extractedData;
  const reasons: ProductReviewReason[] = [];

  if (input.status === "possible_duplicate") {
    reasons.push(
      reason(
        "possible_duplicate",
        "قارن بمنتج موجود قبل إنشاء مسودة جديدة.",
        "source",
        true,
      ),
    );
  }

  const hasPrice = Boolean(data.price?.trim());
  const variants = variantCount(data.variants);
  const hasSeveralPrices =
    Array.isArray(data.priceOptions) && data.priceOptions.length > 1;

  if (!data.name?.trim()) {
    reasons.push(
      reason("missing_name", "اسم المنتج غير مستخرج — اكتبه قبل الحفظ.", "name", true),
    );
  }

  if (data.unverifiedVariants) {
    reasons.push(reason("variant_unverified", "تعذّر إثبات سعر بعض الأحجام من الاقتباس — راجع المصدر وعدّل السعر في المحرر.", "price", true));
  }

  if (variants > 1) {
    // Sizes with their own prices: there is no single price to approve, and the
    // product is not one product.
    reasons.push(
      reason(
        "choose_variant",
        "للمنتج أكثر من حجم ولكل حجم سعره — اختر الحجم.",
        "variant",
        true,
      ),
    );
  } else if (!hasPrice) {
    reasons.push(
      reason("missing_price", "السعر غير مستخرج — اكتبه أو اختره من الرسالة.", "price", true),
    );
  } else if (data.priceStatus === "ambiguous" || hasSeveralPrices) {
    reasons.push(
      reason("price_ambiguous", "ذُكر أكثر من سعر — اختر السعر المعتمد.", "price", true),
    );
  } else if (data.priceStatus !== "confirmed") {
    reasons.push(
      reason(
        "price_unquoted",
        "السعر مكتوب في الرسالة دون ما يثبّت أنه السعر — أكّده.",
        "price",
        true,
      ),
    );
  }

  if (hasPrice || variants > 1) {
    if (!data.currency?.trim()) {
      reasons.push(
        reason("missing_currency", "حدّد عملة السعر.", "currency", true),
      );
    } else if (data.currencyDerivedFromCountry) {
      reasons.push(
        reason(
          "currency_from_country",
          "العملة مستنتجة من دولة المتجر — أكّدها.",
          "currency",
          true,
        ),
      );
    }
  }

  if (!data.availability || data.availability === "unknown") {
    reasons.push(
      reason("missing_availability", "حدّد حالة التوفر.", "availability", true),
    );
  }

  /*
   * Advisory, not blocking (owner decision 2026-12-24).
   *
   * It used to gate the one-tap save, and 72% of a real queue (205 of 285 rows)
   * carried it — so the card's whole promise, "answer a question or two and the
   * draft is saved", was unreachable for most rows, every time. The step it
   * gates creates a *draft*: nothing publishes before the merchant verifies the
   * product (`verifiedAt` gates publication, not this), and the photos travel
   * with the draft into the editor. The sentence still says what happened and
   * what to check; it no longer claims the merchant must leave the card for it.
   */
  if (input.visionUsed) {
    reasons.push(
      reason(
        "vision_unverified",
        "قُرئت الصور آليًا — راجع الصور والبيانات في المسودة قبل تفعيلها.",
        "source",
        false,
      ),
    );
  }

  if (input.sourceMediaPreviewsComplete !== true) {
    reasons.push(
      reason(
        "media_unreadable",
        "بعض وسائط المصدر لا يمكن عرضها — راجعها قبل الحفظ.",
        "media",
        true,
      ),
    );
  }
  if (input.mediaState === "partial") {
    reasons.push(mediaReason("media_partial", "partial"));
  } else if (input.mediaState === "pending") {
    reasons.push(mediaReason("media_pending", "pending"));
  } else if (input.mediaState === "lost") {
    reasons.push(mediaReason("media_lost", "lost"));
  }

  if (!data.description?.trim()) {
    reasons.push(
      reason("missing_description", "الوصف غير مستخرج.", "description", false),
    );
  }
  if (input.senderRole === "customer") {
    reasons.push(
      reason(
        "customer_sender",
        "الرسالة من عميل لا من التاجر — تحقّق من البيانات.",
        "source",
        false,
      ),
    );
  }
  if (data.generated_sku) {
    reasons.push(
      reason(
        "generated_sku",
        "رقم المنتج مُولّد آلياً — راجعه قبل الحفظ.",
        "sku",
        false,
      ),
    );
  }
  // Advisory only (owner decision 2026-12-21): a classified product is a
  // draft, not a published catalog entry, and the merchant can classify it
  // in the editor. Blocking the one-tap save over a missing category would
  // make the quick path useless for the draft-heavy flow the product wants,
  // so this reason informs without ever gating.
  if (!data.category?.trim()) {
    reasons.push(
      reason(
        "missing_category",
        "التصنيف غير محدّد — يمكنك إضافته من تعديل المسودة.",
        "category",
        false,
      ),
    );
  }
  return reasons;
}

/**
 * Whether one tap may create the draft. Every blocking reason is an answer only
 * the merchant has: a price he has not confirmed, a currency the country
 * guessed, an availability nobody stated, photos that were not all read.
 */
export function canQuickApproveProductSuggestion(
  input: ProductReviewInput,
): boolean {
  if (input.classification !== "product" || input.status !== "review") {
    return false;
  }
  return !productReviewReasons(input).some((item) => item.blocking);
}

/**
 * The stricter subset the bulk action may take: a complete catalog product with
 * at least one source photo or video to attach, and no size to choose.
 */
export function canBulkApproveProductSuggestion(
  input: ProductReviewInput,
): boolean {
  return (
    canQuickApproveProductSuggestion(input) &&
    (input.sourceMediaCount ?? 0) > 0 &&
    variantCount(input.extractedData.variants) === 0
  );
}
