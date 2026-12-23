/**
 * product-price-parsing.ts
 *
 * Reading a price the way a Yemeni or Gulf merchant writes one.
 *
 * The extraction path used to accept a price only when a currency word sat
 * directly next to the digits, so «25 ألف», «20 الف» and «30$» produced nothing
 * at all — silently, because the field was nulled instead of reported. Live
 * measurement: 0 of 12 product suggestions carried a price while 8 messages in
 * the same workspace mentioned one.
 *
 * This module separates the two jobs that were tangled together:
 *   • *parse* what the merchant wrote (a number, a thousands word, a separator);
 *   • *report* how well it is grounded (`confirmed` / `unquoted` / `ambiguous`),
 *     which is what decides whether a product may be drafted automatically.
 *
 * Pure: no database, no model, no side effects.
 */

import { currencyCodeFromEvidence } from "./product-currency-resolution.ts";
import {
  collapseArabicLetterRuns,
  collapseWhitespace,
  collapseWhitespacePreservingLines,
  foldArabicLetters,
  snapToTokenBoundary,
  stripArabicDiacritics,
  toLatinDigits,
} from "./arabic-text.ts";

/**
 * Words that scale a number instead of naming a currency.
 *
 * The hamza is optional in writing the way merchants write it: «25 ألف» and
 * «25 الف» are the same thousand, and «الاف»/«آلاف» are the same thousands. A
 * pattern that insisted on one spelling read «25 الف» as a bare 25, which is how
 * a scaled price was lost rather than mis-scaled.
 */
const THOUSANDS_WORDS = String.raw`(?:[أآا]?ل[ا]?ف(?:ين|ان)?|[kK])`;

/** Currency words and codes, including the shapes the old pattern missed. */
const CURRENCY_TOKEN = String.raw`(?:ر\s*ي+\s*ا+\s*ل+|ر\.\s*[سيقع]\.?|د\.\s*[إأاكب]\.?|ج\.\s*م\.?|SAR|YER|AED|KWD|QAR|OMR|BHD|EGP|JOD|IQD|MAD|TND|DZD|LBP|LYD|SDG|SYP|TRY|USD|EUR|GBP|دولار(?:ات)?|سعودي(?:ة|ه)?|يمني(?:ة|ه)?|اماراتي(?:ة|ه)?|إماراتي(?:ة|ه)?|مصري(?:ة|ه)?|كويتي(?:ة|ه)?|قطري(?:ة|ه)?|عماني(?:ة|ه)?|بحريني(?:ة|ه)?|اردني(?:ة|ه)?|أردني(?:ة|ه)?|دينار|درهم|جنيه|يورو|ليرة|ليره)`;

export type PriceMention = {
  /** The digits as written, in Latin form, separators kept. */
  raw: string;
  /** Currency words touching the number, in the order they were written. */
  currencies: string[];
  /** Decimal string (`"25000"`, `"2500.50"`) after separators/multipliers. */
  value: string;
  /** The number was scaled by «ألف»/«k». */
  multiplied: boolean;
  /** A currency word or code sits next to the number. */
  hasCurrency: boolean;
  /** Offset of the match in the normalized text. */
  index: number;
  /**
   * The words written between this number and the numbers (or the line) around
   * it — the only text that can say *which* currency this amount is in.
   *
   * `currencies` answers "is there a currency word touching the digits"; it is
   * one matched token, and «ريال يمني» is two. Resolving a currency code needs
   * the whole phrase, and it must not reach past the next number: in
   * «بـ 3,000 او 21 ريال سعودي» the rial belongs to the 21, and reading it onto
   * the 3,000 would print a Saudi price on a Yemeni amount.
   */
  neighbourhood: string;
  /** Explicit price context, not proof of a currency. */
  priceLabel?: string;
  /**
   * The number is governed by a delivery/shipping/deposit/guarantee label
   * («التوصيل 1000 ريال», «عربون 500 ريال») — money around the product, not the
   * product's price. Such mentions stay visible to `findNumberMentions` but are
   * never price candidates (A1).
   */
  deliveryContext?: boolean;
};

/**
 * Arabic-Indic digits to Latin; diacritics and tatweel removed.
 *
 * Tatweel («ريــال») is decoration, and without this a decorative spelling of
 * the currency word would read as "no price mentioned".
 */
/**
 * Persian yeh/kaf to their Arabic letters. NFKC decomposes the rial sign
 * «﷼» (U+FDFC) into «ریال» spelled with a Persian yeh (U+06CC), which the
 * currency token — written with an Arabic yeh (U+064A) — never matched:
 * «9500 الف ﷼» read as a price with no currency beside it.
 */
function foldPersianLetters(value: string): string {
  return value.replace(/ی/g, "ي").replace(/ک/g, "ك");
}

