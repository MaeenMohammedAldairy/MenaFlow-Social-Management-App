/**
 * auto-reply-verification.ts
 *
 * Deterministic, post-generation fact check for automatic replies.
 *
 * The model is free to write anything, and a well-written reply that invents a
 * price is worse than no reply: the customer acts on it. Prompting reduces
 * this but does not eliminate it, so every automatic reply is checked against
 * the catalog facts that were attached to it before it is sent.
 *
 * Pure and dependency-free so the rules can be tested without a model, a
 * database or a network. What it verifies:
 *
 *   - any amount written next to a currency word, directly after «ب»/
 *     «السعر» or as a bare 4–6 digit number, must equal a price that actually
 *     exists in the products attached to the prompt (or, for browse answers,
 *     in the attached summary);
 *   - a quantity written next to a piece/unit word must equal the tracked
 *     available quantity when it is known;
 *   - «متوفر»/«غير متوفر» phrases must not contradict the attached product's
 *     availability or its available quantity;
 *   - with no catalog product attached, any currency amount at all is an
 *     ungrounded claim.
 *
 * What it deliberately does not check: prose quality, tone, or claims that
 * carry no checkable fact ("سيسعدنا خدمتك"). Those belong to the prompt.
 */

import { normalizeAutoReplyDigits } from "./whatsapp-direct-messages.ts";

const NUMBER_TOKEN = new RegExp(
  "[0-9٠-٩۰-۹]+(?:[.,٫٬][0-9٠-٩۰-۹]+)*",
  "gu",
);
const CURRENCY_MARKER =
  /(?:ريال|ر\s*\.\s*س|ر\s*\.\s*ي|سعودي|يمني|جنيه|درهم|دينار|دولار|sar|yer|aed|egp|usd|﷼|\$|€|£)/iu;
const PIECE_MARKER =
  /(?:قطعة|قطعه|قطع|حبة|حبه|piece|pieces|unit|units|items?)/iu;
const AVAILABLE_CLAIM =
  /(?:متوفر|متاحة|متاح|متوفّر|موجود|in\s*stock|available)/iu;
const UNAVAILABLE_CLAIM =
  /(?:غير\s*متوفر|غير\s*متاحة|غير\s*متاح|نفد|غير\s*موجود|out\s*of\s*stock|unavailable|sold\s*out)/iu;
/**
 * Claims that a customer's order exists, is confirmed, is being prepared or
 * ships on a given day.
 *
 * The deterministic order path writes those messages from stored state; an AI
 * draft never has that state, so any such sentence is invented. This is the one
 * claim class where the harm is not a wrong price but a promise the merchant
 * cannot keep — a customer who is told "order confirmed" stops looking.
 */
const ORDER_CLAIM =
  /(?:تم\s*(?:تأكيد|تسجيل|استلام|شحن|تجهيز)\s*(?:طلبك|الطلب|طلبكم)|طلبك\s*(?:مؤكد|مسجل|قيد\s*(?:التجهيز|المعالجة|التحضير))|(?:سيصل|يصل|وصول|التوصيل)\s*(?:طلبك\s*)?(?:غداً|غدا|اليوم|بعد\s*\d+\s*(?:يوم|أيام))\s*(?:بالتأكيد|مضمون|حتماً|إن\s*شاء\s*الله)?|order\s*(?:is\s*)?(?:confirmed|placed|shipped)|(?:delivery|arrival)\s*(?:tomorrow|today))/iu;

export type AutoReplyFactProduct = {
  sku?: string | null;
  aliases?: string[];
  price?: string | null;
  currency?: string | null;
  availability?: "unknown" | "in_stock" | "out_of_stock" | "preorder" | string;
  availableQuantity?: number | null;
} | null;

export type AutoReplyFactCatalogItem = {
  sku?: string | null;
  price?: string | null;
  currency?: string | null;
  availability?: string;
  availableQuantity?: number | null;
};

