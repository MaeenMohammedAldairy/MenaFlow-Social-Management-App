/**
 * Pure policy for the Message → Product intake path.
 *
 * These rules are deliberately free of database and provider calls so they can
 * be exercised directly by Node tests and reused by the webhook, the worker and
 * the review routes without drifting apart.
 */

import { createHash } from "node:crypto";
import { normalizedProductName } from "./product-utils.ts";

/** Stable delivery key for an Evolution event; volatile fields are excluded. */
export function evolutionWebhookEventKey(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const root = body as Record<string, unknown>;
  const event = typeof root.event === "string" ? root.event : "unknown";
  const instance = typeof root.instance === "string" ? root.instance : "";
  const data = root.data as Record<string, unknown> | undefined;
  const upsert = data?.upsert as Record<string, unknown> | undefined;
  const message =
    (upsert?.message as Record<string, unknown> | undefined) ??
    (data?.message as Record<string, unknown> | undefined) ??
    {};
  const key = (message.key as Record<string, unknown> | undefined) ?? {};
  const messageId = typeof key.id === "string" ? key.id : null;
  if (!messageId) return null;
  return createHash("sha256")
    .update(
      [
        "evolution",
        event,
        instance,
        messageId,
        typeof key.fromMe === "boolean" ? String(key.fromMe) : "",
        typeof key.remoteJid === "string" ? key.remoteJid : "",
      ].join(":"),
    )
    .digest("hex");
}

export type SenderRole = "merchant" | "customer" | "unknown";
export type MatchStrategy =
  | "exact_sku"
  | "exact_name"
  | "alias_match"
  | "fuzzy_candidate"
  | "new_product";

export type ProductMatchSignal =
  | "exact_sku"
  | "exact_name"
  | "alias_match"
  | "category_match"
  | "supplier_match"
  | "price_match"
  | "fuzzy_match";

export type ExtractedDataLike = {
  name?: string | null;
  sku?: string | null;
  aliases?: string[];
  description?: string | null;
  price?: string | null;
  currency?: string | null;
  availability?: string | null;
  category?: string | null;
  intent?: string | null;
};

export type ConfidenceInput = {
  data: ExtractedDataLike;
  evidence: Record<string, string | null>;
  senderRole?: SenderRole;
  multiplePriceMentions?: boolean;
  currencyDerivedFromCountry?: boolean;
  vision?: boolean;
  generatedSku?: boolean;
};

export type MatchableProduct = {
  id: string;
  name: string;
  sku: string | null;
  aliases?: string[];
  normalizedName?: string | null;
  category?: string | null;
  supplierId?: string | null;
  price?: string | number | null;
  currency?: string | null;
};

export type MatchInput = {
  name?: string | null;
  sku?: string | null;
  aliases?: string[];
  category?: string | null;
  supplierId?: string | null;
  price?: string | number | null;
  currency?: string | null;
  products: readonly MatchableProduct[];
};

export type ProductMatchCandidateSummary = {
  productId: string;
  strategy: Exclude<MatchStrategy, "new_product">;
  score: number;
  reasons: string[];
  signals: ProductMatchSignal[];
};

export type MatchResult = {
  strategy: MatchStrategy;
  score: number;
  productId: string | null;
  reasons: string[];
  candidates: ProductMatchCandidateSummary[];
};

function clamp(value: number): number {
  return Math.min(1, Math.max(0, Math.round(value * 10000) / 10000));
}

function hasEvidence(
  evidence: Record<string, string | null>,
  field: string,
): boolean {
  return (
    typeof evidence[field] === "string" && Boolean(evidence[field]!.trim())
  );
}

