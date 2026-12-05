import { normalizeArabicDigits } from "./arabic-digits.ts";
import type { OrderIntakeField } from "./meta-order-messages.ts";

/**
 * Pure order-intake policies (Findings 2, 7, 13):
 * - exact SKU token extraction (supports `23505`, `HC-01`, `AB12`, `كود: 42`);
 * - whether free-text product matching may run for the currently awaited field
 *   (prevents buyer names/addresses/phones from hijacking `productId`);
 * - how `createWorkspaceOrder` errors update intake state without wiping the
 *   chosen product on a mere quantity/stock shortage;
 * - SKU display labels and deep links.
 */

export function normalizeSkuToken(value: string | null | undefined): string {
  return normalizeArabicDigits(value ?? "")
    .trim()
    .toLocaleLowerCase()
    .replace(/^#+/u, "");
}

/**
 * Tokens that can refer to a full SKU in free text. Bare 2-digit sizes (`42`)
 * are excluded unless labeled (`كود: 42` / `#42`), so a shoe size never acts
 * like a SKU; 3+ digit or alphanumeric codes (`23505`, `HC-01`, `AB12`) are.
 */
export function extractExactSkuMentionSet(text: string): Set<string> {
  const normalized = normalizeArabicDigits(text).toLocaleLowerCase();
  const result = new Set<string>();
  const labeled =
    /(?:كود|رمز|sku|رقم\s*الموديل|موديل|#)\s*[:：#=-]?\s*([a-z0-9][a-z0-9_-]{0,39})/giu;
  for (const match of normalized.matchAll(labeled)) {
    if (match[1]) result.add(normalizeSkuToken(match[1]));
  }
  const tokens = normalized.match(/[a-z0-9]+(?:-[a-z0-9]+)+|[a-z0-9]{3,40}/giu) ?? [];
  for (const token of tokens) {
    // Must contain a digit (or a hyphenated code) so Arabic words never count.
    if (/\d/u.test(token) || token.includes("-")) {
      result.add(normalizeSkuToken(token));
    }
  }
  return result;
}

/** SKU candidates worth querying directly in SQL (labeled or code-like). */
export function extractLookupSkuCandidates(text: string): string[] {
  return [...extractExactSkuMentionSet(text)]
    .filter((token) => token.length >= 2 && /\d|[a-z]/u.test(token))
    .slice(0, 5);
}

const EXPLICIT_PRODUCT_CORRECTION =
  /(?:المنتج|اسم\s*المنتج|الكود|كود\s*المنتج|رمز\s*المنتج|sku|product)\s*[:：=-]/iu;

/**
 * While awaiting `name`, `phone`, `address`, `quantity`, or `delivery_time`, a
 * free-form message answers that field — it must NOT silently replace the
 * chosen product just because an address or name shares a word with a product.
 * A labeled correction (`المنتج: ...` / `الكود: ...`) or an explicit new order
 * intent still may.
 */
export function shouldMatchProductInMessage(input: {
  awaitingField: OrderIntakeField | null;
  isNewOrder: boolean;
  text: string;
  startsNewOrder?: boolean;
}): boolean {
  if (
    input.isNewOrder ||
    input.awaitingField === null ||
    input.awaitingField === "product"
  ) {
    return true;
  }
  if (EXPLICIT_PRODUCT_CORRECTION.test(input.text)) return true;
  return Boolean(input.startsNewOrder && input.awaitingField === "quantity");
}

export type OrderCreationError =
  | "PRODUCT_NOT_FOUND"
  | "PRODUCT_UNAVAILABLE"
  | "PRODUCT_NOT_ORDERABLE"
  | "INSUFFICIENT_STOCK"
  | "INVALID_PRODUCT_PRICE"
  | "ORDER_TOTAL_TOO_LARGE"
  | "SOURCE_NOT_FOUND"
  | (string & {});

export type OrderIntakeRecovery = {
  awaitingField: "product" | "quantity";
  clearProduct: boolean;
  clearQuantity: boolean;
  replyText: string;
};

export function planOrderCreationRecovery(
  error: OrderCreationError | null | undefined,
  context: { availableQuantity?: number | null } = {},
): OrderIntakeRecovery {
  if (error === "INSUFFICIENT_STOCK") {
    const available = context.availableQuantity;
    return {
      awaitingField: "quantity",
      clearProduct: false,
      clearQuantity: true,
      replyText:
        available !== undefined && available !== null && available > 0
          ? `الكمية المتوفرة حاليًا من هذا المنتج هي ${available} فقط. أرسل الكمية المطلوبة بما لا يتجاوز ${available}، أو اكتب «إلغاء» لاختيار منتج آخر.`
          : "الكمية المطلوبة أكبر من المخزون المتاح حاليًا لهذا المنتج. أرسل كمية أقل، أو اكتب «إلغاء» لاختيار منتج آخر.",
    };
  }
  if (
    error === "PRODUCT_NOT_FOUND" ||
    error === "PRODUCT_UNAVAILABLE" ||
    error === "PRODUCT_NOT_ORDERABLE"
  ) {
    return {
      awaitingField: "product",
      clearProduct: true,
      clearQuantity: false,
      replyText:
        "هذا المنتج غير متاح للطلب حاليًا. اكتب اسم منتج آخر أو كوده وسنتحقق منه فورًا.",
    };
  }
  // Pricing/configuration/source failures are merchant-side issues: keep the
  // product and hand off gracefully instead of blaming or resetting the buyer.
  return {
    awaitingField: "quantity",
    clearProduct: false,
    clearQuantity: false,
    replyText:
      "سجّلنا اهتمامك بهذا المنتج، وسيراجع فريق المتجر السعر والتوفر ويتواصل معك مباشرة لإتمام الطلب. إذا رغبت بتعديل الكمية أرسلها الآن.",
  };
}

export function formatProductLabel(
  name: string | null,
  sku?: string | null,
): string | null {
  if (!name) return null;
  const trimmedSku = sku?.trim();
  return trimmedSku ? `${name} (كود: ${trimmedSku})` : name;
}

/**
 * Storefront deep link when `PUBLIC_STOREFRONT_URL` is configured, else null.
 * Uses SKU when present (stable across re-imports), falling back to product ID.
 */
export function buildProductDeepLink(input: {
  sku?: string | null;
  productId: string;
  env?: NodeJS.ProcessEnv;
}): string | null {
  const base = (input.env ?? process.env).PUBLIC_STOREFRONT_URL?.trim();
  if (!base || !/^https:\/\//i.test(base)) return null;
  const key = input.sku?.trim() || input.productId;
  return `${base.replace(/\/+$/u, "")}/products/${encodeURIComponent(key)}`;
}
