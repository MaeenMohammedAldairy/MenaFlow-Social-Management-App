/**
 * Rules for the single product screen (view + inline edit + create).
 *
 * Dependency-free on purpose: every decision here is tested in plain Node with
 * type stripping, the same convention as `product-detail.ts` and
 * `product-margin.ts`. Where the server owns a rule (`product-validation.ts`,
 * `product-draft-policy.ts`), the same normalization is mirrored here so the
 * screen's save button, verification warning and readiness hint agree with what
 * `PUT /social/products/:id` and the publish queue actually do.
 */

import {
  MEDIA_ATTACHMENT_LIMIT,
  MEDIA_FILE_MAX_BYTES,
} from "./media-upload-policy.ts";

export const PRODUCT_MEDIA_LIMIT = MEDIA_ATTACHMENT_LIMIT;
export const PRODUCT_MEDIA_FILE_MAX_BYTES = MEDIA_FILE_MAX_BYTES;
export const PRODUCT_STOCK_MAX = 2_000_000_000;
export const PRODUCT_ALIAS_LIMIT = 20;
export const PRODUCT_ALIAS_MAX_LENGTH = 80;
export const PRODUCT_INVENTORY_REASON_MAX_LENGTH = 240;

export const PRODUCT_CURRENCIES: ReadonlyArray<{
  value: string;
  label: string;
}> = [
  { value: "YER", label: "ريال يمني (YER)" },
  { value: "SAR", label: "ريال سعودي (SAR)" },
  { value: "AED", label: "درهم إماراتي (AED)" },
  { value: "KWD", label: "دينار كويتي (KWD)" },
  { value: "QAR", label: "ريال قطري (QAR)" },
  { value: "OMR", label: "ريال عُماني (OMR)" },
  { value: "BHD", label: "دينار بحريني (BHD)" },
  { value: "EGP", label: "جنيه مصري (EGP)" },
  { value: "JOD", label: "دينار أردني (JOD)" },
  { value: "IQD", label: "دينار عراقي (IQD)" },
  { value: "MAD", label: "درهم مغربي (MAD)" },
  { value: "TND", label: "دينار تونسي (TND)" },
  { value: "DZD", label: "دينار جزائري (DZD)" },
  { value: "LBP", label: "ليرة لبنانية (LBP)" },
  { value: "LYD", label: "دينار ليبي (LYD)" },
  { value: "SDG", label: "جنيه سوداني (SDG)" },
  { value: "SYP", label: "ليرة سورية (SYP)" },
  { value: "TRY", label: "ليرة تركية (TRY)" },
  { value: "USD", label: "دولار أمريكي (USD)" },
  { value: "EUR", label: "يورو (EUR)" },
  { value: "GBP", label: "جنيه إسترليني (GBP)" },
];

export type ProductAvailabilityValue =
  "unknown" | "in_stock" | "out_of_stock" | "preorder";

export type ProductStatusValue = "draft" | "active" | "archived";

/** Structural twin of `ProductInput` in `product-catalog-api.ts`. */
export type ProductDraftValues = {
  sku: string | null;
  name: string;
  aliases: string[];
  description: string;
  price: string | null;
  currency: string | null;
  costPrice?: string | null;
  // Native north/south prices (strict plan Phase 5), same absent/null
  // convention as costPrice.
  priceNorth?: string | null;
  currencyNorth?: string | null;
  priceSouth?: string | null;
  currencySouth?: string | null;

  category?: string | null;
  supplierId?: string | null;
  availability: ProductAvailabilityValue;
  status: ProductStatusValue;
  mediaUrls: string[];
  inventoryTracked?: boolean;
  stockOnHand?: number;
  lowStockThreshold?: number;
  inventoryReason?: string;
};

export type MediaPreviewItem = {
  id: string;
  url: string;
  mediaType: string;
};

export type ImportedMetaPostSeed = {
  platform: "facebook" | "instagram";
  id: string;
  text: string;
  publishedAt: string | null;
  url: string | null;
  imageUrl: string | null;
  mediaType?: string | null;
};

/**
 * Every field the single screen can scroll to and, for text inputs, focus.
 * Superset of `CatalogCompletionField`, plus `costPrice` for the margin hint.
 */
export type ProductEditField =
  | "name"
  | "price"
  | "currency"
  | "costPrice"
  | "priceNorth"
  | "currencyNorth"
  | "priceSouth"
  | "currencySouth"
  | "availability"
  | "description"
  | "sku"
  | "aliases"
  | "media"
  | "inventoryTracked"
  | "stockOnHand"
  | "lowStockThreshold"
  | "status"
  | "overrideReason";

