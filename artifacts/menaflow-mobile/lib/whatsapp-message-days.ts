/** Local calendar days, with exclusive end. A DST day need not be 24 hours. */
export function messageDays(value: 0 | 1 | 7 | 30 | string, now = new Date()) {
  const first = new Date(now);
  first.setHours(0, 0, 0, 0);
  if (typeof value === "string") {
    const normalized = value
      .trim()
      .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 1632));
    if (!/^\d{4}-\d\d-\d\d$/.test(normalized)) return null;
    const [year, month, day] = normalized.split("-").map(Number);
    first.setFullYear(year, month - 1, day);
    if (
      year < 1970 ||
      first.getMonth() !== month - 1 ||
      first.getDate() !== day ||
      first > now
    )
      return null;
  } else if (value) {
    first.setDate(first.getDate() - (value === 1 ? 1 : value - 1));
  }
  const end = new Date(first);
  end.setDate(first.getDate() + (value === 7 || value === 30 ? value : 1));
  return { from: first.toISOString(), until: end.toISOString() };
}

export function messageDayLabel(
  timestamp: string | null | undefined,
  now = new Date(),
) {
  if (!timestamp) return "";
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return "";
  if (date.toDateString() === now.toDateString()) return "اليوم";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return "أمس";
  return date.toLocaleDateString("ar-EG", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

/** Convert an API boundary back to local input text, not its UTC date. */
export function messageDateInput(boundary?: string, exclusive = false) {
  if (!boundary) return "";
  const date = new Date(Date.parse(boundary) - (exclusive ? 1 : 0));
  if (!Number.isFinite(+date)) return "";
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}

export function validateMessageDates(
  from: string,
  until: string,
  now = new Date(),
) {
  const invalid = (value: string, label: string) => {
    if (messageDays(value, new Date(9999, 11, 31)))
      return `تاريخ ${label} لا يمكن أن يكون في المستقبل.`;
    return `تاريخ ${label} غير صالح. مثال: 2025-01-31`;
  };
  const start = messageDays(from, now);
  const end = until.trim() ? messageDays(until, now) : start;
  if (!start)
    return {
      field: "start",
      error: from.trim() ? invalid(from, "البداية") : "اختر تاريخ البداية.",
    } as const;
  if (!end)
    return {
      field: "end",
      error: invalid(until, "النهاية"),
    } as const;
  if (end.from < start.from)
    return { field: "end", error: "تاريخ النهاية يسبق البداية." } as const;
  return { range: { from: start.from, until: end.until } } as const;
}
