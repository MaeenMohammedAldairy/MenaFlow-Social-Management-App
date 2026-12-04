/**
 * The text of a product post: what the merchant approved, or what the server
 * composes when he approved nothing.
 *
 * One function decides the text (`productPostText`) so the catalog preview, the
 * share sheet and the publication queue cannot disagree about what a product
 * says. Two more sit around it: `finalizeProductPostText` puts the two facts a
 * post must not lose — the price and the availability — back into text a model
 * wrote, and `validateProductPostText` refuses a text that Meta would truncate
 * or that would advertise a price the product no longer has.
 *
 * Everything here is pure: the AI route, the publish route and the worker all
 * call it, and each has to be able to test it without a database.
 */

import { formatProductPrice } from "./product-price-format.ts";
import { findPriceMentions } from "./product-price-parsing.ts";
import { composeProductPostBody } from "./product-publishing-logic.ts";

/** What Instagram accepts in a caption. Facebook allows far more. */
export const INSTAGRAM_CAPTION_LIMIT = 2200;

export type ProductPostTextSource = "ai" | "manual";

export type ProductPostTextFields = {
  name: string;
  description: string;
  price: string | null;
  currency: string | null;
  availability: string;
  /** The approved text, or null/absent to compose it from the fields above. */
  postText?: string | null;
};

const AVAILABILITY_LABELS: Record<string, string> = {
  in_stock: "متوفر",
  out_of_stock: "غير متوفر",
  preorder: "متاح للطلب المسبق",
};

/**
 * Whether the text already states this availability. «غير متوفر» contains
 * «متوفر», so a plain substring check would read an out-of-stock sentence as a
 * promise that the product is in stock.
 */
function statesAvailability(text: string, availability: string): boolean {
  // Whitespace is normalised first because the lookbehind below is fixed-width:
  // «غير  متوفر» with two spaces (or a line break) slipped past it and read as a
  // promise that the product is in stock.
  const normalised = text.replace(/\s+/g, " ");
  if (availability === "in_stock") return /(?<!غير )متوفر/.test(normalised);
  if (availability === "out_of_stock") return /غير متوفر/.test(normalised);
  if (availability === "preorder") return /(طلب|الطلب) مسبق/.test(normalised);
  return false;
}

/**
 * The text a post of this product carries. An approved text wins; an empty one
 * is not an approval, so it falls back to the composition instead of publishing
 * a blank caption.
 */
export function productPostText(product: ProductPostTextFields): string {
  const approved = product.postText?.trim();
  return approved ? approved : composeProductPostBody(product);
}

/**
 * Every availability the text actually states. A post that promises «متوفر»
 * for a product that sold out contradicts the row it came from, and patching a
 * second label next to it would publish both promises at once.
 */
function statedAvailabilities(text: string): string[] {
  return Object.keys(AVAILABILITY_LABELS).filter((availability) =>
    statesAvailability(text, availability),
  );
}

function statesCurrentPrice(text: string, price: string | null): boolean {
  const amount = Number(String(price ?? "").replace(/[٬,]/g, ""));
  if (!Number.isFinite(amount)) return false;
  return findPriceMentions(text).some((mention) => Number(mention.value) === amount);
}

/**
 * The model writes the sentence; the price and the availability are facts it is
 * not trusted with. Whatever it forgot is appended here — once, and only when
 * it is actually missing — so a generated post never advertises a shelf of
 * shelves without saying what it costs.
 */
export function finalizeProductPostText(
  text: string,
  product: ProductPostTextFields,
): string {
  const lines = text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line, index, all) => line.trim() !== "" || (index > 0 && all[index - 1].trim() !== ""));
  const body = lines.join("\n").trim();
  if (!body) return "";

  const priceLine = formatProductPrice(product.price, product.currency);
  if (priceLine && !statesCurrentPrice(body, product.price)) {
    lines.push(priceLine);
  }

  const availabilityLabel = AVAILABILITY_LABELS[product.availability];
  if (availabilityLabel && !statesAvailability(body, product.availability)) {
    lines.push(availabilityLabel);
  }

  return lines.join("\n").trim();
}

export type ProductPostTextProblem =
  | "PRODUCT_POST_TEXT_REQUIRED"
  | "PRODUCT_POST_TEXT_TOO_LONG"
  | "PRODUCT_POST_TEXT_PRICE_MISMATCH"
  | "PRODUCT_POST_TEXT_AVAILABILITY_MISMATCH";

export type ProductPostTextVerdict =
  | { ok: true; text: string }
  | { ok: false; code: ProductPostTextProblem; message: string };

/**
 * Refuses before the queue, not after the post. Two failures motivated this:
 * Instagram silently cut captions past 2200 characters, and a text drafted
 * before a price change went out advertising the old number.
 */
export function validateProductPostText(input: {
  text: string;
  product: ProductPostTextFields;
  channels: readonly string[];
}): ProductPostTextVerdict {
  const text = input.text.trim();
  if (!text) {
    return {
      ok: false,
      code: "PRODUCT_POST_TEXT_REQUIRED",
      message: "نص المنشور فارغ. اكتبه أو استعد النص التلقائي.",
    };
  }

  if (
    input.channels.includes("instagram") &&
    text.length > INSTAGRAM_CAPTION_LIMIT
  ) {
    return {
      ok: false,
      code: "PRODUCT_POST_TEXT_TOO_LONG",
      message: `نص المنشور ${text.length} حرفاً، وأقصى ما يقبله إنستغرام ${INSTAGRAM_CAPTION_LIMIT}. اختصره أو أزل إنستغرام من الحسابات المختارة.`,
    };
  }

  const priceLabel = formatProductPrice(input.product.price, input.product.currency);
  const mentions = findPriceMentions(text);
  if (priceLabel && mentions.length > 0 && !statesCurrentPrice(text, input.product.price)) {
    return {
      ok: false,
      code: "PRODUCT_POST_TEXT_PRICE_MISMATCH",
      message: `النص يذكر سعراً لا يطابق سعر المنتج (${priceLabel}). صحّح السعر أو أعد توليد النص.`,
    };
  }

  // Availability is a fact like the price, and the criterion is the same: it is
  // verified as written before the text is stored and before it is published. A
  // draft that says the opposite of the row is refused rather than published
  // with two contradictory claims in it.
  if (AVAILABILITY_LABELS[input.product.availability]) {
    const contradicted = statedAvailabilities(text).filter(
      (availability) => availability !== input.product.availability,
    );
    if (contradicted.length > 0) {
      return {
        ok: false,
        code: "PRODUCT_POST_TEXT_AVAILABILITY_MISMATCH",
        message: `النص يذكر توفراً لا يطابق حالة المنتج «${AVAILABILITY_LABELS[input.product.availability]}». صحّح النص أو أعد توليده.`,
      };
    }
  }

  return { ok: true, text };
}