export type ProductEditorSeed = {
  id: string | null;
  value: ProductDraftValues;
  mediaPreviews: MediaPreviewItem[];
  stockReserved?: number;
  verifiedAt?: string | null;
  currentStatus?: ProductStatusValue;
  importedFromPost?: boolean;
  extractionSuggestionId?: string;
  extractionPossibleDuplicate?: boolean;
  overrideReason?: string;
  sourceContext?: string[];
  importedMetaPost?: ImportedMetaPostSeed;
  focusField?: ProductEditField;
};

/** Mirrors `canWriteProducts` / `requireProductWriter` on the server. */
export function canWriteProducts(
  role: string | null | undefined,
  localAuthDisabled = false,
): boolean {
  return localAuthDisabled || role === "owner" || role === "admin";
}

function asciiDigits(value: string): string {
  return value
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0));
}

/**
 * Same grouping rule as the server's `normalizeArabicMoneyInput`, with one
 * typing courtesy: a leading `.5` becomes `0.5`, which the server accepts.
 * A trailing `.` is kept while typing so `12.5` can still be entered; saving
 * strips a bare trailing separator (`12.` means `12`) after checking the rest.
 */
export function normalizeMoneyDraftInput(value: string): string {
  const normalized = asciiDigits(value)
    .replace(/٫/g, ".")
    .replace(/([0-9])[٬,](?=[0-9]{3}(?:[٬,.]|$))/g, "$1")
    .trim();
  return normalized.replace(/^\.(?=\d)/, "0.");
}

const MONEY_PATTERN = /^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/;

export function normalizeMoneyForSave(value: string): string {
  const normalized = normalizeMoneyDraftInput(value);
  return normalized.endsWith(".") ? normalized.slice(0, -1) : normalized;
}

export function isValidMoneyAmount(value: string): boolean {
  return MONEY_PATTERN.test(normalizeMoneyForSave(value));
}

function comparableAmount(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const normalized = normalizeMoneyForSave(value);
  if (!normalized) return null;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? String(parsed) : normalized;
}

/**
 * Availability as the server derives it on update: tracked stock above the
 * reserved quantity is `in_stock`, otherwise `out_of_stock`.
 */
export function effectiveDraftAvailability(
  draft: Pick<
    ProductDraftValues,
    "availability" | "inventoryTracked" | "stockOnHand"
  >,
  stockReserved = 0,
): ProductAvailabilityValue {
  if (!draft.inventoryTracked) return draft.availability ?? "unknown";
  return (draft.stockOnHand ?? 0) > Math.max(0, stockReserved)
    ? "in_stock"
    : "out_of_stock";
}

export function availableDraftStock(
  draft: Pick<ProductDraftValues, "inventoryTracked" | "stockOnHand">,
  stockReserved = 0,
): number {
  if (!draft.inventoryTracked) return 0;
  const available = (draft.stockOnHand ?? 0) - Math.max(0, stockReserved);
  return Number.isFinite(available) ? Math.max(0, available) : 0;
}

export const VERIFIED_DRAFT_FACT_FIELDS = [
  "name",
  "aliases",
  "description",
  "price",
  "currency",
  "availability",
  "mediaUrls",
] as const;

export type DraftFactField = (typeof VERIFIED_DRAFT_FACT_FIELDS)[number];

/** Exact mirror of `normalizeFact` in `api-server/src/lib/product-validation.ts`. */
function normalizeFact(field: DraftFactField, value: unknown): unknown {
  if (Array.isArray(value)) return [...value];
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (
      field === "price" &&
      trimmed !== "" &&
      Number.isFinite(Number(trimmed))
    ) {
      return String(Number(trimmed));
    }
    return trimmed === "" && (field === "price" || field === "currency")
      ? null
      : trimmed;
  }
  return value ?? null;
}

function factValue(
  draft: ProductDraftValues,
  field: DraftFactField,
  stockReserved: number,
): unknown {
  if (field === "availability") {
    return effectiveDraftAvailability(draft, stockReserved);
  }
  return draft[field];
}

/**
 * Which verified facts would change on save. `null` baseline means a product
 * that does not exist yet — creation has no "before" to compare against.
 * Media order is significant, matching the server's array comparison: changing
 * the main image changes what is published.
 */
export function changedDraftFacts(
  baseline: { value: ProductDraftValues; stockReserved?: number } | null,
  draft: ProductDraftValues,
  stockReserved = 0,
): DraftFactField[] {
  if (!baseline) return [];
  const beforeReserved = baseline.stockReserved ?? stockReserved;
  return VERIFIED_DRAFT_FACT_FIELDS.filter(
    (field) =>
      JSON.stringify(
        normalizeFact(field, factValue(baseline.value, field, beforeReserved)),
      ) !==
      JSON.stringify(
        normalizeFact(field, factValue(draft, field, stockReserved)),
      ),
  );
}