export function normalizePriceText(value: string): string {
  return collapseWhitespace(
    toLatinDigits(stripArabicDiacritics(foldPersianLetters(value.normalize("NFKC")))),
  );
}

/**
 * Same digit/diacritic normalization as `normalizePriceText`, while preserving
 * line breaks so a currency written at the end of one line («195000 الف ريال»
 * or «499 ريال سعودي») cannot bleed onto a SKU or camera watermark on the next
 * line («1552», «OnePlus 12»).
 */
export function normalizePriceTextPreservingLines(value: string): string {
  return collapseWhitespacePreservingLines(
    toLatinDigits(stripArabicDiacritics(foldPersianLetters(value.normalize("NFKC")))),
  );
}

/**
 * Turns one written number into a decimal string.
 *
 * `1,500` and `1.500` are thousands groups (English and European habits),
 * while `2.50` is a decimal. The rule that tells them apart is the group size:
 * exactly three digits after the last separator means a thousands separator.
 */
function toDecimal(digits: string): string | null {
  const grouped = /^(\d{1,3})(?:[,.\u066C]\d{3})+$/.exec(digits);
  if (grouped) return digits.replace(/[,.\u066C]/g, "");
  const decimal = /^(\d+)(?:[.,](\d{1,2}))?$/.exec(digits);
  if (!decimal) return null;
  return decimal[2] ? `${decimal[1]}.${decimal[2]}` : decimal[1];
}

function applyMultiplier(value: string, multiplier: string): string | null {
  const word = multiplier.toLocaleLowerCase();
  const scale = /ين|ان/.test(word) ? 2_000 : 1_000;
  const [whole, fraction = ""] = value.split(".");
  const wholeBig = BigInt(whole);
  // Colloquial MENA ads often write the full thousands amount AND append
  // «ألف/الف» for emphasis («65000 الف ريال», «195000 الف ريال», «15,000 ألف»,
  // «9500 الف ريال», «28500 الف ريال»). Scaling an integer that already carries
  // its thousands digits turns 65,000 into 65,000,000 and 9,500 into 9,500,000.
  // The guard used to demand a whole multiple of 1,000, which let every price
  // ending in 500 («9500», «28500») straight through to the ×1000. A genuine
  // scaled amount is written short («25 ألف», «999 ألف») or decimal
  // («9.5 ألف»), never with thousands digits already present.
  if (!fraction && scale === 1_000 && wholeBig >= 1_000n) {
    return whole;
  }
  if (!fraction) return String(wholeBig * BigInt(scale));
  // Scale the fraction with the whole («9.5 ألف» = 9500), instead of appending
  // it after scaling («9.5 ألف» used to read as 9000.5).
  const divisor = 10n ** BigInt(fraction.length);
  const scaledNumerator =
    (wholeBig * divisor + BigInt(fraction)) * BigInt(scale);
  const scaledWhole = scaledNumerator / divisor;
  const scaledFraction = scaledNumerator % divisor;
  if (scaledFraction === 0n) return String(scaledWhole);
  const fractionText = String(scaledFraction)
    .padStart(fraction.length, "0")
    .replace(/0+$/, "");
  return fractionText ? `${scaledWhole}.${fractionText}` : String(scaledWhole);
}

const NUMBER_BODY = String.raw`\d+(?:[.,\u066C]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?`;
/** Lead-in that makes a following number a price («فقط بـ 2500»). */
const PRICE_LEAD_IN = new RegExp(String.raw`(?:فقط\s*ب|بالريال|بالسعودي)\s*$`, "u");

/**
 * A currency word plus the qualifier written directly after it — «ريال يمني»,
 * «الريال السعودي» — which is the half a token-by-token scan loses.
 */
const CURRENCY_PHRASE = new RegExp(
  String.raw`(?:${CURRENCY_TOKEN})(?:\s+(?:ال)?[\p{L}\p{M}_]+)?`,
  "u",
);

/**
 * Tokens allowed between a leading currency word and its digits on the same
 * line (e.g. «بالريال السعودي: 125», «ريال يمني فقط ب 4500»). Keeping this
 * list closed prevents a trailing currency from bleeding across a brand/model
 * token («499 ريال سعودي OnePlus 12») into a fake price option.
 */
const BEFORE_CURRENCY_CONNECTOR = String.raw`(?:و?ب?(?:ال)?(?:${CURRENCY_TOKEN})|فقط|ب|سعر|السعر|بسعر|نحو|حوالي)`;

const currencyBefore = new RegExp(String.raw`(?:${CURRENCY_TOKEN}|\$)\s*$`, "u");
const currencyAfter = new RegExp(
    String.raw`^\s*(?:\$\s*(?:${CURRENCY_TOKEN})?|(?:${CURRENCY_TOKEN})|\$)`,
    "u",
  );