/** Human-readable reasons shown next to the computed confidence in review cards. */
export function extractionConfidenceReasons(input: ConfidenceInput): string[] {
  const reasons: string[] = [];
  const fields: Array<[keyof ExtractedDataLike, string]> = [
    ["name", "اسم المنتج"],
    ["price", "السعر"],
    ["currency", "العملة"],
    ["availability", "التوفر"],
    ["description", "الوصف"],
  ];
  const missing = fields
    .filter(([field]) => {
      const value = input.data[field];
      return Array.isArray(value) ? value.length === 0 : !value;
    })
    .map(([, label]) => label);
  reasons.push(
    missing.length
      ? `ينقص: ${missing.join("، ")}`
      : "كل الحقول الأساسية مستخرجة",
  );
  reasons.push(
    hasEvidence(input.evidence, "name") && hasEvidence(input.evidence, "price")
      ? "دليل نصي على الاسم والسعر"
      : "بعض الحقول بلا دليل نصي حرفي",
  );
  const senderRole = input.senderRole ?? "unknown";
  reasons.push(
    senderRole === "merchant"
      ? "رسالة من التاجر"
      : senderRole === "customer"
        ? "إشارة من عميل — تحتاج تأكيداً"
        : "مصدر الرسالة غير معروف",
  );
  if (input.multiplePriceMentions) reasons.push("أكثر من سعر في الرسالة");
  if (input.currencyDerivedFromCountry)
    reasons.push("العملة مستنتجة من بلد المساحة");
  if (input.generatedSku)
    reasons.push("رقم المنتج مُولّد آلياً — راجعه قبل الحفظ");
  if (input.vision) reasons.push("استخراج من صورة — مراجعة إلزامية");
  return reasons;
}

/** Converts model-declared confidence into a server-owned, auditable number. */
export function computeExtractionConfidence(input: ConfidenceInput): number {
  const weights: Array<[keyof ExtractedDataLike, number]> = [
    ["name", 0.35],
    ["price", 0.2],
    ["currency", 0.1],
    ["availability", 0.1],
    ["description", 0.1],
    ["aliases", 0.05],
  ];
  // Renormalize over the fields actually present: absence is not evidence
  // against the extraction. Availability is almost never stated in an ad, so
  // the old absolute sum capped a fully-evidenced card near 0.85 and dragged
  // the live average to ~0.4 — a number that read as "untrustworthy" even
  // when name/price/description were all quoted verbatim. Penalties below
  // still apply on top of the normalized base.
  let weighted = 0;
  let possible = 0;
  for (const [field, weight] of weights) {
    const value = input.data[field];
    const present = Array.isArray(value) ? value.length > 0 : Boolean(value);
    if (!present) continue;
    possible += weight;
    weighted += weight * (hasEvidence(input.evidence, field) ? 1 : 0.45);
  }
  let score = possible > 0 ? weighted / possible : 0;

  const senderRole = input.senderRole ?? "unknown";
  score +=
    senderRole === "merchant" ? 0.05 : senderRole === "unknown" ? -0.1 : -0.25;
  if (input.multiplePriceMentions) score -= 0.2;
  if (input.currencyDerivedFromCountry) score -= 0.1;
  if (input.vision) score -= 0.15;
  if (input.generatedSku) score -= 0.02;
  return clamp(score);
}

export type CalibratedCompletenessInput = {
  data: ExtractedDataLike & {
    priceStatus?: string | null;
    unverifiedVariants?: boolean | null;
  };
  evidence: Record<string, string | null>;
  /** Per-field model confidence before server calibration. */
  modelConfidence: Record<string, number | null | undefined>;
  /** Server-owned overall confidence from `computeExtractionConfidence`. */
  serverConfidence: number;
  /** Merchant field-by-field corrections; `false` is an explicit rejection. */
  fieldReview?: Record<string, boolean> | null;
};

export const CALIBRATED_COMPLETENESS_FIELDS = [
  "name",
  "description",
  "price",
  "currency",
  "availability",
] as const;

export type CalibratedCompletenessField =
  (typeof CALIBRATED_COMPLETENESS_FIELDS)[number];

/**
 * Whether one required field may count toward completeness.
 *
 * A merchant's explicit field review wins in both directions: `true` accepts
 * the field, `false` rejects it even if the model was confident. Without a
 * review verdict, the old model-only line (>= 0.85) still passes, and a strong
 * server score can rescue a field the model rated at least 0.6 — but never a
 * field the model itself doubted.
 */
export function isCalibratedFieldSatisfactory(
  input: CalibratedCompletenessInput,
  field: CalibratedCompletenessField,
): boolean {
  const verdict = input.fieldReview?.[field];
  if (verdict === true) return true;
  if (verdict === false) return false;
  const modelConfidence = input.modelConfidence[field];
  const model =
    typeof modelConfidence === "number" && Number.isFinite(modelConfidence)
      ? modelConfidence
      : 0;
  if (model >= 0.85) return true;
  return input.serverConfidence >= 0.85 && model >= 0.6;
}