const AVAILABILITY_LABELS: Readonly<Record<string, string>> = {
  unknown: "غير محدد",
  in_stock: "متوفر",
  out_of_stock: "غير متوفر",
  preorder: "طلب مسبق",
};

const STATUS_LABELS: Readonly<Record<string, string>> = {
  draft: "مسودة",
  active: "معتمد للرد الآلي",
  archived: "مؤرشف",
};

export function draftStatusLabel(status: string | null | undefined): string {
  return STATUS_LABELS[String(status)] ?? "غير محدد";
}

function textOrEmpty(value: string | null | undefined): string {
  return value?.trim() ? value.trim() : "فارغ";
}

function mediaCountLabel(count: number): string {
  if (count <= 0) return "بلا وسائط";
  if (count === 1) return "وسيط واحد";
  if (count === 2) return "وسيطان";
  return `${count} وسائط`;
}

export type ProductDraftChange = {
  key: string;
  label: string;
  before: string;
  after: string;
  /** True when this row is one of the facts quoted by auto-reply/publishing. */
  fact: boolean;
};

/**
 * Complete before/after summary for an existing product — including cost,
 * aliases, media (count and main-image/order changes) and inventory tracking,
 * which the old modal diff omitted.
 */
export function diffProductDraft(
  baseline: ProductDraftValues | null,
  draft: ProductDraftValues,
  options: { baselineReserved?: number; stockReserved?: number } = {},
): ProductDraftChange[] {
  if (!baseline) return [];
  const beforeReserved = options.baselineReserved ?? options.stockReserved ?? 0;
  const afterReserved = options.stockReserved ?? 0;
  const changes: ProductDraftChange[] = [];
  const push = (
    key: string,
    label: string,
    changed: boolean,
    before: string,
    after: string,
    fact = false,
  ) => {
    if (changed) changes.push({ key, label, before, after, fact });
  };

  const beforeName = baseline.name.trim();
  const afterName = draft.name.trim();
  push(
    "name",
    "الاسم",
    beforeName !== afterName,
    textOrEmpty(beforeName),
    textOrEmpty(afterName),
    true,
  );

  const beforePrice = comparableAmount(baseline.price);
  const afterPrice = comparableAmount(draft.price);
  push(
    "price",
    "السعر",
    beforePrice !== afterPrice,
    beforePrice ?? "غير محدد",
    afterPrice ?? "غير محدد",
    true,
  );

  const beforeCurrency = baseline.currency?.trim() || null;
  const afterCurrency = draft.currency?.trim() || null;
  push(
    "currency",
    "العملة",
    beforeCurrency !== afterCurrency,
    beforeCurrency ?? "غير محدد",
    afterCurrency ?? "غير محدد",
    true,
  );

  const beforeCost = comparableAmount(baseline.costPrice);
  const afterCost = comparableAmount(draft.costPrice);
  push(
    "costPrice",
    "تكلفة الوحدة",
    beforeCost !== afterCost,
    beforeCost ?? "غير محدد",
    afterCost ?? "غير محدد",
  );

  // Regional prices diff like the main price: a change is a fact change.
  const regionalPair = (
    field: "priceNorth" | "priceSouth",
    currencyField: "currencyNorth" | "currencySouth",
    label: string,
  ) => {
    const beforeAmount = comparableAmount(baseline[field]);
    const afterAmount = comparableAmount(draft[field]);
    const beforeCurr = baseline[currencyField]?.trim() || null;
    const afterCurr = draft[currencyField]?.trim() || null;
    push(
      field,
      label,
      beforeAmount !== afterAmount || beforeCurr !== afterCurr,
      beforeAmount
        ? `${beforeAmount} ${beforeCurr ?? ""}`.trim()
        : "غير محدد",
      afterAmount ? `${afterAmount} ${afterCurr ?? ""}`.trim() : "غير محدد",
      true,
    );
  };
  regionalPair("priceNorth", "currencyNorth", "سعر الشمال");
  regionalPair("priceSouth", "currencySouth", "سعر الجنوب");

  const beforeAvailability = effectiveDraftAvailability(
    baseline,
    beforeReserved,
  );
  const afterAvailability = effectiveDraftAvailability(draft, afterReserved);
  push(
    "availability",
    "التوفر",
    beforeAvailability !== afterAvailability,
    AVAILABILITY_LABELS[beforeAvailability] ?? beforeAvailability,
    AVAILABILITY_LABELS[afterAvailability] ?? afterAvailability,
    true,
  );

  const beforeDescription = baseline.description.trim();
  const afterDescription = draft.description.trim();
  push(
    "description",
    "الوصف",
    beforeDescription !== afterDescription,
    textOrEmpty(beforeDescription),
    textOrEmpty(afterDescription),
    true,
  );

  const beforeSku = baseline.sku?.trim() || null;
  const afterSku = draft.sku?.trim() || null;
  push(
    "sku",
    "رقم المنتج / SKU",
    beforeSku !== afterSku,
    beforeSku ?? "فارغ",
    afterSku ?? "فارغ",
  );

  const beforeAliases = baseline.aliases
    .map((alias) => alias.trim())
    .filter(Boolean);
  const afterAliases = draft.aliases
    .map((alias) => alias.trim())
    .filter(Boolean);
  push(
    "aliases",
    "الأسماء البديلة",
    JSON.stringify(beforeAliases) !== JSON.stringify(afterAliases),
    beforeAliases.join("، ") || "فارغ",
    afterAliases.join("، ") || "فارغ",
    true,
  );

  const beforeMedia = [
    ...new Set(baseline.mediaUrls.map((id) => id.trim()).filter(Boolean)),
  ];
  const afterMedia = [
    ...new Set(draft.mediaUrls.map((id) => id.trim()).filter(Boolean)),
  ];
  const mediaChanged =
    JSON.stringify(beforeMedia) !== JSON.stringify(afterMedia);
  const sameMediaSet =
    beforeMedia.length === afterMedia.length &&
    beforeMedia.every((id) => afterMedia.includes(id));
  const mainChanged = (beforeMedia[0] ?? null) !== (afterMedia[0] ?? null);
  push(
    "mediaUrls",
    "الوسائط",
    mediaChanged,
    mediaCountLabel(beforeMedia.length),
    sameMediaSet
      ? mainChanged
        ? "تغيّرت الصورة الرئيسية / الترتيب"
        : "تغيّر الترتيب"
      : mediaCountLabel(afterMedia.length),
    true,
  );

  const beforeTracked = Boolean(baseline.inventoryTracked);
  const afterTracked = Boolean(draft.inventoryTracked);
  push(
    "inventoryTracked",
    "إدارة المخزون",
    beforeTracked !== afterTracked,
    beforeTracked ? "تتبع الكمية" : "بدون تتبع",
    afterTracked ? "تتبع الكمية" : "بدون تتبع",
  );
  if (beforeTracked || afterTracked) {
    const beforeStock = baseline.stockOnHand ?? 0;
    const afterStock = draft.stockOnHand ?? 0;
    push(
      "stockOnHand",
      "الكمية الفعلية",
      beforeStock !== afterStock,
      String(beforeStock),
      String(afterStock),
    );
    const beforeThreshold = baseline.lowStockThreshold ?? 0;
    const afterThreshold = draft.lowStockThreshold ?? 0;
    push(
      "lowStockThreshold",
      "حد التنبيه",
      beforeThreshold !== afterThreshold,
      String(beforeThreshold),
      String(afterThreshold),
    );
  }

  push(
    "status",
    "حالة السجل",
    baseline.status !== draft.status,
    draftStatusLabel(baseline.status),
    draftStatusLabel(draft.status),
  );

  return changes;
}