const multiplierAfter = new RegExp(String.raw`^\s*(${THOUSANDS_WORDS})(?![\p{L}])`, "u");
const currencyWordsBefore = new RegExp(
    String.raw`(?:^|[\s:(\-–—*،/])(?:و?ب?(?:ال)?)?(${CURRENCY_TOKEN})(?:[\s:(\-–—*،/]+${BEFORE_CURRENCY_CONNECTOR})*[\s:(\-–—*،/]*\$?\s*$`,
    "u",
  );
const currencyWordsAfter = new RegExp(
    String.raw`^(?:[\s:\-–—*،/]*(?:${THOUSANDS_WORDS}|فقط|ال))?[\s:\-–—*،/]*(?:و?ب?(?:ال)?)?(${CURRENCY_TOKEN})(?![\p{L}])`,
    "u",
  );
const currencyPhraseAtStart = new RegExp(String.raw`^\s*(${CURRENCY_PHRASE.source})`, "u");

/**
 * Money that is not the product's price: a delivery/shipping fee, a deposit
 * («عربون») or a guarantee charged on top — «التوصيل 1000 ريال», «رسوم التوصيل
 * 1000», «عربون 500 ريال», «1000 ريال توصيل». Counted as price candidates, those
 * turned one real price plus one delivery fee into a false «ambiguous» (A1).
 * They stay visible in `findNumberMentions` but are never price mentions.
 *
 * «مع التوصيل بـ 5000» / «بدون توصيل: 5000» are deliberately NOT fees: the
 * number is the price, with delivery merely included or excluded.
 */
const DELIVERY_WORD =
  /^(?:التوصيل|توصيل|الشحن|شحن|الديليفري|ديليفري|العربون|عربون|الضمان|ضمان|delivery|shipping|deposit)$/iu;
const INCLUDE_GUARD = /^(?:مع|بدون|دون|شامل)$/u;

