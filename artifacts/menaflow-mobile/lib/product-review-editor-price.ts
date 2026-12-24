/**
 * What the review card needs to decide about a suggestion.
 *
 * The rules themselves live on the server (`product-extraction-review.ts`): it
 * sends `reviewReasons`, `canQuickApprove` and `canBulkApprove` with every
 * suggestion. The app used to re-derive the same three things from its own
 * reading of the fields, and the two drifted until a card offered a one-tap
 * approval the server would refuse and put a generic «تحقّق من البيانات» on
 * every waiting row. What is left here is the part that is presentation: which
 * sentence the compact card shows, and reading the server's answers.
 */

/** Keep an extracted number visible even when its currency needs review. */
export function extractionEditorPrice(candidate: {
  price?: string | null;
  currency?: string | null;
}): { price: string | null; currency: string | null } {
  return { price: candidate.price ?? null, currency: candidate.currency ?? null };
}

export type ReviewReason = {
  code: string;
  message: string;
  field: string | null;
  blocking: boolean;
};

export type ReviewQueueSuggestion = {
  classification: string;
  status: string;
  /** The server's answers. Absent on a row cached before the server sent them. */
  canQuickApprove?: boolean;
  canBulkApprove?: boolean;
  reviewReasons?: readonly ReviewReason[];
  extractedData: {
    name: string | null;
    price: string | null;
    currency: string | null;
    priceLabel?: string | null;
    variants?: readonly unknown[];
  };
};

/** The first question only the merchant can answer, or `null` when there is none. */
export function firstBlockingReviewReason(
  suggestion: Pick<ReviewQueueSuggestion, "reviewReasons">,
): ReviewReason | null {
  return suggestion.reviewReasons?.find((reason) => reason.blocking) ?? null;
}

/**
 * Whether one tap may create the draft. This is the server's decision; a row
 * without it (an older cached page) is not offered the action.
 */
export function canQuickApproveProductSuggestion(
  suggestion: ReviewQueueSuggestion,
): boolean {
  return suggestion.canQuickApprove === true;
}

/** The stricter subset the bulk action may take, again as the server decided it. */
export function canBulkApproveProductSuggestion(
  suggestion: ReviewQueueSuggestion,
): boolean {
  return suggestion.canBulkApprove === true;
}

export function bulkApprovableProductSuggestions<T extends ReviewQueueSuggestion>(
  suggestions: readonly T[],
): T[] {
  return suggestions.filter(canBulkApproveProductSuggestion);
}

/** The questions a review card can ask and answer on the spot. */
export const CARD_ANSWERABLE_FIELDS: readonly string[] = [
  "currency",
  "availability",
  "variant",
  "price",
];

/**
 * Price reasons a single box can answer.
 *
 * `variant_unverified` also carries `field: "price"`, but it means the *sizes*
 * have prices nobody proved — one number typed into one box would overwrite a
 * per-size price list. Those rows go to the editor, where each size is edited
 * beside its own quote.
 */
const CARD_ANSWERABLE_PRICE_CODES: ReadonlySet<string> = new Set([
  "missing_price",
  "price_ambiguous",
  "price_unquoted",
]);

function cardCanAnswerField(reason: { code: string; field: string | null }) {
  if (!reason.field) return false;
  if (!CARD_ANSWERABLE_FIELDS.includes(reason.field)) return false;
  if (reason.field === "price") return CARD_ANSWERABLE_PRICE_CODES.has(reason.code);
  return true;
}

/**
 * How far one card is from a saved draft, in one word.
 *
 * The collapsed card could say what was missing («يحتاج قرارك: العملة») but
 * never whether the answer was one tap away or a trip to the editor — so a
 * merchant scanning 285 rows had to open each one to learn which kind of row it
 * was. This is the server's own flags read back, not a second opinion:
 * `canQuickApprove` first, then whether every remaining question is one the
 * card itself can ask.
 */
export type ReviewCardReadiness = "approve" | "answer" | "editor" | "other";

export function reviewCardReadiness(
  suggestion: ReviewQueueSuggestion,
): ReviewCardReadiness {
  // Only an open product row can become a draft from here; an update proposal,
  // a duplicate or a decided row is some other piece of work.
  if (suggestion.classification !== "product") return "other";
  if (suggestion.status !== "review") return "other";
  if (suggestion.canQuickApprove === true) return "approve";
  const blocking = (suggestion.reviewReasons ?? []).filter(
    (reason) => reason.blocking,
  );
  if (blocking.length === 0) return "approve";
  return blocking.every(cardCanAnswerField) ? "answer" : "editor";
}