/**
 * Drops `stockOnHand` from an update when the merchant did not touch it.
 *
 * `PUT /social/products/:id` treats `stockOnHand` as an absolute count and
 * keeps the stored one when the field is absent. The editor always held the
 * count it loaded, so an order shipped while the screen was open (the server
 * decrements `stock_on_hand` on fulfilment) was silently undone by an unrelated
 * save — a description edit restored the old count and logged a phantom
 * "adjustment" movement. Only an intentional quantity or tracking change is
 * sent now; creation (`baseline === null`) always sends the opening balance.
 */
export function withoutUntouchedStock<T extends ProductDraftValues>(
  draft: T,
  baseline: ProductDraftValues | null,
): T {
  if (!baseline) return draft;
  const trackingUnchanged =
    Boolean(draft.inventoryTracked) === Boolean(baseline.inventoryTracked);
  const stockUnchanged =
    (draft.stockOnHand ?? 0) === (baseline.stockOnHand ?? 0);
  if (!trackingUnchanged || !stockUnchanged) return draft;
  const next = { ...draft };
  delete next.stockOnHand;
  return next;
}

export type ProductDraftIssue = {
  field: ProductEditField;
  message: string;
};

/**
 * Hard save blockers known before a request is sent. Readiness omissions (e.g.
 * no media) are shown in the readiness panel rather than blocking a draft save;
 * invalid or contradictory input is blocked here with the field to scroll to.
 */