/**
 * The completeness licence with server calibration applied.
 *
 * Presence and literal evidence are still mandatory for every required field;
 * calibration changes only whose confidence is believed. A confirmed price and
 * no unverified variants remain hard requirements because a merchant marking
 * «price looks right» in field review is not guessing the currency with it.
 */
export function isCalibratedCompleteExtraction(
  input: CalibratedCompletenessInput,
): boolean {
  const requiredPresent = CALIBRATED_COMPLETENESS_FIELDS.every((field) => {
    const value = input.data[field];
    return typeof value === "string" ? Boolean(value.trim()) : Boolean(value);
  });
  if (!requiredPresent) return false;
  const evidenced = CALIBRATED_COMPLETENESS_FIELDS.every((field) =>
    hasEvidence(input.evidence, field),
  );
  if (!evidenced) return false;
  if (input.data.priceStatus !== "confirmed") return false;
  if (input.data.unverifiedVariants === true) return false;
  return CALIBRATED_COMPLETENESS_FIELDS.every((field) =>
    isCalibratedFieldSatisfactory(input, field),
  );
}

/** Merchant-authored messages are catalog facts; customer messages are signals. */
export function classifySenderRole(input: {
  fromMe?: boolean;
  senderId?: string | null;
  merchantSenderIds?: readonly string[];
}): SenderRole {
  if (input.fromMe) return "merchant";
  if (
    input.senderId &&
    input.merchantSenderIds?.some((id) => id === input.senderId)
  ) {
    return "merchant";
  }
  if (input.senderId) return "customer";
  return "unknown";
}

function tokenSet(value: string): Set<string> {
  return new Set(
    normalizedProductName(value)
      .replace(/[أإآ]/g, "ا")
      .replace(/ة/g, "ه")
      .split(/\s+/)
      .filter((token) => token.length > 1),
  );
}

function similarity(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  // A shorter name inside a longer one is still a strong signal; one shared
  // word alone is not enough to call two products the same.
  return shared < 2 ? 0 : shared / Math.min(a.size, b.size);
}

function normalizeMatchCategory(value: string | null | undefined): string {
  return value ? normalizedProductName(value) : "";
}

function decimalEqual(
  left: string | number | null | undefined,
  right: string | number | null | undefined,
): boolean {
  if (
    left === null ||
    left === undefined ||
    right === null ||
    right === undefined
  ) {
    return false;
  }
  const normalize = (value: string | number): string | null => {
    const text = String(value).trim();
    if (!/^-?\d+(?:\.\d+)?$/.test(text)) return null;
    const [whole, fraction = ""] = text.split(".");
    const trimmedFraction = fraction.replace(/0+$/, "");
    return `${whole.replace(/^0+(?=\d)/, "")}${
      trimmedFraction ? `.${trimmedFraction}` : ""
    }`;
  };
  const a = normalize(left);
  const b = normalize(right);
  return a !== null && b !== null && a === b;
}

const MATCH_SIGNAL_PRIORITY: Record<ProductMatchSignal, number> = {
  exact_sku: 6,
  exact_name: 5,
  alias_match: 4,
  fuzzy_match: 3,
  category_match: 2,
  supplier_match: 2,
  price_match: 1,
};

function candidateStrategy(
  signals: readonly ProductMatchSignal[],
): Exclude<MatchStrategy, "new_product"> {
  if (signals.includes("exact_sku")) return "exact_sku";
  if (signals.includes("exact_name")) return "exact_name";
  if (signals.includes("alias_match")) return "alias_match";
  return "fuzzy_candidate";
}

/**
 * Builds every plausible existing-product candidate for one extracted item.
 *
 * Identity signals (SKU, exact name, alias, or a strong fuzzy name) create a
 * candidate. Category, supplier and price are supporting multi-signal evidence:
 * they raise the candidate score and can push a fuzzy name over the acceptance
 * threshold, but they never create a duplicate claim on their own. Keeping the
 * full ranked list lets the review UI show why several catalog rows are nearby
 * instead of hiding all but one behind a rescan.
 */
