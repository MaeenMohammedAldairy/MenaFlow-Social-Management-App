// Latin digits: the app formats prices, phone numbers and IDs that users type
// with Western digits, so matching them avoids cross-script comparisons.
export const ARABIC_LOCALE = "ar-EG-u-nu-latn";

export function normalizeArabicDigits(value: string): string {
  return value
    .replace(/[٠-٩]/g, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)))
    .replace(/[۰-۹]/g, (digit) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(digit)))
    .replace(/٫/g, ".")
    .replace(/٬/g, ",");
}

export function formatArabicNumber(value: number): string {
  return normalizeArabicDigits(new Intl.NumberFormat(ARABIC_LOCALE).format(value));
}

export function formatArabicCurrency(
  value: string | number | null | undefined,
  currency: string | null | undefined,
): string | null {
  if (value === null || value === undefined || value === "") return null;

  const amount =
    typeof value === "number"
      ? value
      : Number(normalizeArabicDigits(value).replace(/,/g, ""));
  if (!Number.isFinite(amount)) return `${value} ${currency ?? ""}`.trim();
  if (!currency) return formatArabicNumber(amount);

  try {
    /*
     * Trailing zeros are trimmed to match `formatMoney` in product-margin.ts,
     * which reads the same price elsewhere on the same card. ISO says SAR has
     * two minor units, so Intl defaulted to «250.00 ريال سعودي» while YER — no
     * minor units — printed «1,200 ريال يمني»: the app had no single money
     * convention, and a merchant switching currency saw the number change
     * shape. `33.5` is a price a merchant writes; `33.50` is not.
     */
    return normalizeArabicDigits(
      new Intl.NumberFormat(ARABIC_LOCALE, {
        style: "currency",
        currency: currency.toUpperCase(),
        currencyDisplay: "name",
        maximumFractionDigits: 2,
        minimumFractionDigits: 0,
      }).format(amount),
    );
  } catch {
    return `${formatArabicNumber(amount)} ${currency}`;
  }
}

export function formatArabicDate(
  value: Date | string | number | null | undefined,
  options: Intl.DateTimeFormatOptions = { dateStyle: "short" },
): string | null {
  if (value === null || value === undefined || value === "") return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return normalizeArabicDigits(new Intl.DateTimeFormat(ARABIC_LOCALE, options).format(date));
}

export function formatArabicDateTime(
  value: Date | string | number | null | undefined,
): string | null {
  return formatArabicDate(value, { dateStyle: "short", timeStyle: "short" });
}
/** The noun forms Arabic grammar requires for a counted thing. */
export type ArabicCountForms = {
  /** Used for exactly one, with the count already in the phrase. */
  one: string;
  /** Used for exactly two — Arabic has a dual, not "2 + plural". */
  two: string;
  /** Used for 3–10: the broken plural, e.g. "منشورات". */
  few: string;
  /** Used for 11 and above: the singular accusative, e.g. "منشورًا". */
  many: string;
};

/**
 * "N things" in grammatical Arabic.
 *
 * The app's counts are read aloud (the header bell's accessibility label) and read
 * by merchants, and Arabic does not put a plural noun after every number: one and
 * two take a noun phrase of their own, three to ten take the plural, and eleven and
 * above take the singular. Writing `${count} منشورات` throughout produced "1
 * منشورات تحتاج إلى إجراء" and "12 منشورات", both of which read as a mistake.
 *
 * The count is formatted with `formatArabicNumber` so digits match the rest of the
 * app, and is treated as a whole number of items: these counts arrive as sums of
 * optional fields from a query response, so a non-integer or a missing value has to
 * degrade into a grammatical phrase rather than into "undefined منشورات".
 */
export function arabicCountPhrase(
  count: number,
  forms: ArabicCountForms,
): string {
  const whole = Number.isFinite(count) ? Math.floor(count) : 0;
  if (whole <= 1) return forms.one;
  if (whole === 2) return forms.two;
  if (whole <= 10) return `${formatArabicNumber(whole)} ${forms.few}`;
  return `${formatArabicNumber(whole)} ${forms.many}`;
}

export function formatArabicGroupsCount(count: number): string {
  const whole = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  if (whole === 0) return "0 مجموعات";
  return arabicCountPhrase(whole, {
    one: "مجموعة واحدة",
    two: "مجموعتان",
    few: "مجموعات",
    many: "مجموعة",
  });
}

export function formatArabicGroupsGenitive(count: number): string {
  const whole = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  if (whole === 0) return "0 مجموعات";
  return arabicCountPhrase(whole, {
    one: "مجموعة واحدة",
    two: "مجموعتين",
    few: "مجموعات",
    many: "مجموعة",
  });
}

export function formatArabicMessagesCount(count: number): string {
  const whole = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  if (whole === 0) return "0 رسائل";
  return arabicCountPhrase(whole, {
    one: "رسالة واحدة",
    two: "رسالتان",
    few: "رسائل",
    many: "رسالة",
  });
}

/**
 * Concise single-line Arabic relative time for sync headers and group rows,
 * avoiding awkward multi-line date wrapping on narrow phones.
 */
export function formatArabicRelativeTime(
  value: Date | string | number | null | undefined,
  nowMs: number = Date.now(),
): string | null {
  if (value === null || value === undefined || value === "") return null;
  const date = value instanceof Date ? value : new Date(value);
  const ts = date.getTime();
  if (!Number.isFinite(ts)) return null;
  const diffSec = Math.floor((nowMs - ts) / 1000);
  if (diffSec < 60) return "الآن";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return `منذ ${arabicCountPhrase(diffMin, {
      one: "دقيقة",
      two: "دقيقتين",
      few: "دقائق",
      many: "دقيقة",
    })}`;
  }
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) {
    return `منذ ${arabicCountPhrase(diffHours, {
      one: "ساعة",
      two: "ساعتين",
      few: "ساعات",
      many: "ساعة",
    })}`;
  }
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays <= 7) {
    return `منذ ${arabicCountPhrase(diffDays, {
      one: "يوم",
      two: "يومين",
      few: "أيام",
      many: "يومًا",
    })}`;
  }
  return formatArabicDate(date, { dateStyle: "short" });
}

/**
 * Returns a normalized HTTPS URL string, rejecting non-HTTPS schemes
 * (`javascript:`, `http:`, `data:`, etc.) and malformed strings.
 */
export function safeHttpsUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}
