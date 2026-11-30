/** Decode only the bounded list promised by the batch API. */
export function productRequestGroupIds(encoded?: string): string[] {
  if (!encoded) return [];
  try {
    const values: unknown = JSON.parse(encoded);
    if (!Array.isArray(values) || values.length > 200 ||
        values.some((id: unknown) => typeof id !== "string" || !id.trim())) return [];
    return [...new Set(values.map((id: string) => id.trim()))];
  } catch {
    return [];
  }
}