export type AutoReplyFactCheckInput = {
  reply: string;
  matchingProduct?: AutoReplyFactProduct;
  catalogSummary?: ReadonlyArray<AutoReplyFactCatalogItem>;
  matchingProductCandidates?: ReadonlyArray<AutoReplyFactCatalogItem>;
  totalVerifiedProducts?: number | null;
  /**
   * Numbers the merchant wrote inside their own business instructions — the
   * legitimate source for price lists of products that are not in the
   * attached catalog. Extracted by `extractTrustedInstructionNumbers`.
   */
  trustedInstructionNumbers?: ReadonlyArray<number>;
};

export type AutoReplyFactCheckResult =
  | { ok: true; violations: [] }
  | {
      ok: false;
      /** Stable machine code for logs and dashboards. */
      code:
        | "UNGROUNDED_PRICE"
        | "PRICE_NOT_IN_CATALOG"
        | "QUANTITY_MISMATCH"
        | "AVAILABILITY_CONTRADICTION"
        | "ORDER_CLAIM";
      /**
       * Human-readable Arabic descriptions of what failed — written to be
       * fed straight back into the model as correction instructions.
       */
      violations: string[];
    };

const PRICE_LIKE_MIN = 100;

function tokenToNumber(token: string): number | null {
  const ascii = normalizeAutoReplyDigits(token)
    .replace(/[٬,]/g, "")
    .replace(/٫/g, ".");
  const value = Number.parseFloat(ascii);
  return Number.isFinite(value) ? value : null;
}

function priceToNumber(price: string | null | undefined): number | null {
  if (!price) return null;
  const value = Number.parseFloat(
    normalizeAutoReplyDigits(price)
      .replace(/[٬,\s]/g, "")
      .replace(/٫/g, "."),
  );
  return Number.isFinite(value) ? value : null;
}

function skuDigitParts(sku: string | null | undefined): number[] {
  if (!sku) return [];
  const ascii = normalizeAutoReplyDigits(sku);
  const parts = ascii.split(/\D+/u).filter(Boolean);
  const values: number[] = [];
  for (const part of parts) {
    const value = Number.parseInt(part, 10);
    if (Number.isFinite(value)) values.push(value);
  }
  return values;
}

function nearlyEqual(a: number, b: number): boolean {
  return Math.abs(a - b) <= 0.005 * Math.max(1, Math.abs(a), Math.abs(b)) + 1e-9;
}

function collectAllowedNumbers(input: AutoReplyFactCheckInput): Set<number> {
  const allowed = new Set<number>();
  const addPrice = (price: string | null | undefined) => {
    const value = priceToNumber(price);
    if (value !== null) allowed.add(Math.round(value * 100) / 100);
  };
  const addSku = (sku: string | null | undefined) => {
    for (const value of skuDigitParts(sku)) allowed.add(value);
  };
  if (input.matchingProduct) {
    addPrice(input.matchingProduct.price);
    addSku(input.matchingProduct.sku);
    if (typeof input.matchingProduct.availableQuantity === "number") {
      allowed.add(input.matchingProduct.availableQuantity);
    }
  }
  for (const item of input.catalogSummary ?? []) {
    addPrice(item.price);
    addSku(item.sku);
  }
  for (const item of input.matchingProductCandidates ?? []) {
    addPrice(item.price);
    addSku(item.sku);
  }
  if (
    typeof input.totalVerifiedProducts === "number" &&
    Number.isFinite(input.totalVerifiedProducts)
  ) {
    allowed.add(input.totalVerifiedProducts);
  }
  for (const value of input.trustedInstructionNumbers ?? []) {
    if (Number.isFinite(value)) allowed.add(Math.round(value * 100) / 100);
  }
  return allowed;
}

/**
 * Every numeric token in the merchant's business instructions, as written.
 * A "دوامنا 9 إلى 5" line legitimately answers questions about hours, and a
 * price list in the instructions legitimately answers products that have no
 * attached catalog entry — the wording is the merchant's own, so the numbers
 * it contains are not invented by the model.
 */
