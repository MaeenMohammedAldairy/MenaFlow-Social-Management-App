type Source = { id: string; text: string };
type Span = { sourceId?: string; source_id?: string; start?: number; end?: number };

/** Prefer a valid stored span; never attribute ambiguous legacy quotes. */
export function productReviewFieldSource<T extends Source>(sources: readonly T[], quote?: string | null, span?: Span): T | null {
  const evidence = quote?.trim();
  if (!evidence) return null;
  const source = sources.find((item) => item.id === (span?.sourceId ?? span?.source_id));
  const { start, end } = span ?? {};
  if (source && typeof start === "number" && typeof end === "number" &&
      Number.isInteger(start) && Number.isInteger(end) && start >= 0 && end > start &&
      end <= source.text.length && source.text.slice(start, end).trim() === evidence) {
    return source;
  }
  const matches = sources.filter((item) => item.text.includes(evidence));
  return matches.length === 1 ? matches[0] : null;
}