export function productDraftIssues(
  draft: ProductDraftValues,
  options: {
    stockReserved?: number;
    possibleDuplicate?: boolean;
    overrideReason?: string;
  } = {},
): ProductDraftIssue[] {
  const issues: ProductDraftIssue[] = [];
  const reserved = Math.max(0, options.stockReserved ?? 0);
  const name = draft.name.trim();
  const price = draft.price?.trim() ? normalizeMoneyForSave(draft.price) : null;
  const cost = draft.costPrice?.trim()
    ? normalizeMoneyForSave(draft.costPrice)
    : null;

  if (!name) {
    issues.push({ field: "name", message: "أدخل اسم المنتج قبل الحفظ." });
  } else if (name.length > 200) {
    issues.push({ field: "name", message: "اسم المنتج أطول من 200 حرف." });
  }
  if (price !== null && !isValidMoneyAmount(price)) {
    issues.push({
      field: "price",
      message: "أدخل سعرًا صحيحًا موجبًا أو صفرًا، بحد أقصى خانتين عشريتين.",
    });
  }
  if (price !== null && isValidMoneyAmount(price) && !draft.currency?.trim()) {
    issues.push({
      field: "currency",
      message: "اختر عملة للسعر، أو احذف السعر إذا أردت حفظ المسودة بدونه.",
    });
  }
  if (cost !== null && price === null) {
    issues.push({
      field: "costPrice",
      message: "أدخل سعر البيع أولًا قبل تكلفة الوحدة، أو احذف التكلفة.",
    });
  } else if (cost !== null && !isValidMoneyAmount(cost)) {
    issues.push({
      field: "costPrice",
      message: "أدخل تكلفة صحيحة موجبة أو صفرًا، بحد أقصى خانتين عشريتين.",
    });
  }
  // Regional prices travel as pairs, like price+currency: an amount without
  // its currency (or the reverse) is refused here instead of failing the save.
  const regional = (
    amount: string | null | undefined,
    currency: string | null | undefined,
    amountField: "priceNorth" | "priceSouth",
    currencyField: "currencyNorth" | "currencySouth",
    label: string,
  ) => {
    const parsed = amount?.trim() ? normalizeMoneyForSave(amount) : null;
    if (parsed !== null && !isValidMoneyAmount(parsed)) {
      issues.push({
        field: amountField,
        message: `أدخل ${label} صحيحًا موجبًا أو صفرًا، بحد أقصى خانتين عشريتين.`,
      });
    } else if (parsed !== null && !currency?.trim()) {
      issues.push({
        field: currencyField,
        message: `اختر عملة ${label}، أو احذف ${label} إذا أردت حفظ المسودة بدونه.`,
      });
    }
  };
  regional(
    draft.priceNorth,
    draft.currencyNorth,
    "priceNorth",
    "currencyNorth",
    "سعر الشمال",
  );
  regional(
    draft.priceSouth,
    draft.currencySouth,
    "priceSouth",
    "currencySouth",
    "سعر الجنوب",
  );
  if (draft.mediaUrls.length > PRODUCT_MEDIA_LIMIT) {
    issues.push({
      field: "media",
      message: `احذف ${draft.mediaUrls.length - PRODUCT_MEDIA_LIMIT} من الوسائط؛ الحد الأقصى ${PRODUCT_MEDIA_LIMIT} وسيطًا.`,
    });
  }
  const aliases = draft.aliases.map((alias) => alias.trim()).filter(Boolean);
  if (aliases.length > PRODUCT_ALIAS_LIMIT) {
    issues.push({
      field: "aliases",
      message: `الحد الأقصى ${PRODUCT_ALIAS_LIMIT} اسمًا بديلًا.`,
    });
  } else if (aliases.some((alias) => alias.length > PRODUCT_ALIAS_MAX_LENGTH)) {
    issues.push({
      field: "aliases",
      message: `كل اسم بديل يجب ألا يتجاوز ${PRODUCT_ALIAS_MAX_LENGTH} حرفًا.`,
    });
  }
  if ((draft.sku?.trim().length ?? 0) > 100) {
    issues.push({ field: "sku", message: "رقم المنتج / SKU أطول من 100 حرف." });
  }
  if (draft.description.length > 3000) {
    issues.push({
      field: "description",
      message: "الوصف أطول من 3000 حرف.",
    });
  }
  if (draft.inventoryTracked && (draft.stockOnHand ?? 0) < reserved) {
    issues.push({
      field: "stockOnHand",
      message: `الكمية الفعلية أقل من المحجوز للطلبات (${reserved}). ارفع الكمية إلى ${reserved} على الأقل.`,
    });
  }
  if (!draft.inventoryTracked && reserved > 0) {
    issues.push({
      field: "inventoryTracked",
      message: `لا يمكن إيقاف تتبع المخزون وعلى المنتج كمية محجوزة للطلبات (${reserved}).`,
    });
  }
  if (
    (draft.inventoryReason?.trim().length ?? 0) >
    PRODUCT_INVENTORY_REASON_MAX_LENGTH
  ) {
    issues.push({
      field: "stockOnHand",
      message: `سبب تعديل المخزون أطول من ${PRODUCT_INVENTORY_REASON_MAX_LENGTH} حرفًا.`,
    });
  }
  if (options.possibleDuplicate && !options.overrideReason?.trim()) {
    issues.push({
      field: "overrideReason",
      message: "اكتب سببًا واضحًا لإنشاء منتج مختلف عن المنتج المطابق قبل الحفظ.",
    });
  }
  return issues;
}

