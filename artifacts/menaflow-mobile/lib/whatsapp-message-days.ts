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
