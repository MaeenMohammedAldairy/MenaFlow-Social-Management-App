/** Keep an extracted number visible even when its currency needs review. */
export function extractionEditorPrice(candidate: {
  price?: string | null;
  currency?: string | null;
}): { price: string | null; currency: string | null } {
  return { price: candidate.price ?? null, currency: candidate.currency ?? null };
}

/** Cases that need a merchant correction before creating the product draft. */
export function extractionRequiresEditor(suggestion: {
  status: string;
  extractedData: { name: string | null; price: string | null; currency: string | null };
}): boolean {
  const { name, price, currency } = suggestion.extractedData;
  return suggestion.status === "possible_duplicate" || !name?.trim() || Boolean(price && !currency?.trim());
}