export type DraftReadinessBlocker = {
  field: "name" | "price" | "currency" | "availability" | "media";
  label: string;
};

export type DraftReadiness = {
  blockers: DraftReadinessBlocker[];
  advisory: string[];
  changedFacts: DraftFactField[];
  needsVerification: boolean;
  publishable: boolean;
  gate: string;
};

/**
 * Live readiness while editing, mirroring `productPublicationDisabledReason`
 * and `productPublicationBlockers` rather than inventing a second gate.
 */
export function draftReadiness(
  draft: ProductDraftValues,
  options: {
    baseline?: ProductDraftValues | null;
    stockReserved?: number;
    baselineReserved?: number;
    verifiedAt?: string | null;
    currentStatus?: ProductStatusValue;
    extractionDraft?: boolean;
  } = {},
): DraftReadiness {
  const reserved = options.stockReserved ?? 0;
  const availability = effectiveDraftAvailability(draft, reserved);
  const blockers: DraftReadinessBlocker[] = [];
  if (!draft.name.trim()) blockers.push({ field: "name", label: "اسم المنتج" });
  if (!draft.price?.trim()) blockers.push({ field: "price", label: "السعر" });
  if (!draft.currency?.trim()) {
    blockers.push({ field: "currency", label: "العملة" });
  }
  if (!availability || availability === "unknown") {
    blockers.push({ field: "availability", label: "حالة التوفر" });
  }
  if (!draft.mediaUrls.some((id) => id.trim())) {
    blockers.push({ field: "media", label: "صورة أو فيديو واحد على الأقل" });
  }
  const advisory = draft.description.trim() ? [] : ["وصف المنتج"];
  // A unit cost above the selling price is almost always a typo (an extra
  // zero), and the save used to succeed in silence while the margin panel
  // read the stored values. Warn live, without blocking a deliberate
  // below-cost clearance save.
  const readinessPrice = draft.price?.trim()
    ? normalizeMoneyForSave(draft.price)
    : null;
  const readinessCost = draft.costPrice?.trim()
    ? normalizeMoneyForSave(draft.costPrice)
    : null;
  if (
    readinessPrice !== null &&
    readinessCost !== null &&
    isValidMoneyAmount(readinessPrice) &&
    isValidMoneyAmount(readinessCost) &&
    Number(readinessCost) > Number(readinessPrice)
  ) {
    advisory.push("تكلفة الوحدة أعلى من سعر البيع");
  }
  const changedFacts = changedDraftFacts(
    options.baseline
      ? {
          value: options.baseline,
          stockReserved: options.baselineReserved ?? reserved,
        }
      : null,
    draft,
    reserved,
  );
  const extractionDraft = Boolean(options.extractionDraft);
  const needsVerification =
    extractionDraft ||
    !options.verifiedAt ||
    options.currentStatus !== "active" ||
    changedFacts.length > 0;
  const publishable =
    !extractionDraft &&
    draft.status === "active" &&
    !needsVerification &&
    blockers.length === 0;
  const missingSummary = blockers.map((item) => item.label).join(" و");
  // Same precedence as `productPublicationDisabledReason`: status, then
  // verification, then blockers — with missing fields appended whenever they
  // coexist with a verification requirement so neither hides the other.
  const gate = extractionDraft
    ? "ستُحفظ كمسودة غير معتمدة. راجعها ثم فعّلها من نفس الشاشة قبل استخدامها في الرد الآلي أو النشر."
    : draft.status !== "active"
      ? blockers.length
        ? `فعّل المنتج من حالة السجل قبل نشره، وأكمل ما ينقصه: ${missingSummary}.`
        : "فعّل المنتج من حالة السجل قبل نشره."
      : needsVerification
        ? blockers.length
          ? `راجع بيانات المنتج واحفظها بالاعتماد قبل نشره؛ ينقصه الآن: ${missingSummary}.`
          : "راجع بيانات المنتج واحفظها بالاعتماد قبل نشره."
        : blockers.length
          ? `أكمل بيانات المنتج قبل النشر: ينقصه ${missingSummary}.`
          : "المنتج جاهز للنشر على الحسابات المرتبطة.";
  return {
    blockers,
    advisory,
    changedFacts,
    needsVerification,
    publishable,
    gate,
  };
}

