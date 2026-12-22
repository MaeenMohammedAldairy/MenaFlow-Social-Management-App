import { containsIgnoringSpacing, foldArabicLetters, stripArabicDiacritics, toLatinDigits } from "./arabic-text.ts";
import {
  findNumberMentions,
  normalizePriceTextPreservingLines,
  type PriceMention,
} from "./product-price-parsing.ts";

function fold(text: string): string {
  return foldArabicLetters(stripArabicDiacritics(toLatinDigits(text.normalize("NFKC"))))
    .toLowerCase().replace(/\s+/g, " ").trim();
}

/** Conservative semantic check: an unrecognised or contradictory quote needs a person. */
export function supportedAvailability(value: unknown, quote: unknown): boolean {
  if (typeof quote !== "string") return false;
  const text = fold(quote);
  const negativePattern = /(?:غير|مش|مو|مب|ليس|ليست|ما|لا)\s*(?:متوفر|متاح|موجود)|لا\s*يوجد|نفد(?:ت)?|خلص(?:ت)?|sold\s*out|out\s*of\s*stock|no\s+stock|unavailable|not\s+(?:in\s+stock|available)|isn[’']?t\s+available/gi;
  const negative = negativePattern.test(text);
  const remainder = text.replace(negativePattern, " ");
  const preorder = /طلب\s*مسبق|حجز\s*مسبق|pre[ -]?order/i.test(remainder);
  const positive = /متوفر|متاح|موجود|in\s*stock|available/i.test(remainder);
  // Mixed or unrecognised statements cannot establish a single status.
  if (Number(negative) + Number(preorder) + Number(positive) !== 1) return false;
  if (negative) return value === "out_of_stock";
  if (preorder) return value === "preorder";
  return value === "in_stock" && positive;
}

/**
 * Availability derived from the merchant's own text when the model quoted
 * none. Measured live: 54 cards carried availability words in the ad while the
 * field stayed null, because the model's evidence quote was missing even
 * though the words were written. Each line is judged on its own with the same
 * conservative rule as a quote; questions («متوفر؟») and a message that says
 * both things derive nothing.
 */
export function deriveAvailabilityFromText(
  text: string,
): "in_stock" | "out_of_stock" | "preorder" | null {
  const seen = new Set<"in_stock" | "out_of_stock" | "preorder">();
  for (const segment of text.split(/\n|(?<=[.!؟])\s+/u)) {
    const trimmed = segment.trim();
    if (!trimmed || /[؟?]/u.test(trimmed)) continue;
    if (/^(?:هل|متى|وين|أين|كم|عندك)\b/u.test(trimmed)) continue;
    if (supportedAvailability("in_stock", trimmed)) seen.add("in_stock");
    else if (supportedAvailability("out_of_stock", trimmed)) seen.add("out_of_stock");
    else if (supportedAvailability("preorder", trimmed)) seen.add("preorder");
    if (seen.size > 1) return null;
  }
  return seen.size === 1 ? [...seen][0]! : null;
}

/**
 * Deterministic category derivation for ads that never state one.
 *
 * The extraction prompt keeps `category` a literal source phrase only (a
 * taxonomy word the model invents is dropped by the grounding gate), and
 * supplier ads almost never utter a category phrase — 181 of 186 live
 * products carried none. This derivation is the deliberate second tier: it
 * never touches the literal gate, it only fills the gap afterwards from
 * distinctive product words, and the result is marked `derived_rules` at
 * the call site so the merchant sees it as a suggestion, not catalog truth.
 * Specific phrases are ordered before generic ones; doubt returns null.
 */
const CATEGORY_RULES: Array<{ category: string; keywords: string[] }> = [
  {
    category: "سيارات وإكسسواراتها",
    keywords: [
      "منظم سياره", "حامل سياره", "غطاء سياره", "فرش سياره",
      "ممسحه سياره", "حامل جوال للسياره",
    ],
  },
  {
    category: "ملابس داخلية",
    keywords: [
      "حماله صدر", "حمالات صدر", "صدريه", "كلوت", "مشد",
      "ملابس داخليه", "قميص نوم", "لانجري",
    ],
  },
  {
    category: "أطفال وألعاب",
    keywords: [
      "العاب اطفال", "لعبه اطفال", "دميه", "حفاض", "رضاعه اطفال",
      "شفاط حليب", "عربيه اطفال", "مكعبات بناء",
    ],
  },
  {
    category: "عطور وبخور",
    keywords: ["عطر", "بخور", "مسك", "عود", "معطر جو", "perfume"],
  },
  {
    category: "عناية وجمال",
    keywords: [
      "زيت شعر", "زيت طبيعي", "زيوت طبيعيه", "كريم", "شامبو",
      "سيروم", "لوشن", "واقي شمس", "صابون",
    ],
  },
  {
    category: "مطبخ وأدواته",
    keywords: [
      "قدر ضغط", "مقلاه", "سكين مطبخ", "خلاط", "عصاره",
      "قلايه هوائيه", "غلايه", "محضر طعام", "حافظه طعام",
    ],
  },
  {
    category: "إضاءة",
    keywords: ["مصباح", "لمبه", "كشاف", "شريط اضاءه", "اضاءه ليد", "فانوس"],
  },
  {
    category: "رياضة ولياقة",
    keywords: ["دمبل", "حزام مقاومه", "بساط يوغا", "قفاز ملاكمه", "جهاز رياضي"],
  },
  {
    category: "أحذية",
    keywords: ["حذاء", "صندل", "شبشب", "جزمه", "نعال", "كوتشي"],
  },
  {
    category: "ملابس نسائية",
    keywords: [
      "فستان", "عبايه", "جلابيه", "بلوزه", "تنوره",
      "طقم نسائي", "بيجامه", "بجامه",
    ],
  },
  {
    category: "ملابس رجالية",
    keywords: ["ثوب", "دشداشه", "قميص رجالي", "بنطلون", "جاكيت رجالي"],
  },
  {
    category: "أجهزة منزلية",
    keywords: ["غساله", "ثلاجه", "مكيف", "فرن كهربائي", "ميكروويف", "مكنسه", "سخان"],
  },
  {
    category: "أثاث ومستلزمات منزل",
    keywords: [
      "وساده", "مقعد", "كرسي", "طاوله", "كنبه", "ستاره",
      "سجاده", "مرتبه", "منظم تخزين", "رف تخزين",
    ],
  },
  {
    category: "إلكترونيات وهواتف",
    keywords: [
      "شاحن", "باور بانك", "سماعه", "سماعات", "كيبل شحن",
      "محول كهرباء", "هاتف", "جوال", "ايفون", "سامسونج",
      "جراب هاتف", "حمايه شاشه",
    ],
  },
];

function foldCategoryText(text: string): string {
  return fold(text).replace(/ة/g, "ه").replace(/ى/g, "ي");
}

const FOLDED_CATEGORY_RULES = CATEGORY_RULES.map((rule) => ({
  category: rule.category,
  keywords: rule.keywords.map(foldCategoryText),
}));

function matchCategoryTier(text: string): string | null {
  if (!text.trim()) return null;
  const folded = foldCategoryText(text);
  for (const rule of FOLDED_CATEGORY_RULES) {
    if (rule.keywords.some((keyword) => folded.includes(keyword))) {
      return rule.category;
    }
  }
  return null;
}

/**
 * Derive a category from the product's own words when the ad stated none.
 * The name/aliases tier (what the product IS) wins over the free-text tier
 * (what the ad also mentions); within a tier, specific rules beat generic
 * ones. Returns null when nothing distinctive matches — doubt stays empty.
 */
export function deriveCategoryFromText(input: {
  name?: string | null;
  aliases?: string[];
  text?: string | null;
}): string | null {
  const identity = [input.name ?? "", ...(input.aliases ?? [])].join(" ");
  return (
    matchCategoryTier(identity) ??
    (input.text ? matchCategoryTier(input.text) : null)
  );
}

/** A variant quote must contain its label and a single, matching price. */
export function supportedVariantQuote(label: string, price: string, quote: unknown): boolean {
  if (typeof quote !== "string" || !quote.trim()) return false;
  // Common merchant synonyms for compartments; preserve number boundaries.
  const normalizeLabel = (value: string) => fold(value).replace(/فتحات|خانات/g, "خانات");
  if (!containsIgnoringSpacing(normalizeLabel(quote), normalizeLabel(label))) return false;
  const labelNumbers = new Set(findNumberMentions(label).map((mention) => mention.value));
  const numbers = findNumberMentions(quote).map((mention) => mention.value);
  return numbers.includes(price) && numbers.every((number) => number === price || labelNumbers.has(number));
}

/**
 * Pairs a size label with its price from the merchant's own line when the
 * model's variant quote does not show both together.
 *
 * Only 5 of 300 live suggestions carried variants, although «6 فتحات… 8
 * فتحات…» ads are routine: the model named the sizes but quoted the label and
 * the price in separate fragments, so the strict quote check dropped every
 * pair. The rescue works in the same normalized text the price mentions were
 * read from: find the label's line, look at the price mentions on it, and take
 * the amount only when the line leaves no choice — one distinct amount, or the
 * amount nearest the label when it is the one the model claimed. The returned
 * quote is the merchant's own substring from label to price.
 */
export function rescueVariantPairing(
  label: string,
  claimedPrice: string | null,
  sourceText: string,
  mentions: readonly PriceMention[],
): { price: string; quote: string } | null {
  const normalized = normalizePriceTextPreservingLines(sourceText);
  const labelNormalized = normalizePriceTextPreservingLines(label);
  if (!normalized || !labelNormalized) return null;
  const labelNumbers = new Set(
    findNumberMentions(labelNormalized).map((mention) => mention.value),
  );
  // Spaceless view (spaces/tabs removed, newlines kept) so «6فتحات» in the ad
  // matches the label «6 فتحات» the model reported, with an index map back.
  const toOriginal: number[] = [];
  const spacelessChars: string[] = [];
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i]!;
    if (ch === " " || ch === "\t" || ch === "\r") continue;
    spacelessChars.push(ch);
    toOriginal.push(i);
  }
  const spaceless = spacelessChars.join("");
  const labelSpaceless = labelNormalized.replace(/[^\S\n]/gu, "");
  if (!labelSpaceless) return null;
  const toSpaceless = new Array<number>(normalized.length).fill(-1);
  toOriginal.forEach((originalIndex, spacelessIndex) => {
    toSpaceless[originalIndex] = spacelessIndex;
  });
  let searchFrom = 0;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const labelStart = spaceless.indexOf(labelSpaceless, searchFrom);
    if (labelStart === -1) return null;
    const labelEnd = labelStart + labelSpaceless.length;
    searchFrom = labelEnd;
    const lineStart = spaceless.lastIndexOf("\n", labelStart - 1) + 1;
    const nextBreak = spaceless.indexOf("\n", labelEnd);
    const lineEnd = nextBreak === -1 ? spaceless.length : nextBreak;
    const lineMentions = mentions.filter((mention) => {
      const at = toSpaceless[mention.index];
      return at >= lineStart && at < lineEnd && !labelNumbers.has(mention.value);
    });
    const distinct = [...new Set(lineMentions.map((mention) => mention.value))];
    let chosen: PriceMention | undefined;
    if (distinct.length === 1) {
      chosen = lineMentions[0];
    } else if (distinct.length > 1) {
      // Several amounts on the line: trust the pairing only when the nearest
      // amount to the label is the one the model claimed for this size.
      let nearest: PriceMention | undefined;
      let nearestDistance = Number.POSITIVE_INFINITY;
      for (const mention of lineMentions) {
        const at = toSpaceless[mention.index]!;
        const distance =
          at >= labelEnd ? at - labelEnd : labelStart - at;
        if (distance < nearestDistance) {
          nearestDistance = distance;
          nearest = mention;
        }
      }
      if (nearest && claimedPrice !== null && nearest.value === claimedPrice) {
        chosen = nearest;
      }
    }
    if (!chosen) continue;
    const chosenAt = toSpaceless[chosen.index]!;
    const from = Math.min(
      toOriginal[labelStart]!,
      toOriginal[chosenAt]!,
    );
    const to = Math.max(
      toOriginal[labelEnd - 1]! + 1,
      toOriginal[chosenAt]! + chosen.raw.length,
    );
    const quote = normalized.slice(from, to).trim();
    if (quote && supportedVariantQuote(label, chosen.value, quote)) {
      return { price: chosen.value, quote };
    }
  }
  return null;
}
