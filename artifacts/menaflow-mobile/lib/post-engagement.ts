/**
 * How engagement reads on a post card.
 *
 * The card gets a single strip of numbers under the text, and that strip has to
 * answer one question at a glance — *did this post land?* — without becoming a
 * dashboard. What that means in practice, and why each rule exists:
 *
 * 1. **Engagement first, imagination second.** Likes, comments and shares are
 *    what a merchant recognises. Reach and impressions are context, shown only
 *    when there is no simpler number to show, because "اتصال 104" means nothing
 *    to a shop owner and "إعجاب 0" means something alarming.
 * 2. **Zero is a number, null is not.** A post with no likes shows «0», because
 *    the platform did report it. A metric the platform never returns (saves on
 *    Facebook) is omitted, not shown as zero — the two are different facts and
 *    only one of them is bad news.
 * 3. **Stale numbers say so.** Metrics refresh every few hours in the
 *    background. When the last read failed, the timestamps are hidden and the
 *    strip is marked stale, because a number with a confident timestamp on it
 *    that was read three days ago is worse than no number.
 * 4. **Latin digits.** The app pins `ar-EG-u-nu-latn` for the same reason
 *    everywhere: mixed numeral systems in one card read as two different scales.
 *
 * Pure, so it is tested without rendering a React tree.
 */

export type PostMetricSnapshot = {
  channel: "facebook" | "instagram";
  impressions: number | null;
  reach: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
  clicks: number | null;
  fetchedAt: string | null;
  error: string | null;
};

export type EngagementItem = {
  key: "likes" | "comments" | "shares" | "saves" | "reach" | "impressions";
  label: string;
  value: number;
  /** Screen readers get the whole phrase; the strip only fits «4». */
  accessibilityLabel: string;
};

const LABELS: Record<EngagementItem["key"], string> = {
  likes: "إعجاب",
  comments: "تعليق",
  shares: "مشاركة",
  saves: "حفظ",
  reach: "وصول",
  impressions: "ظهور",
};

function formatCount(value: number): string {
  if (value < 1000) return String(value);
  // 12.4 ألف — precise enough to compare two posts, short enough for a chip.
  const thousands = value / 1000;
  const rounded =
    thousands >= 100 ? Math.round(thousands) : Math.round(thousands * 10) / 10;
  return `${String(rounded).replace(/\.0$/, "")} ألف`;
}

/**
 * The metrics worth showing, in priority order.
 *
 * Returns the engagement numbers the platform actually reported, and only falls
 * back to reach/impressions when there is no engagement at all — an empty strip
 * would read as "did not measure" when the honest answer is "nobody engaged".
 */
export function engagementItems(
  metric: PostMetricSnapshot | null | undefined,
): EngagementItem[] {
  if (!metric) return [];
  const shown: EngagementItem[] = [];
  const add = (key: EngagementItem["key"], value: number | null) => {
    if (value === null || value === undefined) return;
    if (value < 0) return;
    shown.push({
      key,
      label: LABELS[key],
      value,
      accessibilityLabel: `${LABELS[key]}: ${formatCount(value)}`,
    });
  };

  add("likes", metric.likes);
  add("comments", metric.comments);
  add("shares", metric.shares);
  add("saves", metric.saves);

  // `shown` is non-empty when the platform reported zeroes, and that is not the
  // case this fallback is for: a row of zeroes beside a thousand views is the
  // most useful thing the strip can say. Reach is the fallback only when no
  // counter was reported at all.
  if (shown.length === 0) {
    // Nothing engaged, but the post was seen. Reach says more than a row of
    // zeroes, and impressions are the platform-specific fallback.
    add("reach", metric.reach);
    add("impressions", metric.impressions);
  }
  return shown;
}

/** The label as it sits in the chip: `4` over `إعجاب`, or `4 إعجاب` when short. */
export function engagementChipText(item: EngagementItem): string {
  return `${formatCount(item.value)} ${item.label}`;
}

/** The whole strip as one line, for `accessibilityLabel` on the row. */
export function engagementSummary(
  items: readonly EngagementItem[],
  channelLabel: string,
): string {
  if (items.length === 0) return `لا تفاعل مسجّل بعد على ${channelLabel}`;
  return `تفاعل ${channelLabel} — ${items
    .map((item) => item.accessibilityLabel)
    .join("، ")}`;
}

