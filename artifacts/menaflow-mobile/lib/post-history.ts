import { formatArabicDateTime, formatArabicNumber } from "./formatting.ts";

export type PostHistoryEvent = {
  id: string;
  eventType: string;
  channel: string;
  actorId: string;
  occurredAt: string;
  details: Record<string, unknown>;
};

export type PostHistoryChange = {
  field: string;
  before: unknown;
  after: unknown;
};

export type PostHistoryRow = {
  id: string;
  eventType: string;
  label: string;
  actorLabel: string;
  occurredAt: string;
  channels: string[];
  changes: PostHistoryChange[];
};

const EVENT_LABELS: Readonly<Record<string, string>> = {
  post_created: "أُنشئ المنشور",
  post_approved: "اعتُمد المنشور",
  post_submitted_for_review: "أُرسل للمراجعة",
  post_scheduled: "جُدول المنشور",
  post_edited: "عُدّل المنشور",
  publish_attempt_started: "بدأ الإرسال للمنصة",
  publish_succeeded: "تم النشر",
  publish_failed: "تعذّر النشر",
  publish_uncertain: "نتيجة النشر غير مؤكدة",
  publish_verified: "تم التحقق من النشر",
};

const CHANNEL_LABELS: Readonly<Record<string, string>> = {
  facebook: "فيسبوك",
  instagram: "إنستغرام",
  whatsapp: "واتساب",
};

const FIELD_LABELS: Readonly<Record<string, string>> = {
  title: "العنوان",
  body: "نص المنشور",
  channels: "قنوات النشر",
  media: "عدد الوسائط",
  status: "الحالة",
  scheduledAt: "موعد النشر",
};

const STATUS_LABELS: Readonly<Record<string, string>> = {
  draft: "مسودة",
  review: "بانتظار المراجعة",
  approved: "معتمد",
  scheduled: "مجدول",
  publishing: "جارٍ النشر",
  published: "منشور",
  failed: "فشل النشر",
};

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, nested]) => `${JSON.stringify(key)}:${stableJson(nested)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

function validChanges(details: Record<string, unknown>): PostHistoryChange[] {
  if (!Array.isArray(details.changes)) return [];
  return details.changes.flatMap((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const change = item as Record<string, unknown>;
    if (typeof change.field !== "string") return [];
    return [
      { field: change.field, before: change.before, after: change.after },
    ];
  });
}

function activityActorLabel(
  actorId: string,
  currentUserId?: string | null,
): string {
  if (actorId === "system:auto-publish") return "النشر التلقائي";
  if (actorId === "system:publish-recovery") return "استعادة النشر التلقائية";
  if (actorId.startsWith("system:") || actorId === "system") return "النظام";
  if (currentUserId && actorId === currentUserId) return "أنت";
  return "عضو مساحة العمل";
}

/** Merge the per-channel copies of one edit event into a single timeline row. */
export function postHistoryRows(
  events: readonly PostHistoryEvent[],
  currentUserId?: string | null,
): PostHistoryRow[] {
  const grouped = new Map<string, PostHistoryRow>();
  for (const event of [...events].sort((left, right) => {
    const byDate =
      (Date.parse(right.occurredAt) || 0) - (Date.parse(left.occurredAt) || 0);
    return byDate || right.id.localeCompare(left.id);
  })) {
    const details =
      event.details && typeof event.details === "object" ? event.details : {};
    const groupKey = [
      event.eventType,
      event.actorId,
      event.occurredAt,
      stableJson(details),
    ].join("\u0000");
    const existing = grouped.get(groupKey);
    if (existing) {
      if (event.channel && !existing.channels.includes(event.channel)) {
        existing.channels.push(event.channel);
      }
      continue;
    }
    grouped.set(groupKey, {
      id: event.id,
      eventType: event.eventType,
      label: EVENT_LABELS[event.eventType] ?? "تحديث المنشور",
      actorLabel: activityActorLabel(event.actorId, currentUserId),
      occurredAt: event.occurredAt,
      channels: event.channel ? [event.channel] : [],
      changes: validChanges(details),
    });
  }
  return [...grouped.values()].map((row) => ({
    ...row,
    channels: row.channels.sort(),
  }));
}

/*
 * Both formatters used to build their own `Intl` with the bare `"ar"` locale,
 * which renders Arabic-Indic digits (١٢‏/١٢‏/٢٠٢٦). The rest of the app formats
 * with `ARABIC_LOCALE` (`ar-EG-u-nu-latn`, Latin digits by policy), so the same
 * post showed two numeral systems depending on the screen. Shared helpers now.
 */
function arabicDate(value: unknown): string {
  if (typeof value !== "string" || !value) return "—";
  return formatArabicDateTime(value) ?? value;
}

function valueLabel(field: string, value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (field === "scheduledAt") return arabicDate(value);
  if (field === "channels" && Array.isArray(value)) {
    return (
      value
        .filter((item): item is string => typeof item === "string")
        .map((channel) => CHANNEL_LABELS[channel] ?? channel)
        .join("، ") || "بلا قنوات"
    );
  }
  if (field === "media") {
    return typeof value === "number" && Number.isFinite(value)
      ? formatArabicNumber(value)
      : "تغيّر عدد الوسائط";
  }
  if (field === "status" && typeof value === "string") {
    return STATUS_LABELS[value] ?? value;
  }
  if (typeof value === "string") {
    return value.length > 180 ? `${value.slice(0, 180)}…` : value;
  }
  if (typeof value === "number" || typeof value === "boolean")
    return String(value);
  return "قيمة محدثة";
}

/** Merchant-readable, bounded before/after text; media IDs are never rendered. */
export function postHistoryChangeText(change: PostHistoryChange): string {
  const label = FIELD_LABELS[change.field] ?? change.field;
  return `${label}: ${valueLabel(change.field, change.before)} ← ${valueLabel(change.field, change.after)}`;
}

export function postHistoryChannelsText(channels: readonly string[]): string {
  return channels
    .map((channel) => CHANNEL_LABELS[channel] ?? channel)
    .join("، ");
}