export function buildProductMatchCandidates(
  input: MatchInput,
): ProductMatchCandidateSummary[] {
  const name = input.name?.trim() ?? "";
  const normalizedName = normalizedProductName(name);
  const sku = input.sku?.trim().toUpperCase() ?? null;
  const aliases = (input.aliases ?? [])
    .map(normalizedProductName)
    .filter(Boolean);
  const category = normalizeMatchCategory(input.category);
  const supplierId = input.supplierId?.trim() ?? null;
  const currency = input.currency?.trim().toUpperCase() ?? null;
  const nameTokens = tokenSet(normalizedName);
  const [first, second] = nameTokens;
  const candidates: Array<
    ProductMatchCandidateSummary & { order: number; family: boolean }
  > = [];

  input.products.forEach((product, order) => {
    const signals: ProductMatchSignal[] = [];
    const reasons: string[] = [];
    const productSku = product.sku?.trim().toUpperCase() ?? null;
    const productNormalizedName =
      product.normalizedName ?? normalizedProductName(product.name);
    const productAliases = (product.aliases ?? []).map(normalizedProductName);
    const isExactSku = Boolean(sku && productSku === sku);
    const isExactName = Boolean(
      normalizedName && productNormalizedName === normalizedName,
    );
    const isAliasMatch = Boolean(
      normalizedName &&
      (productAliases.includes(normalizedName) ||
        aliases.some(
          (alias) =>
            alias === productNormalizedName || productAliases.includes(alias),
        )),
    );

    const otherTokens = tokenSet(product.name);
    const fuzzyScore = similarity(nameTokens, otherTokens);
    const [otherFirst, otherSecond] = otherTokens;
    const family = Boolean(
      normalizedName &&
      first === otherFirst &&
      second === otherSecond &&
      !/\d/.test(name + product.name) &&
      !["عرض", "طقم", "بوكس", "مجموعه"].includes(first),
    );
    // A two-thirds fuzzy overlap is still a review candidate even when it is not
    // strong enough to be the accepted match. Supporting signals below may lift
    // it over the acceptance line; without one it remains only a candidate row.
    const hasFuzzyCandidateSignal = Boolean(
      normalizedName && fuzzyScore >= 2 / 3,
    );
    const hasIdentitySignal =
      isExactSku || isExactName || isAliasMatch || hasFuzzyCandidateSignal;
    if (!hasIdentitySignal) return;

    if (isExactSku) {
      signals.push("exact_sku");
      reasons.push("SKU مطابق لمنتج موجود في المساحة");
    }
    if (isExactName) {
      signals.push("exact_name");
      reasons.push("الاسم مطابق لمنتج موجود في المساحة");
    }
    if (isAliasMatch && !isExactName) {
      signals.push("alias_match");
      reasons.push("الاسم أو أحد الأسماء البديلة مطابق لمنتج موجود");
    }
    if (hasFuzzyCandidateSignal && !isExactName && !isAliasMatch) {
      signals.push("fuzzy_match");
      reasons.push("تشابه قوي في اسم المنتج مع منتج موجود");
    }

    const productCategory = normalizeMatchCategory(product.category);
    const hasCategorySignal = Boolean(category && productCategory === category);
    if (hasCategorySignal) {
      signals.push("category_match");
      reasons.push("التصنيف مطابق لمنتج موجود");
    }
    const hasSupplierSignal = Boolean(
      supplierId && product.supplierId?.trim() === supplierId,
    );
    if (hasSupplierSignal) {
      signals.push("supplier_match");
      reasons.push("المورد مطابق لمنتج موجود");
    }
    const productCurrency = product.currency?.trim().toUpperCase() ?? null;
    const hasPriceSignal = Boolean(
      currency &&
      productCurrency === currency &&
      decimalEqual(input.price, product.price),
    );
    if (hasPriceSignal) {
      signals.push("price_match");
      reasons.push("السعر والعملة مطابقان لمنتج موجود");
    }

    let score: number;
    if (isExactSku || isExactName) {
      score = 1;
    } else if (isAliasMatch) {
      score =
        0.95 +
        (hasCategorySignal ? 0.03 : 0) +
        (hasSupplierSignal ? 0.03 : 0) +
        (hasPriceSignal ? 0.02 : 0);
    } else {
      score =
        fuzzyScore +
        (hasCategorySignal ? 0.04 : 0) +
        (hasSupplierSignal ? 0.04 : 0) +
        (hasPriceSignal ? 0.03 : 0);
    }

    candidates.push({
      productId: product.id,
      strategy: candidateStrategy(signals),
      score: clamp(score),
      reasons,
      signals,
      order,
      family,
    });
  });

  return candidates
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const aPriority = Math.max(
        ...a.signals.map((signal) => MATCH_SIGNAL_PRIORITY[signal]),
      );
      const bPriority = Math.max(
        ...b.signals.map((signal) => MATCH_SIGNAL_PRIORITY[signal]),
      );
      if (bPriority !== aPriority) return bPriority - aPriority;
      return a.order - b.order;
    })
    .slice(0, 5)
    .map(({ order: _order, family: _family, ...candidate }) => candidate);
}