export function extractTrustedInstructionNumbers(
  instructions: string,
): number[] {
  if (!instructions) return [];
  const ascii = normalizeAutoReplyDigits(instructions);
  const values: number[] = [];
  const seen = new Set<number>();
  NUMBER_TOKEN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = NUMBER_TOKEN.exec(ascii)) !== null) {
    const value = tokenToNumber(match[0]!);
    if (value === null || !Number.isFinite(value)) continue;
    const rounded = Math.round(value * 100) / 100;
    if (seen.has(rounded)) continue;
    seen.add(rounded);
    values.push(rounded);
    if (values.length >= 500) break;
  }
  return values;
}

function isPriceCandidate(
  ascii: string,
  token: string,
  start: number,
  end: number,
): "currency" | "bare" | false {
  const before = ascii.slice(Math.max(0, start - 24), start);
  const around = ascii.slice(
    Math.max(0, start - 24),
    Math.min(ascii.length, end + 24),
  );
  if (CURRENCY_MARKER.test(around)) return "currency";
  if (/(?:ب|بـ?|سعر|price)\s*$/iu.test(before)) return "currency";
  const bare = normalizeAutoReplyDigits(token).replace(/[.,٫٬]/g, "");
  // A bare 4–6 digit number with no currency word nearby is almost always a
  // price in this domain (prices are the only large numbers in replies).
  if (/^\d{4,6}$/u.test(bare) && (priceToNumber(token) ?? 0) >= PRICE_LIKE_MIN) {
    return "bare";
  }
  return false;
}

/** Short Arabic hint of what the catalog *does* allow, for correction turns. */
function describeAllowedFacts(input: AutoReplyFactCheckInput): string {
  const bits: string[] = [];
  const product = input.matchingProduct;
  if (product?.price != null) bits.push(`السعر المعتمد: ${product.price}`);
  if (typeof product?.availableQuantity === "number") {
    bits.push(`الكمية: ${product.availableQuantity}`);
  }
  const summary = [
    ...(input.catalogSummary ?? []),
    ...(input.matchingProductCandidates ?? []),
  ];
  const prices = summary
    .map((item) => priceToNumber(item.price))
    .filter((value): value is number => value !== null)
    .slice(0, 5)
    .map((value) => String(Math.round(value * 100) / 100));
  if (prices.length > 0) bits.push(`أسعار الكتالوج: ${prices.join("، ")}`);
  if (bits.length === 0) return "";
  return ` — ${bits.join("، ")}`;
}

