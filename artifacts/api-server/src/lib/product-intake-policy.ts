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

export type ExtractedDataLike = {
  name?: string | null;
  sku?: string | null;
  aliases?: string[];
  description?: string | null;
  price?: string | null;
  currency?: string | null;
  availability?: string | null;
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
};

export type MatchInput = {
  name?: string | null;
  sku?: string | null;
  aliases?: string[];
  products: readonly MatchableProduct[];
};

export type MatchResult = {
  strategy: MatchStrategy;
  score: number;
  productId: string | null;
  reasons: string[];
};

function clamp(value: number): number {
  return Math.min(1, Math.max(0, Math.round(value * 10000) / 10000));
}

function hasEvidence(evidence: Record<string, string | null>, field: string): boolean {
  return typeof evidence[field] === "string" && Boolean(evidence[field]!.trim());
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
  if (input.currencyDerivedFromCountry) reasons.push("العملة مستنتجة من بلد المساحة");
  if (input.generatedSku) reasons.push("رقم المنتج مُولّد آلياً — راجعه قبل الحفظ");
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
  let score = 0;
  for (const [field, weight] of weights) {
    const value = input.data[field];
    const present = Array.isArray(value) ? value.length > 0 : Boolean(value);
    if (!present) continue;
    score += weight * (hasEvidence(input.evidence, field) ? 1 : 0.45);
  }

  const senderRole = input.senderRole ?? "unknown";
  score += senderRole === "merchant" ? 0.05 : senderRole === "unknown" ? -0.1 : -0.25;
  if (input.multiplePriceMentions) score -= 0.2;
  if (input.currencyDerivedFromCountry) score -= 0.1;
  if (input.vision) score -= 0.15;
  if (input.generatedSku) score -= 0.02;
  return clamp(score);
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

export type ExtractionSenderPolicyLike = {
  role?: string | null;
  trust?: string | null;
};

/**
 * Sender role for a whole extraction group (Phase 0 unification).
 *
 * The worker used to derive the role from `fromMe`/`senderId` alone, so a
 * supplier publishing into the merchant's group was classified `customer`
 * (confidence penalty + misleading review reason + wrong source trust),
 * even though the per-group sender registry already knew better.
 *
 * Precedence: the business owner's own messages (`fromMe`) → a sender the
 * merchant registered as `supplier` or marked `trusted` → any other
 * identified sender → unknown. `merchant` here keeps its existing meaning
 * in this schema — "a catalog-fact source" — while `supplierDetected`
 * records the finer fact for the suggestion payload without a migration.
 * Policy keys are the registry's canonical forms (`phone:<digits>` /
 * `lid:<id>`), which is also how `senderId` is stored on messages.
 */
export function resolveExtractionSenderRole(input: {
  messages: readonly {
    fromMe?: boolean | null;
    senderId?: string | null;
  }[];
  policies?: ReadonlyMap<string, ExtractionSenderPolicyLike> | null;
}): { role: SenderRole; supplierDetected: boolean } {
  let supplierDetected = false;
  let trustedSource = false;
  let identifiedSender = false;
  for (const message of input.messages) {
    const policy = message.senderId
      ? input.policies?.get(message.senderId)
      : undefined;
    if (policy?.role === "supplier") {
      supplierDetected = true;
      trustedSource = true;
    }
    if (policy?.trust === "trusted") trustedSource = true;
    if (message.senderId || policy?.role === "buyer") identifiedSender = true;
  }
  if (input.messages.some((message) => message.fromMe)) {
    return { role: "merchant", supplierDetected };
  }
  if (trustedSource) return { role: "merchant", supplierDetected };
  if (identifiedSender) return { role: "customer", supplierDetected };
  return { role: "unknown", supplierDetected };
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

/**
 * Finds the existing product a suggestion is most likely describing.
 * An exact SKU is a hard match: creating a second product is never allowed
 * without an explicit, logged override.
 */
export function matchProductCandidate(input: MatchInput): MatchResult {
  const name = input.name?.trim() ?? "";
  const normalizedName = normalizedProductName(name);
  const sku = input.sku?.trim().toUpperCase() ?? null;
  const aliases = (input.aliases ?? []).map(normalizedProductName).filter(Boolean);

  if (sku) {
    const bySku = input.products.find(
      (product) => product.sku?.trim().toUpperCase() === sku,
    );
    if (bySku) {
      return {
        strategy: "exact_sku",
        score: 1,
        productId: bySku.id,
        reasons: ["SKU مطابق لمنتج موجود في المساحة"],
      };
    }
  }

  if (normalizedName) {
    const byName = input.products.find(
      (product) =>
        (product.normalizedName ?? normalizedProductName(product.name)) ===
        normalizedName,
    );
    if (byName) {
      return {
        strategy: "exact_name",
        score: 1,
        productId: byName.id,
        reasons: ["الاسم مطابق لمنتج موجود في المساحة"],
      };
    }

    for (const product of input.products) {
      const productAliases = (product.aliases ?? []).map(normalizedProductName);
      if (
        productAliases.includes(normalizedName) ||
        aliases.some(
          (alias) =>
            alias === normalizedProductName(product.name) ||
            productAliases.includes(alias),
        )
      ) {
        return {
          strategy: "alias_match",
          score: 0.95,
          productId: product.id,
          reasons: ["الاسم أو أحد الأسماء البديلة مطابق لمنتج موجود"],
        };
      }
    }
  }

  let best: MatchResult = {
    strategy: "new_product",
    score: 0,
    productId: null,
    reasons: ["لا يوجد منتج مطابق في المساحة"],
  };
  if (!normalizedName) return best;

  const nameTokens = tokenSet(normalizedName);
  const [first, second] = nameTokens;
  for (const product of input.products) {
    const otherTokens = tokenSet(product.name);
    const score = similarity(nameTokens, otherTokens);
    if (score < 2 / 3 || score <= best.score) continue;
    // Two identical leading product words with different short qualifiers
    // (قاعدة ثلاجة متحركة / قاعده ثلاجه عمودين) merit a warning, not a merge.
    const [otherFirst, otherSecond] = otherTokens;
    const family = first === otherFirst && second === otherSecond &&
      !/\d/.test(name + product.name) && !["عرض", "طقم", "بوكس", "مجموعه"].includes(first);
    if (score >= 0.82 || family) {
      best = {
        strategy: "fuzzy_candidate",
        score,
        productId: product.id,
        reasons: ["تطابق قوي مع اسم منتج موجود — يحتاج تأكيد التاجر"],
      };
    }
  }
  return best;
}

/** Exact matches must never silently create a duplicate catalog row. */
export function requiresOverrideReason(strategy: MatchStrategy): boolean {
  return strategy === "exact_sku" || strategy === "exact_name" || strategy === "alias_match";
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
    diff[field] = { before: previous, after: next, evidence: evidence[field] ?? null };
  }
  return diff;
}