export type ProductSaveAction = {
  verify: boolean;
  label: string;
  /** True when this save is the explicit human verification action. */
  resealsVerification: boolean;
};

/**
 * `verify: true` is sent only when this save explicitly verifies facts: a new
 * active product, an unverified one, reactivation, or changed facts. Editing
 * stock or alert thresholds on an already-verified active product saves without
 * re-stamping `verifiedAt`.
 */
export function resolveProductSaveAction(input: {
  isNew: boolean;
  extractionDraft?: boolean;
  draft: ProductDraftValues;
  verifiedAt?: string | null;
  currentStatus?: ProductStatusValue;
  changedFacts: readonly DraftFactField[];
}): ProductSaveAction {
  if (input.extractionDraft) {
    return { verify: false, label: "حفظ المسودة", resealsVerification: false };
  }
  if (input.draft.status === "active") {
    const resealsVerification =
      input.isNew ||
      !input.verifiedAt ||
      input.currentStatus !== "active" ||
      input.changedFacts.length > 0;
    return {
      verify: resealsVerification,
      label: resealsVerification ? "حفظ واعتماد للرد الآلي" : "حفظ التعديلات",
      resealsVerification,
    };
  }
  if (input.isNew && input.draft.status === "draft") {
    return {
      verify: false,
      label: "إنشاء المسودة",
      resealsVerification: false,
    };
  }
  return { verify: false, label: "حفظ التعديلات", resealsVerification: false };
}

function keySegment(
  value: string | null | undefined,
  fallback: string,
): string {
  const trimmed = value?.trim();
  return encodeURIComponent(trimmed ? trimmed : fallback);
}

/** Scoped per user and workspace so a local "new" draft never leaks across either. */
export function productDraftStorageKey(input: {
  userId: string | null;
  workspaceId: string | null;
  productId?: string | null;
  extractionSuggestionId?: string | null;
  newScope?: string | null;
}): string {
  const user = keySegment(input.userId, "local");
  const workspace = keySegment(input.workspaceId, "default");
  const target = input.productId
    ? `product:${keySegment(input.productId, "unknown")}`
    : input.extractionSuggestionId
      ? `extraction:${keySegment(input.extractionSuggestionId, "unknown")}`
      : `new:${keySegment(input.newScope, "manual")}`;
  return `menaflow.product-editor.v2.${user}.${workspace}.${target}`;
}

export type MergedDraftMedia = {
  id: string;
  url: string | null;
  mediaType: string | null;
  /** Stored in `mediaUrls` but has no loadable preview (e.g. not `stored`). */
  missing: boolean;
};

function previewMap(
  current: readonly MediaPreviewItem[],
  refreshed?: readonly MediaPreviewItem[],
): Map<string, MediaPreviewItem> {
  return new Map(
    [...current, ...(refreshed ?? [])].map((preview) => [preview.id, preview]),
  );
}

/**
 * Every id in `mediaUrls`, in order — even one whose preview disappeared. This
 * is what makes an invisible medium countable and removable instead of taking a
 * hidden slot out of the 20.
 */
export function mergeDraftMedia(
  mediaIds: readonly string[],
  previews: readonly MediaPreviewItem[],
  refreshedPreviews?: readonly MediaPreviewItem[],
): MergedDraftMedia[] {
  const byId = previewMap(previews, refreshedPreviews);
  return mediaIds.map((id) => {
    const preview = byId.get(id);
    return preview
      ? {
          id,
          url: preview.url,
          mediaType: preview.mediaType,
          missing: false,
        }
      : { id, url: null, mediaType: null, missing: true };
  });
}

/**
 * Previews aligned to `mediaUrls` order with fresh signed URLs where a refetch
 * supplied them. Draft order and selection still come only from `mediaUrls`.
 */
