const fieldLabels: Readonly<Record<string, string>> = {
  name: "الاسم",
  sku: "رمز المنتج",
  description: "الوصف",
  price: "السعر",
  currency: "العملة",
  availability: "التوفر",
  aliases: "الأسماء البديلة",
  status: "حالة السجل",
  stockOnHand: "الكمية المتاحة",
  lowStockThreshold: "حد التنبيه",
  inventoryTracked: "تتبع المخزون",
  mediaUrls: "الوسائط",
};
const availabilityLabels: Readonly<Record<string, string>> = {
  in_stock: "متوفر",
  out_of_stock: "غير متوفر",
  preorder: "طلب مسبق",
  unknown: "غير محدد",
};
const statusLabels: Readonly<Record<string, string>> = {
  active: "مفعّل في الكتالوج",
  draft: "مسودة",
  archived: "مؤرشف",
};

export function productComparisonLabel(field: string): string {
  return fieldLabels[field] ?? field;
}

export function productComparisonValue(field: string, value: unknown): string {
  if (value === null || value === undefined || value === "") return "غير محدد";
  if (typeof value === "boolean") return value ? "مفعّل" : "معطّل";
  if (Array.isArray(value)) {
    if (field === "mediaUrls") return value.length ? `${value.length} وسائط` : "بلا وسائط";
    return value.join("، ") || "غير محدد";
  }
  if (field === "availability" && typeof value === "string") return availabilityLabels[value] ?? value;
  if (field === "status" && typeof value === "string") return statusLabels[value] ?? value;
  return String(value);
}

/** Missing evidence is not a proposed removal of an existing value. */
const comparisonFields = ["name", "sku", "description", "price", "currency", "availability"] as const;
type ComparisonData = Partial<Record<(typeof comparisonFields)[number], string | null>>;

export function extractedProductDifferences(current: ComparisonData, extracted: ComparisonData) {
  return comparisonFields.flatMap((field) => {
    const after = extracted[field]?.trim();
    const before = current[field]?.trim();
    if (!after || after === before || (field === "availability" && after === "unknown")) return [];
    return [{ field, before, after }];
  });
}