/**
 * Whether these numbers can be trusted, and what to say when they cannot.
 *
 * A failed refresh leaves the old numbers in place with `fetchedAt: null`; a
 * successful one carries a timestamp. Age is measured against `now` so the
 * tests do not depend on the clock.
 */
export function metricErrorLabel(error: string | null | undefined): string {
  if (!error) return "تعذّر تحديث أرقام هذه المنصة.";
  if (/permission|not authorized|oauth|access token/i.test(error)) {
    return "تعذّر تحديث الأرقام بسبب صلاحيات الحساب. أعد ربط الحساب ثم حاول لاحقاً.";
  }
  if (/valid insights metric|invalid metric|#100|تعذّر تحميل بعض مقاييس/i.test(error)) {
    return "بعض مقاييس المنصة غير مدعومة أو غير متاحة حالياً لهذا المنشور.";
  }
  return "تعذّر تحديث أرقام هذه المنصة.";
}

export function metricsFreshness(
  metric: PostMetricSnapshot,
  now: number = Date.now(),
  options?: { hasValues?: boolean },
): { stale: boolean; label: string | null } {
  if (metric.error) {
    return {
      stale: true,
      label: options?.hasValues
        ? "قراءة جزئية — بعض المقاييس غير متاحة"
        : "تعذّر تحديث الأرقام",
    };
  }
  if (!metric.fetchedAt) return { stale: true, label: null };
  const fetched = Date.parse(metric.fetchedAt);
  if (!Number.isFinite(fetched)) return { stale: true, label: null };
  // Rounded, not floored: 1h40m reads better as «ساعتين» than «ساعة», and an
  // age that under-reports itself is the wrong direction for a staleness hint.
  const hours = Math.round((now - fetched) / 3_600_000);
  if (hours < 1) return { stale: false, label: "محدّث الآن" };
  if (hours < 24) {
    return { stale: false, label: `محدّث قبل ${hoursLabel(hours)}` };
  }
  const days = Math.round(hours / 24);
  return { stale: days > 3, label: `محدّث قبل ${daysLabel(days)}` };
}

/** The metrics row that best represents a multi-channel post. */
export function primaryMetric(
  metrics: readonly PostMetricSnapshot[],
): PostMetricSnapshot | null {
  if (metrics.length === 0) return null;
  // The one with the most engagement leads: a post published to both platforms
  // usually does its numbers on one of them, and showing the quieter one first
  // hides the interesting half.
  return (
    [...metrics].sort((a, b) => engagementCount(b) - engagementCount(a))[0] ??
    null
  );
}

export function engagementCount(metric: PostMetricSnapshot | null): number {
  if (!metric) return 0;
  return (
    (metric.likes ?? 0) +
    (metric.comments ?? 0) +
    (metric.shares ?? 0) +
    (metric.saves ?? 0)
  );
}

/**
 * Comparable engagement rate by reach. Do not guess missing components: a
 * platform's rate is shown only when all four counters are actually reported.
 */
export function engagementRateByReach(
  metric: PostMetricSnapshot,
): number | null {
  const interactions = [
    metric.likes,
    metric.comments,
    metric.shares,
    metric.saves,
  ];
  if (
    metric.reach === null ||
    metric.reach <= 0 ||
    interactions.some((value) => value === null || value < 0)
  ) {
    return null;
  }
  return (
    (interactions.reduce<number>((sum, value) => sum + (value ?? 0), 0) /
      metric.reach) *
    100
  );
}

/**
 * Arabic counts hours and days by a case system, not by suffixing the noun.
 *
 * «قبل 2 ساعة» is wrong: two of anything takes the dual form «ساعتين», and the
 * numbers 3–10 take a plural genitive. This is the same rule the rest of the app
 * already applies through `arabicCountPhrase`, restated here rather than
 * imported because `metricsFreshness` is tested without the React Native
 * toolchain that `formatting.ts` pulls in.
 */
function hoursLabel(hours: number): string {
  if (hours === 1) return "ساعة";
  if (hours === 2) return "ساعتين";
  if (hours <= 10) return `${hours} ساعات`;
  return `${hours} ساعة`;
}

function daysLabel(days: number): string {
  if (days === 1) return "يوم";
  if (days === 2) return "يومين";
  if (days <= 10) return `${days} أيام`;
  return `${days} يوم`;
}