export function reconcileDraftPreviews(
  mediaIds: readonly string[],
  current: readonly MediaPreviewItem[],
  refreshed?: readonly MediaPreviewItem[],
): MediaPreviewItem[] {
  const byId = previewMap(current, refreshed);
  return mediaIds.flatMap((id) => {
    const preview = byId.get(id);
    return preview ? [{ ...preview }] : [];
  });
}

export function moveDraftMedia(
  mediaIds: readonly string[],
  mediaId: string,
  target: "main" | "earlier" | "later",
): string[] {
  const from = mediaIds.indexOf(mediaId);
  if (from < 0) return [...mediaIds];
  const to = target === "main" ? 0 : target === "earlier" ? from - 1 : from + 1;
  if (to < 0 || to >= mediaIds.length || to === from) return [...mediaIds];
  const next = [...mediaIds];
  next.splice(from, 1);
  next.splice(to, 0, mediaId);
  return next;
}

/**
 * Warning shown when a save changes what a custom or AI-approved post text
 * promises. Product saves do not rewrite `postText*` (separate endpoint), so a
 * price or availability change can leave an approved caption quoting the old
 * fact. Auto-composed text (`postTextSource` null/"auto") follows the product
 * on the server and needs no warning.
 */
export function postTextMismatchNotice(input: {
  changes: readonly ProductDraftChange[];
  postTextSource?: string | null;
  publicationText?: string | null;
}): string | null {
  const custom =
    input.postTextSource === "manual" || input.postTextSource === "ai";
  if (!custom) return null;
  const quotedKeys = new Set(["price", "currency", "availability"]);
  const touched = input.changes.filter((change) => quotedKeys.has(change.key));
  if (!touched.length) return null;
  const sourceLabel =
    input.postTextSource === "manual"
      ? "نص المنشور الذي كتبته"
      : "نص المنشور المعتمد من الذكاء الاصطناعي";
  const priceChange = touched.find((change) => change.key === "price");
  const bodyDigits = asciiDigits(input.publicationText ?? "").replace(
    /[٬,\s_]/g,
    "",
  );
  const quotesOldPrice = Boolean(
    priceChange &&
    priceChange.before !== "غير محدد" &&
    bodyDigits.includes(priceChange.before),
  );
  const fields = touched.map((change) => change.label).join(" و");
  const quotedBefore =
    quotesOldPrice && priceChange ? priceChange.before : null;
  return quotedBefore !== null
    ? `${sourceLabel} ما زال يذكر السعر السابق (${quotedBefore})، وتغيّر ${fields}. راجع نص المنشور قبل النشر حتى لا يَعِد الزبون بمعلومة قديمة.`
    : `${sourceLabel} لا يتحدّث تلقائيًا مع تغيّر ${fields}. راجعه قبل النشر للتأكد من توافقه مع البيانات الجديدة.`;
}

/**
 * Applies the quick answers chosen on an extraction review card to the seed
 * opened in `/product/new`.
 *
 * Deliberately applied once here instead of forwarding `variants` to
 * `POST .../whatsapp-extractions/:id/draft`: that endpoint overwrites `name`
 * and `price` from the stored variant even when `product` is supplied, which
 * would silently discard edits made in the single screen. Applying the same
 * rule at seed time shows the merchant the exact name/price before saving and
 * lets his later edits win.
 */
export function applyExtractionCardAnswers(
  draft: ProductDraftValues,
  options: {
    currency?: string;
    availability?: "in_stock" | "out_of_stock" | "preorder";
    variant?: { label: string; price: string } | null;
    overridePrice?: string;
  },
): ProductDraftValues {
  const variantLabel = options.variant?.label.trim() ?? "";
  const variantPrice = options.variant?.price.trim() ?? "";
  const baseName = draft.name.trim();
  const foldedName = baseName.replace(/\s+/g, "").toLocaleLowerCase("ar");
  const foldedLabel = variantLabel.replace(/\s+/g, "").toLocaleLowerCase("ar");
  const namedWithVariant =
    variantLabel && !foldedName.endsWith(foldedLabel)
      ? `${baseName} — ${variantLabel}`.trim()
      : baseName;
  return {
    ...draft,
    ...(variantLabel ? { name: namedWithVariant } : {}),
    ...(options.overridePrice !== undefined
      ? { price: options.overridePrice }
      : variantPrice
        ? { price: variantPrice }
        : {}),
    // Never carry a different option’s currency onto an unlabeled amount.
    ...(options.overridePrice !== undefined && options.currency === ""
      ? { currency: "" }
      : options.currency?.trim()
        ? { currency: options.currency.trim() }
        : {}),
    ...(options.availability ? { availability: options.availability } : {}),
  };
}