function wordTokens(text: string): string[] {
  return text
    .replace(/[*_~`]/g, "")
    .split(/[\s:،\-–—/()]+/u)
    .filter(Boolean);
}

/** «والعربون» governs like «العربون»: test a token with its leading «و» too. */
function wordIs(pattern: RegExp, token: string): boolean {
  return (
    pattern.test(token) ||
    (token.length > 2 && token.startsWith("و") && pattern.test(token.slice(1)))
  );
}

function isDeliveryContext(
  beforeWords: string,
  afterWords: string,
  hasFollowingNumber: boolean,
): boolean {
  const before = wordTokens(beforeWords);
  while (
    before.length > 0 &&
    /^(?:ب|فقط|و|وب)$/u.test(before[before.length - 1]!)
  ) {
    before.pop();
  }
  const last = before.at(-1);
  const prev = before.at(-2);
  if (last && wordIs(DELIVERY_WORD, last)) {
    return !(prev && wordIs(INCLUDE_GUARD, prev));
  }
  // «عربون الحجز 500» — the deposit word governs through one noun.
  if (
    prev &&
    wordIs(DELIVERY_WORD, prev) &&
    last &&
    wordIs(/^(?:الحجز|الطلب)$/u, last) &&
    !(before.at(-3) && wordIs(INCLUDE_GUARD, before.at(-3)!))
  ) {
    return true;
  }
  // Trailing fee: «1000 ريال توصيل», «1000 ريال أجرة التوصيل». The delivery word
  // must close the phrase — in «4500 ريال، التوصيل 1000» it governs the NEXT
  // amount (caught by the before-side check there), not this one.
  if (hasFollowingNumber) return false;
  const after = wordTokens(afterWords);
  while (after.length > 0 && /^(?:فقط|و)$/u.test(after[after.length - 1]!)) {
    after.pop();
  }
  const lastAfter = after.at(-1);
  if (lastAfter && wordIs(DELIVERY_WORD, lastAfter)) {
    const prevAfter = after.at(-2);
    return !(prevAfter && wordIs(INCLUDE_GUARD, prevAfter));
  }
  return false;
}

// These phrases identify a selectable amount, never a default currency. A
// leading «السعر: 9 أشهر» is a size tier, not a nine-rial offer.
function localPriceLabel(before: string, after: string, value: string): string | undefined {
  if (Number(value) < 1 || Number(value) >= 100_000_000 ||
      /^\s*(?:أشهر|اشهر|شهر|سنوات|سنة|سنه|عام|إلى|الى|وات|واط|سم|كجم|كيلو|لتر|قطعة|حبات|%|٪)/u.test(after)) return;
  if (/^\s*(?:rpm|mah|kw|gb|hz|pcs|cm|mm|watts?\b|w\b|ml\b|kg\b|دورة|دقيق[ةه]|مل(?:ي|ل)?(?![\p{L}])|حب[ةه]|قطع(?:ة|ه)?(?![\p{L}]))/iu.test(after)) return;
  const lead = before.replace(/[*_~`]/g, "").trim().replace(/[. :،-]+ب?$/, "").trim();
  const tail = after.replace(/^[*_~` :،-]+/, "").trim();
  const prefix = lead.match(/(?:^|\s)((?:لل|ال)?(?:جنوب|شمال)ي?[ةه]?|(?:العمل[ةه] )?(?:ال|بال)?(?:قديم|جديد)[ةه]?|(?:مع|بدون) (?:ال)?علب[ةه]|(?:ال)?(?:أصلي|اصلي|عادي|تجاري|جمل[ةه]|قطاعي|مفرق|تجزئ[ةه])|(?:بال)?سعودي|(?:ال)?(?:لون|مقاس|حجم) [\p{L}]{2,12})$/u)?.[1];
  const suffix = tail.match(/^((?:لل|ال)?(?:جنوب|شمال)ي?[ةه]?|(?:مع|بدون) (?:ال)?علب[ةه])(?=$|[^\p{L}])/u)?.[1];
  if (suffix) return suffix;
  if (prefix && (/(?:قديم|جديد|لون|حجم|مقاس|عادي|اصلي|أصلي)/u.test(prefix)
    ? /(?:[:ب]|السعر)\s*[*_]*\s*$/u.test(before) || /العمل[ةه]|السعر/u.test(lead) : true)) return prefix;
  if (/(?:^|\s)ب?(?:ال)?سعر(?:\s+فقط)?$/u.test(lead)) return "السعر";
  return undefined;
}

/**
 * Every number in the text, priced or not, with its grounding flags.
 *
 * Adjacency is read from the context around the digits rather than from one
 * long alternation, so «45 ريال», «ريال 45», «25 ألف», «25 ألف ريال» and «30$»
 * share one rule: a currency word before or after, or a thousands word right
 * after.
 */
export function findNumberMentions(text: string): PriceMention[] {
  const normalized = normalizePriceTextPreservingLines(text);
  if (!normalized) return [];
  const numbers = new RegExp(NUMBER_BODY, "g");
  const mentions: PriceMention[] = [];
  // Paired regional quotes are price evidence even without a currency word.
  // Never interpret a lone «جديد 2026» as a price or assume a conversion rate.
  // Bind paired labels to the actual digits, never to unrelated numbers
  // elsewhere in the same post (specs, model codes, dates or stock counts).
  const pairedLabels = new Map<number, string>();
  const pairPatterns = [
    /(?:^|\n)\s*(?:(?:ال)?سعر\s*:?\s*)?((?:ال)?قديم[ةه]?)\s*:?\s*([\d.,٬٫]+)\s*و?((?:ال)?جديد[ةه]?)\s*:?\s*([\d.,٬٫]+)(?=\s*(?:\n|$))/gdu,
    /(?:^|\n)\s*(?:ال)?سعر\s*:?\s*(صنعاء|قبل)\s*:?\s*([\d.,٬٫]+)\s*و?(عدن|بعد)\s*:?\s*([\d.,٬٫]+)(?=\s*(?:\n|$))/gdu,
  ];
  for (const pattern of pairPatterns) {
    for (const pair of normalized.matchAll(pattern)) {
      if ((pair[1] === "صنعاء") !== (pair[3] === "عدن")) continue;
      if ([pair[2], pair[4]].some(v => /^(?:19|20)\d{2}$/.test(v))) continue;
      pairedLabels.set(pair.indices![2][0], pair[1]);
      pairedLabels.set(pair.indices![4][0], pair[3]);
    }
  }
  for (const match of normalized.matchAll(numbers)) {
    const digits = match[0];
    const index = match.index ?? 0;
    const lineStart = normalized.lastIndexOf("\n", index - 1) + 1;
    const lineEndRaw = normalized.indexOf("\n", index + digits.length);
    const lineEnd = lineEndRaw === -1 ? normalized.length : lineEndRaw;
    const before = normalized.slice(Math.max(lineStart, index - 24), index);
    const after = normalized.slice(
      index + digits.length,
      Math.min(lineEnd, index + digits.length + 24),
    );
    const decimal = toDecimal(digits);
    if (!decimal) continue;
    const scaled = multiplierAfter.exec(after);
    const value = scaled ? applyMultiplier(decimal, scaled[1]) : decimal;
    if (!value) continue;
    // A neighbourhood ends where another number or another line begins, so a
    // bundle joined into one text cannot lend one message's currency to another.
    const boundary = /\p{N}|\n/u;
    const nextNumber = after.search(boundary);
    const afterWords = nextNumber === -1 ? after : after.slice(0, nextNumber);
    const beforeMatch = [...before.matchAll(new RegExp(boundary.source, "gu"))].at(-1);
    const beforeWords = before.slice((beforeMatch?.index ?? -1) + 1);
    const beforeCurrencyMatch = currencyWordsBefore.exec(beforeWords);
    const afterCurrencyMatch = currencyWordsAfter.exec(afterWords);
    const currencies = [
      ...(beforeCurrencyMatch?.slice(1) ?? []),
      ...(afterCurrencyMatch?.slice(1) ?? []),
    ];
    // Keep the currency phrase, not the whole window: the card shows this text,
    // and «واط) بشاشة لمس — بسعر» around a number is not evidence of a unit.
    const phraseBefore = beforeCurrencyMatch
      ? [...beforeWords.matchAll(new RegExp(CURRENCY_PHRASE.source, "gu"))].at(-1)?.[0]
      : undefined;
    // Step past an immediate thousands word («65000 الف ريال», «25 ألف ريال»)
    // so the currency written right after it still lands in `neighbourhood`.
    const afterCurrencySlice = scaled
      ? afterWords.slice(scaled[0].length)
      : afterWords;
    const phraseAfter = currencyPhraseAtStart.exec(afterCurrencySlice)?.[0];
    // The second tier of «تعديل السعر الأصلي ب1000 العادي 700» has
    // neither currency nor a repeated price lead-in. Require the same line.
    const tier = beforeWords.trim().match(/(?:^|\s)((?:ال)?(?:عادي|تجاري|أصلي|اصلي))$/u)?.[1];
    const priceLabel = pairedLabels.get(index) ?? localPriceLabel(beforeWords, afterWords, value) ??
      (tier && /(?:السعر|بسعر)/u.test(normalized.slice(Math.max(lineStart, index - 64), index)) && Number(value) >= 100 &&
        !/^\s*(?:rpm|mah|وات|واط|قطعة|مل|سم|%)/iu.test(after) ? tier : undefined);
    const saudiOption = /بالسعودي\s+(?:مع|بدون)\s+(?:ال)?علب[ةه]\s*$/u.test(beforeWords);
    const neighbourhood = [saudiOption ? "سعودي" : phraseBefore, phraseAfter]
      .filter(Boolean)
      .join(" ")
      .trim();
    const deliveryContext = isDeliveryContext(
      beforeWords,
      afterWords,
      nextNumber !== -1,
    );
    mentions.push({
      raw: digits,
      value,
      currencies,
      neighbourhood,
      ...(priceLabel ? { priceLabel } : {}),
      ...(deliveryContext ? { deliveryContext: true } : {}),
      multiplied: Boolean(scaled),
      hasCurrency:
        saudiOption ||
        currencies.length > 0 ||
        currencyBefore.test(beforeWords) ||
        currencyAfter.test(afterWords) ||
        PRICE_LEAD_IN.test(beforeWords),
      index,
    });
  }
  return dedupeMentions(mentions);
}

function dedupeMentions(mentions: PriceMention[]): PriceMention[] {
  const seen = new Set<string>();
  const result: PriceMention[] = [];
  for (const mention of mentions) {
    const key = `${mention.value}@${mention.index}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(mention);
  }
  return result;
}

/**
 * Every number in the text that reads as a price: a currency word beside it, a
 * thousands word after it, or a «فقط بـ» lead-in.
 */
export function findPriceMentions(text: string): PriceMention[] {
  return findNumberMentions(text).filter(isPriceMention);
}

function isPriceMention(mention: PriceMention): boolean {
  // A delivery fee or deposit beside the price is not a second price (A1).
  if (mention.deliveryContext) return false;
  return mention.hasCurrency || mention.multiplied || Boolean(mention.priceLabel);
}

/** True when the text offers more than one distinct price — never guess. */
export function hasAmbiguousPriceMentions(text: string): boolean {
  return new Set(findPriceMentions(text).map((mention) => mention.value)).size > 1;
}

export type PriceStatus =
  /** One price in the quoted evidence, matched by the extracted value. */
  | "confirmed"
  /** The value appears in a source but the quote does not ground a price. */
  | "unquoted"
  /** The source offers several prices; the value needs a human choice. */
  | "ambiguous"
  /** No price was written anywhere in the sources. */
  | "missing";

export type PriceOption = {
  label?: string;
  currency?: string | null;
  sourceLine?: number;
  origin?: "message" | "image";
  /** Decimal price value (e.g. "700", "2100"). */
  price: string;
  /** The digits as written in the message. */
  raw: string;
  /** Nearby currency phrase around this amount, when present. */
  currencyEvidence: string | null;
  /** Short snippet from the message around this price (e.g. «السعر للجنوب 2100 ريال فقط»). */
  context: string;
  /**
   * The amount the extraction resolved to (or the only option): the card badges
   * it «الأرجح» instead of presenting every price as equally likely (A1).
   */
  preferred?: boolean;
};

export type ParsedPrice = {
  /** Decimal string, or `null` when there is nothing trustworthy to store. */
  price: string | null;
  status: PriceStatus;
  /** The merchant's own words for the number, kept verbatim for the card. */
  raw: string | null;
  /**
   * The text written around the number the value was matched in, or `null`.
   *
   * A currency is decided by what sits next to the amount, and the quote a model
   * returns is often just the digits («2500»). Handing the caller this phrase is
   * what lets `product-currency-resolution.ts` read «2500 ريال يمني» from the
   * merchant's own message instead of giving up: measured on the live workspace,
   * 0 of 57 suggestions had a currency because nothing looked past the quote.
   */
  currencyEvidence: string | null;
  /**
   * Every distinct price mentioned in the source text with its surrounding
   * phrase, so multi-price offers (e.g. North vs. South Yemen pricing or
   * wholesale vs. retail) stay selectable in the review card instead of hiding
   * the alternate amounts.
   */
  options?: PriceOption[];
};

/** Characters of context shown on each side of an advertised price. */
const PRICE_OPTION_CONTEXT = 28;

function buildPriceOptions(
  sourceText: string,
  mentions: readonly PriceMention[],
): PriceOption[] {
  const normalized = normalizePriceTextPreservingLines(sourceText);
  if (!normalized || mentions.length === 0) return [];
  const seen = new Set<string>();
  const options: PriceOption[] = [];
  let line = 1;
  let nextBreak = normalized.indexOf("\n");
  for (const mention of mentions) {
    while (nextBreak >= 0 && nextBreak < mention.index) {
      line++;
      nextBreak = normalized.indexOf("\n", nextBreak + 1);
    }
    const unit = mention.neighbourhood;
    const normalizedUnit = collapseArabicLetterRuns(
      stripArabicDiacritics(foldArabicLetters(unit.normalize("NFKC"))),
    )
      .replace(/\s+/g, " ")
      .trim();
    const currency =
      currencyCodeFromEvidence(unit) ??
      (/^(?:ال)?سعودي(?:\s+(?:ال)?ريال)?(?:\s+فقط)?$/u.test(normalizedUnit)
        ? "SAR"
        : /^(?:ال)?يمني(?:\s+(?:ال)?ريال)?(?:\s+فقط)?$/u.test(normalizedUnit)
          ? "YER"
          : null);
    const label = mention.priceLabel === "السعر" ? undefined : mention.priceLabel;
    const key = JSON.stringify([mention.value, currency, label]);
    if (seen.has(key)) continue;
    seen.add(key);
    // The card shows this snippet next to the amount, so it has to read as a
    // phrase: a fixed window cut «10500 ريال» into «10» … «00 رياال».
    const window = snapToTokenBoundary(
      normalized,
      mention.index - PRICE_OPTION_CONTEXT,
      mention.index + mention.raw.length + PRICE_OPTION_CONTEXT,
    );
    const snippet = normalized
      .slice(window.start, window.end)
      .replace(/[*_~`]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    options.push({
      price: mention.value,
      currency,
      ...(label ? { label } : {}),
      sourceLine: line,
      raw: mention.raw,
      currencyEvidence: mention.neighbourhood || null,
      context: snippet,
    });
  }
  return options;
}

const PLAIN_AMOUNT = /^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/;

function normalizeCandidate(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return PLAIN_AMOUNT.test(String(value)) ? String(value) : null;
  }
  if (typeof value !== "string") return null;
  const text = normalizePriceText(value);
  if (!text) return null;
  // A model may echo the merchant's phrasing («25 ألف») instead of the number.
  if (PLAIN_AMOUNT.test(text)) return text;
  const [mention] = findPriceMentions(text);
  const decimal = mention && PLAIN_AMOUNT.test(mention.value)
    ? mention.value
    : toDecimal(text);
  return decimal && PLAIN_AMOUNT.test(decimal) ? decimal : null;
}

/**
 * When a merchant writes a colloquial redundant thousands suffix such as
 * «65000 الف ريال» or «9500 الف ريال», a model may multiply the full amount
 * by 1,000 and return `"65000000"` / `"9500000"`. If a grounded mention
 * already wrote those full thousands digits with a redundant «الف» suffix,
 * recover the intended unscaled amount instead of storing 65 million or
 * discarding the price. The raw digits need only reach the thousands — a
 * whole-multiple-of-1,000 demand missed every «…500» price.
 */
function matchRedundantThousandsClaim(
  claimed: string,
  mentions: readonly PriceMention[],
): PriceMention | undefined {
  if (!/^\d+$/.test(claimed)) return undefined;
  const claimedBig = BigInt(claimed);
  if (claimedBig < 1_000_000n || claimedBig % 1_000n !== 0n) return undefined;
  const unscaled = String(claimedBig / 1_000n);
  return mentions.find((mention) => {
    if (!mention.multiplied || mention.value !== unscaled) return false;
    const rawDecimal = toDecimal(mention.raw);
    if (!rawDecimal || !/^\d+$/.test(rawDecimal)) return false;
    return BigInt(rawDecimal) >= 1_000n;
  });
}

/**
 * Resolves what the model claimed for `price` against the merchant's own text.
 *
 * The claim is never accepted on its own, and it is never thrown away over a
 * formatting detail either: when the digits are written in a source but the
 * quote does not ground them as a price, the value is kept and marked
 * `unquoted` so a human decides. Only a claim found nowhere is dropped.
 */
export function resolveExtractedPrice(input: {
  claimed: unknown;
  evidenceQuote: string | null;
  /**
   * Optional currency quote returned separately by the model (`evidence.currency`).
   * Models frequently put bare digits in `evidence.price` («1500») and the unit
   * in `evidence.currency` («ريال») even when the merchant wrote «السعر فقط 1500 ريال».
   */
  currencyQuote?: string | null;
  sourceText: string;
}): ParsedPrice {
  const sourceMatchAll = findNumberMentions(input.sourceText);
  const sourceMentions = sourceMatchAll.filter(isPriceMention);
  const distinctSourcePrices = new Set(sourceMentions.map((mention) => mention.value));
  const options = buildPriceOptions(input.sourceText, sourceMentions);
  const multiple = distinctSourcePrices.size > 1;
  const rawCandidate = normalizeCandidate(input.claimed);
  if (!rawCandidate) {
    // A single written price needs no choice: badge it as the likely one.
    if (options.length === 1) options[0]!.preferred = true;
    return {
      price: null,
      // A lone written price with no usable claim stays a gap, not a guess;
      // several of them are reported as the ambiguity the merchant created.
      status: multiple ? "ambiguous" : "missing",
      raw: distinctSourcePrices.size === 1 ? sourceMentions[0]?.raw ?? null : null,
      currencyEvidence: null,
      ...(options.length > 0 ? { options } : {}),
    };
  }
  const quoteMentions = input.evidenceQuote === input.sourceText
    ? sourceMentions : findPriceMentions(input.evidenceQuote ?? "");
  const redundantCorrection =
    !quoteMentions.some((mention) => mention.value === rawCandidate) &&
    !sourceMentions.some((mention) => mention.value === rawCandidate)
      ? matchRedundantThousandsClaim(rawCandidate, quoteMentions) ??
        matchRedundantThousandsClaim(rawCandidate, sourceMentions)
      : undefined;
  let candidate = redundantCorrection?.value ?? rawCandidate;
  // A truncated claim («19» for a written «195000») matches nothing and used to
  // be dropped to null, or kept as a tiny price nobody believed. When the claim
  // is a proper prefix of exactly one written price and clearly shorter than
  // it, recover the written amount — but never as «confirmed»: the digits the
  // model returned were wrong, so a person still verifies them in the options.
  let truncatedRescue = false;
  if (
    !redundantCorrection &&
    !sourceMatchAll.some((mention) => mention.value === candidate)
  ) {
    const prefixValues = [
      ...new Set(
        sourceMentions
          .filter(
            (mention) =>
              mention.value.startsWith(candidate) &&
              mention.value.length >= candidate.length + 3,
          )
          .map((mention) => mention.value),
      ),
    ];
    if (prefixValues.length === 1) {
      candidate = prefixValues[0]!;
      truncatedRescue = true;
    }
  }
  // An implausibly small claim beside a much larger written amount in the same
  // message is a misread until a person says otherwise: the number is kept,
  // the trust is not. (A live «19» was corrected by the merchant to 4700.)
  const outlierSmallClaim =
    Number(candidate) < 100 &&
    sourceMatchAll.some(
      (mention) =>
        mention.value !== candidate && Number(mention.value) >= 1000,
    );
  // Badge the resolved amount so the review card can mark the likely choice
  // instead of presenting every price as equally probable (A1).
  for (const option of options) {
    if (option.price === candidate) option.preferred = true;
  }
  const quoteMatch = quoteMentions.find((mention) => mention.value === candidate);
  const sourceMatchPrice = sourceMentions.find(
    (mention) => mention.value === candidate,
  );
  const sourceMatchNumber = sourceMatchAll.find(
    (mention) => mention.value === candidate,
  );
  const currencyEvidence = (sourceMatchPrice ?? sourceMatchNumber)?.neighbourhood ??
    quoteMatch?.neighbourhood ??
    null;
  if (quoteMatch && sourceMatchNumber) {
    const grounded = Boolean(sourceMatchPrice && (sourceMatchPrice.hasCurrency || sourceMatchPrice.multiplied)) && (quoteMatch.hasCurrency || quoteMatch.multiplied);
    // One rule for the whole function: more than one price written in the
    // sources is an open question, whatever the quote managed to pin down. It is
    // still reported with its number, so the reviewer chooses instead of
    // guessing why a field is empty.
    const status: PriceStatus = multiple
      ? "ambiguous"
      : grounded && !truncatedRescue && !outlierSmallClaim
        ? "confirmed"
        : "unquoted";
    return {
      price: candidate,
      status,
      raw: quoteMatch.raw,
      currencyEvidence,
      ...(options.length > 0 ? { options } : {}),
    };
  }
  if (sourceMatchPrice) {
    // When the model split a single grounded price across `evidence.price`
    // («1500») and `evidence.currency` («ريال»), verify both halves together
    // against the grounded source mention so a real price is not downgraded to
    // `unquoted` purely for separating digits from currency.
    const evidenceQuoteText = input.evidenceQuote?.trim() ?? "";
    const currencyQuoteText = input.currencyQuote?.trim() ?? "";
    let splitQuoteConfirmed = false;
    if (
      !multiple &&
      (sourceMatchPrice.hasCurrency || sourceMatchPrice.multiplied) &&
      evidenceQuoteText &&
      currencyQuoteText &&
      findNumberMentions(evidenceQuoteText).some((m) => m.value === candidate)
    ) {
      const combinedMentions = [
        ...findPriceMentions(`${evidenceQuoteText} ${currencyQuoteText}`),
        ...findPriceMentions(`${currencyQuoteText} ${evidenceQuoteText}`),
      ];
      const splitMatch = combinedMentions.find(
        (mention) => mention.value === candidate && mention.hasCurrency,
      );
      if (splitMatch) {
        const sourceFamilies = distinctCurrencyFamilies(sourceMatchPrice.neighbourhood);
        const quoteFamilies = distinctCurrencyFamilies(currencyQuoteText);
        const familyAgrees =
          sourceFamilies.length === 0 ||
          quoteFamilies.length === 0 ||
          quoteFamilies.some((family) => sourceFamilies.includes(family));
        splitQuoteConfirmed = familyAgrees;
      }
    }
    return {
      price: candidate,
      status: multiple
        ? "ambiguous"
        : splitQuoteConfirmed && !truncatedRescue && !outlierSmallClaim
          ? "confirmed"
          : "unquoted",
      raw: sourceMatchPrice.raw,
      currencyEvidence,
      ...(options.length > 0 ? { options } : {}),
    };
  }
  // The number is written in the source but nothing around it says «price» — a
  // weight, a count, a size could read the same. Kept, and flagged: the field is
  // not thrown away, and it cannot become a draft on its own. A delivery fee or
  // deposit written in the source is not kept this way either (A1).
  const writtenNumber = sourceMatchAll.find(
    (mention) => mention.value === candidate && !mention.deliveryContext,
  );
  if (writtenNumber) {
    return {
      price: candidate,
      status: multiple ? "ambiguous" : "unquoted",
      raw: writtenNumber.raw,
      currencyEvidence,
      ...(options.length > 0 ? { options } : {}),
    };
  }
  return {
    price: null,
    status: "missing",
    raw: null,
    currencyEvidence: null,
    ...(options.length > 0 ? { options } : {}),
  };
}

/**
 * Currency families written in a text, so «١٢٥ ريال أو ١٢٥ دولار» is read as an
 * open question about the currency and not as two prices.
 *
 * «سعودي» and «يمني» qualify the rial rather than adding a currency: the word
 * that decides *which* rial is exactly the one the workspace country is allowed
 * to settle, so folding them together is what keeps «45 ريال سعودي» a single,
 * grounded currency.
 */
export function distinctCurrencyFamilies(text: string): string[] {
  const normalized = normalizePriceText(text);
  const families = new Set<string>();
  if (
    /(?:ر\s*ي+\s*ا+\s*ل+|ر\.\s*[سيقع]\.?|\b(?:SAR|YER|QAR|OMR)\b|سعود|يمني|قطري|عماني)/i.test(
      normalized,
    )
  ) {
    families.add("riyal");
  }
  if (/(?:دولار|\bUSD\b)/i.test(normalized)) families.add("dollar");
  if (/(?:يورو|\bEUR\b)/i.test(normalized)) families.add("euro");
  if (/(?:دينار|د\.\s*[كبأ]\.?|\b(?:KWD|BHD|JOD|IQD|TND|DZD|LYD)\b)/i.test(normalized)) {
    families.add("dinar");
  }
  if (/(?:درهم|د\.\s*إ\.?|\b(?:AED|MAD)\b)/i.test(normalized)) {
    families.add("dirham");
  }
  if (/(?:جنيه|ج\.\s*م\.?|\b(?:EGP|SDG|GBP)\b)/i.test(normalized)) {
    families.add("pound");
  }
  if (/(?:لير[ةه]|\b(?:LBP|SYP|TRY)\b)/i.test(normalized)) {
    families.add("lira");
  }
  return [...families];
}

/** Whether a price is grounded well enough to reach a product without a choice. */
export function isPriceReadyForDraft(status: PriceStatus | null | undefined): boolean {
  return status === "confirmed";
}