/** True when any candidate carries a name/SKU/alias signal strong enough to warn. */
export function hasStrongProductMatchSignal(
  candidates: readonly ProductMatchCandidateSummary[],
): boolean {
  return candidates.some((candidate) =>
    candidate.signals.some(
      (signal) =>
        signal === "exact_sku" ||
        signal === "exact_name" ||
        signal === "alias_match",
    ),
  );
}

/**
 * Finds the existing product a suggestion is most likely describing.
 * An exact SKU is a hard match: creating a second product is never allowed
 * without an explicit, logged override.
 */
export function matchProductCandidate(input: MatchInput): MatchResult {
  const candidates = buildProductMatchCandidates(input);
  const noMatch: MatchResult = {
    strategy: "new_product",
    score: 0,
    productId: null,
    reasons: ["لا يوجد منتج مطابق في المساحة"],
    candidates,
  };
  const [top] = candidates;
  if (!top) return noMatch;
  if (
    top.strategy === "exact_sku" ||
    top.strategy === "exact_name" ||
    top.strategy === "alias_match"
  ) {
    return {
      strategy: top.strategy,
      score: top.score,
      productId: top.productId,
      reasons: top.reasons,
      candidates,
    };
  }
  // Fuzzy acceptance keeps the old name-only line, and lets corroborating
  // category/supplier/price signals lift an otherwise borderline candidate.
  // The family rule (same first two product words, no digits, not a bundle)
  // is recomputed because the public candidate summary intentionally carries
  // only durable signals.
  const topProduct = input.products.find(
    (product) => product.id === top.productId,
  );
  const topNameTokens = tokenSet(
    normalizedProductName(input.name?.trim() ?? ""),
  );
  const [topFirst, topSecond] = topNameTokens;
  const topFamily = topProduct
    ? (() => {
        const [otherFirst, otherSecond] = tokenSet(topProduct.name);
        return (
          topFirst === otherFirst &&
          topSecond === otherSecond &&
          !/\d/.test(`${input.name ?? ""}${topProduct.name}`) &&
          !["عرض", "طقم", "بوكس", "مجموعه"].includes(topFirst)
        );
      })()
    : false;
  if (top.score >= 0.82 || topFamily) {
    return {
      strategy: "fuzzy_candidate",
      score: top.score,
      productId: top.productId,
      reasons: top.reasons,
      candidates,
    };
  }
  return noMatch;
}

/** Exact matches must never silently create a duplicate catalog row. */
export function requiresOverrideReason(strategy: MatchStrategy): boolean {
  return (
    strategy === "exact_sku" ||
    strategy === "exact_name" ||
    strategy === "alias_match"
  );
}

export type DiffEntry = {
  before: unknown;
  after: unknown;
  evidence: string | null;
};

/** Builds a reviewable diff for only the fields the merchant may update. */
export function buildChangeDiff(
  fields: readonly string[],
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  evidence: Record<string, string | null> = {},
): Record<string, DiffEntry> {
  const diff: Record<string, DiffEntry> = {};
  for (const field of fields) {
    const previous = before[field] ?? null;
    const next = after[field] ?? null;
    if (JSON.stringify(previous) === JSON.stringify(next)) continue;
    diff[field] = {
      before: previous,
      after: next,
      evidence: evidence[field] ?? null,
    };
  }
  return diff;
}