/**
 * The badge a collapsed card wears for each readiness state.
 *
 * The words live here rather than in the render so they can be asserted: the
 * card used to spell them out in JSX, where a copy edit could not be tested and
 * «other» had to remember to render nothing.
 */
export const REVIEW_READINESS_BADGES: Record<
  ReviewCardReadiness,
  { label: string; tone: "green" | "amber" | "muted" } | null
> = {
  approve: { label: "جاهز للاعتماد", tone: "green" },
  answer: { label: "يحتاج إجابة", tone: "amber" },
  editor: { label: "يحتاج المحرّر", tone: "muted" },
  other: null,
};

export type CardAnswers = {
  currency?: string;
  availability?: string;
  variant?: string;
  /** A price the merchant typed or confirmed on the card, normalized. */
  price?: string;
};

export type CardApprovalState = {
  /** The card may offer to create the draft. */
  canApprove: boolean;
  needsCurrency: boolean;
  needsAvailability: boolean;
  needsVariant: boolean;
  /** The price itself is the open question, and one box can answer it. */
  needsPrice: boolean;
  /** A question the card asked is still unanswered. */
  unanswered: boolean;
  /** A reason is open that only the editor can answer. */
  needsEditor: boolean;
};

/**
 * Whether the card may create the draft, given what the merchant just answered
 * on it.
 *
 * The server's `canQuickApprove` says nothing is left to answer. When something
 * is, the card asks the questions it can — the currency, the availability, the
 * size — and the draft it then creates carries the merchant's answers. A reason
 * the card cannot answer (a missing name, a price nobody wrote, unreadable
 * photos, a possible duplicate) goes to the editor, and the card does not offer
 * to create anything.
 */
export function cardApprovalState(
  suggestion: ReviewQueueSuggestion,
  answers: CardAnswers,
): CardApprovalState {
  const reasons = (suggestion.reviewReasons ?? []).filter(
    (reason) => reason.blocking,
  );
  const fields = new Set(reasons.map((reason) => reason.field));
  const needsCurrency = fields.has("currency");
  const needsAvailability = fields.has("availability");
  const needsVariant = fields.has("variant");
  // Price is asked only when a box can answer it; a per-size price is not.
  const needsPrice = reasons.some(
    (reason) => reason.field === "price" && cardCanAnswerField(reason),
  );
  const needsEditor = reasons.some((reason) => !cardCanAnswerField(reason));
  const unanswered =
    (needsCurrency && !answers.currency) ||
    (needsAvailability && !answers.availability) ||
    (needsVariant && !answers.variant) ||
    (needsPrice && !answers.price);
  const open =
    suggestion.classification === "product" && suggestion.status === "review";
  return {
    canApprove:
      open &&
      !needsEditor &&
      !unanswered &&
      (reasons.length > 0 || suggestion.canQuickApprove === true),
    needsCurrency,
    needsAvailability,
    needsVariant,
    needsPrice,
    unanswered,
    needsEditor,
  };
}

export function productReviewSummary(
  suggestion: ReviewQueueSuggestion,
  amount: string | null,
) {
  if (suggestion.classification !== "product") {
    return { title: "لم يُستخرج منتج من الرسالة", price: null, decision: null, action: "عرض التفاصيل" };
  }
  const { name } = suggestion.extractedData;
  const requiresReview = suggestion.status === "review" || suggestion.status === "possible_duplicate";
  const sizes = suggestion.extractedData.variants?.length ?? 0;
  return {
    title: name?.trim() || "اقتراح منتج بدون اسم",
    // A product with sizes has no single price: each size carries its own.
    price: sizes > 1 ? `لكل حجم سعره (${sizes})` : amount ?? "السعر غير مستخرج",
    decision: requiresReview ? firstBlockingReviewReason(suggestion)?.message ?? null : null,
    action: suggestion.status === "possible_duplicate"
      ? "مقارنة بمنتج موجود"
      : requiresReview ? "مراجعة الاقتراح" : "عرض التفاصيل",
  };
}