export function verifyAutoReplyFacts(
  input: AutoReplyFactCheckInput,
): AutoReplyFactCheckResult {
  const reply = input.reply ?? "";
  const ascii = normalizeAutoReplyDigits(reply);
  if (!ascii.trim()) return { ok: true, violations: [] };

  // Order-status claims are checked first: they are independent of the
  // catalog, and the sentence that carries one usually carries no number.
  if (ORDER_CLAIM.test(ascii)) {
    return {
      ok: false,
      code: "ORDER_CLAIM",
      violations: [
        "ادّعيت أن الطلب تأكد أو سُجّل أو أن موعد التوصيل محدد. لا تملك حالة الطلب؛ لا تؤكد شيئًا لم يسجله مسار الطلبات. اطلب من العميل إكمال بياناته أو أخبره أن المتجر سيؤكد الطلب بعد المراجعة.",
      ],
    };
  }

  const allowed = collectAllowedNumbers(input);
  const matches: RegExpExecArray[] = [];
  NUMBER_TOKEN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = NUMBER_TOKEN.exec(ascii)) !== null) {
    if (match[0]) matches.push(match);
  }

  for (const tokenMatch of matches) {
    const token = tokenMatch[0]!;
    const start = tokenMatch.index;
    const end = start + token.length;
    const value = tokenToNumber(token);
    if (value === null) continue;

    // A quantity written next to a piece/unit word must match the tracked
    // available quantity (when there is one).
    const after = ascii.slice(end, Math.min(ascii.length, end + 14));
    const beforePiece = ascii.slice(Math.max(0, start - 14), start);
    if (
      (PIECE_MARKER.test(after) || PIECE_MARKER.test(beforePiece)) &&
      typeof input.matchingProduct?.availableQuantity === "number"
    ) {
      if (!nearlyEqual(value, input.matchingProduct.availableQuantity)) {
        return {
          ok: false,
          code: "QUANTITY_MISMATCH",
          violations: [
            `ذكرت الكمية ${value} بينما الكمية المتوفرة فعليًا ${input.matchingProduct.availableQuantity}.`,
          ],
        };
      }
      continue;
    }

    // Calendar years are dates, not prices.
    if (Number.isInteger(value) && value >= 2020 && value <= 2100) continue;

    const candidateKind = isPriceCandidate(ascii, token, start, end);
    if (!candidateKind) continue;
    if (candidateKind === "bare" && value < PRICE_LIKE_MIN) continue;
    if (allowed.has(Math.round(value * 100) / 100)) continue;
    if (allowed.size === 0 && !input.matchingProduct) {
      // No catalog at all: every currency-adjacent amount is ungrounded.
      return {
        ok: false,
        code: "UNGROUNDED_PRICE",
        violations: [
          `ذكرت المبلغ ${value} ولا توجد أي أسعار معتمدة في البيانات المرفقة. يجب ألا تذكر أي سعر — قل إنك ستتأكد أو اسأل عن المنتج بالضبط.`,
        ],
      };
    }
    return {
      ok: false,
      code: "PRICE_NOT_IN_CATALOG",
      violations: [
        `ذكرت السعر ${value} وهو غير موجود في الكتالوج المعتمد${
          describeAllowedFacts(input)
        }. لا يجوز ذكر سعر آخر غير هذه المعتمدة.`,
      ],
    };
  }

  const product = input.matchingProduct;
  if (product) {
    const claimsAvailable =
      AVAILABLE_CLAIM.test(ascii) && !UNAVAILABLE_CLAIM.test(ascii);
    const claimsUnavailable = UNAVAILABLE_CLAIM.test(ascii);
    const trackedQuantity =
      typeof product.availableQuantity === "number"
        ? product.availableQuantity
        : null;
    const outByQuantity = trackedQuantity === 0;
    const outOfStock = product.availability === "out_of_stock" || outByQuantity;
    const inStock =
      product.availability === "in_stock" ||
      (trackedQuantity !== null && trackedQuantity > 0);
    if (claimsAvailable && outOfStock) {
      return {
        ok: false,
        code: "AVAILABILITY_CONTRADICTION",
        violations: [
          "ذكرت أن المنتج متوفر بينما الكتالوج المعتمد يقول إنه غير متوفر حاليًا.",
        ],
      };
    }
    if (claimsUnavailable && inStock) {
      return {
        ok: false,
        code: "AVAILABILITY_CONTRADICTION",
        violations: [
          "ذكرت أن المنتج غير متوفر بينما الكتالوج المعتمد يقول إنه متوفر.",
        ],
      };
    }
  }
  return { ok: true, violations: [] };
}

/**
 * The reply that reaches the customer when the model wrote something the
 * catalog cannot support. Deliberately generic: it confirms nothing.
 */
export function safeUngroundedAutoReplyText(): string {
  return "عذرًا، ما أقدر أؤكد هذه المعلومة من الكتالوج الآن. تقدر توضح اسم المنتج أو الموديل بالضبط؟ وإذا ما كان متوفرًا سنبلغك.";
}

/** Logger-friendly code to ship with the withheld reply. */
export function autoReplyFactViolationCode(result: AutoReplyFactCheckResult): string | null {
  return result.ok ? null : result.code;
}
