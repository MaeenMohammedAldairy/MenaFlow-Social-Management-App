const fieldLabels = {
  name: "الاسم",
  description: "الوصف",
  price: "السعر",
  currency: "العملة",
  availability: "التوفر",
  media: "الصورة أو الفيديو",
} as const;

export type CatalogCompletionField = keyof typeof fieldLabels;

export function catalogCardCompletion(fields: readonly string[] = []) {
  const known = [...new Set(fields)].filter((field): field is CatalogCompletionField =>
    Object.hasOwn(fieldLabels, field),
  );
  return {
    firstField: known[0] ?? null,
    labels: known.slice(0, 2).map((field) => fieldLabels[field]),
    remaining: Math.max(0, known.length - 2),
  };
}

/**
 * The preview body for one product inside the publish dialog.
 *
 * The server composes `publicationText` starting with the product name, and the
 * card prints that name as its own heading — so the dialog showed the same title
 * three times (summary, heading, body). Dropping the repeated opening line is a
 * display decision only: what gets published is the server's text, untouched.
 */
export function publicationPreviewBody(product: {
  name: string;
  publicationText: string;
}): string {
  const name = product.name.trim();
  const text = product.publicationText.trimStart();
  if (!name || !text.startsWith(name)) return text;
  const rest = text.slice(name.length);
  // «رف» must not swallow the first letter of «رفوف»: a name is a word, so what
  // follows it has to be a line break or a non-letter.
  if (rest && /[\p{L}\p{N}]/u.test(rest[0]!)) return text;
  return rest.replace(/^\n+/, "");
}
