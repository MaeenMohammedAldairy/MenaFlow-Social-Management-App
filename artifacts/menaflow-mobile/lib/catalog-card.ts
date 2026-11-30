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
